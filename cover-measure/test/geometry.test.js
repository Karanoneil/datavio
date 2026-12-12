import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  homography, applyH, measureOnPlane, photoUncertainty, orderCorners,
  combineReadings, arDistance, stablePoint, refineCorners,
} from '../src/geometry.js';

// Simple pinhole camera looking at the plane z=0 from an angle, to make
// realistic "photos" with true perspective distortion.
function makeCamera({ f = 3000, cx = 2000, cy = 1500, yaw = 0.35, pitch = -0.2, dist = 3000 }) {
  const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // camera position in plane coords (mm). Plane is x right, y down, z toward camera.
  const C = [1000 + dist * syw, 500 + dist * sp, dist * cyw * cp];
  // look at (1000, 500, 0)
  const fwd = norm([1000 - C[0], 500 - C[1], -C[2]]);
  const right = norm(cross([0, 1, 0], fwd)).map((v) => -v);
  const down = cross(fwd, right);
  return ([X, Y]) => {
    const d = [X - C[0], Y - C[1], -C[2]];
    const xc = dot(d, right), yc = dot(d, down), zc = dot(d, fwd);
    return [cx + (f * xc) / zc, cy + (f * yc) / zc];
  };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };

test('homography maps the 4 source points exactly', () => {
  const src = [[10, 20], [300, 40], [280, 400], [5, 380]];
  const dst = [[0, 0], [210, 0], [210, 297], [0, 297]];
  const H = homography(src, dst);
  src.forEach((p, i) => {
    const q = applyH(H, p);
    assert.ok(Math.abs(q[0] - dst[i][0]) < 1e-6 && Math.abs(q[1] - dst[i][1]) < 1e-6);
  });
});

test('recovers a 2000 mm sofa width from an angled photo using an A4 reference', () => {
  const cam = makeCamera({});
  // A4 sheet (landscape) lying in the plane, sofa front edge from x=0 to x=2000 at y=900
  const a4 = [[900, 300], [1197, 300], [1197, 510], [900, 510]].map(cam);
  const p1 = cam([0, 900]), p2 = cam([2000, 900]);
  const shuffled = [a4[2], a4[0], a4[3], a4[1]]; // user taps corners in random order
  const mm = measureOnPlane(shuffled, 210, 297, p1, p2);
  assert.ok(Math.abs(mm - 2000) < 0.01, `got ${mm}`);
});

test('portrait vs landscape sheet orientation is auto-detected', () => {
  const cam = makeCamera({ yaw: -0.2 });
  const a4 = [[900, 200], [1110, 200], [1110, 497], [900, 497]].map(cam); // portrait
  const mm = measureOnPlane(a4, 297, 210, cam([0, 800]), cam([1500, 800]));
  assert.ok(Math.abs(mm - 1500) < 0.01, `got ${mm}`);
});

test('uncertainty: edge-snapped A4 meets the ±5 % target on a 2 m sofa; hand-tapped and credit card do not', () => {
  // 4000×3000 photo, f = 3000 px (typical phone main camera), 3 m away
  const cam = makeCamera({ f: 3000, cx: 2000, cy: 1500, dist: 3000, yaw: 0.25, pitch: -0.1 });
  const p1 = cam([0, 900]), p2 = cam([2000, 900]);
  const a4 = [[900, 300], [1197, 300], [1197, 510], [900, 510]].map(cam);
  const card = [[1000, 300], [1085.6, 300], [1085.6, 354], [1000, 354]].map(cam);
  const snapped = photoUncertainty(a4, 297, 210, p1, p2, { sigmaRef: 0.5 });
  const byHand = photoUncertainty(a4, 297, 210, p1, p2, { sigmaRef: 2 });
  const uCard = photoUncertainty(card, 85.6, 53.98, p1, p2, { sigmaRef: 0.5 });
  assert.ok(snapped.rel95 < 0.025, `snapped A4 rel95=${snapped.rel95}`);
  assert.ok(byHand.rel95 > 0.03, `hand A4 rel95=${byHand.rel95}`);
  assert.ok(uCard.rel95 > 0.1, `card rel95=${uCard.rel95}`);
});

// Render a grey "photo" with a white sheet (antialiased by 4×4 supersampling) + noise.
function renderSheet(W, H, quad, noise = 0.02) {
  const data = new Float32Array(W * H);
  const inside = (x, y) => {
    let s = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4];
      const c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      if (c !== 0) { if (s === 0) s = Math.sign(c); else if (Math.sign(c) !== s) return false; }
    }
    return true;
  };
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let cov = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) cov++;
    data[y * W + x] = 0.35 + 0.55 * (cov / 16) + noise * rnd();
  }
  return { width: W, height: H, data };
}

test('refineCorners snaps sloppy taps to sub-pixel sheet corners', () => {
  const truth = [[120.3, 80.7], [402.6, 110.2], [380.1, 318.9], [101.8, 290.4]];
  const img = renderSheet(520, 400, truth);
  const taps = [[124, 77], [398, 115], [384, 314], [97, 294]]; // 4–6 px off
  const r = refineCorners(img, taps);
  assert.equal(r.ok, true);
  r.corners.forEach((q, i) => {
    const e = Math.hypot(q[0] - truth[i][0], q[1] - truth[i][1]);
    assert.ok(e < 0.35, `corner ${i} error ${e.toFixed(3)} px`);
  });
});

test('refineCorners refuses to snap when there is no sheet', () => {
  const W = 300, H = 300;
  const img = { width: W, height: H, data: new Float32Array(W * H).fill(0.5) };
  const r = refineCorners(img, [[50, 50], [250, 50], [250, 250], [50, 250]]);
  assert.equal(r.ok, false);
});

test('orderCorners returns a convex, non-crossing order', () => {
  const o = orderCorners([[100, 100], [0, 100], [100, 0], [0, 0]]);
  assert.deepEqual(o, [[0, 0], [100, 0], [100, 100], [0, 100]]);
});

test('combineReadings uses the median and flags disagreement', () => {
  const good = combineReadings([200.1, 199.8, 200.4]);
  assert.equal(good.value, 200.1);
  assert.equal(good.confident, true);
  const bad = combineReadings([200, 188, 201]);
  assert.equal(bad.confident, false);
});

test('AR distances: horizontal ignores height, vertical uses height only', () => {
  const a = { x: 0, y: 0, z: 0 }, b = { x: 0.3, y: 0.45, z: 0.4 };
  assert.ok(Math.abs(arDistance(a, b, 'horizontal') - 0.5) < 1e-9);
  assert.ok(Math.abs(arDistance(a, b, 'vertical') - 0.45) < 1e-9);
});

test('stablePoint rejects a tracking glitch', () => {
  const s = [0, 1, 2, 3, 4].map((i) => ({ x: 1 + i * 0.001, y: 0, z: 0 }));
  s.push({ x: 1.3, y: 0, z: 0 }); // 30 cm spike
  const p = stablePoint(s);
  assert.ok(Math.abs(p.x - 1.002) < 1e-6, `got ${p.x}`);
});
