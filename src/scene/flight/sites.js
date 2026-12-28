import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { sequence } from './smoke.js';

/**
 * Where flights start and end: launch pads, landing zones, the drone ship and
 * Starbase's tower. Schematic: the overall sizes are about right and the layout
 * is simplified, which the page says. No insignia.
 *
 * Metres, +Y up, +X the way the rocket flies, ground at y = 0. Each builder
 * returns { group, mount, set(state) }: `mount` is how high the rocket's base
 * stands, `set` moves what moves.
 */

/** Real places, for how far apart two landings are. Degrees. */
export const PLACES = {
  'landing zone 1': [28.4858, -80.5444], 'landing zone 2': [28.4858, -80.5429],
  'landing zone 40': [28.5597, -80.5706], 'landing zone 4': [34.6330, -120.6155],
};

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/** A straight square bar from a to b. */
function bar(a, b, w) {
  const d = b.clone().sub(a);
  const g = new THREE.BoxGeometry(w, d.length(), w);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d.normalize()));
  return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

/** A square lattice tower standing on the origin. */
function truss(w, d, h, bays, beam, { diagonals = true } = {}) {
  const parts = [];
  const x = w / 2, z = d / 2;
  const corners = [[-x, -z], [x, -z], [x, z], [-x, z]];
  for (const [cx, cz] of corners) parts.push(new THREE.BoxGeometry(beam * 1.6, h, beam * 1.6).translate(cx, h / 2, cz));
  for (let k = 0; k < bays; k++) {
    const y0 = (k / bays) * h, y1 = ((k + 1) / bays) * h;
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % 4];
      parts.push(bar(V(ax, y1, az), V(bx, y1, bz), beam));
      if (diagonals) parts.push(k % 2 ? bar(V(ax, y0, az), V(bx, y1, bz), beam * 0.8) : bar(V(bx, y0, bz), V(ax, y1, az), beam * 0.8));
    }
  }
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

const box = (w, h, d, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const tube = (r, h, x = 0, y = 0, z = 0, seg = 24) => new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z);

/** Weathered concrete, with joints and a scorch in the middle. */
function concrete({ size = 1024, tone = 142, joints = 10, scorch = 0.6, rings = null } = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d');
  const rnd = sequence(77);
  x.fillStyle = `rgb(${tone},${tone - 2},${tone - 8})`;
  x.fillRect(0, 0, size, size);
  for (let i = 0; i < 1400; i++) {
    const r = 4 + rnd() * 60, a = rnd() * 0.05;
    x.fillStyle = rnd() < 0.5 ? `rgba(40,38,34,${a})` : `rgba(235,230,220,${a})`;
    x.beginPath();
    x.ellipse(rnd() * size, rnd() * size, r, r * (0.3 + rnd() * 0.7), rnd() * 3, 0, 7);
    x.fill();
  }
  x.strokeStyle = 'rgba(50,48,44,0.45)';
  x.lineWidth = Math.max(1, size / 700);
  for (let k = 1; k < joints; k++) {
    const p = (k / joints) * size;
    x.beginPath(); x.moveTo(p, 0); x.lineTo(p, size); x.moveTo(0, p); x.lineTo(size, p); x.stroke();
  }
  if (rings) {
    for (const [r, w, colour] of rings) {
      x.strokeStyle = colour;
      x.lineWidth = w * size;
      x.beginPath(); x.arc(size / 2, size / 2, r * size, 0, 7); x.stroke();
    }
  }
  if (scorch) {
    const g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.3);
    g.addColorStop(0, `rgba(18,16,14,${scorch})`);
    g.addColorStop(0.35, `rgba(24,22,20,${scorch * 0.6})`);
    g.addColorStop(1, 'rgba(30,28,26,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, size, size);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const matte = (color, rough = 0.85, metal = 0.1) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });

function solid(group, geometry, material, { cast = true, receive = true } = {}) {
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = cast;
  m.receiveShadow = receive;
  group.add(m);
  return m;
}
const merged = (parts) => { const g = mergeGeometries(parts); parts.forEach((p) => p.dispose()); return g; };

/** Slab laid on the ground, top face at `y`. */
function slab(group, w, d, material, { y = 0.12, x = 0, z = 0, round = false } = {}) {
  const geo = round ? new THREE.CircleGeometry(w / 2, 96) : new THREE.PlaneGeometry(w, d);
  const m = solid(group, geo.rotateX(-Math.PI / 2).translate(x, y, z), material, { cast: false });
  return m;
}

/** Red lights that blink on anything tall. */
function beacons(group, points) {
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.35, 0.2), toneMapped: false });
  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.45, 10, 8), mat, points.length);
  const m = new THREE.Matrix4();
  points.forEach(([x, y, z], i) => mesh.setMatrixAt(i, m.makeTranslation(x, y, z)));
  group.add(mesh);
  return (t) => { mesh.visible = ((t % 2.4) + 2.4) % 2.4 < 1.3; };
}

/** Lightning masts with their wires. */
function masts(group, places, h, material) {
  solid(group, merged(places.flatMap(([x, z]) => [
    truss(3.4, 3.4, h * 0.82, 12, 0.14).translate(x, 0, z), tube(0.13, h * 0.2, x, h * 0.91, z, 8),
  ])), material);
}

/** A Falcon pad: mount over a trench, the strongback that lays the rocket up, a tower and its masts. */
export function falconPad({ name = '', crew = false } = {}) {
  const g = new THREE.Group();
  const is39A = /39A/i.test(name);
  const mount = 4.2;
  const slabMat = new THREE.MeshStandardMaterial({ map: concrete({ scorch: 0.35 }), roughness: 0.95, metalness: 0 });
  const steel = matte(0x8d929a, 0.6, 0.5), white = matte(0xd9dce0, 0.6, 0.15), dark = matte(0x2b2d31, 0.8, 0.3);
  const rust = matte(0x59534d, 0.8, 0.35);

  slab(g, 128, 96, slabMat);
  slab(g, 300, 13, matte(0x54524c, 0.95), { x: -205, y: 0.09 });
  // The trench, and the mouth the exhaust comes out of, downrange.
  slab(g, 46, 13, matte(0x161412, 1), { x: 20, y: 0.16 });
  solid(g, merged([box(47, 2.4, 1.6, 20, 1.2, -7.2), box(47, 2.4, 1.6, 20, 1.2, 7.2)]), matte(0x97938a, 0.95));
  // The mount: a frame with a hole through it.
  solid(g, merged([
    box(13, 3.6, 3.4, 0, 1.9, -5), box(13, 3.6, 3.4, 0, 1.9, 5), box(3.4, 3.6, 6.8, -5, 1.9, 0),
    ...[0, 1, 2, 3].map((k) => { const a = (k / 4) * Math.PI * 2 + Math.PI / 4; return box(0.7, 1.7, 0.7, Math.cos(a) * 2.5, 4.3, Math.sin(a) * 2.5); }),
  ]), rust);

  // Strongback: hinged at the ground behind the rocket, holds it until the last seconds.
  const te = new THREE.Group();
  te.position.set(-6.2, 1.4, 0);
  const H = 53;
  solid(te, truss(2.8, 3.4, H, 14, 0.2), white);
  solid(te, merged([
    box(2.6, 1.0, 4.6, 2.2, 16, 0), box(2.6, 1.0, 4.6, 2.2, 34, 0), box(3.0, 1.2, 5.0, 2.2, 48.6, 0),
    tube(0.3, H, -1.7, H / 2, 0.9, 10), tube(0.24, H, -1.7, H / 2, -0.7, 10),
  ]), steel);
  g.add(te);

  const tops = [];
  if (is39A) {
    // The old Shuttle tower, much rebuilt: tall, dark, with the crew arm.
    solid(g, truss(12, 12, 78, 13, 0.5).translate(-26, 0, -20), dark);
    solid(g, merged([box(12.4, 70, 0.3, -26, 38, -13.9), box(0.3, 70, 12.4, -19.9, 38, -20), tube(0.9, 26, -26, 91, -20, 12)]), dark);
    tops.push([-26, 104.5, -20]);
  } else {
    masts(g, [[-34, -34], [34, -34], [34, 34], [-34, 34]], 92, steel);
    tops.push([-34, 92.5, -34], [34, 92.5, -34], [34, 92.5, 34], [-34, 92.5, 34]);
    if (crew) solid(g, truss(8, 8, 66, 12, 0.4).translate(-20, 0, -17), dark);
  }
  let arm = null;
  if (crew || is39A) {
    arm = new THREE.Group();
    arm.position.set(is39A ? -20 : -16, 62.5, is39A ? -14 : -13);
    solid(arm, box(3.0, 3.0, 17, 0, 0, 7.5), white);
    solid(arm, box(4.2, 3.6, 4.2, 0, 0, 16.5), white);
    g.add(arm);
  }
  // Water tower, tanks and the hangar down the road.
  solid(g, merged([
    truss(7, 7, 28, 6, 0.4).translate(-58, 0, 34), new THREE.SphereGeometry(6.4, 28, 18).scale(1, 0.72, 1).translate(-58, 31, 34),
    new THREE.SphereGeometry(8, 28, 18).translate(70, 9, -52), new THREE.SphereGeometry(5.5, 24, 16).translate(88, 6.5, -44),
    ...[0, 1, 2].map((k) => tube(1.8, 22, 0, 0, 0, 20).rotateZ(Math.PI / 2).translate(-66, 2.6, -44 - k * 5)),
    box(76, 19, 42, -290, 9.5, 0),
  ]), white);
  const blink = beacons(g, tops);

  return {
    group: g, mount, trench: [1, 0],
    set({ t }) {
      // Leans off a little before launch, then throws itself clear as the rocket goes.
      const lean = 0.022 + 0.5 * THREE.MathUtils.smoothstep(t, -0.4, 6.5);
      te.rotation.z = lean;
      if (arm) arm.rotation.y = -1.5; // swung away well before the count shown here
      blink(t);
    },
  };
}

/** Starbase: the launch mount, the tower and the arms that catch. */
export function starbasePad() {
  const g = new THREE.Group();
  const mount = 20;
  const slabMat = new THREE.MeshStandardMaterial({ map: concrete({ tone: 132, scorch: 0.3 }), roughness: 0.95, metalness: 0 });
  const steel = matte(0x7f848c, 0.6, 0.55), dark = matte(0x33363c, 0.75, 0.4), white = matte(0xd6d9de, 0.55, 0.2);
  slab(g, 190, 150, slabMat, { x: 6 });
  slab(g, 420, 14, matte(0x4b4a46, 0.95), { x: -300, y: 0.09 });
  slab(g, 17, 58, matte(0x141312, 1), { z: 0, y: 0.16 });

  // Mount: a thick steel table on legs, open in the middle, trench ramps either side.
  const ring = new THREE.Shape();
  ring.absarc(0, 0, 9.6, 0, Math.PI * 2);
  const hole = new THREE.Path();
  hole.absarc(0, 0, 5.1, 0, Math.PI * 2);
  ring.holes.push(hole);
  solid(g, new THREE.ExtrudeGeometry(ring, { depth: 4, bevelEnabled: false, curveSegments: 40 }).rotateX(-Math.PI / 2).translate(0, mount - 4.4, 0), dark);
  solid(g, merged([...Array(6)].map((_, k) => {
    const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
    return tube(1.1, mount - 4.4, Math.cos(a) * 8.2, (mount - 4.4) / 2, Math.sin(a) * 8.2, 16);
  })), steel);
  solid(g, merged([bar(V(-7, 0.5, 30), V(-7, 12, 8), 2.2), bar(V(7, 0.5, 30), V(7, 12, 8), 2.2), bar(V(-7, 0.5, -30), V(-7, 12, -8), 2.2), bar(V(7, 0.5, -30), V(7, 12, -8), 2.2)]), matte(0x8d8a82, 0.95));

  // The tower, about 146 m, and the carriage the arms ride on.
  const TX = -27, TH = 146;
  solid(g, truss(12, 12, TH, 18, 0.7).translate(TX, 0, 0), dark);
  solid(g, merged([box(0.4, TH * 0.96, 5, TX - 5.6, TH / 2, 0), box(9, 4, 9, TX, TH + 2, 0), box(3.2, TH * 0.9, 3.2, TX + 1, TH / 2, -2)]), steel);

  const carriage = new THREE.Group();
  carriage.position.x = TX + 6.4;
  solid(carriage, merged([box(2.4, 9, 15, 0.6, 0, 0), box(14, 1.4, 1.4, -6, 3.4, 7), box(14, 1.4, 1.4, -6, 3.4, -7)]), steel);
  const arms = [1, -1].map((s) => {
    const arm = new THREE.Group();
    arm.position.set(1.6, 0, s * 6.6);
    const L = 34;
    const parts = [];
    for (const y of [1.9, -1.9]) parts.push(box(L, 0.75, 1.1, L / 2, y, 0));
    for (let k = 0; k < 9; k++) {
      const x0 = (k / 9) * L, x1 = ((k + 1) / 9) * L;
      parts.push(k % 2 ? bar(V(x0, -1.9, 0), V(x1, 1.9, 0), 0.42) : bar(V(x0, 1.9, 0), V(x1, -1.9, 0), 0.42), box(0.4, 3.8, 0.4, x1, 0, 0));
    }
    parts.push(box(L * 0.62, 0.8, 0.9, L * 0.66, 2.5, -s * 0.9)); // the rail the catch pins come down on
    solid(arm, merged(parts), dark);
    carriage.add(arm);
    return { arm, s };
  });
  g.add(carriage);

  // The arm that fuels Ship, which swings back as it leaves.
  const qd = new THREE.Group();
  qd.position.set(TX + 6, mount + 74, 5.4);
  solid(qd, merged([box(16, 3.2, 2.4, 8, 0, 0), box(2, 5, 3, 16, 0, 0)]), steel);
  g.add(qd);

  // Tank farm.
  solid(g, merged([...Array(10)].map((_, k) => tube(4.5, 28, -78 - Math.floor(k / 5) * 12, 14, -44 + (k % 5) * 11, 32))), white);
  solid(g, merged([box(34, 12, 22, -70, 6, 62), ...[0, 1, 2].map((k) => new THREE.SphereGeometry(4.5, 24, 16).translate(-40 + k * 11, 5.4, 66))]), white);
  const blink = beacons(g, [[TX, TH + 5, 0], [TX - 6, TH * 0.5, 6]]);

  return {
    group: g, mount, trench: [0, 1],
    /** `armsY`: how high the arms are; `open`: 1 wide, 0 closed round the hull. */
    set({ t, armsY = 88, open = 1, fuelling = false }) {
      carriage.position.y = armsY;
      for (const { arm, s } of arms) arm.rotation.y = -s * (0.36 * open - 0.045);
      qd.rotation.y = fuelling ? -1.15 * THREE.MathUtils.smoothstep(t, -0.5, 5) : -1.15;
      blink(t);
    },
  };
}

/** A landing zone: one round concrete pad in the scrub. */
export function landingZone() {
  const g = new THREE.Group();
  const top = new THREE.MeshStandardMaterial({
    map: concrete({ tone: 128, joints: 12, scorch: 0.75, rings: [[0.47, 0.012, 'rgba(214,214,208,0.7)'], [0.235, 0.012, 'rgba(214,214,208,0.6)'], [0.12, 0.02, 'rgba(224,206,120,0.45)']] }),
    roughness: 0.95, metalness: 0,
  });
  slab(g, 116, 116, matte(0x6f6b62, 0.98), { round: true, y: 0.08 });
  slab(g, 86, 86, top, { round: true, y: 0.16 });
  slab(g, 130, 9, matte(0x5b5953, 0.95), { x: -108, y: 0.1 });
  solid(g, merged([0, 1, 2, 3].map((k) => { const a = (k / 4) * Math.PI * 2 + 0.4; return truss(1.4, 1.4, 17, 6, 0.1).translate(Math.cos(a) * 66, 0, Math.sin(a) * 66); })), matte(0x9a9ea6, 0.6, 0.5));
  return { group: g, mount: 0, trench: [1, 0], set() {} };
}

/** The drone ship: a flat barge about 91 by 52 metres, its deck a few metres up. */
export function droneShip() {
  const g = new THREE.Group();
  const deckY = 5.2;
  const hull = matte(0x23262b, 0.7, 0.4), shield = matte(0x3a3e45, 0.7, 0.4), steel = matte(0x8b9098, 0.6, 0.5);
  const top = new THREE.MeshStandardMaterial({
    map: concrete({ tone: 74, joints: 8, scorch: 0.55, rings: [[0.3, 0.011, 'rgba(210,210,206,0.8)'], [0.17, 0.011, 'rgba(210,210,206,0.65)'], [0.05, 0.03, 'rgba(222,200,96,0.5)']] }),
    roughness: 0.8, metalness: 0.25,
  });
  const ship = new THREE.Group();
  g.add(ship);
  solid(ship, merged([box(91, 7, 31, 0, deckY - 3.55, 0), box(64, 1.2, 52, 0, deckY - 0.7, 0)]), hull);
  slab(ship, 64, 52, top, { y: deckY });
  // Blast walls fore and aft, with the machinery behind them.
  solid(ship, merged([
    box(0.5, 5, 26, -33, deckY + 2.5, 0), box(0.5, 5, 26, 33, deckY + 2.5, 0),
    box(6, 2.8, 3, -39, deckY + 1.4, -6), box(6, 2.8, 3, -39, deckY + 1.4, 5), box(6, 2.8, 3, 39, deckY + 1.4, -4), box(5, 3.6, 6, 39, deckY + 1.8, 7),
  ]), shield);
  solid(ship, merged([[-41, -12], [-41, 12], [41, -12], [41, 12]].flatMap(([x, z]) => [
    tube(1.3, 4, x, deckY + 2, z, 16), tube(0.12, 9, x, deckY + 6, z, 8),
  ])), steel);
  return {
    group: g, mount: deckY, trench: [1, 0],
    set({ t }) {
      ship.position.y = Math.sin(t * 0.55) * 0.22;
      ship.rotation.set(Math.sin(t * 0.43) * 0.004, 0, Math.sin(t * 0.37 + 1) * 0.0035);
    },
  };
}
