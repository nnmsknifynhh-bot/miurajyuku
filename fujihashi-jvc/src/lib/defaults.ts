import type { Activity, AppData, Settings } from './types';
import { addMonths, monthEnd, uid } from './util';
import { moveFeesOffLedger } from './fees';

export function defaultSettings(): Settings {
  return {
    teamName: '藤橋JVC',
    recorderName: '会計係',
    fiscalStartMonth: 4,
    fareHighwayPlayer: 1000,
    fareHighwayParent: 1000,
    fareDriver: 0,
    fareNoHighway: 0,
    gasKmPerL: 12, // 目安（要確認）
    gasPricePerL: 169.2, // 東京都 レギュラー 2026-11-16（資源エネルギー庁 石油製品価格調査）
    gasPriceAsOf: '2026年11月16日 東京都 レギュラー平均',
    referencePerson: '咲乃',
    coaches: '春日、咲乃',
    prepDefault: null, // 要確認
    monthlyFeeDefault: null, // 要確認
    feeDueRule: 'distributionMonthEnd', // 前月末に翌月分を締め切る（例: 11/30 締切で12月分）
    autoLockMinutes: 5,
  };
}

export function emptyData(): AppData {
  return { version: 3, settings: { ...defaultSettings(), feesOffLedger: true }, // 月謝は現金残高に入れない
    households: [], bills: [], days: [], expenses: [], prepSettlements: [], txs: [] };
}

/** 保存データの不足項目を補う（旧版のデータは空から開始） */
export function migrate(raw: unknown): AppData {
  const d = raw as Omit<Partial<AppData>, 'version'> & { version?: number };
  if (d?.version === 2) return migrate(v2to3(d as unknown as V2Data));
  if (d?.version !== 3) {
    const fresh = emptyData();
    // 旧版の現金出納帳は引き継ぐ
    if (Array.isArray((d as { txs?: unknown[] })?.txs)) fresh.txs = (d as AppData).txs.map((t) => ({ ...t, category: (['fee', 'opening', 'other'] as string[]).includes(t.category) ? t.category : 'other' }));
    // 旧版の部員名簿は、姓ごとに家庭へまとめて引き継ぐ
    const old = (d as { members?: { name: string; grade?: string; guardian?: string; monthlyFee?: number; active?: boolean }[] })?.members;
    if (Array.isArray(old)) {
      const map = new Map<string, AppData['households'][number]>();
      for (const m of old) {
        const sn = (m.name ?? '').trim().split(/\s+/)[0];
        if (!sn) continue;
        const h = map.get(sn) ?? { id: uid('h_'), name: `${sn}家`, guardian: m.guardian || `${sn}（保護者）`, children: [], monthlyFee: 0, active: m.active !== false, note: '旧版から引き継ぎ（月謝額を確認してください）' };
        h.children.push({ id: uid('c_'), name: m.name.trim(), grade: m.grade });
        h.monthlyFee = (h.monthlyFee ?? 0) + (m.monthlyFee ?? 0);
        if (m.active !== false) h.active = true;
        map.set(sn, h);
      }
      fresh.households = [...map.values()].map((h) => ({ ...h, monthlyFee: h.monthlyFee || null }));
    }
    return fresh;
  }
  const out = { ...emptyData(), ...d } as AppData;
  out.settings = { ...defaultSettings(), ...d.settings };
  moveFeesOffLedger(out);
  if (out.settings.referencePerson === '先野') out.settings.referencePerson = '咲乃'; // 旧サンプルの初期値
  // 月謝は前月末が締切（11/30 に12月分）。旧初期値「対象月の末日」で作った期限を1か月前に直す（1回だけ）
  if (!out.settings.feeDueFixed) {
    if (out.settings.feeDueRule === 'targetMonthEnd') {
      out.settings.feeDueRule = 'distributionMonthEnd';
      for (const b of out.bills) if (b.dueDate === monthEnd(b.month)) b.dueDate = monthEnd(addMonths(b.month, -1));
    }
    out.settings.feeDueFixed = true;
  }
  // 「月謝はもう一方の側で払う」にした家庭が退部・休部になっていたのを在籍に戻す（1回だけ）
  if (!out.settings.feeOtherSideFixed) {
    for (const h of out.households) if (h.feeOtherSide && !h.active) h.active = true;
    out.settings.feeOtherSideFixed = true;
  }
  return out;
}

/** サンプルを消して本番を始める: パスコード・設定は残し、名簿・記録・レシート画像を空にする */
export function startFresh(d: AppData): AppData {
  const fresh = emptyData();
  const keep = { ...d.settings };
  // サンプル用に入れた値は「要確認」に戻す
  if (keep.recorderName.includes('サンプル')) keep.recorderName = '会計係';
  keep.prepDefault = null;
  keep.monthlyFeeDefault = null;
  delete keep.closedThrough;
  fresh.settings = keep;
  return fresh;
}

// ---- 第2版（1日に当番・配車が1つ）→ 第3版（活動＝チームごと） ----
interface V2Day {
  id: string;
  date: string;
  activities: { id: string; name: string; venue: string }[];
  duties: Activity['duties'];
  usesHighway: boolean | null;
  cars: Activity['cars'];
  carSource?: string;
  driverPay: Activity['driverPay'];
  notes?: string;
  review: string[];
  history: { at: string; text: string }[];
}
type V2Data = Omit<AppData, 'version' | 'days'> & { version: 2; days: V2Day[] };

function v2to3(d: V2Data): AppData {
  const days = d.days.map((x) => {
    const acts: Activity[] = (x.activities.length ? x.activities : [{ id: uid('a_'), name: '活動', venue: '' }]).map((a) => ({
      id: a.id,
      team: '',
      name: a.name,
      venue: a.venue,
      duties: [],
      usesHighway: null,
      cars: [],
      driverPay: { confirmed: false, payments: [] },
    }));
    // 当番・配車・運転手支払いは1つ目の活動に移す（あとでチーム別に分けられる）
    Object.assign(acts[0], { duties: x.duties ?? [], usesHighway: x.usesHighway ?? null, cars: x.cars ?? [], carSource: x.carSource, driverPay: x.driverPay ?? { confirmed: false, payments: [] } });
    if (x.activities.length > 1 && (x.duties?.length || x.cars?.length)) x.review = [...(x.review ?? []), `当番・配車は「${x.activities[0].name}」にまとめて移しました。チーム別に分かれている場合は移動してください`];
    return { id: x.id, date: x.date, activities: acts, notes: x.notes, review: x.review ?? [], history: x.history ?? [] };
  });
  return { ...(d as unknown as AppData), version: 3, days };
}
