#!/usr/bin/env node
/**
 * Offline unit tests for scripts/lib/orbit.mjs: orbitFigures() against an
 * analytic eccentric inclined orbit in ecliptic J2000, and positionAt()
 * interpolation and degenerate-input guards.
 */
import { orbitFigures, positionAt, compact } from './lib/orbit.mjs';

const MU = 398600.4418;
const DEG = Math.PI / 180;
const OBL = 23.4392911 * DEG;

let failed = 0;
let checks = 0;
const check = (name, ok, got = '') => {
  checks += 1;
  if (ok) return;
  failed += 1;
  console.error(`  ✗ ${name}${got === '' ? '' : ` — got ${got}`}`);
};
const close = (name, got, want, tol) => check(`${name} (~${want} ± ${tol})`, Math.abs(got - want) <= tol, got?.toFixed?.(3) ?? got);

/** Equatorial Kepler orbit rotated into Ecliptic J2000 (the fetcher's frame). */
function sampleOrbit({ rp, ra, incEqDeg, stepMin, laps = 2 }) {
  const a = (rp + ra) / 2;
  const e = (ra - rp) / (ra + rp);
  const periodMs = 2 * Math.PI * Math.sqrt(a ** 3 / MU) * 1000;
  const n = (2 * Math.PI) / periodMs;
  const ci = Math.cos(incEqDeg * DEG), si = Math.sin(incEqDeg * DEG);
  const co = Math.cos(OBL), so = Math.sin(OBL);
  const pts = [];
  for (let ms = 0; ms <= periodMs * laps; ms += stepMin * 60000) {
    const M = n * ms;
    let E = M;
    for (let k = 0; k < 25; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    const xEq = a * (Math.cos(E) - e);
    const yOrb = a * Math.sqrt(1 - e * e) * Math.sin(E);
    const yEq = yOrb * ci;
    const zEq = yOrb * si;
    // Equatorial -> Ecliptic J2000 (rotate by -OBL about X)
    const yEcl = co * yEq + so * zEq;
    const zEcl = -so * yEq + co * zEq;
    pts.push({ t: new Date(ms).toISOString(), x: xEq, y: yEcl, z: zEcl });
  }
  return { pts, periodMin: periodMs / 60000 };
}

// Hubble-like LEO (28.5° equatorial inclination)
{
  const { pts, periodMin } = sampleOrbit({ rp: 6900, ra: 6920, incEqDeg: 28.5, stepMin: 3 });
  const fig = orbitFigures(pts, new Date(0));
  close('LEO period (min)', fig.periodMinutes, periodMin, 0.05);
  close('LEO perigee (km)', fig.perigeeKm, 6900, 1);
  close('LEO apogee (km)', fig.apogeeKm, 6920, 1);
  close('LEO inclination (deg)', fig.inclinationDeg, 28.5, 0.05);
}

// Eccentric Chandra-like orbit (60° equatorial inclination)
{
  const { pts, periodMin } = sampleOrbit({ rp: 20000, ra: 130000, incEqDeg: 60, stepMin: 15 });
  const fig = orbitFigures(pts, new Date(pts.at(-1).t)); // falls back to latest full lap
  close('HEO period (min)', fig.periodMinutes, periodMin, 1);
  close('HEO perigee (km)', fig.perigeeKm, 20000, 30);
  close('HEO apogee (km)', fig.apogeeKm, 130000, 30);
  close('HEO inclination (deg)', fig.inclinationDeg, 60, 0.1);
}

// Edge cases
check('orbitFigures(<3 pts) -> null', orbitFigures([], new Date()) === null);
check('positionAt(empty) -> null', positionAt([], 0) === null);
check('positionAt(1 pt) -> null', positionAt([{ t: '2026-01-01T00:00:00Z', x: 1, y: 2, z: 3 }], Date.parse('2026-01-01T00:00:00Z')) === null);
{
  const dup = [
    { t: '2026-01-01T00:00:00Z', x: 10, y: 20, z: 30 },
    { t: '2026-01-01T00:00:00Z', x: 10, y: 20, z: 30 },
  ];
  const p = positionAt(dup, Date.parse('2026-01-01T00:00:00Z'));
  check('positionAt(duplicate timestamp) is finite', p && p.x === 10 && p.y === 20 && p.z === 30, JSON.stringify(p));
}
{
  const c = compact([{ t: '2026-01-01T00:00:00Z', x: 1.234, y: -5.678, z: 0.04 }]);
  check('compact rounds to 0.1 km', c[0].x === 1.2 && c[0].y === -5.7 && c[0].z === 0, JSON.stringify(c[0]));
}

console.log(failed ? `\nFAILED ${failed} of ${checks}` : `PASS — ${checks} checks`);
process.exit(failed ? 1 : 0);
