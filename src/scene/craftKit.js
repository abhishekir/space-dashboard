import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * What the hand-built telescopes (models.js, orbitModels.js) are made of:
 * finishes that behave like spacecraft surfaces, and shapes placed along +X.
 *
 * Everything is in metres, texture coordinates included, so one foil or one
 * solar-cell map serves every craft at the same physical size.
 *
 * Angles round the long axis are in degrees: 0 is +Z, 90 is −Y (the Sun side),
 * 180 is −Z, 270 is +Y (away from the Sun).
 */

const TAU = Math.PI * 2;
const RAD = Math.PI / 180;

/* ------------------------------------------------------------------ *
 * Maps, drawn here rather than downloaded. Fixed sequences, so a craft
 * looks the same on every visit.
 * ------------------------------------------------------------------ */

function sequence(seed) {
  return () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
}

const once = (make) => { let made; return () => (made ??= make()); };

function normalTexture(data, size, metres) {
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.repeat.setScalar(1 / metres);
  t.needsUpdate = true;
  return t;
}

/** Normal map of a tileable height field; `g` scales height per pixel into slope. */
function normalsFrom(h, size, metres, g) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0, k = 0; y < size; y++) {
    const up = ((y + size - 1) % size) * size, down = ((y + 1) % size) * size, row = y * size;
    for (let x = 0; x < size; x++, k += 4) {
      const dx = (h[row + ((x + size - 1) % size)] - h[row + ((x + 1) % size)]) * g;
      const dy = (h[up + x] - h[down + x]) * g;
      const l = 127.5 / Math.sqrt(dx * dx + dy * dy + 1);
      data[k] = dx * l + 127.5;
      data[k + 1] = dy * l + 127.5;
      data[k + 2] = l + 127.5;
      data[k + 3] = 255;
    }
  }
  return normalTexture(data, size, metres);
}

/** Tileable creased foil: many shallow folds laid over each other, as in a blanket held taut. */
export function crinkleNormalMap(size = 512, metres = 1) {
  const rnd = sequence(7);
  const folds = Array.from({ length: 34 }, (_, i) => {
    const f = 2 + Math.floor((i / 34) * 24);
    // Whole cycles across the tile in both directions, or the edges don't meet.
    const a = rnd() * TAU;
    return { kx: Math.round(Math.cos(a) * f), ky: Math.round(Math.sin(a) * f), ph: rnd(), amp: 1 / (1.5 + f) };
  });
  const h = new Float32Array(size * size);
  // Bends in the folds are the same along a row or a column, so work them out once.
  const bu = Float32Array.from({ length: size }, (_, x) => 0.010 * Math.sin(TAU * 2 * x / size));
  const bw = Float32Array.from({ length: size }, (_, y) => 0.007 * Math.sin(TAU * 3 * y / size));
  for (const { kx, ky, ph, amp } of folds) {
    for (let y = 0, k = 0; y < size; y++) {
      const row = ky * (y / size - bw[y]) + kx * bw[y] + ph;
      for (let x = 0; x < size; x++, k++) {
        const v = kx * (x / size + bu[x]) - ky * bu[x] + row;
        const t = (v - Math.floor(v)) * 2 - 1;
        h[k] += amp * (t < 0 ? -t : t);
      }
    }
  }
  return normalsFrom(h, size, metres, size * 0.055);
}

/**
 * Tileable crumpled foil: sharp creases with a taut pillow between each, at two
 * sizes. This is what makes a loose blanket glitter. Flat facets instead looked
 * like galvanised steel, and folds alone like water.
 */
function crumpleNormalMap(size = 512, metres = 1.9) {
  const rnd = sequence(41);
  // [cells across, cells down, height]: longer one way than the other, as
  // blankets wrinkle along the direction they are pulled.
  const layers = [[5, 9, 0.052], [13, 21, 0.021]].map(([nu, nw, amp]) => ({
    nu, nw, amp, cells: Array.from({ length: nu * nw }, () => [rnd(), rnd()]),
  }));
  const h = new Float32Array(size * size);
  for (const { nu, nw, amp, cells } of layers) {
    for (let y = 0, k = 0; y < size; y++) {
      for (let x = 0; x < size; x++, k++) {
        const fu = x / size, fw = y / size;
        // Slanted, or the creases line up with the seams.
        const u = (fu + fw) * nu + 0.25 * Math.sin(TAU * fw * 2), w = fw * nw + 0.3 * Math.sin(TAU * fu * 3);
        const cu = Math.floor(u), cw = Math.floor(w);
        let d1 = 9, d2 = 9;
        for (let j = -1; j <= 1; j++) {
          for (let i = -1; i <= 1; i++) {
            const c = cells[((cw + j + nw * 4) % nw) * nu + ((cu + i + nu * 4) % nu)];
            const dx = cu + i + c[0] - u, dy = cw + j + c[1] - w;
            const d = dx * dx + dy * dy;
            if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
          }
        }
        // Zero on a crease, rising toward the middle of the pillow.
        h[k] += amp * Math.sqrt(Math.sqrt(d2) - Math.sqrt(d1) + 0.004);
      }
    }
  }
  return normalsFrom(h, size, metres, size / 6);
}

const shared = (t) => { t.userData.shared = true; return t; };
const taut = once(() => shared(crinkleNormalMap(512, 1.4)));
const loose = once(() => shared(crumpleNormalMap()));

/** A canvas map covering `w` × `h` metres, repeated. */
function drawn(w, h, pxPerMetre, draw) {
  const c = document.createElement('canvas');
  c.width = Math.round(w * pxPerMetre);
  c.height = Math.round(h * pxPerMetre);
  const g = c.getContext('2d');
  g.scale(pxPerMetre, pxPerMetre);
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / w, 1 / h);
  t.anisotropy = 8;
  return t;
}

/**
 * Solar cells: strings of clipped-corner cells with their silver contacts.
 * `cell` is along u and v in metres; no two cells are quite the same shade.
 */
function cellMap({ cell = [0.16, 0.08], hue = 222, sat = 58, light = 17, gap = '#0a0c14', wire = 'rgba(190,200,225,0.55)', stripe = null, seed = 3 }) {
  const nu = 8, nv = 12;
  const [cu, cv] = cell;
  return drawn(nu * cu, nv * cv, 512 / (nu * cu), (g, w, h) => {
    const rnd = sequence(seed);
    g.fillStyle = gap;
    g.fillRect(0, 0, w, h);
    const m = 0.045 * Math.min(cu, cv), clip = 0.16 * Math.min(cu, cv);
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const x = i * cu + m, y = j * cv + m, a = cu - 2 * m, b = cv - 2 * m;
        g.fillStyle = `hsl(${hue + (rnd() - 0.5) * 10} ${sat}% ${light + (rnd() - 0.5) * 4.5}%)`;
        g.beginPath();
        g.moveTo(x + clip, y); g.lineTo(x + a - clip, y); g.lineTo(x + a, y + clip); g.lineTo(x + a, y + b - clip);
        g.lineTo(x + a - clip, y + b); g.lineTo(x + clip, y + b); g.lineTo(x, y + b - clip); g.lineTo(x, y + clip);
        g.fill();
        g.fillStyle = wire;
        g.fillRect(x, y + b * 0.3, a, 0.004); g.fillRect(x, y + b * 0.7, a, 0.004);
      }
    }
    if (stripe) {
      // Wiring runs between strings; from any distance these are what shows.
      g.fillStyle = stripe;
      g.fillRect(0, 0, w, 0.014);
      g.fillRect(0, h / 2 - 0.007, w, 0.014);
    }
  });
}

/** Silvered-Teflon squares taped edge to edge, each a slightly different grey. */
const tileMap = once(() => shared(drawn(3.2, 3.2, 160, (g, w, h) => {
  const rnd = sequence(19);
  const n = 8, s = w / n;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const v = 196 + rnd() * 24;
      g.fillStyle = `rgb(${v},${v + 3},${v + 8})`;
      g.fillRect(i * s, j * s, s, s);
    }
  }
  g.fillStyle = 'rgba(46,50,62,0.6)';
  for (let i = 0; i < n; i++) { g.fillRect(i * s - 0.006, 0, 0.012, h); g.fillRect(0, i * s - 0.006, w, 0.012); }
})));

/** Panels bolted to a frame: seams, fasteners and the odd access hatch. */
const plateMap = once(() => shared(drawn(2.4, 2.4, 200, (g, w, h) => {
  const rnd = sequence(11);
  g.fillStyle = '#e6e8ec';
  g.fillRect(0, 0, w, h);
  const s = 0.6;
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const v = 222 + rnd() * 22;
      g.fillStyle = `rgb(${v},${v + 1},${v + 4})`;
      g.fillRect(i * s, j * s, s, s);
      if (rnd() < 0.35) {
        g.strokeStyle = 'rgba(70,76,90,0.5)';
        g.lineWidth = 0.008;
        g.strokeRect(i * s + 0.12, j * s + 0.14, 0.24 + rnd() * 0.12, 0.2 + rnd() * 0.14);
      }
      g.fillStyle = 'rgba(60,66,80,0.65)';
      for (const [a, b] of [[0.04, 0.04], [0.56, 0.04], [0.04, 0.56], [0.56, 0.56], [0.3, 0.04], [0.04, 0.3]]) {
        g.fillRect(i * s + a - 0.007, j * s + b - 0.007, 0.014, 0.014);
      }
    }
  }
  g.fillStyle = 'rgba(52,58,72,0.7)';
  for (let i = 0; i < 4; i++) { g.fillRect(i * s - 0.004, 0, 0.008, h); g.fillRect(0, i * s - 0.004, w, 0.008); }
})));

/* ------------------------------------------------------------------ *
 * Finishes
 * ------------------------------------------------------------------ */

const std = (o) => new THREE.MeshStandardMaterial(o);
// Cells lie millimetres off the panel behind them, less than the depth buffer
// tells apart from a few hundred metres: pull them forward or they shimmer.
const cells = (o) => std({ polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, ...o });
const bump = (map, k) => ({ normalMap: map, normalScale: new THREE.Vector2(k, k) });
const two = { side: THREE.DoubleSide };

/**
 * A fresh set for one craft: a rebuilt scene disposes its materials, and one
 * shared across craft would be disposed under the others. Made on first use.
 *
 * Metals stop short of a perfect mirror. In space a mirror shows mostly black,
 * and a silver telescope would read as a dark one.
 */
export function finishes() {
  const make = {
    silver: () => std({ color: 0xeef0f4, metalness: 0.88, roughness: 0.24, ...bump(loose(), 1.15), ...two }),
    silverTaut: () => std({ color: 0xdfe2ea, metalness: 0.82, roughness: 0.32, ...bump(taut(), 0.2), ...two }),
    gold: () => std({ color: 0xe8ad42, metalness: 0.92, roughness: 0.26, ...bump(loose(), 1.1), ...two }),
    goldTaut: () => std({ color: 0xc99845, metalness: 0.85, roughness: 0.36, ...bump(taut(), 0.2), ...two }),
    whiteBlanket: () => std({ color: 0xeceef1, metalness: 0.08, roughness: 0.55, ...bump(loose(), 0.5), ...two }),
    white: () => std({ color: 0xe3e5e9, metalness: 0.05, roughness: 0.6, ...two }),
    grey: () => std({ color: 0xc4c8d0, metalness: 0.5, roughness: 0.42, ...bump(taut(), 0.12), ...two }),
    blackBlanket: () => std({ color: 0x35373f, metalness: 0.5, roughness: 0.42, ...bump(loose(), 0.6), ...two }),
    // Baffle paint: takes light from nowhere.
    black: () => std({ color: 0x0b0c0f, metalness: 0, roughness: 0.95, envMapIntensity: 0.25, ...two }),
    dark: () => std({ color: 0x2b2d35, metalness: 0.5, roughness: 0.5, ...two }),
    metal: () => std({ color: 0xb4b9c4, metalness: 0.8, roughness: 0.38, ...two }),
    rail: () => std({ color: 0xd8a62e, metalness: 0.75, roughness: 0.38 }),
    tiles: () => std({ map: tileMap(), metalness: 0.82, roughness: 0.24, ...bump(taut(), 0.05), ...two }),
    plates: () => std({ map: plateMap(), metalness: 0.25, roughness: 0.5, ...two }),
    platesDark: () => std({ map: plateMap(), color: 0x4a4e5a, metalness: 0.45, roughness: 0.45, ...two }),
    radiator: () => std({ color: 0xf3f5f8, metalness: 0.35, roughness: 0.22, ...two }),
    mirror: () => std({ color: 0xeaf0f7, metalness: 1, roughness: 0.05 }),
    glass: () => std({ color: 0x1b2f66, metalness: 0.9, roughness: 0.06 }),
    cellBack: () => std({ color: 0x8f949f, metalness: 0.3, roughness: 0.55 }),
    // Cell colours from photographs: blue silicon on the 1990s–2000s craft,
    // almost black multi-junction cells on Hubble's 2002 arrays, plum-brown on Roman.
    cellsBlue: () => cells({ map: cellMap({ light: 20 }), metalness: 0.42, roughness: 0.24 }),
    cellsPale: () => cells({ map: cellMap({ hue: 226, sat: 40, light: 30, cell: [0.18, 0.09], seed: 5 }), metalness: 0.4, roughness: 0.26 }),
    cellsBlack: () => cells({ map: cellMap({ hue: 28, sat: 9, light: 11, gap: '#060607', wire: 'rgba(170,160,150,0.35)', stripe: '#a8906a', cell: [0.11, 0.062], seed: 9 }), metalness: 0.4, roughness: 0.3 }),
    cellsPlum: () => cells({ map: cellMap({ hue: 350, sat: 34, light: 15, gap: '#0c080a', wire: 'rgba(205,185,190,0.4)', cell: [0.14, 0.075], seed: 13 }), metalness: 0.42, roughness: 0.26 }),
  };
  const have = {};
  return new Proxy(have, { get: (o, k) => (o[k] ??= make[k]()) });
}

/* ------------------------------------------------------------------ *
 * Shapes. Texture coordinates come out in metres.
 * ------------------------------------------------------------------ */

function scaleUV(geo, u, v) {
  const a = geo.attributes.uv;
  for (let i = 0; i < a.count; i++) a.setXY(i, a.getX(i) * u, a.getY(i) * v);
  return geo;
}

/** Texture coordinates straight from position, on whichever plane each face lies nearest. */
function flatUV(geo) {
  const { position: p, normal: n } = geo.attributes;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const [ax, ay, az] = [Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))];
    if (ax >= ay && ax >= az) uv.set([p.getZ(i), p.getY(i)], i * 2);
    else if (ay >= az) uv.set([p.getX(i), p.getZ(i)], i * 2);
    else uv.set([p.getX(i), p.getY(i)], i * 2);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

const alongX = (geo) => geo.rotateZ(-Math.PI / 2); // axis Y -> X

/** The point at `x`, `r` metres from the axis, `deg` round it. */
export const at = (x, r, deg) => new THREE.Vector3(x, -r * Math.sin(deg * RAD), r * Math.cos(deg * RAD));

/** Wall from x0 to x1, radius r0 to r1; `arc` degrees of it, centred on `mid`. */
export function shell(x0, x1, r0, r1 = r0, { seg = 72, arc = 360, mid = 0, around = null } = {}) {
  const g = new THREE.CylinderGeometry(r1, r0, x1 - x0, seg, 1, true, (mid - arc / 2) * RAD, arc * RAD);
  // `around` fits a pattern to the circumference, so it closes without a cut tile.
  const girth = around ? Math.max(1, Math.round((TAU * r0) / around)) * around : TAU * (r0 + r1) / 2;
  scaleUV(g, girth * arc / 360, x1 - x0);
  return alongX(g).translate((x0 + x1) / 2, 0, 0);
}

/** Lean the far end of a wall made by `shell`: past `x0`, x grows with −y (toward the Sun side). */
export function slant(geo, x0, x1, slope) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) - Math.max(0, (p.getX(i) - x0) / (x1 - x0)) * p.getY(i) * slope);
  geo.computeVertexNormals();
  return geo;
}

/** Flat ring or disc facing ±X at `x`. */
export function annulus(x, inner, outer, { seg = 72, facing = 1 } = {}) {
  const g = new THREE.RingGeometry(Math.max(inner, 1e-3), outer, seg, 1).rotateY(facing * Math.PI / 2);
  return flatUV(g).translate(x, 0, 0);
}

/** Body of revolution through [x, r] points. */
export function turned(profile, seg = 72) {
  const g = new THREE.LatheGeometry(profile.map(([x, r]) => new THREE.Vector2(Math.max(r, 1e-4), x)), seg);
  const rMax = Math.max(...profile.map((p) => p[1]));
  const len = profile.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - profile[i - 1][0], p[1] - profile[i - 1][1]) : 0), 0);
  scaleUV(g, TAU * rMax, len);
  return alongX(g);
}

/** Hoop round the axis; `arc` degrees of it, centred on `mid`. */
export function hoop(x, r, thick, { arc = 360, mid = 0, seg = 96 } = {}) {
  // A quarter turn about Y leaves the torus starting at −Z (180°) and running
  // toward +Y, the way these angles run.
  const g = new THREE.TorusGeometry(r, thick, 6, Math.max(6, Math.round(seg * arc / 360)), arc * RAD);
  g.rotateY(Math.PI / 2).rotateX((mid - arc / 2 - 180) * RAD);
  return g.translate(x, 0, 0);
}

/** Flat-sided prism with `n` sides, first corner at `turn` degrees; closed ends. */
export function prism(x0, x1, r0, r1, n, turn = 0, { caps = true } = {}) {
  const g = alongX(new THREE.CylinderGeometry(r1, r0, x1 - x0, n, 1, !caps, turn * RAD)).toNonIndexed();
  g.computeVertexNormals();
  return flatUV(g).translate((x0 + x1) / 2, 0, 0);
}

export function box(w, h, d, x = 0, y = 0, z = 0) {
  return flatUV(new THREE.BoxGeometry(w, h, d)).translate(x, y, z);
}

/** Box with softened edges, for anything wrapped in a blanket. */
export function softBox(w, h, d, r, x = 0, y = 0, z = 0) {
  const s = new THREE.Shape();
  const a = w / 2 - r, b = h / 2 - r;
  s.absarc(a, b, r, 0, Math.PI / 2); s.absarc(-a, b, r, Math.PI / 2, Math.PI);
  s.absarc(-a, -b, r, Math.PI, 1.5 * Math.PI); s.absarc(a, -b, r, 1.5 * Math.PI, TAU);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: d - 2 * r, bevelEnabled: true, bevelThickness: r, bevelSize: r * 0.6, bevelOffset: -r * 0.6, bevelSegments: 3, curveSegments: 5,
  }).translate(0, 0, -d / 2 + r);
  return flatUV(g).translate(x, y, z);
}

/** Plate cut to `outline` ([x, z] corners), `thick` along Y, its outer face at `y`. */
export function plate(outline, y, thick) {
  const s = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z)));
  return new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false, curveSegments: 24 })
    .rotateX(-Math.PI / 2).translate(0, y, 0);
}

export function rod(a, b, r, seg = 8) {
  const d = new THREE.Vector3().subVectors(b, a);
  const g = scaleUV(new THREE.CylinderGeometry(r, r, d.length(), seg), TAU * r, d.length());
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
  const m = a.clone().addScaledVector(d, 0.5);
  return g.translate(m.x, m.y, m.z);
}

/** Flat facet through three or more points, visible from both sides with a DoubleSide finish. */
export function facet(...pts) {
  const pos = [];
  for (let i = 1; i < pts.length - 1; i++) for (const p of [pts[0], pts[i], pts[i + 1]]) pos.push(p.x, p.y, p.z);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return flatUV(g);
}

/** Paraboloid opening along `dir` from its vertex at `p`. */
export function dishAt(p, dir, r, depth, seg = 48) {
  const pts = Array.from({ length: 13 }, (_, k) => new THREE.Vector2(Math.max(1e-4, r * k / 12), depth * (k / 12) ** 2));
  const g = scaleUV(new THREE.LatheGeometry(pts, seg), TAU * r, r);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize()));
  return g.translate(p.x, p.y, p.z);
}

/* ------------------------------------------------------------------ *
 * Assembly
 * ------------------------------------------------------------------ */

/**
 * Collects parts and hands back one mesh per finish: a few hundred parts cost
 * a dozen draw calls.
 */
export class Assembly {
  /** `uv`: how many times finer than life its foil and cells are, for a small craft. */
  constructor({ uv = 1 } = {}) { this.bins = new Map(); this.uv = uv; }

  /** `move`: an optional Matrix4 applied to these parts. */
  add(material, geometries, move = null) {
    if (!this.bins.has(material)) this.bins.set(material, []);
    for (let g of [geometries].flat()) {
      if (move) g = g.applyMatrix4(move);
      // mergeGeometries needs all or none indexed.
      if (g.index) { const flat = g.toNonIndexed(); g.dispose(); g = flat; }
      this.bins.get(material).push(g);
    }
    return this;
  }

  /** Centred on its middle: the camera turns about a craft's origin, so an off-centre one swings. */
  build(scale) {
    const group = new THREE.Group();
    const box = new THREE.Box3();
    for (const [material, parts] of this.bins) {
      const mesh = new THREE.Mesh(mergeGeometries(parts), material);
      for (const g of parts) g.dispose();
      if (this.uv !== 1) scaleUV(mesh.geometry, this.uv, this.uv);
      mesh.geometry.computeBoundingBox();
      box.union(mesh.geometry.boundingBox);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    }
    const mid = box.getCenter(new THREE.Vector3()).negate();
    for (const mesh of group.children) mesh.geometry.translate(mid.x, mid.y, mid.z);
    group.scale.setScalar(scale);
    return group;
  }
}

/* ------------------------------------------------------------------ *
 * Fittings more than one craft has
 * ------------------------------------------------------------------ */

/** Solar panel, cells facing −Y: a framed honeycomb sheet from (x0, z0) to (x1, z1) at `y`. */
export function solarPanel(a, f, cells, x0, x1, z0, z1, y, { thick = 0.045, frame = f.metal, back = f.cellBack, edge = 0.025 } = {}) {
  const [cx, cz, w, d] = [(x0 + x1) / 2, (z0 + z1) / 2, Math.abs(x1 - x0), Math.abs(z1 - z0)];
  a.add(back, box(w, thick, d, cx, y, cz));
  const e = edge * 1.2; // bare margin around the cells
  const face = new THREE.PlaneGeometry(w - 2 * e, d - 2 * e).rotateX(Math.PI / 2);
  a.add(cells, scaleUV(face, w - 2 * e, d - 2 * e).translate(cx, y - thick / 2 - 0.008, cz));
  a.add(frame, [
    box(w, thick * 1.5, edge, cx, y, cz - d / 2), box(w, thick * 1.5, edge, cx, y, cz + d / 2),
    box(edge, thick * 1.5, d, cx - w / 2, y, cz), box(edge, thick * 1.5, d, cx + w / 2, y, cz),
  ]);
}

/** Solar panel cut to `outline` ([x, z] corners), cells facing −Y at `y`. */
export function solarPlate(a, f, cells, outline, y, { thick = 0.05, back = f.cellBack } = {}) {
  a.add(back, plate(outline, y, thick));
  const cx = outline.reduce((s, p) => s + p[0], 0) / outline.length;
  const cz = outline.reduce((s, p) => s + p[1], 0) / outline.length;
  const inset = outline.map(([x, z]) => new THREE.Vector2(x + (cx - x) * 0.022, z + (cz - z) * 0.022));
  a.add(cells, new THREE.ShapeGeometry(new THREE.Shape(inset)).rotateX(Math.PI / 2).translate(0, y - 0.008, 0));
  a.add(f.metal, outline.map((p, i) => {
    const q = outline[(i + 1) % outline.length];
    return rod(new THREE.Vector3(p[0], y + thick / 2, p[1]), new THREE.Vector3(q[0], y + thick / 2, q[1]), 0.03, 6);
  }));
}

/** Handrail bent round the body, on its stand-offs. */
export function ringRail(a, mat, x, r, arc = 360, mid = 0) {
  a.add(mat, hoop(x, r + 0.07, 0.018, { arc, mid }));
  const n = Math.max(2, Math.round((r * arc * RAD) / 0.7));
  for (let i = 0; i <= n; i++) {
    const deg = mid - arc / 2 + arc * i / n;
    a.add(mat, rod(at(x, r, deg), at(x, r + 0.07, deg), 0.014, 5));
  }
}

/** Handrail along the body. */
export function longRail(a, mat, x0, x1, r, deg) {
  a.add(mat, rod(at(x0, r + 0.07, deg), at(x1, r + 0.07, deg), 0.018, 6));
  const n = Math.max(1, Math.round((x1 - x0) / 0.6));
  for (let i = 0; i <= n; i++) {
    const x = x0 + (x1 - x0) * i / n;
    a.add(mat, rod(at(x, r, deg), at(x, r + 0.07, deg), 0.014, 5));
  }
}

/** Antenna: dish, back structure and a feed on its struts. */
export function antenna(a, f, p, dir, r, { depth = r * 0.32, face = f.white, seg = 48 } = {}) {
  const d = dir.clone().normalize();
  const side = Math.abs(d.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  const u = side.cross(d).normalize();
  const w = new THREE.Vector3().crossVectors(d, u);
  a.add(face, dishAt(p, d, r, depth, seg));
  a.add(f.dark, rod(p.clone().addScaledVector(d, -r * 0.2), p.clone().addScaledVector(d, -r * 0.02), r * 0.16, 14));
  const feed = p.clone().addScaledVector(d, r * 0.78);
  a.add(f.metal, rod(feed.clone().addScaledVector(d, -r * 0.09), feed.clone().addScaledVector(d, r * 0.05), r * 0.1, 14));
  for (let k = 0; k < 3; k++) {
    const t = k * TAU / 3;
    const rim = p.clone().addScaledVector(d, depth * 0.72).addScaledVector(u, Math.cos(t) * r * 0.85).addScaledVector(w, Math.sin(t) * r * 0.85);
    a.add(f.metal, rod(rim, feed, Math.max(0.01, r * 0.016), 5));
  }
}

/** Cluster of small thrusters at `p`, pointing along the given directions. */
export function thrusters(a, f, p, ...dirs) {
  a.add(f.metal, box(0.12, 0.12, 0.12, p.x, p.y, p.z));
  for (const d of dirs) {
    const n = d.clone().normalize();
    const g = new THREE.CylinderGeometry(0.055, 0.02, 0.13, 12, 1, true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n));
    const c = p.clone().addScaledVector(n, 0.12);
    a.add(f.dark, g.translate(c.x, c.y, c.z));
  }
}
