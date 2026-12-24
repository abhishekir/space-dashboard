/**
 * Builds the real sky the 3D views are set in, from two published sources:
 *
 *   public/sky/milkyway.jpg  NASA SVS "Deep Star Maps 2020", the Milky Way
 *                            layer: 1.7 billion Gaia DR2 stars too faint to
 *                            draw one by one, without the Hipparcos/Tycho ones.
 *   public/sky/stars.bin     ESA Hipparcos Catalogue (I/239), every star
 *                            brighter than V 7.5, about 25,500.
 *
 * Run by hand, not in CI: the sky does not change between refreshes, and the
 * outputs are committed. Needs the two source files:
 *
 *   curl -L -o milkyway_2020_4k.exr \
 *     https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851/milkyway_2020_4k.exr
 *   curl -G -o hip.tsv https://vizier.cfa.harvard.edu/viz-bin/asu-tsv \
 *     --data-urlencode '-source=I/239/hip_main' --data-urlencode 'Vmag=<7.5' \
 *     --data-urlencode '-out=HIP,RAICRS,DEICRS,Vmag,B-V,pmRA,pmDE' \
 *     --data-urlencode '-out.max=60000'
 *   node scripts/build-sky.mjs milkyway_2020_4k.exr hip.tsv
 *
 * Both sources are equatorial (ICRF/J2000). They are turned into Ecliptic of
 * J2000.0 here, once, so the page needs no conversion: the sky arrives in the
 * frame everything else is already in (invariant 3). The landmark checks at the
 * end fail the build if a flip or a wrong rotation ever puts the sky somewhere
 * else — a mirrored Milky Way looks perfectly plausible on screen.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FloatType } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { chromium } from 'playwright';

const [exrPath, tsvPath] = process.argv.slice(2);
if (!exrPath || !tsvPath) {
  console.error('usage: node scripts/build-sky.mjs <milkyway_2020_4k.exr> <hip.tsv>');
  process.exit(1);
}
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../public/sky');
const DEG = Math.PI / 180;
const OBLIQUITY = 23.4392911 * DEG; // J2000 mean, as in src/scene/common.js
const cosE = Math.cos(OBLIQUITY), sinE = Math.sin(OBLIQUITY);

/** Equatorial J2000 degrees -> ecliptic J2000 unit vector. */
function equatorialToEcliptic(raDeg, decDeg) {
  const a = raDeg * DEG, d = decDeg * DEG;
  const x = Math.cos(d) * Math.cos(a), y = Math.cos(d) * Math.sin(a), z = Math.sin(d);
  return [x, y * cosE + z * sinE, -y * sinE + z * cosE];
}

/* ------------------------------ Milky Way ------------------------------ */

const W = 4096, H = 2048;

const buf = await readFile(exrPath);
const exr = new EXRLoader().setDataType(FloatType)
  .parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const ch = exr.data.length / (exr.width * exr.height);
console.log(`EXR ${exr.width}x${exr.height}, ${ch} channels`);

/** Bilinear sample at RA/Dec. The map is centred on 0h with RA increasing LEFT. */
function sampleSource(raDeg, decDeg, out) {
  const { width: w, height: h, data } = exr;
  const fx = (((0.5 - raDeg / 360) % 1 + 1) % 1) * w - 0.5;
  // EXRLoader returns rows bottom-up: row 0 is declination -90.
  const fy = Math.min(h - 1, Math.max(0, ((decDeg + 90) / 180) * h - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const u = fx - x0, v = fy - y0;
  for (let c = 0; c < 3; c++) {
    const at = (x, y) => data[(Math.min(h - 1, y) * w + ((x % w) + w) % w) * ch + c];
    out[c] = (at(x0, y0) * (1 - u) + at(x0 + 1, y0) * u) * (1 - v)
      + (at(x0, y0 + 1) * (1 - u) + at(x0 + 1, y0 + 1) * u) * v;
  }
  return out;
}

// Standard layout for a sphere whose texture runs lon -180..180, lat 90..-90.
const linear = new Float32Array(W * H * 3);
const px = [0, 0, 0];
for (let j = 0; j < H; j++) {
  const lat = (0.5 - (j + 0.5) / H) * Math.PI;
  for (let i = 0; i < W; i++) {
    const lon = ((i + 0.5) / W - 0.5) * 2 * Math.PI;
    const x = Math.cos(lat) * Math.cos(lon), y = Math.cos(lat) * Math.sin(lon), z = Math.sin(lat);
    const ye = y * cosE - z * sinE, ze = y * sinE + z * cosE; // ecliptic -> equatorial
    sampleSource((Math.atan2(ye, x) / DEG + 360) % 360, Math.asin(ze) / DEG, px);
    linear.set(px, (j * W + i) * 3);
  }
}

// At this resolution the faint sky is mostly shot noise from single stars, which
// on screen reads as film grain. Smooth it there, and only there: where the band
// is bright the detail is real structure and is kept as it is.
// The blur is round on the sky, not on the map: a row at latitude b is stretched
// by 1/cos b, and a kernel that ignored that smeared the poles into rays.
function blurred(src, sigma) {
  const kernel = (sg) => {
    const n = Math.ceil(sg * 2.5);
    const w = Array.from({ length: 2 * n + 1 }, (_, i) => Math.exp(-((i - n) ** 2) / (2 * sg * sg)));
    const total = w.reduce((x, y) => x + y);
    return { n, w: w.map((v) => v / total) };
  };
  const pass = (from, kernelFor, at) => {
    const to = new Float32Array(from.length);
    for (let j = 0; j < H; j++) {
      const { n, w } = kernelFor(j);
      for (let i = 0; i < W; i++) {
        let r = 0, g = 0, b = 0;
        for (let q = -n; q <= n; q++) {
          const k = at(i, j, q) * 3, v = w[q + n];
          r += v * from[k]; g += v * from[k + 1]; b += v * from[k + 2];
        }
        to.set([r, g, b], (j * W + i) * 3);
      }
    }
    return to;
  };
  const across = pass(src,
    (j) => kernel(Math.min(150, sigma / Math.cos((0.5 - (j + 0.5) / H) * Math.PI))),
    (i, j, q) => j * W + (((i + q) % W) + W) % W);
  const down = kernel(sigma);
  return pass(across, () => down, (i, j, q) => Math.min(H - 1, Math.max(0, j + q)) * W + i);
}
{
  const soft = blurred(linear, 2.2);
  for (let n = 0; n < W * H; n++) {
    const k = n * 3;
    const l = 0.2126 * soft[k] + 0.7152 * soft[k + 1] + 0.0722 * soft[k + 2];
    const t = Math.min(1, Math.max(0, (l - 0.02) / 0.09));
    const keep = t * t * (3 - 2 * t);
    for (let c = 0; c < 3; c++) linear[k + c] = soft[k + c] + (linear[k + c] - soft[k + c]) * keep;
  }
}

const lum = (k) => 0.2126 * linear[k] + 0.7152 * linear[k + 1] + 0.0722 * linear[k + 2];
const sorted = Float32Array.from({ length: W * H / 16 }, (_, n) => lum(n * 16 * 3)).sort();
const pct = (p) => sorted[Math.floor((sorted.length - 1) * p)];
console.log('luminance percentiles', [0.05, 0.5, 0.9, 0.99, 0.999].map((p) => pct(p).toPrecision(3)).join(' '));

// The map is linear light spanning far more than 8 bits hold. A soft shoulder on
// luminance (colour kept) puts the galactic centre near white without clipping
// it and leaves the faint sky enough codes not to band; the page sets the final
// brightness. Relative brightness below the shoulder is the map's own.
const gain = 1.6 / pct(0.99);
const srgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const rgba = new Uint8Array(W * H * 4);
for (let n = 0; n < W * H; n++) {
  const k = n * 3;
  const l = Math.max(1e-9, lum(k));
  const s = (1 - Math.exp(-l * gain)) / l;
  for (let c = 0; c < 3; c++) {
    // No dither: the map's own star grain already hides 8-bit steps.
    const v = srgb(Math.min(1, Math.max(0, linear[k + c] * s))) * 255;
    rgba[n * 4 + c] = Math.min(255, Math.max(0, Math.round(v)));
  }
  rgba[n * 4 + 3] = 255;
}

const browser = await chromium.launch();
const page = await browser.newPage();
const b64 = await page.evaluate(async ({ data, w, h }) => {
  const bytes = Uint8ClampedArray.from(atob(data), (c) => c.charCodeAt(0));
  const cv = new OffscreenCanvas(w, h);
  cv.getContext('2d').putImageData(new ImageData(bytes, w, h), 0, 0);
  const jpg = new Uint8Array(await (await cv.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
  let s = '';
  for (let i = 0; i < jpg.length; i += 32768) s += String.fromCharCode(...jpg.subarray(i, i + 32768));
  return btoa(s);
}, { data: Buffer.from(rgba).toString('base64'), w: W, h: H });
await browser.close();
const jpg = Buffer.from(b64, 'base64');

/* -------------------------------- Stars -------------------------------- */

// Hipparcos positions are for epoch 1991.25; proper motion carries them to now.
// It is under a pixel for nearly all of them, and free.
const YEARS = 2027.0 - 1991.25;
const stars = [];
for (const line of (await readFile(tsvPath, 'utf8')).split('\n')) {
  if (!/^\s*\d+\t/.test(line)) continue;
  const f = line.split('\t').map((s) => s.trim());
  const [hip, ra, dec, mag] = [Number(f[0]), Number(f[1]), Number(f[2]), Number(f[3])];
  if (!f[1] || !f[2] || !f[3] || ![hip, ra, dec, mag].every(Number.isFinite)) continue;
  const pmDec = (Number(f[6]) || 0) / 3.6e6 * YEARS;
  const pmRa = (Number(f[5]) || 0) / 3.6e6 * YEARS / Math.cos(dec * DEG); // pmRA is mu_alpha*cos(dec)
  stars.push({
    hip, mag, bv: f[4] === '' ? 0.6 : Number(f[4]), // no colour on record: Sun-like
    dir: equatorialToEcliptic(ra + pmRa, dec + pmDec),
  });
}
// Brightest first, so a view that wants fewer stars reads a prefix of the file.
stars.sort((a, b) => a.mag - b.mag);

// 8 bytes a star: int16 x, y, z (×32767), uint8 (V + 2)×25, int8 (B−V)×50.
const bin = Buffer.alloc(stars.length * 8);
stars.forEach((s, i) => {
  s.dir.forEach((v, c) => bin.writeInt16LE(Math.round(v * 32767), i * 8 + c * 2));
  bin.writeUInt8(Math.min(255, Math.max(0, Math.round((s.mag + 2) * 25))), i * 8 + 6);
  bin.writeInt8(Math.min(127, Math.max(-128, Math.round(s.bv * 50))), i * 8 + 7);
});

/* ------------------------------- Checks -------------------------------- */

/** Mean brightness of the finished map within `r` degrees of an RA/Dec. */
function brightness(ra, dec, r) {
  const d = equatorialToEcliptic(ra, dec);
  const lat = Math.asin(d[2]), lon = Math.atan2(d[1], d[0]);
  let sum = 0, count = 0;
  for (let a = -r; a <= r; a += 0.1) {
    for (let b = -r; b <= r; b += 0.1) {
      const j = Math.round((0.5 - (lat + b * DEG) / Math.PI) * H - 0.5);
      const i = Math.round(((lon + (a * DEG) / Math.cos(lat)) / (2 * Math.PI) + 0.5) * W - 0.5);
      const n = Math.min(H - 1, Math.max(0, j)) * W + ((i % W) + W) % W;
      sum += rgba[n * 4] + rgba[n * 4 + 1] + rgba[n * 4 + 2]; count++;
    }
  }
  return sum / count / 3;
}
const failures = [];
const check = (what, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} — ${detail}`);
  if (!ok) failures.push(what);
};
// Objects that stand clear of the band, against the sky beside them. A map read
// with RA backwards, or upside down, has nothing at these places. (Not Andromeda:
// the map plots catalogued stars, and that galaxy's are too faint to be in it.)
for (const [name, ra, dec, r] of [
  ['Large Magellanic Cloud', 80.89, -69.76, 1.5],
  ['Small Magellanic Cloud', 13.16, -72.80, 0.8],
  ['Omega Centauri', 201.70, -47.48, 0.15],
]) {
  const on = brightness(ra, dec, r);
  const off = (brightness(ra, dec + 9, r) + brightness(ra, dec - 9, r)) / 2;
  check(name, on > off * 1.25, `${on.toFixed(1)} against ${off.toFixed(1)} nine degrees either side`);
}
const centre = brightness(270.9, -30.0, 2); // Baade's Window side of the centre, clear of dust
const anti = brightness(86.4, 28.9, 2);
check('Galactic Centre outshines the anticentre', centre > anti * 1.5, `${centre.toFixed(1)} against ${anti.toFixed(1)}`);

const byHip = new Map(stars.map((s) => [s.hip, s]));
const sep = (a, b) => Math.acos(Math.min(1, a.dir.reduce((t, v, i) => t + v * b.dir[i], 0))) / DEG;
// Regulus and Spica sit almost on the ecliptic; Polaris is 66.1° above it.
const eclLat = (hip) => Math.asin(byHip.get(hip).dir[2]) / DEG;
const eclLon = (hip) => (Math.atan2(byHip.get(hip).dir[1], byHip.get(hip).dir[0]) / DEG + 360) % 360;
check('Regulus on the ecliptic', Math.abs(eclLat(49669) - 0.46) < 0.05, `latitude ${eclLat(49669).toFixed(2)}°`);
check('Spica at ecliptic longitude 203.8°', Math.abs(eclLon(65474) - 203.84) < 0.05, `${eclLon(65474).toFixed(2)}°`);
check('Polaris at ecliptic latitude 66.1°', Math.abs(eclLat(11767) - 66.1) < 0.05, `${eclLat(11767).toFixed(2)}°`);
check("Orion's Belt is 2.7° long", Math.abs(sep(byHip.get(25930), byHip.get(26727)) - 2.74) < 0.03,
  `${sep(byHip.get(25930), byHip.get(26727)).toFixed(2)}°`);
check('Sirius is the brightest star', stars[0].hip === 32349, `HIP ${stars[0].hip}, V ${stars[0].mag}`);

if (failures.length) {
  console.error(`Not written: ${failures.length} landmark check(s) failed.`);
  process.exit(1);
}
await mkdir(OUT, { recursive: true });
await writeFile(resolve(OUT, 'milkyway.jpg'), jpg);
await writeFile(resolve(OUT, 'stars.bin'), bin);
console.log(`milkyway.jpg ${(jpg.length / 1024).toFixed(0)} KB, stars.bin ${stars.length} stars, ${(bin.length / 1024).toFixed(0)} KB`);
