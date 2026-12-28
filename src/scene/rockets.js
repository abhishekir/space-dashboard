import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Launch-vehicle models, in metres, standing on +Y with the base of the first
 * stage at y = 0. Each comes in pieces that can move and come apart: the launch
 * view flies them, and the model view stands the same thing up at scale M.
 *
 * `falconVehicle()` and `starshipVehicle()` return
 *   root      everything, assembled
 *   booster   first stage (Falcon Heavy: the core), base at its own origin
 *   sides     Falcon Heavy's two side boosters
 *   upper     second stage and whatever is on it, origin at the separation plane
 *   upperY    height of that plane; `height`, of the whole
 *   anchor    how far up an empty first stage its weight sits: what it turns about
 *   engines   where the nozzles are: { booster, upper }, each { places, y, radius }
 *   fairing   its two halves; `payload`, what is inside or on top
 *   pose()    moves legs, fins, flaps and doors, and heats nozzles and tiles
 */
export const M = 1 / 12; // scene units per metre in the model view

/**
 * Stainless barrel sections, as a canvas texture: Starship is stacked from
 * ~1.83 m welded rings, each rolled from sheets with staggered vertical seams.
 * Four rings per tile; callers set repeat.y = ring count / 4.
 * Returns { map, rough } — colour with faint panel-to-panel variation (real
 * sheets never match), and a roughness map where welds and seams scatter more.
 */
function steelTextures() {
  const W = 512, H = 1024, RING = H / 4;
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const colC = mk(), rC = mk();
  const col = colC.getContext('2d'), r = rC.getContext('2d');

  r.fillStyle = 'rgb(105,105,105)';
  r.fillRect(0, 0, W, H);
  for (let k = 0; k < 4; k++) {
    const y0 = k * RING;
    const seams = 3;
    const off = (k % 2) * (W / seams / 2);
    for (let s = 0; s < seams; s++) {
      const x0 = (off + (s * W) / seams) % W;
      const tone = 214 + Math.round((Math.random() - 0.5) * 20);
      col.fillStyle = `rgb(${tone},${tone + 2},${tone + 6})`;
      col.fillRect(x0, y0, W / seams, RING);
      if (x0 + W / seams > W) col.fillRect(x0 - W, y0, W / seams, RING);
      // vertical seam
      r.fillStyle = 'rgb(150,150,150)';
      r.fillRect(x0 - 1, y0, 2, RING);
    }
    // circumferential weld, with a slightly darker heat-tint either side
    col.fillStyle = 'rgba(120,105,90,0.35)';
    col.fillRect(0, y0, W, 5);
    r.fillStyle = 'rgb(160,160,160)';
    r.fillRect(0, y0, W, 3);
  }
  // Long vertical polish streaks.
  for (let i = 0; i < 260; i++) {
    const x = Math.random() * W;
    const a = Math.random() * 0.06;
    r.fillStyle = `rgba(${Math.random() < 0.5 ? 0 : 255},${Math.random() < 0.5 ? 0 : 255},${Math.random() < 0.5 ? 0 : 255},${a})`;
    r.fillRect(x, 0, 1 + Math.random() * 2, H);
  }
  const wrap = (c, srgb) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 8;
    return t;
  };
  return { map: wrap(colC, true), rough: wrap(rC, false) };
}

/** Hexagonal heat-shield tiles: near-black, each a touch different, light grout lines. */
function tileTexture() {
  const W = 512, H = 512, R = 16;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3a3c42';
  ctx.fillRect(0, 0, W, H);
  const dx = R * Math.sqrt(3), dy = R * 1.5;
  for (let row = -1; row * dy < H + R; row++) {
    for (let colI = -1; colI * dx < W + R; colI++) {
      const cx = colI * dx + (row % 2 ? dx / 2 : 0), cy = row * dy;
      const v = 18 + Math.round(Math.random() * 12);
      ctx.fillStyle = `rgb(${v},${v},${v + 3})`;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 6 + (k * Math.PI) / 3;
        const x = cx + Math.cos(a) * (R - 1.2), y = cy + Math.sin(a) * (R - 1.2);
        if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** A grid fin with real depth: crossed bars in a frame, lying flat, root edge at the origin and span along +X. */
function gridFin(span, width, depth, cells, bar, diagonal = false) {
  const parts = [];
  const put = (w, h, d, x, z, turn = 0) => {
    parts.push(new THREE.BoxGeometry(w, h, d).rotateY(turn).translate(x, 0, z));
  };
  const rows = Math.max(2, Math.round((cells * width) / span));
  if (diagonal) {
    // Bars at 45°, clipped to the frame by length.
    const step = (span / cells) * Math.SQRT2;
    for (const dir of [1, -1]) {
      for (let c = -width; c < span + width; c += step) {
        // The line x − c = dir·z, inside [0, span] × [−w/2, w/2].
        const z0 = -width / 2, z1 = width / 2;
        let a = z0, b = z1;
        const atX = (z) => c + dir * z;
        const zFor = (x) => (x - c) * dir;
        const lo = Math.min(zFor(0), zFor(span)), hi = Math.max(zFor(0), zFor(span));
        a = Math.max(a, lo); b = Math.min(b, hi);
        if (b - a < step * 0.2) continue;
        const mid = (a + b) / 2;
        put((b - a) * Math.SQRT2, depth, bar, atX(mid), mid, -dir * Math.PI / 4);
      }
    }
  } else {
    for (let k = 1; k < cells; k++) put(bar, depth, width, (k / cells) * span, 0);
    for (let k = 1; k < rows; k++) put(span, depth, bar, span / 2, (k / rows - 0.5) * width);
  }
  const edge = bar * 2.2;
  put(span, depth * 1.1, edge, span / 2, width / 2);
  put(span, depth * 1.1, edge, span / 2, -width / 2);
  put(edge, depth * 1.1, width, span, 0);
  put(edge * 1.6, depth * 1.2, width * 0.8, edge * 0.8, 0);
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

/** An engine bell, throat at the top and exit `len` below, `exitR` across at the exit. */
function bell(throatR, exitR, len, seg = 32) {
  const pts = [];
  for (let k = 0; k <= 18; k++) {
    const t = k / 18;
    pts.push(new THREE.Vector2(throatR + (exitR - throatR) * t ** 0.62, -t * len));
  }
  // A lip, so the exit has a thickness from below.
  pts.push(new THREE.Vector2(exitR * 0.955, -len), new THREE.Vector2(exitR * 0.94, -len * 0.98));
  return new THREE.LatheGeometry(pts, seg);
}

const _hot = new THREE.Color();
/** What a nozzle glows like at `x`, 0 cold to 1 at full burn. */
function glow(material, x) {
  material.emissive.copy(_hot.setRGB(1, 0.16 + 0.12 * x, 0.02 + 0.03 * x));
  material.emissiveIntensity = x * x * 2.6;
}

function nozzles(places, y, geometry, material) {
  const mesh = new THREE.InstancedMesh(geometry, material, places.length);
  const m = new THREE.Matrix4();
  places.forEach(([x, z], i) => mesh.setMatrixAt(i, m.makeTranslation(x, y, z)));
  return mesh;
}

const ringOf = (n, r, phase = 0) => Array.from({ length: n }, (_, k) => {
  const a = (k / n) * Math.PI * 2 + phase;
  return [Math.cos(a) * r, Math.sin(a) * r];
});

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/* ------------------------------------------------------------------ *
 * Starship
 * ------------------------------------------------------------------ */

/**
 * Procedural Super Heavy + Ship, V3, from SpaceX's published figures:
 * Super Heavy 72.3 m and Ship 52.1 m — the 124.4 m stack — both 9 m across.
 *
 *   Booster  33 Raptors (3 / 10 / 20 rings), three grid fins, two chines,
 *            integrated vented hot-staging ring
 *   Ship     6 Raptors (3 sea-level, 3 vacuum), hexagonal heat-shield tiles on
 *            the windward half, two aft flaps and two smaller forward flaps
 *            set toward the leeward side, and the slot satellites leave by
 *
 * Windward (tiled) is +Z. Nozzle, flap and slot sizes are close approximations,
 * not cited figures; nothing on the page quotes them.
 */
export function starshipVehicle() {
  const steelTex = steelTextures();
  const steelFor = (rings) => {
    const map = steelTex.map.clone(); map.repeat.set(1, rings / 4); map.needsUpdate = true;
    const rough = steelTex.rough.clone(); rough.repeat.set(1, rings / 4); rough.needsUpdate = true;
    return new THREE.MeshStandardMaterial({
      color: 0xffffff, map, roughnessMap: rough, metalness: 0.95, roughness: 0.7,
    });
  };
  const RING_M = 1.83; // Starship barrel sections are ~1.83 m welded rings
  const BOOSTER_H = 72.3, SHIP_H = 52.1, NOSE_H = 13, RAD = 4.5;
  const steel = steelFor(BOOSTER_H / RING_M);
  const shipSteel = steelFor((SHIP_H - NOSE_H) / RING_M);
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2f38, metalness: 0.7, roughness: 0.55 });
  const void_ = new THREE.MeshStandardMaterial({ color: 0x0a0b0d, metalness: 0.2, roughness: 0.9, side: THREE.DoubleSide });
  const tileMap = tileTexture();
  const tileMats = [];
  const tilesFor = (rx, ry) => {
    const map = tileMap.clone(); map.repeat.set(rx, ry); map.needsUpdate = true;
    // Lit from within through the same picture, the gaps between tiles glow brightest.
    const m = new THREE.MeshStandardMaterial({ map, metalness: 0.1, roughness: 0.85, color: 0xffffff, emissiveMap: map, emissive: 0x000000 });
    tileMats.push(m);
    return m;
  };
  // Raptor nozzles: dark, slightly warm metal. One material a stage, as each heats on its own.
  const nozzleMat = () => new THREE.MeshStandardMaterial({
    color: 0x7a685c, metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide, emissive: 0x000000,
  });
  const cyl = (r1, r2, h, seg = 96, open = false, t0, tl) => new THREE.CylinderGeometry(r1, r2, h, seg, 1, open, t0, tl);
  const adder = (g) => (geo, mat, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  };

  // --- Super Heavy -------------------------------------------------------
  const booster = new THREE.Group();
  let add = adder(booster);
  const HSR = 2.2; // hot-staging ring height, part of the booster's 72.3 m
  const body = BOOSTER_H - HSR;
  add(cyl(RAD, RAD, body, 96, true), steel, 0, body / 2, 0);
  add(cyl(RAD * 1.005, RAD * 1.01, 1.2, 96, true), dark, 0, 0.6, 0);
  add(new THREE.CircleGeometry(RAD, 64).rotateX(Math.PI / 2), dark, 0, 0.02, 0);
  // The forward dome, seen once Ship has gone.
  add(new THREE.SphereGeometry(RAD * 0.995, 64, 16, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.34, 1), steel, 0, body - 0.1, 0);

  const boosterNozzle = nozzleMat();
  const seaBell = bell(0.3, 0.65, 1.7);
  const boosterPlaces = [...ringOf(3, 0.95, Math.PI / 6), ...ringOf(10, 2.35), ...ringOf(20, 3.75, Math.PI / 20)];
  booster.add(nozzles(boosterPlaces, 0.1, seaBell, boosterNozzle));

  // Chines: two long aerodynamic strakes down the booster.
  for (const a of [Math.PI / 2, -Math.PI / 2]) {
    const chine = add(new THREE.BoxGeometry(0.45, 56, 0.9), steel, Math.sin(a) * (RAD + 0.3), 33, Math.cos(a) * (RAD + 0.3));
    chine.rotation.y = a;
  }

  // Three grid fins (V3 moved from four to three larger ones), below the
  // hot-staging ring. Starship's do not fold away.
  const finMat = new THREE.MeshStandardMaterial({ color: 0x4a4f59, metalness: 0.75, roughness: 0.5 });
  const finGeo = gridFin(4.6, 3.6, 0.9, 9, 0.07);
  const boosterFins = [];
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + Math.PI / 6;
    const mount = new THREE.Group();
    mount.rotation.y = -a;
    const fin = new THREE.Mesh(finGeo, finMat);
    fin.position.set(RAD, body - 3.2, 0);
    mount.add(fin);
    boosterFins.push(fin);
    booster.add(mount);
  }

  // Hot-staging ring: the vented band the ship's engines light against.
  add(cyl(RAD * 0.93, RAD * 0.93, HSR, 96, true), void_, 0, body + HSR / 2, 0);
  add(cyl(RAD * 1.003, RAD * 1.003, 0.25, 96, true), dark, 0, body + 0.12, 0);
  add(cyl(RAD * 1.003, RAD * 1.003, 0.3, 96, true), steel, 0, BOOSTER_H - 0.15, 0);
  const ribs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.24, HSR * 0.96, 0.32), steel, 40);
  {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
    for (let k = 0; k < 40; k++) {
      const a = (k / 40) * Math.PI * 2;
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -a);
      ribs.setMatrixAt(k, m.compose(new THREE.Vector3(Math.cos(a) * RAD * 0.98, body + HSR / 2, Math.sin(a) * RAD * 0.98), q, one));
    }
  }
  booster.add(ribs);

  // --- Ship ----------------------------------------------------------------
  const upper = new THREE.Group();
  add = adder(upper);
  const barrel = SHIP_H - NOSE_H;
  add(cyl(RAD, RAD, barrel, 96, true), shipSteel, 0, barrel / 2, 0);
  add(cyl(RAD * 0.985, RAD * 0.985, 3.4, 64, true), void_, 0, 1.7, 0);
  add(new THREE.CircleGeometry(RAD * 0.99, 64).rotateX(Math.PI / 2), dark, 0, 3.4, 0);

  // Three sea-level engines in the middle, three with the big vacuum bells round them.
  const shipNozzle = nozzleMat();
  const seaPlaces = ringOf(3, 0.95, Math.PI / 2), vacPlaces = ringOf(3, 2.75, -Math.PI / 2);
  upper.add(nozzles(seaPlaces, 2.0, seaBell, shipNozzle));
  upper.add(nozzles(vacPlaces, 3.35, bell(0.32, 1.2, 3.1, 40), shipNozzle));

  // Heat-shield tiles over the windward half of barrel and nose.
  add(cyl(RAD * 1.012, RAD * 1.012, barrel * 0.985, 96, true, -Math.PI / 2, Math.PI), tilesFor(14, 22), 0, barrel / 2, 0);

  // Ogive nose rather than a straight cone — the real nose is curved.
  const ogive = [];
  for (let k = 0; k <= 32; k++) {
    const t = k / 32;
    ogive.push(new THREE.Vector2(RAD * Math.sqrt(Math.max(0, 1 - t * t)) * (1 - 0.04 * t), t * NOSE_H));
  }
  add(new THREE.LatheGeometry(ogive, 96), shipSteel, 0, barrel, 0);
  // LatheGeometry sweeps from +Z toward +X (phi = 0 at +Z), whereas the
  // cylinder tiles' theta = 0 is also +Z — so the same arc lines them up.
  add(new THREE.LatheGeometry(ogive.map((p) => new THREE.Vector2(p.x * 1.012, p.y)), 64, -Math.PI / 2, Math.PI),
    tilesFor(14, 6), 0, barrel, 0);

  // Flaps: tapered panels hinged on the hull, tiled on the windward face.
  // theta is measured from the windward centre (+Z); the forward pair sits
  // toward the leeward side, as on V2 and later ships.
  const flapMat = tilesFor(3, 3);
  const flaps = { aft: [], fore: [] };
  const flap = (list, s, theta, y, span, root, tip) => {
    const sh = new THREE.Shape();
    sh.moveTo(0, -root / 2);
    sh.lineTo(span, -tip / 2 + (root - tip) * 0.15);
    sh.lineTo(span, tip / 2 + (root - tip) * 0.15);
    sh.lineTo(0, root / 2);
    sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.35, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 2 });
    geo.translate(0, 0, -0.175);
    const f = new THREE.Mesh(geo, flapMat);
    // RotY(φ) sends local +X to (cos φ, 0, −sin φ); φ = θ − π/2 points it along
    // the hull normal, and adding to it on the +X side folds it to leeward.
    f.position.set(Math.sin(theta) * (RAD - 0.1), y, Math.cos(theta) * (RAD - 0.1));
    f.userData = { rest: theta - Math.PI / 2, side: s };
    f.rotation.y = f.userData.rest;
    list.push(f);
    upper.add(f);
  };
  for (const s of [1, -1]) {
    flap(flaps.aft, s, s * Math.PI / 2, 6.5, 4.4, 10.5, 6.5);
    flap(flaps.fore, s, s * (Math.PI / 2 + 0.5), barrel + 3.2, 3.0, 6.5, 3.8);
  }

  // The slot the satellites leave by, on the leeward side, and its door.
  const slotY = barrel - 3.4;
  const slotH = 1.0, slotArc = 1.7;
  const slot = add(cyl(RAD * 1.003, RAD * 1.003, slotH, 48, true, Math.PI - slotArc / 2, slotArc), void_, 0, slotY, 0);
  const door = add(cyl(RAD * 1.006, RAD * 1.006, slotH * 1.1, 48, true, Math.PI - slotArc / 2 - 0.02, slotArc + 0.04)
    .translate(0, -slotH * 0.55, 0), shipSteel, 0, slotY + slotH * 0.55, 0);
  slot.visible = false;

  const root = new THREE.Group();
  upper.position.y = BOOSTER_H;
  root.add(booster, upper);
  shadows(root);

  return {
    key: 'starship', root, booster, upper, sides: [], fairing: [], payload: null,
    upperY: BOOSTER_H, height: BOOSTER_H + SHIP_H, boosterHeight: BOOSTER_H, upperHeight: SHIP_H,
    radius: RAD, anchor: 28, upperAnchor: 21,
    slot: { y: slotY, radius: RAD },
    engines: {
      booster: { places: boosterPlaces, y: -1.6, radius: 0.62, cluster: 4.3 },
      upper: { places: [...seaPlaces, ...vacPlaces], y: 0.3, radius: 0.9, cluster: 3.7 },
    },
    pose({ steer = 0, flapsAft = 0, flapsFore = 0, boosterHeat = 0, upperHeat = 0, tileHeat = 0, door: open = 0 } = {}) {
      for (const f of boosterFins) f.rotation.x = steer;
      for (const [list, fold] of [[flaps.aft, flapsAft], [flaps.fore, flapsFore]]) {
        for (const f of list) f.rotation.y = f.userData.rest + f.userData.side * fold;
      }
      glow(boosterNozzle, boosterHeat);
      glow(shipNozzle, upperHeat);
      for (const m of tileMats) {
        m.emissive.setRGB(1, 0.2, 0.05);
        m.emissiveIntensity = tileHeat;
      }
      slot.visible = open > 0.01;
      door.scale.y = Math.max(0.02, 1 - open);
    },
  };
}

/* ------------------------------------------------------------------ *
 * Falcon family
 * ------------------------------------------------------------------ */

/**
 * Falcon first-stage paint: white, with optional soot. Reflown boosters come
 * back streaked grey-black from re-entry burns, heaviest low on the stage and
 * thinning upward. `soot` 0–1; the scene drives it from the booster's real
 * flight number in the snapshot, so a first-flight core is clean.
 */
function falconPaint(soot) {
  const W = 256, H = 1024;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#eef0f3';
  ctx.fillRect(0, 0, W, H);
  if (soot > 0) {
    // Canvas y runs top→bottom, texture v bottom→top: the bottom of the
    // canvas is the base of the stage.
    const grad = ctx.createLinearGradient(0, H, 0, 0);
    grad.addColorStop(0, `rgba(28,26,24,${0.85 * soot})`);
    grad.addColorStop(0.45, `rgba(40,38,36,${0.45 * soot})`);
    grad.addColorStop(1, `rgba(60,58,56,${0.08 * soot})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 90; i++) {
      const x = Math.random() * W;
      const len = H * (0.25 + Math.random() * 0.6);
      ctx.fillStyle = `rgba(20,18,16,${Math.random() * 0.25 * soot})`;
      ctx.fillRect(x, H - len, 1 + Math.random() * 5, len);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}


/** Shared pieces for Falcon 9 and Falcon Heavy, in metres. */
function falconParts() {
  const R = 3.66 / 2; // 3.7 m published diameter (3.66 m)
  const white = new THREE.MeshStandardMaterial({ color: 0xf1f3f6, metalness: 0.1, roughness: 0.55 });
  const inside = new THREE.MeshStandardMaterial({ color: 0xc9ccd2, metalness: 0.1, roughness: 0.8, side: THREE.DoubleSide });
  const black = new THREE.MeshStandardMaterial({ color: 0x1b1c20, metalness: 0.3, roughness: 0.6 });
  const blackShell = new THREE.MeshStandardMaterial({ color: 0x1b1c20, metalness: 0.3, roughness: 0.6, side: THREE.DoubleSide });
  const octaweb = new THREE.MeshStandardMaterial({ color: 0x3b3e45, metalness: 0.6, roughness: 0.5 });
  const titanium = new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: 0.85, roughness: 0.45 });
  const cyl = (r1, r2, h, seg = 64, open = false) => new THREE.CylinderGeometry(r1, r2, h, seg, 1, open);
  const at = (mesh, x, y, z) => { mesh.position.set(x, y, z); return mesh; };
  const nozzleMat = () => new THREE.MeshStandardMaterial({
    color: 0x6d5f55, metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide, emissive: 0x000000,
  });

  const merlin = bell(0.18, 0.46, 1.35, 28);
  // Centre first, then an opposite pair, then the rest: the order they are used in.
  const around = ringOf(8, 1.22);
  const places = [[0, 0], around[0], around[4], ...around.filter((_, i) => i !== 0 && i !== 4)];
  const finGeo = gridFin(1.75, 1.35, 0.26, 6, 0.035, true);

  // One landing leg: a long carbon-fibre shell, hinged at the bottom.
  const LEG = 8.4;
  const legGeo = (() => {
    const sh = new THREE.Shape();
    sh.moveTo(-0.95, 0); sh.lineTo(0.95, 0); sh.lineTo(0.42, LEG); sh.lineTo(-0.42, LEG); sh.closePath();
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.22, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 1 });
    // Curved to lie on the hull when folded.
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) - (p.getX(i) ** 2) / (2 * R));
    g.computeVertexNormals();
    return g;
  })();
  const strutGeo = cyl(0.13, 0.17, 1, 12).translate(0, 0.5, 0);
  const FEET = 1.95; // how far below the base the feet reach, spread

  /**
   * A Falcon first stage, base at y = 0, 41.2 m tall: nine Merlins on the
   * octaweb, and — on one meant to come back — four landing legs and four
   * titanium grid fins, folded flat until they are wanted.
   */
  function firstStage({ soot = 0, finsAt = null, legs = true }) {
    const g = new THREE.Group();
    const H = 41.2;
    const heat = nozzleMat();
    const paint = new THREE.MeshStandardMaterial({ map: falconPaint(soot), metalness: 0.1, roughness: 0.6 });
    g.add(at(new THREE.Mesh(cyl(R, R, H), paint), 0, H / 2, 0));
    // The cable duct up one side.
    g.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.34, H * 0.94, 0.2), white), 0, H * 0.5, R + 0.05));
    g.add(at(new THREE.Mesh(cyl(R * 1.01, R * 1.03, 1.0), octaweb), 0, 0.5, 0));
    g.add(nozzles(places, 0.05, merlin, heat));

    const legSet = [];
    if (legs) {
      for (let k = 0; k < 4; k++) {
        const mount = new THREE.Group();
        mount.rotation.y = (k / 4) * Math.PI * 2 + Math.PI / 4;
        const hinge = new THREE.Group();
        hinge.position.set(0, 1.35, R + 0.06);
        hinge.add(new THREE.Mesh(legGeo, black));
        const foot = at(new THREE.Mesh(cyl(0.42, 0.5, 0.22, 20), black), 0, LEG + 0.02, 0.05);
        hinge.add(foot);
        const strut = new THREE.Mesh(strutGeo, titanium);
        strut.position.set(0, 9.6, R - 0.1);
        mount.add(hinge, strut);
        legSet.push({ hinge, strut });
        g.add(mount);
      }
    }
    const finSet = [];
    if (finsAt != null) {
      for (let k = 0; k < 4; k++) {
        const mount = new THREE.Group();
        mount.rotation.y = (k / 4) * Math.PI * 2;
        const hinge = new THREE.Group();
        hinge.position.set(R + 0.1, finsAt, 0);
        const fin = new THREE.Mesh(finGeo, titanium);
        hinge.add(fin);
        mount.add(hinge);
        finSet.push({ hinge, fin });
        g.add(mount);
      }
    }
    const q = new THREE.Vector3();
    g.userData.pose = ({ legs: out = 0, fins = 0, steer = 0, heat: h = 0 }) => {
      const spread = clamp01(out);
      for (const { hinge, strut } of legSet) {
        // Folded it points up the hull; out, down past level to the ground.
        const a = spread * (Math.PI / 2 + Math.asin((FEET + 1.35) / LEG));
        hinge.rotation.x = a;
        strut.visible = spread > 0.02;
        const reach = LEG * 0.72;
        q.set(0, hinge.position.y + Math.cos(a) * reach, hinge.position.z + Math.sin(a) * reach + 0.1).sub(strut.position);
        strut.scale.y = q.length();
        strut.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, q.normalize());
      }
      for (const { hinge, fin } of finSet) {
        // Stowed it lies flat on the hull, pointing down; out, level with air through its cells.
        hinge.rotation.z = -Math.PI / 2 * (1 - clamp01(fins));
        fin.rotation.x = steer;
      }
      glow(heat, h);
    };
    g.userData.pose({});
    return g;
  }

  /** Interstage: the black band the second stage's engine rides inside. */
  function interstage(y0) {
    const g = new THREE.Group();
    g.add(at(new THREE.Mesh(cyl(R, R, 6.5, 64, true), blackShell), 0, y0 + 3.25, 0));
    g.add(at(new THREE.Mesh(new THREE.SphereGeometry(R * 0.99, 48, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.4, 1), white), 0, y0 + 0.1, 0));
    return g;
  }

  /** Second stage, origin at its base, 9.2 m of tank with the vacuum Merlin hanging below. */
  function secondStage() {
    const g = new THREE.Group();
    const heat = nozzleMat();
    g.add(at(new THREE.Mesh(cyl(R, R, 9.2), white), 0, 4.6, 0));
    g.add(at(new THREE.Mesh(cyl(R * 1.002, R * 1.002, 0.35, 64, true), black), 0, 0.2, 0));
    g.add(at(new THREE.Mesh(new THREE.SphereGeometry(R * 0.98, 48, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(1, 0.42, 1), octaweb), 0, 0.02, 0));
    g.add(at(new THREE.Mesh(cyl(0.42, 0.42, 0.9, 24), octaweb), 0, -1.0, 0));
    g.add(at(new THREE.Mesh(bell(0.24, 1.6, 3.5, 48), heat), 0, -1.4, 0));
    g.userData.heat = heat;
    return g;
  }

  const FR = 5.2 / 2;
  /** Payload fairing: 5.2 m across, 13.1 m tall, in the two halves it comes apart into. */
  function fairing(y0) {
    const prof = [new THREE.Vector2(R, 0), new THREE.Vector2(FR, 1.2), new THREE.Vector2(FR, 6.8)];
    for (let k = 1; k <= 24; k++) {
      const t = k / 24;
      prof.push(new THREE.Vector2(FR * Math.sqrt(Math.max(0, 1 - t * t)), 6.8 + t * 6.3));
    }
    const inner = prof.map((p) => new THREE.Vector2(Math.max(0, p.x - 0.06), p.y - 0.02));
    return [1, -1].map((s) => {
      const half = new THREE.Group();
      // phi = 0 is +Z, sweeping toward +X: this half's middle faces ±X.
      const from = s > 0 ? 0 : Math.PI;
      half.add(new THREE.Mesh(new THREE.LatheGeometry(prof, 48, from, Math.PI), white));
      half.add(new THREE.Mesh(new THREE.LatheGeometry(inner, 48, from, Math.PI), inside));
      half.position.y = y0;
      half.userData.side = s;
      return half;
    });
  }

  /** Dragon: trunk with its solar cells, then the capsule and the nose that hinges open in orbit. */
  function dragon(y0) {
    const g = new THREE.Group();
    const cells = new THREE.MeshStandardMaterial({ color: 0x1c2a4a, metalness: 0.5, roughness: 0.35, side: THREE.DoubleSide });
    const half = (from, m) => at(new THREE.Mesh(new THREE.CylinderGeometry(R, R, 3.7, 48, 1, true, from, Math.PI), m), 0, 1.85, 0);
    g.add(half(0, cells), half(Math.PI, white));
    for (let k = 0; k < 4; k++) {
      const m = new THREE.Group();
      m.rotation.y = (k / 4) * Math.PI * 2 + Math.PI / 4;
      const sh = new THREE.Shape([[0, 0], [0.75, 0.1], [0.75, 1.2], [0, 2.6]].map(([x, y]) => new THREE.Vector2(x, y)));
      const f = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.08, bevelEnabled: false }).translate(0, 0, -0.04), white);
      f.position.set(R - 0.02, 0.15, 0);
      m.add(f);
      g.add(m);
    }
    const wall = [[1.83, 3.7], [1.98, 3.85], [1.99, 4.15], [1.86, 4.9], [1.55, 6.1], [1.24, 7.2], [1.12, 7.55]].map(([x, y]) => new THREE.Vector2(x, y));
    g.add(new THREE.Mesh(new THREE.LatheGeometry(wall, 64), white));
    g.add(at(new THREE.Mesh(cyl(2.0, 1.86, 0.4), black), 0, 3.84, 0));
    // The four engine pods round its waist, and the windows between.
    const pod = new THREE.SphereGeometry(0.5, 20, 14).scale(0.85, 2.1, 0.55);
    const pane = new THREE.PlaneGeometry(0.42, 0.55);
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b0d12, metalness: 0.4, roughness: 0.12 });
    for (let k = 0; k < 4; k++) {
      const m = new THREE.Group();
      m.rotation.y = (k / 4) * Math.PI * 2 + Math.PI / 4;
      const p = at(new THREE.Mesh(pod, white), 0, 5.05, 1.72);
      p.rotation.x = -0.27;
      m.add(p);
      if (k < 2) {
        const w = at(new THREE.Mesh(pane, glass), 0.95, 5.95, 1.36);
        w.rotation.set(-0.27, 0.6, 0);
        m.add(w);
      }
      g.add(m);
    }
    const hinge = new THREE.Group();
    hinge.position.set(0, 7.55, -1.1);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(1.13, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.92, 1), white);
    cap.position.z = 1.1;
    hinge.add(cap);
    g.add(hinge);
    g.add(at(new THREE.Mesh(new THREE.CircleGeometry(1.1, 40).rotateX(-Math.PI / 2), black), 0, 7.55, 0));
    g.add(at(new THREE.Mesh(cyl(0.6, 0.72, 0.35, 32), titanium), 0, 7.7, 0));
    g.position.y = y0;
    g.userData.open = (x) => { hinge.rotation.x = -1.75 * clamp01(x); };
    return g;
  }

  /** A side booster's nosecone. */
  function nosecone(y0) {
    const pts = [];
    for (let k = 0; k <= 20; k++) {
      const t = k / 20;
      pts.push(new THREE.Vector2(R * Math.sqrt(Math.max(0, 1 - t * t)), t * 5.5));
    }
    return at(new THREE.Mesh(new THREE.LatheGeometry(pts, 48), white), 0, y0, 0);
  }

  /** The cone a payload stands on. */
  const adapter = (y0) => at(new THREE.Mesh(cyl(0.95, 1.6, 0.9, 48, true), blackShell), 0, y0 + 0.45, 0);

  return { R, FEET, white, black, titanium, cyl, at, places, firstStage, interstage, secondStage, fairing, dragon, nosecone, adapter };
}

/**
 * Falcon 9 Block 5 and Falcon Heavy. Published: both 70 m tall, 3.7 m cores;
 * Heavy 12.2 m wide, three cores side by side with 27 Merlins at liftoff.
 *   First stage 41.2 m, black interstage, second stage, then either the
 *   5.2 m × 13.1 m fairing or — when the flight carries one — Dragon.
 * Stage split and leg/fin sizes are close approximations, not cited figures.
 *
 * `cargo`: a group in metres to stand inside the fairing. `coreReturns`: false
 * takes the legs and fins off a core that is not coming back.
 */
export function falconVehicle({ heavy = false, soot = 0, sideSoot = soot, payload = 'fairing', cargo = null, coreReturns = true } = {}) {
  const p = falconParts();
  const SEP = 47.7, TOP = 9.2;
  const booster = p.firstStage({ soot, finsAt: coreReturns ? 44.4 : null, legs: coreReturns });
  booster.add(p.interstage(41.2));

  const upper = p.secondStage();
  let halves = [], load = null;
  if (payload === 'dragon') {
    load = p.dragon(TOP);
    upper.add(load);
  } else {
    upper.add(p.adapter(TOP));
    halves = p.fairing(TOP);
    upper.add(...halves);
    if (cargo) {
      load = new THREE.Group();
      load.add(cargo);
      load.position.y = TOP + 0.9;
      upper.add(load);
    }
  }

  const root = new THREE.Group();
  upper.position.y = SEP;
  root.add(booster, upper);

  const sides = [];
  const struts = [];
  // Centre-to-centre spacing that makes the published 12.2 m overall width.
  const pitch = (12.2 - 3.66) / 2;
  if (heavy) {
    for (const s of [-1, 1]) {
      const side = p.firstStage({ soot: sideSoot, finsAt: 39.5 });
      side.add(p.nosecone(41.2));
      side.position.x = s * pitch;
      side.userData.side = s;
      sides.push(side);
      root.add(side);
      // Forward and aft attach struts to the centre core.
      for (const y of [3, 38]) {
        const strut = new THREE.Mesh(p.cyl(0.18, 0.18, pitch - 3.66, 12), p.titanium);
        strut.rotation.z = Math.PI / 2;
        strut.position.set(s * (pitch / 2), y, 0);
        struts.push(strut);
        root.add(strut);
      }
    }
  }
  shadows(root);

  const height = SEP + TOP + (payload === 'dragon' ? 8.6 : 13.1);
  return {
    key: heavy ? 'falconheavy' : 'falcon9', root, booster, upper, sides, struts, pitch, fairing: halves, payload: load,
    upperY: SEP, height, boosterHeight: SEP, upperHeight: height - SEP, sideHeight: 46.7,
    radius: p.R, anchor: 15, upperAnchor: 5, feet: p.FEET,
    engines: {
      booster: { places: p.places, y: -1.3, radius: 0.44, cluster: 1.55 },
      upper: { places: [[0, 0]], y: -4.9, radius: 1.55, cluster: 1.5 },
    },
    pose({ legs = 0, fins = 0, steer = 0, boosterHeat = 0, upperHeat = 0, sideHeat = 0, nose = 0, core = {} } = {}) {
      // Heavy's legs and fins are the side boosters'; `core` has its own.
      booster.userData.pose(heavy ? { ...core, heat: boosterHeat } : { legs, fins, steer, heat: boosterHeat });
      for (const s of sides) s.userData.pose({ legs, fins, steer, heat: sideHeat });
      glow(upper.userData.heat, upperHeat);
      load?.userData.open?.(nose);
    },
  };
}

function shadows(g) {
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
}

/** For the model view: the whole vehicle, standing, at scale M. */
export function standing(vehicle) {
  const g = new THREE.Group();
  vehicle.root.scale.setScalar(M);
  g.add(vehicle.root);
  g.userData.totalHeight = vehicle.height * M;
  return g;
}
