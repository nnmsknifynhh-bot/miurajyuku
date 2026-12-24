// 🧾 先生の勤怠と給料（オーナーだけが入力・確定。先生は自分の分を見るだけ）
// しくみ：先生ごとの「時間割（曜日と時間）」と「時給」を登録 → 毎月のカレンダーに自動で入る。
// ちがう日だけオーナーが直す（休み・代わりの先生・時間を変える・日を足す）。塾のお休みは「休校」。
// 計算：勤務時間（分）× 時給 ÷ 60（1分単位。月の合計で1円未満を四捨五入）
const { db, now, audit } = require('./db');
const { isHoliday } = require('./holidays');

db.exec(`
CREATE TABLE IF NOT EXISTS work_teachers (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, hourly INTEGER NOT NULL, schedule TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS work_days (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, status TEXT NOT NULL, start TEXT, end TEXT, sub_for INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, day));
CREATE TABLE IF NOT EXISTS work_closed (day TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS work_months (month TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, minutes INTEGER NOT NULL, amount INTEGER NOT NULL, hourly INTEGER NOT NULL, detail TEXT NOT NULL, confirmed_at TEXT NOT NULL, by_user INTEGER, PRIMARY KEY (month, user_id));
`);
// その日だけの時給（手入力。空ならいつもの時給）
if (!db.prepare('PRAGMA table_info(work_days)').all().some(c => c.name === 'hourly')) db.exec('ALTER TABLE work_days ADD COLUMN hourly INTEGER');
// 1日に時間を2つ以上（例：9:00〜12:00 と 13:00〜16:00）。[{ start, end, hourly }]。空なら start・end・hourly の1つだけ
if (!db.prepare('PRAGMA table_info(work_days)').all().some(c => c.name === 'slots')) db.exec('ALTER TABLE work_days ADD COLUMN slots TEXT');

// 🧑‍🏫 講師室：先生が入ったときに入れる授業の報告（日時・学年・科目）。オーナーが時給を入れて勤怠に入れる
db.exec(`
CREATE TABLE IF NOT EXISTS work_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, grade TEXT, subject TEXT, status TEXT NOT NULL DEFAULT 'pending', hourly INTEGER, created_at TEXT NOT NULL, decided_at TEXT, decided_by INTEGER);
CREATE INDEX IF NOT EXISTS idx_work_reports_user ON work_reports(user_id, day);
CREATE TABLE IF NOT EXISTS work_report_photos (report_id INTEGER PRIMARY KEY REFERENCES work_reports(id) ON DELETE CASCADE, jpg BLOB NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS work_lesson_defaults (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, grade TEXT, subject TEXT, updated_at TEXT NOT NULL);
`);

const RE_DAY = /^\d{4}-\d{2}-\d{2}$/, RE_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/, RE_HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const weekdayOf = (day) => new Date(day + 'T00:00:00Z').getUTCDay();
const toMin = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
const span = (s, e) => Math.max(0, toMin(e) - toMin(s));
const daysOfMonth = (month) => { const [y, m] = month.split('-').map(Number); const n = new Date(Date.UTC(y, m, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`); };
const teacherRow = (id) => db.prepare("SELECT id, display_name AS name FROM users WHERE id = ? AND role = 'teacher'").get(id);
const parse = (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } };

function settingOf(userId) {
  const r = db.prepare('SELECT * FROM work_teachers WHERE user_id = ?').get(userId);
  return r ? { hourly: r.hourly, schedule: parse(r.schedule, []) } : null;
}
/** 時給と時間割（[{ days:[0-6], start, end }]）をたしかめて保存 */
function setTeacher(userId, b, actorId) {
  const t = teacherRow(userId); if (!t) return { error: '先生が見つかりません' };
  const hourly = Number(b.hourly);
  if (!Number.isInteger(hourly) || hourly < 0 || hourly > 100000) return { error: '時給は0〜100000円の整数にしてください' };
  const schedule = [];
  for (const s of (Array.isArray(b.schedule) ? b.schedule : []).slice(0, 10)) {
    const days = [...new Set((s.days || []).map(Number))].sort();
    if (!days.length && !s.start && !s.end) continue;
    if (!days.length || !days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)) return { error: '曜日をえらんでください' };
    if (!RE_HM.test(s.start || '') || !RE_HM.test(s.end || '') || s.start >= s.end) return { error: '時間が正しくありません（例：20:00〜22:00）' };
    // 曜日ごとの時給（空なら、ふだんの時給）
    const h = s.hourly === '' || s.hourly == null ? null : Number(s.hourly);
    if (h !== null && (!Number.isInteger(h) || h < 0 || h > 100000)) return { error: '曜日ごとの時給は0〜100000円の整数にしてください' };
    schedule.push(h !== null ? { days, start: s.start, end: s.end, hourly: h } : { days, start: s.start, end: s.end });
  }
  db.prepare('INSERT INTO work_teachers (user_id, hourly, schedule, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET hourly = excluded.hourly, schedule = excluded.schedule, updated_at = excluded.updated_at')
    .run(userId, hourly, JSON.stringify(schedule), now());
  audit(actorId, 'work.teacher', t.name, { hourly, schedule });
  return { ok: true };
}
const closedSet = (month) => new Set(db.prepare('SELECT day FROM work_closed WHERE day LIKE ?').all(month + '-%').map(r => r.day));
const confirmedOf = (month, userId) => db.prepare('SELECT * FROM work_months WHERE month = ? AND user_id = ?').get(month, userId);
// その日の時間割（同じ日に2つあれば、つなげて返す）
const scheduledOn = (st, day) => (st ? st.schedule.filter(s => s.days.includes(weekdayOf(day))) : []);
// その日の時給：その曜日の時間割に時給があればそれ、なければ、ふだんの時給
const rateOn = (st, day) => { if (!st) return 0; const s = scheduledOn(st, day).find(x => x.hourly != null) || st.schedule.find(x => x.hourly != null && x.days.includes(weekdayOf(day))); return s ? s.hourly : st.hourly; };

const slotsOf = (r) => { const a = r.slots ? parse(r.slots, null) : null; return Array.isArray(a) && a.length ? a : [{ start: r.start, end: r.end, hourly: r.hourly }]; };
/** 時間（1〜5つ）をたしかめる：[{ start, end, hourly }]。重なりはだめ。時間の順にならべる */
function checkSlots(list) {
  if (!Array.isArray(list) || !list.length || list.length > 5) return { error: '時間は1〜5つまでです' };
  const out = [];
  for (const x of list) {
    if (!RE_HM.test(x.start || '') || !RE_HM.test(x.end || '') || x.start >= x.end) return { error: '時間が正しくありません（例：20:00〜22:30）' };
    const h = x.hourly === '' || x.hourly == null ? null : Number(x.hourly);
    if (h !== null && (!Number.isInteger(h) || h < 0 || h > 100000)) return { error: '時給は0〜100000円の整数にしてください' };
    out.push({ start: x.start, end: x.end, hourly: h });
  }
  out.sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 1; i < out.length; i++) if (out[i].start < out[i - 1].end) return { error: `時間が重なっています（${out[i - 1].start}〜${out[i - 1].end} と ${out[i].start}〜${out[i].end}）` };
  return { slots: out };
}
const cleanTxt = (s, n = 20) => { const v = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n); return v || null; };
/** 先生の「ふだんの学年・科目」（講師室で報告するときに、はじめから入っている） */
function lessonDefault(userId) {
  const r = db.prepare('SELECT grade, subject FROM work_lesson_defaults WHERE user_id = ?').get(userId);
  return r ? { grade: r.grade || '', subject: r.subject || '' } : { grade: '', subject: '' };
}
function setLessonDefault(userId, b) {
  db.prepare('INSERT INTO work_lesson_defaults (user_id, grade, subject, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET grade = excluded.grade, subject = excluded.subject, updated_at = excluded.updated_at')
    .run(userId, cleanTxt(b && b.grade), cleanTxt(b && b.subject), now());
}
// 📸 板書の写真：報告1つに1枚（小さくした JPEG）。45日たったら自動で消す
const PHOTO_DAYS = 45;
const hasPhoto = (id) => !!db.prepare('SELECT 1 FROM work_report_photos WHERE report_id = ?').get(id);
function setReportPhoto(user, id, buf) {
  const r = db.prepare('SELECT * FROM work_reports WHERE id = ? AND user_id = ?').get(id, user.id);
  if (!r || r.status === 'rejected') return { error: '報告が見つかりません' };
  if (!Buffer.isBuffer(buf) || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) return { error: '写真が正しくありません' };
  db.prepare('INSERT INTO work_report_photos (report_id, jpg, created_at) VALUES (?, ?, ?) ON CONFLICT(report_id) DO UPDATE SET jpg = excluded.jpg, created_at = excluded.created_at').run(id, buf, now());
  return { ok: true };
}
/** 写真を見る：オーナーと、その報告の先生だけ */
function reportPhoto(user, id) {
  const r = db.prepare('SELECT user_id FROM work_reports WHERE id = ?').get(id);
  if (!r || !(user.role === 'owner' || r.user_id === user.id)) return null;
  const p = db.prepare('SELECT jpg FROM work_report_photos WHERE report_id = ?').get(id);
  return p ? Buffer.from(p.jpg) : null;
}
function cleanupPhotos() {
  db.prepare('DELETE FROM work_report_photos WHERE created_at < ?').run(new Date(Date.now() - PHOTO_DAYS * 86400e3).toISOString());
}
cleanupPhotos(); setInterval(() => require('./tenancy').eachTenant(cleanupPhotos, '板書の写真の整理'), 6 * 3600e3).unref();
const reportView = (r) => ({ photo: hasPhoto(r.id), id: r.id, day: r.day, weekday: WD[weekdayOf(r.day)], start: r.start, end: r.end, minutes: span(r.start, r.end), grade: r.grade || '', subject: r.subject || '', status: r.status, hourly: r.hourly, createdAt: r.created_at });
/** 先生が講師室で授業の報告を入れる（日時・学年・科目） */
function addReport(user, b) {
  if (!user || user.role !== 'teacher') return { error: '先生だけが報告できます' };
  const day = String(b.day || '');
  if (!RE_DAY.test(day)) return { error: '日付が正しくありません' };
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  if (day > today) return { error: '先の日の報告はできません' };
  if (!RE_HM.test(b.start || '') || !RE_HM.test(b.end || '') || b.start >= b.end) return { error: '時間が正しくありません（例：20:00〜22:00）' };
  const grade = cleanTxt(b.grade), subject = cleanTxt(b.subject);
  if (!grade) return { error: '学年を入れてください' };
  if (!subject) return { error: '科目を入れてください' };
  if (confirmedOf(day.slice(0, 7), user.id)) return { error: 'この月の勤怠はもう確定しています。オーナーに伝えてください' };
  for (const r of db.prepare("SELECT start, end FROM work_reports WHERE user_id = ? AND day = ? AND status != 'rejected'").all(user.id, day)) {
    if (b.start < r.end && r.start < b.end) return { error: `同じ日の ${r.start}〜${r.end} の報告と時間が重なっています` };
  }
  const id = db.prepare('INSERT INTO work_reports (user_id, day, start, end, grade, subject, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(user.id, day, b.start, b.end, grade, subject, now()).lastInsertRowid;
  return { ok: true, id: Number(id) };
}
const reportsOf = (userId, month) => db.prepare("SELECT * FROM work_reports WHERE user_id = ? AND day LIKE ? AND status != 'rejected' ORDER BY day, start").all(userId, month + '-%').map(reportView);
/** 先生：まだ確認されていない自分の報告を消す */
function deleteMyReport(user, id) {
  const r = db.prepare('SELECT * FROM work_reports WHERE id = ? AND user_id = ?').get(id, user.id);
  if (!r) return { error: '報告が見つかりません' };
  if (r.status !== 'pending') return { error: 'オーナーが確認ずみの報告は消せません' };
  db.prepare('DELETE FROM work_report_photos WHERE report_id = ?').run(id);
  db.prepare('DELETE FROM work_reports WHERE id = ?').run(id);
  return { ok: true };
}
/**
 * オーナー：報告をたしかめて、時給を入れて勤怠に入れる（その日の時間に足す。重なる時間は報告の時間に入れかえる）
 * reject なら、勤怠に入れない
 */
function decideReport(id, b, actorId) {
  const r = db.prepare('SELECT * FROM work_reports WHERE id = ?').get(id);
  if (!r) return { error: '報告が見つかりません' };
  const t = teacherRow(r.user_id); if (!t) return { error: '先生が見つかりません' };
  if (b.reject) {
    if (r.status === 'approved') return { error: '勤怠に入れた報告です。日付を押して直してください' };
    db.prepare("UPDATE work_reports SET status = 'rejected', decided_at = ?, decided_by = ? WHERE id = ?").run(now(), actorId, id);
    db.prepare('DELETE FROM work_report_photos WHERE report_id = ?').run(id);
    audit(actorId, 'work.report_rejected', t.name, { day: r.day });
    return { ok: true };
  }
  const hr = b.hourly === '' || b.hourly == null ? null : Number(b.hourly);
  if (hr !== null && (!Number.isInteger(hr) || hr < 0 || hr > 100000)) return { error: '時給は0〜100000円の整数にしてください' };
  const tm = teacherMonth(r.user_id, r.day.slice(0, 7));
  const d = tm.days.find(x => x.day === r.day);
  const keep = d && d.slots && (d.status === 'normal' || d.status === 'custom' || d.status === 'extra') ? d.slots.filter(x => !(x.start < r.end && r.start < x.end)) : [];
  const res = setDay({ userId: r.user_id, day: r.day, status: 'custom', slots: [...keep.map(x => ({ start: x.start, end: x.end, hourly: x.hourly })), { start: r.start, end: r.end, hourly: hr }] }, actorId);
  if (res.error) return res;
  db.prepare("UPDATE work_reports SET status = 'approved', hourly = ?, decided_at = ?, decided_by = ? WHERE id = ?").run(hr, now(), actorId, id);
  audit(actorId, 'work.report_approved', t.name, { day: r.day, start: r.start, end: r.end, hourly: hr });
  return { ok: true };
}
/** ある先生の、ある月の勤務の一覧と計算 */
function teacherMonth(userId, month) {
  const t = teacherRow(userId); if (!t) return null;
  const st = settingOf(userId), closed = closedSet(month);
  const rows = new Map(db.prepare('SELECT * FROM work_days WHERE user_id = ? AND day LIKE ?').all(userId, month + '-%').map(r => [r.day, r]));
  const name = (id) => { const u = teacherRow(id); return u ? u.name : '?'; };
  const subsFor = new Map(db.prepare('SELECT user_id, day FROM work_days WHERE sub_for = ? AND day LIKE ?').all(userId, month + '-%').map(r => [r.day, r.user_id]));
  const days = [];
  for (const day of daysOfMonth(month)) {
    const sch = scheduledOn(st, day), r = rows.get(day);
    if (!sch.length && !r) continue;
    if (r && r.status === 'deleted') continue; // 削除した日：カレンダーにも計算にも出さない
    const base = { day, weekday: WD[weekdayOf(day)], holiday: isHoliday(day), scheduled: sch.map(s => `${s.start}〜${s.end}`), rate: rateOn(st, day) };
    // parts：時給ごとの時間（同じ日に時給のちがう時間割があれば、分けて計算する）
    const one = (rate, minutes) => ({ rate, parts: minutes ? [{ rate, minutes }] : [] });
    // 休校の日は、その先生の「休み」「時間を変更」より休校を優先（追加・代わりの授業だけは残す）
    if (closed.has(day) && !(r && (r.status === 'extra' || r.status === 'sub'))) { days.push({ ...base, status: 'closed', minutes: 0, parts: [] }); continue; }
    if (r && r.status === 'off') { days.push({ ...base, status: 'off', minutes: 0, parts: [], sub: subsFor.has(day) ? { id: subsFor.get(day), name: name(subsFor.get(day)) } : null }); continue; }
    if (r && (r.status === 'custom' || r.status === 'extra' || r.status === 'sub')) {
      const sl = slotsOf(r).map(x => ({ start: x.start, end: x.end, hourly: x.hourly != null ? x.hourly : null, rate: x.hourly != null ? x.hourly : base.rate, minutes: span(x.start, x.end) }));
      const pm = new Map(); for (const x of sl) pm.set(x.rate, (pm.get(x.rate) || 0) + x.minutes);
      const parts = [...pm].map(([rate, minutes]) => ({ rate, minutes })).filter(p => p.minutes);
      days.push({ ...base, rate: sl[0].rate, parts, slots: sl, status: r.status, start: sl[0].start, end: sl[sl.length - 1].end, minutes: sl.reduce((a, x) => a + x.minutes, 0), hourlySet: sl.some(x => x.hourly != null), subFor: r.sub_for ? { id: r.sub_for, name: name(r.sub_for) } : null });
      continue;
    }
    const pm = new Map(); for (const s of sch) { const rt = s.hourly != null ? s.hourly : st.hourly; pm.set(rt, (pm.get(rt) || 0) + span(s.start, s.end)); }
    const parts = [...pm].map(([rate, minutes]) => ({ rate, minutes }));
    days.push({ ...base, status: 'normal', start: sch[0].start, end: sch[sch.length - 1].end, minutes: sch.reduce((a, s) => a + span(s.start, s.end), 0), parts, rate: parts.length ? parts[0].rate : base.rate,
      slots: sch.map(s => ({ start: s.start, end: s.end, hourly: s.hourly != null ? s.hourly : null, rate: s.hourly != null ? s.hourly : st.hourly, minutes: span(s.start, s.end) })) });
  }
  // 確定ずみの月は、確定したときの勤務の記録をそのまま出す（あとで時間割や時給を変えても、確定した月は変わらない）
  const c0 = confirmedOf(month, userId), saved = c0 ? parse(c0.detail, null) : null;
  if (Array.isArray(saved)) { days.length = 0; for (const d of saved) days.push({ ...d, parts: Array.isArray(d.parts) ? d.parts : [], minutes: d.minutes || 0 }); }
  for (const d of days) d.yen = Math.round(d.parts.reduce((a, p) => a + p.minutes * p.rate, 0) / 60);
  const minutes = days.reduce((a, d) => a + d.minutes, 0), hourly = st ? st.hourly : 0;
  // 時給ごとの時間（曜日・時間割・手入力で時給がちがうとき、内訳を出す）
  const byRate = {}; for (const d of days) for (const p of d.parts) byRate[p.rate] = (byRate[p.rate] || 0) + p.minutes;
  const c = confirmedOf(month, userId);
  return {
    id: t.id, name: t.name, hourly: c && Array.isArray(saved) ? c.hourly : hourly, schedule: st ? st.schedule : [], days, reports: reportsOf(userId, month), lesson: lessonDefault(userId),
    workDays: days.filter(d => d.minutes > 0).length, minutes, amount: Math.round(days.reduce((a, d) => a + d.parts.reduce((x, p) => x + p.minutes * p.rate, 0), 0) / 60),
    byRate: Object.entries(byRate).map(([rate, m]) => ({ rate: Number(rate), minutes: m })).sort((a, b) => a.rate - b.rate),
    confirmed: c ? { at: c.confirmed_at, minutes: c.minutes, amount: c.amount, hourly: c.hourly } : null,
  };
}
function monthView(month) {
  if (!RE_MONTH.test(month || '')) return { error: '月が正しくありません' };
  const ids = db.prepare("SELECT id FROM users WHERE role = 'teacher' AND is_active = 1 ORDER BY id").all().map(r => r.id);
  // やめた先生でも、その月に記録があれば出す
  for (const r of db.prepare('SELECT DISTINCT user_id FROM work_days WHERE day LIKE ?').all(month + '-%')) if (!ids.includes(r.user_id)) ids.push(r.user_id);
  const teachers = ids.map(id => teacherMonth(id, month)).filter(Boolean);
  return { month, teachers, closed: [...closedSet(month)].sort(), total: teachers.reduce((a, t) => a + (t.confirmed ? t.confirmed.amount : t.amount), 0) };
}
const lockedErr = (month, userId) => confirmedOf(month, userId) ? '確定ずみの月です。直すときは先に「確定をとりけす」を押してください' : null;
/**
 * その日の勤務を直す
 * status: 'normal'（予定どおりにもどす）/ 'off'（休み。subId があれば、その先生が代わりに入る）/ 'custom'（時間を変える）/ 'extra'（予定のない日に足す）
 */
function setDay(b, actorId) {
  const userId = Number(b.userId), day = String(b.day || '');
  const t = teacherRow(userId); if (!t) return { error: '先生が見つかりません' };
  if (!RE_DAY.test(day)) return { error: '日付が正しくありません' };
  const month = day.slice(0, 7), lk = lockedErr(month, userId); if (lk) return { error: lk };
  const st = settingOf(userId), sch = scheduledOn(st, day);
  const clearSub = () => {
    for (const r of db.prepare('SELECT user_id FROM work_days WHERE sub_for = ? AND day = ?').all(userId, day)) {
      if (confirmedOf(month, r.user_id)) return `代わりの先生（${teacherRow(r.user_id).name}）の月が確定ずみです`;
    }
    db.prepare('DELETE FROM work_days WHERE sub_for = ? AND day = ?').run(userId, day); return null;
  };
  const put = (uid, status, s, e, subFor, hr = null, slots = null) => db.prepare('INSERT INTO work_days (user_id, day, status, start, end, sub_for, updated_at, hourly, slots) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET status = excluded.status, start = excluded.start, end = excluded.end, sub_for = excluded.sub_for, updated_at = excluded.updated_at, hourly = excluded.hourly, slots = excluded.slots').run(uid, day, status, s, e, subFor, now(), hr, slots && slots.length > 1 ? JSON.stringify(slots) : null);
  // その日だけの時給（空なら、いつもの時給）
  const hr = b.hourly === '' || b.hourly == null ? null : Number(b.hourly);
  if (hr !== null && (!Number.isInteger(hr) || hr < 0 || hr > 100000)) return { error: '時給は0〜100000円の整数にしてください' };
  const status = String(b.status || '');
  if (status === 'normal') {
    const e = clearSub(); if (e) return { error: e };
    db.prepare('DELETE FROM work_days WHERE user_id = ? AND day = ?').run(userId, day);
  } else if (status === 'off') {
    let sub = null, s = null, en = null;
    if (b.subId) { // 先に、代わりの先生が入れるかたしかめる（だめなら何も変えない）
      sub = teacherRow(Number(b.subId));
      if (!sub || sub.id === userId) return { error: '代わりの先生をえらび直してください' };
      const lk2 = lockedErr(month, sub.id); if (lk2) return { error: `代わりの先生（${sub.name}）の月は確定ずみです` };
      const cur = db.prepare('SELECT * FROM work_days WHERE user_id = ? AND day = ?').get(sub.id, day);
      if (cur && cur.status !== 'off' && cur.sub_for !== userId) return { error: `${sub.name}先生は、この日もう勤務が入っています` };
      if (!cur && scheduledOn(settingOf(sub.id), day).length) return { error: `${sub.name}先生は、この日もともと勤務の日です` };
      s = b.start || (sch[0] && sch[0].start); en = b.end || (sch.length && sch[sch.length - 1].end);
      if (!RE_HM.test(s || '') || !RE_HM.test(en || '') || s >= en) return { error: '代わりの時間が正しくありません' };
    }
    const e = clearSub(); if (e) return { error: e };
    put(userId, 'off', null, null, null);
    if (sub) put(sub.id, 'sub', s, en, userId, hr);
  } else if (status === 'deleted') {
    // 削除：その日の勤務をなくす（休みとも出さない）。時間割の日は「削除」の印を残し、予定のない日は記録を消す
    const e = clearSub(); if (e) return { error: e };
    if (sch.length) put(userId, 'deleted', null, null, null);
    else db.prepare('DELETE FROM work_days WHERE user_id = ? AND day = ?').run(userId, day);
  } else if (status === 'custom' || status === 'extra') {
    // slots があれば1日に何個か。なければ start・end・hourly の1つ
    let list = Array.isArray(b.slots) ? b.slots : [{ start: b.start, end: b.end, hourly: hr }];
    // append：「＋ 日を足す」で、もう勤務がある日なら、その日の時間に足す
    if (b.append) {
      const cur = db.prepare('SELECT * FROM work_days WHERE user_id = ? AND day = ?').get(userId, day);
      const before = cur && (cur.status === 'custom' || cur.status === 'extra') ? slotsOf(cur)
        : !cur && sch.length && !closedSet(month).has(day) ? sch.map(s => ({ start: s.start, end: s.end, hourly: s.hourly != null ? s.hourly : null })) : [];
      if (cur && cur.status === 'sub') return { error: 'この日は代わりの勤務が入っています。日付を押して直してください' };
      list = [...before, ...list];
    }
    const cs = checkSlots(list); if (cs.error) return { error: cs.error };
    const e = clearSub(); if (e) return { error: e };
    const sl = cs.slots;
    put(userId, sch.length ? 'custom' : 'extra', sl[0].start, sl[sl.length - 1].end, null, sl.length === 1 ? sl[0].hourly : null, sl);
  } else return { error: '何に直すかえらんでください' };
  audit(actorId, 'work.day', t.name, { day, status, subId: b.subId || null, hourly: hr });
  return { ok: true };
}
/** 休校の日（全員お休み）をつける・はずす */
function setClosed(day, on, actorId) {
  if (!RE_DAY.test(day || '')) return { error: '日付が正しくありません' };
  const month = day.slice(0, 7);
  if (db.prepare('SELECT 1 FROM work_months WHERE month = ? LIMIT 1').get(month)) return { error: 'この月は確定した先生がいます。先に「確定をとりけす」を押してください' };
  if (on) db.prepare('INSERT OR IGNORE INTO work_closed (day, created_at) VALUES (?, ?)').run(day, now());
  else db.prepare('DELETE FROM work_closed WHERE day = ?').run(day);
  audit(actorId, 'work.closed', day, { on: !!on });
  return { ok: true };
}
/** 月を確定する（そのときの時間・金額を残す。確定したあとは直せない）／とりけす */
function confirm(month, userId, on, actorId) {
  if (!RE_MONTH.test(month || '')) return { error: '月が正しくありません' };
  const tm = teacherMonth(Number(userId), month); if (!tm) return { error: '先生が見つかりません' };
  if (on) db.prepare('INSERT OR REPLACE INTO work_months (month, user_id, minutes, amount, hourly, detail, confirmed_at, by_user) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(month, tm.id, tm.minutes, tm.amount, tm.hourly, JSON.stringify(tm.days), now(), actorId);
  else db.prepare('DELETE FROM work_months WHERE month = ? AND user_id = ?').run(month, tm.id);
  audit(actorId, on ? 'work.confirmed' : 'work.unconfirmed', tm.name, { month, amount: tm.amount });
  return { ok: true };
}
const hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
function csv(month) {
  const v = monthView(month); if (v.error) return v;
  const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
  const lines = [['先生', '日付', '曜日', '内容', '開始', '終了', '時間', '時給', '金額'].map(q).join(',')];
  const label = { normal: '勤務', custom: '勤務（時間を変更）', extra: '勤務（追加）', sub: '代わり', off: '休み', closed: '休校' };
  for (const t of v.teachers) {
    for (const d of t.days) lines.push([t.name, d.day, d.weekday, label[d.status] + (d.subFor ? `（${d.subFor.name}先生の代わり）` : d.sub ? `（代わり：${d.sub.name}先生）` : ''), d.start || '', d.end || '', hm(d.minutes), d.parts.length > 1 ? d.parts.map(p => `${p.rate}×${hm(p.minutes)}`).join('＋') : d.rate, d.minutes ? d.yen + '円' : ''].map(q).join(','));
    lines.push([t.name, '合計', '', `${t.workDays}日`, '', '', hm(t.minutes), '', `${t.confirmed ? t.confirmed.amount : t.amount}円${t.confirmed ? '（確定）' : ''}`].map(q).join(','));
  }
  return { csv: '﻿' + lines.join('\r\n') + '\r\n' };
}

// 1回だけ：オーナーから聞いた時間割を入れる（名前で1人に決まるときだけ。あとから管理画面で直せる）
(function seed() {
  const { getSetting, setSetting } = require('./db');
  if (getSetting('work_seed_1203', '') === '1') return;
  try {
    for (const [nm, days, hourly] of [['はると', [3, 4], 1800], ['あいじゅ', [2, 3], 1400]]) {
      const hit = db.prepare("SELECT id FROM users WHERE role = 'teacher' AND is_active = 1 AND display_name LIKE ?").all(`%${nm}%`);
      if (hit.length === 1 && !settingOf(hit[0].id)) db.prepare('INSERT INTO work_teachers (user_id, hourly, schedule, updated_at) VALUES (?, ?, ?, ?)').run(hit[0].id, hourly, JSON.stringify([{ days, start: '20:00', end: '22:00' }]), now());
    }
    if (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'teacher'").get().n) setSetting('work_seed_1203', '1'); // 先生がまだいないときは、次の起動でもう一度
  } catch (e) { console.error('勤怠の時間割の読みこみに失敗:', e.message); }
})();

module.exports = { setReportPhoto, reportPhoto, PHOTO_DAYS, addReport, reportsOf, deleteMyReport, decideReport, lessonDefault, setLessonDefault, setTeacher, settingOf, teacherMonth, monthView, setDay, setClosed, confirm, csv, daysOfMonth };
