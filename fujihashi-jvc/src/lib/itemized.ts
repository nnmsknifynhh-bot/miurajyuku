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

const EXPENSE_COL: Record<ExpenseCategory, ItemCol> = { drink: 'coachFood', meal: 'coachFood', bento: 'coachFood', equipment: 'supplies', entry: 'entry', transport: 'expedition', parking: 'expedition', gift: 'social', sunshi: 'social', party: 'social', bankfee: 'other', other: 'other' };

/** 分類が「その他」でも、品目・内容が駐車場代・交通費なら遠征費の列にする（前に入れた分も） */
const TRAVEL = /駐車|パーキング|[PＰ]代|交通費|高速|ガソリン|タクシー|電車/;
const colFor = (cat: ExpenseCategory, text: string): ItemCol => (cat === 'other' && TRAVEL.test(text) ? 'expedition' : EXPENSE_COL[cat]);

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
  // 部費（月謝）と入会金・スポーツ保険は、Excel と同じく1行にまとめる
  const groups = new Map<string, { date: string; order: string; amount: number; text: (n: number) => string; names: string[] }>();
  const addGroup = (k: string, t: Tx, text: (n: number) => string, name?: string) => {
    const g = groups.get(k) ?? { date: t.date, order: t.createdAt, amount: 0, text, names: [] };
    g.amount += t.direction === 'in' ? t.amount : -t.amount;
    if (t.date > g.date) g.date = t.date;
    if (name && !g.names.includes(name)) g.names.push(name);
    groups.set(k, g);
  };
  const sideName = SIDE_LABEL[v.side ?? 'boys'];
  for (const t of v.txs) {
    if (t.voided) continue;
    const ym = t.date.slice(0, 7);
    if (t.category === 'fee') {
      const bill = v.bills.find((b) => b.id === t.related?.id);
      // 出納帳の「＋記帳」で入れた月謝（男子の分など）はまとめずに、その内容で1行ずつ出す
      if (!bill && t.related?.kind !== 'fee' && !/^\d+月分 月謝（.*）$/.test(t.description)) {
        push(t, 'other', t.description || `月謝（${t.counterparty}）`);
        continue;
      }
      const bm = bill ? Number(bill.month.slice(5)) : Number(t.description.match(/^(\d+)月分/)?.[1] ?? t.date.slice(5, 7));
      addGroup(`fee|${bm}|${ym}`, t, (n) => `${bm}月${sideName}部費（${n}家庭）`, t.related?.id);
      continue;
    }
    if (t.category === 'feeTransfer') {
      const bm = Number(t.description.match(/^(\d+)月分/)?.[1] ?? t.date.slice(5, 7));
      addGroup(`feeT|${bm}|${ym}`, t, () => `${bm}月男子部費`);
      continue;
    }
    if (t.category === 'join') {
      const label = t.description.replace(/（.*$/, '');
      const name = t.description.match(/（(.+)）/)?.[1] ?? t.counterparty;
      addGroup(`join|${label}|${t.date}`, t, () => '', name);
      const g = groups.get(`join|${label}|${t.date}`)!;
      g.text = () => `${label}（${g.names.join('、')}）`;
      continue;
    }
    // 合宿: 集金・支払い・返金は書かず、部費に残った【余剰金】だけを1行にする
    if (t.category === 'camp' && t.related?.kind === 'camp') {
      const k = `camp|${t.related.id}`;
      const name = v.camps?.find((c) => c.id === t.related!.id)?.name || '合宿';
      addGroup(k, t, () => (groups.get(k)!.amount > 0 ? `【余剰金】${name}` : `${name} 合宿費の不足（立て替え中）`));
      continue;
    }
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
      push(t, e ? colFor(e.category, e.items) : TRAVEL.test(t.description) ? 'expedition' : 'other', e ? `${CATEGORY[e.category]}${e.items ? ` ${e.items}` : ''}${e.purchaser ? `（${e.purchaser}）` : ''}` : t.description);
      continue;
    }
    // 活動に結び付いていない交通費・運転手への支払い（P代など）も遠征費
    if (!t.item && (t.category === 'transport' || t.category === 'driver')) {
      push(t, 'expedition');
      continue;
    }
    push(t, colFor(t.item ?? 'other', `${t.description} ${t.counterparty}`), t.item && !t.description ? CATEGORY[t.item] : t.description);
  }
  for (const g of groups.values()) {
    if (!g.amount) continue;
    rows.push({ date: g.date, order: g.order, no: '', col: g.amount > 0 ? 'in' : 'other', amount: Math.abs(g.amount), signed: g.amount, text: g.text(g.names.length) });
  }
  // 精算済みの準備金で買ったもの（レシートの金額）
  for (const e of v.expenses) {
    if (e.funding !== 'advance' || !e.dayId || !settled.has(key(e.dayId, e.purchaser))) continue;
    rows.push({ date: e.date, order: e.createdAt, no: e.receiptNo ? `No.${e.receiptNo}` : '', col: colFor(e.category, e.items), amount: e.amount, signed: -e.amount, text: `${CATEGORY[e.category]}${e.items ? ` ${e.items}` : ''}（${e.purchaser}）` });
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
export interface CashCount { side: Side; amount: number; counts?: Record<number, number>; at: string }

export function itemizedCsv(full: AppData, sides: Side[], from: string, to: string, toCsv: (rows: unknown[][]) => string, cash: CashCount[] = []): string {
  return toCsv(itemizedTable(full, sides, from, to, cash).rows);
}

/** 行の種類（Excel で結合・色付けに使う） */
export type RowKind = 'title' | 'head' | 'head2' | 'open' | 'data' | 'section' | 'total' | 'blank' | 'summary' | 'summary2' | 'cashTitle' | 'cashHead' | 'cash';

export function itemizedTable(full: AppData, sides: Side[], from: string, to: string, cash: CashCount[] = []): { rows: unknown[][]; kinds: RowKind[]; title: string } {
  const all = from <= '0001-01-01';
  const fy = fiscalYearOf(all ? to.slice(0, 4) > '9000' ? new Date().toISOString().slice(0, 10) : to : from, full.settings.fiscalStartMonth);
  const [y1, m] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  const period = all ? '全期間' : y1 === y2 && m === m2 ? `${m}月分` : `${y1}年${m}月〜${y2}年${m2}月分`;
  const title = `${all ? '' : `${reiwa(fy)} `}${full.settings.teamName || '藤橋JVC'}収入収支【項目別】${period}${sides.length === 1 ? `（${SIDE_LABEL[sides[0]]}）` : ''}`;
  const per = sides.map((s) => ({ side: s, rows: itemRows(sideView(full, s)) }));
  const isOpening = (r: ItemRow) => r.date < from || (!!r.opening && r.date <= to);
  const opening = per.reduce((a, p) => a + p.rows.filter(isOpening).reduce((x, r) => x + r.signed, 0), 0);
  const head = ['No.', `令和${fy - 2018}年`, '', ...ITEM_COLS.map((c) => ITEM_LABEL[c]), '残高', '備考'];
  const head2 = ['', '月', '日', ...ITEM_COLS.map(() => ''), '', ''];
  const prevM = m === 1 ? 12 : m - 1;
  const openText = all ? '繰越金' : `${prevM}月分繰越金`;
  const out: unknown[][] = [[title, '', '', '', '', '', '', '', '', '先月残高', opening], head, head2, ['', '', '', '', '', '', '', '', '', '', opening, openText]];
  const kinds: RowKind[] = ['title', 'head', 'head2', 'open'];
  const push = (k: RowKind, r: unknown[]) => {
    out.push(r);
    kinds.push(k);
  };
  const sums: Record<ItemCol, number> = { in: 0, entry: 0, expedition: 0, social: 0, coachFood: 0, supplies: 0, other: 0 };
  let bal = opening;
  per.forEach((p, i) => {
    if (sides.length > 1 && i > 0) push('section', [`以下${SIDE_LABEL[p.side]}`]);
    for (const r of p.rows) {
      if (isOpening(r) || r.date > to) continue;
      bal += r.signed;
      sums[r.col] += r.amount;
      const [, mm, dd] = r.date.split('-').map(Number);
      push('data', [r.no.replace(/No\./g, ''), mm, dd, ...ITEM_COLS.map((c) => (c === r.col ? r.amount : '')), bal, r.text]);
    }
  });
  const outSum = ITEM_COLS.filter((c) => c !== 'in').reduce((a, c) => a + sums[c], 0);
  push('total', ['合計', '', '', ...ITEM_COLS.map((c) => cell(sums[c]) || 0), bal, '']);
  push('blank', []);
  push('summary', ['当月項目別出納', '', '', ...ITEM_COLS.map((c) => sums[c]), '出納/月', sums.in - outSum]);
  push('summary2', ['', '', '', '', '', '', '', '', '', '残高', bal]);
  // 金種表（現金チェックで数えた枚数）
  for (const c of cash.filter((x) => sides.includes(x.side))) {
    push('blank', []);
    const at = new Date(c.at);
    push('cashTitle', [`金種表（${sides.length > 1 ? SIDE_LABEL[c.side] : ''}${at.getMonth() + 1}月${at.getDate()}日 現金チェック）`]);
    push('cashHead', ['', '', '', '金種', '枚数', '金額']);
    if (c.counts) for (const [k, n] of Object.entries(c.counts).map(([k, n]) => [Number(k), n] as const).sort((a, b) => b[0] - a[0])) if (n) push('cash', ['', '', '', k, n, k * n]);
    push('cash', ['', '', '', '合計', '', c.amount]);
  }
  return { rows: out, kinds, title };
}
