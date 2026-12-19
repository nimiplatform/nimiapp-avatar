import {
  AnimationClip,
  AnimationMixer,
  Box3,
  Group,
  InterpolateLinear,
  LoadingManager,
  LoopOnce,
  Mesh,
  SkinnedMesh,
  Vector3,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import {
  VRMExpressionMorphTargetBind,
  VRMLoaderPlugin,
  VRMUtils,
  VRMLookAtBoneApplier,
  VRMLookAtExpressionApplier,
  type VRM,
} from '@pixiv/three-vrm';
import {
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
  createVRMAnimationClip,
  type VRMAnimation,
} from '@pixiv/three-vrm-animation';
import { glbMouth } from './glb-mouth.ts';
import { prepareBlinkFace, prepareSpeechFace } from './speech-face.ts';

export interface Work {
  body: ArrayBuffer;
  motion?: ArrayBuffer;
  format: 'vrm' | 'glb';
}

function glb(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  if (
    bytes.byteLength < 20 ||
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== bytes.byteLength ||
    view.getUint32(16, true) !== 0x4e4f534a
  ) {
    throw new Error('作品不是完整的 GLB 2.0 文件');
  }
  const length = view.getUint32(12, true);
  if (
    28 + length > bytes.byteLength ||
    view.getUint32(24 + length, true) !== 0x004e4942 ||
    28 + length + view.getUint32(20 + length, true) !== bytes.byteLength
  )
    throw new Error('作品文件不完整，请重新导出。');
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, 20, length)));
  } catch {
    throw new Error('作品文件已损坏，请重新导出。');
  }
  if (
    data?.asset?.version !== '2.0' ||
    !Array.isArray(data.buffers) ||
    data.buffers.length !== 1 ||
    !data.buffers[0] ||
    data.buffers[0].uri != null ||
    (data.images != null &&
      (!Array.isArray(data.images) ||
        data.images.some((image: { uri?: string }) => !image || image.uri != null)))
  ) {
    throw new Error('请使用资源内嵌且无需外部文件的 GLB 作品');
  }
  return data;
}

function loader() {
  const manager = new LoadingManager().setURLModifier((url) => {
    if (!url.startsWith('blob:')) throw new Error('作品不能读取外部资源');
    return url;
  });
  return new GLTFLoader(manager);
}

function boundExpression(vrm: VRM, key: string) {
  return vrm.expressionManager?.getExpression(key)?.binds.some((bind) => {
    if (!(bind instanceof VRMExpressionMorphTargetBind)) return true;
    if (!(bind.weight > 0)) return false;
    return bind.primitives.some(({ geometry, morphTargetInfluences }) => {
      const target = geometry.morphAttributes.position?.[bind.index];
      const base = geometry.attributes.position;
      if (
        morphTargetInfluences?.[bind.index] == null ||
        !target ||
        target === base ||
        target.count !== base.count
      )
        return false;
      for (let i = 0; i < target.count; i++) {
        if (target.getX(i) || target.getY(i) || target.getZ(i)) return true;
      }
      return false;
    });
  });
}

async function listeningClip(bytes: ArrayBuffer, body: ArrayBuffer, vrm: VRM) {
  const json = glb(bytes);
  const { bodySha256, trigger, end } = json.asset.extras ?? {};
  if (vrm.meta.metaVersion !== '1') throw new Error('播放 VRMA 动作需要 VRM 1.0 角色。');
  if (
    json.extensions?.VRMC_vrm_animation?.specVersion !== '1.0' ||
    !Array.isArray(json.animations) ||
    json.animations.length !== 1 ||
    !Array.isArray(json.animations[0]?.samplers) ||
    !Array.isArray(json.animations[0]?.channels)
  ) {
    throw new Error('请选择包含一段动作的 VRMA 1.0 文件。');
  }
  if (bodySha256 != null) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
    const hex = [...digest].map((value) => value.toString(16).padStart(2, '0')).join('');
    if (bodySha256 !== hex) throw new Error('动作与当前角色不匹配，请选用同一个 VRM 文件制作的动作。');
  }
  if ((trigger != null && trigger !== 'listening') || (end != null && end !== 'return'))
    throw new Error('请使用播放结束后回正的倾听动作。');
  // three-vrm-animation recreates bone and expression tracks with linear interpolation.
  if (
    json.animations[0].samplers.some(
      (sampler: { interpolation?: string }) => (sampler.interpolation ?? 'LINEAR') !== 'LINEAR',
    )
  ) {
    throw new Error('仅支持 LINEAR 动作。请先在创作工具中确认并烘焙其他插值');
  }
  const result = await loader()
    .register((parser) => new VRMAnimationLoaderPlugin(parser))
    .parseAsync(bytes, '');
  const motion: VRMAnimation | undefined = result.userData.vrmAnimations?.[0];
  if (
    !motion?.lookAtTrack ||
    !motion.humanoidTracks.rotation.has('spine') ||
    !motion.expressionTracks.preset.has('blink') ||
    !boundExpression(vrm, 'blink') ||
    !vrm.lookAt ||
    (vrm.lookAt.applier instanceof VRMLookAtBoneApplier &&
      (!vrm.humanoid.getRawBoneNode('leftEye') || !vrm.humanoid.getRawBoneNode('rightEye')))
  ) {
    throw new Error('此作品或身体缺少可用的眨眼、脊椎或注视控制');
  }
  if (
    vrm.lookAt.applier instanceof VRMLookAtExpressionApplier &&
    ['lookUp', 'lookDown', 'lookLeft', 'lookRight'].some((name) => !boundExpression(vrm, name))
  ) {
    throw new Error('眼神表情没有绑定实际变形');
  }
  for (const [key, label] of [
    ['happy', '笑容'],
    ['aa', '张口'],
  ] as const) {
    if (motion.expressionTracks.preset.has(key) && !boundExpression(vrm, key))
      throw new Error(`此作品需要${label}控制，但身体缺少对应的表情绑定`);
  }
  const proxy = new VRMLookAtQuaternionProxy(vrm.lookAt);
  proxy.name = 'VRMLookAtQuaternionProxy';
  vrm.scene.add(proxy);
  vrm.lookAt.autoUpdate = false;
  const clip = createVRMAnimationClip(motion, vrm);
  if (clip.tracks.length !== json.animations[0].channels.length)
    throw new Error('目标身体无法执行全部作者通道');
  return clip;
}

function checkClip(clip: AnimationClip) {
  if (
    !clip.validate() ||
    !Number.isFinite(clip.duration) ||
    clip.duration <= 0 ||
    clip.tracks.length === 0 ||
    clip.tracks.some(
      (track) =>
        !track.values.every(Number.isFinite) ||
        !track.times.every(
          (time, i) => Number.isFinite(time) && time >= 0 && (!i || time > track.times[i - 1]),
        ),
    )
  ) {
    throw new Error('动作包含无效的时间或控制值');
  }
}

// Some samplers stop one frame before the repeat. Use a shared closing
// interval only if each weight can continue at its observed endpoint speeds.
function closeIdle(clip: AnimationClip, open: AnimationClip['tracks']) {
  if (!open.length) return true;
  let dt = Infinity;
  for (const { times } of open) {
    if (times.at(-1) !== clip.duration) return false;
    dt = Math.min(dt, times[1], clip.duration - times.at(-2)!);
  }
  if (dt > Math.fround(0.1) || dt > clip.duration / 4) return false;
  const end = Math.fround(clip.duration + dt);
  if (end <= clip.duration) return false;
  for (const track of open) {
    const { times, values } = track;
    const stride = track.getValueSize();
    const last = values.length - stride;
    for (let i = 0; i < stride; i++) {
      const speed = (values[i] - values[last + i]) / dt;
      if (speed === 0) continue;
      const first = (values[stride + i] - values[i]) / times[1];
      const final = (values[last + i] - values[last + i - stride]) / (clip.duration - times.at(-2)!);
      if (speed < Math.min(0, first, final) || speed > Math.max(0, first, final)) return false;
    }
  }
  // The original accessors may be shared with Listening.
  for (const track of open) {
    const times = new Float32Array(track.times.length + 1);
    const values = new Float32Array(track.values.length + track.getValueSize());
    times.set(track.times);
    times[track.times.length] = end;
    values.set(track.values);
    values.set(track.values.subarray(0, track.getValueSize()), track.values.length);
    track.times = times;
    track.values = values;
  }
  clip.duration = end;
  return true;
}

function movesLayer(mesh: Mesh, channel: number) {
  const { attributes, morphAttributes, index } = mesh.geometry;
  const shape = morphAttributes.position?.[channel];
  if (!shape || shape === attributes.position || shape.count !== attributes.position.count) return false;
  for (let i = 0; i < (index?.count ?? shape.count); i++) {
    const vertex = index ? index.getX(i) : i;
    if (shape.getX(vertex) || shape.getY(vertex)) return true;
  }
  return false;
}

// Only loop visible mesh motion. A talking animation cannot own the resting jaw.
function idleClip({ scene, animations, parser }: GLTF) {
  const clips = animations.filter((clip) => clip.name === 'Idle');
  if (clips.length !== 1) return;
  const [idle] = clips;
  if (idle.duration === 0) return;
  checkClip(idle);
  const layers = new Map<string, Mesh>();
  scene.traverseVisible((node) => {
    if (node instanceof Mesh) layers.set((node.name || node.uuid) + '.morphTargetInfluences', node);
  });
  let moving = false;
  let fade = false;
  const open: AnimationClip['tracks'] = [];
  for (const track of idle.tracks) {
    const mesh = layers.get(track.name);
    const rest = mesh?.morphTargetInfluences;
    if (
      !rest ||
      !mesh.geometry.morphTargetsRelative ||
      rest.length !== track.getValueSize() ||
      track.getInterpolation() !== InterpolateLinear ||
      track.times[0] !== 0
    )
      return;
    layers.delete(track.name);
    const index = parser.associations.get(mesh)?.meshes;
    const names: unknown = index == null ? undefined : parser.json.meshes[index].extras?.targetNames;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const visible = materials.some((m) => m.visible && (!m.transparent || m.opacity > 0));
    const { values } = track;
    const stride = rest.length;
    let closed = true;
    for (let i = 0; i < stride; i++) {
      const name = Array.isArray(names) ? names[i] : undefined;
      const speech = name === 'jawOpen' || name === 'mouthClose';
      if (values[i] !== Math.fround(rest[i])) {
        if (speech) return;
        fade = true;
      }
      if (values[i] !== values[values.length - stride + i]) closed = false;
      for (let j = i + stride; j < values.length; j += stride) {
        if (values[j] === values[i]) continue;
        if (speech) return;
        if (!moving && visible) moving = movesLayer(mesh, i);
        break;
      }
    }
    if (!closed) open.push(track);
  }
  if (moving && closeIdle(idle, open)) return { clip: idle, fade };
}

export async function loadWork(work: Work) {
  const json = glb(work.body);
  const vrmAsset = Boolean(json.extensions?.VRMC_vrm || json.extensions?.VRM);
  if (vrmAsset !== (work.format === 'vrm') || (!vrmAsset && work.motion)) {
    throw new Error('请分开选择 VRM 身体及关联的 VRMA，或单个二维 GLB');
  }
  const parser = loader();
  if (vrmAsset) parser.register((gltf) => new VRMLoaderPlugin(gltf));
  const loaded = await parser.parseAsync(work.body, '');
  const vrm: VRM | undefined = loaded.userData.vrm;
  try {
    const textures = await loaded.parser.getDependencies('texture');
    if (textures.some((item) => !item)) throw new Error('作品中有无法加载的纹理，请重新导出');
    let clip: AnimationClip | undefined;
    if (vrmAsset) {
      if (!vrm) throw new Error('无法加载 VRM 身体');
      VRMUtils.rotateVRM0(vrm);
      vrm.humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.z = -1.24;
      vrm.humanoid.getNormalizedBoneNode('rightUpperArm')!.rotation.z = 1.24;
      vrm.update(0);
      if (work.motion) clip = await listeningClip(work.motion, work.body, vrm);
    } else {
      clip = loaded.animations.find((item) => item.name === 'Listening');
      if (!clip || !clip.tracks.some((track) => track.name.endsWith('.morphTargetInfluences'))) {
        throw new Error('此二维作品缺少 Listening 网格变形动作');
      }
    }
    if (clip) checkClip(clip);
    loaded.scene.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(loaded.scene, true);
    // Keep the loader envelope for portraits and mixed animation tracks.
    // Stage fits full-body views of layered morphs to their animated poses.
    if (!vrm) bounds.union(new Box3().setFromObject(loaded.scene));
    if (bounds.isEmpty() || !Number.isFinite(bounds.getSize(new Vector3()).length())) {
      throw new Error('作品没有可用的身体几何');
    }
    const idle = vrm ? undefined : idleClip(loaded);
    return new Performer(
      loaded.scene,
      bounds,
      vrm,
      clip,
      vrm ? undefined : glbMouth(loaded),
      idle?.clip,
      idle?.fade,
    );
  } catch (error) {
    VRMUtils.deepDispose(loaded.scene);
    throw error;
  }
}

const emotions = ['happy', 'sad', 'angry', 'relaxed', 'surprised'];

const rests: Record<string, number> = {
  observe: 0,
  engage: 0.032,
  support: 0.045,
  assist: 0.022,
  reflect: 0.012,
  rest: -0.03,
};

export class Performer {
  onListen?: () => void;
  onFrame?: (delta: number, mouth: number, emotion: string) => boolean;
  onMotionChange?: (playing: boolean) => void;
  readonly root: Group;
  readonly bounds: Box3;
  portraitBounds?: Box3;
  readonly vrm?: VRM;
  readonly clip?: AnimationClip;
  readonly idle?: AnimationClip;
  readonly #fadeIdle: boolean;
  readonly mixer: AnimationMixer;
  readonly notices: string[] = [];
  readonly mouthNotice?: string;
  readonly #boundSmile: boolean;
  #elapsed = 0;
  #playing = false;
  #posture = '';
  #tilt = 0;
  #emotion = '';
  #authoredExpressions = new Set<string>();
  #restore = new Map<string, number>();
  #mouth: ReturnType<typeof glbMouth>;
  #speechFaces = new Map<string, (active: boolean) => void>();
  #blinkFaces = new Map<string, (active: boolean) => void>();
  #suppressed = new Set<string>();

  constructor(
    root: Group,
    bounds: Box3,
    vrm?: VRM,
    clip?: AnimationClip,
    mouth?: ReturnType<typeof glbMouth>,
    idle?: AnimationClip,
    fadeIdle = false,
  ) {
    this.#mouth = mouth;
    this.root = root;
    this.bounds = bounds;
    this.vrm = vrm;
    this.clip = clip;
    this.idle = idle;
    this.#fadeIdle = fadeIdle;
    this.mixer = new AnimationMixer(root);
    root.traverse((node) => {
      if (node instanceof SkinnedMesh) node.frustumCulled = false;
    });
    const manager = vrm?.expressionManager;
    const vowel = manager?.getExpression('aa');
    if (vrm && (!vowel || !boundExpression(vrm, 'aa'))) this.mouthNotice = '身体不支持语音嘴型。';
    else if (vowel) {
      const blink = manager?.getExpression('blink');
      for (const key of emotions) {
        const expression = manager?.getExpression(key);
        if (!expression) continue;
        if (expression.overrideMouth === 'none') {
          if (blink && expression.overrideBlink === 'none') {
            const protect = prepareBlinkFace(expression, blink, vowel);
            if (protect) this.#blinkFaces.set(key, protect);
          }
          continue;
        }
        const swap = prepareSpeechFace(expression, vowel);
        if (swap) this.#speechFaces.set(key, swap);
        else this.#suppressed.add(key);
      }
    }
    this.#boundSmile = Boolean(vrm && boundExpression(vrm, 'happy'));
    if (vrm && !this.#boundSmile) this.notices.push('身体未绑定笑容');
    if (!vrm && clip && !mouth) this.mouthNotice = '此作品的嘴型按原动作播放，不跟随语音。';
    for (const key of [...emotions, ...(manager?.mouthExpressionNames ?? [])]) {
      if (clip?.tracks.some((track) => track.name === manager?.getExpressionTrackName(key)))
        this.#authoredExpressions.add(key);
    }
  }

  get mouthSurfaces() {
    return this.#mouth?.surfaces;
  }

  get canSmile() {
    return (
      !!this.onFrame || (this.#boundSmile && !(this.#playing && this.#authoredExpressions.has('happy')))
    );
  }
  #setPlaying(value: boolean) {
    if (this.#playing === value) return;
    this.#playing = value;
    this.onMotionChange?.(value);
  }
  get playing() {
    return this.#playing;
  }
  setPosture(name: string) {
    this.#posture = name;
  }
  setEmotion(name: string) {
    this.#emotion = name;
  }
  play({ fromRest = false } = {}) {
    if (!this.clip) {
      this.onListen?.();
      if (this.onListen) this.#setPlaying(true);
      return;
    }
    const idle = this.idle && this.mixer.existingAction(this.idle);
    const listening = this.mixer.clipAction(this.clip);
    if (!fromRest && idle?.isRunning()) {
      // Blend from this frame, never from the next blink. Local preview
      // starts at the exact authored pose, including the first key.
      this.#mouth?.restore();
      idle.paused = true;
      idle.setEffectiveWeight(idle.getEffectiveWeight());
      // Three stores fade times as Float32. Rebase a long-running clock
      // after freezing the pose, without rewinding either action's phase.
      this.mixer.time = 0;
      listening.reset().crossFadeFrom(idle, Math.min(0.1, this.clip.duration / 4));
    } else {
      this.stop();
      listening.reset();
    }
    this.#setPlaying(true);
    listening.setLoop(LoopOnce, 1).play();
  }

  stop() {
    this.#mouth?.restore();
    this.mixer.stopAllAction();
    this.#setPlaying(false);
    this.#restore.clear();
    this.#elapsed = 0;
    this.vrm?.lookAt?.reset();
    this.update(0);
  }

  // An undefined sample means the author owns the mouth. Zero is an
  // actual pause within speech and therefore still owns the visemes.
  update(delta: number, mouth?: number) {
    const manager = this.vrm?.expressionManager;
    // Three skips writes on constant keyframe plateaus. Put back the raw
    // inputs before the next mixer step so an overlay never compounds.
    this.#mouth?.restore();
    for (const [key, weight] of this.#restore) manager?.setValue(key, weight);
    this.#restore.clear();
    this.#elapsed += delta;
    if (this.#playing && this.clip) {
      this.mixer.update(delta);
      if (!this.mixer.clipAction(this.clip).isRunning()) {
        this.mixer.stopAllAction();
        this.#setPlaying(false);
        this.#elapsed = 0;
      }
    } else if (this.idle && delta > 0) {
      const idle = this.mixer.clipAction(this.idle);
      if (!idle.isRunning()) {
        idle.reset().setEffectiveWeight(1).play();
        if (this.#fadeIdle) {
          this.mixer.time = 0;
          idle.fadeIn(Math.min(0.1, this.idle.duration / 4));
        }
      }
      this.mixer.update(delta);
    }
    const vrm = this.vrm;
    if (!vrm) {
      if (mouth !== undefined) this.#mouth?.apply(mouth);
      if (this.onFrame) this.#setPlaying(this.onFrame(delta, mouth ?? 0, this.#emotion));
      return;
    }
    if (!this.#playing) {
      const t = this.#elapsed;
      const lean = rests[this.#posture] ?? 0;
      this.#tilt += (lean - this.#tilt) * (1 - Math.exp(-delta * 4));
      vrm.humanoid.getNormalizedBoneNode('spine')!.rotation.x = this.#tilt + Math.sin(t * 1.8) * 0.014;
      manager?.setValue('blink', Math.max(0, 1 - Math.abs((t % 4.2) - 3.82) * 11));
    }
    // Give speech the mouth for the whole track, including pauses. Keep
    // authored upper-face curves and their native eyelid overrides intact.
    if (manager) {
      const blink = manager.getValue('blink') ?? 0;
      for (const key of emotions) {
        const authored = this.#playing && this.#authoredExpressions.has(key);
        const selected = this.#emotion === key;
        this.#speechFaces.get(key)?.(mouth !== undefined && (authored || selected));
        this.#blinkFaces.get(key)?.(selected && !authored);
        const conflict = mouth !== undefined && this.#suppressed.has(key);
        if (authored && !conflict) continue;
        const expression = manager.getExpression(key);
        if (!expression) continue;
        if (authored) this.#restore.set(key, expression.weight);
        let weight = authored ? expression.weight : selected ? (expression.isBinary ? 1 : 0.46) : 0;
        if (conflict && weight) {
          const note =
            key === 'happy' ? '笑容与嘴型无法分开，语音期间会暂停笑容' : '语音期间会暂停与嘴型冲突的表情';
          if (!this.notices.includes(note)) this.notices.push(note);
          weight = 0;
        } else if (!authored && expression.overrideBlink !== 'none' && blink) {
          weight *= expression.overrideBlink === 'block' ? 0 : 1 - blink;
        }
        manager.setValue(key, weight);
      }
      for (const key of manager.mouthExpressionNames) {
        const authored = this.#playing && this.#authoredExpressions.has(key);
        if (authored && mouth === undefined) continue;
        if (authored) this.#restore.set(key, manager.getValue(key) ?? 0);
        manager.setValue(key, key === 'aa' ? (mouth ?? 0) : 0);
      }
    }
    vrm.update(delta);
    vrm.scene.updateMatrixWorld(true);
  }

  dispose() {
    this.#mouth?.restore();
    for (const swap of this.#speechFaces.values()) swap(false);
    for (const protect of this.#blinkFaces.values()) protect(false);
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    VRMUtils.deepDispose(this.root);
  }
}
