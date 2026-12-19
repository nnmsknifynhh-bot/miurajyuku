// 合宿の会計。集金・支払いの状態は出納帳の取引（sourceKey）から求める。
// 出納帳で取り消すと、自動で未集金・未払いに戻る。
import type { AppData, Camp, CampMember, CampSplit, ExpenseCategory, Tx } from './types';
import { activeTxs, addTx, AppError, voidTx } from './ledger';
import { settleSelfPaid } from './expense';
import { fmtDate, nowIso, today, uid } from './util';

export const SPLIT_LABEL: Record<CampSplit, string> = { person: '参加者全員で割る', household: '家庭ごとに割る', player: '選手だけで割る' };
export const CAMP_ROLE_LABEL = { player: '選手', parent: '保護者' } as const;

export function newCamp(name = '', startDate = today()): Camp {
  return { id: uid('camp_'), name, startDate, feePlayer: null, feeParent: null, members: [], createdAt: nowIso() };
}

const key = (c: Camp, kind: 'm' | 'x' | 'c' | 'r', id: string) => `camp:${c.id}:${kind}:${id}`;
const txOf = (d: AppData, k: string) => activeTxs(d).find((t) => t.sourceKey === k);

export const campTxs = (d: AppData, c: Camp): Tx[] => activeTxs(d).filter((t) => t.related?.kind === 'camp' && t.related.id === c.id);
export const memberFee = (c: Camp, m: CampMember): number | null => m.amount ?? (m.role === 'player' ? c.feePlayer : c.feeParent);
export const feeTx = (d: AppData, c: Camp, m: CampMember) => txOf(d, key(c, 'm', m.id));
export const extraTx = (d: AppData, c: Camp, memberId: string) => txOf(d, key(c, 'x', memberId));
export const refundTx = (d: AppData, c: Camp, memberId: string) => txOf(d, key(c, 'r', memberId));
const isRefund = (t: Tx) => !!t.related?.subId?.startsWith('r:');
export const costTxs = (d: AppData, c: Camp) => campTxs(d, c).filter((t) => t.direction === 'out' && !isRefund(t)).sort((a, b) => a.date.localeCompare(b.date));
const label = (c: Camp) => `${fmtDate(c.startDate)} ${c.name || '合宿'}`;

export function collectCampFee(d: AppData, c: Camp, memberId: string, date = today()) {
  const m = c.members.find((x) => x.id === memberId);
  if (!m) throw new AppError('参加者が見つかりません');
  const fee = memberFee(c, m);
  if (fee === null) throw new AppError(`${m.role === 'player' ? '選手' : '保護者'}の合宿費を入力してください`);
  if (fee <= 0) throw new AppError('合宿費が0円です');
  return addTx(d, { date, counterparty: m.name, amount: fee, direction: 'in', category: 'camp', description: `${label(c)} 合宿費`, related: { kind: 'camp', id: c.id, subId: m.id }, sourceKey: key(c, 'm', m.id) });
}

export function collectCampExtra(d: AppData, c: Camp, memberId: string, date = today()) {
  const line = c.extra?.lines.find((l) => l.memberId === memberId);
  if (!line) throw new AppError('追加集金の対象ではありません');
  return addTx(d, { date, counterparty: line.label, amount: line.amount, direction: 'in', category: 'camp', description: `${label(c)} 合宿費（不足分の追加）`, related: { kind: 'camp', id: c.id, subId: `x:${memberId}` }, sourceKey: key(c, 'x', memberId) });
}

export function payCampCost(d: AppData, c: Camp, n: { date: string; payee: string; item: string; amount: number; qty?: number }) {
  if (!n.item.trim()) throw new AppError('内容を入力してください（例: 宿泊費）');
  const id = uid('cc_');
  return addTx(d, { date: n.date, counterparty: n.payee.trim() || n.item.trim(), amount: n.amount, qty: n.qty, direction: 'out', category: 'camp', description: `${label(c)} ${n.item.trim()}`, related: { kind: 'camp', id: c.id, subId: `c:${id}` }, sourceKey: key(c, 'c', id) });
}

/** 合宿の収支 */
export function campStats(d: AppData, c: Camp) {
  let expected = 0;
  let collected = 0;
  const unknown: CampMember[] = [];
  for (const m of c.members) {
    const f = memberFee(c, m);
    if (f === null) {
      unknown.push(m);
      continue;
    }
    expected += f;
    if (feeTx(d, c, m)) collected += f;
  }
  const extraExpected = c.extra?.lines.reduce((a, l) => a + l.amount, 0) ?? 0;
  const extraCollected = c.extra?.lines.reduce((a, l) => a + (extraTx(d, c, l.memberId)?.amount ?? 0), 0) ?? 0;
  const costs = costTxs(d, c).reduce((a, t) => a + t.amount, 0);
  const income = campTxs(d, c).filter((t) => t.direction === 'in').reduce((a, t) => a + t.amount, 0);
  const refunded = campTxs(d, c).filter(isRefund).reduce((a, t) => a + t.amount, 0);
  const diff = income - costs; // 実際の現金の差（＋なら余り。返金前）
  const plannedDiff = expected + extraExpected - costs; // 全員から集め終わったときの差
  const refundTotal = c.refund?.total ?? 0;
  const toClub = Math.max(0, plannedDiff - refundTotal); // 部費へ入る分（返金の端数など）
  return { expected, collected, unknown, extraExpected, extraCollected, costs, income, diff, plannedDiff, refunded, refundTotal, toClub, shortage: Math.max(0, costs - expected - extraExpected) };
}

/** 不足分を割る単位（家庭ごとは代表1人＝保護者がいれば保護者） */
export function splitUnits(c: Camp, split: CampSplit): { memberId: string; label: string }[] {
  if (split === 'player') return c.members.filter((m) => m.role === 'player').map((m) => ({ memberId: m.id, label: m.name }));
  if (split === 'person') return c.members.map((m) => ({ memberId: m.id, label: m.name }));
  const groups = new Map<string, CampMember[]>();
  for (const m of c.members) {
    const k = (m.household || m.name).trim();
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  return [...groups.entries()].map(([k, ms]) => {
    const rep = ms.find((m) => m.role === 'parent') ?? ms[0];
    return { memberId: rep.id, label: `${k}（${ms.map((m) => m.name).join('・')}）` };
  });
}

/** 不足額を割った1人（1家庭）あたりの金額。round 円単位に切り上げ */
export function planExtra(c: Camp, shortage: number, split: CampSplit, round: number) {
  const units = splitUnits(c, split);
  if (!units.length) throw new AppError(split === 'player' ? '選手の参加者がいません' : '参加者がいません');
  if (!(shortage > 0)) throw new AppError('不足はありません');
  const r = round > 0 ? round : 1;
  const per = Math.ceil(shortage / units.length / r) * r;
  return { per, units, total: per * units.length };
}

/** 追加集金を確定（割り当てを保存）。すでに集めた分がある場合は変更できない */
export function fixExtra(d: AppData, c: Camp, shortage: number, split: CampSplit, round: number) {
  if (c.extra?.lines.some((l) => extraTx(d, c, l.memberId))) throw new AppError('追加集金をすでに受け取った人がいるため、割り方を変えられません');
  const { per, units, total } = planExtra(c, shortage, split, round);
  c.extra = { split, round, total, lines: units.map((u) => ({ ...u, amount: per })), at: nowIso() };
}

export function clearExtra(d: AppData, c: Camp) {
  if (c.extra?.lines.some((l) => extraTx(d, c, l.memberId))) throw new AppError('追加集金をすでに受け取った人がいるため、取り消せません（先に出納帳で取り消してください）');
  delete c.extra;
}

/** 余りを割った1人（1家庭）あたりの返金額。round 円単位に切り捨て、端数は部費へ */
export function planRefund(c: Camp, surplus: number, split: CampSplit, round: number, exclude: string[] = []) {
  const units = splitUnits(c, split).filter((u) => !exclude.includes(u.memberId));
  if (!units.length) throw new AppError('返金する人を選んでください');
  if (!(surplus > 0)) throw new AppError('余りはありません');
  const r = round > 0 ? round : 1;
  const per = Math.floor(surplus / units.length / r) * r;
  if (per <= 0) throw new AppError('余りが少ないため、1人あたりの返金が0円になります（全額 部費へ）');
  const total = per * units.length;
  return { per, units, total, remainder: surplus - total };
}

/** 返金を確定（割り当てを保存）。すでに返金した人がいる場合は変更できない */
export function fixRefund(d: AppData, c: Camp, surplus: number, split: CampSplit, round: number, exclude: string[] = []) {
  if (c.refund?.lines.some((l) => refundTx(d, c, l.memberId))) throw new AppError('すでに返金した人がいるため、割り方を変えられません');
  const { per, units, total } = planRefund(c, surplus, split, round, exclude);
  c.refund = { split, round, total, lines: units.map((u) => ({ ...u, amount: per })), at: nowIso() };
}

export function clearRefund(d: AppData, c: Camp) {
  if (c.refund?.lines.some((l) => refundTx(d, c, l.memberId))) throw new AppError('すでに返金した人がいるため、取り消せません（先に「✓ 返金」を押して取り消してください）');
  delete c.refund;
}

export function payCampRefund(d: AppData, c: Camp, memberId: string, date = today()) {
  const line = c.refund?.lines.find((l) => l.memberId === memberId);
  if (!line) throw new AppError('返金の対象ではありません');
  return addTx(d, { date, counterparty: line.label, amount: line.amount, direction: 'out', category: 'camp', description: `${label(c)} 合宿費の余りを返金`, related: { kind: 'camp', id: c.id, subId: `r:${memberId}` }, sourceKey: key(c, 'r', memberId) });
}

/** 合宿のページで「部費から」払った物（経費として登録。合宿の収支・返金の計算には入れない） */
export const clubCosts = (d: AppData, c: Camp) => d.expenses.filter((e) => e.campId === c.id).sort((a, b) => a.date.localeCompare(b.date) || (a.receiptNo ?? 0) - (b.receiptNo ?? 0));

export function addClubCost(d: AppData, c: Camp, n: { date: string; purchaser: string; items: string; category: ExpenseCategory; amount: number; receiptNo?: number; qty?: number }) {
  if (!n.items.trim()) throw new AppError('内容を入力してください（例: 大会参加費）');
  if (!(n.amount > 0)) throw new AppError('金額を入力してください');
  let dayId: string | undefined;
  let activityId: string | undefined;
  for (const day of d.days) for (const a of day.activities) if (a.campId === c.id) { dayId = day.id; activityId = a.id; }
  const id = uid('ex_');
  d.expenses.push({ id, date: n.date, purchaser: n.purchaser.trim() || n.items.trim(), items: n.items.trim(), category: n.category, amount: Math.round(n.amount), funding: 'direct', dayId, activityId, campId: c.id, receiptIds: [], receiptNo: n.receiptNo, ...(n.qty && n.qty > 1 ? { qty: n.qty } : {}), review: [], createdAt: nowIso() });
  return settleSelfPaid(d, id, n.date);
}

export function removeClubCost(d: AppData, expenseId: string) {
  const e = d.expenses.find((x) => x.id === expenseId);
  if (!e) throw new AppError('支払いが見つかりません');
  if (e.settleTxId && d.txs.some((t) => t.id === e.settleTxId && !t.voided)) voidTx(d, e.settleTxId, '合宿の部費からの支払いを取り消し');
  d.expenses = d.expenses.filter((x) => x.id !== expenseId);
}

// ===== 合宿の収支報告書（名前は「確認欄の家庭名」と「支払い先」だけ出す） =====
export interface ReportLine { item: string; unit: number; qty: number; amount: number }
export interface CampReport {
  title: string;
  dates: string;
  venue: string;
  lodging: string;
  income: ReportLine[];
  costs: ReportLine[];
  incomeTotal: number;
  costTotal: number;
  notes: string[];
  club: ReportLine[];
  clubTotal: number;
  accountant: string;
  checkNames: string[];
}

const wd = (s: string) => '日月火水木金土'[new Date(s + 'T00:00:00').getDay()];
const jpDate = (s: string) => `${Number(s.slice(0, 4))}年${Number(s.slice(5, 7))}月${Number(s.slice(8, 10))}日（${wd(s)}）`;

export function campReport(d: AppData, c: Camp): CampReport {
  let venue = c.venue ?? '';
  let actName = '';
  for (const day of d.days) for (const a of day.activities) if (a.campId === c.id) { venue = venue || a.venue || ''; actName = a.name; }
  const end = c.endDate && c.endDate !== c.startDate ? c.endDate : '';
  const dates = end
    ? `${jpDate(c.startDate)}〜${end.slice(0, 7) === c.startDate.slice(0, 7) ? `${Number(end.slice(8, 10))}日（${wd(end)}）` : jpDate(end)}`
    : jpDate(c.startDate);

  // 収入：金額ごとにまとめた人数（名前は出さない）
  const groups = new Map<string, ReportLine>();
  const add = (item: string, amount: number) => {
    const k = `${item}|${amount}`;
    const g = groups.get(k) ?? { item, unit: amount, qty: 0, amount: 0 };
    g.qty += 1;
    g.amount += amount;
    groups.set(k, g);
  };
  for (const m of c.members) {
    const t = feeTx(d, c, m);
    if (!t) continue;
    const base = m.role === 'player' ? c.feePlayer : c.feeParent;
    add(`${m.role === 'player' ? '部員' : '保護者'}${base !== null && t.amount !== base ? '（個別）' : ''}`, t.amount);
  }
  for (const l of c.extra?.lines ?? []) {
    const t = extraTx(d, c, l.memberId);
    if (t) add('追加集金', t.amount);
  }
  const income = [...groups.values()];
  const prefix = `${label(c)} `;
  const costs = costTxs(d, c).map((t) => {
    const item = t.description.startsWith(prefix) ? t.description.slice(prefix.length) : t.description;
    const qty = t.qty && t.qty > 0 ? t.qty : 1;
    return { item: t.counterparty && t.counterparty !== item ? `${item}（${t.counterparty}）` : item, unit: Math.round(t.amount / qty), qty, amount: t.amount };
  });
  const incomeTotal = income.reduce((a, l) => a + l.amount, 0);
  const costTotal = costs.reduce((a, l) => a + l.amount, 0);
  const rest = incomeTotal - costTotal;

  const notes: string[] = [];
  const unitWord = (sp: CampSplit) => (sp === 'household' ? '家庭' : '人');
  const whoWord = (sp: CampSplit) => (sp === 'household' ? '家庭' : sp === 'player' ? '部員' : '参加者');
  if (c.refund && rest > 0) {
    const n = c.refund.lines.length;
    const per = c.refund.lines[0]?.amount ?? 0;
    const total = per * n;
    const r = c.refund.round > 1 ? `${c.refund.round}円未満切り捨て` : '小数点以下切り捨て';
    notes.push(`※残金${rest.toLocaleString()}円÷${n}${unitWord(c.refund.split)}＝${per.toLocaleString()}円（${r}）を${whoWord(c.refund.split)}毎に返金いたします。`);
    if (rest - total > 0) notes.push(`※残金${rest.toLocaleString()}円－${total.toLocaleString()}円（${per.toLocaleString()}円×${n}${unitWord(c.refund.split)}）＝${(rest - total).toLocaleString()}円を部費に入れさせていただきます。`);
  } else if (rest > 0) notes.push(`※残金${rest.toLocaleString()}円は部費に入れさせていただきます。`);
  else if (rest < 0 && c.extra) notes.push(`※不足分は、${SPLIT_LABEL[c.extra.split].replace('で割る', '')}で1${unitWord(c.extra.split)}${(c.extra.lines[0]?.amount ?? 0).toLocaleString()}円を追加で集金いたしました。`);

  const club = clubCosts(d, c).map((e) => {
    const qty = e.qty && e.qty > 0 ? e.qty : 1;
    return { item: e.purchaser && e.purchaser !== e.items ? `${e.items}（${e.purchaser}）` : e.items, unit: Math.round(e.amount / qty), qty, amount: e.amount };
  });
  const clubTotal = club.reduce((a, l) => a + l.amount, 0);

  // 確認欄：コーチ ＋ 参加した家庭（家庭名の「家」は取る）
  const names: string[] = [];
  for (const m of c.members) {
    const h = (m.household || m.name.split(/[\s　]/)[0] || m.name).replace(/家$/, '').trim();
    if (h && !names.includes(h)) names.push(h);
  }
  const s = d.settings;
  const side = d.side ?? 'boys';
  const accountant = s.accountants?.[side]?.trim() || (side === 'boys' ? s.recorderName?.trim() : '') || '';
  return { title: c.name || actName || '合宿', dates, venue, lodging: c.lodging ?? '', income, costs, incomeTotal, costTotal, notes, club, clubTotal, accountant, checkNames: ['コーチ', ...names] };
}
