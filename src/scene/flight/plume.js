import * as THREE from 'three';

/**
 * Engine exhaust, as a volume each pixel looks through rather than a flat card,
 * so it holds up from the side, from below and from a camera on the rocket.
 *
 * Thick air squeezes a plume into a long bright column; as the air thins it
 * swells and fades, until in space it is a faint wide bell. One number does that,
 * `spread`, from the pressure outside. Shapes and colours are matched by eye to
 * launch footage, not computed.
 *
 * Its own space: nozzle exit at the origin, exhaust going down −Y, in metres.
 */

let noise = null;
/** 32³ tileable noise. */
function noiseTexture() {
  if (noise) return noise;
  const N = 32;
  let seed = 23;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const out = new Float32Array(N ** 3);
  for (const [cells, amp] of [[4, 0.55], [8, 0.3], [16, 0.15]]) {
    const grid = Float32Array.from({ length: cells ** 3 }, rnd);
    const at = (x, y, z) => grid[((z % cells) * cells + (y % cells)) * cells + (x % cells)];
    const s = (t) => t * t * (3 - 2 * t);
    for (let z = 0, i = 0; z < N; z++) {
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++, i++) {
          const g = [x, y, z].map((v) => (v / N) * cells);
          const [a, b, c] = g.map(Math.floor);
          const [u, v, w] = g.map((q, k) => s(q - [a, b, c][k]));
          const mix = (p, q, t) => p + (q - p) * t;
          out[i] += amp * mix(
            mix(mix(at(a, b, c), at(a + 1, b, c), u), mix(at(a, b + 1, c), at(a + 1, b + 1, c), u), v),
            mix(mix(at(a, b, c + 1), at(a + 1, b, c + 1), u), mix(at(a, b + 1, c + 1), at(a + 1, b + 1, c + 1), u), v), w);
        }
      }
    }
  }
  noise = new THREE.Data3DTexture(Uint8Array.from(out, (v) => Math.min(255, v * 255)), N, N, N);
  noise.format = THREE.RedFormat;
  noise.minFilter = noise.magFilter = THREE.LinearFilter;
  noise.wrapS = noise.wrapT = noise.wrapR = THREE.RepeatWrapping;
  noise.userData.shared = true;
  noise.needsUpdate = true;
  return noise;
}

/** hot: beside the nozzle; mid: the body; cool: the frayed edge and tail. Linear light. */
const FUELS = {
  // Kerosene burns with glowing soot: white-gold to deep orange.
  kerosene: { hot: [1.0, 0.80, 0.50], mid: [1.0, 0.42, 0.11], cool: [0.85, 0.16, 0.03], thin: [0.62, 0.66, 0.85], soot: 0.5 },
  // Methane burns clean: blue-white, violet, then a pink-orange tail.
  methane: { hot: [0.82, 0.80, 1.0], mid: [0.74, 0.42, 0.95], cool: [1.0, 0.33, 0.16], thin: [0.42, 0.50, 1.0], soot: 0.0 },
  // Air itself, glowing behind a ship coming back.
  plasma: { hot: [1.0, 0.62, 0.42], mid: [1.0, 0.30, 0.16], cool: [0.75, 0.16, 0.32], thin: [1.0, 0.32, 0.22], soot: 0.0 },
};

/**
 * Dimmer when it is only a few pixels on screen: a handful of pixels that bright
 * spread through the bloom as a square lamp.
 */
function small(mesh, camera, size) {
  const e = mesh.matrixWorld.elements, c = camera.matrixWorld.elements;
  const d = Math.hypot(e[12] - c[12], e[13] - c[13], e[14] - c[14]);
  const share = size / d * camera.projectionMatrix.elements[5] / 2; // of the frame's height
  return 0.06 + 0.94 * THREE.MathUtils.smoothstep(share, 0.004, 0.07);
}

const VERTEX = /* glsl */ `
varying vec3 vPos; varying vec3 vCam;
void main() {
  vPos = position;
  vCam = (inverse(modelViewMatrix) * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uR; uniform float uLen; uniform float uWide; uniform float uSpread; uniform float uPower;
uniform float uT; uniform float uFloor; uniform float uDiamonds; uniform float uRough; uniform float uPressure;
uniform vec3 uHot; uniform vec3 uMid; uniform vec3 uCool; uniform vec3 uThin; uniform float uFlow;
varying vec3 vPos; varying vec3 vCam;

float radiusAt(float y) {
  float s = y / uR;
  // Squeezed column in thick air, opening bell in thin.
  float column = 0.92 + 0.016 * s + 0.0002 * s * s;
  float bell = 1.0 + 1.25 * pow(max(s, 0.0), 0.62);
  return uR * mix(column, bell, uSpread);
}

void main() {
  vec3 ro = vCam;
  vec3 rd = normalize(vPos - vCam);
  // The box it can be in.
  vec3 lo = vec3(-uWide, -uLen, -uWide), hi = vec3(uWide, 0.0, uWide);
  lo.y = max(lo.y, -uFloor);
  vec3 inv = 1.0 / (rd + vec3(equal(rd, vec3(0.0))) * 1e-6);
  vec3 a = (lo - ro) * inv, b = (hi - ro) * inv;
  vec3 near = min(a, b), far = max(a, b);
  float t0 = max(max(near.x, max(near.y, near.z)), 0.0);
  float t1 = min(far.x, min(far.y, far.z));
  if (t1 <= t0) discard;

  // Mach shock diamonds appear only in dense lower-atmosphere air (pressure > 0.2).
  float machMask = smoothstep(0.2, 0.55, uPressure) * uDiamonds;

  const int N = 40;
  float dt = (t1 - t0) / float(N);
  float t = t0 + dt * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < N; i++, t += dt) {
    vec3 p = ro + rd * t;
    float y = max(-p.y, 0.0);
    float along = y / uLen;
    float rb = radiusAt(y);
    // Prandtl-Meyer expansion/compression cells gently pinch the exhaust column at each shock node.
    float cellPhase = 6.28318 * y / (uR * 2.85) + 0.14 * sin(uT * 38.0);
    float pinch = 1.0 - 0.15 * machMask * exp(-along * 3.0) * cos(cellPhase);
    float r = length(p.xz) / max(rb * pinch, 1e-4);
    if (r > 1.9) continue;
    // Turbulence: carried down by the flow, rougher further from the nozzle.
    vec3 q = vec3(p.x, p.y + uT * uFlow, p.z) / (uR * 5.0);
    float n = texture(uNoise, q).r - 0.5 + (texture(uNoise, q * 2.7 + 0.4).r - 0.5) * 0.6;
    float rough = uRough * smoothstep(0.0, 0.35, along) + 0.12;
    r += n * rough;
    float body = exp(-r * r * mix(3.6, 2.6, uSpread));
    float core = exp(-r * r * 11.0);
    // The same gas over a wider bell is thinner.
    float thin = uR / rb; thin *= thin;
    float fade = (1.0 - smoothstep(0.35, 1.0, along + n * 0.25)) * smoothstep(0.0, 0.004, along + 0.002);
    float cooling = exp(-along * mix(2.4, 5.0, uSpread));
    // Mach shock diamonds: bright conical compression disks & chevron waves down the sea-level core.
    float chevron = pow(max(0.5 + 0.5 * cos(cellPhase - r * 1.45), 0.0), 6.0);
    float disk = pow(max(0.5 + 0.5 * cos(cellPhase), 0.0), 10.0);
    float bead = machMask * (disk * exp(-r * r * 20.0) * 1.35 + chevron * exp(-r * r * 8.5) * 0.55) * exp(-along * 3.2) * (1.0 - uSpread);
    float heat = clamp(core * cooling * 1.5 + bead * 1.25, 0.0, 1.0);
    vec3 c = mix(uCool, uMid, clamp(body * cooling * 1.5, 0.0, 1.0));
    c = mix(c, uHot, heat);
    c = mix(c, uThin, uSpread * (1.0 - heat * 0.8) * 0.85);
    sum += c * (body * (0.22 + 0.55 * cooling) + core * cooling * 1.5 + bead * 2.1) * fade * thin;
  }
  // The floor: hot gas piles up against the ground.
  sum *= dt / uR * uPower;
  // One pixel far brighter than the rest blooms into a square.
  gl_FragColor = vec4(min(sum, vec3(14.0)), 1.0);
}`;

/** `radius`: of the whole engine cluster at its exit, metres. `length`: of the column in thick air. */
export function createPlume({ radius, length, fuel = 'kerosene', power = 1, diamonds = 0.25 }) {
  const full = { radius, length };
  const f = FUELS[fuel];
  const uniforms = {
    uNoise: { value: noiseTexture() },
    uR: { value: radius }, uLen: { value: length }, uWide: { value: radius * 2 },
    uSpread: { value: 0 }, uPower: { value: power }, uT: { value: 0 }, uFloor: { value: 1e6 },
    uDiamonds: { value: diamonds }, uRough: { value: 0.55 }, uFlow: { value: 260 }, uPressure: { value: 1 },
    uHot: { value: new THREE.Vector3(...f.hot) }, uMid: { value: new THREE.Vector3(...f.mid) },
    uCool: { value: new THREE.Vector3(...f.cool) }, uThin: { value: new THREE.Vector3(...f.thin) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
  });
  // A unit box, resized through its vertices so the shader works in metres.
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, -0.5, 0), material);
  const unit = mesh.geometry.attributes.position.array.slice();
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.visible = false;
  let sizeKey = '';
  const inverse = new THREE.Matrix4();
  const cam = new THREE.Vector3();

  /**
   * `on` 0–1: throttle. `pressure`: outside, against sea level. `t`: seconds, for
   * the churn. `floor`: metres from the nozzle to the ground. `size`: how much of
   * the cluster is lit, as a share of its full width.
   */
  mesh.userData.set = ({ on, pressure = 1, t = 0, floor = 1e6, size = 1 }) => {
    mesh.visible = on > 0.002;
    if (!mesh.visible) return;
    const radius = full.radius * size, length = full.length * size ** 0.75;
    // From one atmosphere to none on a logarithmic scale, as nozzles feel it.
    const spread = THREE.MathUtils.clamp(-Math.log10(Math.max(pressure, 1e-6)) / 4.2, 0, 1) ** 1.25;
    const len = length * (0.55 + 0.45 * on) * (1 + 1.5 * spread * (1 - 0.35 * spread));
    const s = len / radius;
    const open = 1 + 1.25 * s ** 0.62;
    const column = 0.92 + 0.016 * s + 0.0002 * s * s;
    const wide = radius * (column + (open - column) * spread) * 1.7;
    uniforms.uSpread.value = spread;
    uniforms.uPressure.value = pressure;
    uniforms.uR.value = radius;
    uniforms.uLen.value = len;
    uniforms.uWide.value = wide;
    uniforms.uFloor.value = floor;
    uniforms.uT.value = t % 1000;
    lit = power * on * (0.94 + 0.06 * Math.sin(t * 47) * Math.sin(t * 31));
    const key = `${len.toFixed(1)}/${wide.toFixed(1)}`;
    if (key !== sizeKey) {
      sizeKey = key;
      const p = mesh.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) p.setXYZ(i, unit[i * 3] * wide * 2, unit[i * 3 + 1] * len, unit[i * 3 + 2] * wide * 2);
      p.needsUpdate = true;
    }
  };
  let lit = 0;
  // With the camera inside, there are no front faces left to draw.
  mesh.onBeforeRender = (_r, _s, camera) => {
    uniforms.uPower.value = lit * small(mesh, camera, uniforms.uLen.value);
    material.uniformsNeedUpdate = true;
    cam.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
    const inside = Math.abs(cam.x) < uniforms.uWide.value + 1 && Math.abs(cam.z) < uniforms.uWide.value + 1
      && cam.y < 0.05 && cam.y > -uniforms.uLen.value - 1;
    const side = inside ? THREE.BackSide : THREE.FrontSide;
    if (material.side !== side) { material.side = side; material.depthTest = !inside; }
  };
  mesh.userData.colour = f;
  return mesh;
}

/**
 * The flame right at each nozzle, one small cone apiece: what makes nine or
 * thirty-three engines read as that many. `places`: [x, z] in metres.
 */
export function createNozzleFlames(places, { radius, length, fuel = 'kerosene' }) {
  const f = FUELS[fuel];
  const geo = new THREE.CylinderGeometry(radius * 0.96, radius * 0.5, length, 16, 1, true).translate(0, -length / 2, 0);
  const material = new THREE.ShaderMaterial({
    uniforms: { uOn: { value: 0 }, uC: { value: new THREE.Vector3(...f.hot) }, uE: { value: new THREE.Vector3(...f.mid) }, uL: { value: length } },
    vertexShader: /* glsl */ `
      varying float vY; varying float vFace;
      void main() {
        vY = -position.y;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vFace = abs(dot(normalize(normalMatrix * mat3(instanceMatrix) * normal), normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOn; uniform vec3 uC; uniform vec3 uE; uniform float uL; varying float vY; varying float vFace;
      void main() {
        float y = vY / uL;
        float a = pow(max(1.0 - y, 0.0), 1.6) * smoothstep(0.0, 0.6, vFace) * uOn;
        gl_FragColor = vec4(mix(uE, uC, 1.0 - y * 0.8) * a * 3.6, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
  });
  const mesh = new THREE.InstancedMesh(geo, material, places.length);
  const m = new THREE.Matrix4();
  places.forEach(([x, z], i) => mesh.setMatrixAt(i, m.makeTranslation(x, 0, z)));
  mesh.renderOrder = 7;
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.onBeforeRender = (_r, _s, camera) => {
    material.uniforms.uOn.value = lit * small(mesh, camera, length * 2.5);
    material.uniformsNeedUpdate = true;
  };
  let lit = 0;
  mesh.userData.set = (on, count = places.length) => {
    mesh.visible = on > 0.002;
    mesh.count = count;
    lit = on;
  };
  return mesh;
}
