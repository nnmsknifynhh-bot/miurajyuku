import { useFileExport } from '../components/FileExport';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Celebrate, CELEBRATE_WORDS } from '../components/Celebrate';
import { useStore } from '../store';
import { Amt, Card, Field, Modal, NumInput, Seg, TopBar } from '../components/ui';
import { addTx, balance, CATEGORY_LABEL, currentFiscal, editTx, summarizeByCategory, summarizeByMonth, voidTx } from '../lib/ledger';
import { receiptNosForTx } from '../lib/receipts';
import { CATEGORY } from '../lib/expense';
import { download, ledgerCsv, ledgerCsvCombined } from '../lib/csv';
import { itemizedXlsx } from '../lib/itemizedXlsx';
import { itemizedTable, type RowKind } from '../lib/itemized';
import type { Side } from '../lib/types';
import { loadHand, saveHand } from '../lib/hand';
import { cashCheck, DENOMS, type Hint } from '../lib/cashCheck';
import { SIDE_LABEL } from '../lib/types';
import type { ExpenseCategory, Tx, TxCategory } from '../lib/types';
import { addMonths, fiscalRange, fmtDate, fmtMonth, monthOf, today, yen } from '../lib/util';

type Range = 'month' | 'fy' | 'all';

export function Ledger() {
  const { data: d, full } = useStore();
  const fx = useFileExport();
  const [preview, setPreview] = useState<Side[] | null>(null);
  const [view, setView] = useState<'list' | 'sum' | 'check'>('list');
  const [range, setRange] = useState<Range>('month');
  const [month, setMonth] = useState(monthOf(today()));
  const fiscal = currentFiscal(d);
  const [fy, setFy] = useState(fiscal.fy);
  const [sel, setSel] = useState<Tx | null>(null);
  const [adding, setAdding] = useState(false);
  const [showVoid, setShowVoid] = useState(false);

  const { from, to, label } = useMemo(() => {
    if (range === 'month') {
      const [y, m] = month.split('-').map(Number);
      return { from: `${month}-01`, to: `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`, label: `${y}年${m}月` };
    }
    if (range === 'fy') return { ...fiscalRange(fy, d.settings.fiscalStartMonth), label: `${fy}年度` };
    return { from: '0000-01-01', to: '9999-12-31', label: '全期間' };
  }, [range, month, fy, d.settings.fiscalStartMonth]);

  const txs = d.txs
    .filter((t) => t.date >= from && t.date <= to && (showVoid || !t.voided))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  const active = txs.filter((t) => !t.voided);
  // 科目「繰越」の取引は入金に入れず、前期繰越にまとめる（CSVと同じ）
  const carry = active.filter((t) => t.category === 'opening').reduce((a, t) => a + (t.direction === 'in' ? t.amount : -t.amount), 0);
  const flows = active.filter((t) => t.category !== 'opening');
  const inSum = flows.filter((t) => t.direction === 'in').reduce((a, t) => a + t.amount, 0);
  const outSum = flows.filter((t) => t.direction === 'out').reduce((a, t) => a + t.amount, 0);
  const opening = (range === 'all' ? 0 : balance(d, prevDay(from))) + carry;
  const hand = loadHand(d.side ?? 'boys');
  const nowBal = balance(d, today());

  return (
    <>
      <TopBar title="現金出納帳" right={<button className="btn small primary" onClick={() => setAdding(true)}>＋記帳</button>} />
      <main>
        <section className="card hero">
          <div className="label">現在の現金残高</div>
          <div className="big">{yen(balance(d))}</div>
        </section>
        <Seg value={range} onChange={setRange} options={[['month', '月別'], ['fy', '年度別'], ['all', '全期間']]} />
        {range === 'month' && (
          <div className="row">
            <button className="btn small" onClick={() => setMonth(addMonths(month, -1))}>
              ‹
            </button>
            <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} style={{ flex: 1 }} />
            <button className="btn small" onClick={() => setMonth(addMonths(month, 1))}>
              ›
            </button>
          </div>
        )}
        {range === 'fy' && (
          <div className="row">
            <button className="btn small" onClick={() => setFy(fy - 1)}>
              ‹
            </button>
            <div style={{ flex: 1, textAlign: 'center', fontWeight: 700 }}>
              {fy}年度（{d.settings.fiscalStartMonth}月〜）
            </div>
            <button className="btn small" onClick={() => setFy(fy + 1)}>
              ›
            </button>
          </div>
        )}
        <Card title={`${label}の集計`}>
          <table className="tbl">
            <tbody>
              {range !== 'all' && (
                <tr>
                  <td>前期繰越</td>
                  <td>{yen(opening)}</td>
                </tr>
              )}
              <tr>
                <td>入金</td>
                <td className="amt in">{yen(inSum)}</td>
              </tr>
              <tr>
                <td>出金</td>
                <td className="amt out">{yen(outSum)}</td>
              </tr>
              <tr>
                <th>{range === 'all' ? '残高' : '期末残高'}</th>
                <th>{yen(opening + inSum - outSum)}</th>
              </tr>
              {hand && (
                <tr>
                  <td>
                    手元の現金
                    <div className="muted" style={{ fontSize: 11 }}>{new Date(hand.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} に入力</div>
                  </td>
                  <td>
                    <b>{yen(hand.amount)}</b>
                    <div style={{ fontSize: 12, color: hand.amount === nowBal ? 'var(--ok)' : 'var(--bad)' }}>
                      {hand.amount === nowBal ? '✓ 今の残高と一致' : `今の残高より ${yen(Math.abs(hand.amount - nowBal))} ${hand.amount > nowBal ? '多い' : '少ない'}`}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn small" onClick={() => download(`出納帳_${SIDE_LABEL[d.side ?? 'boys']}_${label}.csv`, ledgerCsv(d, from, to))}>
              ⬇ CSV（{SIDE_LABEL[d.side ?? 'boys']}）
            </button>
            <button className="btn small" onClick={() => download(`出納帳_男女合算_${label}.csv`, ledgerCsvCombined(full, from, to))}>
              ⬇ 男女合算CSV
            </button>
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn small" disabled={fx.busy} onClick={() => fx.exportFile(`項目別_${SIDE_LABEL[d.side ?? 'boys']}_${label}.xlsx`, () => itemizedXlsx(full, [d.side ?? 'boys'], from, to, cashCounts()))}>
              ⬇ 項目別Excel（{SIDE_LABEL[d.side ?? 'boys']}）
            </button>
            <button className="btn small" disabled={fx.busy} onClick={() => fx.exportFile(`項目別_男女まとめ_${label}.xlsx`, () => itemizedXlsx(full, ['girls', 'boys'], from, to, cashCounts()))}>
              ⬇ 項目別Excel（男女まとめ）
            </button>
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn small" onClick={() => setPreview([d.side ?? 'boys'])}>👀 項目別を画面で見る（{SIDE_LABEL[d.side ?? 'boys']}）</button>
            <button className="btn small" onClick={() => setPreview(['girls', 'boys'])}>👀 画面で見る（男女まとめ）</button>
          </div>
          {preview && <ItemizedPreview sides={preview} from={from} to={to} onClose={() => setPreview(null)} />}
          {fx.busy && <div className="muted" style={{ fontSize: 13 }}>Excel を作っています…</div>}
          {fx.modal}
        </Card>
        <Seg value={view} onChange={setView} options={[['list', '明細'], ['sum', '内訳'], ['check', '現金チェック']]} />
        {view === 'check' ? (
          <CashCheckView />
        ) : view === 'list' ? (
          <Card>
            <label className="check" style={{ fontSize: 13 }}>
              <input type="checkbox" checked={showVoid} onChange={(e) => setShowVoid(e.target.checked)} /> 取り消した取引も表示
            </label>
            {txs.length === 0 ? (
              <div className="empty">取引はありません</div>
            ) : (
              <ul className="list">
                {txs.map((t) => (
                  <li key={t.id} onClick={() => setSel(t)} style={{ cursor: 'pointer' }}>
                    <div className="main">
                      <div className={`title ${t.voided ? 'void' : ''}`}>{t.description || CATEGORY_LABEL[t.category]}</div>
                      <div className="meta">
                        {receiptNosForTx(d, t).length > 0 && <span className="chip info">{receiptNosForTx(d, t).map((n) => `No.${n}`).join('・')}</span>} {fmtDate(t.date)}・{t.counterparty}・{CATEGORY_LABEL[t.category]}
                        {t.revisions.length > 0 && <span className="chip warn">修正{t.revisions.length}</span>}
                        {t.voided && <span className="chip bad">取消</span>}
                      </div>
                    </div>
                    <span className={t.voided ? 'void' : ''}>
                      <Amt v={t.amount} dir={t.direction} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : (
          <>
            <Card title="科目別">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>科目</th>
                    <th>入金</th>
                    <th>出金</th>
                  </tr>
                </thead>
                <tbody>
                  {summarizeByCategory(d, from, to).map((r) => (
                    <tr key={r.category}>
                      <td>{CATEGORY_LABEL[r.category]}</td>
                      <td>{r.in ? yen(r.in) : ''}</td>
                      <td>{r.out ? yen(r.out) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            {range !== 'month' && (
              <Card title="月別">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>月</th>
                      <th>入金</th>
                      <th>出金</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summarizeByMonth(d, range === 'all' ? (d.txs.map((t) => t.date).sort()[0] ?? today()) : from, range === 'all' ? today() : to).map((r) => (
                      <tr key={r.month}>
                        <td>
                          {r.month.slice(0, 4)}年{fmtMonth(r.month)}
                        </td>
                        <td>{yen(r.in)}</td>
                        <td>{yen(r.out)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
          </>
        )}
      </main>
      {sel && <TxModal tx={d.txs.find((t) => t.id === sel.id)!} onClose={() => setSel(null)} />}
      {adding && <AddTxModal onClose={() => setAdding(false)} />}
    </>
  );
}

function prevDay(ymd: string) {
  const dt = new Date(ymd + 'T00:00:00');
  dt.setDate(dt.getDate() - 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

const CATS: TxCategory[] = ['yarikuri', 'other', 'expense', 'fee', 'transport', 'driver', 'prep', 'prepSettle', 'opening'];

function AddTxModal(props: { onClose: () => void }) {
  const { update } = useStore();
  const [f, setF] = useState({ date: today(), direction: 'out' as 'in' | 'out', category: 'other' as TxCategory, item: 'other' as ExpenseCategory, counterparty: '', amount: 0, description: '' });
  const showItem = f.direction === 'out' && (f.category === 'other' || f.category === 'expense');
  return (
    <Modal title="入出金を記帳" onClose={props.onClose}>
      <Seg value={f.direction} onChange={(v) => setF({ ...f, direction: v })} options={[['in', '入金'], ['out', '出金']]} />
      <div className="row">
        <Field label="日付">
          <input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </Field>
        <Field label="科目">
          <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as TxCategory })}>
            {CATS.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {showItem && <ItemSelect value={f.item} onChange={(v) => setF({ ...f, item: v })} />}
      <Field label="相手">
        <input type="text" value={f.counterparty} onChange={(e) => setF({ ...f, counterparty: e.target.value })} placeholder="例: 〇〇スポーツ" />
      </Field>
      <Field label="金額（円）">
        <NumInput value={f.amount || undefined} onChange={(n) => setF({ ...f, amount: n })} />
      </Field>
      <Field label="内容">
        <input type="text" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="例: ボール購入" />
      </Field>
      <p className="muted">月謝・交通費・準備金・経費の入出金は各画面から記録すると自動で記帳され、二重計上を防げます。</p>
      <button
        className="btn primary block"
        disabled={!f.counterparty.trim() || !(f.amount > 0)}
        onClick={() => update((x) => void addTx(x, { ...f, item: showItem ? f.item : undefined }), '記帳しました') && props.onClose()}
      >
        記帳
      </button>
    </Modal>
  );
}

function TxModal(props: { tx: Tx; onClose: () => void }) {
  const { update } = useStore();
  const t = props.tx;
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ date: t.date, counterparty: t.counterparty, amount: t.amount, description: t.description, category: t.category, item: t.item });
  const showItem = !t.related && t.direction === 'out' && (f.category === 'other' || f.category === 'expense');
  const [reason, setReason] = useState('');
  return (
    <Modal title="取引の詳細" onClose={props.onClose}>
      {!edit ? (
        <Card>
          <table className="tbl">
            <tbody>
              <tr><td>日付</td><td>{t.date}</td></tr>
              <tr><td>区分</td><td>{t.direction === 'in' ? '入金' : '出金'}・{CATEGORY_LABEL[t.category]}{t.item ? `（${CATEGORY[t.item]}）` : ''}</td></tr>
              <tr><td>相手</td><td>{t.counterparty}</td></tr>
              <tr><td>金額</td><td><Amt v={t.amount} dir={t.direction} /></td></tr>
              <tr><td>内容</td><td>{t.description}</td></tr>
              <tr><td>記録者</td><td>{t.recorder}</td></tr>
              <tr><td>記録日時</td><td>{new Date(t.createdAt).toLocaleString('ja-JP')}</td></tr>
              {t.voided && <tr><td>取消</td><td>{new Date(t.voided.at).toLocaleString('ja-JP')} {t.voided.by}「{t.voided.reason}」</td></tr>}
            </tbody>
          </table>
        </Card>
      ) : (
        <div className="stack">
          <Field label="日付"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="相手"><input type="text" value={f.counterparty} onChange={(e) => setF({ ...f, counterparty: e.target.value })} /></Field>
          <Field label="金額"><NumInput value={f.amount} onChange={(n) => setF({ ...f, amount: n })} /></Field>
          <Field label="内容"><input type="text" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          {!t.related && (
            <Field label="科目（前年度からの繰越金は「繰越」）">
              <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as TxCategory })}>
                {CATS.filter((c) => c === 'yarikuri' || c === 'other' || c === 'opening' || c === f.category).map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {showItem && <ItemSelect value={f.item ?? 'other'} onChange={(v) => setF({ ...f, item: v })} />}
          <Field label="修正理由（必須）"><input type="text" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <button className="btn primary" disabled={!reason.trim()} onClick={() => update((x) => editTx(x, t.id, f, reason), '修正しました（履歴に残ります）') && setEdit(false)}>
            修正を保存
          </button>
        </div>
      )}
      {t.revisions.length > 0 && (
        <Card title="修正履歴">
          {t.revisions.map((r, i) => (
            <div key={i} className="muted" style={{ borderTop: i ? '1px solid var(--line)' : undefined, padding: '4px 0' }}>
              {new Date(r.at).toLocaleString('ja-JP')} {r.by}「{r.reason}」<br />
              修正前: {r.before.date} {r.before.counterparty} {yen(r.before.amount)} {r.before.description}
            </div>
          ))}
        </Card>
      )}
      {!t.voided && !edit && (
        <div className="fab-row">
          <button className="btn" onClick={() => setEdit(true)}>
            修正
          </button>
          <button
            className="btn danger"
            onClick={() => {
              const r = prompt('取り消し理由を入力してください（履歴に残ります）');
              if (r?.trim() && update((x) => voidTx(x, t.id, r), '取り消しました。関連する入金・支払い状態も未処理に戻りました')) props.onClose();
            }}
          >
            取り消し
          </button>
        </div>
      )}
    </Modal>
  );
}

/** 出金の項目（飲み物・弁当・備品・大会参加費・手土産・寸志・懇親会費・その他） */
function ItemSelect(props: { value: ExpenseCategory; onChange: (v: ExpenseCategory) => void }) {
  return (
    <Field label="項目">
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as ExpenseCategory)}>
        {(Object.keys(CATEGORY) as ExpenseCategory[]).map((k) => (
          <option key={k} value={k}>
            {CATEGORY[k]}
          </option>
        ))}
      </select>
    </Field>
  );
}

const LEVEL: Record<Hint['level'], { icon: string; cls: string }> = {
  exact: { icon: '🎯', cls: 'alert warn' },
  likely: { icon: '🔍', cls: 'alert warn' },
  maybe: { icon: '🤔', cls: 'alert info' },
  tip: { icon: '💡', cls: 'alert info' },
};

/** 手元の現金とアプリの残高を比べ、合わない原因の候補を出す */
function CashCheckView() {
  const { data: d } = useStore();
  const side = d.side ?? 'boys';
  const saved = loadHand(side);
  const [actual, setActualRaw] = useState<number | undefined>(saved && !saved.counts ? saved.amount : undefined);
  const [counting, setCounting] = useState(!!saved?.counts);
  const [cnt, setCntRaw] = useState<Record<number, number>>(saved?.counts ?? {});
  // 入力してぴったり合ったときだけ花吹雪（開いただけ・最初から一致では出さない）
  const touched = useRef(false);
  const [party, setParty] = useState<string | null>(null);
  const lastParty = useRef<number | null>(null);
  const setActual = (n: number | undefined) => {
    touched.current = true;
    setActualRaw(n);
    saveHand(side, n === undefined ? null : { amount: n, at: new Date().toISOString() });
  };
  const setCnt = (c: Record<number, number>) => {
    touched.current = true;
    setCntRaw(c);
    saveHand(side, { amount: DENOMS.reduce((a, k) => a + k * (c[k] ?? 0), 0), counts: c, at: new Date().toISOString() });
  };
  const counted = DENOMS.reduce((a, k) => a + k * (cnt[k] ?? 0), 0);
  const [known, setKnown] = useState<number | undefined>(undefined);
  const value = counting ? counted : actual;
  const raw = value === undefined ? null : cashCheck(d, value);
  // 原因が分かっている分を差し引いて、残りの差額で原因をさがす
  const k = raw && known && known > 0 && known <= Math.abs(raw.diff) ? known : 0;
  const r = raw && k ? cashCheck(d, value! - Math.sign(raw.diff) * k) : raw;
  const exact = !!raw && raw.diff === 0 && (value ?? 0) > 0;
  useEffect(() => {
    if (!exact) {
      lastParty.current = null;
      return;
    }
    if (!touched.current || lastParty.current === value) return;
    lastParty.current = value ?? null;
    setParty(CELEBRATE_WORDS[Math.floor(Math.random() * CELEBRATE_WORDS.length)]);
  }, [exact, value]);
  return (
    <>
      {party && <Celebrate side={side} text={party} onDone={() => setParty(null)} />}
      <Card title="手元の現金を入れる">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="手元の現金（円）">
            {counting ? <div style={{ fontSize: 22, fontWeight: 700 }}>{yen(counted)}</div> : <NumInput value={actual} placeholder="例: 46132" onChange={setActual} onClear={() => setActual(undefined)} />}
          </Field>
          <button className="btn small" onClick={() => { if (counting) setCnt({}); else setActual(undefined); setCounting(!counting); }}>
            {counting ? '金額で入れる' : '🪙 お札・小銭を数えて入れる'}
          </button>
        </div>
        {counting && (
          <div className="grid2" style={{ marginTop: 8 }}>
            {DENOMS.map((k) => (
              <label key={k} className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
                <span style={{ width: 56, textAlign: 'right', whiteSpace: 'nowrap' }}>{k === 10000 ? '1万' : k.toLocaleString()}円</span>
                <span style={{ width: 70 }}>
                  <NumInput value={cnt[k]} placeholder="0" onChange={(n) => setCnt({ ...cnt, [k]: Math.max(0, Math.round(n)) })} onClear={() => setCnt({ ...cnt, [k]: 0 })} />
                </span>
                <span className="muted">枚</span>
              </label>
            ))}
          </div>
        )}
      </Card>
      {r && (
        <>
          <Card>
            <table className="sum-table">
              <tbody>
                <tr><td>アプリの残高（今日まで）</td><td className="amt">{yen(r.app)}</td></tr>
                <tr><td>手元の現金</td><td className="amt">{yen(value!)}</td></tr>
                {k > 0 && raw && (
                  <>
                    <tr><td>差額</td><td className="amt">{yen(Math.abs(raw.diff))} {raw.diff > 0 ? '多い' : '足りない'}</td></tr>
                    <tr><td>原因が分かっている分</td><td className="amt">− {yen(k)}</td></tr>
                  </>
                )}
                <tr>
                  <th>{k > 0 ? '残りの差額' : '差額'}</th>
                  <th className="amt">{r.diff === 0 ? '0円' : `${yen(Math.abs(r.diff))} ${r.diff > 0 ? '多い' : '足りない'}`}</th>
                </tr>
              </tbody>
            </table>
            {raw && raw.diff !== 0 && (
              <Field label="原因が分かっている金額（まだアプリを直していない分）">
                <NumInput value={known} placeholder="例: 6000" onChange={setKnown} onClear={() => setKnown(undefined)} />
              </Field>
            )}
            {known !== undefined && known > 0 && raw && known > Math.abs(raw.diff) && <div className="alert warn" style={{ marginTop: 8 }}>分かっている金額が差額より大きいです。差額以下の金額を入れてください。</div>}
            {r.diff === 0 ? (
              <div className="alert ok" style={{ marginTop: 8 }}>✅ {k > 0 ? '分かっている分を除くと、ぴったり合っています。' : 'ぴったり合っています。'}</div>
            ) : (
              <p className="muted" style={{ marginTop: 8 }}>
                {r.diff > 0 ? '手元の現金がアプリより多いです。受け取ったお金の記録し忘れや、出金の二重記録が考えられます。' : '手元の現金がアプリより少ないです。渡したお金の記録し忘れや、まだ受け取っていない入金の記録が考えられます。'}
              </p>
            )}
          </Card>
          {r.diff !== 0 && (
            <>
              <Card title={`考えられる原因（${yen(Math.abs(r.diff))}になる組み合わせ・上ほど可能性が高い）`}>
                <div className="stack">
                  {[...r.hints].sort((a, b) => ['exact', 'likely', 'maybe', 'tip'].indexOf(a.level) - ['exact', 'likely', 'maybe', 'tip'].indexOf(b.level)).map((h, i) => (
                    <div key={i} className={LEVEL[h.level].cls} style={{ flexDirection: 'column', gap: 2 }}>
                      <b>{LEVEL[h.level].icon} {h.title}</b>
                      {h.detail && <div style={{ fontSize: 13, marginTop: 2 }}>{h.detail}</div>}
                      {h.parts?.map((pt, j) => (
                        <div key={j} style={{ fontSize: 13, marginTop: 6, paddingLeft: 8, borderLeft: '3px solid currentColor' }}>
                          <b>{yen(pt.amount)}</b>：{pt.why}
                          {pt.labels.map((l, n) => (
                            <div key={n}>
                              ・<a href={l.link}>{l.text}</a>
                            </div>
                          ))}
                          {pt.more > 0 && <div>・ほか {pt.more}件（同じ金額）</div>}
                        </div>
                      ))}
                      {h.link && <a href={h.link} style={{ fontSize: 13 }}>開く ›</a>}
                    </div>
                  ))}
                </div>
              </Card>
              {r.groups.length > 0 && (
                <Card title={r.diff > 0 ? 'まだ「受取」になっていないもの' : 'まだ「支払った・渡した」になっていないもの'}>
                  <p className="muted">実際はもう{r.diff > 0 ? '受け取っている' : '渡している'}ものがないか、上から確かめてください。</p>
                  {r.groups.map((g) => (
                    <details key={g.group} style={{ marginTop: 6 }}>
                      <summary>
                        <b>{g.group}</b>（{g.items.length}件・{yen(g.total)}）
                      </summary>
                      <ul className="list">
                        {g.items.map((c, i) => (
                          <li key={i}>
                            <a href={c.link} className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                              <span>{c.label}</span>
                              <b style={{ whiteSpace: 'nowrap' }}>{yen(c.amount)}</b>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                </Card>
              )}
              <p className="muted">原因が分かったら、それぞれの画面で記録を直してください。どうしても分からないときは、出納帳の「＋記帳」で科目「その他」・内容「現金過不足」として記録すると残高を合わせられます（理由は記録に残ります）。</p>
            </>
          )}
        </>
      )}
    </>
  );
}


/** 現金チェックで保存した手元の現金（項目別CSVの金種表に使う） */
function cashCounts() {
  return (['girls', 'boys'] as const).flatMap((side) => {
    const h = loadHand(side);
    return h ? [{ side, ...h }] : [];
  });
}

/** 項目別の表を、保存せずに画面で見る（Excel と同じ中身） */
function ItemizedPreview(props: { sides: Side[]; from: string; to: string; onClose: () => void }) {
  const { full } = useStore();
  const { rows, kinds, title } = itemizedTable(full, props.sides, props.from, props.to, cashCounts());
  const fmt = (v: unknown, i: number) => (typeof v === 'number' && i >= 3 ? v.toLocaleString() : v === undefined || v === null ? '' : String(v));
  const style = (k: RowKind): React.CSSProperties =>
    k === 'head' ? { background: '#e3f0d9', color: '#1d2433', fontWeight: 700 } : k === 'open' ? { background: '#fff6c8', color: '#1d2433' } : k === 'section' ? { background: 'var(--card)', fontWeight: 700 } : k === 'total' || k === 'summary' || k === 'summary2' ? { fontWeight: 700, background: 'var(--card)' } : k === 'cashTitle' || k === 'cashHead' ? { fontWeight: 700 } : {};
  return (
    <Modal title="項目別（画面で見る）" onClose={props.onClose}>
      <div style={{ fontWeight: 700 }}>{title}</div>
      <div className="muted" style={{ fontSize: 12 }}>表は横にスクロールできます。保存や印刷は「項目別Excel」のボタンから出してください。</div>
      <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
        <table className="itemized-preview">
          <tbody>
            {rows.map((r, n) => {
              const k = kinds[n];
              if (k === 'title' || k === 'head2') return null;
              if (k === 'blank') return <tr key={n}><td colSpan={12} style={{ border: 0, height: 8 }} /></tr>;
              if (k === 'section' || k === 'cashTitle') return <tr key={n} style={style(k)}><td colSpan={12}>{String(r[0] ?? '')}</td></tr>;
              // スマホで見やすいように 備考 を 日 のすぐ右に置く（No. 月 日 備考 収入… 残高）
              const order = k === 'cashHead' || k === 'cash' ? [3, 4, 5] : k === 'summary' || k === 'summary2' ? [0, 1, 2, 9, 3, 4, 5, 6, 7, 8, 10, 11] : [0, 1, 2, 11, 3, 4, 5, 6, 7, 8, 9, 10];
              const head = k === 'head' ? ['No.', '月', '日', '備考'] : null;
              return (
                <tr key={n} style={style(k)}>
                  {order.map((i, j) => {
                    const v = head && j < 4 ? head[j] : r[i];
                    return (
                      <td key={i} className={i >= 3 && i <= 10 ? 'num' : i === 11 ? 'memo' : ''} style={k === 'data' && i === 3 && v !== '' ? { background: '#fffbe6', color: '#1d2433' } : undefined}>
                        {fmt(v, i)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
