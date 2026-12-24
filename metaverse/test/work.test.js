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
  // 休みにしてあった日を、あとから休校にすると「休校」になる（休みより休校を優先）。休校をやめると休みにもどる
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-24', status: 'off' }, owner)).status, 200);
  assert.equal((await http('PUT', '/api/admin/work/closed', { day: '2026-12-24', on: true }, owner)).status, 200);
  assert.equal(T(await view(), haru.id).days.find(d => d.day === '2026-12-24').status, 'closed');
  assert.equal((await http('PUT', '/api/admin/work/closed', { day: '2026-12-24', on: false }, owner)).status, 200);
  assert.equal(T(await view(), haru.id).days.find(d => d.day === '2026-12-24').status, 'off');
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-24', status: 'normal' }, owner)).status, 200);
  // 削除：その日はカレンダーにも計算にも出ない。予定どおりにもどすと、時間割にもどる
  const n0 = T(await view(), haru.id).minutes;
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-17', status: 'deleted' }, owner)).status, 200);
  const dv = T(await view(), haru.id);
  assert.equal(dv.days.find(d => d.day === '2026-12-17'), undefined); assert.equal(dv.minutes, n0 - 120);
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-17', status: 'normal' }, owner)).status, 200);
  assert.equal(T(await view(), haru.id).days.find(d => d.day === '2026-12-17').status, 'normal');
  // 予定どおりにもどすと、代わりも消える
  assert.equal((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-03', status: 'normal' }, owner)).status, 200);
  assert.equal(T(await view(), aiju.id).workDays, 10);
});

test('確定すると直せない・とりけすと直せる。CSV。先生は自分の分だけ見られる', async () => {
  assert.equal((await http('POST', '/api/admin/work/confirm', { month: M, userId: haru.id }, owner)).status, 200);
  const h = T(await view(), haru.id); assert.ok(h.confirmed); assert.equal(h.confirmed.amount, h.amount);
  assert.match((await http('PUT', '/api/admin/work/day', { userId: haru.id, day: '2026-12-09', status: 'off' }, owner)).data.error, /確定ずみ/);
  // 確定したあとで時間割（曜日・時給）を変えても、確定した月の勤務と金額は変わらない
  const before = h.days.map(d => `${d.day}:${d.status}:${d.minutes}`).join(',');
  const old = (await http('GET', `/api/admin/work?month=${M}`, null, owner)).data.teachers.find(x => x.id === haru.id);
  assert.equal((await http('PUT', `/api/admin/work/teacher/${haru.id}`, { hourly: 2500, schedule: [{ days: [1], start: '18:00', end: '19:00' }] }, owner)).status, 200);
  const after = T(await view(), haru.id);
  assert.equal(after.days.map(d => `${d.day}:${d.status}:${d.minutes}`).join(','), before);
  assert.equal(after.minutes, h.minutes); assert.equal(after.amount, h.amount); assert.equal(after.hourly, h.hourly);
  assert.equal((await http('PUT', `/api/admin/work/teacher/${haru.id}`, { hourly: old.hourly, schedule: old.schedule }, owner)).status, 200);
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

test('講師室：先生が授業の報告（日時・学年・科目）→ オーナーが時給を入れて勤怠に入れる・ふだんの学年科目', async () => {
  // ふだんの学年・科目（ユーザーの編集）
  assert.equal((await http('PATCH', `/api/admin/users/${haru.id}`, { lesson: { grade: '中2', subject: '英語' } }, owner)).status, 200);
  const users = (await http('GET', '/api/admin/users', null, owner)).data.users;
  assert.deepEqual(users.find(u => u.id === haru.id).lesson, { grade: '中2', subject: '英語' });
  const f = (await http('GET', '/api/me/work/report-form', null, haru.cookie)).data;
  assert.deepEqual(f.lesson, { grade: '中2', subject: '英語' });
  assert.equal((await http('GET', '/api/me/work/report-form', null, stu.cookie)).status, 403);
  // 報告（先の日・学年なしはだめ・重なりはだめ）
  const day = '2026-11-08'; // 日曜（時間割なし）
  assert.equal((await http('POST', '/api/me/work/report', { day: '2099-01-01', start: '10:00', end: '12:00', grade: '中2', subject: '英語' }, haru.cookie)).status, 400);
  assert.equal((await http('POST', '/api/me/work/report', { day, start: '10:00', end: '12:00', grade: '', subject: '英語' }, haru.cookie)).status, 400);
  const r1 = (await http('POST', '/api/me/work/report', { day, start: '09:00', end: '12:00', grade: '中2', subject: '英語' }, haru.cookie)).data;
  const r2 = (await http('POST', '/api/me/work/report', { day, start: '13:00', end: '16:00', grade: '中3', subject: '数学' }, haru.cookie)).data;
  assert.equal((await http('POST', '/api/me/work/report', { day, start: '11:00', end: '14:00', grade: '中3', subject: '数学' }, haru.cookie)).status, 400);
  assert.equal((await http('POST', '/api/me/work/report', { day, start: '09:00', end: '10:00', grade: '中3', subject: '数学' }, stu.cookie)).status, 400, '生徒は報告できない');
  const get = async () => (await http('GET', '/api/admin/work?month=2026-11', null, owner)).data.teachers.find(t => t.id === haru.id);
  let h = await get();
  assert.equal(h.reports.length, 2); assert.equal(h.reports[0].status, 'pending');
  assert.equal(h.days.some(d => d.day === day), false, 'まだ勤怠には入らない');
  // オーナー：時給を入れて勤怠に入れる
  assert.equal((await http('PUT', `/api/admin/work/report/${r1.id}`, { hourly: 1800 }, haru.cookie)).status, 403);
  assert.equal((await http('PUT', `/api/admin/work/report/${r1.id}`, { hourly: 1800 }, owner)).status, 200);
  assert.equal((await http('PUT', `/api/admin/work/report/${r2.id}`, { hourly: 1500 }, owner)).status, 200);
  h = await get();
  const d = h.days.find(x => x.day === day);
  assert.deepEqual(d.slots.map(x => `${x.start}-${x.end}:${x.rate}`), ['09:00-12:00:1800', '13:00-16:00:1500']);
  assert.equal(d.yen, 3 * 1800 + 3 * 1500);
  assert.ok(h.reports.every(r => r.status === 'approved'));
  // 時間割のある日：報告の時間に入れかえ（重なる時間割の時間は報告の時給）
  const wed = '2026-11-04'; // 水 20:00〜22:00（はると）
  const r3 = (await http('POST', '/api/me/work/report', { day: wed, start: '20:00', end: '22:30', grade: '中1', subject: '英語' }, haru.cookie)).data;
  assert.equal((await http('PUT', `/api/admin/work/report/${r3.id}`, { hourly: 2000 }, owner)).status, 200);
  h = await get();
  assert.deepEqual(h.days.find(x => x.day === wed).slots.map(x => `${x.start}-${x.end}:${x.rate}`), ['20:00-22:30:2000']);
  // 入れない（消す）・先生は確認まちの報告だけ消せる
  const r4 = (await http('POST', '/api/me/work/report', { day: '2026-11-15', start: '10:00', end: '11:00', grade: '中1', subject: '英語' }, haru.cookie)).data;
  const r5 = (await http('POST', '/api/me/work/report', { day: '2026-11-22', start: '10:00', end: '11:00', grade: '中1', subject: '英語' }, haru.cookie)).data;
  assert.equal((await http('PUT', `/api/admin/work/report/${r4.id}`, { reject: true }, owner)).status, 200);
  assert.equal((await http('DELETE', `/api/me/work/report/${r5.id}`, null, haru.cookie)).status, 200);
  assert.equal((await http('DELETE', `/api/me/work/report/${r1.id}`, null, haru.cookie)).status, 400, '勤怠に入れた報告は消せない');
  h = await get();
  assert.equal(h.reports.length, 3);
  assert.equal(h.days.some(x => x.day === '2026-11-15'), false);
});

test('板書の写真：先生が自分の報告に1枚つける → オーナーと本人だけ見られる', async () => {
  const r = (await http('POST', '/api/me/work/report', { day: '2026-11-29', start: '10:00', end: '12:00', grade: '中1', subject: '英語' }, haru.cookie)).data;
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]);
  const up = (cookie, body = jpg, id = r.id) => fetch(`${base}/api/me/work/report/${id}/photo`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Cookie: cookie }, body }).then(x => x.status);
  assert.equal(await up(haru.cookie, Buffer.from('not a jpeg, just some text that is long enough to pass the size check......................................................')), 400);
  assert.equal(await up(aiju.cookie), 400, 'ほかの先生の報告にはつけられない');
  assert.equal(await up(haru.cookie), 200);
  const see = (cookie) => fetch(`${base}/api/work/report/${r.id}/photo`, { headers: { Cookie: cookie } }).then(async x => ({ status: x.status, len: (await x.arrayBuffer()).byteLength }));
  assert.deepEqual(await see(owner), { status: 200, len: jpg.length });
  assert.equal((await see(haru.cookie)).status, 200);
  assert.equal((await see(aiju.cookie)).status, 404);
  assert.equal((await see(stu.cookie)).status, 404);
  const h = (await http('GET', '/api/admin/work?month=2026-11', null, owner)).data.teachers.find(t => t.id === haru.id);
  assert.equal(h.reports.find(x => x.id === r.id).photo, true);
});
