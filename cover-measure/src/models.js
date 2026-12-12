// Parametric 3-D models built from measured dimensions (cm in, metres out).
// Each builder returns { group, annotations } — annotations are dimension lines
// the viewer draws with live labels.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

const M = (cm) => cm / 100;

/**
 * Box-projected UVs in world metres, so fabric patterns keep their real size on
 * every part (a 10 cm stripe is 10 cm on the arm and on the back).
 */
function worldUV(geo, tile) {
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
    let u, v;
    if (ax >= ay && ax >= az) { u = pos.getZ(i); v = pos.getY(i); }
    else if (ay >= az) { u = pos.getX(i); v = pos.getZ(i); }
    else { u = pos.getX(i); v = pos.getY(i); }
    uv[2 * i] = u / tile; uv[2 * i + 1] = v / tile;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

class Builder {
  constructor(mats, tile) { this.group = new THREE.Group(); this.mats = mats; this.tile = tile; this.annotations = []; }
  /** add a box by min/max corners (metres) */
  box(mat, [x0, y0, z0], [x1, y1, z1], radius = 0) {
    const w = x1 - x0, h = y1 - y0, d = z1 - z0;
    if (w <= 0.001 || h <= 0.001 || d <= 0.001) return null;
    const r = Math.min(radius, w / 2.01, h / 2.01, d / 2.01);
    const g = r > 0.002 ? new RoundedBoxGeometry(w, h, d, 3, r) : new THREE.BoxGeometry(w, h, d);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return this.add(g, mat);
  }
  add(geo, mat) {
    worldUV(geo, this.tile);
    const m = new THREE.Mesh(geo, this.mats[mat]);
    m.castShadow = true; m.receiveShadow = true; m.userData.part = mat;
    this.group.add(m);
    return m;
  }
  dim(key, a, b, offset) { this.annotations.push({ key, a: new THREE.Vector3(...a), b: new THREE.Vector3(...b), offset: new THREE.Vector3(...offset) }); }
}

/** Open-ended frustum ("skirt"/drape) around a rectangle, ellipse or circle. */
function skirtGeometry(shape, L, W, yTop, yBot, flare, wave = 0) {
  const segs = shape === 'rectangle' ? 4 : 96;
  const g = new THREE.CylinderGeometry(1, 1, yTop - yBot, segs, 8, true, shape === 'rectangle' ? Math.PI / 4 : 0);
  const pos = g.attributes.position;
  const k = shape === 'rectangle' ? Math.SQRT2 / 2 : 0.5;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const t = 0.5 - y / (yTop - yBot); // 0 at top, 1 at bottom
    const ang = Math.atan2(z, x);
    const f = 1 + t * (flare + wave * Math.sin(ang * 14) * t);
    pos.setXYZ(i, x * k * L * f, y + (yTop + yBot) / 2, z * k * W * f);
  }
  if (shape === 'rectangle') {
    // flat faces: un-share corner vertices so each side gets its own normal (fabric
    // pattern then maps straight on every side instead of smearing at the corners)
    const flat = g.toNonIndexed();
    flat.computeVertexNormals();
    return flat;
  }
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------ sofa
function sofa(d, o, mats, covered, tile) {
  const b = new Builder(mats, tile);
  const W = M(d.width), D = M(d.depth), H = M(d.height), SH = M(d.seatHeight);
  const AH = M(Math.max(d.armHeight, d.seatHeight)), AW = M(d.armWidth), SD = M(Math.min(d.seatDepth, d.depth - 8));
  const arms = o.arms ?? 'both';
  const hasL = AW > 0.01 && (arms === 'both' || arms === 'left only');
  const hasR = AW > 0.01 && (arms === 'both' || arms === 'right only');
  const side = o.layout === 'chaise left' ? -1 : o.layout === 'chaise right' ? 1 : 0; // chaise side
  const CW = side ? M(Math.min(d.chaiseWidth ?? 90, d.width - 30)) : 0;
  const Dt = side ? Math.max(D + 0.2, M(d.chaiseDepth ?? 160)) : D; // total footprint depth
  const leg = covered ? 0.02 : 0.1;
  const zb = -Dt / 2, zf = zb + D, zc = zb + Dt;
  const backT = D - SD;
  const cushT = Math.min(0.14, (SH - leg) * 0.45);
  const up = covered ? 'fabric' : 'upholstery';
  const R = 0.035;
  const xL = -W / 2 + (hasL ? AW : 0), xR = W / 2 - (hasR ? AW : 0);
  // chaise seat range (inside its arm, if any) and the regular seat range
  const cx0 = side > 0 ? W / 2 - CW : xL, cx1 = side > 0 ? xR : -W / 2 + CW;
  const mx0 = side > 0 ? xL : side < 0 ? -W / 2 + CW : xL, mx1 = side > 0 ? W / 2 - CW : xR;

  // base / seat deck
  b.box(up, [xL, leg, zb + backT * 0.5], [xR, SH - cushT, zf], 0.015);
  if (side) b.box(up, [cx0, leg, zf - 0.05], [cx1, SH - cushT, zc], 0.015);
  // seat cushions: n on the regular part, one long chaise cushion
  const n = o.cushions, cw = (mx1 - mx0) / n;
  for (let i = 0; i < n; i++) {
    const x0 = mx0 + i * cw;
    b.box(up, [x0 + 0.004, SH - cushT, zb + backT], [x0 + cw - 0.004, SH, zf + 0.01], 0.04);
  }
  if (side) b.box(up, [cx0 + 0.004, SH - cushT, zb + backT], [cx1 - 0.004, SH, zc + 0.01], 0.04);
  // back frame (full width, behind arms) + back cushions
  b.box(up, [-W / 2, leg, zb], [W / 2, H, zb + backT * 0.5], R);
  const bcT = backT * 0.5, nb = n + (side ? 1 : 0), bw = (xR - xL) / nb;
  for (let i = 0; i < nb; i++) {
    const x0 = xL + i * bw;
    b.box(up, [x0 + 0.004, SH, zb + backT * 0.5], [x0 + bw - 0.004, H - 0.03, zb + backT * 0.5 + bcT], 0.05);
  }
  // arms (an arm on the chaise side runs the full chaise length)
  if (hasL) b.box(up, [-W / 2, leg, zb + backT * 0.3], [-W / 2 + AW, AH, side < 0 ? zc : zf], R);
  if (hasR) b.box(up, [W / 2 - AW, leg, zb + backT * 0.3], [W / 2, AH, side > 0 ? zc : zf], R);
  if (covered) {
    // pleat-free skirt to the floor hiding the legs (+ one round the chaise)
    b.add(skirtGeometry('rectangle', W + 0.012, D + 0.012, leg + 0.12, 0.008, 0.0).translate(0, 0, (zb + zf) / 2), 'fabric');
    if (side) {
      const x0 = side > 0 ? W / 2 - CW : -W / 2, x1 = side > 0 ? W / 2 : -W / 2 + CW;
      b.add(skirtGeometry('rectangle', CW + 0.012, zc - zf + 0.05, leg + 0.12, 0.008, 0.0).translate((x0 + x1) / 2, 0, (zf - 0.05 + zc) / 2), 'fabric');
    }
  } else {
    const legsAt = [[-1, zb], [1, zb], [-1, zf], [1, zf]].map(([sx, z]) => [sx * (W / 2 - 0.05), z + (z === zb ? 0.05 : -0.05)]);
    if (side) legsAt.push([side * (W / 2 - 0.05), zc - 0.05], [side * (W / 2 - CW + 0.05), zc - 0.05]);
    for (const [x, z] of legsAt) {
      const g = new THREE.CylinderGeometry(0.018, 0.014, leg, 16);
      g.translate(x, leg / 2, z);
      b.add(g, 'wood');
    }
  }
  const o2 = 0.12, dx = side > 0 ? -1 : 1; // regular depth is drawn on the non-chaise side
  b.dim('width', [-W / 2, 0, zc + o2], [W / 2, 0, zc + o2], [0, 0, 0]);
  b.dim('depth', [dx * (W / 2 + o2), 0, zb], [dx * (W / 2 + o2), 0, zf], [0, 0, 0]);
  b.dim('height', [-dx * (W / 2 + o2), 0, zb], [-dx * (W / 2 + o2), H, zb], [0, 0, 0]);
  b.dim('seatHeight', [(mx0 + mx1) / 2, 0, zf + 0.03], [(mx0 + mx1) / 2, SH, zf + 0.03], [0, 0, 0]);
  if (hasL || hasR) { const ax = hasR ? 1 : -1; b.dim('armHeight', [ax * (W / 2 + 0.02), 0, zb + backT * 0.3], [ax * (W / 2 + 0.02), AH, zb + backT * 0.3], [0, 0, 0]); }
  if (side) {
    b.dim('chaiseDepth', [side * (W / 2 + o2), 0, zb], [side * (W / 2 + o2), 0, zc], [0, 0, 0]);
    const x0 = side > 0 ? W / 2 - CW : -W / 2;
    b.dim('chaiseWidth', [x0, SH + 0.02, zc + 0.03], [x0 + CW, SH + 0.02, zc + 0.03], [0, 0, 0]);
  }
  return b;
}

// ------------------------------------------------------------------ table
function table(d, o, mats, covered, tile) {
  const b = new Builder(mats, tile);
  const L = M(Math.max(d.length, d.width)), Wd = M(Math.min(d.length, d.width));
  const H = M(d.height), T = M(d.thickness), drop = M(Math.min(d.drop, d.height - 1));
  const shape = o.shape;
  const Wt = shape === 'round' ? L : Wd;

  // top
  let top;
  if (shape === 'rectangle') top = new RoundedBoxGeometry(L, T, Wt, 2, Math.min(0.006, T / 2.1));
  else { top = new THREE.CylinderGeometry(0.5, 0.5, T, 96); top.scale(L, 1, Wt); }
  top.translate(0, H - T / 2, 0);
  b.add(top, 'wood');
  // legs / pedestal
  if (shape === 'round') {
    const p = new THREE.CylinderGeometry(0.06, 0.08, H - T, 32); p.translate(0, (H - T) / 2, 0); b.add(p, 'wood');
    const base = new THREE.CylinderGeometry(Math.min(0.3, L * 0.3), Math.min(0.32, L * 0.32), 0.03, 48); base.translate(0, 0.015, 0); b.add(base, 'wood');
  } else {
    const inset = shape === 'oval' ? Math.min(L, Wt) * 0.2 : 0.07;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      b.box('wood', [sx * (L / 2 - inset) - 0.025, 0, sz * (Wt / 2 - inset) - 0.025], [sx * (L / 2 - inset) + 0.025, H - T, sz * (Wt / 2 - inset) + 0.025]);
    }
  }
  if (covered) {
    const e = 0.004;
    let clothTop;
    if (shape === 'rectangle') clothTop = new RoundedBoxGeometry(L + 2 * e, 0.004, Wt + 2 * e, 1, 0.0015);
    else { clothTop = new THREE.CylinderGeometry(0.5, 0.5, 0.004, 96); clothTop.scale(L + 2 * e, 1, Wt + 2 * e); }
    clothTop.translate(0, H + 0.002, 0);
    b.add(clothTop, 'fabric');
    const bottom = H - T - drop;
    const flare = Math.min(0.12, 0.02 + drop * 0.12) / Math.max(L, 0.5);
    const g = skirtGeometry(shape, L + 2 * e, Wt + 2 * e, H + 0.002, bottom, flare, shape === 'rectangle' ? 0 : 0.01 / Math.max(L, 0.5));
    b.add(g, 'fabric');
  }
  const o2 = 0.1;
  b.dim('length', [-L / 2, H + 0.02, Wt / 2 + o2], [L / 2, H + 0.02, Wt / 2 + o2], [0, 0, 0]);
  if (shape !== 'round') b.dim('width', [L / 2 + o2, H + 0.02, -Wt / 2], [L / 2 + o2, H + 0.02, Wt / 2], [0, 0, 0]);
  const hz = shape === 'rectangle' ? Wt / 2 : 0;
  b.dim('height', [-L / 2 - o2, 0, hz], [-L / 2 - o2, H, hz], [0, 0, 0]);
  if (covered && drop > 0.01) b.dim('drop', [L / 2 + 0.04, H, 0], [L / 2 + 0.04, H - T - drop, 0], [0, 0, 0]);
  return b;
}

// ------------------------------------------------------------------ chair
function chair(d, o, mats, covered, tile) {
  const b = new Builder(mats, tile);
  const SW = M(d.seatWidth), SD = M(d.seatDepth), SH = M(d.seatHeight);
  const BH = M(d.backHeight), BW = M(d.backWidth), BT = M(d.backThickness);
  const seatT = 0.05, legW = 0.035;
  const zb = -SD / 2;

  // legs (rear legs continue up as back posts)
  for (const sx of [-1, 1]) {
    b.box('wood', [sx * (SW / 2 - legW / 2) - legW / 2, 0, SD / 2 - legW], [sx * (SW / 2 - legW / 2) + legW / 2, SH - seatT, SD / 2]);
    b.box('wood', [sx * (BW / 2 - legW / 2) - legW / 2, 0, zb], [sx * (BW / 2 - legW / 2) + legW / 2, SH + BH, zb + Math.max(legW, BT)]);
  }
  b.box(covered ? 'fabric' : 'upholstery', [-SW / 2, SH - seatT, zb], [SW / 2, SH, SD / 2], 0.012);
  b.box(covered ? 'fabric' : 'upholstery', [-BW / 2 + legW, SH + BH * 0.35, zb], [BW / 2 - legW, SH + BH - 0.01, zb + BT], 0.01);

  if (covered) {
    const e = 0.008;
    // back slipcover enclosing posts + panel
    b.box('fabric', [-BW / 2 - e, SH, zb - e], [BW / 2 + e, SH + BH + e, zb + Math.max(legW, BT) + e], 0.02);
    // seat cap + skirt
    b.box('fabric', [-SW / 2 - e, SH - seatT - e, zb - e], [SW / 2 + e, SH + 0.006, SD / 2 + e], 0.012);
    if (o.skirt !== 'seat only') {
      const len = o.skirt === 'full skirt' ? SH - seatT - 0.01 : 0.15;
      const g = skirtGeometry('rectangle', SW + 2 * e + 0.004, SD + 2 * e + 0.004, SH - seatT, SH - seatT - len, 0.03);
      b.add(g, 'fabric');
    }
  }
  const o2 = 0.08;
  b.dim('seatWidth', [-SW / 2, SH, SD / 2 + o2], [SW / 2, SH, SD / 2 + o2], [0, 0, 0]);
  b.dim('seatDepth', [SW / 2 + o2, SH, zb], [SW / 2 + o2, SH, SD / 2], [0, 0, 0]);
  b.dim('seatHeight', [-SW / 2 - o2, 0, SD / 2], [-SW / 2 - o2, SH, SD / 2], [0, 0, 0]);
  b.dim('backHeight', [-BW / 2 - o2, SH, zb], [-BW / 2 - o2, SH + BH, zb], [0, 0, 0]);
  return b;
}

const BUILDERS = { sofa, table, chair };

export function buildModel(type, dims, opts, mats, covered, tileM = 0.25) {
  return BUILDERS[type](dims, opts, mats, covered, tileM);
}

// ------------------------------------------------------------------ fabrics

/** Procedural fabric swatch on a canvas — tileable, 512 px = one repeat. */
export function fabricCanvas(pattern, color, accent = '#ffffff') {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = color; g.fillRect(0, 0, 512, 512);
  const mix = (a) => { g.globalAlpha = a; };
  if (pattern === 'stripes') {
    g.fillStyle = accent; mix(0.55);
    for (let x = 0; x < 512; x += 128) g.fillRect(x, 0, 40, 512);
  } else if (pattern === 'check') {
    g.fillStyle = accent; mix(0.28);
    for (let x = 0; x < 512; x += 128) g.fillRect(x, 0, 64, 512);
    for (let y = 0; y < 512; y += 128) g.fillRect(0, y, 512, 64);
  } else if (pattern === 'herringbone') {
    g.strokeStyle = accent; g.lineWidth = 6; mix(0.3);
    for (let x = -512; x < 1024; x += 32) for (let y = 0; y < 512; y += 64) {
      const dir = (Math.floor(y / 64) % 2) ? 1 : -1;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + 32 * dir, y + 64); g.stroke();
    }
  } else if (pattern === 'floral') {
    g.fillStyle = accent; mix(0.4);
    for (const [cx, cy] of [[128, 128], [384, 384], [384, 128], [128, 384]]) {
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        g.beginPath(); g.ellipse(cx + Math.cos(a) * 26, cy + Math.sin(a) * 26, 22, 11, a, 0, Math.PI * 2); g.fill();
      }
    }
  }
  // woven texture noise (every pattern) so plain fabric doesn't look like plastic
  mix(0.07);
  for (let y = 0; y < 512; y += 2) { g.fillStyle = y % 4 ? '#000' : '#fff'; g.fillRect(0, y, 512, 1); }
  for (let x = 0; x < 512; x += 2) { g.fillStyle = x % 4 ? '#fff' : '#000'; g.fillRect(x, 0, 1, 512); }
  mix(1);
  return c;
}

export function makeMaterials() {
  const fabric = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.92, sheen: 0.6, sheenRoughness: 0.8, sheenColor: new THREE.Color(0xffffff), side: THREE.DoubleSide });
  const upholstery = new THREE.MeshStandardMaterial({ color: 0x9c9488, roughness: 0.95 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 0.6 });
  return { fabric, upholstery, wood };
}

export function setFabric(mat, source, color) {
  if (mat.map) mat.map.dispose();
  const tex = source instanceof HTMLCanvasElement ? new THREE.CanvasTexture(source) : new THREE.Texture(source);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  mat.map = tex;
  mat.color.set(color ?? 0xffffff);
  mat.needsUpdate = true;
}
