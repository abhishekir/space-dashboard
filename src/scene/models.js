import * as THREE from 'three';
import {
  Assembly, finishes, at, shell, slant, annulus, turned, hoop, prism, box, softBox, plate, rod, facet,
  solarPlate, antenna, thrusters,
} from './craftKit.js';

/**
 * Spacecraft models for the L2 telescopes, built by hand in metres: overall
 * sizes from published figures, layout and finishes from photographs and the
 * agencies' own illustrations. Fittings are placed by eye. (Webb's here is a
 * simple stand-in until NASA's own model has loaded, webb.js.)
 *
 * All share one body frame, so one rotation puts any into a real attitude:
 *   +X  boresight — the direction the telescope looks
 *   +Y  away from the Sun — the sunshield / solar-array sunshield faces −Y
 *   +Z  completes the right-handed set
 *
 * These observatories are required to keep their shields square-on to the Sun
 * (it is what keeps the optics cold), so the Sun-facing side is not a choice.
 * Roll about the Sun line is: the real attitude depends on the current target,
 * which no public feed provides. `orientToSun` picks a fixed, stated one.
 *
 * Scene units per metre, shared by every telescope model on the page (the
 * Earth-orbit ones in orbitModels.js too), so all seven are drawn at their true
 * size relative to each other — and all vastly larger than true scale relative
 * to the distances; the location cards state the factor. The scene is
 * 1 unit = 1,000 km, so 0.006 units/metre is 6,000x life size.
 */
export const CRAFT_SCALE = 0.006;

const std = (o) => new THREE.MeshStandardMaterial(o);

/** Cylinder from a to b (metres), for struts and booms. */
export function strut(a, b, radius, material) {
  const d = new THREE.Vector3().subVectors(b, a);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, d.length(), 10), material);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return m;
}

/** Shallow parabolic dish, opening toward +Y. */
export function dish(radius, depth, material) {
  const pts = [];
  for (let k = 0; k <= 12; k++) {
    const r = (k / 12) * radius;
    pts.push(new THREE.Vector2(r, depth * (r / radius) ** 2));
  }
  return new THREE.Mesh(new THREE.LatheGeometry(pts, 40), material);
}

/* ------------------------------------------------------------------ *
 * JWST
 * ------------------------------------------------------------------ */

/**
 * James Webb Space Telescope.
 *   Sunshield   21.197 × 14.162 m, five Kapton layers, sun-facing layer
 *               silicon-coated (the purple sheen in launch-campaign photos)
 *   Primary     6.5 m, 18 hexagonal beryllium segments, 1.32 m flat-to-flat,
 *               flat sides top and bottom — which is why Webb's six big
 *               diffraction spikes include a vertical pair
 *   Secondary   0.74 m, on a three-strut tripod in front of the primary
 *   Spacecraft bus, solar array and high-gain antenna on the Sun side.
 */
export function createJWST() {
  const g = new THREE.Group();

  // --- Sunshield -----------------------------------------------------------
  const L = 21.197 / 2, W = 14.162 / 2, shoulder = 4.4;
  const outline = new THREE.Shape();
  outline.moveTo(L, 0);
  outline.lineTo(shoulder, W);
  outline.lineTo(-shoulder, W);
  outline.lineTo(-L, 0);
  outline.lineTo(-shoulder, -W);
  outline.lineTo(shoulder, -W);
  outline.closePath();
  const layerGeo = new THREE.ShapeGeometry(outline).rotateX(-Math.PI / 2);

  const sunLayer = std({
    color: 0x9d88c9, metalness: 0.6, roughness: 0.32, side: THREE.DoubleSide,
  });
  const coldLayer = std({
    color: 0xd3d6de, metalness: 0.45, roughness: 0.45, side: THREE.DoubleSide,
  });
  for (let i = 0; i < 5; i++) {
    // Layers sit closer together at the centre and are progressively smaller
    // toward the telescope side, so the stack reads as five sheets.
    const layer = new THREE.Mesh(layerGeo, i === 0 ? sunLayer : coldLayer);
    layer.scale.setScalar(1 - i * 0.03);
    layer.position.y = 0.3 + i * 0.3;
    g.add(layer);
  }

  const frame = std({ color: 0x5c6070, metalness: 0.6, roughness: 0.5 });
  // Mid-booms across the short axis, and the fore/aft pallets.
  g.add(strut(new THREE.Vector3(0, 1.75, -W), new THREE.Vector3(0, 1.75, W), 0.07, frame));
  g.add(strut(new THREE.Vector3(-L * 0.98, 0.25, 0), new THREE.Vector3(-L * 0.6, 1.4, 0), 0.08, frame));
  g.add(strut(new THREE.Vector3(L * 0.98, 0.25, 0), new THREE.Vector3(L * 0.6, 1.4, 0), 0.08, frame));

  // --- Spacecraft bus, solar array, antenna (Sun side, −Y) ----------------
  const busMat = std({ color: 0x3a3c44, metalness: 0.5, roughness: 0.6 });
  const bus = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.7, 3.2), busMat);
  bus.position.set(-0.8, -0.65, 0);
  g.add(bus);

  const cells = std({ color: 0x1c2a58, metalness: 0.4, roughness: 0.35, side: THREE.DoubleSide });
  const array = new THREE.Mesh(new THREE.BoxGeometry(5.9, 0.06, 2.4), cells);
  array.position.set(-0.8 - 1.6 - 2.95, -1.35, 0);
  g.add(array);

  // Momentum trim flap at the aft end of the shield.
  const flap = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 2.4), coldLayer);
  flap.position.set(-L - 0.5, 0.9, 0);
  flap.rotation.set(0, Math.PI / 2, 0);
  flap.rotateX(-0.5);
  g.add(flap);

  const hga = dish(0.6, 0.18, std({ color: 0xd8dbe2, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide }));
  hga.rotation.x = Math.PI; // open toward −Y: Earth is on the Sun side from L2
  hga.position.set(0.4, -2.1, 1.1);
  g.add(hga);
  g.add(strut(new THREE.Vector3(0.2, -1.4, 0.9), new THREE.Vector3(0.4, -2.05, 1.1), 0.05, frame));

  // --- Deployable tower and the telescope (cold side, +Y) -----------------
  const black = std({ color: 0x17181d, metalness: 0.3, roughness: 0.75 });
  g.add(strut(new THREE.Vector3(-0.8, 0.1, 0), new THREE.Vector3(-0.8, 2.6, 0), 0.32, black));

  const C = new THREE.Vector3(0, 5.1, 0); // primary mirror centre
  // ISIM (instrument module) and backplane, behind the primary.
  const isim = new THREE.Mesh(new THREE.BoxGeometry(2.0, 2.4, 2.2), black);
  isim.position.set(-1.6, C.y - 0.5, 0);
  g.add(isim);
  const backplane = new THREE.Mesh(
    new THREE.CylinderGeometry(3.15, 3.15, 0.45, 6).rotateZ(-Math.PI / 2),
    black,
  );
  backplane.position.set(-0.4, C.y, 0);
  g.add(backplane);

  // Primary: flat-top hexes on an axial grid of radius 2, centre omitted —
  // 6 + 12 = 18 segments, the outer columns being the two folding wings.
  // Slightly rough so the gold catches broad light: on the cold side the
  // mirror sees only starlight and the faint view light, and a near-perfect
  // mirror there just reflects black sky.
  const gold = std({ color: 0xf2c45c, metalness: 0.9, roughness: 0.34 });
  const R = 0.762; // circumradius of a 1.32 m flat-to-flat hexagon
  const pitch = R + 0.008; // segment gaps
  // CylinderGeometry with 6 sides has a vertex on +Z; turned so its axis is
  // +X, the faces lie in the Y–Z plane with flat edges top and bottom.
  const segGeo = new THREE.CylinderGeometry(R, R, 0.08, 6).rotateZ(-Math.PI / 2);
  const ROC = 15.88; // primary radius of curvature, m
  const focus = new THREE.Vector3(ROC, C.y, 0);
  const plusX = new THREE.Vector3(1, 0, 0);
  for (let q = -2; q <= 2; q++) {
    for (let r = -2; r <= 2; r++) {
      if (Math.abs(q + r) > 2 || (q === 0 && r === 0)) continue;
      const z = 1.5 * pitch * q;
      const y = Math.sqrt(3) * pitch * (r + q / 2);
      const seg = new THREE.Mesh(segGeo, gold);
      // Sag of the concave primary, and each segment tilted to face the
      // centre of curvature.
      seg.position.set((y * y + z * z) / (2 * ROC), C.y + y, z);
      seg.quaternion.setFromUnitVectors(plusX, focus.clone().sub(seg.position).normalize());
      g.add(seg);
    }
  }

  // Aft optics baffle through the central hole.
  const aft = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.38, 1.1, 24).rotateZ(-Math.PI / 2), black);
  aft.position.set(0.55, C.y, 0);
  g.add(aft);

  // Secondary mirror on its tripod: one upper strut, two lower.
  const smX = 7.2;
  const sm = new THREE.Mesh(new THREE.CylinderGeometry(0.37, 0.37, 0.12, 32).rotateZ(-Math.PI / 2), gold);
  sm.position.set(smX, C.y, 0);
  g.add(sm);
  const smHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.35, 32).rotateZ(-Math.PI / 2), black);
  smHousing.position.set(smX + 0.22, C.y, 0);
  g.add(smHousing);
  const smAt = new THREE.Vector3(smX + 0.2, C.y, 0);
  const strutMat = std({ color: 0x24262c, metalness: 0.4, roughness: 0.6 });
  g.add(strut(smAt, new THREE.Vector3(0.35, C.y + 3.25, 0), 0.06, strutMat));
  g.add(strut(smAt, new THREE.Vector3(0.35, C.y - 2.0, 2.5), 0.06, strutMat));
  g.add(strut(smAt, new THREE.Vector3(0.35, C.y - 2.0, -2.5), 0.06, strutMat));

  g.scale.setScalar(CRAFT_SCALE);
  return g;
}

/* ------------------------------------------------------------------ *
 * Roman
 * ------------------------------------------------------------------ */

/**
 * Nancy Grace Roman Space Telescope: 12.7 m long. A six-sided spacecraft at the
 * back, the instruments on an open truss above it, then the outer barrel round
 * the 2.4 m mirror and the faceted aperture cover, unfolded into a visor that
 * reaches farthest on the Sun side. The Solar Array Sun Shield is six panels in
 * three columns, each about 2.1 x 3 m, tapering toward the front as the real
 * ones do; the outer columns are the pair that swung out after launch.
 *
 * `folded`: roughly as it was launched, to fit the fairing. The outer panels lie
 * over the middle ones, the visor is packed on the rim and the dish is tucked in.
 */
export function createRoman({ folded = false } = {}) {
  const a = new Assembly();
  const f = finishes();
  const R = 1.52, B0 = 4.25, B1 = 8.7; // outer barrel

  // --- Spacecraft bus ---------------------------------------------------------
  a.add(f.goldTaut, turned([[-0.55, 1.28], [-0.52, 1.36], [0.02, 1.36]], 72));
  a.add(f.metal, [hoop(-0.54, 1.32, 0.04), hoop(-0.2, 1.37, 0.025)]);
  a.add(f.dark, annulus(-0.3, 0, 1.3, { facing: -1 }));
  a.add(f.grey, prism(0, 2.0, 2.05, 2.05, 6, 0));
  for (let k = 0; k < 6; k++) {
    const deg = 30 + k * 60, flat = 2.05 * Math.cos(Math.PI / 6);
    const onto = (x, y, z) => new THREE.Matrix4().makeRotationX((deg - 270) * Math.PI / 180).multiply(new THREE.Matrix4().makeTranslation(x, y, z));
    a.add(k % 2 ? f.whiteBlanket : f.plates, softBox(1.74, 0.07, 1.84, 0.02), onto(1.0, flat + 0.02, 0));
    // Lifting points: three pads joined by bars, all round the bus.
    const pads = [[0.45, 0], [1.4, -0.55], [1.4, 0.55]];
    a.add(f.metal, pads.flatMap(([x, z]) => [
      rod(new THREE.Vector3(1.05, flat + 0.1, 0), new THREE.Vector3(x, flat + 0.1, z), 0.022, 6), box(0.13, 0.07, 0.13, x, flat + 0.08, z),
    ]), new THREE.Matrix4().makeRotationX((deg - 270) * Math.PI / 180));
    a.add(k % 3 === 1 ? f.dark : f.radiator, box(0.5, 0.02, 0.34, 0.62, flat + 0.065, k % 2 ? 0.62 : -0.62), new THREE.Matrix4().makeRotationX((deg - 270) * Math.PI / 180));
    const edge = k * 60;
    a.add(f.metal, rod(at(0, 2.05, edge), at(2.0, 2.05, edge), 0.035, 6));
  }
  for (const deg of [60, 120, 240, 300]) thrusters(a, f, at(0.05, 1.95, deg), new THREE.Vector3(-1, 0, 0), at(0, 1, deg));

  // --- Instruments on their carrier, between bus and barrel ---------------------
  for (let k = 0; k < 6; k++) {
    a.add(f.dark, [
      rod(at(2.0, 1.85, k * 60), at(4.22, 1.42, k * 60 + 30), 0.05), rod(at(2.0, 1.85, k * 60 + 60), at(4.22, 1.42, k * 60 + 30), 0.05),
      rod(at(4.2, 1.42, k * 60 + 30), at(4.2, 1.42, k * 60 + 90), 0.05),
    ]);
  }
  a.add(f.whiteBlanket, turned([[3.55, 1.05], [3.6, 1.32], [4.1, 1.36], [4.3, 1.4]], 48));
  // The wide-field camera, with its black radiator toward the cold side.
  a.add(f.silver, softBox(1.5, 1.35, 1.7, 0.06, 2.85, 0.75, -0.55));
  a.add(f.platesDark, softBox(1.75, 0.07, 1.75, 0.02, 2.9, 1.62, -0.55));
  a.add(f.metal, [[-1.3, 2.2], [0.2, 2.2], [-1.3, 3.5], [0.2, 3.5]].map(([z, x]) => rod(new THREE.Vector3(x, 1.3, z), new THREE.Vector3(x, 1.6, z), 0.03)));
  // The coronagraph beside it.
  a.add(f.silver, softBox(1.2, 1.0, 1.15, 0.06, 2.75, 0.55, 1.05));
  a.add(f.gold, softBox(0.6, 0.5, 0.7, 0.05, 2.5, -0.5, 0.2));

  // --- Outer barrel ----------------------------------------------------------------
  a.add(f.silverTaut, [shell(B0, B1, R, R, { seg: 96 }), turned([[B0 - 0.05, R - 0.18], [B0, R]], 96)]);
  for (const x of [B0 + 0.02, 5.35, 6.45, 7.55, B1 - 0.03]) a.add(f.metal, hoop(x, R, 0.026));
  for (let k = 0; k < 12; k++) a.add(f.metal, rod(at(B0, R + 0.012, k * 30 + 15), at(B1, R + 0.012, k * 30 + 15), 0.012, 5));
  for (const [x, deg] of [[5.0, 250], [6.9, 290], [7.9, 205], [5.9, 335]]) {
    a.add(f.goldTaut, rod(at(x, R, deg), at(x, R + 0.05, deg), 0.08, 14));
  }

  // --- Inside: baffles, the 2.4 m mirror, secondary on six struts --------------------
  a.add(f.black, [shell(B0, B1, R - 0.05, R - 0.05), annulus(B0 + 0.1, 0, R)]);
  for (let x = 5.0; x < B1; x += 0.32) a.add(f.black, annulus(x, R - 0.27, R - 0.05, { seg: 48 }));
  a.add(f.mirror, turned([[4.42, 0.3], [4.47, 0.75], [4.56, 1.2]], 64));
  a.add(f.black, shell(4.4, 5.5, 0.28, 0.2, { seg: 24 }));
  a.add(f.dark, [rod(new THREE.Vector3(7.35, 0, 0), new THREE.Vector3(7.95, 0, 0), 0.3, 32), hoop(7.95, 0.3, 0.03)]);
  a.add(f.metal, annulus(7.96, 0, 0.24, { seg: 32 }));
  for (const deg of [70, 110, 190, 230, 310, 350]) a.add(f.dark, rod(at(7.6, 0.28, deg), at(6.7, R - 0.1, deg), 0.035, 6));

  // --- Aperture cover, deployed --------------------------------------------------------
  // Corners of the visor as [y, z, how far forward it reaches]; mirrored in z.
  const rim = [[-2.1, 0, 12.1], [-1.05, 1.86, 11.75], [0.6, 1.7, 9.95], [1.45, 1.2, 9.05]];
  a.add(f.grey, turned([[B1, R], [B1 + 0.1, R + 0.12], [B1 + 0.14, R + 0.12], [B1 + 0.14, R - 0.05]], 72));
  if (folded) {
    a.add(f.silverTaut, turned([[B1 + 0.1, R + 0.1], [B1 + 0.42, R + 0.06], [B1 + 0.5, R - 0.2], [B1 + 0.52, 0]], 48));
  } else for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const [p, q] = [rim[i], rim[i + 1]];
      const base = ([y, z], k) => new THREE.Vector3(B1 + 0.05, y * k, s * z * k);
      const tip = ([y, z, x], k) => new THREE.Vector3(x, y * k, s * z * k);
      const quad = (k) => [base(p, 0.9 * k), base(q, 0.9 * k), tip(q, k), tip(p, k)];
      a.add(f.silverTaut, facet(...quad(1)));
      a.add(f.blackBlanket, facet(...quad(0.975)));
      a.add(f.metal, [rod(tip(p, 0.99), tip(q, 0.99), 0.03, 6), rod(base(q, 0.89), tip(q, 0.99), 0.026, 6)]);
    }
  }
  if (!folded) a.add(f.metal, rod(new THREE.Vector3(B1 + 0.05, -2.1 * 0.89, 0), new THREE.Vector3(12.1, -2.08, 0), 0.03, 6));

  // --- Solar Array Sun Shield, Sun side (−Y) ---------------------------------------------
  const Y = -2.22, X0 = 3.0, X1 = 5.98, X2 = 6.03, X3 = 9.0;
  const panels = [[[X0, -1.02], [X1, -1.02], [X1, 1.02], [X0, 1.02]], [[X2, -0.86], [7.9, -0.86], [8.25, -0.72], [X3, -0.36], [X3, 0.36], [8.25, 0.72], [7.9, 0.86], [X2, 0.86]]];
  for (const s of [-1, 1]) {
    const order = (o) => (s > 0 ? o : o.reverse()).map(([x, z]) => [x, s * z]);
    panels.push(order([[X0, 1.09], [X1, 1.09], [X1, 3.2], [X0, 3.2]]));
    panels.push(order([[X2, 0.94], [7.9, 0.94], [X3, 1.3], [X3, 2.53], [6.75, 3.27], [X2, 3.27]]));
  }
  // Folded, an outer panel is turned over about its hinge onto the middle one.
  panels.forEach((o, i) => solarPlate(a, f, f.cellsPlum, folded && i > 1 ? o.map(([x, z]) => [x, Math.sign(z) * (2.11 - Math.abs(z))]).reverse() : o, folded && i > 1 ? Y - (i < 4 ? 0.08 : 0.16) : Y));
  for (const x of [X0 + 0.7, X0 + 2.2, X2 + 0.4, X2 + 1.5]) {
    a.add(f.metal, [-1, 1].map((s) => box(0.09, 0.1, 0.2, x, Y + 0.04, s * (x < X2 ? 1.055 : 0.9))));
    // The bright fittings that dot the real panels.
    for (const z of folded ? [] : [-2.7, -1.65, -0.55, 0.55, 1.65, 2.7]) a.add(f.radiator, box(0.1, 0.012, 0.1, x, Y - 0.008, z));
  }
  // The frame that stands it off the barrel.
  for (const s of [-1, 1]) {
    const rail = (x) => new THREE.Vector3(x, Y + 0.12, s * 0.95);
    a.add(f.metal, rod(rail(X0 + 0.1), rail(8.4), 0.05));
    for (const [x0, x1] of [[3.4, 4.5], [5.4, 4.5], [5.4, 6.4], [7.3, 6.4], [7.3, 8.3]]) a.add(f.metal, rod(rail(x0), at(x1, R, s > 0 ? 52 : 128), 0.036));
    a.add(f.metal, [rod(at(2.0, 1.95, s > 0 ? 60 : 120), rail(3.4), 0.05), rod(at(2.0, 1.95, s > 0 ? 0 : 180), at(4.4, R, s > 0 ? 20 : 160), 0.05)]);
    if (!folded) a.add(f.metal, rod(rail(5.4), new THREE.Vector3(5.4, Y + 0.08, s * 2.6), 0.03));
  }

  // --- High-gain antenna, 1.7 m, toward Earth (and so the Sun) from L2 ----------------------
  if (folded) antenna(a, f, new THREE.Vector3(1.0, -1.95, 0.3), new THREE.Vector3(0, -1, 0), 0.85, { depth: 0.24 });
  else a.add(f.metal, [rod(new THREE.Vector3(0.35, -1.75, 0.3), new THREE.Vector3(-0.55, -2.35, 0.3), 0.06), rod(new THREE.Vector3(-0.55, -2.35, 0.3), new THREE.Vector3(-0.6, -2.95, 0.3), 0.055), box(0.22, 0.2, 0.22, -0.55, -2.35, 0.3)]);
  if (!folded) antenna(a, f, new THREE.Vector3(-0.6, -3.0, 0.3), new THREE.Vector3(0, -1, 0), 0.85, { depth: 0.3 });

  return a.build(CRAFT_SCALE);
}

/* ------------------------------------------------------------------ *
 * Euclid
 * ------------------------------------------------------------------ */

/**
 * ESA's Euclid: 4.7 m tall, 3.7 m across. +X is up the long axis, which is also
 * the telescope's line of sight. A low six-sided service module; on it the
 * payload module, gold-wrapped instruments under the ribbed white baffle of the
 * 1.2 m telescope, whose mouth is cut at a slant, longest on the Sun side; and
 * a flat sunshield standing the full height behind it, solar cells outward and
 * crinkled foil toward the telescope.
 */
export function createEuclid() {
  const a = new Assembly();
  const f = finishes();
  const Y = -1.62; // sunshield

  // --- Service module ------------------------------------------------------------
  a.add(f.goldTaut, prism(0.14, 1.06, 1.62, 1.62, 6, 0));
  a.add(f.gold, prism(1.04, 1.12, 1.58, 1.5, 6, 0));
  for (let k = 0; k < 6; k++) {
    const turn = new THREE.Matrix4().makeRotationX((30 + k * 60 - 270) * Math.PI / 180);
    const flat = 1.62 * Math.cos(Math.PI / 6);
    a.add(f.platesDark, box(0.78, 0.05, 1.36, 0.6, flat + 0.02, 0), turn);
    if (k % 2) a.add(f.radiator, box(0.42, 0.02, 0.5, 0.62, flat + 0.055, 0.3), turn);
    else a.add(f.metal, [box(0.2, 0.06, 0.24, 0.75, flat + 0.06, -0.35), box(0.14, 0.05, 0.3, 0.42, flat + 0.055, 0.3)], turn);
    a.add(f.rail, rod(at(0.14, 1.62, k * 60), at(1.06, 1.62, k * 60), 0.03, 6));
  }
  a.add(f.metal, [hoop(0.02, 0.94, 0.05), shell(-0.02, 0.16, 0.94, 0.94), hoop(0.12, 1.3, 0.025)]);
  a.add(f.blackBlanket, annulus(0.13, 0, 1.45, { facing: -1, seg: 6 }));
  for (const [y, z] of [[1.25, 0.75], [1.25, -0.75], [-1.2, 0.85], [-1.2, -0.85], [0, 1.6], [0, -1.6]]) {
    thrusters(a, f, new THREE.Vector3(0.02, y, z), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(-0.4, y, z));
    a.add(f.goldTaut, rod(new THREE.Vector3(0.02, y, z), new THREE.Vector3(0.25, y * 0.9, z * 0.9), 0.04, 8));
  }
  antenna(a, f, new THREE.Vector3(-0.14, -0.35, 0.25), new THREE.Vector3(-0.85, -0.5, 0), 0.35, { depth: 0.1 });

  // --- Payload module: instruments under blankets, on their base plate -------------
  a.add(f.gold, [softBox(0.78, 1.75, 2.2, 0.06, 1.52, 0.32, 0), softBox(0.5, 0.5, 1.5, 0.05, 1.42, -0.85, 0)]);
  a.add(f.whiteBlanket, softBox(0.6, 0.06, 1.0, 0.02, 1.52, 1.22, 0.42));
  a.add(f.platesDark, box(0.6, 0.05, 0.72, 1.52, 1.22, -0.55));
  for (const s of [-1, 1]) {
    a.add(f.silver, softBox(0.52, 0.8, 0.07, 0.02, 1.52, 0.45, s * 1.12));
    a.add(f.radiator, box(0.42, 0.42, 0.02, 1.5, -0.2, s * 1.12));
  }
  a.add(f.goldTaut, turned([[1.9, 1.02], [1.93, 1.06], [2.0, 1.06], [2.03, 0.94]], 48));

  // --- Baffle ------------------------------------------------------------------------
  const T0 = 2.02, T1 = 4.15, r = 0.88, cut = 0.24; // cut: how much longer the Sun side is
  const wall = (rr, x1 = T1) => slant(shell(T0, x1, rr, rr, { seg: 72 }), T0, T1, cut);
  a.add(f.white, wall(r));
  for (let k = 1; k <= 8; k++) {
    // Stiffening ribs, tilting with the wall as it climbs.
    const x = T0 + (T1 - T0) * k / 8.6;
    a.add(f.white, slant(hoop(x, r + 0.008, 0.022), T0, T1, cut));
  }
  const lip = turned([[T1 - 0.02, r - 0.07], [T1, r - 0.06], [T1 + 0.02, r - 0.02], [T1, r + 0.02], [T1 - 0.05, r + 0.02]], 72);
  a.add(f.white, slant(lip, T0, T1, cut));
  a.add(f.black, [wall(r - 0.05, T1 - 0.02), annulus(2.1, 0, r - 0.05)]);
  a.add(f.mirror, turned([[2.2, 0.17], [2.22, 0.38], [2.27, 0.6]], 48));
  a.add(f.dark, rod(new THREE.Vector3(3.5, 0, 0), new THREE.Vector3(3.8, 0, 0), 0.2, 28));
  a.add(f.metal, annulus(3.805, 0, 0.15, { seg: 28 }));
  for (const deg of [90, 210, 330]) a.add(f.dark, facet(at(3.55, 0.18, deg), at(3.55, r - 0.06, deg), at(3.72, r - 0.06, deg), at(3.72, 0.18, deg)));

  // --- Sunshield ----------------------------------------------------------------------
  const W = 1.55, H = 4.7;
  const outline = [[0.12, -W], [H - 0.35, -W], [H, -W + 0.42], [H, W - 0.42], [H - 0.35, W], [0.12, W]];
  a.add(f.goldTaut, plate(outline, Y, 0.07));
  a.add(f.silver, plate(outline.map(([x, z]) => [x + (2.4 - x) * 0.03, z * 0.96]), Y + 0.07, 0.025));
  for (const s of [-1, 0, 1]) solarPlate(a, f, f.cellsBlue, [[0.3, s * 1.0 - 0.48], [3.35, s * 1.0 - 0.48], [3.35, s * 1.0 + 0.48], [0.3, s * 1.0 + 0.48]], Y - 0.055, { thick: 0.045 });
  a.add(f.tiles, plate([[3.48, -W + 0.06], [H - 0.38, -W + 0.06], [H - 0.06, -W + 0.46], [H - 0.06, W - 0.46], [H - 0.38, W - 0.06], [3.48, W - 0.06]], Y - 0.03, 0.03));
  a.add(f.rail, outline.map((p, i) => {
    const q = outline[(i + 1) % outline.length];
    return rod(new THREE.Vector3(p[0], Y + 0.03, p[1]), new THREE.Vector3(q[0], Y + 0.03, q[1]), 0.045, 6);
  }));
  for (const s of [-1, 1]) {
    a.add(f.rail, [
      rod(new THREE.Vector3(1.05, -0.35, s * 1.42), new THREE.Vector3(3.1, Y + 0.08, s * 1.2), 0.04),
      rod(new THREE.Vector3(1.05, -0.9, s * 1.38), new THREE.Vector3(1.9, Y + 0.08, s * 1.3), 0.035),
      rod(new THREE.Vector3(0.6, -1.35, s * 1.0), new THREE.Vector3(0.6, Y + 0.05, s * 1.0), 0.05),
    ]);
    a.add(f.metal, box(0.16, 0.1, 0.16, 3.1, Y + 0.1, s * 1.2));
  }

  return a.build(CRAFT_SCALE);
}

/**
 * Turn a model (in the body frame above) to its real Sun-facing attitude.
 *
 * `toSun` is the unit vector from the spacecraft to the Sun. The shield's
 * normal (−Y) is put on it exactly. For the free roll about that line, the
 * boresight is laid along the component of ecliptic north perpendicular to
 * the Sun — a fixed, stated choice, since the true pointing depends on the
 * observation schedule.
 */
export function orientToSun(object, toSun) {
  const { x, y, z } = bodyAxes(toSun);
  object.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** The body frame `orientToSun` applies, as world-space unit vectors. */
export function bodyAxes(toSun) {
  const s = toSun.clone().normalize();
  const y = s.clone().negate();
  const north = new THREE.Vector3(0, 0, 1);
  const x = north.sub(s.clone().multiplyScalar(north.dot(s))).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return { x, y, z };
}
