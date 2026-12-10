// レシート番号（ノートに貼るレシートと帳簿の番号をそろえる）。年度ごとに1から（開始番号は設定で変更可）
import type { AppData } from './types';
import { actLabel } from './day';
import { CATEGORY } from './expense';
import { fiscalYearOf } from './util';

export interface ReceiptEntry {
  no: number;
  fy: number;
  date: string;
  label: string;
  person: string;
  amount: number;
  link: string;
  kind: 'expense' | 'parking';
}

export function receiptEntries(d: AppData): ReceiptEntry[] {
  const sm = d.settings.fiscalStartMonth;
  const out: ReceiptEntry[] = [];
  // 経費（同じレシートを分けた明細は1件にまとめる）
  const groups = new Map<string, ReceiptEntry>();
  for (const e of d.expenses) {
    if (!e.receiptNo) continue;
    const key = e.receiptGroup ?? e.id;
    const g = groups.get(key);
    if (g) {
      g.amount += e.amount;
      g.label += `・${CATEGORY[e.category]}`;
      continue;
    }
    const entry: ReceiptEntry = { no: e.receiptNo, fy: fiscalYearOf(e.date, sm), date: e.date, label: `${CATEGORY[e.category]}${e.items ? ` ${e.items}` : ''}`, person: e.purchaser, amount: e.amount, link: `#/expense/${e.id}`, kind: 'expense' };
    groups.set(key, entry);
    out.push(entry);
  }
  // 運転手のP代
  for (const day of d.days)
    for (const a of day.activities)
      for (const p of a.driverPay.payments)
        if (p.parkingReceiptNo && (p.parkingYen ?? 0) > 0)
          out.push({ no: p.parkingReceiptNo, fy: fiscalYearOf(day.date, sm), date: day.date, label: `P代（${actLabel(a)}）`, person: p.driverName, amount: p.parkingYen ?? 0, link: `#/day/${day.id}/${a.id}`, kind: 'parking' });
  return out.sort((a, b) => a.fy - b.fy || a.no - b.no || a.date.localeCompare(b.date));
}

/** その日付の年度で、次に付ける番号 */
export function nextReceiptNo(d: AppData, date: string): number {
  const fy = fiscalYearOf(date, d.settings.fiscalStartMonth);
  const start = d.settings.receiptStart?.[receiptStartKey(d, fy)] ?? 1;
  const used = receiptEntries(d).filter((r) => r.fy === fy).map((r) => r.no);
  return Math.max(start - 1, ...used) + 1;
}

/** 重複している番号と、抜けている番号 */
export function receiptProblems(d: AppData, fy: number): { dups: number[]; missing: number[] } {
  const nos = receiptEntries(d).filter((r) => r.fy === fy).map((r) => r.no);
  const count = new Map<number, number>();
  for (const n of nos) count.set(n, (count.get(n) ?? 0) + 1);
  const dups = [...count].filter(([, c]) => c > 1).map(([n]) => n);
  const start = d.settings.receiptStart?.[receiptStartKey(d, fy)] ?? 1;
  const max = Math.max(0, ...nos);
  const missing: number[] = [];
  for (let n = start; n <= max && missing.length < 50; n++) if (!count.has(n)) missing.push(n);
  return { dups, missing };
}

/** 年度の最初の番号の保存キー（ノートが男女別なので女子は別キー。男子は以前のまま年度だけ） */
export const receiptStartKey = (d: AppData, fy: number) => (d.side === 'girls' ? `girls:${fy}` : String(fy));

export const receiptLabel = (no?: number) => (no ? `No.${no}` : '');

/** 出納帳の取引に対応するレシート番号（経費の精算・運転手のP代） */
export function receiptNosForTx(d: AppData, t: AppData['txs'][number]): number[] {
  const rel = t.related;
  if (!rel) return [];
  if (rel.kind === 'expense') {
    const e = d.expenses.find((x) => x.id === rel.id);
    return e?.receiptNo ? [e.receiptNo] : [];
  }
  if (rel.kind === 'day' && rel.subId) {
    const pid = rel.subId.replace(/:parking$/, '');
    for (const day of d.days)
      for (const a of day.activities)
        for (const p of a.driverPay.payments) if (p.id === pid && p.parkingReceiptNo && (p.parkingYen ?? 0) > 0) return [p.parkingReceiptNo];
  }
  if (t.category === 'prepSettle' && rel.kind === 'day') {
    // 準備金の差額精算: その日・その人の準備金からの購入レシート
    return [...new Set(d.expenses.filter((e) => e.dayId === rel.id && e.funding === 'advance' && e.purchaser === t.counterparty && e.receiptNo).map((e) => e.receiptNo!))].sort((a, b) => a - b);
  }
  return [];
}
