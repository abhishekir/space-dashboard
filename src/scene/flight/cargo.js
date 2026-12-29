import * as THREE from 'three';
import { createRoman } from '../models.js';
import { finishes, Assembly, box, softBox, rod, dishAt } from '../craftKit.js';
import { sequence } from './smoke.js';

/**
 * What rides on top, in metres, standing on its base at y = 0. Roman is the
 * telescope tab's own model, folded. The others are generic: nobody publishes what most
 * payloads look like, and the page says these are stand-ins.
 *
 * `userData.release(tau, stage)` puts it where it is `tau` seconds after letting
 * go (0 or less: still attached).
 */

const THROW = 0.55; // m/s: springs give a payload about a walking pace

/** A stack of flat satellites: they leave together, then drift apart. */
function flatStack() {
  const g = new THREE.Group();
  const f = finishes();
  const rnd = sequence(41);
  const N = 22, thick = 0.27;
  const make = () => {
    const a = new Assembly();
    a.add(f.metal, softBox(4.0, 0.14, 2.7, 0.04, 0, 0, 0));
    a.add(f.white, [box(1.75, 0.05, 1.15, -0.95, 0.09, 0.66), box(1.75, 0.05, 1.15, 0.95, 0.09, 0.66)]);
    a.add(f.dark, [box(1.3, 0.07, 1.0, -1.1, 0.09, -0.65)]);
    a.add(f.whiteBlanket, [box(1.9, 0.06, 1.0, 0.75, 0.1, -0.65)]);
    a.add(f.cellsBlue, box(3.8, 0.03, 2.5, 0, -0.09, 0));
    return a.build(1);
  };
  const first = make();
  const sats = Array.from({ length: N }, (_, k) => {
    const s = k ? first.clone() : first;
    s.position.y = 0.2 + k * thick;
    s.userData = {
      home: s.position.y,
      push: new THREE.Vector3((rnd() - 0.5) * 0.10, (k / N - 0.4) * 0.16 + rnd() * 0.03, (rnd() - 0.5) * 0.10),
      spin: new THREE.Vector3((rnd() - 0.5) * 0.05, (rnd() - 0.5) * 0.07, (rnd() - 0.5) * 0.05),
    };
    g.add(s);
    return s;
  });
  // The rods that hold the stack down, which go their own way.
  const rail = new THREE.CylinderGeometry(0.05, 0.05, N * thick + 0.3, 10).translate(0, (N * thick) / 2, 0);
  const rails = [[-1.9, 1.4], [1.9, 1.4], [-1.9, -1.4], [1.9, -1.4]].map(([x, z]) => {
    const r = new THREE.Mesh(rail, f.metal);
    r.position.set(x, 0, z);
    r.userData = { x, z };
    g.add(r);
    return r;
  });
  g.userData.release = (tau) => {
    const x = Math.max(0, tau);
    g.position.y = 0;
    for (const s of sats) {
      const { home, push, spin } = s.userData;
      const apart = Math.max(0, x - 1);
      s.position.set(push.x * apart, home + THROW * x + push.y * apart, push.z * apart);
      s.rotation.set(0.03 * x + spin.x * apart, spin.y * apart, spin.z * apart);
    }
    for (const r of rails) {
      const { x: rx, z: rz } = r.userData;
      const k = Math.min(x, 40);
      r.position.set(rx * (1 + k * 0.35), THROW * 0.4 * k, rz * (1 + k * 0.35));
      r.rotation.set(rz * k * 0.14, 0, -rx * k * 0.14);
    }
  };
  g.userData.size = 7;
  return g;
}

/** A plain communications satellite: foil body, folded wings that open once it is clear. */
function satellite() {
  const g = new THREE.Group();
  const f = finishes();
  const bus = new Assembly();
  bus.add(f.gold, softBox(2.3, 3.6, 2.1, 0.05, 0, 2.3, 0));
  bus.add(f.radiator, [box(0.04, 3.0, 1.7, 1.17, 2.35, 0), box(0.04, 3.0, 1.7, -1.17, 2.35, 0)]);
  bus.add(f.dark, [box(1.5, 0.3, 1.5, 0, 0.35, 0)]);
  bus.add(f.white, [dishAt(new THREE.Vector3(0, 4.5, 0), new THREE.Vector3(0, 1, 0.1).normalize(), 0.75, 0.26), dishAt(new THREE.Vector3(0.0, 3.2, 1.35), new THREE.Vector3(0, 0.35, 1).normalize(), 0.62, 0.2)]);
  bus.add(f.metal, [rod(new THREE.Vector3(0, 4.1, 0), new THREE.Vector3(0, 4.7, 0), 0.05), rod(new THREE.Vector3(0.6, 4.1, -0.6), new THREE.Vector3(0.6, 5.2, -0.7), 0.03)]);
  const body = bus.build(1);
  body.position.y = 2.6;
  g.add(body);
  const wings = [];
  const panel = new Assembly();
  panel.add(f.cellsBlue, box(0.03, 3.0, 1.9, 0, 0, 0));
  panel.add(f.metal, [box(0.04, 3.05, 0.05, 0, 0, 0.96), box(0.04, 3.05, 0.05, 0, 0, -0.96), box(0.04, 0.05, 1.95, 0, 1.52, 0), box(0.04, 0.05, 1.95, 0, -1.52, 0)]);
  const sheet = panel.build(1);
  for (const s of [1, -1]) {
    // Three panels hinged like a map, along ±Z.
    let parent = new THREE.Group();
    parent.position.set(0, 2.4, s * 1.12);
    g.add(parent);
    const chain = [];
    for (let k = 0; k < 3; k++) {
      const hinge = new THREE.Group();
      if (k) hinge.position.z = s * 1.95;
      const p = sheet.clone();
      p.position.z = s * 0.98;
      hinge.add(p);
      parent.add(hinge);
      chain.push(hinge);
      parent = hinge;
    }
    wings.push({ s, chain });
  }
  g.userData.release = (tau) => {
    const x = Math.max(0, tau);
    g.position.y = THROW * x;
    g.rotation.y = x * 0.02;
    const open = THREE.MathUtils.smoothstep(x, 22, 62);
    for (const { s, chain } of wings) {
      chain.forEach((h, k) => {
        const folded = k === 0 ? Math.PI / 2 : (k % 2 ? -Math.PI : Math.PI) * 0.985;
        h.rotation.y = s * folded * (1 - open);
      });
    }
  };
  g.userData.size = 5;
  return g;
}

function roman() {
  const g = new THREE.Group();
  const model = createRoman({ folded: true });
  model.scale.setScalar(1);
  // Built nose along +X; here it stands on its tail.
  model.rotation.z = Math.PI / 2;
  const b = new THREE.Box3().setFromObject(model);
  model.position.y = -b.min.y;
  g.add(model);
  g.userData.release = (tau) => { g.position.y = THROW * Math.max(0, tau); g.rotation.y = Math.max(0, tau) * 0.008; };
  g.userData.size = b.max.y - b.min.y;
  g.userData.width = Math.max(b.max.x - b.min.x, b.max.z - b.min.z);
  return g;
}

/** What stands inside a Falcon's fairing for this flight. */
export function cargoFor(payload) {
  if (payload === 'starlinks') return flatStack();
  if (payload === 'roman') return roman();
  return payload === 'dragon' ? null : satellite();
}

/** Satellites leaving Starship's slot, one after another, `every` seconds. */
export function slotSatellites({ y, radius }, { count = 26, every = 6 } = {}) {
  const f = finishes();
  const a = new Assembly();
  a.add(f.metal, softBox(6.2, 0.2, 2.9, 0.05));
  a.add(f.cellsBlack, box(6.0, 0.03, 2.7, 0, -0.12, 0));
  a.add(f.dark, [box(5.4, 0.05, 1.0, 0, 0.12, 0.75), box(1.6, 0.08, 1.1, -1.9, 0.12, -0.7)]);
  a.add(f.whiteBlanket, box(1.2, 0.07, 1.0, 1.8, 0.13, -0.7));
  const first = a.build(1);
  const g = new THREE.Group();
  const rnd = sequence(63);
  const sats = Array.from({ length: count }, (_, k) => {
    const s = k ? first.clone() : first;
    s.userData = { start: k * every, sx: (rnd() - 0.5) * 0.02, sz: (rnd() - 0.5) * 0.03, dy: (rnd() - 0.5) * 0.06 };
    g.add(s);
    return s;
  });
  g.userData.every = every;
  const period = count * every;
  /** `tau`: seconds since the first one started out. Leeward is −Z. */
  g.userData.release = (tau) => {
    for (const s of sats) {
      let x = tau - s.userData.start;
      // Recycle only the farthest satellite back into the bay once a full
      // batch has left, so the deployed train never pops as a group.
      if (tau >= period) x = ((x % period) + period) % period;
      s.visible = x > -every && x < period - every;
      if (!s.visible) continue;
      // Pushed out along the rails at 1.6 m/s, and free from then on.
      const out = 1.6 * Math.max(0, x);
      const free = Math.max(0, x - 3.4);
      s.position.set(0, y + s.userData.dy * free, radius - 7.6 - out);
      s.rotation.set(s.userData.sx * free, 0, s.userData.sz * free);
    }
  };
  return g;
}
