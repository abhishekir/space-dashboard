/**
 * Live cross-check of the TLE path in scripts/lib/tle.mjs against JPL Horizons.
 *
 * Fermi's position can only come from two-line elements, which arrive in the
 * TEME frame, while the page is in ecliptic J2000. A frame mistake there gives
 * a plot that looks plausible and is wrong — exactly the trap invariant 3
 * describes. Hubble is in both sources, so propagate Hubble's own elements
 * through the same conversion and compare with Horizons' Hubble ephemeris.
 *
 * What the size of the miss means:
 *   a few km to a few tens of km  agreement; the rest is element age and drag
 *   ~45 km, growing with time     precession step missing or reversed
 *   thousands of km               obliquity applied wrongly (equatorial vs ecliptic)
 *
 * Network: Horizons + CelesTrak. Run: npm run check:tle
 */
import { vectors } from './lib/horizons.mjs';
import { fetchElements, propagateSeries } from './lib/tle.mjs';

const HST_NORAD = 20580;
const LIMIT_KM = 30;

const now = new Date();
const start = new Date(Math.floor(now.getTime() / 60000) * 60000 - 3600000);
const stop = new Date(start.getTime() + 4 * 3600000);

const [omm, hz] = await Promise.all([
  fetchElements(HST_NORAD),
  vectors('-48', { start, stop, step: '10m', precise: true }),
]);
const tle = propagateSeries(omm, { start: hz.points[0].t, stop: hz.points.at(-1).t, stepMinutes: 10 });
const byT = new Map(tle.map((p) => [p.t, p]));

let worst = 0;
let n = 0;
for (const h of hz.points) {
  const t = byT.get(h.t);
  if (!t) continue;
  const d = Math.hypot(h.x - t.x, h.y - t.y, h.z - t.z);
  worst = Math.max(worst, d);
  n += 1;
}
const ageH = (now - new Date(`${omm.EPOCH}Z`)) / 3600000;
console.log(`Hubble, ${n} samples over 4 h: worst TLE-vs-Horizons separation ${worst.toFixed(1)} km `
  + `(elements ${ageH.toFixed(1)} h old)`);
if (!n || worst > LIMIT_KM) {
  console.error(`FAIL — expected under ${LIMIT_KM} km`);
  process.exit(1);
}
console.log('PASS');
