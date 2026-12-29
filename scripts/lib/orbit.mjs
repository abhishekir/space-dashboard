/**
 * Orbit figures measured from a position series, for the Earth-orbiting
 * telescopes. Nothing here is a published constant: period, perigee, apogee and
 * inclination are all read off the ephemeris the fetcher just pulled, so they
 * track the real orbit as it decays or is perturbed (TESS's orbit is shaped by
 * the Moon; Hubble's is slowly sinking).
 */

const DEG = 180 / Math.PI;
const OBLIQUITY_J2000 = 23.4392911 / DEG;

const mag = (p) => Math.hypot(p.x, p.y, p.z);
const cross = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

/**
 * Time to sweep one full turn about Earth, starting from the sample nearest
 * `fromT`. The swept angle between successive position vectors adds to 2π over
 * exactly one revolution whatever the eccentricity, which is why this works for
 * Hubble's near-circle and TESS's long ellipse alike. Linear interpolation on
 * the last step; the samples are dense enough that this is good to seconds.
 */
function sweptPeriod(points, fromIndex) {
  let swept = 0;
  for (let i = fromIndex + 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const step = Math.atan2(mag(cross(a, b)), a.x * b.x + a.y * b.y + a.z * b.z);
    if (swept + step >= 2 * Math.PI) {
      const f = (2 * Math.PI - swept) / step;
      const t0 = Date.parse(a.t);
      const t1 = Date.parse(b.t);
      return { ms: t0 + f * (t1 - t0) - Date.parse(points[fromIndex].t), end: i };
    }
    swept += step;
  }
  return null;
}

/**
 * @param {Array<{t:string,x:number,y:number,z:number}>} points  ecliptic J2000, km
 * @param {Date} at  the moment the figures describe
 * @returns {{periodMinutes:number, perigeeKm:number, apogeeKm:number,
 *            inclinationDeg:number} | null}  radii are geocentric
 */
export function orbitFigures(points, at) {
  if (points.length < 3) return null;
  const target = at.getTime();
  let from = 0;
  for (let i = 0; i < points.length; i++) {
    if (Date.parse(points[i].t) <= target) from = i;
  }
  // Measure the revolution that starts at `at`; if the arc ends too soon for
  // that, the latest whole revolution it does contain.
  let start = from;
  let rev = sweptPeriod(points, start);
  while (!rev && start > 0) rev = sweptPeriod(points, --start);
  if (!rev) return null;
  const lap = points.slice(start, rev.end + 1);

  // Orbit normal: mean of r_i × r_{i+1} over the lap, then into the equatorial
  // frame, where inclination is conventionally quoted.
  const n = { x: 0, y: 0, z: 0 };
  for (let i = 1; i < lap.length; i++) {
    const c = cross(lap[i - 1], lap[i]);
    n.x += c.x; n.y += c.y; n.z += c.z;
  }
  const len = mag(n);
  const nzEq = (Math.sin(OBLIQUITY_J2000) * n.y + Math.cos(OBLIQUITY_J2000) * n.z) / len;

  const radii = lap.map(mag);
  return {
    periodMinutes: rev.ms / 60000,
    perigeeKm: Math.min(...radii),
    apogeeKm: Math.max(...radii),
    inclinationDeg: Math.acos(Math.max(-1, Math.min(1, nzEq))) * DEG,
  };
}

/** Catmull-Rom position at time `t` (ms) inside a sampled series, or null outside it. */
export function positionAt(points, t) {
  if (!points || points.length < 2) return null;
  const times = points.map((p) => Date.parse(p.t));
  if (t < times[0] || t > times.at(-1)) return null;
  let i = 0;
  while (i < times.length - 2 && times[i + 1] < t) i++;
  const span = times[i + 1] - times[i];
  if (!span) return { t: new Date(t).toISOString(), x: points[i].x, y: points[i].y, z: points[i].z };
  const p0 = points[Math.max(0, i - 1)];
  const p1 = points[i];
  const p2 = points[i + 1];
  const p3 = points[Math.min(points.length - 1, i + 2)];
  const u = (t - times[i]) / span;
  const cr = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * u
    + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
  return {
    t: new Date(t).toISOString(),
    x: cr(p0.x, p1.x, p2.x, p3.x),
    y: cr(p0.y, p1.y, p2.y, p3.y),
    z: cr(p0.z, p1.z, p2.z, p3.z),
  };
}

/** Round a series to 0.1 km: far finer than any source here, and half the file size. */
export function compact(points) {
  const r = (v) => Math.round(v * 10) / 10;
  return points.map((p) => ({ t: p.t, x: r(p.x), y: r(p.y), z: r(p.z) }));
}
