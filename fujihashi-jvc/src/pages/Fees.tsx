import { useState } from 'react';
import { useStore } from '../store';
import { Amt, Card, Check, Field, Modal, NumInput, TopBar, useRecordDate } from '../components/ui';
import { JOIN_LABEL, autoFee, cancelJoin, collectJoin, householdFee, joinAmount, joinDue, boysFeeMonths, collectFee, collected, createBills, feeDueDate, feesToCash, feeDepositStatus, feesMonthlyDeposit, depositFees, joinToCash, outstanding, receiveBoysFees, removeCollection, handOverBoysFees, pendingHandovers } from '../lib/fees';
import { voidTx } from '../lib/ledger';
import { parseRoster } from '../lib/roster';
import type { AppData, Household } from '../lib/types';
import { addMonths, fmtDate, monthOf, today, uid, yen } from '../lib/util';

export function Fees() {
  const { data: d, update, toast } = useStore();
  // 月謝は前月末が締切（12月中に集めるのは1月分）なので、最初は翌月分を表示
  const [month, setMonth] = useState(addMonths(monthOf(today()), 1));
  // 配布日の初期値: 締切の月（前月）なら今日、そうでなければ前月1日
  const distFor = (m: string) => (monthOf(today()) === addMonths(m, -1) ? today() : `${addMonths(m, -1)}-01`);
  const [distDate, setDistDate] = useState(distFor(month));
  const [date, , dateBar] = useRecordDate();
  const bills = d.bills.filter((b) => b.month === month);
  const hh = (id: string) => d.households.find((h) => h.id === id);
  const total = bills.reduce((a, b) => a + b.amount, 0);
  const got = bills.reduce((a, b) => a + collected(b), 0);
  const changeMonth = (m: string) => {
    setMonth(m);
    setDistDate(distFor(m));
  };
  const create = () =>
    update(
      (x) => {
        const r = createBills(x, month, distDate);
        if (r.missing.length) toast({ text: `月謝額が「要確認」の家庭は作成していません: ${r.missing.join('、')}`, err: true });
      },
      `${Number(month.slice(5))}月分の月謝袋を作成しました`,
    );
  const setBill = (id: string, p: Record<string, unknown>) => update((x) => void Object.assign(x.bills.find((b) => b.id === id)!, p));

  return (
    <>
      <TopBar title="月謝（家庭単位）" right={<a className="btn small" href="#/households">名簿</a>} />
      <main>
        <div className="row">
          <button className="btn small" onClick={() => changeMonth(addMonths(month, -1))} aria-label="前月">‹</button>
          <div style={{ flex: 1, textAlign: 'center', fontWeight: 700 }}>
            {month.slice(0, 4)}年{Number(month.slice(5))}月分
          </div>
          <button className="btn small" onClick={() => changeMonth(addMonths(month, 1))} aria-label="翌月">›</button>
        </div>
        <div className="grid2">
          <div className="card stat">
            <div className="label">回収済み</div>
            <div className="val in">{yen(got)}</div>
            <div className="muted">請求 {yen(total)}</div>
          </div>
          <div className="card stat">
            <div className="label">未回収 {bills.filter((b) => outstanding(b) > 0).length}家庭</div>
            <div className="val out">{yen(total - got)}</div>
            <div className="muted">回収期限 {fmtDate(feeDueDate(d, month))}</div>
          </div>
        </div>
        {d.side !== 'girls' && bills.length > 0 && <HandOverBar month={month} date={date} />}
        <JoinCard date={date} />
        {feesMonthlyDeposit(d) && (() => {
          const st = feeDepositStatus(d, month);
          if (!bills.length) return null;
          const m = Number(month.slice(5));
          return (
            <Card title={`📒 ${m}月分の月謝を出納帳に入れる`}>
              <table className="sum-table">
                <tbody>
                  <tr><td>集金済み（チェックした分）</td><td className="num">{yen(st.entered + st.pendingAmount)}</td></tr>
                  <tr><td>出納帳に入れた分</td><td className="num">{yen(st.entered)}</td></tr>
                  <tr><td><b>まだ入れていない分</b></td><td className="num"><b>{yen(st.pendingAmount)}</b></td></tr>
                </tbody>
              </table>
              {st.entered > 0 && st.pendingAmount <= 0 && st.unpaid === 0 ? (
                <div className="alert ok" style={{ display: 'block', marginTop: 8 }}>集金した月謝は、すべて出納帳に入れました。</div>
              ) : (
                <>
                  {st.unpaid > 0 ? (
                    <div className="alert warn" style={{ display: 'block', marginTop: 8 }}>まだ {st.unpaid}家庭 が未回収です。全員の集金が済むと押せるようになります。</div>
                  ) : (
                    <div className="alert ok" style={{ display: 'block', marginTop: 8 }}>全員分そろいました。</div>
                  )}
                  <button
                    className="btn ok block"
                    style={{ marginTop: 8 }}
                    disabled={st.unpaid > 0 || st.pendingAmount <= 0}
                    onClick={() => confirm(`${m}月分の月謝 ${yen(st.pendingAmount)}（${st.households}家庭）を、出納帳に入金として入れますか？`) && update((x) => void depositFees(x, month, date), `${m}月女子部費 ${yen(st.pendingAmount)} を出納帳に入れました`)}
                  >
                    📥 {st.unpaid > 0 ? '' : `${yen(st.pendingAmount)} を`}出納帳に入れる（{m}月女子部費）
                  </button>
                </>
              )}
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>出納帳に入れるまでは、月謝は現金残高に入りません。現金チェックのときは、月謝袋のお金を除いて数えてください。</div>
            </Card>
          );
        })()}
        <FeeTransferCard date={date} />
        {bills.length === 0 && (
          <Card title="月謝袋の作成">
            <div className="stack">
              <div className="row">
                <Field label="配布日">
                  <input type="date" value={distDate} onChange={(e) => setDistDate(e.target.value)} />
                </Field>
                <button className="btn primary" style={{ alignSelf: 'flex-end' }} onClick={create}>
                  {Number(month.slice(5))}月分を作成
                </button>
              </div>
              <div className="muted">在籍中の家庭ぶん作成します。回収期限のルールは設定で変更できます（要確認事項）。</div>
            </div>
          </Card>
        )}
        {dateBar}
        <Card title="家庭ごとの状況">
          {bills.length === 0 ? (
            <div className="empty">この月の月謝袋はまだ作成していません</div>
          ) : (
            <ul className="list">
              {bills.map((b) => {
                const h = hh(b.householdId);
                const rest = outstanding(b);
                return (
                  <li key={b.id} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                    <div className="row">
                      <div className="main">
                        <div className="title">
                          {h?.name} {rest === 0 ? <span className="chip ok">回収済</span> : b.dueDate < today() ? <span className="chip bad">期限超過</span> : null}
                        </div>
                        <div className="meta">
                          {h?.children.map((c) => c.name).join('、')}
                        </div>
                        {b.collections.map((c) => (
                          <div key={c.id} className="row" style={{ gap: 6, marginTop: 2 }}>
                            <span className="chip ok">✓ 集金 {fmtDate(c.date)} {yen(c.amount)}</span>
                            <button
                              className="btn small"
                              style={{ minHeight: 28, padding: '2px 8px' }}
                              onClick={() => confirm(`${h?.name} の集金（${fmtDate(c.date)} ${yen(c.amount)}）を取り消しますか？`) && update((x) => removeCollection(x, b.id, c.id), '集金チェックを取り消しました')}
                            >
                              取消
                            </button>
                          </div>
                        ))}
                      </div>
                      <Amt v={rest} />
                    </div>
                    <BillRow
                      amount={b.amount}
                      distributedOn={b.distributedOn}
                      dueDate={b.dueDate}
                      rest={rest}
                      hasCollections={b.collections.length > 0}
                      onSet={(p) => setBill(b.id, p)}
                      onDelete={() => confirm(`${h?.name ?? ''} の${Number(month.slice(5))}月分の月謝袋を削除しますか？`) && update((x) => void (x.bills = x.bills.filter((y) => y.id !== b.id || y.collections.length > 0)), '月謝袋を削除しました')}
                      onCollect={(amt) => {
                        let colId = '';
                        update(
                          (x) => {
                            colId = collectFee(x, b.id, amt, date).id;
                          },
                          () => ({ text: `${h?.name} の集金をチェックしました（${yen(amt)}）`, undo: () => update((x) => removeCollection(x, b.id, colId), '取り消しました') }),
                        );
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        {bills.length > 0 && (() => {
          const missing = d.households.filter((h) => h.active && !h.feeOtherSide && !bills.some((b) => b.householdId === h.id));
          const noFee = missing.filter((h) => householdFee(d.settings, h) === null);
          const mo = Number(month.slice(5));
          return (
            <Card title="➕ 途中で入部した家庭を追加">
              <div className="stack">
                <div className="muted" style={{ fontSize: 13 }}>
                  先に<a href="#/households">名簿</a>で家庭を登録してください（「新しく入部」にチェックすると入会金・スポーツ保険の確認も出ます）。登録すると、ここに出ます。
                </div>
                {missing.length > 0 ? (
                  <>
                    <div>{mo}月分の月謝袋がない家庭：{missing.map((h) => `${h.name}${householdFee(d.settings, h) === null ? (h.feeAuto ? '（学年 要確認）' : '（金額 要確認）') : ''}`).join('、')}</div>
                    {noFee.length > 0 && <div className="alert warn">金額が「要確認」の家庭は追加できません。名簿で家庭を開き、月謝の金額を入れて「保存」を押してください。</div>}
                    {missing.length > noFee.length && (
                      <button className="btn primary" onClick={create}>
                        {missing.length - noFee.length}家庭の{mo}月分の月謝袋を追加
                      </button>
                    )}
                  </>
                ) : (
                  <div className="muted" style={{ fontSize: 13 }}>在籍中の家庭は、すべて{mo}月分の月謝袋があります。</div>
                )}
                <button
                  className="btn small danger"
                  style={{ alignSelf: 'flex-start', marginTop: 6 }}
                  onClick={() => {
                    const del = bills.filter((b) => b.collections.length === 0);
                    const kept = bills.length - del.length;
                    if (!del.length) return toast({ text: '集金済みの記録がある月謝袋は削除できません（先に集金チェックを取り消してください）', err: true });
                    if (!confirm(`${mo}月分の月謝袋 ${del.length}件を削除しますか？${kept ? `\n（回収記録がある ${kept}件は残します）` : ''}`)) return;
                    const ids = new Set(del.map((b) => b.id));
                    update((x) => void (x.bills = x.bills.filter((b) => !ids.has(b.id))), `${mo}月分の月謝袋を${del.length}件削除しました`);
                  }}
                >
                  🗑 {mo}月分の月謝袋を削除（作り直すとき）
                </button>
              </div>
            </Card>
          );
        })()}
        <p className="muted">
          {feesToCash(d)
            ? '月謝は受け取ると現金残高（出納帳）に入金として記録されます。'
            : feesMonthlyDeposit(d)
            ? '月謝は「受取」を押しても集金のチェックだけです。全員そろったら、上の「出納帳に入れる」で1か月分をまとめて入金にします。'
            : '月謝は集金したかどうかのチェックだけで、現金残高（出納帳）には入りません（集まったら女子の会計係にまとめて渡します）。'}
          一部だけ受け取った場合は金額を変えて「受取」を押すと、未回収額が残ります。
        </p>
      </main>
    </>
  );
}

function BillRow(props: { amount: number; distributedOn?: string; dueDate: string; rest: number; hasCollections: boolean; onSet: (p: Record<string, unknown>) => void; onCollect: (n: number) => void; onDelete: () => void }) {
  const [amt, setAmt] = useState(props.rest);
  const [open, setOpen] = useState(false);
  return (
    <div className="stack" style={{ marginTop: 6 }}>
      {props.rest > 0 && (
        <div className="row">
          <div style={{ width: 110 }}>
            <NumInput value={amt} onChange={setAmt} />
          </div>
          <button className="pay" onClick={() => props.onCollect(amt)} disabled={!(amt > 0)}>
            受取
          </button>
          <button className="btn small" onClick={() => setOpen(!open)}>
            {open ? '閉じる' : '請求の編集'}
          </button>
        </div>
      )}
      {(open || props.rest === 0) && (
        <div className="row">
          <Field label="請求額">
            <NumInput value={props.amount} onChange={(n) => props.onSet({ amount: n })} />
          </Field>
          <Field label="配布日">
            <input type="date" value={props.distributedOn ?? ''} onChange={(e) => props.onSet({ distributedOn: e.target.value || undefined })} />
          </Field>
          <Field label="回収期限">
            <input type="date" value={props.dueDate} onChange={(e) => e.target.value && props.onSet({ dueDate: e.target.value })} />
          </Field>
        </div>
      )}
      {open && (
        props.hasCollections ? (
          <div className="muted" style={{ fontSize: 13 }}>集金の記録があるため削除できません。先に「✓ 集金」の横の「取消」で集金を取り消してください。</div>
        ) : (
          <button className="btn small danger" style={{ alignSelf: 'flex-start' }} onClick={props.onDelete}>🗑 この月謝袋を削除</button>
        )
      )}
    </div>
  );
}

export function Households() {
  const { data: d, update, toast } = useStore();
  const [edit, setEdit] = useState<Household | null>(null);
  const [bulk, setBulk] = useState(false);
  const [text, setText] = useState('');
  const [bulkAuto, setBulkAuto] = useState(true);
  const [bulkNew, setBulkNew] = useState(false);
  const blank = (): Household => ({ id: uid('h_'), name: '', guardian: '', children: [{ id: uid('c_'), name: '', joinPending: true }], monthlyFee: null, feeAuto: true, active: true });
  const preview = bulk ? parseRoster(text, d.settings.monthlyFeeDefault, { autoFee: bulkAuto, newMember: bulkNew }) : [];
  const manual = d.households.filter((h) => !h.feeAuto && !h.feeOtherSide);
  return (
    <>
      <TopBar title={`名簿（${d.households.filter((h) => h.active).length}家庭）`} back="/fees" right={<button className="btn small primary" onClick={() => setEdit(blank())}>＋家庭</button>} />
      <main>
        <button className="btn" onClick={() => setBulk(true)}>
          📋 名簿を貼り付けて一括登録
        </button>
        {manual.length > 0 && (
          <button
            className="btn"
            onClick={() => {
              if (!confirm(`${manual.length}家庭の月謝を、学年から自動で計算する設定にしますか？（5・6年 ${yen(feeTableOf(d).g56)}、3・4年 ${yen(feeTableOf(d).g34)}、1・2年 ${yen(feeTableOf(d).g12)}、年長 ${yen(feeTableOf(d).k)}。作成済みの月謝袋は変わりません）`)) return;
              update((x) => x.households.forEach((h) => !h.feeOtherSide && (h.feeAuto = true)), '学年から月謝を計算する設定にしました');
            }}
          >
            🧮 月謝を学年から自動で計算する（{manual.length}家庭）
          </button>
        )}
        <Card>
          {d.households.length === 0 ? (
            <div className="empty">名簿が未登録です</div>
          ) : (
            <ul className="list">
              {d.households.map((h) => (
                <li key={h.id} onClick={() => setEdit(h)} style={{ cursor: 'pointer', opacity: h.active ? 1 : 0.5 }}>
                  <div className="main">
                    <div className="title">
                      {h.name} {!h.active && <span className="chip">退部・休部</span>}
                    </div>
                    <div className="meta">
                      {h.guardian}・{h.children.map((c) => `${c.name}${c.grade ? `(${c.grade})` : ''}`).join('、')}
                    </div>
                  </div>
                  {h.feeOtherSide ? <span className="chip info">月謝は{d.side === 'girls' ? '男子' : '女子'}側</span> : householdFee(d.settings, h) === null ? <span className="chip warn">{h.feeAuto ? '学年 要確認' : '月謝 要確認'}</span> : <span className="muted">{yen(householdFee(d.settings, h) ?? 0)}/月</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <p className="muted">選手名は「姓 名」（例: 三浦 ゆい）で登録すると、LINEの配車表の「ゆい」「三浦母」と自動で照合できます。</p>
        {d.households.length > 0 && (
          <button
            className="btn danger"
            onClick={() => {
              const side = d.side === 'girls' ? '女子' : '男子';
              const keep = d.households.filter((h) => hasCollections(d, h.id));
              const del = d.households.length - keep.length;
              if (!del) return alert('月謝の集金記録がある家庭は削除できません（「在籍中」のチェックを外してください）');
              const msg = `${side}の名簿 ${del}家庭を削除します。${keep.length ? `\n（月謝の集金記録がある ${keep.length}家庭は残します）` : ''}\n本当に削除する場合は「削除」と入力してください`;
              if (prompt(msg) !== '削除') return;
              update((x) => {
                const ids = new Set(x.households.filter((h) => !hasCollections(x, h.id)).map((h) => h.id));
                x.households = x.households.filter((h) => !ids.has(h.id));
                x.bills = x.bills.filter((b) => !ids.has(b.householdId));
              }, `${del}家庭を削除しました`);
            }}
          >
            🗑 この名簿（{d.side === 'girls' ? '女子' : '男子'}）をすべて削除
          </button>
        )}
      </main>
      {bulk && (
        <Modal title="名簿の一括登録" onClose={() => setBulk(false)}>
          <div className="muted">1行に1人。「姓 名, 学年, 保護者名」の順（学年・保護者は省略可）。Excel やスプレッドシートからのコピーも可。姓が同じ子は同じ家庭にまとめます。</div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={'三浦 ゆい, 6年, 三浦母\n田中 はな, 6年, 田中母\n田中 こころ, 3年'} />
          <Check checked={bulkAuto} onChange={setBulkAuto} label="月謝を学年から自動で計算する" />
          <Check checked={bulkNew} onChange={setBulkNew} label="新しく入部した人として登録（入会金・スポーツ保険の受け取り確認を出す）" />
          {preview.length > 0 && (
            <div className="muted">
              {preview.length}家庭・{preview.reduce((a, h) => a + h.children.length, 0)}名: {preview.map((h) => `${h.name}(${h.children.length})`).join('、')}
            </div>
          )}
          <button
            className="btn primary block"
            disabled={!preview.length}
            onClick={() => {
              const dupNames = preview.filter((p) => d.households.some((h) => h.name === p.name)).map((p) => p.name);
              if (dupNames.length && !confirm(`すでに登録済みの家庭があります（${dupNames.join('、')}）。重複を避けるため、これらは追加しません。続けますか？`)) return;
              const add = preview.filter((p) => !dupNames.includes(p.name));
              if (update((x) => void x.households.push(...add), `${add.length}家庭を登録しました`)) {
                setBulk(false);
                setText('');
              }
              if (!bulkAuto && d.settings.monthlyFeeDefault === null) toast('月謝額は「要確認」です。家庭ごとに設定してください');
            }}
          >
            登録
          </button>
        </Modal>
      )}
      {edit && (
        <HouseholdModal
          h={edit}
          canDelete={d.households.some((h) => h.id === edit.id) && !hasCollections(d, edit.id)}
          onDelete={() => {
            if (!confirm(`「${edit.name}」を名簿から削除しますか？（作成済みの月謝袋も削除します）`)) return;
            if (update((x) => { x.households = x.households.filter((h) => h.id !== edit.id); x.bills = x.bills.filter((b) => b.householdId !== edit.id); }, '削除しました')) setEdit(null);
          }}
          onClose={() => setEdit(null)}
          onSave={(h) => {
            const ok = update((x) => {
              const i = x.households.findIndex((y) => y.id === h.id);
              if (i >= 0) x.households[i] = h;
              else x.households.push(h);
            }, '保存しました');
            if (ok) setEdit(null);
          }}
        />
      )}
    </>
  );
}

function HouseholdModal(props: { h: Household; canDelete?: boolean; onDelete?: () => void; onClose: () => void; onSave: (h: Household) => void }) {
  const [h, setH] = useState(props.h);
  const set = (p: Partial<Household>) => setH({ ...h, ...p });
  const dirty = JSON.stringify(h) !== JSON.stringify(props.h);
  const { side, data: dd } = useStore();
  const auto = autoFee(dd.settings, h);
  const here = side === 'girls' ? '女子' : '男子';
  const other = side === 'girls' ? '男子' : '女子';
  const close = () => (!dirty || confirm('入力した内容が保存されていません。保存せずに閉じますか？')) && props.onClose();
  return (
    <Modal title={props.h.name ? '家庭の編集' : '家庭の追加'} onClose={close}>
      <div className="row">
        <Field label="家庭名">
          <input type="text" value={h.name} onChange={(e) => set({ name: e.target.value })} placeholder="三浦家" />
        </Field>
        <Field label="保護者（呼び方）">
          <input type="text" value={h.guardian} onChange={(e) => set({ guardian: e.target.value })} placeholder="三浦母・三浦父" />
        </Field>
      </div>
      <Card title="選手">
        <div className="stack">
          {h.children.map((c, i) => (
            <div className="row" key={c.id}>
              <input type="text" value={c.name} placeholder="姓 名" style={{ flex: 2 }} onChange={(e) => set({ children: h.children.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <input type="text" value={c.grade ?? ''} placeholder="学年" style={{ flex: 1 }} onChange={(e) => set({ children: h.children.map((x, j) => (j === i ? { ...x, grade: e.target.value } : x)) })} />
              <button className="icon-btn" aria-label="削除" onClick={() => set({ children: h.children.filter((_, j) => j !== i) })}>
                🗑
              </button>
            </div>
          ))}
          {h.children.map((c, i) => (
            <label key={`j${c.id}`} className="check" style={{ fontSize: 13 }}>
              <input type="checkbox" checked={!!c.joinPending} onChange={(e) => set({ children: h.children.map((x, j) => (j === i ? { ...x, joinPending: e.target.checked || undefined } : x)) })} />
              <span>{c.name || `${i + 1}人目`}は新しく入部（入会金・スポーツ保険を受け取る）{c.entry && c.insurance ? ' ✓受取済' : ''}</span>
            </label>
          ))}
          <button className="btn small" onClick={() => set({ children: [...h.children, { id: uid('c_'), name: '', joinPending: true }] })}>
            ＋ 選手（兄弟）
          </button>
        </div>
      </Card>
      <Check checked={!!h.feeOtherSide} onChange={(b) => set({ feeOtherSide: b || undefined, active: b ? true : h.active })} label={`月謝は${other}側で払う（${other}にも兄弟がいる家庭）`} />
      {h.feeOtherSide ? (
        <div className="muted" style={{ fontSize: 13 }}>この家庭は{here}側では月謝袋を作りません。{other}側の名簿で月謝の金額を入れてください。配車や合宿では、{here}の選手として使えます。</div>
      ) : (
        <>
          <Check checked={!!h.feeAuto} onChange={(b) => set({ feeAuto: b || undefined, monthlyFee: b ? h.monthlyFee : (auto.total ?? h.monthlyFee) })} label="月謝を学年から自動で計算する" />
          {h.feeAuto ? (
            <div className={auto.total === null ? 'alert warn' : 'alert info'} style={{ display: 'block' }}>
              {auto.lines.map((l, i) => (
                <div key={i}>{l.name || '（名前未入力）'}（{l.grade || '学年未入力'}）：{l.fee === null ? '学年を「5年」「年長」のように入れてください' : yen(l.fee)}</div>
              ))}
              <div><b>毎月の月謝 {auto.total === null ? '要確認' : yen(auto.total)}</b></div>
            </div>
          ) : (
            <Field label="毎月の月謝（円・家庭単位）">
              <div className={h.monthlyFee === null ? 'needs' : ''} style={{ borderRadius: 10 }}>
                <NumInput value={h.monthlyFee ?? undefined} placeholder="要確認" onChange={(n) => set({ monthlyFee: n })} />
              </div>
            </Field>
          )}
        </>
      )}
      <Check checked={h.active} onChange={(b) => set({ active: b })} label={h.feeOtherSide ? '在籍中（チェックを外すと退部・休部）' : '在籍中（月謝袋を作成する）'} />
      {dirty && <div className="alert warn">まだ保存されていません。下の「保存」を押してください。</div>}
      <button className="btn primary block" disabled={!h.name.trim()} onClick={() => props.onSave({ ...h, children: h.children.filter((c) => c.name.trim()) })}>
        保存
      </button>
      {props.canDelete && (
        <button className="btn danger block" onClick={props.onDelete}>
          🗑 この家庭を削除
        </button>
      )}
      {!props.canDelete && props.onDelete && props.h.name && <div className="muted" style={{ fontSize: 13 }}>月謝の集金記録があるため削除できません。やめた家庭は「在籍中」のチェックを外してください。</div>}
    </Modal>
  );
}

/** 男子の月謝の受け渡し（女子: 預かった記録、男子: 渡した状況の確認） */
function FeeTransferCard(props: { date: string }) {
  const { data: d, full, update } = useStore();
  // 月謝袋がある月はいつも出す（全員の集金が済むまでボタンは押せない）
  const months = boysFeeMonths(full).filter((m) => m.billed > 0 || m.transferred > 0);
  const [amt, setAmt] = useState<Record<string, number>>({});
  const girls = d.side === 'girls';
  const transfers = (full.feeTransfers ?? []).filter((t) => !full.txs.some((x) => x.id === t.txId && x.voided));
  const [freeMonth, setFreeMonth] = useState(props.date.slice(0, 7));
  const [freeAmt, setFreeAmt] = useState<number | undefined>(undefined);
  // 女子はいつでも表示（男子がアプリで集金を記録していない月も、月と金額を入れて預かれる）
  if (!girls) return null; // 男子は上の「女子の会計係に渡す」を使う
  return (
    <Card title={girls ? '📥 男子から預かった月謝' : '📤 女子の会計係に渡した月謝'}>
      <ul className="list">
        {months.map((m) => {
          const done = transfers.filter((t) => t.month === m.month);
          const value = amt[m.month] ?? Math.max(0, m.rest);
          return (
            <li key={m.month} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <div className="main">
                  <div className="title">{Number(m.month.slice(5))}月分（男子）</div>
                  <div className="meta">
                    集金済み {yen(m.collected)}・預かり済み {yen(m.transferred)}
                  </div>
                </div>
                {m.rest > 0 ? <span className="chip warn">未受け渡し {yen(m.rest)}</span> : m.collected > 0 ? <span className="chip ok">受け渡し済</span> : <span className="chip">集金前</span>}
              </div>
              {done.map((t) => (
                <div key={t.id} className="row" style={{ gap: 6 }}>
                  <span className="chip ok">✓ {fmtDate(t.date)} {yen(t.amount)} 預かり</span>
                  {girls && t.txId && (
                    <button
                      className="btn small"
                      style={{ minHeight: 28, padding: '2px 8px' }}
                      onClick={() => confirm(`${fmtDate(t.date)} の預かり ${yen(t.amount)} を取り消しますか？`) && update((x) => voidTx(x, t.txId!, '月謝預かりの取り消し'), '取り消しました')}
                    >
                      取消
                    </button>
                  )}
                </div>
              ))}
              {girls && (m.rest > 0 || (m.unpaid > 0 && m.transferred === 0)) && (
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <div style={{ width: 120 }}>
                    <NumInput value={value} onChange={(n) => setAmt({ ...amt, [m.month]: n })} />
                  </div>
                  <button className="btn ok" style={{ flex: 1 }} disabled={(m.unpaid > 0 && !pendingHandovers(full, m.month).length) || !(value > 0)} onClick={() => update((x) => void receiveBoysFees(x, m.month, value, props.date), `${Number(m.month.slice(5))}月分 男子の月謝 ${yen(value)} を預かりました`)}>
                    📥 男子から預かった{Number(m.month.slice(5))}月分 {yen(value)} を出納帳に入れる
                  </button>
                </div>
              )}
              {!girls && m.unpaid > 0 && <div className="muted" style={{ fontSize: 12 }}>まだ {m.unpaid}家庭 が未回収です。全員の集金が済んでから、女子の会計係に渡します。</div>}
              {!girls && m.unpaid === 0 && m.rest > 0 && <div className="alert ok" style={{ display: 'block', fontSize: 13 }}>全員分そろいました。{yen(m.rest)} を女子の会計係に渡してください。</div>}
              {girls && pendingHandovers(full, m.month).map((h) => <div key={h.id} className="alert ok" style={{ display: 'block', fontSize: 13 }}>男子の会計係が {fmtDate(h.date)} に {yen(h.amount)} を渡しました。受け取ったら上のボタンを押してください。</div>)}
              {girls && m.unpaid > 0 && !pendingHandovers(full, m.month).length && <div className="muted" style={{ fontSize: 12 }}>男子の月謝がまだ {m.unpaid}家庭 未回収です。男子の会計係が全員の集金を記録すると押せるようになります。</div>}
            </li>
          );
        })}
      </ul>
      {girls && (
        <div className="stack" style={{ gap: 6, marginTop: months.length ? 10 : 0 }}>
          <b style={{ fontSize: 14 }}>{months.length ? '上にない月・金額で預かったとき' : '男子から月謝を受け取ったら、月と金額を入れて押してください'}</b>
          <div className="row" style={{ flexWrap: 'nowrap', gap: 8 }}>
            <Field label="何月分">
              <input type="month" value={freeMonth} onChange={(e) => e.target.value && setFreeMonth(e.target.value)} />
            </Field>
            <Field label="受け取った金額（円）">
              <NumInput value={freeAmt} placeholder="金額" onChange={setFreeAmt} onClear={() => setFreeAmt(undefined)} />
            </Field>
          </div>
          <button
            className="btn ok"
            disabled={!(freeAmt && freeAmt > 0)}
            onClick={() => {
              update((x) => void receiveBoysFees(x, freeMonth, freeAmt ?? 0, props.date), `${Number(freeMonth.slice(5))}月分 男子の月謝 ${yen(freeAmt ?? 0)} を預かりました`);
              setFreeAmt(undefined);
            }}
          >
            📥 男子から預かった{Number(freeMonth.slice(5))}月分 {freeAmt ? `${yen(freeAmt)} ` : ""}を出納帳に入れる
          </button>
        </div>
      )}
      <div className="muted">{girls ? '預かった月謝は女子の現金残高に入金として記録されます（出納帳の科目「月謝預かり（男子から）」）。' : '男子の会計係は、ここでは何も押しません。全員の集金を記録したら、月謝袋のお金を女子の会計係に渡してください。女子の会計係が「男子から預かった〇月分 を出納帳に入れる」を押すと、ここに「✓ 預かり」と出ます。'}</div>
    </Card>
  );
}

/** 月謝の集金記録がある家庭（削除すると記録が消えるため削除しない） */
function hasCollections(d: AppData, householdId: string) {
  return d.bills.some((b) => b.householdId === householdId && b.collections.length > 0);
}

const feeTableOf = (d: AppData) => ({ g56: 5000, g34: 4000, g12: 3000, k: 0, ...d.settings.feeByGrade });

/** 入部時の入会金・スポーツ保険の受け取り確認 */
function JoinCard(props: { date: string }) {
  const { data: d, update } = useStore();
  const due = joinDue(d);
  const done = d.households.flatMap((h) => h.children.filter((c) => c.joinPending && c.entry && c.insurance).map((c) => ({ h, c })));
  if (!due.length) return null; // 全員受け取ったら表示しない
  return (
    <Card title={`🆕 入部時の受け取り${due.length ? `（未受取 ${due.length}人）` : ''}`}>
      <ul className="list">
        {due.map(({ h, c }) => (
          <li key={c.id} style={{ display: 'block' }}>
            <div className="title">{c.name} <span className="meta">{h.name}・{h.guardian}</span></div>
            <div className="grid2" style={{ marginTop: 6 }}>
            {(['entry', 'insurance'] as const).map((k) =>
              c[k] ? (
                <button key={k} className="chip ok" style={{ minHeight: 40, borderRadius: 10 }} onClick={() => confirm(`${c.name}さんの${JOIN_LABEL[k]}の受け取りを取り消しますか？`) && update((x) => cancelJoin(x, h.id, c.id, k), '取り消しました')}>
                  ✓ {JOIN_LABEL[k]}
                </button>
              ) : (
                <button key={k} className="btn small ok" onClick={() => update((x) => collectJoin(x, h.id, c.id, k, props.date), `${c.name}さん ${JOIN_LABEL[k]} ${yen(joinAmount(d.settings, k))} 受け取りました`)}>
                  {JOIN_LABEL[k]} {yen(joinAmount(d.settings, k))}
                </button>
              ),
            )}
            </div>
          </li>
        ))}
      </ul>
      {done.length > 0 && <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>受け取り済み: {done.map(({ c }) => c.name).join('、')}</div>}
      <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>名簿で「新しく入部」にチェックした選手が出ます。{joinToCash(d) ? '受け取ると現金残高に入ります。' : '月謝と同じく、受け取りのチェックだけです（現金残高には入りません）。'}</div>
    </Card>
  );
}

/** 男子: 月謝の画面の集計のすぐ下。全員の集金が済むと「女子の会計係に渡す」が押せる */
function HandOverBar(props: { month: string; date: string }) {
  const { full, update } = useStore();
  const m = boysFeeMonths(full).find((x) => x.month === props.month);
  if (!m) return null;
  const mon = Number(props.month.slice(5));
  const handed = pendingHandovers(full, props.month);
  const received = m.transferred > 0 && m.rest <= 0;
  return (
    <div className="card" style={{ padding: 12 }}>
      {received ? (
        <div className="alert ok" style={{ display: 'block', margin: 0, fontSize: 14 }}>✓ {mon}月分 {yen(m.transferred)} を女子の会計係が預かりました</div>
      ) : handed.length ? (
        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
          <div className="alert warn" style={{ display: 'block', flex: 1, margin: 0, fontSize: 14 }}>📤 {fmtDate(handed[0].date)} に {yen(handed[0].amount)} を渡しました（女子の会計係の確認待ち）</div>
          <button className="btn small" onClick={() => confirm('「渡した」を取り消しますか？') && update((x) => void (x.feeHandovers = (x.feeHandovers ?? []).filter((h) => h.id !== handed[0].id)), '取り消しました')}>取消</button>
        </div>
      ) : (
        <>
          <button
            className="btn primary block"
            disabled={m.unpaid > 0 || m.rest <= 0}
            onClick={() => confirm(`${mon}月分の月謝 ${yen(m.rest)} を女子の会計係に渡しますか？`) && update((x) => void handOverBoysFees(x, props.month, props.date), `${mon}月分 ${yen(m.rest)} を女子の会計係に渡しました`)}
          >
            📤 女子の会計係に渡す（{mon}月分 {yen(m.rest)}）
          </button>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{m.unpaid > 0 ? `全員の受け取りが済むと押せます（未回収 ${m.unpaid}家庭）` : '全員分そろいました。お金を渡したら押してください。'}</div>
        </>
      )}
    </div>
  );
}
