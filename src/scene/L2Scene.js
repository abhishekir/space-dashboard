import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  createSky, createEarth, createGlowSprite, createSpikeSprite, createLabel, renderOverlay,
  MODEL_LAYER, setLayer, makeThickLine, gradientColors, createComposer,
  createSpaceEnvironment, frameObjects, createFlow, earthRotationAngle, OBLIQUITY_J2000,
} from './common.js';
import { createJWST, createRoman, createEuclid, orientToSun, bodyAxes } from './models.js';

/**
 * The Sun–Earth–L2 neighbourhood with both observatories on their real
 * trajectories, from JPL Horizons.
 *
 * Coordinates: Ecliptic of J2000.0, Earth at the origin, kilometres.
 * SCALE maps that to scene units — 1 unit = 100,000 km, so L2 sits ~15 units
 * out and the whole system fits a comfortable camera frustum.
 *
 * Honest about exaggeration: Earth is drawn ~8.6x oversized and the spacecraft
 * are symbolic markers many orders of magnitude too large. At true scale both
 * telescopes would be invisible sub-pixel specks. The *positions and paths*
 * are real; the object sizes are not, and the UI says so.
 */

const KM_PER_UNIT = 100_000;
const SCALE = 1 / KM_PER_UNIT;

const EARTH_RADIUS_KM = 6371;
const EARTH_DRAW_RADIUS = 0.55; // units
export const EARTH_EXAGGERATION = EARTH_DRAW_RADIUS / (EARTH_RADIUS_KM * SCALE);

export const COLORS = {
  jwst: 0xffb347,
  jwstDim: 0x5a3a12,
  roman: 0x4fd1c5,
  romanDim: 0x12403c,
  euclid: 0x6ea8ff,
  euclidDim: 0x162a4a,
  l2: 0xa78bfa,
  sun: 0xfff0c0,
  axis: 0x33405e,
};

const v = (p) => new THREE.Vector3(p.x * SCALE, p.y * SCALE, p.z * SCALE);

/** Moon's mean distance from Earth (km) — a published constant, drawn as a scale ring. */
const MOON_MEAN_DISTANCE_KM = 384_400;

const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;

export class L2Scene {
  constructor(canvas) {
    this.canvas = canvas;
    this.focus = 'both';
    this.disposed = false;
    this._t = 0;

    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, alpha: false, powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 5000);
    // Starts far out so the first framing is a slow fly-in toward the Earth–L2
    // system rather than a cut. Reduced motion skips straight to the framing.
    this.camera.position.set(19, -24, 13).multiplyScalar(REDUCED_MOTION ? 1 : 4.2);
    this._intro = !REDUCED_MOTION;
    // Ecliptic north is +Z in this frame. OrbitControls orbits around camera.up,
    // and with the default +Y the idle drift wobbled on a tilted axis instead
    // of turning around the ecliptic pole. Must be set before the controls.
    this.camera.up.set(0, 0, 1);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.rotateSpeed = 0.5;
    // The usable range runs from a marker filling the view to the whole
    // Earth–L2 system, two and a half orders of magnitude — at the default
    // speed that took dozens of wheel ticks to cross.
    this.controls.zoomSpeed = 1.8;
    // Close enough to see the symbolic marker fill the view when zooming in on
    // a telescope, which is now the orbit pivot.
    this.controls.minDistance = 0.9; // JWST's sunshield is ~1 unit across
    this.controls.maxDistance = 140;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.18;
    // Any interaction stops the idle drift; it resumes after a pause.
    this._idleTimer = null;
    const nudge = () => {
      // A flight in progress keeps gliding the pivot onto the selected craft,
      // but stops dictating distance — otherwise it overwrote every wheel tick
      // until it landed, and zooming during the intro did nothing.
      if (this._fly) { this._fly.userDistance = true; this._fly.toDir = null; }
      this.controls.autoRotate = false;
      clearTimeout(this._idleTimer);
      this._idleTimer = setTimeout(() => { this.controls.autoRotate = true; }, 6000);
    };
    canvas.addEventListener('pointerdown', nudge);
    canvas.addEventListener('wheel', nudge, { passive: true });

    this.scene.environment = createSpaceEnvironment(this.renderer);
    this.scene.environmentIntensity = 0.55;

    const ambient = new THREE.AmbientLight(0xffffff, 0.16);
    ambient.layers.enable(MODEL_LAYER);
    this.scene.add(ambient);
    this.sunLight = new THREE.DirectionalLight(0xfff4e0, 2.4);
    this.sunLight.layers.enable(MODEL_LAYER);
    this.scene.add(this.sunLight);
    // A faint light that follows the camera, models only. Webb's mirror and
    // Roman's barrel face away from the Sun by design, and lit by starlight
    // alone they read as black cut-outs when you orbit round to them.
    this.viewLight = new THREE.DirectionalLight(0xdfe6ff, 1.0);
    this.viewLight.layers.set(MODEL_LAYER);
    this.scene.add(this.viewLight, this.viewLight.target);

    // Stars and Milky Way, oriented to the real galactic plane in this frame.
    this.stars = createSky();
    this.scene.add(this.stars);

    // Real imagery, turned to Earth's actual orientation: tilted by the
    // obliquity into the ecliptic frame and rotated by the Earth Rotation
    // Angle, so the face of Earth shown toward the telescopes is the real one.
    this.earth = createEarth(EARTH_DRAW_RADIUS, {
      atmosphere: 1.2, maxAniso: this.renderer.capabilities.getMaxAnisotropy(),
    });
    this.earth.rotation.order = 'XYZ';
    this._orientEarth();
    this.scene.add(this.earth);

    // The Sun: a white core, a warm corona and a long anamorphic streak. It
    // sits 300 units out along the real Sun vector — far short of 1 AU, which
    // is fine for a light source at effectively infinite distance.
    this.sun = new THREE.Group();
    this.sun.add(createGlowSprite(0xffffff, 7));
    this.sun.add(createGlowSprite(COLORS.sun, 34));
    this.sun.add(createGlowSprite(0xff9a3c, 90));
    const streak = createGlowSprite(0xffd9a0, 1);
    streak.scale.set(260, 3.2, 1);
    streak.material.opacity = 0.55;
    this.sun.add(streak);
    this.scene.add(this.sun);

    this.dynamic = new THREE.Group(); // everything rebuilt on data refresh
    this.scene.add(this.dynamic);

    // Modest bloom: strong bloom on additive sprites erases the geometry under
    // them. Threshold is above the starfield so stars stay crisp points.
    this.composer = createComposer(this.renderer, this.scene, this.camera, {
      strength: 0.52, radius: 0.62, threshold: 0.28,
    });

    this._lineMaterials = [];
    this._labels = [];
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  /** Rebuild all data-driven geometry. Safe to call repeatedly. */
  setData(data) {
    this.data = data;
    this.dynamic.clear();
    this._lineMaterials.length = 0;
    this._labels.length = 0;

    const sunDir = new THREE.Vector3(data.sun.x, data.sun.y, data.sun.z).normalize();
    this.sunLight.position.copy(sunDir).multiplyScalar(400);
    this.sun.position.copy(sunDir).multiplyScalar(300);
    this.earth.userData.setSunDir(sunDir);
    this._sunPos = v(data.sun);
    // Reflections should carry the Sun where it really is.
    this.scene.environment?.dispose();
    this.scene.environment = createSpaceEnvironment(this.renderer, { keyDir: sunDir, keyStrength: 1.6 });

    // First data: choose the viewing angle from the geometry. From the sunward
    // side, 40° off the Sun–Earth line and 24° above the ecliptic, Earth shows
    // its lit face, L2 sits beyond it, and the halo opens into a loop instead
    // of collapsing edge-on. Later refreshes keep whatever angle the user has.
    if (!this._placed) {
      this._placed = true;
      const side = new THREE.Vector3(0, 0, 1).cross(sunDir).normalize();
      const dir = sunDir.clone().multiplyScalar(Math.cos(40 * Math.PI / 180))
        .add(side.multiplyScalar(Math.sin(40 * Math.PI / 180)))
        .setZ(0).normalize();
      dir.multiplyScalar(Math.cos(24 * Math.PI / 180)).setZ(Math.sin(24 * Math.PI / 180));
      const dist = this.camera.position.length();
      this.camera.position.copy(dir.multiplyScalar(dist));
      this.camera.lookAt(0, 0, 0);
    }
    this._flows = [];

    const l2 = v(data.l2);

    // --- Distance rings on the ecliptic -------------------------------------
    // Scale cues: L2 is four times farther than the Moon, which no number on
    // the panel conveys as well. Rings, not a Moon — the snapshot carries no
    // lunar ephemeris, and a Moon at an invented position would be fabricated.
    const ring = (km, label) => {
      const r = km * SCALE;
      const pts = [];
      for (let k = 0; k <= 160; k++) {
        const a = (k / 160) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
      }
      const line = makeThickLine(pts, { color: 0x6b7cae, width: 1, opacity: 0.32, dashed: true });
      line.material.dashSize = r * 0.035;
      line.material.gapSize = r * 0.025;
      this.dynamic.add(line);
      this._lineMaterials.push(line.userData.material);
      // Label on the ring a quarter-turn from the Sun line, clear of L2 and the
      // telescopes, which all sit near the anti-Sun direction.
      const at = sunDir.clone().setZ(0).normalize().multiplyScalar(r)
        .applyAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
      const tag = createLabel(label, { color: '#8b9bc9', size: 26 });
      tag.userData.anchor = at;
      tag.userData.small = true;
      tag.material.opacity = 0.7;
      this.dynamic.add(tag);
      this._labels.push(tag);
    };
    ring(MOON_MEAN_DISTANCE_KM, "Moon's distance · 384,400 km");
    ring(1_000_000, '1 million km');

    // --- Sun–Earth–L2 axis ---------------------------------------------------
    const axis = makeThickLine(
      [sunDir.clone().multiplyScalar(-6), l2.clone().multiplyScalar(1.45)],
      { color: COLORS.axis, width: 1.4, opacity: 0.75, dashed: true },
    );
    this.dynamic.add(axis);
    this._lineMaterials.push(axis.userData.material);

    // --- L2 marker -----------------------------------------------------------
    const l2Group = new THREE.Group();
    l2Group.position.copy(l2);
    const l2Ring = new THREE.Mesh(
      new THREE.RingGeometry(0.58, 0.66, 64),
      new THREE.MeshBasicMaterial({
        color: COLORS.l2, side: THREE.DoubleSide, transparent: true, opacity: 0.85,
      }),
    );
    l2Group.add(l2Ring);
    this.l2Ring = l2Ring;
    // A second, slower ripple ring so L2 reads as a place, not a dot.
    const ripple = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.65, 64),
      new THREE.MeshBasicMaterial({
        color: COLORS.l2, side: THREE.DoubleSide, transparent: true, opacity: 0.5,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    );
    l2Group.add(ripple);
    this.l2Ripple = ripple;
    const l2Glow = createGlowSprite(COLORS.l2, 2.4);
    l2Group.add(l2Glow);
    const l2Label = createLabel('L2', { color: '#c4b5fd', size: 38 });
    l2Label.userData.anchor = l2.clone();
    // Below the marker: JWST orbits close by on screen, and its tag sits above.
    l2Label.userData.below = true;
    l2Group.add(l2Label);
    l2Label.position.set(0, 0, 0); // resolved in render()
    this._labels.push(l2Label);
    this.dynamic.add(l2Group);

    // --- Observatories -------------------------------------------------------
    this.markers = {};
    this.trails = {};

    this._addBody('jwst', data.bodies.jwst, {
      color: COLORS.jwst, dim: COLORS.jwstDim,
      build: createJWST,
      glint: () => createSpikeSprite(COLORS.jwst, 2.6),
      label: 'JWST',
    });

    this._addBody('roman', data.bodies.roman, {
      color: COLORS.roman, dim: COLORS.romanDim,
      build: createRoman,
      label: 'Roman',
    });

    // Older snapshots predate Euclid; the scene simply omits it then.
    if (data.bodies.euclid) {
      this._addBody('euclid', data.bodies.euclid, {
        color: COLORS.euclid, dim: COLORS.euclidDim,
        build: createEuclid,
        label: 'Euclid',
      });
    }

    this.applyFocus(this.focus);
    this.resize(); // refresh LineMaterial resolutions for the new lines
  }

  _addBody(key, body, { color, dim, build, glint, label }) {
    const group = new THREE.Group();
    const pos = v(body.position);
    const arc = body.arc ?? [];

    // Split the arc at the plotted position: the path already flown is solid
    // and brightest at the spacecraft; the predicted path ahead is fainter
    // and dashed. The old single gradient peaked at the arc's far end, which
    // for JWST is three months in the future — the eye went to the wrong place.
    const posT = Date.parse(body.position?.t ?? '');
    const hasTimes = Number.isFinite(posT) && arc.every((p) => Number.isFinite(Date.parse(p.t)));
    const past = hasTimes ? arc.filter((p) => Date.parse(p.t) < posT).map(v) : arc.map(v);
    const ahead = hasTimes ? arc.filter((p) => Date.parse(p.t) > posT).map(v) : [];
    if (hasTimes) { past.push(pos.clone()); ahead.unshift(pos.clone()); }

    const lines = [];
    if (past.length > 1) {
      const trail = makeThickLine(past, {
        colors: gradientColors(past, dim, color),
        width: 3.2,
      });
      group.add(trail);
      this._lineMaterials.push(trail.userData.material);
      lines.push(trail);

      // A wide, faint underlay gives the trail a glow of its own that holds
      // up even where bloom is subtle.
      const glow = makeThickLine(past, {
        colors: gradientColors(past, 0x000000, color),
        width: 11, opacity: 0.16,
      });
      group.add(glow);
      this._lineMaterials.push(glow.userData.material);
      lines.push(glow);

      const flow = createFlow(past, color, { count: 30, period: 10, size: 7 });
      group.add(flow);
      this._flows.push(flow);
      group.userData.flow = flow;
    }
    if (ahead.length > 1) {
      const next = makeThickLine(ahead, { color, width: 1.8, opacity: 0.45, dashed: true });
      next.material.dashSize = 0.35;
      next.material.gapSize = 0.25;
      group.add(next);
      this._lineMaterials.push(next.userData.material);
      lines.push(next);
    }
    this.trails[key] = lines;

    const craft = setLayer(build(), MODEL_LAYER);
    craft.position.copy(pos);
    // Real attitude: shield square-on to the Sun, from this spacecraft.
    orientToSun(craft, this._sunPos.clone().sub(pos).normalize());
    group.add(craft);

    // Kept small: a large additive sprite plus bloom washes the craft out
    // completely, which is what happened in the first pass.
    const glow = glint ? glint() : createGlowSprite(color, 1.1);
    glow.position.copy(pos);
    group.add(glow);
    glow.userData.baseScale = glow.scale.x;

    const tag = createLabel(label, { color: `#${new THREE.Color(color).getHexString()}`, size: 40 });
    tag.userData.anchor = pos.clone();
    tag.position.copy(pos);
    group.add(tag);
    this._labels.push(tag);

    // A thin dashed tie-line to the ecliptic plane makes the 3D offset legible;
    // without it, depth is ambiguous on a flat screen.
    const drop = makeThickLine(
      [pos, new THREE.Vector3(pos.x, pos.y, 0)],
      { color, width: 1, opacity: 0.3, dashed: true },
    );
    group.add(drop);
    this._lineMaterials.push(drop.userData.material);

    // The marker's own extent. Zoomed in to a few times this, the craft fills
    // the view and there is no room left for a tag that doesn't sit on it,
    // so the tag fades out instead (see render).
    tag.userData.clearance = new THREE.Box3().setFromObject(craft).getBoundingSphere(new THREE.Sphere()).radius;

    this.dynamic.add(group);
    this.markers[key] = { group, craft, glow, tag, pos };
  }

  /**
   * 'jwst' | 'roman' | 'both' — dims the other body and reframes the camera.
   * `keepView` (used by resize refits) re-fits distance but leaves the viewing
   * angle alone, so resizing the window doesn't undo the user's orbit.
   */
  applyFocus(which, { keepView = false } = {}) {
    this.focus = which;
    if (!this.markers) return;

    for (const [key, m] of Object.entries(this.markers)) {
      const active = which === 'both' || which === key;
      m.glow.material.opacity = active ? 1 : 0.25;
      // The other body's tag is hidden, not dimmed: at 30% it still collided
      // with L2's tag in the Webb view, and it has its own tab to be read on.
      m.tag.visible = active;
      m.craft.traverse((o) => {
        if (o.material && 'opacity' in o.material) {
          // Only dimmed models go transparent: five stacked transparent
          // sunshield layers sort badly and flicker as the camera moves.
          o.material.userData.baseOpacity ??= o.material.opacity;
          o.material.opacity = active ? o.material.userData.baseOpacity : 0.2;
          o.material.transparent = o.material.opacity < 1;
        }
      });
      for (const line of this.trails[key] ?? []) {
        const mat = line.userData.material;
        mat.userData.baseOpacity ??= mat.opacity;
        mat.opacity = mat.userData.baseOpacity * (active ? 1 : 0.18);
        mat.transparent = true;
      }
      const flow = m.group.userData.flow;
      if (flow) flow.userData.material.uniforms.uOpacity.value = active ? 1 : 0.15;
    }

    // Frame to the actual geometry rather than a guessed distance — the halo
    // arc is ~34 units across and a fixed camera distance cropped it badly.
    // With one telescope selected it becomes the pivot: orbiting and zooming
    // centre on the spacecraft, and the fit reaches out to Earth and L2 for
    // context. (Fitting its whole multi-month trail from that pivot would
    // push the camera so far back the craft became a dot.)
    // Selecting a telescope flies in to a close-up of it, and it becomes the
    // pivot: orbiting and zooming centre on the spacecraft. Zoom out for the
    // Earth–L2 system. With nothing selected, frame everything.
    const single = which !== 'both' && this.markers[which];
    const subjects = single
      ? [single.craft]
      : [this.earth, ...Object.values(this.markers).map((m) => m.group)];

    const el = this.canvas.parentElement ?? this.canvas;
    const wide = el.clientWidth > 900;
    const fit = frameObjects(this.camera, this.controls, subjects, {
      // A close-up leaves room around the model for its tag and some sky.
      padding: single ? 1.5 : 1.18,
      // On desktop the left ~30% of the canvas sits under the reading panel.
      xBias: wide ? 0.15 : 0,
      aspectW: el.clientWidth,
      aspectH: el.clientHeight,
      center: single ? single.pos : null,
    });
    const dir = single && !keepView ? this._closeUpDir(single.pos) : null;
    if (fit) this._flyTo(fit.center, fit.distance, this._intro ? 0.32 : 1.4, dir);
    this._fitKey = `${el.clientWidth}x${el.clientHeight}`;
  }

  _orientEarth() {
    this._orientAt = this._t;
    this.earth.rotation.set(-OBLIQUITY_J2000, 0, earthRotationAngle(new Date()));
  }

  /**
   * Three-quarter view of a spacecraft: from in front of the boresight, above
   * the cold side, and off to one side — the gold mirror on Webb, the open
   * aperture on Roman, with the shield's edge below. In body axes, so it
   * follows the real attitude.
   */
  _closeUpDir(pos) {
    const { x, y, z } = bodyAxes(this._sunPos.clone().sub(pos));
    return x.multiplyScalar(0.62).add(y.multiplyScalar(0.5)).add(z.multiplyScalar(0.6)).normalize();
  }

  _flyTo(target, distance, speed = 1.4, toDir = null) {
    // During the intro, a refocus (boot() calls one straight after setData; a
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
      fromDir: this.camera.position.clone().sub(this.controls.target).normalize(),
      toDir,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
      fromDist: this.camera.position.distanceTo(this.controls.target),
      toDist: distance,
      t: 0,
    };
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
    // The fitted distance depends on aspect, so a fit made for a wide canvas
    // crops the subject once the window narrows. Refit when the size really
    // changed (not on every mobile URL-bar resize event), debounced so a
    // window drag settles before the camera moves.
    if (this._fitKey && this._fitKey !== `${w}x${h}`) {
      clearTimeout(this._refit);
      this._refit = setTimeout(() => this.applyFocus(this.focus, { keepView: true }), 150);
    }
    if (this.stars.userData.material) {
      this.stars.userData.material.uniforms.uPixelRatio.value = Math.min(window.devicePixelRatio, 2);
    }
  }

  render(dt) {
    this._t += dt;

    // Camera flight
    if (this._fly) {
      const f = this._fly;
      f.t = Math.min(1, f.t + dt * f.speed);
      // easeInOutCubic for the long intro, easeOutCubic for refocusing.
      const e = f.speed < 1
        ? (f.t < 0.5 ? 4 * f.t ** 3 : 1 - Math.pow(-2 * f.t + 2, 3) / 2)
        : 1 - Math.pow(1 - f.t, 3);
      const offset = this.camera.position.clone().sub(this.controls.target);
      const want = f.userDistance ? offset.length() : f.fromDist + (f.toDist - f.fromDist) * e;
      this.controls.target.lerpVectors(f.fromTarget, f.toTarget, e);
      // Swing the viewing angle too, along the shortest arc (a quaternion
      // slerp; a straight lerp of the vectors collapses when they oppose).
      let dir = offset.normalize();
      if (f.toDir) {
        const q = new THREE.Quaternion().setFromUnitVectors(f.fromDir, f.toDir);
        dir = f.fromDir.clone().applyQuaternion(new THREE.Quaternion().slerp(q, e));
      }
      this.camera.position.copy(this.controls.target).add(dir.multiplyScalar(want));
      // boot() refocuses right after setData; the intro pace has to survive
      // that, so it only ends when the first flight lands.
      if (f.t >= 1) { this._fly = null; this._intro = false; }
    }

    // Gentle life: pulse the glows and spin the L2 ring to face the camera.
    const pulse = 1 + Math.sin(this._t * 1.6) * 0.07;
    if (this.markers) {
      for (const m of Object.values(this.markers)) {
        // Shrink the glint as the camera closes in, so zooming onto the pivot
        // reveals the marker instead of a screen full of diffraction spikes.
        const near = THREE.MathUtils.smoothstep(this.camera.position.distanceTo(m.pos), 6, 16);
        m.glow.scale.setScalar((m.glow.userData.baseScale ?? 1.1) * pulse * near);
        m.glow.visible = near > 0.01;
      }
    }
    if (this.l2Ring) this.l2Ring.lookAt(this.camera.position);
    if (this.l2Ripple) {
      const k = (this._t * 0.35) % 1;
      this.l2Ripple.lookAt(this.camera.position);
      this.l2Ripple.scale.setScalar(1 + k * 1.8);
      this.l2Ripple.material.opacity = 0.55 * (1 - k);
    }
    for (const f of this._flows ?? []) f.userData.update(this._t);
    this.stars.userData.material.uniforms.uTime.value = this._t;
    this.earth.userData.tick(dt);
    // Earth turns at its real rate — imperceptible live, but correct for
    // whenever the page is opened. Refreshed every few seconds is plenty.
    if ((this._orientAt ?? 0) + 5 < this._t) this._orientEarth();

    // Labels are sprites: keep their on-screen size roughly constant, and lift
    // them clear of the marker by an amount proportional to that size — a fixed
    // world offset puts the text on top of the marker once you zoom out.
    const up = new THREE.Vector3();
    for (const l of this._labels) {
      const anchor = l.userData.anchor;
      const d = this.camera.position.distanceTo(anchor ?? l.getWorldPosition(new THREE.Vector3()));
      // Low floor so a tag stays proportionate when zoomed right onto a craft.
      const s = THREE.MathUtils.clamp(d * (l.userData.small ? 0.016 : 0.022), 0.02, 1.8);
      if (l.userData.clearance) {
        l.material.opacity = THREE.MathUtils.smoothstep(d, l.userData.clearance * 1.6, l.userData.clearance * 3);
      }
      l.scale.set(s * (l.userData.aspect ?? 3), s, 1);
      if (anchor) {
        // Offset along the camera's own up axis so it reads as "above" the
        // marker from any orbit angle.
        // Clear the model itself, not just the anchor point: in a close-up the
        // tag is small and would otherwise sit on top of the spacecraft.
        const lift = Math.max(s * 1.15, (l.userData.clearance ?? 0) + s * 0.6);
        up.set(0, 1, 0).applyQuaternion(this.camera.quaternion)
          .multiplyScalar(lift * (l.userData.below ? -1 : 1));
        l.position.copy(anchor).add(up);
        if (l.parent && l.parent !== this.dynamic) l.parent.worldToLocal(l.position);
      }
    }

    this.controls.update();
    this.composer.render();
    this.viewLight.position.copy(this.camera.position);
    this.viewLight.target.position.copy(this.controls.target);
    renderOverlay(this.renderer, this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener('resize', this._onResize);
    clearTimeout(this._refit);
    clearTimeout(this._idleTimer);
    this.controls.dispose();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) { if (m.map) m.map.dispose(); m.dispose(); }
      }
    });
    this.composer.dispose?.();
    this.renderer.dispose();
  }
}
