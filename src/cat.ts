import {
  Box3,
  CatmullRomCurve3,
  ConeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from 'three';
import { Performer } from './work.ts';

function shape(
  parent: Group,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
) {
  const part = new Mesh(
    new SphereGeometry(1, 40, 28),
    new MeshStandardMaterial({ color, roughness: 0.75 }),
  );
  part.position.set(x, y, z);
  part.scale.set(w, h, d);
  parent.add(part);
  return part;
}

// A companion drawn by this App only when the user selected its own body.
export function createCat() {
  const root = new Group();
  const head = new Group(),
    body = new Group(),
    tail = new Group();
  root.add(body);
  body.add(head, tail);
  head.position.set(0, 0.48, 0);
  const fur = 0xffe4bf,
    cream = 0xfff6e4,
    ink = 0x362a4c,
    rose = 0xfa8876,
    scarf = 0x895dd9;
  shape(body, fur, 0, -0.4, 0, 0.52, 0.67, 0.44);
  shape(body, cream, 0, -0.43, 0.13, 0.42, 0.56, 0.36);
  shape(head, fur, 0, 0, 0, 0.76, 0.62, 0.55);
  shape(head, cream, 0, -0.2, 0.32, 0.57, 0.36, 0.28);
  const eyes: Group[] = [];
  for (const side of [-1, 1]) {
    const ear = new Group();
    ear.position.set(side * 0.48, 0.46, 0);
    ear.rotation.z = -side * 0.42;
    head.add(ear);
    ear.add(new Mesh(new ConeGeometry(0.29, 0.72, 32), new MeshStandardMaterial({ color: fur })));
    const inner = new Mesh(new ConeGeometry(0.19, 0.51, 32), new MeshStandardMaterial({ color: rose }));
    inner.position.set(0, -0.008, 0.1);
    ear.add(inner);
    shape(head, rose, side * 0.43, -0.14, 0.486, 0.098, 0.053, 0.028);
    const eye = new Group();
    eye.position.set(side * 0.26, 0, 0.55);
    head.add(eye);
    shape(eye, ink, 0, 0, 0, 0.071, 0.1, 0.045);
    shape(eye, 0xffffff, -0.012, 0.036, 0.041, 0.024, 0.024, 0.012);
    eyes.push(eye);
    shape(body, cream, side * 0.26, -0.98, 0.15, 0.23, 0.15, 0.24);
    shape(body, fur, side * 0.42, -0.51, 0.28, 0.14, 0.29, 0.15).rotation.z = side * -0.24;
    shape(body, cream, side * 0.38, -0.69, 0.31, 0.139, 0.14, 0.135);
  }
  shape(head, 0x8a4152, 0, -0.142, 0.62, 0.064, 0.036, 0.043);
  const mouth = shape(head, 0x592b53, 0, -0.245, 0.61, 0.063, 0.01, 0.025);
  const collar = new Mesh(
    new TorusGeometry(0.465, 0.093, 24, 64),
    new MeshStandardMaterial({ color: scarf }),
  );
  collar.rotation.x = Math.PI / 2;
  collar.position.y = -0.149;
  body.add(collar);
  shape(body, 0xf4aa34, 0, -0.252, 0.54, 0.099, 0.099, 0.084);
  tail.position.set(0.28, -0.71, -0.23);
  tail.add(
    new Mesh(
      new TubeGeometry(
        new CatmullRomCurve3([
          new Vector3(0, 0, 0),
          new Vector3(0.42, 0.09, 0),
          new Vector3(0.55, 0.4, 0),
          new Vector3(0.47, 0.61, 0),
        ]),
        40,
        0.102,
        24,
        false,
      ),
      new MeshStandardMaterial({ color: fur }),
    ),
  );
  shape(tail, cream, 0.47, 0.61, 0, 0.11, 0.15, 0.11);
  const actor = new Performer(root, new Box3().setFromObject(root));
  let time = 0;
  let listening = 0;
  actor.onListen = () => {
    listening = 1.8;
  };
  actor.onFrame = (delta, open, emotion) => {
    if (!delta) listening = 0;
    time += delta;
    listening = Math.max(0, listening - delta);
    const lean = Math.sin((Math.PI * listening) / 1.8);
    head.rotation.z = Math.sin(time * 1.2) * 0.038 + lean * 0.25;
    head.rotation.x = Math.sin(time * 1.6) * 0.036 + lean * 0.1;
    tail.rotation.z = Math.sin(time * 2.6) * 0.16;
    body.position.y = 0.015 * Math.sin(time * 2);
    mouth.scale.y = 0.014 + 0.07 * open;
    mouth.scale.x = emotion === 'happy' ? 0.093 : 0.063;
    for (const eye of eyes) eye.scale.y = Math.max(0.09, Math.min(1, Math.abs((time % 4.5) - 3.8) * 10));
    return listening > 0;
  };
  return actor;
}
