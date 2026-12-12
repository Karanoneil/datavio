import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TYPES, defaults, coverSpec, rangeWarnings, EASE_CM } from '../src/furniture.js';

test('every type has sensible defaults that pass its own checks', () => {
  for (const type of Object.keys(TYPES)) {
    const { dims, opts } = defaults(type);
    assert.deepEqual(rangeWarnings(type, dims), [], type);
    assert.deepEqual(TYPES[type].check(dims, opts), [], type);
    const spec = coverSpec(type, dims, opts);
    assert.ok(spec.fabricMetres > 0.5 && spec.fabricMetres < 30, `${type}: ${spec.fabricMetres} m`);
  }
});

test('rectangular tablecloth = top + 2 × (drop + edge) + ease', () => {
  const s = coverSpec('table', { length: 180, width: 90, height: 76, thickness: 4, drop: 25 }, { shape: 'rectangle' });
  assert.equal(s.finished['Cloth length'], 180 + 2 * 29 + EASE_CM);
  assert.equal(s.finished['Cloth width'], 90 + 2 * 29 + EASE_CM);
});

test('round tablecloth diameter', () => {
  const s = coverSpec('table', { length: 120, width: 120, height: 75, thickness: 3, drop: 20 }, { shape: 'round' });
  assert.equal(s.finished['Cloth diameter'], 120 + 2 * 23 + EASE_CM);
});

test('sofa checks catch impossible input', () => {
  const { dims, opts } = defaults('sofa');
  const w = TYPES.sofa.check({ ...dims, seatHeight: 90 }, opts);
  assert.ok(w.some((m) => m.includes('Seat height')));
});
