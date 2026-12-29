/**
 * Orbits from published two-line elements, for spacecraft JPL Horizons does not
 * carry. Fermi is the case that needs it: Horizons has no ephemeris for it at
 * all (lookup for "fermi" finds only an asteroid), so its position comes from
 * the US Space Force elements CelesTrak republishes, propagated with SGP4.
 *
 * Runs in CI only, like the Horizons client (invariant 1). CelesTrak updates
 * every two hours, gives each update once per address, and firewalls clients
 * that keep asking. Refreshes are 30 minutes apart, so the elements travel in
 * the snapshot and are used again until they are two hours old (`heldElements`).
 *
 * FRAME. SGP4 returns TEME: Earth's true equator of date, with an equinox that
 * is neither true nor J2000. Everything else on this page is ecliptic J2000
 * (invariant 3), so the output is carried there in two steps:
 *   TEME -> mean equator/equinox of J2000   undo precession since J2000
 *   J2000 equatorial -> J2000 ecliptic      tilt by the obliquity
 * Nutation and the equation of the equinoxes are left out. Together they are
 * under ~20 arcseconds, about 0.7 km at Fermi's 6,900 km orbit radius — well
 * inside the error of the elements themselves (a kilometre or more after a day).
 * Precession is not optional: 0.37 degrees by 2026, about 45 km at that radius.
 *
 * Checked against Horizons by running Hubble's own elements through this code
 * and comparing with Horizons' Hubble ephemeris: scripts/check-tle-frame.mjs.
 */
import { json2satrec, propagate } from 'satellite.js';

const CELESTRAK = 'https://celestrak.org/NORAD/elements/gp.php';

const DEG = Math.PI / 180;
const ARCSEC = DEG / 3600;
const OBLIQUITY_J2000 = 23.4392911 * DEG; // IAU 2006, same constant the scenes use

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Latest general-perturbation elements for one NORAD catalogue number, as OMM JSON.
 *
 * Judged by the body, not the status code. Seen live 2026-12-08: CelesTrak
 * answered a repeat request for unchanged elements with HTTP 500 *and* a
 * complete, valid JSON body — its way of discouraging re-downloads (it asks
 * clients not to fetch unchanged data more than every two hours). We now wait
 * that long, but runners share addresses, so it can still happen. Conversely it
 * can answer 200 with a plain-text sentence ("No GP data found") instead of JSON.
 */
export async function fetchElements(catnr, { attempts = 3 } = {}) {
  const url = `${CELESTRAK}?CATNR=${catnr}&FORMAT=JSON`;
  let last = '';
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
      const text = await res.text();
      let rows = null;
      try { rows = JSON.parse(text); } catch { /* not JSON: judged below */ }
      const omm = Array.isArray(rows) ? rows.find((r) => String(r?.NORAD_CAT_ID) === String(catnr)) : null;
      if (omm?.EPOCH && omm?.MEAN_MOTION) {
        if (!res.ok) console.warn(`  CelesTrak HTTP ${res.status} for ${catnr}, but the body holds valid elements — using them`);
        return omm;
      }
      last = `HTTP ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 160)}`;
      // A clean 2xx/4xx answer without elements will not change on retry.
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      last = err.message; // network failure: worth a retry
    }
    if (i < attempts - 1) await sleep(500 * 2 ** i);
  }
  throw new Error(`CelesTrak gave no elements for ${catnr} (${last})`);
}

const ELEMENTS_LAST = 2 * 3600000;

/** The elements in a snapshot's body, if CelesTrak can't have newer ones yet; else null. */
export function heldElements(body, catnr, now = new Date()) {
  const age = now.getTime() - Date.parse(body?.elementsFetchedAt);
  const omm = body?.elements;
  if (!(age >= 0 && age < ELEMENTS_LAST) || String(omm?.NORAD_CAT_ID) !== String(catnr)) return null;
  return omm.EPOCH && omm.MEAN_MOTION ? { omm, fetchedAt: body.elementsFetchedAt } : null;
}

/**
 * IAU 1976 precession, J2000 -> mean of date, as a 3x3 row-major matrix.
 * (Lieske et al. 1977; the angles are the standard ζ, z, θ series.)
 */
function precessionMatrix(date) {
  const T = (date.getTime() / 86400000 + 2440587.5 - 2451545.0) / 36525;
  const zeta = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T ** 3) * ARCSEC;
  const z = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T ** 3) * ARCSEC;
  const theta = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T ** 3) * ARCSEC;
  const cz = Math.cos(zeta), sz = Math.sin(zeta);
  const cZ = Math.cos(z), sZ = Math.sin(z);
  const ct = Math.cos(theta), st = Math.sin(theta);
  // P = Rz(-z) · Ry(theta) · Rz(-zeta)
  return [
    [cZ * ct * cz - sZ * sz, -cZ * ct * sz - sZ * cz, -cZ * st],
    [sZ * ct * cz + cZ * sz, -sZ * ct * sz + cZ * cz, -sZ * st],
    [st * cz, -st * sz, ct],
  ];
}

/** TEME position (km) at `date` -> ecliptic J2000 position (km). */
export function temeToEcliptic(p, date) {
  const P = precessionMatrix(date);
  // Mean-of-date -> J2000 is the transpose (P is orthonormal).
  const x = P[0][0] * p.x + P[1][0] * p.y + P[2][0] * p.z;
  const y = P[0][1] * p.x + P[1][1] * p.y + P[2][1] * p.z;
  const z = P[0][2] * p.x + P[1][2] * p.y + P[2][2] * p.z;
  // Equatorial -> ecliptic: rotate about +X by the obliquity.
  const ce = Math.cos(OBLIQUITY_J2000), se = Math.sin(OBLIQUITY_J2000);
  return { x, y: ce * y + se * z, z: -se * y + ce * z };
}

/**
 * Position series in ecliptic J2000, geocentric, km — the same shape the
 * Horizons client returns, so callers treat both sources alike.
 */
export function propagateSeries(omm, { start, stop, stepMinutes }) {
  const rec = json2satrec(omm);
  const points = [];
  for (let t = +new Date(start); t <= +new Date(stop); t += stepMinutes * 60000) {
    const date = new Date(t);
    const pv = propagate(rec, date);
    if (!pv || !pv.position || typeof pv.position !== 'object') {
      throw new Error(`SGP4 failed for ${omm.OBJECT_NAME} at ${date.toISOString()} (error ${rec.error})`);
    }
    points.push({ t: date.toISOString(), ...temeToEcliptic(pv.position, date) });
  }
  return points;
}
