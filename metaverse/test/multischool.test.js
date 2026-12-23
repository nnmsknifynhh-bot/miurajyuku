// 🏢 全国の塾：三浦塾とテスト塾の情報がまざらない（サーバー・API・リアルタイム・Cookie・URL の書きかえ）
process.env.DB_PATH = ':memory:';
const test = require('node:test');
const assert = require('node:assert');
const { io: ioc } = require('socket.io-client');
const app = require('../server/server.js');
const G = require('../server/ganbari.js');
let base, server;
const sockets = [];
test.before(async () => { server = app.createServer(); await new Promise(r => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { sockets.forEach(s => s.disconnect()); server.close(); setTimeout(() => process.exit(0), 200).unref(); });
async function http(method, path, body, cookie) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const sc = res.headers.get('set-cookie'); let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : cookie };
}
const login = async (loginId, school, password = 'password123') => http('POST', '/api/login', { loginId, password, school });
function connect(cookie) {
  return new Promise((resolve, reject) => {
    const s = ioc(base, { transports: ['websocket'], extraHeaders: { Cookie: cookie }, reconnection: false, forceNew: true });
    sockets.push(s);
    const c = { s, events: [], init: null };
    s.onAny((ev, data) => c.events.push({ ev, data }));
    s.on('init', (d) => { c.init = d; resolve(c); });
    s.on('connect_error', reject);
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 三浦塾：オーナー・先生・生徒（「たろう」）。テスト塾：教室長・生徒（同じログインID「taro」）
const M = {}, T = {};
test('準備：三浦塾のオーナー・先生・生徒', async () => {
  M.owner = (await http('POST', '/api/setup', { displayName: '三浦', loginId: 'owner', password: 'ownerpass1' })).cookie;
  for (const [role, loginId, name] of [['teacher', 'sensei', '三浦の先生'], ['student', 'taro', '三浦たろう'], ['student', 'hanako', '三浦はなこ'], ['student', 'jiro', '三浦じろう']]) {
    const r = await http('POST', '/api/admin/users', { role, loginId, displayName: name, password: 'password123', ...(role === 'student' ? { grade: '中2' } : {}) }, M.owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    M[loginId] = { id: r.data.user.id, cookie: (await login(loginId)).cookie };
  }
});

test('塾の登録は全体のオーナーだけ（三浦塾の先生・生徒はできない）', async () => {
  const body = { code: 'test-juku', name: 'テスト塾', adminLoginId: 'kyoshitsu', adminName: 'テスト教室長', adminPassword: 'password123' };
  assert.equal((await http('POST', '/api/platform/schools', body, M.sensei.cookie)).status, 403);
  assert.equal((await http('POST', '/api/platform/schools', body, M.taro.cookie)).status, 403);
  const r = await http('POST', '/api/platform/schools', body, M.owner);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  T.num = r.data.school.num;
  assert.equal((await http('POST', '/api/platform/schools', body, M.owner)).status, 409); // 同じ塾コードは使えない
  assert.equal((await http('POST', '/api/platform/schools', { ...body, code: 'miura' }, M.owner)).status, 409);
});

test('ログインは塾コードで分かれる（同じログインIDでも別の人）', async () => {
  assert.equal((await login('kyoshitsu')).status, 401); // 塾コードなし＝三浦塾にはいない
  assert.equal((await login('kyoshitsu', 'nai-juku')).status, 401);
  const a = await login('kyoshitsu', 'TEST-JUKU'); // 大文字でもよい
  assert.equal(a.status, 200); T.admin = a.cookie;
  assert.match(T.admin, new RegExp(`=t${T.num}~`)); // Cookie に塾の印
  const r = await http('POST', '/api/admin/users', { role: 'student', loginId: 'taro', displayName: 'テストたろう', password: 'password123', grade: '中2' }, T.admin);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  T.taro = { id: r.data.user.id, cookie: (await login('taro', 'test-juku')).cookie };
  assert.equal((await http('GET', '/api/me', null, T.taro.cookie)).data.user.displayName, 'テストたろう');
  assert.equal((await http('GET', '/api/me', null, M.taro.cookie)).data.user.displayName, '三浦たろう');
});

test('全体のオーナーの画面だけが塾の一覧を見られる。人数だけで、名前は出ない', async () => {
  assert.equal((await http('GET', '/api/platform/schools', null, T.admin)).status, 403); // テスト塾の教室長は見られない
  const r = await http('GET', '/api/platform/schools', null, M.owner);
  assert.equal(r.status, 200);
  const t = r.data.schools.find(s => s.code === 'test-juku');
  assert.equal(t.usage.students, 1); assert.equal(t.usage.admins, 1);
  assert.equal(r.data.schools.find(s => s.code === 'miura').usage.students, 3);
  const json = JSON.stringify(r.data);
  for (const name of ['テストたろう', '三浦たろう', 'テスト教室長', 'kyoshitsu', 'taro']) assert.ok(!json.includes(name), name);
});

test('生徒の一覧は自分の塾だけ（三浦塾からもテスト塾からも、相手の名前は見えない）', async () => {
  const t = JSON.stringify((await http('GET', '/api/admin/users', null, T.admin)).data);
  const m = JSON.stringify((await http('GET', '/api/admin/users', null, M.owner)).data);
  for (const n of ['三浦たろう', '三浦はなこ', '三浦の先生', '三浦']) assert.ok(!t.includes(n), 'テスト塾に ' + n);
  for (const n of ['テストたろう', 'テスト教室長']) assert.ok(!m.includes(n), '三浦塾に ' + n);
});

test('URL の ID を書きかえても、ほかの塾の人は変えられない', async () => {
  // 三浦塾の「じろう」の ID は、テスト塾にはいない
  assert.ok(M.jiro.id > T.taro.id);
  const r = await http('PATCH', `/api/admin/users/${M.jiro.id}`, { displayName: 'のっとり' }, T.admin);
  assert.equal(r.status, 404);
  const m = JSON.stringify((await http('GET', '/api/admin/users', null, M.owner)).data);
  assert.ok(m.includes('三浦じろう') && !m.includes('のっとり'));
  // 同じ番号の ID でも、変わるのは自分の塾の人だけ
  const same = T.taro.id; // 三浦塾にも同じ番号の人がいる
  assert.equal((await http('PATCH', `/api/admin/users/${same}`, { displayName: 'テストたろう2' }, T.admin)).status, 200);
  const m2 = JSON.stringify((await http('GET', '/api/admin/users', null, M.owner)).data);
  assert.ok(!m2.includes('テストたろう2'));
  await http('PATCH', `/api/admin/users/${same}`, { displayName: 'テストたろう' }, T.admin);
});

test('Cookie の塾の印を書きかえても、ほかの塾には入れない', async () => {
  const [name, val] = T.taro.cookie.split('=');
  const token = val.replace(/^t\d+~/, '');
  assert.equal((await http('GET', '/api/me', null, `${name}=${token}`)).status, 401); // 印をとる → 三浦塾にはそのセッションはない
  const mval = M.taro.cookie.split('=')[1];
  assert.equal((await http('GET', '/api/me', null, `${name}=t${T.num}~${mval}`)).status, 401); // 三浦塾のセッションに印をつける
  assert.equal((await http('GET', '/api/me', null, `${name}=t999~${mval}`)).status, 401); // ない塾
  assert.equal((await http('POST', '/api/setup', { displayName: 'x', loginId: 'xxx', password: 'password123' }, `${name}=t${T.num}~garbage`)).status, 409);
});

test('新しい塾の教材は空。三浦塾の教材は写らない。設定も塾ごと', async () => {
  const TEXT = 'Hello. I am Ken.\nこんにちは。私はケンです。';
  assert.equal((await http('POST', '/api/admin/reading/units', { grade: '中2', title: '三浦の単元', text: TEXT }, M.owner)).status, 201);
  assert.ok((await http('GET', '/api/reading/units', null, M.taro.cookie)).data.units.some(u => u.title === '三浦の単元'));
  assert.equal((await http('GET', '/api/reading/units', null, T.taro.cookie)).data.units.length, 0);
  assert.equal((await http('PATCH', '/api/admin/settings', { faceTrial: true }, M.owner)).status, 200);
  assert.equal((await http('GET', '/api/admin/settings', null, T.admin)).data.faceTrial, false);
  assert.equal((await http('GET', '/api/admin/settings', null, M.owner)).data.faceTrial, true);
});

test('リアルタイム：同時に入っても、ほかの塾の入室・名前・お知らせは届かない', async () => {
  await http('PATCH', '/api/admin/kanken/config', { enabled: false }, M.owner); // 入室前の漢字テストは出さない（塾ごとの設定）
  await http('PATCH', '/api/admin/kanken/config', { enabled: false }, T.admin);
  const m = await connect(M.taro.cookie), m2 = await connect(M.hanako.cookie);
  const t = await connect(T.taro.cookie);
  await sleep(300);
  const ids = (c) => (c.init.users || []).map(u => u.name || u.displayName);
  assert.ok(!JSON.stringify(m.init).includes('テストたろう'));
  assert.ok(!JSON.stringify(t.init).includes('三浦'), JSON.stringify(ids(t)));
  // テスト塾で動いても、三浦塾には何も届かない
  t.s.emit('move', { x: t.init.me.x + 4, y: t.init.me.y, dir: 'right', moving: true });
  t.s.emit('react', { emoji: '👍' });
  await sleep(400);
  const mj = JSON.stringify(m.events), tj = JSON.stringify(t.events);
  assert.ok(!mj.includes('テストたろう') && !mj.includes(`"id":${T.taro.id},"x"`), '三浦塾にテスト塾の動き');
  assert.ok(!tj.includes('三浦はなこ'), 'テスト塾に三浦塾の名前');
  // 同じ塾の中では届く（このテストがちゃんと見ていることの確認）
  assert.ok(m.events.some(e => e.ev === 'user-joined' && JSON.stringify(e.data).includes('三浦はなこ')), '三浦塾の中で入室が届いていない');
  assert.ok(JSON.stringify(m2.init).includes('三浦たろう') || m.events.length > 0);
  // 三浦塾の入室（はなこ）はテスト塾には届かない
  assert.ok(!t.events.some(e => e.ev === 'user-joined' && JSON.stringify(e.data).includes('三浦')));
  m.s.disconnect(); m2.s.disconnect(); t.s.disconnect();
});

test('保護者レポートのリンク：塾の印つき。印をとったり、つけかえたりすると見られない', async () => {
  const term = G.termOf(G.jst().day);
  const r = await http('POST', '/api/admin/ganbari/reports', { termKey: term.key, userId: T.taro.id }, T.admin);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const tok = r.data.reports[0].path.split('#')[1];
  assert.match(tok, new RegExp(`^t${T.num}~`));
  assert.equal((await http('POST', '/api/report-data', { token: tok })).status, 200);
  assert.equal((await http('POST', '/api/report-data', { token: tok.replace(/^t\d+~/, '') })).status, 404);
  const mr = await http('POST', '/api/admin/ganbari/reports', { termKey: term.key, userId: M.taro.id }, M.owner);
  const mtok = mr.data.reports[0].path.split('#')[1];
  assert.doesNotMatch(mtok, /~/); // 三浦塾は今までのまま
  assert.equal((await http('POST', '/api/report-data', { token: mtok })).status, 200);
  assert.equal((await http('POST', '/api/report-data', { token: `t${T.num}~${mtok}` })).status, 404);
});

test('保護者の登録は塾コードといっしょに（ほかの塾の招待コードは使えない）', async () => {
  const inv = await http('POST', `/api/admin/users/${T.taro.id}/parent-invite`, {}, T.admin);
  assert.equal(inv.status, 200, JSON.stringify(inv.data));
  const body = { code: inv.data.code, displayName: 'テスト保護者', loginId: 'mama1', password: 'password123' };
  assert.equal((await http('POST', '/api/parent/register', body)).status, 400); // 塾コードなし＝三浦塾にはその招待コードはない
  const r = await http('POST', '/api/parent/register', { ...body, school: 'test-juku' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const kids = await http('GET', '/api/me', null, r.cookie);
  assert.equal(kids.data.user.role, 'parent');
  assert.equal((await login('mama1')).status, 401);
  assert.equal((await login('mama1', 'test-juku')).status, 200);
});

test('止めた塾には入れない（ログインも、ログイン中のセッションも）', async () => {
  assert.equal((await http('PATCH', `/api/platform/schools/${T.num}`, { status: 'paused' }, M.owner)).status, 200);
  assert.equal((await login('taro', 'test-juku')).status, 401);
  assert.equal((await http('GET', '/api/me', null, T.taro.cookie)).status, 401);
  assert.equal((await http('GET', '/api/me', null, M.taro.cookie)).status, 200); // 三浦塾はそのまま
  assert.equal((await http('PATCH', `/api/platform/schools/${T.num}`, { status: 'active' }, M.owner)).status, 200);
  assert.equal((await http('GET', '/api/me', null, T.taro.cookie)).status, 200);
});
