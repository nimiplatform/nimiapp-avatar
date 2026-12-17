import test from 'node:test';
import assert from 'node:assert/strict';
import { findCenterEdge } from '../src/center-layout.ts';
import { adjacentScale, companionBounds } from '../src-electron/placement.ts';

test('native scaling leaves a discoverable dock on either side at every resting height', () => {
  const desktop = { x: 0, y: 0, width: 1920, height: 1080 };
  for (const scale of [0.8, 0.85, 1, 1.15, 1.5]) {
    const { width, height } = companionBounds(desktop, desktop, scale);
    for (const side of ['left', 'right']) {
      const center = side === 'left' ? 39 : width - 39;
      for (let top = 56; top <= height - 102; top++) {
        const edge = findCenterEdge(width, height, (x, y) => Math.hypot(x - center, y - top - 23) < 23);
        assert.equal(edge, side);
      }
    }
  }
});

test('an open panel or a missing handle cannot move the controls to a different edge', () => {
  assert.equal(
    findCenterEdge(349, 578, () => true),
    undefined,
  );
  assert.equal(
    findCenterEdge(349, 578, () => false),
    undefined,
  );
});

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
