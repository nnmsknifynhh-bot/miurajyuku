import { HelpButton } from './Help';
import { useEffect, useState, type ReactNode } from 'react';
import { today, yen } from '../lib/util';
import { useStore } from '../store';
import { SIDE_LABEL, type Side } from '../lib/types';

export function useHash(): string {
  const get = () => window.location.hash.replace(/^#/, '') || '/';
  const [h, setH] = useState(get);
  useEffect(() => {
    const f = () => {
      setH(get());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return h;
}

export const go = (path: string) => {
  window.location.hash = path;
};

export function TopBar(props: { title: string; back?: string; right?: ReactNode }) {
  return (
    <header className={`topbar side-${useStore().side}`}>
      {props.back !== undefined && (
        <a className="icon-btn" href={`#${props.back}`} aria-label="戻る" style={{ textDecoration: 'none' }}>
          ‹
        </a>
      )}
      <h1>{props.title}</h1>
      <SideSwitch />
      <HelpButton />
      {props.right}
    </header>
  );
}

/** 男子・女子の切り替え（どちらのデータを見て入力するか） */
export function SideSwitch() {
  const { side, setSide, toast } = useStore();
  return (
    <div className="side-switch" role="tablist" aria-label="男子・女子の切り替え">
      {(['boys', 'girls'] as Side[]).map((s) => (
        <button
          key={s}
          role="tab"
          aria-selected={side === s}
          className={`${s} ${side === s ? 'on' : ''}`}
          onClick={() => {
            if (side === s) return;
            setSide(s);
            toast(`${SIDE_LABEL[s]}のデータに切り替えました`);
          }}
        >
          {SIDE_LABEL[s]}
        </button>
      ))}
    </div>
  );
}

export function Card(props: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${props.className ?? ''}`}>
      {props.title && (
        <h2>
          {props.title}
          <span className="spacer" />
          {props.right}
        </h2>
      )}
      {props.children}
    </section>
  );
}

export function Modal(props: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  return (
    <div className="modal-bg" onClick={props.onClose}>
      <div className="modal" role="dialog" aria-label={props.title} onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 style={{ flex: 1 }}>{props.title}</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

export function Amt(props: { v: number; dir?: 'in' | 'out' }) {
  return <span className={`amt ${props.dir ?? ''}`}>{props.dir === 'out' ? '−' : props.dir === 'in' ? '+' : ''}{yen(props.v)}</span>;
}

export function Field(props: { label: string; children: ReactNode; style?: React.CSSProperties }) {
  return (
    <label className="field" style={props.style}>
      {props.label}
      {props.children}
    </label>
  );
}

/** 数字の入力。onClear を渡すと、欄を空にしたときに「未入力」に戻せる */
export function NumInput(props: { value: number | undefined; onChange: (n: number) => void; onClear?: () => void; placeholder?: string; step?: number; disabled?: boolean }) {
  const [s, setS] = useState(props.value === undefined ? '' : String(props.value));
  useEffect(() => {
    setS((cur) => (Number(cur) === props.value ? cur : props.value === undefined ? '' : String(props.value)));
  }, [props.value]);
  return (
    <input
      type="number"
      inputMode="decimal"
      step={props.step ?? 1}
      value={s}
      placeholder={props.placeholder}
      disabled={props.disabled}
      onChange={(e) => {
        setS(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value === '') props.onClear?.();
        else if (Number.isFinite(n)) props.onChange(n);
      }}
    />
  );
}

export function Seg<T extends string>(props: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="tablist">
      {props.options.map(([v, l]) => (
        <button key={v} className={props.value === v ? 'on' : ''} onClick={() => props.onChange(v)} role="tab" aria-selected={props.value === v}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function Check(props: { checked: boolean; onChange: (b: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

/** 確認ダイアログ（理由入力つきも可） */
export function askReason(message: string, def = ''): string | null {
  const r = window.prompt(message, def);
  if (r === null) return null;
  return r.trim();
}

/** 記録する日付（集金日・支払日など）。初期値は今日 */
export function useRecordDate(): [string, (s: string) => void, ReactNode] {
  const [d, setD] = useState(today());
  const node = (
    <label className="datebar">
      <span>記録する日付</span>
      <input type="date" value={d} onChange={(e) => e.target.value && setD(e.target.value)} />
      {d !== today() && <span className="chip warn">今日以外</span>}
    </label>
  );
  return [d, setD, node];
}

export function Review(props: { items: string[]; onClear?: (i: number) => void }) {
  if (!props.items.length) return null;
  return (
    <div className="stack">
      {props.items.map((m, i) => (
        <div key={i} className="alert warn">
          <span>⚠️ <b>要確認</b> {m}</span>
          {props.onClear && (
            <button className="btn small" style={{ marginLeft: 'auto' }} onClick={() => props.onClear!(i)}>
              確認済み
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** 「要確認」を含む値は黄色で表示 */
export const needs = (v: string | number | null | undefined) => v === null || v === undefined || v === '' || String(v).includes('要確認');
