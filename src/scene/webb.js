import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
// The decoder ships inside three; taking its URLs from there keeps it in step
// with the installed version, and served by this site (invariant 1).
import dracoWasm from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';
import dracoWrapper from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url';
import { CRAFT_SCALE } from './models.js';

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
const MODEL_URL = '/models/jwst.glb';

/** Tileable creased-foil normal map: many shallow folds laid over each other. */
function crinkleNormalMap(size = 512) {
  // Fixed sequence, so the foil doesn't change between visits.
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const folds = Array.from({ length: 34 }, (_, i) => {
    const f = 2 + Math.floor((i / 34) * 24);
    // Whole cycles across the tile in both directions, or the edges don't meet.
    const a = rnd() * Math.PI * 2;
    return { kx: Math.round(Math.cos(a) * f), ky: Math.round(Math.sin(a) * f), ph: rnd(), amp: 1 / (1.5 + f) };
  });
  const tri = (x) => Math.abs((x - Math.floor(x)) * 2 - 1); // floor, not %: a third of the time
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, w = y / size;
      const bend = 0.010 * Math.sin(2 * Math.PI * (u * 2 + w)) + 0.007 * Math.sin(2 * Math.PI * (w * 3 - u));
      let v = 0;
      for (const f of folds) v += f.amp * tri(f.kx * (u + bend) + f.ky * (w - bend) + f.ph);
      h[y * size + x] = v;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const at = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * size * 0.055;
      const dy = (at(x, y - 1) - at(x, y + 1)) * size * 0.055;
      const l = Math.hypot(dx, dy, 1);
      const k = (y * size + x) * 4;
      data[k] = (dx / l) * 127.5 + 127.5;
      data[k + 1] = (dy / l) * 127.5 + 127.5;
      data[k + 2] = (1 / l) * 127.5 + 127.5;
      data[k + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** UVs laid flat over the shield, one tile every `metres`, for the crinkle. */
function planarUVs(geometry, metres) {
  const p = geometry.attributes.position;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = p.getX(i) / metres;
    uv[i * 2 + 1] = p.getZ(i) / metres;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/**
 * True optical normals for the primary. The file's facets are fine as painted
 * plastic but turn a mirror into crushed foil: every triangle reflects its own
 * patch of sky. The surface it approximates is known — a dish of 15.88 m radius
 * of curvature — so take the normals from that and leave the edges alone.
 */
function polishPrimary(geometry) {
  const p = geometry.attributes.position;
  const n = geometry.attributes.normal;
  const R = 15.88, cx = 0, cy = 4.17; // file frame: boresight +Z, mirror centre
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) - cx, y = p.getY(i) - cy;
    if (n.getZ(i) < 0.8 || Math.hypot(x, y) > 3.5 || p.getZ(i) > 2.2) continue;
    const l = Math.hypot(x, y, R);
    n.setXYZ(i, -x / l, -y / l, R / l);
  }
  n.needsUpdate = true;
}

/**
 * Finishes by the file's material names, first match wins. `cold` parts live
 * in the sunshield's shadow and reflect the sky baked by `bakeColdSky`; the
 * rest see the Sun.
 */
function finishFor(name, crinkle) {
  const std = (o) => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...o });
  const foil = { normalMap: crinkle, normalScale: new THREE.Vector2(0.13, 0.13) }; // held taut: creased, not crumpled
  if (/TopReflector|gold-fl/.test(name)) return { cold: true, shine: 1.7, polish: true, mat: std({ color: 0xffc75a, metalness: 1, roughness: 0.07 }) };
  if (/FoilLayer5|FoilBasePanel|bottom-box/.test(name)) return { mat: std({ color: 0xbd9fbe, metalness: 0.9, roughness: 0.36, ...foil, normalScale: new THREE.Vector2(0.08, 0.08) }), uv: 5 };
  if (/FoilLayer/.test(name)) return { cold: true, mat: std({ color: 0xe9e7ee, metalness: 0.95, roughness: 0.3, ...foil }), uv: 5 };
  if (/mirror/.test(name)) return { mat: std({ color: 0xe6ebf2, metalness: 1, roughness: 0.12 }) };
  if (/gold|bronze/.test(name)) return { mat: std({ color: 0xd9a441, metalness: 1, roughness: 0.3 }) };
  if (/SolarPanel/.test(name)) return { mat: std({ color: 0x24397f, metalness: 0.5, roughness: 0.28 }) };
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
    const cold = new Set();
    const finishes = new Map();
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.material.name;
      if (!finishes.has(name)) finishes.set(name, finishFor(name, crinkle));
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
    new THREE.MeshBasicMaterial({ map: milkyWay, side: THREE.BackSide, color: new THREE.Color().setScalar(1.7) }),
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
