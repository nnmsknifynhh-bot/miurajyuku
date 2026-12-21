import type { ActKind, Activity, AppData, Car, DayPage, DriverPayment, Rider, Role, Settings, Side } from './types';
import { addTx, AppError, editTx, voidTx } from './ledger';
import { classify, compact, matchPeople, type CarSplitResult, type RosterPerson } from './carParser';
import type { ScheduleItem } from './scheduleParser';
import { addDays, fmtDate, nowIso, today, uid } from './util';

export const ROLE_LABEL: Record<Role, string> = { driver: '運転手', player: '選手', parent: '帯同保護者', coach: '指導者（0円）', other: 'その他（要確認）' };
/** 会計ページの配車欄（1行表示）用の短い名前 */
export const ROLE_SHORT: Record<Role, string> = { driver: '運転', player: '選手', parent: '保護者', coach: '指導者', other: '要確認' };

/** 設定の「指導者の名前」を配列に */
export function coachNames(s: Pick<Settings, 'coaches' | 'referencePerson'>): string[] {
  return [...new Set(splitNames(`${s.coaches ?? ''}、${s.referencePerson ?? ''}`))];
}

/** 指導者は「咲乃さん」のように さん を付けて表示する */
function coachLabel(name: string): string {
  const base = name.replace(/(が)?同乗$/, '').replace(/(さん|コーチ|先生|監督)$/, '');
  return base ? `${base}さん` : name; // 「コーチ」だけのときはそのまま
}

/** 「咲乃、春日さん」のように複数書かれていても1人ずつに分ける */
function splitNames(text: string): string[] {
  return text.split(/[、,，・\/／\s]+/).map((x) => x.trim().replace(/(さん|コーチ|先生|監督)$/, '')).filter(Boolean);
}

export function newDay(date: string): DayPage {
  return { id: uid('day_'), date, activities: [], review: [], history: [{ at: nowIso(), text: '作成' }] };
}

export function newActivity(name = '', venue = '', team = ''): Activity {
  return { id: uid('a_'), team, name, venue, duties: [], usesHighway: null, cars: [], driverPay: { confirmed: false, payments: [] } };
}

export function actLabel(a: Activity): string {
  return [a.team ? `${a.team}チーム` : '', a.name || '活動'].filter(Boolean).join(' ');
}

export function dayTitle(day: DayPage): string {
  return day.activities.map(actLabel).filter(Boolean).join('・') || '活動';
}

export function findAct(d: AppData, dayId: string, actId: string): { day: DayPage; act: Activity } {
  const day = d.days.find((x) => x.id === dayId);
  const act = day?.activities.find((a) => a.id === actId);
  if (!day || !act) throw new AppError('活動が見つかりません');
  return { day, act };
}

const actKey = (team: string, name: string) => compact(`${team}|${name}`);

// ---------- 交通費（集金） ----------

/** 規定の集金額。高速利用が未確認なら null（要確認） */
export function defaultFare(s: Settings, act: Activity, role: Role): number | null {
  if (role === 'driver') return s.fareDriver;
  if (role === 'coach') return 0;
  if (act.usesHighway === null) return null;
  if (!act.usesHighway) return s.fareNoHighway;
  if (role === 'player') return s.fareHighwayPlayer;
  if (role === 'parent') return s.fareHighwayParent;
  return null; // その他は要確認
}

export function riderFare(s: Settings, act: Activity, r: Rider): number | null {
  return r.amountOverride ?? defaultFare(s, act, r.role);
}

export function allRiders(act: Activity): { car: Car; r: Rider }[] {
  return act.cars.flatMap((car) => car.riders.map((r) => ({ car, r })));
}

export function fareStats(s: Settings, act: Activity) {
  let expected = 0;
  let got = 0;
  const unpaid: { car: Car; r: Rider; fare: number }[] = [];
  const unknown: Rider[] = [];
  for (const { car, r } of allRiders(act)) {
    const f = riderFare(s, act, r);
    if (f === null) {
      unknown.push(r);
      continue;
    }
    if (f <= 0) continue;
    expected += f;
    if (r.txId) got += f;
    else unpaid.push({ car, r, fare: f });
  }
  return { expected, got, unpaid, unknown };
}

export function collectFare(d: AppData, dayId: string, actId: string, riderId: string, date = today()) {
  const { day, act } = findAct(d, dayId, actId);
  const r = allRiders(act).find((x) => x.r.id === riderId)?.r;
  if (!r) throw new AppError('メンバーが見つかりません');
  if (r.txId) throw new AppError('すでに集金済みです');
  const fare = riderFare(d.settings, act, r);
  if (fare === null) throw new AppError('集金額が未確定です（高速利用の有無か個別金額を設定してください）');
  if (fare <= 0) throw new AppError('集金額が0円です');
  const tx = addTx(d, {
    date,
    counterparty: r.name,
    amount: fare,
    direction: 'in',
    category: 'transport',
    description: `${fmtDate(day.date)} ${actLabel(act)} 交通費`,
    related: { kind: 'day', id: day.id, subId: r.id, activityId: act.id },
    sourceKey: `fare:${day.id}:${r.id}`,
  });
  r.txId = tx.id;
  return tx;
}

// ---------- ガソリン代の目安計算 ----------

/** 距離（片道）÷ 燃費 × 単価。往復なら距離を2倍。10円単位に切り上げ（例: 768円 → 770円） */
export function calcGas(distanceKm: number, roundTrip: boolean, kmPerL: number, pricePerL: number) {
  if (!(distanceKm > 0)) throw new AppError('距離を入力してください');
  if (!(kmPerL > 0)) throw new AppError('燃費は0より大きくしてください');
  if (!(pricePerL > 0)) throw new AppError('ガソリン単価を入力してください');
  const totalKm = Math.round(distanceKm * (roundTrip ? 2 : 1) * 10) / 10;
  const exact = Math.round((totalKm / kmPerL) * pricePerL); // 1円単位（四捨五入）
  return { roundTrip, totalKm, kmPerL, pricePerL, exact, result: Math.ceil(exact / 10) * 10 };
}

// ---------- 運転手への支払い ----------

export function drivers(act: Activity): string[] {
  return [...new Set(act.cars.filter((c) => !c.selfDrive).flatMap((c) => c.riders.filter((r) => r.role === 'driver').map((r) => r.name)).filter(Boolean))];
}

/** 基準車両で確定した ガソリン代＋往復高速代 を全運転手に同額 */
export function driverBase(act: Activity): number | null {
  const p = act.driverPay;
  if (!p.confirmed || p.gasYen === undefined) return null;
  return (p.gasYen ?? 0) + tollYen(act);
}

/** 運転手への交通費を車ごとに計算する側か（未設定なら 女子=車ごと・男子=基準車両と同額） */
export function perCarMode(d: AppData): boolean {
  const side = d.side ?? 'boys';
  return d.settings.driverPayPerCar?.[side] ?? side === 'girls';
}

/** 車ごと: その車のガソリン代＋高速代（高速なしの活動は高速代0円） */
export function carFare(act: Activity, p: DriverPayment): number | null {
  if (p.carGasYen === undefined) return null;
  return p.carGasYen + (act.usesHighway === false ? 0 : (p.carTollYen ?? 0));
}

/** その運転手に払う交通費（個別金額 → 車ごと → 高速代だけ個別 → 基準車両と同額 の順） */
export function driverFare(act: Activity, p: DriverPayment, perCar = false): number | null {
  if (p.amountOverride !== undefined) return p.amountOverride;
  if (perCar) return carFare(act, p);
  const base = driverBase(act);
  if (base === null) return null;
  if (p.tollOverride !== undefined && act.usesHighway !== false) return base - tollYen(act) + p.tollOverride;
  return base;
}

/** 高速代（高速利用「なし」の活動では欄に数字が残っていても0円） */
export function tollYen(act: Activity): number {
  return act.usesHighway === false ? 0 : (act.driverPay.tollRoundTripYen ?? 0);
}

/** 運転手リストと支払い行を同期（既存の支払い記録は消さない） */
export function syncDriverPayments(act: Activity) {
  for (const name of drivers(act)) {
    if (!act.driverPay.payments.some((p) => compact(p.driverName) === compact(name))) act.driverPay.payments.push({ id: uid('dp_'), driverName: name });
  }
  act.driverPay.payments = act.driverPay.payments.filter((p) => p.txId || drivers(act).some((n) => compact(n) === compact(p.driverName)));
}

export function payDriver(d: AppData, dayId: string, actId: string, paymentId: string, date = today()) {
  const { day, act } = findAct(d, dayId, actId);
  const p = act.driverPay.payments.find((x) => x.id === paymentId);
  if (!p) throw new AppError('支払い先が見つかりません');
  if (p.txId) throw new AppError('すでに支払い済みです');
  const perCar = perCarMode(d);
  const fare = driverFare(act, p, perCar);
  if (fare === null) throw new AppError(perCar ? '走った距離（ガソリン代）を入れてください' : '基準車両のガソリン代・高速代を確定してください');
  const parking = p.parkingYen ?? 0;
  const toll = act.usesHighway === false ? 0 : (p.carTollYen ?? 0);
  const breakdown = perCar && p.amountOverride === undefined
    ? `（ガソリン${p.carGasYen}円${toll ? `＋高速${toll}円` : ''}${parking ? `＋駐車代${parking}円` : ''}）`
    : parking ? `（交通費${fare}円＋駐車代${parking}円）` : '';
  const tx = addTx(d, {
    date,
    counterparty: p.driverName,
    amount: fare + parking,
    direction: 'out',
    category: 'driver',
    description: `${fmtDate(day.date)} ${actLabel(act)} 運転手交通費${breakdown}`,
    related: { kind: 'day', id: day.id, subId: p.id, activityId: act.id },
    sourceKey: `driver:${day.id}:${p.id}`,
  });
  p.txId = tx.id;
  p.parkingIncluded = parking;
  return tx;
}

/** 交通費を払ったあとに報告された駐車代（まだ払っていない分） */
export function parkingDue(p: DriverPayment): number {
  if (!p.txId || p.parkingTxId) return 0;
  return Math.max(0, (p.parkingYen ?? 0) - (p.parkingIncluded ?? 0));
}

/** 駐車代だけをあとから支払う */
export function payParking(d: AppData, dayId: string, actId: string, paymentId: string, date = today()) {
  const { day, act } = findAct(d, dayId, actId);
  const p = act.driverPay.payments.find((x) => x.id === paymentId);
  if (!p) throw new AppError('支払い先が見つかりません');
  const due = parkingDue(p);
  if (due <= 0) throw new AppError('支払う駐車代がありません');
  const tx = addTx(d, {
    date,
    counterparty: p.driverName,
    amount: due,
    direction: 'out',
    category: 'driver',
    description: `${fmtDate(day.date)} ${actLabel(act)} 駐車代`,
    related: { kind: 'day', id: day.id, subId: `${p.id}:parking`, activityId: act.id },
    sourceKey: `parking:${day.id}:${p.id}`,
  });
  p.parkingTxId = tx.id;
  return tx;
}

// ---------- 当番準備金 ----------

export function allDuties(day: DayPage) {
  return day.activities.flatMap((act) => act.duties.map((du) => ({ act, du })));
}

export function addDuty(act: Activity, name: string, amount: number | null) {
  const n = name.trim();
  if (!n) throw new AppError('当番の名前を入力してください');
  const old = act.duties.find((x) => compact(x.name) === compact(n));
  if (old && !old.cancelled) throw new AppError(`${n} はすでにこの活動の当番です`);
  if (old) old.cancelled = false;
  else act.duties.push({ id: uid('du_'), name: n, amount });
}

export function handPrep(d: AppData, dayId: string, actId: string, dutyId: string, date = today()) {
  const { day, act } = findAct(d, dayId, actId);
  const du = act.duties.find((x) => x.id === dutyId);
  if (!du) throw new AppError('当番が見つかりません');
  if (du.handedTxId) throw new AppError('すでに渡しています');
  if (du.amount === null || du.amount <= 0) throw new AppError('準備金の金額を入力してください');
  const tx = addTx(d, {
    date,
    counterparty: du.name,
    amount: du.amount,
    direction: 'out',
    category: 'prep',
    description: `${fmtDate(day.date)} ${actLabel(act)} 当番準備金`,
    related: { kind: 'day', id: day.id, subId: du.id, activityId: act.id },
    sourceKey: `prep:${day.id}:${du.id}`,
  });
  du.handedTxId = tx.id;
  return tx;
}

/** 渡したあとの当番準備金を修正（名前・金額・渡した日）。出納帳の出金も同じに直し、修正履歴を残す */
export function editPrep(d: AppData, dayId: string, actId: string, dutyId: string, patch: { name: string; amount: number; date: string }) {
  const { act } = findAct(d, dayId, actId);
  const du = act.duties.find((x) => x.id === dutyId);
  if (!du) throw new AppError('当番が見つかりません');
  const name = patch.name.trim();
  if (!name) throw new AppError('当番の名前を入力してください');
  const amount = Math.round(patch.amount);
  if (!(amount > 0)) throw new AppError('金額を正しく入力してください');
  du.name = name;
  du.amount = amount;
  const tx = du.handedTxId ? d.txs.find((t) => t.id === du.handedTxId && !t.voided) : undefined;
  if (tx && (tx.counterparty !== name || tx.amount !== amount || tx.date !== patch.date)) {
    editTx(d, tx.id, { counterparty: name, amount, date: patch.date }, '当番準備金の修正');
  }
}

/** 「渡した」を取り消して、まだ渡していない状態に戻す */
export function unhandPrep(d: AppData, dayId: string, actId: string, dutyId: string) {
  const { act } = findAct(d, dayId, actId);
  const du = act.duties.find((x) => x.id === dutyId);
  if (!du?.handedTxId) throw new AppError('まだ渡していません');
  if (d.txs.some((t) => t.id === du.handedTxId && !t.voided)) voidTx(d, du.handedTxId, '当番準備金の渡しを取り消し');
  delete du.handedTxId;
}

// ---------- 配車表の取り込み ----------

export interface CarDraftResult { cars: Car[]; issues: string[]; date?: string; refCarId?: string }

/**
 * 解析結果を名簿と照合し、運転手・選手・帯同保護者・指導者に分類。
 * - 指導者（設定の「指導者の名前」）は交通費0円
 * - 基準車両 = 基準の指導者（例: 咲乃）が乗っている車
 * - 【自車】は交通費なし（全員0円・運転手への支払いもなし）
 */
export function carsFromParsed(r: CarSplitResult, people: RosterPerson[], referencePerson = '', coaches: string[] = []): CarDraftResult {
  const issues: string[] = [];
  let refCarId: string | undefined;
  // 基準の指導者欄に複数の名前が書かれていても、先頭の人の車を基準車両にする
  const refs = splitNames(referencePerson);
  const ref = refs[0] ?? '';
  const coachList = [...new Set([...coaches, ...refs].filter(Boolean))];
  // 設定の指導者の名前、または「コーチ」「監督」「先生」とだけ書かれた人は指導者
  const isCoach = (name: string) => /^(コーチ|監督|先生)$/.test(compact(name)) || coachList.some((c) => compact(name).includes(compact(c)));
  const cars: Car[] = r.cars.map((c) => {
    const riders: Rider[] = [];
    const carId = uid('car_');
    const selfDrive = /^(自車|各自)/.test(c.name);
    const people0 = c.driver ? [{ name: c.driver, kind: classify(c.driver).kind, isDriver: true }] : [];
    if (!c.driver && !selfDrive) issues.push(`${c.name}: 運転手が読み取れません（要確認）`);
    if (c.driver && c.driverInferred && !selfDrive && classify(c.driver).kind === 'child' && !isCoach(c.driver)) issues.push(`${c.name}: 先頭の「${c.driver}」を運転手にしました（確認してください）`);
    for (const p of [...people0, ...c.riders.map((x) => ({ ...x, isDriver: false }))]) {
      if (ref && compact(p.name).includes(compact(ref))) refCarId = carId;
      if (selfDrive) {
        // 自車: 交通費なし。運転手も「運転手への支払い」の対象にしない
        const role: Role = isCoach(p.name) ? 'coach' : p.kind === 'adult' || p.isDriver ? 'parent' : p.kind === 'child' ? 'player' : 'other';
        const x = role === 'coach' ? { id: uid('r_'), name: coachLabel(p.name), role } : makeRider(p.name, role, people, issues, c.name, p.kind);
        riders.push({ ...x, amountOverride: 0 });
        continue;
      }
      if (p.isDriver) {
        riders.push(makeRider(p.name, 'driver', people, issues, c.name));
        continue;
      }
      if (isCoach(p.name)) {
        riders.push({ id: uid('r_'), name: coachLabel(p.name), role: 'coach', amountOverride: 0 });
        continue;
      }
      const k = p.kind;
      const role: Role = k === 'child' ? 'player' : k === 'adult' ? 'parent' : 'other';
      riders.push(makeRider(p.name, role, people, issues, c.name, k));
    }
    return selfDrive ? { id: carId, name: c.name, riders, selfDrive: true } : { id: carId, name: c.name, riders };
  });
  issues.push(...duplicateIssues(cars));
  if (ref && !refCarId) issues.push(`${ref}さんが乗る基準車両が読み取れません（運転手への支払い欄で選んでください）`);
  return { cars, issues, date: r.date, refCarId };
}

function makeRider(name: string, role: Role, people: RosterPerson[], issues: string[], carName: string, kind = classify(name).kind): Rider {
  const r: Rider = { id: uid('r_'), name, role };
  if (role === 'driver' || role === 'parent') {
    const fam = matchPeople(name, 'adult', people);
    if (fam.length >= 1) r.householdId = fam[0].householdId;
    return r;
  }
  const m = matchPeople(name, kind, people);
  if (m.length === 1 && compact(m[0].name).includes(compact(name).replace(/(兄|姉|弟|妹)$/, ''))) {
    r.childId = m[0].id;
    r.householdId = m[0].householdId;
    r.role = 'player'; // 名簿にいる兄弟も選手として1人ずつ
  } else if (m.length > 1) issues.push(`${carName}: 「${name}」が名簿の複数人（${m.map((x) => x.name).join('・')}）に該当（要確認）`);
  else if (role === 'player') issues.push(`${carName}: 「${name}」は名簿に見つかりません（要確認）`);
  else if (role === 'other') issues.push(`${carName}: 「${name}」の分類（選手か同乗者か）を確認してください`);
  return r;
}

/** 同じ活動に同じ人が2回登録されていないか */
export function duplicateIssues(cars: Car[]): string[] {
  const seen = new Map<string, string[]>();
  for (const c of cars)
    for (const r of c.riders) {
      const key = r.childId ?? compact(r.name);
      if (!key) continue;
      seen.set(key, [...(seen.get(key) ?? []), `${c.name}(${r.name})`]);
    }
  return [...seen.values()].filter((v) => v.length > 1).map((v) => `重複: ${v.join('、')}`);
}

// ---------- 予定表の反映（既存の会計記録は消さない） ----------

export type ScheduleChange =
  | { kind: 'newDay'; date: string; items: ScheduleItem[] }
  | { kind: 'addActivity'; dayId: string; date: string; item: ScheduleItem }
  | { kind: 'venue'; dayId: string; date: string; activityId: string; label: string; from: string; to: string }
  | { kind: 'addDuty'; dayId: string; date: string; activityId: string; label: string; name: string }
  | { kind: 'missingDuty'; dayId: string; date: string; activityId: string; label: string; dutyId: string; name: string; paid: boolean }
  | { kind: 'missingActivity'; dayId: string; date: string; label: string };

const itemLabel = (it: ScheduleItem) => actLabel({ team: it.team ?? '', name: it.activity } as Activity);

export function diffSchedule(d: AppData, items: ScheduleItem[]): ScheduleChange[] {
  const byDate = new Map<string, ScheduleItem[]>();
  for (const it of items) byDate.set(it.date, [...(byDate.get(it.date) ?? []), it]);
  const out: ScheduleChange[] = [];
  for (const [date, its] of [...byDate].sort()) {
    const day = d.days.find((x) => x.date === date);
    if (!day) {
      out.push({ kind: 'newDay', date, items: its });
      continue;
    }
    for (const it of its) {
      const a = day.activities.find((x) => actKey(x.team, x.name) === actKey(it.team ?? '', it.activity));
      if (!a) {
        out.push({ kind: 'addActivity', dayId: day.id, date, item: it });
        continue;
      }
      const label = actLabel(a);
      if (it.venue && compact(a.venue) !== compact(it.venue)) out.push({ kind: 'venue', dayId: day.id, date, activityId: a.id, label, from: a.venue, to: it.venue });
      for (const n of it.duties) if (!a.duties.some((x) => !x.cancelled && compact(x.name) === compact(n))) out.push({ kind: 'addDuty', dayId: day.id, date, activityId: a.id, label, name: n });
      for (const du of a.duties)
        if (!du.cancelled && !it.duties.some((n) => compact(n) === compact(du.name))) out.push({ kind: 'missingDuty', dayId: day.id, date, activityId: a.id, label, dutyId: du.id, name: du.name, paid: !!du.handedTxId });
    }
    for (const a of day.activities)
      if (!its.some((i) => actKey(i.team ?? '', i.activity) === actKey(a.team, a.name))) out.push({ kind: 'missingActivity', dayId: day.id, date, label: actLabel(a) });
  }
  return out;
}

function activityFromItem(d: AppData, it: ScheduleItem): Activity {
  const a = newActivity(it.activity, it.venue, it.team ?? '');
  for (const n of it.duties) if (!a.duties.some((x) => compact(x.name) === compact(n))) a.duties.push({ id: uid('du_'), name: n, amount: d.settings.prepDefault });
  return a;
}

export function applyScheduleChange(d: AppData, c: ScheduleChange) {
  const at = nowIso();
  if (c.kind === 'newDay') {
    const day = newDay(c.date);
    for (const it of c.items) {
      const ex = day.activities.find((a) => actKey(a.team, a.name) === actKey(it.team ?? '', it.activity));
      if (ex) for (const n of it.duties) !ex.duties.some((x) => compact(x.name) === compact(n)) && ex.duties.push({ id: uid('du_'), name: n, amount: d.settings.prepDefault });
      else day.activities.push(activityFromItem(d, it));
      for (const rv of it.review) day.review.push(`${itemLabel(it)}: ${rv}`);
    }
    day.history.push({ at, text: '当番表から作成' });
    d.days.push(day);
    return;
  }
  const day = d.days.find((x) => x.id === c.dayId);
  if (!day) return;
  const act = 'activityId' in c ? day.activities.find((a) => a.id === c.activityId) : undefined;
  if (c.kind === 'addActivity') day.activities.push(activityFromItem(d, c.item));
  if (c.kind === 'venue' && act) act.venue = c.to;
  if (c.kind === 'addDuty' && act) addDuty(act, c.name, d.settings.prepDefault);
  if (c.kind === 'missingDuty' && act) {
    const du = act.duties.find((x) => x.id === c.dutyId)!;
    du.cancelled = true; // 記録は残す
    if (du.handedTxId) day.review.push(`${du.name}（${c.label}）は当番表から外れましたが準備金を渡し済みです（返金を確認）`);
  }
  if (c.kind === 'missingActivity') day.review.push(`当番表から「${c.label}」が消えています（中止か確認）`);
  day.history.push({ at, text: `当番表の変更を反映: ${describeChange(c)}` });
}

export function describeChange(c: ScheduleChange): string {
  switch (c.kind) {
    case 'newDay':
      return `${fmtDate(c.date)} の会計ページを新規作成（${c.items.map(itemLabel).join('・')}）`;
    case 'addActivity':
      return `${fmtDate(c.date)} に活動「${itemLabel(c.item)}」を追加${c.item.duties.length ? `（当番 ${c.item.duties.join('、')}）` : ''}`;
    case 'venue':
      return `${fmtDate(c.date)} ${c.label} の会場: ${c.from || '未設定'} → ${c.to}`;
    case 'addDuty':
      return `${fmtDate(c.date)} ${c.label} の当番に ${c.name} を追加`;
    case 'missingDuty':
      return `${fmtDate(c.date)} ${c.label} の当番 ${c.name} が当番表にありません → 取消扱い${c.paid ? '（準備金渡し済み・記録は保持）' : ''}`;
    case 'missingActivity':
      return `${fmtDate(c.date)} の「${c.label}」が当番表にありません（要確認メモを追加）`;
  }
}

/** 高速利用の集金お知らせ（LINEに貼り付ける文章） */
export function fareNotice(s: Settings, date: string, act: Activity, side: Side = 'boys'): string {
  const event = act.name ? (/(遠征|杯|大会|試合|練習|交流戦|リーグ)$/.test(act.name) ? act.name : `${act.name}遠征`) : '遠征';
  // 集金先は表示中の側（男子/女子）の会計係。未設定なら記録者名
  const collector = s.accountants?.[side]?.trim() || (side === 'boys' ? s.recorderName?.trim() : '') || '会計係';
  const p = s.fareHighwayPlayer;
  const q = s.fareHighwayParent;
  const amount = p === q ? `1人(運転手は除く)${p.toLocaleString()}円` : `選手${p.toLocaleString()}円・保護者${q.toLocaleString()}円(運転手は除く)`;
  return ['お疲れさまです！', '', `🚘${fmtDate(date)}${event}`, '', '高速使用しますので、', `【${fmtDate(addDays(date, -1))}まで】`, `に${amount}を${collector}までよろしくお願い致します🙇🏻‍♀️`].join('\n');
}

/** 遠征ごとの交通費の収支（集めた交通費 − 運転手へ払った交通費・P代）。余りは部費へ、不足は部費から */
export function fareBalance(d: AppData, act: Activity) {
  const txs = d.txs.filter((t) => !t.voided && t.related?.kind === 'day' && t.related.activityId === act.id);
  const collected = txs.filter((t) => t.category === 'transport' && t.direction === 'in').reduce((a, t) => a + t.amount, 0);
  const paid = txs.filter((t) => t.category === 'driver' && t.direction === 'out').reduce((a, t) => a + t.amount, 0);
  const stats = fareStats(d.settings, act);
  let plannedPay: number | null = 0;
  for (const p of act.driverPay.payments) {
    if (p.txId) plannedPay! += d.txs.find((t) => t.id === p.txId)?.amount ?? 0;
    else {
      const f = driverFare(act, p, perCarMode(d));
      if (f === null) plannedPay = null;
      else if (plannedPay !== null) plannedPay += f + (p.parkingYen ?? 0);
    }
  }
  const unpaidDrivers = act.driverPay.payments.filter((p) => !p.txId).length;
  const done = stats.unpaid.length === 0 && stats.unknown.length === 0 && unpaidDrivers === 0 && (collected > 0 || paid > 0);
  return { collected, paid, diff: collected - paid, expectedIn: stats.expected, plannedPay, plannedDiff: plannedPay === null ? null : stats.expected - plannedPay, done };
}

export const KIND_LABEL: Record<ActKind, string> = { practice: '練習', match: '練習試合・遠征', expedition: '練習試合・遠征', tournament: '大会', camp: '合宿' };
/** 画面に並べる種類（遠征は練習試合と同じ扱い） */
export const KIND_CHOICES: ActKind[] = ['practice', 'match', 'tournament', 'camp'];
/** 種類が未設定のときは活動名から推測（表示だけ。選ぶと保存） */
export function kindOf(a: Activity): ActKind | undefined {
  if (a.kind) return a.kind === 'expedition' ? 'match' : a.kind;
  const n = a.name;
  if (/合宿/.test(n)) return 'camp';
  if (/練習試合/.test(n)) return 'match';
  if (/大会|杯|カップ|マッチ|リーグ|交流戦/.test(n)) return 'tournament';
  if (/遠征/.test(n)) return 'match';
  if (/練習/.test(n)) return 'practice';
  return undefined;
}
