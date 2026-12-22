import { useState } from 'react';
import { confirmNotDuplicate } from '../lib/dupExpense';
import { useStore } from '../store';
import { Amt, Card, Field, NumInput, Review, Seg, TopBar, go, useRecordDate } from '../components/ui';
import { ReceiptImg } from '../components/Receipt';
import { FUNDING, CATEGORY, settleSelfPaid } from '../lib/expense';
import { actLabel, allDuties, dayTitle } from '../lib/day';
import { editTx, voidTx } from '../lib/ledger';
import type { Expense, ExpenseCategory, Funding } from '../lib/types';
import { diffDays, fiscalYearOf, fmtDate, nowIso, today, uid, yen } from '../lib/util';
import { nextReceiptNo, receiptEntries, receiptProblems } from '../lib/receipts';
import { Check } from '../components/ui';

export function Expenses() {
  const { data: d } = useStore();
  const [f, setF] = useState<'open' | 'all' | 'receipts'>('open');
  const list = [...d.expenses]
    .filter((e) => f === 'all' || (e.funding === 'advance' ? !d.prepSettlements.some((p) => p.dayId === e.dayId) : !e.settleTxId))
    .sort((a, b) => b.date.localeCompare(a.date));
  return (
    <>
      <TopBar title="経費・レシート" right={<a className="btn small primary" href="#/expense/new">＋経費を登録</a>} />
      <main>
        <Seg value={f} onChange={setF} options={[['open', '未精算'], ['all', 'すべて'], ['receipts', 'レシート番号順']]} />
        {f === 'receipts' ? (
          <ReceiptList />
        ) : (
        <Card>
          {list.length === 0 ? (
            <div className="empty">{f === 'open' ? '未精算の経費はありません' : '経費は未登録です'}</div>
          ) : (
            <ul className="list">
              {list.map((e) => {
                const day = d.days.find((x) => x.id === e.dayId);
                const act = day?.activities.find((a) => a.id === e.activityId);
                return (
                  <li key={e.id} onClick={() => go(`/expense/${e.id}`)} style={{ cursor: 'pointer' }}>
                    <div className="main">
                      <div className="title">
                        {e.receiptNo && <span className="chip info">No.{e.receiptNo}</span>} {e.purchaser}：{e.items || CATEGORY[e.category]} {e.review.length > 0 && <span className="chip warn">要確認</span>}
                      </div>
                      <div className="meta">
                        {fmtDate(e.date)}購入・{CATEGORY[e.category]}・{FUNDING[e.funding]}
                        {day ? `・${fmtDate(day.date)} ${act ? actLabel(act) : dayTitle(day)}` : e.category === 'equipment' ? '・備品（活動なし）' : ''} {e.receiptIds.length > 0 && '📎'}{' '}
                        {e.receiptGroup && <span className="chip info">同じレシート</span>}{' '}
                        {e.funding !== 'advance' && (e.settleTxId ? <span className="chip ok">{e.funding === 'direct' ? '支払済' : '精算済'}</span> : <span className="chip warn">未精算</span>)}
                      </div>
                    </div>
                    <Amt v={e.amount} />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        )}
        <p className="muted">当番以外の保護者が購入した分も、購入者名を入れて登録できます。「準備金から」の購入は、活動ページの「準備金の差額精算」でまとめて精算します。</p>
      </main>
    </>
  );
}

export function ExpenseEdit(props: { id: string; dayId?: string; actId?: string }) {
  const { data: d, update, toast } = useStore();
  const existing = d.expenses.find((x) => x.id === props.id);
  const initDay = d.days.find((x) => x.id === props.dayId);
  const initAct = initDay?.activities.find((a) => a.id === props.actId) ?? (initDay?.activities.length === 1 ? initDay.activities[0] : undefined);
  const initDuties = initAct ? initAct.duties.map((du) => ({ du })) : initDay ? allDuties(initDay) : [];
  const [e, setE] = useState<Expense>(
    () =>
      existing ?? {
        id: uid('ex_'),
        date: initDay?.date ?? today(),
        purchaser: initDuties.find((x) => !x.du.cancelled)?.du.name ?? '',
        items: '',
        category: 'drink',
        amount: 0,
        funding: initDuties.some((x) => x.du.handedTxId) ? 'advance' : 'self',
        dayId: initDay?.id,
        activityId: initAct?.id,
        receiptIds: [],
        receiptNo: nextReceiptNo(d, initDay?.date ?? today()),
        review: [],
        createdAt: nowIso(),
      },
  );
  // 1枚のレシートに複数の分類がある場合の追加明細（新規登録時のみ）
  const [extra, setExtra] = useState<{ key: string; category: ExpenseCategory; items: string; amount: number }[]>([]);
  const setLine = (key: string, p: Partial<(typeof extra)[number]>) => setExtra((cur) => cur.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const total = e.amount + extra.reduce((a, l) => a + (l.amount || 0), 0);
  const [date, , dateBar] = useRecordDate();
  const set = (p: Partial<Expense>) => setE({ ...e, ...p });
  // 支払い済みでも内容と金額は直せる（出納帳の出金も一緒に直す）。支払い元だけは変えられない
  const settled = !!e.settleTxId;
  const locked = false;
  // 購入日に近い活動日を上に
  const days = [...d.days].sort((a, b) => Math.abs(diffDays(a.date, e.date)) - Math.abs(diffDays(b.date, e.date))).slice(0, 30);

  const save = () => {
    if (!e.purchaser.trim()) return toast({ text: '購入者を入力してください', err: true });
    if (!(e.amount > 0)) return toast({ text: '金額を入力してください', err: true });
    if (e.funding === 'advance' && !e.dayId) return toast({ text: '準備金からの購入は活動日を選んでください', err: true });
    if (extra.some((l) => !(l.amount > 0))) return toast({ text: '追加した明細の金額を入力してください（不要な明細は✕で削除）', err: true });
    // 同じ経費を活動ページと経費のタブの両方から入れてしまうのを防ぐ
    if (!existing || existing.amount !== e.amount || existing.date !== e.date || existing.receiptNo !== e.receiptNo) {
      const toCheck = [{ id: e.id, date: e.date, amount: e.amount, receiptNo: e.receiptNo, receiptGroup: e.receiptGroup }, ...extra.map((l) => ({ date: e.date, amount: l.amount, receiptNo: e.receiptNo }))];
      for (const c of toCheck) if (!confirmNotDuplicate(d, c)) return;
    }
    const group = extra.length > 0 ? uid('rg_') : e.receiptGroup;
    const lines: Expense[] = extra.map((l) => ({ ...e, id: uid('ex_'), category: l.category, items: l.items, amount: l.amount, receiptGroup: group, review: [], createdAt: nowIso() }));
    const ok = update((x) => {
      const i = x.expenses.findIndex((y) => y.id === e.id);
      if (i >= 0) {
        const tid = x.expenses[i].settleTxId;
        x.expenses[i] = e;
        // 支払い済みなら出納帳の出金も同じ内容に直す（修正履歴が残る）
        const t = tid ? x.txs.find((y) => y.id === tid && !y.voided) : undefined;
        if (t && (t.amount !== e.amount || t.counterparty !== e.purchaser || (e.funding === 'direct' && t.date !== e.date))) {
          editTx(
            x,
            t.id,
            {
              amount: e.amount,
              counterparty: e.purchaser,
              ...(e.funding === 'direct' ? { date: e.date } : {}),
              description: `${CATEGORY[e.category]}${e.items ? ` ${e.items}` : ''}（${e.date} ${e.funding === 'direct' ? '会計から直接支払い' : '購入・立て替え'}）`,
            },
            '経費の画面で修正',
          );
        }
        // 同じレシートを分けた明細は番号をそろえる
        if (e.receiptGroup) for (const y of x.expenses) if (y.receiptGroup === e.receiptGroup && !y.settleTxId) y.receiptNo = e.receiptNo;
      } else x.expenses.push({ ...e, receiptGroup: group }, ...lines);
      // 会計から直接支払った経費は、保存と同時に出金を記録（購入日の日付で）
      if (e.funding === 'direct') for (const id of [e.id, ...lines.map((l) => l.id)]) if (!x.expenses.find((y) => y.id === id)?.settleTxId) settleSelfPaid(x, id, e.date);
    }, settled ? (existing && existing.amount !== e.amount ? `保存し、出納帳の出金も ${yen(e.amount)} に直しました` : '保存しました') : e.funding === 'direct' ? `保存し、出納帳に出金 ${yen(total)} を記録しました` : lines.length ? `${lines.length + 1}件に分けて保存しました（合計 ${yen(total)}）` : '保存しました');
    if (ok) history.back();
  };

  return (
    <>
      <TopBar title={existing ? '経費の編集' : '経費の登録'} back={initDay ? (initAct ? `/day/${initDay.id}/${initAct.id}` : `/day/${initDay.id}`) : '/expenses'} />
      <main>
        <Review items={e.review} onClear={(i) => set({ review: e.review.filter((_, j) => j !== i) })} />
        <ReceiptNoCard
          no={e.receiptNo}
          date={e.date}
          selfKey={e.receiptGroup ?? e.id}
          disabled={locked}
          onChange={(n) => set({ receiptNo: n })}
          suggest={() => nextReceiptNo({ ...d, expenses: d.expenses.filter((x) => x.id !== e.id && (!e.receiptGroup || x.receiptGroup !== e.receiptGroup)) }, e.date)}
        />
        {e.receiptIds.length > 0 && (
          <div className="thumbs">
            {e.receiptIds.map((id) => (
              <ReceiptImg key={id} id={id} onRemove={locked ? undefined : () => set({ receiptIds: e.receiptIds.filter((x) => x !== id) })} />
            ))}
          </div>
        )}
        <Card title="内容">
          <div className="stack">
            <div className="row">
              <Field label="購入日">
                <input type="date" value={e.date} disabled={locked} onChange={(ev) => set({ date: ev.target.value })} />
              </Field>
              <Field label="購入者">
                <input type="text" value={e.purchaser} disabled={locked} onChange={(ev) => set({ purchaser: ev.target.value })} placeholder="例: 田中母" />
              </Field>
            </div>
            {/* iPhone では datalist を使うと漢字の予測変換が出なくなるため、名前の候補はボタンで出す */}
            {!locked && (() => {
              const q = e.purchaser.trim();
              const names = [...new Set([...d.households.flatMap((h) => (h.guardian ?? '').split(/[・、,，\s]+/)), ...d.days.flatMap((x) => allDuties(x).map((y) => y.du.name))])].filter((n) => n && n !== q && (!q || n.includes(q)));
              return names.length > 0 && q.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {names.slice(0, 8).map((n) => <button key={n} type="button" className="chip" onClick={() => set({ purchaser: n })}>{n}</button>)}
                </div>
              ) : null;
            })()}
            <div className="row">
              <Field label="分類">
                <select value={e.category} disabled={locked} onChange={(ev) => set({ category: ev.target.value as ExpenseCategory })}>
                  {(Object.keys(CATEGORY) as ExpenseCategory[]).map((k) => (
                    <option key={k} value={k}>
                      {CATEGORY[k]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="金額（円）">
                <NumInput value={e.amount || undefined} onChange={(n) => !locked && set({ amount: n })} />
              </Field>
            </div>
            <Field label="購入品目">
              <input type="text" value={e.items} disabled={locked} onChange={(ev) => set({ items: ev.target.value })} placeholder="例: お茶 2L×3" />
            </Field>
            {existing?.receiptGroup && (
              <div className="muted">
                <span className="chip info">同じレシート</span> このレシートは {d.expenses.filter((x) => x.receiptGroup === existing.receiptGroup).length} 件に分けて登録されています（合計{' '}
                {yen(d.expenses.filter((x) => x.receiptGroup === existing.receiptGroup).reduce((a, x) => a + x.amount, 0))}）
              </div>
            )}
            {!existing &&
              extra.map((l) => (
                <div key={l.key} className="stack" style={{ borderTop: '1px dashed var(--line)', paddingTop: 8 }}>
                  <div className="row">
                    <Field label="同じレシートの明細">
                      <input type="text" value={l.items} onChange={(ev) => setLine(l.key, { items: ev.target.value })} placeholder="例: お弁当×5" />
                    </Field>
                    <button className="btn small" style={{ alignSelf: 'flex-end' }} onClick={() => setExtra((cur) => cur.filter((x) => x.key !== l.key))} aria-label="この明細を削除">
                      ✕
                    </button>
                  </div>
                  <div className="row">
                    <Field label="分類">
                      <select value={l.category} onChange={(ev) => setLine(l.key, { category: ev.target.value as ExpenseCategory })}>
                        {(Object.keys(CATEGORY) as ExpenseCategory[]).map((k) => (
                          <option key={k} value={k}>
                            {CATEGORY[k]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="金額（円）">
                      <NumInput value={l.amount || undefined} onChange={(n) => setLine(l.key, { amount: n })} />
                    </Field>
                  </div>
                </div>
              ))}
            {!existing && (
              <>
                <button className="btn block" onClick={() => setExtra((cur) => [...cur, { key: uid('ln_'), category: e.category === 'drink' ? 'bento' : 'drink', items: '', amount: 0 }])}>
                  ＋ 同じレシートの明細を追加（分類ごとに分ける）
                </button>
                {extra.length > 0 && (
                  <div className="alert info">
                    レシート合計 <b>{yen(total)}</b>（{extra.length + 1}件）— レシートの合計金額と一致しているか確認してください。購入日・購入者・支払い元・活動・写真は全明細に共通です。
                  </div>
                )}
              </>
            )}
            <div>
              <div className="muted" style={{ marginBottom: 4 }}>支払い元</div>
              <Seg<Funding> value={e.funding} onChange={(v) => !settled && set({ funding: v })} options={[['advance', '準備金から'], ['self', '立て替え'], ['direct', '会計から直接']]} />
              <div className="muted" style={{ marginTop: 4 }}>
                {e.funding === 'advance'
                  ? '当番に事前に渡した準備金で買った（活動ページの差額精算でまとめて精算）'
                  : e.funding === 'self'
                    ? '自分のお金で立て替えた（あとで会計から支払う）'
                    : '会計の現金から直接支払った（保存すると出納帳に出金を記録します）'}
              </div>
            </div>
            <Field label={`関連する活動${e.category === 'equipment' ? '（備品は無しでも可）' : ''}`}>
              <select
                value={e.dayId ? `${e.dayId}|${e.activityId ?? ''}` : ''}
                disabled={locked}
                onChange={(ev) => {
                  const [dayId, activityId] = ev.target.value.split('|');
                  set({ dayId: dayId || undefined, activityId: activityId || undefined });
                }}
              >
                <option value="">関連付けない</option>
                {days.flatMap((x) =>
                  x.activities.map((a) => (
                    <option key={a.id} value={`${x.id}|${a.id}`}>
                      {fmtDate(x.date)} {actLabel(a)}
                    </option>
                  )),
                )}
                {e.dayId && !e.activityId && <option value={`${e.dayId}|`}>{fmtDate(d.days.find((x) => x.id === e.dayId)?.date)}（活動未指定）</option>}
              </select>
            </Field>
            {!locked && (
              <button className="btn primary block" onClick={save}>
                保存
              </button>
            )}
          </div>
        </Card>
        {existing && existing.funding === 'direct' && existing.settleTxId && (
          <Card title="支払い">
            <div className="row">
              <span className="chip ok">会計から支払済 {fmtDate(d.txs.find((t) => t.id === existing.settleTxId)?.date)} {yen(existing.amount)}</span>
              <button className="btn small" onClick={() => update((x) => voidTx(x, existing.settleTxId!, '支払いの取り消し'), '出金を取り消しました（内容を直して保存し直せます）')}>
                出金を取り消す
              </button>
            </div>
          </Card>
        )}
        {existing && existing.funding === 'self' && (
          <Card title="立て替えの精算">
            {existing.settleTxId ? (
              <div className="row">
                <span className="chip ok">精算済 {fmtDate(d.txs.find((t) => t.id === existing.settleTxId)?.date)} {yen(existing.amount)}</span>
                <button className="btn small" onClick={() => update((x) => voidTx(x, existing.settleTxId!, '精算の取り消し'), '精算を取り消しました')}>
                  精算を取り消す
                </button>
              </div>
            ) : (
              <div className="stack">
                {dateBar}
                <button className="btn ok" onClick={() => update((x) => void settleSelfPaid(x, existing.id, date), `${existing.purchaser} へ ${yen(existing.amount)} 支払いました`)}>
                  💴 {existing.purchaser} へ {yen(existing.amount)} を支払った
                </button>
              </div>
            )}
          </Card>
        )}
        {existing && existing.funding === 'advance' && <div className="alert info">準備金からの購入です。活動ページの「準備金の差額精算」で精算してください。</div>}
        {existing && (
          <button
            className="btn danger"
            onClick={() =>
              confirm(existing.settleTxId ? `この経費を削除しますか？\n出納帳の出金（${yen(existing.amount)}）も取り消します。` : 'この経費を削除しますか？') &&
              update((x) => {
                const tid = x.expenses.find((y) => y.id === existing.id)?.settleTxId;
                if (tid && x.txs.some((t) => t.id === tid && !t.voided)) voidTx(x, tid, '経費を削除（二重登録など）');
                x.expenses = x.expenses.filter((y) => y.id !== existing.id);
              }, '削除しました') &&
              history.back()
            }
          >
            この経費を削除
          </button>
        )}
      </main>
    </>
  );
}

/** レシート番号の入力（ノートに貼る番号） */
function ReceiptNoCard(props: { no?: number; date: string; selfKey: string; disabled: boolean; onChange: (n: number | undefined) => void; suggest: () => number }) {
  const { data: d } = useStore();
  const fy = fiscalYearOf(props.date, d.settings.fiscalStartMonth);
  const dup =
    props.no !== undefined &&
    receiptEntries({ ...d, expenses: d.expenses.filter((x) => (x.receiptGroup ?? x.id) !== props.selfKey) }).some((r) => r.fy === fy && r.no === props.no);
  return (
    <Card title="🧾 レシート番号（ノートに貼る番号）">
      <div className="stack">
        {props.no !== undefined ? (
          <div className="row" style={{ alignItems: 'center' }}>
            <span style={{ fontSize: 28, fontWeight: 800 }}>No.</span>
            <div style={{ width: 120 }}>
              <NumInput value={props.no} disabled={props.disabled} onChange={(n) => props.onChange(Math.max(1, Math.round(n)))} onClear={() => undefined} />
            </div>
            <span className="muted">{fy}年度</span>
          </div>
        ) : (
          <div className="muted">レシートなし（番号を付けません）</div>
        )}
        {dup && <div className="alert bad">⚠️ No.{props.no} はほかのレシートにも付いています。番号を変えてください。</div>}
        {props.no !== undefined && !dup && <div className="alert info" style={{ display: 'block' }}>レシートに「<b>No.{props.no}</b>」と書いて、ノートに貼ってください。</div>}
        {!props.disabled && (
          <Check
            checked={props.no === undefined}
            onChange={(b) => props.onChange(b ? undefined : props.suggest())}
            label="レシートなし（番号を付けない）"
          />
        )}
      </div>
    </Card>
  );
}

/** レシート番号順の一覧（ノートとの照合用） */
export function ReceiptList() {
  const { data: d } = useStore();
  const [fy, setFy] = useState(fiscalYearOf(today(), d.settings.fiscalStartMonth));
  const list = receiptEntries(d).filter((r) => r.fy === fy);
  // 同じ番号は1枚のレシートをまとめた場合があるのでエラーにしない。抜けている番号だけ知らせる
  const { missing } = receiptProblems(d, fy);
  return (
    <>
      <div className="row">
        <button className="btn small" onClick={() => setFy(fy - 1)} aria-label="前の年度">‹</button>
        <div style={{ flex: 1, textAlign: 'center', fontWeight: 700 }}>{fy}年度のレシート（{list.length}枚）</div>
        <button className="btn small" onClick={() => setFy(fy + 1)} aria-label="次の年度">›</button>
      </div>

      {missing.length > 0 && <div className="alert warn">番号が抜けています: {missing.map((n) => `No.${n}`).join('、')}（ノートと照らし合わせてください）</div>}
      <Card>
        {list.length === 0 ? (
          <div className="empty">この年度のレシートはありません</div>
        ) : (
          <ul className="list">
            {list.map((r, i) => (
              <li key={`${r.no}-${i}`} onClick={() => (location.hash = r.link)} style={{ cursor: 'pointer' }}>
                <span style={{ fontWeight: 800, width: 64, flex: 'none' }}>No.{r.no}</span>
                <div className="main">
                  <div className="title">{r.label}</div>
                  <div className="meta">
                    {fmtDate(r.date)}・{r.person}
                  </div>
                </div>
                <Amt v={r.amount} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="muted">番号は年度ごとに1から付きます。引き継いだノートの続きから始めるときは、設定の「レシート番号」で年度の最初の番号を変更してください。</p>
    </>
  );
}
