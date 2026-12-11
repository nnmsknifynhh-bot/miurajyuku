import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppData } from './lib/types';
import { saveVault, type Session } from './lib/vault';
import { AppError } from './lib/ledger';
import { decodeCode, decryptPayload, encodeCode, encryptPayload, fetchRemote, mergeData, newConfig, sharedJson, SyncConflict, writeRemote } from './lib/sync';
import { migrate } from './lib/defaults';
import { nowIso } from './lib/util';
import { loadSide, mergeSide, saveSide, sideView } from './lib/side';
import type { Side } from './lib/types';

export interface SyncStatus { state: 'off' | 'idle' | 'syncing' | 'error'; msg?: string; at?: string }

export interface ToastMsg { text: string; err?: boolean; undo?: () => void }

interface Ctx {
  /** 表示中の側（男子・女子）だけのデータ */
  data: AppData;
  /** 男女すべてのデータ（バックアップ・合算CSV・やり直し用） */
  full: AppData;
  side: Side;
  setSide: (s: Side) => void;
  /** データを変更して暗号化保存。失敗時はエラー表示して false */
  update: (fn: (d: AppData) => void, okMsg?: string | ((d: AppData) => ToastMsg)) => boolean;
  toast: (t: ToastMsg | string) => void;
  lock: () => void;
  session: Session;
  setSession: (s: Session) => void;
  replaceAll: (d: AppData) => void;
  sync: {
    status: SyncStatus;
    now: () => Promise<void>;
    start: (projectId: string, apiKey: string) => Promise<string>;
    join: (code: string) => Promise<void>;
    stop: () => void;
  };
}

const StoreCtx = createContext<Ctx | null>(null);

export function useStore(): Ctx {
  const c = useContext(StoreCtx);
  if (!c) throw new Error('store missing');
  return c;
}

export function errorText(e: unknown): string {
  if (e instanceof AppError || e instanceof Error) return e.message;
  return String(e);
}

export function StoreProvider(props: { initial: AppData; session: Session; onLock: () => void; children: ReactNode }) {
  const [full, setData] = useState<AppData>(props.initial);
  const [side, setSideState] = useState<Side>(loadSide);
  const sideRef = useRef(side);
  const data = useMemo(() => sideView(full, side), [full, side]);
  // 画面全体の色を男女で切り替える（男子=青、女子=ピンク）
  useEffect(() => {
    document.documentElement.dataset.side = side;
  }, [side]);
  const setSide = useCallback((s: Side) => {
    sideRef.current = s;
    saveSide(s);
    setSideState(s);
  }, []);
  const [session, setSessionState] = useState<Session>(props.session);
  const [toastMsg, setToast] = useState<ToastMsg | null>(null);
  const ref = useRef(full);
  const sessRef = useRef(session);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);

  const toast = useCallback((t: ToastMsg | string) => {
    const msg = typeof t === 'string' ? { text: t } : t;
    setToast(msg);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), msg.undo ? 6000 : 3000);
  }, []);

  const persist = useCallback(
    (d: AppData) => {
      saving.current = saving.current
        .then(() => saveVault(sessRef.current, d))
        .catch((e) => toast({ text: `保存に失敗しました: ${errorText(e)}`, err: true }));
    },
    [toast],
  );

  const update = useCallback<Ctx['update']>(
    (fn, okMsg) => {
      // 表示中の側（男子・女子）のデータだけを渡し、変更後に全データへ戻す
      const all = structuredClone(ref.current);
      const view = sideView(all, sideRef.current);
      try {
        fn(view);
      } catch (e) {
        toast({ text: errorText(e), err: true });
        return false;
      }
      const next = mergeSide(all, view, sideRef.current);
      ref.current = next;
      setData(next);
      persist(next);
      scheduleSync.current();
      if (okMsg) toast(typeof okMsg === 'function' ? okMsg(view) : okMsg);
      return true;
    },
    [persist, toast],
  );

  const replaceAll = useCallback((d: AppData) => {
    // 共有中は共有設定を引き継ぐ（復元・やり直しの内容がもう1人にも反映される）
    const next = { ...d, sync: ref.current.sync };
    ref.current = next;
    setData(next);
    persist(next);
    scheduleSync.current();
  }, [persist]);

  // ---------- 2人で共有（同期） ----------
  const [status, setStatus] = useState<SyncStatus>({ state: props.initial.sync ? 'idle' : 'off', at: props.initial.sync?.at });
  const running = useRef(false);
  const again = useRef(false);
  const syncTimer = useRef<number | undefined>(undefined);
  const scheduleSync = useRef<() => void>(() => undefined);

  const apply = useCallback(
    (d: AppData) => {
      ref.current = d;
      setData(d);
      persist(d);
    },
    [persist],
  );

  const syncNow = useCallback(async () => {
    if (!ref.current.sync) return;
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    setStatus((s) => ({ ...s, state: 'syncing' }));
    try {
      const cfg = decodeCode(ref.current.sync.code);
      for (let attempt = 0; ; attempt++) {
        if (attempt > 4) throw new Error('混み合っています。少し待って再度お試しください');
        const remote = await fetchRemote(cfg);
        let cur = ref.current;
        if (!cur.sync) return;
        if (remote && remote.ver > cur.sync.ver) {
          // もう1人の変更を取り込む
          const rjson = await decryptPayload(cfg, remote.data);
          cur = ref.current;
          const merged = migrate(mergeData(cur.sync!.base, cur, rjson));
          merged.sync = { ...cur.sync!, ver: remote.ver, base: rjson, at: nowIso() };
          apply(merged);
          cur = merged;
        } else if (!remote && cur.sync.ver > 0) {
          throw new Error('共有データが見つかりません（削除された可能性があります）');
        }
        const json = sharedJson(cur);
        if (json === cur.sync!.base && remote) break; // 送る変更なし
        const ver = (remote?.ver ?? 0) + 1;
        try {
          await writeRemote(cfg, ver, await encryptPayload(cfg, json));
        } catch (e) {
          if (e instanceof SyncConflict) continue; // 先に更新された → 取り込み直して再送
          throw e;
        }
        const latest = ref.current;
        apply({ ...latest, sync: { ...latest.sync!, ver, base: json, at: nowIso() } });
        break;
      }
      setStatus({ state: 'idle', at: nowIso() });
    } catch (e) {
      setStatus({ state: 'error', msg: errorText(e), at: ref.current.sync?.at });
    } finally {
      running.current = false;
      if (again.current) {
        again.current = false;
        void syncNow();
      }
    }
  }, [apply]);

  scheduleSync.current = () => {
    if (!ref.current.sync) return;
    window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(() => void syncNow(), 1500);
  };

  useEffect(() => {
    if (!ref.current.sync) return;
    void syncNow();
    const iv = window.setInterval(() => document.visibilityState === 'visible' && void syncNow(), 30_000);
    const vis = () => document.visibilityState === 'visible' && void syncNow();
    const online = () => void syncNow();
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('online', online);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('online', online);
    };
  }, [syncNow, status.state === 'off']);

  const syncStart = useCallback(
    async (projectId: string, apiKey: string) => {
      const cfg = newConfig(projectId, apiKey);
      const json = sharedJson(ref.current);
      await writeRemote(cfg, 1, await encryptPayload(cfg, json));
      const code = encodeCode(cfg);
      apply({ ...ref.current, sync: { code, ver: 1, base: json, at: nowIso() } });
      setStatus({ state: 'idle', at: nowIso() });
      return code;
    },
    [apply],
  );

  const syncJoin = useCallback(
    async (code: string) => {
      const cfg = decodeCode(code);
      const remote = await fetchRemote(cfg);
      if (!remote) throw new Error('共有データが見つかりません。共有コードを確認してください');
      const json = await decryptPayload(cfg, remote.data).catch(() => {
        throw new Error('共有コードが違うため開けません');
      });
      const d = migrate(JSON.parse(json));
      d.settings.recorderName = ref.current.settings.recorderName;
      d.settings.autoLockMinutes = ref.current.settings.autoLockMinutes;
      d.sync = { code: encodeCode(cfg), ver: remote.ver, base: json, at: nowIso() };
      apply(d);
      setStatus({ state: 'idle', at: nowIso() });
    },
    [apply],
  );

  const syncStop = useCallback(() => {
    const { sync: _s, ...rest } = ref.current;
    apply(rest as AppData);
    setStatus({ state: 'off' });
  }, [apply]);

  const setSession = useCallback((s: Session) => {
    sessRef.current = s;
    setSessionState(s);
    persist(ref.current);
  }, [persist]);

  const lock = useCallback(() => {
    saving.current.finally(props.onLock);
  }, [props.onLock]);

  const sync = { status, now: syncNow, start: syncStart, join: syncJoin, stop: syncStop };

  return (
    <StoreCtx.Provider value={{ data, full, side, setSide, update, toast, lock, session, setSession, replaceAll, sync }}>
      {props.children}
      {toastMsg && (
        <div className={`toast ${toastMsg.err ? 'err' : ''}`} role="status">
          <span>{toastMsg.text}</span>
          {toastMsg.undo && (
            <button
              onClick={() => {
                toastMsg.undo!();
                setToast(null);
              }}
            >
              取り消す
            </button>
          )}
        </div>
      )}
    </StoreCtx.Provider>
  );
}
