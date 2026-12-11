import type { AppData, FeeBill } from './types';
import { addTx, AppError, voidTx } from './ledger';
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
    if (!h.active || h.feeOtherSide) continue;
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

/** 月謝の集金を現金残高に入れるか（男子: 入れない＝集金チェックだけ、女子: 入れる。設定で変更可） */
export function feesToCash(d: AppData): boolean {
  const side = d.side ?? 'boys';
  return d.settings.feesToCash?.[side] ?? side === 'girls';
}

/** 月謝の集金。男子は集金チェックだけ、女子は現金の入金も記録 */
export function collectFee(d: AppData, billId: string, amount: number, date = today()) {
  const b = d.bills.find((x) => x.id === billId);
  if (!b) throw new AppError('月謝が見つかりません');
  const rest = outstanding(b);
  if (rest <= 0) throw new AppError('すでに全額集金済みです');
  if (!(amount > 0)) throw new AppError('金額を入力してください');
  if (amount > rest) throw new AppError(`未集金額（${rest.toLocaleString()}円）を超えています`);
  const c: FeeBill['collections'][number] = { id: uid('col_'), date, amount };
  if (feesToCash(d)) {
    const h = d.households.find((x) => x.id === b.householdId);
    c.txId = addTx(d, {
      date,
      counterparty: h?.guardian || h?.name || '',
      amount,
      direction: 'in',
      category: 'fee',
      description: `${Number(b.month.slice(5))}月分 月謝（${h?.name ?? ''}）`,
      related: { kind: 'fee', id: b.id },
      sourceKey: `fee:${b.id}:${c.id}`,
    }).id;
  }
  b.collections.push(c);
  return c;
}

/** 集金チェックの取り消し（現金に入れていた場合は出納帳も取消） */
export function removeCollection(d: AppData, billId: string, collectionId: string) {
  const b = d.bills.find((x) => x.id === billId);
  if (!b) throw new AppError('月謝が見つかりません');
  const c = b.collections.find((x) => x.id === collectionId);
  if (c?.txId && d.txs.some((t) => t.id === c.txId && !t.voided)) voidTx(d, c.txId, '月謝の集金チェックを取り消し');
  b.collections = b.collections.filter((x) => x.id !== collectionId);
}

// ---------- 男子の月謝を女子の会計係が預かる ----------

/** 男子の月謝: 月ごとの集金額と、女子に渡した額（full = 男女すべてのデータ） */
export function boysFeeMonths(full: AppData): { month: string; collected: number; transferred: number; rest: number }[] {
  const map = new Map<string, { collected: number; transferred: number }>();
  for (const b of full.bills) {
    if ((b.side ?? 'boys') !== 'boys') continue;
    const m = map.get(b.month) ?? { collected: 0, transferred: 0 };
    m.collected += collected(b);
    map.set(b.month, m);
  }
  for (const t of full.feeTransfers ?? []) {
    if (t.txId && full.txs.some((x) => x.id === t.txId && x.voided)) continue; // 取り消した預かり
    const m = map.get(t.month) ?? { collected: 0, transferred: 0 };
    m.transferred += t.amount;
    map.set(t.month, m);
  }
  return [...map].map(([month, v]) => ({ month, ...v, rest: v.collected - v.transferred })).sort((a, b) => a.month.localeCompare(b.month));
}

/** 女子の会計係が男子から月謝を預かった（女子の現金に入金） */
export function receiveBoysFees(d: AppData, month: string, amount: number, date = today()) {
  if ((d.side ?? 'boys') !== 'girls') throw new AppError('女子の画面で記録してください');
  if (!(amount > 0)) throw new AppError('金額を入力してください');
  const id = uid('ft_');
  const tx = addTx(d, {
    date,
    counterparty: '男子の会計係',
    amount,
    direction: 'in',
    category: 'feeTransfer',
    description: `${Number(month.slice(5))}月分 男子の月謝を預かり`,
    sourceKey: `feeTransfer:${id}`,
  });
  d.feeTransfers = [...(d.feeTransfers ?? []), { id, month, amount, date, txId: tx.id }];
  return tx;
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
