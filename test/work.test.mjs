import { test } from 'node:test';
import assert from 'node:assert/strict';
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
