import * as THREE from 'three';
import { loadDetailNoise, loadEarthTextures, DETAIL_GLSL } from '../common.js';

/**
 * Sky, air and ground for a climb from the pad to orbit, in one full-screen pass.
 *
 * The other scenes draw Earth as a sphere of triangles, which is right from a few
 * thousand kilometres. From 200 km its facets show along the horizon, and from
 * the pad there is no sky at all. So here each pixel follows its own ray: out to
 * a perfectly round ground, gathering sunlight scattered by the air on the way.
 * Blue sky, a dark one at 40 km, the thin bright limb from orbit and the red of a
 * low Sun all come out of the same sum, with nothing to fade between.
 *
 * Kilometres inside the shader. Everything near the ground is measured from the
 * camera's height, not from Earth's centre, which 32 bits could only give to half
 * a metre.
 *
 * What is real: NASA's Earth imagery, at its true place under the flight; the
 * Sun's direction; how the air scatters. What is not: detail finer than the
 * imagery's pixels is noise, and within a few kilometres of a pad the shoreline
 * and land cover are schematic (`site`).
 */
const R = 6371;
const TOP = 100; // km, where the air is taken to end
const BETA_R = [5.802e-3, 13.558e-3, 33.1e-3];
const BETA_M = 2.6e-3;
const BETA_O = [0.65e-3, 1.881e-3, 0.085e-3];
const H_R = 8, H_M = 1.2;

/** Fraction of sunlight, by colour, that reaches height `h` km with the Sun at cosine `mu` from straight up. */
export function sunlightAt(h, mu, out = [0, 0, 0]) {
  const r = R + Math.max(0, h);
  // Below the horizon the light is gone, over about the Sun's own width.
  const horizon = -Math.sqrt(Math.max(0, 1 - (R / r) ** 2));
  const clear = THREE.MathUtils.smoothstep(mu, horizon - 0.012, horizon + 0.006);
  if (!clear) { out[0] = out[1] = out[2] = 0; return out; }
  const m = Math.max(mu, horizon + 0.0005);
  const b = r * m;
  const far = -b + Math.sqrt(Math.max(0, b * b - r * r + (R + TOP) ** 2));
  let dr = 0, dm = 0, dz = 0;
  const N = 40;
  for (let i = 0; i < N; i++) {
    const t = far * ((i + 0.5) / N) ** 2, dt = far * 2 * ((i + 0.5) / N) / N;
    const alt = Math.max(0, Math.sqrt(r * r + 2 * b * t + t * t) - R);
    dr += Math.exp(-alt / H_R) * dt;
    dm += Math.exp(-alt / H_M) * dt;
    dz += Math.max(0, 1 - Math.abs(alt - 25) / 15) * dt;
  }
  for (let k = 0; k < 3; k++) out[k] = clear * Math.exp(-(BETA_R[k] * dr + BETA_M * 1.11 * dm + BETA_O[k] * dz));
  return out;
}

const LUT_W = 160, LUT_H = 40, MU0 = -0.24;
let lut = null;
function sunlightTexture() {
  if (lut) return lut;
  const data = new Uint16Array(LUT_W * LUT_H * 4);
  const c = [0, 0, 0];
  for (let y = 0; y < LUT_H; y++) {
    const h = (y / (LUT_H - 1)) ** 2 * TOP;
    for (let x = 0; x < LUT_W; x++) {
      const u = x / (LUT_W - 1);
      sunlightAt(h, MU0 + u * u * (1 - MU0), c); // finer near the horizon, where it changes
      for (let k = 0; k < 3; k++) data[(y * LUT_W + x) * 4 + k] = THREE.DataUtils.toHalfFloat(c[k]);
      data[(y * LUT_W + x) * 4 + 3] = 15360; // 1.0
    }
  }
  lut = new THREE.DataTexture(data, LUT_W, LUT_H, THREE.RGBAFormat, THREE.HalfFloatType);
  lut.minFilter = lut.magFilter = THREE.LinearFilter;
  lut.needsUpdate = true;
  return lut;
}

const vec = (a) => `vec3(${a.map((x) => x.toFixed(7)).join(', ')})`;

const FRAGMENT = /* glsl */ `
precision highp float;
uniform mat4 uInvProj; uniform mat3 uCamRot;
uniform float uH; uniform vec3 uUp; uniform vec3 uSun; uniform float uSunPower;
uniform mat3 uToEarth;
uniform sampler2D uDay; uniform sampler2D uNight; uniform sampler2D uClouds; uniform sampler2D uTrans;
uniform float uReady; uniform float uStars; uniform float uClock; uniform float uDisc;
uniform vec3 uCamSite; uniform float uSite; uniform vec2 uSea; uniform float uShore; uniform vec3 uLand; uniform vec3 uLand2;
uniform vec3 uGlowPos; uniform vec3 uGlow;
varying vec2 vNdc;
${DETAIL_GLSL}

const float R = ${R.toFixed(1)};
const float TOP = ${TOP.toFixed(1)};
const float PI = 3.14159265;
const vec3 BR = ${vec(BETA_R)};
const vec3 BO = ${vec(BETA_O)};
const float BM = ${BETA_M.toFixed(6)};
const float CLOUD_H = 3.4;

vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }
float sat(float x) { return clamp(x, 0.0, 1.0); }

vec3 sunlight(float alt, float mu) {
  float u = sqrt(sat((mu - (${MU0.toFixed(3)})) / ${(1 - MU0).toFixed(3)}));
  float v = sqrt(sat(alt / TOP));
  vec2 size = vec2(${LUT_W}.0, ${LUT_H}.0);
  return texture2D(uTrans, (vec2(u, v) * (size - 1.0) + 0.5) / size).rgb;
}

// Height above ground after t km along the ray, without subtracting two big numbers.
float altitude(float t, float b) {
  float c = uH * (2.0 * R + uH) + 2.0 * t * b + t * t;
  return c / (sqrt(R * R + c) + R);
}

// Distance to the sphere of height h: the near side from outside, the far side from inside. -1 if missed.
float hitShell(float b, float h) {
  float c = (uH - h) * (2.0 * R + uH + h);
  float d = b * b - c;
  if (d < 0.0) return -1.0;
  d = sqrt(d);
  if (c > 0.0) return b < 0.0 ? c / (-b + d) : -1.0;
  return -b + d;
}

vec3 scatter(vec3 dir, float b, float t0, float t1, out vec3 through) {
  const int N = 18;
  float nu = dot(dir, uSun);
  float up = dot(uSun, uUp) * (R + uH);
  float phaseR = 0.0596831 * (1.0 + nu * nu);
  const float g = 0.78;
  float phaseM = 0.0795775 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * nu, 1.5);
  // Near the ground most of the air is close by; from orbit it is all far off.
  float power = mix(2.6, 1.0, smoothstep(5.0, 90.0, uH));
  vec3 sumR = vec3(0.0), sumM = vec3(0.0), many = vec3(0.0);
  float odR = 0.0, odM = 0.0, odO = 0.0;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float last = t0;
  for (int i = 0; i < N; i++) {
    float e = pow((float(i) + 1.0) / float(N), power);
    float next = mix(t0, t1, e);
    float dt = next - last;
    float t = last + dt * mix(0.35, 0.65, jitter);
    last = next;
    float alt = max(altitude(t, b), 0.0);
    float dR = exp(-alt / ${H_R.toFixed(1)}) * dt, dM = exp(-alt / ${H_M.toFixed(1)}) * dt;
    float dO = max(0.0, 1.0 - abs(alt - 25.0) / 15.0) * dt;
    vec3 att = exp(-(BR * (odR + dR * 0.5) + BM * 1.11 * (odM + dM * 0.5) + BO * (odO + dO * 0.5)));
    odR += dR; odM += dM; odO += dO;
    float mu = (up + t * nu) / (R + alt);
    vec3 s = sunlight(alt, mu);
    sumR += att * s * dR;
    sumM += att * s * dM;
    // Light that has bounced more than once: even in all directions, and it
    // reaches a little way past the edge of the day.
    many += att * sunlight(alt, mu + 0.09) * (BR * dR + BM * dM);
  }
  through = exp(-(BR * odR + BM * 1.11 * odM + BO * odO));
  return (sumR * BR * phaseR + sumM * BM * phaseM) * uSunPower * 1.35 + many * uSunPower * 0.05;
}

float n1(vec2 p) { return texture2D(uNoise, p).r - 0.5; }
vec2 n2(vec2 p) { return texture2D(uNoise, p).rg - 0.5; }

// Longitude wraps at 180°, where the GPU would pick a mipmap for the whole width.
vec2 wrapGrad(vec2 d) { return vec2(d.x - floor(d.x + 0.5), d.y); }

// Cloud cover at a point: NASA's composite, frayed by noise; near a site, scattered puffs.
float cloudAt(vec2 uv, vec2 gx, vec2 gy, vec2 p, float near, out float tone) {
  vec2 warp;
  tone = earthDetail(uv, warp);
  float c = textureGrad(uClouds, uv + warp, gx, gy).r * uReady;
  c += tone * 1.1 * smoothstep(0.02, 0.3, c) * (1.0 - smoothstep(0.7, 1.0, c));
  float wide = smoothstep(0.12, 0.85, c);
  if (near < 0.01) return wide;
  float n = n1(p * 0.021) * 0.9 + n1(p * 0.083 + 0.3) * 0.55 + n1(p * 0.31 + 0.7) * 0.26 + n1(p * 1.4) * 0.11;
  tone = mix(tone, n * 0.5, near);
  return mix(wide, smoothstep(0.17, 0.5, n), near);
}

void main() {
  vec3 view = (uInvProj * vec4(vNdc, 1.0, 1.0)).xyz;
  vec3 dir = normalize(uCamRot * view);
  float cosUp = dot(dir, uUp);
  float b = cosUp * (R + uH);

  float tGround = hitShell(b, 0.0);
  bool ground = tGround > 0.0 && b < 0.0;
  float t0 = 0.0, t1 = tGround;
  if (!ground) t1 = hitShell(b, TOP);
  if (uH > TOP) { t0 = hitShell(b, TOP); if (!ground) t1 = t0 < 0.0 ? -1.0 : -2.0 * b - t0; }
  bool airless = t0 < 0.0 || t1 < 0.0;

  float sunUp = dot(uSun, uUp);
  vec3 col = vec3(0.0);
  float open = 1.0; // how much of what is behind shows: the stars

  // Where it meets the ground, or the cloud deck.
  vec3 centre = uUp * (R + uH);
  float tCloud = hitShell(b, CLOUD_H);
  bool under = uH < CLOUD_H;

  // Screen-space derivatives must be evaluated outside non-uniform branches.
  vec3 nCloud = normalize(centre + dir * max(tCloud, 0.0));
  vec3 eCloud = uToEarth * nCloud;
  vec2 uvCloud = vec2(atan(eCloud.y, eCloud.x) / (2.0 * PI) + 0.5, asin(clamp(eCloud.z, -1.0, 1.0)) / PI + 0.5);
  vec2 gxCloud = wrapGrad(dFdx(uvCloud)), gyCloud = wrapGrad(dFdy(uvCloud));

  vec3 nGround = normalize(centre + dir * max(tGround, 0.0));
  vec3 eGround = uToEarth * nGround;
  vec2 uvGround = vec2(atan(eGround.y, eGround.x) / (2.0 * PI) + 0.5, asin(clamp(eGround.z, -1.0, 1.0)) / PI + 0.5);
  vec2 gxGround = wrapGrad(dFdx(uvGround)), gyGround = wrapGrad(dFdy(uvGround));

  float cloud = 0.0;
  vec3 cloudCol = vec3(0.0);
  if (tCloud > 0.0 && (under ? !ground : true)) {
    vec3 n = nCloud;
    vec2 uv = uvCloud, gx = gxCloud, gy = gyCloud;
    vec2 p = (uCamSite + dir * tCloud).xz;
    float near = uSite * smoothstep(120.0, 35.0, length(p));
    float tone, toneSun;
    cloud = cloudAt(uv, gx, gy, p, near, tone);
    float mu = dot(n, uSun);
    vec3 s = sunlight(CLOUD_H, mu);
    // Shaded where there is more cloud toward the Sun.
    float toward = cloudAt(uv, gx, gy, p + uSun.xz * 0.8, near, toneSun);
    float shade = 1.0 - 0.45 * sat(toward - cloud * 0.35) * near;
    float lit = max(mu, 0.0) * 0.8 + 0.2 * smoothstep(-0.1, 0.15, mu);
    cloudCol = s * uSunPower / PI * 0.86 * lit * shade * (1.0 + tone * 0.3)
      + sunlight(CLOUD_H, mu + 0.12) * vec3(0.30, 0.42, 0.62) * uSunPower * 0.055;
    // From below, the undersides are grey and the far deck dissolves in the haze.
    if (under) { cloudCol *= mix(0.55, 0.9, 1.0 - cloud); cloud *= smoothstep(130.0, 25.0, tCloud) * 0.9; }
    // Going through it.
    cloud *= smoothstep(0.0, 0.5, tCloud);
  }

  if (ground) {
    vec3 n = nGround;
    vec2 uv = uvGround, gx = gxGround, gy = gyGround;
    vec2 warp;
    float tone = earthDetail(uv, warp);
    vec3 albedo = mix(vec3(0.01, 0.03, 0.08), textureGrad(uDay, uv + warp * 0.35, gx, gy).rgb, uReady);
    float water = smoothstep(0.015, 0.06, albedo.b - albedo.r) * (1.0 - smoothstep(0.12, 0.3, albedo.g));
    albedo *= 1.0 + tone * 0.55 * (1.0 - water * 0.8);
    albedo = mix(albedo, vec3(0.010, 0.034, 0.066) * (1.0 + tone * 0.35), water * 0.75);

    // The neighbourhood of a pad or landing site.
    vec2 p = (uCamSite + dir * tGround).xz;
    float d = length(p);
    // From high up the imagery knows better than the sketch does.
    float near = uSite * smoothstep(26.0, 7.0, d) * smoothstep(34.0, 9.0, uH);
    vec2 ripple = vec2(0.0);
    if (near > 0.001 || uH < 12.0) {
      vec2 a = n2(p * 0.17), f = n2(p * 0.9 + 0.31), h = n2(p * 6.1 + 0.77), i = n2(p * 41.0 + 0.13), j = n2(p * 230.0);
      float sea = dot(p, uSea) - uShore + a.x * 0.9 + f.x * 0.16 + h.x * 0.02;
      float w = smoothstep(-0.004, 0.012, sea);
      // Lagoons and creeks behind the shore.
      w = max(w, smoothstep(0.24, 0.27, a.y + f.y * 0.35 + h.y * 0.05) * smoothstep(1.4, 2.6, d));
      float patchy = f.y * 0.9 + a.y * 0.8 + h.y * 0.6 + i.y * 0.55 + j.y * 0.5;
      vec3 soil = mix(uLand, uLand2, sat(0.5 + patchy * 1.6)) * (1.0 + (i.x + j.x) * 0.55 + h.x * 0.5);
      float beach = smoothstep(-0.075, -0.02, sea) * (1.0 - w);
      soil = mix(soil, vec3(0.40, 0.34, 0.24), beach * 0.85);
      vec3 shallow = mix(vec3(0.02, 0.075, 0.085), vec3(0.008, 0.030, 0.056), smoothstep(0.0, 1.2, sea));
      // Surf where the sea meets the beach.
      float surf = smoothstep(0.045, 0.0, abs(sea - 0.02 - 0.012 * sin(uClock * 0.35 + a.x * 30.0))) * smoothstep(-0.1, 0.25, h.x + f.y * 0.8 + 0.1);
      shallow = mix(shallow, vec3(0.65), surf * 0.7);
      albedo = mix(albedo, mix(soil, shallow, w), near);
      water = mix(water, w * (1.0 - surf * 0.8), near);
      // Each size of wave goes once it is finer than a pixel, or it sparkles.
      float fine = smoothstep(1.2, 0.1, tGround), some = smoothstep(4.0, 0.6, tGround);
      vec2 flow = vec2(uClock * 0.0016, uClock * 0.0011);
      // Each size twice, the second turned and rescaled: one alone shows the
      // tile it is made of, as a pattern in the Sun's glitter.
      const mat2 turn = mat2(0.79, -0.613, 0.613, 0.79);
      vec2 q = turn * p, r = turn * q;
      vec2 swell = n2(p * 2.3 + flow) + n2(q * 3.7 - flow) + n2(r * 0.61);
      ripple = (swell * 0.3 + (n2(q * 17.0 - flow * 4.0) + n2(r * 11.3 + flow * 3.0)) * 0.38 * some + n2(p * 90.0 + flow * 19.0) * 0.7 * fine) * 0.22;
    } else {
      ripple = (n2(uv * vec2(1100.0, 550.0)) * 0.5) * 0.14;
    }

    float mu = dot(n, uSun);
    vec3 s = sunlight(0.0, mu);
    float shadowTone;
    float shade = 1.0 - 0.55 * cloudAt(uv + uSun.xz * 0.00005, gx, gy, p + uSun.xz / max(uSun.y, 0.25) * CLOUD_H, uSite * smoothstep(120.0, 35.0, d), shadowTone) * smoothstep(-0.05, 0.1, mu);
    vec3 sky = sunlight(0.0, mu + 0.12) * vec3(0.24, 0.40, 0.72) * uSunPower * 0.045;
    vec3 lit = s * uSunPower / PI * max(mu, 0.0) * shade;
    col = albedo * (lit + sky * PI * 0.5);
    // Engine light on the ground.
    if (dot(uGlow, uGlow) > 0.0) {
      vec3 toGlow = uGlowPos - (uCamSite + dir * tGround);
      float q = dot(toGlow, toGlow) + 0.0004;
      col += (albedo + 0.02) * uGlow * max(toGlow.y, 0.02) / (q * sqrt(q)) * 1.0e-3;
    }

    // Water: the sky by reflection, and the Sun broken up on the waves.
    vec3 wn = normalize(n + vec3(ripple.x, 0.0, ripple.y));
    float facing = max(dot(-dir, wn), 0.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
    vec3 halfway = normalize(uSun - dir);
    float glint = pow(max(dot(wn, halfway), 0.0), mix(300.0, 60.0, smoothstep(0.5, 40.0, tGround))) * mix(1.0, 0.35, smoothstep(0.5, 12.0, tGround));
    col += water * (sky * 2.6 * min(fresnel, 0.5) + s * uSunPower * shade * glint * (0.35 + fresnel * 3.0));

    // Night: city lights, and enough moonlight to see the ground by.
    float dark = 1.0 - smoothstep(-0.16, 0.04, mu);
    if (dark > 0.0) {
      vec3 nightTex = textureGrad(uNight, uv + warp * 0.6, gx, gy).rgb;
      float lights = clamp((nightTex.r - nightTex.b * 0.75) * 5.0, 0.0, 1.0) * uReady;
      const mat2 askew = mat2(0.79, -0.613, 0.613, 0.79);
      vec2 g0 = askew * (uv * vec2(2.0, 1.0)), g1 = askew * g0;
      float grain = texture2D(uNoise, g0 * 480.0).g + texture2D(uNoise, g1 * 1370.0 + 0.21).r - 1.0;
      // From low orbit a texel is a whole city: break it into streets and towns,
      // finer the closer it is, or a coast glows like lava.
      float streets = texture2D(uNoise, g0 * 4300.0 + 0.43).g + texture2D(uNoise, g1 * 14900.0).r - 1.0;
      float close = smoothstep(1500.0, 200.0, tGround);
      lights = pow(lights, 1.35) * clamp(mix(1.0, 0.25, close) + grain * 5.0 + streets * 7.0 * close, 0.0, 2.6) * (1.0 - near * 0.8);
      col += (lin(vec3(1.0, 0.74, 0.42)) * lights * 0.85 + (nightTex * 0.06 + albedo * vec3(0.05, 0.08, 0.16))) * dark;
    }
    open = 0.0;
  }

  if (!airless) {
    // Clouds in the way of the ground are lit and hazed at their own distance.
    vec3 through;
    float end = ground && !under && cloud > 0.0 ? mix(t1, tCloud, cloud) : t1;
    vec3 glow = scatter(dir, b, t0, end, through);
    if (!under && tCloud > 0.0) { col = mix(col, cloudCol, cloud); open *= 1.0 - cloud; }
    if (!ground) {
      // The Sun itself.
      float c = dot(dir, uSun);
      float disc = smoothstep(0.999985, 0.9999895, c) * uDisc;
      col += through * uSunPower * disc * 40.0;
    }
    col = col * through + glow;
    if (under && cloud > 0.0) {
      vec3 toCloud;
      vec3 haze = scatter(dir, b, 0.0, tCloud, toCloud);
      col = mix(col, cloudCol * toCloud + haze, cloud);
      open *= 1.0 - cloud;
    }
    open *= dot(through, vec3(0.3333));
    // Stars drown in a bright sky.
    open *= exp(-dot(glow, vec3(0.3, 0.6, 0.1)) * 60.0);
  } else {
    float c = dot(dir, uSun);
    col += uSunPower * smoothstep(0.999985, 0.9999895, c) * 40.0 * uDisc;
  }
  gl_FragColor = vec4(col, open * uStars);
}`;

/** Land cover near a pad, by coast. Schematic: tone only, picked from photographs of each site. */
const SITES = [
  { near: [28.5, -80.6], sea: 90, shore: 0.62, land: [0.060, 0.082, 0.030], land2: [0.150, 0.135, 0.075] }, // Florida: scrub and marsh
  { near: [34.6, -120.6], sea: 250, shore: 0.95, land: [0.120, 0.098, 0.052], land2: [0.215, 0.170, 0.095] }, // Vandenberg: dry hills
  { near: [26.0, -97.2], sea: 85, shore: 0.50, land: [0.150, 0.128, 0.086], land2: [0.260, 0.215, 0.150] }, // Starbase: tidal flats
];
export function siteLook(lat, lon) {
  let best = SITES[0], d = Infinity;
  for (const s of SITES) {
    const q = Math.hypot(s.near[0] - lat, (s.near[1] - lon) * Math.cos(lat * Math.PI / 180));
    if (q < d) { d = q; best = s; }
  }
  return best;
}

export function createSkyEarth({ maxAniso = 1 } = {}) {
  const tex = loadEarthTextures(maxAniso);
  const uniforms = {
    uInvProj: { value: new THREE.Matrix4() }, uCamRot: { value: new THREE.Matrix3() },
    uH: { value: 0.1 }, uUp: { value: new THREE.Vector3(0, 1, 0) },
    uSun: { value: new THREE.Vector3(0.5, 0.7, 0.3).normalize() }, uSunPower: { value: 5.2 },
    uToEarth: { value: new THREE.Matrix3() },
    uDay: { value: tex.day }, uNight: { value: tex.night }, uClouds: { value: tex.clouds }, uReady: tex.ready,
    uTrans: { value: sunlightTexture() }, uNoise: { value: loadDetailNoise(maxAniso) },
    uStars: { value: 1 }, uClock: { value: 0 }, uDisc: { value: 1 },
    uCamSite: { value: new THREE.Vector3() }, uSite: { value: 1 },
    uSea: { value: new THREE.Vector2(1, 0) }, uShore: { value: 0.6 },
    uLand: { value: new THREE.Vector3(...SITES[0].land) }, uLand2: { value: new THREE.Vector3(...SITES[0].land2) },
    uGlowPos: { value: new THREE.Vector3() }, uGlow: { value: new THREE.Vector3() },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vNdc;
      void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
    fragmentShader: FRAGMENT,
    depthWrite: false,
    transparent: true,
    // Its own light, plus what is behind it dimmed by the air: the stars.
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.SrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    toneMapped: false,
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));

  /** Kilometres from the scene's origin to Earth's centre, straight down. Set by `place`. */
  let depth = R;
  const cam = new THREE.Vector3();
  const site = new THREE.Vector3();
  const glow = new THREE.Vector3();
  const make = () => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = -50;
    mesh.onBeforeRender = (_r, _s, camera) => {
      uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
      uniforms.uCamRot.value.setFromMatrix4(camera.matrixWorld);
      cam.setFromMatrixPosition(camera.matrixWorld).multiplyScalar(0.001);
      const x = cam.x, y = depth + cam.y, z = cam.z;
      const r = Math.sqrt(x * x + y * y + z * z);
      uniforms.uH.value = Math.max(0.0015, r - R);
      uniforms.uUp.value.set(x / r, y / r, z / r);
      uniforms.uCamSite.value.copy(cam).sub(site);
      uniforms.uGlowPos.value.copy(glow).sub(site);
      material.uniformsNeedUpdate = true;
    };
    return mesh;
  };

  const mesh = make();
  mesh.userData = {
    uniforms,
    material,
    /** A second one on the same material, for baking reflections. */
    twin: make,
    /**
     * Put the scene's origin `h` metres up. `sitePos` is the pad's place in the
     * scene (metres), `strength` 0–1 how much of its schematic ground to show.
     */
    place({ h, toEarth, sun, sitePos, strength = 1, clock = 0 }) {
      depth = R + h / 1000;
      uniforms.uToEarth.value.copy(toEarth);
      uniforms.uSun.value.copy(sun);
      site.copy(sitePos).multiplyScalar(0.001);
      uniforms.uSite.value = strength;
      uniforms.uClock.value = clock % 3600;
    },
    /** Light from an engine at `pos` (metres), as linear RGB; black for none. */
    glow(pos, r, g, b) {
      glow.copy(pos).multiplyScalar(0.001);
      uniforms.uGlow.value.set(r, g, b);
    },
    /** `seaDir`: unit (x, z) toward open water; no `look` for the open sea. */
    ground(look, seaDir) {
      if (!look) { uniforms.uShore.value = -500; return; }
      uniforms.uShore.value = look.shore;
      uniforms.uSea.value.copy(seaDir);
      uniforms.uLand.value.set(...look.land);
      uniforms.uLand2.value.set(...look.land2);
    },
  };
  return mesh;
}
