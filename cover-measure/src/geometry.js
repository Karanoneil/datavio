// Pure measurement maths. No DOM, no three.js — so it can be unit-tested in Node.

/** Solve A x = b (n×n) with Gaussian elimination + partial pivoting. */
export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) throw new Error('Singular system (points are collinear?)');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/**
 * Homography H (3×3, h33 = 1) mapping 4 src points to 4 dst points.
 * src/dst: [[x,y] × 4]
 */
export function homography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLinear(A, b);
  return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}

export function applyH(H, [x, y]) {
  const w = H[2][0] * x + H[2][1] * y + H[2][2];
  return [(H[0][0] * x + H[0][1] * y + H[0][2]) / w, (H[1][0] * x + H[1][1] * y + H[1][2]) / w];
}

const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Put 4 tapped corners into a consistent convex order (clockwise from top-left
 * in screen space), so the user can tap them in any order.
 */
export function orderCorners(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / 4;
  const cy = pts.reduce((s, p) => s + p[1], 0) / 4;
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx),
  );
  // start at the corner with smallest x+y (top-left in screen coords)
  let start = 0;
  sorted.forEach((p, i) => { if (p[0] + p[1] < sorted[start][0] + sorted[start][1]) start = i; });
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}

/**
 * Build the image→plane (mm) homography from the reference card's corners.
 * The longer pair of edges in the image is matched to the card's longer side.
 */
export function referenceHomography(cornersPx, refW, refH) {
  const c = orderCorners(cornersPx);
  const edgeA = (dist2(c[0], c[1]) + dist2(c[2], c[3])) / 2; // "horizontal" edges
  const edgeB = (dist2(c[1], c[2]) + dist2(c[3], c[0])) / 2; // "vertical" edges
  const long = Math.max(refW, refH);
  const short = Math.min(refW, refH);
  const [w, h] = edgeA >= edgeB ? [long, short] : [short, long];
  return homography(c, [[0, 0], [w, 0], [w, h], [0, h]]);
}

/** Real-world distance (same units as refW/refH) between two image points on the reference plane. */
export function measureOnPlane(cornersPx, refW, refH, p1, p2) {
  const H = referenceHomography(cornersPx, refW, refH);
  return dist2(applyH(H, p1), applyH(H, p2));
}

/** Deterministic PRNG so the uncertainty estimate is stable between runs. */
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rand) {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/**
 * Monte-Carlo estimate of how much the result moves if each tapped point is off by
 * a few pixels. sigmaRef = precision of the reference-sheet corners (≈0.5 px after
 * edge snapping, ≈2 px by hand), sigmaPt = precision of the two measurement taps.
 * Returns { value, std, rel95 } where rel95 is the ± fraction covering ~95 % of
 * outcomes. This is how the app tells the user whether a photo meets the target.
 */
export function photoUncertainty(cornersPx, refW, refH, p1, p2, { sigmaRef = 0.5, sigmaPt = 3, n = 400 } = {}) {
  const value = measureOnPlane(cornersPx, refW, refH, p1, p2);
  const rand = mulberry32(12345);
  const j = (p, s) => [p[0] + gauss(rand) * s, p[1] + gauss(rand) * s];
  const samples = [];
  for (let i = 0; i < n; i++) {
    try {
      samples.push(measureOnPlane(cornersPx.map((c) => j(c, sigmaRef)), refW, refH, j(p1, sigmaPt), j(p2, sigmaPt)));
    } catch { /* degenerate jitter, skip */ }
  }
  const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
  const std = Math.sqrt(samples.reduce((s, v) => s + (v - mean) ** 2, 0) / samples.length);
  return { value, std, rel95: (1.96 * std) / value };
}

/** Reference objects (mm). Credit cards are deliberately absent: far too small for furniture. */
export const REFERENCES = {
  a4x2: { label: '2 × A4 sheets side by side (best)', w: 420, h: 297 },
  a4: { label: '1 × A4 sheet (210 × 297 mm)', w: 297, h: 210 },
  letterx2: { label: '2 × US Letter side by side (best)', w: 431.8, h: 279.4 },
  letter: { label: '1 × US Letter (8.5 × 11 in)', w: 279.4, h: 215.9 },
};

// ---------- sub-pixel edge snapping of the reference sheet ----------

/**
 * Bilinear sample of a grayscale image { width, height, data: Float32Array }.
 * Continuous coordinates: pixel i covers [i, i+1), so its centre is at i + 0.5
 * (same convention as canvas / tap coordinates).
 */
function sample(img, x, y) {
  const { width: W, height: H, data } = img;
  x -= 0.5; y -= 0.5;
  if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1) return NaN;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const i = y0 * W + x0;
  return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + W] * (1 - fx) + data[i + W + 1] * fx) * fy;
}

/** Total-least-squares line through points → { p: centroid, d: unit direction }. */
function fitLine(pts) {
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: [mx, my], d: [Math.cos(theta), Math.sin(theta)] };
}
const lineDist = (L, q) => Math.abs((q[0] - L.p[0]) * L.d[1] - (q[1] - L.p[1]) * L.d[0]);
function intersect(A, B) {
  const den = A.d[0] * B.d[1] - A.d[1] * B.d[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((B.p[0] - A.p[0]) * B.d[1] - (B.p[1] - A.p[1]) * B.d[0]) / den;
  return [A.p[0] + t * A.d[0], A.p[1] + t * A.d[1]];
}

/**
 * Refine 4 roughly-tapped sheet corners to sub-pixel accuracy: along each edge,
 * find the strongest brightness step across the edge at ~60 places, fit a straight
 * line through them, and intersect neighbouring lines. Uses hundreds of pixels per
 * edge, so it is far more precise than a fingertip.
 * Returns { corners, ok, moved } — ok=false means "couldn't find clean edges, keep taps".
 */
function refineOnce(img, tapped, Rscale) {
  const c = orderCorners(tapped);
  const lines = [];
  for (let e = 0; e < 4; e++) {
    const a = c[e], b = c[(e + 1) % 4];
    const len = dist2(a, b);
    if (len < 20) return { corners: c, ok: false, moved: 0 };
    const d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const nrm = [-d[1], d[0]];
    const R = Math.max(4, Math.min(40, len * Rscale)); // search half-width (px)
    const pts = [];
    const K = 60;
    for (let k = 0; k < K; k++) {
      const t = 0.12 + (0.76 * k) / (K - 1);
      const base = [a[0] + d[0] * len * t, a[1] + d[1] * len * t];
      const step = 0.5, prof = [];
      for (let s = -R; s <= R; s += step) prof.push(sample(img, base[0] + nrm[0] * s, base[1] + nrm[1] * s));
      if (prof.some(Number.isNaN)) continue;
      let best = -1, bi = -1;
      for (let i = 1; i < prof.length - 1; i++) {
        const g = Math.abs(prof[i + 1] - prof[i - 1]);
        if (g > best) { best = g; bi = i; }
      }
      if (bi < 2 || bi > prof.length - 3 || best < 0.06) continue; // weak/no edge
      // parabola through gradient magnitudes for sub-sample peak
      const g0 = Math.abs(prof[bi] - prof[bi - 2]), g1 = best, g2 = Math.abs(prof[bi + 2] - prof[bi]);
      const den = g0 - 2 * g1 + g2;
      const off = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (g0 - g2)) / den)) : 0;
      const s = -R + (bi + off) * step;
      pts.push([base[0] + nrm[0] * s, base[1] + nrm[1] * s]);
    }
    if (pts.length < 12) return { corners: c, ok: false, moved: 0 };
    let L = fitLine(pts);
    const inl = pts.filter((q) => lineDist(L, q) < 1.5);
    if (inl.length < 10) return { corners: c, ok: false, moved: 0 };
    L = fitLine(inl);
    lines.push(L);
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const q = intersect(lines[(i + 3) % 4], lines[i]);
    if (!q) return { corners: c, ok: false, moved: 0 };
    out.push(q);
  }
  const moved = Math.max(...out.map((q, i) => dist2(q, c[i])));
  const maxMove = Math.max(12, 0.08 * Math.min(...c.map((p, i) => dist2(p, c[(i + 1) % 4]))));
  if (moved > maxMove) return { corners: c, ok: false, moved };
  return { corners: out, ok: true, moved };
}

export function refineCorners(img, tapped) {
  const first = refineOnce(img, tapped, 0.06);
  if (!first.ok) return first;
  // second pass from the snapped corners with a tighter search window
  const second = refineOnce(img, first.corners, 0.02);
  if (!second.ok) return first;
  const c0 = orderCorners(tapped);
  return { corners: second.corners, ok: true, moved: Math.max(...second.corners.map((q, i) => dist2(q, c0[i]))) };
}

// ---------- repeated-measurement statistics (used by AR + photo modes) ----------

export function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Combine repeated readings of the same dimension.
 * spread = (max-min)/median. If readings agree within `tol` we call it confident.
 */
export function combineReadings(readings, tol = 0.02) {
  if (!readings.length) return null;
  const value = median(readings);
  const spread = readings.length > 1 ? (Math.max(...readings) - Math.min(...readings)) / value : null;
  return {
    value,
    n: readings.length,
    spread,
    confident: readings.length >= 3 && spread !== null && spread <= tol,
  };
}

// ---------- 3-D point helpers (AR mode, metres) ----------

export function arDistance(a, b, mode) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  if (mode === 'vertical') return Math.abs(dy);
  if (mode === 'horizontal') return Math.hypot(dx, dz);
  return Math.hypot(dx, dy, dz);
}

/** Average of the last N reticle positions, rejecting outliers > 2 cm from the median. */
export function stablePoint(samples) {
  if (!samples.length) return null;
  const med = { x: median(samples.map((s) => s.x)), y: median(samples.map((s) => s.y)), z: median(samples.map((s) => s.z)) };
  const keep = samples.filter((s) => Math.hypot(s.x - med.x, s.y - med.y, s.z - med.z) < 0.02);
  const use = keep.length ? keep : samples;
  const avg = (k) => use.reduce((t, s) => t + s[k], 0) / use.length;
  const jitter = Math.max(...use.map((s) => Math.hypot(s.x - med.x, s.y - med.y, s.z - med.z)));
  return { x: avg('x'), y: avg('y'), z: avg('z'), jitter };
}

// ---------- units ----------
export const CM_PER_IN = 2.54;
export function fmt(cm, unit, digits = 1) {
  if (cm == null || Number.isNaN(cm)) return '—';
  return unit === 'in' ? `${(cm / CM_PER_IN).toFixed(digits)}″` : `${cm.toFixed(digits)} cm`;
}
