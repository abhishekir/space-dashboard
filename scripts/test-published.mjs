/**
 * Offline test of what a failed fetch leaves behind.
 *
 * In Actions the file on disk is the committed seed, so a fetcher that failed
 * used to put the live site back weeks. Runs the real fetchers with every
 * upstream API down and a stand-in for the live site.
 * Run: npm run test:published
 */
import { mkdtemp, mkdir, readFile, writeFile, cp, symlink, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keptPart, newer } from './lib/published.mjs';
import { heldElements } from './lib/tle.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  — ${detail}` : ''}`);
}

const FETCHERS = [['telescopes', 'bodies'], ['spacex', 'rockets'], ['news', 'feeds']];
const SEED_AT = '2026-09-20T08:00:00.000Z';
const LIVE_AT = '2026-12-24T10:00:00.000Z';

// A copy of the scripts, so that nothing here touches the committed snapshots.
const dir = await mkdtemp(join(tmpdir(), 'published-'));
try {
  await cp(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true });
  await cp(join(ROOT, 'package.json'), join(dir, 'package.json'));
  await symlink(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  await mkdir(join(dir, 'public/data'), { recursive: true });
  // Everything is down but the site itself; LIVE says what that answers.
  await writeFile(join(dir, 'net.mjs'), `
    globalThis.setTimeout = ((real) => (f, ms, ...a) => real(f, Math.min(ms, 1), ...a))(setTimeout); // no real waiting
    globalThis.fetch = async (url) => {
      if (!String(url).startsWith('https://someone.github.io/space-dashboard/data/')) return new Response('down', { status: 503 });
      if (process.env.LIVE === 'none') return new Response('<html>', { status: 404 });
      if (process.env.LIVE === 'junk') return new Response('<html>', { status: 200 });
      const part = { telescopes: 'bodies', spacex: 'rockets', news: 'feeds' }[String(url).split('/').at(-1).split('.')[0]];
      return Response.json({ generatedAt: '${LIVE_AT}', [part]: { from: 'live' } });
    };`);

  const run = async ([name, part], live, inActions = true) => {
    const file = join(dir, `public/data/${name}.json`);
    await writeFile(file, JSON.stringify({ generatedAt: SEED_AT, seeded: true, [part]: { from: 'seed' } }));
    const env = { ...process.env, LIVE: live };
    delete env.GITHUB_REPOSITORY;
    if (inActions) env.GITHUB_REPOSITORY = 'someone/space-dashboard';
    const { status } = spawnSync(process.execPath, ['--import', join(dir, 'net.mjs'), join(dir, `scripts/fetch-${name}.mjs`)], { env, timeout: 60_000 });
    const out = JSON.parse(await readFile(file, 'utf8'));
    return { status, from: out[part].from, at: out.generatedAt, seeded: Boolean(out.seeded) };
  };

  for (const f of FETCHERS) {
    const [a, none, junk, local] = [
      await run(f, 'ok'), await run(f, 'none'), await run(f, 'junk'), await run(f, 'ok', false)];
    check(`${f[0]}: a failed fetch keeps what the site shows`, a.from === 'live' && a.at === LIVE_AT && !a.seeded, `dated ${a.at}`);
    check(`${f[0]}: and the run still says it failed`, a.status === 1);
    check(`${f[0]}: with no site to ask, the seed stays`, none.from === 'seed' && none.status === 1);
    check(`${f[0]}: a web page in place of data is ignored`, junk.from === 'seed' && junk.status === 1);
    check(`${f[0]}: outside Actions the file on disk is left alone`, local.from === 'seed' && local.status === 1);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}

{
  const old = { generatedAt: SEED_AT, bodies: {} };
  const live = { generatedAt: LIVE_AT, bodies: {} };
  check('the newer snapshot wins, whichever side it is on', newer(live, old, 'bodies') === live && newer(old, live, 'bodies') === live);
  check('a snapshot without its part is not one', newer({ generatedAt: LIVE_AT }, old, 'bodies') === old && newer(null, null, 'bodies') === null);
  check('a kept telescope is dated, and keeps its first date',
    keptPart({ arc: [] }, live).keptFrom === LIVE_AT && keptPart({ arc: [], keptFrom: SEED_AT }, live).keptFrom === SEED_AT);
  check('a telescope is never kept from a seed', keptPart({ arc: [] }, { ...old, seeded: true }) === null && keptPart(undefined, live) === null);
}

{
  // CelesTrak gives each two-hourly update once, and firewalls whoever keeps asking.
  const now = new Date('2026-12-24T12:00:00Z');
  const body = (fetchedAt, id = 33053) => ({ elementsFetchedAt: fetchedAt, elements: { NORAD_CAT_ID: id, EPOCH: 'e', MEAN_MOTION: 15 } });
  check("Fermi's elements are used again for two hours", heldElements(body('2026-12-24T10:01:00Z'), 33053, now)?.fetchedAt === '2026-12-24T10:01:00Z');
  check('and then fetched again', heldElements(body('2026-12-24T09:59:00Z'), 33053, now) === null);
  check("another object's, or none, are not used",
    heldElements(body('2026-12-24T11:00:00Z', 1), 33053, now) === null && heldElements({}, 33053, now) === null && heldElements(undefined, 33053, now) === null);
}

console.log(failures ? `\nFAILED — ${failures}` : '\nPASS');
process.exit(failures ? 1 : 0);
