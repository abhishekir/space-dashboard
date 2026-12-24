import * as THREE from 'three';

/**
 * Pictures for the scenes, unpacked off the main thread.
 *
 * TextureLoader hands WebGL an <img>, which the browser unpacks at the moment
 * of the first draw, on the main thread: the Earth and sky maps together froze
 * the page for 180 ms as it opened, and as long again when the rocket scene
 * (its own GL context) first drew them. An ImageBitmap arrives already
 * unpacked, and one serves both contexts.
 */

// The same browsers GLTFLoader keeps off ImageBitmap, for the same bugs.
const ua = navigator.userAgent;
const safari = /^((?!chrome|android).)*safari/i.test(ua) ? Number(ua.match(/Version\/(\d+)/)?.[1] ?? 0) : Infinity;
const firefox = Number(ua.match(/Firefox\/(\d+)\./)?.[1] ?? Infinity);
const USE_BITMAPS = typeof createImageBitmap !== 'undefined' && safari >= 17 && firefox >= 98;

// One new picture per frame. They all arrive within a few milliseconds of each
// other, and copying four at once to the GPU was itself an 80 ms stall. The
// timer is for a tab opened in the background, which gets no frames.
let queue = Promise.resolve();
const myTurn = () => {
  queue = queue.then(() => new Promise((go) => {
    const timer = setTimeout(go, 250);
    requestAnimationFrame(() => { clearTimeout(timer); go(); });
  }));
  return queue;
};

/**
 * A texture that can go into a material straight away and fills in when its
 * picture arrives; `texture.userData.loaded` settles then, or rejects.
 */
export function loadMap(url, { srgb = true, anisotropy = 1 } = {}) {
  const t = new THREE.Texture();
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = anisotropy;
  const loader = USE_BITMAPS
    // Turned over while unpacking: WebGL's own flip does not apply to bitmaps.
    ? new THREE.ImageBitmapLoader().setOptions({ imageOrientation: 'flipY', premultiplyAlpha: 'none' })
    : new THREE.ImageLoader();
  t.flipY = !USE_BITMAPS;
  t.userData.loaded = loader.loadAsync(url).then(async (image) => {
    await myTurn();
    t.image = image;
    t.needsUpdate = true;
    return t;
  });
  return t;
}
