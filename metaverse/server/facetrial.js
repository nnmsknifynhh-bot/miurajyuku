// 🧪 顔の読み取りのお試し（モーションキャプチャーの下調べ）
// 生徒の端末の中だけで「顔が写っているか」を数秒に1回読み取り、その重さ（かかった時間）と、動いたかどうかだけを記録する。
// 映像・写真はどこにも送らない。生徒の画面・自習時間・ポイントには何もしない。端末ごとの重さを確かめるためだけのもの
const { db, now, getSetting } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS face_trial (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  at TEXT NOT NULL, ok INTEGER NOT NULL, err TEXT, init_ms INTEGER, samples INTEGER NOT NULL DEFAULT 0, face_samples INTEGER NOT NULL DEFAULT 0,
  avg_ms INTEGER, max_ms INTEGER, heavy INTEGER NOT NULL DEFAULT 0, minutes INTEGER NOT NULL DEFAULT 0,
  batt_start INTEGER, batt_now INTEGER, ua TEXT, simd INTEGER, sessions INTEGER NOT NULL DEFAULT 1
)`);

const enabled = () => getSetting('face_trial', process.env.NODE_TEST_CONTEXT ? '0' : '1') === '1';
const int = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : null);

/** 端末から届いた記録（1回の自習のまとめ）。同じ自習のあいだは上書き、新しい自習なら回数を足す */
function report(user, b) {
  if (!user || user.role !== 'student') return '生徒の機能です';
  if (!enabled()) return 'お試しはオフです';
  b = b || {};
  const row = {
    ok: b.ok ? 1 : 0, err: b.err ? String(b.err).slice(0, 160) : null, init_ms: int(b.initMs, 0, 600000),
    samples: int(b.samples, 0, 100000) || 0, face_samples: int(b.faceSamples, 0, 100000) || 0,
    avg_ms: int(b.avgMs, 0, 600000), max_ms: int(b.maxMs, 0, 600000), heavy: b.heavy ? 1 : 0,
    minutes: int(b.minutes, 0, 1440) || 0, batt_start: int(b.battStart, 0, 100), batt_now: int(b.battNow, 0, 100),
    ua: b.ua ? String(b.ua).slice(0, 300) : null, simd: b.simd === undefined ? null : (b.simd ? 1 : 0),
  };
  const prev = db.prepare('SELECT sessions FROM face_trial WHERE user_id = ?').get(user.id);
  const sessions = (prev ? prev.sessions : 0) + (b.newSession ? 1 : 0) || 1;
  db.prepare(`INSERT INTO face_trial (user_id, at, ok, err, init_ms, samples, face_samples, avg_ms, max_ms, heavy, minutes, batt_start, batt_now, ua, simd, sessions)
    VALUES (@user_id, @at, @ok, @err, @init_ms, @samples, @face_samples, @avg_ms, @max_ms, @heavy, @minutes, @batt_start, @batt_now, @ua, @simd, @sessions)
    ON CONFLICT(user_id) DO UPDATE SET at = excluded.at, ok = excluded.ok, err = excluded.err, init_ms = excluded.init_ms, samples = excluded.samples,
      face_samples = excluded.face_samples, avg_ms = excluded.avg_ms, max_ms = excluded.max_ms, heavy = excluded.heavy, minutes = excluded.minutes,
      batt_start = excluded.batt_start, batt_now = excluded.batt_now, ua = excluded.ua, simd = excluded.simd, sessions = excluded.sessions`)
    .run({ user_id: user.id, at: now(), sessions, ...row });
  return null;
}

/** オーナーの一覧（新しい順） */
function list() {
  return db.prepare(`SELECT f.*, u.display_name AS name, u.grade FROM face_trial f JOIN users u ON u.id = f.user_id ORDER BY f.at DESC`).all().map(r => ({
    id: r.user_id, name: r.name, grade: r.grade, at: r.at, ok: !!r.ok, err: r.err, initMs: r.init_ms, samples: r.samples, faceSamples: r.face_samples,
    avgMs: r.avg_ms, maxMs: r.max_ms, heavy: !!r.heavy, minutes: r.minutes, battStart: r.batt_start, battNow: r.batt_now, ua: r.ua, simd: r.simd === null ? null : !!r.simd, sessions: r.sessions,
  }));
}
function clear() { db.prepare('DELETE FROM face_trial').run(); }

module.exports = { enabled, report, list, clear };
