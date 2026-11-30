/** Netlify のデプロイごとの一時URL（xxxx--サイト名.netlify.app）で開いていないか確認 */
export function deployPermalink(): { main: string } | null {
  const h = location.hostname;
  const m = h.match(/^[0-9a-f]{6,}--(.+\.netlify\.app)$/i) ?? h.match(/^deploy-preview-\d+--(.+\.netlify\.app)$/i) ?? h.match(/^[\w-]+--(.+\.netlify\.app)$/i);
  return m ? { main: m[1] } : null;
}

export function UrlGuard() {
  const p = deployPermalink();
  if (!p) return null;
  const url = `https://${p.main}/`;
  return (
    <div className="alert bad" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
      <b>⚠️ いつもと違うURLで開いています</b>
      <span>
        このURL（{location.hostname}）は、アプリを更新するたびに変わる一時的なURLです。ここに入力したデータは、いつものURLには表示されません。
      </span>
      <span>
        いつものURL: <b style={{ userSelect: 'all' }}>{p.main}</b>
      </span>
      <a className="btn primary" href={url}>
        いつものURLを開く
      </a>
      <span className="muted">ホーム画面に追加するときも、いつものURLを開いてから追加してください。</span>
    </div>
  );
}

export function CurrentUrl() {
  return <span style={{ userSelect: 'all' }}>{location.host}</span>;
}
