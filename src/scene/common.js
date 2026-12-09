import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/* ------------------------------------------------------------------ *
 * Sky: galactic frame, starfield, Milky Way
 * ------------------------------------------------------------------ */

const DEG = Math.PI / 180;

/** Unit vector from ecliptic longitude/latitude in degrees. */
function eclipticDir(lonDeg, latDeg) {
  const l = lonDeg * DEG, b = latDeg * DEG;
  return new THREE.Vector3(Math.cos(b) * Math.cos(l), Math.cos(b) * Math.sin(l), Math.sin(b));
}

/**
 * Rotation from galactic coordinates (X toward the Galactic Centre, Z toward
 * the north galactic pole) into Ecliptic J2000 — the scene frame. Pole and
 * centre are the IAU galactic definitions converted to ecliptic J2000:
 * NGP λ 180.02°, β +29.81°; GC λ 266.84°, β −5.54°. So the Milky Way band in
 * the L2 view lies where it really is relative to the Sun–Earth line.
 */
export const GALACTIC_TO_ECLIPTIC = (() => {
  const z = eclipticDir(180.02, 29.81);
  const xRaw = eclipticDir(266.84, -5.54);
  const x = xRaw.sub(z.clone().multiplyScalar(xRaw.dot(z))).normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  return new THREE.Matrix4().makeBasis(x, y, z);
})();

/**
 * Points on a large sphere, with a plausible stellar colour/magnitude spread.
 * Deliberately not a real catalogue — it is a backdrop, not a sky map. About a
 * third of the stars crowd toward the galactic plane, as they do in the real
 * sky, so the field thickens along the Milky Way band instead of being uniform
 * noise. Positions are generated in galactic coordinates; callers rotate the
 * Points object into their scene frame.
 */
export function createStarfield({ count = 14000, radius = 900 } = {}) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);

  // Rough main-sequence colour ramp, blue-white through to orange-red.
  const palette = [
    new THREE.Color(0x9bb0ff), new THREE.Color(0xaabfff), new THREE.Color(0xcad7ff),
    new THREE.Color(0xf8f7ff), new THREE.Color(0xfff4ea), new THREE.Color(0xffd2a1),
    new THREE.Color(0xffb56c),
  ];

  // Box–Muller, for a Gaussian spread of galactic latitude.
  const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

  for (let i = 0; i < count; i++) {
    let u;
    if (i % 3 === 0) {
      u = Math.sin(THREE.MathUtils.clamp(gauss() * 0.16, -1.4, 1.4));
    } else {
      u = Math.random() * 2 - 1;
    }
    const theta = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const r = radius * (0.85 + Math.random() * 0.15);
    positions[i * 3] = r * s * Math.cos(theta);
    positions[i * 3 + 1] = r * s * Math.sin(theta);
    positions[i * 3 + 2] = r * u;

    // Heavily weighted to dim stars so the few bright ones read as bright.
    const mag = Math.pow(Math.random(), 3.2);
    const c = palette[Math.floor(Math.pow(Math.random(), 1.6) * palette.length)];
    const b = 0.22 + mag * 0.95;
    colors[i * 3] = c.r * b;
    colors[i * 3 + 1] = c.g * b;
    colors[i * 3 + 2] = c.b * b;
    sizes[i] = 0.55 + mag * 4.2;
    phases[i] = Math.random() * Math.PI * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aPhase;
      varying vec3 vColor;
      varying float vCore;
      uniform float uPixelRatio;
      uniform float uTime;
      void main() {
        // Only the brighter stars scintillate, and only a little — a whole
        // field twinkling in unison reads as a screensaver.
        float tw = smoothstep(2.2, 4.5, aSize) * 0.22 * sin(uTime * (0.7 + fract(aPhase) * 1.6) + aPhase);
        vColor = color * (1.0 + tw);
        vCore = smoothstep(2.5, 4.7, aSize);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = aSize * (1.0 + tw * 0.5) * uPixelRatio;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vCore;
      void main() {
        // Soft round sprite with a tight core — reads as a star, not a square.
        vec2 d = gl_PointCoord - vec2(0.5);
        float r = length(d) * 2.0;
        float a = pow(smoothstep(1.0, 0.0, r), 2.2);
        // The brightest few get a faint cross glint, like a real optic.
        float spike = vCore * (smoothstep(0.08, 0.0, abs(d.x)) + smoothstep(0.08, 0.0, abs(d.y))) * (1.0 - r) * 0.5;
        a = max(a, spike);
        if (a < 0.01) discard;
        gl_FragColor = vec4(vColor, a);
      }`,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.userData.material = mat;
  return pts;
}

/**
 * The Milky Way as a glow on a background sphere: a thin bright disc, a
 * broader faint one, the central bulge, and dark dust lanes along the plane.
 * Built in galactic coordinates like the starfield, so both rotate together.
 * Intensities stay under the bloom thresholds on purpose — it is atmosphere,
 * and it must never compete with a trajectory for attention.
 */
export function createMilkyWay({ radius = 960 } = {}) {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 96, 64),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { uStrength: { value: 1 } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uStrength;
        varying vec3 vDir;
        vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
        float hash(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float noise(vec3 p){
          vec3 i = floor(p), f = fract(p);
          f = f*f*(3.0-2.0*f);
          return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),
                         mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                     mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),
                         mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
        }
        float fbm(vec3 p){
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 6; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
          return v;
        }
        void main() {
          vec3 d = normalize(vDir);
          float b = asin(clamp(d.z, -1.0, 1.0));     // galactic latitude
          float l = atan(d.y, d.x);                  // galactic longitude, 0 = centre

          float clumps = fbm(d * 3.0);
          float fine = fbm(d * 9.0 + 4.0);
          // Disc thickness wanders a little along its length, like the real band.
          float w = 0.085 + 0.05 * clumps;
          float disc = exp(-pow(b / w, 2.0)) * (0.55 + 0.9 * fine);
          float halo = exp(-pow(b / 0.32, 2.0)) * 0.22;
          float bulge = exp(-(l * l) / 0.42 - (b * b) / 0.05) * 1.25;
          // Brighter toward the centre, fading toward the anticentre.
          float along = 0.45 + 0.55 * (0.5 + 0.5 * cos(l));

          // Dust lanes: dark filaments hugging the plane, strongest inward.
          float dust = smoothstep(0.48, 0.72, fbm(d * 7.0 + 11.0)) * exp(-pow(b / 0.05, 2.0));
          float lum = (disc * along + halo + bulge) * (1.0 - 0.8 * dust);

          vec3 warm = lin(vec3(1.0, 0.86, 0.68));
          vec3 cool = lin(vec3(0.62, 0.72, 1.0));
          vec3 col = mix(cool, warm, clamp(bulge * 1.4 + along * 0.35, 0.0, 1.0)) * lum;
          // Faint emission-nebula tint in a few clumps along the plane.
          float neb = smoothstep(0.62, 0.8, fbm(d * 5.0 + 23.0)) * exp(-pow(b / 0.12, 2.0));
          col += lin(vec3(0.9, 0.35, 0.5)) * neb * 0.25;

          gl_FragColor = vec4(col * 0.085 * uStrength, 1.0);
        }`,
      blending: THREE.AdditiveBlending,
      transparent: true,
    }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

/**
 * Starfield + Milky Way, oriented to the real galactic plane in the ecliptic frame.
 *
 * The galactic rotation sits on an inner group with matrixAutoUpdate off; the
 * returned outer group is an ordinary one, so callers can move and scale it.
 * When the rotation was on the returned group itself, `sky.position.copy(...)`
 * was silently ignored — a scene that meant to keep the sky centred on the
 * camera didn't, and stars slid with parallax as the view turned.
 */
export function createSky({ stars = 14000, radius = 900 } = {}) {
  const sky = new THREE.Group();
  const oriented = new THREE.Group();
  const field = createStarfield({ count: stars, radius });
  const band = createMilkyWay({ radius: radius * 1.07 });
  oriented.add(band, field);
  oriented.matrixAutoUpdate = false;
  oriented.matrix.copy(GALACTIC_TO_ECLIPTIC);
  sky.add(oriented);
  sky.userData.radius = radius;
  sky.userData.material = field.userData.material;
  sky.userData.band = band.material;
  return sky;
}

/* ------------------------------------------------------------------ *
 * Earth
 * ------------------------------------------------------------------ */

/**
 * Real imagery, served from /textures (never a third-party host):
 *   earth-day.jpg    NASA Blue Marble Next Generation, Dec 2004, topo + bathymetry
 *   earth-night.jpg  NASA Black Marble 2016, city lights
 *   earth-clouds.jpg NASA Blue Marble cloud composite (a static composite —
 *                    not live weather, and nothing on the page claims it is)
 * All public domain. Earlier versions used procedural noise continents, which
 * meant the Starbase pin and the ground track sat on made-up geography.
 */
let earthTextures = null;
function loadEarthTextures(maxAniso = 1) {
  if (earthTextures) return earthTextures;
  const loader = new THREE.TextureLoader();
  const ready = { value: 0 };
  let pending = 3;
  const done = () => { if (--pending === 0) ready.value = 1; };
  const load = (url, srgb) => {
    const t = loader.load(url, done, undefined, () => {
      // Missing imagery leaves uReady at 0 and the shader on its flat fallback.
      console.warn(`Earth texture failed to load: ${url}`);
    });
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = maxAniso;
    return t;
  };
  earthTextures = {
    day: load('/textures/earth-day.jpg', true),
    night: load('/textures/earth-night.jpg', true),
    clouds: load('/textures/earth-clouds.jpg', false),
    ready,
  };
  return earthTextures;
}

/** J2000 mean obliquity of the ecliptic (IAU 2006). */
export const OBLIQUITY_J2000 = 23.4392911 * DEG;

/**
 * Earth Rotation Angle (IERS 2003): the angle of the Greenwich meridian from
 * the equinox, used here to turn the globe to its real orientation for a given
 * moment. Differs from GMST by precession (~0.4° since J2000) — invisible at
 * the scale it is drawn.
 */
export function earthRotationAngle(date = new Date()) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const t = jd - 2451545.0;
  const f = 0.7790572732640 + 1.00273781191135448 * t;
  return 2 * Math.PI * (f - Math.floor(f));
}

/**
 * Direction to the Sun in Earth-fixed coordinates (+Z north, +X Greenwich)
 * for a moment in time — i.e. where the subsolar point is. Low-precision
 * solar position (Astronomical Almanac), good to well under a degree, which is
 * far finer than a terminator drawn on a sphere a few hundred pixels across.
 */
export function sunDirectionEarthFixed(date = new Date()) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.460 + 0.9856474 * n) * DEG;
  const g = (357.528 + 0.9856003 * n) * DEG;
  const lambda = L + (1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;
  // Ecliptic longitude -> equatorial unit vector.
  const eq = new THREE.Vector3(
    Math.cos(lambda),
    Math.cos(eps) * Math.sin(lambda),
    Math.sin(eps) * Math.sin(lambda),
  );
  // Undo Earth's rotation to land in the Earth-fixed frame.
  return eq.applyAxisAngle(new THREE.Vector3(0, 0, 1), -earthRotationAngle(date)).normalize();
}

/**
 * Textured Earth with city lights, a cloud shell and an atmospheric halo.
 *
 * Object space is Earth-fixed: +Z the north pole, +X the Greenwich meridian,
 * +Y 90°E. Callers place it in their own frame with a rotation (the L2 scene
 * applies obliquity and the Earth Rotation Angle; the Starship scene works in
 * this frame directly).
 *
 * `atmosphere` is the halo shell radius as a multiple of the globe. A thin
 * shell is right for a close-up; at L2 range the globe is a few pixels and
 * the halo has to be wider to register at all.
 */
export function createEarth(radius = 1, { atmosphere = 1.22, clouds = true, maxAniso = 1 } = {}) {
  const tex = loadEarthTextures(maxAniso);
  const group = new THREE.Group();

  // SphereGeometry's pole is +Y and its seam lands longitude 0 on +X; turning
  // it +90° about X makes +Z north and puts 90°E on +Y, matching geo().
  const sphere = (r, w, h) => new THREE.SphereGeometry(r, w, h).rotateX(Math.PI / 2);

  const globe = new THREE.Mesh(
    sphere(radius, 128, 96),
    new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
        uDay: { value: tex.day },
        uNight: { value: tex.night },
        uClouds: { value: tex.clouds },
        uReady: tex.ready,
        uCloudShift: { value: 0 },
        uOcean: { value: new THREE.Color(0x0b2a52) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalW;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vNormalW = normalize(mat3(modelMatrix) * normal);
          // modelMatrix is NOT injected into three's fragment prefix (only the
          // vertex one), so world position has to come across as a varying.
          vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir; uniform sampler2D uDay; uniform sampler2D uNight;
        uniform sampler2D uClouds; uniform float uReady; uniform float uCloudShift;
        uniform vec3 uOcean;
        varying vec2 vUv; varying vec3 vNormalW; varying vec3 vWorldPos;

        // Colour literals below are written in sRGB, as picked by eye.
        // THREE.Color uniforms and sRGB textures are converted to linear by
        // three's colour management, but GLSL literals are not — and the
        // composer's OutputPass treats everything as linear and re-encodes it,
        // which lifts unconverted literals into pastel.
        vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }

        void main() {
          vec3 n = normalize(vNormalW);
          vec3 sd = normalize(uSunDir);
          vec3 v = normalize(cameraPosition - vWorldPos);
          float mu = dot(n, sd);

          vec3 albedo = mix(uOcean, texture2D(uDay, vUv).rgb, uReady);
          // Blue Marble oceans are dark and blue-dominant; that is enough of a
          // mask to keep the sun glint off the land.
          float water = smoothstep(0.015, 0.06, albedo.b - albedo.r) * (1.0 - smoothstep(0.12, 0.3, albedo.g));

          float dayMix = smoothstep(-0.10, 0.18, mu);
          vec3 col = albedo * (max(mu, 0.0) * 1.35 + 0.012);

          // Cloud shadows: sample the cloud map a hair toward the sun.
          float shadow = texture2D(uClouds, vUv + vec2(uCloudShift, 0.0)).r * uReady;
          col *= 1.0 - 0.35 * shadow * dayMix;

          // Warm the terminator — the light there has crossed the most air.
          float dusk = exp(-pow(mu / 0.12, 2.0));
          col *= mix(vec3(1.0), lin(vec3(1.0, 0.72, 0.5)), dusk * 0.7);

          // City lights. Black Marble paints unlit land a moonlit blue; the
          // lights are the warm part, so take red over blue as the signal.
          vec3 nightTex = texture2D(uNight, vUv).rgb;
          float lights = clamp((nightTex.r - nightTex.b * 0.75) * 5.0, 0.0, 1.0) * uReady;
          float dark = 1.0 - smoothstep(-0.16, 0.04, mu);
          col += lin(vec3(1.0, 0.74, 0.42)) * lights * dark * 1.4;
          col += nightTex * dark * 0.05 * uReady; // faint moonlit land

          // Sun glint off open water — sells it as an ocean, not paint.
          vec3 h = normalize(sd + v);
          float spec = pow(max(dot(n, h), 0.0), 90.0) * 1.6 + pow(max(dot(n, h), 0.0), 12.0) * 0.06;
          col += lin(vec3(1.0, 0.93, 0.82)) * spec * water * dayMix;

          // Rayleigh haze thickens toward the limb on the day side.
          float fres = pow(1.0 - max(dot(n, v), 0.0), 2.6);
          vec3 haze = lin(vec3(0.38, 0.62, 1.0)) * (0.25 + max(mu, 0.0));
          col = mix(col, haze, fres * smoothstep(-0.25, 0.35, mu) * 0.45);

          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  group.add(globe);

  let cloudMesh = null;
  if (clouds) {
    cloudMesh = new THREE.Mesh(
      sphere(radius * 1.006, 96, 72),
      new THREE.ShaderMaterial({
        uniforms: {
          uSunDir: globe.material.uniforms.uSunDir,
          uClouds: { value: tex.clouds },
          uReady: tex.ready,
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv; varying vec3 vNormalW;
          void main() {
            vUv = uv;
            vNormalW = normalize(mat3(modelMatrix) * normal);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uSunDir; uniform sampler2D uClouds; uniform float uReady;
          varying vec2 vUv; varying vec3 vNormalW;
          vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
          void main() {
            float c = texture2D(uClouds, vUv).r;
            float a = smoothstep(0.12, 0.85, c) * uReady;
            float mu = dot(normalize(vNormalW), normalize(uSunDir));
            float lit = smoothstep(-0.12, 0.3, mu);
            vec3 col = mix(lin(vec3(1.0, 0.62, 0.42)), vec3(1.0), smoothstep(0.0, 0.3, mu)) * (0.02 + max(mu, 0.0) * 0.9);
            gl_FragColor = vec4(col, a * (0.15 + 0.85 * lit));
          }`,
        transparent: true,
        depthWrite: false,
      }),
    );
    group.add(cloudMesh);
  }

  // Atmospheric halo, additive, rendered from the back so it rings the limb.
  const ATMO_SCALE = atmosphere;
  // Where the view ray grazes the planet's limb, it meets the shell's back face
  // at this cosine to the shell normal. It is the brightest point of the halo;
  // the shell's own silhouette (cosine 0) is where the halo fades out.
  const limbFacing = Math.sqrt(1 - 1 / (ATMO_SCALE * ATMO_SCALE));
  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(radius * ATMO_SCALE, 96, 64),
    new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: globe.material.uniforms.uSunDir,
        uColor: { value: new THREE.Color(0x4aa8ff) },
        uDusk: { value: new THREE.Color(0xff8a4a) },
        uLimbFacing: { value: limbFacing },
      },
      vertexShader: /* glsl */ `
        varying vec3 vNormalW; varying vec3 vViewDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vNormalW = normalize(mat3(modelMatrix) * normal);
          vViewDir = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform vec3 uDusk; uniform vec3 uSunDir; uniform float uLimbFacing;
        varying vec3 vNormalW; varying vec3 vViewDir;
        void main() {
          // BackSide: every visible fragment is a face pointing AWAY from the
          // camera, so dot(normal, view) is always <= 0. A front-face Fresnel
          // term, max(dot, 0), is therefore stuck at 0 and the shell rendered
          // as a flat, hard-edged ring — hidden only while heavy bloom smeared
          // it. Flip the normal and ramp from the shell edge in to the limb.
          vec3 n = normalize(vNormalW);
          float facing = max(dot(-n, normalize(vViewDir)), 0.0);
          float t = clamp(facing / uLimbFacing, 0.0, 1.0);
          float halo = pow(t, 3.0);
          float mu = dot(n, normalize(uSunDir));
          float lit = smoothstep(-0.35, 0.45, mu);
          // Sunset band where the limb crosses the terminator.
          float dusk = exp(-pow((mu + 0.05) / 0.22, 2.0));
          vec3 col = mix(uColor, uDusk, dusk * 0.75);
          gl_FragColor = vec4(col, halo * (lit + dusk * 0.5) * 0.9);
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      depthWrite: false,
    }),
  );
  group.add(atmo);

  group.userData.globe = globe;
  group.userData.clouds = cloudMesh;
  group.userData.setSunDir = (v) => {
    globe.material.uniforms.uSunDir.value.copy(v);
  };
  /** Drift the cloud shell slowly relative to the ground. Cosmetic only. */
  group.userData.tick = (dt) => {
    if (!cloudMesh) return;
    cloudMesh.rotation.z += dt * 0.004;
    // Keep the shadow lookup under the clouds as they drift (u is longitude).
    globe.material.uniforms.uCloudShift.value = -cloudMesh.rotation.z / (2 * Math.PI);
  };
  return group;
}

/* ------------------------------------------------------------------ *
 * Markers and labels
 * ------------------------------------------------------------------ */

/** Radial-gradient sprite used for spacecraft glows and the Sun. */
export function createGlowSprite(color, size = 1) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  const col = new THREE.Color(color);
  const rgb = `${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)}`;
  g.addColorStop(0, `rgba(${rgb},1)`);
  g.addColorStop(0.18, `rgba(${rgb},0.85)`);
  g.addColorStop(0.45, `rgba(${rgb},0.22)`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  sprite.scale.setScalar(size);
  return sprite;
}

/**
 * Webb's signature glint: six long diffraction spikes from the hexagonal
 * segment edges plus two short horizontal ones from the secondary-mirror
 * strut — the pattern on every bright star in a JWST image. Screen-aligned
 * like any sprite, so it reads as light through an optic, not as geometry.
 */
export function createSpikeSprite(color, size = 1) {
  const N = 256, c = N / 2;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const ctx = cv.getContext('2d');
  const col = new THREE.Color(color);
  const rgb = `${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)}`;
  ctx.globalCompositeOperation = 'lighter';

  const spike = (angle, len, width, alpha) => {
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(angle);
    const g = ctx.createLinearGradient(0, 0, len, 0);
    g.addColorStop(0, `rgba(255,255,255,${alpha})`);
    g.addColorStop(0.15, `rgba(${rgb},${alpha * 0.7})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, -width);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, width);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  for (let k = 0; k < 6; k++) spike(-Math.PI / 2 + (k * Math.PI) / 3, c * 0.98, 2.6, 0.95);
  spike(0, c * 0.42, 1.4, 0.5);
  spike(Math.PI, c * 0.42, 1.4, 0.5);

  const core = ctx.createRadialGradient(c, c, 0, c, c, c * 0.32);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.25, `rgba(${rgb},0.7)`);
  core.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, N, N);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  sprite.scale.setScalar(size);
  return sprite;
}

/** Crisp text label as a camera-facing sprite. */
export function createLabel(text, { color = '#e8ecff', size = 44, pad = 12 } = {}) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = `600 ${size}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.font = font;
  const h = size + pad * 2;
  // Extra horizontal room so the pill's rounded caps clear the first and last
  // glyphs instead of crowding them.
  const padX = pad + h / 4;
  const w = Math.ceil(ctx.measureText(text).width) + padX * 2;
  c.width = w; c.height = h;

  const ctx2 = c.getContext('2d');

  // Backing pill. Labels already draw last with depth testing off, but bare
  // text over a trail the same colour still reads as a collision: JWST's halo
  // arc ran straight through its own tag, and Roman's cut its final letter.
  // Nudging the tag sideways only works from one camera angle, and these views
  // orbit, so the tag carries its own backdrop instead. Drawn by hand rather
  // than with roundRect() so older Safari still gets it.
  const r = h / 2;
  ctx2.beginPath();
  ctx2.moveTo(r, 0);
  ctx2.lineTo(w - r, 0);
  ctx2.arc(w - r, r, r, -Math.PI / 2, Math.PI / 2);
  ctx2.lineTo(r, h);
  ctx2.arc(r, r, r, Math.PI / 2, Math.PI * 1.5);
  ctx2.closePath();
  // Near-opaque on purpose: trails are HDR-bright and then bloomed, so even a
  // 28% show-through (0.72) left JWST's arc plainly visible across its tag.
  ctx2.fillStyle = 'rgba(5, 7, 15, 0.92)';
  ctx2.fill();
  ctx2.globalAlpha = 0.35;
  ctx2.strokeStyle = color;
  ctx2.lineWidth = 2;
  ctx2.stroke();
  ctx2.globalAlpha = 1;

  ctx2.font = font;
  ctx2.textBaseline = 'middle';
  ctx2.shadowColor = 'rgba(0,0,0,0.9)';
  ctx2.shadowBlur = 10;
  ctx2.fillStyle = color;
  ctx2.fillText(text, padX, h / 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: tex, transparent: true, depthWrite: false, depthTest: false,
      // Drawn straight to the screen after the composer (see renderOverlay), so
      // there is no OutputPass to tone-map them — and they are already LDR.
      toneMapped: false,
    }),
  );
  sprite.userData.aspect = w / h;
  sprite.renderOrder = 10;
  sprite.layers.set(LABEL_LAYER);
  return sprite;
}

/**
 * Labels live on their own layer so the composer's RenderPass never sees them.
 * Bloom blurs the finished frame, so a bright trail passing just outside a tag
 * glowed straight across its text however opaque the tag's backdrop was —
 * JWST's halo arc still crossed its own label. Drawing labels after bloom is
 * the only order in which the backdrop actually wins.
 */
export const LABEL_LAYER = 1;

/**
 * Spacecraft and vehicle models get the same treatment for a different
 * reason: glare. Sunlit sunshield and steel are far above any bloom threshold
 * that still lets trails glow, so inside the composer every model wore a halo
 * that smeared its edges. Drawn after bloom they are crisp and still lit and
 * tone-mapped normally. Lights that should reach them must enable this layer.
 */
export const MODEL_LAYER = 2;

/** Put an object and all its descendants on one layer. */
export function setLayer(object, layer) {
  object.traverse((o) => o.layers.set(layer));
  return object;
}

/**
 * Draw the model layer, then the label layer, over whatever the composer has
 * already put on screen. Depth is cleared first: the composer's depth lives in
 * its own target, so the screen buffer holds nothing useful. Models therefore
 * occlude each other correctly but always draw over the bloomed scene — fine
 * here, since nothing in either scene sits in front of a spacecraft.
 */
export function renderOverlay(renderer, scene, camera) {
  const mask = camera.layers.mask;
  const background = scene.background;
  const autoClear = renderer.autoClear;
  // A texture background is drawn even with autoClear off; don't repaint the sky.
  scene.background = null;
  renderer.autoClear = false;
  renderer.setRenderTarget(null);
  renderer.clearDepth();
  camera.layers.set(MODEL_LAYER);
  renderer.render(scene, camera);
  renderer.clearDepth();
  camera.layers.set(LABEL_LAYER);
  renderer.render(scene, camera);
  camera.layers.mask = mask;
  renderer.autoClear = autoClear;
  scene.background = background;
}

/* ------------------------------------------------------------------ *
 * Thick lines
 * ------------------------------------------------------------------ */

/**
 * Screen-space-width line. Plain THREE.Line ignores linewidth on nearly every
 * platform (ANGLE/D3D caps it at 1px), which is why trajectory ribbons need
 * Line2. `colors` optionally gives a per-vertex gradient.
 */
export function makeThickLine(points, {
  color = 0xffffff, colors = null, width = 3, opacity = 1, dashed = false, additive = false,
} = {}) {
  const flat = [];
  for (const p of points) flat.push(p.x, p.y, p.z);

  const geo = new LineGeometry();
  geo.setPositions(flat);
  if (colors) geo.setColors(colors);

  // Only pass dash params when dashed — LineMaterial warns on explicit undefined.
  const params = {
    color: colors ? 0xffffff : color,
    linewidth: width, // in px, because worldUnits is false
    vertexColors: Boolean(colors),
    transparent: opacity < 1,
    opacity,
    dashed,
    worldUnits: false,
  };
  if (dashed) { params.dashSize = 0.6; params.gapSize = 0.4; }
  // Additive for anything faded by colour (gradientColors): a gradient to
  // black only *fades* if black adds nothing. With normal blending the tail
  // was an opaque dark line, invisible against space and a dark stripe across
  // the sunlit Earth.
  if (additive) {
    params.blending = THREE.AdditiveBlending;
    params.transparent = true;
    params.depthWrite = false;
  }
  const mat = new LineMaterial(params);
  mat.resolution.set(window.innerWidth, window.innerHeight);

  const line = new Line2(geo, mat);
  if (dashed) line.computeLineDistances();
  line.userData.material = mat;
  return line;
}

/**
 * Re-point an existing thick line at new vertices, for paths that move with the
 * clock (an orbit drawn around a craft that laps Earth in 95 minutes). Keeps the
 * Line2 and its material, so resolution updates hold.
 *
 * Not LineGeometry.setPositions on the old geometry: it allocates a fresh GPU
 * buffer per call and never frees the last, which leaked several buffers a
 * frame (dozens in a time-lapse). Worse, three caches an instanced geometry's
 * draw count (`_maxInstanceCount`) the first time it renders and clears it
 * only on dispose — a trail that grew was cut short of its craft, and one that
 * shrank drew past the end of its buffer. So: same segment count, write in
 * place; different count, a new geometry and the old one disposed.
 */
export function updateThickLine(line, points, colors = null) {
  const geo = line.geometry;
  const segs = points.length - 1;
  const start = geo.attributes.instanceStart;
  const colorStart = geo.attributes.instanceColorStart;
  const inPlace = segs > 0 && start?.count === segs && (!colors || colorStart?.count === segs);
  if (!inPlace) {
    const flat = [];
    for (const p of points) flat.push(p.x, p.y, p.z);
    const fresh = new LineGeometry();
    fresh.setPositions(flat);
    if (colors) fresh.setColors(colors);
    line.geometry = fresh;
    geo.dispose();
    if (line.material.dashed) line.computeLineDistances();
    return;
  }

  // Pairs format: segment i is [p_i, p_i+1], six floats.
  const a = start.data.array;
  for (let i = 0; i < segs; i++) {
    const p = points[i];
    const q = points[i + 1];
    const o = i * 6;
    a[o] = p.x; a[o + 1] = p.y; a[o + 2] = p.z;
    a[o + 3] = q.x; a[o + 4] = q.y; a[o + 5] = q.z;
  }
  start.data.needsUpdate = true;
  if (colors) {
    const c = colorStart.data.array;
    for (let i = 0; i < segs; i++) {
      const o = i * 6;
      const k = i * 3;
      for (let j = 0; j < 3; j++) {
        c[o + j] = colors[k + j];
        c[o + 3 + j] = colors[k + 3 + j];
      }
    }
    colorStart.data.needsUpdate = true;
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  if (line.material.dashed) {
    const dist = geo.attributes.instanceDistanceStart;
    if (dist?.count !== segs) { line.computeLineDistances(); return; }
    const d = dist.data.array;
    let run = 0;
    for (let i = 0; i < segs; i++) {
      const o = i * 6;
      d[2 * i] = run;
      run += Math.hypot(a[o + 3] - a[o], a[o + 4] - a[o + 1], a[o + 5] - a[o + 2]);
      d[2 * i + 1] = run;
    }
    dist.data.needsUpdate = true;
  }
}

const TEXTURE_SLOTS = [
  'map', 'alphaMap', 'roughnessMap', 'metalnessMap', 'normalMap', 'bumpMap',
  'emissiveMap', 'aoMap', 'displacementMap', 'lightMap', 'specularMap',
];

/**
 * Free the GPU side of everything under `root`: geometries, materials and
 * every texture they hold — `map` alone missed roughness and alpha maps.
 * Leaves `envMap` alone (scene.environment, owned by the scene). Safe on
 * shared resources: three re-uploads a disposed texture or geometry if
 * something still draws it.
 */
export function disposeObject(root) {
  root.traverse((o) => {
    o.geometry?.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const k of TEXTURE_SLOTS) m[k]?.dispose?.();
      for (const u of Object.values(m.uniforms ?? {})) if (u?.value?.isTexture) u.value.dispose();
      m.dispose();
    }
  });
}

/** Fade a trajectory from transparent at its oldest point to full at its newest. */
export function gradientColors(points, colorFrom, colorTo) {
  const a = new THREE.Color(colorFrom);
  const b = new THREE.Color(colorTo);
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const t = points.length === 1 ? 1 : i / (points.length - 1);
    // Ease so most of the visible brightness sits near the current position.
    const e = Math.pow(t, 1.8);
    out.push(a.r + (b.r - a.r) * e, a.g + (b.g - a.g) * e, a.b + (b.b - a.b) * e);
  }
  return out;
}

/**
 * Sparks streaming along a path in its direction of travel, so a static
 * polyline reads as motion. The path is real; the spark speed is not — it is
 * a visual tempo, and nothing on the page presents it as a velocity.
 * Call `update(t)` each frame with elapsed seconds.
 */
export function createFlow(points, color, { count = 36, period = 9, size = 7, fadeTail = true } = {}) {
  let n = points.length;
  let cum = new Float32Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + points[i].distanceTo(points[i - 1]);
  let total = cum[n - 1] || 1;

  const pos = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uSize: { value: size * Math.min(window.devicePixelRatio, 2) },
      uOpacity: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha; varying float vA; uniform float uSize;
      void main() {
        vA = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = uSize * (0.45 + 0.55 * aAlpha);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uOpacity; varying float vA;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = pow(smoothstep(1.0, 0.0, r), 2.0) * vA * uOpacity;
        if (a < 0.01) discard;
        // Hot white core, coloured falloff — over the bloom threshold, so they glow.
        gl_FragColor = vec4(mix(uColor, vec3(1.0), smoothstep(0.5, 0.0, r) * 0.6) * 2.2, a);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  const tmp = new THREE.Vector3();
  pts.userData.material = mat;
  // Re-point the sparks at a new path, for a trail that grows with the clock.
  pts.userData.setPath = (next) => {
    if (next.length < 2) return;
    points = next;
    n = points.length;
    if (cum.length < n) cum = new Float32Array(n);
    cum[0] = 0;
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + points[i].distanceTo(points[i - 1]);
    total = cum[n - 1] || 1;
  };
  pts.userData.update = (t) => {
    for (let k = 0; k < count; k++) {
      const f = ((t / period) + k / count) % 1;
      const d = f * total;
      let i = 1;
      while (i < n - 1 && cum[i] < d) i++;
      const seg = cum[i] - cum[i - 1] || 1;
      tmp.lerpVectors(points[i - 1], points[i], (d - cum[i - 1]) / seg);
      pos[k * 3] = tmp.x; pos[k * 3 + 1] = tmp.y; pos[k * 3 + 2] = tmp.z;
      // Fade in from the tail and out at the head so sparks never pop.
      alpha[k] = (fadeTail ? Math.pow(f, 1.5) : 1) * Math.min(1, (1 - f) * 12);
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.aAlpha.needsUpdate = true;
  };
  pts.userData.update(0);
  return pts;
}

/* ------------------------------------------------------------------ *
 * Post-processing
 * ------------------------------------------------------------------ */

/**
 * A metal surface shows you its surroundings, so a `metalness: 1` material lit
 * only by directional lights renders essentially black — there is nothing to
 * reflect. This bakes a tiny procedural sky (warm sun above, cold earthshine
 * below, dark space around) into a PMREM cubemap so stainless steel reads as
 * stainless steel. Without it, the Starship stack is a silhouette.
 */
export function createSpaceEnvironment(renderer, {
  sun = 0xfff0d4, horizon = 0x2a3550, ground = 0x0a1526,
  keyDir = new THREE.Vector3(0.45, 0.78, 0.44), keyStrength = 2.6,
} = {}) {
  const scene = new THREE.Scene();

  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(60, 32, 32),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uSun: { value: new THREE.Color(sun) },
        uHorizon: { value: new THREE.Color(horizon) },
        uGround: { value: new THREE.Color(ground) },
        uKeyDir: { value: keyDir.clone().normalize() },
        uKeyStrength: { value: keyStrength },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun; uniform vec3 uHorizon; uniform vec3 uGround;
        uniform vec3 uKeyDir; uniform float uKeyStrength;
        varying vec3 vDir;
        void main() {
          float h = vDir.y * 0.5 + 0.5;
          vec3 c = mix(uGround, uHorizon, smoothstep(0.0, 0.55, h));
          // A broad warm key high on one side gives metal a directional sheen.
          float key = pow(max(dot(normalize(vDir), uKeyDir), 0.0), 7.0);
          c += uSun * key * uKeyStrength;
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  scene.add(sky);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const target = pmrem.fromScene(scene, 0.04);
  pmrem.dispose();
  sky.geometry.dispose();
  sky.material.dispose();
  return target.texture;
}

/**
 * Point the camera at a set of objects and back off far enough to fit them.
 *
 * `xBias` shifts the framing horizontally via setViewOffset, because on desktop
 * the left third of the screen is covered by the reading panel — content
 * centred in the canvas is not centred in the *visible* canvas.
 */
export function frameObjects(camera, controls, objects, { padding = 1.25, xBias = 0, aspectW, aspectH, center = null } = {}) {
  const box = new THREE.Box3();
  for (const o of objects) {
    if (!o) continue;
    const b = new THREE.Box3().setFromObject(o);
    if (b.isEmpty()) continue;
    box.union(b);
  }
  if (box.isEmpty()) return null;

  const sphere = box.getBoundingSphere(new THREE.Sphere());
  if (center) {
    // A fixed pivot (the selected spacecraft): orbit and zoom happen around
    // it, so the fit has to reach the farthest subject from *that* point, not
    // from the middle of the group.
    const c = new THREE.Vector3();
    let r = 0;
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
      r = Math.max(r, c.distanceTo(center));
    }
    sphere.set(center.clone(), r);
  }
  const vFov = (camera.fov * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);

  // Shifting the view right by fraction b leaves only (0.5 - b) of the width
  // on that side, so the camera has to back off by 0.5/(0.5 - b) or the
  // subject simply slides out of frame. Omitting this was why the halo arc
  // kept getting clipped.
  const bias = xBias && aspectW && aspectH ? Math.min(xBias, 0.24) : 0;
  const biasComp = bias > 0 ? 0.5 / (0.5 - bias) : 1;

  const fitV = (sphere.radius * padding) / Math.sin(vFov / 2);
  const fitH = (sphere.radius * padding * biasComp) / Math.sin(hFov / 2);
  const dist = Math.max(fitV, fitH);

  if (bias > 0) {
    // Render a window shifted left within a virtual viewport, which pushes the
    // subject right on screen, clear of the panel.
    camera.setViewOffset(aspectW, aspectH, -bias * aspectW, 0, aspectW, aspectH);
  } else {
    camera.clearViewOffset();
  }

  return { center: sphere.center.clone(), distance: dist };
}

/** Bloom is what makes this read as "space" rather than "coloured lines". */
export function createComposer(renderer, scene, camera, { strength = 0.85, radius = 0.5, threshold = 0.16 } = {}) {
  // The canvas's own `antialias` only applies to the default framebuffer, and
  // the composer renders the scene into an offscreen target — so without
  // samples here every edge in the scene was aliased. HalfFloat keeps the HDR
  // range bloom needs (the composer's own default type).
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType,
    samples: renderer.capabilities.isWebGL2 === false ? 0 : 4,
  });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight), strength, radius, threshold,
  );
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  composer.userData = { bloom };
  return composer;
}

/* ------------------------------------------------------------------ *
 * Picking
 * ------------------------------------------------------------------ */

/**
 * Click-to-select for spacecraft markers, tested in screen space.
 *
 * Raycasting the models doesn't work at the zoom levels people actually use:
 * zoomed out to see every orbit, a telescope is a few pixels or less, so a
 * mesh hit is nearly impossible. Instead each candidate is projected to the
 * screen and the nearest one within a pixel radius wins — the larger of a
 * fixed hit radius and the model's own projected size, so a close-up model is
 * clickable across its whole body.
 *
 * A click is a press and release that barely moved; anything longer is an
 * orbit drag for OrbitControls and selects nothing. Hovering a candidate shows
 * the pointer cursor.
 *
 * @param {() => Array<{key:string, pos:THREE.Vector3, radius?:number, hidden?:boolean}>} candidates
 * @param {(key:string) => void} onPick
 */
export function attachPicking(canvas, camera, candidates, onPick, { hitPx = 26, onHover = null } = {}) {
  const v = new THREE.Vector3();
  const pick = (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const halfH = rect.height / 2;
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    let best = null;
    let bestD = Infinity;
    for (const c of candidates()) {
      if (c.hidden) continue;
      v.copy(c.pos).project(camera);
      if (v.z < -1 || v.z > 1) continue; // behind the camera or past far
      const sx = (v.x + 1) / 2 * rect.width;
      const sy = (1 - v.y) / 2 * rect.height;
      const d = Math.hypot(sx - mx, sy - my);
      const dist = camera.position.distanceTo(c.pos);
      const modelPx = c.radius ? (c.radius / (dist * tanHalf)) * halfH : 0;
      if (d <= Math.max(hitPx, modelPx) && d < bestD) { best = c.key; bestD = d; }
    }
    return best;
  };

  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const quick = performance.now() - down.t < 600;
    down = null;
    if (moved > 6 || !quick) return;
    const key = pick(e);
    if (key) onPick(key);
  });
  // onHover gets the key under the pointer, or null, only when it changes.
  let hovered = null;
  const hover = (key) => {
    canvas.style.cursor = key ? 'pointer' : '';
    if (key !== hovered) { hovered = key; onHover?.(key); }
  };
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons) return; // dragging
    hover(pick(e));
  });
  canvas.addEventListener('pointerleave', () => hover(null));
}
