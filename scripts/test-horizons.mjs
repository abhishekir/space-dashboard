/**
 * Offline regression test for the Horizons coverage-window clamp.
 *
 * This path is the most intricate code in the repo and it cannot be exercised
 * from a sandbox with no route to ssd.jpl.nasa.gov, which is how it shipped
 * broken: the clamp compared a full timestamp against a window Horizons had
 * judged at day resolution, so the retry re-sent an identical request until the
 * attempt budget ran out and every telescope fetch hard-failed.
 *
 * Stubs globalThis.fetch with a server that enforces a coverage window the way
 * Horizons does, then asserts the state machine's observable behaviour.
 * Run: npm run test:horizons
 */
const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
                 JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

function parseHz(s) {
  const m = s.match(/([0-9]{4})-([A-Z]{3})-([0-9]{2})\s+([0-9]{2}):([0-9]{2}):([0-9.]+)/i);
  return new Date(Date.UTC(+m[1], MONTHS[m[2].toUpperCase()], +m[3], +m[4], +m[5], Math.floor(+m[6])));
}

/** Stand in for Horizons over one coverage window. Returns the request count. */
function stubHorizons({ notBefore, notAfter }) {
  const state = { requests: 0, windows: [] };
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const s = u.searchParams.get('START_TIME');
    const e = u.searchParams.get('STOP_TIME');
    state.requests += 1;
    state.windows.push(`${s}..${e}`);
    const body = (b) => ({ ok: true, status: 200, text: async () => b });
    // Horizons judges the window at the resolution it was given: a date-only
    // START_TIME means midnight, which is what makes the launch-day case bite.
    // Minute-resolution times arrive quoted, as "'2027-02-16 07:00'".
    const at = (t) => {
      const b = t.replace(/'/g, '');
      return new Date(b.length === 10 ? `${b}T00:00:00Z` : `${b.replace(' ', 'T')}:00Z`);
    };
    if (at(s) >= at(e)) {
      return body('Cannot interpret date. Bad dates -- start must be earlier than stop');
    }
    if (at(s) < parseHz(notBefore)) {
      return body(`No ephemeris for target "x" prior to A.D. ${notBefore} TDB`);
    }
    if (at(e) > parseHz(notAfter)) {
      return body(`No ephemeris for target "x" after A.D. ${notAfter} TDB`);
    }
    return body('$$SOE\n2461284.5, A.D. 2026-Sep-01 00:00:00.0000, 1.0E+05, 2.0E+05, 3.0E+05,\n$$EOE');
  };
  return state;
}

const { vectors, currentPosition } = await import('./lib/horizons.mjs');

// Roman's real request as fetch-telescopes.mjs issues it: opens just after
// liftoff and runs 120 days past today, so both ends fall outside the arc.
const ROMAN_REQUEST = {
  start: new Date('2026-08-30T12:30:00Z'),
  stop: new Date('2027-01-18T00:00:00Z'),
  step: '1d',
};

const LAUNCH = '2026-AUG-30 11:59:09.1827';

const cases = [
  {
    name: 'Roman in cruise — short arc, both ends clamped',
    window: { notBefore: LAUNCH, notAfter: '2026-OCT-12 12:58:00.0000' },
    expect: {
      clamped: true,
      clampedStart: true,
      clampedEnd: true,
      // Carried out of the error responses; the successful reply never says it.
      notAfter: '2026-Oct-12 12:58:00',
      notBefore: '2026-Aug-30 11:59:09',
    },
  },
  {
    name: 'Roman after L2 arrival — long arc, only the launch day clamps',
    window: { notBefore: LAUNCH, notAfter: '2027-DEC-31 00:00:00.0000' },
    // arcClamped drives a UI warning about the path stopping short of L2.
    // A start clamp is routine for any post-launch craft and must not raise it,
    // or the warning can never clear itself once JPL issues a full arc.
    expect: { clamped: false, clampedStart: true, clampedEnd: false, notAfter: null },
  },
  {
    name: 'JWST — request sits inside the window, nothing to clamp',
    window: { notBefore: '2021-DEC-25 13:20:00.0000', notAfter: '2031-SEP-06 23:59:00.0000' },
    expect: { clamped: false, clampedStart: false, clampedEnd: false, notAfter: null },
  },
];

// Hubble's arc is requested at minute resolution, and its ephemeris really did
// end 2027-Feb-16 07:27:50 when this was written. A request running past that
// must clamp to the minute, not to a day, or a low orbit loses most of a day.
cases.push({
  name: 'Hubble at minute resolution — end clamps inside the same day',
  window: { notBefore: '1990-APR-25 00:00:00.0000', notAfter: '2027-FEB-16 07:27:50.3077' },
  request: {
    start: new Date('2027-02-15T22:00:00Z'), stop: new Date('2027-02-16T23:00:00Z'),
    step: '2m', precise: true,
  },
  expect: { clamped: true, clampedStart: false, clampedEnd: true, notAfter: '2027-Feb-16 07:27:50' },
  lastWindow: "'2027-02-15 22:00'..'2027-02-16 07:26'",
});

let failures = 0;

for (const c of cases) {
  const state = stubHorizons(c.window);
  let got;
  try {
    got = await vectors('-211', c.request ?? ROMAN_REQUEST);
  } catch (err) {
    console.error(`✗ ${c.name}\n    threw: ${err.message}`);
    failures += 1;
    continue;
  }

  const actual = {
    clamped: got.clamped,
    clampedStart: got.clampedStart,
    clampedEnd: got.clampedEnd,
    notAfter: got.coverage.notAfter,
    ...('notBefore' in c.expect ? { notBefore: got.coverage.notBefore } : {}),
  };

  const bad = Object.entries(c.expect).filter(([k, v]) => actual[k] !== v);
  if (c.lastWindow && state.windows.at(-1) !== c.lastWindow) {
    bad.push(['lastWindow', c.lastWindow]);
    actual.lastWindow = state.windows.at(-1);
  }

  // Every retry must narrow the window. Identical consecutive requests are the
  // exact signature of the bug this file exists to catch.
  const repeated = state.windows.length !== new Set(state.windows).size;

  if (bad.length || repeated) {
    failures += 1;
    console.error(`✗ ${c.name}`);
    for (const [k, v] of bad) console.error(`    ${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(actual[k])}`);
    if (repeated) console.error(`    re-sent an identical window: ${state.windows.join(' -> ')}`);
  } else {
    console.log(`✓ ${c.name}  (${state.requests} request${state.requests === 1 ? '' : 's'}: ${state.windows.join(' -> ')})`);
  }
}

// --- an arc that ends before "now" ---------------------------------------------
// Roman's short arc sometimes runs out before JPL re-issues it. Two failures
// hid there, and either one aborted the whole telescope fetch:
//  - a stop clamped back to 12:58 still sits after a 06:00 start, so the
//    empty-window check passed, yet both go out as the same date and Horizons
//    answers "start must be earlier than stop";
//  - currentPosition() had nothing to fall back on once the window was empty.
const hz = (d) => {
  const M = Object.keys(MONTHS);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${M[d.getUTCMonth()]}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00.0000`;
};
const sent = (d) => `'${d.toISOString().slice(0, 16).replace('T', ' ')}'`;
const ending = [];

{
  const name = 'Stop clamped onto the start date — empty, never sent as start = stop';
  const state = stubHorizons({ notBefore: LAUNCH, notAfter: '2026-OCT-12 12:58:00.0000' });
  let err = null;
  try {
    await vectors('-211', { start: new Date('2026-10-11T06:00:00Z'), stop: new Date('2026-10-13T06:00:00Z') });
  } catch (e) { err = e; }
  const bad = [];
  if (!err || !/empty after clamping/.test(err.message)) bad.push(`expected the empty-window error, got ${err?.message ?? 'success'}`);
  if (err?.coverage?.notAfter !== '2026-Oct-12 12:58:00') bad.push(`coverage not carried on the error: ${JSON.stringify(err?.coverage)}`);
  if (state.windows.some((w) => w.split('..')[0] === w.split('..')[1])) bad.push(`sent start = stop: ${state.windows.join(' -> ')}`);
  ending.push({ name, bad, windows: state.windows });
}

// Where the arc ends relative to now decides which path currentPosition takes.
// A same-day end was the gap the first fix left: the daily window still
// clamped to nothing and the error was re-thrown.
const NOW = new Date('2026-12-09T16:40:00Z');
const HOUR = 3600000;
for (const [label, endsIn, expect] of [
  ['48 h ago', -48 * HOUR, 'stale'],
  ['1 h ago', -1 * HOUR, 'stale'],
  ['in 1 h, same UTC day', 1 * HOUR, 'now'],
  ['in 3 h, same UTC day', 3 * HOUR, 'now'],
  ['in 30 h, tomorrow', 30 * HOUR, 'daily'],
]) {
  const name = `Current position, arc ends ${label} — ${{
    stale: 'its last sample, flagged stale', now: 'a sample at now', daily: 'the daily sample',
  }[expect]}`;
  const end = new Date(NOW.getTime() + endsIn);
  const state = stubHorizons({ notBefore: LAUNCH, notAfter: hz(end) });
  let got = null;
  let err = null;
  try { got = await currentPosition('-211', NOW); } catch (e) { err = e; }
  const bad = [];
  if (err) bad.push(`threw: ${err.message}`);
  if (got && Boolean(got.stale) !== (expect === 'stale')) bad.push(`stale: ${got.stale}`);
  if (got && expect !== 'daily' && !got.coverage?.notAfter) bad.push(`coverage.notAfter dropped: ${JSON.stringify(got.coverage)}`);
  // Minute resolution, five minutes inside the TDB limit — or ending at now.
  const at = expect === 'stale' ? end.getTime() - 300000 : NOW.getTime();
  const want = expect === 'daily'
    ? '2026-12-08..2026-12-10'
    : `${sent(new Date(at - 300000))}..${sent(new Date(at))}`;
  if (state.windows.at(-1) !== want) bad.push(`last window ${state.windows.at(-1)}, expected ${want}`);
  ending.push({ name, bad, windows: state.windows });
}

for (const c of ending) {
  if (c.bad.length) {
    failures += 1;
    console.error(`✗ ${c.name}`);
    for (const b of c.bad) console.error(`    ${b}`);
  } else {
    console.log(`✓ ${c.name}  (${c.windows.length} request${c.windows.length === 1 ? '' : 's'}: ${c.windows.join(' -> ')})`);
  }
}

// --- transient HTTP handling -----------------------------------------------
// The first CI run died on a 503 from the Sun query 0.4s in, with no retry.
const OK_BODY = '$$SOE\n2461284.5, A.D. 2026-Sep-01 00:00:00.0000, 1.0E+05, 2.0E+05, 3.0E+05,\n$$EOE';

/** Replies with `statuses` in order, then 200s forever. Returns the call count. */
function stubStatuses(statuses) {
  const state = { requests: 0 };
  globalThis.fetch = async () => {
    const s = statuses[state.requests];
    state.requests += 1;
    if (s === undefined || s === 200) {
      return { ok: true, status: 200, text: async () => OK_BODY };
    }
    if (s === 'throw') throw new Error('socket hang up');
    return { ok: false, status: s, text: async () => '' };
  };
  return state;
}

const WIDE = { start: new Date('2026-09-01T00:00:00Z'), stop: new Date('2026-09-05T00:00:00Z') };

const transient = [
  { name: '503 then success — retried, not surfaced', statuses: [503], throws: false, requests: 2 },
  { name: '429 then success — retried, not surfaced', statuses: [429], throws: false, requests: 2 },
  { name: 'network throw then success — retried', statuses: ['throw'], throws: false, requests: 2 },
  { name: '503 every time — gives up after 3', statuses: [503, 503, 503], throws: true, requests: 3 },
  // A malformed request is not transient; retrying only hammers JPL.
  { name: '400 — fails immediately, no retry', statuses: [400], throws: true, requests: 1 },
];

for (const c of transient) {
  const state = stubStatuses(c.statuses);
  let threw = false;
  try {
    await vectors('-170', WIDE);
  } catch {
    threw = true;
  }
  const bad = [];
  if (threw !== c.throws) bad.push(`expected ${c.throws ? 'a throw' : 'success'}, got the opposite`);
  if (state.requests !== c.requests) bad.push(`expected ${c.requests} request(s), made ${state.requests}`);
  if (bad.length) {
    failures += 1;
    console.error(`✗ ${c.name}`);
    for (const b of bad) console.error(`    ${b}`);
  } else {
    console.log(`✓ ${c.name}  (${state.requests} request${state.requests === 1 ? '' : 's'})`);
  }
}

const total = cases.length + ending.length + transient.length;
if (failures) {
  console.error(`\nFAIL — ${failures} of ${total} cases`);
  process.exit(1);
}
console.log(`\nPASS — ${total} cases`);
