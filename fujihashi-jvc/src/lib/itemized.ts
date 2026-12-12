// 項目別の収入収支（女子の会計係の Excel と同じ形）。
// 列: 収入 / 参加費 / 遠征費 / 交際費 / 指導者飲食代 / 消耗品 / その他。
// 遠征の交通費は、集金と運転手への支払いを差し引いて1行（最後に集金した日）にまとめる。
import type { AppData, ExpenseCategory, Side, Tx } from './types';
import { SIDE_LABEL } from './types';
import { actLabel, fareBalance } from './day';
import { CATEGORY, prepGroups } from './expense';
import { compact } from './carParser';
import { receiptNosForTx } from './receipts';
import { sideView } from './side';
import { fiscalYearOf, fmtDate } from './util';

export type ItemCol = 'in' | 'entry' | 'expedition' | 'social' | 'coachFood' | 'supplies' | 'other';
export const ITEM_COLS: ItemCol[] = ['in', 'entry', 'expedition', 'social', 'coachFood', 'supplies', 'other'];
export const ITEM_LABEL: Record<ItemCol, string> = { in: '収入', entry: '参加費', expedition: '遠征費', social: '交際費', coachFood: '指導者飲食代', supplies: '消耗品', other: 'その他' };

const EXPENSE_COL: Record<ExpenseCategory, ItemCol> = { drink: 'coachFood', bento: 'coachFood', equipment: 'supplies', entry: 'entry', gift: 'social', sunshi: 'social', party: 'social', other: 'other' };

export interface ItemRow { date: string; order: string; no: string; col: ItemCol; amount: number; signed: number; text: string; opening?: boolean }

/** 1つの側（男子または女子）の項目別の行（全期間）。opening = 繰越（列には入れず残高だけ） */
export function itemRows(v: AppData): ItemRow[] {
  const key = (dayId: string, person: string) => `${dayId}|${compact(person)}`;
  const settled = new Set(prepGroups(v).filter((g) => g.settled).map((g) => key(g.dayId, g.person)));
  const rows: ItemRow[] = [];
  const fare = new Map<string, { dayId: string; signed: number; lastIn?: string; lastOut?: string; order: string; nIn: number; paid: number; got: number }>();
  const push = (t: Tx, col: ItemCol, text = t.description) => {
    const c = t.direction === 'in' ? 'in' : col;
    rows.push({ date: t.date, order: t.createdAt, no: receiptNosForTx(v, t).map((n) => `No.${n}`).join('・'), col: c, amount: t.amount, signed: t.direction === 'in' ? t.amount : -t.amount, text });
  };
  for (const t of v.txs) {
    if (t.voided) continue;
    if (t.category === 'opening') {
      rows.push({ date: t.date, order: t.createdAt, no: '', col: 'in', amount: t.amount, signed: t.direction === 'in' ? t.amount : -t.amount, text: t.description || '繰越', opening: true });
      continue;
    }
    if ((t.category === 'transport' || t.category === 'driver') && t.related?.kind === 'day' && t.related.activityId) {
      const f = fare.get(t.related.activityId) ?? { dayId: t.related.id, signed: 0, order: t.createdAt, nIn: 0, paid: 0, got: 0 };
      if (t.direction === 'in') {
        f.signed += t.amount;
        f.got += t.amount;
        f.nIn++;
        if (!f.lastIn || t.date > f.lastIn) f.lastIn = t.date;
      } else {
        f.signed -= t.amount;
        f.paid += t.amount;
        if (!f.lastOut || t.date > f.lastOut) f.lastOut = t.date;
      }
      fare.set(t.related.activityId, f);
      continue;
    }
    if (t.category === 'prep' || t.category === 'prepSettle') {
      const dayId = t.related?.kind === 'day' ? t.related.id : '';
      if (settled.has(key(dayId, t.counterparty))) continue; // 精算済みは購入した金額の行に置き換える
      push(t, 'coachFood', t.category === 'prep' ? `${t.description}（未精算）` : t.description);
      continue;
    }
    if (t.category === 'expense') {
      const e = v.expenses.find((x) => x.id === t.related?.id);
      push(t, e ? EXPENSE_COL[e.category] : 'other', e ? `${CATEGORY[e.category]}${e.items ? ` ${e.items}` : ''}${e.purchaser ? `（${e.purchaser}）` : ''}` : t.description);
      continue;
    }
    push(t, t.item ? EXPENSE_COL[t.item] : 'other', t.item && !t.description ? CATEGORY[t.item] : t.description);
  }
  // 精算済みの準備金で買ったもの（レシートの金額）
  for (const e of v.expenses) {
    if (e.funding !== 'advance' || !e.dayId || !settled.has(key(e.dayId, e.purchaser))) continue;
    rows.push({ date: e.date, order: e.createdAt, no: e.receiptNo ? `No.${e.receiptNo}` : '', col: EXPENSE_COL[e.category], amount: e.amount, signed: -e.amount, text: `${CATEGORY[e.category]}${e.items ? ` ${e.items}` : ''}（${e.purchaser}）` });
  }
  // 遠征ごとの交通費（差額だけを1行）
  for (const [actId, f] of fare) {
    if (f.signed === 0) continue;
    const day = v.days.find((x) => x.id === f.dayId);
    const act = day?.activities.find((a) => a.id === actId);
    const cars = act ? act.cars.filter((c) => !c.selfDrive && c.riders.some((r) => r.role === 'driver')).length : 0;
    const done = act ? fareBalance(v, act).done : true;
    const date = f.lastIn ?? f.lastOut ?? day?.date ?? '';
    const label = day ? `${fmtDate(day.date)}${act ? actLabel(act) : ''}` : '';
    const text = `${label} 遠征交通費${cars ? `${cars}台` : ''}（集金${f.nIn}人 ${f.got.toLocaleString()}円・運転手へ ${f.paid.toLocaleString()}円）${f.signed > 0 ? '集金差額' : '不足分'}${done ? '' : '・未精算あり'}`;
    rows.push({ date, order: f.order, no: '', col: f.signed > 0 ? 'in' : 'expedition', amount: Math.abs(f.signed), signed: f.signed, text });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.order.localeCompare(b.order));
}

const reiwa = (fy: number) => `令和${fy - 2018}年度`;
const cell = (n: number) => (n ? n : '');

/**
 * 項目別の収入収支 CSV（1か月分など）。sides = ['girls'] / ['boys'] / ['girls','boys']（まとめ。男子の前に「以下男子」）
 */
export function itemizedCsv(full: AppData, sides: Side[], from: string, to: string, toCsv: (rows: unknown[][]) => string): string {
  const all = from <= '0001-01-01';
  const fy = fiscalYearOf(all ? to.slice(0, 4) > '9000' ? new Date().toISOString().slice(0, 10) : to : from, full.settings.fiscalStartMonth);
  const [y1, m] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  const period = all ? '全期間' : y1 === y2 && m === m2 ? `${m}月分` : `${y1}年${m}月〜${y2}年${m2}月分`;
  const title = `${all ? '' : `${reiwa(fy)} `}${full.settings.teamName || '藤橋JVC'}収入収支【項目別】${period}${sides.length === 1 ? `（${SIDE_LABEL[sides[0]]}）` : ''}`;
  const per = sides.map((s) => ({ side: s, rows: itemRows(sideView(full, s)) }));
  const isOpening = (r: ItemRow) => r.date < from || (!!r.opening && r.date <= to);
  const opening = per.reduce((a, p) => a + p.rows.filter(isOpening).reduce((x, r) => x + r.signed, 0), 0);
  const head = ['No.', '月', '日', ...ITEM_COLS.map((c) => ITEM_LABEL[c]), '残高', '備考'];
  const out: unknown[][] = [[title, '', '', '', '', '', '', '', '', '先月残高', opening], head, ['', '', '', '', '', '', '', '', '', '', opening, '前月繰越金']];
  const sums: Record<ItemCol, number> = { in: 0, entry: 0, expedition: 0, social: 0, coachFood: 0, supplies: 0, other: 0 };
  let bal = opening;
  per.forEach((p, i) => {
    if (sides.length > 1 && i > 0) out.push([`以下${SIDE_LABEL[p.side]}`]);
    for (const r of p.rows) {
      if (isOpening(r) || r.date > to) continue;
      bal += r.signed;
      sums[r.col] += r.amount;
      const [, mm, dd] = r.date.split('-').map(Number);
      out.push([r.no, mm, dd, ...ITEM_COLS.map((c) => (c === r.col ? r.amount : '')), bal, r.text]);
    }
  });
  const outSum = ITEM_COLS.filter((c) => c !== 'in').reduce((a, c) => a + sums[c], 0);
  out.push(['合計', '', '', ...ITEM_COLS.map((c) => cell(sums[c]) || 0), bal, '']);
  out.push([]);
  out.push(['当月項目別出納', '', '', ...ITEM_COLS.map((c) => sums[c]), '出納/月', sums.in - outSum]);
  out.push(['', '', '', '', '', '', '', '', '', '残高', bal]);
  return toCsv(out);
}
