// 手元の現金とアプリの残高が合わないときの原因さがし。
// 「記録し忘れ」の候補（未集金・未払いのまま残っている項目）と、記録ミスのよくある形を差額から探す。
import type { AppData, Tx } from './types';
import { activeTxs, balance, CATEGORY_LABEL } from './ledger';
import { actLabel, driverBase, fareStats, parkingDue } from './day';
import { prepGroups } from './expense';
import { feesToCash, joinAmount, joinDue, JOIN_LABEL, outstanding } from './fees';
import { campStats } from './camp';
import { fmtDate, today, yen } from './util';

/** 記録し忘れの候補。dir = 現金がどちらに動いたはずか（in: 受け取った / out: 渡した） */
export interface Candidate { dir: 'in' | 'out'; group: string; label: string; amount: number; link: string }
export interface Hint { level: 'exact' | 'likely' | 'maybe' | 'tip'; title: string; detail?: string; link?: string }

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
          const fare = p.amountOverride ?? driverBase(act);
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
    for (const j of joinDue(d)) for (const k of j.kinds) out.push({ dir: 'in', group: '入会金・スポーツ保険', label: `${j.c.name}：${JOIN_LABEL[k]}`, amount: joinAmount(d.settings, k), link: '#/fees' });
  }
  for (const c of d.camps ?? []) {
    if (c.closedAt) continue;
    const st = campStats(d, c);
    const rest = st.expected - st.collected + st.extraExpected - st.extraCollected;
    if (rest > 0) out.push({ dir: 'in', group: '合宿費', label: `${c.name}（未集金の合計）`, amount: rest, link: '#/days' });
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
  const verb = dir === 'in' ? '受け取ったのに「受取・集金」を押していない' : '渡したのに「支払う・渡した」を押していない';

  // 1. 記録し忘れが1件でぴったり
  for (const c of cands) if (c.amount === m) hints.push({ level: 'exact', title: `${c.group}：${c.label} ${yen(c.amount)}`, detail: `差額とぴったり同じ金額です。${verb}可能性があります。`, link: c.link });
  // 2. 2件の合計でぴったり
  if (!hints.length && cands.length <= 150) {
    const pairs: Hint[] = [];
    for (let i = 0; i < cands.length && pairs.length < 3; i++)
      for (let j = i + 1; j < cands.length && pairs.length < 3; j++)
        if (cands[i].amount + cands[j].amount === m)
          pairs.push({ level: 'likely', title: `${cands[i].label} ＋ ${cands[j].label}`, detail: `${cands[i].group} ${yen(cands[i].amount)} ＋ ${cands[j].group} ${yen(cands[j].amount)} ＝ 差額と同じです。${verb}可能性があります。`, link: cands[i].link });
    hints.push(...pairs);
  }
  // 3. 記録した取引のミス
  const seen = new Map<string, Tx>();
  for (const x of txs) {
    const k = `${x.date}|${x.direction}|${x.amount}|${x.counterparty}`;
    const prev = seen.get(k);
    // 同じ出金が2回 → アプリの残高が少なくなる（現金が多く見える）。同じ入金が2回 → 現金が足りなく見える
    if (prev && ((x.direction === 'out') === (diff > 0)))
      hints.push({ level: x.amount === m ? 'exact' : 'maybe', title: `同じ取引が2回あります：${txLabel(x)}`, detail: '二重に記録していないか確認してください。間違いなら出納帳で片方を取り消します。', link: '#/ledger' });
    seen.set(k, x);
  }
  for (const x of txs) {
    // 実際には受け取っていない入金 / 実際には払っていない出金
    if (x.amount === m && ((x.direction === 'in') === (diff < 0)))
      hints.push({ level: 'likely', title: txLabel(x), detail: diff < 0 ? 'この入金を記録したのに、実際はまだ受け取っていない（または別の財布に入れた）可能性があります。' : 'この出金を記録したのに、実際はまだ渡していない可能性があります。', link: '#/ledger' });
    // 入金と出金を逆に記録 → 差は金額の2倍
    if (x.amount * 2 === m && ((x.direction === 'in') === (diff < 0)))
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
