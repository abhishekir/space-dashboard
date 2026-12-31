import { createEngineSound } from './engineSound.js';

/**
 * The controls over a launch: play, chapters to jump between, cameras, and what
 * the flight model says it is doing.
 *
 * The scene (FlightScene) only knows a moment; this decides which moment it is.
 * Every figure shown here is worked out by src/flight/, not telemetry, and the
 * strip says so next to the numbers.
 */

const PACES = {
  cinematic: { label: 'Cinematic', title: 'Action at real speed, the long coasts between hurried through' },
  real: { label: 'Real time', title: 'Every second takes a second' },
  slow: { label: 'Slow', title: 'A quarter of the speed' },
};
const CAMERAS = {
  cinematic: { label: 'Director', title: 'Cuts between cameras as the flight goes (1)' },
  chase: { label: 'Chase', title: 'Flying alongside (2)' },
  onboard: { label: 'Onboard', title: 'Bolted to the rocket, looking back (3)' },
  ground: { label: 'Ground', title: 'A long lens near the pad or landing site (4)' },
};
const CAMERA_KEYS = Object.keys(CAMERAS);
const nf = (n, d = 0) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

function clockText(t) {
  const a = Math.abs(Math.floor(t));
  const p = (n) => String(n).padStart(2, '0');
  return `T${t < 0 ? '−' : '+'}${p(Math.floor(a / 3600))}:${p(Math.floor(a / 60) % 60)}:${p(a % 60)}`;
}

function heightText(m) {
  if (m < 1000) return [nf(Math.max(0, m)), 'm'];
  return [nf(m / 1000, m < 1e5 ? 1 : 0), 'km'];
}

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/**
 * Resolve which chapter actually covers a timeline event at mission time `t`
 * (seconds from T0). Returns -1 when no chapter covers `t`, so unsupported
 * milestones are never silently clamped to an unrelated boundary.
 */
export function findChapterForEvent(chapters, key, t, label = '') {
  if (!chapters?.length || !Number.isFinite(t)) return -1;
  const covers = (c) => t >= c.t0 - 1e-3 && t <= c.t1 + 1e-3;
  const isShipReturn = key === 'starship' && /ship|re-?entry|splashdown|flap/i.test(label);
  const isBoosterBack = !isShipReturn && /booster|touchdown|landing|entry|boostback|catch/i.test(label);
  if (isBoosterBack) {
    const i = chapters.findIndex((c) => c.id === 'landing' && covers(c));
    if (i >= 0) return i;
  } else if (isShipReturn) {
    const i = chapters.findIndex((c) => c.id === 'return' && covers(c));
    if (i >= 0) return i;
  }
  return chapters.findIndex(covers);
}

/**
 * `ship`: the RocketScene. `canvas`: what to drag on. `still`: the viewer prefers
 * less motion. `onMission`: called once a mission picked from the list has loaded.
 */
export function createLaunchControls({ ship, canvas, still, onMission = () => {}, onTime = () => {}, onFullToggle = null }) {
  const q = (id) => document.getElementById(`fl-${id}`);
  const root = q('root');
  const ui = Object.fromEntries(['clock', 'rate', 'height', 'heightUnit', 'speed', 'who', 'call', 'text', 'track', 'chapters', 'play', 'playLabel',
    'paces', 'cameras', 'mission', 'other', 'full', 'sound', 'follow', 'hint'].map((id) => [id, q(id)]));

  const state = { on: false, playing: !still, pace: 'cinematic', scrub: false };
  const shown = {}; // what the DOM last had, so a frame that changes nothing touches nothing
  const put = (node, key, value) => { if (shown[key] !== value) { shown[key] = value; node.textContent = value; } };
  const sound = createEngineSound();

  const flight = () => (state.on ? ship.flight : null);

  /* ------------------------------ Buttons ------------------------------ */

  const group = (node, items, pick) => {
    for (const [id, { label, title }] of Object.entries(items)) {
      const b = el('button', 'fl-opt', label);
      b.type = 'button';
      b.dataset.id = id;
      b.title = title;
      b.addEventListener('click', () => pick(id));
      node.append(b);
    }
  };
  const mark = (node, id) => {
    for (const b of node.querySelectorAll('.fl-opt')) {
      const on = b.dataset.id === id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  };
  const setPace = (id) => { state.pace = id; mark(ui.paces, id); };
  const HINT = 'Drag to look around, scroll to zoom';
  const setCamera = (id) => {
    if (ship.flight) ship.flight.cameraMode = id;
    zoomLeft = 0;
    mark(ui.cameras, id);
    ui.hint.textContent = HINT;
  };
  /** Dragging or scrolling takes the camera; the buttons give it back. */
  const takeCamera = (F) => {
    if (F.cameraMode === 'free') return;
    F.freeFrom();
    mark(ui.cameras, 'free');
    ui.hint.textContent = 'You have the camera. Pick one to hand it back.';
  };
  group(ui.paces, PACES, setPace);
  group(ui.cameras, CAMERAS, setCamera);
  setPace('cinematic');

  const setPlaying = (on) => {
    state.playing = on;
    ui.play.dataset.state = on ? 'pause' : atEnd() ? 'replay' : 'play';
    const label = on ? 'Pause' : atEnd() ? 'Play again' : 'Play';
    ui.playLabel.textContent = label;
    ui.play.title = label;
  };
  const atEnd = () => {
    const F = ship.flight;
    return !!F?.flight && F.chapter === F.chapters.length - 1 && F.s >= F.current.length - 0.01;
  };
  const togglePlay = () => {
    const F = flight();
    if (!F) return;
    if (!state.playing && atEnd()) F.seek(0, 0, { discontinuous: true });
    setPlaying(!state.playing);
  };
  ui.play.addEventListener('click', togglePlay);

  ui.mission.addEventListener('change', () => {
    ship.loadMission(ui.mission.selectedIndex);
    begin();
    onMission();
  });

  const toggleSound = () => {
    const on = sound.toggle();
    ui.sound.setAttribute('aria-pressed', String(on));
  };
  ui.sound.addEventListener('click', toggleSound);

  const setFullLocal = (on) => {
    document.body.classList.toggle('is-fullview', on);
    ui.full.setAttribute('aria-pressed', String(on));
    ship.panelShift = on ? 0 : 0.15;
    ship.resize();
    measureBox();
  };
  const triggerFull = (on) => (onFullToggle ? onFullToggle(on) : setFullLocal(on));
  ui.full.addEventListener('click', () => triggerFull(!document.body.classList.contains('is-fullview')));
  if (!onFullToggle) {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('is-fullview')) setFullLocal(false);
    });
    // The narrow layout has no full view, nor the button to leave it by: turning a
    // tablet on its side and back would strand the panel out of sight.
    window.matchMedia('(max-width: 900px)').addEventListener('change', (e) => { if (e.matches) setFullLocal(false); });
  }

  /* ------------------------------ Chapters ------------------------------ */

  /** Go there, playing or not as before. The button's label depends on where that is. */
  const seek = (i, s) => {
    flight().seek(i, s, { discontinuous: true });
    setPlaying(state.playing);
    refresh(true);
  };
  const jump = (i) => {
    if (!still) state.playing = true;
    seek(i, 0);
  };

  function buildChapters() {
    const F = ship.flight;
    ui.chapters.replaceChildren(...F.chapters.map((ch, i) => {
      const b = el('button', 'fl-chapter');
      b.type = 'button';
      b.title = ch.text;
      const bar = el('span', 'fl-bar');
      bar.append(el('i'));
      b.append(bar, el('span', 'fl-chapter-name', ch.label));
      b.addEventListener('click', () => { if (!state.dragged) jump(i); });
      return b;
    }));
    ui.track.setAttribute('aria-valuemax', String(Math.round(total())));
    fitStrip();
  }
  // Too narrow for its chapters, the strip scrolls, and dragging a finger along
  // it has to mean that and not winding the flight.
  const fitStrip = () => ui.track.classList.toggle('is-scrolling', ui.chapters.scrollWidth > ui.chapters.clientWidth + 1);
  window.addEventListener('resize', fitStrip);
  const total = () => ship.flight.chapters.reduce((a, c) => a + c.length, 0);
  const before = (i) => ship.flight.chapters.slice(0, i).reduce((a, c) => a + c.length, 0);

  // Press on the bars and drag to wind the flight either way.
  const scrubTo = (x) => {
    const bars = [...ui.chapters.children].map((n) => n.getBoundingClientRect());
    let i = bars.findIndex((r) => x < r.right + 4);
    if (i < 0) i = bars.length - 1;
    const r = bars[i];
    const F = flight();
    F.seek(i, Math.min(1, Math.max(0, (x - r.left) / r.width)) * F.chapters[i].length, { discontinuous: true });
    refresh(true);
  };
  ui.track.addEventListener('pointerdown', (e) => {
    const F = flight();
    if (!F || e.button) return;
    state.dragged = false;
    const from = { x: e.clientX, y: e.clientY, chapter: F.chapter, s: F.s, playing: state.playing };
    const onBar = e.target.closest('.fl-bar');
    const scrolls = e.pointerType !== 'mouse' && ui.track.classList.contains('is-scrolling');
    const move = (m) => {
      if (m.pointerId !== e.pointerId) return;
      if (!state.dragged && Math.hypot(m.clientX - from.x, scrolls ? m.clientY - from.y : 0) < 5) return;
      state.dragged = true;
      if (scrolls) return;
      if (!state.scrub) { state.scrub = true; ui.track.classList.add('is-scrubbing'); }
      scrubTo(m.clientX);
    };
    const end = (u) => {
      if (u.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      ui.track.classList.remove('is-scrubbing');
      const scrubbed = state.scrub;
      state.scrub = false;
      if (u.type === 'pointercancel') {
        // The browser has taken the gesture for itself, so it was never ours.
        // No click follows, either, so nothing is left to ignore.
        state.dragged = false;
        if (scrubbed) { state.playing = from.playing; seek(from.chapter, from.s); }
        return;
      }
      // The click that follows a drag must not also jump to a chapter's start.
      if (onBar && !state.dragged) { scrubTo(from.x); state.dragged = true; }
      setPlaying(from.playing && !atEnd());
      setTimeout(() => { state.dragged = false; }, 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
  ui.track.addEventListener('keydown', (e) => {
    if (e.target !== ui.track) return;
    const by = { ArrowRight: 2, ArrowLeft: -2, PageDown: 10, PageUp: -10 }[e.key];
    const F = flight();
    if (!F || (!by && e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    if (e.key === 'Home') seek(0, 0);
    else if (e.key === 'End') seek(F.chapters.length - 1, 1e9);
    else {
      let s = before(F.chapter) + F.s + by, i = 0;
      s = Math.max(0, Math.min(total(), s));
      while (i < F.chapters.length - 1 && s > F.chapters[i].length) { s -= F.chapters[i].length; i++; }
      seek(i, s);
    }
  });

  /** The same second of the flight, from the other stage. */
  const follow = () => {
    const F = flight();
    const o = F?.other();
    if (!o) return;
    const t = F.t;
    const ids = o.id === 'booster' ? ['landing'] : ['separation', 'orbit'];
    const i = F.chapters.findIndex((c) => ids.includes(c.id) && t >= c.t0 - 0.5 && t <= c.t1);
    if (i < 0) return;
    seek(i, F.chapters[i].show(t));
  };
  ui.follow.addEventListener('click', follow);
  ui.other.addEventListener('click', follow);

  /** Shift mission time by `dtSec` seconds in mission-time order (never reversing across presentation cuts). */
  const nudgeMissionTime = (dtSec) => {
    const F = flight();
    if (!F?.flight) return;
    const ch = F.current;
    const chs = F.chapters;
    const targetT = F.t + dtSec;
    if (targetT >= ch.t0 - 1e-3 && targetT <= ch.t1 + 1e-3) {
      seek(F.chapter, ch.show(Math.max(ch.t0, Math.min(ch.t1, targetT))));
      return;
    }
    // Resolve targetT against chapters that actually cover it, preferring same craft.
    let idx = chs.findIndex((c, i) => i !== F.chapter && c.craft === ch.craft && targetT >= c.t0 - 1e-3 && targetT <= c.t1 + 1e-3);
    if (idx < 0) idx = chs.findIndex((c, i) => i !== F.chapter && targetT >= c.t0 - 1e-3 && targetT <= c.t1 + 1e-3);
    if (idx >= 0) {
      const next = chs[idx];
      seek(idx, next.show(Math.max(next.t0, Math.min(next.t1, targetT))));
      return;
    }
    // Bridge tiny sequential gaps (e.g. the 1 s gap between launch and separation) only if strictly in the requested direction.
    if (dtSec > 0) {
      let best = -1, bestT0 = Infinity;
      chs.forEach((c, i) => {
        if (i !== F.chapter && c.t0 > F.t && c.t0 <= targetT && c.t0 < bestT0) { bestT0 = c.t0; best = i; }
      });
      if (best >= 0) {
        const next = chs[best];
        seek(best, next.show(Math.min(next.t1, targetT)));
        return;
      }
    } else if (dtSec < 0) {
      let best = -1, bestT1 = -Infinity;
      chs.forEach((c, i) => {
        if (i !== F.chapter && c.t1 < F.t && c.t1 >= targetT && c.t1 > bestT1) { bestT1 = c.t1; best = i; }
      });
      if (best >= 0) {
        const prev = chs[best];
        seek(best, prev.show(Math.max(prev.t0, targetT)));
        return;
      }
    }
    // Otherwise stop at the current chapter's boundary rather than jumping in the opposite direction.
    seek(F.chapter, dtSec < 0 ? 0 : ch.length);
  };

  /** Jump straight to a published mission-timeline moment (in seconds from T0). */
  const jumpToTime = (t, label = '') => {
    const F = flight();
    if (!F?.flight || !Number.isFinite(t)) return false;
    const idx = findChapterForEvent(F.chapters, F.key, t, label);
    if (idx < 0) return false;
    const ch = F.chapters[idx];
    seek(idx, ch.show(Math.max(ch.t0, Math.min(ch.t1, t))));
    return true;
  };

  // Launch simulator keyboard shortcuts (never hijack form inputs or modified keys).
  window.addEventListener('keydown', (e) => {
    const F = flight();
    if (!F?.flight || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (target?.closest?.('input, select, textarea, [contenteditable=""], [contenteditable="true"]')) return;

    if (e.code === 'Space' || e.key === ' ') {
      if (target?.closest?.('button, a')) return;
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (target === ui.track || target?.closest?.('#tabs')) return;
      e.preventDefault();
      nudgeMissionTime(e.key === 'ArrowRight' ? 5 : -5);
    } else if (e.key >= '1' && e.key <= '4') {
      const cam = CAMERA_KEYS[Number(e.key) - 1];
      if (cam) { e.preventDefault(); setCamera(cam); }
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      toggleSound();
    } else if (e.key === 'f' || e.key === 'F') {
      if (F.other()) { e.preventDefault(); follow(); }
    } else if (e.key === '[') {
      if (F.chapter > 0) { e.preventDefault(); jump(F.chapter - 1); }
    } else if (e.key === ']') {
      if (F.chapter < F.chapters.length - 1) { e.preventDefault(); jump(F.chapter + 1); }
    }
  });

  /* ------------------------ Looking round by hand ------------------------ */

  let zoomLeft = 0; // log of the zoom still to be eased through
  const touches = new Map();
  let pinch = 0;
  const clearPointers = () => { touches.clear(); pinch = 0; zoomLeft = 0; };
  window.addEventListener('blur', clearPointers);
  canvas.addEventListener('pointerdown', (e) => {
    if (!flight()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false });
    pinch = 0;
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const F = flight();
    const p = touches.get(e.pointerId);
    if (!F || !p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 5) return;
    p.moved = true;
    p.x = e.clientX; p.y = e.clientY;
    takeCamera(F);
    if (touches.size === 1) F.orbitBy(dx * 0.0052, dy * 0.0046);
    else {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch > 1 && d > 1) F.zoomBy(pinch / d);
      pinch = d;
    }
  });
  const lift = (e) => { touches.delete(e.pointerId); pinch = 0; };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('wheel', (e) => {
    const F = flight();
    if (!F) return;
    e.preventDefault();
    takeCamera(F);
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1) * (e.ctrlKey ? 8 : 1);
    zoomLeft = Math.max(-2.5, Math.min(2.5, zoomLeft + dy * 0.0011));
  }, { passive: false });

  /* ------------------------------ Each frame ------------------------------ */

  function advance(dt) {
    const F = flight();
    const ch = F.current;
    let s;
    if (state.pace === 'real') s = Math.max(F.s, ch.show(F.t + dt));
    else s = F.s + dt * (state.pace === 'slow' ? 0.25 : 1);
    if (s < ch.length - 1e-4) { F.seek(F.chapter, s); return; }
    if (F.chapter < F.chapters.length - 1) F.seek(F.chapter + 1, 0);
    else { F.seek(F.chapter, ch.length); setPlaying(false); }
  }

  let last = 0;
  function refresh(force = false) {
    const F = flight();
    if (!F?.flight) return;
    const now = performance.now();
    // The bar moves every frame; figures ten times a second, or they can't be read.
    const kids = ui.chapters.children;
    for (let i = 0; i < kids.length; i++) {
      const part = i < F.chapter ? 1 : i > F.chapter ? 0 : F.s / F.current.length;
      const v = part.toFixed(4);
      if (kids[i]._v !== v) { kids[i]._v = v; kids[i].firstChild.firstChild.style.transform = `scaleX(${v})`; }
      const on = i === F.chapter;
      if (kids[i]._on !== on) {
        kids[i]._on = on;
        kids[i].classList.toggle('is-active', on);
        if (on) kids[i].setAttribute('aria-current', 'step'); else kids[i].removeAttribute('aria-current');
        if (on && ui.chapters.scrollWidth > ui.chapters.clientWidth) {
          ui.chapters.scrollTo({ left: kids[i].offsetLeft - 24, behavior: still ? 'auto' : 'smooth' });
        }
      }
    }
    placeOther(F);
    if (!force && now - last < 100) return;
    last = now;

    const r = F.readout();
    put(ui.clock, 'clock', clockText(r.t));
    const rate = F.current.time(F.s).rate;
    const pace = state.pace === 'real' ? 1 : rate * (state.pace === 'slow' ? 0.25 : 1);
    put(ui.rate, 'rate', !state.playing ? 'Paused' : pace > 1.6 ? `${nf(pace)}× speed` : pace < 0.9 ? `${nf(pace, 2)}× speed` : 'Real speed');
    const [h, unit] = r.known ? heightText(r.h) : ['—', ''];
    put(ui.height, 'height', h);
    put(ui.heightUnit, 'unit', unit);
    put(ui.speed, 'speed', r.known ? nf(r.v * 3.6) : '—');
    const falcon = F.key !== 'starship';
    put(ui.who, 'who', {
      stack: 'Whole rocket', upper: falcon ? 'Second stage' : 'Ship', ship: 'Ship',
      booster: F.key === 'falconheavy' ? 'Side booster' : falcon ? 'First stage' : 'Super Heavy',
    }[r.craft]);

    // The latest thing to have happened to the craft in view.
    const crafts = r.craft === 'stack' ? ['stack'] : r.craft === 'upper' ? ['stack', 'upper'] : [r.craft];
    const event = F.callouts.filter((c) => c.t <= r.t && c.t >= F.current.t0 - 1 && crafts.includes(c.craft)).pop();
    const call = event?.label ?? (r.t < 0 ? 'Counting down' : F.current.label);
    if (shown.call !== call) {
      put(ui.call, 'call', call);
      if (!still) ui.call.animate?.([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
    }
    put(ui.text, 'text', F.current.text);
    ui.track.setAttribute('aria-valuenow', String(Math.round(before(F.chapter) + F.s)));
    ui.track.setAttribute('aria-valuetext', `${F.current.label}, ${clockText(r.t)}`);

    const o = F.other();
    ui.follow.hidden = !o;
    if (o) put(ui.follow, 'follow', `Follow the ${o.id === 'booster' ? (F.flight.heavy ? 'side booster' : 'booster') : falcon ? 'second stage' : 'ship'} instead`);
    onTime(r.t, F);
  }

  // Cached canvas box so placeOther never triggers a synchronous layout each frame.
  let boxW = 0, boxH = 0, panelRight = 0;
  const measureBox = () => {
    const r = canvas.getBoundingClientRect();
    boxW = r.width;
    boxH = r.height;
    const panel = document.querySelector('.panel.is-active .panel-inner');
    panelRight = panel && window.innerWidth > 900 && !document.body.classList.contains('is-fullview')
      ? panel.getBoundingClientRect().right : 0;
  };
  window.addEventListener('resize', measureBox);
  if (typeof ResizeObserver === 'function') new ResizeObserver(measureBox).observe(canvas);

  /** A ring round the other stage while it is too far away to make out. */
  const at = { x: 0, y: 0 };
  function placeOther(F) {
    const o = F.other();
    const p = o && o.at.length() > 400 && F.project(o.at, at);
    if (!p || !boxW || !boxH) { ui.other.hidden = true; return; }
    const x = p.x * boxW;
    if (panelRight && x < panelRight + 12) { ui.other.hidden = true; return; }
    ui.other.hidden = false;
    ui.other.style.transform = `translate(${x.toFixed(1)}px, ${(p.y * boxH).toFixed(1)}px)`;
    put(ui.other.lastElementChild, 'otherName', o.id === 'booster' ? (F.flight.heavy ? 'Side booster' : 'Booster') : F.key === 'starship' ? 'Ship' : 'Second stage');
  }

  /** A mission has just been loaded: from the top. */
  function begin() {
    const F = ship.flight;
    const list = ship.missions;
    ui.mission.replaceChildren(...list.map((m) => {
      const d = new Date(m.net);
      const day = Number.isNaN(+d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
      return el('option', null, `${m.upcoming ? 'Next: ' : ''}${m.name}${day ? ` · ${day}` : ''}`);
    }));
    ui.mission.selectedIndex = ship.mission;
    ui.mission.disabled = list.length < 2;
    root.classList.toggle('is-single', list.length < 2);
    buildChapters();
    F.seek(0, 0, { discontinuous: true });
    setCamera('cinematic');
    clearPointers();
    measureBox();
    setPlaying(!still);
    for (const k of Object.keys(shown)) delete shown[k];
    refresh(true);
  }

  return {
    /** Show the controls for whatever RocketScene has loaded. */
    open() {
      const ready = !!ship.flight?.flight && ship.missions.length > 0;
      state.on = ready;
      root.hidden = !ready;
      if (ready) begin();
    },
    close() {
      state.on = false;
      root.hidden = true;
      clearPointers();
      sound.set(0);
      if (!onFullToggle && document.body.classList.contains('is-fullview')) setFullLocal(false);
    },
    /** Once a frame, before the scene draws. */
    frame(dt) {
      const F = flight();
      if (!F?.flight) return;
      if (Math.abs(zoomLeft) > 1e-4) {
        const k = zoomLeft * (1 - Math.exp(-dt * 11));
        zoomLeft -= k;
        const beforeDist = F.free.dist;
        F.zoomBy(Math.exp(k));
        if (Math.abs(F.free.dist - beforeDist) < 1e-6) zoomLeft = 0;
      }
      if (state.playing && !state.scrub) advance(dt);
      refresh();
      const altKm = (F._o?.h ?? 0) / 1000;
      sound.set(state.playing ? F.loudness() : 0, F.key === 'starship', altKm);
    },
    jumpToTime,
    measureBox,
    get playing() { return state.playing; },
    setPlaying,
  };
}
