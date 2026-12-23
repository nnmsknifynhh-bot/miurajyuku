(function () {
  const { api } = window.App;
  const $ = (s) => document.querySelector(s);

  let trialCode = null;
  (async () => {
    try { await api('GET', '/api/me'); location.replace('/app'); return; } catch (e) { /* 未ログイン */ }
    const { needsSetup } = await api('GET', '/api/setup-status').catch(() => ({ needsSetup: false }));
    if (!needsSetup && location.hash === '#parent') { $('#parent-form').hidden = false; $('#parent-code').focus(); return; }
    // 友だちからの招待リンク（#trial=コード）
    const tm = /^#trial=((?:t\d+~)?[A-Za-z0-9]+)$/.exec(location.hash);
    if (!needsSetup && tm) {
      trialCode = tm[1];
      const info = await api('GET', '/api/trial/info?code=' + encodeURIComponent(trialCode)).catch(() => ({ ok: false, error: '通信できませんでした' }));
      if (!info.ok) { $('#trial-bad').textContent = info.error; $('#trial-bad').hidden = false; $('#login-form').hidden = false; return; }
      const sch = info.school || '三浦塾';
      $('#trial-from').textContent = info.inviter ? `🎉 ${info.inviter}さんから、${sch}の自習室に招待されました！` : `🎉 ${sch}の自習室に招待されました！`;
      $('#trial-days').textContent = `${info.week ? '友だち紹介ウィーク中！ ' : ''}${info.days}日間、オンライン自習室を体験できます。`;
      $('#trial-form').hidden = false; $('#trial-name').focus(); return;
    }
    // 体験期間が終わった人
    try { const t = Number(localStorage.getItem('juku-trial-until')); if (t && t < Date.now()) $('#trial-over').hidden = false; } catch (e) {}
    $(needsSetup ? '#setup-form' : '#login-form').hidden = false;
    (needsSetup ? $('#setup-name') : $('#login-id')).focus();
  })();

  document.querySelector('.pw-toggle').addEventListener('click', () => {
    const i = $('#login-pw');
    i.type = i.type === 'password' ? 'text' : 'password';
  });

  // 前に入れた塾コード（三浦塾は空）
  try { const sc = localStorage.getItem('juku-school'); if (sc) { $('#login-school').value = sc; $('#parent-school').value = sc; } } catch (e) {}
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter || e.target.querySelector('button[type=submit]');
    btn.disabled = true; $('#login-error').textContent = '';
    try {
      const school = $('#login-school').value.trim();
      await api('POST', '/api/login', { loginId: $('#login-id').value, password: $('#login-pw').value, school });
      try { localStorage.setItem('juku-school', school); } catch (e2) {}
      location.replace('/app');
    } catch (err) {
      $('#login-error').textContent = err.message;
      btn.disabled = false;
    }
  });

  // 保護者の登録（招待コード）
  $('#to-parent').addEventListener('click', (e) => { e.preventDefault(); $('#login-form').hidden = true; $('#parent-form').hidden = false; $('#parent-code').focus(); });
  $('#to-login').addEventListener('click', (e) => { e.preventDefault(); $('#parent-form').hidden = true; $('#login-form').hidden = false; });
  $('#parent-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; $('#parent-error').textContent = '';
    try {
      await api('POST', '/api/parent/register', { school: $('#parent-school').value.trim(), code: $('#parent-code').value, displayName: $('#parent-name').value, parentLabel: $('#parent-label').value || null, loginId: $('#parent-id').value, password: $('#parent-pw').value });
      location.replace('/app');
    } catch (err) {
      $('#parent-error').textContent = err.message;
      btn.disabled = false;
    }
  });

  $('#trial-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; $('#trial-error').textContent = '';
    try {
      const r = await api('POST', '/api/trial/start', { code: trialCode, name: $('#trial-name').value, grade: $('#trial-grade').value });
      try { localStorage.setItem('juku-trial-until', String(r.until)); } catch (e2) {}
      location.replace('/app');
    } catch (err) {
      $('#trial-error').textContent = err.message;
      btn.disabled = false;
    }
  });

  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; $('#setup-error').textContent = '';
    try {
      await api('POST', '/api/setup', { displayName: $('#setup-name').value, loginId: $('#setup-id').value, password: $('#setup-pw').value });
      location.replace('/admin');
    } catch (err) {
      $('#setup-error').textContent = err.message;
      btn.disabled = false;
    }
  });
})();
