/**
 * Which flights the rocket tabs can fly, and what happens when.
 *
 * Every time here is Launch Library 2's own event timeline for that flight,
 * already in the snapshot (`next.timeline`, `previous[].timeline`). LL2 fills it
 * from the launch provider's published plan, so it is when things were due to
 * happen, to the second, not telemetry. The page says so.
 *
 * No Three.js and no DOM in src/flight/, so `npm run test:flight` can run it.
 */

/**
 * LL2's event wording to ours. First match wins, so the specific come first:
 * "Start of the boosters landing burn" is Falcon Heavy's pair, "Start of the
 * first stage landing burn" a single core's.
 */
const EVENTS = [
  ['maxq', /^maximum dynamic pressure/i],
  ['beco', /^cut-off of the side boosters/i],
  ['sideSep', /^separation of the side boosters/i],
  ['meco', /^cut-off of the main engine/i],
  ['sep', /^separation of the second stage/i],
  ['ses1', /^first start of the second engine/i],
  ['fairing', /^separation of the payload fairing/i],
  ['seco1', /^first cut-off of the second engine/i],
  ['ses2', /^second start of the second engine|engines? to insert itself into orbit/i],
  ['seco2', /^second cut-off of the second engine|engines? after inserting itself into orbit/i],
  ['ses3', /^third start of the second engine/i],
  ['seco3', /^third cut-off of the second engine/i],
  ['deployEnd', /^end of the payload deployment/i],
  ['deploy', /^start of the payload deployment|deployment of the (payload|starlink)|^dragon separates/i],
  ['boostbackStart', /^start of the (booster |boosters )boostback burn/i],
  ['boostbackEnd', /^end of the (booster |boosters )boostback burn/i],
  ['entryBurnStart', /^start of the (boosters )?atmospheric entry burn/i],
  ['entryBurnEnd', /^end of the (boosters )?atmospheric entry burn/i],
  ['landingBurnStart', /^start of the (first stage|boosters) landing burn/i],
  ['touchdown', /^(landing|splashdown) of the (first stage|boosters)/i],
  ['deorbitStart', /^start of the ship's deorbit burn/i],
  ['deorbitEnd', /^end of the ship's deorbit burn/i],
  ['reentry', /^start of the atmospheric re-entry/i],
  ['shipTransonic', /^starship passing through the transonic/i],
  ['shipSubsonic', /^starship reaches a subsonic/i],
  ['shipBurnStart', /^start of the starship orbital stage landing burn/i],
  ['shipCaught', /^starship is caught/i],
  ['shipTouchdown', /^landing of the starship orbital stage/i],
];

/** `[{t, label}]` as the snapshot has it → `{maxq: 68, meco: 145, …}`, seconds from liftoff. */
export function readTimeline(timeline) {
  const e = { liftoff: 0 };
  for (const { t, label } of timeline ?? []) {
    const hit = EVENTS.find(([, re]) => re.test(label ?? ''));
    if (!hit || !Number.isFinite(t) || t <= 0) continue;
    const [key] = hit;
    // LL2 lists the ship's landing once per engine step; the last is the touchdown.
    if (key === 'shipTouchdown') e[key] = Math.max(e[key] ?? 0, t);
    // Several payloads go one after another; the first is the one to watch.
    else e[key] ??= t;
  }
  return e;
}

/** In order, with nothing missing that the flight cannot be worked out without. */
function flyable(key, e) {
  const chain = key === 'falconheavy'
    ? [e.maxq, e.beco, e.sideSep, e.meco, e.sep, e.seco1]
    : [e.maxq, e.meco, e.sep, e.seco1];
  return chain.every((t, i) => Number.isFinite(t) && (i === 0 || t >= chain[i - 1]));
}

const inOrder = (...ts) => ts.every((t, i) => Number.isFinite(t) && (i === 0 || t > ts[i - 1]));

/**
 * How the first stage (or, on Falcon Heavy, the side boosters) ended: 'pad' at a
 * landing zone, 'ship' on a drone ship, 'tower' caught, 'sea' set down on open
 * water — or null when it was not recovered or came down hard. Those flights
 * get no landing to watch: an invented good one would be a lie about a real day.
 */
export function recovery(key, launch, e) {
  const all = launch.boosters ?? [];
  const cores = key === 'falconheavy' ? all.filter((b) => b.type !== 'Core') : all;
  const l = cores[0]?.landing;
  if (!l || l.attempt === false || cores.some((b) => b.landing?.success === false)) return null;
  if (!inOrder(e.sep ?? e.sideSep, e.landingBurnStart, e.touchdown)) return null;
  const where = `${l.location ?? ''} ${l.abbrev ?? ''}`;
  if (/launch mount|OLM/i.test(where)) return 'tower';
  if (/landing zone|\bLZ/i.test(where)) return 'pad';
  if (key === 'starship') return 'sea';
  return /love you|gravitas|instructions|ASDS|OCISLY|ASOG|JRTI/i.test(where) ? 'ship' : null;
}

/** How Starship's upper stage came home, or null for one with no return in its timeline. */
export function shipRecovery(launch, e) {
  if (!inOrder(e.seco1, e.reentry, e.shipBurnStart, e.shipTouchdown)) return null;
  return e.shipCaught ? 'tower' : 'sea';
}

/** What it carries, which decides what the deploy chapter shows. */
export function payloadOf(key, launch) {
  if (key === 'starship') return 'starshipStarlinks';
  const text = `${launch.name ?? ''} ${launch.mission?.name ?? ''}`;
  if (/dragon/i.test(launch.spacecraft?.config ?? '')) return 'dragon';
  if (/nancy grace roman/i.test(text)) return 'roman';
  if (/starlink/i.test(text)) return 'starlinks';
  return 'satellite';
}

/** Altitude the flight's own description gives, in km, or null. */
function statedAltitude(launch) {
  const m = /altitude\D{0,25}?(\d{3,4})\s*km/i.exec(launch.mission?.description ?? '');
  return m ? Number(m[1]) : null;
}

const shortName = (name) => {
  const s = (name ?? '').split('|').pop().trim();
  // "Starlink Group 31-3 (Starship Flight 16)" is known by its flight number.
  return /\((Starship Flight \d+)\)/i.exec(s)?.[1] ?? s;
};

function mission(key, launch, upcoming) {
  const e = readTimeline(launch.timeline);
  if (!flyable(key, e)) return null;
  if (!Number.isFinite(launch.pad?.latitude) || !Number.isFinite(launch.pad?.longitude)) return null;
  return {
    id: launch.id,
    name: shortName(launch.name),
    net: launch.net,
    upcoming,
    pad: launch.pad,
    orbit: launch.mission?.orbit ?? null,
    orbitAbbrev: launch.mission?.orbitAbbrev ?? null,
    destination: launch.spacecraft?.destination ?? null,
    boosters: launch.boosters ?? [],
    spacecraft: launch.spacecraft ?? null,
    events: e,
    timeline: launch.timeline ?? [],
    landing: recovery(key, launch, e),
    landingSites: (launch.boosters ?? []).filter((b) => b.landing?.attempt).map((b) => b.landing.location).filter(Boolean),
    shipReturn: key === 'starship' ? shipRecovery(launch, e) : null,
    payload: payloadOf(key, launch),
    statedAltitudeKm: statedAltitude(launch),
  };
}

/**
 * Flights to offer for a rocket (`spacex.json`'s `rockets[key]`), best first:
 * the next launch when its timeline is published, then recent successes.
 *
 * Starship: only the version the model draws (V3), and only orbital flights.
 */
export function missionsFor(key, rocket, { limit = 6 } = {}) {
  const out = [];
  const next = rocket?.next && mission(key, rocket.next, true);
  if (next) out.push(next);
  const past = [];
  for (const l of rocket?.previous ?? []) {
    if (!/^success$/i.test(l.status?.abbrev ?? '')) continue;
    if (key === 'starship' && !(/v3/i.test(l.rocket ?? '') && l.mission?.orbitAbbrev !== 'Sub')) continue;
    const m = mission(key, l, false);
    if (m) past.push(m);
  }
  // A run of near-identical Starlink flights is one choice, not five.
  const seen = new Set(out.map(sameness));
  for (const m of past) {
    const k = sameness(m);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  if (out.length) return out.slice(0, limit);
  return REFERENCE[key] ? [mission(key, REFERENCE[key], false)] : [];
}

const sameness = (m) => (m.payload === 'starlinks' ? `starlinks/${m.landing}/${m.pad?.name}` : m.id);

/**
 * One real flight per rocket, copied from the snapshot of 2 October 2026, for a
 * snapshot whose flights carry no timelines. Same source as the rest.
 */
const ev = (pairs) => pairs.map(([t, label]) => ({ t, label }));
const REFERENCE = {
  falcon9: {
    id: 'ref-crew-13', name: 'Falcon 9 Block 5 | Crew-13', net: '2026-10-01T15:10:06Z',
    pad: { name: 'Space Launch Complex 40', location: 'Cape Canaveral SFS, FL, USA', latitude: 28.56194122, longitude: -80.57735736 },
    mission: { name: 'Crew-13', orbit: 'Low Earth Orbit', orbitAbbrev: 'LEO' },
    spacecraft: { config: 'Crew Dragon 2', destination: 'International Space Station' },
    boosters: [{ type: 'Core', landing: { attempt: true, success: true, location: 'Landing Zone 40', abbrev: 'LZ-40' } }],
    timeline: ev([[72, 'Maximum dynamic pressure'], [144, 'Cut-off of the main engine'],
      [147, 'Separation of the second stage from the first'], [155, 'First start of the second engine'],
      [161, 'Start of the booster boostback burn'], [207, 'End of the booster boostback burn'],
      [380, 'Start of the atmospheric entry burn'], [392, 'End of the atmospheric entry burn'],
      [444, 'Start of the first stage landing burn'], [461, 'Landing of the first stage'],
      [527, 'First cut-off of the second engine'], [579, 'Dragon separates from the second stage']]),
  },
  falconheavy: {
    id: 'ref-roman', name: 'Falcon Heavy | Nancy Grace Roman Space Telescope', net: '2026-08-30T11:26:04Z',
    pad: { name: 'Launch Complex 39A', location: 'Kennedy Space Center, FL, USA', latitude: 28.60822681, longitude: -80.60428186 },
    mission: { name: 'Nancy Grace Roman Space Telescope', orbit: 'Sun-Earth L2', orbitAbbrev: 'L2' },
    boosters: [
      { type: 'Core', landing: { attempt: false, success: null, location: 'Atlantic Ocean', abbrev: 'ATL' } },
      { type: 'Strap-On Booster', landing: { attempt: true, success: true, location: 'Landing Zone 2', abbrev: 'LZ-2' } },
      { type: 'Strap-On Booster', landing: { attempt: true, success: true, location: 'Landing Zone 40', abbrev: 'LZ-40' } },
    ],
    timeline: ev([[68, 'Maximum dynamic pressure'], [144, 'Cut-off of the side boosters'],
      [147, 'Separation of the side boosters'], [163, 'Start of the boosters boostback burn'],
      [228, 'End of the boosters boostback burn'], [231, 'Cut-off of the main engine'],
      [234, 'Separation of the second stage from the first'], [240, 'First start of the second engine'],
      [255, 'Separation of the payload fairing'], [379, 'Start of the boosters atmospheric entry burn'],
      [389, 'End of the boosters atmospheric entry burn'], [443, 'Start of the boosters landing burn'],
      [460, 'Landing of the boosters'], [508, 'First cut-off of the second engine'],
      [1473, 'Second start of the second engine'], [1592, 'Second cut-off of the second engine'],
      [1891, 'Final deployment of the payload from the rocket']]),
  },
  starship: {
    id: 'ref-flight-14', name: 'Starship | Starlink Group 31-1 (Starship Flight 14)', net: '2026-09-28T12:48:59Z',
    rocket: 'Starship V3',
    pad: { name: 'Orbital Launch Pad 2', location: 'SpaceX Starbase, TX, USA', latitude: 25.99677, longitude: -97.15799 },
    mission: {
      name: 'Starlink Group 31-1 (Starship Flight 14)', orbit: 'Low Earth Orbit', orbitAbbrev: 'LEO',
      description: 'The ship is expected to fly at an altitude approximately 275 km above Earth.',
    },
    boosters: [{ type: 'Core', landing: { attempt: true, success: true, location: 'Gulf of Mexico', abbrev: 'GOM' } }],
    timeline: ev([[58, 'Maximum dynamic pressure'], [140, 'Cut-off of the main engine'],
      [142, 'Separation of the second stage from the first'], [147, 'Start of the booster boostback burn'],
      [187, 'End of the booster boostback burn'], [395, 'Start of the first stage landing burn'],
      [421, 'Landing of the first stage'], [491, 'First cut-off of the second engine'],
      [1528, "The spacecraft ignites it's engines to insert itself into orbit"],
      [1547, 'The spacecraft cuts its engines after inserting itself into orbit'],
      [2058, 'Start of the payload deployment sequence'], [3890, 'End of the payload deployment sequence.'],
      [31938, "Start of the ship's deorbit burn"], [31949, "End of the ship's deorbit burn"],
      [34132, 'Start of the atmospheric re-entry'], [35250, 'Starship passing through the transonic regime'],
      [35287, 'Starship reaches a subsonic velocity'], [35411, 'Start of the Starship orbital stage landing burn'],
      [35430, 'Landing of the Starship orbital stage']]),
  },
};
