// Turn a 3-D scan (mesh or point cloud) into cover measurements.
// Pure JS, no DOM and no three.js, so it runs in the browser, in a worker, on a server,
// or in Node tests. All internal lengths are metres; results are reported in cm.
//
// Pipeline:
//  1. sample the surface evenly (area-weighted), detect units, choose up-axis
//  2. find the floor, drop floor points
//  3. drop walls/tall clutter, split the rest into connected pieces, keep the furniture
//  4. find its footprint orientation (minimum-area rectangle on the floor)
//  5. build a 2 cm height map in that frame
//  6. trace the true footprint outline (L-shapes, chaises, curves) and its segment lengths
//  7. extract type-specific sizes (sofa / table / chair) with a confidence for each

const CELL = 0.02; // height-map resolution (2 cm)

// ------------------------------------------------------------------ helpers
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function percentile(arr, p) {
  if (!arr.length) return NaN;
  const s = Float64Array.from(arr).sort();
  const i = Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))));
  return s[i];
}
const median = (a) => percentile(a, 50);
/** Outer extent of a set of coordinates, robust to noise (median of the band at each end). */
function robustSpan(vals, band = 0.012) {
  if (vals.length < 10) return vals.length ? [Math.min(...vals), Math.max(...vals)] : [0, 0];
  const lo = percentile(vals, 0.5), hi = percentile(vals, 99.5);
  return [median(vals.filter((x) => x < lo + band)), median(vals.filter((x) => x > hi - band))];
}

/** Area-weighted surface sampling so flat, sparsely-triangulated areas aren't under-represented. */
export function samplePoints(positions, index, target = 250000, seed = 1) {
  const triCount = index ? index.length / 3 : positions.length / 9;
  if (!triCount) return Float32Array.from(positions); // point cloud
  const v = (t, k) => (index ? index[3 * t + k] : 3 * t + k);
  const areas = new Float64Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const a = v(t, 0) * 3, b = v(t, 1) * 3, c = v(t, 2) * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const wx = positions[c] - positions[a], wy = positions[c + 1] - positions[a + 1], wz = positions[c + 2] - positions[a + 2];
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    total += Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
    areas[t] = total; // cumulative
  }
  const rand = mulberry32(seed);
  const out = new Float32Array(target * 3);
  for (let i = 0; i < target; i++) {
    const r = rand() * total;
    let lo = 0, hi = triCount - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (areas[m] < r) lo = m + 1; else hi = m; }
    let s = rand(), q = rand();
    if (s + q > 1) { s = 1 - s; q = 1 - q; }
    const a = v(lo, 0) * 3, b = v(lo, 1) * 3, c = v(lo, 2) * 3;
    for (let k = 0; k < 3; k++) out[3 * i + k] = positions[a + k] + s * (positions[b + k] - positions[a + k]) + q * (positions[c + k] - positions[a + k]);
  }
  return out;
}

/** Scans are usually metres; some exporters use cm or mm. Guess from overall size. */
export function guessUnitScale(pts) {
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < pts.length; i++) { if (pts[i] < mn) mn = pts[i]; if (pts[i] > mx) mx = pts[i]; }
  const span = mx - mn;
  // a room-sized scan is ≲ 20 m; anything bigger must be cm or mm
  if (span > 2500) return { scale: 0.001, unit: 'mm' };
  if (span > 25) return { scale: 0.01, unit: 'cm' };
  return { scale: 1, unit: 'm' };
}

/** Re-order to (x, up, z) and scale to metres. upAxis: 'y' (glTF/USDZ/OBJ default) or 'z' (many STL/PLY). */
function toYUp(pts, upAxis, scale) {
  const n = pts.length / 3, out = new Float32Array(pts.length);
  for (let i = 0; i < n; i++) {
    const x = pts[3 * i] * scale, y = pts[3 * i + 1] * scale, z = pts[3 * i + 2] * scale;
    if (upAxis === 'z') { out[3 * i] = x; out[3 * i + 1] = z; out[3 * i + 2] = -y; }
    else { out[3 * i] = x; out[3 * i + 1] = y; out[3 * i + 2] = z; }
  }
  return out;
}

/**
 * Find the floor in a scan of ANY orientation (photo-based scanners often export tilted or
 * upside-down models) and return the rotation that makes it horizontal with the furniture on top.
 * Works in file units (tolerance relative to the scan size), so unscaled models work too.
 * Returns { R: [9] row-major, found, tiltDeg }.
 */
export function levelRotation(pts, seed = 11) {
  const n = pts.length / 3;
  const step = Math.max(1, Math.floor(n / 30000));
  const P = [];
  for (let i = 0; i < n; i += step) P.push([pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]]);
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of P) for (let k = 0; k < 3; k++) { if (p[k] < mn[k]) mn[k] = p[k]; if (p[k] > mx[k]) mx[k] = p[k]; }
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const tol = diag * 0.006;
  let rs = seed;
  const rnd = () => { rs = (rs * 16807) % 2147483647; return rs / 2147483647; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  // a few large planes by RANSAC (each found plane's points are removed before the next)
  let rest = P;
  const planes = [];
  for (let k = 0; k < 4 && rest.length > 200; k++) {
    let best = null;
    for (let it = 0; it < 400; it++) {
      const a = rest[(rnd() * rest.length) | 0], b = rest[(rnd() * rest.length) | 0], c = rest[(rnd() * rest.length) | 0];
      const nrm = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      const L = Math.hypot(...nrm);
      if (L < 1e-9) continue;
      const nn = nrm.map((x) => x / L), d = nn[0] * a[0] + nn[1] * a[1] + nn[2] * a[2];
      let cnt = 0;
      for (let i = 0; i < rest.length; i += 3) if (Math.abs(nn[0] * rest[i][0] + nn[1] * rest[i][1] + nn[2] * rest[i][2] - d) < tol) cnt++;
      if (!best || cnt > best.cnt) best = { n: nn, d, cnt };
    }
    if (!best) break;
    const inl = [], out = [];
    for (const p of rest) (Math.abs(best.n[0] * p[0] + best.n[1] * p[1] + best.n[2] * p[2] - best.d) < tol ? inl : out).push(p);
    if (inl.length < P.length * 0.04) break;
    // refine the normal by least squares (smallest-eigenvector via power iteration on the inverse is overkill;
    // averaging the cross products of random inlier triples is robust and simple)
    let acc = [0, 0, 0];
    for (let it = 0; it < 300; it++) {
      const a = inl[(rnd() * inl.length) | 0], b = inl[(rnd() * inl.length) | 0], c = inl[(rnd() * inl.length) | 0];
      let nrm = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      const L = Math.hypot(...nrm);
      if (L < diag * diag * 1e-4) continue;
      if (nrm[0] * best.n[0] + nrm[1] * best.n[1] + nrm[2] * best.n[2] < 0) nrm = nrm.map((x) => -x);
      acc = acc.map((x, i) => x + nrm[i]);
    }
    const La = Math.hypot(...acc);
    const nn = La > 0 ? acc.map((x) => x / La) : best.n;
    const ds = inl.map((p) => nn[0] * p[0] + nn[1] * p[1] + nn[2] * p[2]).sort((x, y) => x - y);
    planes.push({ n: nn, d: ds[ds.length >> 1], cnt: inl.length });
    rest = out;
  }
  // the floor: a big plane with (almost) everything on one side of it
  let floor = null;
  for (const pl of planes) {
    let above = 0, below = 0;
    for (const p of P) {
      const h = pl.n[0] * p[0] + pl.n[1] * p[1] + pl.n[2] * p[2] - pl.d;
      if (h > tol * 2) above++; else if (h < -tol * 2) below++;
    }
    const off = P.length - pl.cnt;
    const one = Math.max(above, below), other = Math.min(above, below);
    if (off > 50 && one > off * 0.6 && other < Math.max(30, P.length * 0.03)) {
      const up = above >= below ? pl.n : pl.n.map((x) => -x);
      if (!floor || pl.cnt > floor.cnt) floor = { up, cnt: pl.cnt };
    }
  }
  if (!floor) return { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], found: false, tiltDeg: 0 };
  // rotation taking `up` to +Y (Rodrigues)
  const u = floor.up, y = [0, 1, 0];
  const v = cross(u, y), c = u[1], sN = Math.hypot(...v);
  let R;
  if (sN < 1e-9) R = c > 0 ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [1, 0, 0, 0, -1, 0, 0, 0, -1];
  else {
    const k = v.map((x) => x / sN), t = 1 - c, s = sN;
    R = [
      c + k[0] * k[0] * t, k[0] * k[1] * t - k[2] * s, k[0] * k[2] * t + k[1] * s,
      k[1] * k[0] * t + k[2] * s, c + k[1] * k[1] * t, k[1] * k[2] * t - k[0] * s,
      k[2] * k[0] * t - k[1] * s, k[2] * k[1] * t + k[0] * s, c + k[2] * k[2] * t,
    ];
  }
  return { R, found: true, tiltDeg: Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI };
}

function rotate(pts, R) {
  const out = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2];
    out[i] = R[0] * x + R[1] * y + R[2] * z;
    out[i + 1] = R[3] * x + R[4] * y + R[5] * z;
    out[i + 2] = R[6] * x + R[7] * y + R[8] * z;
  }
  return out;
}

// ------------------------------------------------------------------ floor + segmentation
function findFloor(pts) {
  const n = pts.length / 3;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i++) { const y = pts[3 * i + 1]; if (y < mn) mn = y; if (y > mx) mx = y; }
  const bins = Math.max(1, Math.ceil((mx - mn) / 0.01));
  const hist = new Uint32Array(bins + 1);
  for (let i = 0; i < n; i++) hist[Math.floor((pts[3 * i + 1] - mn) / 0.01)]++;
  const lowBins = Math.max(3, Math.floor(bins * 0.25));
  let best = 0;
  for (let b = 0; b < lowBins; b++) if (hist[b] > hist[best]) best = b;
  const sorted = Array.from(hist.slice(0, bins)).sort((a, b) => a - b);
  const typical = sorted[Math.floor(sorted.length * 0.5)] || 1;
  // a real floor shows up as a sharp, dense slab of points
  if (hist[best] > 4 * typical && hist[best] > n * 0.01) {
    // refine the floor level and measure its thickness (= scanner noise) from points near the peak
    const c0 = mn + (best + 0.5) * 0.01, near = [];
    for (let i = 0; i < n; i++) { const y = pts[3 * i + 1]; if (Math.abs(y - c0) < 0.03) near.push(y); }
    const y = median(near);
    const mad = median(near.map((v) => Math.abs(v - y)));
    return { y, found: true, sigma: Math.max(0.002, 1.4826 * mad) };
  }
  // no floor in the scan (cropped): use the lowest points (feet/legs touch the floor)
  const ys = new Float32Array(n);
  for (let i = 0; i < n; i++) ys[i] = pts[3 * i + 1];
  return { y: percentile(ys, 0.2), found: false, sigma: 0.005 };
}

/**
 * Remove floor, walls and tall clutter, then split into connected pieces (4 cm voxels).
 * Returns pieces sorted by size; each piece = indices into pts.
 */
/**
 * Walls: vertical planes found (RANSAC) among the points that rise above furniture height.
 * Removing them as planes — not as columns — keeps a sofa that is pushed against the wall.
 */
function findWalls(pts, floorY, wallHeight) {
  const n = pts.length / 3, tallIdx = [];
  for (let i = 0; i < n; i++) if (pts[3 * i + 1] - floorY > wallHeight) tallIdx.push(i);
  const walls = [];
  let rest = tallIdx;
  const rand = mulberry32(99);
  for (let w = 0; w < 4 && rest.length > 400; w++) {
    let best = null;
    for (let it = 0; it < 300; it++) {
      const a = rest[Math.floor(rand() * rest.length)], b = rest[Math.floor(rand() * rest.length)];
      const dx = pts[3 * b] - pts[3 * a], dz = pts[3 * b + 2] - pts[3 * a + 2], l = Math.hypot(dx, dz);
      if (l < 0.3) continue;
      const nx = -dz / l, nz = dx / l, d = nx * pts[3 * a] + nz * pts[3 * a + 2];
      let c = 0;
      for (let k = 0; k < rest.length; k += 4) { const i = rest[k]; if (Math.abs(nx * pts[3 * i] + nz * pts[3 * i + 2] - d) < 0.02) c++; }
      if (!best || c > best.c) best = { nx, nz, d, c };
    }
    if (!best || best.c * 4 < Math.max(300, rest.length * 0.3)) break;
    walls.push(best);
    rest = rest.filter((i) => Math.abs(best.nx * pts[3 * i] + best.nz * pts[3 * i + 2] - best.d) >= 0.03);
  }
  return { walls, otherTall: rest };
}

function segment(pts, floorY, wallHeight, sigma) {
  const cut = Math.max(0.012, 4 * sigma); // stay clear of floor noise
  const n = pts.length / 3;
  const above = [];
  const { walls, otherTall } = findWalls(pts, floorY, wallHeight);
  const wallTol = Math.max(0.015, 3 * sigma);
  const onWall = (i) => walls.some((w) => Math.abs(w.nx * pts[3 * i] + w.nz * pts[3 * i + 2] - w.d) < wallTol);
  // columns (8 cm) that reach above wallHeight are walls / curtains / lamps → drop whole column
  // remaining tall things (lamps, curtains, shelves) → drop their whole 8 cm column
  const COL = 0.08, tall = new Set();
  for (const i of otherTall) tall.add(Math.floor(pts[3 * i] / COL) * 100003 + Math.floor(pts[3 * i + 2] / COL));
  for (let i = 0; i < n; i++) {
    const h = pts[3 * i + 1] - floorY;
    if (h < cut || h > wallHeight) continue;
    if (walls.length && onWall(i)) continue;
    if (tall.has(Math.floor(pts[3 * i] / COL) * 100003 + Math.floor(pts[3 * i + 2] / COL))) continue;
    above.push(i);
  }
  const V = 0.04, key = (x, y, z) => `${x},${y},${z}`;
  const vox = new Map();
  for (const i of above) {
    const k = key(Math.floor(pts[3 * i] / V), Math.floor((pts[3 * i + 1] - floorY) / V), Math.floor(pts[3 * i + 2] / V));
    let a = vox.get(k);
    if (!a) vox.set(k, (a = []));
    a.push(i);
  }
  // isolated specks (noise) never join the furniture
  // (threshold follows the scan's density: a thinned export has only a few points per voxel
  // even on real surfaces, so a fixed cut-off would delete half the furniture)
  const sizes = [...vox.values()].map((a) => a.length);
  const minPts = Math.max(1, Math.min(4, Math.round(median(sizes) * 0.3)));
  for (const [k, a] of vox) if (a.length < minPts) vox.delete(k);
  const seen = new Set(), pieces = [];
  for (const start of vox.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [start], idx = [];
    while (stack.length) {
      const k = stack.pop();
      idx.push(...vox.get(k));
      const [x, y, z] = k.split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const nk = key(x + dx, y + dy, z + dz);
        if (vox.has(nk) && !seen.has(nk)) { seen.add(nk); stack.push(nk); }
      }
    }
    pieces.push(idx);
  }
  pieces.sort((a, b) => b.length - a.length);
  return { pieces, walls, wallTol };
}

// ------------------------------------------------------------------ footprint orientation
function convexHull(p) { // p: [[x,z]...]
  const s = p.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of s) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = s.length - 1; i >= 0; i--) { const q = s[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/** Minimum-area enclosing rectangle (rotating calipers over hull edges). */
export function minAreaRect(xz) {
  const hull = convexHull(xz);
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const q of hull) {
      const u = q[0] * ux + q[1] * uz, v = -q[0] * uz + q[1] * ux;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, ux, uz, u0, u1, v0, v1 };
  }
  // make u the long side
  if (best.v1 - best.v0 > best.u1 - best.u0) {
    best = { area: best.area, ux: -best.uz, uz: best.ux, u0: best.v0, u1: best.v1, v0: -best.u1, v1: -best.u0 };
  }
  return best;
}

// ------------------------------------------------------------------ outline tracing
/** Boundary of the largest blob in a binary grid → simplified polygon (grid units). */
function traceOutline(occ, nu, nv) {
  // Moore-neighbour tracing on the padded grid
  const at = (i, j) => i >= 0 && j >= 0 && i < nu && j < nv && occ[j * nu + i];
  let si = -1, sj = -1;
  outer: for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) if (at(i, j)) { si = i; sj = j; break outer; }
  if (si < 0) return [];
  // walk the cell-corner boundary (squares tracing on vertices) – produces an axis-aligned polygon
  const pts = [];
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]]; // E S W N in (i,j)
  let x = si, y = sj, d = 0; // start at top-left corner of first cell, heading east
  const startX = x, startY = y;
  const cellAt = (cx, cy) => at(cx, cy);
  let guard = 0;
  do {
    pts.push([x, y]);
    // cells to the left/right of the edge we are about to walk (left = outside, right = inside)
    for (let turn = 0; turn < 4; turn++) {
      const nd = (d + 3 + turn) % 4; // try left, straight, right, back
      const [dx, dy] = dirs[nd];
      // inside cell on the right-hand side of the edge from (x,y) in direction nd
      const rc = nd === 0 ? [x, y] : nd === 1 ? [x - 1, y] : nd === 2 ? [x - 1, y - 1] : [x, y - 1];
      const lc = nd === 0 ? [x, y - 1] : nd === 1 ? [x, y] : nd === 2 ? [x - 1, y] : [x - 1, y - 1];
      if (cellAt(...rc) && !cellAt(...lc)) { d = nd; x += dx; y += dy; break; }
    }
    if (++guard > 4 * nu * nv + 8) break;
  } while (!(x === startX && y === startY));
  return pts;
}

function simplify(poly, tol) { // Douglas–Peucker on a closed polygon
  if (poly.length < 4) return poly;
  const dp = (a, b, pts) => {
    let md = 0, mi = -1;
    const [ax, ay] = a, [bx, by] = b, L = Math.hypot(bx - ax, by - ay) || 1e-9;
    pts.forEach((p, i) => { const d = Math.abs((bx - ax) * (ay - p[1]) - (ax - p[0]) * (by - ay)) / L; if (d > md) { md = d; mi = i; } });
    if (md <= tol) return [a];
    return [...dp(a, pts[mi], pts.slice(0, mi)), ...dp(pts[mi], b, pts.slice(mi + 1))];
  };
  // split at the farthest point from the first to make two open chains
  let far = 0, fd = 0;
  poly.forEach((p, i) => { const d = Math.hypot(p[0] - poly[0][0], p[1] - poly[0][1]); if (d > fd) { fd = d; far = i; } });
  return [...dp(poly[0], poly[far], poly.slice(1, far)), ...dp(poly[far], poly[0], poly.slice(far + 1))];
}

function closeGaps(occ, nu, nv) { // one-cell morphological closing to fill scan holes
  const dil = new Uint8Array(nu * nv), out = new Uint8Array(nu * nv);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    let any = 0;
    for (let a = -1; a <= 1 && !any; a++) for (let b = -1; b <= 1; b++) { const x = i + a, y = j + b; if (x >= 0 && y >= 0 && x < nu && y < nv && occ[y * nu + x]) { any = 1; break; } }
    dil[j * nu + i] = any;
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    let all = 1;
    for (let a = -1; a <= 1 && all; a++) for (let b = -1; b <= 1; b++) { const x = i + a, y = j + b; if (x >= 0 && y >= 0 && x < nu && y < nv && !dil[y * nu + x]) { all = 0; break; } }
    out[j * nu + i] = all || occ[j * nu + i];
  }
  return out;
}

// ------------------------------------------------------------------ main
/**
 * @param {object} o
 * @param {Float32Array} o.positions  xyz triples
 * @param {Uint32Array|null} o.index  triangle indices (null = point cloud or non-indexed)
 * @param {boolean} [o.isPointCloud]
 * @param {'y'|'z'} [o.upAxis]
 * @param {number|null} [o.unitScale] metres per file unit (null = guess)
 * @param {'auto'|'sofa'|'table'|'chair'} [o.type]
 * @param {number[]|null} [o.pick] a point (file coords) on the piece to measure; default = biggest piece
 * @param {number} [o.wallHeight] metres; anything reaching above this is treated as wall/clutter
 */
export function analyzeScan(o) {
  const warnings = [];
  const raw = o.isPointCloud ? o.positions : samplePoints(o.positions, o.index, o.samples || 250000);
  const unit = o.unitScale ? { scale: o.unitScale, unit: 'set' } : { ...guessUnitScale(raw) };
  // upAxis 'auto' (default): find the floor whatever way the file is oriented
  const upAxis = o.upAxis || 'auto';
  let pts = toYUp(raw, upAxis === 'z' ? 'z' : 'y', unit.scale);
  let level = null;
  if (upAxis === 'auto') {
    const lv = levelRotation(pts);
    if (lv.found && lv.tiltDeg > 0.3) { level = lv.R; pts = rotate(pts, level); }
    if (!lv.found) warnings.push('Could not find the floor to level the scan — if it looks tilted, set the up direction in Scan settings.');
  }
  // Photo/video-based scans have no real size. If the user says so (scaleUnknown) or the size is
  // implausible for furniture, bring it to a typical size so the analysis thresholds work; the
  // UI then asks for ONE tape measurement and re-runs with the exact scale.
  let scaleUnknown = !!o.scaleUnknown && !o.unitScale;
  {
    const f0 = findFloor(pts);
    const hs = [];
    for (let i = 1; i < pts.length; i += 3 * Math.max(1, Math.floor(pts.length / 90000))) hs.push(pts[i] - f0.y);
    const h99 = percentile(hs, 99);
    if (!o.unitScale && (h99 < 0.2 || h99 > 4.5)) scaleUnknown = true;
    if (scaleUnknown && h99 > 0) {
      const k = 0.85 / h99; // typical back/table height
      for (let i = 0; i < pts.length; i++) pts[i] *= k;
      unit.scale *= k; unit.unit = 'unknown';
      warnings.push('This scan has no real-world size (photo/video scan). Enter ONE size measured with a tape and every size is scaled from it.');
    }
  }
  const floor = findFloor(pts);
  if (!floor.found) warnings.push('No floor in the scan — height is measured from the lowest point (legs). Include some floor around the furniture next time.');

  const { pieces, walls, wallTol } = segment(pts, floor.y, o.wallHeight || 1.4, floor.sigma);
  if (!pieces.length) throw new Error('Nothing found above the floor. Check the up-axis and units.');
  let piece = pieces[0];
  if (o.pick) {
    let pk = toYUp(Float32Array.from(o.pick), upAxis === 'z' ? 'z' : 'y', unit.scale);
    if (level) pk = rotate(pk, level);
    const [px, py, pz] = pk;
    let bestD = Infinity;
    for (const pc of pieces.slice(0, 30)) for (let k = 0; k < pc.length; k += 7) {
      const i = pc[k], d = (pts[3 * i] - px) ** 2 + (pts[3 * i + 1] - py) ** 2 + (pts[3 * i + 2] - pz) ** 2;
      if (d < bestD) { bestD = d; piece = pc; }
    }
  }
  if (pieces.length > 1 && pieces[1].length > piece.length * 0.25 && !o.pick) warnings.push('Other objects were found in the scan; the largest one was measured. Tap the furniture in the viewer to choose another.');

  // footprint orientation
  const step = Math.max(1, Math.floor(piece.length / 30000));
  const xz = [];
  for (let k = 0; k < piece.length; k += step) { const i = piece[k]; xz.push([pts[3 * i], pts[3 * i + 2]]); }
  const rect = minAreaRect(xz);
  // refine each outer edge from the band of surface points near it (robust to noise)
  {
    const us = [], vs = [];
    for (let k = 0; k < piece.length; k += Math.max(1, step >> 1)) {
      const i = piece[k], x = pts[3 * i], z = pts[3 * i + 2];
      us.push(x * rect.ux + z * rect.uz); vs.push(-x * rect.uz + z * rect.ux);
    }
    const band = Math.max(0.01, 2.5 * floor.sigma + 0.005);
    const edge = (vals, low) => {
      const ext = percentile(vals, low ? 0.2 : 99.8);
      const sel = vals.filter((x) => (low ? x < ext + band : x > ext - band));
      return median(sel);
    };
    rect.u0 = edge(us, true); rect.u1 = edge(us, false); rect.v0 = edge(vs, true); rect.v1 = edge(vs, false);
    // furniture pushed against a wall: its surface next to the wall was removed with the wall,
    // so that edge is the wall itself
    // touching = the furniture's surface continues right up to the band removed with the wall
    // (a sofa standing 5 cm off the wall leaves an empty gap there instead)
    const touches = (w) => {
      let b1 = 0, b2 = 0;
      for (let k = 0; k < piece.length; k += 2) {
        const i = piece[k], dist = Math.abs(w.nx * pts[3 * i] + w.nz * pts[3 * i + 2] - w.d);
        if (dist >= wallTol && dist < wallTol + 0.015) b1++;
        else if (dist >= wallTol + 0.015 && dist < wallTol + 0.03) b2++;
      }
      return b2 > 20 && b1 >= 0.5 * b2;
    };
    for (const w of walls) {
      const nu_ = w.nx * rect.ux + w.nz * rect.uz, nv_ = -w.nx * rect.uz + w.nz * rect.ux;
      const reach = wallTol + 0.06;
      if (!touches(w)) continue;
      if (Math.abs(nv_) > 0.95) {
        const pos = (w.d - nu_ * (rect.u0 + rect.u1) / 2) / nv_;
        if (pos <= rect.v0 + 0.005 && rect.v0 - pos < reach) { rect.v0 = pos; warnings.push('Back is against a wall — depth is measured to the wall.'); }
        if (pos >= rect.v1 - 0.005 && pos - rect.v1 < reach) { rect.v1 = pos; warnings.push('One side is against a wall — measured to the wall.'); }
      } else if (Math.abs(nu_) > 0.95) {
        const pos = (w.d - nv_ * (rect.v0 + rect.v1) / 2) / nu_;
        if (pos <= rect.u0 + 0.005 && rect.u0 - pos < reach) { rect.u0 = pos; warnings.push('One end is against a wall — measured to the wall.'); }
        if (pos >= rect.u1 - 0.005 && pos - rect.u1 < reach) { rect.u1 = pos; warnings.push('One end is against a wall — measured to the wall.'); }
      }
    }
  }
  const L = rect.u1 - rect.u0, D = rect.v1 - rect.v0;

  // local coordinates (u along length, v across, h height above floor)
  const nu = Math.ceil(L / CELL) + 1, nv = Math.ceil(D / CELL) + 1;
  const H = new Float32Array(nu * nv).fill(-1), cnt = new Uint32Array(nu * nv);
  const local = new Float32Array(piece.length * 3);
  piece.forEach((i, k) => {
    const x = pts[3 * i], z = pts[3 * i + 2];
    const u = x * rect.ux + z * rect.uz - rect.u0, v = -x * rect.uz + z * rect.ux - rect.v0, h = pts[3 * i + 1] - floor.y;
    local[3 * k] = u; local[3 * k + 1] = h; local[3 * k + 2] = v;
    const ci = Math.min(nu - 1, Math.max(0, Math.floor(u / CELL))), cj = Math.min(nv - 1, Math.max(0, Math.floor(v / CELL)));
    const c = cj * nu + ci;
    cnt[c]++;
    if (h > H[c]) H[c] = h;
  });
  // sparse scans (few points per 2 cm cell, e.g. thinned exports): a cell's top is easily
  // missed, so take the highest point within ±1 cell. Dense scans are left untouched.
  {
    const filled = [];
    for (let c = 0; c < nu * nv; c++) if (cnt[c] > 0) filled.push(cnt[c]);
    const density = median(filled);
    if (density < 2) warnings.push('This scan is very sparse — export it at higher density/quality if you can; sizes may be less accurate.');
    if (density < 6) {
      const H2 = Float32Array.from(H);
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
        if (!cnt[j * nu + i]) continue;
        let m = H[j * nu + i];
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const jj = j + dj, ii = i + di;
          if (jj >= 0 && ii >= 0 && jj < nv && ii < nu && H[jj * nu + ii] > m) m = H[jj * nu + ii];
        }
        H2[j * nu + i] = m;
      }
      H.set(H2);
    }
  }
  // ignore single stray points: a cell needs ≥2 hits
  let occ = new Uint8Array(nu * nv);
  for (let c = 0; c < nu * nv; c++) occ[c] = cnt[c] >= 2 ? 1 : 0;
  occ = closeGaps(occ, nu, nv);
  const coverage = occ.reduce((s, x) => s + x, 0) / (nu * nv);

  const heights = [];
  for (let c = 0; c < nu * nv; c++) if (cnt[c] >= 2) heights.push(H[c]);
  const overallH = percentile(heights, 99);

  let ctx = { H, cnt, nu, nv, L, D, local, overallH, occ, ops: [] };
  const type = o.type && o.type !== 'auto' ? o.type : detectType(ctx);
  // sofas & chairs: rotate the frame so the backrest is along v = 0 (works for armchairs
  // that are deeper than they are wide)
  if (type !== 'table') ctx = reorient(ctx);
  // depth profile along the length → finds chaise / extension sections
  const sections = depthSections(ctx);
  ctx.sections = sections;
  const res = { sofa: sofaFeatures, table: tableFeatures, chair: chairFeatures }[type](ctx, warnings);

  // outline (cm): traced on cell edges, pulled in by half a cell (unbiased), kept inside the
  // measured edges, then simplified
  const traced = offsetRectilinear(traceOutline(ctx.occ, ctx.nu, ctx.nv), -0.5)
    .map(([i, j]) => [Math.min(ctx.L * 100, Math.max(0, i * CELL * 100)), Math.min(ctx.D * 100, Math.max(0, j * CELL * 100))]);
  const polygon = simplify(traced, 3); // 3 cm: ignores scan ripple, keeps real steps (≥ ~5 cm)
  const segments = polygon.map((p, i) => { const q = polygon[(i + 1) % polygon.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); });
  let area = 0;
  polygon.forEach((p, i) => { const q = polygon[(i + 1) % polygon.length]; area += p[0] * q[1] - q[0] * p[1]; });
  area = Math.abs(area) / 2;
  const fill = area / (ctx.L * ctx.D * 1e4);
  const shape = fill > 0.9 ? 'rectangle' : polygon.length >= 6 && polygon.length <= 8 && fill > 0.45 ? 'L-shape' : fill > 0.72 && fill < 0.86 ? 'rounded / oval' : 'custom';

  return {
    type,
    unit,
    floor,
    dims: res.dims,
    confidence: res.confidence,
    extra: res.extra || {},
    footprint: { length: ctx.L * 100, depth: ctx.D * 100, polygon, segments, shape, fill, area },
    sections,
    coverage,
    warnings,
    scaleUnknown,
    frame: { ux: rect.ux, uz: rect.uz, u0: rect.u0, v0: rect.v0, floorY: floor.y, ops: ctx.ops, L: ctx.L, D: ctx.D, scale: unit.scale, upAxis: upAxis === 'z' ? 'z' : 'y', level },
    grid: { H: ctx.H, cnt: ctx.cnt, nu: ctx.nu, nv: ctx.nv, cell: CELL },
    local: ctx.local,
    pieces: pieces.length,
  };
}

// ------------------------------------------------------------------ type detection
function detectType({ H, cnt, nu, nv, L, D, overallH }) {
  // look for a large flat top covering most of the footprint → table
  const hs = [];
  for (let c = 0; c < nu * nv; c++) if (cnt[c] >= 2) hs.push(H[c]);
  const nearTop = hs.filter((h) => h > overallH - 0.04).length / hs.length;
  if (nearTop > 0.55 && overallH > 0.45) return 'table';
  if (L < 0.85 && D < 0.85) return 'chair';
  return 'sofa';
}

/** Mode of heights (1 cm bins) between lo and hi metres. */
function heightMode(vals, lo, hi) {
  const bins = new Uint32Array(Math.ceil((hi - lo) / 0.01) + 1);
  for (const h of vals) if (h >= lo && h <= hi) bins[Math.floor((h - lo) / 0.01)]++;
  let b = 0;
  for (let i = 1; i < bins.length; i++) if (bins[i] > bins[b]) b = i;
  // refine: mean of values within ±1.5 cm of the peak
  const c = lo + (b + 0.5) * 0.01;
  const near = vals.filter((h) => Math.abs(h - c) < 0.015);
  return { value: near.length ? near.reduce((s, x) => s + x, 0) / near.length : c, support: bins[b] };
}

/** Height of the column at (u, v) metres (−1 if empty). */
const hAt = (ctx, u, v) => {
  const i = Math.floor(u / CELL), j = Math.floor(v / CELL);
  if (i < 0 || j < 0 || i >= ctx.nu || j >= ctx.nv || ctx.cnt[j * ctx.nu + i] < 2) return -1;
  return ctx.H[j * ctx.nu + i];
};
function stripHeights(ctx, u0, u1, v0, v1) {
  const out = [];
  for (let u = u0; u < u1; u += CELL) for (let v = v0; v < v1; v += CELL) { const h = hAt(ctx, u, v); if (h > 0) out.push(h); }
  return out;
}

/** Rotate/flip the grid so the tallest side (the backrest) is at v = 0. */
function reorient(ctx) {
  const { L, D } = ctx;
  // from the points themselves (not the 2 cm grid), so sparse scans orient correctly too:
  // the backrest side is the one whose edge band is tallest
  const band = { v0: [], v1: [], u0: [], u1: [] };
  for (let k = 0; k < ctx.local.length / 3; k++) {
    const u = ctx.local[3 * k], h = ctx.local[3 * k + 1], v = ctx.local[3 * k + 2];
    if (h < 0.05) continue;
    if (u > L * 0.25 && u < L * 0.75) { if (v < D * 0.2) band.v0.push(h); else if (v > D * 0.8) band.v1.push(h); }
    if (v > D * 0.25 && v < D * 0.75) { if (u < L * 0.2) band.u0.push(h); else if (u > L * 0.8) band.u1.push(h); }
  }
  const sides = Object.fromEntries(Object.entries(band).map(([k, hs]) => [k, hs.length > 30 ? percentile(hs, 90) : 0]));
  let back = 'v0';
  for (const k of Object.keys(sides)) if ((sides[k] || 0) > (sides[back] || 0) + 0.005) back = k;
  // only proper rotations (never a mirror image), so the viewer shows the real furniture
  let c = ctx;
  if (back === 'v1') c = flipV(flipU(c)); // 180°
  if (back === 'u0') c = flipU(transpose(c)); // 90°: u' = D − v, v' = u
  if (back === 'u1') c = flipV(transpose(c)); // −90°: u' = v, v' = L − u
  return c;
}
function transpose(c) {
  const { nu, nv } = c, H = new Float32Array(nu * nv), cnt = new Uint32Array(nu * nv), occ = new Uint8Array(nu * nv);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * nu + i, b = i * nv + j; H[b] = c.H[a]; cnt[b] = c.cnt[a]; occ[b] = c.occ[a]; }
  const local = new Float32Array(c.local.length);
  for (let k = 0; k < local.length / 3; k++) { local[3 * k] = c.local[3 * k + 2]; local[3 * k + 1] = c.local[3 * k + 1]; local[3 * k + 2] = c.local[3 * k]; }
  return { ...c, H, cnt, occ, nu: nv, nv: nu, L: c.D, D: c.L, local, ops: [...(c.ops || []), { op: 'T' }] };
}
function flipV(c) {
  const { nu, nv } = c, H = new Float32Array(nu * nv), cnt = new Uint32Array(nu * nv), occ = new Uint8Array(nu * nv);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * nu + i, b = (nv - 1 - j) * nu + i; H[b] = c.H[a]; cnt[b] = c.cnt[a]; occ[b] = c.occ[a]; }
  const local = Float32Array.from(c.local);
  for (let k = 0; k < local.length / 3; k++) local[3 * k + 2] = c.D - local[3 * k + 2];
  return { ...c, H, cnt, occ, local, ops: [...(c.ops || []), { op: 'FV', size: c.D }] };
}
function flipU(c) {
  const { nu, nv } = c, H = new Float32Array(nu * nv), cnt = new Uint32Array(nu * nv), occ = new Uint8Array(nu * nv);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * nu + i, b = j * nu + (nu - 1 - i); H[b] = c.H[a]; cnt[b] = c.cnt[a]; occ[b] = c.occ[a]; }
  const local = Float32Array.from(c.local);
  for (let k = 0; k < local.length / 3; k++) local[3 * k] = c.L - local[3 * k];
  return { ...c, H, cnt, occ, local, ops: [...(c.ops || []), { op: 'FU', size: c.L }] };
}

/** Offset a closed rectilinear polygon by d (negative = inward), in grid units. */
function offsetRectilinear(poly, d) {
  const n = poly.length;
  if (n < 4) return poly;
  let area = 0;
  for (let i = 0; i < n; i++) { const p = poly[i], q = poly[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; }
  const sgn = area > 0 ? 1 : -1; // orientation
  const nrm = (a, b) => { const dx = Math.sign(b[0] - a[0]), dy = Math.sign(b[1] - a[1]); return [dy * sgn, -dx * sgn]; }; // outward normal
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n], cur = poly[i], next = poly[(i + 1) % n];
    const n1 = nrm(prev, cur), n2 = nrm(cur, next);
    if (n1[0] === n2[0] && n1[1] === n2[1]) { out.push([cur[0] + n1[0] * d, cur[1] + n1[1] * d]); continue; }
    out.push([cur[0] + (n1[0] + n2[0]) * d, cur[1] + (n1[1] + n2[1]) * d]);
  }
  return out;
}

// ------------------------------------------------------------------ sofa
function sofaFeatures(ctx, warnings) {
  const { L, D, overallH } = ctx;
  const cm = (m) => Math.round(m * 1000) / 10;

  // seat: dominant plateau in the front part of the middle
  const seatVals = stripHeights(ctx, L * 0.2, L * 0.8, D * 0.45, D * 0.95);
  const seat = heightMode(seatVals, 0.2, Math.min(0.75, overallH - 0.1));
  const seatH = seat.value;

  // back height: top of the rear strip in the middle
  const backH = percentile(stripHeights(ctx, L * 0.15, L * 0.85, 0, D * 0.35), 97);

  // seat depth: front edge of the seat → front face of the back cushions, from the points
  // in the middle 40 % of the length (keeps arms out). On a sectional / chaise sofa, use the
  // middle of the main (shallowest long) section so the chaise does not count as seat depth.
  let u0 = L * 0.3, u1 = L * 0.7, mainDepth = null, chaise = null;
  // only a real chaise/extension counts: a long section ≥ 25 cm deeper than another long one
  const long = (ctx.sections || []).filter((x) => x.lengthCm >= Math.max(40, L * 25));
  const depths = long.map((x) => x.depthCm);
  if (long.length > 1 && Math.max(...depths) - Math.min(...depths) >= 25) {
    const main = long.reduce((a, b) => (b.depthCm < a.depthCm ? b : a));
    mainDepth = main.depthCm;
    const deep = long.reduce((a, b) => (b.depthCm > a.depthCm ? b : a));
    // which end the chaise is at (u = 0 is the left end seen from the front)
    const mid = (deep.fromCm + deep.lengthCm / 2) / 100;
    chaise = { side: mid > L / 2 ? 'right' : 'left', width: deep.lengthCm, depth: cm(D) };
    u0 = (main.fromCm + main.lengthCm * 0.3) / 100; u1 = (main.fromCm + main.lengthCm * 0.7) / 100;
  }
  const fv = [], bv = [];
  for (let k = 0; k < ctx.local.length / 3; k++) {
    const u = ctx.local[3 * k], h = ctx.local[3 * k + 1], v = ctx.local[3 * k + 2];
    if (u < u0 || u > u1) continue;
    fv.push(v);
    if (h > seatH + 0.1 && h < seatH + 0.3) bv.push(v);
  }
  if (chaise && fv.length > 50) { // refine from points, not 2 cm cells
    const [a0, a1] = robustSpan(fv); mainDepth = cm(a1 - a0);
    const cu = [];
    for (let k = 0; k < ctx.local.length / 3; k++) if (ctx.local[3 * k + 2] > a1 + 0.1) cu.push(ctx.local[3 * k]);
    if (cu.length > 50) { const [c0, c1] = robustSpan(cu); chaise.width = cm(c1 - c0); }
  }
  const seatDepth = bv.length > 50 ? robustSpan(fv)[1] - robustSpan(bv)[1] : NaN;
  const seatDepths = bv.length > 50 ? [seatDepth] : [];
  // arms: points that stand clearly above the seat near each end, in front of the backrest.
  // The arm's inner face is the robust inner edge of those points.
  const arm = (fromLeft) => {
    const us = [], hs = [];
    for (let k = 0; k < ctx.local.length / 3; k++) {
      const u0 = ctx.local[3 * k], h = ctx.local[3 * k + 1], v = ctx.local[3 * k + 2];
      const u = fromLeft ? u0 : L - u0;
      if (u < L * 0.4 && v > D * 0.45 && v < D * 0.95 && h > seatH + 0.06) { us.push(u); hs.push(h); }
    }
    if (us.length < 80) return { width: 0, height: seatH };
    return { width: Math.max(0, robustSpan(us)[1]), height: percentile(hs, 97) };
  };
  const left = arm(true), right = arm(false);
  // one-arm pieces (chaise ends, sectional modules): use the arm that exists, don't average with 0
  const oneArm = Math.min(left.width, right.width) < 0.05 && Math.max(left.width, right.width) > 0.08;
  const armW = oneArm ? Math.max(left.width, right.width) : (left.width + right.width) / 2;
  const armH = Math.max(left.height, right.height);
  if (oneArm) warnings.push(`Only one arm found (${left.width > right.width ? 'left' : 'right'}, ${cm(Math.max(left.width, right.width))} cm wide) — armless end on the other side.`);
  else if (Math.abs(left.width - right.width) > 0.06) warnings.push(`Arms differ: left ${cm(left.width)} cm, right ${cm(right.width)} cm wide.`);
  if (chaise) warnings.push(`Chaise on the ${chaise.side}: ${chaise.width} cm wide, ${chaise.depth} cm long. The regular part is ${mainDepth} cm deep.`);
  const armsOpt = !(left.width > 0.05 || right.width > 0.05) ? 'none' : oneArm ? (left.width > right.width ? 'left only' : 'right only') : 'both';

  const backVals = stripHeights(ctx, L * 0.15, L * 0.85, 0, D * 0.35);
  const conf = {
    width: 'high', depth: 'high', height: backVals.length > 50 ? 'high' : 'medium',
    seatHeight: seat.support > 30 ? 'high' : 'medium',
    armHeight: left.width || right.width ? 'high' : 'medium',
    armWidth: 'medium', // soft rolled arms have no hard edge
    seatDepth: seatDepths.length ? 'medium' : 'low',
    ...(chaise ? { depth: 'medium', chaiseWidth: 'medium', chaiseDepth: 'high' } : {}),
  };
  return {
    dims: {
      width: cm(L), depth: chaise ? mainDepth : cm(D), height: cm(backH), seatHeight: cm(seatH), armHeight: cm(armH),
      armWidth: cm(armW), seatDepth: cm(seatDepth || D * 0.62),
      ...(chaise ? { chaiseWidth: chaise.width, chaiseDepth: chaise.depth } : {}),
    },
    confidence: conf,
    extra: { layout: chaise ? `chaise ${chaise.side}` : 'standard', arms: armsOpt, mainDepth, oneArm, leftArmWidth: cm(left.width), rightArmWidth: cm(right.width), leftArmHeight: cm(left.height), rightArmHeight: cm(right.height) },
  };
}

// ------------------------------------------------------------------ table
function tableFeatures(ctx, warnings) {
  const { H, cnt, nu, nv, L, D, local } = ctx;
  const cm = (m) => Math.round(m * 1000) / 10;
  const hs = [];
  for (let c = 0; c < nu * nv; c++) if (cnt[c] >= 2) hs.push(H[c]);
  const top = heightMode(hs, 0.3, 1.3).value;
  // top outline = cells at the top height
  let topCells = 0, ru = [Infinity, -Infinity], rv = [Infinity, -Infinity];
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const c = j * nu + i;
    if (cnt[c] >= 2 && Math.abs(H[c] - top) < 0.03) {
      topCells++;
      ru = [Math.min(ru[0], i), Math.max(ru[1], i)]; rv = [Math.min(rv[0], j), Math.max(rv[1], j)];
    }
  }
  // extents from the actual top-surface points (robust), not from grid cells
  const tu = [], tv = [];
  for (let k = 0; k < local.length / 3; k++) if (Math.abs(local[3 * k + 1] - top) < 0.02) { tu.push(local[3 * k]); tv.push(local[3 * k + 2]); }
  const su = robustSpan(tu), sv = robustSpan(tv);
  const len = su[1] - su[0], wid = sv[1] - sv[0];
  void ru; void rv;
  const fill = (topCells * CELL * CELL) / (len * wid);
  const shape = fill > 0.9 ? 'rectangle' : Math.abs(len - wid) < 0.05 ? 'round' : 'oval';
  // thickness: lowest point within 20 cm under the top near the outer edge
  const edgeLow = [];
  for (let k = 0; k < local.length / 3; k++) {
    const u = local[3 * k], h = local[3 * k + 1], v = local[3 * k + 2];
    const edge = Math.min(u, L - u, v, D - v);
    if (edge < 0.03 && h < top && h > top - 0.2) edgeLow.push(h);
  }
  const thick = edgeLow.length > 20 ? top - percentile(edgeLow, 3) : 0.04;
  if (edgeLow.length <= 20) warnings.push('Table edge thickness could not be seen in the scan — please measure it with a tape.');
  return {
    dims: { length: cm(Math.max(len, wid)), width: cm(Math.min(len, wid)), height: cm(top), thickness: cm(Math.min(thick, 0.15)), drop: 25 },
    confidence: { length: 'high', width: 'high', height: 'high', thickness: edgeLow.length > 20 ? 'medium' : 'low', drop: 'choice' },
    extra: { shape, topFill: fill },
  };
}

// ------------------------------------------------------------------ chair
function chairFeatures(ctx, warnings) {
  const { H, cnt, nu, nv, L, D, overallH } = ctx;
  const cm = (m) => Math.round(m * 1000) / 10;
  const hs = [];
  for (let c = 0; c < nu * nv; c++) if (cnt[c] >= 2) hs.push(H[c]);
  const seat = heightMode(hs, 0.25, Math.min(0.75, overallH - 0.1)).value;
  const { local } = ctx;
  const seatU = [], seatV = [], backU = [], backV = [];
  for (let k = 0; k < local.length / 3; k++) {
    const u = local[3 * k], h = local[3 * k + 1], v = local[3 * k + 2];
    if (Math.abs(h - seat) < 0.02) { seatU.push(u); seatV.push(v); }
    if (h > seat + 0.15) { backU.push(u); backV.push(v); }
  }
  const hasBack = backU.length > 50;
  if (!hasBack) warnings.push('No backrest detected (stool/bench?).');
  const w = (r) => r[1] - r[0];
  const sU = robustSpan(seatU), sV = robustSpan(seatV), bU = robustSpan(backU), bV = robustSpan(backV);
  // seat depth: front edge of the seat to the front face of the backrest
  const seatDepth = hasBack ? sV[1] - bV[1] : w(sV);
  void nu; void nv; void H; void cnt;
  return {
    dims: {
      seatWidth: cm(w(sU)), seatDepth: cm(seatDepth > 0.1 ? seatDepth : w(sV)), seatHeight: cm(seat),
      backHeight: cm(hasBack ? overallH - seat : 0), backWidth: cm(hasBack ? w(bU) : 0), backThickness: cm(hasBack ? w(bV) : 0),
    },
    confidence: { seatWidth: 'high', seatDepth: 'medium', seatHeight: 'high', backHeight: 'high', backWidth: 'high', backThickness: 'low' },
  };
}

// ------------------------------------------------------------------ sections (chaise / extensions)
/** Depth of the footprint at every 2 cm along the length, grouped into sections. */
function depthSections(ctx) {
  const { occ, nu, nv } = ctx;
  const prof = [];
  for (let i = 0; i < nu; i++) {
    let lo = -1, hi = -1;
    for (let j = 0; j < nv; j++) if (occ[j * nu + i]) { if (lo < 0) lo = j; hi = j; }
    prof.push(lo < 0 ? 0 : (hi - lo + 1) * CELL);
  }
  // group runs whose depth stays within ±4 cm; merge runs shorter than 20 cm into neighbours
  const runs = [];
  for (let i = 0; i < nu; i++) {
    const last = runs[runs.length - 1];
    if (last && Math.abs(prof[i] - last.depth) < 0.04) { last.to = i; last.vals.push(prof[i]); last.depth = median(last.vals); }
    else runs.push({ from: i, to: i, depth: prof[i], vals: [prof[i]] });
  }
  const merged = [];
  for (const r of runs) {
    if ((r.to - r.from + 1) * CELL < 0.2 && merged.length) { const m = merged[merged.length - 1]; m.to = r.to; }
    else merged.push({ ...r });
  }
  // a short leading run that got skipped (merged is empty at first) is fine
  return merged.map((r) => ({ fromCm: Math.round(r.from * CELL * 1000) / 10, lengthCm: Math.round((r.to - r.from + 1) * CELL * 1000) / 10, depthCm: Math.round(r.depth * 1000) / 10 }));
}

// ------------------------------------------------------------------ cross-sections
/**
 * Cut the furniture's points with a plane in the local frame and return the profile
 * as (a, b) pairs in cm. axis: 'h' = horizontal slice at height (returns u,v),
 * 'u' = vertical slice across the depth at position u (returns v,h).
 */
export function slice(local, axis, at, thickness = 0.01) {
  const out = [];
  for (let k = 0; k < local.length / 3; k++) {
    const u = local[3 * k], h = local[3 * k + 1], v = local[3 * k + 2];
    if (axis === 'h' && Math.abs(h - at) < thickness) out.push([u * 100, v * 100]);
    if (axis === 'u' && Math.abs(u - at) < thickness) out.push([v * 100, h * 100]);
  }
  return out;
}

/** Re-scale every length by a factor (from the customer's tape check). */
export function rescaleDims(dims, f) {
  return Object.fromEntries(Object.entries(dims).map(([k, v]) => [k, k === 'drop' ? v : Math.round(v * f * 10) / 10]));
}

/**
 * Scale for a re-run, from one size the customer measured with a tape.
 * Use as analyzeScan({ …, unitScale: scaleFromTape(result, 'width', 212) }).
 */
export function scaleFromTape(result, key, tapeCm) {
  const scanned = result.dims[key];
  if (!(scanned > 0) || !(tapeCm > 0)) throw new Error('Need a positive scanned size and tape value');
  return result.unit.scale * (tapeCm / scanned);
}
