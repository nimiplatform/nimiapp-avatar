import { MathUtils, Mesh } from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

type Control = 'jawOpen' | 'mouthClose';
type Binding = { weights: number[]; index: number; name: Control; authored?: number };

function bind(node: Mesh, names: unknown[], name: Control): Binding | undefined {
  const index = names.indexOf(name);
  const weights = node.morphTargetInfluences;
  const { geometry } = node;
  const base = geometry.attributes.position;
  const target = geometry.morphAttributes.position?.[index];
  // GLTFLoader collapses duplicate names and substitutes the base attribute
  // when a target omits POSITION. Neither is an independent mouth shape.
  if (
    names.lastIndexOf(name) !== index ||
    node.morphTargetDictionary?.[name] !== index ||
    !weights ||
    !geometry.morphTargetsRelative ||
    !target ||
    target === base
  )
    return;
  if (!Number.isFinite(weights[index]) || target.itemSize !== 3 || target.count !== base.count)
    throw new Error('二维作品的嘴型与基础网格不匹配');
  let moving = false;
  for (let i = 0; i < target.count; i++) {
    const x = target.getX(i),
      y = target.getY(i),
      z = target.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
      throw new Error('二维作品的嘴型包含无效位移');
    if (x !== 0 || y !== 0) moving = true;
  }
  if (moving) return { weights, index, name };
}

export function glbMouth({ scene, parser }: GLTF) {
  const bindings: Binding[] = [];
  const surfaces = new Set<Mesh>();
  let incomplete = false;
  scene.traverseVisible((node) => {
    if (!(node instanceof Mesh)) return;
    const source = parser.associations.get(node);
    if (source?.meshes == null) return;
    const names: unknown = parser.json.meshes[source.meshes].extras?.targetNames;
    if (!Array.isArray(names)) return;
    for (const key of ['jawOpen', 'mouthClose'] as const) {
      if (!names.includes(key)) continue;
      const shape = bind(node, names, key);
      if (shape) {
        bindings.push(shape);
        surfaces.add(node);
      } else incomplete = true;
    }
  });
  // The lips and mouth interior can be separate meshes. Do not drive
  // one while another is stuck on the baked animation.
  if (incomplete || !bindings.some((shape) => shape.name === 'jawOpen')) return;

  const lips = bindings.some((shape) => shape.name === 'mouthClose');
  return {
    surfaces,
    restore() {
      for (const shape of bindings) {
        if (shape.authored === undefined) continue;
        shape.weights[shape.index] = shape.authored;
        shape.authored = undefined;
      }
    },
    apply(open: number) {
      // The closed line and cavity may have different centres. Narrow
      // the line before opening the jaw, with a brief overlap so very
      // quiet speech never leaves a gap between the two shapes.
      const closed = 1 - MathUtils.smoothstep(open, 0, 0.1);
      const jaw = lips ? open * MathUtils.smoothstep(open, 0.07, 0.09) : open;
      for (const shape of bindings) {
        shape.authored = shape.weights[shape.index];
        shape.weights[shape.index] = shape.name === 'jawOpen' ? jaw : closed;
      }
    },
  };
}
