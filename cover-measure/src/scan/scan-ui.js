// Scan screen: load a 3-D scan, measure it automatically, let the customer confirm.
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { Viewer } from '../viewer.js';
import { analyzeScan, rescaleDims, scaleFromTape } from './analyze.js';
import { TYPES } from '../furniture.js';
import { fmt, CM_PER_IN } from '../geometry.js';

const h = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CONF = {
  high: ['ok', 'scan ✓'],
  medium: ['ok', 'scan · check'],
  low: ['warn', 'please tape-measure'],
  choice: ['ok', 'your choice'],
  tape: ['ok', 'tape'],
};

// ------------------------------------------------------------------ loading
export function extOf(name, buf) {
  const head = new TextDecoder().decode(new Uint8Array(buf.slice(0, 16)));
  if (head.startsWith('ply')) return 'ply';
  if (head.startsWith('glTF')) return 'glb';
  if (head.startsWith('solid') && /\.stl$/i.test(name)) return 'stl';
  const m = /\.(\w+)$/.exec(name || '');
  const e = m ? m[1].toLowerCase() : '';
  if (e === 'gltf') return 'glb';
  return e;
}

/** Parse a scan file → { object, positions, index, isPointCloud } (positions/index in file units). */
export async function loadScan(buf, ext) {
  let object;
  if (ext === 'glb') {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    object = (await new GLTFLoader().parseAsync(buf, '')).scene;
  } else if (ext === 'obj') {
    const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
    object = new OBJLoader().parse(new TextDecoder().decode(buf));
  } else if (ext === 'ply') {
    const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
    const g = new PLYLoader().parse(buf);
    object = g.index ? new THREE.Mesh(g) : new THREE.Points(g);
  } else if (ext === 'stl') {
    const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
    object = new THREE.Mesh(new STLLoader().parse(buf));
  } else if (ext === 'usdz') {
    const { USDZLoader } = await import('three/examples/jsm/loaders/USDZLoader.js');
    object = new USDZLoader().parse(buf);
  } else throw new Error('Unsupported file. Use GLB, OBJ, PLY, STL or USDZ.');

  object.updateMatrixWorld(true);
  const pos = [], idx = [];
  let meshes = 0, points = 0;
  object.traverse((o) => {
    if (!o.isMesh && !o.isPoints) return;
    const p = o.geometry.attributes.position;
    if (!p) return;
    const base = pos.length / 3, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); pos.push(v.x, v.y, v.z); }
    if (o.isPoints) { points++; return; }
    meshes++;
    if (o.geometry.index) for (let i = 0; i < o.geometry.index.count; i++) idx.push(base + o.geometry.index.getX(i));
    else for (let i = 0; i < p.count; i++) idx.push(base + i);
  });
  if (!pos.length) throw new Error('The file has no 3-D geometry.');
  // give untextured scans a neutral material so they read well
  object.traverse((o) => {
    const auto = !o.geometry?.attributes.color; // no colours in the file → we shade furniture vs. floor
    if (o.isMesh && (!o.material || !o.material.map)) { o.material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, side: THREE.DoubleSide, vertexColors: true }); o.userData.autoColor = auto; }
    if (o.isPoints) { o.material = new THREE.PointsMaterial({ size: 0.008, color: 0xffffff, vertexColors: true }); o.userData.autoColor = auto; }
  });
  return {
    object,
    positions: Float32Array.from(pos),
    index: meshes ? Uint32Array.from(idx) : null,
    isPointCloud: meshes === 0 && points > 0,
  };
}

/** Matrix taking file coordinates into the analysis frame, centred on the furniture. */
export function frameMatrix(f) {
  const s = f.scale;
  const A = f.upAxis === 'z'
    ? new THREE.Matrix4().set(s, 0, 0, 0, 0, 0, s, 0, 0, -s, 0, 0, 0, 0, 0, 1)
    : new THREE.Matrix4().makeScale(s, s, s);
  if (f.level) { const R = f.level; A.premultiply(new THREE.Matrix4().set(R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, 0, 0, 0, 1)); }
  const m = A.premultiply(new THREE.Matrix4().makeTranslation(0, -f.floorY, 0));
  m.premultiply(new THREE.Matrix4().set(f.ux, 0, f.uz, -f.u0, 0, 1, 0, 0, -f.uz, 0, f.ux, -f.v0, 0, 0, 0, 1));
  for (const op of f.ops) {
    if (op.op === 'T') m.premultiply(new THREE.Matrix4().set(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1));
    if (op.op === 'FU') m.premultiply(new THREE.Matrix4().set(-1, 0, 0, op.size, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1));
    if (op.op === 'FV') m.premultiply(new THREE.Matrix4().set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, op.size, 0, 0, 0, 1));
  }
  return m.premultiply(new THREE.Matrix4().makeTranslation(-f.L / 2, 0, -f.D / 2));
}

/** Only the furniture's own points, in its own frame (metres) — no room, no walls. */
export function furniturePLY(local, max = 150000) {
  const n = local.length / 3, step = Math.max(1, Math.ceil(n / max)), m = Math.ceil(n / step);
  const header = `ply\nformat binary_little_endian 1.0\ncomment CoverFit furniture-only scan (metres, Y up, floor at 0)\nelement vertex ${m}\nproperty float x\nproperty float y\nproperty float z\nend_header\n`;
  const hb = new TextEncoder().encode(header);
  const out = new Uint8Array(hb.length + m * 12);
  out.set(hb);
  const dv = new DataView(out.buffer, hb.length);
  let k = 0;
  for (let i = 0; i < n && k < m; i += step, k++) {
    dv.setFloat32(12 * k, local[3 * i], true); dv.setFloat32(12 * k + 4, local[3 * i + 1], true); dv.setFloat32(12 * k + 8, local[3 * i + 2], true);
  }
  return out;
}

/** Footprint outline as a real-scale SVG (1 user unit = 1 mm) for pattern software. */
export function outlineSVG(polygon, title) {
  const mm = polygon.map(([x, y]) => [x * 10, y * 10]);
  const W = Math.max(...mm.map((p) => p[0])), H = Math.max(...mm.map((p) => p[1]));
  const d = mm.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ') + ' Z';
  return `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(0)}mm" height="${H.toFixed(0)}mm" viewBox="0 0 ${W.toFixed(1)} ${H.toFixed(1)}">\n<title>${h(title)} — footprint, 1:1 (mm). Back edge at top.</title>\n<path d="${d}" fill="none" stroke="#000" stroke-width="2"/>\n</svg>\n`;
}

// ------------------------------------------------------------------ screen
/**
 * @param {HTMLElement} app
 * @param {{ buffer: ArrayBuffer, name: string, scanId?: string, unit: 'cm'|'in', onUse: Function, onBack: Function }} o
 */
export async function renderScan(app, o) {
  app.innerHTML = `
    <section class="measure scan">
      <div class="stage">
        <div class="viewer"></div>
        <div class="stage-bar">
          <button class="btn ghost sm" data-a="back">← Back</button>
          <label class="tog"><input type="checkbox" data-t="dims" checked> Sizes</label>
          <span class="tog hint">Tap the furniture if the wrong item is measured</span>
        </div>
      </div>
      <div class="panel"><p class="muted">Reading your scan…</p></div>
    </section>`;
  const panel = app.querySelector('.panel');
  const viewer = new Viewer(app.querySelector('.viewer'));
  viewer.setAutoRotate(false);
  const ext = extOf(o.name, o.buffer);
  let scan;
  try { scan = await loadScan(o.buffer, ext); }
  catch (e) { panel.innerHTML = `<div class="note warn">⚠️ ${h(e.message)}</div><button class="btn" data-a="back2">Back</button>`; panel.querySelector('[data-a=back2]').onclick = o.onBack; return; }

  let opts = { type: 'auto', upAxis: 'auto', unitScale: null, pick: null, scaleUnknown: !!o.scaleUnknown };
  let pendingTape = null; // { key, cm, tries } while scaling an unscaled scan from one tape size
  let result = null, dims = null, sources = {}, matrix = null;
  const outlineGroup = new THREE.Group();
  viewer.scene.add(outlineGroup);
  const unit = o.unit;

  function run() {
    panel.innerHTML = '<p class="muted">Measuring…</p>';
    setTimeout(() => {
      try {
        result = analyzeScan({ positions: scan.positions, index: scan.index, isPointCloud: scan.isPointCloud, ...opts });
      } catch (e) {
        panel.innerHTML = `<div class="note warn">⚠️ ${h(e.message)}</div>`;
        renderPanel(true);
        return;
      }
      // scaling from the customer's tape: re-run until the taped size matches (usually 1–2 runs)
      if (pendingTape) {
        const got = result.dims[pendingTape.key];
        if (got > 0 && Math.abs(got - pendingTape.cm) / pendingTape.cm > 0.005 && pendingTape.tries < 3) {
          pendingTape.tries++;
          opts.unitScale = scaleFromTape(result, pendingTape.key, pendingTape.cm);
          run();
          return;
        }
      }
      dims = { ...result.dims };
      sources = Object.fromEntries(Object.keys(dims).map((k) => [k, { src: 'scan', conf: result.confidence[k] || 'medium' }]));
      if (pendingTape) {
        dims[pendingTape.key] = pendingTape.cm;
        sources[pendingTape.key] = { src: 'tape', conf: 'tape' };
        pendingTape = null;
      }
      draw();
      renderPanel();
    }, 30);
  }

  // colour untextured scans: measured furniture warm, floor / room pale, so the item stands out
  function shade(L, D) {
    scan.object.updateMatrixWorld(true);
    const v = new THREE.Vector3(), fur = new THREE.Color(0x9a7b5f), bg = new THREE.Color(0xd9d5cf);
    scan.object.traverse((o) => {
      if (!o.userData.autoColor) return;
      const p = o.geometry.attributes.position;
      let col = o.geometry.attributes.color;
      if (!col || col.count !== p.count) { col = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3); o.geometry.setAttribute('color', col); }
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
        const inside = v.y > 0.015 && Math.abs(v.x) < L / 2 + 0.03 && Math.abs(v.z) < D / 2 + 0.03;
        const c = inside ? fur : bg;
        col.setXYZ(i, c.r, c.g, c.b);
      }
      col.needsUpdate = true;
    });
  }

  function draw() {
    matrix = frameMatrix(result.frame);
    scan.object.matrixAutoUpdate = false;
    scan.object.matrix.copy(matrix);
    scan.object.matrixWorldNeedsUpdate = true;
    const L = result.frame.L, D = result.frame.D;
    const t = result.type, o2 = 0.1;
    const top = (dims.height || 50) / 100;
    const ann = [];
    const A = (key, a, b) => { if (dims[key] != null) ann.push({ key, a: new THREE.Vector3(...a), b: new THREE.Vector3(...b) }); };
    if (t === 'table') {
      A('length', [-L / 2, top, D / 2 + o2], [L / 2, top, D / 2 + o2]);
      A('width', [L / 2 + o2, top, -D / 2], [L / 2 + o2, top, D / 2]);
      A('height', [-L / 2 - o2, 0, 0], [-L / 2 - o2, top, 0]);
    } else if (t === 'chair') {
      const sh = dims.seatHeight / 100;
      A('seatWidth', [-L / 2, sh, D / 2 + o2], [L / 2, sh, D / 2 + o2]);
      A('seatHeight', [-L / 2 - o2, 0, D / 2], [-L / 2 - o2, sh, D / 2]);
      A('backHeight', [-L / 2 - o2, sh, -D / 2], [-L / 2 - o2, sh + dims.backHeight / 100, -D / 2]);
    } else {
      A('width', [-L / 2, 0, D / 2 + o2], [L / 2, 0, D / 2 + o2]);
      A('depth', [L / 2 + o2, 0, -D / 2], [L / 2 + o2, 0, D / 2]);
      A('height', [-L / 2 - o2, 0, -D / 2], [-L / 2 - o2, top, -D / 2]);
      A('seatHeight', [0, 0, D / 2 + 0.03], [0, dims.seatHeight / 100, D / 2 + 0.03]);
    }
    const labelFor = (k) => TYPES[t].dims.find((d) => d.key === k)?.label.replace(/ \(.*\)/, '') ?? k;
    shade(L, D);
    viewer.showObject(scan.object, ann, dims, unit, labelFor, true, true);
    viewer.setAutoRotate(true);

    // footprint outline on the floor + segment lengths (only interesting when not a plain rectangle)
    for (const c of [...outlineGroup.children]) { outlineGroup.remove(c); c.traverse((x) => { if (x.isCSS2DObject) x.element.remove(); }); }
    const poly = result.footprint.polygon.map(([u, v]) => new THREE.Vector3(u / 100 - L / 2, 0.004, v / 100 - D / 2));
    if (poly.length > 2) {
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(poly), new THREE.LineBasicMaterial({ color: 0xe11d48 }));
      outlineGroup.add(line);
      if (result.footprint.shape !== 'rectangle') {
        poly.forEach((p, i) => {
          const q = poly[(i + 1) % poly.length];
          const len = result.footprint.segments[i];
          if (len < 15) return;
          const el = document.createElement('div');
          el.className = 'dim-label seg';
          el.textContent = fmt(len, unit, 0);
          const lbl = new CSS2DObject(el);
          lbl.position.copy(p).add(q).multiplyScalar(0.5);
          line.add(lbl);
        });
      }
    }
  }

  function renderPanel(errorOnly = false) {
    const t = result?.type || 'sofa';
    const typeSel = `<label class="opt">Furniture <select data-k="type">
      ${['auto', 'sofa', 'table', 'chair'].map((k) => `<option value="${k}" ${opts.type === k ? 'selected' : ''}>${k === 'auto' ? `Auto (${TYPES[t].label})` : TYPES[k].label}</option>`).join('')}</select></label>`;
    const adv = `<details class="adv"><summary>Scan settings</summary>
      <label class="opt">Up direction <select data-k="up"><option value="auto" ${opts.upAxis === 'auto' ? 'selected' : ''}>Automatic (find the floor)</option><option value="y" ${opts.upAxis === 'y' ? 'selected' : ''}>Y</option><option value="z" ${opts.upAxis === 'z' ? 'selected' : ''}>Z</option></select></label>
      <label class="opt"><span>Photo/video-based scan (no real size)</span> <input type="checkbox" data-k="unscaled" ${opts.scaleUnknown ? 'checked' : ''}></label>
      <label class="opt">File units <select data-k="units">${[['', `Auto (${result?.unit.unit || '?'})`], ['1', 'metres'], ['0.01', 'centimetres'], ['0.001', 'millimetres'], ['0.0254', 'inches']].map(([v, l]) => `<option value="${v}" ${String(opts.unitScale ?? '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </details>`;
    if (errorOnly) { panel.insertAdjacentHTML('beforeend', typeSel + adv); bindPanel(); return; }

    const fp = result.footprint;
    const secs = result.sections.filter((s) => s.lengthCm >= 30);
    const toU = (cm) => (unit === 'in' ? cm / CM_PER_IN : cm);
    panel.innerHTML = `
      <div class="panel-head"><h2>${TYPES[t].icon} Your ${TYPES[t].label.toLowerCase()}</h2></div>
      ${typeSel}
      ${result.scaleUnknown ? `<div class="scale-card">
        <b>📏 One tape measurement needed</b>
        <p class="small">This scan came from photos/video, so it has the right shape but not the real size. Measure one size with a tape — every other size is scaled from it.</p>
        <select data-k="scaleKey">${TYPES[t].dims.filter((d) => dims[d.key] != null && d.ar === 'horizontal').map((d) => `<option value="${d.key}">${d.label}</option>`).join('')}</select>
        <div class="row"><input type="number" inputmode="decimal" step="0.1" placeholder="tape (${unit})" data-k="scaleVal"><button class="btn primary" data-a="setScale">Set size</button></div>
        <div class="muted small">Tip: the overall width/length is easiest and most accurate.</div>
      </div>` : '<p class="muted small">Measured from your 3D scan. Sizes marked <b>please tape-measure</b> are hard to see in scans — a quick tape check makes them exact.</p>'}
      <ol class="dims ${result.scaleUnknown ? 'dim-off' : ''}">
        ${TYPES[t].dims.filter((d) => dims[d.key] != null).map((d) => {
          const s = sources[d.key] || { src: 'scan', conf: 'medium' };
          const [cls, txt] = CONF[s.src === 'tape' ? 'tape' : s.conf] || CONF.medium;
          return `<li><div class="dim-top"><div><b>${d.label}</b> <span class="chip ${cls}">${txt}</span><div class="how-to">${h(d.how)}</div></div>
            <div class="dim-in"><input type="number" inputmode="decimal" step="0.1" value="${toU(dims[d.key]).toFixed(1)}" data-dim="${d.key}"><span>${unit}</span></div></div></li>`;
        }).join('')}
      </ol>

      <h3>Check with a tape (optional, 30 seconds)</h3>
      <div class="tape">
        <select data-k="tapeKey">${TYPES[t].dims.filter((d) => d.key !== 'drop' && dims[d.key] != null).map((d) => `<option value="${d.key}">${d.label}</option>`).join('')}</select>
        <input type="number" inputmode="decimal" step="0.1" placeholder="tape (${unit})" data-k="tapeVal">
        <div class="tape-out muted small">Measure the overall width with a tape and type it here. If the scan agrees, every size is confirmed; if it is slightly off, we correct all sizes.</div>
      </div>

      <h3>Shape</h3>
      <div class="note">Footprint: <b>${h(fp.shape)}</b>, ${fmt(fp.length, unit)} × ${fmt(fp.depth, unit)}
        ${fp.shape !== 'rectangle' ? `<br>Outline (clockwise from back-left): ${fp.segments.filter((x) => x >= 5).map((x) => fmt(x, unit, 0)).join(' → ')}` : ''}
        ${secs.length > 1 ? `<br>Sections along the back: ${secs.map((s, i) => `#${i + 1} ${fmt(s.lengthCm, unit, 0)} long × ${fmt(s.depthCm, unit, 0)} deep`).join('; ')}` : ''}
      </div>
      ${result.extra?.shape ? `<div class="note">Table top: <b>${h(result.extra.shape)}</b></div>` : ''}
      ${result.extra?.leftArmWidth != null ? `<div class="note">Arms: left ${fmt(result.extra.leftArmWidth, unit)} wide / ${fmt(result.extra.leftArmHeight, unit)} high · right ${fmt(result.extra.rightArmWidth, unit)} / ${fmt(result.extra.rightArmHeight, unit)}</div>` : ''}
      <div class="warnings">${result.warnings.map((w) => `<div class="note warn">⚠️ ${h(w)}</div>`).join('')}
        ${result.coverage < 0.5 ? '<div class="note warn">⚠️ Parts of the furniture are missing from the scan. Scan again, walking all the way around.</div>' : ''}</div>
      ${adv}
      <div class="order-actions">
        <button class="btn primary big" data-a="use" ${result.scaleUnknown ? 'disabled title="Enter one tape measurement first"' : ''}>Use these sizes → see my cover</button>
        <button class="btn" data-a="svg">⬇️ Outline (SVG 1:1)</button>
        <button class="btn ghost" data-a="rescan">Scan / upload again</button>
      </div>`;
    bindPanel();
  }

  function bindPanel() {
    const q = (s) => panel.querySelector(s);
    q('[data-k=type]')?.addEventListener('change', (e) => { opts.type = e.target.value; run(); });
    q('[data-k=up]')?.addEventListener('change', (e) => { opts.upAxis = e.target.value; opts.pick = null; run(); });
    q('[data-k=units]')?.addEventListener('change', (e) => { opts.unitScale = e.target.value ? +e.target.value : null; run(); });
    q('[data-k=unscaled]')?.addEventListener('change', (e) => { opts.scaleUnknown = e.target.checked; opts.unitScale = null; run(); });
    q('[data-a=setScale]')?.addEventListener('click', () => {
      const v = parseFloat(q('[data-k=scaleVal]').value);
      if (!Number.isFinite(v) || v <= 0) { q('[data-k=scaleVal]').focus(); return; }
      const key = q('[data-k=scaleKey]').value, cm = unit === 'in' ? v * CM_PER_IN : v;
      pendingTape = { key, cm, tries: 0 };
      opts.unitScale = scaleFromTape(result, key, cm);
      opts.scaleUnknown = false;
      run();
    });
    if (!result) return;
    panel.querySelectorAll('[data-dim]').forEach((inp) => inp.addEventListener('change', () => {
      const v = parseFloat(inp.value);
      if (!Number.isFinite(v)) return;
      dims[inp.dataset.dim] = Math.round((unit === 'in' ? v * CM_PER_IN : v) * 10) / 10;
      sources[inp.dataset.dim] = { src: 'tape', conf: 'tape' };
      const chip = inp.closest('li').querySelector('.chip');
      chip.className = 'chip ok'; chip.textContent = 'tape';
    }));
    const tapeVal = q('[data-k=tapeVal]'), tapeKey = q('[data-k=tapeKey]'), out = q('.tape-out');
    tapeVal.addEventListener('change', () => {
      const v = parseFloat(tapeVal.value);
      if (!Number.isFinite(v) || v <= 0) return;
      const tape = unit === 'in' ? v * CM_PER_IN : v, scanned = result.dims[tapeKey.value];
      const dev = (scanned - tape) / tape;
      if (Math.abs(dev) <= 0.015) {
        out.innerHTML = `<span class="ok">✓ Scan agrees with your tape (${(dev * 100).toFixed(1)}%). All sizes confirmed.</span>`;
        Object.values(sources).forEach((s) => { if (s.conf === 'medium') s.conf = 'high'; });
        dims[tapeKey.value] = Math.round(tape * 10) / 10; sources[tapeKey.value] = { src: 'tape', conf: 'tape' };
      } else if (Math.abs(dev) <= 0.08) {
        out.innerHTML = `Scan is ${(dev * 100).toFixed(1)}% off your tape. <button class="btn sm" data-a="calib">Correct all sizes by ${(-dev * 100).toFixed(1)}%</button>`;
        out.querySelector('[data-a=calib]').onclick = () => {
          dims = rescaleDims(dims, tape / scanned);
          dims[tapeKey.value] = Math.round(tape * 10) / 10;
          sources[tapeKey.value] = { src: 'tape', conf: 'tape' };
          draw(); renderPanel();
          panel.querySelector('.tape-out').innerHTML = `<span class="ok">✓ All sizes corrected to match your tape.</span>`;
        };
      } else {
        out.innerHTML = `<span class="bad">That is ${(dev * 100).toFixed(0)}% different from the scan — please check you measured the same thing (${h(TYPES[result.type].dims.find((d) => d.key === tapeKey.value).how)}).</span>`;
      }
    });
    q('[data-a=use]').addEventListener('click', () => {
      viewer.renderer.setAnimationLoop(null);
      o.onUse({
        type: result.type,
        dims: { ...dims },
        sources: Object.fromEntries(Object.entries(sources).map(([k, s]) => [k, { src: s.src === 'tape' ? 'manual' : 'scan', conf: s.conf }])),
        scan: {
          id: o.scanId || null,
          shape: result.footprint.shape,
          segments: result.footprint.segments.filter((x) => x >= 5).map((x) => Math.round(x * 10) / 10),
          polygon: result.footprint.polygon.map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]),
          sections: result.sections.filter((s) => s.lengthCm >= 30),
          extra: result.extra,
          warnings: result.warnings,
        },
        furniturePly: o.scanId ? null : furniturePLY(result.local),
      });
    });
    q('[data-a=svg]').addEventListener('click', () => {
      const blob = new Blob([outlineSVG(result.footprint.polygon, `${TYPES[result.type].label} outline`)], { type: 'image/svg+xml' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${result.type}-outline.svg`; a.click();
    });
    q('[data-a=rescan]').addEventListener('click', () => { viewer.renderer.setAnimationLoop(null); o.onBack(); });
  }

  app.querySelector('[data-a=back]').addEventListener('click', () => { viewer.renderer.setAnimationLoop(null); o.onBack(); });
  app.querySelector('[data-t=dims]').addEventListener('change', (e) => viewer.setDimsVisible(e.target.checked));

  // tap the furniture to choose which object is measured
  const ray = new THREE.Raycaster();
  ray.params.Points.threshold = 0.02;
  let down = null;
  viewer.renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  viewer.renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6 || !matrix) return;
    const r = viewer.renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), viewer.camera);
    const hit = ray.intersectObject(scan.object, true)[0];
    if (!hit) return;
    const p = hit.point.clone().applyMatrix4(matrix.clone().invert());
    opts.pick = [p.x, p.y, p.z];
    run();
  });

  run();
}
