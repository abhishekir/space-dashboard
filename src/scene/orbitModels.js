import * as THREE from 'three';
import { CRAFT_SCALE } from './models.js';
import {
  Assembly, finishes, at, shell, annulus, turned, hoop, prism, box, softBox, plate, rod, facet,
  solarPanel, ringRail, longRail, antenna, thrusters,
} from './craftKit.js';

/**
 * Models for the Earth-orbit telescopes: Hubble, Chandra, TESS and Fermi.
 *
 * Built by hand in metres from published dimensions, with the layout and
 * finishes taken from photographs and NASA's own illustrations, in the same
 * body frame as models.js so one helper orients any of them:
 *   +X  boresight — the direction the telescope looks
 *   −Y  the face that turns to the Sun (solar-array cell side)
 *   +Z  completes the right-handed set
 *
 * Overall sizes are the published ones. Fittings are placed by eye, and nothing
 * on the page reads a dimension off these. All four share one scale
 * (ORBIT_CRAFT_SCALE), so they are drawn at their true size relative to each
 * other — and all vastly larger than true scale relative to Earth. The location
 * cards state the factor.
 */

/** Scene units per metre: the one scale every telescope shares (models.js). */
export const ORBIT_CRAFT_SCALE = CRAFT_SCALE;
/** How many times true size the models are drawn: units/metre × metres/unit. */
export const ORBIT_CRAFT_EXAGGERATION = ORBIT_CRAFT_SCALE * 1e6;

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/* ------------------------------------------------------------------ *
 * Hubble
 * ------------------------------------------------------------------ */

/**
 * Hubble Space Telescope: 13.2 m long, 4.2 m across the aft shroud, a 2.4 m
 * primary, as the last servicing mission left it in 2009. From the back: aft
 * shroud with the instruments, the ring of equipment bays, then the narrower
 * forward shell and light shield. The two rigid arrays fitted in 2002, 7.1 ×
 * 2.6 m each, lie ALONG the tube on masts either side.
 */
export function createHubble() {
  const a = new Assembly();
  const f = finishes();
  const R = 2.13, r = 1.53; // aft shroud, forward shell
  const EQ = 3.55, FWD = 5.1, LS = 9.05, RIM = 13.1; // where each section starts

  // --- Tube ---------------------------------------------------------------
  a.add(f.tiles, shell(0, EQ, R, R, { around: 0.4, seg: 96 }));
  a.add(f.silverTaut, turned([[FWD - 0.02, R], [FWD + 0.06, R - 0.08], [FWD + 0.14, r + 0.05], [FWD + 0.3, r]], 96));
  a.add(f.silver, [shell(FWD + 0.3, LS, r, r, { seg: 96 }), shell(LS, RIM, r + 0.025, r + 0.025, { seg: 96 })]);
  // Blanket seams, and the ring frames that show through them.
  for (const x of [FWD + 1.35, FWD + 2.6, LS, LS + 1.0, LS + 2.05, LS + 3.1]) a.add(f.silverTaut, hoop(x, r + 0.025, 0.022));
  for (const x of [0.02, 1.2, 2.4, EQ - 0.02]) a.add(f.metal, hoop(x, R, 0.02));
  a.add(f.metal, hoop(RIM, r + 0.02, 0.045));

  // --- Equipment bays: twelve doors round the ring ------------------------
  for (let k = 0; k < 12; k++) {
    const mid = k * 30 + 15;
    a.add([f.silverTaut, f.grey, f.tiles, f.grey][k % 4], shell(EQ + 0.06, FWD - 0.06, R + 0.035, R + 0.035, { arc: 27.5, mid, seg: 8 }));
    a.add(f.dark, rod(at(EQ + 0.05, R + 0.03, k * 30), at(FWD - 0.05, R + 0.03, k * 30), 0.02, 5));
    a.add(f.metal, [-7, 7].map((d) => rod(at(4.0, R + 0.06, mid + d), at(4.6, R + 0.06, mid + d), 0.016, 5)));
  }
  a.add(f.dark, shell(EQ, FWD, R + 0.01, R + 0.01, { seg: 96 }));

  // --- Aft shroud: radiators, guidance-sensor doors, star trackers --------
  for (const mid of [0, 180, 270]) a.add(f.radiator, shell(0.35, 1.25, R + 0.03, R + 0.03, { arc: 46, mid, seg: 16 }));
  a.add(f.white, shell(0.4, 2.5, R + 0.09, R + 0.09, { arc: 34, mid: 225, seg: 14 })); // instrument cooling radiator
  for (const mid of [45, 135, 315]) {
    a.add(f.silverTaut, shell(1.5, 3.3, R + 0.02, R + 0.02, { arc: 30, mid, seg: 12 }));
    longRail(a, f.rail, 0.3, 3.3, R, mid - 17);
    longRail(a, f.rail, 0.3, 3.3, R, mid + 17);
  }
  for (const d of [-9, 0, 9]) {
    const c = at(2.9, R - 0.05, 90 + d), out = at(2.9, R + 0.22, 90 + d).add(V(0.2, 0, 0));
    a.add(f.black, rod(c, out, 0.13, 16));
    a.add(f.white, rod(c, out.clone().lerp(c, 0.12), 0.15, 16));
  }

  // --- Aft bulkhead -------------------------------------------------------
  a.add(f.plates, annulus(0, 0, R, { facing: -1, seg: 96 }));
  // The capture ring the last crew left, for whoever comes to bring it down.
  a.add(f.metal, [hoop(-0.28, 0.92, 0.045), hoop(-0.06, 0.92, 0.03), hoop(-0.03, 1.55, 0.03)]);
  for (let k = 0; k < 3; k++) {
    a.add(f.metal, rod(at(0, 0.92, k * 120 + 30), at(-0.28, 0.92, k * 120 + 30), 0.05));
    a.add(f.silver, softBox(0.3, 0.5, 0.42, 0.05).applyMatrix4(new THREE.Matrix4().makeRotationX(-k * 2.1)
      .multiply(new THREE.Matrix4().makeTranslation(-0.15, 1.5, 0))));
  }
  for (const [y, z, w, d] of [[0.2, -0.3, 0.5, 0.4], [-0.4, 0.35, 0.35, 0.55], [1.1, 0.9, 0.4, 0.3], [-1.2, -0.9, 0.45, 0.35], [-0.95, 1.05, 0.3, 0.4], [0.55, -1.35, 0.5, 0.25]]) {
    a.add(f.dark, box(0.14, w, d, -0.07, y, z));
  }
  ringRail(a, f.rail, 0.12, R);
  // Low-gain antennas, back edge and front rim.
  a.add(f.white, [
    rod(at(-0.02, R - 0.1, 300), at(-0.5, R - 0.1, 300), 0.09, 14), rod(at(RIM - 0.4, r + 0.12, 120), at(RIM + 0.05, r + 0.2, 120), 0.07, 14),
  ]);

  // --- Forward shell and light shield fittings ----------------------------
  ringRail(a, f.rail, EQ, R);
  ringRail(a, f.rail, FWD - 0.05, R);
  ringRail(a, f.rail, LS - 0.12, r + 0.03);
  ringRail(a, f.rail, RIM - 0.5, r + 0.03);
  for (const deg of [35, 145, 215, 325]) longRail(a, f.rail, FWD + 0.5, LS - 0.4, r, deg);
  for (const deg of [55, 235]) longRail(a, f.rail, LS + 0.3, RIM - 0.9, r + 0.03, deg);
  // Magnetic torquers: four bars that steer by pushing on Earth's field.
  for (const deg of [22, 158, 202, 338]) {
    a.add(f.metal, rod(at(FWD + 0.7, r + 0.2, deg), at(FWD + 3.2, r + 0.2, deg), 0.045, 10));
    a.add(f.dark, [0.8, 1.95, 3.1].map((x) => rod(at(FWD + x, r, deg), at(FWD + x, r + 0.2, deg), 0.03, 6)));
  }
  // Latches and trunnion covers, gold in the photographs.
  for (const [x, deg] of [[12.2, 60], [12.2, 240], [4.85, 48], [4.85, 228]]) {
    const rr = x > FWD ? r : R;
    a.add(f.goldTaut, rod(at(x, rr, deg), at(x, rr + 0.12, deg), 0.2, 18));
  }
  for (const [x, deg, s] of [[10.4, 100, 0.3], [9.8, 285, 0.36], [6.9, 262, 0.3], [11.3, 190, 0.26], [7.6, 80, 0.32], [11.9, 330, 0.24]]) {
    const c = at(x, r + 0.09, deg);
    a.add(f.silver, softBox(s * 1.3, 0.2, s, 0.03).applyMatrix4(new THREE.Matrix4().makeTranslation(c.x, c.y, c.z)
      .multiply(new THREE.Matrix4().makeRotationX((deg - 270) * Math.PI / 180))));
  }

  // --- Aperture door: a rounded flap hinged on the Sun side, open 105° -----
  const door = new THREE.Shape();
  door.moveTo(-1.5, 0); door.lineTo(1.5, 0); door.lineTo(1.5, 1.75);
  door.absarc(0, 1.75, 1.5, 0, Math.PI); door.lineTo(-1.5, 0);
  // Drawn in X–Y and extruded along Z: stand it up so its length runs from
  // the hinge (local +Y, across the tube) and swing it open about Z.
  const swing = new THREE.Matrix4().makeTranslation(RIM + 0.06, -r - 0.02, 0)
    .multiply(new THREE.Matrix4().makeRotationZ(-105 * Math.PI / 180))
    .multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2));
  const leaf = (shape, depth) => new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 28 });
  a.add(f.silverTaut, leaf(door, 0.05), swing);
  a.add(f.black, leaf(door, 0.012).scale(0.96, 0.96, 1).translate(0, 0.05, -0.02), swing);
  a.add(f.metal, [box(0.1, 0.14, 0.4, RIM, -r - 0.05, 1.1), box(0.1, 0.14, 0.4, RIM, -r - 0.05, -1.1),
    rod(V(RIM + 0.05, -r - 0.04, -1.5), V(RIM + 0.05, -r - 0.04, 1.5), 0.04)]);

  // --- Inside the tube: baffles, spider and secondary ---------------------
  a.add(f.black, [shell(FWD, RIM, r - 0.03, r - 0.03, { seg: 72 }), annulus(3.4, 0, r)]);
  for (let x = 6.2; x < RIM - 0.2; x += 0.62) a.add(f.black, annulus(x, r - 0.16, r - 0.03, { seg: 48 }));
  a.add(f.mirror, turned([[3.62, 0.3], [3.66, 0.7], [3.72, 1.2]], 64));
  a.add(f.black, shell(3.6, 6.1, 0.3, 0.18, { seg: 24 }));
  a.add(f.dark, rod(V(8.35, 0, 0), V(8.95, 0, 0), 0.2, 24));
  for (const deg of [45, 135, 225, 315]) a.add(f.dark, facet(at(8.5, 0.18, deg), at(8.5, r - 0.05, deg), at(8.75, r - 0.05, deg), at(8.75, 0.18, deg)));

  // --- Solar arrays -------------------------------------------------------
  const X = 6.35; // the mast
  for (const s of [-1, 1]) {
    a.add(f.metal, rod(V(X, 0, s * (r - 0.05)), V(X, 0, s * 1.95), 0.13, 14));
    a.add(f.silver, softBox(0.5, 0.42, 0.34, 0.05, X, 0, s * 1.78));
    const z0 = 2.0, z1 = 4.6;
    // The spar between the two halves, a boxed lattice in the photographs.
    a.add(f.metal, [-0.12, 0.12].flatMap((dx) => [-0.07, 0.07].map((dy) => rod(V(X + dx, dy, s * z0), V(X + dx, dy, s * z1), 0.022, 6))));
    for (let k = 0; k < 9; k++) {
      const [p, q] = [z0 + (z1 - z0) * k / 9, z0 + (z1 - z0) * (k + 1) / 9], o = k % 2 ? 0.12 : -0.12;
      a.add(f.metal, rod(V(X + o, 0.07, s * p), V(X - o, 0.07, s * q), 0.014, 5));
    }
    for (const e of [-1, 1]) {
      const [x0, x1] = [X + e * 0.2, X + e * 3.55];
      const [lo, hi] = [Math.min(x0, x1), Math.max(x0, x1)];
      solarPanel(a, f, f.cellsBlack, lo, (lo + hi) / 2 - 0.02, s * z0, s * z1, 0, { thick: 0.04 });
      solarPanel(a, f, f.cellsBlack, (lo + hi) / 2 + 0.02, hi, s * z0, s * z1, 0, { thick: 0.04 });
      // Outer frame, and the fittings at its corners.
      a.add(f.white, [rod(V(lo, 0.02, s * z1), V(hi, 0.02, s * z1), 0.035, 6), rod(V(x1, 0.02, s * z0), V(x1, 0.02, s * z1), 0.03, 6)]);
      a.add(f.rail, box(0.12, 0.1, 0.12, x1, 0, s * z1));
    }
  }

  // --- High-gain antennas on their masts, sunward and anti-sunward ---------
  for (const s of [-1, 1]) {
    const foot = V(FWD + 0.45, s * r, 0), tip = V(FWD + 0.5, s * 5.0, 0);
    a.add(f.white, rod(foot, tip, 0.05, 10));
    a.add(f.metal, [box(0.34, 0.2, 0.3, foot.x, s * (r + 0.08), 0), box(0.2, 0.24, 0.24, tip.x, tip.y, 0), rod(V(foot.x + 0.9, s * r, 0), V(foot.x, s * (r + 0.95), 0), 0.03, 6)]);
    a.add(f.goldTaut, box(0.16, 0.14, 0.3, tip.x, tip.y + s * 0.14, 0));
    const aim = V(0.25, s * 0.35, 0.9).normalize();
    a.add(f.metal, rod(tip, tip.clone().addScaledVector(aim, 0.3), 0.06, 10));
    antenna(a, f, tip.clone().addScaledVector(aim, 0.42), aim, 0.65, { depth: 0.16, face: f.grey });
  }

  return a.build(ORBIT_CRAFT_SCALE);
}

/* ------------------------------------------------------------------ *
 * Chandra
 * ------------------------------------------------------------------ */

/**
 * Chandra X-ray Observatory: 13.8 m long and 19.5 m across its solar arrays,
 * two wings of three panels. X-rays come in at the front through four nested
 * cylindrical mirrors, seen as rings, and are focused ten metres back, down the
 * tapering optical bench, onto the instruments at the narrow end. The sunshade
 * door stands open on the Sun side.
 */
export function createChandra() {
  const a = new Assembly();
  const f = finishes();
  const BUS0 = 9.35, BUS1 = 11.75, NOSE = 12.95;

  // --- Science instrument module, aft --------------------------------------
  a.add(f.silver, [softBox(1.25, 1.9, 1.75, 0.08, 0.75, 0, 0), softBox(0.75, 1.5, 0.5, 0.06, 0.55, 0.1, 1.05), softBox(0.7, 0.55, 1.2, 0.06, 0.6, 1.15, 0)]);
  a.add(f.black, [box(0.05, 1.2, 1.1, 0.1, 0, 0)]);
  // The camera's radiators look away from the Sun.
  a.add(f.radiator, [box(1.0, 0.04, 1.3, 0.8, 1.46, 0), box(0.5, 0.9, 0.04, 0.55, 0.15, 1.33)]);
  a.add(f.metal, [1, -1].map((s) => rod(V(0.35, 0.9 * s, 0.8), V(1.4, 0.55 * s, 0.6), 0.03)));
  a.add(f.goldTaut, turned([[1.4, 0.9], [1.45, 1.0], [1.72, 1.0], [1.78, 0.86]], 48));

  // --- Optical bench: a long tapering tube in loose foil -------------------
  a.add(f.silver, shell(1.72, BUS0 + 0.1, 0.84, 1.33, { seg: 72 }));
  for (const [x, w] of [[3.1, 0.02], [4.6, 0.02], [6.1, 0.02], [7.6, 0.02]]) a.add(f.silverTaut, hoop(x, 0.84 + (x - 1.72) * 0.0635, w));
  a.add(f.goldTaut, shell(8.75, 9.3, 1.32, 1.36, { seg: 48 }));
  for (const deg of [20, 160]) longRail(a, f.metal, 2.2, 8.6, 1.02, deg);

  // --- Spacecraft module: an eight-sided box round the mirrors --------------
  a.add(f.silver, prism(BUS0, BUS1, 1.98, 2.12, 8, 22.5));
  a.add(f.platesDark, [0, 180].flatMap((mid) => [shell(BUS0 + 0.35, BUS1 - 0.35, 2.0, 2.03, { arc: 26, mid, seg: 1 })]));
  a.add(f.silver, turned([[BUS1 - 0.02, 2.0], [12.15, 1.78], [12.45, 1.5], [NOSE, 1.42]], 64));
  // Propellant tanks and equipment bulging through the blankets.
  for (const deg of [62, 118]) {
    const c = at(12.05, 1.7, deg);
    a.add(f.silver, new THREE.SphereGeometry(0.34, 24, 16).translate(c.x, c.y, c.z));
  }
  for (const [deg, w] of [[45, 0.9], [135, 0.9], [225, 1.0], [315, 1.0], [270, 0.8]]) {
    const c = at(10.55, 2.02, deg);
    a.add(deg === 270 ? f.radiator : f.grey, box(1.5, 0.06, w).applyMatrix4(new THREE.Matrix4().makeTranslation(c.x, c.y, c.z)
      .multiply(new THREE.Matrix4().makeRotationX((deg - 270) * Math.PI / 180))));
  }
  a.add(f.metal, [hoop(BUS0 + 0.04, 1.55, 0.05), hoop(NOSE, 1.42, 0.04)]);
  // Aspect camera beside the mirrors, with its own shade.
  a.add(f.gold, softBox(0.7, 0.5, 0.55, 0.05, 12.3, 1.62, 0.55));
  a.add(f.black, rod(V(12.6, 1.62, 0.55), V(13.05, 1.62, 0.55), 0.2, 20));
  a.add(f.white, shell(0, 0.42, 0.21, 0.24, { seg: 24 }).translate(12.62, 1.62, 0.55));

  // --- Mirror aperture: four rings of open sky ------------------------------
  a.add(f.dark, annulus(NOSE - 0.1, 0.62, 1.42));
  a.add(f.black, annulus(NOSE - 0.35, 0, 0.7));
  for (const rr of [0.61, 0.49, 0.43, 0.32]) {
    a.add(f.mirror, shell(NOSE - 0.55, NOSE - 0.1, rr, rr, { seg: 64 }));
    a.add(f.goldTaut, hoop(NOSE - 0.1, rr, 0.012));
  }
  a.add(f.goldTaut, turned([[NOSE - 0.12, 0.22], [NOSE - 0.06, 0.16], [NOSE - 0.04, 0.001]], 32));
  for (let k = 0; k < 12; k++) a.add(f.metal, rod(at(NOSE - 0.11, 0.24, k * 30), at(NOSE - 0.11, 0.62, k * 30), 0.008, 4));

  // --- Sunshade door, open --------------------------------------------------
  const open = new THREE.Matrix4().makeTranslation(NOSE + 0.02, -1.5, 0).multiply(new THREE.Matrix4().makeRotationZ(-100 * Math.PI / 180));
  // Hung by its rim, then swung about the hinge.
  const hang = open.clone().multiply(new THREE.Matrix4().makeTranslation(0, 1.42, 0));
  a.add(f.whiteBlanket, turned([[0, 0.24], [0, 1.4], [0.03, 1.43], [0.07, 1.4], [0.07, 0.24], [0, 0.24]], 64), hang);
  a.add(f.metal, [hoop(0.09, 1.38, 0.025), hoop(0.09, 0.62, 0.015), hoop(0.08, 0.25, 0.03)], hang);
  a.add(f.metal, [0, 60, 120, 180, 240, 300].map((d) => rod(at(0.09, 0.27, d), at(0.09, 1.36, d), 0.014, 5)), hang);
  a.add(f.metal, [box(0.14, 0.16, 0.24, NOSE, -1.5, 0.45), box(0.14, 0.16, 0.24, NOSE, -1.5, -0.45)]);

  // --- Low-gain antennas ------------------------------------------------------
  for (const s of [-1, 1]) {
    a.add(f.white, rod(V(9.7, s * 2.0, 0.3 * s), V(9.5, s * 3.0, 0.3 * s), 0.035));
    a.add(f.white, rod(V(9.5, s * 2.95, 0.3 * s), V(9.48, s * 3.15, 0.3 * s), 0.09, 14));
  }
  for (const [deg, x] of [[70, 9.5], [110, 9.5], [250, 9.5], [290, 9.5]]) thrusters(a, f, at(x, 2.05, deg), V(-1, 0, 0), at(0, 1, deg));

  // --- Solar arrays: three panels a side, 19.5 m tip to tip ------------------
  const X = 10.6;
  for (const s of [-1, 1]) {
    a.add(f.metal, rod(V(X, 0, s * 1.9), V(X, 0, s * 2.3), 0.14, 16));
    // The yoke, a gold triangle in NASA's drawings.
    a.add(f.rail, [
      rod(V(X, 0, s * 2.25), V(X - 0.95, 0, s * 3.1), 0.05), rod(V(X, 0, s * 2.25), V(X + 0.95, 0, s * 3.1), 0.05),
      rod(V(X - 0.95, 0, s * 3.1), V(X + 0.95, 0, s * 3.1), 0.05),
    ]);
    for (let k = 0; k < 3; k++) {
      const z0 = 3.2 + k * 2.19, z1 = z0 + 2.11;
      // Each panel is two halves of cells with the wiring run between them.
      solarPanel(a, f, f.cellsPale, X - 1.05, X - 0.03, s * z0, s * z1, 0);
      solarPanel(a, f, f.cellsPale, X + 0.03, X + 1.05, s * z0, s * z1, 0);
      a.add(f.dark, box(0.1, 0.05, 1.2, X, -0.03, s * (z0 + z1) / 2));
      if (k < 2) a.add(f.rail, [-0.75, 0.75].map((dx) => box(0.14, 0.09, 0.16, X + dx, 0, s * (z1 + 0.04))));
    }
  }

  return a.build(ORBIT_CRAFT_SCALE);
}

/* ------------------------------------------------------------------ *
 * TESS
 * ------------------------------------------------------------------ */

/**
 * TESS: small enough to stand in a living room, 1.5 m tall and 3.7 m across
 * its solar wings. Four identical wide-field cameras look out of a gold-lined
 * sunshade, fanned so their 24° fields stack into one 24° × 96° strip of sky
 * (along Z here). The dish that sends the data down each perigee is fixed to
 * one side of the six-sided bus.
 */
export function createTESS() {
  const a = new Assembly({ uv: 2.4 });
  const f = finishes();
  const r = 0.58;

  // --- Bus --------------------------------------------------------------------
  a.add(f.plates, prism(0.05, 0.82, r, r, 6, 30));
  a.add(f.silverTaut, prism(0.02, 0.06, r + 0.02, r + 0.02, 6, 30));
  for (let k = 0; k < 6; k++) {
    // Gold tape down every edge, clipped on.
    const d = 30 + k * 60;
    a.add(f.goldTaut, rod(at(0.04, r, d), at(0.84, r, d), 0.022, 6));
    for (let i = 0; i < 6; i++) {
      const x = 0.1 + i * 0.135;
      a.add(f.goldTaut, [box(0.05, 0.014, 0.05), box(0.05, 0.014, 0.05)].map((g, j) => {
        const c = at(x, r * 0.965, d + (j ? 6 : -6));
        return g.applyMatrix4(new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new THREE.Matrix4().makeRotationX((d + (j ? 30 : -30) - 270) * Math.PI / 180)));
      }));
    }
  }
  a.add(f.metal, [hoop(-0.02, 0.42, 0.03), shell(-0.05, 0.03, 0.42, 0.42, { seg: 48 })]);
  a.add(f.dark, annulus(0.01, 0, 0.42, { facing: -1 }));
  // Star trackers and sun sensors.
  for (const z of [-0.12, 0.12]) {
    a.add(f.white, rod(V(0.42, 0.46, z), V(0.62, 0.66, z * 1.6), 0.05, 14));
    a.add(f.black, rod(V(0.615, 0.655, z * 1.6), V(0.625, 0.665, z * 1.6), 0.042, 14));
  }
  for (const d of [30, 90, 150, 210, 270, 330]) if (d % 120 === 30) thrusters(a, f, at(0.0, 0.5, d), V(-1, 0, 0));

  // --- Sunshade: gold blanket flaring from the bus to a round mouth ------------
  a.add(f.gold, [
    turned([[0.82, r - 0.02], [0.95, 0.53], [1.06, 0.5], [1.22, 0.53], [1.5, 0.63], [1.505, 0.645], [1.5, 0.655], [1.22, 0.555], [1.05, 0.525], [0.92, 0.56], [0.82, r]], 72),
  ]);
  a.add(f.goldTaut, hoop(1.5, 0.645, 0.012));

  // --- Cameras --------------------------------------------------------------------
  a.add(f.black, annulus(1.0, 0, 0.51));
  // Two by two on the plate, as they are mounted; the fan is in where they point.
  for (const [deg, y, z] of [[-36, 0.17, -0.19], [-12, -0.17, -0.19], [12, 0.17, 0.19], [36, -0.17, 0.19]]) {
    const m = new THREE.Matrix4().makeTranslation(1.0, y, z).multiply(new THREE.Matrix4().makeRotationY(-deg * 0.55 * Math.PI / 180));
    a.add(f.dark, [
      turned([[0, 0.12], [0.12, 0.13], [0.13, 0.15], [0.2, 0.15], [0.21, 0.13], [0.3, 0.14], [0.31, 0.155], [0.4, 0.155], [0.4, 0.13], [0.33, 0.115]], 32),
    ], m);
    a.add(f.glass, new THREE.SphereGeometry(0.2, 28, 10, 0, Math.PI * 2, 0, 0.6).rotateZ(-Math.PI / 2).translate(0.15, 0, 0), m);
    a.add(f.metal, hoop(0.33, 0.118, 0.006, { seg: 40 }), m);
  }

  // --- Dish -------------------------------------------------------------------------
  antenna(a, f, V(0.43, -r - 0.05, 0), V(0, -1, 0), 0.36, { depth: 0.1, face: f.dark });
  a.add(f.metal, rod(V(0.43, -r + 0.1, 0), V(0.43, -r - 0.05, 0), 0.07, 14));

  // --- Solar wings, 3.7 m tip to tip ---------------------------------------------------
  const X = 0.45;
  for (const s of [-1, 1]) {
    a.add(f.white, [rod(V(X, 0, s * 0.5), V(X, 0, s * 0.78), 0.035, 10), box(0.62, 0.05, 0.06, X, 0, s * 0.8), box(0.05, 0.07, 0.1, X - 0.28, 0, s * 0.83), box(0.05, 0.07, 0.1, X + 0.28, 0, s * 0.83)]);
    solarPanel(a, f, f.cellsBlue, X - 0.46, X + 0.46, s * 0.86, s * 1.345, 0, { thick: 0.018, frame: f.white, edge: 0.012 });
    solarPanel(a, f, f.cellsBlue, X - 0.46, X + 0.46, s * 1.365, s * 1.85, 0, { thick: 0.018, frame: f.white, edge: 0.012 });
  }

  return a.build(ORBIT_CRAFT_SCALE);
}

/* ------------------------------------------------------------------ *
 * Fermi
 * ------------------------------------------------------------------ */

/**
 * Fermi: the Large Area Telescope, a 1.8 m square block under a white blanket,
 * looks out along +X from the top of the spacecraft. Below it, open gold-lined
 * equipment bays face ±Y and two tall mirrored radiators stand on the ±Z sides.
 * The Gamma-ray Burst Monitor is a ring of twelve small round detectors and two
 * larger barrels on the bay sides. Long wings of three panels each.
 */
export function createFermi() {
  const a = new Assembly();
  const f = finishes();

  // --- Large Area Telescope ----------------------------------------------------
  a.add(f.whiteBlanket, softBox(1.06, 1.86, 1.86, 0.07, 2.26, 0, 0));
  a.add(f.silverTaut, box(0.1, 1.84, 1.84, 1.7, 0, 0));
  a.add(f.metal, [-1, 1].flatMap((y) => [-1, 1].map((z) => box(0.2, 0.1, 0.1, 1.66, y * 0.9, z * 0.9))));

  // --- Spacecraft ------------------------------------------------------------------
  a.add(f.gold, softBox(1.5, 1.5, 1.6, 0.05, 0.88, 0, 0));
  a.add(f.platesDark, box(0.06, 1.7, 1.75, 0.1, 0, 0));
  // Radiators: silvered sheets the height of the bus and more.
  for (const s of [-1, 1]) {
    a.add(f.radiator, box(1.75, 1.84, 0.05, 0.82, 0, s * 0.93));
    a.add(f.metal, [box(1.78, 0.03, 0.07, 0.82, 0.92, s * 0.93), box(1.78, 0.03, 0.07, 0.82, -0.92, s * 0.93)]);
    for (let k = -2; k <= 2; k++) a.add(f.silverTaut, box(1.74, 0.012, 0.012, 0.82, k * 0.33, s * 0.962));
  }

  // --- Equipment and the burst monitor, on both open faces -----------------------------
  for (const s of [-1, 1]) {
    a.add(f.goldTaut, [softBox(0.55, 0.2, 0.6, 0.04, 0.45, s * 0.8, 0.05), softBox(0.45, 0.16, 0.42, 0.03, 1.1, s * 0.8, 0)]);
    a.add(f.dark, [box(0.3, 0.14, 0.3, 0.42, s * 0.82, 0.56), box(0.36, 0.12, 0.26, 0.5, s * 0.8, -0.58)]);
    a.add(f.rail, [rod(V(0.2, s * 0.84, -0.75), V(1.55, s * 0.84, -0.75), 0.02, 6), rod(V(0.2, s * 0.84, 0.75), V(1.55, s * 0.84, 0.75), 0.02, 6)]);
    // Sodium-iodide detectors: six a side, aimed at different parts of the sky.
    for (const [x, z, tx, tz] of [[1.42, 0.62, 0.7, 0.35], [1.12, 0.72, 0.1, 0.5], [0.86, 0.7, -0.15, 0.2], [1.42, -0.62, 0.7, -0.35], [1.12, -0.72, 0.1, -0.5], [0.86, -0.7, -0.15, -0.2]]) {
      const p = V(x, s * 0.84, z), d = V(tx, s, tz).normalize();
      const q = p.clone().addScaledVector(d, 0.14);
      a.add(f.metal, rod(p, q, 0.075, 20));
      a.add(f.white, rod(q.clone().addScaledVector(d, -0.02), q.clone().addScaledVector(d, 0.05), 0.1, 24));
      a.add(f.glass, rod(q.clone().addScaledVector(d, 0.045), q.clone().addScaledVector(d, 0.056), 0.085, 24));
    }
    // Bismuth-germanate detector: a barrel with a light sensor on each end.
    const y = s * 1.0;
    a.add(f.white, rod(V(0.86, y, -0.13), V(0.86, y, 0.13), 0.11, 24));
    a.add(f.dark, [rod(V(0.86, y, -0.3), V(0.86, y, -0.13), 0.075, 18), rod(V(0.86, y, 0.13), V(0.86, y, 0.3), 0.075, 18)]);
  }

  // --- Underside: engines, star trackers, antennas --------------------------------------
  a.add(f.metal, [hoop(0.02, 0.62, 0.045), shell(-0.04, 0.08, 0.62, 0.62, { seg: 48 })]);
  for (const [y, z] of [[0.75, 0.75], [0.75, -0.75], [-0.75, 0.75], [-0.75, -0.75]]) thrusters(a, f, V(0.0, y, z), V(-1, 0, 0), V(-1, y, 0));
  for (const z of [-0.35, 0.35]) {
    a.add(f.white, shell(0, 0.34, 0.1, 0.14, { seg: 24 }).applyMatrix4(new THREE.Matrix4().makeTranslation(0.25, 0.86, z).multiply(new THREE.Matrix4().makeRotationZ(1.9))));
  }
  a.add(f.metal, [rod(V(0.05, -0.55, 0.5), V(-0.42, -0.85, 0.55), 0.035), box(0.12, 0.12, 0.12, -0.42, -0.85, 0.55)]);
  antenna(a, f, V(-0.46, -0.9, 0.55), V(-0.75, -0.65, 0.1), 0.3, { depth: 0.07 });
  a.add(f.white, [rod(V(0.05, 0.6, -0.6), V(-0.32, 0.75, -0.7), 0.02, 6), rod(V(-0.32, 0.75, -0.7), V(-0.46, 0.8, -0.74), 0.05, 12)]);

  // --- Solar wings: a root strip and three panels, 15 m tip to tip ------------------------
  const X = 0.62, w = 0.8;
  for (const s of [-1, 1]) {
    a.add(f.metal, rod(V(X, 0, s * 0.9), V(X, 0, s * 1.08), 0.11, 16));
    a.add(f.white, [rod(V(X, 0, s * 1.05), V(X + w * 0.8, 0, s * 1.85), 0.04), rod(V(X, 0, s * 1.05), V(X - w * 0.8, 0, s * 1.85), 0.04), rod(V(X - w * 0.8, 0, s * 1.85), V(X + w * 0.8, 0, s * 1.85), 0.035)]);
    solarPanel(a, f, f.cellsBlue, X - w, X + w, s * 1.9, s * 2.3, 0);
    for (let k = 0; k < 3; k++) {
      const z0 = 2.37 + k * 1.73, z1 = z0 + 1.66;
      solarPanel(a, f, f.cellsBlue, X - w, X + w, s * z0, s * z1, 0);
      a.add(f.white, [-0.55, 0.55].map((dx) => box(0.1, 0.08, 0.12, X + dx, 0, s * (z0 - 0.035))));
      // Hold-down points, bare squares among the cells.
      a.add(f.white, [[-0.5, 0.4], [0.5, 0.4], [-0.5, 1.26], [0.5, 1.26]].map(([dx, dz]) => box(0.07, 0.012, 0.07, X + dx, -0.03, s * (z0 + dz))));
    }
  }

  return a.build(ORBIT_CRAFT_SCALE);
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
