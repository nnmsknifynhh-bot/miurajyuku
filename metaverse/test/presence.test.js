// ✋ 「いるよ」チェック：ランダムな時刻に出る・押せばそのまま・押さなければ前のチェックからの時間をもどし、押すまで数えない
process.env.DB_PATH = ':memory:';
process.env.PRESENCE_MIN_MS = '900';
process.env.PRESENCE_MAX_MS = '900';
process.env.PRESENCE_GRACE_MS = '1200';
process.env.PRESENCE_SWEEP_MS = '100';
process.env.STUDY_TICK_MS = '150';
const test = require('node:test');
const assert = require('node:assert');
const { io: ioc } = require('socket.io-client');
const SM = require('../public/shared/map.js');
const app = require('../server/server.js');
const G = require('../server/ganbari.js');

const T = SM.TILE;
let base, server;
const sockets = [];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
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
    sockets.push(s);
    const c = { s, me: null, events: [], rejected: [] };
    s.onAny((ev, d) => c.events.push({ ev, d }));
    s.on('move-rejected', (d) => c.rejected.push(d && d.reason));
    s.on('init', (d) => { c.me = d.me; resolve(c); });
    s.on('connect_error', reject);
  });
}
async function walk(c, tx, ty) {
  const path = SM.findPath(Math.floor(c.me.x / T), Math.floor(c.me.y / T), tx, ty);
  if (!path) return false;
  const before = c.rejected.length;
  for (const st of path) { const p = SM.tileCenter(st.x, st.y); c.s.emit('move', { x: p.x, y: p.y, dir: 'up' }); await sleep(25); c.me.x = p.x; c.me.y = p.y; }
  await sleep(100);
  return c.rejected.length === before;
}
const ask = (c, ev, d) => new Promise(r => c.s.emit(ev, d, r));


let owner, kid;
test('準備', async () => {
  owner = (await http('POST', '/api/setup', { displayName: '三浦', loginId: 'owner', password: 'ownerpass1' })).cookie;
  await http('PATCH', '/api/admin/kanken/config', { enabled: false }, owner);
  const r = await http('POST', '/api/admin/users', { role: 'student', grade: '中2', loginId: 'jh01', displayName: 'じゅん', password: 'password123' }, owner);
  kid = { id: r.data.user.id, cookie: (await http('POST', '/api/login', { loginId: 'jh01', password: 'password123' })).cookie };
  assert.equal((await http('GET', '/api/admin/settings', null, owner)).data.presenceCheck, true);
});

test('押せばそのまま・押さなければ時間をもどして、押すまで数えない', async () => {
  const c = await connect(kid.cookie);
  assert.ok(await walk(c, 12, 21), '自習室へ');
  assert.ok((await ask(c, 'sit', '12,21')).ok, 'すわる');
  // 1回目：出たら押す
  for (let i = 0; i < 40 && !c.events.some(e => e.ev === 'presence-check'); i++) await sleep(100);
  assert.ok(c.events.some(e => e.ev === 'presence-check'), 'チェックが出る');
  c.s.emit('presence-ok'); await sleep(150);
  assert.ok(c.events.some(e => e.ev === 'presence-done'));
  // 2回目：押さない
  const n0 = c.events.filter(e => e.ev === 'presence-check').length;
  for (let i = 0; i < 40 && c.events.filter(e => e.ev === 'presence-check').length === n0; i++) await sleep(100);
  const before = G.dayAll(kid.id, G.jst().day);
  assert.ok(before > 0, '自習時間がふえている');
  for (let i = 0; i < 40 && !c.events.some(e => e.ev === 'presence-missed'); i++) await sleep(100);
  const missed = c.events.find(e => e.ev === 'presence-missed');
  assert.ok(missed, '時間切れ'); assert.ok(missed.d.minutes > 0);
  const after = G.dayAll(kid.id, G.jst().day);
  assert.ok(after < before, `もどす（${before}→${after}）`);
  await sleep(600);
  assert.equal(G.dayAll(kid.id, G.jst().day), after, '押すまで数えない');
  // もどったら押す → また数える
  c.s.emit('presence-ok'); await sleep(600);
  assert.ok(G.dayAll(kid.id, G.jst().day) > after, 'また数える');
  c.s.disconnect();
});

test('オフにすると出ない', async () => {
  assert.equal((await http('PATCH', '/api/admin/settings', { presenceCheck: false }, owner)).status, 200);
  const c = await connect(kid.cookie);
  assert.ok(await walk(c, 16, 21));
  await sleep(2000);
  assert.ok(!c.events.some(e => e.ev === 'presence-check'));
  c.s.disconnect();
});
