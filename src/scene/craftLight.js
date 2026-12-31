import * as THREE from 'three';

/**
 * Light on the telescopes up close: what they reflect, and the shadows they
 * cast on themselves.
 *
 * Foil and mirrors show whatever is around them, so it has to be the right
 * thing: the real Milky Way in its real place, the Sun, and for a craft in low
 * orbit the Earth filling half the sky, lit from the true side. Two liberties:
 * the sky is brightened, as it is in the view itself, and nothing is quite
 * black, or the shaded half of every craft would be a cut-out.
 */

const EARTH_CLOUDS = /* glsl */ `
  // Only ever seen blurred, in foil: broad swirls are enough.
  float clouds(vec3 n) {
    float a = sin(n.x * 7.0 + 2.3 * sin(n.y * 5.0 + n.z * 3.0)) + sin(n.y * 9.0 - 2.1 * sin(n.z * 6.0 - n.x * 4.0));
    float b = sin(n.z * 15.0 + 1.7 * sin(n.x * 13.0)) + sin(n.y * 21.0 + n.x * 17.0);
    return smoothstep(-0.7, 1.9, a + 0.45 * b);
  }`;

function surroundings() {
  return new THREE.Mesh(
    new THREE.SphereGeometry(10, 48, 32),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSky: { value: null }, uHasSky: { value: 0 },
        uSun: { value: new THREE.Vector3(1, 0, 0) },
        uFromEarth: { value: new THREE.Vector3(1e6, 0, 0) },
        uSunScale: { value: 1 },
      },
      vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D uSky; uniform float uHasSky;
        uniform vec3 uSun; uniform vec3 uFromEarth; // in Earth radii
        uniform float uSunScale;
        varying vec3 vDir;
        ${EARTH_CLOUDS}
        void main() {
          vec3 d = normalize(vDir);
          float toSun = dot(d, uSun);
          vec3 c = mix(vec3(0.03, 0.038, 0.062), vec3(0.075, 0.078, 0.09), smoothstep(-0.6, 0.9, toSun));
          // The same layout as the sky's own sphere (sky.js): ecliptic longitude
          // across, latitude up.
          vec2 uv = vec2(fract(atan(-d.y, -d.x) / 6.2831853), 1.0 - acos(clamp(d.z, -1.0, 1.0)) / 3.14159265);
          c += textureLod(uSky, uv, 2.0).rgb * 1.3 * uHasSky;
          // A soft Sun: dimmed when Earth occults the Sun from this craft.
          c += vec3(1.0, 0.94, 0.84) * (pow(max(toSun, 0.0), 90.0) * 9.0 + pow(max(toSun, 0.0), 7.0) * 1.1) * uSunScale;

          float b = dot(uFromEarth, d);
          float disc = b * b - dot(uFromEarth, uFromEarth) + 1.0;
          if (b < 0.0) {
            if (disc > 0.0) {
              vec3 n = uFromEarth + d * (-b - sqrt(disc));
              float day = smoothstep(-0.08, 0.35, dot(n, uSun));
              float edge = pow(1.0 - clamp(dot(n, -d), 0.0, 1.0), 3.0);
              vec3 ground = mix(vec3(0.07, 0.17, 0.4), vec3(0.82, 0.88, 0.96), clouds(n));
              c = mix(vec3(0.012, 0.016, 0.03), mix(ground, vec3(0.45, 0.68, 1.0), edge * 0.7) * 1.25, day);
            } else {
              // Air just above the edge of the disc.
              float above = sqrt(max(dot(uFromEarth, uFromEarth) - b * b, 1.0)) - 1.0;
              float day = smoothstep(-0.1, 0.3, dot(normalize(uFromEarth - d * b), uSun));
              c += vec3(0.25, 0.5, 1.0) * exp(-above * 70.0) * day * 0.9;
            }
          }
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
}

/** Bakes the surroundings of a craft into a reflection map, again whenever they have moved enough to show. */
export class CraftReflections {
  constructor(renderer) {
    this.renderer = renderer;
    this.milkyWay = null;
    this.scene = new THREE.Scene();
    this.mesh = surroundings();
    this.scene.add(this.mesh);
    this.reset();
  }

  /** Forget everything drawn on the GPU: a restored context has lost it, so there is nothing to free. */
  reset() {
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.target = null;
    this.baked = null;
  }

  dispose() {
    this.target?.dispose();
    this.pmrem.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  /**
   * The map for a craft at `fromEarth` (vector from Earth's centre, in Earth
   * radii) with the Sun along `sun`. Hands back the one it has while nothing
   * would look different.
   */
  at(fromEarth, sun, key, now, sunScale = 1) {
    const was = this.baked;
    const far = fromEarth.length();
    const sky = this.milkyWay;
    // Earth turns over a low orbiter in 95 minutes, 4° a minute; from L2 it is a dot.
    const moved = was && was.key === key && was.sky === sky
      && Math.abs((was.sunScale ?? 1) - sunScale) < 0.08
      && was.sun.angleTo(sun) < 0.02 && (far > 30 || (was.fromEarth.angleTo(fromEarth) < 0.045 && now - was.t >= 0))
      ? 0 : 1;
    // In a time-lapse a lap takes seconds: no more than a few times a second.
    if (!moved || (was && was.key === key && was.sky === sky && now - was.t < 250)) return this.target.texture;
    const u = this.mesh.material.uniforms;
    u.uSun.value.copy(sun);
    u.uFromEarth.value.copy(fromEarth);
    u.uSky.value = sky;
    u.uHasSky.value = sky ? 1 : 0;
    u.uSunScale.value = sunScale;
    const target = this.pmrem.fromScene(this.scene, 0.015, 0.1, 100);
    this.target?.dispose();
    this.target = target;
    this.baked = { key, sky, sun: sun.clone(), fromEarth: fromEarth.clone(), sunScale, t: now };
    return target.texture;
  }
}

/** Set up `light` to cast one craft's shadows on itself. Aim it with `aimSun`. */
export function castShadows(renderer, light) {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // only the model pass needs it (renderOverlay)
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
}

/** Point the Sun at a craft at `pos` reaching `radius` from there, so its shadow map covers just that. */
export function aimSun(light, pos, sunDir, radius) {
  light.target.position.copy(pos);
  light.position.copy(pos).addScaledVector(sunDir, radius * 3);
  const c = light.shadow.camera;
  if (c.right !== radius) {
    c.left = c.bottom = -radius;
    c.right = c.top = radius;
    c.near = radius * 1.5;
    c.far = radius * 4.5;
    c.updateProjectionMatrix();
    light.shadow.normalBias = radius * 0.003;
    light.shadow.bias = -0.0005;
  }
}
