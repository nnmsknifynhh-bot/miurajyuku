import { FEE_BY_GRADE_DEFAULT, SIDE_LABEL, type AppData, type Child, type FeeBill, type FeeByGrade, type FeeCollection, type Household, type JoinPaid, type Settings } from './types';
import { addTx, AppError, voidTx } from './ledger';
import { addMonths, monthEnd, normalizeText, today, uid } from './util';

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
    const fee = householdFee(d.settings, h);
    if (fee === null) {
      missing.push(h.name);
      continue;
    }
    d.bills.push({ id: uid('bill_'), householdId: h.id, month, amount: fee, distributedOn, dueDate: feeDueDate(d, month), collections: [] });
    created++;
  }
  return { created, missing };
}

/** 月謝の集金を受け取るたびに現金残高に入れるか（未設定は 入れない＝集金チェックだけ。女子は全員そろったら月ごとにまとめて出納帳に入れる） */
export function feesToCash(d: AppData): boolean {
  const side = d.side ?? 'boys';
  return d.settings.feesToCash?.[side] ?? false;
}

/** 入会金・スポーツ保険を現金残高に入れるか（女子は入れる。男子は月謝と同じ設定） */
export function joinToCash(d: AppData): boolean {
  const side = d.side ?? 'boys';
  return d.settings.feesToCash?.[side] ?? side === 'girls';
}

/** 月ごとにまとめて出納帳に入れる側か（女子で、受け取るたびには入れない設定のとき） */
export const feesMonthlyDeposit = (d: AppData) => (d.side ?? 'boys') === 'girls' && !feesToCash(d);

const activeTx = (d: AppData, id?: string) => !!id && d.txs.some((t) => t.id === id && !t.voided);

/** その月の月謝のうち、まだ出納帳に入れていない集金 */
export function feeDepositStatus(d: AppData, month: string) {
  const bills = d.bills.filter((b) => b.month === month);
  const pending: { bill: FeeBill; c: FeeCollection }[] = [];
  let entered = 0;
  for (const b of bills)
    for (const c of b.collections) {
      if (activeTx(d, c.txId) || activeTx(d, c.depositTxId)) entered += c.amount;
      else pending.push({ bill: b, c });
    }
  const pendingAmount = pending.reduce((a, x) => a + x.c.amount, 0);
  const unpaid = bills.filter((b) => outstanding(b) > 0).length;
  return { pending, pendingAmount, entered, unpaid, households: new Set(pending.map((x) => x.bill.householdId)).size };
}

/** 集まった月謝を、月ごとにまとめて出納帳に入金として記録（例: 12月女子部費（15家庭）） */
export function depositFees(d: AppData, month: string, date = today()) {
  const st = feeDepositStatus(d, month);
  if (st.pendingAmount <= 0) throw new AppError('出納帳に入れていない月謝はありません');
  const m = Number(month.slice(5));
  const n = d.txs.filter((t) => t.related?.kind === 'feeMonth' && t.related.id === month).length;
  const tx = addTx(d, {
    date,
    counterparty: '月謝袋',
    amount: st.pendingAmount,
    direction: 'in',
    category: 'fee',
    description: `${m}月${SIDE_LABEL[d.side ?? 'boys']}部費（${st.households}家庭）`,
    related: { kind: 'feeMonth', id: month },
    sourceKey: `feeMonth:${d.side ?? 'boys'}:${month}:${n}`,
  });
  for (const x of st.pending) x.c.depositTxId = tx.id;
  return tx;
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
  if (c && activeTx(d, c.depositTxId)) throw new AppError('出納帳に入れたあとの月謝です。先に出納帳でその入金（〇月部費）を取り消してください');
  if (c?.txId && d.txs.some((t) => t.id === c.txId && !t.voided)) voidTx(d, c.txId, '月謝の集金チェックを取り消し');
  b.collections = b.collections.filter((x) => x.id !== collectionId);
}

// ---------- 男子の月謝を女子の会計係が預かる ----------

/** 男子の月謝: 月ごとの集金額と、女子に渡した額（full = 男女すべてのデータ） */
export function boysFeeMonths(full: AppData): { month: string; collected: number; transferred: number; rest: number; billed: number; unpaid: number }[] {
  const map = new Map<string, { collected: number; transferred: number; billed: number; unpaid: number }>();
  const get = (m: string) => map.get(m) ?? { collected: 0, transferred: 0, billed: 0, unpaid: 0 };
  for (const b of full.bills) {
    if ((b.side ?? 'boys') !== 'boys') continue;
    const m = get(b.month);
    m.collected += collected(b);
    m.billed++;
    if (outstanding(b) > 0) m.unpaid++;
    map.set(b.month, m);
  }
  for (const t of full.feeTransfers ?? []) {
    if (t.txId && full.txs.some((x) => x.id === t.txId && x.voided)) continue; // 取り消した預かり
    const m = get(t.month);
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

/** 男子の会計係が「女子の会計係に渡す」を押した記録（全員の集金が済んだ月だけ） */
export function handOverBoysFees(full: AppData, month: string, date = today()) {
  const m = boysFeeMonths(full).find((x) => x.month === month);
  if (!m || m.billed === 0) throw new AppError('この月の月謝袋がありません');
  if (m.unpaid > 0) throw new AppError(`まだ ${m.unpaid}家庭 が未回収です`);
  if (m.rest <= 0) throw new AppError('渡す月謝はありません');
  const h = { id: uid('fh_'), month, amount: m.rest, date };
  full.feeHandovers = [...(full.feeHandovers ?? []), h];
  return h;
}

/** その月の「渡した」記録（女子がまだ預かっていない分） */
export const pendingHandovers = (full: AppData, month?: string) => {
  const got = boysFeeMonths(full);
  return (full.feeHandovers ?? []).filter((h) => (!month || h.month === month) && (got.find((x) => x.month === h.month)?.rest ?? 0) > 0);
};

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

// ---------- 学年別の月謝 ----------

export const feeTable = (s: Settings): FeeByGrade => ({ ...FEE_BY_GRADE_DEFAULT, ...s.feeByGrade });

/** 学年（例: 5年・小5・年長）から月謝。読めない学年は null */
export function gradeFee(s: Settings, grade?: string): number | null {
  const g = normalizeText(grade ?? '').replace(/\s/g, '');
  if (!g) return null;
  const t = feeTable(s);
  if (/年長/.test(g)) return t.k;
  const n = Number(g.match(/[1-6]/)?.[0]);
  if (n >= 5) return t.g56;
  if (n >= 3) return t.g34;
  if (n >= 1) return t.g12;
  return null;
}

/** 家庭の月謝を学年から計算（子どもごとの合計）。学年が読めない子がいれば null */
export function autoFee(s: Settings, h: Household): { total: number | null; lines: { name: string; grade?: string; fee: number | null }[] } {
  const lines = h.children.map((c) => ({ name: c.name, grade: c.grade, fee: gradeFee(s, c.grade) }));
  const total = lines.length && lines.every((l) => l.fee !== null) ? lines.reduce((a, l) => a + (l.fee ?? 0), 0) : null;
  return { total, lines };
}

/** 月謝袋に使う金額（自動計算の家庭は作成時の学年で計算） */
export function householdFee(s: Settings, h: Household): number | null {
  return h.feeAuto ? autoFee(s, h).total : h.monthlyFee;
}

// ---------- 入部時の入会金・スポーツ保険 ----------

export type JoinKind = 'entry' | 'insurance';
export const JOIN_LABEL: Record<JoinKind, string> = { entry: '入会金', insurance: 'スポーツ保険' };
export const joinAmount = (s: Settings, k: JoinKind) => (k === 'entry' ? (s.entryFee ?? 2000) : (s.insuranceFee ?? 800));

/** 入部時の受け取りがまだの子 */
export function joinDue(d: AppData) {
  const out: { h: Household; c: Child; kinds: JoinKind[] }[] = [];
  for (const h of d.households)
    for (const c of h.children) {
      if (!c.joinPending) continue;
      const kinds = (['entry', 'insurance'] as JoinKind[]).filter((k) => !c[k]);
      if (kinds.length) out.push({ h, c, kinds });
    }
  return out;
}

/** 入会金・スポーツ保険の受け取り（月謝と同じく、現金に入れる設定の側だけ出納帳にも記録） */
export function collectJoin(d: AppData, householdId: string, childId: string, kind: JoinKind, date = today()) {
  const h = d.households.find((x) => x.id === householdId);
  const c = h?.children.find((x) => x.id === childId);
  if (!h || !c) throw new AppError('選手が見つかりません');
  if (c[kind]) throw new AppError(`${JOIN_LABEL[kind]}はすでに受け取っています`);
  const amount = joinAmount(d.settings, kind);
  const rec: JoinPaid = { date, amount };
  if (joinToCash(d) && amount > 0) {
    rec.txId = addTx(d, { date, counterparty: h.guardian || h.name, amount, direction: 'in', category: 'join', description: `${JOIN_LABEL[kind]}（${c.name}）`, related: { kind: 'join', id: h.id, subId: `${c.id}:${kind}` }, sourceKey: `join:${c.id}:${kind}` }).id;
  }
  c[kind] = rec;
}

export function cancelJoin(d: AppData, householdId: string, childId: string, kind: JoinKind) {
  const c = d.households.find((x) => x.id === householdId)?.children.find((x) => x.id === childId);
  const rec = c?.[kind];
  if (!c || !rec) return;
  if (rec.txId && d.txs.some((t) => t.id === rec.txId && !t.voided)) voidTx(d, rec.txId, `${JOIN_LABEL[kind]}の受け取りを取り消し`);
  delete c[kind];
}
