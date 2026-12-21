import { useState } from 'react';
import { useStore } from '../store';
import { Amt, Card, Field, Modal, NumInput, Review, Seg, TopBar, go, useRecordDate } from '../components/ui';
import { nextReceiptNo } from '../lib/receipts';
import { KIND_CHOICES, KIND_LABEL, kindOf, fareBalance, tollYen, actLabel, addDuty, calcGas, collectFare, dayTitle, defaultFare, driverBase, driverFare, carFare, perCarMode, duplicateIssues, fareNotice, fareStats, handPrep, editPrep, unhandPrep, newActivity, payDriver, riderFare, ROLE_SHORT, syncDriverPayments } from '../lib/day';
import { FUNDING, CATEGORY, prepGroups, settlePrep } from '../lib/expense';
import { voidTx } from '../lib/ledger';
import { dayLabel } from '../lib/holidays';
import { compact } from '../lib/carParser';
import type { ActKind, Activity, AppData, DayPage as Day, DriverPayment, GasCalc, Role } from '../lib/types';
import { newCamp } from '../lib/camp';
import { CampSections } from './Camps';
import { fmtDate, uid, yen } from '../lib/util';

type ActMut = (fn: (a: Activity, day: Day, all: AppData) => void, msg?: string) => boolean;

/** 活動日の一覧ページ（活動ごとに別ページへ） */
export function DayPage(props: { id: string }) {
  const { data: d, update, toast } = useStore();
  const day = d.days.find((x) => x.id === props.id);
  if (!day) return <TopBar title="会計ページが見つかりません" back="/days" />;
  const mutDay = (fn: (x: Day) => void, msg?: string) => update((x) => fn(x.days.find((y) => y.id === day.id)!), msg);
  const linkedTx = d.txs.some((t) => !t.voided && t.related?.kind === 'day' && t.related.id === day.id);
  const addAct = () => {
    const a = newActivity();
    if (mutDay((x) => void x.activities.push(a), '活動を追加しました')) go(`/day/${day.id}/${a.id}`);
  };
  return (
    <>
      <TopBar title={`${fmtDate(day.date)} ${dayLabel(day.date)}`} back="/days" />
      <main>
        <Review items={day.review} onClear={(i) => mutDay((x) => void x.review.splice(i, 1))} />
        <Card title="この日の活動" right={<button className="btn small primary" onClick={addAct}>＋ 活動を追加</button>}>
          {day.activities.length === 0 && <div className="empty">活動がありません</div>}
          <ul className="list">
            {day.activities.map((a) => {
              const st = fareStats(d.settings, a);
              const todo = st.unpaid.length + a.duties.filter((x) => !x.cancelled && !x.handedTxId).length + a.driverPay.payments.filter((p) => !p.txId).length;
              return (
                <li key={a.id} onClick={() => go(`/day/${day.id}/${a.id}`)} style={{ cursor: 'pointer' }}>
                  <div className="main">
                    <div className="title">{actLabel(a)}</div>
                    <div className="meta">
                      {a.venue || '会場未設定'}・当番 {a.duties.filter((x) => !x.cancelled).map((x) => x.name).join('、') || 'なし'}
                      {a.cars.length > 0 && `・車${a.cars.length}台`} {todo > 0 ? <span className="chip info">未処理{todo}</span> : <span className="chip ok">完了</span>}
                    </div>
                  </div>
                  <span className="muted">›</span>
                </li>
              );
            })}
          </ul>
          <div className="muted">活動ごとに、当番・配車・交通費・運転手への支払い・経費を別のページで管理します。</div>
        </Card>
        <Card title="日付とメモ">
          <div className="stack">
            <Field label="日付">
              <input type="date" value={day.date} onChange={(e) => e.target.value && mutDay((x) => void (x.date = e.target.value))} />
            </Field>
            <textarea value={day.notes ?? ''} placeholder="メモ" onChange={(e) => mutDay((x) => void (x.notes = e.target.value))} style={{ minHeight: 70 }} />
            <details>
              <summary className="muted">変更履歴（{day.history.length}）</summary>
              {day.history.map((h, i) => (
                <div key={i} className="muted">
                  {new Date(h.at).toLocaleString('ja-JP')} {h.text}
                </div>
              ))}
            </details>
          </div>
        </Card>
        <button
          className="btn danger"
          onClick={() => {
            if (linkedTx) return toast({ text: '集金・支払いの記録がある日は削除できません（出納帳で取り消してから）', err: true });
            if (!confirm(`${fmtDate(day.date)} ${dayTitle(day)} をすべて削除しますか？`)) return;
            if (update((x) => void ((x.days = x.days.filter((y) => y.id !== day.id)), x.expenses.forEach((e) => e.dayId === day.id && (delete e.dayId, delete e.activityId))), '削除しました')) go('/days');
          }}
        >
          この日をすべて削除
        </button>
      </main>
    </>
  );
}

/** 活動（チーム）ごとの会計ページ */
export function ActivityPage(props: { dayId: string; actId: string }) {
  const { data: d, update } = useStore();
  const [date, , dateBar] = useRecordDate();
  const day = d.days.find((x) => x.id === props.dayId);
  const act = day?.activities.find((a) => a.id === props.actId);
  if (!day || !act) return <TopBar title="活動が見つかりません" back="/days" />;
  const single = day.activities.length === 1;
  const mutDay = (fn: (x: Day, all: AppData) => void, msg?: string) =>
    update((x) => {
      const dd = x.days.find((y) => y.id === day.id)!;
      fn(dd, x);
      dd.activities.forEach(syncDriverPayments);
    }, msg);
  // この活動の経費（活動の指定が無い古い経費は、活動が1つの日だけ表示）
  const exps = d.expenses.filter((e) => !e.campId && e.dayId === day.id && (e.activityId === act.id || (!e.activityId && single))); // 合宿の【部費から】は合宿の欄に出す
  const people = new Set(act.duties.map((x) => compact(x.name)));
  const groups = prepGroups(d).filter((g) => g.dayId === day.id && (single || people.has(compact(g.person))));
  const canDelete = !d.txs.some((t) => !t.voided && (t.related?.activityId === act.id || (!!act.campId && t.related?.kind === 'camp' && t.related.id === act.campId))) && !act.duties.some((x) => x.handedTxId);

  return (
    <>
      <TopBar title={`${fmtDate(day.date)} ${actLabel(act)}`} back={single ? '/days' : `/day/${day.id}`} />
      <main>
        {dateBar}
        {!single && (
          <div className="row">
            {day.activities.map((a) => (
              <a key={a.id} className={`chip ${a.id === act.id ? 'info' : ''}`} href={`#/day/${day.id}/${a.id}`} style={{ fontSize: 13, padding: '6px 12px', textDecoration: 'none' }}>
                {actLabel(a)}
              </a>
            ))}
            <a className="chip" href={`#/day/${day.id}`} style={{ fontSize: 13, padding: '6px 12px', textDecoration: 'none' }}>
              この日の一覧
            </a>
          </div>
        )}
        <Review items={day.review} onClear={(i) => mutDay((x) => void x.review.splice(i, 1))} />
        <ActivitySection
          day={day}
          act={act}
          date={date}
          canDelete={canDelete}
          mut={(fn, msg) => mutDay((x, all) => fn(x.activities.find((y) => y.id === act.id)!, x, all), msg)}
          onDelete={() => {
            if (!confirm(`「${actLabel(act)}」を削除しますか？`)) return;
            if (mutDay((x, all) => { x.activities = x.activities.filter((y) => y.id !== act.id); if (act.campId) all.camps = (all.camps ?? []).filter((c) => c.id !== act.campId); }, '削除しました')) go(single ? '/days' : `/day/${day.id}`);
          }}
        />

        <Card title="🧾 経費・準備金の精算" right={<a className="btn small" href={`#/expense/new?day=${day.id}&act=${act.id}`}>＋経費</a>}>
          {exps.length === 0 ? (
            <div className="empty">この活動に関連付けた経費はありません</div>
          ) : (
            <div className="alert info" style={{ display: 'block' }}>
              この活動の経費：<b>{exps.length}件</b>（合計 <b>{yen(exps.reduce((a, e) => a + e.amount, 0))}</b>）。経費のタブで入れた分もここに出ます。<b>入れる前に、下の一覧に同じ物がないか確認してください。</b>
            </div>
          )}
          <ul className="list">
            {exps.map((e) => (
              <li key={e.id} onClick={() => go(`/expense/${e.id}`)} style={{ cursor: 'pointer' }}>
                <div className="main">
                  <div className="title">
                    {e.purchaser}：{e.items || CATEGORY[e.category]}
                  </div>
                  <div className="meta">
                    {fmtDate(e.date)}購入・{CATEGORY[e.category]}・{FUNDING[e.funding]} {e.receiptIds.length > 0 && '📎'}
                  </div>
                </div>
                <Amt v={e.amount} />
              </li>
            ))}
          </ul>
          {groups.length > 0 && (
            <>
              <h3>準備金の差額精算</h3>
              <ul className="list">
                {groups.map((g) => (
                  <li key={g.person}>
                    <div className="main">
                      <div className="title">{g.person}</div>
                      <div className="meta">
                        渡し {yen(g.handed)} − 購入 {yen(g.spent)} → {g.remaining > 0 ? `${yen(g.remaining)} を支払う` : g.remaining < 0 ? `${yen(-g.remaining)} を返してもらう` : '差額なし'}
                        {g.settledDiff !== 0 ? `（精算済み ${yen(Math.abs(g.settledDiff))}）` : ''}
                      </div>
                    </div>
                    {g.settled ? (
                      <button
                        className="chip ok"
                        title="押すと精算を取り消します"
                        onClick={() => {
                          const same = (x: { dayId: string; person: string }) => x.dayId === day.id && x.person.replace(/\s+/g, '') === g.person.replace(/\s+/g, '');
                          if (confirm(`${g.person} さんの準備金の精算を取り消して「未精算」に戻しますか？\n出納帳には取り消しの記録が残ります。`))
                            update((x) => {
                              for (const ps of x.prepSettlements.filter(same)) if (ps.txId) voidTx(x, ps.txId, '準備金の精算の取り消し（押し間違い）');
                              x.prepSettlements = x.prepSettlements.filter((ps) => !same(ps));
                            }, `${g.person} さんの精算を取り消しました`);
                        }}
                      >
                        精算済
                      </button>
                    ) : (
                      <button
                        className="pay"
                        onClick={() => {
                          if (g.spent === 0 && !confirm(`${g.person} さんの経費（レシート）が未登録です。購入0円として精算しますか？`)) return;
                          update((x) => settlePrep(x, day.id, g.person, date), '差額を精算しました');
                        }}
                      >
                        精算
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
        {single && (
          <button className="btn" onClick={() => {
            const a = newActivity();
            if (mutDay((x) => void x.activities.push(a), '活動を追加しました')) go(`/day/${day.id}/${a.id}`);
          }}>
            ＋ この日に別の活動を追加
          </button>
        )}
      </main>
    </>
  );
}

function ActivitySection(props: { day: Day; act: Activity; date: string; mut: ActMut; canDelete: boolean; onDelete: () => void }) {
  const { data: d, update } = useStore();
  const { day, act: a, date, mut } = props;
  const s = d.settings;
  const [newDuty, setNewDuty] = useState('');
  const withUndo = (label: string, run: (x: AppData) => string) => {
    let txId = '';
    update(
      (x) => {
        txId = run(x);
      },
      () => ({ text: label, undo: () => update((x) => voidTx(x, txId, '入力直後の取り消し'), '取り消しました') }),
    );
  };
  const st = fareStats(s, a);
  // 高速なし（集金0円）で集金記録もなければ、配車欄は名前と分類だけにする
  const noCollect = a.usesHighway === false && st.expected === 0 && !a.cars.some((c) => c.riders.some((r) => r.txId));
  const base = driverBase(a);
  const perCar = perCarMode(d);
  const [editDuty, setEditDuty] = useState<string | null>(null);
  const dup = duplicateIssues(a.cars);
  // 同じ日に活動が1つだけなら見出しに活動名を繰り返さない
  const suffix = day.activities.length > 1 ? `（${actLabel(a)}）` : '';
  const kind = kindOf(a);
  const setKind = (k: ActKind) => {
    if (k === kindOf(a) && a.kind) return;
    if (a.kind === 'camp' || (a.campId && k !== 'camp')) {
      const has = a.campId && d.txs.some((t) => !t.voided && t.related?.kind === 'camp' && t.related.id === a.campId);
      if (has) return alert('合宿費の集金や支払いが記録されているため、種類を変えられません（先に出納帳で取り消してください）');
    }
    mut((x, _day, all) => {
      x.kind = k;
      if (k === 'camp') {
        if (!x.campId || !all.camps?.some((c) => c.id === x.campId)) {
          const c = newCamp(x.name, day.date);
          c.venue = x.venue;
          all.camps = [...(all.camps ?? []), c];
          x.campId = c.id;
        }
      } else if (x.campId) {
        all.camps = (all.camps ?? []).filter((c) => c.id !== x.campId);
        delete x.campId;
      }
    }, k === 'camp' ? '合宿にしました。下に合宿費の欄が出ます' : `種類を「${KIND_LABEL[k]}」にしました`);
  };
  const add = () => {
    if (mut((x) => addDuty(x, newDuty, s.prepDefault), `${newDuty} を当番に登録しました`)) setNewDuty('');
  };

  return (
    <section className="stack" id={`act-${a.id}`} style={{ scrollMarginTop: 70 }}>
      <Card title={`🏐 ${actLabel(a)}`} right={props.canDelete && <button className="btn small danger" onClick={props.onDelete}>削除</button>}>
        <div className="row compact-row">
          <Field label="活動名">
            <input type="text" value={a.name} className={!a.name || a.name.includes('要確認') ? 'needs' : ''} onChange={(e) => mut((x, _day, all) => { x.name = e.target.value; const c = all.camps?.find((y) => y.id === x.campId); if (c) c.name = x.name; })} />
          </Field>
          <Field label="会場">
            <input type="text" value={a.venue} className={a.venue.includes('要確認') ? 'needs' : ''} onChange={(e) => mut((x) => void (x.venue = e.target.value))} />
          </Field>
        </div>
        <div className="field" style={{ marginTop: 8 }}>
          種類
          <div className="kind-seg">
            {KIND_CHOICES.map((k) => (
              <button key={k} type="button" className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
          {!a.kind && kind && <span className="muted" style={{ fontSize: 12 }}>活動名から「{KIND_LABEL[kind]}」と判断しています。違うときは選び直してください。</span>}
        </div>
      </Card>
      {a.kind === 'camp' && a.campId && <CampSections id={a.campId} date={props.date} embedded />}

      {editDuty && (() => {
        const du = a.duties.find((x) => x.id === editDuty);
        if (!du) return null;
        return <PrepEditModal key={du.id} dayId={day.id} act={a} dutyId={du.id} onClose={() => setEditDuty(null)} />;
      })()}
      <Card title={`🙋 当番と準備金${suffix}`}>
        <ul className="list">
          {a.duties.map((du) => (
            <li key={du.id} className="duty-row" style={{ opacity: du.cancelled ? 0.55 : 1 }}>
              <input type="text" value={du.name} className={!du.name || du.name.includes('要確認') ? 'needs' : ''} style={{ flex: 1, minWidth: '5em' }} disabled={!!du.handedTxId} onChange={(e) => mut((x) => void (x.duties.find((y) => y.id === du.id)!.name = e.target.value))} />
              <div style={{ width: 96, flex: 'none' }}>
                {du.handedTxId ? (
                  <Amt v={d.txs.find((t) => t.id === du.handedTxId)?.amount ?? 0} />
                ) : (
                  <div className={du.amount === null ? 'needs' : ''} style={{ borderRadius: 10 }}>
                    <NumInput value={du.amount ?? undefined} placeholder="金額" onChange={(n) => mut((x) => void (x.duties.find((y) => y.id === du.id)!.amount = n))} onClear={() => mut((x) => void (x.duties.find((y) => y.id === du.id)!.amount = null))} />
                  </div>
                )}
              </div>
              {du.cancelled ? (
                <button className="btn small" onClick={() => mut((x) => void (x.duties.find((y) => y.id === du.id)!.cancelled = false))}>
                  取消を戻す
                </button>
              ) : du.handedTxId ? (
                <>
                  <span className="chip ok">渡し済 {fmtDate(d.txs.find((t) => t.id === du.handedTxId)?.date)}</span>
                  <button className="btn small" onClick={() => setEditDuty(du.id)}>修正</button>
                </>
              ) : (
                <>
                  <button className="pay" onClick={() => withUndo(`${du.name} に準備金を渡しました`, (x) => handPrep(x, day.id, a.id, du.id, date).id)}>
                    渡した
                  </button>
                  <button
                    className="btn small"
                    onClick={() => (du.name ? mut((x) => void (x.duties.find((y) => y.id === du.id)!.cancelled = true), '取消にしました') : mut((x) => void (x.duties = x.duties.filter((y) => y.id !== du.id))))}
                  >
                    取消
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        {/* 当番は基本1人。いない（または取消した）ときだけ入力欄を出す */}
        {a.duties.every((x) => x.cancelled) && (
        <form
          className="duty-row"
          style={{ marginTop: a.duties.length ? 8 : 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input type="text" value={newDuty} placeholder="当番の名前（例: 田中母）" style={{ flex: 1, minWidth: 0 }} onChange={(e) => setNewDuty(e.target.value)} enterKeyHint="done" />
          <button className="btn small primary" type="submit" disabled={!newDuty.trim()}>
            登録
          </button>
        </form>
        )}
        {/* 手土産: 準備したかどうかだけを記録。練習・合宿では表示しない */}
        {kind !== 'practice' && kind !== 'camp' && (
          <div className="duty-row" style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--line)' }}>
            <span style={{ flex: 1 }}>🎁 手土産</span>
            {a.giftHanded || a.giftNone ? (
              <>
                <span className={`chip ${a.giftHanded ? 'ok' : ''}`}>{a.giftHanded ? '準備した ✓' : 'なし'}</span>
                <button className="btn small" onClick={() => mut((x) => void ((x.giftHanded = false), (x.giftNone = false)))}>
                  取消
                </button>
              </>
            ) : (
              <>
                <button className="pay" onClick={() => mut((x) => void (x.giftHanded = true))}>
                  準備した
                </button>
                <button className="btn small" onClick={() => mut((x) => void (x.giftNone = true))}>
                  なし
                </button>
              </>
            )}
          </div>
        )}
      </Card>

      <Card title={`🚗 配車と交通費${suffix}`} right={<a className="btn small" href={`#/day/${day.id}/${a.id}/cars`}>配車表を取り込む</a>}>
        <div className="stack">
          <div>
            <div className="muted" style={{ marginBottom: 4 }}>高速道路の利用</div>
            <Seg<'yes' | 'no' | 'unknown'> value={a.usesHighway === null ? 'unknown' : a.usesHighway ? 'yes' : 'no'} onChange={(v) => mut((x) => void (x.usesHighway = v === 'unknown' ? null : v === 'yes'))} options={[['yes', 'あり'], ['no', 'なし'], ['unknown', '要確認']]} />
            <div className="muted" style={{ marginTop: 4 }}>
              {a.usesHighway === null ? '⚠️ 高速利用が未確認のため集金額は未確定です' : a.usesHighway ? `選手 ${yen(s.fareHighwayPlayer)}・帯同保護者 ${yen(s.fareHighwayParent)}・運転手 ${yen(s.fareDriver)}` : s.fareNoHighway > 0 ? `高速なし: 集金 ${yen(s.fareNoHighway)}` : '高速なし: 集金はありません（運転手への支払いのみ）'}。
            </div>
          </div>
          {a.usesHighway === true && <FareNotice text={fareNotice(s, day.date, a, d.side ?? 'boys')} />}
          {a.cars.length > 0 && !noCollect && (
            <div className="grid2">
              <div className="card stat">
                <div className="label">集金済み</div>
                <div className="val in">{yen(st.got)}</div>
                <div className="muted">予定 {yen(st.expected)}</div>
              </div>
              <div className="card stat">
                <div className="label">未集金 {st.unpaid.length}名</div>
                <div className="val out">{yen(st.expected - st.got)}</div>
                {st.unknown.length > 0 && <div className="chip warn">金額要確認 {st.unknown.length}名</div>}
              </div>
            </div>
          )}
          {dup.map((m) => (
            <div key={m} className="alert bad">⚠️ {m}（どちらかを削除してください）</div>
          ))}
          {a.cars.length === 0 && <div className="muted">配車は未登録です（遠征の場合は「配車表を取り込む」からLINEの文章を貼り付け）。</div>}
          {a.cars.map((car) => (
            <div className="car" key={car.id}>
              <div className="car-head">
                <input type="text" value={car.name} style={{ flex: 1, fontWeight: 700 }} onChange={(e) => mut((x) => void (x.cars.find((c) => c.id === car.id)!.name = e.target.value))} aria-label="車の名前" />
                {a.driverPay.refCarId === car.id && <span className="chip info">基準車両</span>}
                {car.selfDrive && <span className="chip">自車・交通費なし</span>}
                <button className="btn small danger" disabled={car.riders.some((r) => r.txId)} onClick={() => confirm(`${car.name} を削除しますか？`) && mut((x) => void (x.cars = x.cars.filter((c) => c.id !== car.id)))}>
                  削除
                </button>
              </div>
              {car.riders.map((r) => {
                const fare = riderFare(s, a, r);
                const setR = (fn: (y: typeof r) => void) => mut((x) => fn(x.cars.find((c) => c.id === car.id)!.riders.find((y) => y.id === r.id)!));
                return (
                  <div className={`rider compact${noCollect ? ' simple-row' : ' fare-row'}`} key={r.id}>
                    <input type="text" className="nm" value={r.name} disabled={!!r.txId} onChange={(e) => setR((y) => void (y.name = e.target.value))} />
                    <select value={r.role} disabled={!!r.txId} className={`role ${r.role === 'other' ? 'needs' : ''}`} onChange={(e) => setR((y) => void (y.role = e.target.value as Role))}>
                      {(Object.keys(ROLE_SHORT) as Role[]).map((k) => (
                        <option key={k} value={k}>
                          {ROLE_SHORT[k]}
                        </option>
                      ))}
                    </select>
                    {!noCollect && (
                    <div className="amt-in" title="個別の金額（空欄で規定額）">
                      <NumInput value={r.amountOverride} placeholder={defaultFare(s, a, r.role) === null ? '要確認' : String(defaultFare(s, a, r.role))} onChange={(n) => setR((y) => void (y.amountOverride = n))} onClear={() => setR((y) => void delete y.amountOverride)} />
                    </div>
                    )}
                    {noCollect ? null : r.txId ? (
                      <button
                        className="chip ok act"
                        title={`集金済 ${fmtDate(d.txs.find((t) => t.id === r.txId)?.date)}（押すと取り消し）`}
                        onClick={() => {
                          const t = d.txs.find((x) => x.id === r.txId);
                          if (confirm(`${r.name} の集金（${yen(t?.amount ?? 0)}）を取り消して「未集金」に戻しますか？\n出納帳には取り消しの記録が残ります。`))
                            update((x) => voidTx(x, r.txId!, '集金の取り消し（押し間違い）'), `${r.name} の集金を取り消しました`);
                        }}
                      >
                        済
                      </button>
                    ) : fare === null ? (
                      <span className="chip warn act">確認</span>
                    ) : fare > 0 ? (
                      <button className="pay act" onClick={() => withUndo(`${r.name} から ${yen(fare)} 集金しました`, (x) => collectFare(x, day.id, a.id, r.id, date).id)}>
                        集金
                      </button>
                    ) : (
                      <span className="chip act">0円</span>
                    )}
                    {r.txId ? (
                      <span className="icon-slot" aria-hidden />
                    ) : (
                      <button className="icon-btn" aria-label="削除" onClick={() => mut((x) => void (x.cars.find((c) => c.id === car.id)!.riders = x.cars.find((c) => c.id === car.id)!.riders.filter((y) => y.id !== r.id)))}>
                        🗑
                      </button>
                    )}
                  </div>
                );
              })}
              <button className="btn small" style={{ marginTop: 6 }} onClick={() => mut((x) => void x.cars.find((c) => c.id === car.id)!.riders.push({ id: uid('r_'), name: '', role: 'player' }))}>
                ＋ メンバー
              </button>
            </div>
          ))}
          <button className="btn" onClick={() => mut((x) => void x.cars.push({ id: uid('car_'), name: `車${x.cars.length + 1}`, riders: [{ id: uid('r_'), name: '', role: 'driver' }] }))}>
            ＋ 車を追加
          </button>
        </div>
      </Card>


      {a.cars.length > 0 && (
        <Card title={`⛽ 運転手への交通費${suffix}（遠征後に現金で）`}>
          <div className="stack">
            {perCar ? (
              <div className="alert info" style={{ display: 'block' }}>
                <b>車ごとに計算</b>：運転手ごとに走った距離（片道）を入れると、ガソリン代を「距離 × 2（往復）÷ 燃費 {s.gasKmPerL}km/L × {s.gasPricePerL}円/L」で計算し、10円単位に切り上げます。高速代も車ごとに入れてください。
              </div>
            ) : (
              <>
            <Field label={`基準車両（${s.referencePerson}さんが乗った車）`}>
              <select value={a.driverPay.refCarId ?? ''} className={a.driverPay.refCarId ? '' : 'needs'} disabled={a.driverPay.confirmed} onChange={(e) => mut((x) => void (x.driverPay.refCarId = e.target.value || undefined))}>
                <option value="">要確認（選んでください）</option>
                {a.cars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <GasCalculator act={a} disabled={a.driverPay.confirmed} onApply={(c) => mut((x) => void ((x.driverPay.gasYen = c.result), (x.driverPay.gasCalc = c)), 'ガソリン代に計算結果を入れました')} onDistance={(km, rt) => mut((x) => void ((x.driverPay.distanceKm = km), (x.driverPay.roundTrip = rt)))} />
            <div className="row">
              <Field label="ガソリン代（円）">
                <NumInput
                  value={a.driverPay.gasYen}
                  disabled={a.driverPay.confirmed}
                  onChange={(n) => mut((x) => void ((x.driverPay.gasYen = n), (x.driverPay.gasCalc = undefined)))}
                  onClear={() => mut((x) => void ((x.driverPay.gasYen = undefined), (x.driverPay.gasCalc = undefined)))}
                />
              </Field>
              <Field label="往復高速代（円）">
                {a.usesHighway === false ? (
                  <input type="text" value="高速なし（0円）" disabled />
                ) : (
                  <NumInput
                    value={a.driverPay.tollRoundTripYen}
                    placeholder="0"
                    disabled={a.driverPay.confirmed}
                    onChange={(n) => mut((x) => void (x.driverPay.tollRoundTripYen = n))}
                    onClear={() => mut((x) => void (x.driverPay.tollRoundTripYen = undefined))}
                  />
                )}
              </Field>
            </div>
            {a.driverPay.confirmed && <div className="muted">金額を直すときは「確定解除」を押してから入力してください。</div>}
            {a.driverPay.gasCalc && (
              <div className="muted">
                計算: {a.driverPay.gasCalc.totalKm}km（{a.driverPay.gasCalc.roundTrip ? '往復' : '片道'}）÷ {a.driverPay.gasCalc.kmPerL}km/L × {a.driverPay.gasCalc.pricePerL}円/L = {a.driverPay.gasCalc.exact !== undefined && a.driverPay.gasCalc.exact !== a.driverPay.gasCalc.result ? `${yen(a.driverPay.gasCalc.exact)} → 10円単位に切り上げ ` : ''}{yen(a.driverPay.gasCalc.result)}
              </div>
            )}
            {a.driverPay.confirmed ? (
              <div className="row">
                <div className="alert info" style={{ flex: 1 }}>
                  確定: 1人あたり {yen(base ?? 0)}（ガソリン {yen(a.driverPay.gasYen)} ＋ 高速 {a.usesHighway === false ? 'なし 0円' : yen(tollYen(a))}）
                </div>
                <button className="btn small" disabled={a.driverPay.payments.some((p) => p.txId)} onClick={() => mut((x) => void (x.driverPay.confirmed = false))}>
                  確定解除
                </button>
              </div>
            ) : (
              <button className="btn primary" disabled={a.driverPay.gasYen === undefined || !a.driverPay.refCarId} onClick={() => mut((x) => void (x.driverPay.confirmed = true), 'ガソリン代・高速代を確定しました')}>
                基準車両の金額を確定
              </button>
            )}
              </>
            )}
            <ul className="list">
              <li className="muted" style={{ borderTop: 0 }}>{perCar ? 'ガソリン代・高速代・' : ''}P代（駐車代）は運転手ごとに入力し、交通費と一緒に支払います。支払後に直すときは、出納帳でその支払いを取り消してから入力し直してください。</li>
              {a.driverPay.payments.map((p) => {
                const fare = driverFare(a, p, perCar);
                const parking = p.parkingYen ?? 0;
                const total = fare === null ? null : fare + parking;
                const paidTx = d.txs.find((t) => t.id === p.txId);
                const parkTx = d.txs.find((t) => t.id === p.parkingTxId);
                const setP = (fn: (y: typeof p) => void) => mut((x) => fn(x.driverPay.payments.find((y) => y.id === p.id)!));
                return (
                  <li key={p.id} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                    <div>
                      <div className="title">{p.driverName}</div>
                      {perCar ? (
                        <CarFareFields act={a} p={p} disabled={!!p.txId} onChange={setP} />
                      ) : (
                      <>
                      <div className="meta">
                        {p.amountOverride !== undefined ? '交通費（個別）' : p.tollOverride !== undefined && a.usesHighway !== false ? `交通費（高速代だけ個別 ${yen(p.tollOverride)}）` : '交通費は基準車両と同額'}・<b>{fare === null ? '未確定' : yen(fare)}</b>
                      </div>
                      {a.usesHighway !== false && p.amountOverride === undefined && (
                        <label className="row" style={{ flexWrap: 'nowrap', gap: 6, marginTop: 4, fontSize: 13 }}>
                          <span style={{ whiteSpace: 'nowrap' }}>🛣 高速代（軽自動車など違うとき）</span>
                          <span style={{ width: 90 }}>
                            <NumInput value={p.tollOverride} placeholder={String(tollYen(a))} disabled={!!p.txId} onChange={(n) => setP((y) => void (y.tollOverride = Math.max(0, Math.round(n))))} onClear={() => setP((y) => void delete y.tollOverride)} />
                          </span>
                          <span>円</span>
                        </label>
                      )}
                      </>
                      )}
                    </div>
                    <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-end', gap: 10 }}>
                      <label className="field" style={{ flex: '1 1 0', minWidth: 0 }}>
                        🅿️ P代（円）
                        <NumInput
                          value={p.parkingYen}
                          placeholder="0"
                          disabled={!!p.txId}
                          onChange={(n) =>
                            mut((x, dd, all) => {
                              const y = x.driverPay.payments.find((z) => z.id === p.id)!;
                              y.parkingYen = n;
                              // P代のレシートにも番号を付ける（ノートに貼る番号）
                              if (n > 0 && !y.parkingReceiptNo) y.parkingReceiptNo = nextReceiptNo(all, dd.date);
                            })
                          }
                          onClear={() => setP((y) => void (delete y.parkingYen, delete y.parkingReceiptNo))}
                        />
                        {parking <= 0 && !p.txId && <span className="muted" style={{ fontSize: 11 }}>入力すると領収書の番号が付きます</span>}
                        {parking > 0 && (
                          <span className="row" style={{ gap: 4, flexWrap: 'nowrap', marginTop: 4, color: 'var(--text)' }}>
                            <b style={{ whiteSpace: 'nowrap' }}>レシート No.</b>
                            <span style={{ width: 70 }}>
                              <NumInput value={p.parkingReceiptNo} onChange={(n) => setP((y) => void (y.parkingReceiptNo = Math.max(1, Math.round(n))))} onClear={() => setP((y) => void delete y.parkingReceiptNo)} />
                            </span>
                          </span>
                        )}
                      </label>
                      <div style={{ flex: '1 1 0', minWidth: 0 }}>
                        {paidTx ? (
                          <div className="pay done" style={{ width: '100%', minHeight: 56, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 4 }}>
                            <span style={{ fontSize: 12 }}>✓ 支払済 {fmtDate(paidTx.date)}</span>
                            <span style={{ fontSize: 18 }}>{yen(paidTx.amount)}</span>
                          </div>
                        ) : total === null ? (
                          <div className="chip warn" style={{ width: '100%', padding: '10px 4px', whiteSpace: 'normal' }}>{perCar ? '距離（ガソリン代）を入れると支払えます' : '金額を確定すると支払えます'}</div>
                        ) : (
                          <button
                            className="btn ok"
                            style={{ width: '100%', minHeight: 56, flexDirection: 'column', gap: 0, padding: 4 }}
                            onClick={() => withUndo(`${p.driverName} へ ${yen(total)} 支払いました`, (x) => payDriver(x, day.id, a.id, p.id, date).id)}
                          >
                            <span style={{ fontSize: 12, fontWeight: 600 }}>合計（タップで支払う）</span>
                            <span style={{ fontSize: 20 }}>{yen(total)}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {p.txId && (p.parkingIncluded ?? 0) > 0 && <div className="muted">うち P代 {yen(p.parkingIncluded)}</div>}
                    {parkTx && <span className="chip ok" style={{ alignSelf: 'flex-start' }}>P代 支払済 {fmtDate(parkTx.date)} {yen(parkTx.amount)}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        </Card>
      )}
      {(() => {
        const fb = fareBalance(d, a);
        if (fb.collected === 0 && fb.paid === 0 && !(fb.expectedIn > 0)) return null;
        const diff = fb.done ? fb.diff : fb.plannedDiff;
        return (
          <Card title={`📊 交通費の収支${suffix}`}>
            <table className="sum-table">
              <tbody>
                <tr><td>集めた交通費</td><td className="num">{yen(fb.collected)}<span className="muted">（予定 {yen(fb.expectedIn)}）</span></td></tr>
                <tr><td>運転手へ支払った交通費・P代</td><td className="num">{fb.paid ? "−" : ""}{yen(fb.paid)}{fb.plannedPay !== null && fb.plannedPay !== fb.paid && <span className="muted">（予定 {yen(fb.plannedPay)}）</span>}</td></tr>
                <tr><td><b>差額</b></td><td className="num"><b>{fb.diff < 0 ? '−' : ''}{yen(Math.abs(fb.diff))}</b></td></tr>
              </tbody>
            </table>
            {diff === null ? (
              <div className="muted" style={{ marginTop: 6 }}>運転手への金額が確定すると、余りか不足かを計算します。</div>
            ) : diff === 0 ? (
              <div className="alert ok" style={{ display: 'block', marginTop: 8 }}>過不足なし</div>
            ) : diff > 0 ? (
              <div className="alert ok" style={{ display: 'block', marginTop: 8 }}>{fb.done ? '' : '全員の集金・支払いが済むと '}余り <b>{yen(diff)}</b> → <b>部費へ</b></div>
            ) : (
              <div className="alert warn" style={{ display: 'block', marginTop: 8 }}>{fb.done ? '' : '全員の集金・支払いが済むと '}不足 <b>{yen(-diff)}</b> → <b>部費から</b></div>
            )}
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>現金は1つの財布のままです。遠征ごとに、交通費が余ったか足りなかったかを確認するための表示です。</div>
          </Card>
        );
      })()}
    </section>
  );
}

function GasCalculator(props: { act: Activity; disabled: boolean; onApply: (c: GasCalc) => void; onDistance: (km: number, roundTrip: boolean) => void }) {
  const { data: d, toast } = useStore();
  const p = props.act.driverPay;
  const [kmPerL, setKmPerL] = useState(p.gasCalc?.kmPerL ?? d.settings.gasKmPerL);
  const [price, setPrice] = useState(p.gasCalc?.pricePerL ?? d.settings.gasPricePerL);
  const rt = p.roundTrip ?? true;
  let res: ReturnType<typeof calcGas> | null = null;
  try {
    res = p.distanceKm ? calcGas(p.distanceKm, rt, kmPerL, price) : null;
  } catch {
    res = null;
  }
  return (
    <div className="car stack">
      <b>🧮 距離からガソリン代を計算</b>
      <div className="row">
        <Field label="遠征先までの距離（片道 km）">
          <NumInput value={p.distanceKm} step={0.1} onChange={(n) => props.onDistance(n, rt)} />
        </Field>
        <div style={{ alignSelf: 'flex-end', flex: 1 }}>
          <Seg value={rt ? 'rt' : 'ow'} onChange={(v) => props.onDistance(p.distanceKm ?? 0, v === 'rt')} options={[['rt', '往復'], ['ow', '片道']]} />
        </div>
      </div>
      <div className="row">
        <Field label="燃費（km/L）">
          <NumInput value={kmPerL} step={0.1} onChange={setKmPerL} />
        </Field>
        <Field label="ガソリン単価（円/L）">
          <NumInput value={price} step={0.1} onChange={setPrice} />
        </Field>
      </div>
      <div className="muted">
        初期値: 燃費 {d.settings.gasKmPerL}km/L（目安・要確認）、単価 {d.settings.gasPricePerL}円/L（{d.settings.gasPriceAsOf}）。設定画面で変更できます。
      </div>
      {res && (
        <div className="alert info">
          {res.totalKm}km ÷ {kmPerL}km/L × {price}円/L ＝ {res.exact !== res.result && <>{yen(res.exact)} → 10円単位に切り上げ </>}<b>{yen(res.result)}</b>
        </div>
      )}
      <button
        className="btn"
        disabled={props.disabled || !res}
        onClick={() => {
          if (!res) return toast({ text: '距離を入力してください', err: true });
          props.onApply({ ...res, at: new Date().toISOString() });
        }}
      >
        この金額をガソリン代に入れる
      </button>
    </div>
  );
}

/** 高速利用の集金お知らせ: 文章を確認・編集して、コピーまたはLINEで送る */
function FareNotice({ text }: { text: string }) {
  const { toast } = useStore();
  const [edited, setEdited] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const value = edited ?? text;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ text: 'コピーしました。LINEに貼り付けてください' });
    } catch {
      toast({ text: 'コピーできませんでした。文章を長押しして選択してください', err: true });
    }
  };
  if (!open)
    return (
      <button className="btn block" onClick={() => setOpen(true)}>
        📣 集金のお知らせ文（LINE用）を作る
      </button>
    );
  return (
    <div className="card" style={{ padding: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <b>📣 集金のお知らせ（LINE用）</b>
        <button className="btn small" onClick={() => setOpen(false)}>
          閉じる
        </button>
      </div>
      <textarea value={value} rows={9} onChange={(e) => setEdited(e.target.value)} style={{ width: '100%', fontSize: 16 }} />
      <div className="muted" style={{ margin: '4px 0 8px' }}>
        締切は活動日の前日、集金先は会計係（設定で変更）です。送る前に自由に書き換えられます。
        {edited !== null && (
          <button className="btn small" style={{ marginLeft: 6 }} onClick={() => setEdited(null)}>
            元に戻す
          </button>
        )}
      </div>
      <div className="row">
        <button className="btn primary" style={{ flex: 1 }} onClick={copy}>
          📋 コピー
        </button>
        <a className="btn" style={{ flex: 1, textAlign: 'center' }} href={`https://line.me/R/share?text=${encodeURIComponent(value)}`} target="_blank" rel="noopener noreferrer">
          LINEで送る
        </a>
      </div>
    </div>
  );
}

/** 車ごとに計算するときの、運転手1人分の距離・ガソリン代・高速代 */
function CarFareFields(props: { act: Activity; p: DriverPayment; disabled: boolean; onChange: (fn: (y: DriverPayment) => void) => void }) {
  const { data: d } = useStore();
  const { act, p, disabled, onChange } = props;
  const s = d.settings;
  const rt = p.carRoundTrip ?? true;
  const recalc = (y: DriverPayment, km: number | undefined, roundTrip: boolean) => {
    y.carKm = km;
    y.carRoundTrip = roundTrip;
    try {
      if (!km) throw new Error();
      const c = calcGas(km, roundTrip, s.gasKmPerL, s.gasPricePerL);
      y.carGasCalc = { ...c, at: new Date().toISOString() };
      y.carGasYen = c.result;
    } catch {
      delete y.carGasCalc;
      delete y.carGasYen;
    }
  };
  const fare = carFare(act, p);
  const c = p.carGasCalc;
  return (
    <div className="stack" style={{ gap: 6, marginTop: 4 }}>
      <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-end', gap: 8 }}>
        <label className="field" style={{ flex: '1 1 0', minWidth: 0 }}>
          走った距離（片道 km）
          <NumInput value={p.carKm} step={0.1} disabled={disabled} onChange={(n) => onChange((y) => recalc(y, n, rt))} onClear={() => onChange((y) => recalc(y, undefined, rt))} />
        </label>
        <div style={{ flex: '1 1 0', minWidth: 0 }}>
          <Seg value={rt ? 'rt' : 'ow'} onChange={(v) => !disabled && onChange((y) => recalc(y, p.carKm, v === 'rt'))} options={[['rt', '往復'], ['ow', '片道']]} />
        </div>
      </div>
      <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-end', gap: 8 }}>
        <label className="field" style={{ flex: '1 1 0', minWidth: 0 }}>
          ⛽ ガソリン代（円）
          <NumInput value={p.carGasYen} disabled={disabled} onChange={(n) => onChange((y) => void ((y.carGasYen = Math.max(0, Math.round(n))), delete y.carGasCalc))} onClear={() => onChange((y) => void (delete y.carGasYen, delete y.carGasCalc))} />
        </label>
        <label className="field" style={{ flex: '1 1 0', minWidth: 0 }}>
          🛣 高速代（往復・円）
          {act.usesHighway === false ? (
            <input type="text" value="高速なし（0円）" disabled />
          ) : (
            <NumInput value={p.carTollYen} placeholder="0" disabled={disabled} onChange={(n) => onChange((y) => void (y.carTollYen = Math.max(0, Math.round(n))))} onClear={() => onChange((y) => void delete y.carTollYen)} />
          )}
        </label>
      </div>
      {c && (
        <div className="muted" style={{ fontSize: 12 }}>
          計算: {c.totalKm}km（{c.roundTrip ? '往復' : '片道'}）÷ {c.kmPerL}km/L × {c.pricePerL}円/L = {c.exact !== undefined && c.exact !== c.result ? `${yen(c.exact)} → 10円単位に切り上げ ` : ''}{yen(c.result)}
        </div>
      )}
      {p.carGasYen !== undefined && !c && <div className="muted" style={{ fontSize: 12 }}>ガソリン代は手で入れた金額です。</div>}
      <div className="meta">交通費（ガソリン＋高速）・<b>{fare === null ? '未入力' : yen(fare)}</b></div>
    </div>
  );
}

/** 渡したあとの当番準備金を直す（名前・金額・渡した日、または「渡した」の取り消し） */
function PrepEditModal(props: { dayId: string; act: Activity; dutyId: string; onClose: () => void }) {
  const { data: d, update, toast } = useStore();
  const du = props.act.duties.find((x) => x.id === props.dutyId)!;
  const tx = d.txs.find((t) => t.id === du.handedTxId);
  const [name, setName] = useState(du.name);
  const [amount, setAmount] = useState<number | undefined>(tx?.amount ?? du.amount ?? undefined);
  const [date, setDate] = useState(tx?.date ?? '');
  const settled = d.prepSettlements.some((s) => s.dayId === props.dayId && compact(s.person) === compact(du.name));
  const save = () => {
    try {
      update((x) => editPrep(x, props.dayId, props.act.id, du.id, { name, amount: amount ?? 0, date: date || tx?.date || '' }), '準備金を修正しました（出納帳も直しました）');
      props.onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };
  const undo = () => {
    if (!confirm(`${du.name} に渡した準備金 ${yen(tx?.amount ?? 0)} を「まだ渡していない」に戻しますか？\n出納帳の出金は取り消しになります（記録は残ります）。`)) return;
    update((x) => unhandPrep(x, props.dayId, props.act.id, du.id), '「渡した」を取り消しました');
    props.onClose();
  };
  return (
    <Modal title="当番準備金の修正" onClose={props.onClose}>
      <div className="stack">
        <Field label="当番の名前">
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="row">
          <Field label="渡した金額（円）">
            <NumInput value={amount} onChange={setAmount} onClear={() => setAmount(undefined)} />
          </Field>
          <Field label="渡した日">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        {settled && <div className="alert warn" style={{ display: 'block' }}>この当番の準備金は精算済みです。金額を変えると、差額が「未精算」に戻ります。経費の「準備金の差額精算」で精算し直してください。</div>}
        <div className="muted" style={{ fontSize: 12 }}>保存すると、出納帳の出金も同じ内容に直します（修正履歴が残ります）。</div>
        <button className="btn primary" onClick={save}>保存</button>
        <button className="btn danger" onClick={undo}>「渡した」を取り消す（まだ渡していない）</button>
      </div>
    </Modal>
  );
}
