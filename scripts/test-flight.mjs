/**
 * Offline test of the launch simulator's sums (src/flight/): every flight the
 * page can offer from the committed snapshot, and the three built-in ones.
 *
 * The published event times are inputs; what is checked is that a real flight
 * comes out: orbit reached at the published cutoff, boosters on the ground at
 * the published touchdown without going through it, nothing jumping, and speeds
 * and heights where webcasts have shown them.
 *
 * `npm run test:flight -- path/to/spacex.json` runs it on another snapshot.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { missionsFor, readTimeline, recovery } from '../src/flight/missions.js';
import {
  buildFlight, upperAttitude, boosterAttitude, shipAttitude, EARTH_R, CATCH_H, density, pressureRatio,
} from '../src/flight/trajectory.js';
import { chaptersFor, callouts } from '../src/flight/program.js';
import { shotsFor } from '../src/scene/flight/shots.js';

const path = process.argv[2] ?? fileURLToPath(new URL('../public/data/spacex.json', import.meta.url));
const data = JSON.parse(await readFile(path, 'utf8'));

let failed = 0;
let checks = 0;
const check = (name, ok, got = '') => {
  checks += 1;
  if (ok) return;
  failed += 1;
  console.log(`  ✗ ${name}${got === '' ? '' : ` — got ${got}`}`);
};
const within = (name, x, lo, hi) => check(`${name} in ${lo}…${hi}`, x >= lo && x <= hi, Number(x).toFixed(2));
const speed = ({ s }) => Math.hypot(s[2], s[3]);

function checkFlight(key, m) {
  const f = buildFlight(key, m);
  const e = f.events;
  console.log(`${key} · ${m.name}${f.landing ? ` · lands: ${f.landing}` : ''}${f.ship ? ` · ship: ${m.shipReturn}` : ''}`);

  // Up.
  within('height at main engine cutoff, km', f.stack(e.meco).s[0] / 1000, 50, 160);
  within('speed at separation, km/s', speed(f.stack(f.boosterSep)) / 1000, 1.3, f.landing ? 2.7 : 4.2);
  within('still climbing at separation, m/s', f.stack(f.boosterSep).s[2], 200, 1700);
  const orbit = f.upper(e.seco1).s;
  const circular = Math.sqrt(3.986004418e14 / (EARTH_R + orbit[0]));
  within('height at orbit, km', orbit[0] / 1000, 150, 210);
  within('speed at orbit, against circular', speed({ s: orbit }) / circular, 0.999, 1.001);
  within('climb rate at orbit, m/s', orbit[2], -5, 5);

  // Down.
  if (f.booster) {
    const end = f.booster(e.touchdown).s;
    check('booster solution converged', f.boosterTrack.residual < 1e-2, f.boosterTrack.residual);
    within('touchdown height, m', end[0], (f.landing === 'tower' ? CATCH_H.booster : 0) - 0.5, (f.landing === 'tower' ? CATCH_H.booster : 0) + 0.5);
    within('touchdown speed, m/s', speed({ s: end }), 0, 3);
    if (f.landing === 'pad' || f.landing === 'tower') within('misses the pad by, m', Math.abs(end[1] * EARTH_R), 0, 5);
    within('speed as the landing burn starts, m/s', speed(f.booster(e.landingBurnStart)), 120, 480);
    let lowest = Infinity;
    for (let t = f.boosterSep; t < e.touchdown; t += 0.25) lowest = Math.min(lowest, f.booster(t).s[0]);
    check('never below the ground', lowest > -0.5, lowest);
  }
  if (f.ship) {
    const end = f.ship(e.shipTouchdown).s;
    within('ship touchdown height, m', end[0], (m.shipReturn === 'tower' ? CATCH_H.ship : 0) - 0.5, (m.shipReturn === 'tower' ? CATCH_H.ship : 0) + 0.5);
    within('ship misses by, m', Math.abs(end[1] * EARTH_R), 0, 5);
    within('ship re-entry height, km', f.ship(e.reentry).s[0] / 1000, 98, 102);
    within('ship transonic speed, m/s', speed(f.ship(e.shipTransonic)), 300, 480);
    let climb = 0;
    for (let t = e.reentry; t < e.shipTouchdown; t += 1) climb = Math.max(climb, f.ship(t + 1).s[0] - f.ship(t).s[0]);
    within('ship climbs back up by at most, m in a second', climb, 0, 120);
  }

  // Nothing jumps: position against its own velocity, and attitude, everywhere shown.
  const crafts = {
    stack: [f.upper, (t) => upperAttitude(f, t)],
    upper: [f.upper, (t) => upperAttitude(f, t)],
    booster: [f.booster, (t) => boosterAttitude(f, t)],
    ship: [f.ship, (t) => shipAttitude(f, t)],
  };
  const chapters = chaptersFor(f);
  for (const c of chapters) {
    const [where, att] = crafts[c.craft];
    let worst = 0, turn = 0, back = 0, last = -Infinity;
    for (let s = 0; s <= c.length; s += 0.1) {
      const { t } = c.time(s);
      back = Math.max(back, last - t);
      last = t;
      const a = where(t).s, b = where(t + 0.1).s;
      const vUp = (a[2] + b[2]) / 2, vAlong = (a[3] + b[3]) / 2;
      const up = (b[0] - a[0]) / 0.1, along = (b[1] - a[1]) / 0.1 * (EARTH_R + (a[0] + b[0]) / 2);
      worst = Math.max(worst, Math.abs(up - vUp), Math.abs(along - vAlong));
      turn = Math.max(turn, Math.abs(att(t + 0.1) - att(t)) / 0.1);
    }
    within(`${c.id}: path and velocity disagree by at most, m/s`, worst, 0, c.id === 'return' ? 60 : 15);
    within(`${c.id}: turns no faster than, °/s`, turn * 57.3, 0, 32);
    check(`${c.id}: the clock never runs backwards`, back <= 1e-6, back);
    within(`${c.id}: length, s`, c.length, 8, 95);
    const mid = c.time(c.length / 2).t;
    within(`${c.id}: scrubber finds T+${mid.toFixed(0)} again`, Math.abs(c.time(c.show(mid)).t - mid), 0, 0.5);
  }
  if (e.ses3 < e.deploy) check('no figures after a third burn nothing is published about', f.upper(e.deploy).known === false);
  for (const c of callouts(f)) check(`callout "${c.label}" has a time`, Number.isFinite(c.t));

  // Director's-cut camera shots: every start time is valid (never NaN) and
  // every shot evaluates to finite camera vectors (including degenerate mate).
  const finiteV = (v) => v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
  const ctx = (mate) => ({
    craft: 'booster', base: new THREE.Vector3(), mid: new THREE.Vector3(0, 25, 0), H: 50, R: 4.5, side: 1,
    axis: new THREE.Vector3(0, 1, 0), normal: new THREE.Vector3(1, 0, 0), site: new THREE.Vector3(0, -100, 0),
    mount: 5, h: 100, big: key === 'starship', mate, bare: 45,
  });
  for (const c of chapters) {
    const shots = shotsFor(c, f);
    check(`${c.id}: every shot time is non-NaN`, shots.length > 1 && shots.every(([t]) => typeof t === 'number' && !Number.isNaN(t)));
    for (const mate of [null, new THREE.Vector3(0, 25, 0), new THREE.Vector3(0, 25, 250)]) {
      for (const [, fn] of shots) {
        const view = fn(0.5, ctx(mate));
        check(`${c.id}: finite shot camera`, finiteV(view.pos) && finiteV(view.look) && Number.isFinite(view.fov));
      }
    }
  }
}

for (const key of ['falcon9', 'falconheavy', 'starship']) {
  const fromFeed = missionsFor(key, data.rockets?.[key]);
  check(`${key}: something to fly`, fromFeed.length > 0);
  for (const m of fromFeed) checkFlight(key, m);
  // With no snapshot at all.
  const [ref] = missionsFor(key, null);
  check(`${key}: a built-in flight`, Boolean(ref));
  checkFlight(key, ref);
}

// The feed may hold no three-burn flight on the day this runs, so Roman's is given one.
console.log('a third burn');
{
  const [roman] = missionsFor('falconheavy', null);
  const known = (burn, t) => buildFlight('falconheavy', { ...roman, events: { ...roman.events, ...burn } }).upper(t).known;
  const { seco2, deploy } = roman.events;
  check('two burns: figures as the payload goes', known({}, deploy) === true);
  const early = { ses3: seco2 + 100, seco3: seco2 + 130 };
  check('third burn before the payload goes: no figures then', known(early, deploy) === false);
  check('… nor between the burns, short of the orbit the feed names', known(early, seco2 + 50) === false);
  const late = { ses3: deploy + 500, seco3: deploy + 520 };
  check('third burn to dispose of the stage: figures until it', known(late, deploy) === true);
  check('… and none after', known(late, deploy + 510) === false);
}

console.log('air and reading the feed');
within('density at 11 km', density(11000), 0.36, 0.37);
within('pressure ratio at 32 km', pressureRatio(32000), 0.0085, 0.009);
const land = (landing) => ({ boosters: [{ type: 'Core', landing }] });
const e = { sep: 147, landingBurnStart: 444, touchdown: 461 };
check('a crash is not offered as a landing', recovery('falcon9', land({ attempt: true, success: false, location: 'Landing Zone 1' }), e) === null);
check('an expended booster has no landing', recovery('falcon9', land({ attempt: false, location: 'Atlantic Ocean' }), e) === null);
check('a planned landing is offered', recovery('falcon9', land({ attempt: true, success: null, location: 'Of Course I Still Love You' }), e) === 'ship');
check('a landing with no times is not', recovery('falcon9', land({ attempt: true, success: true, location: 'Landing Zone 1' }), { sep: 147 }) === null);
check('Falcon Heavy goes by its side boosters', recovery('falconheavy', {
  boosters: [{ type: 'Core', landing: { attempt: false, location: 'Atlantic Ocean' } },
    { type: 'Strap-On Booster', landing: { attempt: true, success: true, location: 'Landing Zone 1' } }],
}, { sideSep: 147, landingBurnStart: 443, touchdown: 460 }) === 'pad');
const read = readTimeline([
  { t: -3, label: 'Start of the engine ignition sequence' }, { t: 2021, label: 'Final deployment of the payload from the rocket' },
  { t: 2441, label: 'Final deployment of the payload from the rocket' }, { t: 35421, label: 'Landing of the Starship orbital stage' },
  { t: 35430, label: 'Landing of the Starship orbital stage' }, { t: 60, label: 'Something new' }]);
check('the first payload is the one shown', read.deploy === 2021, read.deploy);
check('the ship lands at the last of its landing events', read.shipTouchdown === 35430, read.shipTouchdown);

// Optional timeline events omitted: shots and chapters must still stay finite.
console.log('optional events & pad validation');
{
  const [starshipRef] = missionsFor('starship', null);
  const noTransonic = { ...starshipRef.events };
  delete noTransonic.shipTransonic;
  delete noTransonic.deorbitEnd;
  const f = buildFlight('starship', { ...starshipRef, events: noTransonic });
  for (const c of chaptersFor(f)) {
    const shots = shotsFor(c, f);
    check(`starship without transonic/deorbitEnd (${c.id}): non-NaN shots`,
      shots.length > 1 && shots.every(([t]) => typeof t === 'number' && !Number.isNaN(t)));
  }

  const [f9Ref] = missionsFor('falcon9', null);
  const noEntryEnd = { ...f9Ref.events };
  delete noEntryEnd.entryBurnEnd;
  const f9Pad = buildFlight('falcon9', { ...f9Ref, events: noEntryEnd });
  const padLanding = chaptersFor(f9Pad).find((c) => c.id === 'landing');
  const padShots = padLanding ? shotsFor(padLanding, f9Pad) : [];
  check('f9 pad landing without entryBurnEnd: non-NaN landing shots',
    padShots.length > 1 && padShots.every(([t]) => typeof t === 'number' && !Number.isNaN(t)));

  const noBoostbackEnd = { ...noEntryEnd };
  delete noBoostbackEnd.boostbackEnd;
  const f9Ship = buildFlight('falcon9', { ...f9Ref, landing: 'ship', events: noBoostbackEnd });
  const shipLanding = chaptersFor(f9Ship).find((c) => c.id === 'landing');
  const shipShots = shipLanding ? shotsFor(shipLanding, f9Ship) : [];
  check('f9 ship landing without entryBurnEnd/boostbackEnd: non-NaN landing shots',
    shipShots.length > 1 && shipShots.every(([t]) => typeof t === 'number' && !Number.isNaN(t)));

  // A launch with no pad coordinates is rejected rather than producing NaN.
  const noPad = missionsFor('falcon9', {
    next: {
      id: 'bad-pad', name: 'Falcon 9 | No Pad', net: '2026-10-01T00:00:00Z',
      pad: { name: 'Unknown', latitude: null, longitude: null },
      timeline: [
        { t: 70, label: 'Maximum dynamic pressure' }, { t: 145, label: 'Cut-off of the main engine' },
        { t: 148, label: 'Separation of the second stage from the first' },
        { t: 520, label: 'First cut-off of the second engine' },
      ],
    },
    previous: [],
  });
  check('missing pad coordinates falls back to reference flight', noPad[0]?.id === 'ref-crew-13', noPad[0]?.id);
}

console.log(failed ? `\nFAILED ${failed} of ${checks}` : `\nPASS ${checks} checks`);
process.exit(failed ? 1 : 0);
