import * as THREE from 'three';
import { loadDetailNoise } from '../common.js';

/**
 * Smoke and steam: soft lit puffs, drawn far to near.
 *
 * Nothing here is stepped from frame to frame. Every puff knows when and where it
 * is born and works out where it is now, so dragging the timeline either way, or
 * jumping into the middle of a launch, shows exactly the cloud that belongs there.
 */

/** Four puffs in one 512² picture: surface direction in rgb, density in alpha. */
let atlas = null;
export function puffAtlas() {
  if (atlas) return atlas;
  const N = 256;
  let seed = 5;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const data = new Uint8Array(N * 2 * N * 2 * 4);
  for (let v = 0; v < 4; v++) {
    const h = new Float32Array(N * N);
    // A heap of overlapping balls, big ones in the middle and small round the edge.
    const balls = [];
    for (let i = 0; i < 90; i++) {
      const k = i / 90;
      const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * (0.14 + 0.22 * k);
      balls.push([0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d, 0.16 * (1 - k) + 0.035 + rnd() * 0.03]);
    }
    for (const [bx, by, r] of balls) {
      const x0 = Math.max(0, Math.floor((bx - r) * N)), x1 = Math.min(N - 1, Math.ceil((bx + r) * N));
      const y0 = Math.max(0, Math.floor((by - r) * N)), y1 = Math.min(N - 1, Math.ceil((by + r) * N));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x / N - bx, dy = y / N - by;
          const q = r * r - dx * dx - dy * dy;
          if (q > 0) h[y * N + x] = Math.max(h[y * N + x], Math.sqrt(q) + r * 0.8);
        }
      }
    }
    // A few passes of a small blur take the hard creases out.
    for (let pass = 0; pass < 5; pass++) {
      const src = h.slice();
      for (let y = 2; y < N - 2; y++) {
        for (let x = 2; x < N - 2; x++) {
          const i = y * N + x;
          h[i] = (src[i] * 2 + src[i - 1] + src[i + 1] + src[i - N] + src[i + N] + src[i - 2] + src[i + 2] + src[i - 2 * N] + src[i + 2 * N]) / 10;
        }
      }
    }
    const ox = (v % 2) * N, oy = (v >> 1) * N;
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const i = y * N + x;
        const nx = (h[i - 1] - h[i + 1]) * N * 0.3, ny = (h[i - N] - h[i + N]) * N * 0.3;
        const l = 1 / Math.hypot(nx, ny, 1);
        const o = ((oy + y) * N * 2 + ox + x) * 4;
        data[o] = (nx * l * 0.5 + 0.5) * 255;
        data[o + 1] = (ny * l * 0.5 + 0.5) * 255;
        data[o + 2] = (l * 0.5 + 0.5) * 255;
        const edge = Math.hypot(x / N - 0.5, y / N - 0.5) * 2;
        data[o + 3] = Math.min(1, h[i] / 0.3) ** 1.7 * (1 - THREE.MathUtils.smoothstep(edge, 0.55, 0.98)) * 255;
      }
    }
  }
  atlas = new THREE.DataTexture(data, N * 2, N * 2);
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.magFilter = THREE.LinearFilter;
  atlas.generateMipmaps = true;
  atlas.userData.shared = true;
  atlas.needsUpdate = true;
  return atlas;
}

/**
 * `puffs`: [{ born, life, seed, at(age, out) → position, size(age), alpha(age), warm }].
 * Positions are metres in the space of the group this mesh is put in. `deep`:
 * how many metres up a cloud on the ground is before it gets the full light.
 */
export function createSmoke(puffs, { tint = [0.86, 0.87, 0.9], deep = 60 } = {}) {
  const n = puffs.length;
  const quad = new THREE.PlaneGeometry(1, 1);
  // Two draws, either side of the flame: it writes no depth, so only the order
  // of drawing says that a cloud between it and the camera hides it.
  const layer = (count) => {
    const place = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const look = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('aPlace', place);
    geo.setAttribute('aLook', look);
    return { place, look, geo, k: 0 };
  };
  const behind = layer(n), front = layer(puffs.reduce((sum, f) => sum + (f.pad ? 1 : 0), 0) || 1);
  const uniforms = {
    uMap: { value: puffAtlas() }, uNoise: { value: loadDetailNoise() },
    uSun: { value: new THREE.Vector3(0, 1, 0) }, // in view space
    uSunColor: { value: new THREE.Vector3(1, 1, 1) }, uSky: { value: new THREE.Vector3(0.2, 0.3, 0.45) },
    uFire: { value: new THREE.Vector3() }, uFirePos: { value: new THREE.Vector3() }, uFireSize: { value: 30 },
    uTint: { value: new THREE.Vector3(...tint) }, uGround: { value: 0 }, uDeep: { value: deep },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aPlace; attribute vec4 aLook;
      uniform vec3 uFirePos;
      varying vec2 vUv; varying vec4 vLook; varying vec2 vTurn; varying vec3 vToFire; varying float vHeight; varying float vNear; varying float vBig;
      void main() {
        vLook = aLook;
        float a = aLook.y;
        vTurn = vec2(cos(a), sin(a));
        vec2 q = position.xy;
        vUv = q + 0.5;
        vec2 turned = vec2(q.x * vTurn.x - q.y * vTurn.y, q.x * vTurn.y + q.y * vTurn.x);
        vec4 mv = modelViewMatrix * vec4(aPlace.xyz, 1.0);
        vNear = smoothstep(0.55, 1.9, -mv.z / aPlace.w);
        // Far off, puffs shaded one by one look like popcorn: the shading goes
        // flat as they shrink, and the cloud is lit as a whole.
        vBig = smoothstep(0.02, 0.4, aPlace.w * projectionMatrix[1][1] / max(-mv.z, 1.0));
        mv.xy += turned * aPlace.w;
        vToFire = uFirePos - mv.xyz;
        // Height above the pad, to fade out what would be underground.
        vHeight = aPlace.y + (inverse(mat3(modelViewMatrix)) * vec3(turned * aPlace.w, 0.0)).y;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap; uniform sampler2D uNoise; uniform vec3 uSun; uniform vec3 uSunColor; uniform vec3 uSky; uniform vec3 uTint;
      uniform vec3 uFire; uniform float uFireSize; uniform float uGround; uniform float uDeep;
      varying vec2 vUv; varying vec4 vLook; varying vec2 vTurn; varying vec3 vToFire; varying float vHeight; varying float vNear; varying float vBig;
      void main() {
        float k = floor(vLook.z * 3.999);
        vec4 m = texture2D(uMap, (clamp(vUv, 0.004, 0.996) + vec2(mod(k, 2.0), floor(k * 0.5))) * 0.5);
        // Billows inside each puff: they fray its edge and break up its shading, or
        // a cloud seen from close by is a heap of balloons.
        vec2 at = vUv * 0.55 + vec2(vLook.z * 3.1, vLook.z * 7.7);
        vec2 big = texture2D(uNoise, at).rg - 0.5, fine = texture2D(uNoise, at * 2.9 + 0.37).rg - 0.5;
        float fray = big.r * 1.1 + fine.r * 0.7;
        float a = smoothstep(0.04, mix(1.15, 0.94, vBig), m.a + fray * (1.1 - m.a * 0.55) * step(0.001, m.a))
          * (1.0 - 0.85 * smoothstep(0.2, 0.47, length(vUv - 0.5))) * vLook.x * vNear * smoothstep(uGround - 1.0, uGround + 6.0, vHeight);
        if (a < 0.004) discard;
        vec3 n = m.rgb * 2.0 - 1.0;
        n.xy = (n.xy + big * 1.5 + fine * 1.3) * mix(0.35, 1.0, vBig);
        n.xy = vec2(n.x * vTurn.x - n.y * vTurn.y, n.x * vTurn.y + n.y * vTurn.x);
        n = normalize(n);
        // Smoke lets light through: lit well past where a solid ball would go dark,
        // and bright round the edge with the Sun behind it.
        float wrap = clamp((dot(n, uSun) + 0.55) / 1.55, 0.0, 1.0);
        // Deep in the cloud, and low in it, less light gets through.
        float deep = mix(0.72, 1.0, smoothstep(uGround - 4.0, uGround + uDeep, vHeight));
        float behind = pow(clamp(-uSun.z, 0.0, 1.0), 2.0) * (0.3 + (1.0 - m.a) * 0.9);
        vec3 c = uTint * deep * (uSunColor * (wrap * 0.92 + behind) + uSky * (0.7 + 0.5 * n.y));
        // Engine light, fading with distance and stronger on the side that faces it.
        float d = length(vToFire) / uFireSize;
        float f = (0.45 + 0.55 * clamp(dot(n, normalize(vToFire)) + 0.35, 0.0, 1.0)) / (1.0 + d * d * 1.3);
        c += uFire * f * (0.4 + 0.6 * vLook.w);
        gl_FragColor = vec4(c, a);
      }`,
    transparent: true, depthWrite: false, toneMapped: false,
  });
  const mesh = new THREE.Mesh(behind.geo, material);
  mesh.renderOrder = 4;
  front.mesh = new THREE.Mesh(front.geo, material);
  front.mesh.renderOrder = 8; // the flames are 6 and 7
  behind.mesh = mesh;
  mesh.add(front.mesh);
  mesh.frustumCulled = front.mesh.frustumCulled = false;

  const order = new Uint32Array(n);
  const dist = new Float32Array(n);
  const live = new Float32Array(n * 8);
  const near = new Uint8Array(n);
  const p = new THREE.Vector3();
  const cam = new THREE.Vector3(), flame = new THREE.Vector3();
  const inverse = new THREE.Matrix4();
  mesh.userData = {
    uniforms,
    material,
    /** Everything as it is at mission time `t`, sorted for this camera. The craft is at the origin. */
    update(t, camera) {
      mesh.updateWorldMatrix(true, false);
      cam.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
      flame.set(0, 0, 0).applyMatrix4(inverse);
      const fx = cam.x - flame.x, fz = cam.z - flame.z;
      let k = 0;
      for (let i = 0; i < n; i++) {
        const f = puffs[i];
        const age = t - f.born;
        if (age <= 0 || age >= f.life) continue;
        const alpha = f.alpha(age);
        if (alpha < 0.004) continue;
        f.at(age, p);
        const o = k * 8;
        live[o] = p.x; live[o + 1] = p.y; live[o + 2] = p.z; live[o + 3] = f.size(age);
        live[o + 4] = alpha; live[o + 5] = f.seed * 6.283 + age * (f.seed - 0.5) * 0.12;
        live[o + 6] = (f.seed * 7.31) % 1; live[o + 7] = f.warm ?? 1;
        dist[k] = p.distanceToSquared(cam);
        near[k] = f.pad && (p.x - flame.x) * fx + (p.z - flame.z) * fz > 0 ? 1 : 0;
        order[k] = k;
        k += 1;
      }
      const sorted = order.subarray(0, k).sort((a, b) => dist[b] - dist[a]);
      behind.k = front.k = 0;
      for (const i of sorted) {
        const to = near[i] ? front : behind, o = i * 8, at = to.k++ * 4;
        for (let j = 0; j < 4; j++) { to.place.array[at + j] = live[o + j]; to.look.array[at + j] = live[o + 4 + j]; }
      }
      for (const l of [behind, front]) {
        l.geo.instanceCount = l.k;
        if (l === front) l.mesh.visible = l.k > 0;
        if (!l.k) continue;
        for (const a of [l.place, l.look]) {
          a.clearUpdateRanges();
          a.addUpdateRange(0, l.k * 4);
          a.needsUpdate = true;
        }
      }
    },
  };
  return mesh;
}

/** Repeatable random numbers, so a launch looks the same each time it is played. */
export function sequence(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
}

const smooth = THREE.MathUtils.smoothstep;

/**
 * The cloud that rolls out from a pad. Two jets where the flame trench opens and
 * a ring of steam round them, thrown hard at first and stopped by the air.
 * `from`/`to`: when the engines are blasting the pad; `scale`: metres, about the
 * width of the vehicle's plume.
 */
export function padCloud({ from, to, scale, count = 420, trench = [1, 0], seed = 3, height = 1, thin = 1 }) {
  const rnd = sequence(seed);
  const out = [];
  for (let i = 0; i < count; i++) {
    const k = rnd();
    const born = from + (to - from) * k ** 1.25;
    const jet = rnd() < 0.62;
    const side = rnd() < 0.5 ? 1 : -1;
    const spread = jet ? (rnd() - 0.5) * 0.9 : rnd() * Math.PI * 2;
    const a = Math.atan2(trench[1], trench[0]) + (jet ? (side > 0 ? 0 : Math.PI) : 0) + spread;
    const force = (jet ? 34 : 16) * (0.35 + rnd() * 0.9) * Math.sqrt(scale / 9);
    const vx = Math.cos(a) * force, vz = Math.sin(a) * force;
    const lift = (1.5 + rnd() * 5.5) * height, slow = 0.22 + rnd() * 0.16;
    const y0 = 1 + rnd() * scale * 0.5;
    const s0 = scale * (0.5 + rnd() * 0.55), grow = scale * (1.1 + rnd() * 1.7);
    const life = (34 + rnd() * 26) * (0.35 + 0.65 * thin);
    const peak = (0.5 + rnd() * 0.42) * thin;
    out.push({
      born, life, seed: rnd(), warm: 1 - k * 0.3, pad: true,
      at(age, p) {
        const reach = (1 - Math.exp(-slow * age)) / slow;
        p.set(vx * reach + 1.6 * age, y0 + lift * (age - (1 - Math.exp(-0.5 * age)) * 1.4) * 0.8, vz * reach + 0.7 * age);
      },
      size: (age) => s0 + grow * (1 - Math.exp(-age * 0.34)) + age * scale * 0.05,
      alpha: (age) => peak * smooth(age, 0, 0.7) * (1 - smooth(age, life * 0.35, life)),
    });
  }
  return out;
}

/**
 * Water-deluge steam burst around liftoff (T−2 s to T+8 s): dense, buoyant
 * white steam flashed instantaneously under the launch mount and blasted
 * radially outward across the pad apron, especially vivid for 33 Raptors and
 * Falcon Heavy's 27 Merlins. Pure function of mission time `t` (scrubbable).
 */
export function delugeCloud({ from = -2.0, to = 8.0, scale = 14, count = 320, seed = 61, power = 1 } = {}) {
  const rnd = sequence(seed);
  const out = [];
  for (let i = 0; i < count; i++) {
    const k = rnd();
    const born = from + (to - from) * (k ** 1.15);
    const angle = rnd() * Math.PI * 2;
    const radial = (22 + rnd() * 34) * Math.sqrt(scale / 10) * (0.85 + 0.35 * power);
    const vx = Math.cos(angle) * radial;
    const vz = Math.sin(angle) * radial;
    const dragK = 0.34 + rnd() * 0.22;
    const rise = (4.0 + rnd() * 7.5) * (0.8 + 0.35 * power);
    const r0 = scale * (0.25 + rnd() * 0.45);
    const x0 = Math.cos(angle) * r0;
    const z0 = Math.sin(angle) * r0;
    const y0 = 0.8 + rnd() * scale * 0.35;
    const s0 = scale * (0.55 + rnd() * 0.55);
    const grow = scale * (1.5 + rnd() * 2.1);
    const life = 18 + rnd() * 18;
    const peak = Math.min(0.95, (0.55 + rnd() * 0.35) * (0.82 + 0.25 * power));
    out.push({
      born, life, seed: rnd(), warm: 0.92 - k * 0.25, pad: true,
      at(age, p) {
        const reach = (1 - Math.exp(-dragK * age)) / dragK;
        const plumeLift = rise * (age - (1 - Math.exp(-0.7 * age)) * 0.95);
        p.set(x0 + vx * reach + 1.2 * age, y0 + plumeLift, z0 + vz * reach + 0.5 * age);
      },
      size: (age) => s0 + grow * (1 - Math.exp(-age * 0.52)) + age * scale * 0.06,
      alpha: (age) => peak * smooth(age, 0, 0.45) * (1 - smooth(age, life * 0.32, life)),
    });
  }
  return out;
}

/**
 * The trail left along a climb (or a fall): `path(t, p)` gives the nozzle's place
 * at mission time `t`. Thick low down, gone where the air is too thin to hold it.
 */
export function trail({ from, to, path, density, width, count = 700, seed = 17, life = 26, strength = 0.5 }) {
  const rnd = sequence(seed);
  const out = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  // Spread by distance flown, not by time, or the fast end comes out as beads.
  const N = 240, along = [0], length = [0];
  for (let k = 1; k <= N; k++) {
    path(from + ((k - 1) / N) * (to - from), a);
    path(from + (k / N) * (to - from), b);
    length.push(b.distanceTo(a));
    along.push(along[k - 1] + length[k] ** 0.72);
  }
  let k = 1;
  for (let i = 0; i < count; i++) {
    const want = ((i + rnd()) / count) * along[N];
    while (k < N && along[k] < want) k++;
    while (k > 1 && along[k - 1] > want) k--;
    const born = from + ((k - 1 + (want - along[k - 1]) / (along[k] - along[k - 1])) / N) * (to - from);
    path(born, a);
    const thick = density(a.y);
    if (thick < 0.004) continue;
    const { x, y } = a;
    // Never smaller than the gap to the next one.
    const gap = (1 / count) * along[N] / (along[k] - along[k - 1]) * length[k];
    const w = Math.max(width * (0.75 + rnd() * 0.75) * (1 + y / 6000), gap * (2.4 + rnd()));
    const dx = (rnd() - 0.5) * width * 0.8, dz = (rnd() - 0.5) * width * 0.8;
    const wind = 3 + Math.min(18, y * 0.0016), climb = rnd() * 1.5;
    const keep = life * (0.6 + rnd() * 0.8);
    const peak = strength * Math.min(1, thick * 1.7 + 0.12) * (0.5 + rnd() * 0.7);
    out.push({
      born, life: keep, seed: rnd(), warm: 0.8,
      at(age, p) { p.set(x + dx * (1 + age * 0.12) + wind * age, y + climb * age, dz * (1 + age * 0.12) + wind * 0.4 * age); },
      size: (age) => w * (1 + age * 0.2) + Math.sqrt(age) * width * 0.5,
      alpha: (age) => peak * smooth(age, 0, 0.5) * (1 - smooth(age, keep * 0.2, keep)),
    });
  }
  return out;
}
