/**
 * Fetches SpaceX launch data — Falcon 9, Falcon Heavy, Starship — from The
 * Space Devs' Launch Library 2. Writes public/data/spacex.json.
 *
 * Rate limits (why this MUST run in CI, not the browser):
 *   - 15 requests/hour unauthenticated, per IP
 *   - more with a key (set LL2_API_KEY), which is for paying supporters
 *   - CORS is disabled, so a browser fetch fails outright
 *
 * Budget: 4 requests per run — one upcoming list for all SpaceX launches, and
 * one recent-history list per rocket. Separate history calls because Falcon 9
 * flies every few days: in a single combined list, Falcon Heavy's and
 * Starship's last flights fall off the end within weeks.
 *
 * LL2 SILENTLY IGNORES filters it does not support — `__in` lists included —
 * and returns every provider's launches as if unfiltered. Only filters checked
 * against the live API are used below, and every list is still re-checked
 * client-side by rocket family, so a filter that stops working cannot mix
 * rockets (or other companies' launches) into a tab. At the 30-minute
 * refresh that is 8 req/hour, inside the unauthenticated cap. Runner IPs are
 * shared, so a run can still be refused; the last launches are kept then.
 *
 * Set LL2_DEV=1 to use lldev.thespacedevs.com: no rate limit, stale data.
 * Use that while iterating so you do not burn the real quota.
 *
 * `--seed` marks the output as the committed seed snapshot (real data,
 * captured live, flagged so the UI says "seed data" rather than "updated").
 */
import { realpathSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keepLast } from './lib/published.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'public/data/spacex.json');
const SEED = process.argv.includes('--seed');

const BASE = process.env.LL2_DEV
  ? 'https://lldev.thespacedevs.com/2.3.0'
  : 'https://ll.thespacedevs.com/2.3.0';

const headers = { Accept: 'application/json' };
if (process.env.LL2_API_KEY) headers.Authorization = `Token ${process.env.LL2_API_KEY}`;

/** SpaceX's LL2 agency id (lsp__id). */
const SPACEX = 121;

/**
 * `family` is LL2's configuration *name* ("Falcon 9", "Falcon Heavy",
 * "Starship"), shared by every version of a rocket. `history` is the filter
 * for that rocket's past flights: exact configuration ids for Falcon
 * (164 = Falcon 9 Block 5, 161 = Falcon Heavy), and for Starship — filed
 * under V1, V2, V3 and a generic config — the text search the original
 * Starship fetcher used, which spans every version.
 */
export const ROCKETS = {
  falcon9: { name: 'Falcon 9', family: 'Falcon 9', history: 'rocket__configuration__id=164', previous: 12 },
  falconheavy: { name: 'Falcon Heavy', family: 'Falcon Heavy', history: 'rocket__configuration__id=161', previous: 6 },
  starship: { name: 'Starship', family: 'Starship', history: `search=Starship&lsp__id=${SPACEX}`, previous: 12 },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ll2(path, { attempts = 3 } = {}) {
  let last = '';
  for (let i = 0; i < attempts; i++) {
    let res;
    try {
      res = await fetch(`${BASE}${path}`, { headers, signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      last = err.message;
      if (i === attempts - 1) break;
      await sleep(500 * 2 ** i);
      continue;
    }
    if (res.status === 429) {
      throw new Error('LL2 rate limit hit (15/hr unauthenticated). Set LL2_API_KEY or LL2_DEV=1.');
    }
    if (res.ok) return res.json();
    last = `HTTP ${res.status}`;
    if (res.status < 500) throw new Error(`LL2 HTTP ${res.status} on ${path}`);
    if (i < attempts - 1) await sleep(500 * 2 ** i);
  }
  throw new Error(`LL2 unavailable on ${path} after ${attempts} attempts (${last})`);
}

/** ISO-8601 duration ("PT2M20S", "-PT1H", "P1DT3H") -> seconds, or null. */
export function isoSeconds(s) {
  const m = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(s ?? '');
  if (!m) return null;
  const v = (+m[2] || 0) * 86400 + (+m[3] || 0) * 3600 + (+m[4] || 0) * 60 + (+m[5] || 0);
  return m[1] ? -v : v;
}

/** First-stage cores: serial, how many times flown, and where it lands. */
function boosters(l) {
  return (l.rocket?.launcher_stage ?? []).map((st) => {
    const turn = st.turn_around_time ? isoSeconds(st.turn_around_time) : null;
    return {
      type: st.type ?? null, // "Core", "Side Booster" on Falcon Heavy
      // LL2 fills unassigned cores with placeholders like "Unknown FH".
      serial: /^unknown/i.test(st.launcher?.serial_number ?? '') ? null : (st.launcher?.serial_number ?? null),
      flightNumber: st.launcher_flight_number ?? null,
      reused: st.reused ?? null,
      turnaroundDays: turn != null ? Math.round(turn / 86400) : null,
      landing: st.landing ? {
        attempt: st.landing.attempt ?? null,
        success: st.landing.success ?? null,
        description: st.landing.description ?? null,
        location: st.landing.landing_location?.name ?? null,
        abbrev: st.landing.landing_location?.abbrev ?? null,
      } : null,
    };
  });
}

/** Trim LL2's very large launch objects down to what the UI actually renders. */
export function shape(l) {
  return {
    id: l.id,
    name: l.name,
    net: l.net,
    netPrecision: l.net_precision?.name ?? null,
    windowStart: l.window_start,
    windowEnd: l.window_end,
    status: {
      name: l.status?.name ?? null,
      abbrev: l.status?.abbrev ?? null,
      description: l.status?.description ?? null,
    },
    rocket: l.rocket?.configuration?.full_name ?? l.rocket?.configuration?.name ?? null,
    configId: l.rocket?.configuration?.id ?? null,
    family: l.rocket?.configuration?.name ?? null,
    pad: {
      name: l.pad?.name ?? null,
      location: l.pad?.location?.name ?? null,
      latitude: l.pad?.latitude != null ? Number(l.pad.latitude) : null,
      longitude: l.pad?.longitude != null ? Number(l.pad.longitude) : null,
    },
    mission: {
      name: l.mission?.name ?? null,
      description: l.mission?.description ?? null,
      type: l.mission?.type ?? null,
      orbit: l.mission?.orbit?.name ?? null,
      orbitAbbrev: l.mission?.orbit?.abbrev ?? null,
    },
    boosters: boosters(l),
    // Dragon (or any spacecraft) riding on top, when the flight carries one.
    spacecraft: (() => {
      const st = (l.rocket?.spacecraft_stage ?? [])[0];
      const sc = st?.spacecraft;
      if (!sc) return null;
      return {
        name: sc.name ?? null,
        serial: sc.serial_number ?? null,
        config: sc.spacecraft_config?.name ?? null,
        crew: (st.launch_crew ?? []).length,
        destination: st.destination ?? null,
      };
    })(),
    // LL2's own event timeline for the flight, when it publishes one. It is
    // often empty; the UI shows its empty state rather than a guessed profile.
    timeline: (l.timeline ?? [])
      .map((e) => ({ t: isoSeconds(e.relative_time), label: e.type?.description ?? e.type?.abbrev ?? null }))
      .filter((e) => e.t != null && e.label)
      .sort((a, b) => a.t - b.t),
    image: l.image?.image_url ?? null,
    webcast: (l.vid_urls ?? []).map((v) => ({ title: v.title, url: v.url }))[0] ?? null,
    failreason: l.failreason || null,
  };
}

/** Outcome tally of the flights returned — labelled as such in the UI. */
export function tally(prev) {
  const outcomes = { success: 0, failure: 0, other: 0 };
  const landings = { attempted: 0, succeeded: 0 };
  for (const l of prev) {
    const s = (l.status.abbrev || '').toLowerCase();
    if (s === 'success') outcomes.success += 1;
    else if (s.includes('fail')) outcomes.failure += 1;
    else outcomes.other += 1;
    for (const b of l.boosters) {
      if (b.landing?.attempt) {
        landings.attempted += 1;
        if (b.landing.success) landings.succeeded += 1;
      }
    }
  }
  return { outcomes, landings };
}

/** Upcoming flights for one family, dropping anything already flown. */
export function upcomingFor(up, prev, family) {
  // LL2's "upcoming" keeps a launch listed for a while after liftoff, so a
  // flight that has already flown (or is in flight) would read as "next".
  // Anything in the history, or with a flown status, is not upcoming.
  const flown = new Set(prev.map((l) => l.id));
  const done = /^(success|failure|partial failure|in flight)$/i;
  return up.filter((l) => l.family === family && !flown.has(l.id) && !done.test(l.status?.abbrev ?? ''));
}

async function main() {
  // 100 is LL2's page maximum: Falcon 9 alone can fill 60 upcoming slots,
  // and Starship's next flight is often months out at the end of the list.
  const [upcoming, ...histories] = await Promise.all([
    ll2(`/launches/upcoming/?lsp__id=${SPACEX}&limit=100&mode=detailed&ordering=net`),
    ...Object.values(ROCKETS).map((r) => ll2(
      `/launches/previous/?${r.history}&limit=${r.previous}&mode=detailed&ordering=-net`,
    )),
  ]);

  const up = (upcoming.results ?? []).map(shape);
  const rockets = {};
  Object.entries(ROCKETS).forEach(([key, r], i) => {
    const prev = (histories[i].results ?? []).map(shape).filter((l) => l.family === r.family);
    const mine = upcomingFor(up, prev, r.family);
    const next = mine[0] ?? null;
    rockets[key] = {
      name: r.name,
      next,
      upcoming: mine.slice(0, 8),
      previous: prev,
      ...tally(prev),
      // Kept under the name the panel already reads.
      profile: next?.timeline ?? [],
    };
  });

  const now = new Date().toISOString();
  const payload = {
    generatedAt: now,
    ...(SEED ? { seeded: true, seedNote: `Captured live from ${BASE} on ${now.slice(0, 10)}.` } : {}),
    source: BASE,
    stale: Boolean(process.env.LL2_DEV),
    rockets,
  };

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload, null, 2));
  console.log(`spacex.json written${SEED ? ' (seed)' : ''}`);
  for (const [key, r] of Object.entries(rockets)) {
    const b = r.next?.boosters?.[0];
    console.log(
      `  ${key.padEnd(12)} next: ${r.next?.name ?? 'none'} @ ${r.next?.net ?? '—'}`
      + `${b?.serial ? ` · ${b.serial} flight ${b.flightNumber}` : ''}`
      + ` · ${r.previous.length} previous · ${r.landings.succeeded}/${r.landings.attempted} landings`
      + ` · timeline ${r.profile.length}`,
    );
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(async (err) => {
    console.error('fetch-spacex failed:', err.message);
    if (!SEED) console.error(`  ${await keepLast(OUT, 'rockets')}`);
    process.exit(1);
  });
}
