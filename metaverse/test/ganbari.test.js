// がんばりの仕組みテスト：自習時間の数え方・修正・学年の木（平均）・ポイントと着せかえ・新年度・連続自習・目標・保護者レポート
process.env.DB_PATH = ':memory:';
const test = require('node:test');
const assert = require('node:assert');
const app = require('../server/server.js');
const G = require('../server/ganbari.js');
const { db } = require('../server/db.js');

let base, server;
test.before(async () => { server = app.createServer(); await new Promise(r => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.close(); setTimeout(() => process.exit(0), 200).unref(); });
async function http(method, path, body, cookie) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const sc = res.headers.get('set-cookie'); let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : cookie };
}
// 学期の中の日時（日本時間）
const C = () => G.getConfig();
const at = (day, hm = '19:00') => new Date(`${day}T${hm}:00+09:00`);
const T2 = () => C().terms[1]; // 2学期の初日
const fake = (u, extra = {}) => ({ id: u.id, user: { role: u.role || 'student' }, room: 'study', seat: '2,21', away: null, studyCam: true, ...extra });

let owner; const U = {};
test('準備：生徒（中1×2人、中2×1人、中3×0人）と先生', async () => {
  owner = (await http('POST', '/api/setup', { displayName: '三浦', loginId: 'owner', password: 'ownerpass1' })).cookie;
  const add = async (k, body) => {
    const r = await http('POST', '/api/admin/users', { password: 'password123', ...body, loginId: 'usr' + k, displayName: k }, owner);
    assert.equal(r.status, 201, k);
    U[k] = { id: r.data.user.id, role: body.role, grade: r.data.user.grade, cookie: (await http('POST', '/api/login', { loginId: 'usr' + k, password: 'password123' })).cookie };
  };
  await add('a1', { role: 'student', grade: '中1' }); await add('a2', { role: 'student', grade: '中1' });
  await add('b1', { role: 'student', grade: '中2' });
  await add('tch', { role: 'teacher', rooms: ['class1'] });
  assert.equal(U.a1.grade, '中1');
});

test('自習時間：条件を満たす生徒だけ1分ずつ数える', () => {
  const day = T2();
  const online = new Map([
    [1, fake(U.a1)],                                   // 数える
    [2, fake(U.a2, { seat: null })],                   // 座っていない → 数えない（初期設定）
    [3, fake(U.b1, { away: 'hidden' })],               // 離席 → 数えない
    [4, fake({ id: U.tch.id, role: 'teacher' }, { user: { role: 'teacher' } })], // 先生 → 数えない
  ]);
  const added = G.tick(online, { photosOn: false, date: at(day) });
  assert.deepEqual(added, [U.a1.id]);
  assert.equal(G.dayTotal(U.a1.id, day), 1);
});

test('勉強時間（全部）：ポイントの時間帯の外・上限のあとも数えて表示・🔥に使う（ポイントにはならない）', () => {
  const day = G.addDays(T2(), 40);
  assert.equal(G.setConfig({ window: { start: '18:00', end: '22:00' }, dailyCap: 10 }), null);
  const o = new Map([[1, fake(U.b1)]]);
  const r = G.tick(o, { date: at(day, '07:00') });
  assert.deepEqual(r, [], 'ポイントにはならない');
  assert.deepEqual(r.counted, [U.b1.id], '勉強時間には数える');
  for (let m = 0; m < 12; m++) G.tick(o, { date: at(day, `19:${String(m).padStart(2, '0')}`) });
  assert.equal(G.dayTotal(U.b1.id, day), 10, 'ポイントになる時間は上限まで');
  assert.equal(G.dayAll(U.b1.id, day), 13, '全部の時間は 朝1分＋夜12分');
  // 🔥：最低時間（中2は60分）を、時間帯の外の自習で満たしても続く
  const d1 = G.addDays(day, 1), d2 = G.addDays(day, 2);
  for (const d of [d1, d2]) for (let m = 0; m < 60; m++) G.tick(o, { date: at(d, `06:${String(m).padStart(2, '0')}`) });
  assert.equal(G.dayTotal(U.b1.id, d1), 0);
  assert.equal(G.streak(U.b1.id, at(d2, '23:00')), 2);
  // 前の設定にもどす
  db.prepare('DELETE FROM study_days WHERE user_id = ? AND day >= ?').run(U.b1.id, day);
});

test('授業の曜日：その曜日は🔥がとぎれない（管理画面で生徒ごとに登録）', async () => {
  const base0 = G.addDays(T2(), 60);
  // base0 から3日間：1日目と3日目だけ60分以上。2日目が授業の曜日なら、とぎれずに2日
  const d = [0, 1, 2].map(i => G.addDays(base0, i));
  for (const day of [d[0], d[2]]) db.prepare('INSERT OR REPLACE INTO study_days (user_id, day, auto_min, all_min) VALUES (?, ?, 0, 90)').run(U.b1.id, day);
  assert.equal(G.streak(U.b1.id, at(d[2], '23:00')), 1, '授業の曜日がないと、2日目でとぎれる');
  const wd = new Date(d[1] + 'T00:00:00Z').getUTCDay();
  assert.equal((await http('PATCH', `/api/admin/users/${U.b1.id}`, { classDays: [9] }, owner)).status, 400);
  const r = await http('PATCH', `/api/admin/users/${U.b1.id}`, { classDays: [wd] }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.user.classDays, [wd]);
  assert.equal(G.streak(U.b1.id, at(d[2], '23:00')), 2, '授業の曜日はとばしてつなげる');
  await http('PATCH', `/api/admin/users/${U.b1.id}`, { classDays: [] }, owner);
  db.prepare('DELETE FROM study_days WHERE user_id = ? AND day >= ?').run(U.b1.id, base0);
});

test('🔥がとぎれない日：オーナーが決めた期間（年末年始など）は、休んでも🔥が消えない', () => {
  // はじめから年末年始（12/31〜1/3）が入っている
  assert.deepEqual(G.getConfig().streakFree.map(f => [f.start, f.end]), [['2026-12-31', '2027-01-03']]);
  const base0 = G.addDays(T2(), 90);
  const d = [0, 1, 2, 3].map(i => G.addDays(base0, i));
  // 1日目と4日目だけ自習。2・3日目を休む
  for (const day of [d[0], d[3]]) db.prepare('INSERT OR REPLACE INTO study_days (user_id, day, auto_min, all_min) VALUES (?, ?, 0, 90)').run(U.b1.id, day);
  const isOff = (x) => require('../server/holidays').isHoliday(x);
  if (isOff(d[1]) || isOff(d[2])) return; // 祝日にあたったら、このテストはとばす
  assert.equal(G.streak(U.b1.id, at(d[3], '23:00')), 1, '決めていないと、とぎれる');
  assert.match(G.setConfig({ streakFree: [{ name: 'x', start: d[2], end: d[1] }] }), /正しくありません/);
  assert.equal(G.setConfig({ streakFree: [...G.getConfig().streakFree, { name: 'テスト休み', start: d[1], end: d[2] }] }), null);
  assert.equal(G.streak(U.b1.id, at(d[3], '23:00')), 2, '🔥がとぎれない日は、とばしてつなげる');
  // 休みの日に勉強したら、1日に数える
  db.prepare('INSERT OR REPLACE INTO study_days (user_id, day, auto_min, all_min) VALUES (?, ?, 0, 90)').run(U.b1.id, d[1]);
  assert.equal(G.streak(U.b1.id, at(d[3], '23:00')), 3);
  assert.equal(G.setConfig({ streakFree: [{ name: '年末年始', start: '2026-12-31', end: '2027-01-03' }] }), null);
  db.prepare('DELETE FROM study_days WHERE user_id = ? AND day >= ?').run(U.b1.id, base0);
});

test('🔥だけつなげる日（生徒ごと）：休んでも🔥は消えない。ポイントと自習時間はつかない。ほかの生徒には関係ない', async () => {
  const base0 = G.addDays(T2(), 160);
  const d = [0, 1, 2].map(i => G.addDays(base0, i));
  if (require('../server/holidays').isHoliday(d[1])) return;
  for (const day of [d[0], d[2]]) db.prepare('INSERT OR REPLACE INTO study_days (user_id, day, auto_min, all_min) VALUES (?, ?, 0, 90)').run(U.b1.id, day);
  for (const day of [d[0], d[2]]) db.prepare('INSERT OR REPLACE INTO study_days (user_id, day, auto_min, all_min) VALUES (?, ?, 0, 90)').run(U.a1.id, day);
  assert.equal(G.streak(U.b1.id, at(d[2], '23:00')), 1);
  const a0 = G.streak(U.a1.id, at(d[2], '23:00'));
  const p0 = G.points(U.b1.id, at(d[2], '23:00'));
  assert.equal((await http('PUT', `/api/admin/ganbari/students/${U.b1.id}/free-days/2026-13-99`, { on: true }, owner)).status, 400);
  const r = await http('PUT', `/api/admin/ganbari/students/${U.b1.id}/free-days/${d[1]}`, { on: true }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.ok(r.data.days.includes(d[1]));
  assert.equal(G.streak(U.b1.id, at(d[2], '23:00')), 2, 'この生徒は、とばしてつなげる');
  assert.equal(G.streak(U.a1.id, at(d[2], '23:00')), a0, 'ほかの生徒は変わらない');
  assert.deepEqual(G.points(U.b1.id, at(d[2], '23:00')), p0, 'ポイントは変わらない');
  assert.equal(G.dayAll(U.b1.id, d[1]), 0, '自習時間はつかない');
  assert.equal((await http('PUT', `/api/admin/ganbari/students/${U.b1.id}/free-days/${d[1]}`, { on: true }, U.b1.cookie || '')).status >= 400, true, '生徒は使えない');
  assert.equal((await http('PUT', `/api/admin/ganbari/students/${U.b1.id}/free-days/${d[1]}`, { on: false }, owner)).status, 200);
  assert.equal(G.streak(U.b1.id, at(d[2], '23:00')), 1);
  db.prepare('DELETE FROM study_days WHERE user_id IN (?, ?) AND day >= ?').run(U.b1.id, U.a1.id, base0);
});

test('自習時間：数える時間帯・1日の上限・カメラの条件はオーナーが決められる', () => {
  const day = T2();
  assert.equal(G.setConfig({ window: { start: '18:00', end: '22:00' }, dailyCap: 10, requireCamera: true }), null);
  const o = new Map([[1, fake(U.a1)]]);
  assert.deepEqual(G.tick(o, { date: at(day, '17:30') }), [], '時間帯の外');
  for (let m = 0; m < 9; m++) assert.equal(G.tick(o, { date: at(day, `19:${String(m).padStart(2, '0')}`) }).length, 1);
  assert.equal(G.dayTotal(U.a1.id, day), 10);
  assert.deepEqual(G.tick(o, { date: at(day, '19:30') }), [], '1日の上限（10分）');
  const day2 = G.addDays(day, 1);
  assert.deepEqual(G.tick(new Map([[1, fake(U.a1, { studyCam: false })]]), { photosOn: true, date: at(day2) }), [], '見守り写真オン・カメラオフ');
  assert.equal(G.tick(new Map([[1, fake(U.a1, { studyCam: false })]]), { photosOn: false, date: at(day2) }).length, 1, '見守り写真オフなら関係なし');
  assert.match(G.setConfig({ window: { start: '22:00', end: '18:00' } }), /時間帯/);
  assert.match(G.setConfig({ dailyCap: 0 }), /上限/);
  G.setConfig({ window: { start: '00:00', end: '24:00' }, dailyCap: 300, requireCamera: false });
});

test('自習時間の修正：オーナーが入れた値が優先される。設定はオーナーだけが変えられる', async () => {
  const day = T2();
  const r = await http('PUT', `/api/admin/ganbari/students/${U.a1.id}/days/${day}`, { minutes: 120 }, owner);
  assert.equal(r.status, 200);
  assert.equal(G.dayTotal(U.a1.id, day), 120);
  assert.equal((await http('PUT', `/api/admin/ganbari/students/${U.a1.id}/days/${day}`, { minutes: 120 }, U.tch.cookie)).status, 403);
  assert.equal((await http('PATCH', '/api/admin/ganbari/config', { dailyCap: 100 }, U.tch.cookie)).status, 403);
  assert.equal((await http('PUT', `/api/admin/ganbari/students/${U.a1.id}/days/${day}`, { minutes: 5000 }, owner)).status, 400);
  const days = (await http('GET', `/api/admin/ganbari/students/${U.a1.id}/days?from=${day}&to=${day}`, null, owner)).data.days;
  assert.equal(days[0].manual, 120); assert.equal(days[0].auto, 10);
});

test('学年の木：学年の「平均」時間で育つ（人数の差が出ない）', () => {
  const c = C();
  const day = c.terms[1];
  // 中1：a1=121分（120分に修正した日＋次の日の1分）・a2=0分 → 平均60.5分。中2：b1=600分 → 平均600分（10時間）
  G.setManual(U.b1.id, day, 600, null);
  const f = G.forest(at(day));
  const [t1, t2, t3] = f.trees;
  assert.equal(t1.students, 2); assert.equal(t1.avgMinutes, 61);
  assert.equal(t2.students, 1); assert.equal(t2.avgMinutes, 600);
  assert.equal(t3.students, 0); assert.equal(t3.avgMinutes, 0);
  assert.equal(t2.stageName, '若葉', '10時間 → 若葉（5時間以上）');
  assert.equal(t1.stageName, '芽');
  assert.equal(t2.nextHours, 15);
});

test('木の名前・学年・段階の時間はオーナーが変えられる', () => {
  assert.equal(G.setConfig({ trees: [{ name: '小学生の木', grades: ['小5', '小6'] }, { name: '中1・中2の木', grades: ['中1', '中2'] }, { name: '受験生の木', grades: ['中3'] }, { name: '高校生の木', grades: ['高1', '高2', '高3'] }, { name: '小学生の木', grades: ['小1', '小2', '小3', '小4', '小5', '小6'] }] }), null);
  const f = G.forest(at(C().terms[1]));
  assert.equal(f.trees[1].students, 3);
  assert.equal(f.trees[1].avgMinutes, 240, '(120+0+600)/3');
  assert.match(G.setConfig({ stages: [0, 5, 4, 30, 50, 80] }), /段階/);
  G.setConfig({ trees: [{ name: '中1の木', grades: ['中1'] }, { name: '中2の木', grades: ['中2'] }, { name: '中3の木', grades: ['中3'] }, { name: '高校生の木', grades: ['高1', '高2', '高3'] }, { name: '小学生の木', grades: ['小1', '小2', '小3', '小4', '小5', '小6'] }] });
});

test('ポイント：今年度の自習時間で増え、買うと減る。足りないときは買えない', () => {
  const now = at(G.addDays(C().terms[1], 2));
  // a1：今年度 120分（修正）＋1分（2日目） → 10分で1ポイント → 12ポイント
  const p = G.points(U.a1.id, now);
  assert.equal(p.earned, 12);
  assert.match(G.buy(U.a1.id, 'crown', now), /ポイントが足りません/);
  assert.equal(G.buy(U.a1.id, 'nothing', now), 'そのアイテムはありません');
  G.setManual(U.a1.id, G.addDays(C().terms[1], 1), 600, null); // +600分 → 72ポイント
  assert.equal(G.buy(U.a1.id, 'cat', now), null);
  assert.equal(G.points(U.a1.id, now).balance, 72 - 60);
  assert.equal(G.buy(U.a1.id, 'cat', now), 'もう持っています');
  assert.equal(G.buy(U.a1.id, 'santa', now), 'そのアイテムはありません', '季節限定アイテムはなくなった');
});

test('生徒の勉強時間のくわしい内容：オーナーと先生（個別対応）だけ見られる', async () => {
  const r = await http('GET', `/api/admin/ganbari/students/${U.a1.id}/detail`, null, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  for (const k of ['today', 'week', 'year']) assert.ok(Number.isInteger(r.data[k].all) && Number.isInteger(r.data[k].point), k);
  assert.equal(r.data.days.length, 14);
  assert.ok(r.data.points && Number.isInteger(r.data.points.balance));
  assert.equal((await http('GET', `/api/admin/ganbari/students/${U.a1.id}/detail`, null, U.a1.cookie)).status, 403, '生徒は見られない');
  assert.equal((await http('GET', '/api/admin/ganbari/students/999999/detail', null, owner)).status, 404);
});

test('着せかえ：持っているものだけつけられる', async () => {
  assert.equal(G.equip(U.a1.id, 'pet', 'dog'), 'まだ持っています'.replace('持っています', '持っていません'));
  assert.equal(G.equip(U.a1.id, 'head', 'cat'), 'そのアイテムはここにはつけられません');
  assert.equal(G.equip(U.a1.id, 'pet', 'cat'), null);
  assert.equal(G.getEquip(U.a1.id).pet, '🐱');
  assert.equal(G.getEquip(U.a1.id).ids.pet, 'cat');
  // API からも：先生は買えない
  assert.equal((await http('POST', '/api/me/shop/buy', { item: 'cap' }, U.tch.cookie)).status, 403);
  const me = (await http('GET', '/api/me/ganbari', null, U.a1.cookie)).data;
  assert.equal(me.equip.pet, '🐱');
  assert.ok(me.shop.find(i => i.id === 'cat').owned);
});

test('連続自習の🔥：1日の最低時間（初期90分）を続けた日数', () => {
  assert.equal(C().streakMin, 90);
  G.setConfig({ streakByGrade: {} }); // 学年別をなしにして、ふつうの最低時間（90分）でたしかめる
  const d0 = C().terms[2]; // 3学期の初日を「今日」とする
  for (let i = 1; i <= 3; i++) G.setManual(U.a2.id, G.addDays(d0, -i), 95, null);
  G.setManual(U.a2.id, G.addDays(d0, -4), 60, null); // 90分に足りない日で途切れる
  assert.equal(G.streak(U.a2.id, at(d0)), 3, '今日はまだでも、昨日まで3日続いている');
  G.setManual(U.a2.id, d0, 89, null);
  assert.equal(G.streak(U.a2.id, at(d0)), 3, '今日は89分なのでまだ数えない');
  G.setManual(U.a2.id, d0, 90, null);
  assert.equal(G.streak(U.a2.id, at(d0)), 4);
  G.setConfig({ streakByGrade: { '中1': 45, '中2': 60, '中3': 90 } });
});

test('連続自習🔥の最低時間は学年別（中1:45分・中2:60分・中3:90分）', () => {
  const c = C();
  assert.deepEqual(c.streakByGrade, { '中1': 45, '中2': 60, '中3': 90 });
  const d0 = G.addDays(c.terms[2], 20);
  // a1 は中1、b1 は中2
  for (let i = 1; i <= 2; i++) { G.setManual(U.a1.id, G.addDays(d0, -i), 50, null); G.setManual(U.b1.id, G.addDays(d0, -i), 50, null); }
  assert.equal(G.streak(U.a1.id, at(d0)), 2, '中1は45分でよい');
  assert.equal(G.streak(U.b1.id, at(d0)), 0, '中2は60分いる');
  assert.equal(G.setConfig({ streakByGrade: { '中1': 45, '中2': 50, '中3': 90 } }), null);
  assert.equal(G.streak(U.b1.id, at(d0)), 2, 'オーナーが変えられる');
  assert.match(G.setConfig({ streakByGrade: { '中2': 0 } }), /1〜600分/);
  assert.match(G.setConfig({ streakByGrade: { '大1': 30 } }), /学年/);
  G.setConfig({ streakByGrade: { '中1': 45, '中2': 60, '中3': 90 } });
});

test('曜日ごとの数え方：数える曜日・時間帯・上限を曜日で変えられる。お休みの曜日は🔥が途切れない', () => {
  const base = G.addDays(C().terms[2], 50); // 祝日（2/11など）をさけた日
  const wd = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
  const day = base, offDay = G.addDays(base, 1); // 曜日のちがう2日
  const weekly = Array.from({ length: 7 }, () => ({ on: true, start: '00:00', end: '24:00', cap: 300 }));
  weekly[wd(day)] = { on: true, start: '18:00', end: '21:00', cap: 10 };
  weekly[wd(offDay)] = { on: false, start: '00:00', end: '24:00', cap: 300 };
  assert.equal(G.setConfig({ weekly, holidaySat: false, vacationSat: false }), null); // この日付が祝日でも曜日どおりに
  assert.equal(G.ruleFor(offDay).on, false);
  const o = new Map([[1, fake(U.b1)]]);
  assert.deepEqual(G.tick(o, { date: at(day, '17:00') }), [], 'その曜日の時間帯の外');
  for (let m = 0; m < 10; m++) G.tick(o, { date: at(day, `18:${String(m).padStart(2, '0')}`) });
  assert.equal(G.dayTotal(U.b1.id, day), 10);
  assert.deepEqual(G.tick(o, { date: at(day, '18:30') }), [], 'その曜日の上限');
  assert.deepEqual(G.tick(o, { date: at(offDay, '19:00') }), [], '数えない曜日');
  // 🔥：お休みの曜日はとばす
  const d2 = G.addDays(offDay, 1);
  G.setManual(U.b1.id, day, 95, null); G.setManual(U.b1.id, d2, 95, null);
  assert.equal(G.streak(U.b1.id, at(d2)), 2, 'お休みの曜日をはさんでも続く');
  assert.match(G.setConfig({ weekly: weekly.map(w => ({ ...w, on: false })) }), /1つ以上/);
  assert.match(G.setConfig({ weekly: weekly.map(w => ({ ...w, start: '22:00', end: '18:00' })) }), /時間帯/);
  assert.match(G.setConfig({ weekly: [] }), /7つ/);
  assert.equal(G.setConfig({ weekly: null }), null);
  assert.equal(G.ruleFor(offDay).on, true, '毎日同じ設定にもどせる');
  assert.equal(G.streak(U.b1.id, at(d2)), 1, '毎日数えるなら、その日で途切れる');
});

test('朝と夜の2つの時間帯で数えられる（毎日同じ設定・曜日ごとの設定）', () => {
  const day = G.addDays(C().terms[2], 60);
  assert.equal(G.setConfig({ window: { start: '06:00', end: '08:00' }, window2: { start: '19:00', end: '22:00' } }), null);
  const o = new Map([[1, fake(U.a2)]]);
  assert.equal(G.tick(o, { date: at(day, '06:30') }).length, 1, '朝');
  assert.deepEqual(G.tick(o, { date: at(day, '12:00') }), [], '昼は数えない');
  assert.equal(G.tick(o, { date: at(day, '21:59') }).length, 1, '夜');
  assert.deepEqual(G.tick(o, { date: at(day, '22:00') }), [], '夜の終わり');
  assert.match(G.setConfig({ window: { start: '06:00', end: '20:00' }, window2: { start: '19:00', end: '22:00' } }), /1つ目が終わってから/);
  assert.equal(G.setConfig({ window: { start: '00:00', end: '24:00' }, window2: null }), null);
  assert.equal(G.ruleFor(day).windows.length, 1);
  // 曜日ごと：その曜日だけ朝と夜
  const wd = new Date(day + 'T00:00:00Z').getUTCDay();
  const weekly = Array.from({ length: 7 }, () => ({ on: true, start: '00:00', end: '24:00', cap: 300 }));
  weekly[wd] = { on: true, start: '05:30', end: '07:00', start2: '20:00', end2: '23:00', cap: 300 };
  assert.equal(G.setConfig({ weekly }), null);
  assert.deepEqual(G.ruleFor(day).windows, [{ start: '05:30', end: '07:00' }, { start: '20:00', end: '23:00' }]);
  assert.deepEqual(G.tick(o, { date: at(day, '19:00') }), [], 'その曜日の夜の前');
  assert.equal(G.tick(o, { date: at(day, '20:15') }).length, 1);
  weekly[wd] = { ...weekly[wd], start2: '06:00', end2: '09:00' };
  assert.match(G.setConfig({ weekly }), /1つ目が終わってから/);
  assert.equal(G.setConfig({ weekly: null }), null);
});

test('着せかえ：6種類（帽子・洋服・眼鏡・杖や剣・ペット・着ぐるみ）があり、値段に差がある', () => {
  const slots = new Set(G.SHOP.map(i => i.slot));
  for (const sl of ['head', 'clothes', 'face', 'hand', 'pet', 'costume']) assert.ok(slots.has(sl), sl);
  const prices = G.SHOP.map(i => i.price);
  assert.ok(Math.min(...prices) <= 30 && Math.max(...prices) >= 250);
  const now = at(G.addDays(C().terms[1], 3));
  G.setManual(U.b1.id, G.addDays(C().terms[1], 1), 1440, null); // ポイントを増やす（合計 600+1440×2 分 → 348pt）
  G.setManual(U.b1.id, G.addDays(C().terms[1], 2), 1440, null);
  assert.equal(G.buy(U.b1.id, 'k_bear', now), null);
  assert.equal(G.buy(U.b1.id, 'wand', now), null);
  assert.equal(G.buy(U.b1.id, 'tuxedo', now), null);
  assert.equal(G.equip(U.b1.id, 'costume', 'k_bear', now), null);
  assert.equal(G.equip(U.b1.id, 'hand', 'wand', now), null);
  assert.equal(G.equip(U.b1.id, 'clothes', 'tuxedo', now), null);
  const e = G.getEquip(U.b1.id, { date: now });
  assert.equal(e.costume, 'bear'); assert.equal(e.hand, '🪄'); assert.equal(e.clothes, 'tuxedo');
});

test('着せかえ期間：管理画面で決めた期間だけ、買える・つけかえられる。つけたアイテムは期間の外もそのまま見える', async () => {
  const t2 = C().terms[1];
  const start = G.addDays(t2, 10), end = G.addDays(t2, 20);
  assert.match(G.setConfig({ dressup: { mode: 'periods', periods: [] } }), /1つ以上/);
  assert.match(G.setConfig({ dressup: { mode: 'periods', periods: [{ name: 'x', start: end, end: start }] } }), /日付/);
  assert.equal((await http('PATCH', '/api/admin/ganbari/config', { dressup: { mode: 'periods', periods: [{ name: '冬休み', start, end }] } }, owner)).status, 200);
  const before = at(G.addDays(start, -1)), during = at(G.addDays(start, 1)), after = at(G.addDays(end, 1));
  assert.equal(G.dressupOpen(before), false);
  assert.equal(G.dressupOpen(during), true);
  assert.equal(G.dressupOpen(after), false);
  assert.equal(G.getEquip(U.b1.id, { date: before }).costume, 'bear', '期間外も、つけたまま見える');
  assert.equal(G.getEquip(U.b1.id, { date: after }).costume, 'bear', '期間が終わっても見える');
  assert.equal(G.getEquip(U.b1.id, { date: during }).costume, 'bear', '期間中は見える');
  assert.equal(G.getEquip(U.b1.id, { date: before, ignorePeriod: true }).ids.costume, 'k_bear', '持っているものは消えない');
  assert.match(G.buy(U.b1.id, 'cap', after), /着せかえ期間ではありません/);
  assert.match(G.equip(U.b1.id, 'head', null, after), /着せかえ期間ではありません/);
  // お店では買えない特別なアイテムは、期間の外でもその場でつけられて、見える
  db.prepare("INSERT INTO shop_owned (user_id, item, year_start, price, bought_at) VALUES (?, 'bday_cake', ?, 0, '')").run(U.b1.id, C().yearStart);
  assert.equal(G.equip(U.b1.id, 'head', 'bday_cake', after), null);
  assert.equal(G.getEquip(U.b1.id, { date: after }).head, '🎂', '特別なアイテムは期間外でも見える');
  assert.equal(G.getEquip(U.b1.id, { date: after }).costume, 'bear', 'ふつうのアイテムも期間外につけたまま見える');
  assert.equal(G.equip(U.b1.id, 'head', null, after), null, '特別なアイテムははずせる');
  G.setConfig({ dressup: { mode: 'always', periods: [] } });
});

test('季節の飾り：1年中なにかの飾りがある（23こ）。オン/オフできる', () => {
  const y = Number(C().yearStart.slice(0, 4));
  const ev = (md) => (G.currentEvent(at(`${y}-${md}`)) || {}).name || null;
  assert.equal(G.EVENTS.length, 23);
  assert.equal(ev('01-03'), 'お正月'); assert.equal(ev('01-20'), '冬・雪'); assert.equal(ev('02-03'), '節分');
  assert.equal(ev('02-10'), 'バレンタイン'); assert.equal(ev('02-20'), 'ひな祭り'); assert.equal(ev('03-03'), 'ひな祭り');
  assert.equal(ev('03-14'), 'ホワイトデー'); assert.equal(ev('03-15'), '卒業式'); assert.equal(ev('04-05'), '入学式');
  assert.equal(ev('05-05'), 'こどもの日'); assert.equal(ev('06-15'), 'あじさい・梅雨'); assert.equal(ev('07-07'), '七夕');
  assert.equal(ev('08-15'), '夏祭り・花火'); assert.equal(ev('09-20'), 'お月見'); assert.equal(ev('10-31'), 'ハロウィン');
  assert.equal(ev('11-20'), '秋の収穫祭'); assert.equal(ev('12-24'), 'クリスマス'); assert.equal(ev('12-31'), 'お正月準備');
  // うるう年の2/29 もふくめて、すきまの日がない
  for (let d = new Date(Date.UTC(2028, 0, 1)); d.getUTCFullYear() === 2028; d.setUTCDate(d.getUTCDate() + 1)) {
    const md = d.toISOString().slice(5, 10);
    assert.equal(G.EVENTS.filter(e => md >= e.from && md <= e.to).length, 1, md);
  }
  G.setConfig({ events: { christmas: false } });
  assert.equal(ev('12-24'), null);
  G.setConfig({ events: {} });
  assert.equal(ev('12-24'), 'クリスマス');
});

test('目標の短冊：先生が確認してから木に飾られ、達成すると⭐になる', async () => {
  const r = await http('POST', '/api/me/goal', { text: '英単語を毎日20個覚える<script>' }, U.a1.cookie);
  assert.equal(r.status, 200);
  assert.equal(r.data.goal.status, 'pending');
  assert.ok(!/[<>]/.test(r.data.goal.text));
  const tree = () => G.forest().trees.find(t => t.name === '中1の木');
  assert.equal(tree().goals.length, 0, '確認前は飾られない');
  assert.equal((await http('GET', '/api/admin/ganbari/goals', null, U.a2.cookie)).status, 403, '生徒は確認できない');
  const list = (await http('GET', '/api/admin/ganbari/goals', null, U.tch.cookie)).data.goals;
  const g = list.find(x => x.name === 'a1');
  assert.equal((await http('POST', `/api/admin/ganbari/goals/${g.id}/review`, { action: 'approve' }, U.tch.cookie)).status, 200);
  assert.equal(tree().goals.length, 1);
  assert.equal(tree().goals[0].achieved, false);
  await http('POST', `/api/admin/ganbari/goals/${g.id}/review`, { action: 'achieved' }, owner);
  assert.equal(tree().goals[0].achieved, true);
  assert.equal((await http('POST', '/api/me/goal', { text: '別の目標' }, U.a1.cookie)).status, 400, '達成した目標は変えられない');
});

test('保護者レポート：オーナーがリンクを作り、リンクを知っている人だけ1人分を見られる', async () => {
  const term = G.termOf(G.jst().day);
  assert.equal((await http('POST', '/api/admin/ganbari/reports', { termKey: term.key, userId: U.a1.id }, U.tch.cookie)).status, 403);
  const r = await http('POST', '/api/admin/ganbari/reports', { termKey: term.key, userId: U.a1.id, comment: 'よくがんばりました！' }, owner);
  assert.equal(r.status, 200);
  const token = r.data.reports[0].path.split('#')[1];
  const d = (await http('POST', '/api/report-data', { token })).data; // ログインなし
  assert.equal(d.name, 'a1'); assert.equal(d.grade, '中1');
  assert.equal(d.comment, 'よくがんばりました！');
  assert.equal(d.goal.achieved, true);
  assert.equal(d.equip.pet, '🐱');
  assert.equal(d.tree.name, '中1の木');
  assert.ok(typeof d.totalMinutes === 'number');
  assert.equal((await http('POST', '/api/report-data', { token: 'x'.repeat(32) })).status, 404, 'まちがったリンク');
  db.prepare("UPDATE report_links SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  assert.equal((await http('POST', '/api/report-data', { token })).status, 404, '期限切れ');
  const all = await http('POST', '/api/admin/ganbari/reports', { termKey: term.key, all: true }, owner);
  assert.equal(all.data.reports.length, 3, '全員分まとめて作れる');
});

test('新年度：ポイントと着せかえは引きつぎ、学年を1つ上げられる', async () => {
  const c = C();
  const before = { pt: G.points(U.a1.id).balance, owned: G.owned(U.a1.id), pet: G.getEquip(U.a1.id, { ignorePeriod: true }).ids.pet };
  assert.ok(before.owned.length >= 1 && before.pet, '前の年度にアイテムを持っている');
  const y = Number(c.yearStart.slice(0, 4)) + 1;
  assert.equal((await http('POST', '/api/admin/ganbari/new-year', { terms: [`${y}-04-01`, `${y}-09-01`, `${y + 1}-01-01`], promote: true }, U.tch.cookie)).status, 403);
  const r = await http('POST', '/api/admin/ganbari/new-year', { terms: [`${y}-04-01`, `${y}-09-01`, `${y + 1}-01-01`], promote: true }, owner);
  assert.equal(r.status, 200);
  const later = at(`${y}-05-01`);
  assert.ok(G.points(U.a1.id, later).balance >= before.pt, 'ポイントは0にもどらない');
  assert.deepEqual(G.owned(U.a1.id), before.owned, 'アイテムも持ったまま');
  assert.equal(G.getEquip(U.a1.id, { ignorePeriod: true }).ids.pet, before.pet, 'つけたまま');
  assert.equal(G.buy(U.a1.id, before.owned[0], later), 'もう持っています', '同じアイテムは二度買えない');
  assert.equal(G.points(U.a1.id, later).yearMinutes, 0, '今年度の自習時間は新しく数える');
  assert.equal(db.prepare('SELECT grade FROM users WHERE id = ?').get(U.a1.id).grade, '中2');
  assert.equal(db.prepare('SELECT grade FROM users WHERE id = ?').get(U.b1.id).grade, '中3');
  assert.match((await http('POST', '/api/admin/ganbari/new-year', { terms: [`${y}-04-01`, `${y}-09-01`, `${y + 1}-01-01`] }, owner)).data.error, /後にして/);
});

test('髪型：お店で買ってつけられる（hair の場所）。小学生ショップにもある', () => {
  const G2 = require('../server/ganbari.js');
  assert.ok(G2.SLOTS.includes('hair'));
  const hairs = G2.SHOP.filter(i => i.slot === 'hair').map(i => i.id);
  for (const id of ['h_spiky', 'h_regent', 'h_pony']) assert.ok(hairs.includes(id), id);
  assert.ok(G2.getConfig().esItems.includes('h_pony') && !G2.getConfig().esItems.includes('h_regent'));
});

test('足す分：＋120分しても、そのあとの自習はふえ続ける（マイナスもできる・上限は自動の分だけで判断）', () => {
  const day = G.addDays(C().terms[2], 70);
  assert.equal(G.setConfig({ window: { start: '00:00', end: '24:00' }, window2: null, weekly: null, dailyCap: 300 }), null);
  const o = new Map([[1, fake(U.a2)]]);
  for (let m = 0; m < 5; m++) G.tick(o, { date: at(day, `10:0${m}`) });
  assert.equal(G.dayTotal(U.a2.id, day), 5);
  assert.equal(G.setAdjust(U.a2.id, day, 120, null), null);
  assert.equal(G.dayTotal(U.a2.id, day), 125);
  assert.equal(G.dayAll(U.a2.id, day), 125);
  G.tick(o, { date: at(day, '10:10') });
  assert.equal(G.dayTotal(U.a2.id, day), 126, '足したあとも自動でふえる');
  assert.equal(G.setAdjust(U.a2.id, day, -200, null), null);
  assert.equal(G.dayTotal(U.a2.id, day), 0, 'マイナスでも0より下にはならない');
  assert.match(G.setAdjust(U.a2.id, day, 2000, null), /1440/);
  assert.equal(G.setAdjust(U.a2.id, day, 0, null), null);
});
