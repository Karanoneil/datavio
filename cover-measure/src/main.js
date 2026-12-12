import './style.css';
import { STORE } from './config.js';
import { TYPES, defaults, rangeWarnings, coverSpec, EASE_CM, activeDims } from './furniture.js';
import { combineReadings, fmt, CM_PER_IN } from './geometry.js';
import { fabricCanvas, setFabric } from './models.js';
import { Viewer } from './viewer.js';
import { arSupported, measureAR } from './ar-measure.js';
import { measurePhoto } from './photo-measure.js';
import { renderScan } from './scan/scan-ui.js';
import { extractFrames } from './video-frames.js';

const app = document.getElementById('app');
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const SRC_LABEL = { default: 'not measured', manual: 'tape', ar: 'AR', photo: 'photo', lidar: 'LiDAR', scan: '3D scan' };
const SCAN_ACCEPT = '.ply,.glb,.gltf,.obj,.stl,.usdz';

// ---------------------------------------------------------------- state
const saved = JSON.parse(localStorage.getItem('coverfit') || 'null');
let state = saved || { type: null, unit: 'cm', fabricId: STORE.fabrics[0].id, repeatCm: STORE.defaultRepeatCm, covered: true, showDims: true };
// older saved sessions: add any sizes/options introduced since (e.g. chaise sizes)
if (state.type && TYPES[state.type] && state.dims) {
  const def = defaults(state.type);
  state.opts = { ...def.opts, ...state.opts };
  for (const [k, v] of Object.entries(def.dims)) if (!(k in state.dims)) { state.dims[k] = v; state.sources[k] = { src: 'default' }; }
}
let customFabric = null; // uploaded image (not persisted)
let viewer = null;
let hasAR = false;

function save() { localStorage.setItem('coverfit', JSON.stringify(state)); }

function startType(type) {
  const { dims, opts } = defaults(type);
  state.type = type;
  state.dims = dims;
  state.opts = opts;
  state.sources = Object.fromEntries(Object.keys(dims).map((k) => [k, { src: 'default' }]));
  // table drop is a choice, not a measurement
  if (type === 'table') state.sources.drop = { src: 'manual' };
  save();
}

// Prefill from URL, e.g. from the iPhone LiDAR companion app:
// ?type=sofa&width=212.4&depth=94&height=86&src=lidar|ar   — sizes measured in the app
// ?type=sofa&method=photo|video|upload|manual             — "other ways" chosen in the app
const prefilled = (function fromURL() {
  const q = new URLSearchParams(location.search);
  const type = q.get('type');
  if (!type || !TYPES[type]) return false;
  const method = ['photo', 'video', 'upload', 'manual'].includes(q.get('method')) ? q.get('method') : null;
  const hasDims = TYPES[type].dims.some((d) => q.get(d.key) != null);
  if (state.type !== type || hasDims || !state.dims) startType(type);
  const src = { lidar: 'lidar', ar: 'ar' }[q.get('src')] || 'manual';
  for (const d of TYPES[type].dims) {
    const v = parseFloat(q.get(d.key));
    if (Number.isFinite(v)) { state.dims[d.key] = v; state.sources[d.key] = { src }; }
  }
  for (const o of TYPES[type].options) if (q.get(o.key)) state.opts[o.key] = isNaN(+q.get(o.key)) ? q.get(o.key) : +q.get(o.key);
  history.replaceState(null, '', location.pathname);
  save();
  return { method, type };
})();

// ---------------------------------------------------------------- helpers
const h = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toUnit = (cm) => (state.unit === 'in' ? cm / CM_PER_IN : cm);
const fromUnit = (v) => (state.unit === 'in' ? v * CM_PER_IN : v);
const labelFor = (key) => TYPES[state.type].dims.find((d) => d.key === key)?.label.replace(/ \(.*\)/, '') ?? key;

function sourceChip(key) {
  const s = state.sources[key];
  const extra = s.readings?.length > 1
    ? ` · ${s.readings.length}× ±${((s.spread ?? 0) * 50).toFixed(1)}%`
    : s.rel95 != null ? ` · ±${(s.rel95 * 100).toFixed(1)}%` : '';
  const low = s.src === 'scan' && s.conf === 'low';
  const cls = s.src === 'default' || s.confident === false || low ? 'chip warn' : 'chip ok';
  const tag = s.src === 'scan' ? (low ? ' · please check' : s.conf === 'medium' ? ' · check' : ' ✓') : '';
  return `<span class="${cls}">${SRC_LABEL[s.src]}${tag}${extra}</span>`;
}

// ---------------------------------------------------------------- screens
const ANY_ACCEPT = `${SCAN_ACCEPT},image/*,video/*`;
let media = null; // { kind: 'video' | 'photos', frames: [{ blob, url }] } — pictures to measure on (not saved)

function disposeViewer() {
  if (viewer) { viewer.renderer.setAnimationLoop(null); viewer.renderer.dispose(); viewer = null; }
}

function renderHome() {
  disposeViewer();
  app.innerHTML = `
    <section class="home">
      <header class="brand"><img src="/icon.svg" alt="" width="40" height="40"><div><h1>${h(STORE.name)}</h1><p>${h(STORE.tagline)}</p></div></header>
      <div class="hero">
        <h2>Get a cover that fits</h2>
        <p>Scan or measure your sofa, dining table or chair. We work out every size — including chaises, extensions and odd shapes — and show your cover on it in 3D.</p>
        <button class="btn primary big scan-btn" data-a="scan">📷 Scan my furniture</button>
        <div class="hero-row">
          <label class="btn">⬆️ Upload scan, photo or video<input type="file" accept="${ANY_ACCEPT}" multiple hidden data-anyfile></label>
          <button class="btn" data-a="manual">⌨️ Type sizes</button>
        </div>
        <button class="linkish" data-a="sample">See how it works — try a sample scan</button>
      </div>
      ${state.type ? `<button class="btn" data-a="resume">Continue your ${TYPES[state.type].label.toLowerCase()} →</button>` : ''}
      <details class="how">
        <summary>Ways to measure</summary>
        <ol>
          <li><b>3D scan</b> — iPhone Pro (LiDAR) in our scan app, or upload a scan from Polycam, 3d Scanner App, Scaniverse, KIRI, Luma… Captures the whole shape incl. chaise and extensions.</li>
          <li><b>AR camera tape</b> — point and tap the ends of each size (Android Chrome; on iPhone inside our scan app).</li>
          <li><b>Video walk-around</b> — any phone. Put a Letter/A4 sheet on the furniture, film 20–60 s; we pick the sharpest frames and you tap the ends.</li>
          <li><b>Photos</b> — any phone, one photo per size with the sheet in view.</li>
          <li><b>Tape measure</b> — type the sizes in. You can always correct any size by hand.</li>
        </ol>
      </details>
    </section>`;
  app.querySelector('[data-a=scan]').addEventListener('click', () => {
    // with the iPhone scan app live, Scan opens the camera straight away (LiDAR on Pro models)
    if (isIOS && STORE.appClipURL) { location.href = appLink(state.type || 'sofa'); return; }
    openSheet();
  });
  app.querySelector('[data-a=manual]').addEventListener('click', async () => {
    const type = await chooseType();
    if (!type) return;
    useType(type);
    renderMeasure(true);
  });
  app.querySelector('[data-a=resume]')?.addEventListener('click', () => renderMeasure(true));
  app.querySelector('[data-a=sample]').addEventListener('click', async (e) => {
    e.target.disabled = true; e.target.textContent = 'Loading sample…';
    try {
      const res = await fetch('/samples/sectional-sofa.ply');
      if (!res.ok) throw new Error(`sample not found (${res.status})`);
      openScan({ buffer: await res.arrayBuffer(), name: 'sample-sectional.ply' });
    } catch (err) { alert(`Could not load the sample: ${err.message}`); renderHome(); }
  });
  app.querySelector('[data-anyfile]').addEventListener('change', (e) => handleFiles([...e.target.files]));
}

function appLink(type) {
  const u = new URL(STORE.appClipURL, location.href);
  u.searchParams.set('type', type);
  return u.toString();
}

function useType(type) {
  if (state.type !== type || !state.dims) { startType(type); state.scan = null; save(); }
}

/** Small picker: which furniture? Resolves to a type key or null. */
function chooseType(title = 'What are you measuring?') {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'sheet-back';
    el.innerHTML = `<div class="sheet" role="dialog" aria-label="${h(title)}"><h3>${h(title)}</h3>
      <div class="type-grid">${Object.entries(TYPES).map(([k, t]) => `<button class="type-card" data-pick="${k}"><span>${t.icon}</span>${t.label}</button>`).join('')}</div>
      <button class="btn ghost" data-pick="">Cancel</button></div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]');
      if (!b && e.target !== el) return;
      el.remove();
      resolve(b?.dataset.pick || null);
    });
  });
}

/** The Scan chooser: furniture + method, best method for this phone first. */
function openSheet(pre = {}) {
  let type = pre.type || state.type || 'sofa';
  const methods = [];
  if (isIOS && STORE.appClipURL) methods.push({ id: 'app', icon: '📱', title: '3D scan with the camera', sub: 'Opens the camera — Pro iPhones scan in 3D (LiDAR), others measure with AR. Nothing to install.', best: true });
  if (hasAR) methods.push({ id: 'ar', icon: '📐', title: 'AR camera tape', sub: 'Point the camera and tap the two ends of each size.', best: !methods.length });
  methods.push({ id: 'video', icon: '🎥', title: 'Video walk-around', sub: 'Put a Letter/A4 sheet on it and film 20–60 s around it. We pick the sharpest frames; you tap the ends.', best: !methods.length });
  methods.push({ id: 'photo', icon: '📷', title: 'Photos', sub: 'One photo per size, with the sheet in view.' });
  methods.push({ id: 'upload', icon: '🧊', title: 'Upload a 3D scan', sub: 'From Polycam, 3d Scanner App, Scaniverse, KIRI, Luma… (GLB, OBJ, PLY, USDZ, STL)' });
  methods.push({ id: 'manual', icon: '⌨️', title: 'Type sizes', sub: 'Measured with a tape measure.' });
  const el = document.createElement('div');
  el.className = 'sheet-back';
  el.innerHTML = `<div class="sheet" role="dialog" aria-label="Scan">
    <h3>What are you measuring?</h3>
    <div class="chips">${Object.entries(TYPES).map(([k, t]) => `<button class="chipbtn ${k === type ? 'on' : ''}" data-type="${k}">${t.icon} ${t.label}</button>`).join('')}</div>
    <h3>How do you want to scan it?</h3>
    <div class="methods">${methods.map((m) => `<button class="method ${m.best ? 'best' : ''} ${pre.method === m.id ? 'hl' : ''}" data-m="${m.id}">
      <span class="mi">${m.icon}</span><span><b>${m.title}</b>${m.best ? ' <em>best on this phone</em>' : ''}<small>${m.sub}</small></span></button>`).join('')}</div>
    <input type="file" accept="video/*" capture="environment" hidden data-in="video">
    <input type="file" accept="${SCAN_ACCEPT}" hidden data-in="upload">
    <button class="btn ghost" data-close>Cancel</button>
  </div>`;
  document.body.appendChild(el);
  const close = () => el.remove();
  el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) close(); });
  el.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => {
    type = b.dataset.type;
    el.querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('on', x === b));
  }));
  el.querySelectorAll('[data-in]').forEach((inp) => inp.addEventListener('change', () => {
    const files = [...inp.files];
    close();
    if (files.length) handleFiles(files, type);
  }));
  el.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => {
    const m = b.dataset.m;
    if (m === 'app') { location.href = appLink(type); return; }
    if (m === 'video' || m === 'upload') { el.querySelector(`[data-in=${m}]`).click(); return; }
    close();
    useType(type);
    renderMeasure(true);
    // start measuring the first size straight away
    if (m === 'ar') app.querySelector('[data-ar]:not([disabled])')?.click();
    if (m === 'photo') app.querySelector('[data-photo]')?.click();
  }));
}

/** Any upload: 3D scan → scan analysis; video → sharp frames; photos → pictures to measure on. */
async function handleFiles(files, type = null) {
  if (!files.length) return;
  const scan = files.find((f) => /\.(ply|glb|gltf|obj|stl|usdz)$/i.test(f.name));
  if (scan) {
    if (scan.size > 200 * 1024 * 1024) { alert('That file is too large (max 200 MB).'); return; }
    openScan({ buffer: await scan.arrayBuffer(), name: scan.name });
    return;
  }
  const video = files.find((f) => f.type.startsWith('video/') || /\.(mov|mp4|m4v|webm|3gp)$/i.test(f.name));
  const images = files.filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|heic|webp)$/i.test(f.name));
  if (!video && !images.length) { alert('Please choose a 3D scan (GLB, OBJ, PLY, USDZ, STL), a video or photos.'); return; }
  type = type || await chooseType(video ? 'What is in the video?' : 'What is in the photos?');
  if (!type) return;
  if (video) {
    const ov = progressOverlay('Finding the sharpest frames in your video…');
    try {
      const { frames } = await extractFrames(video, { count: 12, onProgress: ov.set });
      if (!frames.length) throw new Error('No sharp frames found — please film again, moving slowly.');
      media = { kind: 'video', frames };
    } catch (e) { ov.close(); alert(e.message); return; }
    ov.close();
  } else {
    media = { kind: 'photos', frames: images.map((f) => ({ blob: f, url: URL.createObjectURL(f) })) };
  }
  useType(type);
  renderMeasure(true);
  toast(`${media.frames.length} picture${media.frames.length > 1 ? 's' : ''} ready — tap “Measure on picture” for each size`);
}

function progressOverlay(text) {
  const el = document.createElement('div');
  el.className = 'sheet-back';
  el.innerHTML = `<div class="sheet progress"><p>${h(text)}</p><progress max="1" value="0"></progress></div>`;
  document.body.appendChild(el);
  return { set: (p) => { el.querySelector('progress').value = p; }, close: () => el.remove() };
}

function openScan({ buffer, name, scanId = null }) {
  disposeViewer();
  renderScan(app, {
    buffer, name, scanId, unit: state.unit,
    onBack: renderHome,
    onUse: async (r) => {
      startType(r.type);
      for (const [k, v] of Object.entries(r.dims)) if (k in state.dims) state.dims[k] = Math.round(v * 10) / 10;
      for (const [k, v] of Object.entries(r.sources)) if (k in state.sources) state.sources[k] = v;
      state.scan = r.scan;
      if (r.type === 'table' && r.scan.extra?.shape) state.opts.shape = r.scan.extra.shape;
      if (r.type === 'sofa' && r.scan.extra?.layout) state.opts.layout = r.scan.extra.layout;
      if (r.type === 'sofa' && r.scan.extra?.arms) state.opts.arms = r.scan.extra.arms;
      save();
      renderMeasure(true);
      if (r.furniturePly && !state.scan.id) {
        try {
          const res = await fetch('/api/scans', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-source': 'web', 'x-filename': 'furniture.ply' }, body: r.furniturePly });
          if (res.ok) { state.scan.id = (await res.json()).id; save(); }
        } catch { /* offline / local dev: order still works without the link */ }
      }
    },
  });
}

function renderMeasure(frame = false) {
  const t = TYPES[state.type];
  app.innerHTML = `
    <section class="measure">
      <div class="stage">
        <div class="viewer"></div>
        <div class="stage-bar">
          <button class="btn ghost sm" data-a="home">← Back</button>
          <label class="tog"><input type="checkbox" data-t="covered" ${state.covered ? 'checked' : ''}> Cover on</label>
          <label class="tog"><input type="checkbox" data-t="showDims" ${state.showDims ? 'checked' : ''}> Sizes</label>
          <button class="btn ghost sm" data-a="spin">⟳ 360°</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <h2>${t.icon} ${t.label}</h2>
          <div class="seg">
            <button class="${state.unit === 'cm' ? 'on' : ''}" data-unit="cm">cm</button>
            <button class="${state.unit === 'in' ? 'on' : ''}" data-unit="in">in</button>
          </div>
        </div>
        ${t.options.map((o) => `
          <label class="opt">${o.label}
            <select data-opt="${o.key}">${o.values.map((v) => `<option ${state.opts[o.key] == v ? 'selected' : ''}>${v}</option>`).join('')}</select>
          </label>`).join('')}
        ${scanSummary()}
        ${media ? `<div class="media-bar"><div class="thumbs">${media.frames.slice(0, 6).map((f) => `<img src="${f.url}" alt="">`).join('')}</div>
          <p>${media.frames.length} picture${media.frames.length > 1 ? 's' : ''} from your ${media.kind === 'video' ? 'video' : 'photos'} — tap <b>📷 Picture</b> next to a size and mark its two ends on the best picture.</p>
          <button class="btn ghost sm" data-a="dropmedia">Remove</button></div>` : ''}
        <ol class="dims">
          ${activeDims(state.type, state.opts).map((d) => `
            <li data-key="${d.key}">
              <div class="dim-top">
                <div><b>${d.label}</b> ${sourceChip(d.key)}<div class="how-to">${h(d.how)}</div></div>
                <div class="dim-in">
                  <input type="number" inputmode="decimal" step="0.1" min="0" value="${toUnit(state.dims[d.key]).toFixed(1)}" data-dim="${d.key}">
                  <span>${state.unit}</span>
                </div>
              </div>
              ${d.ar !== null ? `<div class="dim-actions">
                <button class="btn sm" data-ar="${d.key}" ${hasAR ? '' : 'disabled title="Needs Chrome on an ARCore Android phone"'}>📐 AR tape</button>
                ${d.photo ? `<button class="btn sm" data-photo="${d.key}">📷 ${media ? 'Picture' : 'Photo'}</button>` : ''}
              </div>` : ''}
            </li>`).join('')}
        </ol>
        <div class="warnings"></div>

        <h3>Fabric</h3>
        <div class="swatches">
          ${STORE.fabrics.map((f) => `<button class="swatch ${state.fabricId === f.id ? 'on' : ''}" data-fabric="${f.id}" title="${h(f.name)}" style="--c:${f.color};--a:${f.accent || f.color}"></button>`).join('')}
          <label class="swatch upload ${state.fabricId === 'custom' ? 'on' : ''}" title="Upload a fabric photo">＋<input type="file" accept="image/*" hidden data-upload></label>
        </div>
        <div class="fabric-name"></div>
        <label class="opt">Pattern repeat size <span><input type="range" min="5" max="80" value="${state.repeatCm}" data-repeat> <output>${state.repeatCm} cm</output></span></label>

        <h3>Your cover</h3>
        <div class="summary"></div>
        <div class="order-actions">
          <button class="btn primary big" data-a="send">Send measurements to ${h(STORE.name)}</button>
          <button class="btn" data-a="room">${isIOS ? '📱 View in your room' : '⬇️ Download 3D model'}</button>
          <button class="btn" data-a="image">🖼️ Save picture</button>
          <button class="btn ghost" data-a="copy">Copy details</button>
        </div>
        <p class="muted small">Finished cover sizes include ${EASE_CM} cm ease. Fabric is an estimate for quoting.</p>
      </div>
    </section>`;

  viewer = new Viewer(app.querySelector('.viewer'));
  applyFabric();
  viewer.setDimsVisible(state.showDims);
  refresh(true);
  if (!frame) viewer.frame();
  bindMeasure();
}

function refresh(frame = false) {
  const t = TYPES[state.type];
  viewer.show({
    type: state.type, dims: state.dims, opts: state.opts, covered: state.covered, unit: state.unit,
    tileM: state.repeatCm / 100, labelFor,
  }, frame);
  viewer.setDimsVisible(state.showDims);
  const warn = [...rangeWarnings(state.type, state.dims, state.opts), ...t.check(state.dims, state.opts)];
  const notMeasured = activeDims(state.type, state.opts).filter((d) => state.sources[d.key].src === 'default').map((d) => d.label);
  app.querySelector('.warnings').innerHTML =
    (notMeasured.length ? `<div class="note">Still using example values for: <b>${notMeasured.join(', ')}</b>.</div>` : '') +
    warn.map((w) => `<div class="note warn">⚠️ ${h(w)}</div>`).join('');
  const spec = coverSpec(state.type, state.dims, state.opts);
  app.querySelector('.summary').innerHTML = `
    <table>${Object.entries(spec.finished).map(([k, v]) => `<tr><td>${h(k)}</td><td>${typeof v === 'number' ? fmt(v, state.unit) : h(state.unit === 'in' ? v.replace(/[\d.]+/g, (n) => (n / CM_PER_IN).toFixed(1)) + ' in' : v + ' cm')}</td></tr>`).join('')}
    <tr><td>Fabric needed (approx.)</td><td>${spec.fabricMetres} m <small>(140 cm roll)</small></td></tr></table>`;
  save();
}

function fabric() { return STORE.fabrics.find((f) => f.id === state.fabricId) || STORE.fabrics[0]; }

function applyFabric() {
  if (state.fabricId === 'custom' && customFabric) {
    setFabric(viewer.mats.fabric, customFabric, 0xffffff);
    app.querySelector('.fabric-name').textContent = 'Your uploaded fabric';
    return;
  }
  if (state.fabricId === 'custom') state.fabricId = STORE.fabrics[0].id;
  const f = fabric();
  if (f.image) {
    const im = new Image();
    im.onload = () => { setFabric(viewer.mats.fabric, im, 0xffffff); };
    im.src = f.image;
    if (f.repeatCm) state.repeatCm = f.repeatCm;
  } else {
    setFabric(viewer.mats.fabric, fabricCanvas(f.pattern, f.color, f.accent), 0xffffff);
  }
  app.querySelector('.fabric-name').textContent = f.name;
}

function setMeasured(key, readings, src, rel95) {
  const c = combineReadings(readings);
  state.dims[key] = Math.round(c.value * 10) / 10;
  state.sources[key] = { src, readings, spread: c.spread, confident: readings.length > 1 ? c.spread <= 0.02 : undefined, rel95 };
  renderMeasure();
}

function bindMeasure() {
  const t = TYPES[state.type];
  app.querySelector('[data-a=home]').addEventListener('click', renderHome);
  app.querySelector('[data-a=dropmedia]')?.addEventListener('click', () => {
    media.frames.forEach((f) => URL.revokeObjectURL(f.url));
    media = null;
    renderMeasure();
  });
  app.querySelector('[data-a=spin]').addEventListener('click', () => viewer.setAutoRotate(!viewer.controls.autoRotate));
  app.querySelectorAll('[data-t]').forEach((el) => el.addEventListener('change', () => {
    state[el.dataset.t] = el.checked;
    if (el.dataset.t === 'covered') refresh(); else viewer.setDimsVisible(el.checked);
    save();
  }));
  app.querySelectorAll('[data-unit]').forEach((b) => b.addEventListener('click', () => { state.unit = b.dataset.unit; renderMeasure(); }));
  app.querySelectorAll('[data-opt]').forEach((s) => s.addEventListener('change', () => {
    const v = s.value; state.opts[s.dataset.opt] = isNaN(+v) ? v : +v;
    if (s.dataset.opt === 'layout') renderMeasure(true); else refresh(true); // layout changes which sizes are asked for
  }));
  app.querySelectorAll('[data-dim]').forEach((inp) => inp.addEventListener('change', () => {
    const v = parseFloat(inp.value);
    if (!Number.isFinite(v) || v < 0) return;
    const key = inp.dataset.dim;
    state.dims[key] = Math.round(fromUnit(v) * 10) / 10;
    state.sources[key] = { src: 'manual' };
    inp.closest('li').querySelector('.chip').outerHTML = sourceChip(key);
    refresh();
  }));
  app.querySelectorAll('[data-ar]').forEach((b) => b.addEventListener('click', async () => {
    const d = t.dims.find((x) => x.key === b.dataset.ar);
    try {
      const r = await measureAR({ label: d.label, mode: d.ar, unit: state.unit });
      if (r?.length) setMeasured(d.key, r, 'ar');
    } catch (e) { alert(`AR could not start: ${e.message}`); }
  }));
  app.querySelectorAll('[data-photo]').forEach((b) => b.addEventListener('click', async () => {
    const d = t.dims.find((x) => x.key === b.dataset.photo);
    const r = await measurePhoto({ label: d.label, how: d.how, hint: d.photo, unit: state.unit, frames: media?.frames || null });
    if (r?.length) setMeasured(d.key, r, 'photo');
  }));
  app.querySelectorAll('[data-fabric]').forEach((b) => b.addEventListener('click', () => {
    state.fabricId = b.dataset.fabric;
    app.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === b));
    applyFabric(); refresh();
  }));
  app.querySelector('[data-upload]').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const bmp = await createImageBitmap(f);
    const c = document.createElement('canvas');
    const s = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
    c.width = bmp.width * s; c.height = bmp.height * s;
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    customFabric = c;
    state.fabricId = 'custom';
    app.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x.classList.contains('upload')));
    applyFabric();
  });
  const rep = app.querySelector('[data-repeat]');
  rep.addEventListener('input', () => { state.repeatCm = +rep.value; rep.nextElementSibling.textContent = `${rep.value} cm`; });
  rep.addEventListener('change', () => refresh());

  app.querySelector('[data-a=send]').addEventListener('click', sendOrder);
  app.querySelector('[data-a=copy]').addEventListener('click', async () => {
    await navigator.clipboard.writeText(orderText());
    toast('Details copied');
  });
  app.querySelector('[data-a=image]').addEventListener('click', () => download(viewer.snapshot(), `${state.type}-cover.png`));
  app.querySelector('[data-a=room]').addEventListener('click', viewInRoom);
}

function scanSummary() {
  const sc = state.scan;
  if (!sc) return '';
  const u = (cm) => fmt(cm, state.unit);
  const shapeName = { rectangle: 'Rectangular', 'L-shape': 'L-shaped / sectional', 'rounded / oval': 'Rounded / oval', custom: 'Custom shape' }[sc.shape] || sc.shape;
  return `<div class="scan-sum">
    <b>From your 3D scan:</b> ${h(shapeName)} footprint
    ${sc.shape !== 'rectangle' && sc.segments?.length ? `<div class="small">Outline sides: ${sc.segments.map(u).join(' · ')}</div>` : ''}
    ${sc.sections?.length > 1 ? `<div class="small">Depth sections: ${sc.sections.map((x) => `${u(x.lengthCm)} long × ${u(x.depthCm)} deep`).join(', ')}</div>` : ''}
    ${(sc.warnings || []).map((w) => `<div class="note warn small">⚠️ ${h(w)}</div>`).join('')}
    <div class="small muted">Edit any size below if your tape says otherwise — your number wins.</div>
  </div>`;
}

// ---------------------------------------------------------------- output
function orderRef() {
  if (!state.ref) { state.ref = 'CF-' + Math.random().toString(36).slice(2, 7).toUpperCase(); save(); }
  return state.ref;
}

function orderText() {
  const t = TYPES[state.type];
  const spec = coverSpec(state.type, state.dims, state.opts);
  const lines = [
    `${STORE.name} – cover measurement ${orderRef()}`,
    `Item: ${t.label} (${t.options.map((o) => `${o.label}: ${state.opts[o.key]}`).join(', ')})`,
    `Fabric: ${state.fabricId === 'custom' ? 'customer upload (attach photo)' : fabric().name}`,
    '', 'Measured:',
    ...activeDims(state.type, state.opts).map((d) => {
      const s = state.sources[d.key];
      const q = s.readings?.length > 1 ? `, ${s.readings.length} readings` : '';
      const acc = s.rel95 != null ? `, ±${(s.rel95 * 100).toFixed(1)}%` : '';
      return `• ${d.label}: ${fmt(state.dims[d.key], 'cm')} / ${fmt(state.dims[d.key], 'in')} [${SRC_LABEL[s.src]}${q}${acc}]`;
    }),
    '', 'Finished cover size:',
    ...Object.entries(spec.finished).map(([k, v]) => `• ${k}: ${typeof v === 'number' ? fmt(v, 'cm') : v + ' cm'}`),
    `Fabric estimate: ${spec.fabricMetres} m`,
  ];
  const sc = state.scan;
  if (sc) {
    lines.push('', `3D scan: ${sc.shape} footprint`);
    if (sc.segments?.length && sc.shape !== 'rectangle') lines.push(`Outline sides (cm, clockwise from back-left): ${sc.segments.join(', ')}`);
    if (sc.sections?.length > 1) lines.push(`Depth sections: ${sc.sections.map((x) => `${x.lengthCm}×${x.depthCm} cm`).join(', ')}`);
    if (sc.id) lines.push(`Review the scan: ${location.origin}/?scan=${sc.id}`);
    for (const w of sc.warnings || []) lines.push(`Note: ${w}`);
  }
  const unmeasured = activeDims(state.type, state.opts).filter((d) => state.sources[d.key].src === 'default');
  if (unmeasured.length) lines.push('', `⚠️ Not measured (example values): ${unmeasured.map((d) => d.label).join(', ')}`);
  return lines.join('\n');
}

async function sendOrder() {
  const text = orderText();
  // Best: native share with the 3-D picture attached (WhatsApp, email, etc.)
  try {
    const blob = await (await fetch(viewer.snapshot())).blob();
    const file = new File([blob], `${orderRef()}.png`, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file], text })) { await navigator.share({ files: [file], text, title: orderRef() }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  if (STORE.whatsapp) { location.href = `https://wa.me/${STORE.whatsapp}?text=${encodeURIComponent(text)}`; return; }
  if (STORE.email) { location.href = `mailto:${STORE.email}?subject=${encodeURIComponent(orderRef())}&body=${encodeURIComponent(text)}`; return; }
  await navigator.clipboard?.writeText(text);
  toast('Copied — paste it into your message to the shop');
}

async function viewInRoom() {
  try {
    if (isIOS) {
      const blob = await viewer.exportUSDZ();
      const a = document.createElement('a');
      a.rel = 'ar';
      a.href = URL.createObjectURL(blob);
      a.appendChild(document.createElement('img')); // Quick Look requires an <img> child
      a.click();
    } else {
      download(URL.createObjectURL(await viewer.exportGLB()), `${state.type}-cover-${orderRef()}.glb`);
    }
  } catch (e) { alert(`Could not export the model: ${e.message}`); }
}

function download(href, name) {
  const a = document.createElement('a');
  a.href = href; a.download = name; a.click();
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast'; el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

// ---------------------------------------------------------------- boot
arSupported().then((ok) => {
  hasAR = ok;
  app.querySelectorAll('[data-ar]').forEach((b) => { b.disabled = !ok; });
});
const scanParam = new URLSearchParams(location.search).get('scan');
if (scanParam && /^[a-f0-9]{32}$/.test(scanParam)) {
  app.innerHTML = '<p class="muted pad">Loading scan…</p>';
  fetch(`/api/scans/${scanParam}`).then(async (res) => {
    if (!res.ok) throw new Error(res.status === 404 ? 'This scan link has expired or is wrong.' : `Server error ${res.status}`);
    const ext = res.headers.get('x-scan-ext') || 'ply';
    openScan({ buffer: await res.arrayBuffer(), name: `scan.${ext}`, scanId: scanParam });
  }).catch((e) => { renderHome(); alert(e.message); });
} else if (prefilled) {
  renderMeasure(true);
  const m = prefilled.method;
  if (m === 'photo') app.querySelector('[data-photo]')?.click();
  if (m === 'video' || m === 'upload') openSheet({ type: prefilled.type, method: m }); // file pickers need a tap
} else renderHome();
