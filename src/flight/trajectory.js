/**
 * Where everything is between the published events.
 *
 * LL2 says when a stage cut off, separated, relit and landed; nobody publishes
 * how high or how fast it was, so this works that out: a point mass over a round
 * Earth, pushed by the published thrust, held back by air, steered so that each
 * event falls on its published second. The page calls every number from here
 * computed, never telemetry (CLAUDE.md, invariant 7).
 *
 * Simplifications, all stated on the page: the path stays in one plane, Earth
 * does not turn under it, dry masses are estimates (SpaceX publishes none), and
 * the first orbit is taken as circular at PARKING_KM unless the flight's own
 * description gives an altitude.
 *
 * Metres, seconds, kilograms. State is [h, phi, vr, vt]: height, angle travelled
 * round Earth from the pad, and speed up and along.
 */
export const EARTH_R = 6371000;
const MU = 3.986004418e14;
const G0 = 9.80665;
export const PARKING_KM = 200;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a || 1e-9), 0, 1); return t * t * (3 - 2 * t); };

/* ------------------------------------------------------------------ *
 * Air: US Standard Atmosphere 1976, log-linear between table rows
 * ------------------------------------------------------------------ */

const AIR = [ // km, density kg/m³, pressure Pa
  [0, 1.225, 101325], [5, 0.7364, 54048], [11, 0.3648, 22700], [20, 0.0889, 5529], [32, 0.01356, 889],
  [47, 1.428e-3, 111], [60, 3.1e-4, 21.96], [80, 1.846e-5, 1.052], [100, 5.6e-7, 0.032], [130, 8.2e-9, 1.25e-3],
];
function air(h, col) {
  const km = Math.max(0, h / 1000);
  for (let i = 1; i < AIR.length; i++) {
    if (km <= AIR[i][0]) {
      const f = (km - AIR[i - 1][0]) / (AIR[i][0] - AIR[i - 1][0]);
      return Math.exp(lerp(Math.log(AIR[i - 1][col]), Math.log(AIR[i][col]), f));
    }
  }
  return 0;
}
export const density = (h) => air(h, 1);
/** Fraction of sea-level pressure: what shapes an exhaust plume. */
export const pressureRatio = (h) => air(h, 2) / 101325;

/* ------------------------------------------------------------------ *
 * The rockets
 *
 * Published by SpaceX: liftoff mass (Falcon), thrust, propellant (Starship).
 * Estimates: dry masses, Falcon propellant, specific impulse, drag.
 * ------------------------------------------------------------------ */

const TF = 9806.65; // newtons in a tonne-force
export const VEHICLES = {
  falcon9: {
    mass: 549054, thrustSL: 7605e3, thrustVac: 8227e3, ispVac: 311,
    radius: 2.6, cd: 0.32, maxG: 4.2, mecoKm: 67,
    upper: { thrust: 981e3, isp: 348 },
    // How its landing burn slows it: 1 is steadily, higher is hard at first.
    booster: { ballistic: 2100, entryDecel: 40, brake: 1.15 },
    // Flying back to the pad costs fuel, so those climbs are flown at less thrust.
    returnPower: 0.96, returnKm: 62,
  },
  falconheavy: {
    mass: 1420788, thrustSL: 22819e3, thrustVac: 24681e3, ispVac: 311,
    radius: 4.4, cd: 0.4, maxG: 3.6, mecoKm: 62,
    // Both side boosters' share of the thrust; the core throttles down to outlast them.
    sideShare: 2 / 3, coreThrottle: 0.62, sideDropMass: 2 * 42000,
    upper: { thrust: 981e3, isp: 348 },
    booster: { ballistic: 2100, entryDecel: 40, brake: 1.15 },
    returnPower: 0.8, returnKm: 62,
  },
  starship: {
    mass: 5700000, thrustSL: 8240 * TF, thrustVac: 8240 * TF * 1.08, ispVac: 350,
    radius: 4.5, cd: 0.35, maxG: 3, mecoKm: 65,
    upper: { thrust: 1614 * TF, isp: 366 },
    // Thirteen engines to stop the fall, then three to ease it in.
    booster: { ballistic: 2100, entryDecel: 0, brake: 2.6 },
  },
};

/* ------------------------------------------------------------------ *
 * Integration
 * ------------------------------------------------------------------ */

/** A sampled path; `at(t)` interpolates in time from positions and velocities. */
class Track {
  constructor(t0, dt) { this.t0 = t0; this.dt = dt; this.s = []; }
  push(state) { this.s.push(state); }
  get end() { return this.t0 + (this.s.length - 1) * this.dt; }
  get last() { return this.s[this.s.length - 1]; }
  at(t) {
    const f = clamp((t - this.t0) / this.dt, 0, this.s.length - 1);
    const i = Math.min(Math.floor(f), this.s.length - 2);
    if (i < 0) return this.s[0].slice();
    const u = f - i, a = this.s[i], b = this.s[i + 1], d = this.dt;
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    return [
      h00 * a[0] + h10 * d * a[2] + h01 * b[0] + h11 * d * b[2],
      h00 * a[1] + h10 * d * a[3] / (EARTH_R + a[0]) + h01 * b[1] + h11 * d * b[3] / (EARTH_R + b[0]),
      lerp(a[2], b[2], u), lerp(a[3], b[3], u),
    ];
  }
}

/** One midpoint step under gravity plus whatever `push(state, t)` → [up, along] adds. */
function step(s, t, dt, push) {
  const f = (q, tq) => {
    const r = EARTH_R + q[0];
    const [au, aa] = push(q, tq);
    return [q[2], q[3] / r, q[3] * q[3] / r - MU / (r * r) + au, -q[2] * q[3] / r + aa];
  };
  const k1 = f(s, t);
  const mid = s.map((v, i) => v + k1[i] * dt / 2);
  const k2 = f(mid, t + dt / 2);
  return s.map((v, i) => v + k2[i] * dt);
}

function fly(s, t0, t1, dt, push, track = null) {
  const n = Math.max(1, Math.round((t1 - t0) / dt));
  const d = (t1 - t0) / n;
  for (let i = 0; i < n; i++) {
    s = step(s, t0 + i * d, d, push);
    track?.push(s);
  }
  return s;
}

const drag = (ballistic) => ([h, , vr, vt]) => {
  const v = Math.hypot(vr, vt);
  const a = 0.5 * density(h) * v / ballistic;
  return [-a * vr, -a * vt];
};

/** Bisection for `f(x) = 0`, `f` rising or falling once across [a, b]; the nearer end if it never crosses. */
function bisect(f, a, b, n = 40) {
  let fa = f(a);
  const fb = f(b);
  if (fa * fb > 0) return Math.abs(fa) < Math.abs(fb) ? a : b;
  for (let i = 0; i < n; i++) {
    const m = (a + b) / 2;
    const fm = f(m);
    if (fa * fm <= 0) b = m; else { a = m; fa = fm; }
  }
  return (a + b) / 2;
}

/** Damped Newton for a small system, by finite differences. Returns the best point it saw. */
function solve(f, x, scale, { iterations = 40, tolerance = 1e-4 } = {}) {
  const norm = (r) => Math.hypot(...r);
  let r = f(x);
  for (let k = 0; k < iterations && norm(r) > tolerance; k++) {
    const n = x.length;
    const J = r.map(() => new Array(n));
    for (let j = 0; j < n; j++) {
      const y = x.slice();
      y[j] += scale[j] * 1e-4;
      const ry = f(y);
      for (let i = 0; i < n; i++) J[i][j] = (ry[i] - r[i]) / (scale[j] * 1e-4);
    }
    const dx = gauss(J, r);
    if (!dx) break;
    let ok = false;
    for (let damp = 1; damp > 1e-3; damp /= 2) {
      const y = x.map((v, i) => v - damp * dx[i]);
      const ry = f(y);
      if (ry.every(Number.isFinite) && norm(ry) < norm(r)) { x = y; r = ry; ok = true; break; }
    }
    if (!ok) break;
  }
  return { x, residual: norm(r) };
}

function gauss(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let i = 0; i < n; i++) {
      if (i === c) continue;
      const k = M[i][c] / M[c][c];
      for (let j = c; j <= n; j++) M[i][j] -= k * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/* ------------------------------------------------------------------ *
 * Climbing
 * ------------------------------------------------------------------ */

const PITCHOVER = 9; // seconds of straight-up flight before leaning over

/**
 * First-stage flight to cutoff: straight up, a small lean, then a gravity turn
 * (thrust along the path, gravity doing the bending). The lean is whatever puts
 * the first cutoff at `cutoffKm`.
 */
function climb(v, e, cutoffKm, power = 1) {
  const heavy = v.sideShare != null;
  const firstCutoff = heavy ? e.beco : e.meco;
  const area = Math.PI * v.radius ** 2;
  const mdot = v.thrustVac / (v.ispVac * G0);

  const run = (kick, until, record) => {
    const dt = 0.25;
    const track = record ? new Track(0, dt) : null;
    let s = [0, 0, 0, 0];
    let mass = v.mass;
    let leaned = false;
    track?.push(s);
    for (let t = 0; t < until - 1e-6; t += dt) {
      const side = heavy && t < e.beco ? v.sideShare : heavy ? 0 : 1;
      const core = !heavy ? 0 : (1 - v.sideShare) * (t < 25 || t >= e.beco ? 1 : v.coreThrottle);
      // Between the side boosters' cutoff and the drop, the core alone.
      let throttle = side + core;
      // `power`: a booster that has to fly back saves fuel for it on the way up.
      throttle *= lerp(1, power, smoothstep(30, 60, t));
      // Eased off through the thickest air, as every one of them does.
      throttle *= 1 - 0.18 * smoothstep(e.maxq - 22, e.maxq - 10, t) * (1 - smoothstep(e.maxq - 2, e.maxq + 10, t));
      const vac = v.thrustVac * throttle;
      let thrust = vac - (v.thrustVac - v.thrustSL) * throttle * pressureRatio(s[0]);
      const limit = v.maxG * G0 * mass;
      const eased = Math.min(1, limit / thrust);
      thrust *= eased;
      mass -= mdot * throttle * eased * dt;
      if (heavy && t < e.sideSep && t + dt >= e.sideSep) mass -= v.sideDropMass;
      if (!leaned && t >= PITCHOVER) {
        const speed = Math.hypot(s[2], s[3]);
        s = [s[0], s[1], speed * Math.cos(kick), speed * Math.sin(kick)];
        leaned = true;
      }
      const m = mass;
      const push = (q) => {
        const speed = Math.hypot(q[2], q[3]);
        const d = 0.5 * density(q[0]) * speed * speed * v.cd * area;
        const a = (thrust - d) / m;
        return speed < 1 ? [a, 0] : [a * q[2] / speed, a * q[3] / speed];
      };
      s = step(s, t, dt, push);
      if (s[0] < 0) s = [0, s[1], 0, s[3]];
      track?.push(s);
    }
    return { track, state: s, mass };
  };

  const kick = bisect((k) => run(k, firstCutoff).state[0] - cutoffKm * 1000, 0.002, 0.3);
  return run(kick, e.meco, true);
}

/**
 * Second stage into a circular orbit, arriving at the published cutoff. Steering
 * is the textbook optimum, the tangent of the pitch falling steadily; its two
 * constants and the stage's starting mass (nobody publishes payload masses) are
 * solved so that height, climb and speed all come right at that second.
 */
function insert(v, start, e, ignition, targetH) {
  const T = v.upper.thrust;
  const mdot = T / (v.upper.isp * G0);
  const burn = e.seco1 - ignition;
  const r = EARTH_R + targetH;
  const vc = Math.sqrt(MU / r);
  const run = ([a, b, m0], track) => {
    const push = (q, t) => {
      const tau = t - ignition;
      const m = Math.max(m0 - mdot * tau, mdot * 5);
      const acc = Math.min(T / m, 45); // throttled near the end, like the real one
      const tan = a - b * (tau / burn);
      const c = 1 / Math.hypot(1, tan);
      return [acc * tan * c, acc * c];
    };
    return fly(start, ignition, e.seco1, track ? 0.5 : 2, push, track);
  };
  const miss = (x) => {
    const s = run(x);
    return [(s[0] - targetH) / 5e4, s[2] / 200, (s[3] - vc) / 500];
  };
  const m0 = mdot * burn / (1 - Math.exp(-(vc * 1.08 - start[3]) / (v.upper.isp * G0)));
  let best = null;
  for (const guess of [[0.7, 0.8], [0.3, 0.4], [1.2, 1.5], [0, 0]]) {
    const got = solve(miss, [...guess, m0], [1, 1, m0], { tolerance: 1e-5 });
    if (!best || got.residual < best.residual) best = got;
    if (best.residual < 1e-3) break;
  }
  const n = Math.max(1, Math.round(burn / 0.5));
  const track = new Track(ignition, burn / n);
  track.push(start);
  run(best.x, track);
  const [a, b] = best.x;
  track.pitch = (t) => Math.atan(a - b * clamp((t - ignition) / burn, 0, 1));
  track.residual = best.residual;
  return track;
}

/* ------------------------------------------------------------------ *
 * Coming back
 * ------------------------------------------------------------------ */

const LANDING_SPEED = 1.5; // m/s at the deck

/**
 * The landing burn, from wherever the stage is to standing still at (`endH`,
 * `phiL`) at `t1`. Its speed falls as a power of the time left; the power is the
 * one that uses up exactly the height there is, so it never dips below the deck.
 */
function touchdownCurve(from, t0, t1, phiL, endH, track) {
  const T = t1 - t0;
  const n = Math.max(2, Math.round(T / track.dt));
  const v0 = Math.max(-from[2], LANDING_SPEED + 1);
  const drop = Math.max(from[0] - endH, LANDING_SPEED * T + 1);
  const p = clamp(((v0 - LANDING_SPEED) * T) / (drop - LANDING_SPEED * T) - 1, 0.2, 9);
  const w0 = from[3] / EARTH_R;
  const drift = w0 * T / 3; // sideways speed goes as the square of the time left
  for (let i = 1; i <= n; i++) {
    const u = i / n, left = 1 - u;
    const fallen = LANDING_SPEED * T * u + (v0 - LANDING_SPEED) * T * (1 - left ** (p + 1)) / (p + 1);
    track.push([
      endH + drop * (1 - fallen / (LANDING_SPEED * T + (v0 - LANDING_SPEED) * T / (p + 1))),
      from[1] + drift * (1 - left ** 3) + (phiL - from[1] - drift) * u * u * (3 - 2 * u),
      -(LANDING_SPEED + (v0 - LANDING_SPEED) * left ** p),
      (w0 * left * left + (phiL - from[1] - drift) * 6 * u * left / T) * EARTH_R,
    ]);
  }
  return track;
}

/**
 * A booster from separation to touchdown, on the published times.
 *
 * With a boostback burn, its push up and back is solved so the stage comes down
 * on `landAt` (metres downrange) at a height it can stop from in the time the
 * landing burn has. Without one there is nothing to steer with, so the drag is
 * solved instead and it lands where it lands: that is where the ship waits.
 */
function comeBack(v, start, e, sepT, { landAt = null, endH = 0 }) {
  const dt = 0.25;
  const boost = landAt != null;
  const hasEntry = e.entryBurnStart > sepT && e.entryBurnEnd > e.entryBurnStart && e.entryBurnEnd < e.landingBurnStart
    && v.booster.entryDecel > 0;
  const T = e.touchdown - e.landingBurnStart;

  const run = (bu, ba, ballistic, track) => {
    const falling = drag(ballistic);
    const legs = [];
    let t = sepT;
    const leg = (until, push) => { if (until > t) { legs.push([t, until, push]); t = until; } };
    if (boost) {
      leg(e.boostbackStart, falling);
      leg(e.boostbackEnd, (q) => { const d = falling(q); return [d[0] + bu, d[1] + ba]; });
    }
    if (hasEntry) {
      leg(e.entryBurnStart, falling);
      leg(e.entryBurnEnd, (q) => {
        const d = falling(q), s = Math.hypot(q[2], q[3]);
        return [d[0] - v.booster.entryDecel * q[2] / s, d[1] - v.booster.entryDecel * q[3] / s];
      });
    }
    leg(e.landingBurnStart, falling);
    let s = start;
    for (const [a, b, push] of legs) s = fly(s, a, b, track ? dt : 0.5, push, track);
    return s;
  };
  // How far off a clean stop is, from where the landing burn starts.
  const share = 1 / (v.booster.brake + 1);
  const miss = (s) => [
    (s[0] - endH + s[2] * T * share) / 5000,
    boost ? (s[1] * EARTH_R + s[3] * T / 3 - landAt) / 5000 : 0,
  ];

  let bu = 0, ba = 0, ballistic = v.booster.ballistic, residual;
  if (boost) {
    const burn = e.boostbackEnd - e.boostbackStart;
    let best = null;
    // Several places to start from: too low a first try is under the ground
    // before the landing burn, where nothing points the way back up.
    for (const [gu, ga] of [[-0.2, -1.3], [0.2, -1.4], [-0.5, -1.3], [0.6, -1.6], [-0.8, -1.2], [1.2, -1.5]]) {
      const got = solve(([x, y]) => miss(run(x, y, ballistic)), [start[2] * gu / burn, start[3] * ga / burn],
        [10, 10], { tolerance: 1e-4 });
      if (!best || got.residual < best.residual) best = got;
      if (best.residual < 1e-3) break;
    }
    [bu, ba] = best.x;
    residual = best.residual;
  } else {
    ballistic = Math.exp(bisect((lb) => miss(run(0, 0, Math.exp(lb)))[0], Math.log(300), Math.log(9000)));
    residual = Math.abs(miss(run(0, 0, ballistic))[0]);
  }

  const track = new Track(sepT, dt);
  track.push(start);
  const s = run(bu, ba, ballistic, track);
  // Published times are whole seconds, so every leg is a whole number of steps.
  const phiL = boost ? landAt / EARTH_R : s[1] + s[3] * T / 3 / EARTH_R;
  touchdownCurve(s, e.landingBurnStart, e.touchdown, phiL, endH, track);
  track.residual = residual;
  track.landing = phiL;
  track.boostAngle = Math.atan2(bu, ba);
  track.hasEntry = hasEntry;
  return track;
}

/* ------------------------------------------------------------------ *
 * Staying up, and going on
 * ------------------------------------------------------------------ */

/** Speed at the end of the departure burn, from the kind of orbit the feed names. */
function departure(abbrev, r) {
  const a = (abbrev ?? '').toUpperCase();
  const toApogee = (km) => Math.sqrt(MU * (2 / r - 2 / (r + EARTH_R + km * 1000)));
  const c3 = (k) => Math.sqrt(2 * MU / r + k * 1e6);
  if (/^(GTO|GEO|GSO|SUPER-GTO|SUB-GTO)$/.test(a)) return { speed: toApogee(35786), known: true };
  if (/^(L2|L1|LO|TLI)$/.test(a)) return { speed: c3(-0.7), known: true };
  if (/^HELIO/.test(a)) return { speed: c3(12), known: false };
  if (a === 'MEO') return { speed: toApogee(8000), known: false };
  return null;
}

/**
 * The upper stage from cutoff on. Circular until a second burn; then either on
 * its way out, or in an orbit the feed does not give the height of, in which case
 * `known` goes false and the page shows no figure for it.
 *
 * A third burn is not flown, as nothing published says what it does to the orbit:
 * no figures from there on. When it comes before the payload is let go, the second
 * burn did not reach the orbit the feed names either, so none after that one.
 */
function onOrbit(mission, last, seco1, firstH) {
  const e = mission.events;
  const stated = mission.statedAltitudeKm ? mission.statedAltitudeKm * 1000 : null;
  const phi0 = last[1];
  const circular = (h) => Math.sqrt(MU / (EARTH_R + h));
  const out = e.ses2 && e.seco2 > e.ses2 ? departure(mission.orbitAbbrev, EARTH_R + firstH) : null;

  let away = null;
  if (out) {
    const v0 = circular(firstH);
    const acc = (out.speed - v0) / (e.seco2 - e.ses2);
    const dt = 1;
    away = new Track(e.ses2, dt);
    let s = [firstH, phi0 + (v0 / (EARTH_R + firstH)) * (e.ses2 - seco1), 0, v0];
    away.push(s);
    s = fly(s, e.ses2, e.seco2, dt, (q) => { const k = acc / Math.hypot(q[2], q[3]); return [k * q[2], k * q[3]]; }, away);
    fly(s, e.seco2, Math.max(e.deploy ?? 0, e.seco2) + 900, dt, () => [0, 0], away);
  }
  const hold = stated ?? firstH;
  const third = e.ses3 ?? Infinity;
  const arrived = third > (e.deploy ?? -Infinity);
  return (t) => {
    if (away && t >= e.ses2) return { s: away.at(t), known: out.known && arrived && t < third };
    // The burn ends a few metres from the round number; ease out of the difference.
    const settle = Math.exp(-(t - seco1) / 40);
    const h = lerp(firstH, hold, smoothstep(seco1, e.ses2 ?? seco1 + 2000, t)) + (last[0] - firstH) * settle;
    const v = circular(h);
    return {
      s: [h, phi0 + (v / (EARTH_R + h)) * (t - seco1), last[2] * settle, lerp(v, last[3], settle)],
      known: t < third && (stated != null || !e.ses2 || t < e.ses2),
    };
  };
}

const ENTRY_H = 100000;

/**
 * Starship home from orbit: the burn that lowers its path to the published
 * re-entry time, a long glide that holds the height where lift carries the
 * weight, then the fall, the flip and the landing. The glide is stretched to
 * reach the speed of sound on time.
 */
function shipHome(orbitAt, e, endH) {
  const s0 = orbitAt(e.deorbitStart ?? e.reentry - 1800).s;
  const tOut = e.deorbitEnd ?? e.reentry - 1790;
  const start = [s0[0], 0, 0, s0[3]];
  const down = (dv, track) => fly([start[0], 0, 0, start[3] - dv], tOut, e.reentry, 5, () => [0, 0], track);
  const dv = bisect((x) => down(x)[0] - ENTRY_H, 0, 400);
  const n = Math.max(1, Math.round((e.reentry - tOut) / 5));
  const coast = new Track(tOut, (e.reentry - tOut) / n);
  coast.push([start[0], 0, 0, start[3] - dv]);
  const atEntry = down(dv, coast);

  // Glide: height from the balance of lift and weight at each speed, slowing at
  // the rate the lift-to-drag ratio sets, scaled to the published duration.
  const LOAD = 5200; // kg/m² carried by lift, belly-on
  const glide = [];
  let sp = Math.hypot(atEntry[2], atEntry[3]);
  const V_SONIC = 390;
  for (let k = 0; k <= 400; k++) {
    const vNow = lerp(sp, V_SONIC, k / 400);
    const need = Math.max(0.35, G0 - vNow * vNow / EARTH_R) * 2 * LOAD / (vNow * vNow);
    // Density → height, by bisection on the same air as everything else.
    glide.push({ v: vNow, h: bisect((h) => density(h) - need, 5000, 95000, 28), slow: Math.max(0.6, G0 - vNow * vNow / EARTH_R) });
  }
  const T1 = e.shipTransonic ?? e.shipBurnStart - 160;
  let sum = 0;
  const at = glide.map((g, k) => { if (k) sum += (glide[k - 1].v - g.v) / ((g.slow + glide[k - 1].slow) / 2); return sum; });
  const scale = (T1 - e.reentry) / sum;
  const settle = 0.16 * (T1 - e.reentry); // from the ballistic path onto the glide

  const dt = 0.5;
  const track = new Track(e.reentry, dt);
  let phi = atEntry[1];
  let before = null; // the last step's angular speed
  const glideAt = (t) => {
    const x = (t - e.reentry) / scale;
    let i = 1;
    while (i < at.length - 1 && at[i] < x) i++;
    const f = clamp((x - at[i - 1]) / (at[i] - at[i - 1]), 0, 1);
    return { v: lerp(glide[i - 1].v, glide[i].v, f), h: lerp(glide[i - 1].h, glide[i].h, f) };
  };
  const hAt = (t) => {
    const u = clamp((t - e.reentry) / settle, 0, 1);
    const g = glideAt(t).h;
    const ballistic = atEntry[0] + atEntry[2] * (t - e.reentry) * (1 - u / 2);
    return lerp(ballistic, g, u * u * (3 - 2 * u));
  };
  // Belly-down, losing its forward speed and dropping at terminal speed until the burn.
  const fallT = e.shipBurnStart - T1;
  const burnT = (e.shipTouchdown ?? e.shipBurnStart + 18) - e.shipBurnStart;
  const v1 = 88; // m/s, belly-first terminal speed low down
  const h1 = endH + v1 * burnT * 0.42;
  const hT1 = h1 + fallT * 112;
  const count = Math.round((e.shipBurnStart - e.reentry) / dt);
  for (let i = 0; i <= count; i++) {
    const t = e.reentry + i * dt;
    let h, vt;
    if (t <= T1) {
      const join = smoothstep(T1 - 0.12 * (T1 - e.reentry), T1, t);
      const hf = hT1 + (T1 - t) * 150;
      h = lerp(hAt(t), hf, join);
      const speed = glideAt(t).v;
      vt = speed * lerp(1, 0.93, join);
    } else {
      const u = (t - T1) / fallT;
      // Falling, slowing as the air thickens.
      h = hT1 - fallT * (150 * u + (v1 - 150) * u * u / 2) * ((hT1 - h1) / (fallT * (150 + (v1 - 150) / 2)));
      vt = V_SONIC * 0.93 * Math.exp(-(t - T1) / 16) * (1 - smoothstep(0.6, 1, u));
    }
    const w = vt / (EARTH_R + h);
    if (before !== null) phi += (w + before) / 2 * dt;
    before = w;
    track.push([h, phi, 0, vt]);
  }
  // Vertical speed from the heights themselves, so the two always agree.
  const s = track.s;
  for (let i = 0; i < s.length; i++) {
    const a = s[Math.max(0, i - 1)], b = s[Math.min(s.length - 1, i + 1)];
    s[i][2] = (b[0] - a[0]) / (dt * (Math.min(s.length - 1, i + 1) - Math.max(0, i - 1)));
  }
  const end = track.last;
  touchdownCurve(end, e.shipBurnStart, e.shipTouchdown, end[1] + end[3] * burnT * 0.4 / EARTH_R, endH, track);
  const phiL = track.last[1];
  const shift = (st) => [st[0], st[1] - phiL, st[2], st[3]]; // angle measured from the landing site
  return {
    start: e.deorbitStart ?? tOut,
    end: e.shipTouchdown,
    at(t) {
      if (t < tOut) {
        const w = start[3] / (EARTH_R + start[0]);
        return shift([start[0], w * (t - tOut), 0, start[3]]);
      }
      return shift(t < e.reentry ? coast.at(t) : track.at(t));
    },
  };
}

/* ------------------------------------------------------------------ *
 * A whole flight
 * ------------------------------------------------------------------ */

/** How high the caught stages hang (metres), tail above the ground. */
export const CATCH_H = { booster: 24, ship: 62 };

/**
 * Everything the scene and the readouts need, for one mission.
 *
 * `stack(t)`, `booster(t)`, `core(t)`, `upper(t)` and `ship(t)` each return
 * `{ s: [h, phi, vr, vt], known }` in SI; `phi` is from the pad, or for the
 * returning ship from its landing site.
 */
export function buildFlight(key, mission) {
  const v = VEHICLES[key];
  const e = mission.events;
  const heavy = key === 'falconheavy';
  const boosterSep = heavy ? e.sideSep : e.sep;
  const firstCutoff = heavy ? e.beco : e.meco;
  const bbOK = e.boostbackStart > boosterSep && e.boostbackEnd > e.boostbackStart;
  const landing = mission.landing === 'ship' || bbOK ? mission.landing : null;
  const target = {
    landAt: landing === 'ship' ? null : landing === 'sea' ? 28000 : 0,
    endH: landing === 'tower' ? CATCH_H.booster : 0,
  };

  // A flight that keeps burning longer is higher when it stops.
  let cutoffKm = (landing === 'pad' ? v.returnKm : v.mecoKm) + Math.max(0, firstCutoff - 146) * 0.9;
  if (landing === 'ship' && e.entryBurnStart) {
    // With no boostback, how steeply it climbed shows in when the booster met
    // the air again: that burn starts at much the same height every time, and
    // its second is published.
    cutoffKm = bisect((km) => {
      const t = climb(v, e, km).track;
      return fly(t.at(e.meco), e.meco, e.entryBurnStart, 0.5, drag(v.booster.ballistic))[0] - 62000;
    }, 48, 80, 9);
  }
  const ascent = climb(v, e, cutoffKm, landing === 'pad' ? v.returnPower : 1);

  const coastPush = drag(20000);
  const ignition = clamp(e.ses1 ?? e.sep, e.sep, e.seco1 - 60);
  // Cutoff to second-stage ignition: both halves still coasting together.
  const gapStart = ascent.track.last;
  const gap = new Track(e.meco, 0.25);
  gap.push(gapStart);
  const atIgnition = fly(gapStart, e.meco, ignition, 0.25, coastPush, gap);
  const firstKm = key === 'starship' ? 165 : PARKING_KM;
  const second = insert(v, atIgnition, e, ignition, firstKm * 1000);
  const orbit = onOrbit(mission, second.last, e.seco1, firstKm * 1000);

  const stack = (t) => (t <= 0 ? [0, 0, 0, 0] : t <= e.meco ? ascent.track.at(t) : gap.at(t));
  const upper = (t) => {
    if (t < ignition) return { s: stack(t), known: true };
    if (t <= e.seco1) return { s: second.at(t), known: true };
    return orbit(t);
  };

  const booster = landing ? comeBack(v, stack(boosterSep), e, boosterSep, target) : null;
  // A stage nobody brings back: it keeps going on its own path until out of sight.
  let spent = null;
  if (!booster || heavy) {
    const from = heavy ? e.sep : boosterSep;
    spent = new Track(from, 0.5);
    const s = stack(from);
    spent.push(s);
    fly(s, from, from + 90, 0.5, drag(v.booster.ballistic), spent);
  }

  const ship = mission.shipReturn ? shipHome(orbit, e, mission.shipReturn === 'tower' ? CATCH_H.ship : 0) : null;

  return {
    key, mission, events: e, landing, heavy, ignition, boosterSep,
    stack: (t) => ({ s: stack(t), known: true }),
    upper,
    booster: booster && ((t) => ({ s: t < boosterSep ? stack(t) : booster.at(t), known: true })),
    spent: spent && ((t) => ({ s: t < spent.t0 ? stack(t) : spent.at(t), known: true })),
    ship: ship && ((t) => ({ s: ship.at(t), known: true })),
    boosterTrack: booster, secondTrack: second, ascentTrack: ascent.track, shipTrack: ship,
    cutoffKm,
  };
}

/* ------------------------------------------------------------------ *
 * Which way it points
 *
 * Angles are from the local horizontal, downrange: 90° is upright, 0° nose
 * forward along the path, 180° nose back toward the pad.
 * ------------------------------------------------------------------ */

const heading = (s) => Math.atan2(s[2], s[3]);
const UP = Math.PI / 2;

/** The stack, and the upper stage after it. */
export function upperAttitude(f, t) {
  const e = f.events;
  const path = (x) => {
    const s = f.stack(x).s;
    return Math.hypot(s[2], s[3]) < 8 ? UP : heading(s);
  };
  if (t <= f.ignition) {
    // The lean happens at one instant in the sums; nothing that size turns at once.
    return t < PITCHOVER + 8 ? lerp(UP, path(PITCHOVER + 8), smoothstep(PITCHOVER - 3, PITCHOVER + 8, t)) : path(t);
  }
  const steer = (x) => f.secondTrack.pitch(x);
  if (t < f.ignition + 14) return lerp(path(f.ignition), steer(f.ignition + 14), smoothstep(f.ignition + 1, f.ignition + 14, t));
  if (t <= e.seco1) return steer(t);
  const s = f.upper(t).s;
  return lerp(steer(e.seco1), heading(s), smoothstep(e.seco1 + 2, e.seco1 + 40, t));
}

/** A returning booster: flip, boostback, fall tail-first, stand up to land. */
export function boosterAttitude(f, t) {
  const e = f.events;
  const track = f.boosterTrack;
  const t0 = f.boosterSep;
  const start = upperAttitude(f, Math.min(t, t0));
  if (!track || t <= t0) return start;
  const retro = (x) => {
    const s = track.at(x);
    const a = heading(s) + Math.PI; // engines into the wind
    return a > Math.PI * 1.25 ? a - 2 * Math.PI : a;
  };
  const back = track.boostAngle < 0 ? track.boostAngle + 2 * Math.PI : track.boostAngle;
  const entry = f.landing !== 'ship' && !track.hasEntry ? Math.min(e.landingBurnStart - 40, e.boostbackEnd + 60)
    : track.hasEntry ? e.entryBurnStart : e.landingBurnStart - 60;
  const upright = smoothstep(e.landingBurnStart - 6, e.landingBurnStart + (e.touchdown - e.landingBurnStart) * 0.6, t);
  const falling = (x) => lerp(retro(Math.max(x, entry)), UP, upright);
  if (f.landing === 'ship') {
    const turned = Math.min(entry - 20, t0 + 70);
    return lerp(start, falling(t), smoothstep(t0 + 6, turned, t));
  }
  // Super Heavy lights up again within seconds, and comes round under power.
  const round = e.boostbackStart + (f.key === 'starship' ? 7 : 3);
  if (t < round) return lerp(start, back, smoothstep(t0 + 1.5, round, t));
  if (t < e.boostbackEnd) return back;
  return lerp(back, falling(t), smoothstep(e.boostbackEnd + 3, Math.max(e.boostbackEnd + 30, entry - 25), t));
}

/** Starship on its way home: tail-first burn, belly to the air, then the flip. */
export function shipAttitude(f, t) {
  const e = f.events;
  const out = e.deorbitEnd ?? e.deorbitStart ?? e.reentry - 1790;
  const nose = (x) => heading(f.ship(x).s);
  const BELLY = 62 * Math.PI / 180; // nose this far above the way it is going
  if (t < out + 20) return Math.PI; // retrograde
  if (t < e.reentry - 300) return lerp(Math.PI, BELLY + nose(e.reentry - 300), smoothstep(out + 20, out + 160, t));
  const flip = e.shipBurnStart + 1;
  const subsonic = e.shipSubsonic ?? e.shipBurnStart - 100;
  // Below the speed of sound it falls flat, nose level, belly down.
  const flying = lerp(BELLY + nose(Math.min(t, subsonic)) * 0.6, 0.06, smoothstep(subsonic - 60, subsonic + 25, t));
  return lerp(flying, UP, smoothstep(flip - 1, flip + 5.5, t));
}
