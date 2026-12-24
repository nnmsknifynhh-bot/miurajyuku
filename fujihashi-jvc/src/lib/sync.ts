// 2人の会計係で同じデータを使うための同期。
// データはこの端末で暗号化してから Firebase（Firestore）に置く。共有コードを持つ人だけが開ける。
import type { AppData, Settings, Tx } from './types';
import { unlinkTx } from './ledger';
import { nowIso } from './util';

// ---------- 共有コード ----------

export interface SyncConfig { projectId: string; apiKey: string; docId: string; key: string }

// 大きなデータを一度に String.fromCharCode(...b) に渡すと、iPhone では「Maximum call stack size exceeded」になるため少しずつ変換する
const b64u = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x2000) s += String.fromCharCode(...b.subarray(i, i + 0x2000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

export function encodeCode(c: SyncConfig): string {
  return 'JVC1.' + b64u(new TextEncoder().encode(JSON.stringify(c)));
}

export function decodeCode(code: string): SyncConfig {
  const m = code.trim().match(/JVC1\.([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('共有コードの形式が正しくありません（JVC1. で始まる文字をすべて貼り付けてください）');
  const c = JSON.parse(new TextDecoder().decode(unb64u(m[1]))) as SyncConfig;
  if (!c.projectId || !c.apiKey || !c.docId || !c.key) throw new Error('共有コードが壊れています');
  return c;
}

export function newConfig(projectId: string, apiKey: string): SyncConfig {
  const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  return { projectId: projectId.trim(), apiKey: apiKey.trim(), docId: hex(20), key: b64u(crypto.getRandomValues(new Uint8Array(32))) };
}

// ---------- 暗号化 ----------

async function aesKey(c: SyncConfig) {
  return crypto.subtle.importKey('raw', unb64u(c.key) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptPayload(c: SyncConfig, json: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(c), new TextEncoder().encode(json)));
  return `${b64u(iv)}.${b64u(ct)}`;
}

export async function decryptPayload(c: SyncConfig, s: string): Promise<string> {
  const [iv, ct] = s.split('.');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) as BufferSource }, await aesKey(c), unb64u(ct) as BufferSource);
  return new TextDecoder().decode(pt);
}

// ---------- Firestore（REST） ----------

export class SyncConflict extends Error {}

const docUrl = (c: SyncConfig) => `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(c.projectId)}/databases/(default)/documents/jvc/${c.docId}`;

type Op = 'get' | 'create' | 'update';

/** Firebase の返事から、原因が分かる日本語のエラーにする */
async function fsError(res: Response, op: Op): Promise<Error> {
  const j = await res.json().catch(() => ({}));
  const e = (j as { error?: { message?: string; status?: string; details?: { reason?: string }[] } }).error;
  const m = e?.message ?? '';
  const detail = `（${res.status} ${e?.status ?? ''}）`;
  if (/API key not valid|API_KEY_INVALID/i.test(m + JSON.stringify(e?.details ?? ''))) return new Error(`apiKey が正しくありません。Firebase の「プロジェクトの設定」に表示される apiKey（AIza…）をもう一度コピーしてください${detail}`);
  if (/has not been used|is disabled|SERVICE_DISABLED|API_KEY_SERVICE_BLOCKED/i.test(m + JSON.stringify(e?.details ?? ''))) return new Error(`この apiKey では Firestore を使えません。Firebase で「Firestore Database」を作成したか確認してください${detail}`);
  if (res.status === 404 && /database/i.test(m) && /not exist|not found/i.test(m)) return new Error(`Firestore のデータベースが見つかりません。projectId が正しいか、「Firestore Database」を作成したか確認してください${detail}`);
  if (res.status === 404 && /project/i.test(m)) return new Error(`projectId が見つかりません。Firebase の projectId を確認してください${detail}`);
  if (/Permission denied on the service/i.test(m)) return new Error(`projectId が見つかりません。Firebase の「プロジェクトの設定」に表示される projectId（例: fujihashi-jvc）を確認してください${detail}`);
  if (res.status === 403 || e?.status === 'PERMISSION_DENIED') {
    // 更新のときだけは「ほかの端末が先に更新した」可能性（ルール上の版番号チェック）
    if (op === 'update') return new SyncConflict('ほかの端末が先に更新しました');
    return new Error(`Firestore の「ルール」が公開されていないか、内容が違います。ルールのタブにアプリのルールを貼り付けて「公開」を押してください${detail}`);
  }
  return new Error(`同期サーバーのエラー ${detail} ${m}`);
}

/** 通信そのものの失敗（圏外・ブロック）を分かりやすく */
async function call(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new Error('同期サーバーに接続できませんでした。電波の状態と、新しいバージョンのアプリ（github.io のURL）で開いているかを確認してください');
  }
}

export interface Remote { ver: number; data: string; at: string }

export async function fetchRemote(c: SyncConfig): Promise<Remote | null> {
  const res = await call(`${docUrl(c)}?key=${encodeURIComponent(c.apiKey)}`);
  if (res.status === 404) {
    // 「文書が無い」は null、「データベースが無い」はエラー
    // 「文書が無い」は null（まだ共有されていない）。データベースやプロジェクトが無い場合はエラー
    const j = (await res.clone().json().catch(() => ({}))) as { error?: { message?: string } };
    const m = j.error?.message ?? '';
    if (/^Document /i.test(m) || /documents\/jvc\//.test(m)) return null;
    throw await fsError(res, 'get');
  }
  if (!res.ok) throw await fsError(res, 'get');
  const j = (await res.json()) as { fields: { ver: { integerValue: string }; data: { stringValue: string }; at: { stringValue: string } } };
  return { ver: Number(j.fields.ver.integerValue), data: j.fields.data.stringValue, at: j.fields.at.stringValue };
}

/** ver を1つ進めて書き込む。ほかの端末が先に進めていたら SyncConflict */
export async function writeRemote(c: SyncConfig, ver: number, data: string): Promise<void> {
  const body = JSON.stringify({ fields: { ver: { integerValue: String(ver) }, data: { stringValue: data }, at: { stringValue: nowIso() } } });
  const url =
    ver === 1
      ? `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(c.projectId)}/databases/(default)/documents/jvc?documentId=${c.docId}&key=${encodeURIComponent(c.apiKey)}`
      : `${docUrl(c)}?key=${encodeURIComponent(c.apiKey)}&currentDocument.exists=true&updateMask.fieldPaths=ver&updateMask.fieldPaths=data&updateMask.fieldPaths=at`;
  const res = await call(url, { method: ver === 1 ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
  if (res.status === 409) throw new SyncConflict('すでに作成されています');
  if (!res.ok) throw await fsError(res, ver === 1 ? 'create' : 'update');
}

// ---------- 共有する内容 ----------

/** この端末だけの設定（共有しない） */
const LOCAL_SETTINGS: (keyof Settings)[] = ['recorderName', 'autoLockMinutes'];

export function sharedPart(d: AppData): Omit<AppData, 'sync'> {
  const { sync: _s, ...rest } = d;
  const settings = { ...rest.settings };
  for (const k of LOCAL_SETTINGS) delete (settings as Partial<Settings>)[k];
  return { ...rest, settings: settings as Settings };
}

export const sharedJson = (d: AppData) => JSON.stringify(sharedPart(d));

// ---------- 3者比較での結合 ----------

type WithId = { id: string };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function mergeList<T extends WithId>(base: T[], local: T[], remote: T[], pick: (l: T, r: T) => T): T[] {
  const B = new Map(base.map((x) => [x.id, x]));
  const L = new Map(local.map((x) => [x.id, x]));
  const R = new Map(remote.map((x) => [x.id, x]));
  const out: T[] = [];
  const order = [...remote.map((x) => x.id), ...local.map((x) => x.id).filter((id) => !R.has(id))];
  for (const id of order) {
    const b = B.get(id);
    const l = L.get(id);
    const r = R.get(id);
    if (l && r) out.push(same(l, r) || same(l, b) ? r : same(r, b) ? l : pick(l, r));
    else if (l) {
      if (!b || !same(l, b)) out.push(l); // こちらで追加・変更（向こうで削除されても、変更していれば残す）
    } else if (r) {
      if (!b || !same(r, b)) out.push(r);
    }
  }
  return out;
}

/** お金の記録: 取消・修正が多い方を優先 */
function pickTx(l: Tx, r: Tx): Tx {
  if (!!l.voided !== !!r.voided) return l.voided ? l : r;
  return l.revisions.length >= r.revisions.length ? l : r;
}

function mergeSettings(base: Settings, local: Settings, remote: Settings): Settings {
  const out = { ...remote } as Record<string, unknown>;
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const lv = (local as unknown as Record<string, unknown>)[k];
    const bv = (base as unknown as Record<string, unknown>)?.[k];
    if (!same(lv, bv)) out[k] = lv; // こちらで変えた項目はこちらを使う
  }
  return out as unknown as Settings;
}

/**
 * base（最後に同期した内容）・local（この端末）・remote（共有先）を結合。
 * 同じ項目を両方で変えたときはこの端末の内容を使い、お金の記録（出納帳）はどちらの分も残す。
 */
export function mergeData(baseJson: string, local: AppData, remoteJson: string): AppData {
  const base = (baseJson ? JSON.parse(baseJson) : { households: [], bills: [], days: [], expenses: [], prepSettlements: [], txs: [], settings: {} }) as AppData;
  const remote = JSON.parse(remoteJson) as AppData;
  const l = sharedPart(local);
  const keep = <T,>(x: T) => x;
  const merged: AppData = {
    ...remote,
    version: 3,
    settings: { ...mergeSettings(base.settings, l.settings, remote.settings), ...Object.fromEntries(LOCAL_SETTINGS.map((k) => [k, local.settings[k]])) } as Settings,
    households: mergeList(base.households ?? [], l.households, remote.households ?? [], (a) => keep(a)),
    bills: mergeList(base.bills ?? [], l.bills, remote.bills ?? [], (a, b) => ({ ...a, collections: mergeList([], a.collections, b.collections, (x) => x) })),
    days: mergeList(base.days ?? [], l.days, remote.days ?? [], (a) => keep(a)),
    expenses: mergeList(base.expenses ?? [], l.expenses, remote.expenses ?? [], (a) => keep(a)),
    prepSettlements: mergeList(base.prepSettlements ?? [], l.prepSettlements, remote.prepSettlements ?? [], (a) => keep(a)),
    txs: mergeList(base.txs ?? [], l.txs, remote.txs ?? [], pickTx),
    feeTransfers: mergeList(base.feeTransfers ?? [], l.feeTransfers ?? [], remote.feeTransfers ?? [], (a) => a),
    feeHandovers: mergeList(base.feeHandovers ?? [], l.feeHandovers ?? [], remote.feeHandovers ?? [], (a) => a),
    camps: mergeList(base.camps ?? [], l.camps ?? [], remote.camps ?? [], (a) => keep(a)),
    sync: local.sync,
  };
  repairLinks(merged);
  return merged;
}

/**
 * 出納帳（取引）を正として、集金済み・支払済みの印を付け直す。
 * 両方の端末で同じ集金をしていた場合は、あとの記録を「同期で重複」として取り消す（二重計上防止）。
 */
export function repairLinks(d: AppData) {
  const first = new Map<string, Tx>();
  const replaced = new Map<string, string>();
  for (const t of [...d.txs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (t.voided || !t.sourceKey) continue;
    const f = first.get(t.sourceKey);
    if (!f) first.set(t.sourceKey, t);
    else {
      t.voided = { at: nowIso(), by: '同期', reason: '2台で同じ記録をしたため取消（同期で重複）' };
      replaced.set(t.id, f.id);
    }
  }
  // 取消された取引の印を外す（重複分は残した方へ付け替える）
  for (const t of d.txs) if (t.voided && !replaced.has(t.id)) unlinkTx(d, t.id);
  const fix = (id?: string) => (id && replaced.has(id) ? replaced.get(id) : id);
  for (const b of d.bills) b.collections = b.collections.filter((c, _i, arr) => !c.txId || !replaced.has(c.txId) || !arr.some((x) => x.txId === replaced.get(c.txId!)));
  for (const b of d.bills) for (const c of b.collections) {
    if (c.txId) c.txId = fix(c.txId);
    if (c.depositTxId) c.depositTxId = fix(c.depositTxId);
  }
  for (const day of d.days)
    for (const a of day.activities) {
      for (const car of a.cars) for (const r of car.riders) r.txId = fix(r.txId);
      for (const p of a.driverPay.payments) {
        p.txId = fix(p.txId);
        p.parkingTxId = fix(p.parkingTxId);
      }
      for (const du of a.duties) du.handedTxId = fix(du.handedTxId);
    }
  for (const e of d.expenses) e.settleTxId = fix(e.settleTxId);
  for (const h of d.households)
    for (const c of h.children)
      for (const k of ['entry', 'insurance'] as const) {
        const r = c[k];
        if (r?.txId) r.txId = fix(r.txId);
      }
  // 有効な取引があるのに印が無いものを付け直す
  for (const t of d.txs) {
    if (t.voided || !t.related) continue;
    const rel = t.related;
    if (rel.kind === 'fee') {
      const b = d.bills.find((x) => x.id === rel.id);
      if (b && !b.collections.some((c) => c.txId === t.id)) b.collections.push({ id: `col_${t.id}`, date: t.date, amount: t.amount, txId: t.id });
    } else if (rel.kind === 'join' && rel.subId) {
      const [cid, kind] = rel.subId.split(':') as [string, 'entry' | 'insurance'];
      const c = d.households.find((x) => x.id === rel.id)?.children.find((x) => x.id === cid);
      if (c && (kind === 'entry' || kind === 'insurance') && !c[kind]) c[kind] = { date: t.date, amount: t.amount, txId: t.id };
    } else if (rel.kind === 'expense') {
      const e = d.expenses.find((x) => x.id === rel.id);
      if (e && !e.settleTxId && t.category === 'expense') e.settleTxId = t.id;
    } else if (rel.kind === 'day' && rel.subId) {
      const day = d.days.find((x) => x.id === rel.id);
      for (const a of day?.activities ?? []) {
        for (const car of a.cars) for (const r of car.riders) if (r.id === rel.subId && !r.txId) r.txId = t.id;
        for (const p of a.driverPay.payments) {
          if (p.id === rel.subId && !p.txId) p.txId = t.id;
          if (`${p.id}:parking` === rel.subId && !p.parkingTxId) p.parkingTxId = t.id;
        }
        for (const du of a.duties) if (du.id === rel.subId && !du.handedTxId) du.handedTxId = t.id;
      }
    }
  }
}
