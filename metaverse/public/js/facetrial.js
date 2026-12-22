// 🧪 顔の読み取りのお試し（モーションキャプチャーの下調べ）
// - 見守りカメラがオンのあいだだけ、8秒に1回、カメラの1コマを小さく（160×120）して「顔が写っているか」を読み取る
// - 読み取りは端末の中だけ（Google の MediaPipe。いちばん軽い顔の読み取り）。映像・写真はどこにも送らない
// - 送るのは「動いたか・1回にかかった時間・顔が写っていた回数・電池（わかる端末だけ）・端末の種類」だけ
// - 生徒の画面・自習時間・ポイントには何もしない。重すぎる端末（1回0.4秒以上）は自動でやめる
(function () {
  const EVERY_MS = 8000, REPORT_MS = 5 * 60e3, HEAVY_MS = 400, HEAVY_AFTER = 5;
  const BASE = '/vendor/mediapipe';

  function create({ getState, socket }) {
    const ft = { det: null, loading: null, failed: null, initMs: null, simd: null, timer: null, sess: null, busy: false };

    const video = () => document.querySelector('#sc-preview');
    const active = () => {
      const st = getState(), v = video();
      return !!(st.faceTrial && st.user && st.user.role === 'student' && v && v.srcObject && v.videoWidth && !v.paused && document.visibilityState === 'visible');
    };
    async function battery() {
      try { if (navigator.getBattery) { const b = await navigator.getBattery(); return Math.round(b.level * 100); } } catch (e) { /* わからない端末 */ }
      return null;
    }

    function load() {
      if (ft.loading) return ft.loading;
      const t0 = performance.now();
      ft.loading = (async () => {
        if (typeof WebAssembly !== 'object') throw new Error('WebAssembly が使えません');
        const vision = await import(BASE + '/vision_bundle.mjs');
        const files = await vision.FilesetResolver.forVisionTasks(BASE + '/wasm');
        ft.simd = /nosimd/.test(files.wasmLoaderPath || '') ? false : true;
        ft.det = await vision.FaceDetector.createFromOptions(files, {
          baseOptions: { modelAssetPath: BASE + '/blaze_face_short_range.tflite', delegate: 'CPU' },
          runningMode: 'IMAGE', minDetectionConfidence: 0.5,
        });
        ft.initMs = Math.round(performance.now() - t0);
      })().catch((e) => { ft.failed = String((e && (e.name ? e.name + ': ' : '') + (e.message || e)) || 'error').slice(0, 150); ft.initMs = Math.round(performance.now() - t0); });
      return ft.loading;
    }

    async function newSession() {
      ft.sess = { startAt: Date.now(), samples: 0, faces: 0, totalMs: 0, maxMs: 0, heavy: false, battStart: await battery(), lastReport: 0, reported: false };
    }
    async function report(final) {
      const s = ft.sess;
      if (!s) return;
      const body = {
        ok: !ft.failed && !!ft.det, err: ft.failed, initMs: ft.initMs, simd: ft.simd, samples: s.samples, faceSamples: s.faces,
        avgMs: s.samples ? Math.round(s.totalMs / s.samples) : null, maxMs: s.samples ? Math.round(s.maxMs) : null, heavy: s.heavy,
        minutes: Math.round((Date.now() - s.startAt) / 60e3), battStart: s.battStart, battNow: await battery(), ua: navigator.userAgent, newSession: !s.reported,
      };
      s.reported = true; s.lastReport = Date.now();
      try { await fetch('/api/me/face-trial', { method: 'POST', credentials: 'same-origin', keepalive: !!final, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch (e) { /* 次の回に送る */ }
    }

    const cv = document.createElement('canvas'); cv.width = 160; cv.height = 120;
    async function tick() {
      if (ft.busy) return;
      if (!active()) { if (ft.sess) { await report(true); ft.sess = null; } return; } // カメラが止まった・画面を閉じた：この自習のまとめを送る
      ft.busy = true;
      try {
        if (!ft.sess) await newSession();
        const s = ft.sess;
        if (!ft.det && !ft.failed) await load();
        if (ft.failed || !ft.det || s.heavy) { if (!s.reported) await report(false); return; }
        const v = video();
        const g = cv.getContext('2d'); g.drawImage(v, 0, 0, cv.width, cv.height);
        const t0 = performance.now();
        const r = ft.det.detect(cv);
        const ms = performance.now() - t0;
        s.samples++; s.totalMs += ms; s.maxMs = Math.max(s.maxMs, ms);
        if (r && r.detections && r.detections.length) s.faces++;
        if (s.samples >= HEAVY_AFTER && s.totalMs / s.samples >= HEAVY_MS) { s.heavy = true; await report(false); return; } // 重すぎる端末は、この自習のあいだはやめる
        if (s.samples === HEAVY_AFTER || Date.now() - s.lastReport >= REPORT_MS) await report(false);
      } catch (e) {
        ft.failed = ft.failed || String((e && e.message) || e).slice(0, 150);
        if (ft.sess) await report(false);
      } finally { ft.busy = false; }
    }

    ft.timer = setInterval(tick, EVERY_MS);
    addEventListener('pagehide', () => { if (ft.sess) report(true); });
    if (socket) socket.on('face-trial', (d) => { const st = getState(); st.faceTrial = !!(d && d.on); });
    return { _ft: ft, tick };
  }

  window.FaceTrial = { create };
})();
