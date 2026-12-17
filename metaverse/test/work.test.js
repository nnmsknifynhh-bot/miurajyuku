// 🧾 先生の勤怠：時間割どおりに自動で入る・休み/代わり/時間を変える/日を足す・休校・確定・CSV・先生は自分の分だけ見る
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
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : cookie };
}


let owner, haru, aiju, stu;
const M = '2026-12';
test('準備：先生2人（はると先生・あいじゅ先生）と生徒', async () => {
  owner = (await http('POST', '/api/setup', { displayName: '三浦', loginId: 'owner', password: 'ownerpass1' })).cookie;
  const mk = async (role, loginId, displayName) => { const r = await http('POST', '/api/admin/users', { role, loginId, displayName, password: 'password123', ...(role === 'student' ? { grade: '中2' } : {}) }, owner); return { id: r.data.user.id, cookie: (await http('POST', '/api/login', { loginId, password: 'password123' })).cookie }; };
  haru = await mk('teacher', 'haruto', 'はると'); aiju = await mk('teacher', 'aiju', 'あいじゅ'); stu = await mk('student', 'stu01', '生徒');
  assert.equal((await http('PUT', `/api/admin/work/teacher/${haru.id}`, { hourly: 1800, schedule: [{ days: [3, 4], start: '20:00', end: '22:00' }] }, owner)).status, 200);
  assert.equal((await http('PUT', `/api/admin/work/teacher/${aiju.id}`, { hourly: 1400, schedule: [{ days: [2, 3], start: '20:00', end: '22:00' }] }, owner)).status, 200);
  assert.equal((await http('PUT', `/api/admin/work/teacher/${aiju.id}`, { hourly: 1400, schedule: [{ days: [2], start: '22:00', end: '20:00' }] }, owner)).status, 400);
});
const view = async () => (await http('GET', '/api/admin/work?month=' + M, null, owner)).data;
const T = (v, id) => v.teachers.find(t => t.id === id);

test('時間割どおりに、12月の勤務が自動で入る（はると：水木＝10日・20時間・36,000円）', async () => {
  const h = T(await view(), haru.id);
  assert.equal(h.workDays, 10); assert.equal(h.minutes, 20 * 60); assert.equal(h.amount, 36000);
  assert.deepEqual(h.days.slice(0, 2).map(d => d.day), ['2026-12-02', '2026-12-03']);
  const a = T(await view(), aiju.id);
  assert.equal(a.workDays, 10); assert.equal(a.amount, 10 * 2 * 1400);
});

test('休み＋代わりの先生・時間を変える・日を足す・休校', async () => {
  // 12/3(木) はると休み → あいじゅが代わり
  let r = await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-03', status: 'off', subId: aiju.id }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // もともと勤務の日の先生は、代わりにできない（12/2 水はあいじゅも勤務）
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-02', status: 'off', subId: aiju.id }, owner)).status, 400);
  // 12/10(木) 延長 20:00〜22:30
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-10', status: 'custom', start: '20:00', end: '22:30' }, owner)).status, 200);
  // 12/5(土) 追加 13:00〜15:00
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-05', status: 'extra', start: '13:00', end: '15:00' }, owner)).status, 200);
  // 12/31(木) 休校
  assert.equal((await http('PUT', '/api/admin/work/closed', { day: '2026-12-31', on: true }, owner)).status, 200);
  const v = await view(), h = T(v, haru.id), a = T(v, aiju.id);
  assert.equal(h.days.find(d => d.day === '2026-12-03').status, 'off');
  assert.equal(h.days.find(d => d.day === '2026-12-03').sub.name, 'あいじゅ');
  assert.equal(h.days.find(d => d.day === '2026-12-31').status, 'closed');
  // はると：10日 −休み1 −休校1 ＋追加1 ＝ 9日。時間：20h −2 −2 ＋0.5 ＋2 ＝ 18.5h → 33,300円
  assert.equal(h.workDays, 9); assert.equal(h.minutes, 18.5 * 60); assert.equal(h.amount, 33300);
  // あいじゅ：10日＋代わり1日（2時間）
  const sub = a.days.find(d => d.day === '2026-12-03');
  assert.equal(sub.status, 'sub'); assert.equal(sub.subFor.name, 'はると');
  assert.equal(a.workDays, 11); assert.equal(a.amount, 11 * 2 * 1400);
  // 予定どおりにもどすと、代わりも消える
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-03', status: 'normal' }, owner)).status, 200);
  assert.equal(T(await view(), aiju.id).workDays, 10);
});

test('確定すると直せない・とりけすと直せる。CSV。先生は自分の分だけ見られる', async () => {
  assert.equal((await http('POST', '/api/admin/work/confirm', { month: M, userId: haru.id }, owner)).status, 200);
  const h = T(await view(), haru.id); assert.ok(h.confirmed); assert.equal(h.confirmed.amount, h.amount);
  assert.match((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-09', status: 'off' }, owner)).data.error, /確定ずみ/);
  assert.equal((await http('POST', '/api/admin/work/confirm', { month: M, userId: haru.id, on: false }, owner)).status, 200);
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-09', status: 'off' }, owner)).status, 200);
  const res = await fetch(base + '/api/admin/work/csv?month=' + M, { headers: { Cookie: owner } });
  const text = await res.text(); assert.match(text, /はると/); assert.match(text, /合計/);
  // 先生：自分の分だけ
  const me = await http('GET', '/api/me/work?month=' + M, null, haru.cookie);
  assert.equal(me.status, 200); assert.equal(me.data.name, 'はると'); assert.ok(me.data.days.length);
  assert.equal((await http('GET', '/api/admin/work?month=' + M, null, haru.cookie)).status, 403, '先生は全体を見られない');
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-16', status: 'off' }, haru.cookie)).status, 403, '先生は直せない');
  assert.equal((await http('GET', '/api/me/work?month=' + M, null, stu.cookie)).status, 403);
});

test('曜日で時給がちがう：水は1,800円・木は2,000円', async () => {
  assert.equal((await http('PUT', '/api/admin/work/teacher/' + haru.id, { hourly: 1800, schedule: [{ days: [3], start: '20:00', end: '22:00' }, { days: [4], start: '20:00', end: '22:00', hourly: 2000 }] }, owner)).status, 200);
  assert.equal((await http('PUT', '/api/admin/work/teacher/' + haru.id, { hourly: 1800, schedule: [{ days: [4], start: '20:00', end: '22:00', hourly: -5 }] }, owner)).status, 400);
  // 2027年1月：水 6・13・20・27（4日）、木 7・14・21・28（4日）
  const h = (await http('GET', '/api/admin/work?month=2027-01', null, owner)).data.teachers.find(t => t.id === haru.id);
  assert.equal(h.workDays, 8);
  assert.equal(h.amount, 4 * 2 * 1800 + 4 * 2 * 2000);
  assert.deepEqual(h.byRate, [{ rate: 1800, minutes: 480 }, { rate: 2000, minutes: 480 }]);
  assert.equal(h.days.find(d => d.day === '2027-01-07').rate, 2000);
  // 木曜の延長も木曜の時給
  await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2027-01-07', status: 'custom', start: '20:00', end: '23:00' }, owner);
  const h2 = (await http('GET', '/api/admin/work?month=2027-01', null, owner)).data.teachers.find(t => t.id === haru.id);
  assert.equal(h2.amount, 4 * 2 * 1800 + 4 * 2 * 2000 + 2000);
});

test('その日だけの時給を手入力できる・同じ日に時給のちがう時間割は分けて計算', async () => {
  // あいじゅ先生：水は 20:00〜22:00（1,800円）＋ 22:00〜23:00（1,300円）、火は 20:00〜22:00（ふだんの1,400円）
  assert.equal((await http('PUT', `/api/admin/work/teacher/${aiju.id}`, { hourly: 1400, schedule: [{ days: [3], start: '20:00', end: '22:00', hourly: 1800 }, { days: [3], start: '22:00', end: '23:00', hourly: 1300 }, { days: [2], start: '20:00', end: '22:00' }] }, owner)).status, 200);
  const M2 = '2027-02'; // 火 2・9・16・23、水 3・10・17・24
  const get = async () => (await http('GET', '/api/admin/work?month=' + M2, null, owner)).data.teachers.find(t => t.id === aiju.id);
  let a = await get();
  const wed = a.days.find(d => d.day === '2027-02-03');
  assert.deepEqual(wed.parts, [{ rate: 1800, minutes: 120 }, { rate: 1300, minutes: 60 }]);
  assert.equal(wed.yen, 1800 * 2 + 1300);
  assert.equal(a.amount, 4 * 2 * 1400 + 4 * (3600 + 1300));
  // 2/9（火）だけ時給2,500円（手入力）・2/7（日）に時給1,000円で日を足す
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-02-09', status: 'custom', start: '20:00', end: '22:00', hourly: 2500 }, owner)).status, 200);
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-02-07', status: 'extra', start: '09:00', end: '12:00', hourly: 1000 }, owner)).status, 200);
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-02-14', status: 'extra', start: '09:00', end: '12:00', hourly: -1 }, owner)).status, 400);
  a = await get();
  const d9 = a.days.find(d => d.day === '2027-02-09');
  assert.equal(d9.rate, 2500); assert.equal(d9.hourlySet, true);
  assert.equal(a.amount, 3 * 2 * 1400 + 2 * 2500 + 3 * 1000 + 4 * (3600 + 1300));
  // 空にもどすと、いつもの時給
  await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-02-09', status: 'custom', start: '20:00', end: '22:00', hourly: '' }, owner);
  a = await get();
  assert.equal(a.days.find(d => d.day === '2027-02-09').rate, 1400);
  const csv = (await fetch(`${base}/api/admin/work/csv?month=${M2}`, { headers: { Cookie: owner } }).then(r => r.text()));
  assert.ok(csv.includes('1800×2:00＋1300×1:00'), 'CSV に内訳');
});

test('1日に時間を2つ以上（9:00〜12:00 と 13:00〜16:00）・「日を足す」はその日に足す・重なりはだめ', async () => {
  const M3 = '2027-03';
  const get = async () => (await http('GET', '/api/admin/work?month=' + M3, null, owner)).data.teachers.find(t => t.id === aiju.id);
  // 3/7（日）：日を足す → 同じ日にもう1つ足す
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-03-07', status: 'extra', append: true, start: '09:00', end: '12:00', hourly: 1800 }, owner)).status, 200);
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-03-07', status: 'extra', append: true, start: '13:00', end: '16:00', hourly: 1500 }, owner)).status, 200);
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-03-07', status: 'extra', append: true, start: '15:00', end: '17:00' }, owner)).status, 400, '重なりはだめ');
  let d = (await get()).days.find(x => x.day === '2027-03-07');
  assert.deepEqual(d.slots.map(x => `${x.start}-${x.end}:${x.rate}`), ['09:00-12:00:1800', '13:00-16:00:1500']);
  assert.equal(d.minutes, 360); assert.equal(d.yen, 3 * 1800 + 3 * 1500);
  // ダイアログから：2つの時間をまとめて保存（時給は1つは空＝ふだん）
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-03-07', status: 'custom', slots: [{ start: '13:00', end: '15:00', hourly: null }, { start: '09:00', end: '11:00', hourly: 2000 }] }, owner)).status, 200);
  d = (await get()).days.find(x => x.day === '2027-03-07');
  assert.deepEqual(d.slots.map(x => `${x.start}-${x.end}:${x.rate}`), ['09:00-11:00:2000', '13:00-15:00:1400']);
  assert.equal(d.yen, 2 * 2000 + 2 * 1400);
  // 1つにもどす
  await http('PUT', '/api/admin/work/day', { userId: aiju.id, day: '2027-03-07', status: 'custom', slots: [{ start: '10:00', end: '12:00' }] }, owner);
  d = (await get()).days.find(x => x.day === '2027-03-07');
  assert.equal(d.slots.length, 1); assert.equal(d.minutes, 120);
});
