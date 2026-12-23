// 🏢 全国の塾（全体のオーナーだけ）：塾の登録・契約の状態・利用状況（人数だけ。名前などは出さない）
(function () {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const STATUS = { trial: 'お試し', active: '契約中', paused: '一時停止', ended: '解約' };
  const day = (iso) => { if (!iso) return '—'; const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  async function load(root, { api, toast }) {
    root.innerHTML = '';
    const reload = () => load(root, { api, toast });
    let data;
    try { data = await api('GET', '/api/platform/schools'); } catch (e) { root.append(el('p', 'notice', e.message)); return; }

    const box = el('div', 'room-box');
    box.append(el('h3', null, '🏢 加盟している塾'),
      el('p', 'hint', '塾ごとにデータは完全に分かれています。ここには人数だけを出し、生徒の名前などの個人情報は出しません。'));
    const wrap = el('div'); wrap.style.overflowX = 'auto';
    const t = el('table', 'logs'), h = el('tr');
    for (const c of ['塾名', '塾コード', '契約', '生徒', '保護者', '先生', '教室長', '今日自習', '最後のログイン']) h.append(el('th', null, c));
    t.append(h);
    for (const s of data.schools) {
      const tr = el('tr');
      tr.append(el('td', null, s.name), el('td', null, s.code));
      const st = el('td');
      if (s.num === 0) st.textContent = '（運営）';
      else {
        const sel = el('select');
        for (const [k, v] of Object.entries(STATUS)) { const o = el('option', null, v); o.value = k; o.selected = k === s.status; sel.append(o); }
        sel.onchange = async () => {
          if ((sel.value === 'paused' || sel.value === 'ended') && !confirm(`${s.name} を「${STATUS[sel.value]}」にすると、その塾の人はログインできなくなります。よいですか？`)) { sel.value = s.status; return; }
          try { await api('PATCH', `/api/platform/schools/${s.num}`, { status: sel.value }); toast('変えました'); reload(); } catch (e) { toast(e.message); sel.value = s.status; }
        };
        st.append(sel);
      }
      const u = s.usage;
      tr.append(st, el('td', null, String(u.students)), el('td', null, String(u.parents)), el('td', null, String(u.teachers)), el('td', null, String(u.admins)), el('td', null, String(u.todayStudy)), el('td', null, day(u.lastLogin)));
      t.append(tr);
    }
    wrap.append(t); box.append(wrap);

    // 新しい塾を登録する
    const add = el('div', 'room-box');
    add.append(el('h3', null, '➕ 新しい塾を登録'),
      el('p', 'hint', '教材・テスト・問題は空から始まります（三浦塾の教材は写りません）。登録したら、塾コード・教室長のログインID・パスワードを、その塾の教室長に伝えてください。'));
    const f = el('form', 'form-grid');
    const field = (label, id, attrs = {}) => { const l = el('label', 'field', label); const i = el('input'); i.id = id; Object.assign(i, attrs); l.append(i); f.append(l); return i; };
    const name = field('塾名', 'pf-name', { maxLength: 40, required: true, placeholder: '例：○○学習塾' });
    const code = field('塾コード（ログインのときに入れる。半角英数字とハイフン）', 'pf-code', { maxLength: 24, required: true, placeholder: '例：maru-juku', autocapitalize: 'off' });
    const an = field('教室長の名前', 'pf-admin-name', { maxLength: 20, required: true });
    const al = field('教室長のログインID', 'pf-admin-id', { maxLength: 32, required: true, autocapitalize: 'off' });
    const ap = field('教室長のはじめのパスワード（8文字以上）', 'pf-admin-pw', { type: 'text', minLength: 8, required: true, autocomplete: 'new-password' });
    const btn = el('button', 'btn', 'この塾を登録する'); btn.type = 'submit';
    f.append(btn);
    f.onsubmit = async (e) => {
      e.preventDefault(); btn.disabled = true;
      try {
        await api('POST', '/api/platform/schools', { name: name.value, code: code.value, adminName: an.value, adminLoginId: al.value, adminPassword: ap.value });
        toast(`${name.value} を登録しました`); reload();
      } catch (err) { toast(err.message); btn.disabled = false; }
    };
    add.append(f);
    add.style.marginTop = '16px';
    root.append(box, add);
  }

  window.AdminPlatform = { load };
})();
