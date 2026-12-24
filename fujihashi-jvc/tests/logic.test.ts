import { guessMapping, parseTable, tableToItems } from '../src/lib/sheetImport';
import { describe, expect, it } from 'vitest';
import { parseCarSplit } from '../src/lib/carParser';
import { parseScheduleText } from '../src/lib/scheduleParser';
import { sampleCarText, sampleData } from '../src/lib/sample';
import { addTx, balance, editTx, voidTx } from '../src/lib/ledger';
import { collectFee, createBills, feeDueDate, moveFeesOffLedger, outstanding, removeCollection } from '../src/lib/fees';
import { addDuty, applyScheduleChange, calcGas, carsFromParsed, coachNames, collectFare, defaultFare, diffSchedule, driverBase, fareNotice, fareStats, handPrep, newActivity, payDriver, syncDriverPayments } from '../src/lib/day';
import { prepGroups, settlePrep, settleSelfPaid } from '../src/lib/expense';
import { rosterPeople, parseRoster } from '../src/lib/roster';
import { holidayName, isWeekendOrHoliday } from '../src/lib/holidays';
import { ledgerCsv, transportCsv } from '../src/lib/csv';
import { emptyData, migrate, startFresh } from '../src/lib/defaults';
import { monthEnd, uid } from '../src/lib/util';

const BASE = '2026-11-15';

describe('祝日・月末', () => {
  it('祝日と振替休日', () => {
    expect(holidayName('2026-11-23')).toBe('勤労感謝の日');
    expect(holidayName('2026-05-06')).toBe('振替休日'); // 5/3 が日曜
    expect(holidayName('2026-09-22')).toBe('国民の休日');
    expect(holidayName('2027-03-21')).toBe('春分の日');
    expect(isWeekendOrHoliday('2026-11-24')).toBe(false);
    expect(isWeekendOrHoliday('2026-11-21')).toBe(true);
  });
  it('31日が無い月の末日', () => {
    expect(monthEnd('2027-02')).toBe('2027-02-28');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthEnd('2026-11')).toBe('2026-11-30');
  });
});

describe('予定表 → 日別会計ページ', () => {
  it('テキスト解析（会場・当番）', () => {
    const r = parseScheduleText('11/21(土) 練習 @藤橋小体育館 当番：田中母、佐藤父\n11/22(日) 練習試合 (市民体育館)\n11/29 休み', BASE);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ date: '2026-11-21', activity: '練習', venue: '藤橋小体育館', duties: ['田中母', '佐藤父'] });
    expect(r[1]).toMatchObject({ venue: '市民体育館', activity: '練習試合' });
  });
  it('同じ日の複数活動は1ページ。再取り込みで記録を消さず差分のみ', () => {
    const d = emptyData();
    const items = parseScheduleText('11/22 練習試合 @A 当番：鈴木母\n11/22 合同練習 @A', BASE);
    for (const c of diffSchedule(d, items)) applyScheduleChange(d, c);
    expect(d.days).toHaveLength(1);
    expect(d.days[0].activities).toHaveLength(2);
    const act = d.days[0].activities[0];
    act.duties[0].amount = 3000;
    handPrep(d, d.days[0].id, act.id, act.duties[0].id);
    const changes = diffSchedule(d, parseScheduleText('11/22 練習試合 @B 当番：山本母\n11/22 合同練習 @A', BASE));
    expect(changes.map((c) => c.kind).sort()).toEqual(['addDuty', 'missingDuty', 'venue']);
    expect(changes.find((c) => c.kind === 'missingDuty')).toMatchObject({ paid: true });
    for (const c of changes) applyScheduleChange(d, c);
    const du = act.duties.find((x) => x.name === '鈴木母')!;
    expect(du.cancelled).toBe(true);
    expect(du.handedTxId).toBeTruthy();
    expect(d.days[0].review.join()).toContain('返金');
    expect(diffSchedule(d, parseScheduleText('11/22 練習試合 @B 当番：山本母\n11/22 合同練習 @A', BASE))).toEqual([]);
    for (const c of diffSchedule(d, parseScheduleText('11/22 練習試合 @B 当番：山本母、鈴木母\n11/22 合同練習 @A', BASE))) applyScheduleChange(d, c);
    expect(act.duties.filter((x) => x.name === '鈴木母')).toHaveLength(1);
    expect(du.cancelled).toBe(false);
  });
  it('A・Bチームが同じ日に別の活動（当番も別、片方だけ遠征）', () => {
    const d = emptyData();
    const rows = parseTable('日付\tチーム\t活動\t会場\t当番\n12/5\tA\t市長杯\t中央中学校\t小川\n12/5\tB\t練習\t藤橋小\t高橋');
    const items = tableToItems(rows, guessMapping(rows), BASE);
    expect(items.map((i) => `${i.team}:${i.activity}:${i.duties}`)).toEqual(['A:市長杯:小川', 'B:練習:高橋']);
    for (const c of diffSchedule(d, items)) applyScheduleChange(d, c);
    const [A, B] = d.days[0].activities;
    expect(d.days).toHaveLength(1);
    expect([A.team, A.duties[0].name, B.team, B.duties[0].name]).toEqual(['A', '小川', 'B', '高橋']);
    // Bチームの当番だけ交代 → Bだけに差分
    const ch = diffSchedule(d, tableToItems(parseTable('日付\tチーム\t活動\t会場\t当番\n12/5\tA\t市長杯\t中央中学校\t小川\n12/5\tB\t練習\t藤橋小\t田中'), guessMapping(rows), BASE));
    expect(ch.map((c) => `${c.kind}:${'label' in c ? c.label : ''}`).sort()).toEqual(['addDuty:Bチーム 練習', 'missingDuty:Bチーム 練習']);
    // 遠征はAだけ: 高速あり→Aは集金、Bは配車なし
    A.usesHighway = true;
    B.usesHighway = false;
    A.cars = carsFromParsed(parseCarSplit('🚗三浦車（運転：三浦母）\n三浦 ゆい', BASE), []).cars;
    expect(fareStats(d.settings, A).expected).toBe(1000);
    expect(fareStats(d.settings, B).expected).toBe(0);
    // 手動で当番追加（同じ人の二重登録は不可）
    addDuty(B, '佐藤父', 2000);
    expect(() => addDuty(B, '佐藤父', 2000)).toThrow(/すでに/);
  });
  it('テキストのチーム表記', () => {
    const r = parseScheduleText('12/5(土) Aチーム 市長杯 @中央中学校 当番：小川\n12/5(土) 【B】 練習 @藤橋小 当番：高橋', BASE);
    expect(r.map((x) => `${x.team}:${x.activity}:${x.venue}`)).toEqual(['A:市長杯:中央中学校', 'B:練習:藤橋小']);
  });
});

describe('配車表と交通費', () => {
  const setup = () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.cars.length))!;
    const act = day.activities.find((a) => a.cars.length)!;
    return { d, day, act };
  };
  it('分類: 運転手・選手・帯同保護者、兄弟は1人ずつ、重複検出', () => {
    const d = sampleData();
    const r = carsFromParsed(parseCarSplit(sampleCarText(BASE), BASE), rosterPeople(d));
    const c0 = r.cars[0].riders.map((x) => `${x.name}:${x.role}`);
    expect(c0).toEqual(['三浦母:driver', '三浦 ゆい:player', '田中 はな:player', '田中 こころ:player', '田中母:parent']);
    expect(r.cars[1].riders[0]).toMatchObject({ name: '佐藤父', role: 'driver' });
    expect(r.issues.join()).toContain('重複');
  });
  it('高速利用の集金お知らせ文（締切は前日・集金先は会計係）', () => {
    const a = newActivity('清原南', '');
    addDuty(a, '小川', null);
    const t = fareNotice({ ...sampleData().settings, recorderName: '中山' }, '2026-10-25', a);
    expect(t).toContain('🚘10/25(日)清原南遠征');
    expect(t).toContain('【10/24(土)まで】');
    expect(t).toContain('を中山までよろしくお願い致します');
  });
  it('【三浦車】形式: 先頭が運転手・指導者は0円・咲乃さんの車が基準車両・【自車】は交通費なし', () => {
    const txt = '【三浦車】\n三浦母、春日さん、るいと、しんげん\n\n【見上車】\n見上母、咲乃さん、はるた、はると\n\n【自車】\n新屋父\n椛島母、がくと、あつし\n鈴木母(父)、ゆいと';
    const s = sampleData().settings;
    const r = carsFromParsed(parseCarSplit(txt, BASE), [], s.referencePerson, coachNames(s));
    expect(r.cars.map((c) => c.name)).toEqual(['三浦車', '見上車', '自車']);
    expect(r.cars[0].riders[0]).toMatchObject({ name: '三浦母', role: 'driver' });
    expect(r.cars[0].riders[1]).toMatchObject({ name: '春日さん', role: 'coach', amountOverride: 0 });
    expect(r.refCarId).toBe(r.cars[1].id);
    expect(r.cars[2].selfDrive).toBe(true);
    expect(r.cars[2].riders.every((x) => x.amountOverride === 0 && x.role !== 'driver')).toBe(true);
    const act = { ...sampleData().days[0].activities[0], usesHighway: true, cars: r.cars };
    expect(fareStats(s, act).expected).toBe(4000); // るいと・しんげん・はるた・はると
  });
  it('高速あり: 選手1000・保護者1000・運転手0。運転手の子は集金対象', () => {
    const { d, act } = setup();
    act.usesHighway = true;
    const s = d.settings;
    expect(defaultFare(s, act, 'player')).toBe(1000);
    expect(defaultFare(s, act, 'parent')).toBe(1000);
    expect(defaultFare(s, act, 'driver')).toBe(0);
    // 三浦車: 選手3人(運転手=三浦母の子ゆい含む)+保護者1 = 4000、佐藤車: 選手3=3000（咲乃コーチは0円）、伊藤車: 選手2=2000
    expect(fareStats(s, act).expected).toBe(9000);
    expect(act.cars[1].riders.find((r) => r.name.includes('咲乃'))).toMatchObject({ amountOverride: 0 });
    expect(act.driverPay.refCarId).toBe(act.cars[1].id);
    act.usesHighway = false;
    expect(fareStats(s, act).expected).toBe(0);
    act.usesHighway = null;
    expect(fareStats(s, act).unknown.length).toBeGreaterThan(0);
  });
  it('集金の二重計上防止・個別金額', () => {
    const { d, day, act } = setup();
    const r = act.cars[0].riders[1];
    expect(() => collectFare(d, day.id, act.id, r.id)).toThrow(/集金済み/);
    const r2 = act.cars[1].riders[1];
    r2.amountOverride = 500;
    const tx = collectFare(d, day.id, act.id, r2.id, '2026-11-20');
    expect(tx.amount).toBe(500);
    expect(tx.date).toBe('2026-11-20');
  });
  it('運転手へ同額支給', () => {
    const { d, day, act } = setup();
    syncDriverPayments(act);
    expect(act.driverPay.payments.map((p) => p.driverName)).toEqual(['三浦母', '佐藤父', '伊藤母']);
    expect(() => payDriver(d, day.id, act.id, act.driverPay.payments[0].id)).toThrow(/確定/);
    Object.assign(act.driverPay, { distanceKm: 84, gasYen: 1800, tollRoundTripYen: 2400, confirmed: true });
    expect(driverBase(act)).toBe(4200);
    const bal = balance(d);
    for (const p of act.driverPay.payments) payDriver(d, day.id, act.id, p.id);
    expect(balance(d)).toBe(bal - 4200 * 3);
  });
});

describe('準備金と経費', () => {
  it('準備金の差額精算・立て替え精算', () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.cars.length))!;
    const du = day.activities.find((a) => a.cars.length)!.duties[0]; // 3000円渡し済み
    d.expenses.push({ id: uid(), date: day.date, purchaser: du.name, items: 'お茶', category: 'drink', amount: 1200, funding: 'advance', dayId: day.id, receiptIds: [], review: [], createdAt: '' });
    d.expenses.push({ id: uid(), date: day.date, purchaser: du.name, items: '弁当', category: 'bento', amount: 2500, funding: 'advance', dayId: day.id, receiptIds: [], review: [], createdAt: '' });
    const g = prepGroups(d).find((x) => x.dayId === day.id)!;
    expect(g).toMatchObject({ handed: 3000, spent: 3700, diff: 700, settled: false });
    const bal = balance(d);
    settlePrep(d, day.id, du.name);
    expect(balance(d)).toBe(bal - 700);
    expect(() => settlePrep(d, day.id, du.name)).toThrow();
    // 精算後にレシートを追加 → 残りの差額だけ再び未精算
    d.expenses.push({ id: uid(), date: day.date, purchaser: du.name, items: '氷', category: 'drink', amount: 300, funding: 'advance', dayId: day.id, receiptIds: [], review: [], createdAt: '' });
    expect(prepGroups(d).find((x) => x.dayId === day.id)).toMatchObject({ settled: false, remaining: 300 });
    settlePrep(d, day.id, du.name);
    expect(balance(d)).toBe(bal - 1000);
    expect(prepGroups(d).find((x) => x.dayId === day.id)!.settled).toBe(true);
    const self = { id: uid(), date: '2026-11-10', purchaser: '小林母', items: 'テーピング', category: 'equipment' as const, amount: 880, funding: 'self' as const, receiptIds: [], review: [], createdAt: '' };
    d.expenses.push(self);
    settleSelfPaid(d, self.id);
    expect(() => settleSelfPaid(d, self.id)).toThrow();
  });
});

describe('月謝（家庭単位）', () => {
  it('回収期限・一部入金・未回収', () => {
    const d = emptyData();
    d.households = parseRoster('三浦 ゆい, 6年, 三浦母\n田中 はな, 6年, 田中母\n田中 こころ, 3年\n佐藤 りん 6年 佐藤父', null);
    expect(d.households.map((h) => `${h.name}:${h.children.length}`)).toEqual(['三浦家:1', '田中家:2', '佐藤家:1']);
    expect(d.households[2].guardian).toBe('佐藤父');
    const r = createBills(d, '2026-12');
    expect(r.created).toBe(0);
    expect(r.missing).toHaveLength(3); // 金額は要確認
    d.households.forEach((h) => (h.monthlyFee = 2000 * h.children.length));
    createBills(d, '2027-02', '2027-01-31');
    expect(d.bills[0].dueDate).toBe('2027-01-31'); // 2月分は前月末（1/31）締切
    d.settings.feeDueRule = 'targetMonthEnd';
    expect(feeDueDate(d, '2027-03')).toBe('2027-03-31');
    const b = d.bills[1];
    const bal = balance(d);
    collectFee(d, b.id, 2000);
    expect(outstanding(b)).toBe(2000);
    expect(() => collectFee(d, b.id, 3000)).toThrow(/超えて/);
    const c = collectFee(d, b.id, 2000);
    expect(outstanding(b)).toBe(0);
    // 月謝は現金残高・出納帳に入れない（女子の会計係にまとめて渡す）
    expect(balance(d)).toBe(bal);
    expect(d.txs.some((t) => t.category === 'fee')).toBe(false);
    removeCollection(d, b.id, c.id);
    expect(outstanding(b)).toBe(2000);
  });
});

describe('出納帳', () => {
  it('修正履歴・年度締め・CSV', () => {
    const d = sampleData();
    const t = addTx(d, { date: '2026-11-10', counterparty: 'A', amount: 100, direction: 'out', category: 'other', description: 'x' });
    editTx(d, t.id, { amount: 120 }, '訂正');
    expect(t.revisions[0].before.amount).toBe(100);
    d.settings.closedThrough = '2026-11-10';
    expect(() => voidTx(d, t.id, 'x')).toThrow(/締め/);
    expect(ledgerCsv(d, '2000-01-01', '2100-01-01').startsWith('﻿日付')).toBe(true);
    expect(transportCsv(d)).toContain('選手');
  });
});

describe('旧版からの引き継ぎ', () => {
  it('部員名簿を家庭単位に変換', () => {
    const d = migrate({ version: 1, members: [{ name: '田中 はな', guardian: '田中母', monthlyFee: 2000, active: true }, { name: '田中 こころ', guardian: '田中母', monthlyFee: 2000, active: true }, { name: '林 みゆ', monthlyFee: 0, active: true }], txs: [] });
    expect(d.households.map((h) => `${h.name}:${h.children.length}:${h.monthlyFee}`)).toEqual(['田中家:2:4000', '林家:1:null']);
  });
});


describe('スプレッドシートからの当番反映', () => {
  it('Googleスプレッドシートのコピー（タブ区切り・見出しあり・当番が複数列・日付セル結合）', () => {
    const t = '11月 当番表\n日付\t曜日\t活動\t会場\t当番1\t当番2\n11/21\t土\t練習\t藤橋小\t田中母\t佐藤父\n\t\t午後 自主練\t藤橋小\t\t\n11/23\t祝\t大会\t県立体育館\t鈴木母\t\n11/28\t土\t休み\t\t\t';
    const rows = parseTable(t);
    const m = guessMapping(rows);
    expect(m.headerRow).toBe(1);
    expect(m.cols).toEqual(['date', 'ignore', 'activity', 'venue', 'duty', 'duty']);
    const items = tableToItems(rows, m, BASE);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ date: '2026-11-21', activity: '練習', venue: '藤橋小', duties: ['田中母', '佐藤父'] });
    expect(items[1]).toMatchObject({ date: '2026-11-21', activity: '午後 自主練' });
    expect(items[2]).toMatchObject({ date: '2026-11-23', duties: ['鈴木母'] });
  });
  it('CSV（引用符・2026/11/22 形式）と読めない日付は要確認', () => {
    const rows = parseTable('日付,内容,当番\n2026/11/22,練習試合,"高橋母、伊藤母"\n11月29日(日),練習,山本母\n？？,練習,林父');
    const items = tableToItems(rows, guessMapping(rows), BASE);
    expect(items[0]).toMatchObject({ date: '2026-11-22', duties: ['高橋母', '伊藤母'] });
    expect(items[1].date).toBe('2026-11-29');
    expect(items[2].review.join()).toContain('読めません');
  });
});

import { newSession, normPass, seal, unsealAny } from '../src/lib/vault';

describe('パスコードの入力ゆれ', () => {
  it('全角/半角・空白・先頭の大文字を許容し、違うパスコードは拒否', async () => {
    for (const [setWith, typed] of [
      ['１２３４５６', '123456'], // 旧版で全角のまま設定 → 半角で入力
      ['123456', '１２３４５６'],
      ['abc123', 'Abc123'], // 先頭が自動で大文字に
      ['Abc123', 'abc123'],
      ['abc123', ' abc123 '],
    ]) {
      const s = await newSession(setWith);
      const sealed = await seal(s, { ok: 1 });
      const r = await unsealAny<{ ok: number }>(sealed, typed);
      expect(r.data.ok).toBe(1);
    }
    const s = await newSession(normPass('１２３４５６'));
    const sealed = await seal(s, { ok: 1 });
    await expect(unsealAny(sealed, '123457')).rejects.toBeTruthy();
  }, 60000);
});

describe('ガソリン代の目安計算', () => {
  it('距離÷燃費×単価（往復）', () => {
    expect(calcGas(42, true, 12, 169.2)).toMatchObject({ totalKm: 84, exact: 1184, result: 1190 });
    expect(calcGas(42, false, 12, 169.2).result).toBe(600);
    // 10円単位に切り上げ: 768円 → 770円、ちょうどの金額はそのまま
    expect(calcGas(22.6, true, 10, 170)).toMatchObject({ exact: 768, result: 770 });
    expect(calcGas(23, true, 10, 170)).toMatchObject({ exact: 782, result: 790 });
    expect(calcGas(22, true, 11, 170)).toMatchObject({ exact: 680, result: 680 });
    expect(() => calcGas(0, true, 12, 169.2)).toThrow();
  });
});

describe('サンプルを消して本番開始', () => {
  it('記録は空、設定は残し、サンプル用の値は要確認に戻す', () => {
    const d = sampleData();
    d.settings.teamName = '藤橋JVC';
    d.settings.recorderName = '三浦';
    d.settings.fareHighwayPlayer = 1200;
    const f = startFresh(d);
    expect([f.households.length, f.days.length, f.txs.length, f.bills.length, f.expenses.length]).toEqual([0, 0, 0, 0, 0]);
    expect(f.settings).toMatchObject({ recorderName: '三浦', fareHighwayPlayer: 1200, prepDefault: null, monthlyFeeDefault: null });
  });
});

describe('第2版データの引き継ぎ', () => {
  it('1日の当番・配車を活動へ移す', () => {
    const v2 = { version: 2, settings: {}, households: [], bills: [], expenses: [], prepSettlements: [], txs: [], days: [{ id: 'd1', date: '2026-12-05', activities: [{ id: 'a1', name: '練習', venue: 'X' }], duties: [{ id: 'u1', name: '小川', amount: 3000 }], usesHighway: true, cars: [], driverPay: { confirmed: false, payments: [] }, review: [], history: [] }] };
    const d = migrate(v2);
    expect(d.version).toBe(3);
    expect(d.days[0].activities[0]).toMatchObject({ id: 'a1', team: '', usesHighway: true });
    expect(d.days[0].activities[0].duties[0].name).toBe('小川');
  });
});

import { decodeCode, decryptPayload, encodeCode, encryptPayload, mergeData, newConfig, sharedJson } from '../src/lib/sync';

describe('2台の同期（結合）', () => {
  const pickAct = (d: ReturnType<typeof sampleData>) => {
    const day = d.days.find((x) => x.activities.some((a) => fareStats(d.settings, a).unpaid.length >= 2))!;
    return { day, act: day.activities.find((a) => fareStats(d.settings, a).unpaid.length >= 2)! };
  };
  const twoDevices = () => {
    const base = sampleData();
    base.settings.recorderName = '三浦';
    const baseJson = sharedJson(base);
    const A = structuredClone(base); // この端末
    const B = structuredClone(base); // もう1人の会計係
    B.settings.recorderName = '田中';
    return { baseJson, A, B };
  };
  it('別々の変更は両方残る（集金・経費・名簿）', () => {
    const { baseJson, A, B } = twoDevices();
    const { day: dayA, act: actA } = pickAct(A);
    const rider = fareStats(A.settings, actA).unpaid[0].r;
    collectFare(A, dayA.id, actA.id, rider.id); // A は交通費を集金
    const bill = B.bills.find((b) => outstanding(b) > 0)!;
    collectFee(B, bill.id, outstanding(bill)); // B は月謝を回収
    B.households.push({ id: 'h_new', name: '新家', guardian: '新母', children: [], monthlyFee: 2000, active: true });
    const m = mergeData(baseJson, A, sharedJson(B));
    expect(m.txs.length).toBe(A.txs.length); // 月謝は出納帳に入らない
    expect(m.households.some((h) => h.id === 'h_new')).toBe(true);
    expect(outstanding(m.bills.find((b) => b.id === bill.id)!)).toBe(0);
    const mr = m.days.find((x) => x.id === dayA.id)!.activities.find((a) => a.id === actA.id)!.cars.flatMap((c) => c.riders).find((r) => r.id === rider.id)!;
    expect(mr.txId).toBeTruthy();
    expect(m.settings.recorderName).toBe('三浦'); // 記録者名は端末ごと
  });
  it('同じ活動ページを両方で編集しても、集金の記録は消えない', () => {
    const { baseJson, A, B } = twoDevices();
    const a = pickAct(A);
    const b = pickAct(B);
    const [r1, r2] = fareStats(A.settings, a.act).unpaid.map((u) => u.r.id);
    collectFare(A, a.day.id, a.act.id, r1);
    collectFare(B, b.day.id, b.act.id, r2);
    const m = mergeData(baseJson, A, sharedJson(B));
    const riders = pickAct(m).act.cars.flatMap((c) => c.riders);
    expect(riders.find((r) => r.id === r1)!.txId).toBeTruthy();
    expect(riders.find((r) => r.id === r2)!.txId).toBeTruthy(); // 取引から印を付け直す
  });
  it('2台で同じ人から集金していたら、片方を取消（二重計上防止）', () => {
    const { baseJson, A, B } = twoDevices();
    const a = pickAct(A);
    const b = pickAct(B);
    const u = fareStats(A.settings, a.act).unpaid[0];
    const before = balance(A);
    collectFare(A, a.day.id, a.act.id, u.r.id);
    collectFare(B, b.day.id, b.act.id, u.r.id);
    const m = mergeData(baseJson, A, sharedJson(B));
    expect(balance(m)).toBe(before + u.fare);
    expect(m.txs.filter((t) => t.voided?.by === '同期')).toHaveLength(1);
    expect(pickAct(m).act.cars.flatMap((c) => c.riders).find((r) => r.id === u.r.id)!.txId).toBeTruthy();
  });
  it('片方で削除・片方で変更なし → 削除される。変更していれば残る', () => {
    const { baseJson, A, B } = twoDevices();
    const id = B.households[0].id;
    B.households = B.households.filter((h) => h.id !== id);
    expect(mergeData(baseJson, A, sharedJson(B)).households.some((h) => h.id === id)).toBe(false);
    A.households[0].monthlyFee = 3000;
    expect(mergeData(baseJson, A, sharedJson(B)).households.some((h) => h.id === id)).toBe(true);
  });
  it('共有コードと暗号化', async () => {
    const c = newConfig('demo-proj', 'AIzaTEST');
    const code = encodeCode(c);
    expect(code.startsWith('JVC1.')).toBe(true);
    expect(decodeCode(`共有コード: ${code}  `)).toEqual(c);
    const enc = await encryptPayload(c, '{"a":1}');
    expect(enc).not.toContain('"a"');
    expect(await decryptPayload(c, enc)).toBe('{"a":1}');
    await expect(decryptPayload(newConfig('x', 'y'), enc)).rejects.toBeTruthy();
    expect(() => decodeCode('abc')).toThrow(/形式/);
  });
});

describe('運転手への高速代', () => {
  it('高速利用「なし」なら高速代の欄に数字が残っていても0円', () => {
    const d = sampleData();
    const act = d.days.flatMap((x) => x.activities).find((a) => a.cars.length)!;
    Object.assign(act.driverPay, { gasYen: 782, tollRoundTripYen: 2, confirmed: true });
    act.usesHighway = true;
    expect(driverBase(act)).toBe(784);
    act.usesHighway = false;
    expect(driverBase(act)).toBe(782);
  });
});

import { parkingDue, payParking } from '../src/lib/day';

describe('運転手ごとの駐車代', () => {
  const setup = () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.cars.length))!;
    const act = day.activities.find((a) => a.cars.length)!;
    syncDriverPayments(act);
    Object.assign(act.driverPay, { gasYen: 748, confirmed: true });
    act.usesHighway = false;
    return { d, day, act };
  };
  it('交通費と駐車代を一緒に支払う（運転手ごとに違う金額）', () => {
    const { d, day, act } = setup();
    const [p1, p2] = act.driverPay.payments;
    p1.parkingYen = 500;
    const bal = balance(d);
    expect(payDriver(d, day.id, act.id, p1.id).amount).toBe(1248);
    expect(payDriver(d, day.id, act.id, p2.id).amount).toBe(748);
    expect(balance(d)).toBe(bal - 1248 - 748);
    expect(parkingDue(p1)).toBe(0);
  });
  it('支払後に報告された駐車代を追加で支払う・取消で戻る', () => {
    const { d, day, act } = setup();
    const p = act.driverPay.payments[0];
    payDriver(d, day.id, act.id, p.id);
    p.parkingYen = 300;
    expect(parkingDue(p)).toBe(300);
    const tx = payParking(d, day.id, act.id, p.id);
    expect(tx.amount).toBe(300);
    expect(parkingDue(p)).toBe(0);
    expect(() => payParking(d, day.id, act.id, p.id)).toThrow();
    voidTx(d, tx.id, '誤り');
    expect(p.parkingTxId).toBeUndefined();
    expect(parkingDue(p)).toBe(300);
  });
});

import { nextReceiptNo, receiptEntries, receiptProblems, receiptNosForTx } from '../src/lib/receipts';

describe('レシート番号（ノートと帳簿をそろえる）', () => {
  const ex = (no: number | undefined, date: string, group?: string, amount = 1000) =>
    ({ id: uid('ex_'), date, purchaser: '田中母', items: '', category: 'drink' as const, amount, funding: 'self' as const, receiptIds: [], receiptGroup: group, receiptNo: no, review: [], createdAt: '' });
  it('年度ごとに1から。分けた明細は1枚として数える。開始番号を設定できる', () => {
    const d = emptyData();
    expect(nextReceiptNo(d, '2026-12-05')).toBe(1);
    d.expenses.push(ex(1, '2026-12-05'), ex(2, '2026-12-06', 'g1', 600), ex(2, '2026-12-06', 'g1', 400));
    expect(nextReceiptNo(d, '2026-12-10')).toBe(3);
    const list = receiptEntries(d);
    expect(list.map((r) => `${r.no}:${r.amount}`)).toEqual(['1:1000', '2:1000']);
    expect(nextReceiptNo(d, '2027-04-01')).toBe(1); // 新年度は1から
    d.settings.receiptStart = { '2027': 58 };
    expect(nextReceiptNo(d, '2027-04-01')).toBe(58);
  });
  it('重複・抜けを見つける', () => {
    const d = emptyData();
    d.expenses.push(ex(1, '2026-12-05'), ex(3, '2026-12-06'), ex(3, '2026-12-07'));
    expect(receiptProblems(d, 2026)).toEqual({ dups: [3], missing: [2] });
  });
  it('P代にも番号、出納帳の支払いに番号が付く', () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.cars.length))!;
    const act = day.activities.find((a) => a.cars.length)!;
    syncDriverPayments(act);
    Object.assign(act.driverPay, { gasYen: 700, confirmed: true });
    const p = act.driverPay.payments[0];
    p.parkingYen = 500;
    p.parkingReceiptNo = nextReceiptNo(d, day.date);
    const tx = payDriver(d, day.id, act.id, p.id);
    expect(receiptNosForTx(d, tx)).toEqual([p.parkingReceiptNo]);
    expect(receiptEntries(d).some((r) => r.kind === 'parking' && r.amount === 500)).toBe(true);
  });
});

describe('出納帳CSV', () => {
  it('記録者・状態・修正回数の列はなく、取り消した取引は載せない', () => {
    const d = sampleData();
    const t = addTx(d, { date: '2026-11-10', counterparty: 'テスト取消', amount: 100, direction: 'out', category: 'other', description: 'x' });
    voidTx(d, t.id, '誤り');
    const csv = ledgerCsv(d, '2000-01-01', '2100-01-01');
    const header = csv.split('\r\n')[0];
    expect(header).not.toMatch(/記録者|状態|修正回数/);
    expect(csv).not.toContain('テスト取消');
  });
});

describe('出納帳CSVの残高', () => {
  it('前期繰越から取引ごとの残高、期末残高は帳簿の残高と一致', () => {
    const d = emptyData();
    addTx(d, { date: '2026-11-01', counterparty: '繰越', amount: 10000, direction: 'in', category: 'opening', description: '繰越' });
    addTx(d, { date: '2026-12-01', counterparty: 'A', amount: 2000, direction: 'in', category: 'fee', description: '月謝' });
    addTx(d, { date: '2026-12-05', counterparty: 'B', amount: 782, direction: 'out', category: 'driver', description: '交通費' });
    const rows = ledgerCsv(d, '2026-12-01', '2026-12-31').replace('\ufeff', '').split('\r\n').map((r) => r.split(','));
    expect(rows[0].slice(0, 6)).toEqual(['日付', '区分', '相手', '入金', '出金', '残高']);
    expect(rows[1].slice(1, 6)).toEqual(['前期繰越', '', '', '', '10000']);
    expect(rows[2][5]).toBe('12000');
    expect(rows[3][5]).toBe('11218');
    expect(rows.find((r) => r[1] === '期末残高')![5]).toBe(String(balance(d)));
    expect(rows.find((r) => r[1] === '合計')!.slice(3, 5)).toEqual(['2000', '782']);
  });
});

describe('以前の版の月謝を出納帳から外す', () => {
  it('集金チェックは残し、残高から月謝を除く', () => {
    const d = emptyData();
    d.settings.feesOffLedger = undefined;
    d.households = parseRoster('三浦 ゆい, 6年, 三浦母', 2000);
    createBills(d, '2026-12');
    const b = d.bills[0];
    // 以前の版の形（月謝が出納帳に入っている）
    const t = addTx(d, { date: '2026-12-01', counterparty: '三浦母', amount: 2000, direction: 'in', category: 'fee', description: '12月分 月謝', related: { kind: 'fee', id: b.id } });
    b.collections.push({ id: 'c1', date: '2026-12-01', amount: 2000, txId: t.id });
    addTx(d, { date: '2026-12-02', counterparty: '繰越', amount: 5000, direction: 'in', category: 'opening', description: '繰越' });
    moveFeesOffLedger(d);
    expect(balance(d)).toBe(5000);
    expect(outstanding(b)).toBe(0);
    expect(b.collections[0].txId).toBeUndefined();
    expect(ledgerCsv(d, '2000-01-01', '2100-01-01')).not.toContain('月謝');
    // 2回目は何もしない
    moveFeesOffLedger(d);
    expect(balance(d)).toBe(5000);
    // 保存データの読み込み時にも自動で外す
    const old = JSON.parse(JSON.stringify({ ...d, settings: { ...d.settings, feesOffLedger: undefined } }));
    old.txs.find((x: { id: string }) => x.id === t.id).voided = undefined;
    expect(balance(migrate(old))).toBe(5000);
  });
});

describe('出納帳CSVの当番準備金', () => {
  const setup = () => {
    const d = emptyData();
    addTx(d, { date: '2026-12-01', counterparty: '女子会計', amount: 48294, direction: 'in', category: 'other', description: '女子会計から' });
    for (const c of diffSchedule(d, parseScheduleText('12/5 市長杯 @中央中学校 当番：小川', '2026-11-30'))) applyScheduleChange(d, c);
    const day = d.days[0];
    const act = day.activities[0];
    act.duties[0].amount = 2000;
    handPrep(d, day.id, act.id, act.duties[0].id, '2026-12-04');
    d.expenses.push({ id: 'e1', date: '2026-12-05', purchaser: '小川', items: 'お茶', category: 'drink', amount: 162, funding: 'advance', dayId: day.id, activityId: act.id, receiptIds: [], receiptNo: 1, review: [], createdAt: '2026-12-05T10:00:00Z' });
    return { d, day };
  };
  const rows = (d: ReturnType<typeof emptyData>) => ledgerCsv(d, '2026-12-01', '2026-12-31').replace('﻿', '').split('\r\n').map((r) => r.split(','));
  it('精算済みは「渡した・返ってきた」ではなく購入（162円）だけを出金にする', () => {
    const { d, day } = setup();
    settlePrep(d, day.id, '小川', '2026-12-07');
    const r = rows(d);
    const body = r.slice(2, -3);
    expect(body.map((x) => x[4])).toEqual(['', '162']); // 女子会計から（入金）, 飲み物162（出金）
    expect(body[1][8]).toBe('No.1');
    expect(r.flat().join()).not.toMatch(/当番準備金,|差額/);
    expect(r.find((x) => x[1] === '期末残高')![5]).toBe(String(balance(d))); // 残高は同じ
    expect(balance(d)).toBe(48294 - 162);
  });
  it('精算前は準備金が「未精算」として残る（残高は実際の現金と一致）', () => {
    const { d } = setup();
    const r = rows(d);
    expect(r.some((x) => x[6]?.includes('（未精算）') && x[4] === '2000')).toBe(true);
    expect(r.find((x) => x[1] === '期末残高')![5]).toBe(String(48294 - 2000));
  });
});

describe('前期繰越金', () => {
  it('科目「繰越」の入金はCSVの前期繰越の行にまとめる', () => {
    const d = emptyData();
    const t = addTx(d, { date: '2026-12-01', counterparty: '女子会計', amount: 48294, direction: 'in', category: 'other', description: '女子会計から' });
    editTx(d, t.id, { category: 'opening', description: '前期繰越金' }, '前期繰越金に訂正');
    addTx(d, { date: '2026-12-07', counterparty: '高橋', amount: 2000, direction: 'out', category: 'other', description: 'x' });
    const r = ledgerCsv(d, '2026-12-01', '2026-12-31').replace('﻿', '').split('\r\n').map((x) => x.split(','));
    expect(r[1].slice(1, 6)).toEqual(['前期繰越', '', '', '', '48294']);
    expect(r.flat().join()).not.toContain('前期繰越金,');
    expect(r.find((x) => x[1] === '合計')!.slice(3, 5)).toEqual(['0', '2000']);
    expect(r.find((x) => x[1] === '期末残高')![5]).toBe('46294');
  });
});

describe('大会参加費・会計から直接支払い', () => {
  it('会計から直接支払った経費は出金を記録（レシート番号つき）、二重記録しない', async () => {
    const { settleSelfPaid, CATEGORY } = await import('../src/lib/expense');
    const d = emptyData();
    addTx(d, { date: '2026-12-01', counterparty: '前年度', amount: 48294, direction: 'in', category: 'opening', description: '前期繰越金' });
    d.expenses.push({ id: 'e1', date: '2026-12-12', purchaser: '会計', items: '冬季大会', category: 'entry', amount: 3000, funding: 'direct', receiptIds: [], receiptNo: 5, review: [], createdAt: '' });
    const tx = settleSelfPaid(d, 'e1', '2026-12-12');
    expect(CATEGORY.entry).toBe('大会参加費');
    expect(tx.description).toContain('大会参加費 冬季大会');
    expect(tx.description).toContain('会計から直接支払い');
    expect(balance(d)).toBe(45294);
    expect(() => settleSelfPaid(d, 'e1')).toThrow();
    const csv = ledgerCsv(d, '2026-12-01', '2026-12-31');
    expect(csv).toContain('No.5');
    expect(csv).toContain('3000');
  });
});

import { sideView, mergeSide } from '../src/lib/side';
import { boysFeeMonths, receiveBoysFees, feesToCash, feesMonthlyDeposit, feeDepositStatus, depositFees, removeCollection as rmCol } from '../src/lib/fees';
import { ledgerCsvCombined } from '../src/lib/csv';

describe('男子・女子の切り替え', () => {
  it('データ・残高・名簿・レシート番号は男女別、合算CSVで両方', () => {
    let full = sampleData(); // 既存データ（side なし）は男子
    const boysBal = balance(sideView(full, 'boys'));
    const g = sideView(full, 'girls');
    expect(g.households).toHaveLength(0);
    expect(balance(g)).toBe(0);
    addTx(g, { date: '2026-12-01', counterparty: '前年度', amount: 30000, direction: 'in', category: 'opening', description: '前期繰越金' });
    g.households = parseRoster('青木 花子, 5年, 青木母\n森 優奈, 4年, 森母', 2500);
    g.expenses.push({ id: 'ge1', date: '2026-12-05', purchaser: '青木母', items: 'お茶', category: 'drink', amount: 300, funding: 'direct', receiptIds: [], receiptNo: nextReceiptNo(g, '2026-12-05'), review: [], createdAt: '' });
    full = mergeSide(full, g, 'girls');
    const b = sideView(full, 'boys');
    const g2 = sideView(full, 'girls');
    expect(balance(b)).toBe(boysBal); // 男子は変わらない
    expect(balance(g2)).toBe(30000);
    expect(g2.households.map((h) => h.name)).toEqual(['青木家', '森家']);
    expect(b.households.some((h) => h.name === '青木家')).toBe(false);
    expect(g2.expenses[0].receiptNo).toBe(1); // 女子のノートは1から
    const csv = ledgerCsvCombined(full, '2000-01-01', '2100-01-01');
    expect(csv).toContain('男子,');
    expect(csv).toContain('女子,');
    expect(csv).toContain('男女合計');
  });
  it('女子の月謝は全員そろったらまとめて出納帳に入れ、男子の月謝を預かれる', () => {
    let full = sampleData();
    const boysCollected = boysFeeMonths(full).reduce((a, m) => a + m.collected, 0);
    expect(boysCollected).toBeGreaterThan(0);
    const g = sideView(full, 'girls');
    expect(feesToCash(g)).toBe(false);
    expect(feesMonthlyDeposit(g)).toBe(true);
    expect(feesMonthlyDeposit(sideView(full, 'boys'))).toBe(false);
    const m = boysFeeMonths(full).find((x) => x.collected > 0)!;
    receiveBoysFees(g, m.month, m.collected, '2026-12-31');
    full = mergeSide(full, g, 'girls');
    expect(balance(sideView(full, 'girls'))).toBe(m.collected);
    expect(boysFeeMonths(full).find((x) => x.month === m.month)!.rest).toBe(0);
    // 女子自身の月謝
    const g3 = sideView(full, 'girls');
    g3.households = parseRoster('青木 花子, 5年, 青木母', 2500);
    createBills(g3, '2027-01');
    collectFee(g3, g3.bills[0].id, 2500);
    expect(balance(g3)).toBe(m.collected); // 受け取っただけでは現金残高に入らない
    expect(feeDepositStatus(g3, '2027-01').pendingAmount).toBe(2500);
    const tx = depositFees(g3, '2027-01', '2027-01-31');
    expect(tx.description).toBe('1月女子部費（1家庭）');
    expect(balance(g3)).toBe(m.collected + 2500);
    expect(feeDepositStatus(g3, '2027-01').pendingAmount).toBe(0);
    expect(() => depositFees(g3, '2027-01')).toThrow();
    // 出納帳に入れたあとの集金は、入金を取り消すまで取り消せない
    expect(() => rmCol(g3, g3.bills[0].id, g3.bills[0].collections[0].id)).toThrow(/出納帳/);
    expect(() => receiveBoysFees(sideView(full, 'boys'), m.month, 100)).toThrow(/女子/);
  });
});

describe('女子の配車表（Excelの表をコピー）', () => {
  it('1行1台・先頭が運転手・コーチは0円・注意書きや持ち物は読まない', () => {
    const t = [
      '南中招待試合　11月29日(日)',
      '7時　藤橋セブンイレブン集合',
      '会　場\t南中学校\t【東京都〇〇区1-2-3】',
      '配　車\t1\t2\t3\t4\t5\t6\t7',
      '青木　車\t青木母\t青木祖母\tコーチ\t花子\t美咲\t彩花',
      '森　車\t森父\t森母\tあおい\t優奈\t陽菜\t千尋',
      '石川　車\t石川父\t石川母\t野口父\t野口母\t真央\t美羽',
      '※大西さん・鈴木さん・川村さん・松井さんは、直接会場に8時30分集合に集合して下さい。',
      '※大西車&鈴木車は、南中学校の駐車場に駐車して下さい。',
      '【チーム持ち物】\t※大西車に土曜日乗せて下さい。',
      'ボール(ミカサ12個)\tボールケース(1個)\tプラカード',
    ].join('\n');
    const r = parseCarSplit(t, '2026-11-15');
    expect(r.date).toBe('2026-11-29');
    expect(r.destination).toBe('南中学校');
    expect(r.cars.map((c) => `${c.name}:${c.driver}:${c.riders.map((x) => x.name).join('/')}`)).toEqual([
      '青木車:青木母:青木祖母/コーチ/花子/美咲/彩花',
      '森車:森父:森母/あおい/優奈/陽菜/千尋',
      '石川車:石川父:石川母/野口父/野口母/真央/美羽',
    ]);
    const people = rosterPeople({ ...emptyData(), households: parseRoster('青木 花子, 5年, 青木母\n青木 美咲, 3年\n森 優奈, 4年, 森母', 2500) });
    const cars = carsFromParsed(r, people).cars;
    const hata = cars[0].riders.map((x) => `${x.name}:${x.role}`);
    expect(hata).toContain('コーチ:coach');
    expect(hata).toContain('花子:player');
    expect(hata).toContain('青木祖母:parent');
  });
});

describe('配車表の写真を文字認識でコピーした場合', () => {
  const head = ['A B C D E F G H', '28 南中招待試合 11月29日(日)', '29', '30 7時 藤橋コンビニ集合', '31 会場 南中学校 【東京都〇〇区1-2-3】', '32 配車 1 2 3 4 5 6 7'];
  const expectCars = (t: string) => {
    const r = parseCarSplit(t, '2026-11-15');
    expect(r.date).toBe('2026-11-29');
    expect(r.cars.map((c) => `${c.name}:${c.driver}:${c.riders.map((x) => x.name).join('/')}`)).toEqual([
      '青木車:青木母:青木祖母/コーチ/花子/美咲/彩花',
      '森車:森父:森母/あおい/優奈/陽菜/千尋',
      '石川車:石川父:石川母/野口父/野口母/真央/美羽',
    ]);
  };
  it('行ごと（1行1台・空白区切り・行番号つき）', () => {
    expectCars([...head, '33 青木 車 青木母 青木祖母 コーチ 花子 美咲 彩花', '34 森 車 森父 森母 あおい 優奈 陽菜 千尋', '35 石川 車 石川父 石川母 野口父 野口母 真央 美羽', '36 ※大西さん・鈴木さんは直接会場に集合して下さい。', '40 【チーム持ち物】', '41 ボール(ミカサ12個)'].join('\n'));
  });
  it('セルごとに1行', () => {
    expectCars([...head, '青木 車', '青木母', '青木祖母', 'コーチ', '花子', '美咲', '彩花', '森 車', '森父', '森母', 'あおい', '優奈', '陽菜', '千尋', '石川 車', '石川父', '石川母', '野口父', '野口母', '真央', '美羽', '※その他の車は近隣のコインパーキングに駐車して下さい。'].join('\n'));
  });
  it('列ごと（車名が先にまとめて出る）', () => {
    expectCars([...head, '青木 車', '森 車', '石川 車', '青木母', '森父', '石川父', '青木祖母', '森母', '石川母', 'コーチ', 'あおい', '野口父', '花子', '優奈', '野口母', '美咲', '陽菜', '真央', '彩花', '千尋', '美羽'].join('\n'));
  });
});

describe('男女別の会計係', () => {
  it('集金お知らせは表示中の側の会計係あて', () => {
    const d = sampleData();
    const a = d.days[0].activities[0];
    const s = { ...d.settings, recorderName: '中山', accountants: { boys: '中山', girls: '山本' } };
    expect(fareNotice(s, '2026-10-25', a, 'girls')).toContain('を山本まで');
    expect(fareNotice(s, '2026-10-25', a, 'boys')).toContain('を中山まで');
    expect(fareNotice({ ...d.settings, recorderName: '中山' }, '2026-10-25', a, 'girls')).toContain('を会計係まで');
  });
});

import { recorderOf } from '../src/lib/ledger';
describe('記録者は表示中の側の会計係', () => {
  it('男子は男子の会計係、女子は女子の会計係', () => {
    const d = sampleData();
    d.settings.accountants = { boys: '中山', girls: '山本' };
    expect(recorderOf({ ...d, side: 'boys' })).toBe('中山');
    expect(recorderOf({ ...d, side: 'girls' })).toBe('山本');
    d.settings.accountants = {};
    expect(recorderOf({ ...d, side: 'girls' })).toBe(d.settings.recorderName);
  });
});

import { campStats, collectCampExtra, collectCampFee, fixExtra, newCamp, payCampCost, planExtra } from '../src/lib/camp';
import { fareBalance } from '../src/lib/day';
import { balance as cashBalance, voidTx as voidT } from '../src/lib/ledger';

describe('合宿', () => {
  const setup = () => {
    const d = sampleData();
    const c = newCamp('夏合宿', '2027-08-01');
    c.feePlayer = 10000;
    c.feeParent = 8000;
    c.members = [
      { id: 'p1', name: '花子', role: 'player', household: '青木家' },
      { id: 'p2', name: '美咲', role: 'player', household: '青木家' },
      { id: 'g1', name: '青木母', role: 'parent', household: '青木家' },
      { id: 'p3', name: '陽菜', role: 'player', household: '森家' },
    ];
    d.camps = [c];
    return { d, c };
  };
  it('選手と保護者で金額が違う・集金すると現金に入る・取り消せる', () => {
    const { d, c } = setup();
    const before = cashBalance(d);
    collectCampFee(d, c, 'p1', '2027-07-20');
    const g = collectCampFee(d, c, 'g1', '2027-07-20');
    expect(cashBalance(d) - before).toBe(18000);
    expect(campStats(d, c).expected).toBe(38000);
    voidT(d, g.id, 'テスト');
    expect(campStats(d, c).collected).toBe(10000);
    expect(() => collectCampFee(d, c, 'p1')).toThrow(/二重/);
  });
  it('余りは部費へ（不足なし）', () => {
    const { d, c } = setup();
    payCampCost(d, c, { date: '2027-08-02', payee: '旅館', item: '宿泊費', amount: 30000 });
    const st = campStats(d, c);
    expect(st.plannedDiff).toBe(8000);
    expect(st.shortage).toBe(0);
  });
  it('不足は3通りの割り方で追加集金', () => {
    const { d, c } = setup();
    payCampCost(d, c, { date: '2027-08-02', payee: '旅館', item: '宿泊費', amount: 41000 });
    const st = campStats(d, c);
    expect(st.shortage).toBe(3000);
    expect(planExtra(c, 3000, 'person', 10)).toMatchObject({ per: 750, total: 3000 });
    expect(planExtra(c, 3000, 'player', 10)).toMatchObject({ per: 1000, total: 3000 });
    const h = planExtra(c, 3000, 'household', 100);
    expect(h.per).toBe(1500);
    expect(h.units.map((u) => u.memberId)).toEqual(['g1', 'p3']); // 家庭の代表は保護者
    fixExtra(d, c, 3000, 'household', 100);
    collectCampExtra(d, c, 'g1', '2027-08-05');
    expect(campStats(d, c).extraCollected).toBe(1500);
    expect(campStats(d, c).shortage).toBe(0);
    expect(() => fixExtra(d, c, 3000, 'person', 10)).toThrow(/受け取った/);
  });
});

describe('遠征ごとの交通費の収支', () => {
  it('集めた交通費 − 運転手への支払い', () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.cars.length > 0 && a.usesHighway))!;
    const act = day.activities.find((a) => a.cars.length > 0)!;
    const fb0 = fareBalance(d, act);
    expect(fb0.diff).toBe(fb0.collected - fb0.paid);
    expect(fb0.expectedIn).toBeGreaterThan(0);
  });
});

import { createBills as mkBills } from '../src/lib/fees';
describe('月謝はもう一方の側で払う家庭', () => {
  it('この側では月謝袋を作らない', () => {
    const d = sampleData();
    const h = d.households[0];
    h.feeOtherSide = true;
    d.bills = d.bills.filter((b) => b.month !== '2031-01');
    mkBills(d, '2031-01');
    expect(d.bills.some((b) => b.month === '2031-01' && b.householdId === h.id)).toBe(false);
    expect(d.bills.some((b) => b.month === '2031-01' && b.householdId === d.households[1].id)).toBe(true);
  });
});

import { autoFee, cancelJoin, collectJoin, gradeFee, householdFee, joinDue } from '../src/lib/fees';
import { parseRoster as parseR } from '../src/lib/roster';
describe('学年別の月謝と入部時の受け取り', () => {
  it('学年から月謝（兄弟は合計）', () => {
    const s = sampleData().settings;
    expect(['6年', '小5', '4年生', '3', '2年', '1年', '年長', ''].map((g) => gradeFee(s, g))).toEqual([5000, 5000, 4000, 4000, 3000, 3000, 0, null]);
    const h = parseR('戸谷 花子, 5年, 戸谷母・戸谷父\n戸谷 美羽, 年長', null, { autoFee: true, newMember: true })[0];
    expect(h.feeAuto).toBe(true);
    expect(autoFee(s, h).total).toBe(5000);
    expect(householdFee(s, h)).toBe(5000);
    expect(h.children.every((c) => c.joinPending)).toBe(true);
  });
  it('入会金・保険: 男子はチェックだけ、女子は現金に入る', () => {
    const d = sampleData();
    const h = parseR('森 陽菜, 3年, 森母', null, { autoFee: true, newMember: true })[0];
    d.households.push(h);
    const c = h.children[0];
    expect(joinDue(d).map((x) => x.kinds)).toEqual([['entry', 'insurance']]);
    const n = d.txs.length;
    collectJoin({ ...d, side: 'boys' } as typeof d, h.id, c.id, 'entry', '2026-12-11');
    expect(d.txs.length).toBe(n);
    expect(c.entry?.amount).toBe(2000);
    const g = { ...d, side: 'girls' } as typeof d;
    collectJoin(g, h.id, c.id, 'insurance', '2026-12-11');
    expect(g.txs.at(-1)?.amount).toBe(800);
    expect(joinDue(d)).toEqual([]);
    cancelJoin(g, h.id, c.id, 'insurance');
    expect(c.insurance).toBeUndefined();
    expect(g.txs.at(-1)?.voided).toBeTruthy();
  });
});

import { migrate as mig } from '../src/lib/defaults';
describe('もう一方で払う家庭の在籍', () => {
  it('退部・休部になっていたら1回だけ在籍に戻す', () => {
    const d = sampleData();
    d.households[0].feeOtherSide = true;
    d.households[0].active = false;
    const m = mig(JSON.parse(JSON.stringify(d)));
    expect(m.households[0].active).toBe(true);
    m.households[0].active = false; // その後、本当に退部にした場合は戻さない
    expect(mig(JSON.parse(JSON.stringify(m))).households[0].active).toBe(false);
  });
});

import { itemizedCsv } from '../src/lib/itemized';
import { toCsv } from '../src/lib/csv';
import { newDay } from '../src/lib/day';
describe('項目別CSV', () => {
  const build = () => {
    const full = emptyData();
    const add = (side: 'boys' | 'girls', n: Parameters<typeof addTx>[1]) => {
      const t = addTx(full, n);
      t.side = side;
      return t;
    };
    add('girls', { date: '2026-10-31', counterparty: '前年度', amount: 10000, direction: 'in', category: 'opening', description: '繰越' });
    add('boys', { date: '2026-10-31', counterparty: '前年度', amount: 5000, direction: 'in', category: 'opening', description: '繰越' });
    const day = newDay('2026-11-08');
    day.side = 'girls';
    const act = newActivity('練習試合', '市民体育館');
    day.activities.push(act);
    full.days.push(day);
    const rel = { kind: 'day' as const, id: day.id, activityId: act.id };
    add('girls', { date: '2026-11-05', counterparty: '青木母', amount: 1000, direction: 'in', category: 'transport', description: '交通費', related: rel });
    add('girls', { date: '2026-11-07', counterparty: '花子', amount: 1000, direction: 'in', category: 'transport', description: '交通費', related: rel });
    add('girls', { date: '2026-11-09', counterparty: '森母', amount: 1500, direction: 'out', category: 'driver', description: '運転手交通費', related: rel });
    const e = { id: 'e1', side: 'girls' as const, date: '2026-11-10', purchaser: '中村', items: '', category: 'gift' as const, amount: 1080, funding: 'direct' as const, receiptIds: [], receiptNo: 3, review: [], createdAt: '2026-11-10T00:00:00Z' };
    full.expenses.push(e);
    add('girls', { date: '2026-11-10', counterparty: '中村', amount: 1080, direction: 'out', category: 'expense', description: '手土産', related: { kind: 'expense', id: 'e1' } });
    add('boys', { date: '2026-11-12', counterparty: '大会', amount: 3000, direction: 'out', category: 'other', description: '雑費' });
    return full;
  };
  it('遠征交通費は差額1行（最後に集金した日）、手土産は交際費', () => {
    const csv = itemizedCsv(build(), ['girls'], '2026-11-01', '2026-11-30', toCsv);
    const lines = csv.split(/\r?\n/);
    expect(lines[0]).toContain('令和8年度');
    expect(lines[0]).toContain('11月分（女子）');
    const fare = lines.find((l) => l.includes('遠征交通費'))!;
    expect(fare.startsWith(',11,7,500,')).toBe(true); // 収入 500（2000-1500）、11/7
    const gift = lines.find((l) => l.includes('手土産'))!;
    expect(gift).toMatch(/^3,11,10,,,,1080,/);
    expect(lines.find((l) => l.startsWith('合計'))).toContain('9420');
  });
  it('男女まとめは「以下男子」で続け、残高は通し', () => {
    const csv = itemizedCsv(build(), ['girls', 'boys'], '2026-11-01', '2026-11-30', toCsv);
    expect(csv).toContain('以下男子');
    expect(csv.split(/\r?\n/)[0]).toContain('15000');
    expect(csv.split(/\r?\n/).find((l) => l.startsWith('合計'))).toContain('11420');
  });
});

describe('手で記帳した出金の項目', () => {
  it('寸志・懇親会費は項目別CSVで交際費の列に入る', () => {
    const full = emptyData();
    addTx(full, { date: '2026-12-06', counterparty: '指導者', amount: 3000, direction: 'out', category: 'other', description: '', item: 'sunshi' });
    addTx(full, { date: '2026-12-07', counterparty: '店', amount: 5000, direction: 'out', category: 'other', description: '忘年会', item: 'party' });
    const lines = itemizedCsv(full, ['boys'], '2026-12-01', '2026-12-31', toCsv).split(/\r?\n/);
    expect(lines.find((l) => l.includes('寸志'))).toMatch(/^,12,6,,,,3000,/);
    expect(lines.find((l) => l.includes('忘年会'))).toMatch(/^,12,7,,,,5000,/);
  });
});

import { cashCheck } from '../src/lib/cashCheck';
describe('現金チェック', () => {
  it('当番準備金を渡し忘れた分がぴったりの候補に出る', () => {
    const full = emptyData();
    addTx(full, { date: '2026-12-01', counterparty: '前年度', amount: 10000, direction: 'in', category: 'opening', description: '繰越' });
    const day = newDay('2026-12-06');
    const act = newActivity('練習試合', '体育館');
    addDuty(act, '森', 2000);
    day.activities.push(act);
    full.days.push(day);
    const r = cashCheck(full, 8000, '2026-12-13');
    expect(r.diff).toBe(-2000);
    expect(r.hints[0].level).toBe('exact');
    expect(r.hints[0].parts![0].labels[0].text).toContain('森');
  });
  it('入金と出金を逆にした取引を見つける', () => {
    const full = emptyData();
    addTx(full, { date: '2026-12-01', counterparty: '前年度', amount: 10000, direction: 'in', category: 'opening', description: '繰越' });
    addTx(full, { date: '2026-12-05', counterparty: '店', amount: 500, direction: 'in', category: 'other', description: '備品' });
    const r = cashCheck(full, 9500, '2026-12-13');
    expect(r.hints.some((h) => h.title.includes('逆'))).toBe(true);
    expect(cashCheck(full, 10500, '2026-12-13').diff).toBe(0);
  });
});

describe('交通費の集金の取り消し', () => {
  it('取り消すと未集金に戻り、もう一度集金できる', () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.cars.some((c) => c.riders.some((r) => r.role === 'player'))))!;
    const act = day.activities.find((a) => a.cars.length)!;
    act.usesHighway = true;
    const r = act.cars.flatMap((c) => c.riders).find((x) => x.role === 'player' && !x.txId)!;
    const t = collectFare(d, day.id, act.id, r.id, day.date);
    voidTx(d, t.id, '押し間違い');
    expect(r.txId).toBeUndefined();
    expect(() => collectFare(d, day.id, act.id, r.id, day.date)).not.toThrow();
  });
});

describe('現金チェックの組み合わせ', () => {
  it('2,000円と713円の組み合わせで差額2,713円を見つける', () => {
    const full = emptyData();
    addTx(full, { date: '2026-12-01', counterparty: '前年度', amount: 20000, direction: 'in', category: 'opening', description: '繰越' });
    addTx(full, { date: '2026-12-05', counterparty: '青木', amount: 2000, direction: 'in', category: 'other', description: '部費' });
    addTx(full, { date: '2026-12-06', counterparty: '店', amount: 713, direction: 'in', category: 'other', description: '返金' });
    addTx(full, { date: '2026-12-07', counterparty: '店', amount: 500, direction: 'in', category: 'other', description: '雑収入' });
    const app = balance(full, '2026-12-13');
    const r = cashCheck(full, app - 2713, '2026-12-13');
    const h = r.hints.find((x) => x.parts && x.title.includes('713'))!;
    expect(h.title).toBe('2,000円 ＋ 713円 ＝ 2,713円');
    expect(h.parts!.map((p) => p.labels[0].text).join()).toContain('青木');
  });
  it('別の活動の同じ人の交通費は二重記録と言わない', () => {
    const full = emptyData();
    addTx(full, { date: '2026-12-09', counterparty: '森母', amount: 1000, direction: 'in', category: 'transport', description: '12/12 練習試合 交通費' });
    addTx(full, { date: '2026-12-09', counterparty: '森母', amount: 1000, direction: 'in', category: 'transport', description: '12/13 カップ 交通費' });
    const r = cashCheck(full, 0, '2026-12-13');
    expect(r.hints.some((h) => h.title.includes('2回'))).toBe(false);
  });
});

describe('準備金の精算の取り消し', () => {
  it('返金の記録を取り消すと未精算に戻り、残高も戻る', () => {
    const d = sampleData();
    const g0 = prepGroups(d).find((g) => !g.settled && g.handed > 0)!;
    const before = balance(d);
    settlePrep(d, g0.dayId, g0.person);
    const ps = d.prepSettlements.find((x) => x.dayId === g0.dayId)!;
    expect(prepGroups(d).find((g) => g.dayId === g0.dayId && g.person === g0.person)!.settled).toBe(true);
    if (ps.txId) voidTx(d, ps.txId, '押し間違い');
    d.prepSettlements = d.prepSettlements.filter((x) => x !== ps);
    expect(prepGroups(d).find((g) => g.dayId === g0.dayId && g.person === g0.person)!.settled).toBe(false);
    expect(balance(d)).toBe(before);
  });
});

import { driverFare } from '../src/lib/day';
describe('軽自動車など高速代だけ違う運転手', () => {
  it('高速代を個別に入れるとその運転手だけ金額が変わる', () => {
    const act = newActivity('遠征', '');
    act.usesHighway = true;
    act.driverPay = { confirmed: true, gasYen: 770, tollRoundTripYen: 3000, payments: [{ id: 'p1', driverName: '森母' }, { id: 'p2', driverName: '青木母', tollOverride: 2400 }] };
    expect(driverFare(act, act.driverPay.payments[0])).toBe(3770);
    expect(driverFare(act, act.driverPay.payments[1])).toBe(3170);
    act.usesHighway = false;
    expect(driverFare(act, act.driverPay.payments[1])).toBe(770);
  });
});

describe('項目別CSV：部費と入会金を1行にまとめる', () => {
  it('女子の月謝は「12月女子部費」、入会金は名前つきで1行', () => {
    const full = emptyData();
    const add = (n: Parameters<typeof addTx>[1]) => { const t = addTx(full, n); t.side = 'girls'; return t; };
    add({ date: '2026-11-30', counterparty: '前年度', amount: 10000, direction: 'in', category: 'opening', description: '繰越' });
    add({ date: '2026-12-01', counterparty: '森母', amount: 5000, direction: 'in', category: 'fee', description: '12月分 月謝（森家）' });
    add({ date: '2026-12-02', counterparty: '青木母', amount: 8000, direction: 'in', category: 'fee', description: '12月分 月謝（青木家）' });
    add({ date: '2026-12-02', counterparty: '会計', amount: 18000, direction: 'in', category: 'feeTransfer', description: '12月分 男子の月謝を預かり' });
    add({ date: '2026-12-02', counterparty: '森母', amount: 2000, direction: 'in', category: 'join', description: '入会金（森 花子）' });
    add({ date: '2026-12-02', counterparty: '青木母', amount: 2000, direction: 'in', category: 'join', description: '入会金（青木 美咲）' });
    const lines = itemizedCsv(full, ['girls'], '2026-12-01', '2026-12-31', toCsv).split(/\r?\n/);
    expect(lines[1]).toContain('令和8年');
    expect(lines[3]).toContain('11月分繰越金');
    expect(lines.find((l) => l.includes('12月女子部費'))).toMatch(/^,12,2,13000,/);
    expect(lines.find((l) => l.includes('12月男子部費'))).toMatch(/^,12,2,18000,/);
    expect(lines.find((l) => l.includes('入会金（森 花子、青木 美咲）'))).toMatch(/^,12,2,4000,/);
  });
});

import { itemizedXlsx } from '../src/lib/itemizedXlsx';
describe('項目別Excel', () => {
  it('タイトルと見出しのセルを結合し、金額は数値で入る', async () => {
    const full = emptyData();
    addTx(full, { date: '2026-11-30', counterparty: '前年度', amount: 10000, direction: 'in', category: 'opening', description: '繰越' });
    addTx(full, { date: '2026-12-05', counterparty: '店', amount: 12000, direction: 'out', category: 'other', description: '備品' });
    const blob = await itemizedXlsx(full, ['boys'], '2026-12-01', '2026-12-31');
    const { default: ExcelJS } = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    const ws = wb.getWorksheet('項目別')!;
    expect(String(ws.getCell('A1').value)).toContain('令和8年度');
    expect(ws.getCell('I1').isMerged).toBe(true);
    expect(ws.getColumn(1).width).toBe(6);
    const sum = ws.getRow(ws.rowCount - 1).getCell(12).value;
    expect(sum).toBe(-12000);
  });
});

import { campStats as cStats, fixRefund as fxRefund, payCampRefund as payRefund, planRefund as plRefund, payCampCost as payCost, collectCampFee as colFee, newCamp as mkCamp, costTxs as cCosts } from '../src/lib/camp';
describe('合宿費の余りを返金', () => {
  const setup = () => {
    const d = sampleData();
    const c = mkCamp('冬合宿', '2026-12-12');
    c.feePlayer = 15000;
    for (let i = 0; i < 12; i++) c.members.push({ id: `m${i}`, name: `選手${i}`, role: 'player' });
    d.camps = [...(d.camps ?? []), c];
    for (const m of c.members) colFee(d, c, m.id, '2026-12-01');
    payCost(d, c, { date: '2026-12-13', payee: 'ホテル', item: '宿泊費', amount: 150910 });
    return { d, c };
  };
  it('余り29,090円を12人で割ると1人2,424円、端数2円は部費へ', () => {
    const { d, c } = setup();
    expect(cStats(d, c).plannedDiff).toBe(29090);
    const p = plRefund(c, 29090, 'player', 1);
    expect(p.per).toBe(2424);
    expect(p.remainder).toBe(2);
    fxRefund(d, c, 29090, 'player', 1);
    const before = balance(d);
    for (const l of c.refund!.lines) payRefund(d, c, l.memberId, '2026-12-14');
    const st = cStats(d, c);
    expect(st.refunded).toBe(29088);
    expect(st.toClub).toBe(2);
    expect(st.costs).toBe(150910); // 返金は支払いに数えない
    expect(cCosts(d, c)).toHaveLength(1);
    expect(before - balance(d)).toBe(29088);
    expect(() => payRefund(d, c, 'm0', '2026-12-14')).toThrow(); // 二重返金しない
  });
});

describe('返金する人を選ぶ', () => {
  it('チェックを外した人は返金の人数に入らない', () => {
    const d = sampleData();
    const c = mkCamp('冬合宿', '2026-12-12');
    for (let i = 0; i < 13; i++) c.members.push({ id: `m${i}`, name: `選手${i}`, role: 'player' });
    d.camps = [c];
    const p = plRefund(c, 29090, 'player', 1, ['m12']);
    expect(p.units).toHaveLength(12);
    expect(p.per).toBe(2424);
    expect(p.remainder).toBe(2);
    fxRefund(d, c, 29090, 'player', 1, ['m12']);
    expect(c.refund!.lines.map((l) => l.memberId)).not.toContain('m12');
  });
});

import { addClubCost, clubCosts, removeClubCost } from '../src/lib/camp';
import { itemizedTable } from '../src/lib/itemized';
describe('合宿の【部費から】の支払い', () => {
  it('経費として記録され、返金の計算には入らない。取り消すと出金も消える', () => {
    const d = sampleData();
    const c = mkCamp('冬合宿', '2026-12-12');
    c.feePlayer = 10000;
    c.members.push({ id: 'a', name: '選手A', role: 'player' });
    d.camps = [c];
    colFee(d, c, 'a', '2026-12-01');
    payCost(d, c, { date: '2026-12-12', payee: 'ホテル', item: '宿泊費', amount: 8000 });
    const before = balance(d);
    addClubCost(d, c, { date: '2026-12-12', purchaser: '協会', items: '大会参加費', category: 'entry', amount: 7500, receiptNo: 41 });
    expect(clubCosts(d, c)).toHaveLength(1);
    expect(clubCosts(d, c)[0].receiptNo).toBe(41);
    expect(before - balance(d)).toBe(7500);
    expect(cStats(d, c).plannedDiff).toBe(2000);
    const tbl = itemizedTable(d, ['boys'], '2026-12-01', '2026-12-31');
    expect(tbl.rows.some((r) => r.join(',').includes('7500') && String(r[0]) === '41')).toBe(true);
    removeClubCost(d, clubCosts(d, c)[0].id);
    expect(clubCosts(d, c)).toHaveLength(0);
    expect(balance(d)).toBe(before);
  });
});

import { similarExpenses, duplicateExpensePairs } from '../src/lib/dupExpense';
import { cashCheck as cCheck } from '../src/lib/cashCheck';
describe('経費の二重登録を防ぐ', () => {
  const ex = (id: string, date: string, amount: number, extra: object = {}) => ({ id, date, purchaser: '森母', items: 'お茶', category: 'drink' as const, amount, funding: 'direct' as const, receiptIds: [], review: [], createdAt: '', ...extra });
  it('金額が同じで購入日が3日以内なら似た経費として見つける', () => {
    const d = sampleData();
    d.expenses = [ex('a', '2026-12-12', 1274)];
    expect(similarExpenses(d, { date: '2026-12-14', amount: 1274 })).toHaveLength(1);
    expect(similarExpenses(d, { date: '2026-12-20', amount: 1274 })).toHaveLength(0);
    expect(similarExpenses(d, { date: '2026-12-12', amount: 1275 })).toHaveLength(0);
    expect(similarExpenses(d, { id: 'a', date: '2026-12-12', amount: 1274 })).toHaveLength(0); // 自分自身は除く
    expect(similarExpenses(d, { date: '2027-01-30', amount: 1274, receiptNo: 5 })).toHaveLength(0);
    d.expenses[0] = ex('a', '2026-12-12', 1274, { receiptNo: 5 });
    expect(similarExpenses(d, { date: '2027-01-30', amount: 1274, receiptNo: 5 })).toHaveLength(1);
  });
  it('1枚のレシートを分けた明細は似た経費にしない', () => {
    const d = sampleData();
    d.expenses = [ex('a', '2026-12-12', 500, { receiptGroup: 'g' }), ex('b', '2026-12-12', 500, { receiptGroup: 'g' })];
    expect(duplicateExpensePairs(d)).toHaveLength(0);
  });
  it('現金チェックで、二重に入れた経費を候補に出す', () => {
    const d = sampleData();
    d.expenses = [];
    const e1 = ex('a', '2026-12-12', 1274); const e2 = ex('b', '2026-12-12', 1274);
    d.expenses.push(e1, e2);
    settleSelfPaid(d, 'a', '2026-12-12'); settleSelfPaid(d, 'b', '2026-12-12');
    const r = cCheck(d, balance(d, '2026-12-31') + 1274, '2026-12-31');
    expect(r.hints.some((h) => h.title.includes('同じような経費が2件'))).toBe(true);
  });
});

import { searchHelp, normHelp, HELP } from '../src/lib/help';
describe('使い方の検索', () => {
  it('ひらがな・漢字・カタカナで探せる', () => {
    expect(searchHelp('てみやげ')[0].q).toContain('手土産');
    expect(searchHelp('手土産')[0].q).toContain('手土産');
    expect(searchHelp('エクセル')[0].q).toContain('Excel');
    expect(searchHelp('げんきんがあわない').length).toBeGreaterThan(0);
    expect(searchHelp('取り消し', '', '取り消し').every((h) => h.cat === '取り消し')).toBe(true);
    expect(normHelp('テミヤゲ')).toBe('てみやげ');
  });
  it('今の画面の質問を先に出す', () => {
    expect(searchHelp('', '#/ledger')[0].ctx).toContain('/ledger');
    expect(HELP.every((h) => h.a.length > 0)).toBe(true);
  });
});

import { campReport } from '../src/lib/camp';
import { campReportXlsx } from '../src/lib/campReportXlsx';
describe('合宿の収支報告書', () => {
  const setup = () => {
    const d = sampleData();
    const c = mkCamp('冬合宿', '2026-12-12');
    c.endDate = '2026-12-13';
    c.lodging = 'テストホテル';
    c.feePlayer = 15000;
    for (let i = 0; i < 12; i++) c.members.push({ id: `m${i}`, name: `森 選手${i}`, role: 'player', household: i < 6 ? '森家' : '青木家' });
    c.members[0].amount = 15950;
    d.camps = [c];
    for (const m of c.members) colFee(d, c, m.id, '2026-12-01');
    payCost(d, c, { date: '2026-12-13', payee: 'テストホテル', item: '宿泊費（部員）', amount: 61200, qty: 6 });
    payCost(d, c, { date: '2026-12-13', payee: '', item: 'その他', amount: 90710 });
    addClubCost(d, c, { date: '2026-12-12', purchaser: '協会', items: '大会参加費', category: 'entry', amount: 7500 });
    fxRefund(d, c, 29090, 'player', 1);
    return { d, c };
  };
  it('人数でまとめ、名前は確認欄の家庭名だけ', () => {
    const { d, c } = setup();
    const r = campReport(d, c);
    expect(r.dates).toBe('2026年12月12日（土）〜13日（日）');
    expect(r.income).toEqual([{ item: '部員（個別）', unit: 15950, qty: 1, amount: 15950 }, { item: '部員', unit: 15000, qty: 11, amount: 165000 }]);
    expect(r.costs[0]).toEqual({ item: '宿泊費（部員）', unit: 10200, qty: 6, amount: 61200 });
    expect(r.incomeTotal - r.costTotal).toBe(29040);
    expect(r.club).toEqual([{ item: '大会参加費', unit: 7500, qty: 1, amount: 7500 }]);
    expect(r.checkNames).toEqual(['コーチ', '森', '青木']);
    expect(r.notes[0]).toContain('を部員毎に返金いたします');
    expect(JSON.stringify(r)).not.toContain('選手0');
  });
  it('Excel を作れる', async () => {
    const { d, c } = setup();
    const blob = await campReportXlsx(d, c);
    expect(blob.size).toBeGreaterThan(1000);
  });
});

import { parseCarSplit as pcs } from '../src/lib/carParser';
describe('配車：車名の横の駐車場所の書き添え', () => {
  it('「学校内」「近隣P」は運転手にせず、次の行の先頭を運転手にする', () => {
    const r = pcs(`【森車】学校内\n森母、千尋さん、青木母、はると、そうた\n\n【石川車】近隣P\n石川母、ゆうと、けんた\n\n【自車】近隣P\n中村父、母、ゆい`);
    expect(r.cars.map((c) => [c.name, c.driver])).toEqual([['森車', '森母'], ['石川車', '石川母'], ['自車', '中村父']]);
    expect(r.cars[0].riders.map((x) => x.name)).toEqual(['千尋', '青木母', 'はると', 'そうた']);
    expect(r.cars[2].riders.map((x) => x.name)).toEqual(['中村母', 'ゆい']);
  });
  it('これまでの「【〇〇車】〇〇母、…」の書き方はそのまま読める', () => {
    const r = pcs('【森車】森母、はると、そうた');
    expect(r.cars[0].driver).toBe('森母');
    expect(r.cars[0].riders).toHaveLength(2);
  });
});

import { carFare, perCarMode } from '../src/lib/day';
describe('運転手への交通費を車ごとに計算', () => {
  const setup = () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.cars.length))!;
    const act = day.activities.find((a) => a.cars.length)!;
    syncDriverPayments(act);
    d.settings.driverPayPerCar = { boys: true };
    act.usesHighway = true;
    return { d, day, act };
  };
  it('未設定なら 女子=車ごと・男子=基準車両と同額', () => {
    const d = sampleData();
    expect(perCarMode({ ...d, side: 'boys' })).toBe(false);
    expect(perCarMode({ ...d, side: 'girls' })).toBe(true);
    d.settings.driverPayPerCar = { girls: false };
    expect(perCarMode({ ...d, side: 'girls' })).toBe(false);
  });
  it('車ごとにガソリン代＋高速代＋P代を支払う（基準車両の確定は不要）', () => {
    const { d, day, act } = setup();
    const [p1, p2] = act.driverPay.payments;
    expect(() => payDriver(d, day.id, act.id, p1.id)).toThrow(/距離/);
    p1.carGasYen = calcGas(40, true, 12, 169).result; // 80km ÷ 12 × 169 = 1127 → 1130
    p1.carTollYen = 1520;
    p1.parkingYen = 500;
    p2.carGasYen = 650;
    expect(p1.carGasYen).toBe(1130);
    const bal = balance(d);
    const t1 = payDriver(d, day.id, act.id, p1.id);
    expect(t1.amount).toBe(1130 + 1520 + 500);
    expect(t1.description).toMatch(/ガソリン1130円＋高速1520円＋駐車代500円/);
    expect(payDriver(d, day.id, act.id, p2.id).amount).toBe(650);
    expect(balance(d)).toBe(bal - 3150 - 650);
  });
  it('高速なしの活動では高速代0円（ガソリン代は払う）', () => {
    const { act } = setup();
    const p = act.driverPay.payments[0];
    Object.assign(p, { carGasYen: 800, carTollYen: 1500 });
    act.usesHighway = false;
    expect(carFare(act, p)).toBe(800);
  });
});

import { editPrep, unhandPrep } from '../src/lib/day';
describe('当番準備金の修正', () => {
  const setup = () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.duties.length))!;
    const act = day.activities.find((a) => a.duties.length)!;
    const du = act.duties[0];
    du.amount = 2000;
    du.cancelled = false;
    delete du.handedTxId;
    const tx = handPrep(d, day.id, act.id, du.id, '2026-12-10');
    return { d, day, act, du, tx };
  };
  it('渡したあとに金額・名前・日付を直すと出納帳も直る', () => {
    const { d, day, act, du, tx } = setup();
    const bal = balance(d);
    editPrep(d, day.id, act.id, du.id, { name: '森母', amount: 3000, date: '2026-12-11' });
    expect(du.name).toBe('森母');
    expect(tx.amount).toBe(3000);
    expect(tx.counterparty).toBe('森母');
    expect(tx.date).toBe('2026-12-11');
    expect(tx.revisions.length).toBe(1);
    expect(balance(d)).toBe(bal - 1000);
  });
  it('「渡した」を取り消すと未渡しに戻り、もう一度渡せる', () => {
    const { d, day, act, du, tx } = setup();
    const bal = balance(d);
    unhandPrep(d, day.id, act.id, du.id);
    expect(tx.voided).toBeTruthy();
    expect(du.handedTxId).toBeUndefined();
    expect(balance(d)).toBe(bal + 2000);
    expect(() => handPrep(d, day.id, act.id, du.id)).not.toThrow();
  });
});

import { itemRows } from '../src/lib/itemized';
describe('項目別Excelの合宿は【余剰金】だけ', () => {
  it('集金・支払いは書かず、残った分を1行にする', () => {
    const d = sampleData();
    const c = mkCamp('夏合宿', '2026-12-05');
    c.feePlayer = 10000;
    c.members = [{ id: 'm1', name: '森 花子', role: 'player' }, { id: 'm2', name: '青木 陽菜', role: 'player' }] as never;
    d.camps = [...(d.camps ?? []), c];
    collectCampFee(d, c, 'm1', '2026-12-01');
    collectCampFee(d, c, 'm2', '2026-12-02');
    payCampCost(d, c, { date: '2026-12-06', item: '宿泊費', payee: 'ホテル', amount: 19998 });
    const rows = itemRows(d).filter((r) => r.text.includes('夏合宿'));
    expect(rows.length).toBe(1);
    expect(rows[0].text).toBe('【余剰金】夏合宿');
    expect(rows[0].col).toBe('in');
    expect(rows[0].amount).toBe(2);
  });
});

import { addTx as addTx2 } from '../src/lib/ledger';
describe('項目別: 駐車場代・交通費は遠征費の列', () => {
  it('分類「駐車場代」「交通費」と、内容に駐車場・交通費とある「その他」', () => {
    const d = sampleData();
    addTx2(d, { date: '2026-12-10', counterparty: '森母', amount: 600, direction: 'out', category: 'other', item: 'parking', description: '' });
    addTx2(d, { date: '2026-12-10', counterparty: '会計', amount: 2200, direction: 'out', category: 'other', description: '11/28 練習試合 交通費' });
    addTx2(d, { date: '2026-12-10', counterparty: '会計', amount: 300, direction: 'out', category: 'other', description: '文房具' });
    const rows = itemRows(d).filter((r) => r.date === '2026-12-10');
    expect(rows.find((r) => r.amount === 600)?.col).toBe('expedition');
    expect(rows.find((r) => r.amount === 2200)?.col).toBe('expedition');
    expect(rows.find((r) => r.amount === 300)?.col).toBe('other');
  });
});

describe('項目別: 手で記帳した月謝はまとめない', () => {
  it('月謝袋に結び付かない月謝は1行ずつ', () => {
    const d = sampleData();
    addTx2(d, { date: '2026-12-02', counterparty: '男子会計', amount: 60000, direction: 'in', category: 'fee', description: '12月分 男子月謝' });
    addTx2(d, { date: '2026-12-02', counterparty: '女子', amount: 108000, direction: 'in', category: 'fee', description: '12月分 女子月謝' });
    const rows = itemRows(d).filter((r) => r.date === '2026-12-02' && r.text.includes('月謝'));
    expect(rows.map((r) => r.text).sort()).toEqual(['12月分 女子月謝', '12月分 男子月謝']);
  });
});

describe('同期: 大きなデータでも暗号化できる', () => {
  it('500KB のデータを暗号化して元に戻せる（iPhone の引数の上限を超えない）', async () => {
    const c = newConfig('demo', 'AIzaTest');
    const big = JSON.stringify({ s: 'あ'.repeat(170000) });
    const enc = await encryptPayload(c, big);
    expect(await decryptPayload(c, enc)).toBe(big);
  });
});

import { prepGroups as pg } from '../src/lib/expense';
describe('準備金: 当番「森」と購入者「森母」を同じ人として精算', () => {
  it('名前の後ろの 母・父・さん を無視して1つにまとめる', () => {
    const d = sampleData();
    const day = d.days.find((x) => x.activities.some((a) => a.duties.length))!;
    const act = day.activities.find((a) => a.duties.length)!;
    const du = act.duties[0];
    Object.assign(du, { name: '森', amount: 3000, cancelled: false });
    delete du.handedTxId;
    handPrep(d, day.id, act.id, du.id, day.date);
    d.expenses.push({ id: 'e1', date: day.date, purchaser: '森母', items: 'お茶', category: 'drink', amount: 625, funding: 'advance', dayId: day.id, receiptIds: [], createdAt: '2026-12-20T00:00:00Z' } as never);
    const gs = pg(d).filter((g) => g.dayId === day.id && g.person.startsWith('森'));
    expect(gs.length).toBe(1);
    expect(gs[0].handed).toBe(3000);
    expect(gs[0].spent).toBe(625);
    expect(gs[0].diff).toBe(-2375);
  });
});

import { handOverBoysFees, pendingHandovers } from '../src/lib/fees';
describe('男子: 女子の会計係に渡す', () => {
  it('未回収があると渡せず、全員そろうと渡せる。女子が預かると確認待ちが消える', () => {
    let full = sampleData();
    const b = sideView(full, 'boys');
    const mo = b.bills.find((x) => outstanding(x) > 0)!.month;
    expect(() => handOverBoysFees(b, mo)).toThrow(/未回収/);
    for (const x of b.bills.filter((y) => y.month === mo && outstanding(y) > 0)) collectFee(b, x.id, outstanding(x));
    const h = handOverBoysFees(b, mo, '2026-12-31');
    full = mergeSide(full, b, 'boys');
    expect(pendingHandovers(full, mo).length).toBe(1);
    const g = sideView(full, 'girls');
    receiveBoysFees(g, mo, h.amount);
    full = mergeSide(full, g, 'girls');
    expect(pendingHandovers(full, mo).length).toBe(0);
  });
});
