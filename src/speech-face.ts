import { Vector3 } from 'three';
import { VRMExpressionMorphTargetBind, type VRMExpression } from '@pixiv/three-vrm';

function faceBinding(expression: VRMExpression) {
  const [full] = expression.binds;
  if (expression.binds.length !== 1 || !(full instanceof VRMExpressionMorphTargetBind)) return;
  const { primitives, index } = full;
  const names = primitives[0]?.morphTargetDictionary;
  if (!names) return;
  const family = Object.keys(names).find((name) => names[name] === index);
  if (!family?.includes('_ALL_')) return;
  return { full, names, family };
}

// A full-face expression may open the lips even when all vowel weights are
// zero. Names only locate candidates. Check the model's own displacements
// once, before using the eyebrow and eye targets in place of the full face.
export function prepareSpeechFace(expression: VRMExpression, vowel: VRMExpression) {
  const face = faceBinding(expression);
  if (!face) return;
  const { full, names, family } = face;
  const { primitives, index, weight } = full;
  const parts = ['BRW', 'EYE', 'MTH'].map((part) => family.replace('_ALL_', '_' + part + '_'));
  const [brow, eyes, mouth] = parts.map((name) => names[name]);
  let hasUpper = false;
  let lipOverlap = 0;
  let upperOverlap = 0;
  const all = new Vector3(),
    b = new Vector3(),
    e = new Vector3(),
    m = new Vector3(),
    aa = new Vector3();
  for (const mesh of primitives) {
    const dictionary = mesh.morphTargetDictionary;
    const positions = mesh.geometry.morphAttributes.position;
    if (
      !mesh.geometry.morphTargetsRelative ||
      dictionary?.[family] !== index ||
      parts.some((name) => names[name] == null || dictionary[name] !== names[name])
    )
      return;
    const count = mesh.geometry.attributes.position.count;
    if (!positions || ![index, brow, eyes, mouth].every((i) => positions[i]?.count === count)) return;
    const vowelBind = vowel.binds.find(
      (bind) =>
        bind instanceof VRMExpressionMorphTargetBind && bind.weight > 0 && bind.primitives.includes(mesh),
    );
    const opening = vowelBind instanceof VRMExpressionMorphTargetBind && positions[vowelBind.index];
    for (let i = 0; i < count; i++) {
      b.fromBufferAttribute(positions[brow], i);
      e.fromBufferAttribute(positions[eyes], i);
      m.fromBufferAttribute(positions[mouth], i);
      all.fromBufferAttribute(positions[index], i).sub(b).sub(e).sub(m);
      // VRM coordinates are metres. Allow up to ten microns of rounding per axis.
      if (!(Math.max(Math.abs(all.x), Math.abs(all.y), Math.abs(all.z)) <= 1e-5)) return;
      const upper = b.lengthSq() > 1e-12 || e.lengthSq() > 1e-12;
      hasUpper ||= upper;
      const lip = m.lengthSq() > 1e-12;
      if (lip && upper) return;
      if (opening && (upper || lip)) {
        const amplitude = aa.fromBufferAttribute(opening, i).lengthSq();
        if (lip) lipOverlap += amplitude;
        else upperOverlap += amplitude;
      }
    }
  }
  // Swapping the names of two parts preserves their sum. The dominant
  // movement shared with the vowel must belong to the part we release.
  if (!hasUpper || !(lipOverlap > upperOverlap)) return;

  const upper = [brow, eyes].map(
    (index) => new VRMExpressionMorphTargetBind({ primitives, index, weight }),
  );
  const override = expression.overrideMouth;
  let attached = false;
  return (speaking: boolean) => {
    if (attached === speaking) return;
    attached = speaking;
    expression.clearAppliedWeight();
    for (const bind of speaking ? [full] : upper) expression.deleteBind(bind);
    for (const bind of speaking ? upper : [full]) expression.addBind(bind);
    expression.overrideMouth = speaking ? 'none' : override;
  };
}

// Some additive full-face expressions close the same lids as a blink even
// though the model declares no override. Use only a verified local target,
// so the smile's lips and brow stay in place throughout the blink.
export function prepareBlinkFace(expression: VRMExpression, blink: VRMExpression, vowel: VRMExpression) {
  const face = faceBinding(expression);
  if (!face) return;
  const { full, names, family } = face;
  const { primitives, index, weight } = full;
  const name = family.replace('_ALL_', '_EYE_');
  const eyes = names[name];
  if (eyes == null || eyes === index) return;
  const all = new Vector3(), eye = new Vector3(), lid = new Vector3();
  let matched = 0, other = 0, direction = 0;
  for (const mesh of primitives) {
    const positions = mesh.geometry.morphAttributes.position;
    const binding = blink.binds.find(
      (b) => b instanceof VRMExpressionMorphTargetBind && b.primitives.includes(mesh),
    );
    if (
      !positions ||
      !mesh.geometry.morphTargetsRelative ||
      mesh.morphTargetDictionary?.[family] !== index ||
      mesh.morphTargetDictionary[name] !== eyes ||
      !(binding instanceof VRMExpressionMorphTargetBind) ||
      binding.weight <= 0 ||
      binding.index === eyes ||
      ![eyes, index, binding.index].every((i) => positions[i]?.count === mesh.geometry.attributes.position.count)
    ) return;
    const aa = vowel.binds.find(
      (b) => b instanceof VRMExpressionMorphTargetBind && b.primitives.includes(mesh),
    );
    const mouth = aa instanceof VRMExpressionMorphTargetBind && positions[aa.index];
    if (aa instanceof VRMExpressionMorphTargetBind && aa.index === eyes) return;
    for (let i = 0; i < positions[eyes].count; i++) {
      const strength = eye.fromBufferAttribute(positions[eyes], i).lengthSq();
      if (strength <= 1e-12) continue;
      lid.fromBufferAttribute(positions[binding.index], i);
      const shared = lid.lengthSq() > 1e-12;
      if (!shared && mouth && all.fromBufferAttribute(mouth, i).lengthSq() > 1e-12) return;
      // The local shape must move mainly the same vertices, by the same
      // amount as the full expression (within ten microns), towards closure.
      if (shared && all.fromBufferAttribute(positions[index], i).distanceToSquared(eye) <= 1e-10)
        matched += strength;
      else other += strength;
      direction += eye.dot(lid);
    }
  }
  if (!(matched > other && direction > 0)) return;

  // Subtract only the eyelid component in the normal expression pass.
  // Its weight follows the actual blink, including binary models.
  const local = new VRMExpressionMorphTargetBind({ primitives, index: eyes, weight });
  const correction = {
    applyWeight: (value: number) => local.applyWeight(-value * blink.outputWeight),
    clearAppliedWeight: () => local.clearAppliedWeight(),
  };
  let attached = false;
  return (overlay: boolean) => {
    const active = overlay && blink.outputWeight > 0;
    if (attached === active) return;
    attached = active;
    if (active) expression.addBind(correction);
    else {
      correction.clearAppliedWeight();
      expression.deleteBind(correction);
    }
  };
}
