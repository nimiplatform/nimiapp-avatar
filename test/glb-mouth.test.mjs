import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { loadWork } from '../src/work.ts';

// Two independently animated meshes. Their layer names carry no binding
// information. One is static between keyframes and both have non-zero rest.
function work({
  names = ['move', 'jawOpen'],
  second = 'jawOpen',
  opening = [0, 0.4, 0],
  length = 3,
  normal = false,
  idle,
} = {}) {
  const accessors = [];
  const bufferViews = [];
  const values = [];
  function attribute(type, data, limits = {}) {
    const bufferView =
      bufferViews.push({ buffer: 0, byteOffset: values.length * 4, byteLength: data.length * 4 }) - 1;
    values.push(...data);
    return (
      accessors.push({
        bufferView,
        componentType: 5126,
        type,
        count: data.length / (type === 'VEC3' ? 3 : 1),
        ...limits,
      }) - 1
    );
  }
  const base = attribute('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0], { min: [0, 0, 0], max: [1, 1, 0] });
  const shift = attribute('VEC3', [0.5, 0, 0, 0.5, 0, 0, 0.5, 0, 0], {
    min: [0.5, 0, 0],
    max: [0.5, 0, 0],
  });
  const lip = attribute('VEC3', [...opening, 0, 0, 0, 0, 0, 0].slice(0, length * 3), {
    min: [0, 0, 0],
    max: [0, 0.4, 0],
  });
  const times = attribute('SCALAR', [0, 0.5, 1, 1.5], { min: [0], max: [1.5] });
  const tracks = [
    attribute('SCALAR', [0, 0.2, 0.6, 0.7, 0.6, 0.7, 0, 0.2]),
    attribute('SCALAR', [0, 0.4, 0.2, 0.45, 0.8, 0.45, 0, 0.4]),
  ];
  const nodes = [
    { mesh: 0, name: 'panel' },
    { mesh: 1, name: 'jawOpen' },
  ];
  const loops = [];
  if (idle) {
    const {
      name = 'Idle',
      keys = [0, 0.2, -0.6, 0.2, 0.2, 0.2, 0, 0.2],
      interpolation = 'LINEAR',
    } = idle;
    loops.push({
      name,
      samplers: [{ input: times, output: attribute('SCALAR', keys), interpolation }],
      channels: [{ sampler: 0, target: { node: 0, path: 'weights' } }],
    });
    if (idle.duplicate) loops.push(loops[0]);
  }
  const json = JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ byteLength: values.length * 4 }],
    bufferViews,
    accessors,
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes,
    meshes: nodes.map((_, i) => ({
      weights: [0, i === 0 ? 0.2 : 0.4],
      extras: { targetNames: i === 0 ? names : ['move', second] },
      primitives: [
        {
          attributes: { POSITION: base },
          targets: [{ POSITION: shift }, { [normal ? 'NORMAL' : 'POSITION']: lip }],
        },
      ],
    })),
    animations: [
      ...loops,
      {
        name: 'Listening',
        samplers: tracks.map((output) => ({ input: times, output })),
        channels: nodes.map((_, i) => ({ sampler: i, target: { node: i, path: 'weights' } })),
      },
    ],
  });
  const text = Buffer.from(json + ' '.repeat((4 - (json.length % 4)) % 4));
  const data = Buffer.from(Float32Array.from(values).buffer);
  const size = 28 + text.length + data.length;
  const words = (...items) => Buffer.from(Uint32Array.from(items).buffer);
  const bytes = Buffer.concat([
    words(0x46546c67, 2, size, text.length, 0x4e4f534a),
    text,
    words(data.length, 0x004e4942),
    data,
  ]);
  return { body: Uint8Array.from(bytes).buffer, format: 'glb' };
}

const near = (value, expected) =>
  assert.ok(Math.abs(value - expected) < 1e-6, value + ' expected ' + expected);
const vertex = (actor, index) => actor.root.children[index].getVertexPosition(0, new Vector3());

test('a partial Idle loops, yields to listening and restarts from rest without claiming the mouth', async (t) => {
  const actor = await loadWork(work({ idle: {} }));
  t.after(() => actor.dispose());
  const events = [];
  actor.onMotionChange = (value) => events.push(value);
  const check = (x1, x2, jaw1 = 0.2, jaw2 = 0.4) => {
    const a = vertex(actor, 0);
    const b = vertex(actor, 1);
    near(a.x, x1);
    near(b.x, x2);
    near(a.y, 0.4 * jaw1);
    near(b.y, 0.4 * jaw2);
  };
  actor.update(0.5);
  check(-0.3, 0);
  actor.update(0.5, 0.6);
  check(0.1, 0, 0.6, 0.6);
  actor.update(0.5);
  check(0, 0);
  actor.update(0.5, 1);
  check(-0.3, 0, 1, 1);
  assert.equal(actor.playing, false);
  actor.play();
  actor.update(0, 0.7);
  check(-0.3, 0, 0.7, 0.7);
  actor.update(0.05, 0);
  check(-0.135, 0.005, 0, 0);
  actor.update(0.45);
  check(0.3, 0.1, 0.7, 0.45);
  actor.update(1.01, 0.25);
  check(0, 0, 0.25, 0.25);
  assert.equal(actor.playing, false);
  actor.update(0.2);
  check(-0.12, 0);
  actor.play();
  actor.update(0.03, 0.9);
  actor.stop();
  check(0, 0);
  assert.equal(actor.mixer.stats.actions.inUse, 0);
  actor.update(0.5);
  check(-0.3, 0);
  actor.play({ fromRest: true });
  actor.update(0.05);
  check(0.03, 0.01, 0.25, 0.405);
  actor.stop();
  check(0, 0);
  assert.deepEqual(events, [true, false, true, false, true, false]);
});

test('an unrelated, ambiguous or non-neutral clip leaves a valid Listening alone', async (t) => {
  for (const idle of [
    { name: 'Idle.001' },
    { duplicate: true },
    { interpolation: 'STEP' },
    { keys: [0.1, 0.2, -0.6, 0.2, 0.2, 0.2, 0, 0.2] },
    { keys: [0, 0.2, -0.6, 0.2, 0.2, 0.2, 0.1, 0.2] },
    { keys: [0, 0.2, -0.6, 1, 0.2, 0.2, 0, 0.2] },
  ]) {
    const actor = await loadWork(work({ idle }));
    t.after(() => actor.dispose());
    actor.update(0.5);
    near(vertex(actor, 0).x, 0);
    near(vertex(actor, 0).y, 0.4 * 0.2);
    actor.play();
    actor.update(0.5);
    near(vertex(actor, 0).x, 0.3);
  }
});

test('a repeated mouth target cannot sneak a jaw motion into Idle', async (t) => {
  const actor = await loadWork(work({ idle: {}, names: ['jawOpen', 'jawOpen'] }));
  t.after(() => actor.dispose());
  actor.update(0.5);
  near(vertex(actor, 0).x, 0);
  actor.play();
  actor.update(0.5);
  near(vertex(actor, 0).x, 0.3);
});

test('a corrupt Idle sample cannot affect the rendered stage', async () => {
  const idle = { keys: [0, 0.2, Infinity, 0.2, 0.2, 0.2, 0, 0.2] };
  await assert.rejects(loadWork(work({ idle })), /无效/);
});

test('voice controls independent jaw shapes in motion, in a pause, and while idle without changing other keys', async (t) => {
  const actor = await loadWork(work());
  t.after(() => actor.dispose());
  const check = (x1, x2, jaw1, jaw2 = jaw1) => {
    const a = vertex(actor, 0),
      b = vertex(actor, 1);
    near(a.x, x1);
    near(b.x, x2);
    near(a.y, 0.4 * jaw1);
    near(b.y, 0.4 * jaw2);
  };
  actor.update(0, 0.05);
  check(0, 0, 0.05);
  actor.update(0, 0.85);
  check(0, 0, 0.85);
  assert.equal(actor.mouthNotice, undefined);
  assert.equal(actor.canSmile, false);
  actor.update(0);
  check(0, 0, 0.2, 0.4);
  actor.play();
  actor.update(0.5);
  check(0.3, 0.1, 0.7, 0.45);
  for (let i = 0; i < 50; i++) actor.update(0.005, 0.95);
  check(0.3, 0.25, 0.95);
  actor.update(0, 0);
  check(0.3, 0.25, 0);
  actor.update(0);
  check(0.3, 0.25, 0.7, 0.45);
  actor.update(0, 1);
  actor.play();
  actor.update(0.75);
  check(0.3, 0.25, 0.7, 0.45);
  actor.update(0.9, 0.9);
  assert.equal(actor.playing, false);
  check(0, 0, 0.9);
  actor.update(0);
  check(0, 0, 0.2, 0.4);
  actor.play();
  actor.update(0.75, 0.8);
  actor.stop();
  check(0, 0, 0.2, 0.4);
});

test('speech releases the lip line early but hands both shapes back together', async (t) => {
  const actor = await loadWork(work({ second: 'mouthClose' }));
  t.after(() => actor.dispose());
  assert.equal(actor.mouthNotice, undefined);
  assert.equal(actor.canSmile, false);
  actor.play();
  actor.update(0.75);
  for (const [sample, jaw, line] of [
    [0, 0, 1],
    [0.05, 0, 0.5],
    [0.07, 0, 0.216],
    [0.08, 0.04, 0.104],
    [0.09, 0.09, 0.028],
    [0.1, 0.1, 0],
    [0.15, 0.15, 0],
    [0.5, 0.5, 0],
    [1, 1, 0],
    [0, 0, 1],
  ]) {
    actor.update(0, sample);
    near(vertex(actor, 0).y, 0.4 * jaw);
    near(vertex(actor, 1).y, 0.4 * line);
  }
  actor.update(0);
  near(vertex(actor, 0).y, 0.4 * 0.7);
  near(vertex(actor, 1).y, 0.4 * 0.45);
});

test('an ambiguous or inert jaw does not partially drive the face', async (t) => {
  for (const options of [
    { names: ['jawOpen', 'jawOpen'] },
    { opening: [0, 0, 0] },
    { opening: [0, 0, 0.4] },
    { normal: true },
    { names: ['move', 'mouthClose'], second: 'mouthClose' },
    { names: ['move', 'jaw'], second: 'mouth' },
  ]) {
    const actor = await loadWork(work(options));
    t.after(() => actor.dispose());
    assert.match(actor.mouthNotice, /嘴型/);
    actor.play();
    actor.update(0.75);
    const original = vertex(actor, 1);
    actor.update(0, 1);
    assert.ok(original.equals(vertex(actor, 1)));
  }
});

test('non-finite or incomplete mouth displacements cannot be admitted as live controls', async () => {
  for (const options of [{ opening: [0, NaN, 0] }, { length: 2 }]) {
    await assert.rejects(loadWork(work(options)), /嘴型|几何/);
  }
});

test('camera framing includes authored arm motion without resizing the character during a clip', async (t) => {
  const actor = await loadWork(work());
  t.after(() => actor.dispose());
  const framing = actor.bounds.clone();
  actor.play();
  actor.update(0.75);
  const extended = actor.root.children[0].getVertexPosition(1, new Vector3());
  assert.ok(extended.x > 1.2);
  assert.ok(framing.containsPoint(extended));
  assert.ok(actor.bounds.equals(framing));
});
