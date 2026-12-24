import { useState } from 'react';
import { useStore, errorText } from '../store';
import { Card, Field, NumInput, Seg, TopBar } from '../components/ui';
import { CurrentUrl } from '../components/UrlGuard';
import { useFileExport } from '../components/FileExport';
import { receiptStartKey } from '../lib/receipts';
import { SyncCard } from '../components/SyncCard';
import { migrate, startFresh } from '../lib/defaults';
import { archiveVault, listSaved, clearAll, IMG_PREFIX, kvKeys, exportImages, importImages, kvDel, kvGet, newSession, normPass, reencryptImages, seal, unsealAny, VAULT_KEY, VAULT_PREV_KEY, type Sealed } from '../lib/vault';
import { receiptsCsv, fareBalanceCsv, campsCsv, download, expensesCsv, feesCsv, ledgerCsv, ledgerCsvCombined, transportCsv } from '../lib/csv';
import { feeTable, feesToCash } from '../lib/fees';
import { Check } from '../components/ui';
import { sampleData } from '../lib/sample';
import { currentFiscal } from '../lib/ledger';
import { perCarMode } from '../lib/day';
import type { AppData, DueRule, Settings } from '../lib/types';
import { SIDE_LABEL } from '../lib/types';
import { fiscalRange, today } from '../lib/util';

export function SettingsPage() {
  const { data: d, full, update, lock, session, setSession, replaceAll, toast } = useStore();
  const s = d.settings;
  const set = (fn: (x: Settings) => void) => update((x) => fn(x.settings));
  const [pw, setPw] = useState({ cur: '', n1: '', n2: '' });
  const [busy, setBusy] = useState(false);
  const fiscal = currentFiscal(d);
  const [closeFy, setCloseFy] = useState(fiscal.fy - 1);

  // 作るのに時間がかかるので、iPhone では作り終えたら「保存・共有する」をもう一度押してもらう
  const fx = useFileExport();
  const exportBackup = () =>
    fx.exportFile(`fujihashi-jvc-backup-${today()}.json`, async () => {
      const sealed = await seal(session, { data: full, images: await exportImages(session) }); // 男女すべて
      return new Blob([JSON.stringify({ format: 'jvc-kaikei-backup', bv: 2, ...sealed })], { type: 'application/json' });
    });
  const importBackup = async (file: File) => {
    try {
      const sealed = JSON.parse(await file.text()) as Sealed & { format?: string; bv?: number };
      if (sealed.format !== 'jvc-kaikei-backup') throw new Error('バックアップファイルではありません');
      const pass = prompt('バックアップを作成したときのパスコード');
      if (!pass) return;
      const { data } = await unsealAny<unknown>(sealed, pass).catch(() => {
        throw new Error('パスコードが違います');
      });
      const payload = sealed.bv === 2 ? (data as { data: AppData; images: Record<string, { type: string; data: string }> }) : { data: data as AppData, images: {} };
      const next = migrate(payload.data);
      if (!confirm(`現在のデータを置き換えます（会計ページ${next.days.length}・取引${next.txs.length}件・家庭${next.households.length}）。よろしいですか？`)) return;
      setBusy(true);
      await importImages(session, payload.images); // 今のパスコードで暗号化し直す
      replaceAll(next);
      toast('復元しました');
    } catch (e) {
      toast({ text: errorText(e), err: true });
    } finally {
      setBusy(false);
    }
  };
  const changePass = async () => {
    if (normPass(pw.n1).length < 6) return toast({ text: '新しいパスコードは6文字以上にしてください', err: true });
    if (normPass(pw.n1) !== normPass(pw.n2)) return toast({ text: '確認用が一致しません', err: true });
    try {
      const sealed = await kvGet<Sealed>(VAULT_KEY);
      if (sealed) await unsealAny(sealed, pw.cur);
    } catch {
      return toast({ text: '現在のパスコードが違います', err: true });
    }
    setBusy(true);
    const next = await newSession(normPass(pw.n1));
    await reencryptImages(session, next);
    setSession(next);
    await kvDel(VAULT_PREV_KEY);
    setPw({ cur: '', n1: '', n2: '' });
    setBusy(false);
    toast('パスコードを変更しました');
  };
  const closeYear = () => {
    const r = fiscalRange(closeFy, s.fiscalStartMonth);
    if (!confirm(`${closeFy}年度（${r.from}〜${r.to}）を締めます。締めた期間の取引は修正・取り消しできなくなります。先に出納帳CSVとバックアップを保存します。`)) return;
    download(`出納帳_${closeFy}年度.csv`, ledgerCsv(d, r.from, r.to));
    exportBackup();
    set((x) => void (x.closedThrough = r.to > (x.closedThrough ?? '') ? r.to : x.closedThrough));
  };
  const wipe = async () => {
    if (!confirm('この端末の全データ（レシート画像を含む）を消去します。元に戻せません。バックアップは保存しましたか？')) return;
    if (prompt('消去する場合は「消去」と入力してください') !== '消去') return;
    await clearAll();
    location.hash = '';
    location.reload();
  };
  const unsure = (v: number | null) => (v === null ? 'needs' : '');

  return (
    <>
      <TopBar title="設定" back="/" right={<button className="btn small" onClick={lock}>🔒 ロック</button>} />
      <main>
        <Card title="基本">
          <div className="stack">
            <Field label="チーム名">
              <input type="text" value={s.teamName} onChange={(e) => set((x) => void (x.teamName = e.target.value))} />
            </Field>
            <div className="grid2">
              <Field label="男子の会計係">
                <input type="text" value={s.accountants?.boys ?? ''} onChange={(e) => set((x) => void (x.accountants = { ...x.accountants, boys: e.target.value }))} />
              </Field>
              <Field label="女子の会計係">
                <input type="text" value={s.accountants?.girls ?? ''} onChange={(e) => set((x) => void (x.accountants = { ...x.accountants, girls: e.target.value }))} />
              </Field>
            </div>
            <div className="muted" style={{ fontSize: 13 }}>集金のお知らせ文の「〇〇まで」と、出納帳の「記録者」に使います（男子の画面で入力した記録は男子の会計係、女子の画面は女子の会計係の名前で残ります。全員に共有されます）。</div>
            <Field label="年度の開始月">
              <NumInput value={s.fiscalStartMonth} onChange={(n) => n >= 1 && n <= 12 && set((x) => void (x.fiscalStartMonth = n))} />
            </Field>
          </div>
        </Card>

        <Card title="遠征交通費">
          <div className="stack">
            <div className="row">
              <Field label="高速あり: 選手（円）">
                <NumInput value={s.fareHighwayPlayer} onChange={(n) => set((x) => void (x.fareHighwayPlayer = n))} />
              </Field>
              <Field label="高速あり: 帯同保護者（円）">
                <NumInput value={s.fareHighwayParent} onChange={(n) => set((x) => void (x.fareHighwayParent = n))} />
              </Field>
            </div>
            <div className="row">
              <Field label="運転手（円）">
                <NumInput value={s.fareDriver} onChange={(n) => set((x) => void (x.fareDriver = n))} />
              </Field>
              <Field label="高速なし: 全員（円）">
                <NumInput value={s.fareNoHighway} onChange={(n) => set((x) => void (x.fareNoHighway = n))} />
              </Field>
            </div>
            <h3>ガソリン代の目安計算（距離 ÷ 燃費 × 単価）</h3>
            <div className="row">
              <Field label="燃費（km/L・目安）">
                <NumInput value={s.gasKmPerL} step={0.1} onChange={(n) => n > 0 && set((x) => void (x.gasKmPerL = n))} />
              </Field>
              <Field label="ガソリン単価（円/L）">
                <NumInput value={s.gasPricePerL} step={0.1} onChange={(n) => n > 0 && set((x) => void (x.gasPricePerL = n, (x.gasPriceAsOf = `${today()} 手入力`)))} />
              </Field>
            </div>
            <div className="muted">
              単価の基準: {s.gasPriceAsOf}。最新の東京都の平均価格は資源エネルギー庁「石油製品価格調査」（毎週水曜公表）で確認できます:{' '}
              <a href="https://www.enecho.meti.go.jp/statistics/petroleum_and_lpgas/pl007/" target="_blank" rel="noreferrer">
                enecho.meti.go.jp
              </a>
              。燃費12km/Lは仮の目安です（ミニバンの実燃費はおおむね10〜12km/L、ハイブリッドは17〜20km/L程度）。チームで決めた値に変更してください。計算済みの遠征の金額は、設定を変えても変わりません。
            </div>
            <Field label={`運転手への交通費の決め方（${SIDE_LABEL[d.side ?? 'boys']}）`}>
              <Seg
                value={perCarMode(d) ? 'car' : 'ref'}
                onChange={(v) => set((x) => void (x.driverPayPerCar = { ...x.driverPayPerCar, [d.side ?? 'boys']: v === 'car' }))}
                options={[['ref', '基準車両と同額'], ['car', '車ごとに計算']]}
              />
            </Field>
            <div className="muted" style={{ fontSize: 12 }}>「車ごとに計算」は、運転手ごとに走った距離からガソリン代を計算し、高速代も車ごとに入れます。男子・女子で別々に選べます。</div>
            <Field label="基準車両に乗る指導者の名前（1人。例: 咲乃）">
              <input type="text" value={s.referencePerson} onChange={(e) => set((x) => void (x.referencePerson = e.target.value))} />
            </Field>
            <Field label="指導者の名前（「、」区切り。配車表に載っていても交通費は0円）">
              <input type="text" value={s.coaches ?? ''} placeholder="例: 春日、咲乃" onChange={(e) => set((x) => void (x.coaches = e.target.value))} />
            </Field>
          </div>
        </Card>

        <SyncCard />

        <Card title="当番準備金・月謝（未確認の値は空欄＝要確認）">
          <div className="stack">
            <Field label="当番準備金の初期値（円）">
              <div className={unsure(s.prepDefault)} style={{ borderRadius: 10 }}>
                <NumInput value={s.prepDefault ?? undefined} placeholder="要確認（毎回入力）" onChange={(n) => set((x) => void (x.prepDefault = n))} />
              </div>
            </Field>
            <div className="muted" style={{ fontSize: 13 }}>学年別の月謝（家庭の月謝は、子どもごとの合計で自動計算）</div>
            <div className="grid2">
              {([['g56', '5・6年'], ['g34', '3・4年'], ['g12', '1・2年'], ['k', '年長']] as const).map(([k, l]) => (
                <Field key={k} label={`${l}（円）`}>
                  <NumInput value={feeTable(s)[k]} onChange={(n) => set((x) => void (x.feeByGrade = { ...feeTable(x), [k]: Math.max(0, Math.round(n)) }))} />
                </Field>
              ))}
            </div>
            <div className="grid2">
              <Field label="入会金（円・1人）">
                <NumInput value={s.entryFee ?? 2000} onChange={(n) => set((x) => void (x.entryFee = Math.max(0, Math.round(n))))} />
              </Field>
              <Field label="スポーツ保険（円・1人）">
                <NumInput value={s.insuranceFee ?? 800} onChange={(n) => set((x) => void (x.insuranceFee = Math.max(0, Math.round(n))))} />
              </Field>
            </div>
            <div>
              <Check
                checked={feesToCash(d)}
                onChange={(b) => set((x) => void (x.feesToCash = { ...x.feesToCash, [d.side ?? 'boys']: b }))}
                label={`${SIDE_LABEL[d.side ?? 'boys']}の月謝を受け取るたびに現金残高に入れる（入れない場合は集金チェックだけ。女子は全員そろったら月謝の画面で1か月分をまとめて出納帳に入れます）`}
              />
              <div className="muted" style={{ marginBottom: 4 }}>月謝の回収期限（要確認）</div>
              <Seg<DueRule>
                value={s.feeDueRule}
                onChange={(v) => set((x) => void (x.feeDueRule = v))}
                options={[
                  ['targetMonthEnd', '対象月の末日'],
                  ['distributionMonthEnd', '配布した月の末日'],
                ]}
              />
              <div className="muted" style={{ marginTop: 4 }}>例: 12月分 → 「配布した月の末日」なら11/30（前月末締切）、「対象月の末日」なら12/31。作成済みの月謝袋は個別に変更できます。</div>
            </div>
          </div>
        </Card>

        <Card title={`🧾 レシート番号（${SIDE_LABEL[d.side ?? 'boys']}）`}>
          <div className="stack">
            <Field label={`${fiscal.fy}年度の最初の番号（引き継いだノートの続きから始めるとき）`}>
              <NumInput
                value={s.receiptStart?.[receiptStartKey(d, fiscal.fy)] ?? 1}
                onChange={(n) => n >= 1 && set((x) => void (x.receiptStart = { ...x.receiptStart, [receiptStartKey(d, fiscal.fy)]: Math.round(n) }))}
              />
            </Field>
            <div className="muted">経費やP代を入力すると、この番号から順に「No.〇」が自動で付きます（年度ごと）。レシートに同じ番号を書いてノートに貼ると、帳簿と照らし合わせられます。一覧は「経費 → レシート番号順」で見られます。</div>
          </div>
        </Card>

        <Card title="CSV出力">
          <div className="csv-grid">
            <button className="btn" onClick={() => download(`出納帳_${SIDE_LABEL[d.side ?? 'boys']}_${today()}.csv`, ledgerCsv(d, '0000-01-01', '9999-12-31'))}>出納帳（{SIDE_LABEL[d.side ?? 'boys']}）</button>
            <button className="btn" onClick={() => download(`出納帳_男女合算_${today()}.csv`, ledgerCsvCombined(full, '0000-01-01', '9999-12-31'))}>出納帳（男女合算）</button>
            <button className="btn" onClick={() => download(`月謝_${today()}.csv`, feesCsv(d))}>月謝</button>
            <button className="btn" onClick={() => download(`交通費_${today()}.csv`, transportCsv(d))}>交通費</button>
            <button className="btn" onClick={() => download(`経費_${today()}.csv`, expensesCsv(d))}>経費</button>
            <button className="btn" onClick={() => download(`レシート番号_${today()}.csv`, receiptsCsv(d))}>レシート番号</button>
            <button className="btn" onClick={() => download(`交通費収支_${today()}.csv`, fareBalanceCsv(d))}>交通費の収支</button>
            <button className="btn" onClick={() => download(`合宿_${today()}.csv`, campsCsv(d))}>合宿</button>
          </div>
        </Card>

        <Card title="セキュリティ">
          <div className="stack">
            <Field label="自動ロック（分・0で無効）">
              <NumInput value={s.autoLockMinutes} onChange={(n) => n >= 0 && set((x) => void (x.autoLockMinutes = n))} />
            </Field>
            <h3>パスコード変更</h3>
            <input type="password" placeholder="現在のパスコード" value={pw.cur} onChange={(e) => setPw({ ...pw, cur: e.target.value })} autoComplete="current-password" />
            <input type="password" placeholder="新しいパスコード（6文字以上）" value={pw.n1} onChange={(e) => setPw({ ...pw, n1: e.target.value })} autoComplete="new-password" />
            <input type="password" placeholder="新しいパスコード（確認）" value={pw.n2} onChange={(e) => setPw({ ...pw, n2: e.target.value })} autoComplete="new-password" />
            <button className="btn" onClick={changePass} disabled={busy || !pw.cur || !pw.n1}>
              パスコードを変更
            </button>
          </div>
        </Card>

        <Card title="バックアップ・引き継ぎ">
          <div className="stack">
            <button className="btn primary" disabled={busy || fx.busy} onClick={exportBackup}>
              {fx.busy ? 'バックアップを作っています…' : '⬇ 暗号化バックアップを保存'}
            </button>
            {fx.modal}
            <label className="btn">
              ⬆ バックアップから復元
              <input type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && importBackup(e.target.files[0])} />
            </label>
            <div className="muted">データはこの端末のブラウザ内に保存されています。機種変更・ブラウザのデータ削除に備えて、月に1回程度バックアップを保存してください。次の会計係にはファイルとパスコードを別々の方法で渡します。</div>
          </div>
        </Card>

        <FindOld />

        <Card title="年度締め">
          <div className="stack">
            <div className="muted">締め済み: {s.closedThrough ?? 'なし'}（現在 {fiscal.fy}年度）。締めると出納帳CSVとバックアップを保存し、その年度の取引を修正・取り消しできなくします。</div>
            <div className="row">
              <Field label="締める年度">
                <NumInput value={closeFy} onChange={setCloseFy} />
              </Field>
              <button className="btn" onClick={closeYear} style={{ alignSelf: 'flex-end' }}>
                年度を締める
              </button>
            </div>
          </div>
        </Card>

        <Card title="データ">
          <div className="stack">
            <button
              className="btn primary"
              onClick={async () => {
                if (!confirm('名簿・会計ページ・経費・月謝・出納帳・レシート画像をすべて消して、本番用に空の状態から始めます。パスコードと設定（チーム名・会計係名・交通費の金額など）は残ります。よろしいですか？')) return;
                if (prompt('実行する場合は「本番開始」と入力してください') !== '本番開始') return;
                await archiveVault('サンプルを消す前');
                for (const k of await kvKeys(IMG_PREFIX)) await kvDel(k);
                replaceAll(startFresh(full));
                toast('サンプルを消しました。月謝 → 名簿 から部員を登録してください');
                location.hash = '#/households';
              }}
            >
              🧹 サンプルを消して本番を始める（パスコード・設定は残す）
            </button>
            <button className="btn" onClick={() => confirm('現在のデータをサンプルデータに置き換えます。よろしいですか？') && (replaceAll(sampleData()), toast('サンプルデータを読み込みました'))}>
              サンプルデータに置き換える
            </button>
            <button className="btn danger" onClick={wipe}>
              この端末の全データを消去
            </button>
            <div className="muted">アプリの版: {__APP_VERSION__}・URL: <CurrentUrl /></div>
          </div>
        </Card>
      </main>
    </>
  );
}

interface Hit { key: string; label: string; at?: string; data: AppData; summary: string }

/** 端末内の自動保存・退避データから以前の状態に戻す */
function FindOld() {
  const { data: cur, replaceAll, toast } = useStore();
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [locked, setLocked] = useState(0);
  const summary = (x: AppData) =>
    `活動日${x.days.length}・家庭${x.households.length}・月謝袋${x.bills.length}・取引${x.txs.length}件`;
  const search = async () => {
    setBusy(true);
    const out: Hit[] = [];
    let ng = 0;
    for (const f of await listSaved()) {
      try {
        const { data } = await unsealAny<unknown>(f.sealed, pass);
        const m = migrate(data);
        out.push({ key: f.key, label: f.label, at: f.at, data: m, summary: summary(m) });
      } catch {
        ng++;
      }
    }
    setHits(out);
    setLocked(ng);
    setBusy(false);
  };
  return (
    <Card title="🔎 以前のデータを探す">
      <div className="stack">
        <div className="muted">
          この端末には、毎日の自動保存（14日分）と、初期設定のやり直しの前に退避したデータが残っています。入力したはずのデータが見当たらない場合は、そのときのパスコードを入れて探してください。今のデータ: {summary(cur)}
        </div>
        <div className="row">
          <input type="password" value={pass} placeholder="そのときのパスコード" onChange={(e) => setPass(e.target.value)} style={{ flex: 1, minWidth: 140 }} autoComplete="off" />
          <button className="btn" disabled={!pass || busy} onClick={search}>
            {busy ? '探しています…' : '探す'}
          </button>
        </div>
        {hits && (
          <>
            {hits.length === 0 && <div className="alert warn">このパスコードで開けるデータは見つかりませんでした。</div>}
            {locked > 0 && <div className="muted">ほかに、別のパスコードで保存されたデータが {locked} 件あります。</div>}
            <ul className="list">
              {hits.map((h) => (
                <li key={h.key}>
                  <div className="main">
                    <div className="title">{h.label}</div>
                    <div className="meta">
                      {h.at ? `保存 ${new Date(h.at).toLocaleString('ja-JP')}・` : ''}
                      {h.summary}
                    </div>
                  </div>
                  <button
                    className="btn small"
                    onClick={async () => {
                      if (!confirm(`「${h.label}」（${h.summary}）に戻します。今のデータは端末内に退避するので、あとからこの画面で戻せます。よろしいですか？`)) return;
                      await archiveVault('以前のデータに戻す前');
                      replaceAll(h.data);
                      toast('以前のデータに戻しました');
                    }}
                  >
                    これに戻す
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}
