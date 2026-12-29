/**
 * How a flight is told: chapters to jump between, and how fast to play each part.
 *
 * Real flights are long stretches of coasting between a few seconds of action.
 * `Program` maps show time (what the scrubber runs along, seconds of watching) to
 * mission time (T+). Around each moment the two run together; between moments the
 * clock runs ahead, speeding up and slowing down smoothly. Nothing is skipped
 * inside a chapter, and the T+ clock on screen always says where it is.
 */
import { smoothstep } from './trajectory.js';

/**
 * `moments`: [from, to, rate] stretches of mission time played at `rate`× (1 is
 * real time). Gaps between them take at most `gap` seconds of show time.
 */
function knots(moments, gap) {
  const out = [];
  let s = 0;
  moments.forEach(([from, to, rate = 1], i) => {
    if (i) {
      const prev = out[out.length - 1];
      const span = from - prev.t;
      if (span > 0.01) {
        // Never slower than the slower of the two ends.
        const slowest = Math.max(prev.rate, rate);
        s += Math.min(gap, span / slowest);
      }
    }
    out.push({ s, t: from, rate });
    s += (to - from) / rate;
    out.push({ s, t: to, rate });
  });
  return out;
}

class Chapter {
  constructor({ id, label, craft, moments, gap = 7, text }) {
    Object.assign(this, { id, label, craft, text });
    this.knots = knots(moments, gap);
    this.length = this.knots[this.knots.length - 1].s;
    this.t0 = this.knots[0].t;
    this.t1 = this.knots[this.knots.length - 1].t;
  }

  segment(s) {
    const k = this.knots;
    let i = 1;
    while (i < k.length - 1 && k[i].s < s) i++;
    return [k[i - 1], k[i]];
  }

  /** Mission time at show time `s` (seconds into this chapter), and how fast it is running. */
  time(s) {
    const x = Math.min(this.length, Math.max(0, s));
    const [a, b] = this.segment(x);
    const d = b.s - a.s;
    if (d < 1e-6) return { t: b.t, rate: b.rate };
    const u = (x - a.s) / d, u2 = u * u, u3 = u2 * u;
    const t = (2 * u3 - 3 * u2 + 1) * a.t + (u3 - 2 * u2 + u) * d * a.rate
      + (-2 * u3 + 3 * u2) * b.t + (u3 - u2) * d * b.rate;
    const rate = ((6 * u2 - 6 * u) * a.t + (-6 * u2 + 6 * u) * b.t) / d
      + (3 * u2 - 4 * u + 1) * a.rate + (3 * u2 - 2 * u) * b.rate;
    return { t, rate: Math.max(0, rate) };
  }

  /** Show time at mission time `t`. */
  show(t) {
    let a = 0, b = this.length;
    for (let i = 0; i < 40; i++) {
      const m = (a + b) / 2;
      if (this.time(m).t < t) a = m; else b = m;
    }
    return (a + b) / 2;
  }
}

/** T−, where every flight opens. */
export const OPENING = -10;

const sorted = (moments) => {
  const m = moments.filter((x) => x && x[1] > x[0]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const x of m) {
    const last = out[out.length - 1];
    // Two moments that run into each other are one stretch at the slower pace.
    if (last && x[0] < last[1] + 1) {
      last[1] = Math.max(last[1], x[1]);
      last[2] = Math.min(last[2] ?? 1, x[2] ?? 1);
    } else out.push(x.slice());
  }
  return out;
};

/** The chapters of one flight (`buildFlight`'s result). */
export function chaptersFor(f) {
  const e = f.events;
  const m = f.mission;
  const starship = f.key === 'starship';
  const chapters = [];
  const firstSep = f.boosterSep;

  chapters.push(new Chapter({
    id: 'launch', label: 'Liftoff', craft: 'stack', gap: 6,
    moments: sorted([[OPENING, 20, 1], [e.maxq - 5, e.maxq + 5, 1.5]]),
    text: 'From the last seconds of the countdown to the hardest push of the air.',
  }));

  const sepText = f.heavy ? 'The side boosters drop away, then the core, and the second stage lights.'
    : starship ? 'Ship lights its engines while still attached, and pushes itself off the booster.'
      : 'The first stage shuts down and lets go, and the second stage lights.';
  const afterSep = Math.max(f.ignition, e.sep) + (starship ? 9 : 11);
  chapters.push(new Chapter({
    id: 'separation', label: 'Separation', craft: 'upper', gap: 5,
    moments: sorted([
      [e.maxq + 6, e.maxq + 9, 4],
      f.heavy && [e.beco - 3, e.sideSep + 9, 1],
      [e.meco - 3, afterSep, 1],
      e.fairing && m.payload !== 'dragon' && [e.fairing - 3, e.fairing + 10, 1],
    ]),
    text: sepText,
  }));

  const orbitFrom = Math.max(afterSep, e.fairing && m.payload !== 'dragon' ? e.fairing + 10 : 0);
  chapters.push(new Chapter({
    id: 'orbit', label: 'Reach orbit', craft: 'upper', gap: 14,
    moments: sorted([[orbitFrom, orbitFrom + 6, 3], [e.seco1 - 7, e.seco1 + 14, 1.5]]),
    text: 'The second stage burns until it is going fast enough to fall round the Earth, then shuts down.',
  }));

  if (e.deploy && (!e.seco2 || e.deploy > e.seco2)) {
    const last = e.deployEnd && starship ? Math.min(e.deployEnd, e.deploy + 700) : e.deploy + 75;
    chapters.push(new Chapter({
      id: 'deploy', label: m.payload === 'dragon' ? 'Dragon away' : 'Deploy payload', craft: 'upper', gap: 10,
      moments: starship ? sorted([[e.deploy - 14, e.deploy + 26, 2], [last - 60, last, 14]])
        : sorted([[e.deploy - 7, e.deploy + 24, 1], [last - 20, last, 3]]),
      text: starship ? 'A slot opens in Ship\'s side and the satellites go out one at a time.'
        : m.payload === 'dragon' ? 'Dragon lets go of the second stage and flies on by itself.'
          : 'The second stage lets its payload go.',
    }));
  }

  if (f.booster) {
    const where = { pad: 'the landing zone', ship: 'the drone ship', tower: 'the tower\'s arms', sea: 'the sea' }[f.landing];
    chapters.push(new Chapter({
      id: 'landing', label: f.landing === 'tower' ? 'Booster catch' : 'Booster landing', craft: 'booster', gap: 7,
      moments: sorted([
        [firstSep, firstSep + 7, 1],
        e.boostbackStart && f.landing !== 'ship' && [e.boostbackStart, e.boostbackStart + 7, 1.5],
        e.entryBurnStart && e.entryBurnEnd && [e.entryBurnStart - 2, e.entryBurnEnd + 1, 2.2],
        [e.landingBurnStart - 7, e.touchdown + 9, 1],
      ]),
      text: `Back to the moment of separation, to follow ${f.heavy ? 'the side boosters' : 'the booster'} down to ${where}.`,
    }));
  }

  if (f.ship) {
    const transonic = e.shipTransonic ?? e.shipBurnStart - 160;
    const hasDeorbit = Number.isFinite(e.deorbitStart) && Number.isFinite(e.deorbitEnd);
    chapters.push(new Chapter({
      id: 'return', label: f.mission.shipReturn === 'tower' ? 'Ship catch' : 'Ship return', craft: 'ship', gap: 9,
      moments: sorted([
        [hasDeorbit ? e.deorbitStart - 4 : e.reentry - 40, hasDeorbit ? e.deorbitEnd + 3 : e.reentry - 30, 2],
        [e.reentry + 60, e.reentry + 180, 14],
        [e.reentry + (transonic - e.reentry) * 0.55, e.reentry + (transonic - e.reentry) * 0.55 + 120, 16],
        [e.shipBurnStart - 9, e.shipTouchdown + 9, 1],
      ]),
      text: 'Hours later: out of orbit, through the air belly-first behind its heat shield, and upright to land.',
    }));
  }
  return chapters;
}

/** Events worth naming on screen, in order: `[{t, id, label, craft}]`. */
export function callouts(f) {
  const e = f.events;
  const starship = f.key === 'starship';
  const heavy = f.heavy;
  const boosters = heavy ? 'side boosters' : 'booster';
  const list = [
    [0, 'stack', 'Liftoff'],
    [e.maxq, 'stack', 'Max Q: the hardest push of the air'],
    [e.beco, 'stack', 'Side boosters off'],
    [e.sideSep, 'stack', 'Side boosters away'],
    [e.meco, 'stack', starship ? 'Booster engines cut back' : 'Main engines off'],
    [e.sep, 'upper', starship ? 'Hot staging: Ship lights and lets go' : 'Stage separation'],
    [starship ? null : f.ignition, 'upper', 'Second stage lit'],
    [f.mission.payload === 'dragon' ? null : e.fairing, 'upper', 'Fairing away'],
    [e.seco1, 'upper', 'Engine off: in orbit'],
    [e.deploy, 'upper', f.mission.payload === 'dragon' ? 'Dragon separated' : starship ? 'First satellites away' : 'Payload away'],
    [f.boosterSep, 'booster', `Following the ${boosters}`],
    [f.landing === 'ship' ? null : e.boostbackStart, 'booster', 'Boostback burn: heading home'],
    [e.entryBurnStart, 'booster', 'Entry burn: slowing for the air'],
    [e.landingBurnStart, 'booster', 'Landing burn'],
    [e.touchdown, 'booster', { tower: 'Caught by the tower', sea: 'Splashdown' }[f.landing] ?? 'Touchdown'],
    [e.deorbitStart, 'ship', 'Deorbit burn'],
    [e.reentry, 'ship', 'Re-entry begins'],
    [e.shipTransonic, 'ship', 'Slower than sound'],
    [e.shipBurnStart, 'ship', 'Flip and landing burn'],
    [e.shipTouchdown, 'ship', f.mission.shipReturn === 'tower' ? 'Caught by the tower' : 'Splashdown'],
  ];
  return list.filter(([t]) => Number.isFinite(t)).map(([t, craft, label]) => ({ t, craft, label })).sort((a, b) => a.t - b.t);
}

export { smoothstep };
