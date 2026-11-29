// 💼 一般（大学生・社会人）：高校生自習室だけ・ポイントの曜日と時間帯は一人ずつ・🔥は週・進級しない・クイズなし
process.env.DB_PATH = ':memory:';
const test = require('node:test');
const assert = require('node:assert');
const app = require('../server/server.js');
const G = require('../server/ganbari.js');
const { canEnterRoom } = require('../server/permissions.js');
let base, server;
test.before(async () => { server = app.createServer(); await new Promise(r => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.close(); setTimeout(() => process.exit(0), 200).unref(); });
async function http(method, path, body, cookie) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const sc = res.headers.get('set-cookie'); let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : cookie };
}


let owner, gen, hs;
const at = (day, hm) => new Date(`${day}T${hm}:00+09:00`);
test('準備：一般の人（月・水 6:00〜8:00 と 20:00〜23:00）と高2', async () => {
  owner = (await http('POST', '/api/setup', { displayName: '三浦', loginId: 'owner', password: 'ownerpass1' })).cookie;
  assert.match((await http('POST', '/api/admin/users', { role: 'student', grade: '一般', loginId: 'gen_x', displayName: 'X', password: 'password123', ipRule: { days: [1], windows: [] } }, owner)).data.error, /時間帯/);
  const r = await http('POST', '/api/admin/users', { role: 'student', grade: '一般', loginId: 'gen01', displayName: '一般さん', password: 'password123', ipRule: { days: [1, 3], windows: [{ start: '06:00', end: '08:00' }, { start: '20:00', end: '23:00' }] } }, owner);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  gen = r.data.user; assert.deepEqual(gen.ipRule.days, [1, 3]);
  hs = (await http('POST', '/api/admin/users', { role: 'student', grade: '高2', loginId: 'hs02', displayName: '高2', password: 'password123' }, owner)).data.user;
});

test('入れるのは高校生自習室だけ。進級しない。週で数える（高校生と同じ）。入室前のクイズなし', () => {
  const u = { role: 'student', grade: '一般' };
  assert.equal(canEnterRoom(u, { id: 'class3', type: 'study' }), true);
  for (const id of ['study', 'class1', 'class2']) assert.equal(canEnterRoom(u, { id, type: 'study' }), false, id);
  assert.equal(G.NEXT_GRADE['一般'], undefined); assert.equal(G.NEXT_GRADE['高3'], '卒業');
  assert.ok(G.isHS('一般'));
  assert.equal(require('../server/kanken.js').required({ ...u, id: gen.id }), false);
});

test('ポイントは、その人の曜日・時間帯だけ（自習時間はいつも数える）', () => {
  const online = new Map([[gen.id, { id: gen.id, user: { role: 'student', grade: '一般' }, room: 'class3', seat: '43,2' }], [hs.id, { id: hs.id, user: { role: 'student', grade: '高2' }, room: 'class3', seat: '44,2' }]]);
  const mon = '2026-11-30', tue = '2026-12-01';
  assert.deepEqual(G.tick(online, { date: at(mon, '07:00') }), [gen.id], '月7時：一般だけ');
  assert.deepEqual(G.tick(online, { date: at(mon, '21:00') }).sort(), [gen.id, hs.id].sort(), '月21時：どちらも');
  assert.deepEqual(G.tick(online, { date: at(mon, '12:00') }), [], '月12時：どちらもなし');
  assert.deepEqual(G.tick(online, { date: at(tue, '07:00') }), [], '火曜は一般の曜日ではない');
  assert.equal(G.tick(online, { date: at(tue, '07:01') }).counted.length, 2, '自習時間は数える');
});

test('ユーザー編集で変えられる・空にすると設定なし（ポイントの時間なし）', async () => {
  let r = await http('PATCH', `/api/admin/users/${gen.id}`, { ipRule: { days: [0, 6], windows: [{ start: '09:00', end: '17:00' }] } }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(r.data.user.ipRule.days, [0, 6]);
  assert.equal(G.ipRuleFor(gen.id, '2026-12-05').on, true); assert.equal(G.ipRuleFor(gen.id, '2026-12-04').on, false);
  r = await http('PATCH', `/api/admin/users/${gen.id}`, { ipRule: { days: [], windows: [] } }, owner);
  assert.equal(r.data.user.ipRule, null);
  assert.equal(G.ipRuleFor(gen.id, '2026-12-05').on, false);
  assert.equal((await http('PATCH', `/api/admin/users/${gen.id}`, { ipRule: { days: [1], windows: [{ start: '20:00', end: '19:00' }] } }, owner)).status, 400);
});
