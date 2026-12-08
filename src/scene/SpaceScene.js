import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createSky, createEarth, createGlowSprite, createSpikeSprite, createLabel, renderOverlay,
  MODEL_LAYER, setLayer, makeThickLine, updateThickLine, gradientColors, createComposer,
  createSpaceEnvironment, frameObjects, createFlow, earthRotationAngle, OBLIQUITY_J2000,
  attachPicking,
} from './common.js';
import { createJWST, createRoman, createEuclid, orientToSun, bodyAxes } from './models.js';
import {
  createHubble, createChandra, createTESS, createFermi, orientBoresight,
} from './orbitModels.js';

/**
 * Every telescope on the page in one continuous view: Hubble and Fermi in low
 * orbit, Chandra and TESS on long ellipses out toward the Moon, and Webb, Roman
 * and Euclid around Sun–Earth L2, four times farther than the Moon. Zoom from a
 * close-up of Hubble out to the whole neighbourhood without a cut.
 *
 * Coordinates: Ecliptic of J2000.0, Earth at the origin (invariant 3) — the
 * frame every body here already shares, so nothing is converted. Scene units
 * are 1 unit = 1,000 km: low orbit is ~7 units out, L2 ~1,500.
 *
 * SCALE, AND WHAT IS EXAGGERATED (invariant 6; the location cards say so):
 * - Earth is drawn at TRUE size. Only when the camera is so far out that it
 *   would shrink below EARTH_MIN_PX on screen is it held at that size. That is
 *   the zoom at which low orbits are inside those pixels anyway, so nothing
 *   resolvable is hidden by it. (The old L2-only view drew Earth ~8.6x oversize
 *   at every zoom, which swallowed Hubble's and Fermi's orbits whole: they sit
 *   at 1.08 Earth radii. That conflict is why the two views were separate.)
 * - All seven telescopes are simplified models at one shared scale,
 *   CRAFT_SCALE (~6,000x life size), so they are true to each other.
 *   From farther out a marker of fixed on-screen size carries each one.
 *
 * Every craft moves along its fetched ephemeris by the scene's clock — the wall
 * clock, or the time-lapse clock (simNow). Catmull-Rom between samples; outside
 * the fetched window a craft is hidden, never extrapolated.
 */

const KM_PER_UNIT = 1000;
const SCALE = 1 / KM_PER_UNIT;
const EARTH_RADIUS_KM = 6371;
const EARTH_R = EARTH_RADIUS_KM * SCALE;
const MOON_MEAN_DISTANCE_KM = 384_400;
/** Earth is never drawn smaller than this radius on screen, in CSS pixels. */
export const EARTH_MIN_PX = 10;

/**
 * `cold`: L2 telescopes, whose optics face away from the Sun; the close-up looks
 * at them from the cold side, as the old L2 view did. `sunlit`: Earth orbiters,
 * whose shaded side reads as a black cut-out.
 */
export const BODIES = {
  jwst: { color: 0xffb347, dim: 0x5a3a12, build: createJWST, label: 'JWST', region: 'l2', spikes: true },
  roman: { color: 0x4fd1c5, dim: 0x12403c, build: createRoman, label: 'Roman', region: 'l2' },
  euclid: { color: 0x6ea8ff, dim: 0x162a4a, build: createEuclid, label: 'Euclid', region: 'l2' },
  hubble: { color: 0xf9a8d4, dim: 0x4a1d36, build: createHubble, label: 'Hubble', region: 'earth', spikes: true },
  chandra: { color: 0xa3e635, dim: 0x24380b, build: createChandra, label: 'Chandra', region: 'earth' },
  tess: { color: 0xfde047, dim: 0x3f3810, build: createTESS, label: 'TESS', region: 'earth' },
  // Fermi's survey mode keeps the LAT pointed away from Earth.
  fermi: { color: 0xc084fc, dim: 0x2e1a4a, build: createFermi, label: 'Fermi', region: 'earth', zenith: true },
};

const L2_COLOR = 0xa78bfa;
const AXIS_COLOR = 0x33405e;

const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

const v = (p) => new THREE.Vector3(p.x * SCALE, p.y * SCALE, p.z * SCALE);

/**
 * A sampled path that can be read at any moment inside its window: the arc,
 * continued by the packed look-ahead (fetch-telescopes.mjs) that the
 * time-lapse plays through.
 */
class Track {
  constructor(arc, lookahead = null) {
    this.t = arc.map((p) => Date.parse(p.t));
    this.p = arc.map(v);
    if (lookahead?.xyz?.length) {
      const t0 = Date.parse(lookahead.start);
      const step = lookahead.stepMinutes * 60000;
      const xyz = lookahead.xyz;
      for (let i = 0; i < xyz.length / 3; i++) {
        const t = t0 + i * step;
        if (t <= this.t.at(-1)) continue;
        this.t.push(t);
        this.p.push(new THREE.Vector3(xyz[i * 3] * SCALE, xyz[i * 3 + 1] * SCALE, xyz[i * 3 + 2] * SCALE));
      }
    }
    this.start = this.t[0];
    this.end = this.t.at(-1);
  }

  /** Catmull-Rom position at `ms`, written into `out`; false outside the window. */
  at(ms, out) {
    const { t, p } = this;
    if (!(ms >= this.start && ms <= this.end) || t.length < 2) return false;
    let lo = 0, hi = t.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= ms) lo = mid; else hi = mid;
    }
    const p0 = p[Math.max(0, lo - 1)], p1 = p[lo], p2 = p[hi], p3 = p[Math.min(p.length - 1, hi + 1)];
    const u = (ms - t[lo]) / (t[hi] - t[lo]);
    const u2 = u * u, u3 = u2 * u;
    const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
    out.set(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y), f(p0.z, p1.z, p2.z, p3.z));
    return true;
  }

  /** `n + 1` points from `from` to `to` ms, clipped to the window. */
  span(from, to, n) {
    const a = Math.max(from, this.start);
    const b = Math.min(to, this.end);
    const out = [];
    if (b <= a) return out;
    for (let k = 0; k <= n; k++) {
      const q = new THREE.Vector3();
      if (this.at(a + (b - a) * (k / n), q)) out.push(q);
    }
    return out;
  }
}

export class SpaceScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.focus = 'jwst';
    this._t = 0;
    /** Called with a telescope key when one is clicked in the view. */
    this.onPick = null;
    this._hovered = null;

    // Simulation clock. At rate 1 it IS the wall clock; above 1 it runs from
    // the moment the time-lapse started, and loops back to now when it reaches
    // the end of the shortest look-ahead (see setTimeScale).
    this.rate = 1;
    this._anchorReal = 0;
    this._anchorSim = 0;
    this._lapseEnd = 0;

    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, alpha: false, powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    // Near and far are re-fitted every frame (see render): the range runs from
    // a close-up of a model a few hundredths of a unit across to the whole
    // Earth–L2 system thousands of units out, which no fixed pair can cover.
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.001, 20000);
    // Ecliptic north is +Z in this frame. OrbitControls orbits around
    // camera.up, and with the default +Y the idle drift wobbled on a tilted
    // axis instead of turning about the ecliptic pole. Must be set before the
    // controls.
    this.camera.up.set(0, 0, 1);
    // Starts far out so the first framing is a slow fly-in rather than a cut.
    // setData moves it onto the first viewing direction; reduced motion skips
    // the flight.
    this.camera.position.set(1, -1.3, 0.7).setLength(9000);
    this._intro = !REDUCED_MOTION;

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.rotateSpeed = 0.5;
    // Five orders of magnitude between a model filling the view and the whole
    // Earth–L2 system. At the old speed that was over a hundred wheel ticks;
    // the "All orbits" button covers the rest of the way in one click.
    this.controls.zoomSpeed = 3.6;
    this.controls.minDistance = 0.03;
    this.controls.maxDistance = 12000;
    this.controls.autoRotate = !REDUCED_MOTION;
    this.controls.autoRotateSpeed = 0.18;
    this._idleTimer = null;
    const nudge = () => {
      // A flight in progress keeps gliding the pivot onto the selected craft,
      // but stops dictating distance — otherwise it overwrote every wheel tick
      // until it landed, and zooming during the intro did nothing.
      if (this._fly) { this._fly.userDistance = true; this._fly.toDir = null; }
      this.controls.autoRotate = false;
      clearTimeout(this._idleTimer);
      this._idleTimer = setTimeout(() => { this.controls.autoRotate = !REDUCED_MOTION; }, 6000);
    };
    canvas.addEventListener('pointerdown', nudge);
    canvas.addEventListener('wheel', nudge, { passive: true });

    // Click a telescope to select it. A craft behind Earth can't be clicked.
    attachPicking(canvas, this.camera, () => Object.values(this.markers)
      .filter((m) => m.shown)
      .map((m) => ({ key: m.key, pos: m.pos, radius: m.clearance, hidden: m.occluded })),
    (key) => this.onPick?.(key),
    { onHover: (key) => { this._hovered = key; } });

    this.scene.environment = createSpaceEnvironment(this.renderer);
    this.scene.environmentIntensity = 0.55;

    const ambient = new THREE.AmbientLight(0xffffff, 0.16);
    ambient.layers.enable(MODEL_LAYER);
    this.scene.add(ambient);
    this.sunLight = new THREE.DirectionalLight(0xfff4e0, 2.4);
    this.sunLight.layers.enable(MODEL_LAYER);
    this.scene.add(this.sunLight, this.sunLight.target);
    // A faint light that follows the camera, models only. Webb's mirror and
    // Roman's barrel face away from the Sun by design, and lit by starlight
    // alone they read as black cut-outs when you orbit round to them.
    this.viewLight = new THREE.DirectionalLight(0xdfe6ff, 0.95);
    this.viewLight.layers.set(MODEL_LAYER);
    this.scene.add(this.viewLight, this.viewLight.target);

    // Stars and Milky Way, oriented to the real galactic plane in this frame.
    // Centred on the camera and scaled past the farthest content every frame
    // (see _fitDepth): from the far end of the zoom range a sky fixed at the
    // origin would be in front of Earth, and closer in it showed parallax.
    this.stars = createSky({ radius: 3000 });
    this.scene.add(this.stars);

    // Real imagery, turned to Earth's actual orientation: tilted by the
    // obliquity into the ecliptic frame and rotated by the Earth Rotation
    // Angle at the scene's clock.
    this.earth = createEarth(EARTH_R, {
      atmosphere: 1.025, maxAniso: this.renderer.capabilities.getMaxAnisotropy(),
    });
    this.earth.rotation.order = 'XYZ';
    this._orientEarth();
    this.scene.add(this.earth);
    this.earthScale = 1;

    // Models are drawn after bloom with the depth buffer cleared
    // (renderOverlay). Hubble and Fermi go behind Earth every orbit, so a
    // depth-only Earth on the model layer goes down first and hides them when
    // they should be. Without it craft float over the planet.
    this.occluder = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_R * 1.002, 64, 48),
      new THREE.MeshBasicMaterial({ colorWrite: false }),
    );
    this.occluder.renderOrder = -1;
    this.occluder.layers.set(MODEL_LAYER);
    this.scene.add(this.occluder);

    // The Sun: a white core, a warm corona and a long anamorphic streak. Kept
    // beyond all content along the real Sun direction (see _fitDepth), so it
    // behaves as a light at infinity from every framing. A fixed distance from
    // the camera put it in front of Earth once the camera backed off past it.
    this.sun = new THREE.Group();
    this.sun.add(createGlowSprite(0xffffff, 7));
    this.sun.add(createGlowSprite(0xfff0c0, 34));
    this.sun.add(createGlowSprite(0xff9a3c, 90));
    const streak = createGlowSprite(0xffd9a0, 1);
    streak.scale.set(260, 3.2, 1);
    streak.material.opacity = 0.55;
    this.sun.add(streak);
    this.scene.add(this.sun);
    this._sunDir = new THREE.Vector3(1, 0, 0);
    this._sunVec = new THREE.Vector3(1, 0, 0);

    this.dynamic = new THREE.Group(); // everything rebuilt on data refresh
    this.scene.add(this.dynamic);

    // Only genuinely hot things glow: at the old L2 view's 0.28 the sunlit
    // globe bloomed into a white blob once it was a few pixels across, and
    // where several additive trails cross near Earth they summed past it too.
    this.composer = createComposer(this.renderer, this.scene, this.camera, {
      strength: 0.5, radius: 0.55, threshold: 0.58,
    });

    this._lineMaterials = [];
    this._labels = [];
    this.markers = {};
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  /* ---------------------------- data ---------------------------- */

  /** Rebuild all data-driven geometry. Safe to call repeatedly. */
  setData(data) {
    this.data = data;
    this.dynamic.clear();
    this._lineMaterials.length = 0;
    this._labels.length = 0;
    this.markers = {};
    this._flows = [];

    const sunNow = data.sun ?? { x: 1, y: 0, z: 0, distance: 1 };
    this._sunFallback = v(sunNow);
    // The snapshot's own Sun ephemeris (5-day steps): a 16-day time-lapse
    // moves the terminator, the Sun line and L2 the ~16° they really do.
    this._sunTrack = data.sunArc?.length > 3 ? new Track(data.sunArc) : null;
    // L2 rides the anti-Sun line at the fetcher's ratio of the Sun's distance
    // (invariant 4) — taken from the snapshot, not restated here.
    this._l2Ratio = data.l2?.distance && sunNow.distance ? data.l2.distance / sunNow.distance : null;
    this._sunVec.copy(this._sunFallback);
    this._sunDir.copy(this._sunVec).normalize();
    this.sunLight.position.copy(this._sunDir).multiplyScalar(1000);
    this.earth.userData.setSunDir(this._sunDir);
    // Reflections should carry the Sun where it really is.
    this.scene.environment?.dispose();
    this.scene.environment = createSpaceEnvironment(this.renderer, { keyDir: this._sunDir, keyStrength: 1.6 });

    // First data: choose the viewing direction from the geometry. From the
    // sunward side, 40° off the Sun–Earth line and 24° above the ecliptic,
    // Earth shows its lit face, L2 sits beyond it, and the halos open into
    // loops instead of collapsing edge-on. Later refreshes keep the user's angle.
    if (!this._placed) {
      this._placed = true;
      const dist = this.camera.position.distanceTo(this.controls.target);
      this.camera.position.copy(this.controls.target).add(this._overviewDir().multiplyScalar(dist));
      this.camera.lookAt(this.controls.target);
    }

    // --- Distance rings on the ecliptic -------------------------------------
    // Scale cues: TESS's apogee nearly reaches the Moon, and L2 is four times
    // farther than the Moon. Rings, not a Moon — the snapshot carries no lunar
    // ephemeris, and a Moon at an invented position would be fabricated.
    const ring = (km, text) => {
      const r = km * SCALE;
      const pts = [];
      for (let k = 0; k <= 200; k++) {
        const a = (k / 200) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
      }
      const line = makeThickLine(pts, { color: 0x6b7cae, width: 1, opacity: 0.32, dashed: true });
      line.material.dashSize = r * 0.035;
      line.material.gapSize = r * 0.025;
      this.dynamic.add(line);
      this._lineMaterials.push(line.userData.material);
      // Label on the ring a quarter-turn from the Sun line, clear of L2 and the
      // telescopes, which all sit near the anti-Sun direction.
      const tag = createLabel(text, { color: '#8b9bc9', size: 30 });
      tag.userData.anchor = this._sunDir.clone().setZ(0).normalize().multiplyScalar(r)
        .applyAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
      tag.userData.tier = 'ring';
      this.dynamic.add(tag);
      this._labels.push(tag);
    };
    ring(MOON_MEAN_DISTANCE_KM, "Moon's distance · 384,400 km");
    ring(1_000_000, '1 million km');

    // From far out Earth is a ten-pixel dot among a cluster of tags; name it.
    const earthTag = createLabel('Earth', { color: '#9fc3ff', size: 34 });
    earthTag.userData.anchor = new THREE.Vector3();
    earthTag.userData.tier = 'earth';
    earthTag.userData.below = true;
    this.dynamic.add(earthTag);
    this._labels.push(earthTag);

    // --- Sun–Earth–L2 axis and the L2 marker ----------------------------------
    if (this._l2Ratio) {
      this.axis = makeThickLine([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)], {
        color: AXIS_COLOR, width: 1.4, opacity: 0.75, dashed: true,
      });
      this.dynamic.add(this.axis);
      this._lineMaterials.push(this.axis.userData.material);

      const l2 = new THREE.Group();
      // Symbolic, sized to the screen each frame: L2 is a point in space, and
      // the ring only marks where it is.
      const ringMesh = new THREE.Mesh(
        new THREE.RingGeometry(0.88, 1, 64),
        new THREE.MeshBasicMaterial({
          color: L2_COLOR, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false,
        }),
      );
      // A second, slower ripple ring so L2 reads as a place, not a dot.
      const ripple = new THREE.Mesh(
        new THREE.RingGeometry(0.94, 0.98, 64),
        new THREE.MeshBasicMaterial({
          color: L2_COLOR, side: THREE.DoubleSide, transparent: true, opacity: 0.5,
          blending: THREE.AdditiveBlending, depthWrite: false,
        }),
      );
      const glow = createGlowSprite(L2_COLOR, 3.6);
      l2.add(ringMesh, ripple, glow);
      this.dynamic.add(l2);
      const tag = createLabel('L2', { color: '#c4b5fd', size: 38 });
      tag.userData.anchor = new THREE.Vector3();
      tag.userData.tier = 'l2';
      // Below the marker: JWST passes close by on screen with its tag above.
      tag.userData.below = true;
      this.dynamic.add(tag);
      this._labels.push(tag);
      this.l2 = { group: l2, ring: ringMesh, ripple, glow, tag, pos: new THREE.Vector3(), clearance: 0 };
    } else {
      this.l2 = null;
      this.axis = null;
    }

    // --- Telescopes ------------------------------------------------------------
    for (const [key, spec] of Object.entries(BODIES)) {
      const body = data.bodies?.[key];
      if (body?.arc?.length > 3) this._addBody(key, body, spec);
    }

    this.update(true);
    this.applyFocus(this.focus);
    this.resize(); // refresh LineMaterial resolutions for the new lines
  }

  _addBody(key, body, spec) {
    const group = new THREE.Group();
    const track = new Track(body.arc, body.lookahead);
    const l2 = spec.region === 'l2';
    // Earth orbiters draw about one revolution around the craft; the period
    // is measured from the ephemeris by the fetcher. L2 craft draw their
    // whole fetched arc, months of halo.
    const periodMs = (body.orbit?.periodMinutes ?? (track.end - track.start) / 60000 / 2) * 60000;
    // Sampled by time, so an eccentric orbit gets its fewest points at perigee,
    // where it curves hardest: TESS's trail was visibly polygonal there, and
    // the corners swam as the samples slid along with the clock.
    const o = body.orbit;
    const ecc = o?.apogeeKm && o?.perigeeKm ? (o.apogeeKm - o.perigeeKm) / (o.apogeeKm + o.perigeeKm) : 0;
    const samples = l2 ? 320 : Math.round(220 * (1 + 5 * ecc));
    // Farthest the orbit reaches, for fading its trail once the whole loop is
    // a few pixels around Earth (render).
    const reach = (o?.apogeeKm ?? 0) * SCALE || Math.max(...track.p.map((q) => q.length()));

    // Path behind the craft: solid, brightest at the craft. Path ahead: faint
    // and dashed. The eye goes to where the craft is now.
    const seed = [new THREE.Vector3(), new THREE.Vector3(1e-6, 0, 0)];
    const trail = makeThickLine(seed, { colors: [0, 0, 0, 1, 1, 1], width: l2 ? 3.2 : 3, additive: true });
    // A wide, faint underlay gives the trail a glow of its own that holds up
    // even where bloom is subtle.
    const glow = makeThickLine(seed, { colors: [0, 0, 0, 1, 1, 1], width: l2 ? 11 : 10, opacity: 0.16, additive: true });
    const ahead = makeThickLine(seed, { color: spec.color, width: l2 ? 1.8 : 1.6, opacity: 0.45, dashed: true });
    for (const l of [trail, glow, ahead]) {
      group.add(l);
      this._lineMaterials.push(l.userData.material);
    }

    let flow = null;
    let drop = null;
    if (l2) {
      // Sparks along the flown path, so a months-long arc reads as motion. The
      // spark speed is a visual tempo; nothing presents it as a velocity.
      flow = createFlow(seed, spec.color, { count: 30, period: 10, size: 7 });
      group.add(flow);
      this._flows.push(flow);
      // A thin dashed tie-line to the ecliptic plane makes the 3D offset
      // legible; without it, depth is ambiguous on a flat screen.
      drop = makeThickLine(seed, { color: spec.color, width: 1, opacity: 0.3, dashed: true });
      group.add(drop);
      this._lineMaterials.push(drop.userData.material);
    }

    // Every builder applies the one shared scale (models.js CRAFT_SCALE).
    const craft = setLayer(spec.build(), MODEL_LAYER);
    group.add(craft);
    const clearance = new THREE.Box3().setFromObject(craft).getBoundingSphere(new THREE.Sphere()).radius;

    // Sized to a fraction of the viewing distance each frame (see render), so
    // it is the same size on screen from low orbit or from beyond L2.
    const marker = spec.spikes ? createSpikeSprite(spec.color, 1) : createGlowSprite(spec.color, 1);
    marker.userData.screenSize = spec.spikes ? 0.06 : 0.035;
    group.add(marker);

    const tag = createLabel(spec.label, { color: `#${new THREE.Color(spec.color).getHexString()}`, size: 40 });
    tag.userData.anchor = new THREE.Vector3();
    tag.userData.key = key;
    tag.userData.clearance = clearance;
    this.dynamic.add(tag);
    this._labels.push(tag);

    this.dynamic.add(group);
    this.markers[key] = {
      key, spec, group, track, periodMs, samples, reach, l2, craft, marker, tag, trail, glow, ahead, flow, drop,
      focusK: 1,
      clearance, pos: new THREE.Vector3(), moved: new THREE.Vector3(),
      // An L2 craft's own snapshot position, for a clock outside its arc (update).
      snapshot: l2 && body.position ? v(body.position) : null,
      snapshotT: Date.parse(body.position?.t ?? ''),
      live: false, shown: false, occluded: false, drawnAt: -Infinity,
    };
    tag.userData.marker = this.markers[key];
  }

  /* ---------------------------- clock ---------------------------- */

  /** The moment being shown, in ms: the wall clock unless a time-lapse is running. */
  simNow() {
    return this.rate === 1 ? Date.now() : this._anchorSim + (Date.now() - this._anchorReal) * this.rate;
  }

  /**
   * How far ahead a time-lapse can run: to the end of the shortest ephemeris
   * among the craft in view now. Every craft has to be on its real ephemeris
   * at the same instant, so the shortest one sets the loop.
   */
  lapseWindow() {
    const now = Date.now();
    const sunLive = this._sunCovers(now);
    const playing = Object.values(this.markers)
      .filter((m) => now >= m.track.start && now <= m.track.end && (!m.l2 || sunLive));
    const ends = playing.map((m) => m.track.end);
    // An L2 craft is only on the clock while L2 is, so the Sun's ephemeris caps it too.
    if (playing.some((m) => m.l2)) ends.push(this._sunTrack.end);
    return ends.length ? { start: now, end: Math.min(...ends) } : null;
  }

  /** Whether the snapshot's Sun ephemeris reaches `ms` — and so L2 with it. */
  _sunCovers(ms) {
    const t = this._sunTrack;
    return !!t && ms >= t.start && ms <= t.end;
  }

  /**
   * 1 for real time; above 1 to play the ephemerides forward that many times
   * faster. Changing speed mid-lapse carries on from the moment shown.
   * Returns false when the snapshot has no future to play.
   */
  setTimeScale(rate) {
    if (rate === 1) {
      this.rate = 1;
    } else {
      const w = this.lapseWindow();
      if (!w || w.end - w.start < 2 * 3600000) return false;
      const from = this.rate === 1 ? Date.now() : this.simNow();
      this._lapseEnd = w.end;
      this._anchorSim = from;
      this._anchorReal = Date.now();
      this.rate = rate;
    }
    this.update(true);
    this._orientEarth();
    return true;
  }

  /** The Sun's position (scene units) at `ms`, written into `out`. */
  _sunAt(ms, out) {
    if (!this._sunTrack?.at(ms, out)) out.copy(this._sunFallback ?? out);
    return out;
  }

  /** Move every craft to the clock's moment, and redraw paths when due. */
  update(force = false) {
    // Loop the time-lapse: past the end of the look-ahead, restart from now.
    if (this.rate !== 1 && this.simNow() > this._lapseEnd) {
      this._anchorSim = Date.now();
      this._anchorReal = Date.now();
    }
    const now = this.simNow();
    const lapse = this.rate !== 1;

    if (this.data) {
      const sun = this._sunAt(now, this._sunTmp ??= new THREE.Vector3());
      const dir = sun.clone().normalize();
      if (force || !dir.equals(this._sunDir)) {
        this._sunVec.copy(sun);
        this._sunDir.copy(dir);
        this.sunLight.position.copy(dir).multiplyScalar(1000);
        this.earth.userData.setSunDir(dir);
      }
      if (this.l2) {
        this.l2.pos.copy(this._sunVec).multiplyScalar(-this._l2Ratio);
        this.l2.group.position.copy(this.l2.pos);
        this.l2.tag.userData.anchor.copy(this.l2.pos);
        // The axis only shifts as the Sun does: once a minute live, every
        // frame in a time-lapse, when a minute is days.
        if (force || lapse || Math.abs(now - (this._axisAt ?? 0)) > 60000) {
          this._axisAt = now;
          updateThickLine(this.axis, [
            this._sunDir.clone().multiplyScalar(600), this.l2.pos.clone().multiplyScalar(1.45),
          ]);
          // One dash every 100,000 km, the old L2 view's pitch.
          this._dash(this.axis, { pitch: 100 });
        }
      }
    }

    // L2 itself is only where the clock says while the Sun's ephemeris reaches
    // the clock; past it, L2 stands at the snapshot's Sun (_sunAt). An L2 craft
    // then has to stand at its snapshot too, or the scene and the "offset from
    // L2" tile measure a craft in December against an L2 from September — the
    // committed seed's Sun stops months before its JWST arc does.
    const sunLive = this._sunCovers(now);
    for (const m of Object.values(this.markers)) {
      const was = m.pos.clone();
      const wasLive = m.live;
      // `live`: on its ephemeris at the clock's moment. `shown`: drawn at all.
      m.live = m.track.at(now, m.pos) && (!m.l2 || sunLive);
      m.shown = m.live;
      // An L2 craft off the clock (the committed seed, or any stale snapshot)
      // stays where its snapshot put it, as the old L2-only view always drew
      // it — at ~1 km/s against 1.5 million km still a fair picture — and its
      // tiles keep the snapshot's own figures. Earth orbiters lap in hours and
      // are hidden instead. Not in a time-lapse, where a craft standing still
      // among moving ones would mislead.
      if (!m.live && m.snapshot && this.rate === 1) {
        m.pos.copy(m.snapshot);
        m.shown = true;
      }
      m.group.visible = m.shown;
      if (!m.shown) continue;
      // Accumulated until render consumes it, so a jump made outside the
      // render loop — the time-lapse switched off, say — is still followed.
      // Overwriting it per call lost exactly that jump and left the camera
      // staring at the spot the craft had been.
      if (wasLive) m.moved.add(m.pos.clone().sub(was));

      m.craft.position.copy(m.pos);
      m.marker.position.copy(m.pos);
      m.tag.userData.anchor.copy(m.pos);
      if (m.l2) {
        // Real attitude: shield square-on to the Sun, from this spacecraft.
        orientToSun(m.craft, this._sunVec.clone().sub(m.pos).normalize());
      } else if (m.spec.zenith) {
        orientBoresight(m.craft, m.pos.clone().normalize(), this._sunDir);
      } else {
        // The Sun is effectively at infinity from Earth orbit.
        orientToSun(m.craft, this._sunDir);
      }

      // The followed craft's path is redrawn every frame so the trail stays
      // attached to the model in a close-up; others once a second (a minute at
      // L2, where a minute is ~60 km) — or every frame in a time-lapse.
      const due = force || lapse || m.key === this.focus
        || Math.abs(now - m.drawnAt) > (m.l2 ? 60000 : 1000);
      if (!due) continue;
      m.drawnAt = now;
      // Off the clock, split the path at the snapshot's own moment instead.
      const { start, end } = m.track;
      this._drawPath(m, m.live ? now : Math.min(Math.max(m.snapshotT || end, start), end));
    }
  }

  _drawPath(m, now) {
    let behind;
    let front;
    if (m.l2) {
      const total = m.track.end - m.track.start;
      const nB = Math.max(8, Math.round(m.samples * (now - m.track.start) / total));
      behind = m.track.span(m.track.start, now, nB);
      front = m.track.span(now, m.track.end, Math.max(8, m.samples - nB));
    } else {
      behind = m.track.span(now - m.periodMs * 0.55, now, Math.round(m.samples * 0.55));
      front = m.track.span(now, now + m.periodMs * 0.45, Math.round(m.samples * 0.45));
    }
    behind.push(m.pos.clone());
    front.unshift(m.pos.clone());
    if (behind.length > 2) {
      updateThickLine(m.trail, behind, gradientColors(behind, m.spec.dim, m.spec.color));
      updateThickLine(m.glow, behind, gradientColors(behind, 0x000000, m.spec.color));
      m.flow?.userData.setPath(behind);
    }
    m.trail.visible = m.glow.visible = behind.length > 2;
    m.ahead.visible = front.length > 2;
    if (m.ahead.visible) {
      updateThickLine(m.ahead, front);
      // Dashes sized to the path, not fixed: a fixed 600 km dash was thinner
      // than a pixel along TESS's orbit from any wide view, and shimmered as
      // the camera turned.
      this._dash(m.ahead, { count: m.l2 ? 26 : 44 });
    }
    if (m.drop) {
      updateThickLine(m.drop, [m.pos.clone(), new THREE.Vector3(m.pos.x, m.pos.y, 0)]);
      this._dash(m.drop, { count: 14 });
    }
  }

  /**
   * Dashes are in world units: either `count` of them along the line's length,
   * or a fixed `pitch` (dash + gap).
   */
  _dash(line, { count = 0, pitch = 0 } = {}) {
    if (!pitch) {
      // LineGeometry keeps each segment as 6 floats: start xyz, end xyz.
      const seg = line.geometry.attributes.instanceStart?.data?.array;
      if (!seg) return;
      let len = 0;
      for (let i = 0; i + 5 < seg.length; i += 6) {
        len += Math.hypot(seg[i + 3] - seg[i], seg[i + 4] - seg[i + 1], seg[i + 5] - seg[i + 2]);
      }
      pitch = len / Math.max(1, count);
    }
    pitch = Math.max(pitch, 1e-6);
    line.material.dashSize = pitch * 0.6;
    line.material.gapSize = pitch * 0.4;
  }

  /** Where `key` is at the clock's moment, in km from Earth's centre; null outside its window. */
  positionKm(key) {
    const m = this.markers[key];
    if (!m?.live) return null;
    return m.pos.clone().multiplyScalar(KM_PER_UNIT);
  }

  /** L2 at the clock's moment, km. */
  l2Km() {
    return this.l2 ? this.l2.pos.clone().multiplyScalar(KM_PER_UNIT) : null;
  }

  /** Speed in km/s at the clock's moment, by central difference on the track. */
  speedKms(key) {
    const m = this.markers[key];
    if (!m?.live) return null;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const now = this.simNow();
    if (!m.track.at(now - 5000, a) || !m.track.at(now + 5000, b)) return null;
    return a.distanceTo(b) * KM_PER_UNIT / 10;
  }

  /* ---------------------------- camera ---------------------------- */

  /**
   * A telescope key, or 'all'. Selecting one flies to a close-up of it and
   * makes it the pivot; the camera then rides along with it. 'all' frames the
   * whole neighbourhood, Earth to beyond L2. `keepView` (resize refits) re-fits
   * distance but leaves the viewing angle alone.
   */
  applyFocus(which, { keepView = false } = {}) {
    this.focus = which;
    for (const [key, m] of Object.entries(this.markers)) {
      const active = which === 'all' || which === key;
      m.marker.material.opacity = active ? 1 : 0.45;
      m.focusK = active ? 1 : 0.3; // trail opacity, applied with the zoom fade in render
      if (m.flow) m.flow.userData.material.uniforms.uOpacity.value = active ? 1 : 0.2;
    }

    const single = which !== 'all' && this.markers[which]?.shown ? this.markers[which] : null;
    // Close enough to fill the view with the model, never inside it.
    this.controls.minDistance = single ? single.clearance * 1.25 : 0.03;
    const el = this.canvas.parentElement ?? this.canvas;
    const wide = el.clientWidth > 900;
    const subjects = single
      ? [single.craft]
      : [this.earth, this.l2?.group, ...Object.values(this.markers).filter((m) => m.shown).map((m) => m.trail)];
    const fit = frameObjects(this.camera, this.controls, subjects, {
      // A close-up leaves room around the model for its tag and some sky.
      padding: single ? 1.6 : 1.1,
      // On desktop the left ~30% of the canvas sits under the reading panel.
      xBias: wide ? 0.15 : 0,
      aspectW: el.clientWidth,
      aspectH: el.clientHeight,
      center: single ? single.pos : null,
    });
    const dir = keepView ? null : single ? this._closeUpDir(single) : this._overviewDir();
    if (fit) {
      this._flyTo(single ? null : fit.center, fit.distance, {
        toDir: dir, speed: this._intro ? 0.3 : 1.2,
      });
    }
    this._fitKey = `${el.clientWidth}x${el.clientHeight}`;
  }

  /**
   * The whole-system view direction: from the sunward side, 40° off the
   * Sun–Earth line and 24° above the ecliptic. Earth shows its lit face, L2
   * sits beyond it, and the halos open into loops instead of collapsing
   * edge-on.
   */
  _overviewDir() {
    const sunDir = this._sunDir.clone();
    const side = new THREE.Vector3(0, 0, 1).cross(sunDir).normalize();
    const dir = sunDir.multiplyScalar(Math.cos(40 * Math.PI / 180))
      .add(side.multiplyScalar(Math.sin(40 * Math.PI / 180)))
      .setZ(0).normalize();
    return dir.multiplyScalar(Math.cos(24 * Math.PI / 180)).setZ(Math.sin(24 * Math.PI / 180));
  }

  /**
   * L2 telescopes: a three-quarter view from in front of the boresight, above
   * the cold side — the gold mirror on Webb, the open aperture on Roman.
   * Earth orbiters: from the sunlit side (from the shaded side Hubble's foil
   * read as a black cut-out), lifted off the Earth side so in low orbit the
   * planet fills the background below the craft. In body axes, so both follow
   * the real attitude.
   */
  _closeUpDir(m) {
    if (m.l2) {
      const { x, y, z } = bodyAxes(this._sunVec.clone().sub(m.pos));
      return x.multiplyScalar(0.62).add(y.multiplyScalar(0.5)).add(z.multiplyScalar(0.6)).normalize();
    }
    const { x, y, z } = bodyAxes(this._sunDir.clone());
    const view = x.multiplyScalar(0.62).add(y.multiplyScalar(-0.45)).add(z.multiplyScalar(0.6));
    const radial = m.pos.clone().normalize();
    view.sub(radial.clone().multiplyScalar(view.dot(radial))).normalize();
    return view.multiplyScalar(0.8).add(radial.multiplyScalar(0.6)).normalize();
  }

  /** `target` null means: the focused craft, wherever it is by then. */
  _flyTo(target, distance, { toDir = null, speed = 1.2 } = {}) {
    // During the intro a refocus (boot() calls one straight after setData; a
    // resize refit can add more) retargets the flight already under way. Each
    // used to restart it from t = 0, stretching a 3 s intro to ~10 s.
    if (this._fly && this._intro) {
      this._fly.toTarget = target;
      this._fly.toDist = distance;
      if (toDir && !this._fly.userDistance) this._fly.toDir = toDir;
      return;
    }
    this._fly = {
      speed,
      ease: this._intro ? 'inOut' : 'out',
      fromDir: this.camera.position.clone().sub(this.controls.target).normalize(),
      toDir,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
      fromDist: this.camera.position.distanceTo(this.controls.target),
      toDist: distance,
      t: REDUCED_MOTION ? 1 : 0,
    };
  }

  _orientEarth() {
    this._orientAt = this._t;
    this.earth.rotation.set(-OBLIQUITY_J2000, 0, earthRotationAngle(new Date(this.simNow())));
  }

  resize() {
    const el = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    // The view offset is in pixels, so it has to be rebuilt on every resize or
    // the framing drifts (and breaks entirely when crossing the mobile bp).
    if (w > 900) this.camera.setViewOffset(w, h, -0.15 * w, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    for (const m of this._lineMaterials) m.resolution.set(w, h);
    // The fitted distance depends on aspect. Refit when the size really
    // changed (not on every mobile URL-bar resize), debounced so a window drag
    // settles before the camera moves.
    if (this._fitKey && this._fitKey !== `${w}x${h}`) {
      clearTimeout(this._refit);
      this._refit = setTimeout(() => this.applyFocus(this.focus, { keepView: true }), 150);
    }
    if (this.stars.userData.material) {
      this.stars.userData.material.uniforms.uPixelRatio.value = Math.min(window.devicePixelRatio, 2);
    }
  }

  /* ---------------------------- frame ---------------------------- */

  render(dt) {
    this._t += dt;
    this.update();

    const followed = this.focus !== 'all' ? this.markers[this.focus] : null;
    const follow = followed?.shown ? followed : null;
    // The focused craft vanished (its arc ran out) or reappeared while in
    // view: reframe, so a close-up is not left staring at an empty spot.
    if (followed && followed.shown !== followed.wasShown && followed.wasShown !== undefined) {
      this.applyFocus(this.focus, { keepView: true });
    }
    if (followed) followed.wasShown = followed.shown;

    // Ride along with the focused craft: shift camera and pivot by the craft's
    // own motion since the last frame, so orbiting and zooming stay centred.
    if (follow && !this._fly) {
      this.camera.position.add(follow.moved);
      this.controls.target.add(follow.moved);
    }
    for (const m of Object.values(this.markers)) m.moved.set(0, 0, 0);

    if (this._fly) {
      const f = this._fly;
      f.t = Math.min(1, f.t + dt * f.speed);
      // easeInOutCubic for the long intro, easeOutCubic for refocusing.
      const e = f.ease === 'inOut'
        ? (f.t < 0.5 ? 4 * f.t ** 3 : 1 - Math.pow(-2 * f.t + 2, 3) / 2)
        : 1 - Math.pow(1 - f.t, 3);
      const toTarget = f.toTarget ?? follow?.pos ?? f.fromTarget;
      const offset = this.camera.position.clone().sub(this.controls.target);
      // Distance interpolates in log space: the flights here cross orders of
      // magnitude (beyond L2 to a 100 km model), and a linear blend spent
      // almost the whole flight far out, then lurched in at the end.
      const want = f.userDistance
        ? offset.length()
        : Math.exp(Math.log(f.fromDist) + (Math.log(f.toDist) - Math.log(f.fromDist)) * e);
      this.controls.target.lerpVectors(f.fromTarget, toTarget, e);
      // Swing the viewing angle along the shortest arc (a quaternion slerp; a
      // straight lerp of the vectors collapses when they oppose).
      let dir = offset.normalize();
      if (f.toDir) {
        const q = new THREE.Quaternion().setFromUnitVectors(f.fromDir, f.toDir);
        dir = f.fromDir.clone().applyQuaternion(new THREE.Quaternion().slerp(q, e));
      }
      this.camera.position.copy(this.controls.target).add(dir.multiplyScalar(want));
      // The intro pace has to survive boot()'s refocus, so it only ends when
      // the first flight lands.
      if (f.t >= 1) { this._fly = null; this._intro = false; }
    }

    // The camera moves here, BEFORE anything that depends on where it is.
    // Labels, marker sizes, the near plane and the occlusion test were all
    // computed against last frame's camera, and with damping that lag showed
    // as labels swimming off their craft while the view turned.
    this.controls.update();
    this._keepOutOfEarth();
    this.camera.updateMatrixWorld();

    const H = Math.max(1, this.canvas.clientHeight);
    const tanHalf = Math.tan((this.camera.fov * Math.PI) / 360);
    this._fitEarth(H, tanHalf);
    this._fitDepth();


    const pulse = 1 + Math.sin(this._t * 1.6) * 0.07;
    const toCam = new THREE.Vector3();
    const drawnR = EARTH_R * this.earthScale;
    const pxPerUnitAtEarth = this._earthPx / drawnR;
    for (const m of Object.values(this.markers)) {
      if (!m.shown) continue;
      // An Earth orbiter's trail fades once its whole loop is a few dozen
      // pixels round Earth: from far out the four of them summed into one
      // white knot that hid the planet, and showed nothing a marker doesn't.
      const zoomK = m.l2 ? 1 : THREE.MathUtils.smoothstep(m.reach * pxPerUnitAtEarth, 14, 60);
      for (const l of [m.trail, m.glow, m.ahead, m.drop]) {
        if (!l) continue;
        const mat = l.userData.material;
        mat.userData.baseOpacity ??= mat.opacity;
        mat.opacity = mat.userData.baseOpacity * m.focusK * zoomK;
        mat.transparent = true;
      }
      const d = this.camera.position.distanceTo(m.pos);
      // Glint shrinks away as the camera closes in, revealing the model.
      const nearK = THREE.MathUtils.smoothstep(d, m.clearance * 12, m.clearance * 60);
      m.marker.scale.setScalar(m.marker.userData.screenSize * d * pulse * nearK);
      m.marker.visible = nearK > 0.01;
      // Inside an Earth held at its minimum size, a low-orbit marker would be
      // buried in the globe; draw it over the top instead.
      m.marker.material.depthTest = m.pos.length() > drawnR * 1.01;
      toCam.copy(this.camera.position).sub(m.pos);
      m.occluded = rayHitsSphere(m.pos, toCam, drawnR);
    }

    if (this.l2) {
      const d = this.camera.position.distanceTo(this.l2.pos);
      const k = (1 + Math.sin(this._t * 1.6) * 0.04) * d;
      this.l2.ring.scale.setScalar(0.022 * k);
      this.l2.ring.lookAt(this.camera.position);
      const r = (this._t * 0.35) % 1;
      this.l2.ripple.scale.setScalar(0.022 * d * (1 + r * 1.8));
      this.l2.ripple.lookAt(this.camera.position);
      this.l2.ripple.material.opacity = 0.55 * (1 - r);
      this.l2.glow.scale.setScalar(0.06 * d);
      this.l2.clearance = 0.022 * d;
    }

    for (const f of this._flows ?? []) f.userData.update(this._t);
    this.stars.userData.material.uniforms.uTime.value = this._t;
    this.earth.userData.tick(dt);
    // Earth turns at its real rate on the scene's clock: imperceptible live,
    // a full turn every ~86 s at 1,000x.
    if (this.rate !== 1 || (this._orientAt ?? 0) + 5 < this._t) this._orientEarth();

    this._layoutLabels(H, tanHalf);

    this.viewLight.position.copy(this.camera.position);
    this.viewLight.target.position.copy(this.controls.target);
    this.composer.render();
    renderOverlay(this.renderer, this.scene, this.camera);
  }

  /**
   * A pivot in low orbit lets the camera swing round underneath the craft and
   * through the planet. Hold it just above the cloud tops instead.
   */
  _keepOutOfEarth() {
    const floor = EARTH_R * this.earthScale * 1.01;
    const p = this.camera.position;
    if (p.lengthSq() < floor * floor) p.setLength(floor);
  }

  /** Earth at true size, unless that is smaller than EARTH_MIN_PX on screen. */
  _fitEarth(H, tanHalf) {
    const d = Math.max(1e-6, this.camera.position.length());
    const truePx = (EARTH_R / (d * tanHalf)) * (H / 2);
    const k = Math.max(1, EARTH_MIN_PX / truePx);
    if (Math.abs(k - this.earthScale) > 1e-4) {
      this.earthScale = k;
      this.earth.scale.setScalar(k);
      this.occluder.scale.setScalar(k);
    }
    this._earthPx = truePx * k;
  }

  /**
   * Near plane from the viewing distance, for depth precision from a close-up
   * to the whole system; far plane, sky and Sun from how far the camera is
   * from everything, so all three always lie beyond every body in the scene.
   */
  _fitDepth() {
    const dist = this.camera.position.distanceTo(this.controls.target);
    const reach = this.camera.position.length() + 3200; // L2 halos run ~2,300 units out
    const near = THREE.MathUtils.clamp(dist * 0.01, 0.0005, 40);
    const far = reach * 1.6;
    if (Math.abs(near - this.camera.near) / this.camera.near > 0.2
      || Math.abs(far - this.camera.far) / this.camera.far > 0.2) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
    this.stars.position.copy(this.camera.position);
    this.stars.scale.setScalar((this.camera.far * 0.78) / this.stars.userData.radius);
    const sunDist = this.camera.far * 0.7;
    this.sun.position.copy(this.camera.position).addScaledVector(this._sunDir, sunDist);
    // Sprites shrink with distance; scale with it so the Sun keeps its size.
    this.sun.scale.setScalar(2.4 * (sunDist / 800));
  }

  /**
   * Every telescope keeps a name tag. Placed in screen space, highest priority
   * first: each tag sits above its craft, or below, or a step further out, or
   * beside it — whichever doesn't collide with a tag already placed. A tag
   * with no free slot is hidden; the selected craft's tag always shows.
   * Without this, zoomed out, Hubble and Fermi stack on the same few pixels
   * of Earth and the three L2 craft on each other.
   */
  _layoutLabels(H, tanHalf) {
    const cam = this.camera;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const rect = this.canvas.getBoundingClientRect();
    const W = rect.width || 1;
    const p = new THREE.Vector3();
    const items = [];

    for (const l of this._labels) {
      const m = l.userData.marker;
      if (m && !m.shown) { l.visible = false; continue; }
      const anchor = l.userData.anchor;
      p.copy(anchor).project(cam);
      if (p.z < -1 || p.z > 1) { l.visible = false; continue; }
      const tier = l.userData.tier ?? (l.userData.key === this.focus ? 'focus' : 'craft');
      // Earth's own tag only once Earth is too small to recognise.
      if (tier === 'earth' && this._earthPx > 40) { l.visible = false; continue; }
      const k = { focus: 0.024, craft: 0.0165, l2: 0.018, earth: 0.0155, ring: 0.0145 }[tier];
      const d = cam.position.distanceTo(anchor);
      const pxPerUnit = H / (2 * d * tanHalf);
      const hPx = k * H / (2 * tanHalf);
      let alpha = { focus: 1, craft: 0.88, l2: 0.95, earth: 0.8, ring: 0.62 }[tier];
      if (l.userData.key && l.userData.key === this._hovered) alpha = 1;
      // Zoomed right onto the selected craft, the model fills the view and the
      // tag would sit on it; fade it out instead.
      if (tier === 'focus') {
        alpha *= THREE.MathUtils.smoothstep(d, l.userData.clearance * 1.6, l.userData.clearance * 3);
      }
      if (m?.occluded) alpha = 0;
      const prio = tier === 'focus' ? 0
        : l.userData.key === this._hovered ? 1
          : tier === 'l2' ? 2 : tier === 'craft' ? 3 + d / 1e6 : tier === 'earth' ? 5 : 9;
      items.push({
        l, tier, prio, alpha, d, pxPerUnit, hPx,
        wPx: hPx * (l.userData.aspect ?? 3),
        sx: (p.x + 1) / 2 * W,
        sy: (1 - p.y) / 2 * H,
        // The L2 tag clears the marker's ring, Earth's the globe, a craft tag its model.
        clearPx: tier === 'earth' ? this._earthPx
          : (tier === 'l2' ? this.l2?.clearance ?? 0 : l.userData.clearance ?? 0) * pxPerUnit,
      });
    }
    items.sort((a, b) => a.prio - b.prio);

    // Earth's disk is an obstacle from the start: once it is a few pixels
    // across, the tags of everything in low orbit otherwise land on top of it.
    const placed = [];
    if (this._earthPx < 120) {
      p.set(0, 0, 0).project(cam);
      if (p.z > -1 && p.z < 1) {
        const ex = (p.x + 1) / 2 * W;
        const ey = (1 - p.y) / 2 * H;
        const er = this._earthPx + 2;
        placed.push({ x0: ex - er, x1: ex + er, y0: ey - er, y1: ey + er });
      }
    }
    const hits = (r) => placed.some((q) => r.x0 < q.x1 + 3 && r.x1 > q.x0 - 3 && r.y0 < q.y1 + 2 && r.y1 > q.y0 - 2);
    for (const it of items) {
      const { l } = it;
      if (it.alpha <= 0.01) { l.visible = false; continue; }
      // Centre offset that leaves a few pixels between tag and what it names.
      const base = Math.max(it.hPx * 0.75, it.clearPx + it.hPx * 0.5 + 6);
      const step = it.hPx * 1.15;
      const sign = l.userData.below ? 1 : -1; // screen y grows downward
      const side = it.clearPx + it.wPx / 2 + 8;
      const slots = [
        [0, sign * base], [0, -sign * base],
        [side, 0], [-side, 0],
        [0, sign * (base + step)], [0, -sign * (base + step)],
        [side, sign * step], [-side, sign * step], [side, -sign * step], [-side, -sign * step],
        [0, sign * (base + 2 * step)], [0, -sign * (base + 2 * step)],
      ];
      let chosen = null;
      for (const [dx, dy] of slots) {
        const r = {
          x0: it.sx + dx - it.wPx / 2, x1: it.sx + dx + it.wPx / 2,
          y0: it.sy + dy - it.hPx / 2, y1: it.sy + dy + it.hPx / 2,
        };
        if (!hits(r)) { chosen = [dx, dy, r]; break; }
      }
      if (!chosen) {
        if (it.tier !== 'focus') { l.visible = false; continue; }
        const [dx, dy] = slots[0];
        chosen = [dx, dy, null];
      }
      const [dx, dy, r] = chosen;
      if (r) placed.push(r);
      l.visible = true;
      l.material.opacity = it.alpha;
      const s = it.hPx / it.pxPerUnit; // world height that comes out at hPx
      l.scale.set(s * (l.userData.aspect ?? 3), s, 1);
      l.position.copy(l.userData.anchor)
        .addScaledVector(up, -dy / it.pxPerUnit)
        .addScaledVector(right, dx / it.pxPerUnit);
    }
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    clearTimeout(this._refit);
    clearTimeout(this._idleTimer);
    this.controls.dispose();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const mat of mats) { if (mat.map) mat.map.dispose(); mat.dispose(); }
      }
    });
    this.composer.dispose?.();
    this.renderer.dispose();
  }
}

/** Does the segment from `p` along `d` (to the camera) pass through a sphere at the origin? */
function rayHitsSphere(p, d, r) {
  const len = d.length();
  const dir = d.clone().divideScalar(len);
  const b = p.dot(dir);
  const c = p.lengthSq() - r * r;
  const disc = b * b - c;
  if (disc < 0) return false;
  const t = -b - Math.sqrt(disc);
  return t > 0 && t < len;
}
