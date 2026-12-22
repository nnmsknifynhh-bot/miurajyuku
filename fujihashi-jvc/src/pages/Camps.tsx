import { useFileExport } from '../components/FileExport';
import { useState } from 'react';
import { useStore } from '../store';
import { Card, Field, NumInput, Seg, TopBar, go, useRecordDate } from '../components/ui';
import {
  CAMP_ROLE_LABEL, SPLIT_LABEL, campStats, clearExtra, clearRefund, collectCampExtra, collectCampFee, costTxs, extraTx, feeTx, fixExtra, fixRefund, memberFee, newCamp, payCampCost, payCampRefund, planExtra, planRefund, refundTx, splitUnits, clubCosts, addClubCost, removeClubCost,
} from '../lib/camp';
import { voidTx } from '../lib/ledger';
import type { AppData, Camp, CampRole, CampSplit } from '../lib/types';
import { fmtDate, today, uid, yen } from '../lib/util';
import { CATEGORY } from '../lib/expense';
import { nextReceiptNo } from '../lib/receipts';
import { confirmNotDuplicate } from '../lib/dupExpense';
import { campReportXlsx } from '../lib/campReportXlsx';
import type { ExpenseCategory } from '../lib/types';

/** 合宿の一覧 */
export function Camps() {
  const { data: d, update } = useStore();
  const camps = [...(d.camps ?? [])].sort((a, b) => b.startDate.localeCompare(a.startDate));
  const add = () => {
    const c = newCamp();
    update((x) => void (x.camps = [...(x.camps ?? []), c]), '合宿を作成しました');
    go(`/camp/${c.id}`);
  };
  return (
    <>
      <TopBar title="合宿" back="/days" right={<button className="btn small primary" onClick={add}>＋ 合宿</button>} />
      <main>
        <div className="alert info" style={{ display: 'block' }}>
          合宿費をみんなから集め、宿泊費などを支払います。<b>余ったら返金（端数は部費へ）または部費へ</b>、<b>足りなければみんなから追加で集めます</b>。部費から払う物（大会参加費・手土産など）は【部費から】の欄に入れます。
        </div>
        {camps.length === 0 ? (
          <Card title="合宿はまだありません"><button className="btn primary" onClick={add}>＋ 合宿を作成</button></Card>
        ) : (
          <Card title="合宿の一覧">
            <ul className="list">
              {camps.map((c) => {
                const st = campStats(d, c);
                return (
                  <li key={c.id}>
                    <a className="row-link" href={`#/camp/${c.id}`}>
                      <div style={{ flex: 1 }}>
                        <div><b>{fmtDate(c.startDate)} {c.name || '（名前未入力）'}</b></div>
                        <div className="muted" style={{ fontSize: 13 }}>
                          参加 {c.members.length}人・集金 {yen(st.income)}・支払い {yen(st.costs)}
                        </div>
                      </div>
                      <BalanceChip c={c} d={d} />
                    </a>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </main>
    </>
  );
}

function BalanceChip(props: { c: Camp; d: AppData }) {
  const st = campStats(props.d, props.c);
  if (props.c.closedAt) return <span className="chip ok">精算済</span>;
  if (st.shortage > 0) return <span className="chip bad">不足 {yen(st.shortage)}</span>;
  if (st.costs > 0 && st.plannedDiff > 0) return <span className="chip ok">余り {yen(st.plannedDiff)}</span>;
  return <span className="chip info">進行中</span>;
}

/** 合宿の詳細（単独のページ。以前に作った合宿用） */
export function CampPage(props: { id: string }) {
  const { data: d } = useStore();
  const [date, , dateBar] = useRecordDate();
  const c = d.camps?.find((x) => x.id === props.id);
  if (!c) return <TopBar title="合宿が見つかりません" back="/days" />;
  return (
    <>
      <TopBar title={c.name || '合宿'} back="/camps" />
      <main>
        {dateBar}
        <CampSections id={c.id} date={date} />
      </main>
    </>
  );
}

/** 合宿の会計（活動ページの中にも表示する）。embedded = 活動ページの中（名前・日付は活動のものを使う） */
export function CampSections(props: { id: string; date: string; embedded?: boolean }) {
  const { data: d, update } = useStore();
  const date = props.date;
  const c = d.camps?.find((x) => x.id === props.id);
  const fx = useFileExport();
  const [showRoster, setShowRoster] = useState(false);
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const [nm, setNm] = useState({ name: '', role: 'player' as CampRole, household: '' });
  const [cost, setCost] = useState({ item: '', payee: '', amount: undefined as number | undefined, qty: 1 });
  const [club, setClub] = useState({ qty: 1, items: '', purchaser: '', category: 'entry' as ExpenseCategory, amount: undefined as number | undefined, no: undefined as number | undefined, noReceipt: false });
  const [split, setSplit] = useState<CampSplit>('person');
  const [round, setRound] = useState(10);
  const [rsplit, setRsplit] = useState<CampSplit>('player');
  const [rround, setRround] = useState(1);
  const [showRefund, setShowRefund] = useState(false);
  const [rex, setRex] = useState<Record<string, boolean>>({}); // 返金しない人
  const rexList = Object.keys(rex).filter((k) => rex[k]);
  if (!c) return null;

  const mut = (fn: (x: Camp, all: AppData) => void, msg?: string) =>
    update((x) => {
      const cc = x.camps!.find((y) => y.id === c.id)!;
      fn(cc, x);
    }, msg);
  const cancelTx = (txId: string, what: string) => {
    const reason = prompt(`${what}を取り消します。理由を入力してください`, '入力の間違い');
    if (reason) update((x) => voidTx(x, txId, reason), '取り消しました');
  };
  const st = campStats(d, c);
  const players = c.members.filter((m) => m.role === 'player').length;
  const locked = !!c.closedAt;

  // 名簿から追加（その側の名簿。選手と保護者）
  const rosterRows = d.households.filter((h) => h.active).flatMap((h) => [
    ...h.children.map((ch) => ({ key: `c:${ch.id}`, name: ch.name, role: 'player' as CampRole, household: h.name })),
    // 保護者が「戸谷母・戸谷父」のように2人以上のときは1人ずつ
    ...h.guardian.split(/[・、,，/／]/).map((g) => g.trim()).filter((g) => g && !/（保護者）$/.test(g)).map((g, i) => ({ key: `g:${h.id}:${i}`, name: g, role: 'parent' as CampRole, household: h.name })),
  ]);
  const already = new Set(c.members.map((m) => `${m.role}:${m.name}`));
  const addPicked = () =>
    mut((x) => {
      for (const r of rosterRows) if (pick[r.key] && !already.has(`${r.role}:${r.name}`)) x.members.push({ id: uid('cm_'), name: r.name, role: r.role, household: r.household });
      setPick({});
      setShowRoster(false);
    }, '参加者を追加しました');
  const addManual = () => {
    if (!nm.name.trim()) return;
    if (already.has(`${nm.role}:${nm.name.trim()}`)) return alert('同じ人がすでに登録されています');
    mut((x) => void x.members.push({ id: uid('cm_'), name: nm.name.trim(), role: nm.role, household: nm.household.trim() || undefined }), '追加しました');
    setNm({ ...nm, name: '' });
  };

  let preview: { per: number; count: number; total: number } | null = null;
  let previewErr = '';
  if (st.shortage > 0 && !c.extra) {
    try {
      const p = planExtra(c, st.shortage, split, round);
      preview = { per: p.per, count: p.units.length, total: p.total };
    } catch (e) {
      previewErr = (e as Error).message;
    }
  }

  let rprev: { per: number; count: number; total: number; remainder: number } | null = null;
  let rprevErr = '';
  if (showRefund && st.costs > 0 && st.shortage === 0 && st.plannedDiff > 0 && !c.refund) {
    try {
      const p = planRefund(c, st.plannedDiff, rsplit, rround, rexList);
      rprev = { per: p.per, count: p.units.length, total: p.total, remainder: p.remainder };
    } catch (e) {
      rprevErr = (e as Error).message;
    }
  }
  const unit = (sp: CampSplit) => (sp === 'household' ? '家庭' : '人');

  return (
    <>
        {locked && (
          <div className="alert ok" style={{ display: 'block' }}>
            ✓ {fmtDate(c.closedAt)} に精算を締めました。<button className="btn small" style={{ marginLeft: 8 }} onClick={() => mut((x) => void delete x.closedAt, '締めを解除しました')}>締めを解除</button>
          </div>
        )}

        <Card title={props.embedded ? '⛺ 合宿費' : '⛺ 合宿の内容'}>
          <div className="stack">
            {!props.embedded && (
              <>
                <Field label="合宿の名前"><input type="text" value={c.name} placeholder="例: 夏合宿" onChange={(e) => mut((x) => void (x.name = e.target.value))} /></Field>
                <Field label="開始日"><input type="date" value={c.startDate} onChange={(e) => e.target.value && mut((x) => void (x.startDate = e.target.value))} /></Field>
                <Field label="場所"><input type="text" value={c.venue ?? ''} onChange={(e) => mut((x) => void (x.venue = e.target.value))} /></Field>
              </>
            )}
            <Field label="終了日（2日以上のとき）"><input type="date" value={c.endDate ?? ''} onChange={(e) => mut((x) => void (x.endDate = e.target.value || undefined))} /></Field>
            <Field label="宿泊先（名前・住所。収支報告書に出ます）"><input type="text" value={c.lodging ?? ''} placeholder="例: 〇〇ホテル　〇〇県〇〇市…" onChange={(e) => mut((x) => void (x.lodging = e.target.value || undefined))} /></Field>
            <div className="grid2">
              <Field label="合宿費：選手（円）">
                <NumInput value={c.feePlayer ?? undefined} placeholder="要確認" onChange={(n) => mut((x) => void (x.feePlayer = Math.max(0, Math.round(n))))} onClear={() => mut((x) => void (x.feePlayer = null))} />
              </Field>
              <Field label="合宿費：保護者（円）">
                <NumInput value={c.feeParent ?? undefined} placeholder="要確認" onChange={(n) => mut((x) => void (x.feeParent = Math.max(0, Math.round(n))))} onClear={() => mut((x) => void (x.feeParent = null))} />
              </Field>
            </div>
            <div className="muted" style={{ fontSize: 13 }}>選手と保護者で金額が違うときは、それぞれ入れてください。1人だけ違う金額の人は、参加者の欄で個別に変えられます。</div>
          </div>
        </Card>

        <Card title={`🙋 参加者と合宿費（${c.members.length}人・選手${players}人）`} right={<button className="btn small" onClick={() => setShowRoster((v) => !v)}>名簿から追加</button>}>
          <div className="stack">
            {showRoster && (
              <div className="stack" style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10 }}>
                {rosterRows.length === 0 && <div className="muted">名簿が登録されていません（月謝 → 名簿）。下の欄から1人ずつ追加できます。</div>}
                {rosterRows.map((r) => {
                  const has = already.has(`${r.role}:${r.name}`);
                  return (
                    <label key={r.key} className="check">
                      <input type="checkbox" disabled={has} checked={has || !!pick[r.key]} onChange={(e) => setPick({ ...pick, [r.key]: e.target.checked })} />
                      <span>{r.name}<span className="muted">（{CAMP_ROLE_LABEL[r.role]}・{r.household}）</span></span>
                    </label>
                  );
                })}
                {rosterRows.length > 0 && <button className="btn primary" onClick={addPicked}>チェックした人を追加</button>}
              </div>
            )}
            {c.members.length > 0 && (
              <ul className="list">
                {c.members.map((m) => {
                  const fee = memberFee(c, m);
                  const t = feeTx(d, c, m);
                  return (
                    <li key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ flex: 1, minWidth: 120 }}>
                        <b>{m.name}</b> <span className="chip">{CAMP_ROLE_LABEL[m.role]}</span>
                        {m.household && <div className="muted" style={{ fontSize: 12 }}>{m.household}</div>}
                      </div>
                      <div style={{ width: 96 }}>
                        <NumInput value={m.amount} placeholder={fee === null ? '要確認' : String(fee)} disabled={!!t} onChange={(n) => mut((x) => void (x.members.find((y) => y.id === m.id)!.amount = Math.max(0, Math.round(n))))} onClear={() => mut((x) => void delete x.members.find((y) => y.id === m.id)!.amount)} />
                      </div>
                      {t ? (
                        <button className="chip ok" onClick={() => cancelTx(t.id, `${m.name}さんの合宿費`)}>✓ 集金 {fmtDate(t.date)}</button>
                      ) : (
                        <>
                          <button className="btn small ok" disabled={fee === null || fee <= 0} onClick={() => update((x) => void collectCampFee(x, x.camps!.find((y) => y.id === c.id)!, m.id, date), `${m.name}さん ${yen(fee ?? 0)} 受け取りました`)}>受取</button>
                          <button className="btn small" onClick={() => confirm(`${m.name}さんを参加者から外しますか？`) && mut((x) => void (x.members = x.members.filter((y) => y.id !== m.id)))}>✕</button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
              <div className="grid2">
                <Field label="名前"><input type="text" value={nm.name} onChange={(e) => setNm({ ...nm, name: e.target.value })} /></Field>
                <Field label="家庭（家庭ごとに割るとき）"><input type="text" value={nm.household} placeholder="例: 青木家" onChange={(e) => setNm({ ...nm, household: e.target.value })} /></Field>
              </div>
              <Seg value={nm.role} options={[['player', '選手'], ['parent', '保護者']]} onChange={(v) => setNm({ ...nm, role: v })} />
              <button className="btn" onClick={addManual}>＋ 参加者を追加</button>
            </div>
            <div className="muted" style={{ fontSize: 13 }}>集金 {yen(st.collected)} ／ 予定 {yen(st.expected)}{st.unknown.length > 0 && `（金額未定 ${st.unknown.length}人）`}。押し間違えたときは「✓ 集金」を押すと取り消せます。</div>
          </div>
        </Card>

        <Card title="💴 支払い【集金から】（宿泊費・食費・バス代など）">
          <div className="stack">
            {costTxs(d, c).length > 0 && (
              <ul className="list">
                {costTxs(d, c).map((t) => (
                  <li key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1 }}>
                      <div>{t.description.replace(/^\S+ \S+ /, '')}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{fmtDate(t.date)}・{t.counterparty}</div>
                    </div>
                    <b>{yen(t.amount)}</b>
                    <button className="btn small" onClick={() => cancelTx(t.id, 'この支払い')}>取消</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid2">
              <Field label="内容"><input type="text" value={cost.item} placeholder="例: 宿泊費" onChange={(e) => setCost({ ...cost, item: e.target.value })} /></Field>
              <Field label="支払い先"><input type="text" value={cost.payee} placeholder="例: 〇〇旅館" onChange={(e) => setCost({ ...cost, payee: e.target.value })} /></Field>
            </div>
            <div className="grid2">
              <Field label="単価（円）"><NumInput value={cost.amount} onChange={(n) => setCost({ ...cost, amount: n })} onClear={() => setCost({ ...cost, amount: undefined })} /></Field>
              <Field label="数（人数・部屋数など）"><NumInput value={cost.qty} onChange={(n) => setCost({ ...cost, qty: Math.max(1, Math.round(n)) })} onClear={() => setCost({ ...cost, qty: 1 })} /></Field>
            </div>
            {(cost.amount ?? 0) > 0 && cost.qty > 1 && <div className="muted">{yen(cost.amount ?? 0)} × {cost.qty} ＝ <b>{yen((cost.amount ?? 0) * cost.qty)}</b></div>}
            <button
              className="btn primary"
              disabled={!cost.amount}
              onClick={() => {
                const ok = update((x) => void payCampCost(x, x.camps!.find((y) => y.id === c.id)!, { date, payee: cost.payee, item: cost.item, amount: (cost.amount ?? 0) * cost.qty, qty: cost.qty }), `支払い ${yen((cost.amount ?? 0) * cost.qty)} を記録しました`);
                if (ok) setCost({ item: '', payee: '', amount: undefined, qty: 1 });
              }}
            >
              支払いを記録【集金から】
            </button>
            <div className="muted" style={{ fontSize: 13 }}>ここには<b>合宿費から払う物</b>（宿泊費・食事代・ガソリン代・高速代・駐車場代など）を入れます。<b>部費から払う物</b>（大会参加費・懇親会費・手土産・指導者の昼食代・振込手数料など）は、下の<b>【部費から】</b>の欄に入れてください。</div>
          </div>
        </Card>

        <Card title="🏦 支払い【部費から】（大会参加費・手土産など）">
          <div className="stack">
            {clubCosts(d, c).length > 0 && (
              <ul className="list">
                {clubCosts(d, c).map((e) => (
                  <li key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1, cursor: 'pointer' }} onClick={() => go(`/expense/${e.id}`)}>
                      <div>{e.receiptNo ? <span className="chip">No.{e.receiptNo}</span> : null} {e.items} <span className="muted" style={{ fontSize: 12 }}>（{CATEGORY[e.category]}）</span></div>
                      <div className="muted" style={{ fontSize: 12 }}>{fmtDate(e.date)}・{e.purchaser}</div>
                    </div>
                    <b>{yen(e.amount)}</b>
                    <button className="btn small" onClick={() => confirm(`「${e.items} ${yen(e.amount)}」を取り消しますか？（出納帳の出金も取り消します）`) && update((x) => removeClubCost(x, e.id), '取り消しました')}>取消</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid2">
              <Field label="内容"><input type="text" value={club.items} placeholder="例: 大会参加費" onChange={(e) => setClub({ ...club, items: e.target.value })} /></Field>
              <Field label="支払い先・購入者"><input type="text" value={club.purchaser} placeholder="例: 〇〇協会" onChange={(e) => setClub({ ...club, purchaser: e.target.value })} /></Field>
            </div>
            <div className="grid2">
              <Field label="分類">
                <select value={club.category} onChange={(e) => setClub({ ...club, category: e.target.value as ExpenseCategory })}>
                  {(Object.keys(CATEGORY) as ExpenseCategory[]).map((k) => <option key={k} value={k}>{CATEGORY[k]}</option>)}
                </select>
              </Field>

            </div>
            <div className="grid2">
              <Field label="単価（円）"><NumInput value={club.amount} onChange={(n) => setClub({ ...club, amount: n })} onClear={() => setClub({ ...club, amount: undefined })} /></Field>
              <Field label="数（人数・部屋数など）"><NumInput value={club.qty} onChange={(n) => setClub({ ...club, qty: Math.max(1, Math.round(n)) })} onClear={() => setClub({ ...club, qty: 1 })} /></Field>
            </div>
            {(club.amount ?? 0) > 0 && club.qty > 1 && <div className="muted">{yen(club.amount ?? 0)} × {club.qty} ＝ <b>{yen((club.amount ?? 0) * club.qty)}</b></div>}
            <div className="grid2">
              <Field label="レシート番号">
                <NumInput value={club.noReceipt ? undefined : club.no ?? nextReceiptNo(d, date)} disabled={club.noReceipt} placeholder={club.noReceipt ? 'なし' : ''} onChange={(n) => setClub({ ...club, no: Math.max(1, Math.round(n)) })} onClear={() => setClub({ ...club, no: undefined })} />
              </Field>
              <label className="check" style={{ alignSelf: 'end', paddingBottom: 10 }}>
                <input type="checkbox" checked={club.noReceipt} onChange={(e) => setClub({ ...club, noReceipt: e.target.checked })} />
                <span>レシートなし</span>
              </label>
            </div>
            <button
              className="btn primary"
              disabled={!club.amount}
              onClick={() => {
                const no = club.noReceipt ? undefined : club.no ?? nextReceiptNo(d, date);
                if (!confirmNotDuplicate(d, { date, amount: (club.amount ?? 0) * club.qty, receiptNo: no })) return;
                const ok = update((x) => void addClubCost(x, x.camps!.find((y) => y.id === c.id)!, { date, purchaser: club.purchaser, items: club.items, category: club.category, amount: (club.amount ?? 0) * club.qty, qty: club.qty, receiptNo: no }), no ? `記録しました。レシートに「No.${no}」と書いてください` : `支払い ${yen((club.amount ?? 0) * club.qty)} を記録しました`);
                if (ok) setClub({ ...club, items: '', purchaser: '', amount: undefined, qty: 1, no: undefined, noReceipt: false });
              }}
            >
              支払いを記録【部費から】
            </button>
            {clubCosts(d, c).length > 0 && <div className="muted">部費からの支払い 合計 <b>{yen(clubCosts(d, c).reduce((a, e) => a + e.amount, 0))}</b></div>}
            <div className="muted" style={{ fontSize: 13 }}>ここに入れた支払いは、合宿の余り・返金の計算には入りません。経費の一覧と出納帳にも記録されます。項目を押すと、経費の画面で直せます。</div>
          </div>
        </Card>

        <Card title="📊 合宿の収支">
          <div className="stack">
            <table className="sum-table">
              <tbody>
                <tr><td>集めた合宿費</td><td className="num">{yen(st.collected)}<span className="muted">（予定 {yen(st.expected)}）</span></td></tr>
                {c.extra && <tr><td>追加で集めた分</td><td className="num">{yen(st.extraCollected)}<span className="muted">（予定 {yen(st.extraExpected)}）</span></td></tr>}
                <tr><td>支払い</td><td className="num">{st.costs ? "−" : ""}{yen(st.costs)}</td></tr>
                <tr><td><b>差額（全員から集め終わったとき）</b></td><td className="num"><b>{st.plannedDiff >= 0 ? '' : '−'}{yen(Math.abs(st.plannedDiff))}</b></td></tr>
                {c.refund && <tr><td>返金</td><td className="num">−{yen(c.refund.total)}<span className="muted">（済 {yen(st.refunded)}）</span></td></tr>}
                {c.refund && <tr><td><b>部費へ</b></td><td className="num"><b>{yen(st.toClub)}</b></td></tr>}
                {clubCosts(d, c).length > 0 && <tr><td className="muted">（別に）部費から払った分</td><td className="num muted">{yen(clubCosts(d, c).reduce((a, e) => a + e.amount, 0))}</td></tr>}
              </tbody>
            </table>
            {st.costs === 0 && <div className="muted">支払いを記録すると、余りか不足かを計算します。</div>}
            {st.costs > 0 && st.shortage === 0 && st.plannedDiff > 0 && !c.refund && (
              <div className="stack">
                <div className="alert ok" style={{ display: 'block' }}>
                  余り <b>{yen(st.plannedDiff)}</b>
                  {showRefund ? ' → みんなに返金します（端数は部費へ）' : <> → <b>部費へ</b>（現金はそのまま会計に残ります）</>}
                </div>
                <Seg value={showRefund ? 'r' : 'c'} options={[['c', '全額 部費へ'], ['r', 'みんなに返金する']]} onChange={(v) => setShowRefund(v === 'r')} />
                {showRefund && (
                  <>
                    <Field label="返金の割り方">
                      <select value={rsplit} onChange={(e) => setRsplit(e.target.value as CampSplit)}>
                        {(Object.keys(SPLIT_LABEL) as CampSplit[]).map((k) => <option key={k} value={k}>{SPLIT_LABEL[k]}</option>)}
                      </select>
                    </Field>
                    <div className="stack" style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10 }}>
                      <div><b>返金する人（{splitUnits(c, rsplit).filter((u) => !rex[u.memberId]).length}{unit(rsplit)}）</b><span className="muted" style={{ fontSize: 13 }}>　返金しない人はチェックを外してください</span></div>
                      {splitUnits(c, rsplit).map((u) => (
                        <label key={u.memberId} className="check">
                          <input type="checkbox" checked={!rex[u.memberId]} onChange={(e) => setRex({ ...rex, [u.memberId]: !e.target.checked })} />
                          <span>{u.label}</span>
                        </label>
                      ))}
                    </div>
                    <Field label="1人（1家庭）あたりの金額の端数">
                      <select value={rround} onChange={(e) => setRround(Number(e.target.value))}>
                        <option value={1}>1円未満を切り捨て</option>
                        <option value={10}>10円未満を切り捨て</option>
                        <option value={100}>100円未満を切り捨て</option>
                      </select>
                    </Field>
                    {rprev && (
                      <div className="alert info" style={{ display: 'block' }}>
                        {yen(st.plannedDiff)} ÷ {rprev.count}{unit(rsplit)} → <b>1{unit(rsplit)} {yen(rprev.per)} を返金</b>（合計 {yen(rprev.total)}）
                        {rprev.remainder > 0 && <>・端数 <b>{yen(rprev.remainder)}</b> → 部費へ</>}
                      </div>
                    )}
                    {rprevErr && <div className="alert warn" style={{ display: 'block' }}>{rprevErr}</div>}
                    <button className="btn primary" disabled={!rprev} onClick={() => mut((x, all) => fixRefund(all, x, st.plannedDiff, rsplit, rround, rexList), '返金の割り当てを確定しました')}>この割り方で返金を確定</button>
                  </>
                )}
              </div>
            )}
            {c.refund && (
              <div className="stack">
                <div className="alert info" style={{ display: 'block' }}>
                  返金：{SPLIT_LABEL[c.refund.split]}・1{unit(c.refund.split)} {yen(c.refund.lines[0]?.amount ?? 0)}（合計 {yen(c.refund.total)}）
                  {st.toClub > 0 && <>・端数 <b>{yen(st.toClub)}</b> → 部費へ</>}
                </div>
                {st.plannedDiff !== c.refund.total + st.toClub && <div className="alert warn" style={{ display: 'block' }}>確定したあとで支払いや集金が変わりました。返金の前なら「割り方をやり直す」で計算し直してください。</div>}
                {st.plannedDiff < c.refund.total && <div className="alert bad" style={{ display: 'block' }}>返金の合計が余り（{yen(Math.max(0, st.plannedDiff))}）より多くなっています。「割り方をやり直す」で計算し直してください。</div>}
                <ul className="list">
                  {c.refund.lines.map((l) => {
                    const t = refundTx(d, c, l.memberId);
                    return (
                      <li key={l.memberId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ flex: 1 }}>{l.label}</div>
                        <b>{yen(l.amount)}</b>
                        {t ? (
                          <button className="chip ok" onClick={() => cancelTx(t.id, `${l.label}への返金`)}>✓ 返金 {fmtDate(t.date)}</button>
                        ) : (
                          <button className="btn small ok" onClick={() => update((x) => void payCampRefund(x, x.camps!.find((y) => y.id === c.id)!, l.memberId, date), `${yen(l.amount)} 返金しました`)}>返金した</button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <div className="muted" style={{ fontSize: 13 }}>返金 {yen(st.refunded)} ／ {yen(c.refund.total)}。押し間違えたときは「✓ 返金」を押すと取り消せます。</div>
                <button className="btn small" onClick={() => mut((x, all) => clearRefund(all, x), '返金の割り当てを取り消しました')}>割り方をやり直す</button>
              </div>
            )}
            {st.costs > 0 && st.plannedDiff === 0 && <div className="alert ok" style={{ display: 'block' }}>過不足なし（全員から集め終わると、ちょうど0円になります）</div>}
            {st.shortage > 0 && !c.extra && (
              <div className="stack">
                <div className="alert bad" style={{ display: 'block' }}>不足 <b>{yen(st.shortage)}</b> → <b>みんなから追加で集めます</b></div>
                <Field label="不足分の割り方">
                  <select value={split} onChange={(e) => setSplit(e.target.value as CampSplit)}>
                    {(Object.keys(SPLIT_LABEL) as CampSplit[]).map((k) => <option key={k} value={k}>{SPLIT_LABEL[k]}</option>)}
                  </select>
                </Field>
                <Field label="1人（1家庭）あたりの金額の端数">
                  <select value={round} onChange={(e) => setRound(Number(e.target.value))}>
                    <option value={1}>1円単位に切り上げ</option>
                    <option value={10}>10円単位に切り上げ</option>
                    <option value={100}>100円単位に切り上げ</option>
                  </select>
                </Field>
                {preview && (
                  <div className="alert info" style={{ display: 'block' }}>
                    {yen(st.shortage)} ÷ {preview.count}{split === 'household' ? '家庭' : '人'} → <b>1{split === 'household' ? '家庭' : '人'} {yen(preview.per)}</b>（合計 {yen(preview.total)}
                    {preview.total > st.shortage && `・${yen(preview.total - st.shortage)} は端数で余り → 部費へ`}）
                  </div>
                )}
                {previewErr && <div className="alert warn" style={{ display: 'block' }}>{previewErr}</div>}
                <button className="btn primary" disabled={!preview} onClick={() => mut((x, all) => fixExtra(all, x, st.shortage, split, round), '追加集金を確定しました')}>この割り方で追加集金を確定</button>
              </div>
            )}
            {c.extra && (
              <div className="stack">
                <div className="alert info" style={{ display: 'block' }}>
                  追加集金：{SPLIT_LABEL[c.extra.split]}・1{c.extra.split === 'household' ? '家庭' : '人'} {yen(c.extra.lines[0]?.amount ?? 0)}（合計 {yen(c.extra.total)}）
                </div>
                <ul className="list">
                  {c.extra.lines.map((l) => {
                    const t = extraTx(d, c, l.memberId);
                    return (
                      <li key={l.memberId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ flex: 1 }}>{l.label}</div>
                        <b>{yen(l.amount)}</b>
                        {t ? (
                          <button className="chip ok" onClick={() => cancelTx(t.id, `${l.label}の追加集金`)}>✓ 集金 {fmtDate(t.date)}</button>
                        ) : (
                          <button className="btn small ok" onClick={() => update((x) => void collectCampExtra(x, x.camps!.find((y) => y.id === c.id)!, l.memberId, date), '受け取りました')}>受取</button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <button className="btn small" onClick={() => mut((x, all) => clearExtra(all, x), '追加集金の割り当てを取り消しました')}>割り方をやり直す</button>
              </div>
            )}
            {!locked && st.costs > 0 && (
              <button className="btn" onClick={() => confirm('この合宿の精算を締めますか？（あとで解除できます）') && mut((x) => void (x.closedAt = today()), '精算を締めました')}>✓ 精算を締める</button>
            )}
          </div>
        </Card>

        <Card title="📄 収支報告書">
          <div className="stack">
            <div className="muted" style={{ fontSize: 13 }}>【集金】と【部費】の表、返金の※文、参加した家庭の確認欄が入った会計報告を、A4・1枚の Excel で出します。参加者の名前や支払い先は出さず、人数と項目だけを出します。</div>
            <button className="btn primary" disabled={fx.busy} onClick={() => fx.exportFile(`会計報告_${c.name || '合宿'}_${c.startDate}.xlsx`, () => campReportXlsx(d, c))}>{fx.busy ? 'Excel を作っています…' : '📄 収支報告書を出す（Excel）'}</button>
            {fx.modal}
          </div>
        </Card>

        {!props.embedded && (
        <Card title="メモ">
          <textarea rows={3} value={c.notes ?? ''} onChange={(e) => mut((x) => void (x.notes = e.target.value))} />
          {!d.txs.some((t) => !t.voided && t.related?.kind === 'camp' && t.related.id === c.id) && (
            <button className="btn small danger" style={{ marginTop: 8 }} onClick={() => confirm('この合宿を削除しますか？') && (update((x) => void (x.camps = (x.camps ?? []).filter((y) => y.id !== c.id)), '削除しました'), go('/camps'))}>この合宿を削除</button>
          )}
        </Card>
        )}
    </>
  );
}
