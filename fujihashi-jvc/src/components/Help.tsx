import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './ui';
import { HELP_CATS, searchHelp, type HelpCat } from '../lib/help';

/** 画面の上（男子｜女子の横）の「？」。押すと使い方を探せる（AIは使わない・無料） */
export function HelpButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="help-btn" onClick={() => setOpen(true)} aria-label="使い方">？</button>
      {open && createPortal(<HelpSheet onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function HelpSheet(props: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<HelpCat | undefined>();
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const hash = location.hash;
  const list = searchHelp(q, hash, cat);
  const shown = q || cat ? list : list.slice(0, 8);
  return (
    <Modal title="❓ 使い方" onClose={props.onClose}>
      <input type="search" value={q} placeholder="🔍 言葉で探す（例：てみやげ、取り消し）" onChange={(e) => { setQ(e.target.value); setOpenIdx(null); }} />
      <div className="help-cats">
        {HELP_CATS.map((c) => (
          <button key={c} className={`chip${cat === c ? ' on' : ''}`} onClick={() => { setCat(cat === c ? undefined : c); setOpenIdx(null); }}>{c}</button>
        ))}
      </div>
      <div className="muted" style={{ fontSize: 13 }}>
        {q || cat ? (list.length ? `${list.length}件見つかりました` : '見つかりませんでした。別の言葉やジャンルで探してください。') : 'この画面でよく使う質問'}
      </div>
      <div className="stack">
        {shown.map((h, i) => (
          <div key={h.q} className={`help-q${openIdx === i ? ' open' : ''}`}>
            <button className="help-q-title" onClick={() => setOpenIdx(openIdx === i ? null : i)}>
              <span>{h.q}</span>
              <span className="muted">{openIdx === i ? '▲' : '▼'}</span>
            </button>
            {openIdx === i && (
              <div className="help-a">
                <ol>{h.a.map((x) => <li key={x}>{x}</li>)}</ol>
                {h.go && <a className="btn small primary" href={h.go[1]} onClick={props.onClose}>{h.go[0]} ›</a>}
              </div>
            )}
          </div>
        ))}
      </div>
      {!q && !cat && <div className="muted" style={{ fontSize: 13 }}>ジャンルを押すと、ほかの質問も見られます。</div>}
    </Modal>
  );
}
