import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { Euler, Quaternion, Vector3 } from 'three';
import { loadWork } from '../src/work.ts';
import { createCat } from '../src/cat.ts';

test('app-drawn character has deforming eyes, mouth and a listening posture', () => {
  const actor = createCat();
  const meshes = [];
  actor.root.traverse((node) => {
    if (node.isMesh) meshes.push(node);
  });
  actor.root.updateMatrixWorld();
  const rest = meshes.map((mesh) => mesh.matrixWorld.clone());
  actor.play();
  actor.update(0.7, 0.8);
  actor.root.updateMatrixWorld();
  assert.ok(meshes.filter((mesh, index) => !mesh.matrixWorld.equals(rest[index])).length > 10);
  actor.stop();
  actor.dispose();
});

test('rejects damaged files and absent dependencies', async () => {
  await assert.rejects(loadWork({ body: new ArrayBuffer(24), format: 'vrm' }), /完整/);
});

const read = async (file) => new Uint8Array(await readFile(file)).buffer;
const { AVATAR_VRM, AVATAR_VRMA, AVATAR_GLB } = process.env;

// CPU geometry tests decode embedded PNGs without requiring a GPU or a running Desktop.
globalThis.self = globalThis;
globalThis.createImageBitmap = async (blob) => PNG.sync.read(Buffer.from(await blob.arrayBuffer()));

test(
  'real VRMA drives the skinned face and eye bones while speech is mixed',
  { skip: !AVATAR_VRM || !AVATAR_VRMA },
  async () => {
    const body = await read(AVATAR_VRM);
    const motion = await read(AVATAR_VRMA);
    const actor = await loadWork({ body, motion, format: 'vrm' });
    actor.play();
    actor.setEmotion('happy');
    actor.update(2.27, 0.35);
    const eye = actor.vrm.humanoid.getRawBoneNode('leftEye');
    const angle = new Euler().setFromQuaternion(eye.getWorldQuaternion(new Quaternion())).x;
    assert.ok(Math.abs(angle) < 0.015);
    const weight = (name) => {
      const bind = actor.vrm.expressionManager.getExpression(name).binds[0];
      return bind.primitives[0].morphTargetInfluences[bind.index];
    };
    assert.ok(weight('blink') > 0.99);
    assert.ok(weight('aa') > 0.1);
    actor.update(0.35, 0.35);
    assert.ok(weight('happy') > 0.05);
    actor.stop();
    assert.equal(weight('aa'), 0);
    assert.equal(weight('blink'), 0);
    actor.dispose();
    await assert.rejects(loadWork({ body, motion: body, format: 'vrm' }));
  },
);

test('real GLB has textured layers and changes final vertex positions', { skip: !AVATAR_GLB }, async () => {
  const body = await read(AVATAR_GLB);
  const actor = await loadWork({ body, format: 'glb' });
  actor.play();
  actor.update(0.89, 0);
  let changes = 0;
  actor.root.traverse((mesh) => {
    if (!mesh.isMesh) return;
    assert.ok(mesh.material.map);
    const rest = mesh.geometry.attributes.position;
    for (let i = 0; i < rest.count; i++) {
      const moved = mesh.getVertexPosition(i, new Vector3());
      if (moved.distanceTo(new Vector3().fromBufferAttribute(rest, i)) > 1e-4) changes++;
    }
  });
  assert.ok(changes > 0);
  actor.dispose();
});

function face(vrm) {
  const binding = (name) => vrm.expressionManager.getExpression(name).binds[0];
  const weights = () =>
    ['happy', 'aa', 'blink'].map((name) => {
      const bind = binding(name);
      return bind.primitives[0].morphTargetInfluences[bind.index];
    });
  const aa = binding('aa');
  const mesh = aa.primitives[0];
  const shape = mesh.geometry.morphAttributes.position[aa.index];
  let strongest = 0,
    index = 0;
  for (let i = 0; i < shape.count; i++) {
    const displacement = new Vector3().fromBufferAttribute(shape, i).lengthSq();
    if (displacement > strongest) {
      strongest = displacement;
      index = i;
    }
  }
  return {
    check: (...expected) =>
      weights().forEach((value, key) =>
        assert.ok(
          Math.abs(value - expected[key]) < 0.0001,
          'actual morphs ' + weights().join(',') + ' expected ' + expected.join(','),
        ),
      ),
    lip: () => mesh.getVertexPosition(index, new Vector3()),
  };
}

for (const [label, path, smile, blink, opening] of [
  ['mixed', process.env.AVATAR_MIXED_VRMA, 0.6, 0.4, 0.2],
  ['protected', process.env.AVATAR_PROTECTED_VRMA, 0.3, 1, 0.5],
]) {
  test(
    'real ' +
      label +
      ' VRMA preserves authored expression tracks while speech takes and releases the mouth',
    { skip: !AVATAR_VRM || !path },
    async (t) => {
      const actor = await loadWork({
        body: await read(AVATAR_VRM),
        motion: await read(path),
        format: 'vrm',
      });
      t.after(() => actor.dispose());
      const { check, lip } = face(actor.vrm);
      const happy = actor.vrm.expressionManager.getExpression('happy');
      actor.play();
      actor.update(1.6);
      check(smile, 0.5 * (1 - smile), 0);
      const author = lip();
      actor.update(0, 0.8);
      check(smile * 0.2, 0.8 * (1 - smile * 0.2), 0);
      assert.ok(author.distanceTo(lip()) > 1e-4);
      actor.update(0);
      assert.ok(author.distanceTo(lip()) < 1e-5);
      for (let i = 0; i < 60; i++) actor.update(0.001, 0.8);
      check(smile * 0.2, 0.8 * (1 - smile * 0.2), 0);
      actor.update(0, 0);
      check(smile, 0, 0);
      actor.update(0);
      check(smile, 0.5 * (1 - smile), 0);
      happy.overrideMouth = 'block';
      actor.update(0, 0.8);
      check(0, 0.8, 0);
      happy.overrideMouth = 'blend';
      actor.update(0.535);
      const midSmile = label === 'mixed' ? 0.6 : 0.15;
      check(midSmile, 0.5 * (1 - midSmile), 0.5 * (1 - midSmile));
      happy.overrideBlink = 'block';
      actor.update(0, 0.8);
      check(0, 0.8, 0.5);
      happy.overrideBlink = 'blend';
      actor.update(0.105);
      check(label === 'mixed' ? 0.6 : 0, opening, blink);
      actor.update(0, 0.8);
      check(0, 0.8, 1);
      actor.update(0);
      check(label === 'mixed' ? 0.6 : 0, opening, blink);
      actor.update(0, 0.9);
      actor.play();
      actor.update(0.3);
      check(0, 0, 0);
      actor.update(1.3);
      check(smile, 0.5 * (1 - smile), 0);
      actor.update(0.1, 0.9);
      actor.stop();
      check(0, 0, 0);
    },
  );
}

function editJsonCopy(bytes, change) {
  const buffer = Buffer.from(bytes.slice(0));
  const json = buffer.subarray(20, 20 + buffer.readUInt32LE(12));
  const doc = JSON.parse(json.toString());
  change(doc);
  const replacement = Buffer.from(JSON.stringify(doc));
  assert.ok(replacement.length <= json.length);
  json.fill(32);
  replacement.copy(json);
  return buffer.buffer;
}

test(
  'an authored expression cannot be accepted if its target has no binding',
  { skip: !AVATAR_VRM || !process.env.AVATAR_MIXED_VRMA },
  async () => {
    const body = await read(AVATAR_VRM);
    const motion = await read(process.env.AVATAR_MIXED_VRMA);
    for (const [key, message] of [
      ['happy', /笑容.*绑定/],
      ['aa', /张口.*绑定/],
      ['blink', /缺少可用的眨眼/],
    ]) {
      const broken = editJsonCopy(body, (json) => {
        const expr = json.extensions.VRMC_vrm.expressions.preset[key];
        if (key === 'blink') expr.morphTargetBinds[0].weight = 0;
        else expr.morphTargetBinds = [];
      });
      const matched = editJsonCopy(motion, (json) => {
        json.asset.extras.bodySha256 = createHash('sha256').update(new Uint8Array(broken)).digest('hex');
      });
      await assert.rejects(loadWork({ format: 'vrm', body: broken, motion: matched }), message);
    }
  },
);
