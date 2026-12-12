// Synthetic "scans" with known true sizes → does analyzeScan recover them?
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildModel, makeMaterials } from '../src/models.js';
import { defaults } from '../src/furniture.js';
import { analyzeScan, samplePoints, scaleFromTape } from '../src/scan/analyze.js';

function mergeGroup(group) {
  const pos = [], idx = [];
  group.updateMatrixWorld(true);
  group.traverse((m) => {
    if (!m.isMesh) return;
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    const base = pos.length / 3;
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) pos.push(p.getX(i), p.getY(i), p.getZ(i));
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
    else for (let i = 0; i < p.count; i++) idx.push(base + i);
  });
  return { pos, idx };
}
function addQuad(scene, a, b, c, d) { // two triangles
  const base = scene.pos.length / 3;
  scene.pos.push(...a, ...b, ...c, ...d);
  scene.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}
function boxes(list) { // [[x0,y0,z0],[x1,y1,z1]] metres → merged mesh
  const g = new THREE.Group();
  for (const [[x0, y0, z0], [x1, y1, z1]] of list) {
    const geo = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
    geo.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    g.add(new THREE.Mesh(geo));
  }
  return mergeGroup(g);
}

/** Turn a mesh into a noisy, rotated point-cloud "scan" with floor + optional wall. */
function fakeScan(mesh, { wallZ = null, rot = 0.6, noise = 0.004, cmZup = false, floorSize = 2.2, samples = 300000 } = {}) {
  const s = { pos: [...mesh.pos], idx: [...mesh.idx] };
  const F = floorSize;
  addQuad(s, [-F, 0, -F], [F, 0, -F], [F, 0, F], [-F, 0, F]);
  if (wallZ !== null) addQuad(s, [-F, 0, wallZ], [F, 0, wallZ], [F, 2.4, wallZ], [-F, 2.4, wallZ]);
  const pts = samplePoints(Float32Array.from(s.pos), Uint32Array.from(s.idx), samples, 7);
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const c = Math.cos(rot), sn = Math.sin(rot);
  const out = new Float32Array(pts.length);
  for (let i = 0; i < pts.length / 3; i++) {
    let x = pts[3 * i] + gauss() * noise, y = pts[3 * i + 1] + gauss() * noise, z = pts[3 * i + 2] + gauss() * noise;
    [x, z] = [c * x + sn * z + 0.7, -sn * x + c * z - 1.3]; // rotate + move somewhere in the room
    y += 0.05; // scan origin isn't at floor level
    if (cmZup) { out[3 * i] = x * 100; out[3 * i + 1] = -z * 100; out[3 * i + 2] = y * 100; }
    else { out[3 * i] = x; out[3 * i + 1] = y; out[3 * i + 2] = z; }
  }
  return out;
}

const near = (got, want, tol, label) => assert.ok(Math.abs(got - want) <= tol, `${label}: got ${got}, want ${want} ±${tol}`);

test('sofa against a wall, rotated, noisy → all seven sizes within 2.5 cm', () => {
  const { dims, opts } = defaults('sofa');
  const mesh = mergeGroup(buildModel('sofa', dims, opts, makeMaterials(), false).group);
  const pts = fakeScan(mesh, { wallZ: -0.452 });
  const r = analyzeScan({ positions: pts, isPointCloud: true });
  assert.equal(r.type, 'sofa');
  near(r.dims.width, 200, 2.5, 'width');
  near(r.dims.depth, 91, 2.5, 'depth'); // seat cushion overhangs the base by 1 cm
  near(r.dims.height, 85, 2.5, 'height');
  near(r.dims.seatHeight, 45, 2, 'seatHeight');
  near(r.dims.armHeight, 62, 2.5, 'armHeight');
  near(r.dims.armWidth, 18, 3, 'armWidth');
  near(r.dims.seatDepth, 59, 4, 'seatDepth');
  assert.equal(r.footprint.shape, 'rectangle');
});

test('L-shaped sectional with chaise: outline, sections and sizes', () => {
  const mesh = boxes([
    [[-1.3, 0, -0.475], [1.3, 0.33, 0.475]], // main base
    [[0.4, 0, 0.475], [1.3, 0.33, 1.125]], // chaise base
    [[-1.1, 0.33, -0.2], [1.3, 0.45, 0.475]], // main seat cushion
    [[0.4, 0.33, 0.475], [1.3, 0.45, 1.125]], // chaise cushion
    [[-1.3, 0.33, -0.475], [1.3, 0.85, -0.2]], // back
    [[-1.3, 0.33, -0.2], [-1.1, 0.62, 0.475]], // left arm
  ]);
  const r = analyzeScan({ positions: fakeScan(mesh, { rot: -1.1, floorSize: 2.6 }), isPointCloud: true, type: 'sofa' });
  near(r.footprint.length, 260, 2.5, 'overall length');
  near(r.footprint.depth, 160, 2.5, 'overall depth incl. chaise');
  assert.equal(r.footprint.shape, 'L-shape', `shape ${r.footprint.shape} (${r.footprint.polygon.length} corners)`);
  near(r.dims.seatDepth, 67.5, 4, 'seat depth on the main section, not the chaise');
  near(r.dims.armWidth, 20, 3, 'one-arm piece keeps the real arm width');
  assert.ok(r.extra.oneArm && Math.abs(r.extra.mainDepth - 95) < 4, 'one arm + main depth reported');
  const segs = r.footprint.segments.map((s) => Math.round(s)).sort((a, b) => a - b);
  for (const want of [65, 90, 95, 160, 170, 260]) {
    assert.ok(segs.some((s) => Math.abs(s - want) <= 3), `outline segment ${want} missing in ${segs}`);
  }
  const big = r.sections.filter((s) => s.lengthCm > 40);
  assert.equal(big.length, 2, JSON.stringify(r.sections));
  const depths = big.map((s) => s.depthCm).sort((a, b) => a - b);
  near(depths[0], 95, 3, 'main section depth');
  near(depths[1], 160, 3, 'chaise section depth');
  near(r.dims.seatHeight, 45, 2, 'seatHeight');
  near(r.dims.height, 85, 2.5, 'back height');
  near(r.extra.leftArmWidth + r.extra.rightArmWidth, 20, 4, 'one 20 cm arm in total');
});

test('rectangular dining table (exported in cm, Z-up) → units and axis handled', () => {
  const d = { length: 180, width: 90, height: 76, thickness: 4, drop: 25 };
  const mesh = mergeGroup(buildModel('table', d, { shape: 'rectangle' }, makeMaterials(), false).group);
  const r = analyzeScan({ positions: fakeScan(mesh, { cmZup: true }), isPointCloud: true, upAxis: 'z' });
  assert.equal(r.unit.unit, 'cm');
  assert.equal(r.type, 'table');
  near(r.dims.length, 180, 2.5, 'length');
  near(r.dims.width, 90, 2.5, 'width');
  near(r.dims.height, 76, 1.5, 'height');
  near(r.dims.thickness, 4, 2, 'thickness');
  assert.equal(r.extra.shape, 'rectangle');
});

test('round table is recognised as round', () => {
  const d = { length: 120, width: 120, height: 75, thickness: 3, drop: 20 };
  const mesh = mergeGroup(buildModel('table', d, { shape: 'round' }, makeMaterials(), false).group);
  const r = analyzeScan({ positions: fakeScan(mesh), isPointCloud: true });
  assert.equal(r.type, 'table');
  assert.equal(r.extra.shape, 'round');
  near(r.dims.length, 120, 3, 'diameter');
  near(r.dims.height, 75, 1.5, 'height');
});

test('dining chair → seat and back sizes', () => {
  const { dims, opts } = defaults('chair');
  const mesh = mergeGroup(buildModel('chair', dims, opts, makeMaterials(), false).group);
  const r = analyzeScan({ positions: fakeScan(mesh, { rot: 2.2 }), isPointCloud: true });
  assert.equal(r.type, 'chair');
  near(r.dims.seatHeight, 47, 2, 'seatHeight');
  near(r.dims.seatWidth, 45, 3, 'seatWidth');
  near(r.dims.backHeight, 50, 2.5, 'backHeight');
  near(r.dims.backWidth, 42, 3, 'backWidth');
});

test('noisy scan (1 cm), sofa 8 cm off the wall: every size within 2.5 cm at 5 rotations', () => {
  const { dims, opts } = defaults('sofa');
  const mesh = mergeGroup(buildModel('sofa', dims, opts, makeMaterials(), false).group);
  const truth = { width: 200, depth: 91, height: 85, seatHeight: 45, armHeight: 62, armWidth: 18, seatDepth: 59 };
  for (const rot of [0.1, 0.6, 1.3, 2.2, 3.0]) {
    const r = analyzeScan({ positions: fakeScan(mesh, { wallZ: -0.53, rot, noise: 0.01 }), isPointCloud: true, type: 'sofa' });
    for (const [k, t] of Object.entries(truth)) near(r.dims[k], t, 2.5, `rot ${rot} ${k}`);
    assert.ok(!r.warnings.some((w) => w.includes('against a wall')), 'must not snap to a wall 8 cm away');
  }
});

test('reorientation never mirrors the furniture (determinant +1)', () => {
  const { dims, opts } = defaults('chair');
  const mesh = mergeGroup(buildModel('chair', dims, opts, makeMaterials(), false).group);
  for (const rot of [0.3, 1.9, 3.5, 5.0]) {
    const r = analyzeScan({ positions: fakeScan(mesh, { rot }), isPointCloud: true, type: 'chair' });
    const flips = r.frame.ops.filter((o) => o.op !== 'T').length + r.frame.ops.filter((o) => o.op === 'T').length;
    assert.equal(flips % 2, 0, JSON.stringify(r.frame.ops));
  }
});

test('sectional scan → chaise layout, side and sizes for the cover model', () => {
  const mesh = boxes([
    [[-1.3, 0, -0.475], [1.3, 0.33, 0.475]], [[0.4, 0, 0.475], [1.3, 0.33, 1.125]],
    [[-1.1, 0.33, -0.2], [1.3, 0.45, 0.475]], [[0.4, 0.33, 0.475], [1.3, 0.45, 1.125]],
    [[-1.3, 0.33, -0.475], [1.3, 0.85, -0.2]], [[-1.3, 0.33, -0.2], [-1.1, 0.62, 0.475]],
  ]);
  for (const rot of [-1.1, 0.4, 2.5]) {
    const r = analyzeScan({ positions: fakeScan(mesh, { rot, floorSize: 2.6 }), isPointCloud: true, type: 'sofa' });
    assert.equal(r.extra.layout, 'chaise right', `rot ${rot}`);
    assert.equal(r.extra.arms, 'left only', `rot ${rot}`);
    near(r.dims.depth, 95, 2.5, 'regular depth');
    near(r.dims.chaiseWidth, 90, 2.5, 'chaise width');
    near(r.dims.chaiseDepth, 160, 2.5, 'chaise length');
  }
});

test('sparse scan (thinned export, ~1 point per 2 cm cell) still orients and measures correctly', () => {
  const mesh = boxes([
    [[-1.3, 0, -0.475], [1.3, 0.33, 0.475]], [[0.4, 0, 0.475], [1.3, 0.33, 1.125]],
    [[-1.1, 0.33, -0.2], [1.3, 0.45, 0.475]], [[0.4, 0.33, 0.475], [1.3, 0.45, 1.125]],
    [[-1.3, 0.33, -0.475], [1.3, 0.85, -0.2]], [[-1.3, 0.33, -0.2], [-1.1, 0.62, 0.475]],
  ]);
  for (const samples of [40000, 90000]) {
    const r = analyzeScan({ positions: fakeScan(mesh, { rot: -1.1, floorSize: 2.6, samples, noise: 0.005 }), isPointCloud: true });
    assert.equal(r.type, 'sofa');
    assert.equal(r.extra.layout, 'chaise right', `${samples} pts`);
    near(r.dims.height, 85, 2.5, `back height @${samples}`);
    near(r.dims.seatHeight, 45, 2, `seat height @${samples}`);
    near(r.dims.seatDepth, 67.5, 4, `seat depth @${samples}`);
  }
});

// rotate a y-up point cloud by an arbitrary 3-D rotation and scale (like a photo-based export)
function tumble(pts, ax, ay, az, k) {
  const [ca, sa, cb, sb, cc, sc] = [Math.cos(ax), Math.sin(ax), Math.cos(ay), Math.sin(ay), Math.cos(az), Math.sin(az)];
  const out = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) {
    let x = pts[i], y = pts[i + 1], z = pts[i + 2];
    [y, z] = [ca * y - sa * z, sa * y + ca * z];
    [x, z] = [cb * x + sb * z, -sb * x + cb * z];
    [x, y] = [cc * x - sc * y, sc * x + cc * y];
    out[i] = x * k; out[i + 1] = y * k; out[i + 2] = z * k;
  }
  return out;
}
const sectional = () => boxes([
  [[-1.3, 0, -0.475], [1.3, 0.33, 0.475]], [[0.4, 0, 0.475], [1.3, 0.33, 1.125]],
  [[-1.1, 0.33, -0.2], [1.3, 0.45, 0.475]], [[0.4, 0.33, 0.475], [1.3, 0.45, 1.125]],
  [[-1.3, 0.33, -0.475], [1.3, 0.85, -0.2]], [[-1.3, 0.33, -0.2], [-1.1, 0.62, 0.475]],
]);

test('tilted / upside-down export is levelled automatically (no up-axis setting)', () => {
  const base = fakeScan(sectional(), { rot: 0.7, floorSize: 2.6 });
  for (const [ax, ay, az] of [[1.2, 0.3, 0.4], [Math.PI, 0.2, 0], [0.5, -1, 2.2], [Math.PI / 2, 0, 0]]) {
    const r = analyzeScan({ positions: tumble(base, ax, ay, az, 1), isPointCloud: true, unitScale: 1 });
    near(r.dims.width, 260, 2.5, `width @${ax},${ay},${az}`);
    near(r.dims.height, 85, 2.5, `height @${ax},${ay},${az}`);
    near(r.dims.seatHeight, 45, 2.5, `seat @${ax},${ay},${az}`);
    assert.equal(r.extra.layout, 'chaise right');
  }
});

test('photo-based scan with no real size: one tape measurement fixes every size', () => {
  const base = fakeScan(sectional(), { rot: 0.7, floorSize: 2.6 });
  for (const k of [0.137, 3.7, 1]) {
    const pts = tumble(base, 0.9, 0.4, -0.3, k);
    const r1 = analyzeScan({ positions: pts, isPointCloud: true, scaleUnknown: true });
    assert.ok(r1.scaleUnknown, 'flagged as unscaled');
    // customer tapes the overall width: 260 cm
    const unitScale = scaleFromTape(r1, 'width', 260);
    const r2 = analyzeScan({ positions: pts, isPointCloud: true, unitScale });
    assert.ok(!r2.scaleUnknown);
    near(r2.dims.width, 260, 1, `width k=${k}`);
    near(r2.dims.height, 85, 2.5, `height k=${k}`);
    near(r2.dims.seatHeight, 45, 2.5, `seat k=${k}`);
    near(r2.dims.chaiseDepth, 160, 2.5, `chaise k=${k}`);
  }
});
