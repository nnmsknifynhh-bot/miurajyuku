// 全国の塾の一覧（運営）
//
// - 塾の一覧・契約の状態は「運営の入れ物」（platform.db）に入れる。生徒の名前などの個人情報は入れない
// - 塾ごとのデータベースを開き、tenancy に登録する
// - 新しい塾のデータベースは、三浦塾と同じ表の形（スキーマ）だけを写して、中身は空で始める
//   （教室の部屋の形だけは写す。教材・テスト・問題・学校のデータは写さない）
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const tenancy = require('./tenancy');
const { mainDb, DB_PATH, now } = require('./db');
const snap = require('./pgsnapshot');

const MEMORY = DB_PATH === ':memory:';
const DIR = MEMORY ? null : path.dirname(DB_PATH);
const PLATFORM_PATH = MEMORY ? ':memory:' : path.join(DIR, 'platform.db');
const schoolPath = (num) => (MEMORY ? ':memory:' : path.join(DIR, 'schools', `${num}.db`));

const pdb = new DatabaseSync(PLATFORM_PATH);
pdb.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS schools (
  num        INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','active','paused','ended')),
  plan       TEXT,
  note       TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);
snap.register('platform', pdb);

// 三浦塾の塾コード（ログイン画面で空のときも三浦塾）
const MAIN_CODE = 'miura';
const RE_CODE = /^[a-z0-9][a-z0-9-]{2,23}$/i;

// 表の形を三浦塾から写す（足りない表・列・索引だけを足す。中身は写さない）
function syncSchema(dst) {
  const objs = mainDb.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
  const have = new Set(dst.prepare('SELECT name FROM sqlite_master').all().map(r => r.name));
  for (const o of objs.filter(x => x.type === 'table')) {
    if (!have.has(o.name)) { dst.exec(o.sql); continue; }
    const q = (t) => `"${t.replace(/"/g, '""')}"`;
    const cols = new Set(dst.prepare(`PRAGMA table_info(${q(o.name)})`).all().map(c => c.name));
    for (const c of mainDb.prepare(`PRAGMA table_info(${q(o.name)})`).all()) {
      if (cols.has(c.name) || c.pk) continue;
      const def = c.dflt_value != null ? ` DEFAULT ${c.dflt_value}` : '';
      dst.exec(`ALTER TABLE ${q(o.name)} ADD COLUMN ${q(c.name)} ${c.type || ''}${c.notnull && def ? ' NOT NULL' : ''}${def}`);
    }
  }
  for (const o of objs.filter(x => x.type !== 'table')) if (!have.has(o.name)) dst.exec(o.sql);
}

// 塾のデータベースを開く（はじめてなら表を作り、教室の部屋の形を写す）
function openSchool(row) {
  const id = 't' + row.num;
  const existing = tenancy.get(id);
  if (existing) { Object.assign(existing, { code: row.code, name: row.name, status: row.status }); return existing; }
  const file = schoolPath(row.num);
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const fresh = !d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  syncSchema(d);
  if (fresh) {
    const ins = d.prepare('INSERT OR IGNORE INTO rooms (id, name, type, capacity, max_capacity, sort_order) VALUES (?, ?, ?, ?, ?, ?)');
    for (const r of mainDb.prepare('SELECT id, name, type, capacity, max_capacity, sort_order FROM rooms').all()) ins.run(r.id, r.name, r.type, r.capacity, r.max_capacity, r.sort_order);
  }
  const store = tenancy.add({ id, num: row.num, code: row.code, name: row.name, status: row.status, db: d });
  snap.register(id, d);
  return store;
}

function list() { return pdb.prepare('SELECT num, code, name, status, plan, note, created_at, updated_at FROM schools ORDER BY num').all(); }
function rowByCode(code) { return pdb.prepare('SELECT * FROM schools WHERE code = ?').get(String(code || '').trim()); }

/** 塾コードから塾をさがす。空・三浦塾のコードなら三浦塾。止めている塾・知らない塾は null */
function byCode(code) {
  const c = String(code || '').trim();
  if (!c || c.toLowerCase() === MAIN_CODE) return tenancy.MAIN;
  const r = rowByCode(c);
  if (!r || r.status === 'paused' || r.status === 'ended') return null;
  return openSchool(r);
}

/** 新しい塾を登録する（中身は空）。@returns {{ store }|{ error }} */
function createSchool({ code, name }) {
  code = String(code || '').trim().toLowerCase(); name = String(name || '').trim();
  if (!RE_CODE.test(code)) return { error: '塾コードは半角英数字とハイフンの3〜24文字にしてください' };
  if (code === MAIN_CODE || rowByCode(code)) return { error: 'この塾コードはすでに使われています' };
  if (!name || name.length > 40) return { error: '塾名を40文字以内で入れてください' };
  const r = pdb.prepare('INSERT INTO schools (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(code, name, now(), now());
  return { store: openSchool({ num: Number(r.lastInsertRowid), code, name, status: 'trial' }) };
}

function updateSchool(num, b) {
  const r = pdb.prepare('SELECT * FROM schools WHERE num = ?').get(num);
  if (!r) return { error: '塾が見つかりません', status: 404 };
  const name = b.name != null ? String(b.name).trim() : r.name;
  if (!name || name.length > 40) return { error: '塾名を40文字以内で入れてください' };
  const status = b.status != null ? String(b.status) : r.status;
  if (!['trial', 'active', 'paused', 'ended'].includes(status)) return { error: '契約の状態が正しくありません' };
  const plan = b.plan != null ? String(b.plan).slice(0, 40) : r.plan, note = b.note != null ? String(b.note).slice(0, 400) : r.note;
  pdb.prepare('UPDATE schools SET name = ?, status = ?, plan = ?, note = ?, updated_at = ? WHERE num = ?').run(name, status, plan, note, now(), num);
  const s = openSchool({ ...r, name, status });
  return { ok: true, store: s };
}

// 利用状況（人数だけ。名前などの個人情報は出さない）
function usage(store) {
  return tenancy.run(store, () => {
    const d = store.db, today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    const roles = Object.fromEntries(d.prepare('SELECT role, COUNT(*) AS n FROM users WHERE is_active = 1 GROUP BY role').all().map(r => [r.role, r.n]));
    let todayStudy = 0;
    try { todayStudy = d.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM study_days WHERE day = ?').get(today).n; } catch { /* 表がない古い形 */ }
    const last = d.prepare("SELECT MAX(at) AS at FROM audit_logs WHERE action = 'login'").get();
    return { students: roles.student || 0, parents: roles.parent || 0, teachers: roles.teacher || 0, admins: roles.owner || 0, todayStudy, lastLogin: last && last.at || null };
  });
}

// 起動時：登録されている塾をすべて開く
for (const r of list()) openSchool(r);

module.exports = { MAIN_CODE, RE_CODE, list, byCode, createSchool, updateSchool, usage, openSchool, PLATFORM_PATH, schoolPath, _pdb: pdb };
