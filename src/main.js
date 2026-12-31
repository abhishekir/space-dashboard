import './styles.css';
import { SpaceScene, BODIES, EARTH_MIN_PX, MOON_MIN_PX } from './scene/SpaceScene.js';
import { RocketScene } from './scene/RocketScene.js';
import { ORBIT_CRAFT_EXAGGERATION } from './scene/orbitModels.js';
import { createResolutionGovernor } from './scene/common.js';
import { createLaunchControls, findChapterForEvent } from './launchControls.js';
import { missionsFor } from './flight/missions.js';
import { buildFlight } from './flight/trajectory.js';
import { chaptersFor } from './flight/program.js';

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

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

/** Allow only http/https URLs for external links from upstream APIs. */
function safeHref(url) {
  if (!url) return null;
  try {
    const u = new URL(url, location.href);
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
  } catch {
    return null;
  }
}

function statTile({ label, value, unit, sub, wide }) {
  const s = el('div', `stat${wide ? ' is-wide' : ''}`);
  s.append(el('div', 'stat-label', label));
  const val = el('div', 'stat-value', String(value ?? ''));
  if (unit) val.append(el('span', 'unit', unit));
  s.append(val);
  if (Array.isArray(sub)) {
    const lines = sub.filter(Boolean);
    if (lines.length) {
      const subEl = el('div', 'stat-sub');
      lines.forEach((line, i) => {
        if (i > 0) subEl.append(document.createElement('br'));
        subEl.append(document.createTextNode(line));
      });
      s.append(subEl);
    }
  } else if (sub) {
    s.append(el('div', 'stat-sub', sub));
  }
  return s;
}

function kvRows(container, rows) {
  container.replaceChildren();
  for (const [k, v] of rows) {
    if (v == null || v === '') continue;
    const row = el('div', 'row');
    row.append(el('dt', null, k));
    row.append(el('dd', null, String(v)));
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
    const href = safeHref(a.url);
    const link = el(href ? 'a' : 'div', 'feed-item');
    if (href) {
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    link.append(el('div', 'feed-title', a.title ?? ''));
    const meta = el('div', 'feed-meta');
    meta.append(el('span', null, a.newsSite ?? ''));
    meta.append(el('span', 'dot', '·'));
    const when = el('span', null, relativeTime(a.publishedAt));
    if (a.publishedAt) when.dataset.publishedAt = a.publishedAt;
    meta.append(when);
    link.append(meta);
    container.append(link);
  }
}

/* ================================================================== *
 * Panel renderers
 * ================================================================== */

/**
 * What the 3D view enlarges, for every telescope's location card (invariant 6).
 * Both figures come from the scene's own constants, so they can't drift.
 */
const SCALE_NOTE = `In the 3D view Earth and the Moon are drawn at true size, enlarged only when you zoom out so far `
  + `that they would be under ${EARTH_MIN_PX * 2} and ${MOON_MIN_PX * 2} pixels across. All seven telescopes are models about `
  + `${nf(Math.round(ORBIT_CRAFT_EXAGGERATION / 1000) * 1000)}× life size, at one shared scale, so they are true to `
  + `each other. Webb's is NASA's own; the rest are built to published overall sizes, with fittings placed by eye. From farther out a fixed-size marker shows where each is. The stars and the Milky Way are real and in `
  + `their true places, brightened to show on a screen.`;

/** For the two telescopes seen against Earth from close up (DETAIL_GLSL in common.js). */
const NEAR_EARTH_NOTE = 'Earth is NASA imagery, not today\'s weather; detail finer than its 10 to 20 km pixels is generated. '
  + 'The telescope dims through a warm amber penumbra into Earth\'s shadow, where cool blue earthshine and a faint fill keep it visible.';

/** Write a stat tile's value and sub line in place. */
function setTile(tile, value, unit, sub) {
  const val = tile.querySelector('.stat-value');
  val.replaceChildren(String(value ?? ''), ...(unit ? [el('span', 'unit', unit)] : []));
  // statTile() omits the sub line when it starts empty.
  (tile.querySelector('.stat-sub') ?? tile.appendChild(el('div', 'stat-sub'))).textContent = sub;
}

/**
 * Live tiles for the L2 telescopes. The scene moves them along their
 * ephemerides by its clock like the Earth orbiters, so in a time-lapse the
 * snapshot's figures would describe a different moment from the one drawn.
 */
const l2Tiles = {};

function tickL2Tiles() {
  const l2 = space?.l2Km();
  const when = space?.rate === 1 ? 'now' : 'at the time shown';
  for (const [key, t] of Object.entries(l2Tiles)) {
    // The snapshot's own figures, kept from before the first live write.
    t.saved ??= [t.earth, t.offset, t.toGo, t.light].filter(Boolean).map((e) => [
      e,
      [...e.querySelector('.stat-value').childNodes].map((n) => n.cloneNode(true)),
      e.querySelector('.stat-sub')?.textContent ?? null,
    ]);
    const p = space?.positionKm(key);
    if (!p) {
      // Off the clock (its arc, or the Sun's, ended while the page was open):
      // the scene puts the craft back at its snapshot position, so the tiles
      // go back to the snapshot's figures rather than freeze on the last
      // live reading, still labelled "now".
      if (t.onClock) {
        for (const [e, nodes, sub] of t.saved) {
          e.querySelector('.stat-value').replaceChildren(...nodes.map((n) => n.cloneNode(true)));
          const subEl = e.querySelector('.stat-sub');
          if (sub === null) subEl?.remove();
          else if (subEl) subEl.textContent = sub;
        }
        t.onClock = false;
      }
      continue;
    }
    t.onClock = true;
    const r = p.length();
    const e = distance(r);
    setTile(t.earth, e.value, e.unit, `${nf(r * MILES_PER_KM / 1e6, 3)} million miles, ${when}`);
    if (t.offset && l2) {
      const o = distance(p.distanceTo(l2));
      setTile(t.offset, o.value, o.unit, t.offsetSub);
    }
    if (t.toGo && l2) {
      const g = distance(Math.max(0, l2.length() - r));
      setTile(t.toGo, g.value, g.unit, `Radial, to the L2 distance, ${when}`);
    }
    if (t.light) setTile(t.light, nf(r / 299792.458, 2), 's', `One way, at c, ${when}`);
  }
}

function renderJWST(tele, news) {
  const b = tele?.bodies?.jwst;
  const stats = document.getElementById('jwst-stats');
  stats.replaceChildren();
  if (!b) { stats.append(el('p', 'empty', 'Ephemeris unavailable.')); return; }

  const earth = distance(b.rangeFromEarth);
  const l2 = distance(b.rangeFromL2);

  const offsetSub = 'Halo radius — Webb orbits L2, it does not sit on it';
  const tiles = {
    earth: statTile({
      label: 'Distance from Earth', value: earth.value, unit: earth.unit,
      sub: `${nf(b.rangeFromEarth * MILES_PER_KM / 1e6, 3)} million miles`,
    }),
    offset: statTile({ label: 'Offset from L2', value: l2.value, unit: l2.unit, sub: offsetSub }),
    light: statTile({
      label: 'Light delay to Earth', value: nf(b.rangeFromEarth / 299792.458, 2), unit: 's',
      sub: 'One way, at c',
    }),
    offsetSub,
  };
  stats.append(tiles.earth, tiles.offset, tiles.light);
  l2Tiles.jwst = tiles;
  stats.append(statTile({
    label: 'Orbit', value: 'L2 halo', unit: '',
    sub: '~6 month period',
  }));

  document.getElementById('jwst-location-note').textContent =
    `Position from JPL Horizons (NAIF ${b.naifId}), ecliptic J2000, geocentric; the craft moves along that `
    + `ephemeris by the clock. ${SCALE_NOTE} Webb holds its required attitude, shield square-on to the Sun; `
    + `the roll about that line is illustrative. Its mirror reflects the real sky, brightened, and the joints between its segments are drawn wider than they are. Positions and paths are real.`;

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
    inCruise ? 'In cruise · en route to L2' : 'At L2 · Sun–Earth L2 quasi-halo orbit';

  // Cruise progress bar, for snapshots from before Roman reached L2.
  if (inCruise) {
    const pct = Math.round((b.cruiseProgress ?? 0) * 100);
    const track = el('div', 'cruise-track');
    const fill = el('div', 'cruise-fill');
    fill.style.width = '0%';
    track.append(fill);
    cruise.append(track);
    const meta = el('div', 'cruise-meta');
    meta.append(el('span', null, 'Launch'));
    const mid = el('span');
    mid.append(el('strong', null, `${pct}%`), ' of the way to L2');
    meta.append(mid);
    meta.append(el('span', null, 'L2 insertion'));
    cruise.append(meta);
    requestAnimationFrame(() => { fill.style.width = `${pct}%`; });
  }

  const earth = distance(b.rangeFromEarth);
  // L2 at the position's own moment (the fetcher adds it); today's L2 would be
  // the wrong yardstick for a sample from before now.
  const toGo = distance(Math.max(0, (b.l2Distance ?? tele.l2?.distance ?? 1.5e6) - b.rangeFromEarth));
  // When Roman's short arc ends before the snapshot was taken, the position is
  // the arc's last sample, not now — every figure from it says so.
  const asOf = b.position?.stale ? `, as of ${utc(b.position.t)}` : '';

  const second = statTile({
    label: inCruise ? 'Still to travel' : 'Offset from L2',
    value: inCruise ? toGo.value : distance(b.rangeFromL2).value,
    unit: inCruise ? toGo.unit : distance(b.rangeFromL2).unit,
    sub: (inCruise ? 'Radial, to the L2 distance' : 'Halo radius') + asOf,
  });
  const tiles = {
    earth: statTile({
      label: 'Distance from Earth', value: earth.value, unit: earth.unit,
      sub: `${nf(b.rangeFromEarth * MILES_PER_KM / 1e6, 3)} million miles${asOf}`,
    }),
    [inCruise ? 'toGo' : 'offset']: second,
    offsetSub: 'Halo radius',
  };
  stats.append(tiles.earth, second);
  l2Tiles.roman = tiles;
  stats.append(statTile({
    label: 'Days since launch',
    value: nf(Math.floor((Date.now() - Date.parse('2026-08-30T11:26:04Z')) / 86400000)),
    unit: 'd', sub: 'Launched 30 Aug 2026, 11:26 UTC',
  }));
  tiles.light = statTile({
    label: 'Light delay to Earth', value: nf(b.rangeFromEarth / 299792.458, 2), unit: 's',
    sub: `One way, at c${asOf}`,
  });
  stats.append(tiles.light);

  const note = document.getElementById('roman-location-note');
  const warn = b.arcClamped
    ? ' Roman\'s trajectory is a short-arc solution that JPL re-issues as tracking comes in, '
      + `so the plotted path ends where the current arc ends (${b.coverage?.notAfter ?? 'see Horizons'}) rather than at L2.`
    : '';
  note.textContent =
    `Position from JPL Horizons (NAIF ${b.naifId}), ecliptic J2000, geocentric; the craft moves along that `
    + `ephemeris by the clock.${warn} ${SCALE_NOTE}`;
  note.classList.toggle('is-warn', Boolean(b.arcClamped));

  kvRows(document.getElementById('roman-mission'), [
    ['Status', inCruise ? 'Commissioning, in cruise to L2'
      : 'In orbit at L2 since 8 December 2026 · NASA planned full science operations by 1 January 2027'],
    ['Objective', 'Dark energy, dark matter, exoplanet microlensing, infrared surveys'],
    ['Aperture', '2.4 m — Hubble-class mirror, ~100× Hubble\'s field of view'],
    ['Instruments', 'Wide Field Instrument · Coronagraph technology demonstration'],
    ['Wavelengths', '0.48 – 2.30 µm (blue through near-infrared)'],
    [inCruise ? 'Destination' : 'Orbit', inCruise ? 'Sun–Earth L2 halo orbit, ~3 month cruise'
      : 'Sun–Earth L2 quasi-halo, reached with a 6-second burn after 100 days of cruise'],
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
    const offsetSub = 'Euclid orbits L2, it does not sit on it';
    const tiles = {
      earth: statTile({
        label: 'Distance from Earth', value: earth.value, unit: earth.unit,
        sub: `${nf(b.rangeFromEarth * MILES_PER_KM / 1e6, 3)} million miles`,
      }),
      offset: statTile({ label: 'Offset from L2', value: l2.value, unit: l2.unit, sub: offsetSub }),
      light: statTile({
        label: 'Light delay to Earth', value: nf(b.rangeFromEarth / 299792.458, 2), unit: 's',
        sub: 'One way, at c',
      }),
      offsetSub,
    };
    stats.append(tiles.earth, tiles.offset, tiles.light);
    l2Tiles.euclid = tiles;
    stats.append(statTile({
      label: 'Days since launch',
      value: nf(Math.floor((Date.now() - Date.parse('2023-07-01T15:12:00Z')) / 86400000)),
      unit: 'd', sub: 'Launched 1 Jul 2023 on a Falcon 9',
    }));
    document.getElementById('euclid-location-note').textContent =
      `Position from JPL Horizons (NAIF ${b.naifId}), ecliptic J2000, geocentric; the craft moves along that `
      + `ephemeris by the clock. ${SCALE_NOTE} Euclid's sunshield is square-on to the Sun; the roll about that `
      + 'line is illustrative. Positions and paths are real.';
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
 * Earth-orbit telescopes
 *
 * Hubble, Chandra, TESS and Fermi share one panel template (index.html). The
 * orbit figures are measured from the fetched ephemeris by the fetcher; the
 * live distance and speed are read off the 3D scene, which moves each craft
 * along that ephemeris by the wall clock. Mission facts are published figures.
 * ================================================================== */

const EARTH_MEAN_RADIUS_KM = 6371;

const ORBITERS = {
  hubble: {
    title: 'Hubble Space Telescope',
    accent: '#f9a8d4', accentDim: '#5c2643',
    status: 'Operational · low Earth orbit',
    low: true,
    lede: 'NASA and ESA\'s 2.4-metre observatory, circling Earth every hour and a half since 1990 — and still the only '
      + 'large telescope in space that sees in ultraviolet light. Five Space Shuttle servicing missions kept it current; '
      + 'it now points using a single gyroscope to stretch the life of the rest.',
    mission: [
      ['Status', 'Operational — science since 1990; one-gyro pointing mode since June 2024'],
      ['Operator', 'STScI and NASA Goddard, with ESA'],
      ['Aperture', '2.4 m primary mirror'],
      ['Instruments', 'WFC3 · ACS · COS · STIS · Fine Guidance Sensors'],
      ['Wavelengths', 'About 0.1 – 1.7 µm (ultraviolet through near-infrared)'],
      ['Servicing', 'Five Space Shuttle servicing missions, 1993 – 2009'],
      ['Launched', '24 April 1990 · Space Shuttle Discovery (STS-31)'],
    ],
    attitude: `Its solar arrays are turned to the Sun; where the telescope points is illustrative, since no public feed gives it. ${NEAR_EARTH_NOTE}`,
  },
  chandra: {
    title: 'Chandra X-ray Observatory',
    accent: '#a3e635', accentDim: '#33500f',
    status: 'Operational · high elliptical Earth orbit',
    lede: 'NASA\'s flagship X-ray observatory, launched in 1999 and still the sharpest X-ray telescope ever flown. Its '
      + 'nested mirrors catch X-rays at grazing angles from black holes, exploding stars and the hot gas between galaxies, '
      + 'from a long ellipse that keeps it above Earth\'s radiation belts for most of each lap.',
    mission: [
      ['Status', 'Operational'],
      ['Operator', 'Smithsonian Astrophysical Observatory\'s Chandra X-ray Center, for NASA Marshall'],
      ['Mirrors', 'Four nested pairs of grazing-incidence mirrors, 1.2 m across, 10 m focal length'],
      ['Instruments', 'ACIS · HRC · HETG and LETG transmission gratings'],
      ['Energy range', '0.1 – 10 keV'],
      ['Resolution', '0.5 arcseconds — the sharpest of any X-ray telescope'],
      ['Launched', '23 July 1999 · Space Shuttle Columbia (STS-93)'],
    ],
    attitude: 'Its solar arrays are turned to the Sun; where the telescope points is illustrative, since no public feed gives it.',
  },
  tess: {
    title: 'Transiting Exoplanet Survey Satellite',
    accent: '#fde047', accentDim: '#5c5214',
    status: 'Operational · lunar-resonant Earth orbit',
    lede: 'NASA\'s planet hunter. Four wide-field cameras stare at one 24° × 96° strip of sky for about 27 days at a time, '
      + 'catching the dips in starlight as planets cross bright, nearby stars. Its long orbit is timed against the Moon\'s, '
      + 'which keeps it stable for decades without fuel-hungry corrections.',
    mission: [
      ['Status', 'Operational — extended mission'],
      ['Operator', 'MIT, for NASA Goddard'],
      ['Cameras', 'Four, each with a 10.5 cm aperture and a 24° × 24° field'],
      ['Field of view', '24° × 96° combined, one sky sector at a time'],
      ['Wavelengths', '0.6 – 1.0 µm (red through near-infrared)'],
      ['Launched', '18 April 2018 · Falcon 9 from Cape Canaveral SLC-40'],
    ],
    attitude: 'Its solar arrays are turned to the Sun; where the cameras point is illustrative, since no public feed gives it.',
  },
  fermi: {
    title: 'Fermi Gamma-ray Space Telescope',
    accent: '#c084fc', accentDim: '#46226b',
    status: 'Operational · low Earth orbit',
    low: true,
    lede: 'NASA\'s gamma-ray observatory, surveying the highest-energy light in the universe. In its normal survey mode '
      + 'the Large Area Telescope points away from Earth and rocks north and south between orbits, so it sees the whole '
      + 'sky every three hours, while the Gamma-ray Burst Monitor watches for flashes across everything not blocked by Earth.',
    mission: [
      ['Status', 'Operational'],
      ['Operator', 'NASA Goddard, with the US Department of Energy and partners in France, Germany, Italy, Japan and Sweden'],
      ['Instruments', 'Large Area Telescope (LAT) · Gamma-ray Burst Monitor (GBM)'],
      ['Energy range', 'LAT 20 MeV – over 300 GeV · GBM 8 keV – 40 MeV'],
      ['Sky coverage', 'The whole sky every ~3 hours in survey mode'],
      ['Launched', '11 June 2008 · Delta II from Cape Canaveral, as GLAST'],
    ],
    attitude: `The LAT is drawn pointing straight away from Earth, as in its survey mode; the rocking between orbits is not shown. ${NEAR_EARTH_NOTE}`,
  },
};
const ORBIT_KEYS = Object.keys(ORBITERS);

/** Instantiate the Earth-orbit panels from the template, ids prefixed per telescope. */
function buildOrbitPanels() {
  const tpl = document.getElementById('orbit-panel');
  const main = document.getElementById('panels');
  const before = document.getElementById('rocket-panel');
  for (const [key, o] of Object.entries(ORBITERS)) {
    const panel = tpl.content.firstElementChild.cloneNode(true);
    panel.id = `panel-${key}`;
    panel.setAttribute('aria-labelledby', `tab-${key}`);
    panel.style.setProperty('--accent', o.accent);
    panel.style.setProperty('--accent-dim', o.accentDim);
    for (const n of panel.querySelectorAll('[data-id]')) n.id = `${key}-${n.dataset.id}`;
    panel.querySelector('[data-id="status"]').textContent = o.status;
    panel.querySelector('[data-id="title"]').textContent = o.title;
    panel.querySelector('[data-id="lede"]').textContent = o.lede;
    main.insertBefore(panel, before);
  }
}
buildOrbitPanels();

/** Live tiles per telescope, refreshed once a second from the scene. */
const liveTiles = {};

function hoursMinutes(min) {
  if (min >= 2 * 1440) return { value: nf(min / 1440, 1), unit: 'days' };
  if (min >= 120) return { value: nf(min / 60, 1), unit: 'h' };
  return { value: nf(min, 1), unit: 'min' };
}

function renderOrbiter(key, tele, news) {
  const o = ORBITERS[key];
  const b = tele?.bodies?.[key];
  const stats = document.getElementById(`${key}-stats`);
  const note = document.getElementById(`${key}-location-note`);
  stats.replaceChildren();
  delete liveTiles[key];

  if (!b?.arc?.length) {
    stats.append(el('p', 'empty', 'Ephemeris unavailable in this snapshot.'));
    note.textContent = '';
  } else {
    const live = statTile({ label: o.low ? 'Altitude' : 'Distance from Earth', value: '—', unit: '', sub: '' });
    const speed = statTile({ label: 'Speed', value: '—', unit: '', sub: 'Relative to Earth\'s centre' });
    stats.append(live, speed);
    // The craft runs to the end of its look-ahead, not of the dense arc —
    // that's ~15 days earlier, and the tile would name the wrong moment.
    const la = b.lookahead;
    const end = Math.max(Date.parse(b.arc.at(-1).t), la?.xyz?.length
      ? Date.parse(la.start) + (la.xyz.length / 3 - 1) * la.stepMinutes * 60000 : -Infinity);
    liveTiles[key] = { live, speed, end: new Date(end).toISOString() };

    const f = b.orbit;
    if (f) {
      const p = hoursMinutes(f.periodMinutes);
      stats.append(statTile({ label: 'Orbital period', value: p.value, unit: p.unit, sub: 'Measured from the ephemeris' }));
      const lo = distance(f.perigeeKm - EARTH_MEAN_RADIUS_KM);
      const hi = distance(f.apogeeKm - EARTH_MEAN_RADIUS_KM);
      stats.append(statTile({
        label: 'Perigee · apogee', value: `${lo.value}–${hi.value}`, unit: hi.unit === lo.unit ? hi.unit : `${lo.unit} – ${hi.unit}`,
        sub: 'Lowest and highest altitude this orbit',
      }));
      stats.append(statTile({
        label: 'Inclination', value: nf(f.inclinationDeg, 1), unit: '°', sub: 'To Earth\'s equator',
      }));
    }

    const source = b.source === 'celestrak'
      ? `Propagated with SGP4 from CelesTrak orbital elements (NORAD ${b.noradId}, epoch ${utc(b.elementsEpoch)}) — `
        + 'JPL Horizons does not carry Fermi — and converted to ecliptic J2000, geocentric.'
      : `Position from JPL Horizons (NAIF ${b.naifId}), ecliptic J2000, geocentric.`;
    note.textContent = `${source} The craft moves along that ephemeris by the clock in the 3D view. `
      + `${SCALE_NOTE} ${o.attitude} Altitudes are above a 6,371 km mean Earth radius.`;
  }

  kvRows(document.getElementById(`${key}-mission`), o.mission);
  renderFeed(document.getElementById(`${key}-feed`), news?.feeds?.[key],
    'No recent articles in the snapshot. The news fetcher populates this on the next CI run.');
}

/** Refresh the live distance and speed tiles from the scene's current positions. */
function tickOrbiters() {
  for (const [key, t] of Object.entries(liveTiles)) {
    const p = space?.positionKm(key);
    const set = setTile;
    if (!p) {
      // Outside the fetched window: say so rather than extrapolate.
      set(t.live, '—', '', `No ephemeris past ${utc(t.end)} in this snapshot`);
      set(t.speed, '—', '', 'Resumes when the snapshot refreshes');
      continue;
    }
    const r = p.length();
    const d = distance(ORBITERS[key].low ? r - EARTH_MEAN_RADIUS_KM : r);
    // Past its ephemeris the craft waits where it last was (SpaceScene.update);
    // these are that moment's figures, so they carry its date.
    const held = space.heldAt(key);
    const when = held != null ? `last known, ${utc(new Date(held).toISOString())}`
      : space.rate === 1 ? 'now' : 'at the time shown';
    set(t.live, d.value, d.unit, ORBITERS[key].low
      ? `Above mean sea level, ${when}`
      : `From Earth's centre, ${when} · ${nf(r / 384400 * 100, 0)}% of the Moon's distance`);
    const s = space.speedKms(key);
    if (s != null) set(t.speed, nf(s, 2), 'km/s', `${nf(s * 3600, 0)} km/h, relative to Earth's centre`);
    else set(t.speed, '—', '', 'Speed unavailable at the edge of the ephemeris');
  }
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
const TABS = [...TELESCOPES, ...ORBIT_KEYS, ...ROCKET_KEYS];
const isRocket = (tab) => ROCKET_KEYS.includes(tab);
/** Every telescope tab shows the one shared scene; the rockets have their own. */
const isSpace = (tab) => TELESCOPES.includes(tab) || ORBIT_KEYS.includes(tab);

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
    // The feed can leave the type out. Only on Falcon Heavy does that leave a doubt.
    const label = key === 'starship' ? 'Super Heavy' : key !== 'falconheavy' || b.type === 'Core' ? 'Core' : b.type ? 'Side booster' : 'Booster';
    const flight = b.flightNumber != null ? `Flight ${b.flightNumber}` : 'Flight count not listed';
    const reuse = b.flightNumber > 1 ? ' · reflown' : b.flightNumber === 1 ? ' · first flight' : '';
    const turn = b.turnaroundDays != null && b.flightNumber > 1 ? ` · ${b.turnaroundDays} days since its last flight` : '';
    grid.append(statTile({
      label, value: b.serial ?? 'Not yet assigned', unit: '',
      sub: b.serial ? [`${flight}${reuse}${turn}`, landingText(b)] : landingText(b),
    }));
  }
  if (next?.spacecraft) {
    const sc = next.spacecraft;
    const crew = sc.crew ? ` · ${sc.crew} crew` : '';
    grid.append(statTile({
      label: 'Spacecraft', value: sc.name ?? sc.config ?? '—', unit: '',
      sub: [
        `${sc.config ?? ''}${sc.serial ? ` · ${sc.serial}` : ''}${crew}`,
        sc.destination ? `To the ${sc.destination}` : '',
      ],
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
  syncRocketTimeline(key);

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

const timelineActiveIndex = {};
const missionChaptersCache = new Map();

function chaptersForMission(key, m) {
  if (!m) return null;
  if (shipScene?.vehicleKey === key && shipScene.flight?.flight?.mission?.id === m.id) {
    return shipScene.flight.chapters;
  }
  const cacheKey = `${key}:${m.id}`;
  let chs = missionChaptersCache.get(cacheKey);
  if (!chs) {
    chs = chaptersFor(buildFlight(key, m));
    missionChaptersCache.set(cacheKey, chs);
  }
  return chs;
}

/**
 * Render a rocket's Flight Timeline card. Each clickable button is tied to its
 * exact simulated mission ID and only enabled when that mission's simulation
 * chapters actually cover the event's timestamp; unsupported events and
 * unsimulated missions render as static text.
 */
function renderTimeline(key, profile, { missionId = null, chapters = null, highlightable = false } = {}) {
  const list = $(key, 'timeline');
  if (!list) return;
  timelineActiveIndex[key] = -1;
  list.replaceChildren();
  if (!profile?.length) {
    list.append(el('p', 'empty', 'No published timeline for this flight in the launch feed.'));
    return;
  }
  for (const step of profile) {
    const li = el('li');
    const sign = step.t < 0 ? '−' : '+';
    const a = Math.abs(step.t);
    const hh = String(Math.floor(a / 3600)).padStart(2, '0');
    const mm = String(Math.floor((a % 3600) / 60)).padStart(2, '0');
    const ss = String(Math.round(a % 60)).padStart(2, '0');
    const timeEl = el('div', 't-time', `T${sign}${hh}:${mm}:${ss}`);
    const labelEl = el('div', 't-label', step.label);
    if (highlightable) li.dataset.t = String(step.t);
    const covered = Boolean(
      missionId && chapters && findChapterForEvent(chapters, key, step.t, step.label) >= 0,
    );
    if (covered) {
      const btn = el('button', 't-btn');
      btn.type = 'button';
      btn.dataset.missionId = missionId;
      btn.dataset.t = String(step.t);
      btn.dataset.label = step.label ?? '';
      btn.title = 'Jump to this milestone in the 3D flight';
      btn.append(timeEl, labelEl);
      li.append(btn);
    } else {
      const wrap = el('div', 't-static');
      wrap.append(timeEl, labelEl);
      li.append(wrap);
    }
    list.append(li);
  }
}

/** Sync the Flight Timeline card to the mission currently flying (or the rocket's next flight). */
function syncRocketTimeline(key) {
  if (!isRocket(key)) return;
  const rocket = spacex?.rockets?.[key] ?? null;
  const active = shipScene?.vehicleKey === key && viewMode === 'flight' ? shipScene.flight?.flight?.mission : null;
  if (active) {
    const rows = active.timeline?.length ? active.timeline : [];
    renderTimeline(key, rows, {
      missionId: active.id,
      chapters: shipScene.flight.chapters,
      highlightable: true,
    });
    return;
  }
  const rows = rocket?.profile ?? [];
  const nextId = rocket?.next?.id ?? null;
  let simMission = null;
  if (shipScene && nextId) {
    const list = shipScene.vehicleKey === key ? shipScene.missions : missionsFor(key, rocket);
    simMission = list.find((m) => m.id === nextId) ?? null;
  }
  renderTimeline(key, rows, {
    missionId: simMission?.id ?? null,
    chapters: simMission ? chaptersForMission(key, simMission) : null,
    highlightable: false,
  });
}

/** Live-highlight the active milestone during launch playback without scrolling the outer panel. */
function syncTimelineHighlight(key, t) {
  const list = $(key, 'timeline');
  if (!list) return;
  const items = list.querySelectorAll('li[data-t]');
  if (!items.length) return;
  let activeIdx = -1;
  if (t != null) {
    for (let i = 0; i < items.length; i++) {
      if (Number(items[i].dataset.t) <= t + 0.5) activeIdx = i;
      else break;
    }
  }
  if (timelineActiveIndex[key] === activeIdx) return;
  timelineActiveIndex[key] = activeIdx;
  items.forEach((li, i) => {
    const isAct = i === activeIdx;
    li.classList.toggle('is-active', isAct);
    li.classList.toggle('is-past', activeIdx >= 0 && i < activeIdx);
    if (isAct) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  if (activeIdx >= 0 && !document.body.classList.contains('is-fullview')) {
    const row = items[activeIdx];
    const targetTop = row.offsetTop - list.clientHeight * 0.36;
    list.scrollTo({ top: Math.max(0, targetTop), behavior: reducedMotion ? 'auto' : 'smooth' });
  }
}

/** View-mode note for a rocket, honest about what the 3D view shows. */
function viewNote(key, mode) {
  const p = shipScene?.vehicleKey === key ? shipScene.profileInfo : null;
  if (mode === 'flight') return launchNote(key);
  if (mode === 'vehicle') {
    return `${ROCKETS[key].model} The Earth behind it is scenery with its finest detail generated, `
      + (p?.noSite ? 'with no upcoming launch in the feed to turn it to — ' : 'turned to put the next launch site below — ')
      + 'not the vehicle\'s position.';
  }
  const pad = spacex?.rockets?.[key]?.next?.pad?.name ?? 'the launch site';
  if (!p) return '';
  if (p.noSite) {
    return 'No launch site or ground track drawn: the launch feed lists no upcoming flight for this vehicle, so there '
      + 'is no pad or orbit to compute one from. The globe is NASA Blue Marble imagery.';
  }
  if (p.deg == null) {
    return `No ground track drawn: the launch feed gives this flight's orbit as "${p.orbit ?? 'unspecified'}" but not its `
      + `inclination, and this page will not guess one. The pin marks ${pad}, on NASA Blue Marble imagery lit for `
      + 'the scheduled launch time.';
  }
  return `Ground track computed from ${pad} and a ${p.deg.toFixed(1)}° inclination (${p.basis}), on NASA Blue Marble `
    + 'imagery lit for the scheduled launch time. There is no public live telemetry feed — launch timing and status '
    + 'are live; this path is computed, not tracked.';
}

/** What in the launch is real, what is worked out, and what is only drawn. */
function launchNote(key) {
  if (!shipScene || shipScene.vehicleKey !== key) return '';
  const F = shipScene.flight;
  const m = F?.flight?.mission;
  if (!m) return 'The launch feed gives no event times for a flight of this rocket, so there is nothing to fly.';
  const starship = key === 'starship';
  const known = F.heading.known;
  const { deploy } = F.flight.events;
  return `${m.name}, flown on the event times Launch Library publishes for it: normally the plan, not what was measured. `
    + 'Height and speed in between are computed from published thrust, estimated empty weights and the air\'s drag, over an Earth '
    + 'that does not turn beneath the climb; there is no public telemetry to compare them with. '
    + `The first orbit is taken as ${starship ? 165 : 200} km up. `
    + (known ? '' : `The feed does not give the orbit's tilt, so the direction of flight (${F.heading.deg === 90 ? 'east' : 'south'}) is illustrative. `)
    + (deploy && !F.flight.upper(deploy).known ? 'The feed does not fix how high the payload is let go, so no figures are shown there and how far off Earth looks is a guess. ' : '')
    + (m.shipReturn === 'sea' ? 'The feed does not say where Ship came down, so that sea is only scenery. ' : '')
    + 'The Sun, the stars and the Earth below are where they were at that time'
    + `${m.upcoming ? ' (or will be)' : ''}. Pads, landing sites and the nearby coast are simplified, ground finer than the `
    + 'imagery is generated, '
    + `${m.payload === 'roman' ? 'Roman is drawn folded by eye, ' : m.payload === 'dragon' ? '' : 'the satellites are stand-ins, '}`
    + 'and rockets stay visible in Earth\'s shadow.';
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

const canvasSpace = document.getElementById('stage-space');
const canvasShip = document.getElementById('stage-starship');

let space = null;
let shipScene = null;
let spacex = null;
let activeTab = 'jwst';
let viewMode = 'flight';
let launch = null;
let governor = null;
let dataIn = false;
let stopCountdowns = [];

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Bring one of the two 3D canvases to the front, dissolving from the other. */
let stageTimer = 0;
function showStage(canvas) {
  const other = canvas === canvasSpace ? canvasShip : canvasSpace;
  if (!canvas.hidden && !canvas.classList.contains('is-under')) return;
  clearTimeout(stageTimer);
  if (other === canvasShip) {
    clearTimeout(dipTimer);
    dipSwaps = [];
    canvasShip.classList.remove('is-dipped');
  }
  for (const c of [canvas, other]) c.getAnimations?.().forEach((a) => a.cancel());
  canvas.hidden = false;
  canvas.classList.remove('is-under');
  other.classList.add('is-under'); // keeps its last frame while it is covered
  if (reducedMotion) { other.hidden = true; return; }
  canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: 'ease-in-out' });
  stageTimer = setTimeout(() => { other.hidden = true; }, 500);
}

/** Swap what the rocket canvas shows behind a short dip to black, not a cut. */
let dipTimer = 0;
let dipSwaps = [];
function dipRocket(swap) {
  // Several within one dip (a tab, then a mode) all have to happen.
  dipSwaps.push(swap);
  const run = () => {
    const swaps = dipSwaps;
    dipSwaps = [];
    for (const fn of swaps) fn();
  };
  clearTimeout(dipTimer);
  if (reducedMotion || canvasShip.hidden || canvasShip.classList.contains('is-under')) {
    // A dip cut short here has lost the timer that would have lifted it, and
    // the rocket view came back black.
    canvasShip.classList.remove('is-dipped');
    run();
    return;
  }
  // Cancel any in-flight WAAPI fade so CSS opacity on .is-dipped takes effect.
  canvasShip.getAnimations?.().forEach((a) => a.cancel());
  canvasShip.classList.add('is-dipped');
  dipTimer = setTimeout(() => {
    run();
    requestAnimationFrame(() => canvasShip.classList.remove('is-dipped'));
  }, 170);
}

/** Tell the telescope scene what the page covers, so name tags keep clear. */
function syncCovered() {
  if (!space) return;
  const full = document.body.classList.contains('is-fullview');
  const nodes = full
    ? [...tl.root.querySelectorAll('.tl-row, .tl-panel, .tl-clock')]
    : [
      document.getElementById('topbar'),
      document.getElementById('legal'),
      ...tl.root.querySelectorAll('.tl-row, .tl-panel, .tl-clock'),
    ];
  const rects = nodes.filter((n) => n && !n.hidden).map((n) => n.getBoundingClientRect()).filter((r) => r.width);
  const panel = !full ? document.querySelector('.panel.is-active .panel-inner')?.getBoundingClientRect() : null;
  // On a phone the panel scrolls below the canvas rather than beside it.
  if (panel && window.innerWidth > 900) rects.push({ left: -1e4, right: panel.right, top: -1e4, bottom: 1e4 });
  space.covered = rects;
}

const fullviewExitBtn = document.getElementById('fullview-exit');
const hasActiveScene = () => (isRocket(activeTab) ? Boolean(shipScene) : Boolean(space));

function syncFullViewExit() {
  const full = document.body.classList.contains('is-fullview');
  const flRoot = document.getElementById('fl-root');
  const hasHudButton = (!tl.root.hidden && tl.full && !tl.full.hidden)
    || (flRoot && !flRoot.hidden);
  if (fullviewExitBtn) fullviewExitBtn.hidden = !(full && !hasHudButton);
}

/** Cinema / Full-View mode across telescope tabs and rocket modes (desktop > 900px, requires a live 3D scene). */
function setFullView(on) {
  const want = Boolean(on) && window.innerWidth > 900 && hasActiveScene();
  document.body.classList.toggle('is-fullview', want);
  tl.full?.setAttribute('aria-pressed', String(want));
  document.getElementById('fl-full')?.setAttribute('aria-pressed', String(want));
  syncFullViewExit();
  const shift = want ? 0 : 0.15;
  if (space) { space.panelShift = shift; space.resize(); }
  if (shipScene) { shipScene.panelShift = shift; shipScene.resize(); }
  launch?.measureBox();
  syncCovered();
}

/** Show the selected rocket in the shared 3D scene. */
function showRocket(key) {
  // Not before the data is in: which flight there is to fly comes from it.
  if (!shipScene || !dataIn) return;
  // Reconcile any mode change whose dip was cancelled when leaving the tab.
  shipScene.mode = viewMode;
  shipScene.setVehicle(key, spacex?.rockets?.[key] ?? null, { accent: ROCKETS[key].accent });
  syncLaunch();
}

/** Say what is real in the view on screen. Only once it is there: the note names the flight it finds loaded. */
function syncNote() {
  if (isRocket(activeTab)) $(activeTab, 'view-note').textContent = viewNote(activeTab, viewMode);
}

/** The launch controls belong to the Launch view of a rocket tab, in that rocket's colour. */
function syncLaunch() {
  const on = isRocket(activeTab) && viewMode === 'flight' && shipScene?.vehicleKey === activeTab;
  document.body.classList.toggle('is-launch', isRocket(activeTab) && viewMode === 'flight');
  if (on) {
    document.getElementById('fl-root').style.setProperty('--accent', ROCKETS[activeTab].accent);
    syncRocketTimeline(activeTab);
    launch.open();
  } else {
    launch?.close();
    if (isRocket(activeTab)) {
      syncRocketTimeline(activeTab);
      syncTimelineHighlight(activeTab, null);
    }
  }
  syncFullViewExit();
  syncNote();
}

/* ---------------------------- Time-lapse ---------------------------- */

/*
 * Plays every telescope forward on one shared clock, along the same
 * ephemerides the real-time view uses (the fetcher's 16-day look-ahead for the
 * Earth orbiters, months of arc at L2), and loops back to now at the end. Off
 * again, everything snaps back to its real-time position.
 */
const NO_FUTURE = 'Time-lapse needs a fresh snapshot';
const tl = {
  root: document.getElementById('timelapse'),
  all: document.getElementById('tl-all'),
  allLabel: document.getElementById('tl-all-label'),
  toggle: document.getElementById('tl-toggle'),
  label: document.getElementById('tl-label'),
  full: document.getElementById('tl-full'),
  panel: document.getElementById('tl-panel'),
  play: document.getElementById('tl-play'),
  playLabel: document.getElementById('tl-play-label'),
  speeds: document.getElementById('tl-speeds'),
  scrub: document.getElementById('tl-scrub'),
  start: document.getElementById('tl-start'),
  end: document.getElementById('tl-end'),
  clock: document.getElementById('tl-clock'),
  rate: 1000,
  on: false,
  scrubbing: false,
  shownAt: 0,
};

function syncTimeLapsePlay() {
  const paused = Boolean(space?.paused);
  tl.play.dataset.state = paused ? 'play' : 'pause';
  tl.playLabel.textContent = paused ? 'Play' : 'Pause';
  tl.play.setAttribute('aria-pressed', String(paused));
  tl.play.title = paused ? 'Resume time-lapse' : 'Pause time-lapse';
}

function syncTimeLapseScrub(sim) {
  if (!space || !tl.on) return;
  const span = Math.max(1, (space._lapseEnd ?? sim) - (space._lapseStart ?? sim));
  const frac = Math.max(0, Math.min(1, (sim - space._lapseStart) / span));
  if (!tl.scrubbing) tl.scrub.value = String(Math.round(frac * 1000));
  tl.scrub.style.setProperty('--pct', `${(frac * 100).toFixed(2)}%`);
}

function setTimeLapse(on) {
  if (!space) return;
  if (on && !space.setTimeScale(tl.rate)) {
    tl.toggle.disabled = true;
    tl.toggle.title = NO_FUTURE;
    tl.scrub.disabled = true;
    tl.play.disabled = true;
    tl.panel.hidden = true;
    tickTimeLapse(true);
    return;
  }
  if (!on) space.setTimeScale(1);
  tl.on = on;
  tl.toggle.setAttribute('aria-pressed', String(on));
  tl.label.textContent = on ? 'Back to real time' : 'Speed up time';
  tl.panel.hidden = !on;
  if (on) {
    tl.scrub.disabled = false;
    tl.play.disabled = false;
    const endShort = utc(new Date(space._lapseEnd).toISOString()).replace(/ \d{4},/, ',').replace(' UTC', '');
    tl.end.textContent = endShort;
    syncTimeLapsePlay();
    syncTimeLapseScrub(space.simNow());
  }
  tickTimeLapse(true);
  tickOrbiters();
  tickL2Tiles();
  syncCovered();
}

function durationText(ms) {
  // simNow() and Date.now() are separate reads; a 1 ms skew read "-1 d -1 h".
  ms = Math.max(0, ms);
  const h = Math.floor(ms / 3600000);
  const d = Math.floor(h / 24);
  return d ? `${d} d ${h % 24} h` : `${h} h ${Math.floor(ms / 60000) % 60} min`;
}

/** Clock readout under the toggle; throttled, it runs from the render loop. */
function tickTimeLapse(force = false) {
  const nowMs = performance.now();
  if (!force && nowMs - tl.shownAt < 120) return;
  tl.shownAt = nowMs;
  if (!space?.data) return;
  const sim = space.simNow();
  if (!tl.on) {
    // The view has to say so itself when it isn't showing the present: on a
    // phone the tiles that date the position are below the fold.
    const held = space.focus === 'all'
      ? Object.keys(BODIES).some((k) => space.heldAt(k) != null) && 'Old snapshot · each craft where it last was'
      : space.heldAt(space.focus) != null && `Last known position · ${utc(new Date(space.heldAt(space.focus)).toISOString())}`;
    tl.clock.textContent = held || (tl.toggle.disabled ? NO_FUTURE : `Real time · ${utc(new Date(sim).toISOString())}`);
    return;
  }
  syncTimeLapseScrub(sim);
  // Year dropped: the loop is at most ~16 days long, and the full form overflows a phone.
  const end = utc(new Date(space._lapseEnd).toISOString()).replace(/ \d{4},/, ',');
  // Phrases are nowrap spans, so a narrow screen breaks between them, not inside one.
  const s1 = el('span');
  s1.append(el('strong', null, utc(new Date(sim).toISOString())));
  const paceText = space.paused ? 'Paused' : `${nf(tl.rate)}×`;
  tl.clock.replaceChildren(
    s1,
    ' ',
    el('span', null, `· ${durationText(sim - Date.now())} ahead · ${paceText}`),
    document.createElement('br'),
    el('span', null, 'Predicted positions ·'),
    ' ',
    el('span', null, `loops back to now at ${end}`),
  );
}

tl.toggle.addEventListener('click', () => setTimeLapse(!tl.on));
tl.full?.addEventListener('click', () => setFullView(!document.body.classList.contains('is-fullview')));
fullviewExitBtn?.addEventListener('click', () => setFullView(false));
tl.play.addEventListener('click', () => {
  if (!space || !tl.on) return;
  space.setPaused(!space.paused);
  syncTimeLapsePlay();
  tickTimeLapse(true);
  tickOrbiters();
  tickL2Tiles();
});
const endScrub = () => { tl.scrubbing = false; };
tl.scrub.addEventListener('pointerdown', () => { tl.scrubbing = true; });
tl.scrub.addEventListener('pointercancel', endScrub);
tl.scrub.addEventListener('change', endScrub);
window.addEventListener('pointerup', endScrub);
window.addEventListener('pointercancel', endScrub);
window.addEventListener('blur', endScrub);
tl.scrub.addEventListener('input', () => {
  if (!space || !tl.on) return;
  const frac = Math.max(0, Math.min(1, Number(tl.scrub.value) / 1000));
  const ms = space._lapseStart + frac * (space._lapseEnd - space._lapseStart);
  space.seekTime(ms);
  tl.scrub.style.setProperty('--pct', `${(frac * 100).toFixed(2)}%`);
  tickTimeLapse(true);
  tickOrbiters();
  tickL2Tiles();
});
tl.speeds.addEventListener('click', (e) => {
  const b = e.target.closest('.tl-speed');
  if (!b) return;
  tl.rate = Number(b.dataset.rate);
  for (const x of tl.speeds.querySelectorAll('.tl-speed')) x.classList.toggle('is-active', x === b);
  if (tl.on) {
    const wasPaused = space.paused;
    space.setTimeScale(tl.rate);
    if (wasPaused) space.setPaused(true);
  }
  tickTimeLapse(true);
});

/** The controls belong to the telescope scene, in the selected telescope's colour. */
function showTimeLapseFor(tab) {
  tl.root.hidden = !space || !isSpace(tab);
  if (isSpace(tab)) tl.root.style.setProperty('--accent', `#${BODIES[tab].color.toString(16).padStart(6, '0')}`);
  syncAllButton();
  tickTimeLapse(true); // its text can differ by telescope, and with it its size
  syncCovered();
}

/** "All orbits" frames the whole neighbourhood; pressed again, back to the selected craft. */
function syncAllButton() {
  const out = space?.focus === 'all';
  tl.all.setAttribute('aria-pressed', String(out));
  tl.allLabel.textContent = out && isSpace(activeTab) ? `Back to ${BODIES[activeTab].label}` : 'All orbits';
}
tl.all.addEventListener('click', () => {
  if (!space) return;
  space.applyFocus(space.focus === 'all' ? activeTab : 'all');
  syncAllButton();
  tickTimeLapse(true);
  syncCovered();
});

/** Sync tab buttons, panels, and roving tabindex for `tab`. */
function applyTabUI(tab) {
  for (const btn of document.querySelectorAll('.tab')) {
    const on = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
  }
  for (const p of document.querySelectorAll('.panel')) {
    const on = p.id === `panel-${tab}`;
    p.classList.toggle('is-active', on);
    p.hidden = !on;
  }
}

/** `push` adds a history entry so Back returns to the previous tab. */
function selectTab(tab, { push = false } = {}) {
  if (!TABS.includes(tab) || tab === activeTab) return;
  activeTab = tab;
  applyTabUI(tab);
  // On a phone the tab row scrolls; keep the selected tab in view.
  document.getElementById(`tab-${tab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // On a phone the whole page scrolls, so the next tab opened part-way down
  // its cards with its 3D view out of sight.
  if (window.innerWidth <= 900) window.scrollTo(0, 0);

  const rocket = isRocket(tab);
  governor?.reset(rocket ? 'rocket' : 'space');
  if (rocket) {
    // Toggle is-launch BEFORE resizing so mobile --stage-h matches the new view.
    document.body.classList.toggle('is-launch', viewMode === 'flight');
    shipScene?.resize();
    // A telescope may have been picked by the time the dip is dark.
    dipRocket(() => { if (isRocket(activeTab)) showRocket(activeTab); });
  } else {
    syncLaunch();
    space?.resize();
    // The scene doesn't render behind a rocket tab, but a time-lapse clock
    // keeps running: bring every craft to the clock's moment before framing
    // one, or the close-up is set up from where it was minutes (days) ago.
    space?.update(true);
    space?.applyFocus(tab);
    tickOrbiters();
    tickL2Tiles();
  }
  showStage(rocket ? canvasShip : canvasSpace);
  showTimeLapseFor(tab);
  if (document.body.classList.contains('is-fullview') && !hasActiveScene()) setFullView(false);
  else syncFullViewExit();
  if (location.hash !== `#${tab}`) {
    history[push ? 'pushState' : 'replaceState'](null, '', `#${tab}`);
  }
}

async function boot() {
  const initial = tabFromHash();
  if (TABS.includes(initial)) {
    activeTab = initial;
    applyTabUI(initial);
    // On a phone the tab row scrolls; keep a deep-linked tab in view on load.
    document.getElementById(`tab-${initial}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    markTabOverflow();
  } else {
    applyTabUI(activeTab);
  }
  for (const s of document.querySelectorAll('.seg')) {
    s.setAttribute('aria-pressed', String(s.dataset.mode === viewMode));
  }
  if (isRocket(activeTab)) {
    document.body.classList.toggle('is-launch', viewMode === 'flight');
    canvasSpace.hidden = true;
    canvasSpace.classList.add('is-under');
    // Keep rocket canvas dipped until dataIn loads the right vehicle,
    // avoiding a brief flash of the default Starship model on /#falcon9.
    canvasShip.hidden = false;
    canvasShip.classList.remove('is-under');
    canvasShip.classList.add('is-dipped');
  }

  // Scenes first so the canvas is never blank while data loads — but a WebGL
  // failure must never block the telemetry cards, countdowns, and news panels.
  try {
    space = new SpaceScene(canvasSpace);
    shipScene = new RocketScene(canvasShip);
    shipScene.setMode(viewMode);
    launch = createLaunchControls({
      ship: shipScene,
      canvas: canvasShip,
      still: reducedMotion,
      onMission: () => {
        syncRocketTimeline(activeTab);
        syncNote();
      },
      onTime: (t) => {
        if (isRocket(activeTab) && viewMode === 'flight') syncTimelineHighlight(activeTab, t);
      },
      onFullToggle: setFullView,
    });
    // Click a telescope to open its tab; clicking the one already selected
    // flies back to it (after zooming out, say).
    space.onPick = (key) => {
      if (key === activeTab) space.applyFocus(key);
      else selectTab(key, { push: true });
      syncAllButton();
    };
    space.onTimeScale = (rate) => {
      if (rate === 1 && tl.on) setTimeLapse(false);
    };
  } catch (err) {
    console.warn('WebGL 3D view unavailable:', err?.message ?? err);
    space = null;
    shipScene = null;
    launch = null;
    canvasSpace.hidden = true;
    canvasShip.hidden = true;
  }
  showTimeLapseFor(activeTab);
  // Dev-only handle for inspecting camera and scene state from the console.
  if (import.meta.env.DEV) window.__deepField = { space, shipScene, launch };

  if (space || shipScene) {
    let last = performance.now();
    // Not until the page has settled: loading is slow for reasons other than pixels.
    const settledAt = last + 6000;
    governor = createResolutionGovernor(Math.min(window.devicePixelRatio, 2), (ratio, sceneKey) => {
      if (sceneKey === 'rocket') shipScene?.setPixelRatio(ratio);
      else space?.setPixelRatio(ratio);
    });
    const loop = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      const rocket = isRocket(activeTab);
      if (now > settledAt) governor(now - last, rocket ? 'rocket' : 'space');
      last = now;
      if (rocket) {
        launch?.frame(dt);
        shipScene?.render(dt);
      } else if (space) {
        space.render(dt);
        tickTimeLapse();
        // Hours pass per second in a time-lapse; the 1 s tile refresh is too slow.
        if (space.rate !== 1 && !space.paused && now - (tl.tilesAt ?? 0) > 250) {
          tl.tilesAt = now;
          tickOrbiters();
          tickL2Tiles();
        }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  const [tele, sx, news] = await Promise.all([
    loadJSON('data/telescopes.json', null),
    loadJSON('data/spacex.json', null),
    loadJSON('data/news.json', { feeds: {} }),
  ]);
  spacex = sx;
  dataIn = true;

  if (tele && space) {
    space.focus = isSpace(activeTab) ? activeTab : 'jwst';
    space.setData(tele);
  }

  renderJWST(tele, news);
  renderRoman(tele, news);
  renderEuclid(tele, news);
  for (const key of ORBIT_KEYS) renderOrbiter(key, tele, news);
  tickOrbiters();
  tickL2Tiles();
  setInterval(() => { tickOrbiters(); tickL2Tiles(); }, 1000);
  // Snapshots with no future left (an old seed) can't play forward: say so up front.
  const w = space?.lapseWindow();
  if (!w || w.end - w.start < 2 * 3600000) {
    tl.toggle.disabled = true;
    tl.toggle.title = NO_FUTURE;
    tl.scrub.disabled = true;
    tl.play.disabled = true;
    tl.panel.hidden = true;
  }
  tickTimeLapse(true);
  for (const stop of stopCountdowns) stop();
  stopCountdowns = ROCKET_KEYS.map((key) => {
    const rocket = spacex?.rockets?.[key];
    renderRocket(key, rocket, news);
    $(key, 'view-note').textContent = viewNote(key, viewMode);
    return startCountdown(key, rocket?.next?.net ?? null, rocket?.next?.status?.name);
  });
  if (isRocket(activeTab)) {
    showRocket(activeTab);
    requestAnimationFrame(() => canvasShip.classList.remove('is-dipped'));
  }
  syncCovered();
  // Once the opening flight is over, get the rocket scene ready to show.
  const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 60));
  if (shipScene && !isRocket(activeTab)) {
    setTimeout(() => {
      if (isRocket(activeTab)) return;
      const first = ROCKET_KEYS[0];
      shipScene.prewarm(
        () => new Promise((done) => { idle(done); }),
        () => {
          // Someone may have opened a rocket tab in the meantime: leave theirs alone.
          if (!isRocket(activeTab)) shipScene.setVehicle(first, spacex?.rockets?.[first] ?? null, { accent: ROCKETS[first].accent, later: true });
        },
        () => isRocket(activeTab),
      )
        .catch((err) => console.warn(`Rocket view not prepared ahead: ${err.message}`));
    }, reducedMotion ? 500 : 4500);
  }

  // Freshness indicator. The seeded snapshots ship with the repo; once CI runs,
  // generatedAt moves and `seeded` disappears.
  // The older of the two: a fetch that failed keeps its last snapshot, and
  // launches from yesterday must not be called updated a minute ago.
  const stamps = [tele?.generatedAt, spacex?.generatedAt].filter(Boolean);
  const stamp = stamps.sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const fresh = document.getElementById('freshness');
  const text = document.getElementById('freshness-text');
  const updateRelativeTimes = () => {
    if (stamp) {
      const seeded = tele?.seeded || spacex?.seeded;
      text.textContent = seeded ? `seed data · ${relativeTime(stamp)}` : `updated ${relativeTime(stamp)}`;
      fresh.classList.toggle('is-stale', Boolean(seeded) || (Date.now() - Date.parse(stamp)) > 3 * 3600_000);
      fresh.title = [tele && `Telescope data from ${utc(tele.generatedAt)}`, spacex && `launch data from ${utc(spacex.generatedAt)}`]
        .filter(Boolean).join(', ');
    } else {
      text.textContent = 'data unavailable';
      fresh.classList.add('is-stale');
    }
    for (const node of document.querySelectorAll('[data-published-at]')) {
      node.textContent = relativeTime(node.dataset.publishedAt);
    }
  };
  updateRelativeTimes();
  setInterval(updateRelativeTimes, 60_000);
}

/* ---------------------------- Events ---------------------------- */

// Fade the tab row's trailing edge only while some tabs are scrolled out of view.
const tabRow = document.getElementById('tabs');
const markTabOverflow = () => {
  tabRow.classList.toggle('is-overflowing', tabRow.scrollWidth - tabRow.scrollLeft > tabRow.clientWidth + 2);
};
window.addEventListener('resize', markTabOverflow);
window.addEventListener('resize', () => syncCovered());
tabRow.addEventListener('scroll', markTabOverflow, { passive: true });
markTabOverflow();

document.getElementById('tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (btn) selectTab(btn.dataset.tab, { push: true });
});

// Arrow/Home/End keyboard navigation between tabs, per the ARIA tabs pattern.
document.getElementById('tabs').addEventListener('keydown', (e) => {
  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const tabs = [...document.querySelectorAll('.tab')];
  const i = tabs.findIndex((t) => t.dataset.tab === activeTab);
  const target = e.key === 'Home' ? 0
    : e.key === 'End' ? tabs.length - 1
    : (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
  const next = tabs[target];
  next.focus();
  selectTab(next.dataset.tab, { push: true });
});

// Global Cinema / Full-View keyboard shortcuts (H to toggle on desktop, Esc to exit).
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && document.body.classList.contains('is-fullview')) {
    e.preventDefault();
    setFullView(false);
    return;
  }
  if ((e.key === 'h' || e.key === 'H') && window.innerWidth > 900) {
    if (e.target?.closest?.('input, select, textarea, [contenteditable=""], [contenteditable="true"]')) return;
    e.preventDefault();
    setFullView(!document.body.classList.contains('is-fullview'));
  }
});
// The narrow layout has no full view, nor the button to leave it by: turning a
// tablet on its side and back would strand the panel out of sight.
window.matchMedia('(max-width: 900px)').addEventListener('change', (e) => {
  if (e.matches && document.body.classList.contains('is-fullview')) setFullView(false);
});

// One 3D view mode shared by all rocket tabs; every panel's toggle and note
// stay in step with it. Clicking a Flight Timeline row jumps straight there.
document.getElementById('panels').addEventListener('click', (e) => {
  const tlBtn = e.target.closest('.timeline .t-btn');
  if (tlBtn && isRocket(activeTab) && shipScene && launch) {
    const missionId = tlBtn.dataset.missionId ?? '';
    const t = Number(tlBtn.dataset.t);
    const label = tlBtn.dataset.label ?? '';
    const jumpIntoMission = () => {
      const idx = shipScene.missions.findIndex((m) => m.id === missionId);
      if (idx < 0) return;
      if (shipScene.mission !== idx) {
        shipScene.loadMission(idx);
        launch.open();
        syncRocketTimeline(activeTab);
        syncNote();
      }
      launch.jumpToTime(t, label);
    };
    if (viewMode !== 'flight') {
      viewMode = 'flight';
      for (const s of document.querySelectorAll('.seg')) {
        const on = s.dataset.mode === viewMode;
        s.classList.toggle('is-active', on);
        s.setAttribute('aria-pressed', String(on));
      }
      dipRocket(() => {
        document.body.classList.toggle('is-launch', isRocket(activeTab));
        shipScene.setMode('flight');
        syncLaunch();
        jumpIntoMission();
      });
    } else {
      jumpIntoMission();
    }
    if (window.innerWidth <= 900) {
      window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
    }
    return;
  }
  const btn = e.target.closest('.seg');
  if (!btn) return;
  viewMode = btn.dataset.mode;
  for (const s of document.querySelectorAll('.seg')) {
    const on = s.dataset.mode === viewMode;
    s.classList.toggle('is-active', on);
    s.setAttribute('aria-pressed', String(on));
  }
  dipRocket(() => {
    // Update is-launch before setMode so mobile resize sees the new --stage-h.
    document.body.classList.toggle('is-launch', isRocket(activeTab) && viewMode === 'flight');
    shipScene?.setMode(viewMode);
    syncLaunch();
  });
  // On a phone the cards scroll up over the 3D view, so the change just asked
  // for happened behind them. Bring the view back.
  if (window.innerWidth <= 900) {
    window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
  }
});

// Deep link support: /#roman opens that tab. hashchange covers Back/Forward
// and a hand-edited URL (pushState itself does not fire it).
const tabFromHash = () => location.hash.replace('#', '') || 'jwst';
window.addEventListener('hashchange', () => selectTab(tabFromHash()));

boot();
