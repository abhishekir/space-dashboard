#!/usr/bin/env node
/**
 * Offline unit tests for scripts/fetch-spacex.mjs: ISO-8601 durations,
 * LL2 launch shaping (placeholder filtering, turnaround parsing, timelines),
 * outcome/landing tallies, and upcoming-vs-flown deduplication.
 */
import { isoSeconds, shape, tally, upcomingFor } from './fetch-spacex.mjs';

let failed = 0;
let checks = 0;
const check = (name, ok, got = '') => {
  checks += 1;
  if (ok) return;
  failed += 1;
  console.error(`  ✗ ${name}${got === '' ? '' : ` — got ${JSON.stringify(got)}`}`);
};

// --- isoSeconds --------------------------------------------------------------
check('PT2M20S -> 140', isoSeconds('PT2M20S') === 140, isoSeconds('PT2M20S'));
check('-PT1H -> -3600', isoSeconds('-PT1H') === -3600, isoSeconds('-PT1H'));
check('P1DT3H -> 97200', isoSeconds('P1DT3H') === 97200, isoSeconds('P1DT3H'));
check('fractional PT1.5S -> 1.5', isoSeconds('PT1.5S') === 1.5, isoSeconds('PT1.5S'));
check('invalid duration -> null', isoSeconds('not-a-duration') === null, isoSeconds('not-a-duration'));
check('null/empty -> null', isoSeconds(null) === null && isoSeconds('') === null);

// --- shape -------------------------------------------------------------------
const raw = {
  id: 'launch-1',
  name: 'Falcon 9 Block 5 | Test Mission',
  net: '2026-10-10T12:00:00Z',
  net_precision: { name: 'Minute' },
  window_start: '2026-10-10T12:00:00Z',
  window_end: '2026-10-10T14:00:00Z',
  status: { name: 'Go for Launch', abbrev: 'Go', description: 'Ready' },
  rocket: {
    configuration: { id: 164, name: 'Falcon 9', full_name: 'Falcon 9 Block 5' },
    launcher_stage: [
      {
        type: 'Core',
        launcher: { serial_number: 'B1076' },
        launcher_flight_number: 18,
        reused: true,
        turn_around_time: 'P42DT6H',
        landing: { attempt: true, success: true, landing_location: { name: 'Landing Zone 1', abbrev: 'LZ-1' } },
      },
      {
        type: 'Side Booster',
        launcher: { serial_number: 'Unknown FH' },
        launcher_flight_number: null,
        reused: null,
        turn_around_time: 'bad-format',
        landing: { attempt: true, success: false, landing_location: { name: 'Atlantic Ocean', abbrev: 'ATL' } },
      },
    ],
    spacecraft_stage: [{
      spacecraft: { name: 'Endeavour', serial_number: 'C206', spacecraft_config: { name: 'Crew Dragon 2' } },
      launch_crew: [{ id: 1 }, { id: 2 }],
      destination: 'International Space Station',
    }],
  },
  pad: { name: 'LC-39A', location: { name: 'KSC' }, latitude: '28.608', longitude: '-80.604' },
  mission: { name: 'Test', description: 'Desc', type: 'Human Exploration', orbit: { name: 'LEO', abbrev: 'LEO' } },
  timeline: [
    { relative_time: 'PT2M25S', type: { description: 'MECO' } },
    { relative_time: '-PT38M', type: { abbrev: 'Propellant load' } },
    { relative_time: 'invalid', type: { description: 'Dropped' } },
  ],
};

const s = shape(raw);
check('family extracted', s.family === 'Falcon 9', s.family);
check('pad lat/lon converted to numbers', s.pad.latitude === 28.608 && s.pad.longitude === -80.604, s.pad);
check('known booster serial preserved', s.boosters[0].serial === 'B1076', s.boosters[0].serial);
check('valid turnaround parsed to days', s.boosters[0].turnaroundDays === 42, s.boosters[0].turnaroundDays);
check('placeholder "Unknown FH" cleared to null', s.boosters[1].serial === null, s.boosters[1].serial);
check('unparseable turnaround is null, never 0', s.boosters[1].turnaroundDays === null, s.boosters[1].turnaroundDays);
check('spacecraft crew counted', s.spacecraft?.crew === 2, s.spacecraft);
check('timeline sorted and invalid entries dropped',
  s.timeline.length === 2 && s.timeline[0].t === -2280 && s.timeline[1].t === 145, s.timeline);

// --- tally -------------------------------------------------------------------
const stats = tally([
  { status: { abbrev: 'Success' }, boosters: [{ landing: { attempt: true, success: true } }] },
  { status: { abbrev: 'Partial Failure' }, boosters: [{ landing: { attempt: true, success: false } }, { landing: { attempt: false, success: null } }] },
  { status: { abbrev: 'TBD' }, boosters: [] },
]);
check('tally outcomes', stats.outcomes.success === 1 && stats.outcomes.failure === 1 && stats.outcomes.other === 1, stats.outcomes);
check('tally landings', stats.landings.attempted === 2 && stats.landings.succeeded === 1, stats.landings);

// --- upcomingFor -------------------------------------------------------------
const prev = [{ id: 'already-flown', family: 'Falcon 9', status: { abbrev: 'Success' } }];
const up = [
  { id: 'already-flown', family: 'Falcon 9', status: { abbrev: 'Go' } },
  { id: 'in-flight', family: 'Falcon 9', status: { abbrev: 'In Flight' } },
  { id: 'other-rocket', family: 'Starship', status: { abbrev: 'Go' } },
  { id: 'next-f9', family: 'Falcon 9', status: { abbrev: 'TBC' } },
];
const mine = upcomingFor(up, prev, 'Falcon 9');
check('upcomingFor filters family, history, and flown statuses',
  mine.length === 1 && mine[0].id === 'next-f9', mine.map((x) => x.id));

console.log(failed ? `\nFAILED ${failed} of ${checks}` : `PASS — ${checks} checks`);
process.exit(failed ? 1 : 0);
