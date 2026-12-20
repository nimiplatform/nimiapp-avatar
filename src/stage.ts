import { createCat } from './cat.ts';
import {
  Box3,
  type BufferAttribute,
  type InterleavedBufferAttribute,
  DirectionalLight,
  HemisphereLight,
  InterpolateDiscrete,
  InterpolateLinear,
  MathUtils,
  Mesh,
  PropertyBinding,
  OrthographicCamera,
  Scene,
  SkinnedMesh,
  Vector3,
  WebGLRenderer,
} from 'three';
import { loadWork, type Performer, type Work } from './work.ts';

// In close-up, fade only where shoulders or sleeves meet the window edge.
// Use the same coverage for CSS compositing and native hit testing.
const side = 0.075,
  upper = 0.39,
  lower = 0.49,
  bottom = 0.88;
const framing = 1.08;
const portraitMask = [
  'linear-gradient(#000 ' + bottom * 100 + '%, transparent)',
  'linear-gradient(to right, transparent, #000 ' +
    side * 100 +
    '%, #000 ' +
    (1 - side) * 100 +
    '%, transparent)',
  'linear-gradient(#000 ' + upper * 100 + '%, transparent ' + lower * 100 + '%)',
].join(', ');
export function portraitCoverage(x: number, y: number) {
  const middle = Math.min(1, Math.min(x, 1 - x) / side);
  const top = Math.max(0, Math.min(1, (lower - y) / (lower - upper)));
  return (top + middle * (1 - top)) * Math.min(1, (1 - y) / (1 - bottom));
}

// Loader bounds expand in both directions, even when a sleeve only folds
// inward. Linear and stepped weight tracks reach extrema at their keys.
// Bound each posed shape once, then blend their bounds at those keys.
function cameraBounds(actor: Performer, rest: Box3) {
  const fallback = { full: actor.bounds, portrait: actor.portraitBounds };
  if (!actor.clip || actor.vrm) return fallback;
  const bounds = rest.clone();
  const layers: Box3[] = [];
  const mouth = new Box3(),
    motion = new Box3();
  const untracked = new Set(actor.mouthSurfaces);
  let aligned = untracked.size > 0;
  const point = new Vector3(),
    offset = new Vector3();
  const pose = new Box3(),
    displaced = new Box3();
  const add = (out: Box3, box: Box3, weight: number) => {
    out.min.addScaledVector(weight < 0 ? box.max : box.min, weight);
    out.max.addScaledVector(weight < 0 ? box.min : box.max, weight);
  };
  const all = actor.clip.tracks.concat(actor.idle?.tracks ?? []);
  for (const [name, tracks] of Map.groupBy(all, (track) => track.name)) {
    const { nodeName, propertyName } = PropertyBinding.parseTrackName(name);
    const mesh = PropertyBinding.findNode(actor.root, nodeName);
    if (
      propertyName !== 'morphTargetInfluences' ||
      !(mesh instanceof Mesh) ||
      mesh instanceof SkinnedMesh ||
      !mesh.geometry.morphTargetsRelative
    )
      return fallback;
    const { attributes, morphAttributes } = mesh.geometry;
    const base = attributes.position;
    const shapes = morphAttributes.position;
    if (!shapes?.length) return fallback;
    const neutral = new Box3().setFromBufferAttribute(base);
    const isMouth = untracked.delete(mesh);
    const shifts: Box3[] = [];
    const targets = shapes.map((shape: BufferAttribute | InterleavedBufferAttribute) => {
      const box = new Box3();
      const delta = new Box3();
      for (let i = 0; i < base.count; i++) {
        box.expandByPoint(point.fromBufferAttribute(base, i).add(offset.fromBufferAttribute(shape, i)));
        delta.expandByPoint(offset);
      }
      shifts.push(delta);
      return box;
    });
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const visible = mesh.visible && materials.some((m) => m.visible && (!m.transparent || m.opacity > 0));
    if (isMouth) {
      const box = neutral.clone().applyMatrix4(mesh.matrixWorld);
      if (!visible) aligned = false;
      // The lips may have separate surfaces. Disjoint mouths cannot name a
      // single portrait. Include the live jaw poses even if the clip is quiet.
      if (
        !mouth.isEmpty() &&
        (box.min.x > mouth.max.x || box.max.x < mouth.min.x ||
          box.min.y > mouth.max.y || box.max.y < mouth.min.y)
      ) aligned = false;
      mouth.union(box);
      motion.union(box);
      for (const target of targets) motion.union(target.clone().applyMatrix4(mesh.matrixWorld));
    }
    const layer = new Box3();
    for (const track of tracks) {
      const mode = track.getInterpolation();
      if (
        shapes.length !== track.getValueSize() ||
        (mode !== InterpolateLinear && mode !== InterpolateDiscrete)
      )
        return fallback;
      for (let start = 0; start < track.values.length; start += targets.length) {
        pose.min.setScalar(0);
        pose.max.setScalar(0);
        displaced.copy(neutral);
        // base + sum(w * delta) = (1 - sum(w)) * base + sum(w * target).
        let remaining = 1;
        for (let i = 0; i < targets.length; i++) {
          const weight = track.values[start + i];
          if (!weight) continue;
          add(pose, targets[i], weight);
          add(displaced, shifts[i], weight);
          remaining -= weight;
        }
        // Breathing, shoulder lift and blinking can all have unit weight.
        // In that case add their displacements to the body only once.
        if (remaining < 0) pose.copy(displaced);
        else if (remaining) add(pose, neutral, remaining);
        layer.union(pose.applyMatrix4(mesh.matrixWorld));
        if (isMouth) motion.union(displaced.applyMatrix4(mesh.matrixWorld));
      }
    }
    if (visible) layers.push(layer);
    bounds.union(layer);
  }
  const frames = { full: bounds, portrait: actor.portraitBounds };
  if (frames.portrait || !aligned || untracked.size) return frames;
  // Keep the animated mouth near the centre, with headroom above it.
  // A scene-wide deformation or a long sweep is not a local anchor.
  const size = mouth.getSize(new Vector3());
  const travel = motion.getSize(new Vector3());
  const body = bounds.getSize(new Vector3());
  const unit = Math.max(size.x, size.y);
  const portraitSize = new Vector3(6 * unit, 8 * unit, body.z);
  if (
    size.x > 0 &&
    travel.y > 0 &&
    Math.max(travel.x, travel.y) <= 2 * unit &&
    portraitSize.x < body.x &&
    portraitSize.y < body.y
  ) {
    const center = motion.getCenter(new Vector3());
    center.y += unit / 2;
    frames.portrait = framePortrait(center, portraitSize, motion, layers);
  }
  return frames;
}

function framePortrait(center: Vector3, portraitSize: Vector3, motion: Box3, layers: Box3[]) {
  const frame = new Box3().setFromCenterAndSize(center, portraitSize);
  // When the mouth is small, estimate the local scale from a second
  // span above it. A single decoration or a broad panel gives no scale.
  const left = new Box3();
  const right = new Box3();
  for (const layer of layers) {
    if (layer.min.y <= motion.max.y || (layer.min.y + layer.max.y) / 2 > frame.max.y) continue;
    const x = (layer.min.x + layer.max.x) / 2;
    if (x < frame.min.x || x > frame.max.x || layer.max.x - layer.min.x > portraitSize.x / 2) continue;
    if (layer.min.x < motion.min.x && layer.max.x <= motion.max.x) left.union(layer);
    if (layer.max.x > motion.max.x && layer.min.x >= motion.min.x) right.union(layer);
  }
  // Two distinct features on the same row can occupy the middle half
  // of a portrait. Extend the search only for a layer enclosing both
  // features and the mouth.
  const paired = left.max.x < right.min.x && left.max.y > right.min.y && left.min.y < right.max.y;
  const scale = paired ? Math.max(1, (2 * (right.max.x - left.min.x)) / portraitSize.x) : 1;
  const eyeTop = Math.max(left.max.y, right.max.y);
  const outline = new Box3();
  const crowns: Box3[] = [];
  for (const layer of layers) {
    const enclosing =
      paired &&
      layer.min.x <= left.min.x &&
      layer.max.x >= right.max.x &&
      layer.min.y <= motion.min.y &&
      layer.max.y >= eyeTop;
    const extent = enclosing ? portraitSize.y * scale : portraitSize.y;
    if (layer.max.x - layer.min.x > extent) continue;
    if (
      layer.max.y > center.y &&
      layer.min.y >= center.y - extent / 2 &&
      layer.min.y < frame.max.y &&
      layer.min.x < motion.max.x &&
      layer.max.x > motion.min.x &&
      layer.max.y - layer.min.y <= extent
    )
      outline.union(layer);
    // Long hair can share one sheet with the crown. Its lower edge is
    // not evidence of the head size. Exclude distant and wide scenery.
    else if (enclosing && layer.max.y - eyeTop <= extent / 2)
      crowns.push(layer);
  }
  // Reserve the lower third for the chin and controls.
  const floor = (top: number) => motion.min.y - (top - motion.min.y) / 2;
  // Use the actual, padded top of the existing shot. A strand extending
  // down a shoulder must not zoom out a face that already fits.
  const top = Math.max(frame.max.y, outline.max.y);
  const height = outline.isEmpty() ? portraitSize.y : top - floor(top);
  const ceiling = top + (framing - 1) * height / 2;
  for (const crown of crowns) if (crown.max.y > ceiling) outline.union(crown);
  if (outline.isEmpty()) return frame;

  // Include the edge fade when fitting the animated silhouette.
  const clear = framing * (1 - 2 * side);
  const half = Math.max(portraitSize.x * clear, outline.max.x - outline.min.x) / 2;
  const x = MathUtils.clamp(center.x, outline.max.x - half, outline.min.x + half);
  frame.min.x = x - half / clear;
  frame.max.x = x + half / clear;
  frame.max.y = Math.max(frame.max.y, outline.max.y);
  frame.min.y = floor(frame.max.y);
  return frame;
}

export class Stage {
  readonly actor: Performer;
  onPress?: (action: 'tap' | 'controls') => void;
  readonly renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  readonly scene = new Scene();
  readonly canvas = this.renderer.domElement;
  #frame = 0;
  #portrait = false;
  #restX: number;
  #fullBounds: Box3;
  #portraitBounds?: Box3;
  #last = 0;
  #pixel = new Uint8Array(4);
  #observer: ResizeObserver;
  #mouth: () => number | undefined = () => undefined;

  constructor(actor: Performer) {
    this.actor = actor;
    const rest = actor.clip && !actor.vrm ? new Box3().setFromObject(actor.root, true) : actor.bounds;
    this.#restX = (rest.min.x + rest.max.x) / 2;
    const bounds = cameraBounds(actor, rest);
    this.#fullBounds = bounds.full;
    this.#portraitBounds = bounds.portrait;
    const sun = new DirectionalLight(0xfff8f2, actor.vrm ? 1.6 : 1.85);
    sun.position.set(-1, 2, 3);
    this.scene.add(actor.root, sun, new HemisphereLight(0xfffaff, 0xe3deff, actor.vrm ? 1.42 : 1.9));
    if (actor.vrm) {
      const fill = new DirectionalLight(0xddeaff, 0.38);
      fill.position.set(3, 1, 2);
      this.scene.add(fill);
    }
    this.#observer = new ResizeObserver(() =>
      this.resize(this.canvas.clientWidth, this.canvas.clientHeight),
    );
  }

  static async prepare(work: Work | 'self') {
    const actor = work === 'self' ? createCat() : await loadWork(work);
    let stage;
    try {
      stage = new Stage(actor);
      stage.resize(300, 430);
      const gl = stage.renderer.getContext();
      const rgba = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      if (!rgba.some((byte, i) => i % 4 === 3 && byte > 20)) throw new Error('未检测到可见的模型画面');
      return stage;
    } catch (error) {
      if (stage) stage.dispose();
      else actor.dispose();
      throw error;
    }
  }

  portrait(enabled: boolean) {
    this.#portrait = enabled;
    this.canvas.classList.toggle('portrait', enabled);
    this.canvas.style.maskImage = enabled ? portraitMask : '';
    this.resize(this.canvas.clientWidth, this.canvas.clientHeight);
  }

  resize(w: number, h: number) {
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    const portrait = this.#portraitBounds;
    const bounds = this.#portrait ? (portrait ?? this.actor.bounds) : this.#fullBounds;
    const size = bounds.getSize(new Vector3());
    const center = bounds.getCenter(new Vector3());
    const height = Math.max(size.y, (size.x * h) / w);
    let radius = (height * framing) / 2;
    if (this.#portrait && !portrait) {
      radius *= 0.38;
      center.x = this.#restX;
      center.y = this.actor.bounds.max.y - radius * 0.8;
    } else if (this.#portrait && !this.actor.portraitBounds) {
      // Let a taller chat area reveal more shoulders below the face.
      center.y -= ((height - size.y) * framing) / 2;
    } else if (!this.#portrait) {
      // Spend spare width on centring the resting body, never by reducing
      // the scale or the margin needed by a wider motion.
      const spare = Math.max(0, (size.y * w) / h - size.x) / 2;
      center.x += MathUtils.clamp(this.#restX - center.x, -spare, spare);
    }
    const camera = this.camera;
    camera.top = radius;
    camera.bottom = -radius;
    camera.left = (-radius * w) / h;
    camera.right = (radius * w) / h;
    camera.position.copy(center);
    camera.position.z += size.z + 4;
    camera.far = 2 * size.z + 10;
    camera.updateProjectionMatrix();
    this.renderer.render(this.scene, camera);
  }

  mount(target: HTMLElement, mouth: () => number | undefined) {
    target.replaceChildren(this.canvas);
    this.#mouth = mouth;
    this.#observer.observe(this.canvas);
    this.resize(target.clientWidth, target.clientHeight);
    this.resume();
  }

  resume() {
    cancelAnimationFrame(this.#frame);
    this.#last = performance.now();
    const tick = (now: number) => {
      this.actor.update(Math.max(0, Math.min(0.08, (now - this.#last) / 1000)), this.#mouth());
      this.#last = now;
      // A move to a different display may change the backing scale without
      // changing CSS size, in which case ResizeObserver need not fire.
      const ratio = Math.min(devicePixelRatio, 2);
      if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
      this.renderer.render(this.scene, this.camera);
      this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  }

  hit(x: number, y: number) {
    const rect = this.canvas.getBoundingClientRect();
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return false;
    const gl = this.renderer.getContext();
    gl.readPixels(
      Math.floor(((x - rect.left) * gl.drawingBufferWidth) / rect.width),
      gl.drawingBufferHeight - 1 - Math.floor(((y - rect.top) * gl.drawingBufferHeight) / rect.height),
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.#pixel,
    );
    const alpha = this.#portrait
      ? portraitCoverage((x - rect.left) / rect.width, (y - rect.top) / rect.height)
      : 1;
    return this.#pixel[3] * alpha > 20;
  }

  #stop() {
    cancelAnimationFrame(this.#frame);
    this.actor.stop();
  }

  pause() {
    this.#stop();
    // A native pointer probe can read the preserved buffer on recall
    // before the next animation frame. Keep it in sync with the pose.
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.#stop();
    this.#observer.disconnect();
    this.actor.dispose();
    this.canvas.remove();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
