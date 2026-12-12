// Photo measurement with a reference sheet — works on every phone, including iPhone.
// Accuracy comes from: full-resolution image, sub-pixel edge snapping of the sheet,
// a magnifier for the two end points, and an honest per-photo ± estimate.
import {
  REFERENCES, refineCorners, measureOnPlane, photoUncertainty, orderCorners, combineReadings, fmt,
} from './geometry.js';

const MAX_SIDE = 3200; // processing resolution (phones shoot ~4000 px; this keeps memory sane)
let cache = null; // { bitmap, gray, W, H, corners, snapped, refKey } — reused for the next dimension

async function loadImage(file) {
  const bmp = await createImageBitmap(file); // browsers apply EXIF rotation here
  const s = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const W = Math.round(bmp.width * s), H = Math.round(bmp.height * s);
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0, W, H);
  const px = g.getImageData(0, 0, W, H).data;
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = (0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2]) / 255;
  const bitmap = await createImageBitmap(c);
  return { bitmap, gray: { width: W, height: H, data: gray }, W, H };
}

/**
 * @param {{label: string, how: string, hint?: string, unit?: string, frames?: {blob: Blob, url: string}[]}} o
 *   frames: photos/video frames the customer already gave — they pick one instead of taking a new photo
 */
export function measurePhoto({ label, how, hint, unit = 'cm', frames = null }) {
  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'photo-editor';
    root.innerHTML = `
      <header>
        <button class="btn ghost" data-a="cancel">✕</button>
        <div><div class="pe-title">${label}</div><div class="pe-sub">${how}</div></div>
      </header>
      <div class="pe-setup">
        <p class="pe-hint">📄 ${hint || 'Place the sheet flat on the same surface you measure.'}</p>
        <label>Reference sheet
          <select data-k="ref">${Object.entries(REFERENCES).map(([k, r]) => `<option value="${k}">${r.label}</option>`).join('')}</select>
        </label>
        <ul class="pe-tips">
          <li>Use the normal 1× camera (not 0.5× ultra-wide).</li>
          <li>Stand 1.5–3 m away, as square-on as you can; the whole sheet and both ends must be visible.</li>
          <li>The sheet must lie flat on the <b>same plane</b> as what you measure.</li>
        </ul>
        ${frames?.length ? `<p class="pe-hint"><b>Pick the picture</b> where the sheet and both ends of “${label}” are clearly visible:</p>
        <div class="pe-frames">${frames.map((f, i) => `<button class="pe-frame" data-frame="${i}"><img src="${f.url}" alt="frame ${i + 1}"></button>`).join('')}</div>` : ''}
        <label class="btn ${frames?.length ? '' : 'primary big'} file-btn">📷 ${frames?.length ? 'Or take a new photo' : 'Take / choose photo'}
          <input type="file" accept="image/*" capture="environment" hidden>
        </label>
        ${cache ? '<button class="btn" data-a="reuse">Re-use previous photo</button>' : ''}
      </div>
      <div class="pe-stage" hidden>
        <canvas class="pe-canvas"></canvas>
        <canvas class="pe-loupe" width="180" height="180"></canvas>
      </div>
      <footer hidden>
        <div class="pe-status"></div>
        <div class="pe-actions">
          <button class="btn ghost" data-a="newphoto">New photo</button>
          <button class="btn ghost" data-a="reset">Reset points</button>
          <button class="btn" data-a="save" disabled>Save reading</button>
          <button class="btn primary" data-a="use" disabled>Use result</button>
        </div>
      </footer>`;
    document.body.appendChild(root);
    const $ = (s) => root.querySelector(s);
    const canvas = $('.pe-canvas'), loupe = $('.pe-loupe');
    const ctx = canvas.getContext('2d'), lctx = loupe.getContext('2d');

    let img = null; // {bitmap, gray, W, H}
    let corners = []; // image px
    let snapped = false;
    let ends = [];
    let view = { s: 1, ox: 0, oy: 0 }; // image→canvas css px
    let drag = null;
    const readings = [];
    if (cache) $('[data-k=ref]').value = cache.refKey;

    const ref = () => REFERENCES[$('[data-k=ref]').value];

    const toImg = (e) => {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left - view.ox) / view.s, (e.clientY - r.top - view.oy) / view.s];
    };
    const toScr = ([x, y]) => [x * view.s + view.ox, y * view.s + view.oy];

    function layout() {
      const st = $('.pe-stage');
      const w = st.clientWidth, h = st.clientHeight;
      canvas.width = w * devicePixelRatio; canvas.height = h * devicePixelRatio;
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      const s = Math.min(w / img.W, h / img.H);
      view = { s, ox: (w - img.W * s) / 2, oy: (h - img.H * s) / 2 };
      draw();
    }

    function result() {
      if (corners.length < 4 || ends.length < 2) return null;
      const r = ref();
      const mm = measureOnPlane(corners, r.w, r.h, ends[0], ends[1]);
      // tap precision in image px: ~2 loupe px through the 4× magnifier; fabric edges are
      // soft, so never assume better than 2 image px
      const sigmaPt = Math.max(2, 0.5 / view.s);
      const sigmaRef = snapped ? 0.5 : Math.max(2, sigmaPt);
      const u = photoUncertainty(corners, r.w, r.h, ends[0], ends[1], { sigmaRef, sigmaPt, n: 300 });
      return { cm: mm / 10, rel95: u.rel95 };
    }

    function status() {
      const st = $('.pe-status');
      $('[data-a=save]').disabled = true;
      $('[data-a=use]').disabled = readings.length === 0;
      if (corners.length < 4) { st.innerHTML = `Step 1 · Tap the <b>4 corners</b> of the sheet (${corners.length}/4). Drag to adjust — a magnifier appears.`; return; }
      const snapMsg = snapped ? '<span class="ok">Sheet edges snapped ✓</span>' : '<span class="warn">Could not snap to the sheet edges — drag each corner precisely.</span>';
      if (ends.length < 2) { st.innerHTML = `${snapMsg}<br>Step 2 · Tap the <b>two ends</b> of “${label}” (${ends.length}/2).`; return; }
      const r = result();
      const pct = r.rel95 * 100;
      const cls = pct <= 3 ? 'ok' : pct <= 5 ? 'warn' : 'bad';
      let advice = '';
      if (pct > 3) advice = snapped ? ' Use 2 sheets, move closer, or put the sheet nearer the middle of what you measure.' : ' Put the sheet on a contrasting background so edges snap.';
      const c = combineReadings([...readings, r.cm]);
      st.innerHTML = `${snapMsg}<div class="pe-result ${cls}">${fmt(r.cm, unit)} <small>± ${pct.toFixed(1)}%</small></div>` +
        `<small>${advice}</small>` +
        (readings.length ? `<small>Saved: ${readings.map((x) => fmt(x, unit)).join(', ')} · median ${fmt(c.value, unit)}</small>` : '');
      $('[data-a=save]').disabled = pct > 10;
      $('[data-a=use]').disabled = pct > 10 && readings.length === 0;
    }

    function draw() {
      const d = devicePixelRatio;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img.bitmap, view.ox, view.oy, img.W * view.s, img.H * view.s);
      if (corners.length) {
        const q = corners.length === 4 ? orderCorners(corners) : corners;
        ctx.strokeStyle = snapped ? '#22c55e' : '#f59e0b'; ctx.lineWidth = 2;
        ctx.beginPath(); q.forEach((p, i) => { const [x, y] = toScr(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        if (q.length === 4) ctx.closePath();
        ctx.stroke();
        q.forEach((p) => handle(p, snapped ? '#22c55e' : '#f59e0b'));
      }
      if (ends.length) {
        ctx.strokeStyle = '#1f6feb'; ctx.lineWidth = 3;
        ctx.beginPath(); ends.forEach((p, i) => { const [x, y] = toScr(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke();
        ends.forEach((p) => handle(p, '#1f6feb'));
      }
    }
    function handle(p, col) {
      const [x, y] = toScr(p);
      ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    function drawLoupe(p, e) {
      const zoomPx = 180 / (view.s * 4); // image px shown across the loupe (4× screen zoom)
      lctx.clearRect(0, 0, 180, 180);
      lctx.save(); lctx.beginPath(); lctx.arc(90, 90, 88, 0, Math.PI * 2); lctx.clip();
      lctx.imageSmoothingEnabled = false;
      lctx.drawImage(img.bitmap, p[0] - zoomPx / 2, p[1] - zoomPx / 2, zoomPx, zoomPx, 0, 0, 180, 180);
      lctx.restore();
      lctx.strokeStyle = '#ff2d55'; lctx.lineWidth = 1;
      lctx.beginPath(); lctx.moveTo(90, 70); lctx.lineTo(90, 110); lctx.moveTo(70, 90); lctx.lineTo(110, 90); lctx.stroke();
      const r = canvas.getBoundingClientRect();
      loupe.style.left = (e.clientX - r.left < r.width / 2 ? r.width - 196 : 16) + 'px';
      loupe.hidden = false;
    }

    function snap() {
      const r = refineCorners(img.gray, corners);
      snapped = r.ok;
      if (r.ok) corners = r.corners;
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (!img) return;
      canvas.setPointerCapture(e.pointerId);
      const p = toImg(e);
      const near = (q) => Math.hypot(...toScr(q).map((v, i) => v - toScr(p)[i])) < 26;
      let i = ends.findIndex(near);
      if (i >= 0) drag = { list: 'ends', i };
      else if ((i = corners.findIndex(near)) >= 0) drag = { list: 'corners', i };
      else if (corners.length < 4) { corners.push(p); drag = { list: 'corners', i: corners.length - 1 }; }
      else if (ends.length < 2) { ends.push(p); drag = { list: 'ends', i: ends.length - 1 }; }
      if (drag) drawLoupe(p, e);
      draw(); status();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const p = toImg(e);
      p[0] = Math.max(0, Math.min(img.W, p[0])); p[1] = Math.max(0, Math.min(img.H, p[1]));
      if (drag.list === 'corners') { corners[drag.i] = p; snapped = false; } else ends[drag.i] = p;
      drawLoupe(p, e); draw();
    });
    const up = () => {
      if (!drag) return;
      if (drag.list === 'corners' && corners.length === 4) { corners = orderCorners(corners); snap(); }
      drag = null; loupe.hidden = true; draw(); status();
      cache = { ...img, corners: [...corners], snapped, refKey: $('[data-k=ref]').value };
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);

    $('[data-k=ref]').addEventListener('change', () => { if (img) status(); });

    const begin = (loaded, keepCorners) => {
      img = loaded;
      corners = keepCorners ? [...cache.corners] : [];
      snapped = keepCorners ? cache.snapped : false;
      ends = [];
      $('.pe-setup').hidden = true; $('.pe-stage').hidden = false; root.querySelector('footer').hidden = false;
      loupe.hidden = true;
      requestAnimationFrame(layout);
      status();
    };
    $('input[type=file]').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      $('.pe-hint').textContent = 'Loading photo…';
      begin(await loadImage(f), false);
    });
    const onResize = () => img && layout();
    addEventListener('resize', onResize);

    root.querySelectorAll('[data-frame]').forEach((b) => b.addEventListener('click', async () => {
      $('.pe-hint').textContent = 'Loading picture…';
      begin(await loadImage(frames[+b.dataset.frame].blob), false);
    }));
    root.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      if (a === 'reuse') begin(cache, true);
      if (a === 'newphoto') { img = null; $('.pe-setup').hidden = false; $('.pe-stage').hidden = true; root.querySelector('footer').hidden = true; }
      if (a === 'reset') { corners = []; ends = []; snapped = false; draw(); status(); }
      if (a === 'save') {
        const r = result();
        if (r) { readings.push(r.cm); ends = []; draw(); status(); $('[data-a=use]').disabled = false; }
      }
      if (a === 'use') {
        const r = result();
        if (r && r.rel95 <= 0.1 && !readings.includes(r.cm)) readings.push(r.cm);
        close(); resolve(readings);
      }
      if (a === 'cancel') { close(); resolve(null); }
    });
    function close() { removeEventListener('resize', onResize); root.remove(); }
  });
}
