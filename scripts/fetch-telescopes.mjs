/**
 * Fetches JWST, Roman and Euclid trajectories and the Sun vector from JPL Horizons,
 * plus the Earth-orbiting observatories (Hubble, Chandra, TESS from Horizons;
 * Fermi from CelesTrak elements, which Horizons does not carry), and writes
 * public/data/telescopes.json.
 *
 * Runs in CI (GitHub Actions), never in the browser: Horizons has no CORS headers
 * and we do not want the client making 4 upstream calls per page view.
 */
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vectors, currentPosition, vectorAt, magnitude, BODIES } from './lib/horizons.mjs';
import { fetchElements, heldElements, propagateSeries } from './lib/tle.mjs';
import { orbitFigures, positionAt, compact } from './lib/orbit.mjs';
import { keepLast, keptPart, lastSnapshot } from './lib/published.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'public/data/telescopes.json');

const DAY = 86400000;

/**
 * Roman's L2 orbit insertion burn: 9 a.m. EST, 8 December 2026 (NASA's Roman
 * blog, 11 December 2026). A date, because distance can't tell: its orbit
 * swings between about 300,000 and 770,000 km from L2, so "within 400,000 km"
 * read as arrived in early December and cruising again two weeks later.
 */
const ROMAN_AT_L2 = Date.parse('2026-12-08T14:00:00Z');

/**
 * Sun-Earth L2 sits on the anti-Sun line at ~1.0004% of the Sun's distance.
 *   r/R = (m_earth+moon / 3 m_sun)^(1/3) = 0.0100038
 * Computing it from the live Sun range (rather than hardcoding 1.5e6 km) keeps
 * L2 correct as Earth moves between perihelion and aphelion.
 */
const L2_RATIO = 0.0100038;

/**
 * The Earth-orbiting observatories. Each arc is dense enough to interpolate the
 * live position from, and long enough to survive a few missed refreshes: the
 * page moves each craft along its arc by wall-clock time, so a 95-minute orbit
 * isn't frozen at wherever it was when CI last ran.
 *   back/ahead  hours either side of now; at least one full revolution each way
 *   step        Hubble and Fermi lap Earth in ~95 min — 3-minute samples
 *
 * `lookahead` continues each path to LOOKAHEAD_HOURS for the page's time-lapse,
 * which plays all four forward on one clock — far enough for TESS to complete a
 * ~13-day orbit. The page reads between samples with fourth-order tangents
 * (src/scene/track.js), and the steps are what that needs: Hubble and Fermi
 * under 1 km at 5 minutes; Chandra's perigee is the sharpest turn here, 45 km
 * and 1% of speed off at 30-minute samples, ~2 km at 15 (`npm run test:track`).
 */
const LOOKAHEAD_HOURS = 16 * 24;
const NEAR_EARTH = {
  hubble: { source: 'horizons', back: 2, ahead: 26, step: 3, lookahead: 5 },
  fermi: { source: 'celestrak', norad: 33053, label: 'Fermi Gamma-ray Space Telescope', back: 2, ahead: 26, step: 3, lookahead: 5 },
  chandra: { source: 'horizons', back: 66, ahead: 72, step: 15, lookahead: 15 },
  // TESS's dense arc already reaches the look-ahead horizon.
  tess: { source: 'horizons', back: 16 * 24, ahead: LOOKAHEAD_HOURS, step: 180 },
};

/**
 * The Moon, for the 3D view. A lap behind and one ahead, so its whole path can
 * be drawn and it stays on its ephemeris through the time-lapse and through a
 * snapshot that has gone stale. 12-hour samples interpolate to well under a
 * kilometre (`npm run test:track`).
 */
const MOON = { back: 28 * DAY, ahead: 32 * DAY, step: '12h' };

async function moonBody(now) {
  const { points } = await vectors(BODIES.moon.id, {
    start: new Date(now.getTime() - MOON.back), stop: new Date(now.getTime() + MOON.ahead), step: MOON.step,
  });
  return { label: BODIES.moon.label, naifId: BODIES.moon.id, radiusKm: 1737.4, arc: compact(points) };
}

/**
 * The look-ahead as { start, stepMinutes, xyz } — a flat, 0.1 km-rounded list
 * rather than an object per sample. Hubble alone is ~4,600 samples over 16
 * days, and the per-sample timestamp would be most of the file.
 */
function packLookahead(points, stepMinutes) {
  const xyz = [];
  for (const p of points) xyz.push(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z * 10) / 10);
  return { start: points[0].t, stepMinutes, xyz };
}

async function nearEarthBody(key, spec, now) {
  const minute = Math.floor(now.getTime() / 60000) * 60000;
  const start = new Date(minute - spec.back * 3600000);
  const stop = new Date(minute + spec.ahead * 3600000);

  let points;
  let omm = null; // Fermi's elements, reused for the look-ahead: one CelesTrak request per run
  let coverage = null;
  let extra = {};
  if (spec.source === 'horizons') {
    const res = await vectors(BODIES[key].id, { start, stop, step: `${spec.step}m`, precise: true });
    points = res.points;
    coverage = res.coverage;
    extra = { naifId: BODIES[key].id, arcClamped: res.clamped };
  } else {
    const held = heldElements((await lastSnapshot(OUT, 'bodies'))?.bodies[key], spec.norad, now);
    omm = held?.omm ?? await fetchElements(spec.norad);
    points = propagateSeries(omm, { start, stop, stepMinutes: spec.step });
    // The age of the elements is the honest error bar on a TLE position.
    extra = {
      noradId: String(spec.norad), elementsEpoch: `${omm.EPOCH}Z`,
      // For the next run to use again (heldElements); the page doesn't read them.
      elementsFetchedAt: held?.fetchedAt ?? now.toISOString(), elements: omm,
    };
  }

  // Look-ahead for the time-lapse. Best effort: without it the body still has
  // its real-time arc, and the page just ends the time-lapse sooner.
  let lookahead = null;
  if (spec.lookahead) {
    const step = spec.lookahead;
    // First sample one step after the dense arc's last, on the same grid.
    const from = new Date(Date.parse(points.at(-1).t) + step * 60000);
    const to = new Date(minute + LOOKAHEAD_HOURS * 3600000);
    try {
      const ahead = spec.source === 'horizons'
        ? (await vectors(BODIES[key].id, { start: from, stop: to, step: `${step}m`, precise: true })).points
        : propagateSeries(omm, { start: from, stop: to, stepMinutes: step });
      // Uniform spacing is what lets the page rebuild timestamps from the step.
      const uniform = ahead.every((p, i) => i === 0
        || Date.parse(p.t) - Date.parse(ahead[i - 1].t) === step * 60000);
      if (ahead.length > 1 && uniform) lookahead = packLookahead(ahead, step);
      else console.warn(`  ${key} look-ahead not uniform, skipped`);
    } catch (err) {
      console.warn(`  ${key} look-ahead skipped: ${err.message}`);
    }
  }

  const position = positionAt(points, now.getTime()) ?? points[0];
  return {
    label: spec.label ?? BODIES[key].label,
    source: spec.source,
    ...extra,
    position,
    rangeFromEarth: magnitude(position),
    orbit: orbitFigures(points, now),
    arc: compact(points),
    ...(lookahead ? { lookahead } : {}),
    ...(coverage ? { coverage } : {}),
  };
}

function l2From(sun) {
  const r = magnitude(sun);
  const d = r * L2_RATIO;
  // L2 lies opposite the Sun as seen from Earth
  return { x: (-sun.x / r) * d, y: (-sun.y / r) * d, z: (-sun.z / r) * d, distance: d };
}

async function main() {
  const now = new Date();

  // --- Trajectory arcs -------------------------------------------------------
  // JWST and Euclid: 10 months back + 3 forward shows a full ~6-month halo
  // loop and where each is heading. Roman: from launch to wherever its short
  // arc currently ends.
  const [jwstArc, romanArc, euclidArc, sunArc] = await Promise.all([
    vectors(BODIES.jwst.id, {
      start: new Date(now.getTime() - 300 * DAY),
      stop: new Date(now.getTime() + 90 * DAY),
      step: '5d',
    }),
    vectors(BODIES.roman.id, {
      start: new Date('2026-08-30T12:30:00Z'), // just after liftoff; clamp handles the rest
      stop: new Date(now.getTime() + 120 * DAY),
      step: '1d',
    }),
    vectors(BODIES.euclid.id, {
      start: new Date(now.getTime() - 300 * DAY),
      stop: new Date(now.getTime() + 90 * DAY),
      step: '5d',
    }),
    vectors(BODIES.sun.id, {
      start: new Date(now.getTime() - 300 * DAY),
      stop: new Date(now.getTime() + 90 * DAY),
      step: '5d',
    }),
  ]);

  // --- Current positions -----------------------------------------------------
  const [jwstNow, romanNow, euclidNow, sunNow] = await Promise.all([
    currentPosition(BODIES.jwst.id),
    currentPosition(BODIES.roman.id),
    currentPosition(BODIES.euclid.id),
    currentPosition(BODIES.sun.id),
  ]);

  // Earth-orbiting observatories. One failing (CelesTrak throttling, a Horizons
  // hiccup on one target) must not throw away every telescope: that body comes
  // from the last snapshot instead. Its positions carry their own times and run
  // 16 days ahead, so an older one is still right. With none to keep it is left
  // out, and its panel shows its empty state.
  const nearKeys = Object.keys(NEAR_EARTH);
  const near = await Promise.allSettled(nearKeys.map((k) => nearEarthBody(k, NEAR_EARTH[k], now)));
  const nearBodies = {};
  near.forEach((r, i) => {
    if (r.status === 'fulfilled') nearBodies[nearKeys[i]] = r.value;
    else console.warn(`  ${nearKeys[i]} failed: ${r.reason?.message ?? r.reason}`);
  });

  // Scenery, not a telescope: without it the page draws the Moon's distance as
  // a ring, so its failure must not cost the snapshot.
  let moon = await moonBody(now).catch((err) => {
    console.warn(`  moon failed: ${err.message}`);
    return null;
  });

  const lost = nearKeys.filter((k) => !nearBodies[k]);
  if (lost.length || !moon) {
    const last = await lastSnapshot(OUT, 'bodies');
    for (const k of lost) {
      const body = last && keptPart(last.bodies[k], last);
      if (body) nearBodies[k] = body;
    }
    // The Moon only while its arc reaches now: past that the page draws the ring.
    if (!moon && last?.moon && positionAt(last.moon.arc, now.getTime())) moon = keptPart(last.moon, last);
  }

  const l2 = l2From(sunNow);
  const romanRange = magnitude(romanNow);
  const jwstRange = magnitude(jwstNow);

  // Distance from each observatory to the L2 point right now.
  const toL2 = (p, at = l2) => Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z);
  // Roman's short arc can end inside currentPosition's window, which then
  // reads one minute-resolution sample (at now, or at the arc's last minute,
  // flagged stale) instead of the daily one the Sun came from. Measure Roman
  // against L2 at its own sample's minute: L2 moves ~1° a day, so a midnight
  // Sun is up to ~13,000 km of drift off, and a stale sample weeks off.
  const romanL2 = romanNow.t !== sunNow.t ? l2From(await vectorAt(BODIES.sun.id, romanNow.t)) : l2;

  const payload = {
    generatedAt: now.toISOString(),
    frame: 'Ecliptic of J2000.0, geocentric (Horizons CENTER=500@399)',
    units: 'km',
    sun: { ...sunNow, distance: magnitude(sunNow) },
    l2,
    bodies: {
      jwst: {
        label: BODIES.jwst.label,
        naifId: BODIES.jwst.id,
        position: jwstNow,
        rangeFromEarth: jwstRange,
        rangeFromL2: toL2(jwstNow),
        phase: 'operational',
        arc: jwstArc.points,
        coverage: jwstArc.coverage,
      },
      roman: {
        label: BODIES.roman.label,
        naifId: BODIES.roman.id,
        position: romanNow,
        rangeFromEarth: romanRange,
        rangeFromL2: toL2(romanNow, romanL2),
        // L2's distance at the position's moment, for "still to travel".
        l2Distance: romanL2.distance,
        phase: Date.parse(romanNow.t) >= ROMAN_AT_L2 ? 'operational' : 'cruise',
        cruiseProgress: Math.min(1, romanRange / romanL2.distance),
        arc: romanArc.points,
        coverage: romanArc.coverage,
        // Surfaced so the UI can warn instead of silently drawing a stale arc.
        arcClamped: romanArc.clamped,
      },
      euclid: {
        label: BODIES.euclid.label,
        naifId: BODIES.euclid.id,
        position: euclidNow,
        rangeFromEarth: magnitude(euclidNow),
        rangeFromL2: toL2(euclidNow),
        phase: 'operational',
        arc: euclidArc.points,
        coverage: euclidArc.coverage,
      },
      ...nearBodies,
    },
    sunArc: sunArc.points,
    ...(moon ? { moon } : {}),
  };

  await mkdir(dirname(OUT), { recursive: true });
  // Compact: the near-Earth arcs are ~1,500 samples, which indented JSON
  // nearly triples for no reader's benefit.
  await writeFile(OUT, JSON.stringify(payload));

  console.log(
    `telescopes.json written\n` +
    `  JWST  ${(jwstRange / 1e6).toFixed(4)}M km from Earth, ${(toL2(jwstNow) / 1e3).toFixed(0)}k km from L2, ${jwstArc.points.length} arc pts\n` +
    `  Roman ${(romanRange / 1e6).toFixed(4)}M km from Earth, ${(toL2(romanNow, romanL2) / 1e3).toFixed(0)}k km from L2, ${romanArc.points.length} arc pts` +
    (romanArc.clamped ? ' (arc clamped to available coverage)' : '') +
    (romanNow.stale ? ` (position as of ${romanNow.t}, where the arc ends)` : '') + '\n' +
    `  Euclid ${(magnitude(euclidNow) / 1e6).toFixed(4)}M km from Earth, ${(toL2(euclidNow) / 1e3).toFixed(0)}k km from L2, ${euclidArc.points.length} arc pts\n` +
    `  L2    ${(l2.distance / 1e6).toFixed(4)}M km\n` +
    (moon ? `  Moon  ${(magnitude(positionAt(moon.arc, now.getTime())) / 1e3).toFixed(1)}k km from Earth, ${moon.arc.length} arc pts${moon.keptFrom ? ` (kept, from ${moon.keptFrom})` : ''}\n` : '') +
    Object.entries(nearBodies).map(([k, b]) => `  ${k.padEnd(7)} ${(b.rangeFromEarth / 1e3).toFixed(1)}k km from Earth's centre, `
      + `period ${b.orbit?.periodMinutes.toFixed(1)} min, perigee ${b.orbit?.perigeeKm.toFixed(0)} km, `
      + `apogee ${b.orbit?.apogeeKm.toFixed(0)} km, incl ${b.orbit?.inclinationDeg.toFixed(2)}°, ${b.arc.length} arc pts`
      + (b.keptFrom ? ` (kept, from ${b.keptFrom})` : '')
      + (b.lookahead ? ` + ${b.lookahead.xyz.length / 3} look-ahead to `
        + new Date(Date.parse(b.lookahead.start) + (b.lookahead.xyz.length / 3 - 1) * b.lookahead.stepMinutes * 60000).toISOString().slice(0, 16) : '')).join('\n'),
  );
}

main().catch(async (err) => {
  console.error('fetch-telescopes failed:', err.message);
  console.error(`  ${await keepLast(OUT, 'bodies')}`);
  process.exit(1);
});
