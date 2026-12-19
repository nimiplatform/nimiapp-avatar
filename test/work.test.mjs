import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { Box3, BufferGeometry, Float32BufferAttribute, Mesh, Quaternion, Vector3 } from 'three';
import { VRMExpression, VRMExpressionMorphTargetBind } from '@pixiv/three-vrm';
import { prepareBlinkFace } from '../src/speech-face.ts';
import { loadWork } from '../src/work.ts';
import { createCat } from '../src/cat.ts';

test('app-drawn character has deforming eyes, mouth and a listening posture', () => {
  const actor = createCat();
  assert.equal(actor.canSmile, true);
  assert.equal(actor.mouthNotice, undefined);
  const events = [];
  actor.onMotionChange = (playing) => events.push(playing);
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
  actor.play();
  actor.update(2);
  assert.deepEqual(events, [true, false, true, false]);
  actor.dispose();
});

test('the built-in body keeps speech separate from eye closure and the listening gesture', () => {
  const actor = createCat();
  try {
    const eyes = ['leftEye', 'rightEye'].map((name) => actor.root.getObjectByName(name));
    const mouth = actor.root.getObjectByName('mouth');
    const size = (node) => new Box3().setFromObject(node, true).getSize(new Vector3());
    const open = eyes.map((eye) => size(eye).y);
    actor.play();
    actor.update(0);
    assert.equal(actor.playing, true);
    actor.update(0.63, 0.75);
    const speaking = size(mouth).y;
    assert.ok(mouth.visible && speaking > 0);
    actor.setEmotion('happy');
    actor.update(0.5, 0);
    assert.equal(mouth.visible, false);
    eyes.forEach((eye, i) => assert.ok(size(eye).y < open[i] / 2));
    actor.update(0.2, 0.24);
    assert.ok(mouth.visible && size(mouth).y > 0 && size(mouth).y < speaking);
    actor.stop();
    assert.equal(mouth.visible, false);
    assert.equal(actor.playing, false);
    actor.setEmotion('');
    actor.update(0.5);
    eyes.forEach((eye, i) => assert.ok(size(eye).y > 0.9 * open[i]));
    let blinked = false;
    for (let i = 0; i < 120; i++) {
      actor.update(1 / 24);
      if (eyes.every((eye, j) => size(eye).y < open[j] / 2)) blinked = true;
    }
    assert.ok(blinked);
  } finally {
    actor.dispose();
  }
});

test('the cat stays in frame with both ears, eyes and mouth in close-up while listening', () => {
  const actor = createCat();
  try {
    const features = ['leftEar', 'rightEar', 'leftEye', 'rightEye', 'mouth'].map((name) =>
      actor.root.getObjectByName(name),
    );
    const box = new Box3();
    for (let i = 0; i < 72; i++) {
      if (i % 24 === 0) actor.play();
      actor.update(1 / 12, i % 2);
      assert.ok(actor.bounds.containsBox(box.setFromObject(actor.root, true)));
      for (const feature of features)
        assert.ok(actor.portraitBounds.containsBox(box.setFromObject(feature, true)));
    }
  } finally {
    actor.dispose();
  }
});

test('rejects damaged files and absent dependencies', async () => {
  await assert.rejects(loadWork({ body: new ArrayBuffer(24), format: 'vrm' }), /完整/);
  const body = Uint32Array.from([0x46546c67, 2, 36, 200, 0x4e4f534a, 0, 4, 0x004e4942, 0]).buffer;
  await assert.rejects(loadWork({ body, format: 'glb' }), /文件不完整/);
  new DataView(body).setUint32(12, 4, true);
  await assert.rejects(loadWork({ body, format: 'glb' }), /文件已损坏/);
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
    const eye = actor.vrm.humanoid.getRawBoneNode('leftEye');
    const rest = eye.getWorldQuaternion(new Quaternion());
    actor.play();
    actor.setEmotion('happy');
    actor.update(2.27, 0.35);
    // Rest axes differ between rigs. The authored target lies straight
    // ahead of the original eye, not along an arbitrary joint's local Z.
    const delta = eye.getWorldQuaternion(new Quaternion()).multiply(rest.invert());
    const forward = new Vector3(0, 0, 1);
    assert.ok(forward.angleTo(forward.clone().applyQuaternion(delta)) < 0.015);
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
    await assert.rejects(loadWork({ body, motion: body, format: 'vrm' }), /VRMA 1.0/);
    const other = editJsonCopy(motion, (json) => {
      json.asset.extras.bodySha256 = '0'.repeat(64);
    });
    await assert.rejects(loadWork({ body, motion: other, format: 'vrm' }), /角色不匹配/);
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
    localLip: () => Mesh.prototype.getVertexPosition.call(mesh, index, new Vector3()),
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
      const { check, lip, localLip } = face(actor.vrm);
      const happy = actor.vrm.expressionManager.getExpression('happy');
      const canSmile = [];
      actor.onMotionChange = () => canSmile.push(actor.canSmile);
      assert.equal(actor.canSmile, true);
      const full = happy.binds[0];
      const mesh = full.primitives[0];
      const restingLip = localLip();
      actor.play();
      assert.deepEqual(canSmile, [false]);
      actor.update(1.6);
      check(smile, 0.5 * (1 - smile), 0);
      const author = lip();
      actor.update(0, 0.8);
      check(smile, 0.8, 0);
      assert.ok(author.distanceTo(lip()) > 1e-4);
      actor.update(0);
      assert.ok(author.distanceTo(lip()) < 1e-5);
      for (let i = 0; i < 60; i++) actor.update(0.001, 0.8);
      check(smile, 0.8, 0);
      const upper = [...happy.binds];
      assert.equal(upper.length, 2);
      const spoken = lip();
      actor.update(0, 0);
      check(smile, 0, 0);
      assert.ok(spoken.distanceTo(lip()) > 0.001);
      assert.equal(mesh.morphTargetInfluences[full.index], 0);
      assert.ok(
        restingLip.distanceTo(localLip()) < 1e-5,
        'the smile itself must not reopen the lips during a pause',
      );
      for (const bind of upper) assert.ok(Math.abs(mesh.morphTargetInfluences[bind.index] - smile) < 1e-5);
      actor.update(0);
      assert.ok(happy.binds[0] === full);
      for (const bind of upper) assert.equal(mesh.morphTargetInfluences[bind.index], 0);
      check(smile, 0.5 * (1 - smile), 0);
      assert.equal(happy.overrideMouth, 'blend');
      actor.update(0.535);
      const midSmile = label === 'mixed' ? 0.6 : 0.15;
      check(midSmile, 0.5 * (1 - midSmile), 0.5 * (1 - midSmile));
      happy.overrideBlink = 'block';
      actor.update(0, 0.8);
      check(midSmile, 0.8, 0);
      happy.overrideBlink = 'blend';
      actor.update(0.105);
      check(label === 'mixed' ? 0.6 : 0, opening, blink);
      actor.update(0, 0.8);
      check(label === 'mixed' ? 0.6 : 0, 0.8, blink);
      actor.update(0);
      check(label === 'mixed' ? 0.6 : 0, opening, blink);
      actor.update(0, 0.9);
      actor.play();
      assert.ok(happy.binds[0] === full);
      actor.update(0.3, 0.15);
      check(0, 0.15, 0);
      actor.update(0);
      check(0, 0, 0);
      actor.update(1.3);
      check(smile, 0.5 * (1 - smile), 0);
      actor.update(0.1, 0.9);
      actor.stop();
      assert.ok(happy.binds[0] === full);
      check(0, 0, 0);
      actor.play();
      actor.update(1.6, 0.6);
      actor.update(2.1, 0.9);
      assert.equal(actor.playing, false);
      assert.equal(canSmile.at(-1), true);
      assert.ok(happy.binds[0] === full);
      check(0, 0.9, 0);
      actor.update(0);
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

test(
  'speech only separates verified conflicting shapes and reports indivisible expressions',
  { skip: !AVATAR_VRM || !process.env.AVATAR_MIXED_VRMA },
  async (t) => {
    const source = await read(AVATAR_VRM);
    const motion = await read(process.env.AVATAR_MIXED_VRMA);
    for (const [override, wrongMouth, expected] of [
      ['none', '_MTH_Angry', 0.6],
      ['blend', '_MTH_Angry', 0],
      ['blend', '_EYE_Joy', 0],
      ['block', '_MTH_Angry', 0],
      ['block', null, 0.6],
    ]) {
      const body = editJsonCopy(source, (json) => {
        const preset = json.extensions.VRMC_vrm.expressions.preset;
        preset.happy.overrideMouth = override;
        const names = json.meshes.find((mesh) => mesh.extras?.targetNames?.length).extras.targetNames;
        if (wrongMouth) {
          // Swapped parts may still add up to the full expression, but move the wrong vertices.
          const a = names.findIndex((name) => name.endsWith('_MTH_Joy'));
          const b = names.findIndex((name) => name.endsWith(wrongMouth));
          assert.ok(a >= 0 && b >= 0);
          [names[a], names[b]] = [names[b], names[a]];
        }
      });
      const changed = editJsonCopy(motion, (json) => {
        json.asset.extras.bodySha256 = createHash('sha256').update(new Uint8Array(body)).digest('hex');
      });
      const actor = await loadWork({ format: 'vrm', body, motion: changed });
      t.after(() => actor.dispose());
      const { check } = face(actor.vrm);
      actor.play();
      actor.update(1.6);
      const original = override === 'none' ? 0.5 : override === 'block' ? 0 : 0.2;
      check(0.6, original, 0);
      for (const sample of [0, 1, 0.15, 0]) {
        actor.update(0, sample);
        check(expected, sample, 0);
      }
      assert.equal(
        actor.notices.some((note) => note.includes('笑容')),
        expected === 0,
      );
      actor.update(0);
      check(0.6, original, 0);
    }
  },
);

test(
  'a real layered GLB hands every mouth mesh back to its current animation pose',
  { skip: !process.env.AVATAR_MOUTH_GLB },
  async (t) => {
    const actor = await loadWork({ format: 'glb', body: await read(process.env.AVATAR_MOUTH_GLB) });
    t.after(() => actor.dispose());
    assert.deepEqual(actor.notices, []);
    assert.equal(actor.mouthNotice, undefined);
    assert.equal(actor.canSmile, false);
    const parts = [];
    actor.root.traverse((mesh) => {
      if (mesh.morphTargetDictionary?.jawOpen != null || mesh.morphTargetDictionary?.mouthClose != null)
        parts.push(mesh);
    });
    assert.ok(parts.some((mesh) => mesh.morphTargetDictionary.jawOpen != null));
    const coordinates = (mesh) =>
      Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) =>
        mesh.getVertexPosition(i, new Vector3()).toArray(),
      );
    for (const time of [0, 0.89, 1.46]) {
      actor.play();
      actor.update(time);
      const before = parts.map(coordinates);
      actor.update(0, 0);
      const closed = parts.map(coordinates);
      actor.update(0, 1);
      for (const [index, mesh] of parts.entries()) assert.notDeepEqual(coordinates(mesh), closed[index]);
      actor.update(0);
      assert.deepEqual(parts.map(coordinates), before);
    }
  },
);

test(
  'preview smile follows the actual VRM expression binding including binary controls',
  { skip: !AVATAR_VRM },
  async (t) => {
    const source = await read(AVATAR_VRM);
    for (const bound of [false, true]) {
      const body = editJsonCopy(source, (json) => {
        const happy = json.extensions.VRMC_vrm.expressions.preset.happy;
        happy.isBinary = true;
        if (!bound) happy.morphTargetBinds[0].weight = 0;
      });
      const actor = await loadWork({ body, format: 'vrm' });
      t.after(() => actor.dispose());
      assert.equal(actor.canSmile, bound);
      assert.equal(actor.clip, undefined);
      actor.setEmotion('happy');
      actor.update(0);
      const bind = actor.vrm.expressionManager.getExpression('happy').binds[0];
      assert.equal(bind.primitives[0].morphTargetInfluences[bind.index], bound ? 1 : 0);
    }
  },
);

test(
  'empty VRM morph targets cannot advertise a smile or a speech mouth',
  { skip: !AVATAR_VRM },
  async (t) => {
    const body = editJsonCopy(await read(AVATAR_VRM), (json) => {
      for (const key of ['happy', 'aa']) {
        const { node, index } = json.extensions.VRMC_vrm.expressions.preset[key].morphTargetBinds[0];
        for (const primitive of json.meshes[json.nodes[node].mesh].primitives) {
          const accessor = json.accessors[primitive.targets[index].POSITION];
          delete accessor.bufferView;
          delete accessor.byteOffset;
          delete accessor.sparse;
        }
      }
    });
    const actor = await loadWork({ body, format: 'vrm' });
    t.after(() => actor.dispose());
    assert.equal(actor.canSmile, false);
    assert.match(actor.mouthNotice, /嘴型/);
  },
);

test('an additive blink uses only a verified local eye shape and respects binary closure', () => {
  // Three unrelated vertices represent a lid, a lip and a brow.
  const geometry = new BufferGeometry();
  const shape = (lid, lip, brow) => new Float32BufferAttribute([0, lid, 0, lip, 0, 0, 0, brow, 0], 3);
  geometry.setAttribute('position', shape(0, 0, 0));
  geometry.morphTargetsRelative = true;
  const positions = geometry.morphAttributes.position = [
    shape(-0.005, 0.003, 0.002), shape(-0.005, 0, 0), shape(-0.01, 0, 0), shape(0, 0.004, 0),
  ];
  const mesh = new Mesh(geometry);
  mesh.morphTargetDictionary = { face_ALL_Cheer: 0, face_EYE_Cheer: 1, lids: 2, vowel: 3 };
  const expression = (name, index) => {
    const result = new VRMExpression(name);
    result.addBind(new VRMExpressionMorphTargetBind({ primitives: [mesh], index, weight: 1 }));
    return result;
  };
  const smile = expression('happy', 0), blink = expression('blink', 2), aa = expression('aa', 3);
  const prepare = () => prepareBlinkFace(smile, blink, aa);
  const overlay = prepare();
  assert.ok(overlay);
  smile.weight = 0.6;
  const apply = (amount, enabled = true) => {
    blink.weight = amount;
    overlay(enabled);
    smile.clearAppliedWeight();
    smile.applyWeight();
    assert.equal(mesh.morphTargetInfluences[0], 0.6);
    return mesh.morphTargetInfluences[1];
  };
  assert.equal(apply(0.5), -0.3);
  assert.equal(apply(0.5), -0.3);
  assert.equal(apply(1, false), 0);
  blink.isBinary = true;
  assert.equal(apply(0.5), 0);
  assert.equal(apply(0.6), -0.6);
  assert.equal(apply(0), 0);
  assert.equal(smile.binds.length, 1);

  for (const invalid of [shape(0.005, 0, 0), shape(-0.005, 0.001, 0), shape(0, 0, 0.002)]) {
    positions[1] = invalid;
    assert.equal(prepare(), undefined);
  }
  positions[1] = shape(-0.005, 0, 0);
  positions[2] = shape(0.01, 0, 0);
  assert.equal(prepare(), undefined, 'opening the eye is not a second closure');
});

const { AVATAR_ADDITIVE_VRM, AVATAR_GAZE_VRMA, AVATAR_AUTHORED_SMILE_VRMA } = process.env;
test(
  'a local smile cannot double a blink on an additive face while speaking',
  { skip: !AVATAR_ADDITIVE_VRM || !AVATAR_GAZE_VRMA },
  async (t) => {
    const actor = await loadWork({
      format: 'vrm', body: await read(AVATAR_ADDITIVE_VRM), motion: await read(AVATAR_GAZE_VRMA),
    });
    t.after(() => actor.dispose());
    const { check, localLip } = face(actor.vrm);
    const binding = actor.vrm.expressionManager.getExpression('blink').binds[0];
    const lash = binding.primitives.find((mesh) => mesh.material.name?.includes('FaceEyelash'));
    assert.ok(lash);
    const indices = [...new Set(lash.geometry.index.array)];
    const vertices = () => indices.map((i) => lash.getVertexPosition(i, new Vector3()));
    const eyes = () => ['leftEye', 'rightEye'].map((eye) =>
      actor.vrm.humanoid.getRawBoneNode(eye).getWorldQuaternion(new Quaternion()).toArray(),
    );
    actor.play();
    actor.update(2.31, 0.75);
    const closed = vertices();
    const gaze = eyes();
    const unsmiling = localLip();
    actor.setEmotion('happy');
    for (const sample of [0.75, 0, undefined, 0.75]) {
      actor.update(0, sample);
      check(0.46, sample ?? 0, 1);
      const posed = vertices();
      const error = Math.max(...posed.map((point, i) => point.distanceTo(closed[i])));
      assert.ok(error < 1e-5, 'extra eyelash movement ' + error * 1000 + ' mm');
      assert.deepEqual(eyes(), gaze);
    }
    const smiling = localLip();
    assert.ok(unsmiling.distanceTo(smiling) > 0.001);
    actor.update(0.3, 0.75);
    check(0.46, 0.75, 0);
    assert.ok(smiling.distanceTo(localLip()) < 1e-6);
    const open = vertices();
    actor.setEmotion('');
    actor.update(0, 0.75);
    assert.ok(vertices().some((p, i) => p.distanceTo(open[i]) > 0.001));
    actor.play();
    actor.update(2.31, 0.75);
    assert.ok(vertices().every((p, i) => p.distanceTo(closed[i]) < 1e-5));
  },
);

test(
  'a selected emotion leaves authored smile and blink curves untouched',
  { skip: !AVATAR_ADDITIVE_VRM || !AVATAR_AUTHORED_SMILE_VRMA },
  async (t) => {
    const actor = await loadWork({
      format: 'vrm', body: await read(AVATAR_ADDITIVE_VRM), motion: await read(AVATAR_AUTHORED_SMILE_VRMA),
    });
    t.after(() => actor.dispose());
    const manager = actor.vrm.expressionManager;
    const reference = manager.getExpression('happy').binds[0];
    actor.play();
    actor.update(2.31, 0.7);
    assert.equal(actor.canSmile, false);
    const before = reference.primitives.map((mesh) => mesh.morphTargetInfluences.slice());
    actor.setEmotion('happy');
    actor.update(0, 0.7);
    face(actor.vrm).check(0.55, 0.7, 1);
    assert.deepEqual(reference.primitives.map((mesh) => mesh.morphTargetInfluences), before);
  },
);
