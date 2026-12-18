// 同じ経費を2か所（活動ページ・経費のタブ・合宿の欄）から入れてしまうのを防ぐ
import type { AppData, Expense } from './types';
import { CATEGORY } from './expense';
import { diffDays, fmtDate, yen } from './util';

export const DUP_DAYS = 3; // 購入日がこの日数以内なら「近い」

/** 金額が同じで購入日が近い（前後3日）、またはレシート番号と金額が同じ経費 */
export function similarExpenses(d: AppData, c: { id?: string; date: string; amount: number; receiptNo?: number; receiptGroup?: string }): Expense[] {
  if (!(c.amount > 0)) return [];
  return d.expenses.filter(
    (e) =>
      e.id !== c.id &&
      !(c.receiptGroup && e.receiptGroup === c.receiptGroup) &&
      e.amount === c.amount &&
      (Math.abs(diffDays(e.date, c.date)) <= DUP_DAYS || (!!c.receiptNo && e.receiptNo === c.receiptNo)),
  );
}

export function expenseLine(d: AppData, e: Expense): string {
  let act = '';
  const day = e.dayId ? d.days.find((x) => x.id === e.dayId) : undefined;
  if (day) {
    const a = day.activities.find((x) => x.id === e.activityId) ?? day.activities[0];
    act = `・${fmtDate(day.date)} ${a?.name ?? ''}`.trimEnd();
  }
  return `${fmtDate(e.date)} ${e.items || CATEGORY[e.category]} ${yen(e.amount)}（${e.purchaser}${e.receiptNo ? `・No.${e.receiptNo}` : ''}${act}）`;
}

/** 保存の前の確認。似た経費がなければ true。あれば確認を出し、「登録する」なら true */
export function confirmNotDuplicate(d: AppData, c: Parameters<typeof similarExpenses>[1]): boolean {
  const sim = similarExpenses(d, c);
  if (!sim.length) return true;
  return confirm(
    `⚠ 同じような経費がすでにあります\n\n${sim.slice(0, 5).map((e) => `・${expenseLine(d, e)}`).join('\n')}\n\n二重に入れていませんか？\n\n［OK］別の物なので登録する\n［キャンセル］登録しない`,
  );
}

/** 現金チェック用：すでに入っている「似た経費」の組 */
export function duplicateExpensePairs(d: AppData): [Expense, Expense][] {
  const list = [...d.expenses].sort((a, b) => a.date.localeCompare(b.date));
  const out: [Expense, Expense][] = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (a.amount === b.amount && a.amount > 0 && !(a.receiptGroup && a.receiptGroup === b.receiptGroup) && (Math.abs(diffDays(a.date, b.date)) <= DUP_DAYS || (!!a.receiptNo && a.receiptNo === b.receiptNo))) out.push([a, b]);
    }
  return out;
}
