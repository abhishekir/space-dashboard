import './styles.css';
import { L2Scene, EARTH_EXAGGERATION } from './scene/L2Scene.js';
import { RocketScene } from './scene/RocketScene.js';

/* ================================================================== *
 * Data
 *
 * Everything is a static JSON snapshot written by CI. The page makes no
 * upstream API calls: Horizons has no CORS headers, Launch Library 2 has CORS
 * disabled and a 15 req/hour cap, and neither should be in the hot path of a
 * page load anyway.
 * ================================================================== */

const DATA_VERSION = Date.now(); // cache-bust so a redeploy always shows fresh data

async function loadJSON(path, fallback) {
  try {
    const res = await fetch(`${path}?v=${DATA_VERSION}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn(`Could not load ${path}:`, err.message);
    return fallback;
  }
}

/* ================================================================== *
 * Formatting
 * ================================================================== */

const nf = (n, d = 0) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

/** Kilometres in the unit that reads best at that magnitude. */
function distance(km) {
  if (km >= 1e6) return { value: nf(km / 1e6, 4), unit: 'million km' };
  if (km >= 1e4) return { value: nf(km / 1e3, 1), unit: 'thousand km' };
  return { value: nf(km, 0), unit: 'km' };
}

const MILES_PER_KM = 0.621371;

function relativeTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return '—';
  const s = (Date.now() - d) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function utc(iso) {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return '—';
  return d.toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
  }) + ' UTC';
}

function el(tag, className, html) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (html != null) n.innerHTML = html;
  return n;
}

function statTile({ label, value, unit, sub, wide }) {
  const s = el('div', `stat${wide ? ' is-wide' : ''}`);
  s.append(el('div', 'stat-label', label));
  s.append(el('div', 'stat-value', `${value}${unit ? `<span class="unit">${unit}</span>` : ''}`));
  if (sub) s.append(el('div', 'stat-sub', sub));
  return s;
}

function kvRows(container, rows) {
  container.replaceChildren();
  for (const [k, v] of rows) {
    if (v == null || v === '') continue;
    const row = el('div', 'row');
    row.append(el('dt', null, k));
    row.append(el('dd', null, v));
    container.append(row);
  }
}

function renderFeed(container, items, emptyMessage) {
  container.replaceChildren();
  if (!items?.length) {
    container.append(el('p', 'empty', emptyMessage));
    return;
  }
  for (const a of items.slice(0, 6)) {
    const link = el('a', 'feed-item');
    link.href = a.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.append(el('div', 'feed-title', a.title));
    const meta = el('div', 'feed-meta');
    meta.append(el('span', null, a.newsSite ?? ''));
    meta.append(el('span', 'dot', '·'));
    meta.append(el('span', null, relativeTime(a.publishedAt)));
    link.append(meta);
    container.append(link);
  }
}

/* ================================================================== *
 * Panel renderers
 * ================================================================== */

function renderJWST(tele, news) {
  const b = tele?.bodies?.jwst;
  const stats = document.getElementById('jwst-stats');
  stats.replaceChildren();
  if (!b) { stats.append(el('p', 'empty', 'Ephemeris unavailable.')); return; }

  const earth = distance(b.rangeFromEarth);
  const l2 = distance(b.rangeFromL2);

  stats.append(statTile({
    label: 'Distance from Earth', value: earth.value, unit: earth.unit,
    sub: `${nf(b.rangeFromEarth * MILES_PER_KM / 1e6, 3)} million miles`,
  }));
  stats.append(statTile({
    label: 'Offset from L2', value: l2.value, unit: l2.unit,
    sub: 'Halo radius — Webb orbits L2, it does not sit on it',
  }));
  stats.append(statTile({
    label: 'Light delay to Earth', value: nf(b.rangeFromEarth / 299792.458, 2), unit: 's',
    sub: 'One way, at c',
  }));
  stats.append(statTile({
    label: 'Orbit', value: 'L2 halo', unit: '',
    sub: '~6 month period',
  }));

  document.getElementById('jwst-location-note').textContent =
    `Position from JPL Horizons (NAIF ${b.naifId}), ecliptic J2000, geocentric. `
    + `In the 3D view Earth is drawn about ${Math.round(EARTH_EXAGGERATION)}× oversized and both telescopes are simplified models `
    + `vastly enlarged, at one shared scale — at true scale they would be far smaller than one pixel. `
    + `Each holds its required attitude, shield square-on to the Sun; the roll about that line is illustrative. `
    + `Positions and paths are real.`;

  kvRows(document.getElementById('jwst-mission'), [
    ['Status', 'Operational — science operations since July 2022'],
    ['Operator', 'STScI for NASA / ESA / CSA'],
    ['Aperture', '6.5 m segmented primary, 18 gold-coated beryllium segments'],
    ['Instruments', 'NIRCam · NIRSpec · MIRI · FGS/NIRISS'],
    ['Wavelengths', '0.6 – 28.5 µm (orange through mid-infrared)'],
    ['Mirror temp', 'Below ~50 K, passively cooled by the five-layer sunshield'],
    ['Launched', '25 December 2021 · Ariane 5 ECA+ from Kourou'],
  ]);

  renderFeed(document.getElementById('jwst-feed'), news?.feeds?.jwst,
    'No recent articles in the snapshot. The news fetcher populates this on the next CI run.');
}

function renderRoman(tele, news) {
  const b = tele?.bodies?.roman;
  const stats = document.getElementById('roman-stats');
  const cruise = document.getElementById('roman-cruise');
  stats.replaceChildren();
  cruise.replaceChildren();
  if (!b) { stats.append(el('p', 'empty', 'Ephemeris unavailable.')); return; }

  const inCruise = b.phase === 'cruise';
  document.getElementById('roman-phase').textContent =
    inCruise ? 'In cruise · en route to L2' : 'Operational · Sun–Earth L2 orbit';

  // Cruise progress bar — the single most informative thing about Roman today,
  // and it will visibly change every day until it arrives.
  if (inCruise) {
    const pct = Math.round((b.cruiseProgress ?? 0) * 100);
    const track = el('div', 'cruise-track');
    const fill = el('div', 'cruise-fill');
    fill.style.width = '0%';
    track.append(fill);
    cruise.append(track);
    const meta = el('div', 'cruise-meta');
    meta.append(el('span', null, 'Launch'));
    meta.append(el('span', null, `<strong>${pct}%</strong> of the way to L2`));
    meta.append(el('span', null, 'L2 insertion'));
    cruise.append(meta);
    requestAnimationFrame(() => { fill.style.width = `${pct}%`; });
  }

  const earth = distance(b.rangeFromEarth);
  const toGo = distance(Math.max(0, (tele.l2?.distance ?? 1.5e6) - b.rangeFromEarth));

  stats.append(statTile({
    label: 'Distance from Earth', value: earth.value, unit: earth.unit,
    sub: `${nf(b.rangeFromEarth * MILES_PER_KM / 1e6, 3)} million miles`,
  }));
  stats.append(statTile({
    label: inCruise ? 'Still to travel' : 'Offset from L2',
    value: inCruise ? toGo.value : distance(b.rangeFromL2).value,
    unit: inCruise ? toGo.unit : distance(b.rangeFromL2).unit,
    sub: inCruise ? 'Radial, to the L2 distance' : 'Halo radius',
  }));
  stats.append(statTile({
    label: 'Days since launch',
    value: nf(Math.floor((Date.now() - Date.parse('2026-08-30T11:26:04Z')) / 86400000)),
    unit: 'd', sub: 'Launched 30 Aug 2026, 11:26 UTC',
  }));
  stats.append(statTile({
    label: 'Light delay to Earth', value: nf(b.rangeFromEarth / 299792.458, 2), unit: 's',
    sub: 'One way, at c',
  }));

  const note = document.getElementById('roman-location-note');
  const warn = b.arcClamped
    ? ' Roman\'s trajectory is a short-arc solution that JPL re-issues as tracking comes in, '
      + `so the plotted path ends where the current arc ends (${b.coverage?.notAfter ?? 'see Horizons'}) rather than at L2.`
    : '';
  note.textContent =
    `Position from JPL Horizons (NAIF ${b.naifId}), ecliptic J2000, geocentric.${warn}`;
  note.classList.toggle('is-warn', Boolean(b.arcClamped));

  kvRows(document.getElementById('roman-mission'), [
    ['Status', inCruise ? 'Commissioning, in cruise to L2' : 'Operational'],
    ['Objective', 'Dark energy, dark matter, exoplanet microlensing, infrared surveys'],
    ['Aperture', '2.4 m — Hubble-class mirror, ~100× Hubble\'s field of view'],
    ['Instruments', 'Wide Field Instrument · Coronagraph technology demonstration'],
    ['Wavelengths', '0.48 – 2.30 µm (blue through near-infrared)'],
    ['Destination', 'Sun–Earth L2 halo orbit, ~3 month cruise'],
    ['Launched', '30 August 2026 · Falcon Heavy from KSC LC-39A'],
    ['Planned life', '5 years primary; a precise September 2026 burn extended the propellant-limited lifetime'],
  ]);

  renderFeed(document.getElementById('roman-feed'), news?.feeds?.roman,
    'No recent articles in the snapshot. The news fetcher populates this on the next CI run.');
}

function renderEuclid(tele, news) {
  const b = tele?.bodies?.euclid;
  const stats = document.getElementById('euclid-stats');
  stats.replaceChildren();
  if (!b) { stats.append(el('p', 'empty', 'Ephemeris unavailable in this snapshot.')); }
  else {
    const earth = distance(b.rangeFromEarth);
    const l2 = distance(b.rangeFromL2);
    stats.append(statTile({
      label: 'Distance from Earth', value: earth.value, unit: earth.unit,
      sub: `${nf(b.rangeFromEarth * MILES_PER_KM / 1e6, 3)} million miles`,
    }));
    stats.append(statTile({
      label: 'Offset from L2', value: l2.value, unit: l2.unit,
      sub: 'Euclid orbits L2, it does not sit on it',
    }));
    stats.append(statTile({
      label: 'Light delay to Earth', value: nf(b.rangeFromEarth / 299792.458, 2), unit: 's',
      sub: 'One way, at c',
    }));
    stats.append(statTile({
      label: 'Days since launch',
      value: nf(Math.floor((Date.now() - Date.parse('2023-07-01T15:12:00Z')) / 86400000)),
      unit: 'd', sub: 'Launched 1 Jul 2023 on a Falcon 9',
    }));
    document.getElementById('euclid-location-note').textContent =
      `Position from JPL Horizons (NAIF ${b.naifId}), ecliptic J2000, geocentric. `
      + 'Drawn as a simplified model at the same enlarged scale as the other telescopes, '
      + 'sunshield square-on to the Sun; the roll about that line is illustrative. Positions and paths are real.';
  }

  kvRows(document.getElementById('euclid-mission'), [
    ['Status', 'Operational — survey operations since February 2024'],
    ['Operator', 'ESA, with NASA contributions'],
    ['Telescope', '1.2 m Korsch telescope'],
    ['Instruments', 'VIS (visible imager) · NISP (near-infrared spectrometer and photometer)'],
    ['Wavelengths', 'VIS 0.55 – 0.9 µm · NISP 0.95 – 2.0 µm'],
    ['Survey', 'Euclid Wide Survey: about a third of the sky'],
    ['Launched', '1 July 2023 · Falcon 9 from Cape Canaveral'],
  ]);

  renderFeed(document.getElementById('euclid-feed'), news?.feeds?.euclid,
    'No recent articles in the snapshot. The news fetcher populates this on the next CI run.');
}

/* ================================================================== *
 * SpaceX rockets
 *
 * One panel template (index.html) instantiated per rocket. Static facts are
 * SpaceX's published figures and are labelled so; everything else comes from
 * the Launch Library 2 snapshot, with an empty state for each card.
 * ================================================================== */

const ROCKETS = {
  falcon9: {
    title: 'Falcon 9',
    accent: '#7dd3fc', accentDim: '#1b4a63',
    lede: 'SpaceX\'s workhorse: a two-stage rocket whose first stage flies back to land on a drone ship or a landing zone, '
      + 'then flies again. It carries most of the world\'s launches — Starlink, crew and cargo Dragons, and science missions like Euclid.',
    specs: [
      ['Height', '70 m'], ['Diameter', '3.7 m'], ['Mass', '549,054 kg'],
      ['Engines', '9 Merlin (first stage) · 1 Merlin Vacuum (second stage)'],
      ['Payload to LEO', '22,800 kg'], ['Payload to GTO', '8,300 kg'], ['Payload to Mars', '4,020 kg'],
    ],
    model: 'Falcon 9 Block 5, drawn to published proportions: 70 m tall, 3.7 m diameter. It carries Dragon when the '
      + 'next flight does, and the first stage is sooted in proportion to that booster\'s real flight count.',
  },
  falconheavy: {
    title: 'Falcon Heavy',
    accent: '#c4b5fd', accentDim: '#3d2f6b',
    lede: 'Three Falcon 9–derived first stages side by side — 27 Merlin engines at liftoff. The two side boosters usually '
      + 'fly back and land within seconds of each other. It launched the Roman Space Telescope on 30 August 2026.',
    specs: [
      ['Height', '70 m'], ['Width', '12.2 m'], ['Mass', '1,420,788 kg'],
      ['Engines', '27 Merlin (three cores) · 1 Merlin Vacuum (second stage)'],
      ['Payload to LEO', '63,800 kg'], ['Payload to GTO', '26,700 kg'], ['Payload to Mars', '16,800 kg'],
    ],
    model: 'Falcon Heavy, drawn to published proportions: 70 m tall, 12.2 m wide. Each core is sooted in proportion '
      + 'to its real flight count for the next launch.',
  },
  starship: {
    title: 'Starship',
    accent: '#ff8c42', accentDim: '#6b3418',
    lede: 'The fully reusable Super Heavy booster and Starship upper stage, flying from Starbase, Texas — '
      + 'the largest and most powerful rocket ever flown.',
    specs: [
      ['Height', '124.4 m (Super Heavy 72.3 m · Ship 52.1 m)'], ['Diameter', '9 m'],
      ['Engines', '33 Raptor (Super Heavy) · 6 Raptor (Ship)'],
      ['Payload to LEO', '~100 t (published figure for the V3 stack)'],
    ],
    model: 'The V3 stack, drawn to published proportions: 124.4 m tall, 9 m diameter.',
  },
};
const ROCKET_KEYS = Object.keys(ROCKETS);
const TELESCOPES = ['jwst', 'roman', 'euclid'];
const TABS = [...TELESCOPES, ...ROCKET_KEYS];
const isRocket = (tab) => ROCKET_KEYS.includes(tab);

/** Instantiate the rocket panels from the template, ids prefixed per rocket. */
function buildRocketPanels() {
  const tpl = document.getElementById('rocket-panel');
  const main = document.getElementById('panels');
  for (const [key, r] of Object.entries(ROCKETS)) {
    const panel = tpl.content.firstElementChild.cloneNode(true);
    panel.id = `panel-${key}`;
    panel.setAttribute('aria-labelledby', `tab-${key}`);
    panel.style.setProperty('--accent', r.accent);
    panel.style.setProperty('--accent-dim', r.accentDim);
    for (const n of panel.querySelectorAll('[data-id]')) n.id = `${key}-${n.dataset.id}`;
    panel.querySelector('[data-id="title"]').textContent = r.title;
    panel.querySelector('[data-id="lede"]').textContent = r.lede;
    panel.querySelector('[data-id="segmented"]').setAttribute('aria-label', `${r.title} 3D view mode`);
    main.append(panel);
  }
}
buildRocketPanels();

const $ = (key, id) => document.getElementById(`${key}-${id}`);

function shortDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return '—';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** "Falcon 9 Block 5 | Crew-13" -> "Crew-13" */
const missionOf = (name) => (name ?? '').split('|').pop().trim() || '—';

function landingText(b) {
  const l = b?.landing;
  if (!l) return 'Landing not listed in the feed';
  if (l.attempt === false) return 'Expended — no landing attempt';
  // LL2 fills unassigned landings with an "Unknown" placeholder site.
  const where = l.location && !/^unknown/i.test(l.location)
    ? `${l.location}${l.abbrev ? ` (${l.abbrev})` : ''}` : 'site not yet listed';
  if (l.success === true) return `Landed · ${where}`;
  if (l.success === false) return `Landing failed · ${where}`;
  return `Landing planned · ${where}`;
}

function renderRocket(key, rocket, news) {
  const info = ROCKETS[key];
  const next = rocket?.next;

  // --- next launch -----------------------------------------------------
  const stats = $(key, 'stats');
  stats.replaceChildren();
  if (next) {
    stats.append(statTile({ label: 'Vehicle', value: next.rocket ?? '—', unit: '', wide: true }));
    stats.append(statTile({ label: 'Launch site', value: next.pad?.name ?? '—', unit: '', sub: next.pad?.location ?? '' }));
    stats.append(statTile({ label: 'Target orbit', value: next.mission?.orbit ?? '—', unit: '', sub: missionOf(next.name) }));
    stats.append(statTile({
      label: 'Launch window (UTC)', value: utc(next.net), unit: '', wide: true,
      sub: next.windowEnd ? `Window closes ${utc(next.windowEnd)}` : '',
    }));
  } else {
    stats.append(el('p', 'empty', `No upcoming ${info.title} flight in the snapshot.`));
  }

  // --- flight hardware ---------------------------------------------------
  const hw = $(key, 'boosters');
  hw.replaceChildren();
  const boosters = next?.boosters ?? [];
  if (!boosters.length && !next?.spacecraft) {
    hw.append(el('p', 'empty', next ? 'No booster assigned in the feed yet.' : 'No upcoming flight in the snapshot.'));
  }
  const grid = el('div', 'stat-grid');
  for (const b of boosters) {
    const label = key === 'starship' ? 'Super Heavy' : (b.type === 'Side Booster' ? 'Side booster' : 'Core');
    const flight = b.flightNumber != null ? `Flight ${b.flightNumber}` : 'Flight count not listed';
    const reuse = b.flightNumber > 1 ? ' · reflown' : b.flightNumber === 1 ? ' · first flight' : '';
    const turn = b.turnaroundDays != null && b.flightNumber > 1 ? ` · ${b.turnaroundDays} days since its last flight` : '';
    grid.append(statTile({
      label, value: b.serial ?? 'Not yet assigned', unit: '',
      sub: b.serial ? `${flight}${reuse}${turn}<br>${landingText(b)}` : landingText(b),
    }));
  }
  if (next?.spacecraft) {
    const sc = next.spacecraft;
    const crew = sc.crew ? ` · ${sc.crew} crew` : '';
    grid.append(statTile({
      label: 'Spacecraft', value: sc.name ?? sc.config ?? '—', unit: '',
      sub: `${sc.config ?? ''}${sc.serial ? ` · ${sc.serial}` : ''}${crew}${sc.destination ? `<br>To the ${sc.destination}` : ''}`,
    }));
  }
  if (grid.children.length) hw.append(grid);

  // --- mission and vehicle -------------------------------------------------
  kvRows($(key, 'mission'), [
    ['Mission', next?.mission?.name ?? '—'],
    ['Type', next?.mission?.type ?? '—'],
    ['Orbit', next?.mission?.orbit ?? '—'],
    ['Status', next?.status?.description ?? next?.status?.name ?? '—'],
  ]);
  $(key, 'desc').textContent = next?.mission?.description ?? '';
  kvRows($(key, 'specs'), info.specs);
  $(key, 'specs-note').textContent = key === 'starship'
    ? 'Published by SpaceX.'
    : 'Published by SpaceX. Payload figures are fully expendable maxima; flights that recover boosters carry less.';

  // --- timeline (LL2's own, when it publishes one) -------------------------
  const tl = $(key, 'timeline');
  tl.replaceChildren();
  const profile = rocket?.profile ?? [];
  if (!profile.length) {
    tl.append(el('p', 'empty', 'No published timeline for this flight in the launch feed.'));
  } else {
    for (const step of profile) {
      const li = el('li');
      const sign = step.t < 0 ? '−' : '+';
      const a = Math.abs(step.t);
      const hh = String(Math.floor(a / 3600)).padStart(2, '0');
      const mm = String(Math.floor((a % 3600) / 60)).padStart(2, '0');
      const ss = String(Math.round(a % 60)).padStart(2, '0');
      li.append(el('div', 't-time', `T${sign}${hh}:${mm}:${ss}`));
      li.append(el('div', 't-label', step.label));
      tl.append(li);
    }
  }

  // --- recent flights ------------------------------------------------------
  const hist = $(key, 'history');
  hist.replaceChildren();
  const prev = rocket?.previous ?? [];
  const o = rocket?.outcomes ?? {};
  const land = rocket?.landings ?? {};
  $(key, 'history-summary').textContent = prev.length
    ? `Across the last ${prev.length} flights in the feed: ${o.success ?? 0} successful`
      + `${o.failure ? `, ${o.failure} failed` : ''}${o.other ? `, ${o.other} other or pending` : ''}. `
      + `Booster landings ${land.succeeded ?? 0} of ${land.attempted ?? 0} attempted. `
      + 'Counted from what Launch Library returns, not SpaceX\'s official record.'
    : '';
  if (!prev.length) hist.append(el('p', 'empty', 'No previous flights in the snapshot.'));
  for (const l of prev.slice(0, 8)) {
    const li = el('li');
    const s = (l.status?.abbrev ?? '').toLowerCase();
    const cls = s === 'success' ? 'ok' : s.includes('fail') ? 'bad' : 'pending';
    li.append(el('span', `h-status ${cls}`, s === 'success' ? 'Success' : s.includes('fail') ? 'Failure' : (l.status?.abbrev ?? '—')));
    const body = el('div', 'h-body');
    body.append(el('div', 'h-name', missionOf(l.name)));
    const meta = [shortDate(l.net)];
    for (const b of l.boosters ?? []) {
      if (!b.serial) continue;
      const mark = b.landing?.success === true ? '✓' : b.landing?.success === false ? '✗' : (b.landing?.attempt === false ? '—' : '·');
      meta.push(`${b.serial} ${mark}${b.landing?.abbrev ? ` ${b.landing.abbrev}` : ''}`);
    }
    body.append(el('div', 'h-meta', meta.join(' · ')));
    li.append(body);
    hist.append(li);
  }

  renderFeed($(key, 'feed'), news?.feeds?.[key],
    'No recent articles in the snapshot. The news fetcher populates this on the next CI run.');
}

/** View-mode note for a rocket, honest about what the 3D view shows. */
function viewNote(key, mode) {
  if (mode === 'vehicle') {
    return `${ROCKETS[key].model} The Earth behind it is scenery, turned to put the next launch site below — `
      + 'not the vehicle\'s position.';
  }
  const p = shipScene?.vehicleKey === key ? shipScene.profileInfo : null;
  const pad = spacex?.rockets?.[key]?.next?.pad?.name ?? 'the launch site';
  if (!p) return '';
  if (p.deg == null) {
    return `No ground track drawn: the launch feed gives this flight's orbit as "${p.orbit ?? 'unspecified'}" but not its `
      + `inclination, and this page will not guess one. The pin marks ${pad}, on NASA Blue Marble imagery lit for `
      + 'the scheduled launch time.';
  }
  return `Ground track computed from ${pad} and a ${p.deg.toFixed(1)}° inclination (${p.basis}), on NASA Blue Marble `
    + 'imagery lit for the scheduled launch time. There is no public live telemetry feed — launch timing and status '
    + 'are live; this path is computed, not tracked.';
}

/* ---------------------------- Countdown ---------------------------- */

function startCountdown(key, netIso, statusName) {
  const root = $(key, 'countdown');
  const title = $(key, 'countdown-title');
  const caption = $(key, 'countdown-caption');
  const eyebrow = $(key, 'status');
  root.replaceChildren();
  caption.hidden = true;
  eyebrow.textContent = statusName ? `Next flight · ${statusName}` : 'Next flight';
  if (!netIso) {
    root.append(el('p', 'empty', 'No scheduled launch time available.'));
    return () => {};
  }

  const units = ['Days', 'Hours', 'Minutes', 'Seconds'].map((label) => {
    const box = el('div', 'cd-unit');
    const num = el('div', 'cd-num', '--');
    box.append(num);
    box.append(el('div', 'cd-lab', label));
    root.append(box);
    return num;
  });

  // Once NET passes, the snapshot cannot say whether the vehicle flew, slipped
  // or scrubbed — LL2 only reports that on the next fetch. So the clock counts
  // up from the *scheduled* time and the copy says exactly that, rather than
  // a "Go for launch" eyebrow over a timer that silently reversed direction.
  let wasPast = null;
  const setPast = (past) => {
    if (past === wasPast) return;
    wasPast = past;
    root.classList.toggle('is-past', past);
    title.textContent = past ? 'Scheduled launch time passed' : 'Next launch';
    caption.hidden = false;
    caption.textContent = past
      ? 'T+ since the scheduled time. This snapshot has no outcome yet; '
        + 'it updates when Launch Library reports one.'
      : 'T− to the scheduled launch time.';
    eyebrow.textContent = past
      ? `Awaiting update${statusName ? ` · last status: ${statusName}` : ''}`
      : `Next flight${statusName ? ` · ${statusName}` : ''}`;
  };

  const target = Date.parse(netIso);
  const tick = () => {
    let ms = target - Date.now();
    setPast(ms < 0);
    ms = Math.abs(ms);
    const d = Math.floor(ms / 86400000);
    const h = Math.floor(ms / 3600000) % 24;
    const m = Math.floor(ms / 60000) % 60;
    const s = Math.floor(ms / 1000) % 60;
    const vals = [d, h, m, s];
    units.forEach((n, i) => {
      const t = i === 0 ? String(vals[i]) : String(vals[i]).padStart(2, '0');
      if (n.textContent !== t) n.textContent = t;
    });
  };
  tick();
  const id = setInterval(tick, 1000);
  return () => clearInterval(id);
}

/* ================================================================== *
 * Boot
 * ================================================================== */

const canvasL2 = document.getElementById('stage-l2');
const canvasShip = document.getElementById('stage-starship');

let l2Scene = null;
let shipScene = null;
let spacex = null;
let activeTab = 'jwst';
let viewMode = 'vehicle';
let stopCountdowns = [];

/** Show the selected rocket in the shared 3D scene. */
function showRocket(key) {
  if (!shipScene) return;
  shipScene.setVehicle(key, spacex?.rockets?.[key] ?? null, { accent: ROCKETS[key].accent });
  $(key, 'view-note').textContent = viewNote(key, viewMode);
}

/** `push` adds a history entry so Back returns to the previous tab. */
function selectTab(tab, { push = false } = {}) {
  if (!TABS.includes(tab) || tab === activeTab) return;
  activeTab = tab;

  for (const btn of document.querySelectorAll('.tab')) {
    const on = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', String(on));
  }
  // On a phone the tab row scrolls; keep the selected tab in view.
  document.getElementById(`tab-${tab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  for (const p of document.querySelectorAll('.panel')) {
    const on = p.id === `panel-${tab}`;
    p.classList.toggle('is-active', on);
    p.hidden = !on;
  }

  const rocket = isRocket(tab);
  canvasL2.hidden = rocket;
  canvasShip.hidden = !rocket;

  if (rocket) {
    shipScene?.resize();
    showRocket(tab);
  } else {
    l2Scene?.resize();
    l2Scene?.applyFocus(tab);
  }
  if (location.hash !== `#${tab}`) {
    history[push ? 'pushState' : 'replaceState'](null, '', `#${tab}`);
  }
}

async function boot() {
  // Scenes first so the canvas is never blank while data loads.
  l2Scene = new L2Scene(canvasL2);
  shipScene = new RocketScene(canvasShip);
  // Dev-only handle for inspecting camera and scene state from the console.
  if (import.meta.env.DEV) window.__deepField = { l2Scene, shipScene };

  let last = performance.now();
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (isRocket(activeTab)) shipScene.render(dt);
    else l2Scene.render(dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  const [tele, sx, news] = await Promise.all([
    loadJSON('/data/telescopes.json', null),
    loadJSON('/data/spacex.json', null),
    loadJSON('/data/news.json', { feeds: {} }),
  ]);
  spacex = sx;

  if (tele) l2Scene.setData(tele);

  renderJWST(tele, news);
  renderRoman(tele, news);
  renderEuclid(tele, news);
  for (const stop of stopCountdowns) stop();
  stopCountdowns = ROCKET_KEYS.map((key) => {
    const rocket = spacex?.rockets?.[key];
    renderRocket(key, rocket, news);
    $(key, 'view-note').textContent = viewNote(key, viewMode);
    return startCountdown(key, rocket?.next?.net ?? null, rocket?.next?.status?.name);
  });
  if (isRocket(activeTab)) showRocket(activeTab);

  // Freshness indicator. The seeded snapshots ship with the repo; once CI runs,
  // generatedAt moves and `seeded` disappears.
  const stamp = tele?.generatedAt ?? spacex?.generatedAt;
  const fresh = document.getElementById('freshness');
  const text = document.getElementById('freshness-text');
  if (stamp) {
    const seeded = tele?.seeded || spacex?.seeded;
    text.textContent = seeded ? `seed data · ${relativeTime(stamp)}` : `updated ${relativeTime(stamp)}`;
    fresh.classList.toggle('is-stale', Boolean(seeded) || (Date.now() - Date.parse(stamp)) > 3 * 3600_000);
    fresh.title = `Snapshot generated ${utc(stamp)}`;
  } else {
    text.textContent = 'data unavailable';
    fresh.classList.add('is-stale');
  }

  // A deep link has already run selectTab by now; don't snap the camera back
  // to Webb under another telescope's panel.
  l2Scene.applyFocus(TELESCOPES.includes(activeTab) ? activeTab : 'jwst');
}

/* ---------------------------- Events ---------------------------- */

document.getElementById('tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (btn) selectTab(btn.dataset.tab, { push: true });
});

// Arrow-key navigation between tabs, per the ARIA tabs pattern.
document.getElementById('tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const tabs = [...document.querySelectorAll('.tab')];
  const i = tabs.findIndex((t) => t.dataset.tab === activeTab);
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  next.focus();
  selectTab(next.dataset.tab, { push: true });
});

// One 3D view mode shared by all rocket tabs; every panel's toggle and note
// stay in step with it.
document.getElementById('panels').addEventListener('click', (e) => {
  const btn = e.target.closest('.seg');
  if (!btn) return;
  viewMode = btn.dataset.mode;
  for (const s of document.querySelectorAll('.seg')) s.classList.toggle('is-active', s.dataset.mode === viewMode);
  shipScene?.setMode(viewMode);
  for (const key of ROCKET_KEYS) $(key, 'view-note').textContent = viewNote(key, viewMode);
});

// Deep link support: /#roman opens that tab. The hash was only read once at
// load, so Back/Forward and a hand-edited URL changed the address bar but not
// the page. hashchange covers both (pushState itself does not fire it).
const tabFromHash = () => location.hash.replace('#', '') || 'jwst';
const initial = tabFromHash();
if (TABS.includes(initial) && initial !== 'jwst') {
  // selectTab runs after boot sets up the scenes
  queueMicrotask(() => selectTab(initial));
}
window.addEventListener('hashchange', () => selectTab(tabFromHash()));

boot();
