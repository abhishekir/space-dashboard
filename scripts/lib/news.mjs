/**
 * Spaceflight News API client and the page's news feeds.
 *
 * SNAPI refuses more than 5 requests a second from one address (HTTP 429;
 * `DEFAULT_THROTTLE_RATES` in its source, not in its docs). We need 16. Sent as
 * fast as they would go, most runs were refused, and one refusal threw away
 * every feed. So: one at a time, spaced out, retried, and each feed on its own.
 */
export const BASE = 'https://api.spaceflightnewsapi.net/v4';

export const FEEDS = {
  jwst: ['James Webb', 'JWST'],
  roman: ['Nancy Grace Roman', 'Roman Space Telescope'],
  euclid: ['Euclid telescope', 'Euclid ESA'],
  hubble: ['Hubble'],
  chandra: ['Chandra X-ray', 'Chandra Observatory'],
  tess: ['TESS', 'Transiting Exoplanet Survey Satellite'],
  fermi: ['Fermi Gamma-ray', 'Fermi telescope'],
  falcon9: ['Falcon 9'],
  falconheavy: ['Falcon Heavy'],
  starship: ['Starship'],
};

/**
 * SNAPI's search matches word prefixes, so "TESS" also returns "Tessera" and
 * friends. A feed listed here keeps only articles whose title or summary
 * matches its pattern as a whole word.
 */
const MUST_MATCH = {
  tess: /\bTESS\b|Transiting Exoplanet Survey/,
};

const GAP_MS = 400; // half the allowed rate: GitHub's runners share addresses
const ATTEMPTS = 4;
const MAX_WAIT_MS = 30_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function search(term, { limit = 8, wait = sleep } = {}) {
  const url = `${BASE}/articles/?search=${encodeURIComponent(term)}&limit=${limit}&ordering=-published_at`;
  let error;
  for (let i = 0; i < ATTEMPTS; i++) {
    await wait(GAP_MS);
    let after = 0;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return (await res.json()).results ?? [];
      error = new Error(`SNAPI HTTP ${res.status} for "${term}"`);
      // Any other 4xx means this request is wrong, and would be again.
      if (res.status < 500 && res.status !== 429) throw Object.assign(error, { final: true });
      after = Number(res.headers.get('retry-after')) * 1000 || 0;
    } catch (err) {
      if (err.final) throw err;
      error = new Error(`SNAPI request failed for "${term}": ${err.message}`);
    }
    if (i < ATTEMPTS - 1) await wait(Math.min(Math.max(after, 1000 * 2 ** i), MAX_WAIT_MS));
  }
  throw Object.assign(error, { down: true });
}

function shape(a) {
  return {
    id: a.id,
    title: a.title,
    url: a.url,
    imageUrl: a.image_url ?? null,
    newsSite: a.news_site,
    summary: a.summary ?? '',
    publishedAt: a.published_at,
  };
}

/**
 * Every feed, fresh where SNAPI answered. A feed that failed is left out of
 * `feeds` and explained in `failed`.
 */
export async function fetchFeeds({ wait } = {}) {
  const feeds = {};
  const failed = {};
  let down = null;
  for (const [key, terms] of Object.entries(FEEDS)) {
    // Refused to the end once, it would be again: don't wait it out ten times.
    if (down) { failed[key] = down; continue; }
    try {
      const found = [];
      for (const t of terms) found.push(...await search(t, { wait }));
      const seen = new Set();
      feeds[key] = found
        .map(shape)
        .filter((a) => (seen.has(a.id) ? false : seen.add(a.id)))
        .filter((a) => !MUST_MATCH[key] || MUST_MATCH[key].test(`${a.title} ${a.summary}`))
        .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
        .slice(0, 10);
    } catch (err) {
      failed[key] = err.message;
      if (err.down) down = err.message;
    }
  }
  return { feeds, failed };
}

/**
 * The snapshot to write: what was fetched, with each failed feed kept from
 * `previous`. `kept` dates those feeds, so an old one can't pass for new.
 */
export function mergeNews({ feeds, failed }, previous, now = new Date()) {
  if (!Object.keys(feeds).length) return previous;
  const out = {};
  const kept = {};
  for (const key of Object.keys(FEEDS)) {
    out[key] = feeds[key] ?? previous?.feeds?.[key] ?? [];
    if (key in failed) kept[key] = previous?.kept?.[key] ?? previous?.generatedAt ?? null;
  }
  return {
    generatedAt: now.toISOString(), source: BASE, feeds: out,
    ...(Object.keys(kept).length ? { kept } : {}),
  };
}

/** The newer of two snapshots; either may be missing or not a snapshot at all. */
export function newer(a, b) {
  const at = (s) => (s?.feeds && Date.parse(s.generatedAt)) || 0;
  return at(a) || at(b) ? (at(a) >= at(b) ? a : b) : null;
}
