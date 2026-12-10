import * as THREE from 'three';

/**
 * Launch-vehicle models for the rocket scene. All built in metres and scaled
 * by M (1 scene unit = 12 m), standing on +Y with the base of the first stage
 * at y = 0, so the scene can frame any of them the same way.
 */
export const M = 1 / 12;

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

/** Grid-fin lattice: opaque bars, transparent cells (used with alphaTest). */
function latticeTexture() {
  const N = 256, cells = 9, bar = 5;
  const c = document.createElement('canvas'); c.width = c.height = N;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, N, N);
  ctx.fillStyle = '#fff';
  for (let k = 0; k <= cells; k++) {
    const p = Math.round((k / cells) * (N - bar));
    ctx.fillRect(p, 0, bar, N);
    ctx.fillRect(0, p, N, bar);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/**
 * Procedural Super Heavy + Ship, V3, from SpaceX's published figures:
 * Super Heavy 72.3 m and Ship 52.1 m — the 124.4 m stack — both 9 m across.
 * Built in metres, then scaled to scene units.
 *
 *   Booster  33 Raptors (3 / 10 / 20 rings), three grid fins, two chines,
 *            integrated vented hot-staging ring
 *   Ship     6 Raptors (3 sea-level, 3 vacuum), hexagonal heat-shield tiles on
 *            the windward half, two aft flaps and two smaller forward flaps
 *            set toward the leeward side
 *
 * Windward (tiled) is +Z. Nozzle and flap sizes are close approximations,
 * not cited figures; nothing on the page quotes them.
 */
export function buildStarship() {
  const g = new THREE.Group();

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
  const tileMap = tileTexture();
  const tilesFor = (rx, ry) => {
    const map = tileMap.clone(); map.repeat.set(rx, ry); map.needsUpdate = true;
    return new THREE.MeshStandardMaterial({ map, metalness: 0.1, roughness: 0.85, color: 0xffffff });
  };
  // Raptor nozzles: dark, slightly warm metal.
  const nozzle = new THREE.MeshStandardMaterial({
    color: 0x7a685c, metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide,
  });

  const add = (mesh, x, y, z) => { mesh.position.set(x * M, y * M, z * M); g.add(mesh); return mesh; };
  const cyl = (r1, r2, h, seg = 96, open = false, t0, tl) =>
    new THREE.CylinderGeometry(r1 * M, r2 * M, h * M, seg, 1, open, t0, tl);

  // --- Super Heavy -------------------------------------------------------
  const HSR = 2.2; // hot-staging ring height, part of the booster's 72.3 m
  const body = BOOSTER_H - HSR;
  add(new THREE.Mesh(cyl(RAD, RAD, body), steel), 0, body / 2, 0);

  // Aft skirt and thrust section.
  add(new THREE.Mesh(cyl(RAD * 1.005, RAD * 1.01, 1.2), dark), 0, 0.6, 0);
  add(new THREE.Mesh(new THREE.CircleGeometry(RAD * M, 64).rotateX(Math.PI / 2), dark), 0, 0.02, 0);

  // A Raptor bell: the nozzle plus a stub of powerhead above it.
  const bellGeo = (exitR, len) => {
    const pts = [];
    for (let k = 0; k <= 16; k++) {
      const t = k / 16;
      pts.push(new THREE.Vector2((0.32 + (exitR - 0.32) * Math.pow(t, 0.7)) * M, -t * len * M));
    }
    return new THREE.LatheGeometry(pts, 28);
  };
  const seaBell = bellGeo(0.65, 1.6);
  const ring = (n, r, y, geo, phase = 0) => {
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + phase;
      add(new THREE.Mesh(geo, nozzle), Math.cos(a) * r, y, Math.sin(a) * r);
    }
  };
  ring(3, 0.95, 0, seaBell, Math.PI / 6);
  ring(10, 2.35, 0, seaBell);
  ring(20, 3.75, 0, seaBell, Math.PI / 20);

  // Chines: two long aerodynamic strakes down the booster.
  for (const a of [Math.PI / 2, -Math.PI / 2]) {
    const chine = new THREE.Mesh(new THREE.BoxGeometry(0.45 * M, 56 * M, 0.9 * M), steel);
    chine.position.set(Math.sin(a) * (RAD + 0.3) * M, 33 * M, Math.cos(a) * (RAD + 0.3) * M);
    chine.rotation.y = a;
    g.add(chine);
  }

  // Three grid fins (V3 moved from four to three larger ones), mounted just
  // below the hot-staging ring. The panel lies flat so air flows axially
  // through the lattice cells.
  const lattice = latticeTexture();
  const finMat = new THREE.MeshStandardMaterial({
    color: 0x3a3f48, metalness: 0.75, roughness: 0.5,
    alphaMap: lattice, alphaTest: 0.5, side: THREE.DoubleSide,
  });
  const finFrame = new THREE.MeshStandardMaterial({ color: 0x3a3f48, metalness: 0.75, roughness: 0.5 });
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + Math.PI / 6;
    const fin = new THREE.Group();
    const span = 4.6, width = 3.6, depth = 0.9;
    const top = new THREE.Mesh(new THREE.PlaneGeometry(span * M, width * M).rotateX(-Math.PI / 2), finMat);
    top.position.y = (depth / 2) * M;
    const bottom = top.clone();
    bottom.position.y = -(depth / 2) * M;
    fin.add(top, bottom);
    // Outer frame of the fin box.
    for (const [w, d, x, z] of [[span, 0.12, 0, width / 2], [span, 0.12, 0, -width / 2], [0.12, width, span / 2, 0]]) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(w * M, depth * M, d * M), finFrame);
      f.position.set(x * M, 0, z * M);
      fin.add(f);
    }
    fin.position.set(Math.cos(a) * (RAD + span / 2) * M, (body - 3.2) * M, Math.sin(a) * (RAD + span / 2) * M);
    fin.rotation.y = -a;
    g.add(fin);
  }

  // Hot-staging ring: the vented interstage the ship's engines light against
  // at separation. Dark band, ribbed vents all the way round.
  add(new THREE.Mesh(cyl(RAD * 1.003, RAD * 1.003, HSR), dark), 0, body + HSR / 2, 0);
  const rib = new THREE.BoxGeometry(0.22 * M, HSR * 0.9 * M, 0.3 * M);
  for (let k = 0; k < 40; k++) {
    const a = (k / 40) * Math.PI * 2;
    const m = new THREE.Mesh(rib, steel);
    m.position.set(Math.cos(a) * (RAD + 0.08) * M, (body + HSR / 2) * M, Math.sin(a) * (RAD + 0.08) * M);
    m.rotation.y = -a;
    g.add(m);
  }

  // --- Ship ----------------------------------------------------------------
  const shipBase = BOOSTER_H;
  const barrel = SHIP_H - NOSE_H;
  add(new THREE.Mesh(cyl(RAD, RAD, barrel), shipSteel), 0, shipBase + barrel / 2, 0);

  // Ship engines, seen from below at separation: 3 sea-level in the centre,
  // 3 vacuum-optimised with much larger bells around them.
  ring(3, 0.95, shipBase, seaBell, Math.PI / 2);
  ring(3, 2.75, shipBase, bellGeo(1.15, 3.0), -Math.PI / 2);

  // Heat-shield tiles over the windward half of barrel and nose.
  add(new THREE.Mesh(cyl(RAD * 1.012, RAD * 1.012, barrel * 0.985, 96, true, -Math.PI / 2, Math.PI), tilesFor(14, 22)),
    0, shipBase + barrel / 2, 0);

  // Ogive nose rather than a straight cone — the real nose is curved.
  const ogive = [];
  for (let k = 0; k <= 32; k++) {
    const t = k / 32;
    ogive.push(new THREE.Vector2(RAD * M * Math.sqrt(Math.max(0, 1 - t * t)) * (1 - 0.04 * t), t * NOSE_H * M));
  }
  add(new THREE.Mesh(new THREE.LatheGeometry(ogive, 96), shipSteel), 0, shipBase + barrel, 0);
  // LatheGeometry sweeps from +Z toward +X (phi = 0 at +Z), whereas the
  // cylinder tiles' theta = 0 is also +Z — so the same arc lines them up.
  add(new THREE.Mesh(
    new THREE.LatheGeometry(ogive.map((p) => new THREE.Vector2(p.x * 1.012, p.y)), 64, -Math.PI / 2, Math.PI),
    tilesFor(14, 6),
  ), 0, shipBase + barrel, 0);

  // Flaps: tapered panels hinged on the hull. theta is measured from the
  // windward centre (+Z); the hull point is (sin θ, cos θ) in x–z. The
  // forward pair sits toward the leeward side, as on V2 and later ships.
  const flapMat = tilesFor(3, 3);
  const flap = (theta, y, span, root, tip) => {
    const sh = new THREE.Shape();
    sh.moveTo(0, -root / 2);
    sh.lineTo(span, -tip / 2 + (root - tip) * 0.15);
    sh.lineTo(span, tip / 2 + (root - tip) * 0.15);
    sh.lineTo(0, root / 2);
    sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.35, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 2 });
    geo.translate(0, 0, -0.175);
    geo.scale(M, M, M);
    const f = new THREE.Mesh(geo, flapMat);
    // RotY(φ) sends local +X to (cos φ, 0, −sin φ); φ = θ − π/2 points it along the hull normal.
    f.rotation.y = theta - Math.PI / 2;
    f.position.set(Math.sin(theta) * (RAD - 0.1) * M, y * M, Math.cos(theta) * (RAD - 0.1) * M);
    g.add(f);
  };
  for (const s of [1, -1]) {
    flap(s * Math.PI / 2, shipBase + 6.5, 4.4, 10.5, 6.5);
    flap(s * (Math.PI / 2 + 0.5), shipBase + barrel + 3.2, 3.0, 6.5, 3.8);
  }

  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.totalHeight = (BOOSTER_H + SHIP_H) * M;
  g.userData.separationY = BOOSTER_H * M;
  return g;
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

/** Shared pieces for Falcon 9 and Falcon Heavy, built in metres. */
function falconParts() {
  const R = 3.66 / 2; // 3.7 m published diameter (3.66 m)
  const white = new THREE.MeshStandardMaterial({ color: 0xf1f3f6, metalness: 0.1, roughness: 0.55 });
  const black = new THREE.MeshStandardMaterial({ color: 0x1b1c20, metalness: 0.3, roughness: 0.6 });
  const octaweb = new THREE.MeshStandardMaterial({ color: 0x3b3e45, metalness: 0.6, roughness: 0.5 });
  const nozzle = new THREE.MeshStandardMaterial({ color: 0x6d5f55, metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide });
  const titanium = new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: 0.85, roughness: 0.45 });
  const cyl = (r1, r2, h, seg = 64) => new THREE.CylinderGeometry(r1 * M, r2 * M, h * M, seg);
  const at = (mesh, x, y, z) => { mesh.position.set(x * M, y * M, z * M); return mesh; };

  const merlin = (() => {
    const pts = [];
    for (let k = 0; k <= 12; k++) {
      const t = k / 12;
      pts.push(new THREE.Vector2((0.2 + 0.26 * Math.pow(t, 0.7)) * M, -t * 1.3 * M));
    }
    return new THREE.LatheGeometry(pts, 24);
  })();

  /**
   * A Falcon first stage, base at y = 0, 41.2 m tall. Nine Merlins on the
   * octaweb (eight round one), four folded landing legs, and — when
   * `gridFins` — the four titanium grid fins, stowed flat as on ascent.
   */
  function firstStage({ soot = 0, gridFinsAt = null, legs = true }) {
    const g = new THREE.Group();
    const H = 41.2;
    const body = new THREE.Mesh(cyl(R, R, H), new THREE.MeshStandardMaterial({
      map: falconPaint(soot), metalness: 0.1, roughness: 0.6,
    }));
    g.add(at(body, 0, H / 2, 0));
    g.add(at(new THREE.Mesh(cyl(R * 1.01, R * 1.03, 1.0), octaweb), 0, 0.5, 0));
    g.add(at(new THREE.Mesh(merlin, nozzle), 0, 0, 0));
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      g.add(at(new THREE.Mesh(merlin, nozzle), Math.cos(a) * 1.22, 0, Math.sin(a) * 1.22));
    }
    if (legs) {
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.7 * M, 9.5 * M, 0.35 * M), black);
        leg.position.set(Math.cos(a) * (R + 0.12) * M, 5.4 * M, Math.sin(a) * (R + 0.12) * M);
        leg.rotation.y = -a + Math.PI / 2;
        g.add(leg);
      }
    }
    if (gridFinsAt != null) {
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2;
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.25 * M, 1.6 * M, 1.3 * M), titanium);
        fin.position.set(Math.cos(a) * (R + 0.14) * M, gridFinsAt * M, Math.sin(a) * (R + 0.14) * M);
        fin.rotation.y = -a;
        g.add(fin);
      }
    }
    return g;
  }

  /** Payload fairing: 5.2 m diameter, 13.1 m tall, boat-tail at the base. */
  function fairing(y0) {
    const g = new THREE.Group();
    const FR = 5.2 / 2;
    g.add(at(new THREE.Mesh(cyl(FR, R, 1.2), white), 0, y0 + 0.6, 0));
    g.add(at(new THREE.Mesh(cyl(FR, FR, 5.6), white), 0, y0 + 1.2 + 2.8, 0));
    const pts = [];
    for (let k = 0; k <= 24; k++) {
      const t = k / 24;
      pts.push(new THREE.Vector2(FR * M * Math.sqrt(Math.max(0, 1 - t * t)), t * 6.3 * M));
    }
    g.add(at(new THREE.Mesh(new THREE.LatheGeometry(pts, 64), white), 0, y0 + 6.8, 0));
    return g;
  }

  /** Dragon: trunk with its solar cells, then the capsule. */
  function dragon(y0) {
    const g = new THREE.Group();
    const cells = new THREE.MeshStandardMaterial({ color: 0x1c2a4a, metalness: 0.5, roughness: 0.35 });
    g.add(at(new THREE.Mesh(cyl(R, R, 3.7), cells), 0, y0 + 1.85, 0));
    const capsule = new THREE.Mesh(cyl(1.2, 1.97, 3.4), white);
    g.add(at(capsule, 0, y0 + 3.7 + 1.7, 0));
    // Nose cap, hinged shut for launch.
    const cap = new THREE.Mesh(new THREE.SphereGeometry(1.2 * M, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), white);
    g.add(at(cap, 0, y0 + 7.1, 0));
    // Heat-shield band at the base of the capsule.
    g.add(at(new THREE.Mesh(cyl(1.99, 1.99, 0.35), black), 0, y0 + 3.85, 0));
    return g;
  }

  /** A side booster's nosecone. */
  function nosecone(y0) {
    const pts = [];
    for (let k = 0; k <= 20; k++) {
      const t = k / 20;
      pts.push(new THREE.Vector2(R * M * Math.sqrt(Math.max(0, 1 - t * t)), t * 5.5 * M));
    }
    return at(new THREE.Mesh(new THREE.LatheGeometry(pts, 48), white), 0, y0, 0);
  }

  return { R, white, black, titanium, cyl, at, firstStage, fairing, dragon, nosecone };
}

/**
 * Falcon 9 Block 5. Published: 70 m tall with fairing, 3.7 m diameter.
 *   First stage 41.2 m, black interstage, second stage, then either the
 *   5.2 m × 13.1 m fairing or — when the next flight carries one — Dragon.
 * Stage split and leg/fin sizes are close approximations, not cited figures.
 */
export function buildFalcon9({ soot = 0, payload = 'fairing' } = {}) {
  const p = falconParts();
  const g = new THREE.Group();
  g.add(p.firstStage({ soot, gridFinsAt: 43.0 }));
  g.add(p.at(new THREE.Mesh(p.cyl(p.R, p.R, 6.5), p.black), 0, 41.2 + 3.25, 0));
  g.add(p.at(new THREE.Mesh(p.cyl(p.R, p.R, 9.2), p.white), 0, 47.7 + 4.6, 0));
  g.add(payload === 'dragon' ? p.dragon(56.9) : p.fairing(56.9));
  finish(g);
  return g;
}

/**
 * Falcon Heavy. Published: 70 m tall, 12.2 m wide — three 3.7 m cores side
 * by side, 27 Merlins at liftoff. The two side boosters carry nosecones;
 * the centre core carries the interstage, second stage and fairing.
 */
export function buildFalconHeavy({ soot = 0, sideSoot = soot } = {}) {
  const p = falconParts();
  const g = new THREE.Group();
  // Centre-to-centre spacing that makes the published 12.2 m overall width.
  const pitch = (12.2 - 3.66) / 2;
  g.add(p.firstStage({ soot, gridFinsAt: 43.0 }));
  g.add(p.at(new THREE.Mesh(p.cyl(p.R, p.R, 6.5), p.black), 0, 41.2 + 3.25, 0));
  g.add(p.at(new THREE.Mesh(p.cyl(p.R, p.R, 9.2), p.white), 0, 47.7 + 4.6, 0));
  g.add(p.fairing(56.9));
  for (const s of [-1, 1]) {
    const side = p.firstStage({ soot: sideSoot, gridFinsAt: 39.5 });
    side.add(p.nosecone(41.2));
    side.position.x = s * pitch * M;
    g.add(side);
    // Forward and aft attach struts to the centre core.
    for (const y of [3, 38]) {
      const strut = new THREE.Mesh(p.cyl(0.18, 0.18, pitch - 3.66, 12), p.titanium);
      strut.rotation.z = Math.PI / 2;
      strut.position.set(s * (pitch / 2) * M, y * M, 0);
      g.add(strut);
    }
  }
  finish(g);
  return g;
}

function finish(g) {
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  const box = new THREE.Box3().setFromObject(g);
  g.userData.totalHeight = box.max.y - box.min.y;
}
