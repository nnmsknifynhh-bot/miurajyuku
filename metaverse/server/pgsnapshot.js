// データの自動保存（無料のデータベース Neon などの PostgreSQL へ）
//
// 無料のサーバー（Render 無料プラン）は、再起動のたびにファイルが消えてしまう。
// そこで、アプリ本体は今までどおり SQLite で動かし、その中身を丸ごと PostgreSQL に保存しておく。
// - 起動時：PostgreSQL に保存された最新のデータを読み戻してから起動する
// - 動作中：データが変わったら数秒以内に保存する
// - 停止時（再起動・スリープ）：最後に必ず保存してから止まる
// - 念のため、曜日ごとのバックアップ（7日分）も残す
//
// 環境変数 DATABASE_URL が設定されているときだけ動く（未設定なら何もしない）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

// 貼り付けのときに入りがちな余分な文字（前後の空白・引用符・「DATABASE_URL=」）を取り除く
const DATABASE_URL = (process.env.DATABASE_URL || '').trim().replace(/^DATABASE_URL\s*=\s*/i, '').replace(/^["']|["']$/g, '').trim();
const enabled = !!DATABASE_URL;
const SAVE_INTERVAL_MS = Number(process.env.SNAPSHOT_INTERVAL_MS || 3000);
// 通信量をへらす：丸ごと保存は5分に1回まで（止まるときは必ず保存）。曜日ごとのバックアップは6時間に1回
const MIN_GAP_MS = Number(process.env.SNAPSHOT_MIN_GAP_MS || 5 * 60_000);
const BACKUP_GAP_MS = Number(process.env.SNAPSHOT_BACKUP_GAP_MS || 6 * 3600_000);

let PoolImpl = null;
let pool = null;
function getPool() {
  if (!pool) {
    const Pool = PoolImpl || require('pg').Pool;
    pool = new Pool({ connectionString: DATABASE_URL, max: 2, connectionTimeoutMillis: 15000 });
  }
  return pool;
}

let tableReady = false;
async function ensureTable() {
  if (tableReady) return;
  await getPool().query(`CREATE TABLE IF NOT EXISTS app_snapshot (
    id INTEGER PRIMARY KEY,
    data TEXT NOT NULL,
    size INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  tableReady = true;
}

// 保存の番号：三浦塾＝1（曜日ごとのバックアップ 100〜106）。
// ほかの塾（全国の塾）＝ 運営の一覧＝2（バックアップ 200〜206）、塾 n ＝ 100000+n（バックアップ 1000000+n*10+曜日）
const keyOf = (name) => {
  if (!name || name === 'main') return { id: 1, backup: (d) => 100 + d };
  if (name === 'platform') return { id: 2, backup: (d) => 200 + d };
  const n = Number(String(name).replace(/^t/, ''));
  return { id: 100000 + n, backup: (d) => 1000000 + n * 10 + d };
};

/**
 * 起動前に呼ぶ：保存されているデータを dbPath に書き出す。
 * 通信の失敗で読めなかったときは例外を投げる（空のデータで起動して、保存済みのデータを上書きしないため）。
 * @param name 'main'（三浦塾・省略時）／'platform'（塾の一覧）／'t<番号>'（ほかの塾）
 * @returns {Promise<'restored'|'empty'|'disabled'>}
 */
async function restore(dbPath, name = 'main') {
  if (!enabled) return 'disabled';
  const { id } = keyOf(name);
  let lastErr;
  for (let i = 0; i < 5; i++) {
    try {
      await ensureTable();
      const r = await getPool().query('SELECT data FROM app_snapshot WHERE id = $1', [id]);
      if (!r.rows.length) return 'empty';
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      for (const f of [dbPath, dbPath + '-wal', dbPath + '-shm']) fs.rmSync(f, { force: true });
      const raw = r.rows[0].data; // 'gz:'＋base64（圧縮）／前の形は base64 だけ
      fs.writeFileSync(dbPath, raw.startsWith('gz:') ? zlib.gunzipSync(Buffer.from(raw.slice(3), 'base64')) : Buffer.from(raw, 'base64'));
      return 'restored';
    } catch (e) {
      lastErr = e;
      await new Promise(res => setTimeout(res, Number(process.env.SNAPSHOT_RETRY_MS || 2000) * (i + 1)));
    }
  }
  throw new Error('データベース（DATABASE_URL）からデータを読み込めませんでした: ' + (lastErr && lastErr.message));
}

// 保存するデータベースの一覧（三浦塾・塾の一覧・ほかの塾）
const entries = new Map(); // name -> { name, db, lastChanges, lastSaveAt, lastBackupAt, lastBackupId, saving }
function entryOf(name, sqliteDb) {
  if (!entries.has(name)) entries.set(name, { name, db: sqliteDb, lastChanges: -1, lastSaveAt: 0, lastBackupAt: 0, lastBackupId: null, saving: null });
  const e = entries.get(name); e.db = sqliteDb; return e;
}

// いまの SQLite の中身を PostgreSQL に保存する
async function save(e = entries.get('main')) {
  if (!enabled || !e || !e.db) return false;
  if (e.saving) return e.saving;
  e.saving = (async () => {
    const tmp = path.join(os.tmpdir(), `juku-snapshot-${process.pid}-${e.name}-${Date.now()}.db`);
    try {
      await ensureTable();
      e.db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const data = 'gz:' + zlib.gzipSync(fs.readFileSync(tmp), { level: 9 }).toString('base64'); // 圧縮して送る
      const k = keyOf(e.name), day = new Date().getDay();
      const backupId = k.backup(day); // 曜日ごとのバックアップ
      const ids = [k.id];
      if (backupId !== e.lastBackupId || Date.now() - e.lastBackupAt >= BACKUP_GAP_MS) ids.push(backupId);
      for (const id of ids) {
        await getPool().query(
          `INSERT INTO app_snapshot (id, data, size, updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, size = EXCLUDED.size, updated_at = now()`,
          [id, data, data.length],
        );
      }
      e.lastSaveAt = Date.now();
      if (ids.includes(backupId)) { e.lastBackupAt = e.lastSaveAt; e.lastBackupId = backupId; }
      return true;
    } finally {
      fs.rmSync(tmp, { force: true });
      e.saving = null;
    }
  })();
  return e.saving;
}

const changesOf = (e) => e.db.prepare('SELECT total_changes() AS n').get().n;
let started = false;

/** 塾のデータベースを保存の対象に加える（起動後に作られた塾も） */
function register(name, sqliteDb) {
  if (!enabled) return;
  entryOf(name, sqliteDb);
}

/** すぐ保存する（新しい塾を作ったときなど。再起動で消えないように） */
async function saveNow(name) {
  const e = entries.get(name);
  if (!enabled || !e) return false;
  const n = changesOf(e); await save(e); e.lastChanges = n; return true;
}

/** 起動後に呼ぶ：変更があれば数秒ごとに保存し、停止時にも保存する */
function startAutoSave(sqliteDb) {
  if (!enabled) return;
  const m = entryOf('main', sqliteDb);
  m.lastChanges = -1; // 起動直後に1回保存（初期データの作成を含む）
  if (started) return;
  started = true;
  const tick = async () => {
    for (const e of entries.values()) {
      try {
        const n = changesOf(e);
        if (n !== e.lastChanges && Date.now() - e.lastSaveAt >= MIN_GAP_MS) { await save(e); e.lastChanges = n; }
      } catch (err) {
        console.error(`データの自動保存に失敗しました（${e.name}・次の機会に再試行します）:`, err.message);
      }
    }
  };
  const timer = setInterval(tick, SAVE_INTERVAL_MS);
  timer.unref();
  tick();
  const shutdown = async (sig) => {
    clearInterval(timer);
    for (const e of entries.values()) {
      try { if (changesOf(e) !== e.lastChanges) await save(e); } catch (err) { console.error(`停止前の保存に失敗（${e.name}）:`, err.message); }
    }
    process.exit(sig === 'SIGTERM' ? 0 : 1);
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

module.exports = {
  enabled, restore, save, saveNow, startAutoSave, register, getPool,
  _setPool: (P) => { PoolImpl = P; pool = null; tableReady = false; },
  _flushForTest: async () => { for (const e of entries.values()) { const n = changesOf(e); await save(e); e.lastChanges = n; } },
};
