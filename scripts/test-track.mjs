#!/usr/bin/env node
/**
 * Offline test of the page's interpolation (src/scene/track.js), against an
 * analytic two-body orbit sampled the way fetch-telescopes.mjs samples the
 * real ones: a dense arc, then a coarser look-ahead starting one step after it.
 *
 * Kepler orbits are the truth here only for the interpolator — the error of
 * reading between samples is a property of the samples' spacing and the
 * orbit's curvature, not of perturbations the real ephemeris carries. The
 * shapes are Hubble's (low, circular, 3 → 5 minute steps) and Chandra's (highly
 * eccentric, 15-minute steps, worst at perigee).
 *
 * Guards: the 3/5-minute join (uniform Catmull-Rom put Hubble ~70 km off with a
 * 10% speed error there), and the time-lapse stopping short of the last
 * interval (safeEnd), where Catmull-Rom was ~170 km off.
 */
import { Track } from '../src/scene/track.js';

const MU = 398600.4418; // km^3/s^2
const MIN = 60000;

/** Position (km) on a Kepler orbit at `ms`. Inclined 28.5° so all three axes move. */
function kepler({ a, e, inc = 28.5, t0 = 0 }) {
  const n = Math.sqrt(MU / a ** 3); // rad/s
  const ci = Math.cos((inc * Math.PI) / 180);
  const si = Math.sin((inc * Math.PI) / 180);
  return (ms) => {
    const M = n * ((ms - t0) / 1000);
    let E = M;
    for (let k = 0; k < 30; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    const x = a * (Math.cos(E) - e);
    const y = a * Math.sqrt(1 - e * e) * Math.sin(E);
    return { x, y: y * ci, z: y * si };
  };
}

const iso = (ms) => new Date(ms).toISOString();

/** The fetcher's layout: arc every `step` min over [0, arcH], look-ahead every `ahead` min after. */
function sampled(orbit, { step, arcH, ahead, totalH }) {
  const arc = [];
  for (let t = 0; t <= arcH * 3600000; t += step * MIN) arc.push({ t: iso(t), ...orbit(t) });
  const from = Date.parse(arc.at(-1).t) + ahead * MIN;
  const xyz = [];
  for (let t = from; t <= totalH * 3600000; t += ahead * MIN) {
    const p = orbit(t);
    xyz.push(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z * 10) / 10);
  }
  return { arc, lookahead: { start: iso(from), stepMinutes: ahead, xyz } };
}

/** The previous interpolator: uniform Catmull-Rom, end points repeated. */
class CatmullRom extends Track {
  velocityAt() { return false; }
  at(ms, out) {
    const { t, p } = this;
    if (!(ms >= this.start && ms <= this.end) || t.length < 2) return false;
    let lo = 0, hi = t.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= ms) lo = mid; else hi = mid; }
    const p0 = p[Math.max(0, lo - 1)], p1 = p[lo], p2 = p[hi], p3 = p[Math.min(p.length - 1, hi + 1)];
    const u = (ms - t[lo]) / (t[hi] - t[lo]);
    const u2 = u * u, u3 = u2 * u;
    const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
    out.set(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y), f(p0.z, p1.z, p2.z, p3.z));
    return true;
  }
}

/** Worst position error (km) and analytic speed error (%) over [from, to]. */
function worst(track, orbit, from, to) {
  let pos = 0;
  let spd = 0;
  const q = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
  const v = { ...q };
  for (let ms = from; ms <= to; ms += 15000) {
    if (!track.at(ms, q)) continue;
    const truth = orbit(ms);
    pos = Math.max(pos, Math.hypot(q.x - truth.x, q.y - truth.y, q.z - truth.z));
    if (track.velocityAt(ms, v)) {
      const gotV = Math.hypot(v.x, v.y, v.z) * 1000;
      const ta = orbit(ms - 1000), tb = orbit(ms + 1000);
      const vt = Math.hypot(tb.x - ta.x, tb.y - ta.y, tb.z - ta.z) / 2;
      spd = Math.max(spd, (Math.abs(gotV - vt) / vt) * 100);
    } else if (track.at(ms - 5000, v)) {
      const a = { ...q }, b = { ...q };
      if (track.at(ms - 5000, a) && track.at(ms + 5000, b)) {
        const gotV = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 10;
        const ta = orbit(ms - 5000), tb = orbit(ms + 5000);
        const vt = Math.hypot(tb.x - ta.x, tb.y - ta.y, tb.z - ta.z) / 10;
        spd = Math.max(spd, (Math.abs(gotV - vt) / vt) * 100);
      }
    }
  }
  return { pos, spd };
}

const cases = [];
const fmt = (r) => `${r.pos.toFixed(1)} km, ${r.spd.toFixed(2)}% speed`;

// Hubble: 535 km circular-ish; arc 3 min for 26 h, look-ahead 5 min to 16 days.
{
  const orbit = kepler({ a: 6371 + 535, e: 0.0003 });
  const s = sampled(orbit, { step: 3, arcH: 26, ahead: 5, totalH: 16 * 24 });
  const tr = new Track(s.arc, s.lookahead);
  const old = new CatmullRom(s.arc, s.lookahead);
  const join = Date.parse(s.arc.at(-1).t);
  const seam = [join - 15 * MIN, join + 15 * MIN];
  const tail = [tr.safeEnd - 30 * MIN, tr.safeEnd];
  const inner = [6 * 3600000, 8 * 3600000];
  cases.push(['Hubble interior (3 min)', worst(tr, orbit, ...inner), 1, 0.1]);
  cases.push(['Hubble 3/5-minute join', worst(tr, orbit, ...seam), 2, 0.2, worst(old, orbit, ...seam)]);
  cases.push(['Hubble, time-lapse end', worst(tr, orbit, ...tail), 2, 0.2, worst(old, orbit, tail[0], tr.end)]);
  cases.push(['Hubble exact endpoints (analytic velocity)', worst(tr, orbit, tr.start, tr.start + 60000), 1, 0.15]);
}

// Chandra: ~16,000 x 133,000 km radius — a sharper perigee than the real one —
// at its 15-minute step. At 30 minutes this was 45 km and 1.1%; at 20, 7 km.
{
  const rp = 16000, ra = 133000;
  const a = (rp + ra) / 2, e = (ra - rp) / (ra + rp);
  const orbit = kepler({ a, e });
  const period = 2 * Math.PI * Math.sqrt(a ** 3 / MU) * 1000;
  const s = sampled(orbit, { step: 15, arcH: 138, ahead: 15, totalH: 16 * 24 });
  const tr = new Track(s.arc, s.lookahead);
  const perigee = [period - 3 * 3600000, period + 3 * 3600000];
  cases.push(['Chandra perigee (15 min)', worst(tr, orbit, ...perigee), 5, 0.5]);
}

// The Moon: arc only, 12-hour steps, at perigee where it moves fastest.
{
  const orbit = kepler({ a: 384400, e: 0.0549, inc: 5.1 });
  const arc = [];
  for (let t = 0; t <= 60 * 86400000; t += 720 * MIN) arc.push({ t: iso(t), ...orbit(t) });
  const period = 2 * Math.PI * Math.sqrt(384400 ** 3 / MU) * 1000;
  cases.push(['Moon perigee (12 h)', worst(new Track(arc), orbit, period - 86400000, period + 86400000), 1, 0.1]);
}

let failed = 0;
for (const [name, got, maxKm, maxPct, before] of cases) {
  const ok = got.pos <= maxKm && got.spd <= maxPct;
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${name}: ${fmt(got)}  (limit ${maxKm} km, ${maxPct}%)`
    + (before ? `  — uniform Catmull-Rom: ${fmt(before)}` : ''));
}
console.log(failed ? `\nFAIL — ${failed} of ${cases.length}` : `\nPASS — ${cases.length} cases`);
process.exit(failed ? 1 : 0);
