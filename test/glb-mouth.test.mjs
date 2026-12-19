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
  still = false,
  hidden = false,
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
  const dx = still ? 0 : 0.5;
  const shift = attribute('VEC3', [dx, 0, 0, dx, 0, 0, dx, 0, 0], {
    min: [dx, 0, 0],
    max: [dx, 0, 0],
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
    const layers = idle.other ? [idle, idle.other] : [idle];
    loops.push({
      name: idle.name ?? 'Idle',
      samplers: layers.map(({ grid, keys = [0, 0.2, -0.6, 0.2, 0.2, 0.2, 0, 0.2], interpolation }) => ({
        input: grid ? attribute('SCALAR', grid, { min: [0], max: [grid.at(-1)] }) : times,
        output: attribute('SCALAR', keys),
        interpolation,
      })),
      channels: layers.map((_, node) => ({ sampler: node, target: { node, path: 'weights' } })),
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
    materials: hidden
      ? [{ alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0] } }]
      : undefined,
    meshes: nodes.map((_, i) => ({
      weights: [0, i === 0 ? 0.2 : 0.4],
      extras: { targetNames: i === 0 ? names : ['move', second] },
      primitives: [
        {
          attributes: { POSITION: base },
          material: hidden && !i ? 0 : undefined,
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

const withRestJaw = (samples, jaw = 0.2) => samples.flatMap((v) => [v, jaw]);

test('a closed non-rest loop fades in once and gives up its actual weight on early listening', async (t) => {
  const actor = await loadWork(work({ idle: { keys: withRestJaw([0.25, 0.75, -0.125, 0.25]) } }));
  t.after(() => actor.dispose());
  assert.equal(actor.idle.duration, 1.5);
  actor.update(0.016, 0.74);
  const partial = 0.5 * 0.266 * 0.16;
  near(vertex(actor, 0).x, partial);
  actor.play();
  actor.update(0, 0.74);
  near(vertex(actor, 0).x, partial);
  near(vertex(actor, 0).y, 0.74 * 0.4);
  actor.update(0.05, 0);
  near(vertex(actor, 0).x, (partial + 0.03) / 2);
  near(vertex(actor, 0).y, 0);
  actor.stop();
  near(vertex(actor, 0).x, 0);
  actor.update(0.1);
  near(vertex(actor, 0).x, 0.175);
  actor.update(1.4);
  near(vertex(actor, 0).x, 0.125);
  actor.play({ fromRest: true });
  actor.update(0.05);
  near(vertex(actor, 0).x, 0.03);
});

test('a neutral idle still fades to listening on time after a day on the desktop', async (t) => {
  const actor = await loadWork(work({ idle: {} }));
  t.after(() => actor.dispose());
  actor.update(86400.3);
  const current = vertex(actor, 0).x;
  actor.play();
  actor.update(0.05);
  near(vertex(actor, 0).x, (current + 0.03) / 2);
});

test('a day of idle playback cannot round the next short fade to an earlier frame', async (t) => {
  const actor = await loadWork(work({ idle: { keys: withRestJaw([0.25, 0.75, -0.125, 0.25]) } }));
  t.after(() => actor.dispose());
  actor.update(86400.128);
  const current = vertex(actor, 0).x;
  actor.play();
  actor.update(0);
  near(vertex(actor, 0).x, current);
  actor.update(0.05);
  near(vertex(actor, 0).x, (current + 0.03) / 2);
  actor.stop();
  actor.update(86400.128);
  actor.stop();
  actor.update(0.016);
  near(vertex(actor, 0).x, 0.5 * 0.266 * 0.16);
});

test('a missing repeat sample is shared by all open layers and leaves Listening and the source intact', async (t) => {
  const idle = {
    grid: [0, 1 / 16, 5 / 16, 6 / 16],
    keys: withRestJaw([0.25, 0.5, -0.125, 0.125]),
    other: {
      grid: [0, 1 / 32, 4 / 16, 6 / 16],
      keys: withRestJaw([0.25, 0.5, -0.25, 0.125], 0.4),
    },
  };
  const file = work({ idle });
  const unchanged = file.body.slice(0);
  const actor = await loadWork(file);
  t.after(() => actor.dispose());
  assert.equal(actor.idle.duration, 13 / 32);
  for (const [dt, x] of [[6 / 16, 0.0625], [1 / 64, 0.09375], [1 / 64, 0.125]]) {
    actor.update(dt);
    for (const index of [0, 1]) near(vertex(actor, index).x, x);
  }
  actor.play();
  actor.update(0.5);
  near(vertex(actor, 0).x, 0.3);
  near(vertex(actor, 1).x, 0.1);
  assert.deepEqual(file.body, unchanged);
});

test('only open tracks determine the seam and a short closed track holds its final pose', async (t) => {
  const idle = {
    grid: [0, 1 / 16, 5 / 16, 6 / 16],
    keys: withRestJaw([0.25, 0.5, -0.125, 0.125]),
    other: { grid: [0, 0.01, 0.24, 0.25], keys: withRestJaw([0.5, 1, 0, 0.5], 0.4) },
  };
  const actor = await loadWork(work({ idle }));
  t.after(() => actor.dispose());
  assert.equal(actor.idle.duration, 7 / 16);
  actor.update(13 / 32);
  near(vertex(actor, 0).x, 0.09375);
  near(vertex(actor, 1).x, 0.25);
});

test('an unrelated, ambiguous or unclosable clip leaves a valid Listening alone', async (t) => {
  const grid = [0, 1 / 16, 5 / 16, 6 / 16];
  const keys = withRestJaw([0.25, 0.5, -0.125, 0.125]);
  for (const idle of [
    { name: 'Idle.001' },
    { duplicate: true },
    { interpolation: 'STEP' },
    { keys: [0.1, 0.2, -0.6, 0.2, 0.2, 0.2, 0, 0.2] },
    { keys: [0, 0.2, -0.6, 0.2, 0.2, 0.2, 0.1, 0.2] },
    { keys: [0, 0.2, -0.6, 1, 0.2, 0.2, 0, 0.2] },
    { keys: withRestJaw([1, 1, 1, 1]) },
    { keys: withRestJaw([0.25, 0.5, 0, 0.25], 0.8) },
    { grid, keys: withRestJaw([0, -1, 0, -0.1]) },
    { grid, keys: withRestJaw([0, 0.1, -0.5, -0.4]) },
    { grid: [0, 0.15, 0.45, 0.6], keys },
    { grid: [0, 0.07, 0.13, 0.2], keys },
    { grid, keys, other: { grid: [0, 0.1, 0.3, 0.5], keys: withRestJaw([0, 1, 1, 0], 0.4) } },
    { grid, keys, other: { grid: [0, 1 / 64, 5 / 16, 6 / 16], keys: withRestJaw([0, 1, -1, -0.1], 0.4) } },
  ]) {
    const actor = await loadWork(work({ idle }));
    t.after(() => actor.dispose());
    assert.equal(actor.idle, undefined);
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

test('a changing weight on a transparent or unmoving shape is insufficient for Idle', async (t) => {
  for (const options of [{ hidden: true }, { still: true }]) {
    const actor = await loadWork(work({ idle: {}, ...options }));
    t.after(() => actor.dispose());
    assert.equal(actor.idle, undefined);
    actor.play();
    actor.update(0.5);
    near(vertex(actor, 1).y, 0.4 * 0.45);
  }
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
