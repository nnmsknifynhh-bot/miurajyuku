// 手元の現金とアプリの残高が合わないときの原因さがし。
// 「記録し忘れ」の候補（未集金・未払いのまま残っている項目）と、記録ミスのよくある形を差額から探す。
import type { AppData, Tx } from './types';
import { activeTxs, balance, CATEGORY_LABEL } from './ledger';
import { actLabel, driverFare, fareStats, perCarMode, parkingDue } from './day';
import { prepGroups } from './expense';
import { feeDepositStatus, feesMonthlyDeposit, feesToCash, joinAmount, joinDue, joinToCash, JOIN_LABEL, outstanding } from './fees';
import { campStats } from './camp';
import { duplicateExpensePairs, expenseLine } from './dupExpense';
import { fmtDate, today, yen } from './util';

/** 記録し忘れの候補。dir = 現金がどちらに動いたはずか（in: 受け取った / out: 渡した） */
export interface Candidate { dir: 'in' | 'out'; group: string; label: string; amount: number; link: string }
export interface Hint { level: 'exact' | 'likely' | 'maybe' | 'tip'; title: string; detail?: string; link?: string; parts?: ComboPart[] }

export interface ComboPart { amount: number; why: string; labels: { text: string; link: string }[]; more: number }

const comboWhy = (pending: boolean, diff: number) =>
  pending
    ? diff > 0
      ? '受け取ったのに「受取・集金」を押していない'
      : '渡したのに「支払う・渡した」を押していない'
    : diff > 0
      ? '出金を記録したのに、実際は渡していない'
      : '入金を記録したのに、実際は受け取っていない（別の財布に入れた）';

/** 差額 m になる組み合わせを、金額の種類ごとにまとめて探す */
function combos(d: AppData, cands: Candidate[], txs: Tx[], diff: number): Hint[] {
  const m = Math.abs(diff);
  type El = { amount: number; pending: boolean; text: string; link: string };
  const els: El[] = [
    ...cands.map((c) => ({ amount: c.amount, pending: true, text: `${c.group}：${c.label}`, link: c.link })),
    ...txs
      .filter((x) => x.category !== 'opening' && (x.direction === 'in') === (diff < 0))
      .map((x) => ({ amount: x.amount, pending: false, text: txLabel(x), link: '#/ledger' })),
  ].filter((e) => e.amount > 0 && e.amount <= m);
  // 金額＋種類ごとにまとめる（1,000円の交通費が何件もある場合など）
  const byKey = new Map<string, El[]>();
  for (const e of els) {
    const k = `${e.amount}|${e.pending ? 1 : 0}`;
    byKey.set(k, [...(byKey.get(k) ?? []), e]);
  }
  const keys = [...byKey.keys()].sort((a, b) => Number(b.split('|')[0]) - Number(a.split('|')[0]));
  const amt = (k: string) => Number(k.split('|')[0]);
  const cnt = (k: string) => byKey.get(k)!.length;
  const found: string[][] = [];
  const LIMIT = 400;
  for (let i = 0; i < keys.length && found.length < LIMIT; i++) {
    const a = amt(keys[i]);
    if (a === m) found.push([keys[i]]);
    for (let j = i; j < keys.length && found.length < LIMIT; j++) {
      if (j === i && cnt(keys[i]) < 2) continue;
      const ab = a + amt(keys[j]);
      if (ab === m) found.push([keys[i], keys[j]]);
      if (ab >= m) continue;
      for (let k = j; k < keys.length; k++) {
        const need = [keys[i], keys[j], keys[k]];
        const ok = need.every((x) => need.filter((y) => y === x).length <= cnt(x));
        if (ok && ab + amt(keys[k]) === m) found.push(need);
      }
    }
  }
  // 件数が少ないほど・候補が絞れているほど・端数のある金額を含むほど上に
  const score = (c: string[]) => c.length * 100 + c.reduce((s2, k) => s2 + Math.min(cnt(k), 20), 0) - (c.some((k) => amt(k) % 100 !== 0) ? 30 : 0);
  found.sort((x, y) => score(x) - score(y));
  return found.slice(0, 8).map((c) => {
    const uniq = [...new Set(c)];
    const parts: ComboPart[] = uniq.map((k) => {
      const list = byKey.get(k)!;
      const times = c.filter((x) => x === k).length;
      return { amount: amt(k) * times, why: `${times > 1 ? `${yen(amt(k))}×${times}件 ` : ''}${comboWhy(list[0].pending, diff)}`, labels: list.slice(0, 3).map((e) => ({ text: e.text, link: e.link })), more: Math.max(0, list.length - 3) };
    });
    return {
      level: c.length === 1 ? 'exact' : 'likely',
      title: c.length === 1 ? `${yen(m)}（差額とぴったり同じ金額）` : c.map((k) => yen(amt(k))).join(' ＋ ') + ` ＝ ${yen(m)}`,
      parts,
    } as Hint;
  });
}

export const DENOMS = [10000, 5000, 2000, 1000, 500, 100, 50, 10, 5, 1] as const;

export function pendingCandidates(d: AppData, t = today()): Candidate[] {
  const out: Candidate[] = [];
  for (const day of d.days)
    for (const act of day.activities) {
      const link = `#/day/${day.id}/${act.id}`;
      const name = `${fmtDate(day.date)} ${actLabel(act)}`;
      // 交通費の集金（記録し忘れると現金が多くなる）
      for (const u of fareStats(d.settings, act).unpaid) out.push({ dir: 'in', group: '交通費の集金', label: `${name}：${u.r.name}`, amount: u.fare, link });
      if (day.date > t) {
        // 未来の活動でも当番準備金は前もって渡すことがある
        for (const du of act.duties) if (!du.cancelled && !du.handedTxId && (du.amount ?? 0) > 0) out.push({ dir: 'out', group: '当番準備金', label: `${name}：${du.name}`, amount: du.amount!, link });
        continue;
      }
      for (const du of act.duties) if (!du.cancelled && !du.handedTxId && (du.amount ?? 0) > 0) out.push({ dir: 'out', group: '当番準備金', label: `${name}：${du.name}`, amount: du.amount!, link });
      for (const p of act.driverPay.payments) {
        if (!p.txId) {
          const fare = driverFare(act, p, perCarMode(d));
          if (fare !== null && fare + (p.parkingYen ?? 0) > 0) out.push({ dir: 'out', group: '運転手への交通費', label: `${name}：${p.driverName}`, amount: fare + (p.parkingYen ?? 0), link });
        } else if (parkingDue(p) > 0) out.push({ dir: 'out', group: '運転手への交通費', label: `${name}：${p.driverName}（P代）`, amount: parkingDue(p), link });
      }
    }
  for (const g of prepGroups(d)) {
    if (g.settled || !g.remaining) continue;
    const day = d.days.find((x) => x.id === g.dayId);
    if (!day || (day.date > t && g.remaining > 0)) continue;
    out.push({ dir: g.remaining > 0 ? 'out' : 'in', group: '準備金の差額精算', label: `${g.label}：${g.person}（${g.remaining > 0 ? '追加で渡す' : '返してもらう'}）`, amount: Math.abs(g.remaining), link: `#/day/${g.dayId}` });
  }
  for (const e of d.expenses) if (e.funding === 'self' && !e.settleTxId) out.push({ dir: 'out', group: '立て替えの精算', label: `${fmtDate(e.date)} ${e.purchaser}（${e.items || '経費'}）`, amount: e.amount, link: `#/expense/${e.id}` });
  if (feesToCash(d)) {
    for (const b of d.bills) {
      const rest = outstanding(b);
      if (rest <= 0 || b.month > t.slice(0, 7)) continue;
      const h = d.households.find((x) => x.id === b.householdId);
      out.push({ dir: 'in', group: '月謝', label: `${Number(b.month.slice(5))}月分：${h?.name ?? ''}`, amount: rest, link: '#/fees' });
    }
  }
  if (joinToCash(d)) for (const j of joinDue(d)) for (const k of j.kinds) out.push({ dir: 'in', group: '入会金・スポーツ保険', label: `${j.c.name}：${JOIN_LABEL[k]}`, amount: joinAmount(d.settings, k), link: '#/fees' });
  for (const c of d.camps ?? []) {
    if (c.closedAt) continue;
    const st = campStats(d, c);
    const rest = st.expected - st.collected + st.extraExpected - st.extraCollected;
    if (rest > 0) out.push({ dir: 'in', group: '合宿費', label: `${c.name}（未集金の合計）`, amount: rest, link: '#/days' });
    const rrest = (c.refund?.total ?? 0) - st.refunded;
    if (rrest > 0) out.push({ dir: 'out', group: '合宿費の返金', label: `${c.name}（未返金の合計）`, amount: rrest, link: '#/days' });
  }
  return out;
}

const txLabel = (t: Tx) => `${fmtDate(t.date)} ${t.direction === 'in' ? '入金' : '出金'} ${t.counterparty} ${yen(t.amount)}（${t.description || CATEGORY_LABEL[t.category]}）`;

/** 隣り合う数字を入れ替えた金額（1,890 → 1,980 など） */
function swaps(n: number): number[] {
  const s = String(n);
  const out: number[] = [];
  for (let i = 0; i + 1 < s.length; i++) {
    if (s[i] === s[i + 1]) continue;
    const x = s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2);
    if (x[0] !== '0') out.push(Number(x));
  }
  return out;
}

export function cashCheck(d: AppData, actual: number, t = today()) {
  const app = balance(d, t); // 今日までの取引で計算（未来の日付の取引は入れない）
  const diff = actual - app; // + 現金が多い / − 現金が足りない
  const m = Math.abs(diff);
  const hints: Hint[] = [];
  if (diff === 0) return { app, diff, hints, groups: [] as { group: string; items: Candidate[]; total: number }[] };
  const dir: 'in' | 'out' = diff > 0 ? 'in' : 'out';
  const cands = pendingCandidates(d, t).filter((c) => c.dir === dir);
  const txs = activeTxs(d).filter((x) => x.date <= t);

  // 0. まだ出納帳に入れていない月謝（女子: 全員そろってから月ごとにまとめて入れる）
  if (feesMonthlyDeposit(d) && diff > 0) {
    const months = [...new Set(d.bills.map((b) => b.month))].sort();
    const rows = months.map((mo) => ({ mo, a: feeDepositStatus(d, mo).pendingAmount })).filter((x) => x.a > 0);
    const sum = rows.reduce((a, x) => a + x.a, 0);
    if (sum > 0)
      hints.push({ level: sum === m ? 'exact' : 'likely', title: `まだ出納帳に入れていない月謝 ${yen(sum)} が手元にあります`, detail: `${rows.map((x) => `${Number(x.mo.slice(5))}月分 ${yen(x.a)}`).join('、')}。月謝袋のお金を除いて数えるか、全員そろったら月謝の画面で「出納帳に入れる」を押してください。`, link: '#/fees' });
  }
  // 1. 差額になる組み合わせ（1〜3件）。「記録し忘れ」と「記録したのに実際は動いていないお金」の両方から探す
  hints.push(...combos(d, cands, txs, diff));
  // 3. 記録した取引のミス
  const seen = new Map<string, Tx>();
  for (const x of txs) {
    const k = `${x.date}|${x.direction}|${x.amount}|${x.counterparty}|${x.description}|${x.related?.id ?? ''}|${x.related?.subId ?? ''}`;
    const prev = seen.get(k);
    // 同じ出金が2回 → アプリの残高が少なくなる（現金が多く見える）。同じ入金が2回 → 現金が足りなく見える
    if (prev && ((x.direction === 'out') === (diff > 0)))
      hints.push({ level: x.amount === m ? 'exact' : 'maybe', title: `同じ取引が2回あります：${txLabel(x)}`, detail: '二重に記録していないか確認してください。間違いなら出納帳で片方を取り消します。', link: '#/ledger' });
    seen.set(k, x);
  }
  // 同じ経費を2か所から入れた（活動ページと経費のタブなど）→ 出金が2回でアプリの残高が少なくなる（現金が多く見える）
  if (diff > 0)
    for (const [a, b] of duplicateExpensePairs(d))
      hints.push({ level: a.amount === m ? 'exact' : 'maybe', title: `同じような経費が2件あります：${expenseLine(d, a)} と ${expenseLine(d, b)}`, detail: '活動ページと経費のタブの両方から入れていませんか？ 二重なら、経費の画面で片方を開いて削除してください。', link: `#/expense/${b.id}` });
  for (const x of txs) {
    // 実際には受け取っていない入金 / 実際には払っていない出金
    // 入金と出金を逆に記録 → 差は金額の2倍（各画面のボタンで記録したものは向きを間違えないので、手で記帳したものだけ）
    if (!x.related && !x.sourceKey && x.amount * 2 === m && ((x.direction === 'in') === (diff < 0)))
      hints.push({ level: 'likely', title: `入金と出金が逆かも：${txLabel(x)}`, detail: `金額の2倍（${yen(m)}）がずれています。${x.direction === 'in' ? '出金' : '入金'}のはずではありませんか？`, link: '#/ledger' });
    // 金額の打ち間違い（数字の入れ替え、0の数）
    const wrong = [...swaps(x.amount), x.amount * 10, Math.round(x.amount / 10)].filter((w) => w !== x.amount && Math.abs(w - x.amount) === m);
    for (const w of wrong) {
      // 正しくは w だった場合にアプリの残高がどちらにずれるか
      const fix = x.direction === 'in' ? w - x.amount : x.amount - w;
      if (Math.sign(fix) === Math.sign(diff)) hints.push({ level: 'maybe', title: `金額の打ち間違いかも：${txLabel(x)}`, detail: `本当は ${yen(w)} ではありませんか？`, link: '#/ledger' });
    }
  }
  // 4. 候補の一覧（種類ごと）
  const groups = [...new Set(cands.map((c) => c.group))].map((g) => {
    const items = cands.filter((c) => c.group === g);
    return { group: g, items, total: items.reduce((a, c) => a + c.amount, 0) };
  });
  // 5. よくある原因
  if (m % 1000 === 0 && m <= 10000) hints.push({ level: 'tip', title: 'お札の数え間違い', detail: `${yen(m)}はお札の枚数で起きやすい差です。千円札・五千円札・一万円札をもう一度数えてみてください。` });
  if (m < 100) hints.push({ level: 'tip', title: '小銭・おつり', detail: '小銭の数え間違いや、おつりの渡し間違いが考えられます。100円未満の差なら、レシートと準備金の差額精算の金額も確かめてください。' });
  if (m % 9 === 0 && m >= 9 && m <= 90000) hints.push({ level: 'tip', title: '数字の入れ替え', detail: `差額が9の倍数です。「1,890 と 1,980」のように、数字を入れ替えて記録した取引がないか確かめてください。` });
  if (diff > 0 && !feesToCash(d)) hints.push({ level: 'tip', title: '月謝が混ざっていませんか', detail: '男子の月謝はアプリの現金残高に入れていません。月謝袋のお金を同じ財布に入れていると、その分だけ現金が多くなります。' });
  if (diff > 0) hints.push({ level: 'tip', title: '部費を受け取った', detail: '女子会計から部費を受け取ったときは、出納帳の「＋記帳」で入金として記録します。' });
  if (diff < 0) hints.push({ level: 'tip', title: 'レシートのない支払い', detail: '寸志・駐車場代・おつりなど、レシートがなくて記録していない支払いがないか思い出してください。出納帳の「＋記帳」で記録できます。' });
  const future = activeTxs(d).filter((x) => x.date > t);
  if (future.length) hints.push({ level: 'tip', title: `明日以降の日付の取引が${future.length}件あります`, detail: `${future.slice(0, 3).map(txLabel).join('／')}${future.length > 3 ? ' など' : ''}。この残高には入れていません。日付を間違えていないか確かめてください。`, link: '#/ledger' });
  return { app, diff, hints, groups };
}
