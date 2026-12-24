export type ID = string;

/** 「要確認」= 未確定の値。null は未設定（要確認）を表す */
export const NEEDS_REVIEW = '要確認';

/** 男子・女子（同じアプリ・同じ共有で、データと現金を分けて管理） */
export type Side = 'boys' | 'girls';
export const SIDE_LABEL: Record<Side, string> = { boys: '男子', girls: '女子' };

export type DueRule = 'targetMonthEnd' | 'distributionMonthEnd';

export interface Settings {
  teamName: string;
  recorderName: string;
  /** 男子・女子それぞれの会計係の名前（共有。集金お知らせの宛先などに使う） */
  accountants?: Partial<Record<Side, string>>;
  /** 運転手への交通費を車ごとに計算する側（true）。未設定は基準車両と同額 */
  driverPayPerCar?: Partial<Record<Side, boolean>>;
  fiscalStartMonth: number;
  /** 交通費（高速利用あり） */
  fareHighwayPlayer: number;
  fareHighwayParent: number;
  fareDriver: number;
  /** 交通費（高速利用なし） */
  fareNoHighway: number;
  /** ガソリン代の目安計算（距離 ÷ 燃費 × 単価） */
  gasKmPerL: number;
  gasPricePerL: number;
  gasPriceAsOf: string; // 単価の基準（例: 2026-11-16 東京都 レギュラー）
  /** 基準車両に乗る指導者名（例: 咲乃） */
  referencePerson: string;
  /** 指導者の名前（読点区切り。配車表に載っていても交通費0円） */
  coaches: string;
  /** 当番準備金の初期値（null = 要確認・毎回入力） */
  prepDefault: number | null;
  /** 月謝の初期値（null = 要確認） */
  monthlyFeeDefault: number | null;
  /** 学年別の月謝（家庭の月謝 = 子どもごとの合計）。未設定は初期値 */
  feeByGrade?: FeeByGrade;
  /** 入部時に受け取るお金（1人あたり） */
  entryFee?: number; // 入会金
  insuranceFee?: number; // スポーツ保険
  /** 月謝の回収期限ルール（要確認のため選択式） */
  feeDueRule: DueRule;
  feeDueFixed?: boolean;
  feeOtherSideFixed?: boolean; // 移行用（「もう一方で払う」家庭を在籍に戻した）
  autoLockMinutes: number;
  closedThrough?: string;
  /** 月謝を出納帳（現金残高）から外し済みか */
  feesOffLedger?: boolean;
  /** 月謝の集金を現金残高に入れる（男子は入れない・女子は入れる） */
  feesToCash?: Partial<Record<Side, boolean>>;
  /** レシート番号: 年度の最初の番号（引き継ぎ時にノートの続きから始める）。キーは年度 */
  receiptStart?: Record<string, number>;
}

export interface FeeByGrade { g56: number; g34: number; g12: number; k: number } // 5・6年 / 3・4年 / 1・2年 / 年長
export const FEE_BY_GRADE_DEFAULT: FeeByGrade = { g56: 5000, g34: 4000, g12: 3000, k: 0 };

/** 入部時の受け取り（入会金・スポーツ保険） */
export interface JoinPaid { date: string; amount: number; txId?: ID }
export interface Child {
  id: ID;
  name: string;
  grade?: string;
  joinPending?: boolean; // 新しく入部した（入会金・保険の受け取り確認を出す）
  entry?: JoinPaid; // 入会金
  insurance?: JoinPaid; // スポーツ保険
}

/** 月謝は家庭単位 */
export interface Household {
  id: ID;
  side?: Side; // 未設定は男子
  name: string; // 例: 三浦家
  guardian: string; // 例: 三浦母
  children: Child[];
  monthlyFee: number | null; // null = 要確認
  feeAuto?: boolean; // 月謝を学年から自動で計算する
  feeOtherSide?: boolean; // 月謝はもう一方（男子⇔女子）で払う（兄弟が両方にいる家庭）。この側では月謝袋を作らない
  active: boolean;
  note?: string;
}

/** 月謝の集金記録（現金残高には入れない。女子の会計係にまとめて渡す） */
export interface FeeCollection { id: ID; date: string; amount: number; txId?: ID; depositTxId?: ID } // depositTxId = 月ごとにまとめて出納帳に入れた入金

export interface FeeBill {
  id: ID;
  side?: Side; // 未設定は男子
  householdId: ID;
  month: string; // 対象月 YYYY-MM
  amount: number;
  distributedOn?: string; // 月謝袋の配布日
  dueDate: string;
  collections: FeeCollection[];
  note?: string;
}


export interface DutyPrep {
  id: ID;
  name: string; // 当番氏名
  amount: number | null; // 準備金（null = 要確認）
  handedTxId?: ID; // 渡した記録（日付・金額は出納帳の取引）
  cancelled?: boolean;
  note?: string;
}

export type Role = 'driver' | 'player' | 'parent' | 'coach' | 'other';

export interface Rider {
  id: ID;
  name: string;
  role: Role;
  childId?: ID; // 名簿の選手
  householdId?: ID;
  amountOverride?: number; // 個別の金額（例外）
  txId?: ID; // 集金済み（集金日は取引日）
}

export interface Car { id: ID; name: string; riders: Rider[]; selfDrive?: boolean } // 運転手も role=driver で含む。selfDrive = 【自車】（交通費なし）

export interface DriverPayment {
  id: ID;
  driverName: string;
  amountOverride?: number; // 交通費の個別金額（空欄なら基準車両と同額）
  tollOverride?: number; // 高速代の個別金額（軽自動車など。空欄なら基準車両と同じ高速代）
  parkingYen?: number; // その運転手が払った駐車代（運転手ごとに報告）
  parkingIncluded?: number; // 交通費と一緒に支払った駐車代
  txId?: ID; // 交通費（＋駐車代）の支払い
  parkingTxId?: ID; // あとから駐車代だけを支払った記録
  parkingReceiptNo?: number; // P代レシートの番号
  /** 車ごとに計算するとき: 走った距離（片道 km）・往復か・ガソリン代・計算内容・高速代 */
  carKm?: number;
  carRoundTrip?: boolean;
  carGasYen?: number;
  carGasCalc?: GasCalc;
  carTollYen?: number;
}

export interface GasCalc { roundTrip: boolean; totalKm: number; kmPerL: number; pricePerL: number; exact?: number; result: number; at: string } // exact = 切り上げ前

export interface DriverPay {
  refCarId?: ID; // 基準車両
  distanceKm?: number; // 片道の距離
  roundTrip?: boolean; // 往復で計算（初期値 true）
  gasCalc?: GasCalc; // ガソリン代を計算で入れたときの条件（あとで設定を変えても残る）
  gasYen?: number; // 当面は手入力
  tollRoundTripYen?: number;
  confirmed: boolean;
  payments: DriverPayment[];
}

/** 活動の種類 */
export type ActKind = 'practice' | 'match' | 'expedition' | 'tournament' | 'camp';

/** 活動（チーム別）。同じ日にA・Bチームが別の活動をする場合は活動を分ける */
export interface Activity {
  id: ID;
  kind?: ActKind; // 種類（未設定は活動名から推測して表示）
  campId?: ID; // 合宿のとき、合宿の会計

  team: string; // 例: A / B（空欄 = 全体）
  name: string;
  venue: string;
  duties: DutyPrep[];
  usesHighway: boolean | null; // null = 要確認
  cars: Car[];
  carSource?: string;
  driverPay: DriverPay;
  giftHanded?: boolean; // 手土産を準備したか
  giftNone?: boolean; // 手土産は用意しない
}

export interface DayPage {
  id: ID;
  side?: Side; // 未設定は男子
  date: string;
  activities: Activity[];
  notes?: string;
  review: string[]; // 要確認メモ
  history: { at: string; text: string }[];
}

export type ExpenseCategory = 'drink' | 'meal' | 'bento' | 'equipment' | 'entry' | 'transport' | 'parking' | 'gift' | 'sunshi' | 'party' | 'bankfee' | 'other'; // entry = 大会参加費、gift/sunshi/party = 交際費（手土産・寸志・懇親会）
export type Funding = 'advance' | 'self' | 'direct'; // 事前渡し金から / 立て替え / 会計から直接支払った

export interface Expense {
  id: ID;
  side?: Side; // 未設定は男子
  date: string; // 購入日
  purchaser: string;
  items: string;
  category: ExpenseCategory;
  amount: number;
  funding: Funding;
  dayId?: ID; // 関連する活動日（備品は無くても可）
  activityId?: ID; // 関連する活動（チーム）
  campId?: ID; // 合宿のページで「部費から」として登録した支払い
  qty?: number; // 数（合宿の収支報告書の「単価×数」）
  receiptIds: ID[]; // 暗号化保存した画像
  receiptGroup?: ID; // 1枚のレシートを分類ごとに分けて登録したときの共通ID
  receiptNo?: number; // レシート番号（ノートに貼る番号と同じ。年度ごと）
  settleTxId?: ID; // 立て替え分の支払い
  review: string[];
  createdAt: string;
}

/** 事前渡し金の差額精算（活動日 × 人） */
export interface PrepSettlement { id: ID; side?: Side; dayId: ID; person: string; txId?: ID; diff: number; at: string }

/** 女子の会計係が男子から月謝を預かった記録 */
export interface FeeTransfer { id: ID; month: string; amount: number; date: string; txId?: ID }
/** 男子の会計係が女子の会計係に月謝を渡した記録（女子が「預かった」を押すまでは確認待ち） */
export interface FeeHandover { id: ID; month: string; amount: number; date: string }

/** 合宿：みんなから合宿費を集め、支払いをして、余りは部費へ・不足はみんなから追加で集める */
export type CampRole = 'player' | 'parent';
export type CampSplit = 'person' | 'household' | 'player'; // 不足分の割り方: 参加者全員 / 家庭ごと / 選手だけ
export interface CampMember {
  id: ID;
  name: string;
  role: CampRole;
  household?: string; // 家庭（家庭ごとに割るときの単位）
  amount?: number; // 合宿費の個別金額（空欄なら選手/保護者の金額）
}
export interface CampExtra { split: CampSplit; round: number; total: number; lines: { memberId: ID; label: string; amount: number }[]; at: string }
export interface Camp {
  id: ID;
  side?: Side; // 未設定は男子
  name: string;
  startDate: string;
  endDate?: string;
  venue?: string;
  lodging?: string; // 宿泊先（名前・住所）。収支報告書に出す
  feePlayer: number | null; // null = 要確認
  feeParent: number | null;
  members: CampMember[];
  extra?: CampExtra; // 不足分の追加集金（確定した割り当て）
  refund?: CampExtra; // 余りの返金（確定した割り当て。total は返金の合計、端数は部費へ）
  closedAt?: string; // 精算を締めた日
  notes?: string;
  createdAt: string;
}

export type TxCategory = 'yarikuri' | 'fee' | 'feeTransfer' | 'transport' | 'driver' | 'prep' | 'prepSettle' | 'expense' | 'camp' | 'join' | 'opening' | 'other';

export interface TxRelated { kind: 'fee' | 'day' | 'expense' | 'camp' | 'join' | 'feeMonth'; id: ID; subId?: ID; activityId?: ID }

export interface TxRevision {
  at: string;
  by: string;
  reason: string;
  before: Pick<Tx, 'date' | 'counterparty' | 'amount' | 'direction' | 'description' | 'category'>;
}

export interface Tx {
  id: ID;
  side?: Side; // 未設定は男子
  date: string;
  counterparty: string;
  amount: number;
  direction: 'in' | 'out';
  category: TxCategory;
  description: string;
  related?: TxRelated;
  /** 手で記帳した出金の項目（飲み物・寸志・懇親会費など）。項目別CSVの列分けに使う */
  item?: ExpenseCategory;
  qty?: number; // 数（収支報告書の「単価×数」。単価 = 金額 ÷ 数）
  sourceKey?: string;
  recorder: string;
  createdAt: string;
  voided?: { at: string; by: string; reason: string };
  revisions: TxRevision[];
}

/** 2人で共有（同期）の状態。この端末だけの情報で、共有データには含めない */
export interface SyncState {
  code: string; // 共有コード（サーバー・保存場所・暗号鍵）
  ver: number; // 最後に同期した版
  base: string; // 最後に同期した内容（JSON）。3者比較の基準
  at?: string; // 最後に同期した時刻
}

export interface AppData {
  version: 3;
  sync?: SyncState;
  settings: Settings;
  households: Household[];
  bills: FeeBill[];
  days: DayPage[];
  expenses: Expense[];
  prepSettlements: PrepSettlement[];
  txs: Tx[];
  feeTransfers?: FeeTransfer[];
  feeHandovers?: FeeHandover[];
  camps?: Camp[];
  /** 画面に表示中の男子・女子（その時だけの値で、保存・共有はしない） */
  side?: Side;
}
