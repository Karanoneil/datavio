// WebXR AR tape measure (Chrome on ARCore Android phones).
// iPhone Safari has no WebXR — the app offers photo mode there instead.
import * as THREE from 'three';
import { arDistance, stablePoint, combineReadings, fmt } from './geometry.js';

export async function arSupported() {
  try { return !!navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar')); }
  catch { return false; }
}

const HELP = {
  horizontal: ['Aim at the first edge and tap', 'Now aim at the opposite edge and tap'],
  vertical: ['Aim at the FLOOR right next to the furniture and tap', 'Now aim at the TOP surface and tap'],
};

/**
 * Measure one dimension `repeats` times. Resolves to an array of readings in cm
 * (possibly fewer if the user taps Done), or null if cancelled.
 */
export function measureAR({ label, mode, repeats = 3, unit = 'cm' }) {
  return new Promise(async (resolve, reject) => {
    const overlay = document.createElement('div');
    overlay.className = 'ar-overlay';
    overlay.innerHTML = `
      <div class="ar-top">
        <div class="ar-title">${label}</div>
        <div class="ar-help">Move your phone slowly side-to-side to find surfaces…</div>
        <div class="ar-readings"></div>
      </div>
      <div class="ar-cross"></div>
      <div class="ar-live"></div>
      <div class="ar-bottom">
        <button class="btn ghost" data-a="cancel">Cancel</button>
        <button class="btn ghost" data-a="undo">Undo</button>
        <button class="btn primary big" data-a="place">＋ Point</button>
        <button class="btn" data-a="done" disabled>Use result</button>
      </div>`;
    document.body.appendChild(overlay);
    // taps on our buttons must not also count as an AR "select"
    overlay.addEventListener('beforexrselect', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    const $ = (s) => overlay.querySelector(s);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(devicePixelRatio);
    renderer.setSize(innerWidth, innerHeight);
    renderer.xr.enabled = true;
    renderer.domElement.style.display = 'none';
    document.body.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2));

    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.012, 0.018, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffa500, depthTest: false }),
    );
    reticle.matrixAutoUpdate = false; reticle.visible = false; reticle.renderOrder = 99;
    scene.add(reticle);

    const dotGeo = new THREE.SphereGeometry(0.008, 16, 16);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x1f6feb, depthTest: false });
    const lineMat = new THREE.LineBasicMaterial({ color: 0x1f6feb, depthTest: false });
    const liveLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), lineMat);
    liveLine.visible = false; liveLine.renderOrder = 98;
    scene.add(liveLine);

    let session;
    try {
      session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test'],
        optionalFeatures: ['dom-overlay', 'local-floor'],
        domOverlay: { root: overlay },
      });
    } catch (e) {
      overlay.remove(); renderer.domElement.remove();
      reject(e); return;
    }
    renderer.xr.setReferenceSpaceType('local');
    await renderer.xr.setSession(session);
    const viewerSpace = await session.requestReferenceSpace('viewer');
    const hitSource = await session.requestHitTestSource({ space: viewerSpace });

    const samples = [];
    let pointA = null; // {x,y,z}
    let placed = []; // meshes from the current pair
    const readings = [];
    let finished = false;
    let current = null; // latest stable point

    const setHelp = () => {
      $('.ar-help').textContent = readings.length >= repeats
        ? 'All readings taken — tap "Use result"'
        : `Reading ${readings.length + 1} of ${repeats}: ${HELP[mode][pointA ? 1 : 0]}`;
      const c = combineReadings(readings);
      $('.ar-readings').innerHTML = readings.map((r) => `<span>${fmt(r, unit)}</span>`).join('') +
        (c && c.n > 1 ? `<b class="${c.confident ? 'ok' : 'warn'}">median ${fmt(c.value, unit)} · spread ${(c.spread * 100).toFixed(1)}%</b>` : '');
      $('[data-a=done]').disabled = readings.length === 0;
      if (c && c.n >= repeats && !c.confident) {
        $('.ar-help').textContent = `Readings disagree by ${(c.spread * 100).toFixed(1)}% — take another one (aim steadier, closer).`;
      }
    };

    const place = () => {
      if (!current || samples.length < 5) return;
      const p = { x: current.x, y: current.y, z: current.z };
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.position.set(p.x, p.y, p.z); dot.renderOrder = 99;
      scene.add(dot); placed.push(dot);
      if (navigator.vibrate) navigator.vibrate(15);
      if (!pointA) { pointA = p; setHelp(); return; }
      const cm = arDistance(pointA, p, mode) * 100;
      readings.push(cm);
      const seg = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(pointA.x, pointA.y, pointA.z), new THREE.Vector3(p.x, p.y, p.z)]), lineMat);
      scene.add(seg); placed.push(seg);
      // fade previous pair, start next
      const done = placed; // fade this pair after a moment (capture it: `placed` is reset below)
      setTimeout(() => done.forEach((m) => scene.remove(m)), 900);
      placed = []; pointA = null; liveLine.visible = false;
      setHelp();
    };

    const finish = (result) => {
      if (finished) return;
      finished = true;
      hitSource.cancel?.();
      session.end().catch(() => {});
      renderer.setAnimationLoop(null);
      renderer.dispose();
      renderer.domElement.remove();
      overlay.remove();
      resolve(result);
    };

    session.addEventListener('select', place);
    session.addEventListener('end', () => finish(readings.length ? readings : null));
    overlay.addEventListener('click', (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'place') place();
      if (a === 'undo') {
        if (pointA) { pointA = null; placed.forEach((m) => scene.remove(m)); placed = []; liveLine.visible = false; }
        else readings.pop();
        setHelp();
      }
      if (a === 'done') finish(readings);
      if (a === 'cancel') { readings.length = 0; finish(null); }
    });

    renderer.setAnimationLoop((t, frame) => {
      if (!frame) return;
      const hits = frame.getHitTestResults(hitSource);
      if (hits.length) {
        const pose = hits[0].getPose(renderer.xr.getReferenceSpace());
        reticle.visible = true;
        reticle.matrix.fromArray(pose.transform.matrix);
        const p = pose.transform.position;
        samples.push({ x: p.x, y: p.y, z: p.z });
        if (samples.length > 12) samples.shift();
        current = stablePoint(samples);
        const steady = current && current.jitter < 0.006 && samples.length >= 8;
        reticle.material.color.set(steady ? 0x22c55e : 0xffa500);
        if (!pointA && readings.length === 0 && $('.ar-help').textContent.startsWith('Move')) setHelp();
        if (pointA && current) {
          liveLine.visible = true;
          liveLine.geometry.setFromPoints([new THREE.Vector3(pointA.x, pointA.y, pointA.z), new THREE.Vector3(current.x, current.y, current.z)]);
          $('.ar-live').textContent = fmt(arDistance(pointA, current, mode) * 100, unit);
        } else $('.ar-live').textContent = steady ? 'steady ✓' : 'hold steady…';
      } else {
        reticle.visible = false;
        samples.length = 0;
        $('.ar-live').textContent = 'no surface — move slowly';
      }
      renderer.render(scene, camera);
    });
  });
}
