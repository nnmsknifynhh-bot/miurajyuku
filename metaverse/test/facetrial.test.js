// 🧪 顔の読み取りのお試し：記録は生徒だけ送れる・オーナーだけ見られる・オン/オフ・配る部品は決まったファイルだけ・CSP
process.env.DB_PATH = ':memory:';
const test = require('node:test');
const assert = require('node:assert');
const app = require('../server/server.js');
let base, server;
test.before(async () => { server = app.createServer(); await new Promise(r => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.close(); setTimeout(() => process.exit(0), 200).unref(); });
async function http(method, path, body, cookie) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const sc = res.headers.get('set-cookie'); let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : cookie, headers: res.headers };
}
let owner, stu, tea;
test('準備', async () => {
  owner = (await http('POST', '/api/setup', { displayName: '三浦', loginId: 'owner', password: 'ownerpass1' })).cookie;
  const mk = async (role, loginId) => { await http('POST', '/api/admin/users', { role, loginId, displayName: loginId, password: 'password123', ...(role === 'student' ? { grade: '中2' } : {}) }, owner); return (await http('POST', '/api/login', { loginId, password: 'password123' })).cookie; };
  stu = await mk('student', 'stu01'); tea = await mk('teacher', 'tea01');
});
const rep = { ok: true, initMs: 300, samples: 12, faceSamples: 9, avgMs: 40, maxMs: 120, heavy: false, minutes: 2, battStart: 80, battNow: 79, ua: 'Mozilla/5.0 (iPad; CPU OS 15_6 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', simd: true, newSession: true };
test('テストでははじめオフ。オフのときは記録できない', async () => {
  assert.equal((await http('GET', '/api/admin/settings', null, owner)).data.faceTrial, false);
  assert.equal((await http('POST', '/api/me/face-trial', rep, stu)).status, 400);
});
test('オンにすると、生徒の記録がオーナーの一覧に出る（先生・生徒は一覧を見られない）', async () => {
  assert.equal((await http('PATCH', '/api/admin/settings', { faceTrial: true }, owner)).data.faceTrial, true);
  assert.equal((await http('POST', '/api/me/face-trial', rep, stu)).status, 200);
  assert.equal((await http('POST', '/api/me/face-trial', rep, tea)).status, 400); // 先生の端末は記録しない
  const d = (await http('GET', '/api/admin/face-trial', null, owner)).data;
  assert.equal(d.on, true); assert.equal(d.rows.length, 1);
  assert.equal(d.rows[0].avgMs, 40); assert.equal(d.rows[0].faceSamples, 9); assert.equal(d.rows[0].sessions, 1);
  assert.equal((await http('GET', '/api/admin/face-trial', null, tea)).status, 403);
  assert.equal((await http('GET', '/api/admin/face-trial', null, stu)).status, 403);
  // 同じ自習の続きは上書き、新しい自習なら回数がふえる
  await http('POST', '/api/me/face-trial', { ...rep, samples: 20, newSession: false }, stu);
  await http('POST', '/api/me/face-trial', { ...rep, ok: false, err: 'NotSupported', newSession: true }, stu);
  const r = (await http('GET', '/api/admin/face-trial', null, owner)).data.rows[0];
  assert.equal(r.sessions, 2); assert.equal(r.ok, false); assert.equal(r.err, 'NotSupported');
  assert.equal((await http('DELETE', '/api/admin/face-trial', null, owner)).status, 200);
  assert.equal((await http('GET', '/api/admin/face-trial', null, owner)).data.rows.length, 0);
});
test('部品は決まったファイルだけ配る・CSP は WebAssembly だけ足す', async () => {
  const ok = await fetch(base + '/vendor/mediapipe/wasm/vision_wasm_internal.wasm');
  assert.equal(ok.status, 200); assert.match(ok.headers.get('content-type'), /application\/wasm/);
  assert.equal((await fetch(base + '/vendor/mediapipe/vision_bundle.mjs')).status, 200);
  assert.equal((await fetch(base + '/vendor/mediapipe/blaze_face_short_range.tflite')).status, 200);
  assert.notEqual((await fetch(base + '/vendor/mediapipe/package.json')).status, 200);
  const csp = (await fetch(base + '/app.html')).headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval';/);
  assert.doesNotMatch(csp, /'unsafe-eval'|'unsafe-inline'/);
});
