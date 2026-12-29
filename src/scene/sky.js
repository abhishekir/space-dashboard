import * as THREE from 'three';
import { earthRotationAngle, OBLIQUITY_J2000 } from './common.js';
import { loadMap } from './textures.js';

const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ *
 * The sky: real stars, the real Milky Way
 *
 * Both files come from scripts/build-sky.mjs, which turns the published
 * catalogues into Ecliptic of J2000.0 — the scene's own frame (invariant 3) —
 * and refuses to write them if known objects land in the wrong place. So
 * nothing is rotated here: Orion is where Orion is, and the band crosses the
 * Sun–Earth line where it really does.
 * ------------------------------------------------------------------ */

const STARS_URL = 'sky/stars.bin';
const MILKY_WAY_URL = 'sky/milkyway.jpg';

/**
 * Colour of a star from its B−V index: effective temperature (Ballesteros
 * 2012), then the usual fit to a blackbody's sRGB colour. Returned linear.
 */
function starColor(bv, out) {
  const t = 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62)) / 100;
  const c = (v) => THREE.MathUtils.clamp(v, 0, 255) / 255;
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return out.setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}

/** The catalogue, brightest first; both scenes share one download. */
let starsPromise = null;
function loadStars() {
  starsPromise ??= fetch(STARS_URL)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.arrayBuffer();
    })
    .then((buf) => {
      // 8 bytes a star: int16 x, y, z; uint8 (V + 2)×25; int8 (B−V)×50.
      const view = new DataView(buf);
      const count = Math.floor(buf.byteLength / 8);
      // A host may answer a missing file with its home page and a 200, and any
      // bytes at all read as stars. Real ones point one unit away.
      const first = count && Math.hypot(...[0, 2, 4].map((k) => view.getInt16(k, true) / 32767));
      if (buf.byteLength % 8 || Math.abs(first - 1) > 0.001) throw new Error('not a star catalogue');
      const dir = new Float32Array(count * 3);
      const color = new Float32Array(count * 3);
      const mag = new Float32Array(count);
      const c = new THREE.Color();
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) dir[i * 3 + k] = view.getInt16(i * 8 + k * 2, true) / 32767;
        mag[i] = view.getUint8(i * 8 + 6) / 25 - 2;
        starColor(view.getInt8(i * 8 + 7) / 50, c).toArray(color, i * 3);
      }
      return { count, dir, color, mag };
    });
  return starsPromise;
}

/** The band's texture, for reflections as well as the sky itself. */
let milkyWayPromise = null;
export function loadMilkyWay() {
  milkyWayPromise ??= loadMap(MILKY_WAY_URL, { anisotropy: 4 }).userData.loaded.then((t) => {
    t.wrapS = THREE.RepeatWrapping; // the seam at ecliptic longitude 180°
    t.userData.shared = true;
    return t;
  });
  return milkyWayPromise;
}

/**
 * A missing file leaves the sky dark and says so; it never falls back to
 * invented stars.
 */
const missing = (what) => (err) => console.warn(`${what} failed to load: ${err?.message ?? 'network error'}`);

function createStars({ count, radius }) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      uBrightness: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float aMag;
      varying vec3 vColor;
      varying float vGlint;
      uniform float uPixelRatio;
      void main() {
        // Five magnitudes is a factor of 100 in light, more than a screen can
        // show. Size and brightness each take part of it, compressed, so the
        // order of brightness is true and the faint stars still register.
        float flux = pow(10.0, -0.4 * aMag);
        vColor = color * min(1.5, 1.1 * pow(flux, 0.26));
        vGlint = smoothstep(1.4, 0.0, aMag);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = (1.3 + 5.2 * pow(flux, 0.3)) * uPixelRatio;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uBrightness;
      varying vec3 vColor;
      varying float vGlint;
      void main() {
        // Soft round sprite with a tight core — reads as a star, not a square.
        vec2 d = gl_PointCoord - vec2(0.5);
        float r = length(d) * 2.0;
        float a = pow(smoothstep(1.0, 0.0, r), 2.4);
        // The brightest few get a faint cross glint, like a real optic.
        float spike = vGlint * (smoothstep(0.08, 0.0, abs(d.x)) + smoothstep(0.08, 0.0, abs(d.y))) * (1.0 - r) * 0.5;
        a = max(a, spike);
        if (a < 0.01) discard;
        gl_FragColor = vec4(vColor * uBrightness, a);
      }`,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  loadStars().then((s) => {
    const n = Math.min(count, s.count);
    geo.setAttribute('position', new THREE.BufferAttribute(s.dir.slice(0, n * 3).map((v) => v * radius), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(s.color.slice(0, n * 3), 3));
    geo.setAttribute('aMag', new THREE.BufferAttribute(s.mag.slice(0, n), 1));
  }).catch(missing('Star catalogue'));
  return pts;
}

/** Sphere whose texture runs longitude −180°..180° left to right, +Z at the top. */
const skySphere = (radius) => new THREE.SphereGeometry(radius, 96, 64).rotateX(Math.PI / 2);

/**
 * The Milky Way as seen from here: Gaia's stars, too faint to draw singly.
 * Shown dimmer and with more contrast than the source map, whose faint halo
 * would otherwise grey out the whole sky. It stays under the bloom thresholds
 * on purpose — it is the setting, and must not compete with a trajectory.
 */
function createMilkyWay({ radius }) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    transparent: true,
    blending: THREE.AdditiveBlending,
    uniforms: { uMap: { value: null }, uGain: { value: 0.19 }, uContrast: { value: 2.1 }, uBrightness: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap; uniform float uGain; uniform float uContrast; uniform float uBrightness;
      varying vec2 vUv;
      // A texel of the map is several pixels wide here, and the GPU's bilinear
      // filter shows its grid: the faint sky looked like woven cloth. A cubic
      // B-spline, in four bilinear reads, has no visible grid.
      vec3 smoothTexel(vec2 uv) {
        vec2 size = vec2(textureSize(uMap, 0));
        vec2 p = uv * size - 0.5;
        vec2 f = fract(p);
        p -= f;
        vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
        vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
        vec2 w3 = f * f * f / 6.0;
        vec2 w2 = 1.0 - w0 - w1 - w3;
        vec2 g0 = w0 + w1;
        vec2 g1 = w2 + w3;
        vec2 a = (p - 0.5 + w1 / g0) / size;
        vec2 b = (p + 1.5 + w3 / g1) / size;
        return g0.y * (g0.x * textureLod(uMap, a, 0.0).rgb + g1.x * textureLod(uMap, vec2(b.x, a.y), 0.0).rgb)
             + g1.y * (g0.x * textureLod(uMap, vec2(a.x, b.y), 0.0).rgb + g1.x * textureLod(uMap, b, 0.0).rgb);
      }
      void main() {
        vec3 c = smoothTexel(vUv);
        float l = max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
        gl_FragColor = vec4(c * pow(l, uContrast - 1.0) * uGain * uBrightness, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(skySphere(radius), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  mesh.visible = false; // until there is something to show
  loadMilkyWay().then((t) => {
    mat.uniforms.uMap.value = t;
    mesh.visible = true;
  }).catch(missing('Milky Way'));
  return mesh;
}

/**
 * Stars and Milky Way in Ecliptic of J2000.0. `stars` caps how many are drawn,
 * brightest first. Callers centre it on the camera so nothing shows parallax.
 */
export function createSky({ stars = Infinity, radius = 900 } = {}) {
  const sky = new THREE.Group();
  const mw = createMilkyWay({ radius: radius * 1.07 });
  const field = createStars({ count: stars, radius });
  sky.add(mw, field);
  sky.userData.radius = radius;
  sky.userData.material = field.material;
  sky.userData.setBrightness = (b) => {
    field.material.uniforms.uBrightness.value = b;
    mw.material.uniforms.uBrightness.value = b;
  };
  return sky;
}

const _eqAxisX = new THREE.Vector3(1, 0, 0);
const _eqAxisZ = new THREE.Vector3(0, 0, 1);
const _toEquatorial = new THREE.Quaternion().setFromAxisAngle(_eqAxisX, OBLIQUITY_J2000);

/**
 * Rotation from Ecliptic J2000 into Earth-fixed coordinates (+Z north, +X
 * Greenwich) at `date`: the sky over the turning Earth at that moment.
 */
export function eclipticToEarthFixed(date, out = new THREE.Quaternion()) {
  return out
    .setFromAxisAngle(_eqAxisZ, -earthRotationAngle(date))
    .multiply(_toEquatorial);
}

/** North galactic pole and Galactic Centre, ecliptic J2000. */
const ecliptic = (lon, lat) => new THREE.Vector3(
  Math.cos(lat * DEG) * Math.cos(lon * DEG), Math.cos(lat * DEG) * Math.sin(lon * DEG), Math.sin(lat * DEG));
export const GALACTIC_POLE = ecliptic(180.02, 29.81);
export const GALACTIC_CENTRE = ecliptic(266.84, -5.54);

/** Roughly how much Milky Way lies in a direction, 0–1: near its plane, and more so near its centre. */
export function milkyWayAt(dir) {
  const latitude = Math.asin(THREE.MathUtils.clamp(dir.dot(GALACTIC_POLE), -1, 1)) / DEG;
  const fromCentre = Math.acos(THREE.MathUtils.clamp(dir.dot(GALACTIC_CENTRE), -1, 1)) / DEG;
  return Math.exp(-((latitude / 22) ** 2)) * (0.35 + 0.65 * Math.exp(-((fromCentre / 70) ** 2)));
}
