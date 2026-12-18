import { createCat } from './cat.ts';
import {
  Box3,
  DirectionalLight,
  HemisphereLight,
  OrthographicCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { loadWork, type Performer, type Work } from './work.ts';

// In close-up, fade only where shoulders or sleeves meet the window edge.
// Use the same coverage for CSS compositing and native hit testing.
const side = 0.075,
  upper = 0.48,
  lower = 0.69,
  bottom = 0.88;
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

export class Stage {
  readonly actor: Performer;
  onPress?: (action: 'tap' | 'controls') => void;
  readonly renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  readonly scene = new Scene();
  readonly canvas = this.renderer.domElement;
  #frame = 0;
  #portrait = false;
  #portraitX: number;
  #last = 0;
  #pixel = new Uint8Array(4);
  #observer: ResizeObserver;
  #mouth: () => number | undefined = () => undefined;

  constructor(actor: Performer) {
    this.actor = actor;
    // A sleeve at full extension can make the motion bounds asymmetric.
    // Frame close-ups around the resting body, leaving full-body fit intact.
    const rest = actor.clip && !actor.vrm ? new Box3().setFromObject(actor.root, true) : actor.bounds;
    this.#portraitX = (rest.min.x + rest.max.x) / 2;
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
    const size = this.actor.bounds.getSize(new Vector3());
    const center = this.actor.bounds.getCenter(new Vector3());
    let radius = Math.max(size.y, (size.x * h) / w) * 0.54;
    if (this.#portrait) {
      radius *= 0.38;
      center.x = this.#portraitX;
      center.y = this.actor.bounds.max.y - radius * 0.8;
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

  pause() {
    cancelAnimationFrame(this.#frame);
    this.actor.stop();
  }

  dispose() {
    this.pause();
    this.#observer.disconnect();
    this.actor.dispose();
    this.canvas.remove();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
