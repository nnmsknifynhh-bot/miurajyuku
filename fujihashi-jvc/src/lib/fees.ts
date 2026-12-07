import type { AppData, FeeBill } from './types';
import { AppError } from './ledger';
import { addMonths, monthEnd, today, uid } from './util';

/** 回収期限（設定のルールによる。未確認のため選択式） */
export function feeDueDate(d: AppData, month: string): string {
  return d.settings.feeDueRule === 'targetMonthEnd' ? monthEnd(month) : monthEnd(addMonths(month, -1));
}

export const collected = (b: FeeBill) => b.collections.reduce((s, c) => s + c.amount, 0);
export const outstanding = (b: FeeBill) => Math.max(0, b.amount - collected(b));

/** 対象月の月謝袋を在籍家庭ぶん作成（既存は変更しない）。金額未設定の家庭は作らず名前を返す */
export function createBills(d: AppData, month: string, distributedOn?: string): { created: number; missing: string[] } {
  let created = 0;
  const missing: string[] = [];
  for (const h of d.households) {
    if (!h.active) continue;
    if (d.bills.some((b) => b.householdId === h.id && b.month === month)) continue;
    if (h.monthlyFee === null) {
      missing.push(h.name);
      continue;
    }
    d.bills.push({ id: uid('bill_'), householdId: h.id, month, amount: h.monthlyFee, distributedOn, dueDate: feeDueDate(d, month), collections: [] });
    created++;
  }
  return { created, missing };
}

/** 月謝の集金チェック（出納帳・現金残高には入れない） */
export function collectFee(d: AppData, billId: string, amount: number, date = today()) {
  const b = d.bills.find((x) => x.id === billId);
  if (!b) throw new AppError('月謝が見つかりません');
  const rest = outstanding(b);
  if (rest <= 0) throw new AppError('すでに全額集金済みです');
  if (!(amount > 0)) throw new AppError('金額を入力してください');
  if (amount > rest) throw new AppError(`未集金額（${rest.toLocaleString()}円）を超えています`);
  const c = { id: uid('col_'), date, amount };
  b.collections.push(c);
  return c;
}

/** 集金チェックの取り消し */
export function removeCollection(d: AppData, billId: string, collectionId: string) {
  const b = d.bills.find((x) => x.id === billId);
  if (!b) throw new AppError('月謝が見つかりません');
  b.collections = b.collections.filter((c) => c.id !== collectionId);
}

/**
 * 以前の版で出納帳に入れていた月謝を外す（集金チェックは残す）。
 * 取引は「取消」扱いにして履歴を残し、現金残高・CSV からは除く。
 */
export function moveFeesOffLedger(d: AppData) {
  if (d.settings.feesOffLedger) return;
  const at = new Date().toISOString();
  for (const t of d.txs) {
    if (t.category !== 'fee' || t.voided) continue;
    for (const b of d.bills) for (const c of b.collections) if (c.txId === t.id) delete c.txId;
    t.voided = { at, by: '自動', reason: '月謝は現金残高に含めない（女子の会計係にまとめて渡す）ため出納帳から外しました' };
  }
  d.settings.feesOffLedger = true;
}
