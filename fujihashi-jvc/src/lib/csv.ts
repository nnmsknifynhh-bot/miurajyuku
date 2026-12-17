import { CAMP_ROLE_LABEL, campStats, costTxs, extraTx, feeTx, memberFee } from './camp';
import type { AppData } from './types';
import { SIDE_LABEL } from './types';
import { sideView } from './side';
import { CATEGORY_LABEL } from './ledger';
import { receiptEntries, receiptNosForTx } from './receipts';
import { collected, outstanding } from './fees';
import { actLabel, allRiders, fareBalance, dayTitle, riderFare, ROLE_LABEL } from './day';
import { CATEGORY, FUNDING, prepGroups } from './expense';
import { compact } from './carParser';

const esc = (v: unknown) => {
  if (typeof v === 'number') return String(v); // 数値（マイナスも）はそのまま
  const s = String(v ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // CSV インジェクション対策
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCsv(rows: unknown[][]): string {
  return '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

const txDate = (d: AppData, id?: string) => (id ? (d.txs.find((t) => t.id === id)?.date ?? '') : '');

export function ledgerCsv(d: AppData, from: string, to: string): string {
  const rel = (t: AppData['txs'][number]) => {
    if (!t.related) return '';
    if (t.related.kind === 'day') {
      const day = d.days.find((x) => x.id === t.related!.id);
      return day ? `${day.date} ${dayTitle(day)}` : '';
    }
    if (t.related.kind === 'expense') return '経費';
    if (t.related.kind === 'camp') {
      const c = d.camps?.find((x) => x.id === t.related!.id);
      return c ? `${c.startDate} ${c.name || '合宿'}` : '合宿';
    }
    return '月謝';
  };
  const rows: unknown[][] = [['日付', '区分', '相手', '入金', '出金', '残高', '内容', '科目', 'レシート番号', '関連する活動']];
  const entries = ledgerEntries(d, rel);
  // 期間の前までの現金残高（前期繰越）から、行ごとの残高を計算する
  // 科目「繰越」の入金（前年度からの繰越金）は、期間内の日付でも「前期繰越」の行にまとめる
  const isOpening = (e: LedgerEntry) => e.date < from || (e.opening && e.date <= to);
  const opening = entries.filter(isOpening).reduce((a2, e) => a2 + e.signed, 0);
  let bal = opening;
  let inSum = 0;
  let outSum = 0;
  rows.push(['', '前期繰越', '', '', '', opening, '', '', '', '']);
  for (const e of entries.filter((x) => !isOpening(x) && x.date >= from && x.date <= to)) {
    bal += e.signed;
    if (e.signed > 0) inSum += e.signed;
    else outSum -= e.signed;
    rows.push([e.date, e.signed > 0 ? '入金' : '出金', e.who, e.signed > 0 ? e.signed : '', e.signed < 0 ? -e.signed : '', bal, e.text, e.cat, e.receipt, e.rel]);
  }
  rows.push([]);
  rows.push(['', '合計', '', inSum, outSum, '', '', '', '', '']);
  rows.push(['', '期末残高', '', '', '', bal, '', '', '', '']);
  return toCsv(rows);
}

export function feesCsv(d: AppData): string {
  const rows: unknown[][] = [['対象月', '家庭', '保護者', '請求額', '配布日', '回収期限', '回収済み', '未回収', '最終集金日']];
  for (const b of [...d.bills].sort((a, b2) => a.month.localeCompare(b2.month))) {
    const h = d.households.find((x) => x.id === b.householdId);
    rows.push([b.month, h?.name, h?.guardian, b.amount, b.distributedOn ?? '', b.dueDate, collected(b), outstanding(b), b.collections.at(-1)?.date ?? '']);
  }
  return toCsv(rows);
}

export function transportCsv(d: AppData): string {
  const rows: unknown[][] = [['日付', '活動（チーム）', '高速利用', '車', '氏名', '分類', '集金額', '集金済み', '集金日']];
  for (const day of [...d.days].sort((a, b) => a.date.localeCompare(b.date)))
    for (const act of day.activities)
      for (const { car, r } of allRiders(act)) {
        const f = riderFare(d.settings, act, r);
        rows.push([day.date, actLabel(act), act.usesHighway === null ? '要確認' : act.usesHighway ? 'あり' : 'なし', car.name, r.name, ROLE_LABEL[r.role], f ?? '要確認', r.txId ? '済' : '', txDate(d, r.txId)]);
      }
  return toCsv(rows);
}

export function expensesCsv(d: AppData): string {
  const rows: unknown[][] = [['レシート番号', '購入日', '購入者', '品目', '分類', '金額', '支払い元', '関連する活動', '精算日', 'レシート枚数']];
  for (const e of [...d.expenses].sort((a, b) => a.date.localeCompare(b.date))) {
    const day = d.days.find((x) => x.id === e.dayId);
    rows.push([e.receiptNo ? `No.${e.receiptNo}` : '', e.date, e.purchaser, e.items, CATEGORY[e.category], e.amount, FUNDING[e.funding], day ? `${day.date} ${dayTitle(day)}` : '', txDate(d, e.settleTxId), e.receiptIds.length]);
  }
  return toCsv(rows);
}

/** スマホ（iPhone など）では共有シートを開き、「ファイルに保存」や Numbers・Excel・LINE などへ渡せるようにする */
export async function download(filename: string, content: string | Blob, type = 'text/csv;charset=utf-8') {
  const blob = typeof content === 'string' ? new Blob([content], { type }) : content;
  const mobile = typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent + (navigator.maxTouchPoints > 1 ? ' iPad' : ''));
  if (mobile && typeof navigator.canShare === 'function') {
    const file = new File([blob], filename, { type: blob.type || type });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return; // 共有シートを閉じただけ
        // 共有できなかったときは従来どおりのダウンロードへ
      }
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** レシート番号順の一覧（ノートとの照合用） */
export function receiptsCsv(d: AppData): string {
  const rows: unknown[][] = [['年度', 'レシート番号', '日付', '内容', '購入者・運転手', '金額']];
  for (const r of receiptEntries(d)) rows.push([`${r.fy}年度`, `No.${r.no}`, r.date, r.label, r.person, r.amount]);
  return toCsv(rows);
}

interface LedgerEntry { date: string; order: string; who: string; signed: number; text: string; cat: string; receipt: string; rel: string; opening?: boolean }

/**
 * CSV 用の出納帳の行。
 * 精算が済んだ当番準備金は「渡した額」「返ってきた額」を載せず、実際の購入（レシート）を出金として載せる
 * （差し引きは同じなので残高は変わらない）。精算前の準備金は現金が出たままなので「未精算」として残す。
 */
export function ledgerEntries(d: AppData, rel: (t: AppData['txs'][number]) => string = () => ''): LedgerEntry[] {
  const key = (dayId: string, person: string) => `${dayId}|${compact(person)}`;
  const settled = new Set(prepGroups(d).filter((g) => g.settled).map((g) => key(g.dayId, g.person)));
  const out: LedgerEntry[] = [];
  for (const t of d.txs) {
    if (t.voided) continue;
    const dayId = t.related?.kind === 'day' ? t.related.id : '';
    const isPrep = t.category === 'prep' || t.category === 'prepSettle';
    if (isPrep && settled.has(key(dayId, t.counterparty))) continue; // 購入の行に置き換える
    out.push({
      date: t.date,
      order: t.createdAt,
      who: t.counterparty,
      signed: t.direction === 'in' ? t.amount : -t.amount,
      text: t.category === 'prep' ? `${t.description}（未精算）` : t.description,
      cat: CATEGORY_LABEL[t.category],
      receipt: receiptNosForTx(d, t).map((n) => `No.${n}`).join('・'),
      rel: rel(t),
      opening: t.category === 'opening',
    });
  }
  // 精算済みの準備金で買ったもの（レシートの金額）
  for (const e of d.expenses) {
    if (e.funding !== 'advance' || !e.dayId || !settled.has(key(e.dayId, e.purchaser))) continue;
    const day = d.days.find((x) => x.id === e.dayId);
    const act = day?.activities.find((a) => a.id === e.activityId);
    out.push({
      date: e.date,
      order: e.createdAt,
      who: e.purchaser,
      signed: -e.amount,
      text: `${CATEGORY[e.category]}${e.items ? ` ${e.items}` : ''}（当番準備金で購入）`,
      cat: `経費（${CATEGORY[e.category]}）`,
      receipt: e.receiptNo ? `No.${e.receiptNo}` : '',
      rel: day ? `${day.date} ${act ? actLabel(act) : dayTitle(day)}` : '',
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.order.localeCompare(b.order));
}

/**
 * 男女合算の出納帳 CSV。「チーム」列を付けて男子・女子の順に並べ、
 * それぞれの前期繰越・合計・期末残高と、男女合計の残高を出す（現金は男女別に管理）。
 */
export function ledgerCsvCombined(full: AppData, from: string, to: string): string {
  const rows: unknown[][] = [['チーム', '日付', '区分', '相手', '入金', '出金', '残高', '内容', '科目', 'レシート番号', '関連する活動']];
  const summary: { side: string; opening: number; inSum: number; outSum: number; end: number }[] = [];
  for (const side of ['boys', 'girls'] as const) {
    const v = sideView(full, side);
    const label = SIDE_LABEL[side];
    const rel = (t: AppData['txs'][number]) => {
      if (t.related?.kind !== 'day') return '';
      const day = v.days.find((x) => x.id === t.related!.id);
      return day ? `${day.date} ${dayTitle(day)}` : '';
    };
    const entries = ledgerEntries(v, rel);
    const isOpening = (e: LedgerEntry) => e.date < from || (e.opening && e.date <= to);
    const opening = entries.filter(isOpening).reduce((a, e) => a + e.signed, 0);
    let bal = opening;
    let inSum = 0;
    let outSum = 0;
    rows.push([label, '', '前期繰越', '', '', '', opening, '', '', '', '']);
    for (const e of entries.filter((x) => !isOpening(x) && x.date >= from && x.date <= to)) {
      bal += e.signed;
      if (e.signed > 0) inSum += e.signed;
      else outSum -= e.signed;
      rows.push([label, e.date, e.signed > 0 ? '入金' : '出金', e.who, e.signed > 0 ? e.signed : '', e.signed < 0 ? -e.signed : '', bal, e.text, e.cat, e.receipt, e.rel]);
    }
    rows.push([label, '', '合計', '', inSum, outSum, '', '', '', '', '']);
    rows.push([label, '', '期末残高', '', '', '', bal, '', '', '', '']);
    rows.push([]);
    summary.push({ side: label, opening, inSum, outSum, end: bal });
  }
  const sum = (k: 'opening' | 'inSum' | 'outSum' | 'end') => summary.reduce((a, x) => a + x[k], 0);
  rows.push(['男女合計', '', '前期繰越', '', '', '', sum('opening'), '', '', '', '']);
  rows.push(['男女合計', '', '合計', '', sum('inSum'), sum('outSum'), '', '', '', '', '']);
  rows.push(['男女合計', '', '期末残高', '', '', '', sum('end'), summary.map((x) => `${x.side} ${x.end.toLocaleString()}円`).join(' ／ '), '', '', '']);
  return toCsv(rows);
}

/** 遠征ごとの交通費の収支（余り→部費へ／不足→部費から） */
export function fareBalanceCsv(d: AppData): string {
  const rows: unknown[][] = [['日付', '活動（チーム）', '高速利用', '集めた交通費', '運転手へ支払い（交通費・P代）', '差額', '結果']];
  let sumIn = 0;
  let sumOut = 0;
  for (const day of [...d.days].sort((a, b) => a.date.localeCompare(b.date)))
    for (const act of day.activities) {
      const fb = fareBalance(d, act);
      if (fb.collected === 0 && fb.paid === 0) continue;
      sumIn += fb.collected;
      sumOut += fb.paid;
      rows.push([day.date, actLabel(act), act.usesHighway === null ? '要確認' : act.usesHighway ? 'あり' : 'なし', fb.collected, fb.paid, fb.diff, `${fb.diff >= 0 ? '余り→部費へ' : '不足→部費から'}${fb.done ? '' : '（未完了）'}`]);
    }
  rows.push(['', '合計', '', sumIn, sumOut, sumIn - sumOut, sumIn - sumOut >= 0 ? '余り→部費へ' : '不足→部費から']);
  return toCsv(rows);
}

/** 合宿の参加者・集金・支払い・収支 */
export function campsCsv(d: AppData): string {
  const rows: unknown[][] = [['合宿', '日付', '区分', '名前・内容', '選手/保護者', '家庭', '金額', '集金・支払い日']];
  for (const c of [...(d.camps ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate))) {
    const name = `${c.startDate} ${c.name || '合宿'}`;
    for (const m of c.members) {
      const t = feeTx(d, c, m);
      rows.push([name, c.startDate, '合宿費', m.name, CAMP_ROLE_LABEL[m.role], m.household ?? '', memberFee(c, m) ?? '要確認', t?.date ?? '未集金']);
    }
    for (const l of c.extra?.lines ?? []) rows.push([name, c.startDate, '追加集金', l.label, '', '', l.amount, extraTx(d, c, l.memberId)?.date ?? '未集金']);
    for (const t of costTxs(d, c)) rows.push([name, t.date, '支払い', `${t.description.replace(/^\S+ \S+ /, '')}（${t.counterparty}）`, '', '', -t.amount, t.date]);
    const st = campStats(d, c);
    rows.push([name, '', '収支', st.plannedDiff >= 0 ? '余り→部費へ' : '不足→追加集金', '', '', st.plannedDiff, c.closedAt ? `締め ${c.closedAt}` : '']);
  }
  return toCsv(rows);
}
