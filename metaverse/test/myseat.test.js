// ⭐ マイ席：🔥30日（高校生は4週）でえらべる・ほかの子のマイ席はえらべない・🔥がとぎれたら返す・名前プレートの見え方
process.env.DB_PATH = ':memory:';
const test = require('node:test');
const assert = require('node:assert');
const { io: ioc } = require('socket.io-client');
const app = require('../server/server.js');
const G = require('../server/ganbari.js');
const M = require('../server/myseat.js');
const { db } = require('../server/db.js');

let base, server;
const sockets = [];
test.before(async () => { server = app.createServer(); await new Promise(r => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { sockets.forEach(s => s.disconnect()); server.close(); setTimeout(() => process.exit(0), 200).unref(); });
async function http(method, path, body, cookie) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const sc = res.headers.get('set-cookie'); let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : cookie };
}
function connect(cookie) {
  return new Promise((resolve, reject) => {
    const s = ioc(base, { transports: ['websocket'], extraHeaders: { Cookie: cookie }, reconnection: false, forceNew: true });
    sockets.push(s); s.on('init', (d) => resolve({ s, init: d })); s.on('connect_error', reject);
  });
}
const days30 = (id, n = 30) => { const t = G.jst().day; for (let i = 0; i < n; i++) db.prepare('INSERT OR REPLACE INTO study_days (user_id, day, auto_min, all_min) VALUES (?, ?, 0, 70)').run(id, G.addDays(t, -i)); };

let owner; const U = {};
test('準備', async () => {
  owner = (await http('POST', '/api/setup', { displayName: '三浦', loginId: 'owner', password: 'ownerpass1' })).cookie;
  await http('PATCH', '/api/admin/kanken/config', { enabled: false }, owner);
  for (const k of ['aaa', 'bbb']) {
    const r = await http('POST', '/api/admin/users', { role: 'student', loginId: k, displayName: k + 'さん', grade: '中2', password: 'password123' }, owner);
    U[k] = { id: r.data.user.id, cookie: (await http('POST', '/api/login', { loginId: k, password: 'password123' })).cookie };
  }
});

test('🔥30日まではえらべない・30日でえらべる', async () => {
  days30(U.aaa.id, 29);
  let r = await http('GET', '/api/me/myseat', null, U.aaa.cookie);
  assert.equal(r.data.eligible, false); assert.equal(r.data.need, 30); assert.equal(r.data.room, 'study');
  assert.equal((await http('POST', '/api/me/myseat', { seat: r.data.seats[0].id }, U.aaa.cookie)).status, 400);
  days30(U.aaa.id, 30);
  r = await http('GET', '/api/me/myseat', null, U.aaa.cookie);
  assert.equal(r.data.eligible, true);
  const seat = r.data.seats[3].id;
  assert.equal((await http('POST', '/api/me/myseat', { seat: '1,1' }, U.aaa.cookie)).status, 400, '自習室の席だけ');
  const c = await http('POST', '/api/me/myseat', { seat }, U.aaa.cookie);
  assert.equal(c.status, 200);
  U.aaa.seat = seat;
  // ほかの子は同じ席をえらべない
  days30(U.bbb.id, 30);
  const r2 = await http('GET', '/api/me/myseat', null, U.bbb.cookie);
  assert.equal(r2.data.seats.find(s => s.id === seat).taken, true);
  assert.equal((await http('POST', '/api/me/myseat', { seat }, U.bbb.cookie)).status, 400);
  // 名前プレート：生徒には名前が見える
  const b = await connect(U.bbb.cookie);
  assert.deepEqual(b.init.mySeats.map(s => [s.seat, s.name]), [[seat, 'aaaさん']]);
  // ほかの子もふつうにすわれる（本人がいないとき）
  assert.equal(M.list().length, 1);
});

test('🔥がとぎれたら返す', () => {
  db.prepare('DELETE FROM study_days WHERE user_id = ? AND day >= ?').run(U.aaa.id, G.addDays(G.jst().day, -2));
  assert.equal(M.checkKeep(U.aaa.id), true);
  assert.equal(M.statusOf(U.aaa.id).seat, null);
  assert.equal(M.checkKeep(U.bbb.id), false, 'マイ席がない子は何もしない');
});

test('小学生のマイ席は小学生自習室、高校生は高校生自習室', async () => {
  const owner = (await http('POST', '/api/login', { loginId: 'owner', password: 'ownerpass1' })).cookie;
  const es = await http('POST', '/api/admin/users', { role: 'student', loginId: 'esk', displayName: 'しょう', grade: '小4', password: 'password123' }, owner);
  const hs = await http('POST', '/api/admin/users', { role: 'student', loginId: 'hsk', displayName: 'こう', grade: '高3', password: 'password123' }, owner);
  assert.equal(M.statusOf(es.data.user.id).room, 'class2');
  assert.equal(M.statusOf(hs.data.user.id).room, 'class3');
  assert.equal(M.statusOf(hs.data.user.id).need, 4);
  assert.equal(M.statusOf(hs.data.user.id).unit, '週');
});

test('👑 VIP席の子が来たら、すわっていた子はとなりの空席へ移る。来ているあいだは、ほかの子はすわれない', async () => {
  const SM = require('../public/shared/map.js'), T = SM.TILE, sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const mk = async (k) => { const r = await http('POST', '/api/admin/users', { role: 'student', loginId: k, displayName: k, grade: '中2', password: 'password123' }, owner); return { id: r.data.user.id, cookie: (await http('POST', '/api/login', { loginId: k, password: 'password123' })).cookie }; };
  const vip = await mk('vipk'), other = await mk('othk');
  days30(vip.id, 30);
  const seat = M.seatsOf('study')[5];
  assert.equal((await http('POST', '/api/me/myseat', { seat }, vip.cookie)).status, 200);
  const [tx, ty] = seat.split(',').map(Number);
  const o = await connect(other.cookie); const ev = []; o.s.onAny((e, d) => ev.push({ e, d }));
  const me = { x: o.init.me.x, y: o.init.me.y };
  const walk = async (gx, gy) => { const path = SM.findPath(Math.floor(me.x / T), Math.floor(me.y / T), gx, gy); for (const st of path) { const p = SM.tileCenter(st.x, st.y); o.s.emit('move', { x: p.x, y: p.y, dir: 'up' }); await sleep(25); me.x = p.x; me.y = p.y; } await sleep(100); };
  const sit = (id) => new Promise(r => o.s.emit('sit', id, r));
  await walk(tx, ty);
  let r = await sit(seat); assert.ok(r.ok, 'いないときは、ほかの子もすわれる：' + (r.error || ''));
  const v = await connect(vip.cookie);
  await sleep(700);
  const mv = ev.find(x => x.e === 'seat-moved');
  assert.ok(mv, '移ってもらう'); assert.notEqual(mv.d.seat, seat); assert.match(mv.d.msg, /vipkさんのVIP席/);
  const [nx, ny] = mv.d.seat.split(',').map(Number); assert.ok(Math.hypot(nx - tx, ny - ty) < 4, 'となりの近い席');
  me.x = mv.d.x; me.y = mv.d.y;
  o.s.emit('stand'); await walk(tx, ty);
  r = await sit(seat); assert.equal(r.ok, false); assert.match(r.error, /VIP席です（いま来ています）/);
  v.s.disconnect(); await sleep(400);
  r = await sit(seat); assert.ok(r.ok, 'VIP席の子が帰ったら、またすわれる：' + (r.error || ''));
  o.s.disconnect();
});
