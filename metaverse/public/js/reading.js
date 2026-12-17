// 英語の音読の練習（無料のブラウザの聞き取りで採点）
// - 単元をえらぶ → 「🎤 読みはじめる」→ 読む → 「読みおわった」
// - 聞き取れた単語の割合が点数。聞き取れなかった単語は赤。赤い単語のある文は日本語訳を出す
// - 合格の条件は「訳だけで練習」と【本番】で同じ：90点以上・時間内・聞き取れなかった単語が本文の0.5割まで（最低2つ）
// - 「🔊 お手本」は端末の読み上げ（無料）
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let PASS = 90; // 合格ライン（サーバーの設定でかわる）
  // スピーキング：聞き取れなかった単語は、本文の0.5割（最低2つ）までOK。数はサーバーが単元ごとに決めて送る（u.maxMiss）
  const maxMissOf = (u) => (u && Number.isInteger(u.maxMiss) ? u.maxMiss : 2);

  // ── 単語をそろえる（大文字小文字・記号・短縮形） ──
  const CONTR = { "i'm": 'i am', "can't": 'can not', "cannot": 'can not', "won't": 'will not', "let's": 'let us', "it's": 'it is', "that's": 'that is', "what's": 'what is', "where's": 'where is', "there's": 'there is', "here's": 'here is', "he's": 'he is', "she's": 'she is', "who's": 'who is', "how's": 'how is' };
  // 数字は英語のつづりにそろえる（「10」と「ten」を同じにする。音声の機械は数字で書くことが多いため）
  const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const ORD = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
  function numWords(n) {
    if (n < 20) return [ONES[n]];
    if (n < 100) return [TENS[Math.floor(n / 10)], ...(n % 10 ? [ONES[n % 10]] : [])];
    if (n < 1000) return [ONES[Math.floor(n / 100)], 'hundred', ...(n % 100 ? numWords(n % 100) : [])];
    // 年（1100〜1999・2010〜2099）は「nineteen ninety」「twenty twenty six」の読み方
    if ((n >= 1100 && n <= 1999) || (n >= 2010 && n <= 2099)) return [...numWords(Math.floor(n / 100)), ...(n % 100 ? (n % 100 < 10 ? ['oh', ONES[n % 100]] : numWords(n % 100)) : ['hundred'])];
    if (n < 1000000) return [...numWords(Math.floor(n / 1000)), 'thousand', ...(n % 1000 ? numWords(n % 1000) : [])];
    return String(n).split('').map(d => ONES[Number(d)]);
  }
  const ordWords = (n) => { const w = numWords(n), last = w[w.length - 1]; w[w.length - 1] = ORD[last] || (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th'); return w; };
  function toks(word) {
    // ハイフン・コロン・数字と文字のさかい目で分ける（twenty-six → twenty six、3-D → 3 d、7:30 → 7 30）
    const parts = String(word).toLowerCase().replace(/[’‘]/g, "'").replace(/[-:\/]/g, ' ').replace(/(\d)(?=[a-z])(?!(st|nd|rd|th)\b)/g, '$1 ').replace(/([a-z])(?=\d)/g, '$1 ').split(/\s+/);
    const out = [];
    for (const p of parts) {
      let w = p.replace(/[^a-z0-9']/g, '');
      if (!w) continue;
      const ord = w.match(/^(\d+)(st|nd|rd|th)$/);
      if (ord) { out.push(...ordWords(Number(ord[1]))); continue; }
      if (/^\d+$/.test(w)) { out.push(...numWords(Number(w))); continue; }
      if (CONTR[w]) { out.push(...CONTR[w].split(' ')); continue; }
      w = w.replace(/n't$/, ' not').replace(/'re$/, ' are').replace(/'ve$/, ' have').replace(/'ll$/, ' will').replace(/'d$/, ' would').replace(/'m$/, ' am').replace(/'s$/, 's').replace(/'/g, '');
      out.push(...w.split(' ').filter(Boolean));
    }
    return out;
  }
  const wordsOf = (t) => String(t || '').split(/\s+/).map(w => w.replace(/^[^A-Za-z0-9'’]+|[^A-Za-z0-9'’]+$/g, '')).filter(Boolean);
  // 人の名前など（文の途中の大文字の単語。例：Tanaka Hana）：英語の聞き取りでは文字にならないことが多いので、
  // その場所で何か言っていれば（前後の単語のあいだに聞こえた言葉があれば）言えたことにする
  function nameMask(words) {
    const cap = (w) => /^[A-Z][a-z]/.test(w) && !/^I('|’|$)/.test(w);
    const ends = (w) => /[.?!]["'”’]?$/.test(w || '');
    const m = words.map((w, i) => cap(w) && i > 0 && !ends(words[i - 1]));
    // 文の頭でも、すぐ後ろが名前ならいっしょに名前（Tanaka Hana is ...）
    for (let i = words.length - 2; i >= 0; i--) if (!m[i] && cap(words[i]) && m[i + 1] && !ends(words[i])) m[i] = true;
    return m;
  }
  // hitJ[k]：本文の k 番目の音が、聞こえた言葉の何番目と合ったか（-1＝合っていない）
  function nameFill(words, owner, hitJ, m) {
    const mask = nameMask(words), filled = new Set();
    for (let k = 0; k < owner.length; k++) {
      if (hitJ[k] >= 0 || !mask[owner[k]]) continue;
      let a = k - 1; while (a >= 0 && hitJ[a] < 0) a--;
      let b = k + 1; while (b < owner.length && hitJ[b] < 0) b++;
      const from = a >= 0 ? hitJ[a] : -1, to = b < owner.length ? hitJ[b] : m;
      if (to - from - 1 >= 1) filled.add(k); // あいだに聞こえた言葉がある
    }
    return filled;
  }
  // 本文の単語のうち、聞き取れたもの（順番どおりにいちばん多く合うところをさがす）
  // ── くらべ方をやさしくする（練習の聞き取り用）──
  // 同じ音の単語は同じあつかい（聞き取りが別のつづりで文字にすることがあるため）
  const HOMO = [['to', 'two', 'too'], ['there', 'their'], ['here', 'hear'], ['know', 'no'], ['write', 'right'], ['for', 'four'], ['one', 'won'], ['by', 'buy', 'bye'], ['see', 'sea'], ['meet', 'meat'], ['week', 'weak'], ['hour', 'our'], ['eight', 'ate'], ['new', 'knew'], ['son', 'sun'], ['wear', 'where'], ['whole', 'hole'], ['piece', 'peace'], ['red', 'read'], ['flower', 'flour'], ['made', 'maid'], ['tail', 'tale'], ['wait', 'weight'], ['would', 'wood'], ['i', 'eye'], ['be', 'bee'], ['so', 'sew'], ['blue', 'blew'], ['ok', 'okay']];
  const HOMO_OF = new Map(); HOMO.forEach((g, i) => g.forEach(w => HOMO_OF.set(w, i)));
  // 短い単語（a・the など）：日本語の発音だと文字にならないことが多いので、言えていなくても「言えた」にする
  const EASY = new Set(['a', 'an', 'the', 'to', 'of']);
  const stem = (w) => w.length > 4 ? w.replace(/(ies|es|s|ed|d|ing)$/, '') : w.replace(/s$/, '');
  function lev1(a, b) { // 1文字ちがいまで（入れかえ・たりない・多い）
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, d = 0;
    while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
    return d + (a.length - i) + (b.length - j) <= 1;
  }
  function sameWord(a, b) {
    if (a === b) return true;
    if (HOMO_OF.has(a) && HOMO_OF.get(a) === HOMO_OF.get(b)) return true;
    if (a.length >= 3 && b.length >= 3 && stem(a) === stem(b)) return true; // dog / dogs、play / played
    return a.length >= 5 && b.length >= 5 && lev1(a, b);
  }
  function grade(words, heard) {
    const P = [], owner = [];
    words.forEach((w, i) => toks(w).forEach(t => { P.push(t); owner.push(i); }));
    const H = [];
    for (const w of String(heard).split(/\s+/)) H.push(...toks(w));
    const n = P.length, m = H.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    const eq = (i, j) => sameWord(P[i], H[j]);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = eq(i, j) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const hit = new Array(n).fill(false), hitJ = new Array(n).fill(-1);
    for (let i = 0, j = 0; i < n && j < m;) { if (eq(i, j)) { hit[i] = true; hitJ[i] = j; i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++; }
    for (const k of nameFill(words, owner, hitJ, m)) hit[k] = true; // 名前は、その場所で何か言っていればOK
    if (m) P.forEach((t, k) => { if (EASY.has(t)) hit[k] = true; }); // 短い単語は、何か言っていればOK
    const ok = words.map(() => true);
    hit.forEach((h, k) => { if (!h) ok[owner[k]] = false; });
    const score = words.length ? Math.round(ok.filter(Boolean).length / words.length * 100) : 0;
    return { ok, score };
  }

  // 🌸 合格の花吹雪（big：本番のクリア＝たくさん・大きな文字つき）
  function celebrate(big, text) {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cv = document.createElement('canvas'); cv.className = 'rd-confetti';
    const W = cv.width = innerWidth * (devicePixelRatio || 1), H = cv.height = innerHeight * (devicePixelRatio || 1);
    document.body.append(cv);
    const g = cv.getContext('2d'), dpr = devicePixelRatio || 1;
    const COLORS = ['#ff8fb1', '#ffc2d6', '#ffd43b', '#4dabf7', '#69db7c', '#b197fc', '#ffa94d'];
    const N = big ? 160 : 70, ps = [];
    for (let i = 0; i < N; i++) {
      const petal = Math.random() < 0.55;
      ps.push({ x: Math.random() * W, y: -Math.random() * H * 0.6 - 20, vx: (Math.random() - 0.5) * 2.2 * dpr, vy: (1.6 + Math.random() * 2.6) * dpr, r: (petal ? 7 + Math.random() * 6 : 4 + Math.random() * 4) * dpr,
        a: Math.random() * Math.PI * 2, va: (Math.random() - 0.5) * 0.2, sw: Math.random() * Math.PI * 2, petal, c: petal ? COLORS[Math.random() < 0.7 ? 0 : 1] : COLORS[Math.floor(Math.random() * COLORS.length)] });
    }
    if (big && text) { const b = document.createElement('div'); b.className = 'rd-banner'; b.textContent = text; document.body.append(b); setTimeout(() => b.remove(), 3200); }
    const t0 = performance.now(), DUR = big ? 4200 : 2800;
    (function frame(now) {
      const t = now - t0;
      g.clearRect(0, 0, W, H);
      g.globalAlpha = t > DUR - 700 ? Math.max(0, (DUR - t) / 700) : 1;
      for (const p of ps) {
        p.sw += 0.05; p.x += p.vx + Math.sin(p.sw) * 0.8 * dpr; p.y += p.vy; p.a += p.va;
        g.save(); g.translate(p.x, p.y); g.rotate(p.a); g.fillStyle = p.c;
        if (p.petal) { g.beginPath(); g.ellipse(0, 0, p.r, p.r * 0.55, 0, 0, Math.PI * 2); g.fill(); g.fillStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.ellipse(-p.r * 0.3, -p.r * 0.1, p.r * 0.35, p.r * 0.18, 0, 0, Math.PI * 2); g.fill(); }
        else g.fillRect(-p.r, -p.r * 0.45, p.r * 2, p.r * 0.9);
        g.restore();
      }
      if (t < DUR) requestAnimationFrame(frame); else cv.remove();
    })(t0);
  }

  function create({ api, toast, getUser, onClose, onActivity }) {
    // いま何をしているか（先生・オーナーの画面に出す）
    const act = (kind, title) => { if (onActivity) onActivity(kind, title || ''); };
    const st = { units: [], unit: null, rec: null, recording: false, finals: [], interim: '', startAt: 0, lastAt: 0, timer: null, showJa: false, result: null };
    const root = $('#reading');

    async function open() {
      root.hidden = false;
      showList();
      try { const d = await api('GET', '/api/reading/units'); st.units = d.units; PASS = d.passScore || 90; showList(); } catch (e) { toast(e.message); }
    }
    function close() { stopRec(true); root.hidden = true; act(null); if (window.speechSynthesis) speechSynthesis.cancel(); if (onClose) onClose(); }
    $('#rd-close').onclick = close;
    $('#rd-back').onclick = () => { stopRec(true); showList(); };

    function showList() {
      st.unit = null; act('rd-list');
      $('#rd-back').hidden = true; $('#rd-title').textContent = '🔁 音読の練習';
      const body = $('#rd-body'); body.textContent = '';
      if (!SR) body.append(el('p', 'rd-warn', 'この端末（ブラウザ）では英語の聞き取りが使えません。iPad・iPhone は Safari、パソコン・Android は Chrome で開いてください。お手本を聞くことはできます。'));
      if (!st.units.length) { body.append(el('p', 'muted', 'まだ練習できる単元がありません。先生が登録するまで待ってね。')); return; }
      body.append(el('p', 'muted', `①「英文で練習」→ ②「訳だけで練習」（日本語訳だけを見て英語を言う）→ ③ 📝【本番】（訳だけ）。②で${PASS}点以上・時間内を出すと、【本番】を受けられるよ。`));
      const list = el('div', 'rd-units');
      const staff = getUser().role !== 'student';
      for (const u of st.units) {
        const row = el('div', 'rd-unit');
        const showGrade = staff || u.grade !== getUser().grade; // 小学生が中1の単元をえらぶとき、学年を出す
        const left = el('span'); left.append(el('b', null, (showGrade && !staff ? `【${u.grade}】` : '') + u.title), el('small', null, `${staff ? u.grade + '・' : ''}${u.words}語・⏱ ${mmss(u.limit)}`));
        const st2 = el('small', 'rd-status');
        st2.textContent = u.test.passed ? `🏅 【本番】クリア（${u.test.best}点）`
          : u.practice.passed ? `✅ ${u.practice.teacherOk ? '先生OK' : '訳だけで合格'} → 【本番】へ！（クリアで +${u.test.nextPoints}pt）`
          : u.practice.enPassed ? `✅ 英文で合格 → 次は「訳だけ」で練習（${u.practice.best != null ? u.practice.best + '点' : 'まだ'}）`
          : u.practice.count ? `英文で練習 ${u.practice.enBest}点（${u.practice.count}回）` : 'はじめて';
        left.append(st2);
        const btns = el('span', 'rd-unit-btns');
        const p = el('button', 'btn small secondary', '🔤 英文で練習'); p.type = 'button'; p.onclick = () => showUnit(u, 'practice');
        const j = el('button', 'btn small secondary', '🇯🇵 訳だけで練習'); j.type = 'button'; j.onclick = () => showUnit(u, 'jaPractice');
        const t = el('button', 'btn small', '📝【本番】'); t.type = 'button';
        t.disabled = !(u.practice.passed || staff);
        t.title = t.disabled ? `「訳だけで練習」で${PASS}点以上・時間内を出すと【本番】を受けられるよ` : '';
        t.onclick = () => showUnit(u, 'test');
        btns.append(p, j, t);
        // ✍️ ライティング（音読テストに合格した単元）
        if ((u.test.passed || staff) && u.grade !== '大人' && getUser().grade !== '大人') { // 大人英会話はライティングなし
          const wr = u.writing || {};
          const wp = el('button', 'btn small secondary', '✍️ 書く練習'); wp.type = 'button'; wp.onclick = () => showUnit(u, 'wPractice');
          const wt = el('button', 'btn small', '📝 ライティング'); wt.type = 'button';
          const notNow = !staff && wr.testNow === false;
          wt.disabled = !(wr.practicePassed || staff) || notNow;
          wt.title = notNow ? wr.testMsg : wt.disabled ? '書く練習で100点を出すと受けられるよ' : '';
          wt.onclick = () => showUnit(u, 'wTest');
          const br = el('span', 'rd-break'); btns.append(br, wp, wt);
          const ws = el('small', 'rd-status');
          ws.textContent = wr.testPassed ? `✍️🏅 ライティングクリア` : wr.practicePassed ? (notNow ? `✍️ 書く練習で100点 → ${String(wr.testMsg || '').replace(/^📝 /, '')}（クリアで +${wr.nextPoints}pt）` : `✍️ 書く練習で100点 → ライティングへ！（クリアで +${wr.nextPoints}pt）`) : wr.practiceCount ? `✍️ 書く練習 ${wr.practiceBest}点（${wr.practiceCount}回）` : '✍️ 次はライティング（書く練習から）';
          left.append(ws);
        }
        row.append(left, btns); list.append(row);
      }
      body.append(list);
    }

    function showUnit(u, mode = 'practice') {
      st.unit = u; st.result = null; st.showJa = false; st.mode = mode;
      act(({ practice: 'rd-practice', jaPractice: 'rd-ja', test: 'rd-test', wPractice: 'w-practice', wTest: 'w-test' })[mode], u.title);
      if (mode === 'wPractice' || mode === 'wTest') { st.wres = null; st.wimg = null; $('#rd-back').hidden = false; $('#rd-title').textContent = (mode === 'wTest' ? '📝 ライティング：' : '✍️ 書く練習：') + u.title; return renderWriting(); }
      $('#rd-back').hidden = false; $('#rd-title').textContent = ({ test: '📝【本番】', jaPractice: '🇯🇵 訳だけで練習：', practice: '🔤 英文で練習：' })[mode] + u.title;
      render();
    }
    // ═════ ✍️ ライティング：日本語訳を見てノートに書く → 撮る → 文字を読み取ってくらべる ═════
    const W_LABEL = { case: '大文字・小文字', punct: 'ピリオド・？・アポストロフィなど', spell: 'つづり', missing: '書いていない' };
    function renderWriting() {
      const u = st.unit, r = st.wres, body = $('#rd-body'); body.textContent = '';
      const test = st.mode === 'wTest';
      body.append(el('p', 'muted', r ? '' : `日本語訳を見て、ノートに英文を書こう（時間は自由）。大文字・小文字、ピリオド・？・アポストロフィ（'）もしっかり。話す人の名前は書かなくていいよ。書けたら「📸 ノートを撮る」。100点で${test ? 'クリア' : '合格'}！`));
      const pas = el('div', 'rd-passage');
      let k = 0;
      for (const line of u.lines) {
        const row = el('div', 'rd-line');
        if (line.speaker) row.append(el('span', 'rd-speaker', line.speaker));
        if (!r) row.append(el('p', 'rd-ja big', line.ja || '（この文の訳はまだありません）'));
        else {
          const en = el('p', 'rd-en');
          for (const tok of String(line.en).split(/\s+/).filter(Boolean)) {
            const w = r.words[k++] || { status: 'ok' };
            const span = el('span', w.status === 'ok' ? null : 'w-' + w.status, tok + ' ');
            if (w.status !== 'ok') span.title = `${W_LABEL[w.status]}${w.got ? `：あなたは「${w.got}」` : ''}`;
            en.append(span);
          }
          row.append(en);
          if (line.ja) row.append(el('p', 'rd-ja', line.ja));
        }
        pas.append(row);
      }
      body.append(pas);
      if (r) {
        const res = el('div', 'rd-result' + (r.passed ? ' ok' : ''));
        res.append(el('b', 'rd-score', `${r.score}点`), el('span', null, test ? `ライティング（${r.attempt}回目）` : '書く練習'));
        const bad = r.words.filter(w => w.status !== 'ok');
        res.append(el('p', null, r.passed ? (test ? (r.points ? `🎉 クリア！ +${r.points}ポイント！` : r.alreadyCleared ? '🎉 クリア！（この単元はもうポイントをもらっているよ）' : '🎉 クリア！') : '🎉 100点！ ライティングを受けられるよ') : `${test ? '🔁 再テスト' : '🔁 もう一度'}：あと${bad.length + r.extra.length}か所。${bad.some(w => w.status === 'missing') ? '抜けている単語があります。' : ''}下をたしかめて、書きなおしてね`));
        for (const st3 of ['spell', 'missing', 'case', 'punct']) {
          const list = bad.filter(w => w.status === st3);
          if (list.length) res.append(el('small', 'rd-sub w-sum-' + st3, `${({ spell: '✏️', missing: '🔇', case: '🔠', punct: '❗' })[st3]} ${W_LABEL[st3]}：${list.slice(0, 10).map(w => w.got ? `${w.got} → ${w.ref}` : w.ref).join('・')}${list.length > 10 ? ' ほか' : ''}`));
        }
        if (r.extra.length) res.append(el('small', 'rd-sub', `➕ 本文にない単語：${r.extra.slice(0, 10).join('・')}`));
        res.append(el('small', 'rd-sub', `📄 読み取った文：${(r.written || []).join(' / ').slice(0, 300)}`));
        res.append(el('small', 'rd-sub', '字がちゃんと読み取られていないときは、明るいところで、ノートをまっすぐ撮りなおしてね'));
        body.append(res);
        if (!test && r.passed) { const go = el('button', 'btn small', '📝 ライティングへ'); go.type = 'button'; go.onclick = () => showUnit(u, 'wTest'); body.append(go); }
      }
      if (st.wimg) { const im = el('img', 'w-preview'); im.src = st.wimg.url; im.alt = 'ノートの写真'; body.append(im); }
      const btns = el('div', 'rd-btns');
      const file = el('input'); file.type = 'file'; file.accept = 'image/*'; file.setAttribute('capture', 'environment'); file.hidden = true;
      const shot = el('button', 'btn rd-big' + (st.wimg ? ' secondary' : ''), st.wimg ? '📸 撮りなおす' : r ? '📸 書きなおして撮る' : '📸 ノートを撮る'); shot.type = 'button'; shot.onclick = () => file.click();
      file.onchange = () => {
        const f = file.files[0]; if (!f) return;
        const im = new Image();
        im.onload = () => {
          const k2 = Math.min(1, 1800 / Math.max(im.naturalWidth, im.naturalHeight)), cv = document.createElement('canvas');
          cv.width = Math.round(im.naturalWidth * k2); cv.height = Math.round(im.naturalHeight * k2);
          cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
          URL.revokeObjectURL(im.src);
          cv.toBlob(b => { if (st.wimg) URL.revokeObjectURL(st.wimg.url); st.wimg = { blob: b, url: URL.createObjectURL(b) }; st.wres = null; renderWriting(); }, 'image/jpeg', 0.85);
        };
        im.src = URL.createObjectURL(f);
      };
      btns.append(file, shot);
      if (st.wimg) {
        const send = el('button', 'btn rd-big', st.wsending ? '読み取り中…' : '✅ 採点する'); send.type = 'button'; send.disabled = !!st.wsending;
        send.onclick = async () => {
          st.wsending = true; renderWriting();
          try {
            const res = await fetch(`/api/reading/writing?unitId=${u.id}&mode=${test ? 'test' : 'practice'}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'image/jpeg' }, body: st.wimg.blob });
            const d = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(d.error || '採点できませんでした');
            st.wres = d; URL.revokeObjectURL(st.wimg.url); st.wimg = null;
            if (d.passed) celebrate(test, test ? (d.points ? `✍️ ライティングクリア！ +${d.points}ポイント` : '✍️ ライティングクリア！') : null);
            const wr = u.writing || (u.writing = {});
            if (test) { wr.testCount = (wr.testCount || 0) + 1; if (d.passed) wr.testPassed = true; if (d.points) toast(`🏅 ライティングクリア！ +${d.points}ポイント`, 6000); }
            else { wr.practiceCount = (wr.practiceCount || 0) + 1; wr.practiceBest = Math.max(wr.practiceBest || 0, d.score); if (d.passed) wr.practicePassed = true; }
          } catch (e) { toast(e.message, 6000); }
          st.wsending = false; renderWriting();
        };
        btns.append(send);
      }
      body.append(btns);
    }

    function render() {
      const u = st.unit, r = st.result, body = $('#rd-body'); body.textContent = '';
      const top = el('div', 'rd-top');
      const timer = el('span', 'rd-timer', `⏱ ${mmss(st.recording ? (Date.now() - st.startAt) / 1000 : r ? r.seconds : 0)} / ${mmss(u.limit)}`); timer.id = 'rd-timer';
      const ja = el('button', 'btn small secondary', st.showJa ? '👀 訳をかくす' : '👀 訳を見る'); ja.type = 'button';
      ja.onclick = () => { st.showJa = !st.showJa; render(); };
      const test = st.mode === 'test';
      const jaOnly = st.mode === 'test' || st.mode === 'jaPractice'; // 日本語訳だけを見て英語を言う（終わったら英文と赤い単語を見せる）
      const hideEn = jaOnly && !r;
      ja.hidden = jaOnly;
      const model = el('button', 'btn small secondary', '🔊 お手本'); model.type = 'button'; model.onclick = speakModel; model.hidden = !window.speechSynthesis || hideEn;
      const rateSel = el('select', 'rd-rate'); rateSel.setAttribute('aria-label', 'お手本の速さ'); RATES.forEach(([n, r]) => rateSel.append(new Option(n, String(r)))); rateSel.value = String(modelRate); rateSel.hidden = model.hidden;
      rateSel.onchange = () => { modelRate = Number(rateSel.value); try { localStorage.setItem('juku-model-rate', String(modelRate)); } catch (e) {} };
      top.append(timer, ja, model, rateSel);
      body.append(top);
      const pas = el('div', 'rd-passage');
      let wi = 0;
      for (const line of u.lines) {
        const row = el('div', 'rd-line');
        if (line.speaker) row.append(el('span', 'rd-speaker', line.speaker));
        const en = el('p', 'rd-en');
        let bad = false;
        for (const w of String(line.en).split(/\s+/).filter(Boolean)) {
          const clean = w.replace(/^[^A-Za-z0-9'’]+|[^A-Za-z0-9'’]+$/g, '');
          const span = el('span', null, w + ' ');
          if (clean) {
            if (r && !r.ok[wi]) {
              const a = r.acc ? r.acc[wi] : null;
              const weak = a !== null && a !== undefined; // 言えたが発音があやしい（テストだけわかる）
              span.className = weak ? 'weak' : 'ng'; bad = true;
              span.title = weak ? `発音 ${a}点（押すとお手本）` : '言えていない・聞き取れなかった（押すとお手本）';
              span.onclick = () => { speakWord(clean); toast(weak ? `「${clean}」発音 ${a}点` : `「${clean}」は聞き取れなかったよ`, 2500); };
            }
            wi++;
          }
          en.append(span);
        }
        if (hideEn) row.append(el('p', 'rd-ja big', line.ja || '（この文の訳はまだありません）'));
        else { row.append(en); if (line.ja && (st.showJa || bad || jaOnly)) row.append(el('p', 'rd-ja', line.ja)); }
        pas.append(row);
      }
      body.append(pas);
      const live = el('p', 'rd-live'); live.id = 'rd-live'; live.hidden = !st.recording; live.textContent = st.interim ? `🎧 ${st.interim}` : '🎧 聞いています…';
      body.append(live);
      if (r) {
        const res = el('div', 'rd-result' + (r.passed ? ' ok' : ''));
        res.append(el('b', 'rd-score', `${r.score}点`), el('span', null, `時間 ${mmss(r.seconds)}（制限 ${mmss(u.limit)}）`));
        if (test && r.accuracy != null) res.append(el('small', 'rd-sub', `発音の正確さ ${r.accuracy}・なめらかさ ${r.fluency}・読みもれなし ${r.completeness}`));
        if (test && r.heard != null) res.append(el('small', 'rd-sub', `🎧 聞き取った英語：${r.heard || '（なし）'}`));
        const msg = test
          ? (r.passed ? (r.points ? `🎉 クリア！（${r.attempt}回目） +${r.points}ポイント！` : r.alreadyCleared ? '🎉 クリア！（この単元はもうポイントをもらっているよ）' : '🎉 クリア！') : r.score < PASS ? `赤い単語を、お手本を聞いてからもう一度！ ${PASS}点まであと少し` : `点数はOK！ 制限時間（${mmss(u.limit)}）の中で読めるように、もう一度`)
          : st.mode === 'practice' ? (r.passed ? '🎉 英文で合格！ 次は「訳だけ」で言えるか練習しよう' : r.score < PASS ? `赤い単語を、お手本を聞いてからもう一度！ ${PASS}点まであと少し` : `点数はOK！ 制限時間（${mmss(u.limit)}）の中で読めるように、もう一度`)
          : (r.passed ? '🎉 訳だけで合格！ 【本番】を受けられるよ' : r.score < PASS ? `赤い単語を、お手本を聞いてからもう一度！ ${PASS}点まであと少し` : `点数はOK！ 制限時間（${mmss(u.limit)}）の中で読めるように、もう一度`);
        const missFail = !r.passed && r.missing > maxMissOf(u) && r.score >= PASS && r.seconds <= u.limit;
        res.append(el('p', null, missFail ? `🔁 再テスト：聞き取れなかった単語が${r.missing}つ（${maxMissOf(u)}つまでOK）。点数はOKなので、赤い単語（the・a なども）をはっきり言おう！` : msg));
        // 何がいけなかったか：言えていない単語・発音をもう少しの単語
        const words = wordsOf(u.lines.map(l => l.en).join(' '));
        const miss = [], weak = [];
        words.forEach((w, i) => { if (r.ok[i]) return; const a = r.acc ? r.acc[i] : null; if (a !== null && a !== undefined) weak.push(`${w}（${a}点）`); else miss.push(w); });
        if (miss.length) res.append(el('small', 'rd-sub' + (miss.length > maxMissOf(u) ? ' w-alert' : ''), `🔇 言えていない・聞き取れなかった単語（赤）：${miss.length}語${miss.length > maxMissOf(u) ? `（${maxMissOf(u)}つまでOKなので再テスト）` : `（${maxMissOf(u)}つまでOK）`} … ${miss.slice(0, 12).join('・')}${miss.length > 12 ? ' ほか' : ''}`));
        if (weak.length) res.append(el('small', 'rd-sub', `🗣 発音をもう少し（オレンジ）：${weak.slice(0, 10).join('・')}${weak.length > 10 ? ' ほか' : ''}`));
        if (r.seconds > u.limit) res.append(el('small', 'rd-sub', `⏱ 時間が ${r.seconds - u.limit}秒 オーバー`));
        if (miss.length || weak.length) res.append(el('small', 'rd-sub', '色のついた単語を押すと、お手本の発音が聞けるよ'));
        body.append(res);
        if (st.mode === 'practice' && r.passed) { const go = el('button', 'btn small', '🇯🇵 訳だけで練習へ'); go.type = 'button'; go.onclick = () => showUnit(u, 'jaPractice'); body.append(go); }
        if (st.mode === 'jaPractice' && r.passed) { const go = el('button', 'btn small', '📝【本番】へ'); go.type = 'button'; go.onclick = () => showUnit(u, 'test'); body.append(go); }
      }
      const btns = el('div', 'rd-btns');
      if (st.recording) { const stop = el('button', 'btn rd-big', '⏹ 読みおわった'); stop.type = 'button'; stop.onclick = () => finish(); btns.append(stop); }
      else if (st.scoring) { const w = el('button', 'btn rd-big', '採点中…'); w.type = 'button'; w.disabled = true; btns.append(w); }
      else { const go = el('button', 'btn rd-big', test ? (r ? '📝 もう一度【本番】' : '📝【本番】を始める') : r ? '🔁 もう一度読む' : '🎤 読みはじめる'); go.type = 'button'; go.disabled = !SR; go.onclick = startRec; btns.append(go); }
      body.append(btns);
      if (!SR) body.append(el('p', 'rd-warn', 'この端末では聞き取りが使えません（Safari か Chrome で開いてください）'));
      if (test && !st.recording && !r) body.append(el('p', 'muted', `📝【本番】です。日本語訳を見て、英語で言おう。1回ごとに記録されるよ。合格の条件は「訳だけで練習」と同じ：${PASS}点以上・時間内（${mmss(u.limit)}）・聞き取れなかった単語${maxMissOf(u)}つまで`));
      if (st.mode === 'jaPractice' && !st.recording && !r) body.append(el('p', 'muted', `【本番】と同じように、日本語訳だけを見て英語で言おう。合格の条件も【本番】と同じ：${PASS}点以上・時間内（${mmss(u.limit)}）・聞き取れなかった単語${maxMissOf(u)}つまで`));
    }

    function speakWord(w) {
      if (!window.speechSynthesis) return;
      speechSynthesis.cancel();
      const ut = new SpeechSynthesisUtterance(w); ut.lang = 'en-US'; ut.rate = Math.min(0.75, modelRate);
      const v = speechSynthesis.getVoices().find(x => /^en(-|_)US/i.test(x.lang)); if (v) ut.voice = v;
      speechSynthesis.speak(ut);
    }
    // お手本の速さ（🐢 ゆっくり 0.6 ／ ふつう 0.75 ／ 🐇 はやめ 0.9）。端末に覚えておく
    const RATES = [['🐢 ゆっくり', 0.6], ['ふつう', 0.75], ['🐇 はやめ', 0.9]];
    let modelRate = 0.75; try { const v = Number(localStorage.getItem('juku-model-rate')); if (v) modelRate = v; } catch (e) {}
    function speakModel() {
      if (!window.speechSynthesis) return;
      speechSynthesis.cancel();
      const v = speechSynthesis.getVoices().find(x => /^en(-|_)US/i.test(x.lang)) || speechSynthesis.getVoices().find(x => /^en/i.test(x.lang));
      // 1文ずつ読む（文と文のあいだに少し間があく）
      for (const l of st.unit.lines) {
        const ut = new SpeechSynthesisUtterance(l.en);
        ut.lang = 'en-US'; ut.rate = modelRate;
        if (v) ut.voice = v;
        speechSynthesis.speak(ut);
      }
    }

    // 聞き取りの候補（1つの区切りに3つまで）から、本文といちばん合う組み合わせで採点する
    function bestGrade(interim = '') {
      const words = wordsOf(st.unit.lines.map(l => l.en).join(' '));
      const alts = (st.alts && st.alts.length === st.finals.length) ? st.alts : st.finals.map(t => [t]);
      const pick = alts.map(a => a[0] || '');
      let best = grade(words, [...pick, interim].join(' '));
      for (let i = 0; i < alts.length; i++) for (let k = 1; k < alts[i].length; k++) {
        const trial = pick.slice(); trial[i] = alts[i][k];
        const g = grade(words, [...trial, interim].join(' '));
        if (g.score > best.score) { best = g; pick[i] = alts[i][k]; }
      }
      return best;
    }
    function startRec() {
      if (!SR || st.recording) return;
      // iPhone・iPad のホーム画面アプリ：開いてから初めてのときは、先にマイクの許可だけもらう（もう一度押してもらう）
      if (window.Mic && Mic.iosPwa() && !Mic.warm) { Mic.warmUpIfNeeded(); return; }
      if (window.speechSynthesis) speechSynthesis.cancel();
      st.finals = []; st.alts = []; st.interim = ''; st.result = null; st.recording = true; st.startAt = Date.now(); st.lastAt = 0;
      const rec = new SR();
      rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 3; // 候補を3つまで見る
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const t = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) { st.finals.push(t); st.alts.push([...ev.results[i]].map(a => a.transcript).filter(Boolean)); } else interim += t;
        }
        st.interim = interim; st.lastAt = Date.now();
        const live = $('#rd-live'); if (live) live.textContent = `🎧 ${[...st.finals.slice(-1), interim].join(' ').slice(-80)}`;
        // 最後まで読めたら、自動でおわる
        const g = bestGrade(interim);
        if (g.score === 100) setTimeout(() => { if (st.recording) finish(); }, 800);
      };
      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed' || ev.error === 'audio-capture') {
          stopRec(true); render();
          if (window.Mic) Mic.explain({ name: ev.error, message: ev.message || '' }, 'マイク（聞き取り）');
          else toast('マイクが使えません。ブラウザの設定でマイクを許可してください', 6000);
        }
      };
      rec.onend = () => { if (st.recording && st.rec === rec) { try { rec.start(); } catch (e) { /* 次の機会に */ } } }; // iPhone は無音でとまるので、つづける
      st.rec = rec;
      try { rec.start(); } catch (e) { st.recording = false; if (window.Mic) Mic.explain(e, '聞き取り'); else toast('聞き取りを始められませんでした'); }
      clearInterval(st.timer);
      st.timer = setInterval(() => {
        const t = $('#rd-timer'); if (!t || !st.recording) return;
        const sec = (Date.now() - st.startAt) / 1000;
        t.textContent = `⏱ ${mmss(sec)} / ${mmss(st.unit.limit)}`;
        t.classList.toggle('over', sec > st.unit.limit);
        if (sec > st.unit.limit * 2 + 30) finish(); // 長すぎるときは自動でおわる
      }, 250);
      render();
    }
    function stopRec(discard) {
      clearInterval(st.timer);
      const rec = st.rec; st.rec = null; st.recording = false;
      if (rec) { try { rec.onend = null; rec.stop(); } catch (e) {} }
      if (discard) { st.finals = []; st.alts = []; st.interim = ''; }
    }
    async function finish() {
      if (!st.recording) return;
      const end = st.lastAt || Date.now();
      const interimNow = st.interim;
      stopRec(false);
      const g = bestGrade(interimNow);
      const seconds = Math.max(1, Math.round((end - st.startAt) / 1000));
      const missing = g.ok.filter(x => !x).length; // 練習（無料の聞き取り）では赤＝聞き取れなかった単語
      const passed = g.score >= PASS && seconds <= st.unit.limit && missing <= maxMissOf(st.unit);
      st.result = { ...g, seconds, passed, missing };
      st.interim = '';
      render();
      if (st.mode === 'test') return saveTest(g, seconds, missing);
      if (passed) celebrate(false);
      try {
        const jaOnly = st.mode === 'jaPractice';
        const r = await api('POST', '/api/reading/practice', { unitId: st.unit.id, score: g.score, seconds, jaOnly, missing });
        const pr = st.unit.practice; pr.count++;
        if (jaOnly) { pr.best = Math.max(pr.best || 0, g.score); if (r.passed) pr.passed = true; }
        else { pr.enBest = Math.max(pr.enBest || 0, g.score); if (r.passed) pr.enPassed = true; }
      } catch (e) { toast(e.message); }
    }
    // 📝【本番】：採点は練習と同じ（ブラウザの聞き取り）。記録・ポイント・花吹雪は本番のテストのまま
    async function saveTest(g, seconds, missing) {
      try {
        const r = await api('POST', '/api/reading/test', { unitId: st.unit.id, score: g.score, seconds, missing });
        Object.assign(st.result, { points: r.points, attempt: r.attempt, alreadyCleared: r.alreadyCleared, passed: r.passed });
        st.unit.test.count++; st.unit.test.best = Math.max(st.unit.test.best || 0, g.score);
        if (r.passed) st.unit.test.passed = true;
        if (r.passed) celebrate(true, r.points ? `🎉 クリア！ +${r.points}ポイント` : '🎉 クリア！');
        if (r.points) toast(`🏅 【本番】クリア！ +${r.points}ポイント`, 6000);
        render();
      } catch (e) { toast(e.message); }
    }
    return { open, close, _grade: grade };
  }
  window.Reading = { create, grade, toks, celebrate };
})();
