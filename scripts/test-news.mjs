/**
 * Offline test of the news fetch: pacing, retries, and what is kept when
 * Spaceflight News refuses.
 *
 * It shipped sending 16 requests at once to a server that allows 5 a second,
 * and throwing away every feed on the first refusal: 7 of the 9
 * runs to 24 December 2026 got no news at all. Stubs globalThis.fetch with a server that
 * counts requests per second on a virtual clock.
 * Run: npm run test:news
 */
import { FEEDS, fetchFeeds, mergeNews, newer } from './lib/news.mjs';

const KEYS = Object.keys(FEEDS);
const TERMS = Object.values(FEEDS).flat();

/** `others(t)`: requests someone else on our address made in the second before t. `fail(term, n)`: a status to answer with. */
function stubSnapi({ others = () => 0, fail = () => null } = {}) {
  const s = { now: 0, requests: 0, refused: 0, busiest: 0, times: [] };
  const wait = async (ms) => { s.now += ms; };
  globalThis.fetch = async (url) => {
    const term = new URL(url).searchParams.get('search');
    s.requests += 1;
    s.now += 50; // a fast answer, which is when a rate limit bites
    s.times.push(s.now);
    const inLastSecond = s.times.filter((t) => t > s.now - 1000).length;
    s.busiest = Math.max(s.busiest, inLastSecond);
    let status = fail(term, s.requests);
    if (status == null && inLastSecond + others(s.now) > 5) status = 429;
    if (status === 'timeout') throw new Error('The operation was aborted due to timeout');
    if (status) {
      if (status === 429) s.refused += 1;
      return { ok: false, status, headers: new Headers(status === 429 ? { 'retry-after': '1' } : {}) };
    }
    const id = TERMS.indexOf(term);
    return {
      ok: true, status: 200, headers: new Headers(),
      json: async () => ({ results: [{ id, title: `TESS ${term}`, url: 'u', news_site: 'x', summary: '', published_at: '2026-12-24T00:00:00Z' }] }),
    };
  };
  return { s, wait };
}

const LIVE = {
  generatedAt: '2026-12-23T10:00:00Z',
  feeds: Object.fromEntries(KEYS.map((k) => [k, [{ id: `old-${k}` }]])),
  kept: { tess: '2026-12-20T10:00:00Z' },
};
const NOW = new Date('2026-12-24T12:00:00Z');

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  — ${detail}` : ''}`);
}

{
  const { s, wait } = stubSnapi();
  const r = await fetchFeeds({ wait });
  check('a normal run is never refused', s.refused === 0 && s.requests === TERMS.length && Object.keys(r.feeds).length === KEYS.length,
    `${s.requests} requests, at most ${s.busiest} in a second, ${(s.now / 1000).toFixed(1)} s`);
  check('nothing is marked as kept', !('kept' in mergeNews(r, null, NOW)));
}
{
  // Another job on the same runner address uses up the allowance now and then.
  const { s, wait } = stubSnapi({ others: (t) => (Math.floor(t / 1500) % 3 === 0 ? 5 : 0) });
  const r = await fetchFeeds({ wait });
  check('a shared address: refusals are retried', s.refused > 0 && !Object.keys(r.failed).length, `${s.refused} refused, all feeds fresh`);
}
{
  const { s, wait } = stubSnapi({ fail: (term) => (term === 'Hubble' ? 400 : null) });
  const r = await fetchFeeds({ wait });
  const out = mergeNews(r, LIVE, NOW);
  check('one bad request costs one feed, and is not repeated',
    s.requests === TERMS.length && Object.keys(r.failed).join() === 'hubble' && out.feeds.hubble[0].id === 'old-hubble' && out.feeds.jwst[0].id !== 'old-jwst');
  check('the kept feed carries its own date', JSON.stringify(out.kept) === JSON.stringify({ hubble: LIVE.generatedAt }));
}
{
  // SNAPI goes away partway through.
  const { s, wait } = stubSnapi({ fail: (_, n) => (n > 6 ? 'timeout' : null) });
  const r = await fetchFeeds({ wait });
  const out = mergeNews(r, LIVE, NOW);
  check('an outage keeps what was fetched and gives up once', Object.keys(r.feeds).join() === 'jwst,roman,euclid' && s.requests === 10, `${s.requests} requests, ${(s.now / 1000).toFixed(1)} s`);
  check('a feed kept twice keeps its first date', out.kept.tess === LIVE.kept.tess && out.kept.hubble === LIVE.generatedAt);
  check('every feed is still there', KEYS.every((k) => out.feeds[k].length));
}
{
  const { wait } = stubSnapi({ fail: () => 503 });
  const r = await fetchFeeds({ wait });
  check('a full outage leaves the last snapshot as it was, date and all', mergeNews(r, LIVE, NOW) === LIVE);
  check('and nothing to keep is null, not an empty page', mergeNews(r, null, NOW) === null);
}
{
  const seed = { generatedAt: '2026-12-08T20:44:17Z', feeds: {} };
  check('the live snapshot beats an older seed', newer(LIVE, seed) === LIVE && newer(seed, LIVE) === LIVE);
  check('an answer that is not a snapshot is ignored', newer({ hello: 1 }, seed) === seed && newer(null, seed) === seed && newer(null, null) === null);
}

console.log(failures ? `\nFAILED — ${failures}` : '\nPASS');
process.exit(failures ? 1 : 0);
