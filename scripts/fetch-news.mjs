/**
 * Per-program news from the Spaceflight News API (free, no key, CORS-enabled,
 * same nonprofit that runs Launch Library 2).
 * Writes public/data/news.json.
 *
 * We still fetch this server-side so every panel on the page reads from one
 * static snapshot and the site works with zero upstream calls at view time.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchFeeds, mergeNews, newer } from './lib/news.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'public/data/news.json');

/**
 * What to fall back on. In Actions the file on disk is always the committed
 * seed, weeks old, so ask the live site what it is showing.
 */
async function lastSnapshot() {
  const seed = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => null);
  if (!process.env.GITHUB_REPOSITORY) return seed;
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
  const url = `https://${owner}.github.io/${repo}/data/news.json`;
  const live = await fetch(url, { signal: AbortSignal.timeout(20_000) })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!live) console.warn(`  nothing usable at ${url}`);
  return newer(live, seed);
}

async function main() {
  const result = await fetchFeeds();
  const failed = Object.entries(result.failed);
  for (const [key, why] of failed) console.warn(`  ${key}: ${why}`);

  const payload = mergeNews(result, failed.length ? await lastSnapshot() : null);
  if (payload) {
    await mkdir(dirname(OUT), { recursive: true });
    await writeFile(OUT, JSON.stringify(payload, null, 2));
  }
  // Nothing new at all: the last snapshot is in place, but the run should say so.
  if (!Object.keys(result.feeds).length) throw new Error(`no feed answered; ${payload ? `kept ${payload.generatedAt}` : 'nothing to keep'}`);

  console.log(
    'news.json written — ' +
    Object.entries(payload.feeds).map(([k, v]) => `${k}:${v.length}${payload.kept && k in payload.kept ? ' (kept)' : ''}`).join(' '),
  );
}

main().catch((err) => {
  console.error('fetch-news failed:', err.message);
  process.exit(1);
});
