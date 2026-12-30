#!/usr/bin/env node
/**
 * Render the dashboard headlessly: screenshots every tab at desktop and mobile,
 * captures console output, and asserts the page actually populated.
 *
 * This is the highest-value dev tool in the repo for a WebGL project. Two bugs
 * that were invisible to the naked eye were caught here:
 *   - a GLSL compile failure that surfaced only as `INVALID_OPERATION: useProgram`
 *   - the Starship stack rendering as a black silhouette (no environment map)
 * Neither is something you would spot by glancing at the page.
 *
 * Usage
 *   npm run build && npm run shots         # serve ./dist and capture
 *   npm run shots -- --dev                 # capture the running vite dev server
 *   npm run shots -- --url https://…       # full capture against a deployed URL
 *   npm run shots -- --smoke --url https://…  # lighter post-deploy smoke (no PNGs)
 *   npm run shots -- --out /tmp/shots
 *
 * Exits non-zero if the page throws, or if any tab fails to populate — so it
 * works as a post-deploy smoke test in CI, not just a screenshotter.
 *
 * Requires: npm i -D playwright && npx playwright install chromium
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir, access } from 'node:fs/promises';
import { extname, join, normalize, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? null : (args[i + 1]?.startsWith('--') ? true : args[i + 1] ?? true);
};

const OUT = resolve(String(flag('out') ?? join(ROOT, 'screenshots')));
const DEV = Boolean(flag('dev'));
const SMOKE = Boolean(flag('smoke'));
const URL_ARG = typeof flag('url') === 'string' ? flag('url') : null;
const PORT = 8123;

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream',
};

/** The site lives in a folder on GitHub Pages, so it is tested in one: an address starting with "/" fails here. */
const BASE = '/space-dashboard/';

/** Serve ./dist so the built bundle is tested, not the dev server's transforms. */
async function serveDist() {
  const dist = join(ROOT, 'dist');
  try {
    await access(join(dist, 'index.html'));
  } catch {
    console.error('No dist/index.html — run `npm run build` first.');
    process.exit(1);
  }
  const server = createServer(async (req, res) => {
    try {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (!p.startsWith(BASE)) throw new Error('outside the site');
      p = p.slice(BASE.length) || 'index.html';
      const file = join(dist, normalize(p).replace(/^(\.\.[/\\])+/, ''));
      const buf = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(buf);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((r) => server.listen(PORT, r));
  return { url: `http://localhost:${PORT}${BASE}`, close: () => server.close() };
}

/**
 * Prefer a preinstalled chromium when one is present (some sandboxes ship it at
 * a fixed path and block the download), otherwise let playwright resolve it.
 */
async function launch() {
  const candidates = [process.env.PLAYWRIGHT_CHROMIUM, '/opt/pw-browsers/chromium'].filter(Boolean);
  let executablePath;
  for (const c of candidates) {
    try { await access(c); executablePath = c; break; } catch { /* keep looking */ }
  }
  return chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [
      // Software GL so this runs on a headless box with no GPU.
      '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
      '--no-sandbox',
      // Without these chromium hangs trying to reach google endpoints on a
      // network that blocks them, and `goto` never resolves.
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--no-first-run', '--no-default-browser-check', '--disable-default-apps',
      '--disable-domain-reliability', '--disable-client-side-phishing-detection',
      '--metrics-recording-only',
      '--disable-features=Translate,OptimizationHints,MediaRouter',
    ],
  });
}

const TABS = ['jwst', 'roman', 'euclid', 'hubble', 'chandra', 'tess', 'fermi', 'falcon9', 'falconheavy', 'starship']
  .map((id) => ({ id, statsSel: `#${id}-stats .stat` }));

async function main() {
  if (!SMOKE) await mkdir(OUT, { recursive: true });

  let target = URL_ARG;
  let stop = () => {};
  if (!target) {
    if (DEV) {
      target = 'http://localhost:5173/';
    } else {
      const s = await serveDist();
      target = s.url;
      stop = s.close;
    }
  }

  const browser = await launch();
  // Reduced motion skips the L2 intro fly-in. Under SwiftShader the render
  // loop is slow enough that the flight would still be in progress at capture
  // time, and the screenshots would vary run to run.
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, reducedMotion: 'reduce' });
  // Under 2-vCPU SwiftShader (e.g. GitHub Actions), a heavy WebGL frame such as
  // the launch simulator can take several seconds and starve the main thread;
  // Playwright's click/screenshot checks span multiple frames and exceed 30 s.
  page.setDefaultTimeout(90000);

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.stack ?? String(e)));
  // A missing sky, Moon or model file degrades to a plainer view and a warning.
  // Right for a visitor, but here it means the deploy is incomplete.
  const missingAssets = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
    else if (m.type() === 'warning' && /failed to load/i.test(m.text())) missingAssets.push(m.text());
  });

  console.log(`→ ${target}`);
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 });

  const failures = [];

  // WebGL actually initialised?
  const gl = await page.evaluate(() => {
    const c = document.getElementById('stage-space');
    if (!c) return null;
    const ctx = c.getContext('webgl2') ?? c.getContext('webgl');
    if (!ctx) return null;
    const dbg = ctx.getExtension('WEBGL_debug_renderer_info');
    return { renderer: ctx.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : ctx.RENDERER) };
  });
  if (!gl) failures.push('WebGL context was not created on #stage-space');
  else console.log(`  GL: ${gl.renderer}`);

  for (const tab of TABS) {
    await page.click(`#tab-${tab.id}`);
    let tabOk = true;
    try {
      // Software rendering is slow; the render loop can starve the main thread,
      // so give this real headroom rather than a fixed sleep. Also verify the
      // clicked tab actually activated and its panel's stat tiles are visible,
      // since hidden panels already hold stat nodes from boot.
      await page.waitForFunction(
        ({ id, sel }) => {
          const btn = document.getElementById(`tab-${id}`);
          const panel = document.getElementById(`panel-${id}`);
          if (!btn?.classList.contains('is-active') || btn.getAttribute('aria-selected') !== 'true') return false;
          if (!panel?.classList.contains('is-active')) return false;
          const pr = panel.getBoundingClientRect();
          if (pr.width <= 0 || pr.height <= 0) return false;
          const stats = [...panel.querySelectorAll(sel)];
          return stats.length > 0 && stats.some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
        },
        { id: tab.id, sel: tab.statsSel },
      );
    } catch {
      tabOk = false;
      failures.push(`${tab.id}: tab did not activate or stat tiles not visible (${tab.statsSel})`);
    }
    if (SMOKE) {
      if (tab.id === 'jwst' && tabOk) {
        await page.waitForTimeout(1000);
        const vis = await page.evaluate(() => {
          const c = document.getElementById('stage-space');
          if (!c || c.hidden || c.classList.contains('is-under')) return null;
          const s = getComputedStyle(c);
          const r = c.getBoundingClientRect();
          return {
            display: s.display,
            visibility: s.visibility,
            opacity: parseFloat(s.opacity),
            w: r.width,
            h: r.height,
          };
        });
        const shown = vis && vis.display !== 'none' && vis.visibility === 'visible'
          && vis.opacity > 0.5 && vis.w > 100 && vis.h > 100;
        if (!shown) {
          tabOk = false;
          failures.push(`jwst: #stage-space is not visible (${JSON.stringify(vis)})`);
        } else {
          // Hide page chrome and vignette so only #stage-space contributes to
          // the clip, then compare against a blank baseline with the canvas
          // hidden too — otherwise UI/vignette alone clears a raw byte floor.
          const clip = { x: 660, y: 130, width: 860, height: 480 };
          let sceneShot;
          let blankShot;
          try {
            await page.evaluate(() => {
              const style = document.createElement('style');
              style.id = '__smoke-clean';
              style.textContent = 'body > :not(#viewport), #viewport > :not(#stage-space) { visibility: hidden !important; }';
              document.head.appendChild(style);
            });
            sceneShot = await page.screenshot({ clip });
            await page.evaluate(() => {
              const style = document.getElementById('__smoke-clean');
              if (style) style.textContent += ' #stage-space { visibility: hidden !important; }';
            });
            blankShot = await page.screenshot({ clip });
          } finally {
            await page.evaluate(() => document.getElementById('__smoke-clean')?.remove());
          }
          if (Buffer.compare(sceneShot, blankShot) === 0 || sceneShot.length <= blankShot.length + 2000) {
            tabOk = false;
            failures.push(`jwst: #stage-space capture matches blank baseline (${sceneShot.length} vs ${blankShot.length} bytes)`);
          }
        }
      }
      console.log(`  ${tabOk ? '✓' : '✗'} ${tab.id}`);
    } else {
      // Let the camera flight settle before capturing.
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(OUT, `${tab.id}.png`) });
      console.log(`  ${tabOk ? '✓' : '✗'} ${tab.id}.png`);
    }

    // The fixed footer once sat on top of whichever card reached the bottom of
    // the viewport. Invisible to every other check here, obvious to a reader.
    const covered = await page.evaluate(() => {
      const legal = document.getElementById('legal')?.getBoundingClientRect();
      if (!legal) return [];
      const hits = [];
      for (const card of document.querySelectorAll('.panel.is-active .card')) {
        const r = card.getBoundingClientRect();
        const h = Math.min(r.bottom, legal.bottom, innerHeight) - Math.max(r.top, legal.top);
        const w = Math.min(r.right, legal.right) - Math.max(r.left, legal.left);
        if (h > 1 && w > 1) hits.push(card.querySelector('h3')?.textContent.trim() ?? 'a card');
      }
      return hits;
    });
    if (covered.length) failures.push(`${tab.id}: footer overlaps ${covered.join(', ')}`);
  }

  // Fly each rocket: every chapter, two thirds of the way in, where the events
  // are. A shader that fails or a sum that comes out NaN shows here as a blank
  // picture or a blank readout. Reduced motion holds the show still for it.
  // In --smoke mode, check one representative chapter on Starship (already
  // active after the tab loop) so CI stays fast under 2-vCPU SwiftShader.
  const launchRockets = SMOKE ? ['starship'] : ['falcon9', 'falconheavy', 'starship'];
  for (const id of launchRockets) {
    if (!SMOKE) await page.click(`#tab-${id}`);
    await page.click('.panel.is-active .seg[data-mode="flight"]');
    const flies = await page.evaluate(() => !document.getElementById('fl-root').hidden);
    const note = await page.textContent('.panel.is-active [id$="view-note"]');
    if (!flies) {
      // Right when the feed has no event times, and then the note says so.
      if (!/nothing to fly/.test(note)) failures.push(`${id}: no launch controls, and no word of why`);
      continue;
    }
    const names = await page.$$eval('#fl-chapters .fl-chapter-name', (n) => n.map((e) => e.textContent));
    if (names.length < 3) failures.push(`${id}: only ${names.length} chapters to the launch`);
    const count = SMOKE ? 1 : names.length;
    for (let i = 0; i < count; i++) {
      const bar = page.locator('#fl-chapters .fl-bar').nth(i);
      const { width } = await bar.boundingBox();
      await bar.click({ position: { x: width * 0.66, y: 1 }, force: true });
      await page.waitForTimeout(1800);
      const at = await page.evaluate(() => ({
        chapter: [...document.querySelectorAll('#fl-chapters .fl-chapter')].findIndex((b) => b.classList.contains('is-active')),
        clock: document.getElementById('fl-clock').textContent,
        height: document.getElementById('fl-height').textContent,
        speed: document.getElementById('fl-speed').textContent,
      }));
      const what = `${id} launch, ${names[i]}`;
      if (at.chapter !== i) failures.push(`${what}: chapter ${at.chapter} is showing instead`);
      if (!/^T[+−]\d\d:\d\d:\d\d$/.test(at.clock)) failures.push(`${what}: clock reads "${at.clock}"`);
      // Heights are left blank ("–") only where nothing published fixes them.
      for (const k of ['height', 'speed']) if (!/^(–|—|[\d.,]+)$/.test(at[k])) failures.push(`${what}: ${k} reads "${at[k]}"`);
      // An empty frame is a few hundred bytes once compressed; the plainest sky is thousands.
      const shot = await page.screenshot({ clip: { x: 660, y: 130, width: 860, height: 480 } });
      if (shot.length < 6000) failures.push(`${what}: the picture is blank`);
      if (!SMOKE) await page.screenshot({ path: join(OUT, `${id}-launch-${i + 1}.png`) });
      console.log(`  ✓ ${id}-launch-${i + 1}${SMOKE ? '' : '.png'}  ${names[i]}: ${at.clock} ${at.height} up, ${at.speed} km/h`);
    }
  }

  // The controls round the launch. The note must be about the flight on screen,
  // however it got there: written too early, it described the one before.
  const noteNames = async (what) => {
    await page.waitForTimeout(600);
    // Nothing to fly is allowed; the pass over every chapter has checked the note says so.
    if (await page.locator('#fl-mission option').count() === 0) return;
    const { note, flying } = await page.evaluate(() => ({
      note: document.querySelector('.panel.is-active [id$="view-note"]').textContent,
      flying: document.getElementById('fl-mission').selectedOptions[0].textContent.replace(/^Next: /, '').replace(/ · [^·]*$/, ''),
    }));
    if (!note.startsWith(flying)) failures.push(`${what}: flying ${flying}, but the note says "${note.slice(0, 40)}…"`);
  };
  if (SMOKE) {
    await noteNames('starship');
  } else {
    await page.click('#tab-falcon9');
    await page.click('.panel.is-active .seg[data-mode="flight"]');
    await noteNames('falcon9');
    if (await page.locator('#fl-mission option').count() > 1) {
      await page.selectOption('#fl-mission', { index: 1 });
      await noteNames('falcon9, second mission');
    }
    await page.click('.panel.is-active .seg[data-mode="vehicle"]');
    await page.click('#tab-falconheavy');
    await page.click('.panel.is-active .seg[data-mode="flight"]');
    await noteNames('falconheavy, by way of the Vehicle view');
  }
  await page.focus('#fl-track');
  await page.keyboard.press('End');
  const atEnd = await page.textContent('#fl-playLabel');
  await page.keyboard.press('Home');
  const atStart = await page.textContent('#fl-playLabel');
  if (atEnd !== 'Play again' || atStart !== 'Play') failures.push(`play button says "${atEnd}" at the end and "${atStart}" at the start`);
  // Full view has no way out in the narrow layout, so it must not survive into it.
  await page.click('#fl-full');
  await page.setViewportSize({ width: 820, height: 1100 });
  await page.waitForTimeout(1000);
  if (!await page.isVisible('.panel.is-active .panel-inner')) {
    failures.push('full view: the panel stays hidden once the window is narrow');
    await page.keyboard.press('Escape'); // or nothing after this can be clicked
  }
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.waitForTimeout(1000);
  console.log('  ✓ launch controls');

  // The rocket scene has two more 3D modes worth capturing. Every rocket panel
  // has the same toggle, so scope the click to the visible one.
  const assertRocketMode = async (id, mode) => {
    try {
      await page.waitForFunction(
        ({ id, mode }) => {
          const panel = document.getElementById(`panel-${id}`);
          if (!panel?.classList.contains('is-active')) return false;
          const activeSeg = panel.querySelector(`.seg[data-mode="${mode}"]`);
          const flightSeg = panel.querySelector('.seg[data-mode="flight"]');
          if (!activeSeg?.classList.contains('is-active')) return false;
          if (mode !== 'flight') {
            if (flightSeg?.classList.contains('is-active')) return false;
            if (document.body.classList.contains('is-launch')) return false;
            if (!document.getElementById('fl-root')?.hidden) return false;
          }
          return true;
        },
        { id, mode },
      );
      return true;
    } catch {
      failures.push(`${id}: switching to ${mode} mode did not take effect`);
      return false;
    }
  };
  for (const id of SMOKE ? ['starship'] : ['falcon9', 'starship']) {
    if (!SMOKE) await page.click(`#tab-${id}`);
    await page.click('.panel.is-active .seg[data-mode="profile"]');
    const ok = await assertRocketMode(id, 'profile');
    await page.waitForTimeout(SMOKE ? 1000 : 3000);
    if (!SMOKE) await page.screenshot({ path: join(OUT, `${id}-profile.png`) });
    console.log(`  ${ok ? '✓' : '✗'} ${id}-profile${SMOKE ? '' : '.png'}`);
  }
  await page.click('.panel.is-active .seg[data-mode="vehicle"]');
  const vehOk = await assertRocketMode('starship', 'vehicle');
  await page.waitForTimeout(SMOKE ? 1000 : 3000);
  if (!SMOKE) await page.screenshot({ path: join(OUT, 'starship-vehicle.png') });
  console.log(`  ${vehOk ? '✓' : '✗'} starship-vehicle${SMOKE ? '' : '.png'}`);
  await page.click('.panel.is-active .seg[data-mode="flight"]');
  await assertRocketMode('starship', 'flight');

  // Did data actually load, or is the page showing seed/empty state?
  const freshness = await page.evaluate(
    () => document.getElementById('freshness-text')?.textContent ?? '',
  );
  console.log(`  freshness: "${freshness}"`);
  if (/unavailable/i.test(freshness)) failures.push('data snapshots failed to load');

  // Mobile breakpoint — a different layout path, so it needs its own check.
  await page.setViewportSize({ width: 414, height: 896 });
  for (const id of ['jwst', 'starship']) {
    await page.click(`#tab-${id}`);
    await page.waitForTimeout(SMOKE ? 1000 : 2500);
    if (!SMOKE) await page.screenshot({ path: join(OUT, `mobile-${id}.png`) });
    console.log(`  ✓ mobile-${id}${SMOKE ? '' : '.png'}`);

    // A horizontal scrollbar at phone width is always a layout bug.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow > 2) failures.push(`${id}: horizontal overflow at 414px: ${overflow}px`);
  }

  // A finger drawn along the chapters scrolls them where they are too wide for the
  // screen, and must not wind the flight as well. Where they fit, which a flight
  // with few chapters does, there is nothing to scroll and it winds the flight.
  const strip = await page.locator('#fl-track').boundingBox();
  const wide = await page.evaluate(() => {
    const c = document.getElementById('fl-chapters');
    return c.scrollWidth > c.clientWidth + 1;
  });
  const clock = () => page.textContent('#fl-clock');
  const before = await clock();
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const finger = (type, x) => touch.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: strip.y + 4 }],
  });
  await finger('touchStart', 340);
  for (let x = 330; x >= 220; x -= 10) await finger('touchMove', x);
  await finger('touchEnd');
  await page.waitForTimeout(1500);
  const after = await clock();
  if (wide) {
    if (after !== before) failures.push(`swiping the chapters moved the flight from ${before} to ${after}`);
    if (!await page.evaluate(() => document.getElementById('fl-chapters').scrollLeft > 0)) failures.push('the chapters do not scroll under a finger');
  } else if (after === before) failures.push('the chapters fit, but dragging along them does not move the flight');
  console.log(`  chapters at 414px: ${wide ? 'too wide, so they scroll' : 'they fit'}`);

  for (const a of missingAssets) failures.push(a);

  await browser.close();
  stop();

  console.log('');
  if (pageErrors.length) {
    console.log(`PAGE ERRORS (${pageErrors.length}):`);
    for (const e of pageErrors) console.log('  ' + e.split('\n')[0]);
  }
  if (consoleErrors.length) {
    console.log(`CONSOLE ERRORS (${consoleErrors.length}):`);
    for (const e of consoleErrors.slice(0, 15)) console.log('  ' + e);
  }

  const fatal = failures.length || pageErrors.length || consoleErrors.length;
  if (fatal) {
    if (failures.length) {
      console.log(`ASSERTION FAILURES (${failures.length}):`);
      for (const f of failures) console.log('  ✗ ' + f);
    }
    console.log(SMOKE ? '\nFAILED' : `\nFAILED — screenshots in ${OUT}`);
    process.exit(1);
  }
  console.log(SMOKE ? 'PASS' : `PASS — screenshots in ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
