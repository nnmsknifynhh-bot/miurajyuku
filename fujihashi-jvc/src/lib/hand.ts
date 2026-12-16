/** 手元の現金（この端末に保存。ページを離れても消えない） */
export interface Hand { amount: number; counts?: Record<number, number>; at: string }
const HAND_KEY = (side: string) => `jvc-hand-cash-${side}`;
export function loadHand(side: string): Hand | null {
  try {
    const v = localStorage.getItem(HAND_KEY(side));
    return v ? (JSON.parse(v) as Hand) : null;
  } catch {
    return null;
  }
}
export function saveHand(side: string, h: Hand | null) {
  try {
    if (h) localStorage.setItem(HAND_KEY(side), JSON.stringify(h));
    else localStorage.removeItem(HAND_KEY(side));
  } catch {
    /* 保存できない環境では入力中だけ使う */
  }
}
