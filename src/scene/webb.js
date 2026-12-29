import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
// The decoder ships inside three; taking its URLs from there keeps it in step
// with the installed version, and served by this site (invariant 1).
import dracoWasm from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';
import dracoWrapper from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url';
import { CRAFT_SCALE } from './models.js';
import { crinkleNormalMap, finishes as craftFinishes } from './craftKit.js';

/**
 * NASA's own model of Webb (NASA 3D Resources, "James Webb Space Telescope
 * (B)"), loaded after the page is up: 1 MB, 99,000 triangles, in metres. The
 * procedural one in models.js stands in until it arrives, and stays if it
 * never does.
 *
 * The file has shapes and flat colours but no finishes, so gold and foil came
 * out as matte paint. The finishes below are ours: which part is which material
 * comes from the file's material names, how shiny each is was picked to look
 * like photographs of the flight hardware.
 */
const MODEL_URL = 'models/jwst.glb';

/** UVs laid flat over the shield, one tile every `across` by `along` metres. */
function planarUVs(geometry, [across, along]) {
  const p = geometry.attributes.position;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = p.getX(i) / across;
    uv[i * 2 + 1] = p.getZ(i) / along;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** The primary in the file's frame: boresight +Z, 18 hexagons on a 1.25 m grid round (0, 3.375). */
const PRIMARY = { y: 3.375, curvature: 15.88, pitch: 1.25 };

/**
 * True optical normals for the primary. The file's facets are fine as painted
 * plastic but turn a mirror into crushed foil: every triangle reflects its own
 * patch of sky. The surface it approximates is known — a dish of 15.88 m radius
 * of curvature — so take the normals from that and leave the edges alone.
 */
function polishPrimary(geometry) {
  const p = geometry.attributes.position;
  const n = geometry.attributes.normal;
  const R = PRIMARY.curvature;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i) - PRIMARY.y;
    if (n.getZ(i) < 0.8 || Math.hypot(x, y) > 3.5 || p.getZ(i) > 2.2) continue;
    const l = Math.hypot(x, y, R);
    n.setXYZ(i, -x / l, -y / l, R / l);
  }
  n.needsUpdate = true;
}

/**
 * Eighteen mirrors rather than one: a dark joint round each, and each aimed a
 * hair differently, so it catches its own piece of sky as they do in
 * photographs. The real gaps are 7 mm and the real misalignment is nanometres;
 * neither would show, so both are overdone.
 */
function segmented(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSeg; varying vec3 vSegN; varying vec3 vSegX; varying vec3 vSegY;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vSeg = position; vSegN = normal;
        vSegX = normalize(normalMatrix * vec3(1.0, 0.0, 0.0)); vSegY = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSeg; varying vec3 vSegN; varying vec3 vSegX; varying vec3 vSegY;
        // Offset from the middle of the hexagon p is in (flat sides up and down, pitch 1), and that middle.
        vec4 hexagon(vec2 p) {
          vec2 s = vec2(1.7320508, 1.0);
          vec2 a = round(p / s) * s, b = (round(p / s - 0.5) + 0.5) * s;
          vec2 m = dot(p - a, p - a) < dot(p - b, p - b) ? a : b;
          return vec4(p - m, m);
        }
        vec4 seg; float onMirror; float toJoint;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        seg = hexagon((vSeg.xy - vec2(0.0, ${PRIMARY.y})) / ${PRIMARY.pitch.toFixed(2)});
        onMirror = step(0.7, normalize(vSegN).z) * step(vSeg.z, 2.2);
        vec2 h = abs(seg.xy);
        toJoint = (0.5 - max(h.y, h.x * 0.8660254 + h.y * 0.5)) * ${PRIMARY.pitch.toFixed(2)};
        float px = max(fwidth(toJoint), 1e-5);
        diffuseColor.rgb *= 1.0 - onMirror * 0.93 * (1.0 - smoothstep(0.016, 0.016 + 1.5 * px, toJoint)) * clamp(0.03 / px, 0.35, 1.0);
        diffuseColor.rgb *= 1.0 + onMirror * 0.22 * (fract(sin(dot(seg.zw, vec2(12.9898, 78.233))) * 43758.5453) - 0.5);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 tilt = fract(sin(vec2(dot(seg.zw, vec2(39.35, 11.13)), dot(seg.zw, vec2(73.16, 52.24)))) * 24634.6345) - 0.5;
          // Edges are rounded over the last few centimetres and pick up a rim of light.
          vec2 lip = normalize(seg.xy + 1e-5) * (1.0 - smoothstep(0.0, 0.07, toJoint)) * 0.35;
          normal = normalize(normal + onMirror * (vSegX * (tilt.x * 0.09 + lip.x) + vSegY * (tilt.y * 0.09 + lip.y)));
        }`);
  };
  return material;
}

/**
 * Finishes by the file's material names, first match wins. `cold` parts live
 * in the sunshield's shadow and reflect the sky baked by `bakeColdSky`; the
 * rest see the Sun.
 */
function finishFor(name, crinkle, cells) {
  const std = (o) => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...o });
  // The gold lining of the central cone lies on its black skin, and flickered through it.
  const behind = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 };
  // Five membranes pulled tight from their corners: long shallow creases down
  // the length of the shield. Even crinkling made it look like rippled water.
  const taut = (k) => ({ normalMap: crinkle, normalScale: new THREE.Vector2(k, k) });
  const pulled = [3.4, 17];
  if (/TopReflector|gold-fl/.test(name)) return { cold: true, shine: 1.7, polish: true, mat: segmented(std({ color: 0xffc75a, metalness: 1, roughness: 0.07, ...behind })) };
  if (/FoilLayer5|FoilBasePanel|bottom-box/.test(name)) return { mat: std({ color: 0xa684a9, metalness: 0.9, roughness: 0.36, ...taut(0.06) }), uv: pulled };
  if (/FoilLayer/.test(name)) return { cold: true, mat: std({ color: 0xe2e0ea, metalness: 0.95, roughness: 0.26, ...taut(0.09) }), uv: pulled };
  if (/mirror/.test(name)) return { mat: std({ color: 0xe6ebf2, metalness: 1, roughness: 0.12 }) };
  if (/gold|bronze/.test(name)) return { mat: std({ color: 0xd9a441, metalness: 1, roughness: 0.3 }) };
  if (/SolarPanel/.test(name)) return { mat: cells, uv: [1, 1] };
  if (/instrument-silverfoil/.test(name)) return { cold: true, mat: std({ color: 0x5b5d66, metalness: 0.8, roughness: 0.42 }) };
  if (/silver/.test(name)) return { mat: std({ color: 0xd2d4dc, metalness: 0.85, roughness: 0.35 }) };
  if (/bracket/.test(name)) return { cold: true, mat: std({ color: 0x3a3c45, metalness: 0.5, roughness: 0.5 }) };
  if (/white/.test(name)) return { mat: std({ color: 0xdadde2, metalness: 0, roughness: 0.7 }) };
  return { cold: true, mat: std({ color: 0x24252b, metalness: 0.35, roughness: 0.6 }) };
}

let modelPromise = null;

/**
 * The model in the body frame models.js defines (+X boresight, +Y away from
 * the Sun) at the shared craft scale. `userData.cold` lists the materials that
 * take the cold-side reflection.
 */
export function loadWebb() {
  modelPromise ??= (async () => {
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      if (url.endsWith('draco_wasm_wrapper.js')) return dracoWrapper;
      if (url.endsWith('draco_decoder.wasm')) return dracoWasm;
      return url;
    });
    const draco = new DRACOLoader(manager);
    const gltf = await new GLTFLoader(manager).setDRACOLoader(draco).loadAsync(MODEL_URL);
    draco.dispose(); // its worker has nothing left to do

    const crinkle = crinkleNormalMap();
    crinkle.userData.shared = true;
    const cells = craftFinishes().cellsBlack;
    const cold = new Set();
    const finishes = new Map();
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.material.name;
      if (!finishes.has(name)) finishes.set(name, finishFor(name, crinkle, cells));
      const f = finishes.get(name);
      o.material.dispose();
      o.material = f.mat;
      if (f.uv) planarUVs(o.geometry, f.uv);
      if (f.polish) polishPrimary(o.geometry);
      if (f.cold) { f.mat.envMapIntensity = f.shine ?? 1; cold.add(f.mat); }
    });

    // The file looks along +Z with the cold side up (+Y): a quarter turn about
    // Y puts the boresight on +X.
    const turned = new THREE.Group();
    turned.add(gltf.scene);
    turned.rotation.y = Math.PI / 2;
    // Centred on its middle, as the others are: the camera turns about it.
    new THREE.Box3().setFromObject(turned).getCenter(turned.position).negate();
    const model = new THREE.Group();
    model.add(turned);
    model.scale.setScalar(CRAFT_SCALE);
    model.userData.cold = [...cold];
    return model;
  })();
  return modelPromise;
}

/**
 * What the shadowed side of Webb has to reflect: the real sky in every
 * direction but down, where the sunshield fills the view. Baked from the
 * primary mirror's position for the craft's attitude `q`.
 *
 * Starlight is far too faint to see a mirror by, so the sky here is brightened
 * — the one liberty in it. What is reflected where is true.
 */
export function bakeColdSky(renderer, milkyWay, q) {
  const scene = new THREE.Scene();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(500, 64, 48).rotateX(Math.PI / 2),
    new THREE.MeshBasicMaterial({
      map: milkyWay, side: THREE.BackSide,
      color: new THREE.Color().setScalar(milkyWay ? 1.7 : 0.05), // a sky that didn't load is dark, not white
    }),
  );
  // The shield as the mirror sees it: 21 x 14 m, about 4 m below, paler toward
  // the middle where it catches more sky.
  const outline = new THREE.Shape([[10.4, 0.7], [1.2, 6.2], [-9.5, 0.9], [-9.5, -0.9], [1.2, -6.2], [10.4, -0.7]]
    .map(([x, y]) => new THREE.Vector2(x, y)));
  const shield = new THREE.Mesh(
    new THREE.ShapeGeometry(outline).rotateX(Math.PI / 2),
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 vP;
        void main(){
          float r = length(vP.xz * vec2(0.1, 0.16));
          float folds = 0.9 + 0.1 * sin(vP.x * 2.3 + sin(vP.z * 1.7) * 1.4);
          gl_FragColor = vec4(mix(vec3(0.62, 0.59, 0.68), vec3(0.24, 0.22, 0.31), smoothstep(0.0, 1.0, r)) * folds, 1.0);
        }`,
    }),
  );
  shield.position.y = -4.2;
  const craft = new THREE.Group();
  craft.add(shield);
  craft.quaternion.copy(q);
  scene.add(sky, craft);
  scene.background = null;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0, 0.1, 1000);
  pmrem.dispose();
  for (const m of [sky, shield]) { m.geometry.dispose(); m.material.dispose(); }
  return target;
}
