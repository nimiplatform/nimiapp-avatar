import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { bindPointer } from '../src/native.ts';
import { glbMouth } from '../src/glb-mouth.ts';
import { Performer } from '../src/work.ts';
import {
  AnimationClip,
  Box3,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  NumberKeyframeTrack,
  Vector3,
} from 'three';

function pointer(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const commands = [];
  const listeners = {};
  const observe = (type, callback) => {
    (listeners[type] ??= []).push(callback);
  };
  const dispatch = (type, ...payload) => {
    for (const listener of listeners[type] ?? []) listener(...payload);
  };
  const shell = { addEventListener() {}, closest: () => shell };
  const controls = { closest: () => controls };
  class Canvas {
    closest() {
      return null;
    }
    setPointerCapture(id) {
      this.capture = id;
    }
    hasPointerCapture(id) {
      return this.capture === id;
    }
    releasePointerCapture() {
      this.capture = undefined;
    }
  }
  const canvas = new Canvas();
  let under = canvas;
  let opaque = true;
  globalThis.HTMLCanvasElement = Canvas;
  globalThis.window = {
    avatarWindow: {
      control: (...payload) => {
        commands.push(payload);
        calls.push(payload[0]);
      },
      observe: (callback) => observe('visibility', callback),
      observePointer: (callback) => observe('sample', callback),
    },
    innerWidth: 410,
    innerHeight: 680,
    addEventListener: observe,
    setTimeout,
    clearTimeout,
  };
  globalThis.document = {
    querySelector: (selector) => (selector === 'nimi-shell' ? shell : { dataset: {} }),
    elementFromPoint: () => under,
    addEventListener: observe,
  };
  globalThis.requestAnimationFrame = () => 1;
  t.after(() => {
    delete globalThis.HTMLCanvasElement;
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
  });
  const stage = { canvas, hit: t.mock.fn(() => opaque), onPress: t.mock.fn() };
  bindPointer(() => stage);
  const move = (target = under) => dispatch('mousemove', { clientX: 75, clientY: 111, target, buttons: 0 });
  return {
    calls,
    commands,
    move,
    stage,
    canvas,
    controls,
    dispatch,
    show: (alpha) => {
      opaque = alpha;
    },
    pointAt: (element) => {
      under = element;
    },
  };
}

test('a moving silhouette releases a stationary point and restores the same point as it returns', (t) => {
  const p = pointer(t);
  p.move();
  p.show(false);
  t.mock.timers.tick(140);
  assert.deepEqual(p.calls, ['pass']);
  p.show(true);
  t.mock.timers.tick(140);
  assert.deepEqual(p.calls, ['pass', 'interactive']);
  p.dispatch('visibility', false);
  const reads = p.stage.hit.mock.callCount();
  t.mock.timers.tick(800);
  assert.equal(p.stage.hit.mock.callCount(), reads);
});

test('forwarded movement follows the actual topmost control and body, not a captured event target', (t) => {
  const p = pointer(t);
  p.show(false);
  p.move();
  p.show(true);
  p.move(window);
  assert.deepEqual(p.calls, ['pass', 'interactive']);
  p.pointAt(p.controls);
  p.show(false);
  p.move();
  assert.equal(p.calls.at(-1), 'interactive');
  const reads = p.stage.hit.mock.callCount();
  t.mock.timers.tick(800);
  assert.equal(p.stage.hit.mock.callCount(), reads);
});

test('dragging keeps capture across transparent pixels and does not trigger a click', (t) => {
  const p = pointer(t);
  const start = {
    target: p.canvas,
    isTrusted: true,
    button: 0,
    pointerId: 5,
    clientX: 40,
    clientY: 100,
    screenX: -804,
    screenY: -42,
  };
  p.move();
  p.dispatch('pointerdown', start);
  p.show(false);
  t.mock.timers.tick(500);
  p.dispatch('pointermove', { ...start, screenX: 804, buttons: 1 });
  p.dispatch('pointerup', { ...start, screenX: 804 });
  assert.deepEqual(p.calls.slice(0, 3), ['grab', 'move', 'drop']);
  assert.equal(p.stage.onPress.mock.callCount(), 0);
  p.show(true);
  p.move();
  p.dispatch('pointerdown', start);
  p.dispatch('pointerup', start);
  assert.equal(p.stage.onPress.mock.callCount(), 1);
  assert.deepEqual(p.stage.onPress.mock.calls[0].arguments, ['tap']);
});

async function headlessStage(t) {
  // Keep the actor camera and Stage code, replacing the unavailable GPU only.
  const stub =
    'data:text/javascript,' +
    encodeURIComponent(`
    export * from '${import.meta.resolve('three')}';
    export class WebGLRenderer {
      domElement = {getBoundingClientRect:()=>({left:5,top:10,right:415,bottom:490,width:410,height:480})};
      gl={readPixels:(x,y,w,h,fmt,type,pixel)=>{this.point=[x,y];pixel[3]=this.alpha}};
      getContext(){return this.gl}
      getPixelRatio(){return this.ratio}
      setPixelRatio(ratio){this.ratio=ratio;this.setSize(410,480)}
      setSize(w,h){this.gl.drawingBufferWidth=Math.floor(w*this.ratio);this.gl.drawingBufferHeight=Math.floor(h*this.ratio)}
      render(){}
    }
  `);
  const hooks = registerHooks({
    resolve(id, ctx, next) {
      if (id === 'three' && ctx.parentURL?.endsWith('/src/stage.ts'))
        return { url: stub, shortCircuit: true };
      return next(id, ctx);
    },
  });
  const { Stage } = await import('../src/stage.ts');
  hooks.deregister();
  let tick;
  globalThis.devicePixelRatio = 1;
  globalThis.ResizeObserver = class {};
  globalThis.requestAnimationFrame = (fn) => {
    tick = fn;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.devicePixelRatio;
    delete globalThis.ResizeObserver;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  return { Stage, tick: (time) => tick(time) };
}

test('an authored portrait frames both eyes at the face centre, independent of tail and body size', async (t) => {
  const { Stage } = await headlessStage(t);
  const portraitBounds = new Box3(new Vector3(-1, -0.6, -1), new Vector3(0.4, 0.9, 1));
  const stage = new Stage({
    root: new Group(),
    bounds: new Box3(new Vector3(-1.3, -2.1, -1), new Vector3(2.1, 1.2, 1)),
    portraitBounds,
  });
  Object.assign(stage.canvas, { classList: { toggle() {} }, style: {} });
  for (const [w, h] of [[410, 680], [410, 480], [500, 340]]) {
    Object.assign(stage.canvas, { clientWidth: w, clientHeight: h });
    const camera = stage.camera;
    stage.portrait(false);
    const full = [camera.top, ...camera.position.toArray()];
    stage.portrait(true);
    camera.updateMatrixWorld();
    assert.ok(camera.top < full[0]);
    assert.ok(portraitBounds.getCenter(new Vector3()).project(camera).setZ(0).length() < 1e-6);
    for (const corner of [portraitBounds.min, portraitBounds.max]) {
      const pos = corner.clone().project(camera);
      assert.ok(Math.max(Math.abs(pos.x), Math.abs(pos.y)) < 1);
    }
    stage.portrait(false);
    assert.deepEqual([camera.top, ...camera.position.toArray()], full);
  }
});

test('a folded sleeve cannot pull the body off center or scale it down', async (t) => {
  const { Stage } = await headlessStage(t);
  const root = new Group();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-0.4, -1, 0, 0, 1, 0, 0.4, 0, 0], 3));
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [new Float32BufferAttribute([0, 0, 0, 0, 0, 0, -0.68, 0, 0], 3)];
  const mesh = new Mesh(geometry);
  mesh.name = 'sleeve';
  root.add(mesh);
  const track = new NumberKeyframeTrack('sleeve.morphTargetInfluences', [0, 0.5, 1], [0, 1, 0]);
  const bounds = new Box3(new Vector3(-0.55, -1, 0), new Vector3(1.08, 1, 0));
  const view = new Stage({ root, clip: new AnimationClip('Listening', 1, [track]), bounds });
  for (const h of [544, 664, 397]) {
    view.resize(410, h);
    assert.ok(Math.abs(view.camera.position.x) < 1e-6);
    assert.ok(Math.abs(view.camera.top - 1.08) < 1e-6);
    assert.equal(mesh.morphTargetInfluences[0], 0);
  }
  Object.assign(view.canvas, { style: {}, classList: { toggle() {} } });
  view.portrait(true);
  view.resize(410, 664);
  assert.ok(Math.abs(view.camera.position.x) < 1e-6);
  assert.ok(Math.abs(view.camera.top - ((1.63 * 664) / 410) * 0.54 * 0.38) < 1e-6);
  const reach = track.clone();
  reach.values[1] = -1;
  for (const idleReaches of [true, false]) {
    const other = new Stage({
      root,
      clip: new AnimationClip('Listening', 1, [idleReaches ? track : reach]),
      idle: new AnimationClip('Idle', 1, [idleReaches ? reach : track]),
      bounds,
    });
    other.resize(410, 664);
    assert.ok(other.camera.position.x + other.camera.right > 1.08);
    assert.ok(other.camera.position.x + other.camera.left < -0.4);
  }
});

test('breathing and a simultaneous shoulder lift do not multiply the size of the resting body', async (t) => {
  const { Stage } = await headlessStage(t);
  const root = new Group();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-0.4, -1, 0, 0, 1, 0, 0.4, -1, 0], 3));
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [0.04, 0.12].map(
    (dy) => new Float32BufferAttribute([0, 0, 0, 0, dy, 0, 0, 0, 0], 3),
  );
  const mesh = new Mesh(geometry);
  mesh.name = 'shoulder';
  root.add(mesh);
  const motion = (name, lift) =>
    new AnimationClip(name, 1, [
      new NumberKeyframeTrack('shoulder.morphTargetInfluences', [0, 0.5, 1], [0, 0, 1, lift, 0, 0]),
    ]);
  const actor = new Performer(
    root,
    new Box3().setFromObject(root, true),
    undefined,
    motion('Listening', 0),
    undefined,
    motion('Idle', 1),
  );
  t.after(() => actor.dispose());
  const view = new Stage(actor);
  view.resize(410, 664);
  actor.update(0.5);
  const top = mesh.getVertexPosition(1, new Vector3()).y;
  assert.ok(Math.abs(top - 1.16) < 1e-6);
  assert.ok(Math.abs(view.camera.top - (top + 1) * 0.54) < 1e-6);
  assert.ok(Math.abs(view.camera.position.y - (top - 1) / 2) < 1e-6);
});

function layeredPortrait({
  mirror = 1,
  reach = 0.12,
  second = 0,
  lift = 0,
  scale = 1,
  hidden = false,
  name = 'jawOpen',
} = {}) {
  const root = new Group();
  const shapes = [];
  const tracks = [];
  const associations = new Map();
  const meshes = [];
  // The upper left corner of this scene is scenery and an extended arm.
  const body = new BufferGeometry();
  body.setAttribute('position', new Float32BufferAttribute([-3, 2, 0, 3, -2, 0, -3, -2, 0], 3));
  root.add(new Mesh(body));
  for (const [i, control] of [name, 'mouthClose'].entries()) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-0.1, 0, 0, 0.1, 0, 0, 0, -0.03, 0], 3));
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = [
      new Float32BufferAttribute([0, -0.03, 0, 0, -0.03, 0, 0, -0.04, 0], 3),
      new Float32BufferAttribute([reach, 0, 0, reach, 0, 0, reach, 0, 0], 3),
    ];
    const mesh = new Mesh(geometry);
    mesh.name = 'surface' + i;
    mesh.position.set(1.55 + (i ? second : 0), -0.22 + (i ? lift : 0), 0);
    mesh.material.visible = !hidden;
    mesh.scale.set(scale, scale, 1);
    mesh.morphTargetDictionary = { [control]: 0, move: 1 };
    root.add(mesh);
    shapes.push(mesh);
    associations.set(mesh, { meshes: i });
    meshes.push({ extras: { targetNames: [control, 'move'] } });
    tracks.push(
      new NumberKeyframeTrack(mesh.name + '.morphTargetInfluences', [0, 0.5, 1], [0, 0, 1, 1, 0, 0]),
    );
  }
  root.scale.x = mirror;
  root.updateMatrixWorld();
  const mouth = glbMouth({ scene: root, parser: { associations, json: { meshes } } });
  const actor = new Performer(
    root,
    new Box3().setFromObject(root, true),
    undefined,
    new AnimationClip('Listening', 1, tracks),
    mouth,
  );
  return { actor, shapes };
}

test('a compact animated mouth keeps the face in close-up on either side of wide scenery', async (t) => {
  const { Stage } = await headlessStage(t);
  for (const mirror of [-1, 1]) {
    const { actor, shapes } = layeredPortrait({ mirror });
    t.after(() => actor.dispose());
    const view = new Stage(actor);
    const { camera } = view;
    Object.assign(view.canvas, { style: {}, classList: { toggle() {} } });
    for (const [w, h] of [[410, 664], [410, 544], [500, 340]]) {
      Object.assign(view.canvas, { clientWidth: w, clientHeight: h });
      view.portrait(false);
      const full = [camera.top, ...camera.position.toArray()];
      view.portrait(true);
      camera.updateMatrixWorld();
      assert.ok(camera.top < full[0]);
      const near = [camera.top, ...camera.position.toArray()];
      actor.play();
      for (const step of [0, 0.25, 0.25, 0.25, 0.25]) {
        actor.update(step);
        for (const mesh of shapes) {
          const box = new Box3().setFromObject(mesh, true);
          for (const pt of [box.min, box.max]) {
            pt.project(camera);
            assert.ok(Math.abs(pt.x) < 0.65 && Math.abs(pt.y) < 0.65);
          }
        }
        const eye = new Vector3(1.5 * mirror, 0.06, 0).project(camera);
        assert.ok(Math.abs(eye.x) < 0.85 && Math.abs(eye.y) < 0.85);
        assert.deepEqual([camera.top, ...camera.position.toArray()], near);
      }
      view.portrait(false);
      assert.deepEqual([camera.top, ...camera.position.toArray()], full);
    }
  }
});

test('a moving outline stays clear of the portrait edges as chat opens above the shoulders', async (t) => {
  const { Stage } = await headlessStage(t);
  for (const mirror of [-1, 1]) {
    const { actor, shapes } = layeredPortrait({ mirror });
    t.after(() => actor.dispose());
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([0.84, -0.2, 0, 1.4, 0.76, 0, 2.1, -0.3, 0], 3));
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = [
      new Float32BufferAttribute([-0.06, 0, 0, 0, 0.08, 0, 0, 0, 0], 3),
    ];
    const hair = new Mesh(geometry);
    hair.name = 'layer';
    actor.root.add(hair);
    actor.root.updateMatrixWorld();
    actor.clip.tracks.push(new NumberKeyframeTrack('layer.morphTargetInfluences', [0, 0.5, 1], [0, 1, 0]));
    const view = new Stage(actor);
    Object.assign(view.canvas, { style: {}, classList: { toggle() {} } });
    let initial;
    for (const [w, h] of [[410, 664], [410, 544], [410, 495], [410, 415], [500, 300], [310, 538]]) {
      Object.assign(view.canvas, { clientWidth: w, clientHeight: h });
      view.portrait(true);
      const camera = view.camera;
      camera.updateMatrixWorld();
      const scale = h / (2 * camera.top);
      const top = (camera.position.y + camera.top) * scale;
      initial ??= { scale, top };
      if (w === 410 && h >= 495) {
        assert.ok(Math.abs(scale - initial.scale) < 1e-5);
        assert.ok(Math.abs(top - initial.top) < 1e-5);
      }
      actor.play();
      for (const dt of [0, 0.5, 0.5]) {
        actor.update(dt);
        for (const mesh of [hair, ...shapes]) {
          const box = new Box3().setFromObject(mesh, true);
          for (const corner of [box.min, box.max]) {
            const screen = corner.project(camera);
            assert.ok(Math.abs(screen.x) < 0.86 && screen.y < 1);
            assert.ok(screen.y > -0.34);
          }
        }
        assert.ok(camera.right < 2);
      }
    }
  }
});

function smallSmile(t, mirror, scale, second = 'visible', floor = -0.62) {
  const { actor, shapes } = layeredPortrait({ mirror, scale });
  t.after(() => actor.dispose());
  function layer(name, x1, y1, x2, y2, lift = 0) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([x1, y1, 0, (x1 + x2) / 2, y2, 0, x2, y1, 0], 3));
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = [new Float32BufferAttribute([0, 0, 0, 0, lift, 0, 0, 0, 0], 3)];
    const mesh = new Mesh(geometry);
    mesh.name = name;
    actor.root.add(mesh);
    actor.clip.tracks.push(new NumberKeyframeTrack(name + '.morphTargetInfluences', [0, 0.5, 1], [0, 1, 0]));
    return mesh;
  }
  const head = layer('a', 0.5, floor, 2.53, 1.12, 0.08);
  layer('b', 1.12, 0.08, 1.48, 0.3);
  if (second !== 'missing') {
    const above = second === 'staggered';
    const other = layer('c', 1.71, above ? 0.34 : 0.1, 2.08, above ? 0.5 : 0.29);
    if (second === 'hidden') other.material.visible = false;
  }
  layer('d', 1.28, 0.37, 3.38, 1.51); // offset ornament
  layer('e', -4, -5, 4, 3); // backdrop
  actor.root.updateMatrixWorld();
  return { actor, head, shapes, layer };
}

test('a small smile keeps the moving head and both sides in frame through chat and DPI changes', async (t) => {
  const { Stage } = await headlessStage(t);
  for (const mirror of [-1, 1]) {
    for (const size of [0.76, 1, 1.1]) {
      const { actor, head, shapes } = smallSmile(t, mirror, size);
      const view = new Stage(actor);
      Object.assign(view.canvas, { style: {}, classList: { toggle() {} } });
      let before;
      for (const [w, h, ratio] of [[410, 664, 1], [410, 495, 2], [328, 528, 2], [328, 367, 1]]) {
        globalThis.devicePixelRatio = ratio;
        Object.assign(view.canvas, { clientWidth: w, clientHeight: h });
        view.portrait(true);
        const camera = view.camera;
        camera.updateMatrixWorld();
        const scale = h / (2 * camera.top);
        const top = (camera.position.y + camera.top) * scale;
        before ??= { scale, top };
        if (w === 410) {
          assert.ok(Math.abs(before.scale - scale) < 1e-5);
          assert.ok(Math.abs(before.top - top) < 1e-5);
        }
        actor.play();
        for (const dt of [0, 0.5, 0.5]) {
          actor.update(dt);
          const bounds = new Box3().setFromObject(head, true);
          const min = bounds.min.project(camera);
          const max = bounds.max.project(camera);
          assert.ok(min.x >= -0.851 && max.x <= 0.851, 'keep the head inside the side fade');
          assert.ok(max.x - min.x > 1.35, 'do not zoom out to a wide ornament or scenery');
          assert.ok(max.y < 1 && min.y > -0.85);
          for (const mesh of shapes) {
            const jaw = new Box3().setFromObject(mesh, true);
            assert.ok(jaw.min.project(camera).y > -0.34, 'reserve the lower region for chat');
          }
        }
      }
    }
  }
});

test('extending the same crown below the shoulders does not crop it or shrink the face', async (t) => {
  const { Stage } = await headlessStage(t);
  for (const mirror of [1, -1]) {
    const frames = [];
    for (const floor of [-0.62, -1.86, -3.5]) {
      const { actor, head } = smallSmile(t, mirror, 1, 'visible', floor);
      const view = new Stage(actor);
      Object.assign(view.canvas, { clientWidth: 410, clientHeight: 664, style: {}, classList: { toggle() {} } });
      view.portrait(true);
      actor.play();
      actor.update(0.5);
      const camera = view.camera;
      camera.updateMatrixWorld();
      const crown = new Box3().setFromObject(head, true).max.project(camera);
      assert.ok(crown.y < 1 && crown.y > 0.7);
      frames.push([camera.top, camera.right, camera.position.x, camera.position.y]);
    }
    assert.deepEqual(frames[1], frames[0]);
    assert.deepEqual(frames[2], frames[0]);
  }
});

test('a long sheet inside the existing headroom and a distant backdrop keep the same shot', async (t) => {
  const { Stage } = await headlessStage(t);
  const { actor, layer } = smallSmile(t, 1, 1);
  function shot() {
    actor.root.updateMatrixWorld();
    const stage = new Stage(actor);
    Object.assign(stage.canvas, { clientWidth: 410, clientHeight: 495, style: {}, classList: { toggle() {} } });
    stage.portrait(true);
    const { camera } = stage;
    return [camera.top, camera.right, camera.position.x, camera.position.y];
  }
  const before = shot();
  layer('trailing', 0.4, -3.2, 2.71, 1.19, 0.05);
  assert.deepEqual(shot(), before);
  layer('distant', 0.4, -3.2, 2.71, 4.1, 0.02);
  assert.deepEqual(shot(), before);
});

test('one upper detail, unrelated heights or a hidden feature do not enlarge the portrait', async (t) => {
  const { Stage } = await headlessStage(t);
  for (const variant of ['missing', 'staggered', 'hidden']) {
    const { actor } = smallSmile(t, 1, 1, variant);
    const stage = new Stage(actor);
    Object.assign(stage.canvas, { clientWidth: 410, clientHeight: 664, style: {}, classList: { toggle() {} } });
    stage.portrait(true);
    assert.ok(stage.camera.right < 0.75, variant);
  }
});

test('an absent, non-local, split or sweeping mouth does not move the close-up to a false anchor', async (t) => {
  const { Stage } = await headlessStage(t);
  for (const options of [
    { name: 'smile' },
    { scale: 12 },
    { second: -0.55 },
    { lift: 0.4 },
    { hidden: true },
    { reach: -2.6 },
  ]) {
    const { actor } = layeredPortrait(options);
    t.after(() => actor.dispose());
    const view = new Stage(actor);
    Object.assign(view.canvas, { clientWidth: 410, clientHeight: 664, style: {}, classList: { toggle() {} } });
    view.portrait(true);
    assert.equal(view.camera.position.x, 0);
    assert.ok(view.camera.position.y > 0);
  }
});

test('a recall hit test before the first frame sees the resting silhouette', async (t) => {
  const { Stage, tick } = await headlessStage(t);
  const { actor, shapes } = layeredPortrait();
  t.after(() => actor.dispose());
  const stage = new Stage(actor);
  // Sample one point covered only while the mouth moves across it. The
  // renderer retains its last draw independently of the current pose.
  stage.renderer.render = () => {
    stage.renderer.alpha = shapes[0].morphTargetInfluences[1] > 0 ? 255 : 0;
  };
  stage.resize(410, 480);
  stage.resume();
  actor.play();
  tick(performance.now() + 70);
  assert.equal(stage.hit(205, 240), true);
  stage.pause();
  assert.equal(shapes[0].morphTargetInfluences[1], 0);
  stage.resume();
  assert.equal(stage.hit(205, 240), false);
  stage.pause();
});

test('a same-size canvas crossing DPI boundaries keeps hit coordinates tied to the backing buffer', async (t) => {
  const { Stage, tick } = await headlessStage(t);
  const stage = new Stage({
    root: new Group(),
    bounds: new Box3(new Vector3(-1, -1, 0), new Vector3(1, 1, 0)),
    update() {},
    stop() {},
  });
  stage.resize(410, 480);
  stage.resume();
  for (const [ratio, lastPixel] of [
    [1, [409, 0]],
    [2, [819, 0]],
    [1.25, [511, 0]],
    [1.5, [614, 0]],
    [3, [819, 0]],
  ]) {
    globalThis.devicePixelRatio = ratio;
    tick(performance.now());
    stage.renderer.alpha = 21;
    assert.equal(stage.hit(414.99, 489.99), true);
    assert.deepEqual(stage.renderer.point, lastPixel);
    stage.renderer.alpha = 20;
    assert.equal(stage.hit(5, 10), false);
    assert.deepEqual(stage.renderer.point, [0, stage.renderer.gl.drawingBufferHeight - 1]);
    assert.equal(stage.hit(415, 490), false);
  }
  stage.pause();
  Object.assign(stage.canvas, { style: {}, classList: { toggle() {} } });
  stage.renderer.alpha = 255;
  stage.portrait(true);
  assert.equal(stage.hit(5.5, 100), true, 'upper outline');
  assert.equal(stage.hit(5.5, 250), false, 'faded hair at the side edge');
  assert.equal(stage.hit(5.5, 444), false, 'faded sleeve');
  assert.equal(stage.hit(205, 489), false, 'faded lower border');
  assert.equal(stage.hit(205, 400), true, 'opaque body');
  stage.portrait(false);
  assert.equal(stage.hit(5.5, 444), true);
  assert.equal(stage.hit(205, 489), true);
});

test('recall samples the current cursor without movement and stops checking on exit', (t) => {
  const p = pointer(t);
  p.dispatch('visibility', false);
  p.show(false);
  p.dispatch('visibility', true, { x: 48, y: 113 });
  t.mock.timers.tick(1);
  assert.deepEqual(p.stage.hit.mock.calls[0].arguments, [48, 113]);
  assert.deepEqual(p.calls, ['pass']);
  p.dispatch('mouseleave');
  t.mock.timers.tick(400);
  assert.equal(p.stage.hit.mock.callCount(), 1);
});

test('placement samples refresh a resting point but cannot overwrite a newer mouse movement', (t) => {
  const p = pointer(t);
  p.stage.hit.mock.mockImplementation((x) => x > 100);
  p.move();
  assert.deepEqual(p.calls, ['pass']);
  p.dispatch('sample', { x: 203, y: 174 }, Date.now());
  t.mock.timers.tick(1);
  assert.deepEqual(p.calls, ['pass', 'interactive']);
  p.dispatch('sample', { x: 203, y: 174 }, Date.now());
  p.move();
  p.dispatch('sample', { x: 203, y: 174 }, Date.now() - 1000);
  t.mock.timers.tick(300);
  assert.deepEqual(p.calls, ['pass', 'interactive', 'pass']);
  p.dispatch('sample', undefined, Date.now());
  const n = p.stage.hit.mock.callCount();
  t.mock.timers.tick(400);
  assert.equal(p.stage.hit.mock.callCount(), n);
});

function down(p) {
  const event = {
    target: p.canvas,
    button: 0,
    buttons: 1,
    pointerId: 7,
    isTrusted: true,
    clientX: 210,
    clientY: 351,
    screenX: -200,
    screenY: 560,
  };
  p.dispatch('pointerdown', event);
  return event;
}

test('a coalesced drag uses pointerup even when the only movement has no pressed buttons', (t) => {
  const p = pointer(t);
  const start = down(p);
  const end = { ...start, buttons: 0, screenX: -99, screenY: 489 };
  p.dispatch('pointermove', end);
  p.dispatch('mousemove', { ...end, screenX: -100 });
  assert.equal(p.calls.includes('drop'), false);
  p.dispatch('pointerup', end);
  assert.deepEqual(p.commands, [
    ['grab', 7],
    ['move', 7, 101, -71],
    ['drop', 7],
  ]);
  assert.equal(p.stage.onPress.mock.callCount(), 0);
});

test('a release with no intermediate event still moves instead of triggering the actor', (t) => {
  const p = pointer(t);
  const start = down(p);
  p.dispatch('pointerup', { ...start, buttons: 0, screenX: -184.6, screenY: 529.2 });
  assert.deepEqual(p.commands, [
    ['grab', 7],
    ['move', 7, 15, -31],
    ['drop', 7],
  ]);
  assert.equal(p.stage.onPress.mock.callCount(), 0);
});

test('only the captured pointer drives the window and every sample is relative to the initial press', (t) => {
  const p = pointer(t);
  const start = down(p);
  const other = { ...start, pointerId: 11, screenX: 550 };
  for (const event of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'])
    p.dispatch(event, other);
  p.dispatch('pointermove', { ...start, screenX: -180 });
  p.dispatch('pointermove', { ...start, screenX: -161 });
  p.dispatch('pointerup', { ...start, buttons: 0, screenX: -130, screenY: 571 });
  assert.deepEqual(p.commands, [
    ['grab', 7],
    ['move', 7, 20, 0],
    ['move', 7, 39, 0],
    ['move', 7, 70, 11],
    ['drop', 7],
  ]);
  assert.equal(p.stage.onPress.mock.callCount(), 0);
});

for (const event of ['pointercancel', 'lostpointercapture', 'blur']) {
  test(event + ' ends the gesture without accepting subsequent motion or playing', (t) => {
    const p = pointer(t);
    const start = down(p);
    p.dispatch(event, start);
    p.dispatch('pointermove', { ...start, screenX: 60 });
    p.dispatch('pointerup', { ...start, screenX: 60, buttons: 0 });
    assert.deepEqual(p.commands, [
      ['grab', 7],
      ['drop', 7],
    ]);
    assert.equal(p.stage.onPress.mock.callCount(), 0);
  });
}

test('returning to the origin still ends a drag and never plays the actor', (t) => {
  const p = pointer(t);
  const start = down(p);
  p.dispatch('pointermove', { ...start, screenX: -155 });
  p.dispatch('pointerup', { ...start, buttons: 0 });
  assert.deepEqual(p.commands, [
    ['grab', 7],
    ['move', 7, 45, 0],
    ['move', 7, 0, 0],
    ['drop', 7],
  ]);
  assert.equal(p.stage.onPress.mock.callCount(), 0);
});

test('an untrusted canvas gesture cannot open a native drag', (t) => {
  const p = pointer(t);
  p.dispatch('pointerdown', {
    target: p.canvas,
    button: 0,
    buttons: 1,
    pointerId: 7,
    isTrusted: false,
    clientX: 210,
    clientY: 351,
    screenX: 250,
    screenY: 130,
  });
  assert.deepEqual(p.commands, []);
});

test('only a trusted right click on the visible body opens controls and never starts a drag', (t) => {
  const p = pointer(t);
  const event = {
    target: p.canvas,
    isTrusted: true,
    button: 2,
    pointerId: 6,
    clientX: 80,
    clientY: 200,
    preventDefault: t.mock.fn(),
  };
  p.dispatch('pointerdown', event);
  p.dispatch('contextmenu', event);
  assert.deepEqual(
    p.stage.onPress.mock.calls.map((c) => c.arguments),
    [['controls']],
  );
  assert.equal(event.preventDefault.mock.callCount(), 1);
  assert.equal(p.commands.length, 0);
  p.dispatch('contextmenu', { ...event, isTrusted: false });
  p.dispatch('contextmenu', { ...event, target: p.controls });
  p.show(false);
  p.dispatch('contextmenu', event);
  p.show(true);
  p.dispatch('visibility', false);
  p.dispatch('contextmenu', event);
  assert.equal(p.stage.onPress.mock.callCount(), 1);
});

test('dismissing a panel releases a stationary pointer over the new transparent area', (t) => {
  const p = pointer(t);
  p.show(false);
  p.move();
  assert.deepEqual(p.calls, ['pass']);
  p.pointAt(p.controls);
  t.mock.timers.tick(120);
  assert.equal(p.calls.at(-1), 'interactive');
  p.pointAt(p.canvas);
  t.mock.timers.tick(120);
  assert.equal(p.calls.at(-1), 'pass');
  p.dispatch('mouseleave');
  const reads = p.stage.hit.mock.callCount();
  t.mock.timers.tick(360);
  assert.equal(p.stage.hit.mock.callCount(), reads);
});
