import { useState } from 'react';
import { useStore, errorText } from '../store';
import { Card, Field } from './ui';
import { archiveVault } from '../lib/vault';
import { decodeCode } from '../lib/sync';

export const FIRESTORE_RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /jvc/{teamId} {
      function valid() {
        return request.resource.data.keys().hasOnly(['ver', 'data', 'at'])
          && request.resource.data.data is string
          && request.resource.data.data.size() < 1000000;
      }
      allow get: if teamId.size() >= 32;
      allow list, delete: if false;
      allow create: if teamId.size() >= 32 && request.resource.data.ver == 1 && valid();
      allow update: if request.resource.data.ver == resource.data.ver + 1 && valid();
    }
  }
}`;

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function SyncBadge() {
  const { sync } = useStore();
  const s = sync.status;
  if (s.state === 'off') return null;
  const label = s.state === 'syncing' ? '🔄' : s.state === 'error' ? '⚠️' : '☁️';
  return (
    <a className="icon-btn" href="#/settings" title={s.state === 'error' ? `同期エラー: ${s.msg}` : '2人で共有中'} style={{ textDecoration: 'none' }} onClick={() => void sync.now()}>
      {label}
    </a>
  );
}

export function SyncCard() {
  const { data: d, sync, toast } = useStore();
  const [mode, setMode] = useState<'none' | 'start' | 'join'>('none');
  const [projectId, setProjectId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const s = sync.status;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      setMode('none');
    } catch (e) {
      toast({ text: errorText(e), err: true });
    } finally {
      setBusy(false);
    }
  };

  if (d.sync) {
    return (
      <Card title="☁️ 2人で共有（同期）">
        <div className="stack">
          <div className={`alert ${s.state === 'error' ? 'bad' : 'info'}`} style={{ display: 'block' }}>
            {s.state === 'syncing' ? '同期しています…' : s.state === 'error' ? `同期できませんでした: ${s.msg}` : '共有中です。入力すると自動でもう1人に反映されます。'}
            {s.at && <div className="muted" style={{ marginTop: 4 }}>最終同期 {new Date(s.at).toLocaleString('ja-JP')}</div>}
          </div>
          {(() => {
            let id = '';
            try {
              id = decodeCode(d.sync!.code).docId.slice(0, 8).toUpperCase();
            } catch {
              id = '不明';
            }
            const acts = d.days.reduce((n, x) => n + x.activities.length, 0);
            return (
              <div className="card" style={{ background: 'var(--bg)' }}>
                <div style={{ fontSize: 13 }}>
                  共有ID: <b style={{ fontSize: 18, letterSpacing: 2, fontFamily: 'monospace' }}>{id.slice(0, 4)}-{id.slice(4)}</b>
                </div>
                <div className="muted">
                  名簿 {d.households.length}家庭・活動 {acts}件・月謝袋 {d.bills.length}・経費 {d.expenses.length}・出納帳 {d.txs.length}件
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  2人のスマホで<b>共有IDが同じ</b>なら、同じデータを共有しています。「今すぐ同期」を押したあと、件数も同じになります。
                </div>
              </div>
            );
          })()}
          <button className="btn" disabled={s.state === 'syncing'} onClick={() => void sync.now()}>
            🔄 今すぐ同期
          </button>
          <details open={showCode} onToggle={(e) => setShowCode((e.target as HTMLDetailsElement).open)}>
            <summary className="muted">もう1人に渡す「共有コード」を表示</summary>
            <div className="stack" style={{ marginTop: 6 }}>
              <div className="pre" style={{ wordBreak: 'break-all', userSelect: 'all', fontSize: 12 }}>{d.sync.code}</div>
              <button className="btn small" onClick={async () => toast((await copy(d.sync!.code)) ? 'コピーしました' : '長押しで選択してコピーしてください')}>
                📋 コピー
              </button>
              <div className="muted">共有コードを知っている人は、会計データを見たり書き換えたりできます。もう1人の会計係にだけ、LINEの個別メッセージなどで渡してください。</div>
            </div>
          </details>
          <div className="muted">共有されるもの: 名簿・活動日・当番・配車・交通費・月謝・経費・出納帳・設定。共有されないもの: レシート写真、記録者名、自動ロック、パスコード（端末ごと）。</div>
          <button className="btn danger" onClick={() => confirm('この端末での共有をやめますか？（この端末のデータは残ります。もう1人の共有は続きます）') && (sync.stop(), toast('共有をやめました'))}>
            この端末で共有をやめる
          </button>
        </div>
      </Card>
    );
  }

  return (
    <Card title="☁️ 2人で共有（同期）">
      <div className="stack">
        <div className="muted">
          もう1人の会計係とデータを共有し、どちらのスマホで入力しても同じ内容になります。データはこのスマホで暗号化してから保存するので、共有コードを持つ人以外（保存先の Google を含む）は中身を読めません。費用は無料です。
        </div>
        {mode === 'none' && (
          <div className="fab-row">
            <button className="btn primary" onClick={() => setMode('start')}>
              共有を始める（1人目）
            </button>
            <button className="btn" onClick={() => setMode('join')}>
              共有コードで参加（2人目）
            </button>
          </div>
        )}
        {mode === 'start' && (
          <div className="stack">
            <b>1人目: 保存先（Firebase）を用意して共有を始める</b>
            <div className="alert warn" style={{ display: 'block' }}>共有を始めるのは<b>1人だけ</b>です。もう1人の会計係はこのボタンを押さず、「共有コードで参加（2人目）」を使ってください。2人とも押すと、別々の共有になってしまいます。</div>
            <ol className="muted" style={{ paddingLeft: 18, margin: 0 }}>
              <li>
                パソコンで{' '}
                <a href="https://console.firebase.google.com/" target="_blank" rel="noreferrer">
                  console.firebase.google.com
                </a>{' '}
                を開き、Google アカウントでログイン →「プロジェクトを作成」（名前は例: fujihashi-jvc、Google アナリティクスはオフ）。
              </li>
              <li>左メニュー「構築」→「Firestore Database」→「データベースを作成」→ 場所は「asia-northeast1（東京）」→「本番環境モード」。</li>
              <li>
                「ルール」タブを開き、中身をすべて消して下のルールを貼り付け →「公開」。
                <div className="pre" style={{ fontSize: 11, maxHeight: 160, overflow: 'auto', marginTop: 4 }}>{FIRESTORE_RULES}</div>
                <button className="btn small" onClick={async () => toast((await copy(FIRESTORE_RULES)) ? 'ルールをコピーしました' : '長押しで選択してコピーしてください')}>
                  📋 ルールをコピー
                </button>
              </li>
              <li>⚙（プロジェクトの設定）→「全般」→ 下の「アプリを追加」で「&lt;/&gt;（ウェブ）」→ 名前を入れて登録。表示される <b>projectId</b> と <b>apiKey</b> を下に入力。</li>
            </ol>
            <Field label="projectId（例: fujihashi-jvc-1a2b3）">
              <input type="text" value={projectId} onChange={(e) => setProjectId(e.target.value)} autoCapitalize="none" autoCorrect="off" />
            </Field>
            <Field label="apiKey（AIza で始まる文字）">
              <input type="text" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoCapitalize="none" autoCorrect="off" />
            </Field>
            <div className="fab-row">
              <button className="btn" onClick={() => setMode('none')}>
                戻る
              </button>
              <button className="btn primary" disabled={busy || !projectId.trim() || !apiKey.trim()} onClick={() => run(() => sync.start(projectId, apiKey).then(() => setShowCode(true)), '共有を始めました。共有コードをもう1人に渡してください')}>
                {busy ? '接続しています…' : 'このデータで共有を始める'}
              </button>
            </div>
          </div>
        )}
        {mode === 'join' && (
          <div className="stack">
            <b>2人目: 共有コードを貼り付けて参加</b>
            <div className="alert warn" style={{ display: 'block' }}>この端末のデータは、共有データで置き換わります（今のデータは端末内に退避されます）。</div>
            <textarea value={code} onChange={(e) => setCode(e.target.value)} placeholder="JVC1. で始まる共有コード" style={{ minHeight: 90 }} />
            <div className="fab-row">
              <button className="btn" onClick={() => setMode('none')}>
                戻る
              </button>
              <button
                className="btn primary"
                disabled={busy || !code.trim()}
                onClick={() =>
                  run(async () => {
                    await archiveVault('共有に参加する前');
                    await sync.join(code);
                  }, '共有データを読み込みました')
                }
              >
                {busy ? '読み込んでいます…' : '参加する'}
              </button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
