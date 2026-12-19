import {
  Box3,
  type BufferGeometry,
  CatmullRomCurve3,
  Color,
  Float32BufferAttribute,
  Group,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Performer } from './work.ts';

type Point = [number, number, number];
const vanilla = 0xffefd4,
  caramel = 0xf6ac61,
  ink = 0x452438;
const smooth = MathUtils.smoothstep;
const white = new Color(0xfff7e6);
const blush = new Color(0xff8c78);

// Work in joint space. The coat markings and contact shadows stay on
// the curved surface even as the cat turns its head in close-up.
function sculpt(geo: BufferGeometry, tint: number, shape?: (p: Vector3, color: Color, u: number) => void) {
  const { position, uv } = geo.attributes;
  const color = new Color(),
    p = new Vector3();
  const paint = new Float32BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    color.setHex(tint);
    p.fromBufferAttribute(position, i);
    shape?.(p, color, uv.getX(i));
    position.setXYZ(i, p.x, p.y, p.z);
    paint.setXYZ(i, color.r, color.g, color.b);
  }
  geo.setAttribute('color', paint);
  if (shape) geo.computeVertexNormals();
  return geo;
}

function oval(color: number, center: Point, scale: Point, tilt = 0, segments = 16) {
  return sculpt(new SphereGeometry(1, segments, segments * 0.625), color)
    .scale(...scale)
    .rotateZ(tilt)
    .translate(...center);
}

function curve(color: number, width: number, path: Point[], taper = false) {
  const center = new CatmullRomCurve3(path.map((p) => new Vector3(...p)));
  return sculpt(
    new TubeGeometry(center, 16, width, 7),
    color,
    taper
      ? (p, _, u) => {
          p.lerp(center.getPointAt(u), u * 0.83);
        }
      : undefined,
  );
}

function joint(parent: Group, x: number, y: number, z: number) {
  const node = new Group();
  parent.add(node);
  node.position.set(x, y, z);
  return node;
}

function headShape() {
  const amber = new Color(0xe8873a);
  return sculpt(new SphereGeometry(1, 100, 68), 0xffc779, (p, c) => {
    const x = Math.abs(p.x),
      y = p.y;
    const stripe = Math.min(Math.abs(x - 0.203 - 0.106 * y), x + 0.009);
    c.lerp(
      amber,
      0.74 *
        smooth(y - 0.78 * stripe, 0.39 - 0.087 * Math.cos(10 * x), 0.654) *
        (1 - smooth(stripe, 0.027, 0.142)),
    );
    const cheeks = 1 - smooth(y, -0.22, 0.23);
    const blaze = 1 - smooth(Math.hypot(x + 0.025, Math.max(y, 0) * 0.34), 0.072, 0.172);
    c.lerp(white, 0.86 * cheeks + (0.14 * (1 - y)) / 2);
    c.lerp(white, blaze);
    c.lerp(
      blush,
      0.81 * (1 - smooth(Math.hypot(x - 0.62, (y + 0.24) * 1.42), 0.022, 0.175)) * Math.max(p.z, 0),
    );
    c.multiplyScalar(0.86 + 0.14 * smooth(y, -1, -0.61));
    p.x *= 0.756 * (1 - 0.092 * y + 0.066 * Math.exp(-((y + 0.35) ** 2) * 12));
    p.y *= 0.605;
    p.z *= 0.576 * (1 - 0.14 * y);
  });
}

function earShape(side: number) {
  const peach = new Color(0xff947d);
  return sculpt(new SphereGeometry(1, 40, 34), caramel, (p, c) => {
    const { x, y, z } = p;
    const inset = smooth(z, 0.56, 0.7);
    c.lerp(white, smooth(z, 0.26, 0.54)).lerp(peach, inset);
    c.multiplyScalar(0.74 + 0.26 * smooth(y, -0.2, 0.75));
    p.x = x * 0.26 * (1 - 0.52 * y) + side * 0.119 * y;
    p.y = y * 0.344;
    p.z = z * 0.183 * (1 - 0.23 * y) - 0.064 * inset;
  });
}

function eyeShape() {
  const amber = new Color(0xbe6d38);
  const iris = sculpt(new SphereGeometry(1, 32, 22), 0x291c32, (p, c) => {
    c.lerp(amber, 0.91 * smooth(-p.y, 0.09, 0.98) * smooth(p.z, 0.13, 0.58));
  });
  const eye = mergeGeometries([
    iris.scale(0.102, 0.129, 0.049),
    oval(0xffffff, [-0.022, 0.047, 0.047], [0.033, 0.034, 0.013]),
    oval(0xffe5c8, [0.032, -0.055, 0.043], [0.013, 0.014, 0.01]),
  ]);

  // The shut eyelid arches toward the brow. Recess both glints as it closes.
  const lid = eye.attributes.position.clone();
  const tint = eye.attributes.color.clone();
  const lash = new Color(ink);
  for (let i = 0; i < lid.count; i++) {
    const x = lid.getX(i);
    lid.setY(i, lid.getY(i) * 0.104 + 0.035 - 0.064 * (x / 0.102) ** 2);
    if (i >= iris.attributes.position.count) lid.setZ(i, 0);
    tint.setXYZ(i, lash.r, lash.g, lash.b);
  }
  eye.morphAttributes.position = [lid];
  eye.morphAttributes.color = [tint];
  return eye;
}

function tailShape() {
  const path = new CatmullRomCurve3([
    new Vector3(0, 0, 0),
    new Vector3(0.346, 0.054, -0.04),
    new Vector3(0.474, 0.28, 0),
    new Vector3(0.462, 0.496, 0.04),
    new Vector3(0.3, 0.631, 0.052),
  ]);
  const band = new Color(0xdd752c);
  return sculpt(new TubeGeometry(path, 64, 0.119, 18), caramel, (p, c, u) => {
    if (u > 0.858) {
      const angle = (((u - 0.858) / 0.142) * Math.PI) / 2;
      p.sub(path.getPointAt(u))
        .multiplyScalar(Math.cos(angle))
        .add(path.getPointAt(0.858 + 0.142 * Math.sin(angle)));
    }
    c.lerp(band, 0.66 * smooth(Math.cos((u - 0.31) * 30), -0.1, 0.35));
    c.lerp(white, smooth(u, 0.756, 0.805));
    c.multiplyScalar(0.71 + 0.29 * smooth(u, 0.09, 0.46));
  });
}

// A companion drawn by this App only when the user selected its own body.
export function createCat() {
  const root = new Group();
  const chest = joint(root, 0, 0, 0);
  const head = joint(chest, 0, 0.409, 0);
  const soft = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  const gloss = new MeshStandardMaterial({ vertexColors: true, roughness: 0.34 });

  // One draw per rigid set of details. Only articulated parts move separately.
  function add(parent: Group, parts: BufferGeometry[], material = soft) {
    const mesh = new Mesh(parts.length === 1 ? parts[0] : mergeGeometries(parts), material);
    parent.add(mesh);
    return mesh;
  }

  const torso = sculpt(new SphereGeometry(1, 40, 26), caramel, (p, c) => {
    const bib = 1 - smooth(Math.abs(p.x) + 0.18 * p.y, 0.48, 0.74);
    if (p.z > 0) c.lerp(white, bib);
    c.multiplyScalar(1 - 0.53 * smooth(p.y, 0.065, 0.4) - 0.21 * smooth(-p.y, 0.48, 0.94));
    p.x *= 0.48 * (1 - 0.18 * p.y);
  });
  add(chest, [torso.scale(1, 0.634, 0.455).translate(0, -0.455, 0)]);
  const paws: BufferGeometry[] = [];
  const face = [headShape()];
  const lips = joint(head, 0, -0.207, 0.594);
  const smileLines: BufferGeometry[] = [];
  const eyeGeometry = eyeShape();
  const sides = [-1, 1].map((side) => {
    const ear = joint(head, 0.459 * side, 0.415, -0.018);
    ear.name = side > 0 ? 'leftEar' : 'rightEar';
    add(ear, [earShape(side)]);
    const eye = add(head, [eyeGeometry], gloss);
    eye.name = side > 0 ? 'leftEye' : 'rightEye';
    eye.position.set(0.268 * side, -0.055, 0.549);
    eye.rotation.y = side * 0.365;
    const brow = joint(head, side * 0.276, 0.143, 0.517);
    brow.rotation.y = side * 0.36;
    add(brow, [
      sculpt(new SphereGeometry(1, 20, 12), 0xb86c47, (p) => {
        p.y += 1.19 * (1 - p.x * p.x);
      }).scale(0.064, 0.014, 0.012),
    ]);

    smileLines.push(
      curve(ink, 0.012, [
        [0, 0.006, 0],
        [side * 0.04, -0.023, 0],
        [side * 0.083, -0.025, -0.005],
        [side * 0.112, 0.01, -0.008],
      ]),
      oval(ink, [side * 0.112, 0.01, -0.008], [0.012, 0.012, 0.012]),
    );
    face.push(
      curve(
        0x915536,
        0.009,
        [
          [side * 0.581, -0.189, 0.407],
          [side * 0.715, -0.149, 0.374],
          [side * 0.859, -0.15, 0.347],
        ],
        true,
      ),
      curve(
        0x915536,
        0.009,
        [
          [side * 0.598, -0.226, 0.384],
          [side * 0.73, -0.228, 0.329],
          [side * 0.838, -0.264, 0.297],
        ],
        true,
      ),
      oval(0xbb7854, [side * 0.181, -0.193, 0.551], [0.011, 0.011, 0.014]),
      oval(0xbb7854, [side * 0.22, -0.22, 0.54], [0.01, 0.01, 0.013]),
    );
    paws.push(
      oval(0xf7b76c, [side * 0.406, -0.798, -0.084], [0.211, 0.3, 0.31], side * -0.37, 26),
      oval(vanilla, [side * 0.454, -0.99, 0.042], [0.174, 0.136, 0.236], 0, 22),
      sculpt(new SphereGeometry(1, 24, 18), 0xffdaa6, (p, c) => {
        c.multiplyScalar(1 - 0.41 * smooth(p.y, 0.21, 0.78));
      })
        .scale(0.15, 0.393, 0.173)
        .rotateZ(-side * 0.124)
        .translate(side * 0.256, -0.671, 0.268),
      oval(0xfff7e8, [side * 0.215, -0.979, 0.385], [0.182, 0.152, 0.204], 0, 28),
    );
    for (const dx of [-0.046, 0.046]) {
      const x = side * 0.215 + dx;
      paws.push(
        curve(0xe8b280, 0.006, [
          [x, -1.057, 0.536],
          [x, -1.036, 0.576],
          [x, -0.995, 0.581],
        ]),
      );
    }
    return { eye, ear, brow, side };
  });
  add(root, paws);
  const nose = sculpt(new SphereGeometry(1, 24, 16), 0x783c48, (p) => {
    p.x *= 1 + 0.43 * p.y;
  });
  face.push(nose.scale(0.054, 0.037, 0.035).translate(0, -0.169, 0.595));
  add(head, face);
  add(lips, smileLines);
  const mouth = joint(head, 0, -0.217, 0.58);
  mouth.name = 'mouth';
  add(mouth, [
    oval(ink, [0, -0.054, 0], [0.079, 0.077, 0.017]),
    oval(0xff8a86, [0, -0.097, 0.015], [0.054, 0.028, 0.008]),
  ]);

  const scarf = joint(chest, 0, -0.17, 0);
  function fold(y: number, z: number, tint: number, roll: number) {
    return sculpt(new TorusGeometry(0.414, 0.098, 16, 52), tint, (p, c) => {
      c.multiplyScalar(0.67 + 0.33 * smooth(p.z, -0.078, 0.071));
      p.z += 0.061 * p.y + 0.027 * p.x * p.y;
    })
      .rotateX(Math.PI / 2)
      .rotateZ(roll)
      .translate(0, y, z);
  }
  add(scarf, [
    fold(0.045, 0, 0x955ddd, -0.076),
    fold(-0.073, 0.018, 0x7845bb, 0.106),
    oval(0x955ddd, [-0.502, -0.203, 0.284], [0.108, 0.234, 0.054], -0.44, 24),
    oval(0x7144ad, [-0.523, -0.145, 0.277], [0.231, 0.105, 0.062], 0.37, 24),
    sculpt(new SphereGeometry(1, 28, 18), 0xaa78ef, (p, c) => {
      p.x *= 1 + 0.24 * p.z * p.y;
      c.multiplyScalar(0.66 + 0.34 * smooth(p.y, -0.76, 0.6));
    })
      .scale(0.116, 0.136, 0.103)
      .rotateZ(-0.44)
      .translate(-0.423, -0.103, 0.411),
  ]);
  const bell = joint(scarf, 0, -0.147, 0.521);
  add(
    bell,
    [
      sculpt(new SphereGeometry(1, 32, 24), 0xffb126, (p, c) => {
        c.multiplyScalar(0.68 + 0.32 * smooth(p.y, -0.2, 0.64));
      })
        .scale(0.117, 0.119, 0.111)
        .translate(0, -0.106, 0),
      sculpt(new TorusGeometry(0.111, 0.013, 8, 28), 0xffcf4e)
        .rotateX(Math.PI / 2)
        .translate(0, -0.092, 0),
      oval(0x7c391f, [0, -0.14, 0.109], [0.024, 0.024, 0.009]),
      curve(0x7c391f, 0.007, [
        [0, -0.14, 0.109],
        [0, -0.184, 0.084],
        [0, -0.219, 0.037],
      ]),
      oval(0xfff1af, [-0.046, -0.045, 0.086], [0.021, 0.015, 0.009], 0.5),
    ],
    gloss,
  );
  const tail = joint(root, 0.345, -0.838, -0.318);
  add(tail, [tailShape()]);

  let time = 0,
    listening = 0,
    smile = 0;
  const bounds = new Box3().setFromObject(root, true);
  // Include the highest listening ear and the outer arc of the moving tail.
  bounds.expandByScalar(0.036);
  bounds.max.y += 0.145;
  bounds.max.x += 0.035;
  const actor = new Performer(root, bounds);
  const listenDuration = 1.8;
  actor.portraitBounds = new Box3(
    new Vector3(-0.82, -0.72, bounds.min.z),
    new Vector3(0.82, 1.36, bounds.max.z),
  );
  actor.onListen = () => {
    listening = listenDuration;
  };
  actor.onFrame = (delta, open, emotion) => {
    // stop() evaluates the resting pose with zero delta. The first frame can
    // also have zero delta immediately after play().
    if (!delta && !actor.playing) listening = 0;
    time += delta;
    listening = Math.max(0, listening - delta);
    const age = listenDuration - listening;
    const lean = smooth(age, 0, 0.5) * smooth(listening, 0, 0.54);
    const nod = Math.sin(2 * Math.PI * age) * Math.sin((Math.PI * age) / listenDuration);
    const breath = Math.sin(time * 2);
    const target = emotion === 'happy' ? 1 : 0;
    smile += (target - smile) * (delta ? 1 - Math.exp(-delta * 12) : 1);
    const blink = 1 - smooth(Math.abs((time % 4.3) - 3.63), 0.032, 0.146);
    const talk = MathUtils.clamp(open, 0, 1);
    chest.position.y = 0.015 * breath;
    chest.scale.x = 1 + 0.012 * breath;
    head.rotation.z = 0.027 * Math.sin(time * 1.26) + 0.193 * lean;
    head.rotation.x = 0.017 * Math.sin(time * 2.1) + 0.106 * nod - 0.046 * smile;
    head.rotation.y = 0.051 * Math.sin(time * 0.89) + 0.119 * lean;
    head.position.y = 0.409 + 0.011 * breath + 0.018 * lean + 0.009 * smile;
    for (const { eye, ear, brow, side } of sides) {
      const twitch = Math.exp(-(((time % 5.5) - (side === 1 ? 2.25 : 2.5)) ** 2) * 65);
      ear.rotation.z = side * (0.12 * lean - 0.158 * twitch + 0.09 * nod);
      eye.morphTargetInfluences![0] = Math.max(blink, smile);
      brow.rotation.z = -side * (0.1 + 0.13 * lean);
      brow.position.y = 0.143 + 0.03 * lean + 0.017 * smile;
    }
    tail.rotation.z = 0.12 * Math.sin(time * 1.7) - 0.061 * lean;
    scarf.rotation.z = 0.031 * Math.sin(time * 1.3) + 0.064 * lean;
    bell.rotation.z = 0.045 * Math.sin(time * 1.23) + 0.21 * nod;
    lips.scale.set(1 + 0.22 * smile, 1 + 0.67 * smile, 1);
    mouth.scale.x = 0.97 + 0.27 * smile;
    mouth.scale.y = Math.sqrt(talk);
    mouth.visible = talk > 0;
    return listening > 0;
  };
  actor.update(0);
  return actor;
}
