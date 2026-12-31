import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { loadMap } from './textures.js';

const DEG = Math.PI / 180;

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
/**
 * Tileable noise for detail finer than the Earth images hold, two channels.
 * From low orbit one texel of the cloud map is a hundred pixels wide, and the
 * planet behind Hubble and Fermi was a blur. It breaks up cloud edges and
 * ground tone at scales the images can't show; what is where still comes from
 * them. Mipmaps average it away to nothing from farther out, by themselves.
 */
let detailNoise = null;
export function loadDetailNoise(maxAniso = 1) {
  if (detailNoise) return detailNoise;
  const N = 256;
  let seed = 11; // fixed, so the clouds don't change between visits
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const sum = [new Float32Array(N * N), new Float32Array(N * N)];
  for (const out of sum) {
    for (let cells = 8, amp = 0.5; cells <= 64; cells *= 2, amp *= 0.6) {
      const grid = Float32Array.from({ length: cells * cells }, rnd);
      const step = cells / N;
      const s = (t) => t * t * (3 - 2 * t);
      for (let y = 0; y < N; y++) {
        const gy = y * step, y0 = Math.floor(gy), fy = s(gy - y0);
        const r0 = y0 * cells, r1 = ((y0 + 1) % cells) * cells;
        for (let x = 0; x < N; x++) {
          const gx = x * step, x0 = Math.floor(gx), fx = s(gx - x0), x1 = (x0 + 1) % cells;
          const a = grid[r0 + x0] * (1 - fx) + grid[r0 + x1] * fx;
          const b = grid[r1 + x0] * (1 - fx) + grid[r1 + x1] * fx;
          out[y * N + x] += (a * (1 - fy) + b * fy - 0.5) * amp;
        }
      }
    }
  }
  const px = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    px[i * 4] = Math.max(0, Math.min(255, (sum[0][i] * 1.15 + 0.5) * 255));
    px[i * 4 + 1] = Math.max(0, Math.min(255, (sum[1][i] * 1.15 + 0.5) * 255));
    px[i * 4 + 3] = 255;
  }
  detailNoise = new THREE.DataTexture(px, N, N);
  detailNoise.wrapS = detailNoise.wrapT = THREE.RepeatWrapping;
  detailNoise.minFilter = THREE.LinearMipmapLinearFilter;
  detailNoise.magFilter = THREE.LinearFilter;
  detailNoise.generateMipmaps = true;
  detailNoise.anisotropy = maxAniso;
  detailNoise.userData.shared = true;
  detailNoise.needsUpdate = true;
  return detailNoise;
}

/** GLSL: `earthDetail(uv, warp)` returns tone in ±0.5 and a small UV offset. */
export const DETAIL_GLSL = /* glsl */ `
  uniform sampler2D uNoise;
  float earthDetail(vec2 uv, out vec2 warp) {
    vec2 p = uv * vec2(2.0, 1.0);
    vec2 a = texture2D(uNoise, p * 26.0).rg - 0.5;
    vec2 b = texture2D(uNoise, p * 117.0 + 0.37).rg - 0.5;
    vec2 c = texture2D(uNoise, p * 540.0 + 0.71).rg - 0.5;
    warp = a * 0.0030 + b * 0.0009;
    return a.r * 0.5 + b.g * 0.38 + c.r * 0.24;
  }`;

let earthTextures = null;
export function loadEarthTextures(maxAniso = 1) {
  if (earthTextures) return earthTextures;
  const ready = { value: 0 };
  let pending = 3;
  const done = () => { if (--pending === 0) ready.value = 1; };
  const load = (url, srgb) => {
    const t = loadMap(url, { srgb, anisotropy: maxAniso });
    // Round the globe without an edge: the clouds' shadows drift past longitude
    // 180°, and clamped there they smeared into streaks as the page stayed open.
    t.wrapS = THREE.RepeatWrapping;
    t.userData.shared = true;
    // Missing imagery leaves uReady at 0 and the shader on its flat fallback.
    t.userData.loaded.then(done, () => console.warn(`Earth texture failed to load: ${url}`));
    return t;
  };
  earthTextures = {
    day: load('textures/earth-day.jpg', true),
    night: load('textures/earth-night.jpg', true),
    clouds: load('textures/earth-clouds.jpg', false),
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

/** The Sun's ecliptic longitude `n` days after J2000, from the equinox of that date (Astronomical Almanac). */
function sunLongitude(n) {
  const L = (280.460 + 0.9856474 * n) * DEG;
  const g = (357.528 + 0.9856003 * n) * DEG;
  return L + (1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
}

/** Direction to the Sun in Ecliptic of J2000.0, for a date the snapshot's own Sun doesn't reach. */
export function sunDirectionEcliptic(date, out = new THREE.Vector3()) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  // The equinox has moved 50 arcseconds a year since J2000.
  const lambda = sunLongitude(n) - 3.8247e-5 * DEG * n;
  return out.set(Math.cos(lambda), Math.sin(lambda), 0);
}

const _zAxis = new THREE.Vector3(0, 0, 1);

/**
 * Direction to the Sun in Earth-fixed coordinates (+Z north, +X Greenwich)
 * for a moment in time — i.e. where the subsolar point is. Low-precision
 * solar position (Astronomical Almanac), good to well under a degree, which is
 * far finer than a terminator drawn on a sphere a few hundred pixels across.
 */
export function sunDirectionEarthFixed(date = new Date(), out = new THREE.Vector3()) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const lambda = sunLongitude(n);
  const eps = (23.439 - 0.0000004 * n) * DEG;
  // Ecliptic longitude -> equatorial unit vector.
  out.set(
    Math.cos(lambda),
    Math.cos(eps) * Math.sin(lambda),
    Math.sin(eps) * Math.sin(lambda),
  );
  // Undo Earth's rotation to land in the Earth-fixed frame.
  return out.applyAxisAngle(_zAxis, -earthRotationAngle(date)).normalize();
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
        uNoise: { value: loadDetailNoise(maxAniso) },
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
        ${DETAIL_GLSL}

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

          vec2 warp;
          float tone = earthDetail(vUv, warp);
          vec3 rawDay = texture2D(uDay, vUv + warp * 0.35).rgb;
          vec3 albedo = mix(uOcean, rawDay, uReady);
          // Blue Marble oceans (in linear space) are dark and blue-dominant;
          // gating by both blue excess and low green/red luminance separates
          // open & coastal seas cleanly from clouds, ice caps and land.
          float blueLead = rawDay.b - max(rawDay.r * 1.15, rawDay.g * 0.82);
          float luma = dot(rawDay, vec3(0.299, 0.587, 0.114));
          float water = smoothstep(0.006, 0.032, blueLead) * (1.0 - smoothstep(0.07, 0.18, luma)) * uReady + (1.0 - uReady);

          albedo *= 1.0 + tone * 0.55 * (1.0 - water * 0.8);

          float dayMix = smoothstep(-0.10, 0.18, mu);
          vec3 col = albedo * (max(mu, 0.0) * 1.35 + 0.012);

          // Cloud shadows: sample the cloud map a hair toward the sun.
          float cloudCover = texture2D(uClouds, vUv + warp).r * uReady;
          float shadow = texture2D(uClouds, vUv + warp + vec2(uCloudShift, 0.0)).r * uReady;
          col *= 1.0 - 0.35 * shadow * dayMix;

          // Warm the terminator — the light there has crossed the most air.
          float dusk = exp(-pow(mu / 0.12, 2.0));
          col *= mix(vec3(1.0), lin(vec3(1.0, 0.72, 0.5)), dusk * 0.7);

          // City lights. Black Marble paints unlit land a moonlit blue; the
          // lights are the warm part, so take red over blue as the signal.
          vec3 nightTex = texture2D(uNight, vUv + warp * 0.6).rgb;
          float lights = clamp((nightTex.r - nightTex.b * 0.75) * 5.0, 0.0, 1.0) * uReady;
          // One texel here is 20 km, a smooth blob from low orbit. Grain breaks
          // it into streets; from farther out the grain averages to nothing.
          float grain = texture2D(uNoise, vUv * vec2(960.0, 480.0)).g + texture2D(uNoise, vUv * vec2(3000.0, 1500.0) + 0.21).r - 1.0;
          lights *= clamp(1.0 + grain * 5.0, 0.0, 2.6);
          float dark = 1.0 - smoothstep(-0.16, 0.04, mu);
          col += lin(vec3(1.0, 0.74, 0.42)) * lights * dark * 1.4;
          // Moonlight: without it a night launch showed a black disc.
          col += (nightTex * 0.10 + albedo * lin(vec3(0.30, 0.40, 0.62)) * 0.16) * dark * uReady;

          // Sun glint off clear open water — subtly roughened by micro-waves,
          // lifted toward grazing angles by Fresnel, and masked under clouds.
          vec2 wave = texture2D(uNoise, vUv * vec2(680.0, 340.0)).rg - 0.5;
          vec3 tEast = normalize(cross(vec3(0.0, 0.0, 1.0), n) + vec3(1e-5, 0.0, 0.0));
          vec3 tNorth = cross(n, tEast);
          vec3 nOcean = normalize(n + (tEast * wave.x + tNorth * wave.y) * 0.045);
          vec3 h = normalize(sd + v);
          float nh = max(dot(nOcean, h), 0.0);
          float nv = max(dot(nOcean, v), 0.0);
          float fresSpec = 0.35 + 0.65 * pow(max(1.0 - nv, 0.0), 3.0);
          float spec = (pow(nh, 180.0) * 2.1 + pow(nh, 26.0) * 0.22) * fresSpec;
          float clearSky = 1.0 - smoothstep(0.14, 0.62, cloudCover);
          vec3 glintCol = mix(lin(vec3(1.0, 0.94, 0.84)), lin(vec3(1.0, 0.74, 0.46)), dusk * 0.75);
          col += glintCol * spec * water * clearSky * dayMix;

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
          uNoise: globe.material.uniforms.uNoise,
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
          ${DETAIL_GLSL}
          void main() {
            vec2 warp;
            float tone = earthDetail(vUv, warp);
            float c = texture2D(uClouds, vUv + warp).r;
            // Fray the edges, where the map is neither clear sky nor solid cloud.
            c += tone * 1.1 * smoothstep(0.02, 0.3, c) * (1.0 - smoothstep(0.7, 1.0, c));
            float a = smoothstep(0.12, 0.85, c) * uReady;
            float mu = dot(normalize(vNormalW), normalize(uSunDir));
            float lit = smoothstep(-0.12, 0.3, mu);
            vec3 col = mix(lin(vec3(1.0, 0.62, 0.42)), vec3(1.0), smoothstep(0.0, 0.3, mu)) * (0.02 + max(mu, 0.0) * 0.9) * (1.0 + tone * 0.28);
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
 * Moon
 * ------------------------------------------------------------------ */

/**
 * The Moon, from NASA's CGI Moon Kit colour map (Lunar Reconnaissance Orbiter
 * camera mosaic; public domain). Object space is Moon-fixed: +X the middle of
 * the near side (longitude 0), +Z north. `userData.place` turns it.
 */
export function createMoon(radius = 1, { maxAniso = 1 } = {}) {
  const ready = { value: 0 };
  const map = loadMap('textures/moon.jpg', { anisotropy: maxAniso });
  map.userData.loaded.then(() => { ready.value = 1; }, () => console.warn('Moon texture failed to load'));
  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 96, 64).rotateX(Math.PI / 2),
    new THREE.ShaderMaterial({
      uniforms: { uSunDir: { value: new THREE.Vector3(1, 0, 0) }, uMap: { value: map }, uReady: ready },
      vertexShader: /* glsl */ `
        varying vec2 vUv; varying vec3 vNormalW; varying vec3 vTangentW; varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vNormalW = normalize(mat3(modelMatrix) * normal);
          // Analytic longitude tangent (+u wraps around +Z north pole after rotateX).
          vec3 tObj = vec3(-position.y, position.x, 0.0);
          float tLen = length(tObj);
          tObj = tLen > 1e-4 ? tObj / tLen : vec3(1.0, 0.0, 0.0);
          vTangentW = normalize(mat3(modelMatrix) * tObj);
          vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir; uniform sampler2D uMap; uniform float uReady;
        varying vec2 vUv; varying vec3 vNormalW; varying vec3 vTangentW; varying vec3 vWorldPos;
        float moonLuma(vec2 uv) {
          vec3 c = texture2D(uMap, uv).rgb;
          return dot(c, vec3(0.299, 0.587, 0.114));
        }
        void main() {
          vec3 n = normalize(vNormalW);
          vec3 sd = normalize(uSunDir);
          vec3 vd = normalize(cameraPosition - vWorldPos);

          // Crater micro-relief normal perturbation from moon.jpg luminance gradients.
          // Emphasised near the terminator where grazing sunlight throws crater rims into relief.
          vec3 t = normalize(vTangentW - n * dot(vTangentW, n));
          vec3 b = normalize(cross(n, t));
          vec2 texel = 1.0 / max(vec2(textureSize(uMap, 0)), vec2(256.0));
          float gx1 = moonLuma(vUv + vec2(texel.x, 0.0)) - moonLuma(vUv - vec2(texel.x, 0.0));
          float gy1 = moonLuma(vUv + vec2(0.0, texel.y)) - moonLuma(vUv - vec2(0.0, texel.y));
          float gx2 = moonLuma(vUv + vec2(texel.x * 2.5, 0.0)) - moonLuma(vUv - vec2(texel.x * 2.5, 0.0));
          float gy2 = moonLuma(vUv + vec2(0.0, texel.y * 2.5)) - moonLuma(vUv - vec2(0.0, texel.y * 2.5));
          float macroCos = dot(n, sd);
          float termBoost = mix(1.2, 3.2, 1.0 - smoothstep(0.0, 0.45, max(macroCos, 0.0)));
          vec3 np = normalize(n - (t * (gx1 * 0.65 + gx2 * 0.35) + b * (gy1 * 0.65 + gy2 * 0.35)) * termBoost * uReady);

          float mu0 = max(dot(np, sd), 0.0) * smoothstep(-0.04, 0.03, macroCos);
          float mu = max(dot(np, vd), 0.0);
          // Lommel–Seeliger: dust scatters light back the way it came, so a full
          // Moon is evenly bright to its edge instead of shaded like a ball.
          float lit = 2.0 * mu0 / max(mu0 + mu, 1e-3);
          vec3 albedo = mix(vec3(0.2), texture2D(uMap, vUv).rgb, uReady);
          gl_FragColor = vec4(albedo * (lit * 0.62 + 0.004), 1.0);
        }`,
    }),
  );
  const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  /**
   * Put it at `pos` (Earth at the origin, ecliptic frame), lit from `sunDir`.
   * The near side faces Earth and its axis is taken as ecliptic north, which is
   * right to 1.5°; the few degrees it rocks each month are left out.
   */
  moon.userData.place = (pos, sunDir) => {
    moon.position.copy(pos);
    x.copy(pos).negate().normalize();
    z.set(0, 0, 1).addScaledVector(x, -x.z).normalize();
    y.crossVectors(z, x);
    moon.quaternion.setFromRotationMatrix(basis.makeBasis(x, y, z));
    moon.material.uniforms.uSunDir.value.copy(sunDir);
  };
  return moon;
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
 *
 * `origin`: draw the models with the world shifted so that this point is zero.
 * Shadows are worked out in world space at the GPU's 32-bit precision, which
 * near L2, 1,500 units out, is a thousandth of a telescope: enough to break
 * them up. `shadows` redraws the shadow map in the same pass.
 */
export function renderOverlay(renderer, scene, camera, { origin = null, shadows = false } = {}) {
  const mask = camera.layers.mask;
  const background = scene.background;
  const autoClear = renderer.autoClear;
  // A texture background is drawn even with autoClear off; don't repaint the sky.
  scene.background = null;
  renderer.autoClear = false;
  renderer.setRenderTarget(null);
  renderer.clearDepth();
  camera.layers.set(MODEL_LAYER);
  const from = origin && camera.position.clone();
  if (origin) {
    scene.position.copy(origin).negate();
    camera.position.sub(origin);
  }
  if (shadows) renderer.shadowMap.needsUpdate = true;
  renderer.render(scene, camera);
  if (origin) {
    scene.position.set(0, 0, 0);
    camera.position.copy(from);
  }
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
  color = 0xffffff, colors = null, width = 3, opacity = 1, dashed = false, additive = false, soft = false,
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
  // A wide soft glow: each segment is a capsule fading from its spine, and
  // where capsules overlap the brighter one wins (MAX). Adding them doubled the
  // light at every joint; leaving the round caps off instead opened wedges on
  // the outside of each bend and speckled the inside.
  if (soft) {
    params.blending = THREE.CustomBlending;
    params.blendEquation = THREE.MaxEquation;
    params.blendSrc = params.blendDst = THREE.OneFactor;
    params.transparent = true;
    params.depthWrite = false;
  }
  const mat = new LineMaterial(params);
  mat.resolution.set(window.innerWidth, window.innerHeight);
  mat.userData.baseWidth = width; // fitLineWidths scales from this
  if (additive || soft) {
    const edits = soft
      ? [['vec4 diffuseColor = vec4( diffuse, alpha );', `
          float along = max( abs( vUv.y ) - 1.0, 0.0 );
          float fromSpine = 1.0 - min( vUv.x * vUv.x + along * along, 1.0 );
          alpha *= fromSpine * fromSpine;
          vec4 diffuseColor = vec4( diffuse, alpha );`],
        // MAX ignores blend factors, so the fade has to be in the colour.
        ['gl_FragColor = vec4( diffuseColor.rgb, alpha );', 'gl_FragColor = vec4( diffuseColor.rgb * alpha, alpha );']]
      // The thin core stays additive, without its caps, which would bead it.
      : [['vec4 diffuseColor = vec4( diffuse, alpha );', `
          if ( abs( vUv.y ) > 1.0 ) discard;
          alpha *= 1.0 - smoothstep( 0.5, 1.0, abs( vUv.x ) );
          vec4 diffuseColor = vec4( diffuse, alpha );`]];
    mat.onBeforeCompile = (shader) => {
      for (const [from, to] of edits) {
        if (!shader.fragmentShader.includes(from)) console.warn('Trail shader patch did not apply');
        shader.fragmentShader = shader.fragmentShader.replace(from, to);
      }
    };
    mat.customProgramCacheKey = () => (soft ? 'trail-soft' : 'trail');
  }

  const line = new Line2(geo, mat);
  if (dashed) line.computeLineDistances();
  line.userData.material = mat;
  return line;
}

/**
 * Which of `n` path points a soft glow is drawn from: all of the last `dense`,
 * then every `step`th. Each capsule is as wide as the glow whatever its length,
 * so a glow through every point paints the same pixels dozens of times over.
 * The craft end keeps every point: that is where a close-up would show the glow
 * cutting a corner the trail does not. Same count for the same `n`, so
 * updateThickLine can write in place.
 */
export function glowIndices(n, { dense = 60, step = 5 } = {}) {
  const idx = [];
  for (let i = n - 1; i > 0; i -= n - i <= dense ? 1 : step) idx.push(i);
  idx.push(0);
  return idx.reverse();
}

/**
 * Match line materials to a canvas `w`×`h` CSS pixels: the resolution
 * LineMaterial needs to turn widths into pixels, and the widths themselves,
 * which were picked for a laptop-sized view. At those widths the trails on a
 * phone's short banner merged into one glare.
 */
export function fitLineWidths(materials, w, h) {
  const k = THREE.MathUtils.clamp(h / 820, 0.45, 1.2);
  for (const m of materials) {
    m.resolution.set(w, h);
    if (m.userData.baseWidth) m.linewidth = m.userData.baseWidth * k;
  }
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

/**
 * Move only the craft-connected end ('start' or 'end') of an existing Line2 in
 * place. Keeps a throttled L2 trail attached to its moving spacecraft on every
 * frame of a time-lapse without resampling or rebuilding the full buffer.
 */
export function pinThickLineEnd(line, which, p) {
  const geo = line?.geometry;
  const start = geo?.attributes?.instanceStart;
  if (!start?.count) return;
  const a = start.data.array;
  if (which === 'start') {
    // Segment 0 is the zero-length cap [pos, pos] from front.unshift(pos);
    // update both it and segment 1's start so the line never folds backward.
    a[0] = p.x; a[1] = p.y; a[2] = p.z;
    a[3] = p.x; a[4] = p.y; a[5] = p.z;
    if (start.count > 1) { a[6] = p.x; a[7] = p.y; a[8] = p.z; }
  } else {
    const o = (start.count - 1) * 6 + 3;
    a[o] = p.x; a[o + 1] = p.y; a[o + 2] = p.z;
  }
  start.data.needsUpdate = true;
}

const TEXTURE_SLOTS = [
  'map', 'alphaMap', 'roughnessMap', 'metalnessMap', 'normalMap', 'bumpMap',
  'emissiveMap', 'aoMap', 'displacementMap', 'lightMap', 'specularMap',
];

/**
 * Free the GPU side of everything under `root`: geometries, materials and
 * non-shared textures they hold — `map` alone missed roughness and alpha maps.
 * Leaves `envMap` (owned by the scene) and `userData.shared` singleton maps
 * alone, so disposing an old mission never evicts textures still used by the
 * next mission or the other WebGL context.
 */
export function disposeObject(root) {
  root.traverse((o) => {
    o.geometry?.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const k of TEXTURE_SLOTS) if (m[k] && !m[k].userData?.shared) m[k].dispose?.();
      for (const u of Object.values(m.uniforms ?? {})) {
        if (u?.value?.isTexture && !u.value.userData?.shared) u.value.dispose();
      }
      m.dispose();
    }
  });
}

/**
 * Compile an object's shaders without holding the page, for lights in `scene`.
 *
 * In place of three's own compileAsync, which throws, and never settles, if one
 * of the materials is disposed while it waits: opening a rocket tab during the
 * warm-up did exactly that.
 */
export async function compileShaders(renderer, object, camera, scene = null) {
  const waiting = [...renderer.compile(object, camera, scene)];
  const busy = (m) => renderer.properties.get(m).currentProgram?.isReady() === false;
  while (waiting.some(busy)) await new Promise((done) => { setTimeout(done, 10); });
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
      uSize: { value: size },
      uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) }, // kept current by the scene's resize()
      uOpacity: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha; varying float vA; uniform float uSize; uniform float uPixelRatio;
      void main() {
        vA = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = uSize * uPixelRatio * (0.45 + 0.55 * aAlpha);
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
    if (n < 2) return;
    for (let k = 0; k < count; k++) {
      const f = ((t / period) + k / count) % 1;
      const d = f * total;
      // Binary search cumulative arc lengths for the segment spanning `d`.
      let lo = 1;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < d) lo = mid + 1;
        else hi = mid;
      }
      const i = lo;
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
 *
 * With `center` and `radius` the subject's size is taken as given: a model
 * still being built has none of its own yet.
 */
export function frameObjects(camera, controls, objects, { padding = 1.25, xBias = 0, aspectW, aspectH, center = null, radius = null } = {}) {
  const known = center && radius;
  const box = new THREE.Box3();
  for (const o of known ? [] : objects) {
    if (!o) continue;
    const b = new THREE.Box3().setFromObject(o);
    if (b.isEmpty()) continue;
    box.union(b);
  }
  if (box.isEmpty() && !known) return null;

  const sphere = known ? new THREE.Sphere(center.clone(), radius) : box.getBoundingSphere(new THREE.Sphere());
  if (center && !known) {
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
 * Camera motion
 * ------------------------------------------------------------------ */

/**
 * Wheel zoom that glides. OrbitControls moves the camera the whole step inside
 * the wheel event and its damping covers rotation only, so a mouse wheel jumped
 * a fifth of the way per notch. Each notch now moves a goal, and `update` eases
 * towards it. Two-finger pinch on a touch screen still goes to OrbitControls.
 *
 * Listens in the capture phase and stops the event there, so OrbitControls
 * never sees it; `onZoom` is told instead.
 */
export function attachSmoothZoom(canvas, controls, camera, onZoom = null) {
  let goal = null;
  const offset = new THREE.Vector3();
  canvas.addEventListener('wheel', (e) => {
    if (!controls.enabled || !controls.enableZoom) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    let dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
    if (e.ctrlKey) dy *= 10; // a trackpad pinch arrives as a tiny ctrl+wheel
    const from = goal ?? camera.position.distanceTo(controls.target);
    goal = THREE.MathUtils.clamp(
      from * 0.95 ** (-controls.zoomSpeed * dy * 0.01), controls.minDistance, controls.maxDistance);
    onZoom?.();
  }, { capture: true, passive: false });
  const cancel = () => { goal = null; };
  canvas.addEventListener('pointerdown', cancel);
  return {
    cancel,
    /** Call once a frame, before controls.update(). */
    update(dt) {
      if (goal === null) return;
      offset.copy(camera.position).sub(controls.target);
      const d = offset.length();
      if (d < 1e-9) { goal = null; return; }
      const left = Math.log(goal / d);
      // Same feel at any frame rate, and even across the zoom range (log space).
      const next = Math.abs(left) < 1e-3 ? goal : d * Math.exp(left * (1 - Math.exp(-dt * 11)));
      if (next === goal) goal = null;
      camera.position.copy(controls.target).add(offset.multiplyScalar(next / d));
    },
  };
}

/**
 * The smoothest way to look from one place to another (van Wijk & Nuij, 2003):
 * back off until both are in view, cross, and close in, at a steady apparent
 * speed. A straight line at constant closeness crossed 1.5 million km a hundred
 * km from the target, all blur. `travel` is the distance between the two places,
 * `d0` and `d1` the viewing distances. Returns the path's length — how much
 * there is to see on the way, for timing it — and `at(t)`: how much of the
 * travel is done, and how far back to stand.
 */
export function zoomPath(travel, d0, d1) {
  const RHO = 1.25; // how readily it backs off
  const zoomOnly = Math.log(d1 / d0);
  if (travel < 1e-3 * Math.min(d0, d1)) {
    return { length: Math.abs(zoomOnly) / RHO, at: (t) => ({ along: t, distance: d0 * Math.exp(zoomOnly * t) }) };
  }
  const r2 = RHO * RHO;
  const b = (d, sign) => (d1 * d1 - d0 * d0 + sign * r2 * r2 * travel * travel) / (2 * d * r2 * travel);
  const r0 = -Math.asinh(b(d0, 1));
  const r1 = -Math.asinh(b(d1, -1));
  const length = (r1 - r0) / RHO;
  return {
    length,
    at: (t) => {
      const s = RHO * length * t + r0;
      return {
        along: THREE.MathUtils.clamp(
          (d0 * (Math.cosh(r0) * Math.tanh(s) - Math.sinh(r0))) / (r2 * travel), 0, 1),
        distance: d0 * Math.cosh(r0) / Math.cosh(s),
      };
    },
  };
}

/**
 * Trades resolution for frame rate on machines that can't hold both, tracking
 * each scene key (`'space'`, `'rocket'`, …) independently. Judges by the median
 * of a second's frames, so a hitch doesn't count, and asks twice before acting.
 * If even the lowest setting gains nothing, the display or a battery saver is
 * the limit, not the pixels: it goes back up and leaves things alone. When
 * frame times stay comfortably under budget after a step down, it smoothly
 * steps back up toward full DPR.
 */
export function createResolutionGovernor(max, apply) {
  const MIN = Math.min(1, max);
  const channels = new Map();
  const get = (key) => {
    let s = channels.get(key);
    if (!s) {
      s = {
        ratio: max, frames: [], slow: 0, fast: 0,
        before: null, trial: null, settled: false,
        upCooldown: 0, upBackoff: 4,
      };
      channels.set(key, s);
    }
    return s;
  };

  const tick = (ms, key = 'default') => {
    const s = get(key);
    if (s.settled) return;
    if (ms > 250) { s.frames = []; return; } // tab was in the background or scene switched
    s.frames.push(ms);
    if (s.frames.length < 60) return;
    const median = s.frames.sort((a, b) => a - b)[30];
    s.frames = [];

    // Evaluate an upstep trial: restore the last sustainable DPR immediately if it
    // misses budget, and back off exponentially before attempting another trial.
    if (s.trial) {
      if (median > 21) {
        s.ratio = s.trial.prevRatio;
        s.trial = null;
        s.slow = 0;
        s.fast = 0;
        s.upBackoff = Math.min(128, s.upBackoff * 2);
        s.upCooldown = s.upBackoff;
        apply(s.ratio, key);
        return;
      }
      s.trial = null;
      s.upBackoff = 4;
    }

    if (s.before) {
      if (median > s.before.ms * 0.9) {
        // Frames come in whole refreshes, so one step can save work and still
        // miss the next one. Judge from the lowest setting before giving up.
        if (s.ratio > MIN) {
          s.ratio = MIN;
        } else {
          s.ratio = s.before.ratio;
          s.settled = true;
          s.before = null;
        }
        apply(s.ratio, key);
        return;
      }
      s.before = null;
    }

    if (median > 21) {
      s.slow += 1;
      s.fast = 0;
      if (s.slow >= 2 && s.ratio > MIN) {
        s.slow = 0;
        s.before = { ratio: s.ratio, ms: median };
        s.ratio = Math.max(MIN, Math.round(s.ratio * 0.8 * 100) / 100);
        s.upCooldown = s.upBackoff; // hold before trialing a step back up
        apply(s.ratio, key);
      }
      return;
    }

    s.slow = 0;
    if (s.ratio < max) {
      if (s.upCooldown > 0) {
        s.upCooldown -= 1;
      } else if (median < 17.5) {
        s.fast += 1;
        if (s.fast >= 4) {
          s.fast = 0;
          const prevRatio = s.ratio;
          const next = Math.min(max, Math.round((s.ratio / 0.8) * 100) / 100);
          s.ratio = max - next < 0.05 ? max : next;
          s.trial = { prevRatio };
          apply(s.ratio, key);
        }
      } else {
        s.fast = 0;
      }
    }
  };
  tick.reset = (key) => {
    if (key) {
      const s = channels.get(key);
      if (s) s.frames = [];
    } else {
      for (const s of channels.values()) s.frames = [];
    }
  };
  return tick;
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
