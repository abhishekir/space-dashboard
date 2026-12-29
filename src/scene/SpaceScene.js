import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createEarth, createMoon, createGlowSprite, createSpikeSprite, createLabel, renderOverlay,
  MODEL_LAYER, setLayer, makeThickLine, updateThickLine, pinThickLineEnd, glowIndices, gradientColors, createComposer,
  frameObjects, createFlow, earthRotationAngle, OBLIQUITY_J2000,
  sunDirectionEcliptic, attachPicking, attachSmoothZoom, zoomPath, fitLineWidths, disposeObject, compileShaders,
} from './common.js';
import { createSky, loadMilkyWay, milkyWayAt } from './sky.js';
import { createJWST, createRoman, createEuclid, orientToSun, CRAFT_SCALE } from './models.js';
import { Track } from './track.js';
import { CraftReflections, castShadows, aimSun } from './craftLight.js';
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
 * - All seven telescopes are models at one shared scale, CRAFT_SCALE (~6,000x
 *   life size), so they are true to each other. Webb's is NASA's own
 *   (webb.js); the rest are built here to published dimensions, with fittings
 *   placed by eye from pictures (craftKit.js).
 *   From farther out a marker of fixed on-screen size carries each one.
 * - The Moon follows Earth's rule: true size, held at MOON_MIN_PX.
 *
 * Every craft moves along its fetched ephemeris by the scene's clock — the wall
 * clock, or the time-lapse clock (simNow), read between samples by Track
 * (track.js), never extrapolated: outside the fetched window a craft waits at
 * its last known position, which the page dates, and a time-lapse hides it.
 */

const KM_PER_UNIT = 1000;
const SCALE = 1 / KM_PER_UNIT;
const EARTH_RADIUS_KM = 6371;
const EARTH_R = EARTH_RADIUS_KM * SCALE;
const MOON_MEAN_DISTANCE_KM = 384_400;
/** Earth and the Moon are never drawn smaller than these radii on screen, in CSS pixels. */
export const EARTH_MIN_PX = 10;
export const MOON_MIN_PX = 3;
/** Mean time for the Moon to circle Earth once against the stars. */
const MOON_LAP_MS = 27.32 * 86400000;

/**
 * `cold`: L2 telescopes, whose optics face away from the Sun; the close-up looks
 * at them from the cold side, as the old L2 view did. `sunlit`: Earth orbiters,
 * whose shaded side reads as a black cut-out.
 * `reach`: half the diagonal of the model's box, in metres. It stands in until
 * the model is built, so the first close-up is framed right. `view`: where an
 * L2 craft's close-up is seen from, along its boresight, its cold side and
 * across; Webb's is more face-on than the rest, for its mirror.
 */
export const BODIES = {
  jwst: { color: 0xffb347, dim: 0x5a3a12, build: createJWST, label: 'JWST', region: 'l2', reach: 14, view: [0.76, 0.42, 0.5], spikes: true, detailed: true },
  roman: { color: 0x4fd1c5, dim: 0x12403c, build: createRoman, label: 'Roman', region: 'l2', reach: 8.05 },
  euclid: { color: 0x6ea8ff, dim: 0x162a4a, build: createEuclid, label: 'Euclid', region: 'l2', reach: 3.52 },
  hubble: { color: 0xf9a8d4, dim: 0x4a1d36, build: createHubble, label: 'Hubble', region: 'earth', reach: 11.2, spikes: true },
  chandra: { color: 0xa3e635, dim: 0x24380b, build: createChandra, label: 'Chandra', region: 'earth', reach: 12.9 },
  tess: { color: 0xfde047, dim: 0x3f3810, build: createTESS, label: 'TESS', region: 'earth', reach: 2.2 },
  // Fermi's survey mode keeps the LAT pointed away from Earth.
  fermi: { color: 0xc084fc, dim: 0x2e1a4a, build: createFermi, label: 'Fermi', region: 'earth', reach: 7.8, zenith: true },
};

const L2_COLOR = 0xa78bfa;
const AXIS_COLOR = 0x33405e;

const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

const v = (p) => new THREE.Vector3(p.x * SCALE, p.y * SCALE, p.z * SCALE);

/** How far from a line `points` look when seen along `dir`: 0 edge-on, 1 as wide as long. */
function openness(points, dir) {
  const right = new THREE.Vector3(0, 0, 1).cross(dir).normalize();
  const up = dir.clone().cross(right);
  let [mx, my, xx, yy, xy] = [0, 0, 0, 0, 0];
  for (const p of points) {
    const x = p.dot(right), y = p.dot(up);
    mx += x; my += y; xx += x * x; yy += y * y; xy += x * y;
  }
  const n = points.length;
  xx = xx / n - (mx / n) ** 2; yy = yy / n - (my / n) ** 2; xy = xy / n - (mx * my) / (n * n);
  const mid = (xx + yy) / 2;
  const spread = Math.hypot((xx - yy) / 2, xy);
  return Math.sqrt(Math.max(0, mid - spread) / Math.max(mid + spread, 1e-12));
}

/** Tags are never smaller than this many CSS pixels: on a phone's banner they were 6 px high. */
const TAG_MIN_PX = { focus: 20, craft: 16, l2: 16, earth: 15, moon: 15, ring: 14 };

/** Pooled scratch objects for hot per-frame loops (zero GC churn in render / _layoutLabels). */
const _toCam = new THREE.Vector3();
const _flyOffset = new THREE.Vector3();
const _flyDir = new THREE.Vector3();
const _flyQ = new THREE.Quaternion();
const _flyQId = new THREE.Quaternion();
const _flyQSlerp = new THREE.Quaternion();
const _moonToCam = new THREE.Vector3();
const _was = new THREE.Vector3();
const _tmpV = new THREE.Vector3();
const _axisStart = new THREE.Vector3();
const _axisEnd = new THREE.Vector3();
const _camToEarth = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _nadir = new THREE.Vector3();
const _lblUp = new THREE.Vector3();
const _lblRight = new THREE.Vector3();
const _lblP = new THREE.Vector3();
const _lblMid = new THREE.Vector3();
const _lblHalf = new THREE.Vector3();
const _lblAxis = new THREE.Vector3();
const _sunBaseCol = new THREE.Color(0xfff4e0);
const _penumbraCol = new THREE.Color(0xff6b24);
const _viewSunCol = new THREE.Color(0xdfe6ff);
const _viewUmbraCol = new THREE.Color(0x7faeff);
/** Solar angular radius in radians (~0.266 deg), for Earth umbra/penumbra cones. */
const SUN_ANG_RAD = 0.004654;

export class SpaceScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.focus = 'jwst';
    this.panelShift = 0.15;
    this.markers = {};
    this._t = 0;
    this._skyBrightness = 1;
    /** Called with a telescope key when one is clicked in the view. */
    this.onPick = null;
    this._hovered = null;

    // Simulation clock. At rate 1 it IS the wall clock; above 1 it runs from
    // the moment the time-lapse started, and loops back to now when it reaches
    // the end of the shortest look-ahead (see setTimeScale).
    this.rate = 1;
    this.paused = false;
    this._anchorReal = 0;
    this._anchorSim = 0;
    this._pausedSim = 0;
    this._lapseStart = 0;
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
    this._zoom = attachSmoothZoom(canvas, this.controls, this.camera, nudge);
    /** Page furniture over the canvas, as viewport rects; tags keep clear of it. */
    this.covered = [];

    // Click a telescope to select it. A craft behind Earth can't be clicked.
    attachPicking(canvas, this.camera, () => Object.values(this.markers)
      .filter((m) => m.shown)
      .map((m) => ({ key: m.key, pos: m.pos, radius: m.clearance, hidden: m.occluded })),
    (key) => this.onPick?.(key),
    { onHover: (key) => { this._hovered = key; } });

    // What foil and mirrors reflect, re-baked for whichever craft is closest
    // (_lightModels). Only the models are reflective.
    this.reflections = new CraftReflections(this.renderer);
    // A missing file is already reported by the sky itself.
    loadMilkyWay().then((map) => { this.reflections.milkyWay = map; }, () => {});
    // A phone may take the GL context back while the tab is in the background.
    // Preventing default on webglcontextlost is required for restore to fire;
    // three re-uploads sources, but GPU-baked reflections come back empty.
    this._lost = false;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this._lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this._lost = false;
      this.reflections.reset();
      this._shadowOf = null;
      this._reflection = null;
      this._bakeReflections?.();
    });

    const ambient = new THREE.AmbientLight(0xffffff, 0.16);
    ambient.layers.enable(MODEL_LAYER);
    this.scene.add(ambient);
    this.sunLight = new THREE.DirectionalLight(0xfff4e0, 3);
    this.sunLight.layers.enable(MODEL_LAYER);
    castShadows(this.renderer, this.sunLight);
    this.scene.add(this.sunLight, this.sunLight.target);
    // A faint light that follows the camera, models only. Webb's mirror and
    // Roman's barrel face away from the Sun by design, and lit by starlight
    // alone they read as black cut-outs when you orbit round to them.
    this.viewLight = new THREE.DirectionalLight(0xdfe6ff, 0.6);
    this.viewLight.layers.set(MODEL_LAYER);
    this.scene.add(this.viewLight, this.viewLight.target);
    // Cool blue earthshine for low-Earth-orbit telescopes, aimed outward from Earth.
    this.earthLight = new THREE.DirectionalLight(0x6ab4ff, 0);
    this.earthLight.layers.set(MODEL_LAYER);
    this.scene.add(this.earthLight, this.earthLight.target);

    // The real stars and Milky Way, already in this frame (sky.js).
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
    this._fromEarth = new THREE.Vector3();

    this.dynamic = new THREE.Group(); // everything rebuilt on data refresh
    this.scene.add(this.dynamic);
    /** Craft models by key, kept across refreshes: new data moves a craft, it doesn't change it. */
    this._models = {};

    // Only genuinely hot things glow: at the old L2 view's 0.28 the sunlit
    // globe bloomed into a white blob once it was a few pixels across, and
    // where several additive trails cross near Earth they summed past it too.
    this.composer = createComposer(this.renderer, this.scene, this.camera, {
      strength: 0.5, radius: 0.55, threshold: 0.58,
    });

    this._lineMaterials = [];
    this._labels = [];
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  /* ---------------------------- data ---------------------------- */

  /** Rebuild all data-driven geometry. Safe to call repeatedly. */
  setData(data) {
    this.data = data;
    // Release what the last snapshot built; clear() alone only detaches it.
    // The models stay (_models), so take them out of the way first.
    for (const m of Object.values(this.markers)) m.craft.clear();
    for (const o of this.dynamic.children) disposeObject(o);
    this.dynamic.clear();
    this._lineMaterials.length = 0;
    this._labels.length = 0;
    this.markers = {};
    this._flows = [];

    const sunNow = data.sun ?? { x: 1, y: 0, z: 0, distance: 1 };
    this._sunFallback = v(sunNow);
    // The snapshot's own Sun ephemeris (5-day steps): a 16-day time-lapse
    // moves the terminator, the Sun line and L2 the ~16° they really do.
    this._sunTrack = data.sunArc?.length > 3 ? new Track(data.sunArc, null, SCALE) : null;
    // L2 rides the anti-Sun line at the fetcher's ratio of the Sun's distance
    // (invariant 4) — taken from the snapshot, not restated here.
    this._l2Ratio = data.l2?.distance && sunNow.distance ? data.l2.distance / sunNow.distance : null;
    this._sunVec.copy(this._sunFallback);
    this._sunDir.copy(this._sunVec).normalize();
    this.earth.userData.setSunDir(this._sunDir);

    // First data: start from the sunward side, 40° off the Sun–Earth line, so
    // Earth shows its lit face with L2 beyond it. Later refreshes keep the
    // user's angle.
    if (!this._placed) {
      this._placed = true;
      const dist = this.camera.position.distanceTo(this.controls.target);
      this.camera.position.copy(this.controls.target).add(this._overviewDir().multiplyScalar(dist));
      this.camera.lookAt(this.controls.target);
    }

    // --- Distance rings on the ecliptic -------------------------------------
    // Scale cues: TESS's apogee nearly reaches the Moon, and L2 is four times
    // farther than the Moon.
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
      return { line, tag };
    };
    // Stands in for the Moon whenever its position isn't known: a Moon at an
    // invented place would be fabricated (invariant 5).
    this.moonRing = ring(MOON_MEAN_DISTANCE_KM, "Moon's distance · 384,400 km");
    this.moonRing.tag.userData.marker = { shown: true };
    ring(1_000_000, '1 million km');
    this.moon = data.moon?.arc?.length > 3 ? this._addMoon(data.moon) : null;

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
    this._buildModels();
  }

  /** The Moon on its JPL ephemeris, at true size, and the lap of its path around now. */
  _addMoon(data) {
    const radius = (data.radiusKm ?? 1737.4) * SCALE;
    const mesh = createMoon(radius, { maxAniso: this.renderer.capabilities.getMaxAnisotropy() });
    // As for Earth: models are drawn last with depth cleared, so the Moon needs
    // a depth-only copy among them, or a craft behind it shows through.
    const occluder = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({ colorWrite: false }));
    occluder.renderOrder = -1;
    occluder.layers.set(MODEL_LAYER);
    mesh.add(occluder);
    const path = makeThickLine([new THREE.Vector3(), new THREE.Vector3(1e-6, 0, 0)], {
      color: 0xa9b3cf, width: 1.2, opacity: 0.4, dashed: true,
    });
    this._lineMaterials.push(path.userData.material);
    const tag = createLabel('Moon', { color: '#cfd6e6', size: 34 });
    tag.userData.anchor = mesh.position;
    tag.userData.tier = 'moon';
    this.dynamic.add(mesh, path, tag);
    this._labels.push(tag);
    const moon = {
      mesh, path, tag, radius, track: new Track(data.arc, null, SCALE),
      pos: new THREE.Vector3(), px: 0, shown: false, occluded: false, drawnAt: -Infinity,
    };
    tag.userData.marker = moon;
    return moon;
  }

  _addBody(key, body, spec) {
    const group = new THREE.Group();
    const track = new Track(body.arc, body.lookahead, SCALE);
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
    // An L2 arc is months of tight loops, seen from inside one in a close-up:
    // at 320 samples its far side was a visible polygon.
    const samples = l2 ? 1400 : Math.round(260 * (1 + 5 * ecc));
    // Farthest the orbit reaches, for fading its trail once the whole loop is
    // a few pixels around Earth (render).
    const reach = (o?.apogeeKm ?? 0) * SCALE || Math.max(...track.p.map((q) => q.length()));

    // Path behind the craft: solid, brightest at the craft. Path ahead: faint
    // and dashed. The eye goes to where the craft is now.
    const seed = [new THREE.Vector3(), new THREE.Vector3(1e-6, 0, 0)];
    const trail = makeThickLine(seed, { colors: [0, 0, 0, 1, 1, 1], width: l2 ? 4 : 3.8, additive: true });
    // A wide, faint underlay gives the trail a glow of its own that holds up
    // even where bloom is subtle.
    const glow = makeThickLine(seed, { colors: [0, 0, 0, 1, 1, 1], width: l2 ? 30 : 24, opacity: 0.3, soft: true });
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

    // Placed and turned by update(); the model joins it when built (_buildModels).
    const craft = new THREE.Group();
    group.add(craft);
    const clearance = spec.reach * CRAFT_SCALE;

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
      focusK: 1, targetFocusK: 1,
      markerOp: 1, targetMarkerOp: 1,
      flowOp: 1, targetFlowOp: 1,
      hasTrail: false, hasAhead: false, hasDrop: Boolean(drop),
      clearance, box: null, pos: new THREE.Vector3(), moved: new THREE.Vector3(),
      // An L2 craft's own snapshot position, for a clock outside its arc (update).
      snapshot: l2 && body.position ? v(body.position) : null,
      snapshotT: Date.parse(body.position?.t ?? ''),
      live: false, heldAt: null, shown: false, occluded: false, drawnAt: -Infinity,
    };
    tag.userData.marker = this.markers[key];
    if (this._models[key]) this._mount(this.markers[key], this._models[key]);
  }

  /** Put a finished model on its craft, and measure it. */
  _mount(m, model) {
    m.craft.clear();
    // Measured on its own, unturned, so the box is along the body's axes.
    m.box = model.userData.box ??= new THREE.Box3().setFromObject(model);
    m.clearance = m.box.getBoundingSphere(new THREE.Sphere()).radius;
    m.tag.userData.clearance = m.clearance;
    m.craft.add(model);
    this._shadowOf = null;
  }

  /**
   * Build the models one at a time: the selected one at once, the rest while
   * nothing is moving. Each holds the page for some 50 ms, and all together at
   * load they froze it.
   */
  async _buildModels() {
    if (this._building) return;
    this._building = true;
    // With a limit: a machine too slow for its own frames is never idle, and no
    // model but the first was ever built.
    const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 60));
    const next = () => (this.markers[this.focus] && !this._models[this.focus] ? this.focus
      : Object.keys(this.markers).find((key) => !this._models[key]));
    for (let key = next(); key; key = next()) {
      if (key !== this.focus) {
        // Picking a craft cuts the wait short (applyFocus): its model comes next.
        await new Promise((done) => { this._pickedModel = done; idle(done, { timeout: 500 }); });
        if (key !== next()) continue;
        // Never mid-flight, and never while the rocket stage is in front.
        if (this._fly || this.canvas.hidden || this.canvas.classList.contains('is-under')) {
          await new Promise((done) => { this._pickedModel = done; setTimeout(done, 200); });
          continue;
        }
      }
      const spec = BODIES[key];
      const model = setLayer(spec.build(), MODEL_LAYER);
      this._models[key] = model;
      // Compile before it is on screen, or its first frame stalls the page.
      await this._compileModel(model);
      const m = this.markers[key];
      // Webb's own may have arrived while this stand-in was compiling.
      if (m && this._models[key] === model) this._mount(m, model);
      if (spec.detailed) this._loadDetail(key);
    }
    this._building = false;
  }

  /**
   * Swap the stand-in for the detailed model once it has downloaded. In its own
   * chunk, with its decoder: nothing on the page waits for it.
   */
  async _loadDetail(key) {
    let webb;
    let model;
    let milkyWay;
    try {
      webb = await import('./webb.js');
      // Without the sky its mirror has less to show; that is no reason to lose it.
      [model, milkyWay] = await Promise.all([webb.loadWebb(), loadMilkyWay().catch(() => null)]);
    } catch (err) {
      console.warn(`Detailed Webb model failed to load, keeping the simple one: ${err?.message ?? 'network error'}`);
      return;
    }
    const bake = () => {
      const q = this.markers[key]?.craft.quaternion;
      if (!q) return;
      // Its attitude follows the Sun, a degree a day: rebake only once the
      // reflection would be visibly out of place.
      if (this._reflection && this._reflection.q.angleTo(q) < 0.035) return;
      const target = webb.bakeColdSky(this.renderer, milkyWay, q);
      this._reflection?.target.dispose();
      this._reflection = { q: q.clone(), target };
      for (const mat of model.userData.cold) {
        mat.envMap = target.texture;
        mat.needsUpdate = true;
      }
    };
    setLayer(model, MODEL_LAYER);
    model.traverse((o) => { o.castShadow = o.receiveShadow = Boolean(o.isMesh); });
    bake();
    // Compile before it is on screen: swapped in cold, its shaders froze the
    // page for a third of a second in the middle of the opening flight.
    await this._compileModel(model);
    const standIn = this._models[key];
    this._models[key] = model;
    if (this.markers[key]) this._mount(this.markers[key], model);
    if (standIn) disposeObject(standIn);
    this._bakeReflections = bake;
  }

  /** Shaders for a model about to join the overlay pass, as that pass will use them. */
  async _compileModel(model) {
    const mask = this.camera.layers.mask;
    this.camera.layers.set(MODEL_LAYER); // so the same lights are counted
    const ready = compileShaders(this.renderer, model, this.camera, this.scene);
    this.camera.layers.mask = mask;
    await ready;
  }

  /**
   * Sunlight, physical Earth umbra/penumbra, cool blue earthshine, shadows and
   * reflections for the craft closest to the camera for its size — the only one
   * near enough for any of them to show. Returns it.
   */
  _lightModels() {
    let near = null;
    let nearest = Infinity;
    for (const m of Object.values(this.markers)) {
      if (!m.shown) continue;
      const d = this.camera.position.distanceTo(m.pos) / m.clearance;
      if (d < nearest) { nearest = d; near = m; }
    }
    if (!near) return null;

    // Physical Earth umbra & atmospheric penumbra geometry for Earth-orbit craft.
    let sunFactor = 1;
    let penumbra = 0;
    const distFromEarth = near.pos.length();
    const proj = near.pos.dot(this._sunDir);
    if (proj < 0 && distFromEarth > 1e-4) {
      const distBehind = -proj;
      const perp = Math.sqrt(Math.max(0, distFromEarth * distFromEarth - proj * proj));
      const cone = distBehind * SUN_ANG_RAD;
      // Add a narrow atmospheric refraction / sunset twilight band around Earth's limb.
      const rInner = Math.max(0, EARTH_R - cone - 0.06);
      const rOuter = EARTH_R + cone + 0.14;
      sunFactor = THREE.MathUtils.smoothstep(perp, rInner, rOuter);
      penumbra = Math.sin(sunFactor * Math.PI);
    }

    this.sunLight.color.copy(_sunBaseCol).lerp(_penumbraCol, penumbra * (1 - sunFactor * 0.35));
    this.sunLight.intensity = 3.0 * sunFactor;
    this.sunLight.castShadow = sunFactor > 0.03;

    // Cool blue earthshine bouncing upward from Earth onto nearby craft (strongest in LEO).
    const earthProx = distFromEarth > 1e-4 ? Math.min(1, (EARTH_R / distFromEarth) ** 2) : 0;
    if (earthProx > 0.004) {
      _nadir.copy(near.pos).divideScalar(distFromEarth);
      const subDay = THREE.MathUtils.smoothstep(_nadir.dot(this._sunDir), -0.35, 0.55);
      this.earthLight.intensity = earthProx * (0.26 + 1.05 * subDay);
      this.earthLight.target.position.copy(near.pos);
      this.earthLight.position.copy(near.pos).addScaledVector(_nadir, -near.clearance * 4);
    } else {
      this.earthLight.intensity = 0;
    }

    // Slightly cooler fill in full eclipse so shadowed craft remain legible and atmospheric.
    this.viewLight.color.copy(_viewSunCol).lerp(_viewUmbraCol, (1 - sunFactor) * 0.7);
    this.viewLight.intensity = THREE.MathUtils.lerp(0.52, 0.6, sunFactor);

    // From ~100 radii off a model is a few pixels: any reflection will do.
    if (nearest < 100 || !this.scene.environment) {
      this.scene.environment = this.reflections.at(
        this._fromEarth.copy(near.pos).divideScalar(EARTH_R), this._sunDir, near.key, performance.now(), sunFactor,
      );
    }
    aimSun(this.sunLight, near.pos, this._sunDir, near.clearance);
    // The shadow map holds one craft in its own frame (renderOverlay's origin),
    // so it stays good until the craft turns.
    const s = this._shadowOf;
    const q = near.craft.quaternion;
    if (!s || s.key !== near.key || s.q.angleTo(q) > 1e-3 || s.sun.angleTo(this._sunDir) > 1e-3) {
      this._shadowOf = { key: near.key, q: q.clone(), sun: this._sunDir.clone() };
      this._shadowDue = true;
    }
    return near;
  }

  /* ---------------------------- clock ---------------------------- */

  /** The moment being shown, in ms: the wall clock unless a time-lapse is running. */
  simNow() {
    if (this.rate === 1) return Date.now();
    return this.paused ? this._pausedSim : this._anchorSim + (Date.now() - this._anchorReal) * this.rate;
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
    // safeEnd: the loop stops one sample short of each series' end, where
    // the interpolation has nothing beyond to lean on (track.js).
    const ends = playing.map((m) => m.track.safeEnd);
    // An L2 craft is only on the clock while L2 is, so the Sun's ephemeris caps it too.
    if (playing.some((m) => m.l2)) ends.push(this._sunTrack.safeEnd);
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
      this.paused = false;
    } else {
      const w = this.lapseWindow();
      if (!w || w.end - w.start < 2 * 3600000) return false;
      const entering = this.rate === 1;
      const from = entering ? w.start : THREE.MathUtils.clamp(this.simNow(), w.start, w.end);
      this._lapseStart = entering ? w.start : Math.min(this._lapseStart || w.start, from);
      this._lapseEnd = w.end;
      this._anchorSim = from;
      this._pausedSim = from;
      this._anchorReal = Date.now();
      if (entering) this.paused = false;
      this.rate = rate;
    }
    this.update(true);
    this._orientEarth();
    return true;
  }

  /** Pause or resume an active time-lapse without leaving it. */
  setPaused(on) {
    if (this.rate === 1) return;
    if (on && !this.paused) {
      this._pausedSim = this.simNow();
      this.paused = true;
    } else if (!on && this.paused) {
      this._anchorSim = this._pausedSim;
      this._anchorReal = Date.now();
      this.paused = false;
    }
  }

  /** Jump the time-lapse clock to `ms` inside the predicted ephemeris window. */
  seekTime(ms) {
    if (this.rate === 1) return;
    const clamped = THREE.MathUtils.clamp(ms, this._lapseStart, this._lapseEnd);
    this._anchorSim = clamped;
    this._pausedSim = clamped;
    this._anchorReal = Date.now();
    this.update(true);
    this._orientEarth();
  }

  /** The Sun's position (scene units) at `ms`, written into `out`. */
  _sunAt(ms, out) {
    if (!this._sunTrack?.at(ms, out)) out.copy(this._sunFallback ?? out);
    return out;
  }

  /**
   * When the selected Earth orbiter is held off the clock (update), the moment
   * it is held at, which is the one the page names. The Sun, the Moon and the
   * ground below belong to it too: Hubble in December was drawn over the day
   * side of September. Null otherwise.
   */
  _heldMoment() {
    return (this.rate === 1 ? this.markers[this.focus]?.heldAt : null) ?? null;
  }

  /** Move every craft to the clock's moment, and redraw paths when due. */
  update(force = false) {
    // Loop the time-lapse: past the end of the look-ahead, restart from now.
    // If real time itself has passed the look-ahead end, return to live mode.
    if (this.rate !== 1 && !this.paused && this.simNow() > this._lapseEnd) {
      const realNow = Date.now();
      if (realNow >= this._lapseEnd - 60000) {
        this.rate = 1;
        this.paused = false;
        this.onTimeScale?.(1);
      } else {
        this._lapseStart = realNow;
        this._anchorSim = realNow;
        this._anchorReal = realNow;
      }
    }
    const now = this.simNow();
    const lapse = this.rate !== 1;
    const held = this._heldMoment();

    if (this.data) {
      // `_sunVec` places L2 and always goes with the L2 craft; `_sunDir` is the
      // light. They part only while an Earth orbiter is held at its own moment.
      const sun = this._sunAt(now, this._sunTmp ??= new THREE.Vector3());
      this._sunVec.copy(sun);
      // A snapshot that old has no Sun for it either, but where the Sun was on a
      // given date is arithmetic, not a guess.
      if (held != null && !this._sunTrack?.at(held, sun)) sunDirectionEcliptic(new Date(held), sun);
      const dir = sun.normalize();
      if (force || !dir.equals(this._sunDir)) {
        this._sunDir.copy(dir);
        this.earth.userData.setSunDir(dir);
      }
      if (this.l2) {
        this.l2.pos.copy(this._sunVec).multiplyScalar(-this._l2Ratio);
        this.l2.group.position.copy(this.l2.pos);
        this.l2.tag.userData.anchor.copy(this.l2.pos);
        // The axis only shifts as the Sun does: once a minute live, every
        // frame in a time-lapse, when a minute is days.
        // It runs to the Sun of L2's own moment, so it goes while another is shown.
        this.axis.visible = held == null;
        if (force || lapse || Math.abs(now - (this._axisAt ?? 0)) > 60000) {
          this._axisAt = now;
          _axisStart.copy(this._sunVec).setLength(600);
          _axisEnd.copy(this.l2.pos).multiplyScalar(1.45);
          updateThickLine(this.axis, [_axisStart, _axisEnd]);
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
    this._moveMoon(held ?? now, held == null ? sunLive : this._sunCovers(held));
    for (const m of Object.values(this.markers)) {
      _was.copy(m.pos);
      const wasLive = m.live;
      // `live`: on its ephemeris at the clock's moment. `shown`: drawn at all.
      m.live = m.track.at(now, m.pos) && (!m.l2 || sunLive);
      m.shown = m.live;
      // An L2 craft off the clock (the committed seed, or any stale snapshot)
      // stays where its snapshot put it, as the old L2-only view always drew
      // it — at ~1 km/s against 1.5 million km still a fair picture — and its
      // tiles keep the snapshot's own figures. An Earth orbiter waits at the
      // last place its ephemeris gives, and the page dates it (`heldAt`): when
      // it was hidden instead, a snapshot that had run out took the close-up of
      // every Earth orbiter with it. Not in a time-lapse, where a craft
      // standing still among moving ones would mislead.
      m.heldAt = null;
      if (!m.live && this.rate === 1) {
        if (m.snapshot) {
          m.pos.copy(m.snapshot);
        } else {
          // safeEnd: a sample's own position, with a speed that can be trusted.
          m.heldAt = now < m.track.start ? m.track.start : m.track.safeEnd;
          m.track.at(m.heldAt, m.pos);
        }
        m.shown = true;
      }
      m.group.visible = m.shown;
      if (!m.shown) continue;
      // Accumulated until render consumes it, so a jump made outside the
      // render loop — the time-lapse switched off, say — is still followed.
      // Overwriting it per call lost exactly that jump and left the camera
      // staring at the spot the craft had been.
      if (wasLive) m.moved.add(_tmpV.copy(m.pos).sub(_was));

      m.craft.position.copy(m.pos);
      m.marker.position.copy(m.pos);
      m.tag.userData.anchor.copy(m.pos);
      if (m.l2) {
        // Real attitude: shield square-on to the Sun, from this spacecraft.
        orientToSun(m.craft, _tmpV.copy(this._sunVec).sub(m.pos).normalize());
      } else if (m.spec.zenith) {
        orientBoresight(m.craft, _tmpV.copy(m.pos).normalize(), this._sunDir);
      } else {
        // The Sun is effectively at infinity from Earth orbit.
        orientToSun(m.craft, this._sunDir);
      }

      // The followed craft's path is redrawn every frame so the trail stays
      // attached to the model in a close-up; others once a second (a minute at
      // L2, where a minute is ~60 km). In a time-lapse Earth orbiters redraw
      // every frame while L2 full-path resamples throttle to 30 min / 2 h
      // simulated time — and between resamples, the craft-connected endpoints
      // are pinned to m.pos in place so there is never a gap at the model.
      const due = force
        || (m.l2
          ? (lapse
            ? Math.abs(now - m.drawnAt) > (m.key === this.focus ? 1800000 : 2 * 3600000)
            : Math.abs(now - m.drawnAt) > (m.key === this.focus ? 1000 : 60000))
          : (lapse || m.key === this.focus || Math.abs(now - m.drawnAt) > 1000));
      if (!due) {
        if (m.l2 && m.live) this._attachPath(m);
        continue;
      }
      m.drawnAt = now;
      // Off the clock, split the path at the snapshot's own moment instead.
      const { start, end } = m.track;
      this._drawPath(m, m.live ? now : m.heldAt ?? Math.min(Math.max(m.snapshotT || end, start), end));
    }
  }

  /** Keep an L2 craft's throttled trail, glow, prediction, and drop line attached to `m.pos`. */
  _attachPath(m) {
    if (m.trail.visible) pinThickLineEnd(m.trail, 'end', m.pos);
    if (m.glow.visible) pinThickLineEnd(m.glow, 'end', m.pos);
    if (m.ahead.visible) pinThickLineEnd(m.ahead, 'start', m.pos);
    if (m.drop) updateThickLine(m.drop, [m.pos, { x: m.pos.x, y: m.pos.y, z: 0 }]);
  }

  /**
   * Shown only while both its own ephemeris and the Sun's reach the clock: with
   * a Sun from another month its phase would be wrong even in the right place.
   */
  _moveMoon(now, sunLive) {
    const m = this.moon;
    const shown = !!m && sunLive && m.track.at(now, m.pos);
    if (this.moonRing) this.moonRing.line.visible = this.moonRing.tag.userData.marker.shown = !shown;
    if (!m) return;
    m.shown = m.mesh.visible = m.path.visible = shown;
    if (!shown) return;
    m.mesh.userData.place(m.pos, this._sunDir);
    // The path is the same curve all day; only its open end moves.
    if (Math.abs(now - m.drawnAt) > 6 * 3600000) {
      m.drawnAt = now;
      updateThickLine(m.path, m.track.span(now - MOON_LAP_MS / 2, now + MOON_LAP_MS / 2, 220));
      this._dash(m.path, { count: 64 });
    }
  }

  _drawPath(m, now) {
    let behind;
    let front;
    if (m.l2) {
      // Fixed sample counts keep updateThickLine in-place (no LineGeometry
      // allocation/disposal churn as `now` advances through a time-lapse).
      const nB = Math.round(m.samples * 0.55);
      const nF = m.samples - nB;
      behind = m.track.span(m.track.start, now, nB);
      front = m.track.span(now, m.track.end, nF);
    } else {
      // Held at the end of its ephemeris there is no path ahead to draw, so
      // the whole last lap goes behind.
      const back = m.heldAt == null ? 0.55 : 1;
      behind = m.track.span(now - m.periodMs * back, now, Math.round(m.samples * back));
      front = m.track.span(now, now + m.periodMs * 0.45, Math.round(m.samples * 0.45));
    }
    behind.push(m.pos.clone());
    front.unshift(m.pos.clone());
    if (behind.length > 2) {
      updateThickLine(m.trail, behind, gradientColors(behind, m.spec.dim, m.spec.color));
      const colors = gradientColors(behind, 0x000000, m.spec.color);
      const pick = glowIndices(behind.length);
      updateThickLine(m.glow, pick.map((i) => behind[i]), pick.flatMap((i) => [colors[3 * i], colors[3 * i + 1], colors[3 * i + 2]]));
      m.flow?.userData.setPath(behind);
    }
    // The flow sparks ride the trail; hidden with it, or they hang on the old
    // path (or the placeholder at Earth's centre) with no trail under them.
    m.hasTrail = behind.length > 2;
    m.hasAhead = front.length > 2;
    m.trail.visible = m.glow.visible = m.hasTrail;
    if (m.flow) m.flow.visible = m.hasTrail;
    m.ahead.visible = m.hasAhead;
    if (m.hasAhead) {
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

  /**
   * Where `key` is drawn, in km from Earth's centre: at the clock's moment, or
   * at `heldAt(key)` when its ephemeris stops short of that. Null when neither.
   */
  positionKm(key) {
    const m = this.markers[key];
    if (!m?.live && m?.heldAt == null) return null;
    return m.pos.clone().multiplyScalar(KM_PER_UNIT);
  }

  /** The moment (ms) of the position `key` is held at, off the clock; null while it is live or hidden. */
  heldAt(key) {
    const m = this.markers[key];
    if (!m?.shown || m.live) return null;
    return m.heldAt ?? (m.snapshotT || null);
  }

  /** L2 at the clock's moment, km. */
  l2Km() {
    return this.l2 ? this.l2.pos.clone().multiplyScalar(KM_PER_UNIT) : null;
  }

  /** Speed in km/s at the clock's moment, from the Hermite track's analytic derivative. */
  speedKms(key) {
    const m = this.markers[key];
    if (!m?.live && m?.heldAt == null) return null;
    const v = new THREE.Vector3();
    const now = m.heldAt ?? this.simNow();
    if (!m.track.velocityAt(now, v)) return null;
    return v.length() * 1000 * KM_PER_UNIT;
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
      m.targetFocusK = active ? 1 : 0.3;
      m.targetMarkerOp = active ? 1 : 0.45;
      m.targetFlowOp = active ? 1 : 0.2;
      if (REDUCED_MOTION) {
        m.focusK = m.targetFocusK;
        m.markerOp = m.targetMarkerOp;
        m.flowOp = m.targetFlowOp;
        m.marker.material.opacity = m.markerOp;
        if (m.flow) m.flow.userData.material.uniforms.uOpacity.value = m.flowOp;
      }
    }

    if (this.markers[which] && !this._models[which]) this._pickedModel?.();
    // The Sun, and with it each craft's attitude, may belong to another moment
    // now (_heldMoment), and the viewing angle below depends on both.
    this.update();
    this._orientEarth();

    const single = which !== 'all' && this.markers[which]?.shown ? this.markers[which] : null;
    const paths = single ? null : this._pathPoints();
    // Close enough to fill the view with the model, never inside it.
    this.controls.minDistance = single ? single.clearance * 1.25 : 0.03;
    const el = this.canvas.parentElement ?? this.canvas;
    const wide = el.clientWidth > 900;
    const subjects = single
      ? [single.craft]
      : [this.earth, this.l2?.group, ...Object.values(this.markers).filter((m) => m.shown).map((m) => m.trail)];
    const fit = frameObjects(this.camera, this.controls, subjects, {
      // A close-up leaves room around the model for its tag and some sky.
      // On a phone the view is a low banner with the buttons over its top edge.
      padding: single ? (wide ? 1.3 : 1.6) : 1.1,
      radius: single?.clearance,
      // On desktop the left ~30% of the canvas sits under the reading panel.
      xBias: wide ? this.panelShift : 0,
      aspectW: el.clientWidth,
      aspectH: el.clientHeight,
      center: single ? single.pos : null,
    });
    const dir = keepView ? null : single ? this._closeUpDir(single) : this._overviewDir(paths);
    if (fit && !single) {
      const view = dir ?? this.camera.position.clone().sub(this.controls.target).normalize();
      Object.assign(fit, this._fitPaths(paths, view, wide));
    }
    if (fit) {
      this._flyTo(single ? null : fit.center, fit.distance, {
        toDir: dir,
      });
    }
    this._fitKey = `${el.clientWidth}x${el.clientHeight}`;
  }

  /** Points along every path on screen, one list per craft, with Earth and L2. */
  _pathPoints() {
    const lists = Object.values(this.markers).filter((m) => m.shown).map((m) => {
      const at = m.heldAt ?? this.simNow();
      const from = m.l2 ? m.track.start : at - m.periodMs * (m.heldAt == null ? 0.55 : 1);
      const to = m.l2 ? m.track.end : at + m.periodMs * 0.45;
      return { l2: m.l2, points: m.track.span(from, to, 160) };
    });
    return [{ points: [new THREE.Vector3(), ...(this.l2 ? [this.l2.pos.clone()] : [])] }, ...lists];
  }

  /**
   * The whole-system view direction, always from the sunward side so Earth
   * shows its lit face with L2 beyond it. Within that, the angle that opens the
   * L2 orbits widest: their shape against the Sun line changes through the year,
   * and one fixed angle caught them edge-on, folded into hairpins.
   */
  _overviewDir(paths = []) {
    const sun = Math.atan2(this._sunDir.y, this._sunDir.x);
    const loops = paths.filter((p) => p.l2 && p.points.length > 2);
    let best = null;
    for (const off of [40, 30, 50, 60, -30, -40, -50, -60]) {
      for (const lift of [22, 30, 38]) {
        const az = sun + off * Math.PI / 180;
        const el = lift * Math.PI / 180;
        const dir = new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(az) * Math.cos(el), Math.sin(el));
        let score = 0;
        for (const { points } of loops) score += openness(points, dir);
        if (!best || score > best.score + 1e-6) best = { score, dir };
      }
    }
    return best.dir;
  }

  /**
   * The pivot and distance at which every path just fits, seen from `dir`.
   * Fitted to the paths themselves: the bounding sphere of their boxes left
   * them in the middle third of the screen.
   */
  _fitPaths(paths, dir, wide) {
    const right = new THREE.Vector3(0, 0, 1).cross(dir).normalize();
    const up = dir.clone().cross(right);
    // Room for a tag beyond the outermost point. On desktop the pivot sits
    // right of centre, which leaves 0.35 of the width either side of it.
    const tanV = Math.tan(this.camera.fov * Math.PI / 360) * (wide ? 0.76 : 0.74);
    const tanH = Math.tan(this.camera.fov * Math.PI / 360) * this.camera.aspect * (wide ? 0.7 * 0.9 : 0.84);
    let [l, r, b, t, near, far] = [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity, Infinity];
    for (const { points } of paths) {
      for (const p of points) {
        const x = p.dot(right), y = p.dot(up), z = p.dot(dir);
        r = Math.max(r, x + tanH * z); l = Math.max(l, -x + tanH * z);
        t = Math.max(t, y + tanV * z); b = Math.max(b, -y + tanV * z);
        near = Math.max(near, z); far = Math.min(far, z);
      }
    }
    const depth = (near + far) / 2; // pivot in the middle of it all, front to back
    return {
      distance: Math.max((r + l) / (2 * tanH), (t + b) / (2 * tanV)) - depth,
      center: right.multiplyScalar((r - l) / 2).addScaledVector(up, (t - b) / 2).addScaledVector(dir, depth),
    };
  }

  /**
   * L2 telescopes: a three-quarter view from in front of the boresight, above
   * the cold side — the gold mirror on Webb, the open aperture on Roman, with
   * whichever side has more of the Milky Way behind it.
   *
   * Earth orbiters: from the sunlit side (from the shaded side Hubble's foil
   * read as a black cut-out), into the open end, with the solar arrays showing
   * their faces. In low orbit also from above, so the planet fills the
   * background, by day if there is a choice. The Sun and Earth can be any way
   * round, so this scores directions instead of assuming one: a fixed rule
   * caught Hubble's arrays edge-on against empty sky.
   */
  _closeUpDir(m) {
    const { clamp, smoothstep } = THREE.MathUtils;
    const [x, y, z] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
      .map((a) => new THREE.Vector3(...a).applyQuaternion(m.craft.quaternion));
    const behind = (dir) => milkyWayAt(dir.clone().negate());
    if (m.l2) {
      const [ahead, cold, aside] = m.spec.view ?? [0.62, 0.5, 0.6];
      const from = (side) => x.clone().multiplyScalar(ahead)
        .addScaledVector(y, cold).addScaledVector(z, aside * side).normalize();
      return behind(from(1)) >= behind(from(-1)) ? from(1) : from(-1);
    }
    const up = m.pos.clone().normalize();
    const height = m.pos.length() / EARTH_R;
    /** How much daylight there is on the part of Earth behind the craft. */
    const daylight = (dir) => {
      const b = m.pos.dot(dir);
      const disc = b * b - m.pos.lengthSq() + EARTH_R * EARTH_R;
      const ground = m.pos.clone().addScaledVector(dir, -(b - Math.sqrt(Math.max(disc, 0)))).normalize();
      return smoothstep(ground.dot(this._sunDir), -0.1, 0.45);
    };
    let best = null;
    for (const ahead of [0.3, 0.45, 0.6, 0.72]) {
      for (let turn = -80; turn <= 80; turn += 10) {
        const a = turn * Math.PI / 180;
        const across = Math.sqrt(1 - ahead * ahead);
        const dir = x.clone().multiplyScalar(ahead)
          .addScaledVector(y, -Math.cos(a) * across).addScaledVector(z, Math.sin(a) * across);
        const sun = dir.dot(this._sunDir);
        // Too far from the Sun's side the arrays close up; right in front of it
        // everything is flat-lit, and Hubble's open door hides its aperture.
        let score = -((ahead - 0.5) ** 2) - 3 * Math.max(0, 0.38 - sun) - 3 * Math.max(0, sun - 0.66);
        if (height < 3) {
          const above = dir.dot(up);
          score += 0.5 * daylight(dir) - 3 * Math.max(0, 0.34 - above) - 2 * Math.max(0, clamp(above, 0, 1) - 0.6);
        } else score += 0.5 * behind(dir);
        if (!best || score > best.score) best = { score, dir };
      }
    }
    return best.dir;
  }

  /** `target` null means: the focused craft, wherever it is by then. */
  _flyTo(target, distance, { toDir = null } = {}) {
    this._zoom.cancel();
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
      seconds: null, // set from the path's length on the first frame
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
    this.earth.rotation.set(-OBLIQUITY_J2000, 0, earthRotationAngle(new Date(this._heldMoment() ?? this.simNow())));
  }

  resize() {
    const el = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    // Only when something changed: this reallocates every render target, and
    // it is called on each tab switch.
    const sizeKey = `${w}x${h}@${this.renderer.getPixelRatio()}`;
    this._cssW = w;
    this._cssH = h;
    const r = el.getBoundingClientRect();
    this._rect = { left: r.left, top: r.top, width: r.width || w, height: r.height || h };
    if (sizeKey !== this._sizeKey) {
      this._sizeKey = sizeKey;
      this.renderer.setSize(w, h, false);
      this.composer.setSize(w, h);
    }
    this.camera.aspect = w / h;
    // The view offset is in pixels, so it has to be rebuilt on every resize or
    // the framing drifts (and breaks entirely when crossing the mobile bp).
    const shift = w > 900 ? this.panelShift : 0;
    if (shift) this.camera.setViewOffset(w, h, -shift * w, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    fitLineWidths(this._lineMaterials, w, h);
    // The fitted distance depends on aspect. Refit when the width changed or
    // the height moved substantially (ignoring small mobile URL-bar resizes),
    // debounced so a window drag settles before the camera moves.
    if (this._fitKey) {
      const [fw, fh] = this._fitKey.split('x').map(Number);
      if (fw !== w || Math.abs(fh - h) > 140) {
        clearTimeout(this._refit);
        this._refit = setTimeout(() => this.applyFocus(this.focus, { keepView: true }), 150);
      }
    }
    for (const o of [this.stars, ...(this._flows ?? [])]) {
      o.userData.material.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
    }
  }

  /** Render at `ratio` device pixels per CSS pixel (createResolutionGovernor). */
  setPixelRatio(ratio) {
    this.renderer.setPixelRatio(ratio);
    this.composer.setPixelRatio(ratio);
    this.resize();
  }

  /* ---------------------------- frame ---------------------------- */

  render(dt) {
    if (this._lost) return;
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
      const toTarget = f.toTarget ?? follow?.pos ?? f.fromTarget;
      // Out, across, and in again, over five orders of magnitude (zoomPath).
      // Worked out afresh each frame: the craft it is heading for is moving.
      const path = zoomPath(f.fromTarget.distanceTo(toTarget), f.fromDist, f.toDist);
      f.seconds ??= this._intro ? 3.6 : THREE.MathUtils.clamp(0.7 + path.length * 0.125, 0.9, 2.6);
      f.t = Math.min(1, f.t + dt / f.seconds);
      // C2 quintic smootherstep: zero velocity AND zero acceleration at both ends.
      const ft = f.t;
      const e = ft * ft * ft * (ft * (6 * ft - 15) + 10);
      const { along, distance } = path.at(e);
      _flyOffset.copy(this.camera.position).sub(this.controls.target);
      const want = f.userDistance ? _flyOffset.length() : distance;
      this.controls.target.lerpVectors(f.fromTarget, toTarget, along);
      // Swing the viewing angle along the shortest arc (a quaternion slerp; a
      // straight lerp of the vectors collapses when they oppose).
      if (f.toDir) {
        _flyQ.setFromUnitVectors(f.fromDir, f.toDir);
        _flyQSlerp.copy(_flyQId).slerp(_flyQ, e);
        _flyDir.copy(f.fromDir).applyQuaternion(_flyQSlerp);
      } else {
        _flyDir.copy(_flyOffset).normalize();
      }
      this.camera.position.copy(this.controls.target).addScaledVector(_flyDir, want);
      // The intro pace has to survive boot()'s refocus, so it only ends when
      // the first flight lands.
      if (f.t >= 1) { this._fly = null; this._intro = false; }
    }

    // The camera moves here, BEFORE anything that depends on where it is.
    // Labels, marker sizes, the near plane and the occlusion test were all
    // computed against last frame's camera, and with damping that lag showed
    // as labels swimming off their craft while the view turned.
    this._zoom.update(dt);
    // With dt the idle drift runs at one speed; without, twice as fast at 120 Hz.
    this.controls.update(dt);
    // Earth's size for this camera first, then the floor from it. The other
    // way round the floor came from last frame's enlargement: switching from
    // an L2 tab (Earth drawn ~2x) or All orbits (~9x) to Hubble shoved the
    // camera thousands of km out, for good when the flight takes one frame.
    const H = Math.max(1, this.canvas.clientHeight);
    const tanHalf = Math.tan((this.camera.fov * Math.PI) / 360);
    this._fitEarth(H, tanHalf);
    this._keepOutOfEarth();
    this._fitMoon(H, tanHalf);
    this.camera.updateMatrixWorld();
    this._fitDepth();

    // Exposure-adaptive star & Milky Way brightness: dim gently when zoomed
    // close onto Earth's sunlit face, blooming back out toward L2 or night side.
    const camDist = Math.max(1e-6, this.camera.position.length());
    const earthFill = THREE.MathUtils.clamp(this._earthPx / (H * 0.42), 0, 1);
    _camToEarth.copy(this.camera.position).divideScalar(-camDist);
    _camFwd.copy(this.controls.target).sub(this.camera.position).normalize();
    const inView = THREE.MathUtils.smoothstep(_camToEarth.dot(_camFwd), 0.1, 0.75);
    _camDir.copy(this.camera.position).divideScalar(camDist);
    const dayFace = THREE.MathUtils.smoothstep(_camDir.dot(this._sunDir), -0.25, 0.55);
    const targetSky = THREE.MathUtils.lerp(1.0, 0.22, earthFill * inView * dayFace);
    const skyEase = REDUCED_MOTION ? 1 : 1 - Math.exp(-dt * 4.5);
    this._skyBrightness += (targetSky - this._skyBrightness) * skyEase;
    this.stars.userData.setBrightness?.(this._skyBrightness);

    const pulse = 1 + Math.sin(this._t * 1.6) * 0.07;
    const focusEase = REDUCED_MOTION ? 1 : 1 - Math.exp(-dt * 10);
    const drawnR = EARTH_R * this.earthScale;
    const pxPerUnitAtEarth = this._earthPx / drawnR;
    for (const m of Object.values(this.markers)) {
      if (!m.shown) continue;
      // Smoothly ease trail/marker/flow focus opacities over ~0.35 s on tab switches.
      m.focusK += (m.targetFocusK - m.focusK) * focusEase;
      m.markerOp += (m.targetMarkerOp - m.markerOp) * focusEase;
      m.marker.material.opacity = m.markerOp;
      if (m.flow) {
        m.flowOp += (m.targetFlowOp - m.flowOp) * focusEase;
        m.flow.userData.material.uniforms.uOpacity.value = m.flowOp;
      }
      // An Earth orbiter's trail fades once its whole loop is a few dozen
      // pixels round Earth: from far out the four of them summed into one
      // white knot that hid the planet, and showed nothing a marker doesn't.
      // TESS's reaches almost to the Moon, so it lasted longest, and its glow
      // alone drowned Earth in All orbits.
      const zoomK = m.l2 ? 1 : THREE.MathUtils.smoothstep(m.reach * pxPerUnitAtEarth, 14, 300);
      const scaleOp = m.focusK * zoomK;
      const lines = [
        [m.trail, m.hasTrail],
        [m.glow, m.hasTrail],
        [m.ahead, m.hasAhead],
        [m.drop, m.hasDrop],
      ];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i][0];
        if (!l) continue;
        const mat = l.userData.material;
        mat.userData.baseOpacity ??= mat.opacity;
        const op = mat.userData.baseOpacity * scaleOp;
        mat.opacity = op;
        mat.transparent = true;
        // Skip invisible draw calls when zoomed out or faded.
        l.visible = lines[i][1] && op > 0.005;
      }
      if (m.flow) m.flow.visible = m.hasTrail && m.flowOp * zoomK > 0.005;
      const d = this.camera.position.distanceTo(m.pos);
      // Glint shrinks away as the camera closes in, revealing the model.
      const nearK = THREE.MathUtils.smoothstep(d, m.clearance * 12, m.clearance * 60);
      // In low orbit, seen from far out, a full-size marker is bigger than Earth
      // and Hubble's and Fermi's hid it; shrink them to sparks on its edge.
      const crowdK = m.l2 ? 1 : 0.3 + 0.7 * THREE.MathUtils.smoothstep(m.reach * pxPerUnitAtEarth, 14, 130);
      m.marker.scale.setScalar(m.marker.userData.screenSize * d * pulse * nearK * crowdK);
      m.marker.visible = nearK > 0.01;
      // Inside an Earth held at its minimum size, a low-orbit marker would be
      // buried in the globe; draw it over the top instead.
      m.marker.material.depthTest = m.pos.length() > drawnR * 1.01;
      _toCam.copy(this.camera.position).sub(m.pos);
      m.occluded = rayHitsSphere(m.pos, _toCam, drawnR);
    }

    if (this.l2) {
      const d = this.camera.position.distanceTo(this.l2.pos);
      const k = (REDUCED_MOTION ? 1 : 1 + Math.sin(this._t * 1.6) * 0.04) * d;
      this.l2.ring.scale.setScalar(0.022 * k);
      this.l2.ring.lookAt(this.camera.position);
      this.l2.ripple.visible = !REDUCED_MOTION;
      if (!REDUCED_MOTION) {
        const r = (this._t * 0.35) % 1;
        this.l2.ripple.scale.setScalar(0.022 * d * (1 + r * 1.8));
        this.l2.ripple.lookAt(this.camera.position);
        this.l2.ripple.material.opacity = 0.55 * (1 - r);
      }
      this.l2.glow.scale.setScalar(0.06 * d);
      this.l2.clearance = 0.022 * d;
    }

    for (const f of this._flows ?? []) if (f.visible) f.userData.update(this._t);
    this.earth.userData.tick(dt);
    // Earth turns at its real rate on the scene's clock: imperceptible live,
    // a full turn every ~86 s at 1,000x.
    if (this.rate !== 1 || (this._orientAt ?? 0) + 5 < this._t) this._orientEarth();

    this._layoutLabels(H, tanHalf, dt);

    this._bakeReflections?.();
    this.viewLight.position.copy(this.camera.position);
    this.viewLight.target.position.copy(this.controls.target);
    const lit = this._lightModels();
    this.composer.render();
    renderOverlay(this.renderer, this.scene, this.camera, { origin: lit?.pos, shadows: this._shadowDue });
    this._shadowDue = false;
  }

  /**
   * A pivot in low orbit lets the camera swing round underneath the craft and
   * through the planet. Hold it just above the cloud tops instead.
   */
  _keepOutOfEarth() {
    const floor = EARTH_R * this.earthScale * 1.01;
    const p = this.camera.position;
    if (p.lengthSq() >= floor * floor) return;
    p.setLength(floor);
    // controls.update() has already aimed the camera this frame; aim it again
    // from where it now is, or it looks past the pivot until the next frame.
    this.camera.lookAt(this.controls.target);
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

  /** The same rule for the Moon, and whether Earth is in front of it. */
  _fitMoon(H, tanHalf) {
    const m = this.moon;
    if (!m?.shown) return;
    _moonToCam.copy(this.camera.position).sub(m.pos);
    const truePx = (m.radius / (Math.max(1e-6, _moonToCam.length()) * tanHalf)) * (H / 2);
    m.px = Math.max(truePx, MOON_MIN_PX);
    m.mesh.scale.setScalar(m.px / truePx);
    m.occluded = rayHitsSphere(m.pos, _moonToCam, EARTH_R * this.earthScale);
  }

  /**
   * Near plane from the viewing distance, for depth precision from a close-up
   * to the whole system; far plane, sky and Sun from how far the camera is
   * from everything, so all three always lie beyond every body in the scene.
   */
  _fitDepth() {
    const dist = this.camera.position.distanceTo(this.controls.target);
    const reach = this.camera.position.length() + 3200; // L2 halos run ~2,300 units out
    const far = reach * 1.6;
    // Never under 4e-7 of the far plane: below that, 32-bit rounding puts
    // points near the far end past it at random, and close-ups of the small
    // craft had black holes in the sky and missing stars.
    const near = Math.min(Math.max(dist * 0.01, far * 4e-7), 40);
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
   * beside it — whichever doesn't collide with a tag already placed. Slot
   * hysteresis keeps a tag in its current free slot briefly before promoting it
   * back, and smooth easing glides slot changes and fades so tags don't pop
   * nervously while orbiting.
   */
  _layoutLabels(H, tanHalf, dt = 0.016) {
    const cam = this.camera;
    const up = _lblUp.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const rightward = _lblRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
    const rect = this._rect ?? { left: 0, top: 0, width: this._cssW || 1, height: this._cssH || 1 };
    const W = rect.width || 1;
    const p = _lblP;
    const items = [];
    const sides = (px) => ({ up: px, down: px, right: px, left: px });
    // How far a model reaches from its own origin along the screen's axes. Its
    // bounding radius isn't enough: Euclid's tube stands well off-centre, and
    // its tag sat across the opening.
    const extents = (m, pxPerUnit) => {
      m.box.getCenter(_lblMid).applyQuaternion(m.craft.quaternion);
      m.box.getSize(_lblHalf).multiplyScalar(0.5);
      const reach = (dir) => {
        let sum = 0;
        for (let i = 0; i < 3; i++) {
          _lblAxis.set(+(i === 0), +(i === 1), +(i === 2)).applyQuaternion(m.craft.quaternion);
          sum += _lblHalf.getComponent(i) * Math.abs(_lblAxis.dot(dir));
        }
        return sum;
      };
      const ru = reach(up);
      const rr = reach(rightward);
      const cu = _lblMid.dot(up);
      const cr = _lblMid.dot(rightward);
      return {
        up: (ru + cu) * pxPerUnit, down: (ru - cu) * pxPerUnit,
        right: (rr + cr) * pxPerUnit, left: (rr - cr) * pxPerUnit,
      };
    };

    const fadeOut = (l, step) => {
      const st = l.userData._st;
      if (REDUCED_MOTION || !st || st.alpha <= 0.015) {
        if (st) { st.alpha = 0; st.slot = -1; }
        l.visible = false;
        return;
      }
      st.alpha += (0 - st.alpha) * step;
      if (st.alpha <= 0.015) {
        st.alpha = 0;
        st.slot = -1;
        l.visible = false;
        return;
      }
      l.material.opacity = st.alpha;
    };
    const alphaK = REDUCED_MOTION ? 1 : 1 - Math.exp(-dt * 14);
    const posK = REDUCED_MOTION ? 1 : 1 - Math.exp(-dt * 14);

    for (const l of this._labels) {
      const m = l.userData.marker;
      if (m && !m.shown) { fadeOut(l, alphaK); continue; }
      const anchor = l.userData.anchor;
      p.copy(anchor).project(cam);
      if (p.z < -1 || p.z > 1) { fadeOut(l, alphaK); continue; }
      const tier = l.userData.tier ?? (l.userData.key === this.focus ? 'focus' : 'craft');
      // Earth's own tag only once Earth is too small to recognise.
      if (tier === 'earth' && this._earthPx > 40) { fadeOut(l, alphaK); continue; }
      if (tier === 'moon' && m.px > 60) { fadeOut(l, alphaK); continue; }
      const k = { focus: 0.024, craft: 0.0165, l2: 0.018, earth: 0.0155, moon: 0.0155, ring: 0.0145 }[tier];
      const d = cam.position.distanceTo(anchor);
      const pxPerUnit = H / (2 * d * tanHalf);
      const hPx = Math.max(k * H / (2 * tanHalf), TAG_MIN_PX[tier]);
      let alpha = { focus: 1, craft: 0.88, l2: 0.95, earth: 0.8, moon: 0.8, ring: 0.62 }[tier];
      if (l.userData.key && l.userData.key === this._hovered) alpha = 1;
      // Zoomed right onto the selected craft, the model fills the view and the
      // tag would sit on it; fade it out instead.
      if (tier === 'focus') {
        alpha *= THREE.MathUtils.smoothstep(d, l.userData.clearance * 1.6, l.userData.clearance * 3);
      }
      if (m?.occluded) alpha = 0;
      const prio = tier === 'focus' ? 0
        : l.userData.key === this._hovered ? 1
          : tier === 'l2' ? 2 : tier === 'craft' ? 3 + d / 1e6 : tier === 'earth' ? 5 : tier === 'moon' ? 6 : 9;
      items.push({
        l, tier, prio, alpha, d, pxPerUnit, hPx,
        wPx: hPx * (l.userData.aspect ?? 3),
        sx: (p.x + 1) / 2 * W,
        sy: (1 - p.y) / 2 * H,
        // The L2 tag clears the marker's ring, Earth's the globe, a craft tag its model.
        clear: tier === 'earth' ? sides(this._earthPx) : tier === 'moon' ? sides(m.px)
          : tier === 'l2' ? sides((this.l2?.clearance ?? 0) * pxPerUnit)
            : m?.box ? extents(m, pxPerUnit) : sides(0),
      });
    }
    items.sort((a, b) => a.prio - b.prio);

    // Earth's disk is an obstacle from the start: once it is a few pixels
    // across, the tags of everything in low orbit otherwise land on top of it.
    const placed = [];
    // So is whatever the page lays over the canvas: tags used to show in slivers
    // between the cards of the reading panel.
    for (const c of this.covered) {
      placed.push({ x0: c.left - rect.left, x1: c.right - rect.left, y0: c.top - rect.top, y1: c.bottom - rect.top });
    }
    if (this._earthPx < 120) {
      p.set(0, 0, 0).project(cam);
      if (p.z > -1 && p.z < 1) {
        const ex = (p.x + 1) / 2 * W;
        const ey = (1 - p.y) / 2 * H;
        const er = this._earthPx + 2;
        placed.push({ x0: ex - er, x1: ex + er, y0: ey - er, y1: ey + er });
      }
    }
    const hits = (r) => {
      for (let i = 0; i < placed.length; i++) {
        const q = placed[i];
        if (r.x0 < q.x1 + 3 && r.x1 > q.x0 - 3 && r.y0 < q.y1 + 2 && r.y1 > q.y0 - 2) return true;
      }
      return false;
    };
    const boxOf = (it, dx, dy) => ({
      x0: it.sx + dx - it.wPx / 2, x1: it.sx + dx + it.wPx / 2,
      y0: it.sy + dy - it.hPx / 2, y1: it.sy + dy + it.hPx / 2,
    });

    for (const it of items) {
      const { l } = it;
      const st = l.userData._st ??= { slot: -1, dx: 0, dy: 0, alpha: 0, promoteT: 0 };
      if (it.alpha <= 0.01) { fadeOut(l, alphaK); continue; }
      // Centre offset that leaves a few pixels between tag and what it names.
      const off = (px) => Math.max(it.hPx * 0.75, px + it.hPx * 0.5 + 6);
      const step = it.hPx * 1.15;
      const sign = l.userData.below ? 1 : -1; // screen y grows downward
      const first = off(l.userData.below ? it.clear.down : it.clear.up);
      const second = off(l.userData.below ? it.clear.up : it.clear.down);
      const right = it.clear.right + it.wPx / 2 + 8;
      const left = -(it.clear.left + it.wPx / 2 + 8);
      const slots = [
        [0, sign * first], [0, -sign * second],
        [right, 0], [left, 0],
        [0, sign * (first + step)], [0, -sign * (second + step)],
        [right, sign * step], [left, sign * step], [right, -sign * step], [left, -sign * step],
        [0, sign * (first + 2 * step)], [0, -sign * (second + 2 * step)],
      ];

      // Find the best (lowest-index) collision-free slot.
      let bestIdx = -1;
      let bestRect = null;
      for (let i = 0; i < slots.length; i++) {
        const r = boxOf(it, slots[i][0], slots[i][1]);
        if (!hits(r)) { bestIdx = i; bestRect = r; break; }
      }

      // Slot hysteresis: if the previously chosen slot is still free, hold it
      // until a strictly better slot stays clear for >= 0.25 s.
      let chosenIdx = bestIdx;
      let chosenRect = bestRect;
      if (!REDUCED_MOTION && st.slot >= 0 && st.slot < slots.length && st.slot !== bestIdx) {
        const prevRect = boxOf(it, slots[st.slot][0], slots[st.slot][1]);
        if (!hits(prevRect)) {
          if (bestIdx >= 0 && bestIdx < st.slot) {
            st.promoteT += dt;
            if (st.promoteT < 0.25) {
              chosenIdx = st.slot;
              chosenRect = prevRect;
            } else {
              st.promoteT = 0;
            }
          } else {
            st.promoteT = 0;
            chosenIdx = st.slot;
            chosenRect = prevRect;
          }
        } else {
          st.promoteT = 0;
        }
      } else {
        st.promoteT = 0;
      }

      if (chosenIdx < 0) {
        if (it.tier !== 'focus') { fadeOut(l, alphaK); continue; }
        // The focused tag always shows; with nowhere free it takes its first
        // slot — and still claims that space, or tags placed after it land on it.
        chosenIdx = 0;
        chosenRect = boxOf(it, slots[0][0], slots[0][1]);
      }

      const [dx, dy] = slots[chosenIdx];
      placed.push(chosenRect);
      const emerging = st.alpha <= 0.015;
      st.slot = chosenIdx;
      if (REDUCED_MOTION || emerging) {
        st.dx = dx;
        st.dy = dy;
      } else {
        st.dx += (dx - st.dx) * posK;
        st.dy += (dy - st.dy) * posK;
      }
      st.alpha = REDUCED_MOTION ? it.alpha : st.alpha + (it.alpha - st.alpha) * alphaK;
      l.visible = true;
      l.material.opacity = st.alpha;
      const s = it.hPx / it.pxPerUnit; // world height that comes out at hPx
      l.scale.set(s * (l.userData.aspect ?? 3), s, 1);
      l.position.copy(l.userData.anchor)
        .addScaledVector(up, -st.dy / it.pxPerUnit)
        .addScaledVector(rightward, st.dx / it.pxPerUnit);
    }
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    clearTimeout(this._refit);
    clearTimeout(this._idleTimer);
    this.controls.dispose();
    disposeObject(this.scene);
    for (const model of Object.values(this._models)) disposeObject(model);
    this._reflection?.target.dispose();
    this.reflections.dispose();
    this.composer.dispose?.();
    this.renderer.dispose();
  }
}

/** Does the segment from `p` along `d` (to the camera) pass through a sphere at the origin? */
function rayHitsSphere(p, d, r) {
  const len = d.length();
  if (len < 1e-9) return false;
  const b = p.dot(d) / len;
  const c = p.lengthSq() - r * r;
  const disc = b * b - c;
  if (disc < 0) return false;
  const t = -b - Math.sqrt(disc);
  return t > 0 && t < len;
}
