// 🧾 先生の勤怠と給料（オーナーだけ）
// 時間割どおりの勤務が毎月自動で入る。ちがう日だけ直す（休み・代わり・時間を変える・日を足す）。休校。月末に確定・CSV
(function () {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const yen = (n) => '¥' + Number(n || 0).toLocaleString('ja-JP');
  const hm = (m) => `${Math.floor(m / 60)}時間${m % 60 ? (m % 60) + '分' : ''}`;
  const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
  const thisMonth = () => { const t = new Date(Date.now() + 9 * 3600e3); return t.toISOString().slice(0, 7); };
  const shift = (m, k) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 + k, 1)); return d.toISOString().slice(0, 7); };
  let month = thisMonth();

  async function load(root, { api, toast }) {
    root.textContent = '';
    let d;
    try { d = await api('GET', '/api/admin/work?month=' + month); } catch (e) { return toast(e.message); }
    const reload = () => load(root, { api, toast });
    const call = async (m, path, body, msg) => { try { await api(m, path, body); if (msg) toast(msg); reload(); } catch (e) { toast(e.message); } };

    // ── 月をえらぶ・合計・CSV ──
    const head = el('div', 'gb-sec');
    const nav = el('div', 'gb-row wk-nav');
    const prev = el('button', 'btn small secondary', '◀'); prev.type = 'button'; prev.onclick = () => { month = shift(month, -1); reload(); };
    const next = el('button', 'btn small secondary', '▶'); next.type = 'button'; next.onclick = () => { month = shift(month, 1); reload(); };
    const [y, mo] = month.split('-');
    nav.append(prev, el('h3', 'sec wk-month', `🧾 ${y}年${Number(mo)}月の勤務`), next);
    const csv = el('a', 'btn small secondary', '⬇ CSV'); csv.href = '/api/admin/work/csv?month=' + month;
    nav.append(csv);
    head.append(nav, el('p', 'muted', '先生ごとの時間割（曜日と時間）どおりの勤務が、毎月自動で入ります。休み・代わりの先生・時間がちがう日だけ、カレンダーの日付を押して直してください。時間割にないイレギュラーな授業は、カレンダーの「＋」の日を押して足せます。月末に「確定」すると、その月の金額が決まります（確定すると直せません。直すときは「確定をとりけす」）。'));
    head.append(el('p', 'wk-total', `この月の合計（全員）：${yen(d.total)}`));
    const pendAll = d.teachers.reduce((a, t) => a + (t.reports || []).filter(r => r.status === 'pending').length, 0);
    if (pendAll) head.append(el('p', 'sr-badge warn', `🧑‍🏫 講師室からの授業の報告が ${pendAll}件、確認まちです（先生ごとの欄で時給を入れて「勤怠に入れる」）`));
    root.append(head);

    // ── 先生ごと ──
    if (!d.teachers.length) root.append(el('p', 'muted', '先生が登録されていません。「👥 ユーザー」で先生を追加してください。'));
    for (const t of d.teachers) {
      const sec = el('div', 'gb-sec wk-teacher');
      const locked = !!t.confirmed;
      const top = el('div', 'gb-row');
      top.append(el('h3', 'sec', `👩‍🏫 ${t.name}先生`), el('span', 'muted', t.schedule.length ? `時給 ${yen(t.hourly)}・` + t.schedule.map(s => `${s.days.map(i => WD[i]).join('')} ${s.start}〜${s.end}${s.hourly != null ? `（${yen(s.hourly)}）` : ''}`).join('、') : '時間割が未設定です'));
      sec.append(top);

      // 時給と時間割の設定
      const set = el('details', 'wk-set'); set.open = !t.schedule.length;
      set.append(el('summary', null, '⚙️ 時給と時間割'));
      const hr = el('div', 'gb-row'); const hi = el('input'); hi.type = 'number'; hi.min = 0; hi.step = 10; hi.value = t.hourly || ''; hi.style.width = '100px';
      hr.append(el('span', null, 'ふだんの時給'), hi, el('span', null, '円')); set.append(hr);
      set.append(el('small', 'muted', '曜日で時給がちがうときは、曜日ごとに行を分けて、右の「この曜日の時給」に入れてください（空ならふだんの時給）。'));
      const rows = [];
      const addRow = (s = { days: [], start: '20:00', end: '22:00', hourly: null }) => {
        const r = el('div', 'gb-row wk-sched'); const box = el('span', 'visit-days'); const cbs = [];
        WD.forEach((w, i) => { const l = el('label'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = s.days.includes(i); cbs.push(cb); l.append(cb, document.createTextNode(w)); box.append(l); });
        const st = el('input'); st.type = 'time'; st.value = s.start; const en = el('input'); en.type = 'time'; en.value = s.end;
        const x = el('button', 'btn small secondary', '×'); x.type = 'button'; x.onclick = () => { r.remove(); rows.splice(rows.indexOf(o), 1); };
        const rt = el('input'); rt.type = 'number'; rt.min = 0; rt.step = 10; rt.placeholder = 'ふだん'; rt.style.width = '100px'; if (s.hourly != null) rt.value = s.hourly;
        r.append(box, st, el('span', null, '〜'), en, el('span', null, '時給'), rt, el('span', null, '円'), x); set.insertBefore(r, addBtn);
        const o = { get: () => ({ days: cbs.map((c, i) => c.checked ? i : -1).filter(i => i >= 0), start: st.value, end: en.value, hourly: rt.value === '' ? null : Number(rt.value) }) }; rows.push(o);
      };
      const addBtn = el('button', 'btn small secondary', '＋ 時間割を足す'); addBtn.type = 'button'; addBtn.onclick = () => addRow();
      set.append(addBtn);
      (t.schedule.length ? t.schedule : [undefined]).forEach(s => addRow(s));
      const sv = el('button', 'btn small', '保存'); sv.type = 'button';
      sv.onclick = () => call('PUT', `/api/admin/work/teacher/${t.id}`, { hourly: Number(hi.value), schedule: rows.map(o => o.get()) }, `${t.name}先生の時給と時間割を保存しました`);
      set.append(el('small', 'muted', '時間割を変えると、確定していない月の予定が変わります（確定ずみの月はそのまま）。'), sv);
      sec.append(set);

      // 🧑‍🏫 講師室からの授業の報告：時給を入れて「勤怠に入れる」（その日の時間に足す。重なる時間は報告の時間に入れかえ）
      const reps = t.reports || [];
      const pend = reps.filter(r => r.status === 'pending');
      if (reps.length) {
        const rb = el('div', 'gb-box');
        rb.append(el('b', null, `🧑‍🏫 講師室からの授業の報告${pend.length ? `（確認まち ${pend.length}件）` : ''}`));
        const tw = el('div', 'table-wrap'); const tb = el('table', 'logs'); const th = el('tr');
        ['日付', '時間', '学年', '科目', '板書', '時給', ''].forEach(x => th.append(el('th', null, x))); tb.append(el('thead')); tb.firstChild.append(th);
        const tbody = el('tbody');
        for (const r of reps) {
          const tr = el('tr');
          tr.append(el('td', null, `${md(r.day)}(${r.weekday})`), el('td', null, `${r.start}〜${r.end}`), el('td', null, r.grade), el('td', null, r.subject));
          const tdP = el('td');
          if (r.photo) { const pv = el('button', 'btn small secondary', '📸 見る'); pv.type = 'button'; pv.onclick = () => showPhoto(t, r); tdP.append(pv); } else tdP.append(el('span', 'muted', 'なし'));
          tr.append(tdP);
          const tdR = el('td'), tdA = el('td');
          if (r.status === 'pending' && !locked) {
            const dayInfo = t.days.find(x => x.day === r.day);
            const hi = el('input'); hi.type = 'number'; hi.min = 0; hi.max = 100000; hi.step = 10; hi.style.width = '100px';
            hi.value = String(dayInfo ? dayInfo.rate : t.hourly || ''); hi.placeholder = '時給';
            tdR.append(hi, document.createTextNode('円'));
            const ok = el('button', 'btn small', '✅ 勤怠に入れる'); ok.type = 'button';
            ok.onclick = () => { if (hi.value === '') return toast('時給を入れてください'); call('PUT', `/api/admin/work/report/${r.id}`, { hourly: Number(hi.value) }, '勤怠に入れました'); };
            const ng = el('button', 'btn small secondary', '入れない'); ng.type = 'button';
            ng.onclick = () => { if (confirm(`${md(r.day)} ${r.start}〜${r.end} の報告を、勤怠に入れずに消しますか？`)) call('PUT', `/api/admin/work/report/${r.id}`, { reject: true }, '消しました'); };
            tdA.append(ok, ng);
          } else {
            tdR.append(document.createTextNode(r.hourly != null ? yen(r.hourly) : ''));
            tdA.append(el('span', 'sr-badge' + (r.status === 'approved' ? ' ok' : ''), r.status === 'approved' ? '✅ 勤怠に入れた' : '⏳ 確認まち（確定ずみの月）'));
          }
          tr.append(tdR, tdA); tbody.append(tr);
        }
        tb.append(tbody); tw.append(tb); rb.append(tw); sec.append(rb);
      }

      // 📅 カレンダー（月のマス目）。時間割の日は自動で入る。空いている日を押すと、イレギュラーな授業日を足せる
      const others = d.teachers.filter(x => x.id !== t.id);
      const byDay = new Map(t.days.map(x => [x.day, x]));
      const closed = new Set(d.closed);
      const [cy, cm] = month.split('-').map(Number);
      const first = new Date(Date.UTC(cy, cm - 1, 1)).getUTCDay(), last = new Date(Date.UTC(cy, cm, 0)).getUTCDate();
      const cal = el('div', 'wk-cal');
      WD.forEach((w, i) => cal.append(el('div', 'wk-cal-h' + (i === 0 ? ' sun' : i === 6 ? ' sat' : ''), w)));
      for (let i = 0; i < first; i++) cal.append(el('div', 'wk-cal-blank'));
      for (let n = 1; n <= last; n++) {
        const ds = `${month}-${String(n).padStart(2, '0')}`, wd = (first + n - 1) % 7, day = byDay.get(ds);
        const cell = el('button', 'wk-cal-d' + (wd === 0 ? ' sun' : wd === 6 ? ' sat' : '')); cell.type = 'button';
        cell.append(el('b', null, `${n}${day && day.holiday ? '㊗' : ''}`));
        if (day) {
          cell.classList.add('st-' + day.status);
          const what = day.status === 'off' ? (day.sub ? `休み→${day.sub.name}` : '休み') : day.status === 'closed' ? '休校' : day.slots && day.slots.length > 1 && day.status !== 'normal' ? day.slots.map(x => `${x.start}〜${x.end}`).join(' ') : `${day.start}〜${day.end}`;
          cell.append(el('span', null, what));
          if (day.minutes && t.byRate && (t.byRate.length > 1 || day.hourlySet)) cell.append(el('small', null, (day.parts && day.parts.length > 1 ? day.parts.map(p => yen(p.rate)).join('／') : yen(day.rate)) + (day.hourlySet ? '（手入力）' : '')));
          if (day.status === 'sub') cell.append(el('small', null, `${day.subFor.name}の代わり`));
          if (day.status === 'custom') cell.append(el('small', null, '時間を変更'));
          if (day.status === 'extra') cell.append(el('small', null, '➕ 追加'));
          const subj = reps.filter(r => r.day === ds && r.status === 'approved').map(r => `${r.grade}・${r.subject}`);
          if (subj.length) cell.append(el('small', null, '🧑‍🏫 ' + subj.join('・')));
          cell.onclick = () => openDay(t, day, others);
        } else if (closed.has(ds)) {
          cell.classList.add('st-closed'); cell.append(el('span', null, '休校')); cell.title = '休校をやめる';
          cell.onclick = () => { if (confirm(`${md(ds)}の休校をやめますか？（全員の時間割がもとにもどります）`)) call('PUT', '/api/admin/work/closed', { day: ds, on: false }, '休校をやめました'); };
        } else {
          cell.classList.add('wk-cal-empty'); cell.append(el('span', 'wk-cal-plus', '＋'));
          cell.title = 'この日に授業を足す';
          cell.onclick = () => openAdd(t, ds, wd);
        }
        if (locked) cell.disabled = true;
        cal.append(cell);
      }
      sec.append(cal, el('small', 'muted', locked ? '確定ずみの月は直せません。' : '色のついた日＝勤務の日（押すと休み・代わり・時間を直せます）。「＋」の日を押すと、イレギュラーな授業日を足せます。'));

      // 合計と確定
      const sum = el('div', 'wk-sum');
      const amount = locked ? t.confirmed.amount : t.amount;
      const parts = (t.byRate || []).map(x => `${yen(x.rate)}×${hm(x.minutes)}`);
      sum.append(el('b', null, `${t.workDays}日・${hm(t.minutes)}（${parts.length ? parts.join(' ＋ ') : '0'}）＝ ${yen(amount)}`));
      if (locked) {
        sum.append(el('span', 'sr-badge ok', `✅ 確定ずみ（${new Date(t.confirmed.at).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' })}）`));
        const un = el('button', 'btn small secondary', '確定をとりけす'); un.type = 'button';
        un.onclick = () => { if (confirm(`${t.name}先生の${Number(mo)}月の確定をとりけしますか？`)) call('POST', '/api/admin/work/confirm', { month, userId: t.id, on: false }, 'とりけしました'); };
        sum.append(un);
      } else {
        const cf = el('button', 'btn small', `${Number(mo)}月を確定する`); cf.type = 'button';
        cf.onclick = () => { if (confirm(`${t.name}先生の${Number(mo)}月を ${yen(t.amount)} で確定しますか？`)) call('POST', '/api/admin/work/confirm', { month, userId: t.id }, '確定しました'); };
        sum.append(cf);
      }
      sec.append(sum);
      root.append(sec);
    }

    // ── 休校の日 ──
    const cs = el('div', 'gb-sec');
    cs.append(el('h3', 'sec', '🏫 休校の日（全員お休み）'), el('p', 'muted', '年末年始など、塾が休みの日。この日は、時間割があってもだれも勤務にしません。'));
    const cr = el('div', 'gb-row'); const ci = el('input'); ci.type = 'date'; ci.min = month + '-01'; ci.max = month + '-31';
    const cb = el('button', 'btn small secondary', '＋ 休校にする'); cb.type = 'button'; cb.onclick = () => { if (ci.value) call('PUT', '/api/admin/work/closed', { day: ci.value, on: true }, '休校にしました'); };
    cr.append(ci, cb); cs.append(cr);
    const cl = el('div', 'wk-days');
    for (const day of d.closed) { const c = el('button', 'wk-day st-closed'); c.type = 'button'; c.append(el('b', null, md(day)), el('span', null, '休校 ×')); c.title = '休校をやめる'; c.onclick = () => call('PUT', '/api/admin/work/closed', { day, on: false }, '休校をやめました'); cl.append(c); }
    if (!d.closed.length) cl.append(el('span', 'muted', 'この月の休校はありません'));
    cs.append(cl); root.append(cs);

    // ── 板書の写真を見る ──
    function showPhoto(t, r) {
      const dlg = el('dialog', 'wk-dlg'); const b = el('div', 'dialog-body');
      b.append(el('h2', null, `📸 ${t.name}先生　${md(r.day)}(${r.weekday}) ${r.start}〜${r.end}　${r.grade}・${r.subject}`));
      const img = el('img'); img.src = `/api/work/report/${r.id}/photo`; img.alt = '板書の写真'; img.style.cssText = 'max-width:100%;max-height:70vh;border-radius:8px';
      img.onerror = () => { img.replaceWith(el('p', 'muted', '写真が見つかりません（45日たって消えたかもしれません）')); };
      const close = el('button', 'btn', 'とじる'); close.type = 'button'; close.onclick = () => dlg.close();
      const acts = el('div', 'dialog-actions'); acts.append(close);
      b.append(img, acts); dlg.append(b); dlg.addEventListener('close', () => dlg.remove()); document.body.append(dlg); dlg.showModal();
    }

    // ── イレギュラーな授業日を足すダイアログ ──
    function openAdd(t, ds, wd) {
      const dlg = el('dialog', 'wk-dlg'); const b = el('div', 'dialog-body');
      b.append(el('h2', null, `${t.name}先生　${md(ds)}(${WD[wd]})に授業を足す`));
      const base = (t.schedule.find(s => s.days.includes(wd)) || t.schedule[0] || { start: '20:00', end: '22:00' });
      const row = el('div', 'gb-row');
      const s1 = el('input'); s1.type = 'time'; s1.value = base.start; const e1 = el('input'); e1.type = 'time'; e1.value = base.end;
      const hr = el('input'); hr.type = 'number'; hr.min = 0; hr.max = 100000; hr.step = 10; hr.style.width = '120px'; hr.placeholder = `空＝${t.hourly}円`;
      row.append(s1, el('span', null, '〜'), e1, el('span', null, '時給'), hr, el('span', null, '円'));
      b.append(row, el('small', 'muted', '時給は空なら、いつもの時給です。'));
      const acts = el('div', 'dialog-actions');
      const cancel = el('button', 'btn secondary', 'やめる'); cancel.type = 'button'; cancel.onclick = () => dlg.close();
      const cl = el('button', 'btn secondary', '🏫 休校日にする'); cl.type = 'button';
      cl.onclick = () => { if (!confirm(`${md(ds)}を休校日にしますか？（この日は、どの先生も勤務になりません）`)) return; dlg.close(); call('PUT', '/api/admin/work/closed', { day: ds, on: true }, '休校日にしました'); };
      acts.append(cl);
      if (t.schedule.some(s => s.days.includes(wd))) {
        const back = el('button', 'btn secondary', '↩ 時間割にもどす'); back.type = 'button'; back.title = '削除した日を、時間割どおりにもどす';
        back.onclick = () => { dlg.close(); call('PUT', '/api/admin/work/day', { userId: t.id, day: ds, status: 'normal' }, '時間割にもどしました'); };
        acts.append(back);
      }
      const ok = el('button', 'btn', '足す'); ok.type = 'button';
      ok.onclick = async () => { dlg.close(); await call('PUT', '/api/admin/work/day', { userId: t.id, day: ds, status: 'extra', append: true, start: s1.value, end: e1.value, hourly: hr.value === '' ? null : Number(hr.value) }, '授業日を足しました'); };
      acts.append(cancel, ok); b.append(acts); dlg.append(b);
      dlg.addEventListener('close', () => dlg.remove());
      document.body.append(dlg); dlg.showModal();
    }

    // ── 1日を直すダイアログ ──
    function openDay(t, day, others) {
      const dlg = el('dialog', 'wk-dlg'); const b = el('div', 'dialog-body');
      b.append(el('h2', null, `${t.name}先生　${md(day.day)}(${day.weekday})`));
      if (day.scheduled.length) b.append(el('p', 'muted', `時間割：${day.scheduled.join('・')}`));
      const opt = (v, label) => { const l = el('label', 'gb-check'); const r = el('input'); r.type = 'radio'; r.name = 'wk-st'; r.value = v; l.append(r, document.createTextNode(label)); b.append(l); return r; };
      const cur = day.status === 'closed' ? 'closed' : day.status === 'normal' ? 'normal' : day.status === 'off' ? 'off' : 'custom';
      const rN = day.scheduled.length ? opt('normal', '予定どおり（時間割の時間）') : null;
      const rO = day.scheduled.length ? opt('off', '休み') : null;
      const subRow = el('div', 'gb-row'); const ss = el('select'); ss.append(new Option('代わりの先生なし', ''));
      others.forEach(o => ss.append(new Option(`代わり：${o.name}先生`, String(o.id)))); ss.value = day.sub ? String(day.sub.id) : '';
      if (day.scheduled.length) { subRow.append(ss); b.append(subRow); }
      const rX = opt('closed', '🏫 休校日にする（塾がお休み。全員の勤務がなくなります）');
      const rD = opt('deleted', '🗑 削除（この日の勤務をカレンダーから消す）');
      const rC = opt('custom', '時間・時給を変える（1日に2つ以上の時間も入れられます）');
      const toCustom = () => { if (rN && rN.checked) rC.checked = true; };
      // 時間の行（はじめ〜おわり・時給）。「＋ 時間を足す」で 9:00〜12:00 と 13:00〜16:00 のように分けられる
      const slotBox = el('div'); b.append(slotBox);
      const slotRows = [];
      const addSlot = (x) => {
        const row = el('div', 'gb-row');
        const s1 = el('input'); s1.type = 'time'; s1.value = x.start; const e1 = el('input'); e1.type = 'time'; e1.value = x.end;
        const hr = el('input'); hr.type = 'number'; hr.min = 0; hr.max = 100000; hr.step = 10; hr.style.width = '120px';
        hr.placeholder = `時給（空＝${x.rate || t.hourly}円）`; hr.value = x.hourly != null ? String(x.hourly) : '';
        const del = el('button', 'btn small secondary', '×'); del.type = 'button'; del.title = 'この時間を消す';
        const o = { row, get: () => ({ start: s1.value, end: e1.value, hourly: hr.value === '' ? null : Number(hr.value) }) };
        del.onclick = () => { if (slotRows.length <= 1) return; slotRows.splice(slotRows.indexOf(o), 1); row.remove(); toCustom(); };
        s1.oninput = toCustom; e1.oninput = toCustom; hr.oninput = toCustom;
        row.classList.add('wk-slot'); row.style.gap = '4px'; s1.style.width = e1.style.width = '122px'; hr.style.width = '90px';
        row.append(s1, el('span', null, '〜'), e1, el('span', null, '時給'), hr, el('span', null, '円'), del);
        slotRows.push(o); slotBox.append(row);
      };
      const first = day.slots && day.slots.length ? day.slots : [{ start: day.start || (day.scheduled[0] || '20:00〜').slice(0, 5), end: day.end || (day.scheduled[day.scheduled.length - 1] || '〜22:00').slice(-5), hourly: day.hourlySet ? day.rate : null, rate: day.rate }];
      first.forEach(x => addSlot(x));
      const more = el('button', 'btn small secondary', '＋ 時間を足す'); more.type = 'button';
      more.onclick = () => { if (slotRows.length >= 5) return toast('時間は5つまでです'); const last = slotRows[slotRows.length - 1].get(); addSlot({ start: last.end || '13:00', end: last.end && last.end < '23:00' ? `${String(Math.min(23, Number(last.end.slice(0, 2)) + 3)).padStart(2, '0')}:${last.end.slice(3)}` : '16:00', hourly: null, rate: day.rate }); toCustom(); };
      b.append(more, el('small', 'muted', '時給は空なら、いつもの時給（この日だけ。代わりの先生にも使えます）'));
      const hr = { get value() { const v = slotRows[0].get().hourly; return v == null ? '' : String(v); } };
      ({ normal: rN, off: rO, closed: rX, custom: rC }[cur] || rC).checked = true;
      if (day.status === 'sub') b.append(el('small', 'muted', `${day.subFor.name}先生の代わりの日です。休みにすると、この代わりは消えます（${day.subFor.name}先生の休みはそのまま）。`));
      const acts = el('div', 'dialog-actions');
      const cancel = el('button', 'btn secondary', 'やめる'); cancel.type = 'button'; cancel.onclick = () => dlg.close();
      const ok = el('button', 'btn', '保存'); ok.type = 'button';
      ok.onclick = async () => {
        const v = (b.querySelector('input[name=wk-st]:checked') || {}).value;
        if (v === 'closed') {
          if (day.status === 'closed') return dlg.close();
          if (!confirm(`${md(day.day)}を休校日にしますか？（この日は、どの先生も勤務になりません）`)) return;
          dlg.close();
          if (day.status === 'extra' || day.status === 'sub') { try { await api('PUT', '/api/admin/work/day', { userId: t.id, day: day.day, status: 'normal' }); } catch (e) { return toast(e.message); } }
          return call('PUT', '/api/admin/work/closed', { day: day.day, on: true }, '休校日にしました');
        }
        if (day.status === 'closed') { try { await api('PUT', '/api/admin/work/closed', { day: day.day, on: false }); } catch (e) { return toast(e.message); } }
        let body = { userId: t.id, day: day.day, status: v };
        if (v === 'deleted' && !confirm(`${md(day.day)}の勤務を削除しますか？（カレンダーから消えて、給料にも入りません）`)) return;
        if (v === 'off' && day.scheduled.length && ss.value) Object.assign(body, { subId: Number(ss.value), hourly: hr.value === '' ? null : Number(hr.value) });
        if (v === 'custom') Object.assign(body, { slots: slotRows.map(o => o.get()) });
        dlg.close(); await call('PUT', '/api/admin/work/day', body, '保存しました');
      };
      acts.append(cancel, ok); b.append(acts); dlg.append(b);
      dlg.addEventListener('close', () => dlg.remove());
      document.body.append(dlg); dlg.showModal();
    }
  }
  window.AdminWork = { load };
})();
