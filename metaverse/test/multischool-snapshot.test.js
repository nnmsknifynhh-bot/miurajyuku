// 🏢 全国の塾：再起動しても、ほかの塾のデータ（塾の一覧・塾ごとのデータベース）が読み戻せる
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'juku-ms-snap-'));
process.env.DATABASE_URL = 'postgres://test@localhost/test';
process.env.DB_PATH = path.join(tmp, 'a', 'app.db');
process.env.SNAPSHOT_RETRY_MS = '10';
const test = require('node:test');
const assert = require('node:assert');
const { newDb } = require('pg-mem');
const { DatabaseSync } = require('node:sqlite');
const snapshot = require('../server/pgsnapshot.js');
const mem = newDb();
snapshot._setPool(mem.adapters.createPg().Pool);
test.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); setTimeout(() => process.exit(0), 100).unref(); });

test('塾を作って保存 → 別の場所に読み戻すと、塾の一覧と塾のデータがそろっている', async () => {
  const { db, mainDb } = require('../server/db.js');
  const tenancy = require('../server/tenancy.js');
  const platform = require('../server/platform.js');
  snapshot.startAutoSave(mainDb);
  const r = platform.createSchool({ code: 'snap-juku', name: 'スナップ塾' });
  assert.ok(r.store);
  tenancy.run(r.store, () => db.prepare("INSERT INTO users (login_id, display_name, role, password_hash, created_at, updated_at) VALUES ('kyo', 'スナップ教室長', 'owner', 'x', 'n', 'n')").run());
  await snapshot._flushForTest();
  // 別の場所へ読み戻す（start.js と同じ順番）
  const dir = path.join(tmp, 'b');
  assert.equal(await snapshot.restore(path.join(dir, 'app.db')), 'restored');
  assert.equal(await snapshot.restore(path.join(dir, 'platform.db'), 'platform'), 'restored');
  const p = new DatabaseSync(path.join(dir, 'platform.db'));
  const nums = p.prepare('SELECT num, code FROM schools').all(); p.close();
  assert.deepEqual(nums.map(x => x.code), ['snap-juku']);
  const f = path.join(dir, 'schools', `${nums[0].num}.db`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  assert.equal(await snapshot.restore(f, 't' + nums[0].num), 'restored');
  const s = new DatabaseSync(f);
  assert.equal(s.prepare("SELECT display_name FROM users WHERE login_id = 'kyo'").get().display_name, 'スナップ教室長');
  s.close();
  // 三浦塾のデータベースには入っていない
  const m = new DatabaseSync(path.join(dir, 'app.db'));
  assert.equal(m.prepare("SELECT COUNT(*) AS n FROM users WHERE login_id = 'kyo'").get().n, 0);
  m.close();
});
