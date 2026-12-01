import { useState } from 'react';
import { useStore } from '../store';
import { Card, TopBar, go } from '../components/ui';
import { parseCarSplit } from '../lib/carParser';
import { actLabel, carsFromParsed, coachNames, duplicateIssues, ROLE_LABEL, syncDriverPayments } from '../lib/day';
import { rosterPeople } from '../lib/roster';
import { sampleCarText } from '../lib/sample';
import { compact } from '../lib/carParser';
import type { Car, Role } from '../lib/types';
import { fmtDate, today, uid } from '../lib/util';

export function CarImport(props: { dayId: string; actId: string }) {
  const { data: d, update, toast } = useStore();
  const day = d.days.find((x) => x.id === props.dayId);
  const act = day?.activities.find((a) => a.id === props.actId);
  const [text, setText] = useState('');
  const [cars, setCars] = useState<Car[] | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [refCarId, setRefCarId] = useState<string | undefined>();
  if (!day || !act) return <TopBar title="活動が見つかりません" back="/days" />;
  const people = rosterPeople(d);

  const load = (r: Parameters<typeof carsFromParsed>[0], extra: string[] = []) => {
    const res = carsFromParsed(r, people, d.settings.referencePerson, coachNames(d.settings));
    if (r.date && r.date !== day.date) extra.push(`配車表の日付（${fmtDate(r.date)}）がこのページ（${fmtDate(day.date)}）と違います`);
    setCars(res.cars);
    setIssues([...extra, ...res.issues]);
    setRefCarId(res.refCarId);
  };
  const setRider = (ci: number, rid: string, p: Partial<Car['riders'][number]>) => setCars(cars!.map((c, i) => (i === ci ? { ...c, riders: c.riders.map((r) => (r.id === rid ? { ...r, ...p } : r)) } : c)));
  const dup = cars ? duplicateIssues(cars) : [];

  const save = () => {
    if (dup.length) return toast({ text: '重複している人を削除してください', err: true });
    if (cars!.some((c) => c.riders.some((r) => !r.name.trim()))) return toast({ text: '名前が空の人がいます', err: true });
    const ok = update((x) => {
      const dd = x.days.find((y) => y.id === day.id)!;
      const aa = dd.activities.find((y) => y.id === act.id)!;
      // 集金済みの記録は引き継ぐ（同じ名前の人へ）。見つからない人は「以前の記録」に残す
      const paid = aa.cars.flatMap((c) => c.riders.filter((r) => r.txId || r.amountOverride !== undefined));
      const next = structuredClone(cars!);
      const leftover = paid.filter((p) => {
        const hit = next.flatMap((c) => c.riders).find((r) => compact(r.name) === compact(p.name) && !r.txId);
        if (hit) {
          hit.txId = p.txId;
          if (p.amountOverride !== undefined) hit.amountOverride = p.amountOverride;
          return false;
        }
        return !!p.txId;
      });
      if (leftover.length) next.push({ id: uid('car_'), name: '以前の記録（配車から外れた人）', riders: leftover });
      aa.cars = next;
      if (refCarId) aa.driverPay.refCarId = refCarId;
      else if (aa.driverPay.refCarId && !next.some((c) => c.id === aa.driverPay.refCarId)) aa.driverPay.refCarId = undefined;
      aa.carSource = text;
      for (const m of issues.filter((m) => !m.startsWith('重複'))) if (!dd.review.includes(m)) dd.review.push(`${actLabel(aa)}: ${m}`);
      dd.history.push({ at: new Date().toISOString(), text: `${actLabel(aa)} の配車表を取り込み（${next.length}台）` });
      syncDriverPayments(aa);
    }, '配車を登録しました');
    if (ok) go(`/day/${day.id}/${act.id}`);
  };

  return (
    <>
      <TopBar title={`配車 ${fmtDate(day.date)} ${actLabel(act)}`} back={`/day/${day.id}/${act.id}`} />
      <main>
        {!cars ? (
          <>
            <Card title="LINEの配車の文章を貼り付け">
              <div className="stack">
                <div className="muted">LINEで配車のメッセージを長押し →「コピー」して、下に貼り付けてください。</div>
                <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={'【三浦車】\n三浦母、春日さん、るいと、しんげん\n\n【見上車】\n見上母、咲乃さん、はるた\n\n【自車】\n新屋父\n椛島母、がくと\n\n※先頭の人が運転手'} />
                <button className="btn small" onClick={() => setText(sampleCarText(today()))}>
                  サンプル文章を入れる
                </button>
              </div>
            </Card>
            <button className="btn primary" disabled={!text.trim()} onClick={() => load(parseCarSplit(text, day.date))}>
              読み取る
            </button>
          </>
        ) : (
          <>
            <div className="alert info">分類と名前を確認してください。保存後も会計ページで編集できます。</div>
            {[...issues.filter((m) => !m.startsWith('重複')), ...dup].map((m) => (
              <div key={m} className={`alert ${m.startsWith('重複') ? 'bad' : 'warn'}`}>
                ⚠️ {m}
              </div>
            ))}
            {cars.map((car, ci) => (
              <div className="car" key={car.id}>
                <div className="car-head">
                  <input type="text" value={car.name} style={{ flex: 1, fontWeight: 700 }} onChange={(e) => setCars(cars.map((c, i) => (i === ci ? { ...c, name: e.target.value } : c)))} />
                  {car.selfDrive && <span className="chip">自車・交通費なし</span>}
                  <label className="check" style={{ fontSize: 13 }}>
                    <input type="radio" name="ref" checked={refCarId === car.id} onChange={() => setRefCarId(car.id)} /> 基準車両
                  </label>
                </div>
                {car.riders.map((r) => (
                  <div className="rider" key={r.id}>
                    <input type="text" className="nm" value={r.name} onChange={(e) => setRider(ci, r.id, { name: e.target.value, childId: undefined })} />
                    <select value={r.role} className={r.role === 'other' ? 'needs' : ''} style={{ width: 'auto', minHeight: 38, padding: '4px 6px' }} onChange={(e) => setRider(ci, r.id, { role: e.target.value as Role })}>
                      {(Object.keys(ROLE_LABEL) as Role[]).map((k) => (
                        <option key={k} value={k}>
                          {ROLE_LABEL[k]}
                        </option>
                      ))}
                    </select>
                    {r.childId && <span className="chip ok">名簿</span>}
                    <button className="icon-btn" aria-label="削除" onClick={() => setCars(cars.map((c, i) => (i === ci ? { ...c, riders: c.riders.filter((x) => x.id !== r.id) } : c)))}>
                      🗑
                    </button>
                  </div>
                ))}
                <button className="btn small" style={{ marginTop: 6 }} onClick={() => setCars(cars.map((c, i) => (i === ci ? { ...c, riders: [...c.riders, { id: uid('r_'), name: '', role: 'player' }] } : c)))}>
                  ＋ メンバー
                </button>
              </div>
            ))}
            {act.cars.length > 0 && <div className="alert warn">⚠️ 登録済みの配車を置き換えます。集金済みの記録は同じ名前の人に引き継ぎ、見つからない人は「以前の記録」として残します。</div>}
            <div className="fab-row">
              <button className="btn" onClick={() => setCars(null)}>← 戻る</button>
              <button className="btn primary" onClick={save}>
                この内容で登録
              </button>
            </div>
          </>
        )}
      </main>
    </>
  );
}
