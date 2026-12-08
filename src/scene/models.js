import * as THREE from 'three';

/**
 * Spacecraft models for the L2 telescopes, built in metres from published
 * dimensions and simplified to what reads at this size.
 *
 * Both share one body frame, so one rotation puts either into a real attitude:
 *   +X  boresight — the direction the telescope looks
 *   +Y  away from the Sun — the sunshield / solar-array sunshield faces −Y
 *   +Z  completes the right-handed set
 *
 * Both observatories are required to keep their shields square-on to the Sun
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
 * Nancy Grace Roman Space Telescope, simplified.
 *   2.4 m primary inside a baffled outer barrel
 *   Deployable aperture cover, open, hinged on the Sun side as a visor
 *   Solar Array Sun Shield: a flat main panel plus two angled wings, Sun side
 *   Hexagonal spacecraft bus at the aft end with its high-gain antenna
 */
export function createRoman() {
  const g = new THREE.Group();

  const mli = std({ color: 0xdfe3ea, metalness: 0.15, roughness: 0.65, side: THREE.DoubleSide });
  const black = std({ color: 0x0d0e12, metalness: 0.2, roughness: 0.85, side: THREE.BackSide });
  const busMat = std({ color: 0x8c919c, metalness: 0.45, roughness: 0.55 });
  const frame = std({ color: 0x5c6070, metalness: 0.6, roughness: 0.5 });

  // Outer barrel along +X, white MLI outside, black baffle inside.
  const barrelLen = 5.4, barrelR = 1.5, barrelX0 = 0.2;
  const along = (geo) => geo.rotateZ(-Math.PI / 2);
  const barrel = new THREE.Mesh(along(new THREE.CylinderGeometry(barrelR, barrelR, barrelLen, 64, 1, true)), mli);
  barrel.position.x = barrelX0 + barrelLen / 2;
  g.add(barrel);
  const baffle = new THREE.Mesh(along(new THREE.CylinderGeometry(barrelR * 0.985, barrelR * 0.985, barrelLen, 64, 1, true)), black);
  baffle.position.copy(barrel.position);
  g.add(baffle);

  // Primary (2.4 m) at the back of the tube, secondary on a spider in front.
  const mirror = std({ color: 0xdce3ec, metalness: 1, roughness: 0.12 });
  const pm = new THREE.Mesh(along(new THREE.CylinderGeometry(1.2, 1.2, 0.1, 48)), mirror);
  pm.position.x = barrelX0 + 0.35;
  g.add(pm);
  const smX = barrelX0 + 3.0;
  const sm = new THREE.Mesh(along(new THREE.CylinderGeometry(0.28, 0.28, 0.25, 32)), std({ color: 0x1a1b20, metalness: 0.4, roughness: 0.6 }));
  sm.position.x = smX;
  g.add(sm);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + Math.PI / 2;
    g.add(strut(
      new THREE.Vector3(smX, 0, 0),
      new THREE.Vector3(smX - 0.4, Math.sin(a) * barrelR * 0.98, Math.cos(a) * barrelR * 0.98),
      0.03, frame,
    ));
  }

  // Deployable aperture cover, open: hinged on the Sun-side rim and swung
  // forward, so it hangs past the aperture as a sunshade.
  const lid = new THREE.Mesh(new THREE.CircleGeometry(barrelR * 1.02, 48).rotateX(-Math.PI / 2), mli);
  const hingeX = barrelX0 + barrelLen;
  lid.position.set(hingeX + barrelR * 1.02 * Math.cos(0.2), -barrelR + barrelR * 1.02 * Math.sin(0.2), 0);
  lid.rotation.z = 0.2; // tilted slightly up from the tube axis
  g.add(lid);

  // Bus: hexagonal prism behind the barrel.
  const bus = new THREE.Mesh(along(new THREE.CylinderGeometry(2.1, 2.1, 1.9, 6)), busMat);
  bus.position.x = barrelX0 - 0.95;
  g.add(bus);
  // Instrument carrier ring between bus and barrel.
  const carrier = new THREE.Mesh(along(new THREE.CylinderGeometry(1.75, 2.0, 0.4, 6)), busMat);
  carrier.position.x = barrelX0 - 0.05;
  g.add(carrier);

  // Solar Array Sun Shield on the Sun side (−Y): main panel plus two wings.
  const cells = std({ color: 0x1c2a58, metalness: 0.4, roughness: 0.35, side: THREE.DoubleSide });
  const sassLen = 7.6, sassX = barrelX0 - 1.9 + sassLen / 2, sassY = -2.25, mainHalfW = 2.3;
  const main = new THREE.Mesh(new THREE.BoxGeometry(sassLen, 0.06, mainHalfW * 2), cells);
  main.position.set(sassX, sassY, 0);
  g.add(main);
  for (const s of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(sassLen, 0.06, 1.9), cells);
    // Hinged on the main panel's edge and angled up around the barrel.
    const tilt = 0.7;
    wing.position.set(sassX, sassY + Math.sin(tilt) * 0.95, s * (mainHalfW + Math.cos(tilt) * 0.95));
    wing.rotation.x = -s * tilt; // rotation about X tips +Z down, so negate to fold up
    g.add(wing);
  }
  g.add(strut(new THREE.Vector3(barrelX0 + 1, -barrelR, 0), new THREE.Vector3(barrelX0 + 1, sassY, 0), 0.06, frame));
  g.add(strut(new THREE.Vector3(barrelX0 + 4, -barrelR, 0), new THREE.Vector3(barrelX0 + 4, sassY, 0), 0.06, frame));

  // High-gain antenna on a boom off the bus, facing the Sun/Earth side.
  const hga = dish(0.85, 0.25, std({ color: 0xd8dbe2, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide }));
  hga.rotation.x = Math.PI;
  hga.position.set(barrelX0 - 1.6, -1.7, 2.6);
  g.add(hga);
  g.add(strut(new THREE.Vector3(barrelX0 - 1.4, -0.6, 1.6), new THREE.Vector3(barrelX0 - 1.6, -1.6, 2.6), 0.06, frame));

  g.scale.setScalar(CRAFT_SCALE);
  return g;
}

/* ------------------------------------------------------------------ *
 * Euclid
 * ------------------------------------------------------------------ */

/**
 * ESA's Euclid, simplified. Published envelope: 4.7 m tall, 3.7 m across.
 *   Service module at the base (+X is up the long axis, which is also the
 *   telescope's line of sight), the 1.2 m Korsch telescope inside a baffled
 *   payload module above it, and a flat sunshield down the Sun side carrying
 *   the solar cells. K-band high-gain antenna under the service module.
 */
export function createEuclid() {
  const g = new THREE.Group();
  const along = (geo) => geo.rotateZ(-Math.PI / 2);

  const svmMat = std({ color: 0xb8a47a, metalness: 0.55, roughness: 0.45 }); // gold-tinted MLI
  const plmMat = std({ color: 0x9aa0ab, metalness: 0.45, roughness: 0.5 }); // silvered MLI
  const black = std({ color: 0x0b0c10, metalness: 0.2, roughness: 0.9, side: THREE.BackSide });
  const frame = std({ color: 0x5c6070, metalness: 0.6, roughness: 0.5 });

  // Service module: hexagonal prism, 3.1 m across.
  const svm = new THREE.Mesh(along(new THREE.CylinderGeometry(1.55, 1.55, 1.25, 6)), svmMat);
  svm.position.x = 0.62;
  g.add(svm);

  // Payload module: the telescope's baffle tube.
  const plmLen = 3.2, plmR = 0.95;
  const plm = new THREE.Mesh(along(new THREE.CylinderGeometry(plmR, plmR * 1.08, plmLen, 48, 1, true)), plmMat);
  plm.position.x = 1.25 + plmLen / 2;
  plm.material.side = THREE.DoubleSide;
  g.add(plm);
  const baffle = new THREE.Mesh(along(new THREE.CylinderGeometry(plmR * 0.98, plmR * 1.06, plmLen, 48, 1, true)), black);
  baffle.position.copy(plm.position);
  g.add(baffle);
  // Base plate of the payload module and the 1.2 m primary deep inside it.
  const plate = new THREE.Mesh(along(new THREE.CylinderGeometry(1.35, 1.35, 0.12, 48)), plmMat);
  plate.position.x = 1.3;
  g.add(plate);
  const primary = new THREE.Mesh(along(new THREE.CylinderGeometry(0.6, 0.6, 0.05, 40)), std({ color: 0xdfe6ee, metalness: 1, roughness: 0.15 }));
  primary.position.x = 1.45;
  g.add(primary);

  // Sunshield down the Sun side (−Y), full height, carrying the solar cells.
  const cells = std({ color: 0x1c2a58, metalness: 0.4, roughness: 0.35, side: THREE.DoubleSide });
  const shield = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.06, 3.7), cells);
  shield.position.set(2.3, -1.75, 0);
  g.add(shield);
  // Its top edge is canted toward the telescope, shading the aperture.
  const lip = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.06, 3.7), cells);
  lip.position.set(4.6 + 0.4, -1.75 + 0.2, 0);
  lip.rotation.z = 0.45;
  g.add(lip);
  for (const z of [-1.4, 1.4]) {
    g.add(strut(new THREE.Vector3(0.8, -1.3, z), new THREE.Vector3(0.8, -1.72, z), 0.05, frame));
    g.add(strut(new THREE.Vector3(3.8, -plmR, z * 0.5), new THREE.Vector3(3.8, -1.72, z), 0.05, frame));
  }

  // High-gain antenna under the service module.
  const hga = dish(0.35, 0.1, std({ color: 0xd8dbe2, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide }));
  hga.rotation.z = Math.PI / 2; // open toward −X (below the craft)
  hga.position.set(-0.35, -0.6, 0.8);
  g.add(hga);

  g.scale.setScalar(CRAFT_SCALE);
  return g;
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
