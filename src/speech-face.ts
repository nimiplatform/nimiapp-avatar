import { Vector3 } from 'three';
import { VRMExpressionMorphTargetBind, type VRMExpression } from '@pixiv/three-vrm';

// A full-face expression may open the lips even when all vowel weights are
// zero. Names only locate candidates. Check the model's own displacements
// once, before using the eyebrow and eye targets in place of the full face.
export function prepareSpeechFace(expression: VRMExpression, vowel: VRMExpression) {
  const [full] = expression.binds;
  if (expression.binds.length !== 1 || !(full instanceof VRMExpressionMorphTargetBind)) return;
  const { primitives, index, weight } = full;
  const names = primitives[0]?.morphTargetDictionary;
  if (!names) return;
  const family = Object.keys(names).find((name) => names[name] === index);
  if (!family?.includes('_ALL_')) return;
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
