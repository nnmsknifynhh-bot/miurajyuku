// 現金チェックがぴったり合ったときの花吹雪とひと言
import { useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';

export const CELEBRATE_WORDS = ['ぴったり！ 今月もおつかれさまでした 🎉', '1円のずれもなし！ さすがです ✨', '完璧な会計です。いつもありがとうございます'];

const COLORS = {
  boys: ['#1f5fbf', '#3a7de0', '#7fb0ff', '#ffd54a', '#ffffff'],
  girls: ['#c2306a', '#e0569a', '#ff9cc8', '#ffd54a', '#ffffff'],
};

export function Celebrate(props: { side: 'boys' | 'girls'; text: string; onDone: () => void }) {
  const { side, text, onDone } = props;
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const pieces = useMemo(
    () =>
      Array.from({ length: reduce ? 0 : 70 }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 0.8,
        dur: 2.2 + Math.random() * 1.6,
        size: 6 + Math.random() * 8,
        color: COLORS[side][i % COLORS[side].length],
        ball: i % 14 === 0,
        drift: (Math.random() - 0.5) * 120,
        spin: Math.random() * 720 - 360,
      })),
    [side, reduce],
  );
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t = setTimeout(() => done.current(), 4000);
    return () => clearTimeout(t);
  }, []);
  return createPortal(
    <div className="celebrate" onClick={onDone} role="status" aria-live="polite">
      {pieces.map((p, i) => (
        <span
          key={i}
          className={p.ball ? 'confetti ball' : 'confetti'}
          style={{
            left: `${p.left}%`,
            animationDelay: `${p.delay}s`,
            animationDuration: `${p.dur}s`,
            width: p.ball ? undefined : p.size,
            height: p.ball ? undefined : p.size * 0.5,
            background: p.ball ? undefined : p.color,
            ['--drift' as string]: `${p.drift}px`,
            ['--spin' as string]: `${p.spin}deg`,
          }}
        >
          {p.ball ? '🏐' : null}
        </span>
      ))}
      <div className="celebrate-card">
        <div style={{ fontSize: 34 }}>🎉</div>
        <div className="celebrate-text">{text}</div>
        <div className="muted" style={{ fontSize: 12 }}>手元の現金とアプリの残高がぴったり合いました</div>
      </div>
    </div>,
    document.body,
  );
}
