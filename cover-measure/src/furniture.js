// Furniture types, the dimensions a cover maker needs, how to measure each, and
// sanity checks. All values in centimetres.
//
// `ar`: how the AR tape measures it — 'horizontal' (ignores height difference)
//        or 'vertical' (height difference only: tap the floor, then the top).
// `photo`: where to place the reference sheet for photo mode.

export const TYPES = {
  sofa: {
    label: 'Sofa',
    icon: '🛋️',
    dims: [
      { key: 'width', label: 'Overall width', ar: 'horizontal', def: 200, min: 60, max: 450,
        how: 'Outside of left arm to outside of right arm, at the widest point.',
        photo: 'Front photo. Tape the sheet(s) flat on the front of the seat base.' },
      { key: 'depth', label: 'Overall depth', ar: 'horizontal', def: 90, min: 50, max: 200,
        how: 'Front of the arm to the back of the sofa. On a chaise/sectional: the regular part, not the chaise.',
        photo: 'Side photo. Tape the sheet(s) flat on the outside of an arm.' },
      { key: 'height', label: 'Back height', ar: 'vertical', def: 85, min: 40, max: 140,
        how: 'Floor to the top of the backrest.',
        photo: 'Side photo, sheet on the outside of the arm.' },
      { key: 'seatHeight', label: 'Seat height', ar: 'vertical', def: 45, min: 20, max: 70,
        how: 'Floor to the top of the seat cushion (front edge).',
        photo: 'Front photo, sheet on the seat base.' },
      { key: 'armHeight', label: 'Arm height', ar: 'vertical', def: 62, min: 20, max: 110,
        how: 'Floor to the top of the arm. Set equal to seat height if armless.',
        photo: 'Front photo, sheet on the seat base.' },
      { key: 'armWidth', label: 'Arm width', ar: 'horizontal', def: 18, min: 0, max: 50,
        how: 'Width of one arm from outside to inside (0 if armless).',
        photo: 'Front photo, sheet on the seat base.' },
      { key: 'seatDepth', label: 'Seat depth', ar: 'horizontal', def: 58, min: 30, max: 150,
        how: 'Front edge of the seat to where it meets the backrest.',
        photo: 'Side photo, sheet on the outside of the arm.' },
      { key: 'chaiseWidth', label: 'Chaise width', ar: 'horizontal', def: 90, min: 50, max: 200, when: (o) => !!o.layout && o.layout !== 'standard',
        how: 'Side to side across the chaise (the long seat), outside edge to where it meets the main seat.',
        photo: 'Front photo, sheet on the chaise front.' },
      { key: 'chaiseDepth', label: 'Chaise length', ar: 'horizontal', def: 160, min: 100, max: 240, when: (o) => !!o.layout && o.layout !== 'standard',
        how: 'Back of the sofa to the front end of the chaise.',
        photo: 'Side photo, sheet on the outside of the chaise.' },
    ],
    options: [
      { key: 'layout', label: 'Shape', type: 'select', values: ['standard', 'chaise right', 'chaise left'], def: 'standard' },
      { key: 'arms', label: 'Arms', type: 'select', values: ['both', 'left only', 'right only', 'none'], def: 'both' },
      { key: 'cushions', label: 'Seat cushions', type: 'select', values: [1, 2, 3, 4], def: 3 },
    ],
    check(d, o = {}) {
      const w = [];
      if (o.layout && o.layout !== 'standard') {
        if (d.chaiseDepth < d.depth + 20) w.push('Chaise length should be clearly longer than the sofa depth.');
        if (d.chaiseWidth > d.width - 40) w.push('Chaise width is almost the whole sofa width — please re-check.');
      }
      if (d.seatHeight >= d.height) w.push('Seat height should be lower than back height.');
      if (d.armHeight > d.height + 5) w.push('Arm height is above the backrest — please re-check.');
      if (d.armHeight < d.seatHeight - 2) w.push('Arm height is below seat height — set them equal if armless.');
      if (d.seatDepth >= d.depth) w.push('Seat depth must be less than overall depth.');
      if (2 * d.armWidth >= d.width - 30) w.push('Arms are too wide for this sofa width.');
      return w;
    },
  },

  table: {
    label: 'Dining table',
    icon: '🍽️',
    dims: [
      { key: 'length', label: 'Top length', ar: 'horizontal', def: 180, min: 50, max: 400,
        how: 'Longest edge of the table top (diameter for a round table).',
        photo: 'Top-down or angled photo with the sheet(s) lying flat on the table top.' },
      { key: 'width', label: 'Top width', ar: 'horizontal', def: 90, min: 40, max: 200,
        how: 'Shorter edge of the top (same as length for round/square).',
        photo: 'Same photo, sheet flat on the top.' },
      { key: 'height', label: 'Table height', ar: 'vertical', def: 76, min: 40, max: 110,
        how: 'Floor to the top surface.',
        photo: 'Side photo with the sheet taped to a table leg/apron, facing the camera.' },
      { key: 'thickness', label: 'Top thickness', ar: 'vertical', def: 4, min: 1, max: 15,
        how: 'Thickness of the top edge (include the apron if the cover goes over it).',
        photo: 'Close side photo, sheet taped on the apron.' },
      { key: 'drop', label: 'Cloth drop (your choice)', ar: null, def: 25, min: 0, max: 100,
        how: 'How far the cover should hang below the edge. 20–30 cm is typical; full-length = table height.',
        photo: null },
    ],
    options: [
      { key: 'shape', label: 'Top shape', type: 'select', values: ['rectangle', 'oval', 'round'], def: 'rectangle' },
    ],
    check(d, o) {
      const w = [];
      if (d.width > d.length) w.push('Width is larger than length — they will be swapped in the model.');
      if (d.drop > d.height) w.push('Drop is longer than the table height (cloth would touch the floor).');
      if (o.shape === 'round' && Math.abs(d.length - d.width) > 2) w.push('Round table: length and width should be equal (diameter).');
      return w;
    },
  },

  chair: {
    label: 'Dining chair',
    icon: '🪑',
    dims: [
      { key: 'seatWidth', label: 'Seat width', ar: 'horizontal', def: 45, min: 25, max: 80,
        how: 'Left to right across the front of the seat.',
        photo: 'Front photo, sheet flat on the seat.' },
      { key: 'seatDepth', label: 'Seat depth', ar: 'horizontal', def: 45, min: 25, max: 80,
        how: 'Front edge of the seat to the backrest.',
        photo: 'Same seat photo.' },
      { key: 'seatHeight', label: 'Seat height', ar: 'vertical', def: 47, min: 25, max: 80,
        how: 'Floor to the top of the seat.',
        photo: 'Front photo, sheet taped to the backrest front.' },
      { key: 'backHeight', label: 'Backrest height', ar: 'vertical', def: 50, min: 10, max: 90,
        how: 'From the seat to the top of the backrest.',
        photo: 'Front photo, sheet taped to the backrest front.' },
      { key: 'backWidth', label: 'Backrest width', ar: 'horizontal', def: 42, min: 20, max: 80,
        how: 'Widest point of the backrest.',
        photo: 'Front photo, sheet taped to the backrest front.' },
      { key: 'backThickness', label: 'Backrest thickness', ar: 'horizontal', def: 4, min: 1, max: 20,
        how: 'Front to back of the backrest (for the cover\'s side gusset).',
        photo: null },
    ],
    options: [
      { key: 'skirt', label: 'Cover style', type: 'select', values: ['full skirt', 'short skirt', 'seat only'], def: 'full skirt' },
    ],
    check(d) {
      const w = [];
      if (d.backWidth > d.seatWidth + 15) w.push('Backrest is much wider than the seat — please re-check.');
      return w;
    },
  },
};

export function defaults(type) {
  const t = TYPES[type];
  const dims = Object.fromEntries(t.dims.map((d) => [d.key, d.def]));
  const opts = Object.fromEntries(t.options.map((o) => [o.key, o.def]));
  return { dims, opts };
}

/** The dimensions that apply to these options (e.g. chaise sizes only for chaise sofas). */
export function activeDims(type, opts = {}) {
  return TYPES[type].dims.filter((d) => !d.when || d.when(opts));
}

/** Number of arms for the sofa `arms` option. */
export function armCount(o = {}) {
  return { both: 2, 'left only': 1, 'right only': 1, none: 0 }[o.arms ?? 'both'] ?? 2;
}

export function rangeWarnings(type, dims, opts = {}) {
  const w = [];
  for (const d of activeDims(type, opts)) {
    const v = dims[d.key];
    if (v == null || Number.isNaN(v)) w.push(`${d.label} is missing.`);
    else if (v < d.min || v > d.max) w.push(`${d.label} (${v} cm) is outside the usual ${d.min}–${d.max} cm.`);
  }
  return w;
}

/**
 * What the workshop needs: the finished cover size (measured + ease) and a rough
 * fabric estimate. EASE is added so the cover slides on; adjust to your pattern.
 * Fabric estimate = covered surface area × 1.25 (seams, pattern matching, waste)
 * on a 140 cm-wide roll. It's an estimate for quoting, not a cutting plan.
 */
export const EASE_CM = 2;
const ROLL_CM = 140;

export function coverSpec(type, d, o) {
  const e = EASE_CM;
  let finished = {}, areaCm2 = 0;
  if (type === 'sofa') {
    const arm = d.armWidth, nArms = armCount(o);
    const chaise = o.layout && o.layout !== 'standard';
    finished = {
      'Outer width': d.width + e, 'Outer depth': d.depth + e, 'Back height': d.height + e / 2,
      'Seat height': d.seatHeight, 'Arm height': d.armHeight + e / 2,
      'Seat deck width': d.width - nArms * arm + e, 'Seat depth': d.seatDepth + e,
    };
    if (chaise) Object.assign(finished, { [`Chaise (${o.layout.split(' ')[1]}) width`]: d.chaiseWidth + e, 'Chaise length': d.chaiseDepth + e });
    const backT = d.depth - d.seatDepth;
    areaCm2 =
      d.width * d.height * 2 + // front-of-back + outside back
      d.width * d.seatDepth + // seat deck
      d.width * d.seatHeight + // front skirt
      nArms * (d.depth * d.armHeight * 2 + arm * d.depth) + // arms: inside/outside + top
      (chaise ? d.chaiseWidth * (d.chaiseDepth - d.depth) * 1.4 + (d.chaiseWidth + 2 * (d.chaiseDepth - d.depth)) * d.seatHeight : 0) + // chaise top, cushion, front + sides
      2 * backT * (d.height - d.armHeight) + // back sides above the arms
      (d.width - nArms * arm) * d.seatDepth * 0.4; // cushion boxing
  } else if (type === 'table') {
    const L = Math.max(d.length, d.width), W = Math.min(d.length, d.width);
    const drop = d.drop + d.thickness;
    if (o.shape === 'round') {
      const D = L + 2 * drop;
      finished = { 'Cloth diameter': D + e, 'Table diameter': L, Drop: d.drop };
      areaCm2 = Math.PI * (D / 2) ** 2;
    } else {
      finished = { 'Cloth length': L + 2 * drop + e, 'Cloth width': W + 2 * drop + e, Drop: d.drop };
      areaCm2 = (L + 2 * drop) * (W + 2 * drop);
    }
  } else if (type === 'chair') {
    const skirt = o.skirt === 'full skirt' ? d.seatHeight : o.skirt === 'short skirt' ? 15 : 3;
    finished = {
      'Seat (W × D)': `${(d.seatWidth + e).toFixed(1)} × ${(d.seatDepth + e).toFixed(1)}`,
      'Back (W × H)': `${(d.backWidth + e).toFixed(1)} × ${(d.backHeight + e).toFixed(1)}`,
      'Back gusset': d.backThickness + e, 'Skirt drop': skirt,
    };
    areaCm2 = d.seatWidth * d.seatDepth + 2 * d.backWidth * d.backHeight +
      2 * (d.seatWidth + d.seatDepth) * skirt + 2 * d.backHeight * d.backThickness;
  }
  const fabricM = (areaCm2 * 1.25) / ROLL_CM / 100;
  return { finished, fabricMetres: Math.ceil(fabricM * 10) / 10 };
}
