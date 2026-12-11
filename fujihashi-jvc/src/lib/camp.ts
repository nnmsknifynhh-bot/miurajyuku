// 合宿の会計。集金・支払いの状態は出納帳の取引（sourceKey）から求める。
// 出納帳で取り消すと、自動で未集金・未払いに戻る。
import type { AppData, Camp, CampMember, CampSplit, Tx } from './types';
import { activeTxs, addTx, AppError } from './ledger';
import { fmtDate, nowIso, today, uid } from './util';

export const SPLIT_LABEL: Record<CampSplit, string> = { person: '参加者全員で割る', household: '家庭ごとに割る', player: '選手だけで割る' };
export const CAMP_ROLE_LABEL = { player: '選手', parent: '保護者' } as const;

export function newCamp(name = '', startDate = today()): Camp {
  return { id: uid('camp_'), name, startDate, feePlayer: null, feeParent: null, members: [], createdAt: nowIso() };
}

const key = (c: Camp, kind: 'm' | 'x' | 'c', id: string) => `camp:${c.id}:${kind}:${id}`;
const txOf = (d: AppData, k: string) => activeTxs(d).find((t) => t.sourceKey === k);

export const campTxs = (d: AppData, c: Camp): Tx[] => activeTxs(d).filter((t) => t.related?.kind === 'camp' && t.related.id === c.id);
export const memberFee = (c: Camp, m: CampMember): number | null => m.amount ?? (m.role === 'player' ? c.feePlayer : c.feeParent);
export const feeTx = (d: AppData, c: Camp, m: CampMember) => txOf(d, key(c, 'm', m.id));
export const extraTx = (d: AppData, c: Camp, memberId: string) => txOf(d, key(c, 'x', memberId));
export const costTxs = (d: AppData, c: Camp) => campTxs(d, c).filter((t) => t.direction === 'out').sort((a, b) => a.date.localeCompare(b.date));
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

export function payCampCost(d: AppData, c: Camp, n: { date: string; payee: string; item: string; amount: number }) {
  if (!n.item.trim()) throw new AppError('内容を入力してください（例: 宿泊費）');
  const id = uid('cc_');
  return addTx(d, { date: n.date, counterparty: n.payee.trim() || n.item.trim(), amount: n.amount, direction: 'out', category: 'camp', description: `${label(c)} ${n.item.trim()}`, related: { kind: 'camp', id: c.id, subId: `c:${id}` }, sourceKey: key(c, 'c', id) });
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
  const diff = income - costs; // 実際の現金の差（＋なら余り）
  const plannedDiff = expected + extraExpected - costs; // 全員から集め終わったときの差
  return { expected, collected, unknown, extraExpected, extraCollected, costs, income, diff, plannedDiff, shortage: Math.max(0, costs - expected - extraExpected) };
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
