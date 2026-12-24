/**
 * What to fall back on when a fetch fails: what the live site already shows.
 *
 * Every run starts from a fresh checkout, so the file on disk is always the
 * committed seed, weeks or months old. A fetcher that failed used to publish
 * that over a snapshot a few hours old.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

/** The newer of two snapshots with a `part` in them (`bodies`, `rockets`, `feeds`); either may be missing or something else entirely. */
export function newer(a, b, part) {
  const at = (s) => (s?.[part] && Date.parse(s.generatedAt)) || 0;
  return at(a) || at(b) ? (at(a) >= at(b) ? a : b) : null;
}

/** The last good snapshot for `file`: the live site's in Actions, else the one on disk. */
export async function lastSnapshot(file, part) {
  const disk = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  if (!process.env.GITHUB_REPOSITORY) return newer(disk, null, part);
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
  const url = `https://${owner}.github.io/${repo}/data/${basename(file)}`;
  const live = await fetch(url, { signal: AbortSignal.timeout(20_000) })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!live) console.warn(`  nothing usable at ${url}`);
  return newer(live, disk, part);
}

/** Put the last good snapshot in place of one that couldn't be fetched. Returns a note for the log. */
export async function keepLast(file, part) {
  const last = await lastSnapshot(file, part);
  if (!last) return 'nothing to keep';
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(last));
  return `kept ${last.seeded ? 'the seed' : 'the last snapshot'}, from ${last.generatedAt}`;
}

/**
 * One part of a snapshot, such as a telescope, from the last one, dated with
 * the run that fetched it. Never from a seed: that would pass for fetched.
 */
export function keptPart(value, last) {
  if (!value || last.seeded) return null;
  return { ...value, keptFrom: value.keptFrom ?? last.generatedAt };
}
