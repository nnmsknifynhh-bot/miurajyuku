// 男子・女子の切り替え。全データ（full）から表示中の側だけを取り出し（view）、変更後に元へ戻す。
// 画面や計算は view だけを見るので、残高・レシート番号・名簿などは自然に男女別になる。
import type { AppData, Side } from './types';

const LISTS = ['households', 'bills', 'days', 'expenses', 'prepSettlements', 'txs', 'camps'] as const;
type ListKey = (typeof LISTS)[number];

export const sideOf = (x: { side?: Side }): Side => x.side ?? 'boys';

export function sideView(full: AppData, side: Side): AppData {
  const v = { ...full, side } as AppData;
  for (const k of LISTS) (v as unknown as Record<ListKey, { side?: Side }[]>)[k] = ((full[k] ?? []) as { side?: Side }[]).filter((x) => sideOf(x) === side);
  return v;
}

/** view で変更した内容を全データに戻す。新しく追加したものには表示中の側を付ける */
export function mergeSide(full: AppData, view: AppData, side: Side): AppData {
  const out = { ...view } as AppData;
  delete out.side;
  for (const k of LISTS) {
    const others = ((full[k] ?? []) as { side?: Side }[]).filter((x) => sideOf(x) !== side);
    const mine = ((view[k] ?? []) as { side?: Side }[]).map((x) => (x.side ? x : { ...x, side }));
    (out as unknown as Record<ListKey, unknown[]>)[k] = [...others, ...mine];
  }
  return out;
}

const KEY = 'jvc-side';
export function loadSide(): Side {
  try {
    return localStorage.getItem(KEY) === 'girls' ? 'girls' : 'boys';
  } catch {
    return 'boys';
  }
}
export function saveSide(s: Side) {
  try {
    localStorage.setItem(KEY, s);
  } catch {
    /* noop */
  }
}
