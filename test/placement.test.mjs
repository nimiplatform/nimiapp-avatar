import test from 'node:test';
import assert from 'node:assert/strict';
import { adjacentScale, companionBounds } from '../src-electron/placement.ts';

test('zoom returns to the original size after reaching either native limit', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  let scale = 1;
  for (const [action, repeats, expected] of [
    ['smaller', 4, 0.8],
    ['larger', 1, 0.85],
    ['larger', 1, 1],
    ['larger', 7, 1.5],
    ['smaller', 1, 1.45],
    ['smaller', 3, 1],
  ]) {
    for (let step = 0; step < repeats; step++) scale = adjacentScale(scale, action);
    assert.equal(scale, expected);
  }
  const smaller = companionBounds(area, area, adjacentScale(scale, 'smaller'));
  assert.equal(smaller.width, 349);
  assert.equal(smaller.height, 578);
});
