import type { AppData } from './types';
import { CATEGORY_LABEL } from './ledger';
import { receiptEntries, receiptNosForTx } from './receipts';
import { collected, outstanding } from './fees';
import { actLabel, allRiders, dayTitle, riderFare, ROLE_LABEL } from './day';
import { CATEGORY } from './expense';

const esc = (v: unknown) => {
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
    return '月謝';
  };
  const rows: unknown[][] = [['日付', '区分', '相手', '入金', '出金', '残高', '内容', '科目', 'レシート番号', '関連する活動']];
  // 期間の前までの現金残高（前期繰越）から、取引ごとの残高を計算する
  const active = d.txs.filter((t) => !t.voided);
  const sign = (t: AppData['txs'][number]) => (t.direction === 'in' ? t.amount : -t.amount);
  const opening = active.filter((t) => t.date < from).reduce((a2, t) => a2 + sign(t), 0);
  let bal = opening;
  let inSum = 0;
  let outSum = 0;
  rows.push(['', '前期繰越', '', '', '', opening, '', '', '', '']);
  // 取り消した取引は載せない（有効な取引だけ）
  const list = active.filter((t) => t.date >= from && t.date <= to).sort((a2, b2) => a2.date.localeCompare(b2.date) || a2.createdAt.localeCompare(b2.createdAt));
  for (const t of list) {
    bal += sign(t);
    if (t.direction === 'in') inSum += t.amount;
    else outSum += t.amount;
    rows.push([t.date, t.direction === 'in' ? '入金' : '出金', t.counterparty, t.direction === 'in' ? t.amount : '', t.direction === 'out' ? t.amount : '', bal, t.description, CATEGORY_LABEL[t.category], receiptNosForTx(d, t).map((n) => `No.${n}`).join('・'), rel(t)]);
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
    rows.push([e.receiptNo ? `No.${e.receiptNo}` : '', e.date, e.purchaser, e.items, CATEGORY[e.category], e.amount, e.funding === 'advance' ? '事前渡し金' : '立て替え', day ? `${day.date} ${dayTitle(day)}` : '', txDate(d, e.settleTxId), e.receiptIds.length]);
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
