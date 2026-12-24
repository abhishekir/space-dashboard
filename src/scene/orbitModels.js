import * as THREE from 'three';
import { strut, dish, CRAFT_SCALE } from './models.js';

/**
 * Models for the Earth-orbit scene: Hubble, Chandra, TESS and Fermi.
 *
 * Built in metres and simplified to what reads at this size, in the same body
 * frame as models.js so one helper orients any of them:
 *   +X  boresight — the direction the telescope looks
 *   −Y  the face that turns to the Sun (solar-array cell side)
 *   +Z  completes the right-handed set
 *
 * Only overall proportions are meant; nothing on the page reads a dimension off
 * these. All four share one scale (ORBIT_CRAFT_SCALE), so they are drawn at
 * their true size relative to each other — Chandra really is about five times
 * the length of TESS — and all vastly larger than true scale relative to
 * Earth. The location cards state the factor.
 */

/** Scene units per metre: the one scale every telescope shares (models.js). */
export const ORBIT_CRAFT_SCALE = CRAFT_SCALE;
/** How many times true size the models are drawn: units/metre × metres/unit. */
export const ORBIT_CRAFT_EXAGGERATION = ORBIT_CRAFT_SCALE * 1e6;

const std = (o) => new THREE.MeshStandardMaterial(o);
const along = (geo) => geo.rotateZ(-Math.PI / 2); // cylinder axis Y -> X

const cellMat = () => std({ color: 0x1c2a58, metalness: 0.4, roughness: 0.35, side: THREE.DoubleSide });
const frameMat = () => std({ color: 0x5c6070, metalness: 0.6, roughness: 0.5 });

/** A solar-array wing in the X–Z plane, cells facing −Y, root at `root`, extending along ±Z. */
function wing(root, side, length, width, mat, frame) {
  const g = new THREE.Group();
  const panel = new THREE.Mesh(new THREE.BoxGeometry(width, 0.05, length), mat);
  panel.position.set(root.x, root.y, root.z + side * length / 2);
  g.add(panel);
  // Cell grid lines, so the wing reads as an array and not a slab.
  const ribs = Math.max(2, Math.round(length / 1.2));
  for (let k = 1; k < ribs; k++) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(width * 1.01, 0.06, 0.04), frame);
    rib.position.set(root.x, root.y, root.z + side * (k / ribs) * length);
    g.add(rib);
  }
  return g;
}

/**
 * An aperture door: a disc hung by its rim, so turning the group about Z swings
 * it on its hinge. Shut, it stands across the tube (normal +X), reaching from
 * the hinge toward +Y. Placed by its centre instead, both doors floated free of
 * the rim they are hinged to.
 */
function lid(radius, material) {
  const g = new THREE.Group();
  const disc = new THREE.Mesh(along(new THREE.CylinderGeometry(radius, radius, 0.07, 48)), material);
  disc.position.y = radius;
  g.add(disc);
  return g;
}

/* ------------------------------------------------------------------ *
 * Hubble
 * ------------------------------------------------------------------ */

/**
 * Hubble Space Telescope: 13.2 m long, 4.2 m across the aft shroud, a 2.4 m
 * primary. Aluminised-blanket silver, aperture door open at the front, the two
 * rigid solar-array wings fitted in 2002 on masts either side, high-gain
 * antennas on booms.
 */
export function createHubble() {
  const g = new THREE.Group();
  // Less metallic than the real blankets: a near-mirror here reflects mostly
  // black sky and renders as dark grey.
  const foil = std({ color: 0xe3e6ec, metalness: 0.5, roughness: 0.38 });
  const black = std({ color: 0x0b0c10, metalness: 0.2, roughness: 0.9, side: THREE.BackSide });
  const frame = frameMat();

  // Aft shroud and equipment section, then the narrower forward light shield.
  const aft = new THREE.Mesh(along(new THREE.CylinderGeometry(2.1, 2.1, 5.6, 48)), foil);
  aft.position.x = 2.8;
  g.add(aft);
  const fwd = new THREE.Mesh(along(new THREE.CylinderGeometry(1.55, 1.55, 7.6, 48, 1, true)), foil);
  fwd.material = foil.clone();
  fwd.material.side = THREE.DoubleSide;
  fwd.position.x = 5.6 + 3.8;
  g.add(fwd);
  const baffle = new THREE.Mesh(along(new THREE.CylinderGeometry(1.52, 1.52, 7.6, 48, 1, true)), black);
  baffle.position.copy(fwd.position);
  g.add(baffle);
  // Step between the two sections.
  const collar = new THREE.Mesh(along(new THREE.CylinderGeometry(1.55, 2.1, 0.35, 48)), foil);
  collar.position.x = 5.6 + 0.17;
  g.add(collar);

  // Aperture door, hinged on the rim and swung open.
  const door = lid(1.6, foil);
  door.position.set(13.2, 0, 1.55);
  door.rotation.set(-Math.PI / 2, 0, 0); // hinge line across the rim
  door.rotateZ(-1.9);
  g.add(door);

  // Solar arrays on masts at the equipment section, cells to −Y.
  const cells = cellMat();
  for (const s of [-1, 1]) {
    g.add(strut(new THREE.Vector3(5.2, 0, s * 2.0), new THREE.Vector3(5.2, 0, s * 2.9), 0.07, frame));
    g.add(wing(new THREE.Vector3(5.2, 0, s * 2.9), s, 7.1, 2.6, cells, frame));
  }

  // High-gain antennas on booms, above and below.
  const hgaMat = std({ color: 0xe6e8ee, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide });
  for (const s of [-1, 1]) {
    g.add(strut(new THREE.Vector3(6.5, s * 1.5, 0), new THREE.Vector3(6.5, s * 4.2, 0), 0.05, frame));
    const a = dish(0.65, 0.18, hgaMat);
    a.rotation.x = s > 0 ? 0 : Math.PI;
    a.position.set(6.5, s * 4.2, 0);
    g.add(a);
  }

  g.scale.setScalar(ORBIT_CRAFT_SCALE);
  return g;
}

/* ------------------------------------------------------------------ *
 * Chandra
 * ------------------------------------------------------------------ */

/**
 * Chandra X-ray Observatory: 13.8 m long and 19.5 m across its solar arrays.
 * The nested grazing-incidence mirrors sit behind the sunshade door at the
 * front; the long optical bench runs back to the science instruments at the
 * aft end, ten metres behind the mirrors. Spacecraft module, arrays and
 * antennas ring the mirror end.
 */
export function createChandra() {
  const g = new THREE.Group();
  const mli = std({ color: 0xc9b98a, metalness: 0.55, roughness: 0.42 }); // gold-tinted blanket
  const white = std({ color: 0xe4e6ea, metalness: 0.2, roughness: 0.6 });
  const busMat = std({ color: 0x9aa0ab, metalness: 0.5, roughness: 0.5 });
  const frame = frameMat();

  // Science instrument module (aft) and the optical bench.
  const isim = new THREE.Mesh(along(new THREE.CylinderGeometry(1.25, 1.25, 1.6, 8)), white);
  isim.position.x = 0.8;
  g.add(isim);
  const bench = new THREE.Mesh(along(new THREE.CylinderGeometry(1.2, 1.2, 7.4, 32)), mli);
  bench.position.x = 1.6 + 3.7;
  g.add(bench);

  // Spacecraft module, an octagonal ring round the mirror assembly.
  const bus = new THREE.Mesh(along(new THREE.CylinderGeometry(2.05, 2.05, 2.2, 8)), busMat);
  bus.position.x = 9.0 + 1.1;
  g.add(bus);
  // Sunshade at the front, door open.
  const shade = new THREE.Mesh(along(new THREE.CylinderGeometry(1.45, 1.45, 2.6, 32, 1, true)), white.clone());
  shade.material.side = THREE.DoubleSide;
  shade.position.x = 11.2 + 1.3;
  g.add(shade);
  const mirror = new THREE.Mesh(along(new THREE.CylinderGeometry(0.6, 0.6, 0.3, 32)), std({ color: 0xdfe6ee, metalness: 1, roughness: 0.15 }));
  mirror.position.x = 11.3;
  g.add(mirror);
  const door = lid(1.45, white);
  door.position.set(13.8, -1.45, 0);
  door.rotation.z = -1.9;
  g.add(door);

  // Solar arrays: two wings off the spacecraft module, 19.5 m tip to tip.
  const cells = cellMat();
  for (const s of [-1, 1]) {
    g.add(strut(new THREE.Vector3(10.1, 0, s * 2.0), new THREE.Vector3(10.1, 0, s * 2.6), 0.08, frame));
    g.add(wing(new THREE.Vector3(10.1, 0, s * 2.6), s, 9.75 - 2.6, 2.4, cells, frame));
  }
  // Low-gain antennas and a star-tracker stub, so the module isn't a bare prism.
  g.add(strut(new THREE.Vector3(9.4, 2.0, 0), new THREE.Vector3(9.4, 2.7, 0), 0.12, white));
  g.add(strut(new THREE.Vector3(9.4, -2.0, 0), new THREE.Vector3(9.4, -2.5, 0), 0.12, white));

  g.scale.setScalar(ORBIT_CRAFT_SCALE);
  return g;
}

/* ------------------------------------------------------------------ *
 * TESS
 * ------------------------------------------------------------------ */

/**
 * TESS: a small bus carrying four identical wide-field cameras, fanned so their
 * 24° fields stack into one 24° × 96° strip of sky, with a solar-array wing on
 * each side. The fan is along Z here.
 */
export function createTESS() {
  const g = new THREE.Group();
  const busMat = std({ color: 0xb9a26e, metalness: 0.55, roughness: 0.45 });
  const camMat = std({ color: 0x2a2d35, metalness: 0.5, roughness: 0.45 });
  const lensMat = std({ color: 0x1a2a40, metalness: 0.9, roughness: 0.1 });
  const frame = frameMat();

  const bus = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.2, 1.2), busMat);
  bus.position.x = 0.65;
  g.add(bus);
  // Camera plate and the four cameras with their lens hoods, fanned ±12°/±36°.
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.7, 1.6), frame);
  plate.position.x = 1.38;
  g.add(plate);
  for (const deg of [-36, -12, 12, 36]) {
    const a = deg * Math.PI / 180;
    const cam = new THREE.Group();
    const body = new THREE.Mesh(along(new THREE.CylinderGeometry(0.17, 0.2, 0.55, 20)), camMat);
    body.position.x = 0.28;
    cam.add(body);
    const lens = new THREE.Mesh(along(new THREE.CylinderGeometry(0.12, 0.12, 0.02, 20)), lensMat);
    lens.position.x = 0.56;
    cam.add(lens);
    cam.position.set(1.45, 0, Math.sin(a) * 0.6);
    cam.rotation.y = -a; // tilt each boresight within the X–Z fan
    g.add(cam);
  }
  // Solar arrays.
  const cells = cellMat();
  for (const s of [-1, 1]) {
    g.add(strut(new THREE.Vector3(0.65, 0, s * 0.6), new THREE.Vector3(0.65, 0, s * 0.85), 0.04, frame));
    g.add(wing(new THREE.Vector3(0.65, 0, s * 0.85), s, 1.9, 1.0, cells, frame));
  }
  // High-gain antenna under the bus.
  const hga = dish(0.35, 0.1, std({ color: 0xe6e8ee, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide }));
  hga.rotation.z = Math.PI / 2;
  hga.position.set(-0.15, 0, 0);
  g.add(hga);

  g.scale.setScalar(ORBIT_CRAFT_SCALE);
  return g;
}

/* ------------------------------------------------------------------ *
 * Fermi
 * ------------------------------------------------------------------ */

/**
 * Fermi: the Large Area Telescope, a broad flat tracker-and-calorimeter block,
 * sits on top of the spacecraft bus and looks out along +X. The Gamma-ray Burst
 * Monitor's detectors — small sodium-iodide discs and two larger bismuth
 * germanate cylinders — stud the bus sides. Two solar-array wings.
 */
export function createFermi() {
  const g = new THREE.Group();
  const latMat = std({ color: 0xe4e6ea, metalness: 0.25, roughness: 0.55 });
  const busMat = std({ color: 0xbfa978, metalness: 0.55, roughness: 0.45 });
  const detMat = std({ color: 0xf1f2f4, metalness: 0.2, roughness: 0.5 });
  const frame = frameMat();

  const bus = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.2, 2.2), busMat);
  bus.position.x = 0.8;
  g.add(bus);
  const lat = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.6, 2.6), latMat);
  lat.position.x = 1.6 + 0.4;
  g.add(lat);
  // Tracker tower grid on the LAT's top face.
  for (let i = -1; i <= 1; i++) {
    for (const [w, d] of [[2.6, 0.03], [0.03, 2.6]]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(0.02, w, d), frame);
      // A line running along Y is offset in Z, and vice versa.
      line.position.set(2.41, w < 1 ? i * 0.65 : 0, d < 1 ? i * 0.65 : 0);
      g.add(line);
    }
  }
  // GBM detectors round the bus.
  for (const [y, z] of [[1.12, 0.6], [1.12, -0.6], [-1.12, 0.6], [-1.12, -0.6]]) {
    const nai = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.1, 20), detMat);
    nai.position.set(1.1, y, z);
    g.add(nai);
  }
  for (const s of [-1, 1]) {
    const bgo = new THREE.Mesh(along(new THREE.CylinderGeometry(0.13, 0.13, 0.4, 20)), detMat);
    bgo.position.set(0.6, s * 1.25, 0);
    g.add(bgo);
  }
  // Solar arrays.
  const cells = cellMat();
  for (const s of [-1, 1]) {
    g.add(strut(new THREE.Vector3(0.5, 0, s * 1.1), new THREE.Vector3(0.5, 0, s * 1.5), 0.06, frame));
    g.add(wing(new THREE.Vector3(0.5, 0, s * 1.5), s, 3.2, 1.6, cells, frame));
  }
  const hga = dish(0.3, 0.08, std({ color: 0xe6e8ee, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide }));
  hga.rotation.z = Math.PI / 2;
  hga.position.set(-0.1, 0.4, 0.4);
  g.add(hga);

  g.scale.setScalar(ORBIT_CRAFT_SCALE);
  return g;
}

/**
 * Point +X along `boresight` and turn the cell side (−Y) as far toward the Sun
 * as that allows. Used for Fermi, whose survey mode keeps the LAT pointed away
 * from Earth (zenith), with the arrays tracking the Sun.
 */
export function orientBoresight(object, boresight, toSun) {
  const x = boresight.clone().normalize();
  const sun = toSun.clone().sub(x.clone().multiplyScalar(toSun.dot(x)));
  if (sun.lengthSq() < 1e-9) sun.set(0, 0, 1).cross(x); // Sun on the boresight: any roll
  const y = sun.normalize().negate();
  const z = new THREE.Vector3().crossVectors(x, y);
  object.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}
