import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  attachSmoothZoom, fitLineWidths, createEarth, createGlowSprite, createLabel, renderOverlay, MODEL_LAYER, setLayer,
  makeThickLine, gradientColors, createComposer, createSpaceEnvironment, frameObjects,
  createFlow, sunDirectionEarthFixed, disposeObject, compileShaders,
} from './common.js';
import { createSky, eclipticToEarthFixed, GALACTIC_CENTRE, GALACTIC_POLE } from './sky.js';
import { standing } from './rockets.js';
import { missionsFor } from '../flight/missions.js';
import { FlightScene, vehicleFor } from './flight/FlightScene.js';
import { puffAtlas } from './flight/smoke.js';

/**
 * One scene for every SpaceX vehicle (Falcon 9, Falcon Heavy, Starship), in
 * three modes:
 *   'flight'  — a real mission flown from pad to orbit and back (FlightScene,
 *               which has a scene and camera of its own and borrows this
 *               renderer and composer).
 *   'vehicle' — the selected rocket's model, slowly rotating.
 *   'profile' — Earth with its next launch site and, where the orbit class
 *               fixes it, a computed ground track.
 *
 * IMPORTANT HONESTY NOTE, reflected in the UI: there is no public live
 * telemetry feed for any of these vehicles. A track drawn here is computed
 * from the launch site and an inclination implied by the orbit class, not a
 * downlink — and when the orbit class does not imply one (generic "LEO"), no
 * track is drawn at all. Launch timing and status ARE live (Launch Library 2).
 */

export const SHIP_COLORS = {
  flame: 0xff6b35,
  steel: 0xb8c0cc,
  track: 0xff8c42,
  trackDim: 0x4a2412,
  site: 0x4ade80,
};

const EARTH_R = 4; // scene units
const REDUCED_MOTION = typeof matchMedia === 'function'
  && matchMedia('(prefers-reduced-motion: reduce)').matches;
const DEG = Math.PI / 180;

/** Geographic lat/lon (deg) + altitude (km) -> scene vector. +Z is north. */
function geoDir(latDeg, lonDeg) {
  return geo(latDeg, lonDeg, 0).normalize();
}

function geo(latDeg, lonDeg, altKm = 0) {
  const r = EARTH_R * (1 + altKm / 6371);
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  return new THREE.Vector3(
    r * Math.cos(lat) * Math.cos(lon),
    r * Math.cos(lat) * Math.sin(lon),
    r * Math.sin(lat),
  );
}

/**
 * Ground track of a circular orbit, including Earth's rotation.
 *
 * For argument of latitude u and inclination i:
 *   lat = asin(sin i * sin u)
 *   Δlon = atan2(cos i * sin u, cos u)
 * then subtract Earth's rotation over the elapsed time. Standard spherical
 * geometry — this is a real ground track, not a decorative sine wave.
 */
function groundTrack({
  lat0, lon0, inclinationDeg, revolutions = 1.35, steps = 420,
  periodMin = 90, ascentFraction = 0.06, apogeeKm = 210, descending = false,
}) {
  const i = inclinationDeg * DEG;
  const pts = [];

  // Argument of latitude at the launch site, so the track actually starts there.
  const sinU0 = Math.min(1, Math.max(-1, Math.sin(lat0 * DEG) / Math.sin(i)));
  // Two passes cross the launch latitude: northbound (u0) and southbound
  // (π − u0). Polar and sun-synchronous launches from the US fly the latter.
  const u0 = descending ? Math.PI - Math.asin(sinU0) : Math.asin(sinU0);

  const totalU = revolutions * 2 * Math.PI;
  const earthRateDegPerMin = 360 / (23 * 60 + 56); // sidereal day

  for (let s = 0; s <= steps; s++) {
    const f = s / steps;
    const u = u0 + totalU * f;
    const tMin = periodMin * revolutions * f;

    const lat = Math.asin(Math.sin(i) * Math.sin(u)) / DEG;
    const dLon = Math.atan2(Math.cos(i) * Math.sin(u), Math.cos(u))
      - Math.atan2(Math.cos(i) * Math.sin(u0), Math.cos(u0));
    const lon = lon0 + dLon / DEG - earthRateDegPerMin * tMin;

    // Altitude: ramp up through the ascent phase, then hold.
    const alt = f < ascentFraction
      ? apogeeKm * Math.sin((f / ascentFraction) * (Math.PI / 2))
      : apogeeKm;

    pts.push(geo(lat, lon, alt));
  }
  return pts;
}

/**
 * Bloom threshold per mode, on linear luminance. The vehicle value was first
 * tuned (0.22) for the bare metal stack, whose highlights are narrow; once a
 * sunlit Earth filled the background it bloomed into the same white haze. A sunlit globe filling the frame
 * sits almost entirely above it, so in profile mode the whole disc bloomed into
 * a white haze that buried the ground track. There, only the genuinely hot
 * things — ice glare, the launch pin, the tracer — should glow.
 */
/**
 * How the sky sits behind the standing vehicle: the Galactic Centre above the
 * horizon to the left of the stack, the band climbing past it. The sky is real,
 * its angle here is chosen — this is a model view that places the vehicle
 * nowhere. In the flight profile the sky is turned to the launch time instead.
 */
const SCENIC_SKY = (() => {
  const basis = (centre, pole) => {
    const x = centre.clone().normalize();
    const z = pole.clone().addScaledVector(x, -pole.dot(x)).normalize();
    return new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z);
  };
  const from = basis(GALACTIC_CENTRE, GALACTIC_POLE);
  const to = basis(new THREE.Vector3(-0.62, 0.16, -0.77), new THREE.Vector3(-0.62, 0.55, 0.55));
  return new THREE.Quaternion().setFromRotationMatrix(to.multiply(from.transpose()));
})();

const BLOOM_THRESHOLD = { vehicle: 0.62, profile: 0.6 };
/** In flight the light is physical: sunlit white is about 1.5, an engine tens of times that. */
const FLIGHT_BLOOM = { strength: 0.2, radius: 0.5, threshold: 2.2 };
const _camUp = new THREE.Vector3();
const _sitePos = new THREE.Vector3();

export class RocketScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.mode = 'vehicle';
    /** How far right of centre the flight is framed, to clear the reading panel. */
    this.panelShift = 0.15;
    this._t = 0;
    this._dragging = false;
    this._spinResumeAt = 0;
    this._spinFactor = 1;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    // Soft self-shadowing on the stack: fins, flaps and the hot-staging ring
    // shade the hull, which is most of what makes it read as a solid object.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.05, 3000);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 60;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.35;
    this.controls.addEventListener('start', () => {
      this._dragging = true;
      this._spinResumeAt = Infinity;
    });
    this.controls.addEventListener('end', () => {
      this._dragging = false;
      this._spinResumeAt = this._t + 3;
    });
    this._zoom = attachSmoothZoom(canvas, this.controls, this.camera, () => {
      if (!this._dragging) this._spinResumeAt = this._t + 3;
    });

    // The stack is near-pure metal, so almost all of its shading comes from the
    // environment map, not the lights. Without this it renders as a silhouette.
    // Ground is the bright blue of the Earth backdrop below the stack, so the
    // steel picks up the planet in its reflections rather than dark space.
    const bakeEnvironment = () => {
      this.scene.environment = createSpaceEnvironment(this.renderer, {
        horizon: 0x9ab8de, ground: 0x2f5f9a,
      });
    };
    bakeEnvironment();
    // Drawn on the GPU, so a lost and restored context leaves it empty.
    // Preventing default on webglcontextlost is required for restore to fire.
    this._lost = false;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this._lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this._lost = false;
      bakeEnvironment();
      this.flight?.restore();
    });
    this.scene.environmentIntensity = 1.35;

    // Lights reach both the bloomed scene and the post-bloom model layer. The
    // key and rim were 3.2 and 2.0; with the stack no longer bloomed they
    // only need to light it, not blow out its highlights.
    const ambient = new THREE.AmbientLight(0xffffff, 0.22);
    const key = new THREE.DirectionalLight(0xfff0dd, 2.5);
    this.key = key; // re-aimed at each vehicle's mid-height in _setModel
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -6.5, right: 6.5, top: 6.5, bottom: -6.5, near: 1, far: 40 });
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 3;
    const rim = new THREE.DirectionalLight(0x6ea0ff, 1.3);
    rim.position.set(-8, 2, -6);
    const fill = new THREE.DirectionalLight(0xffffff, 0.6);
    fill.position.set(2, -6, 4);
    for (const l of [ambient, key, rim, fill]) {
      l.layers.enable(MODEL_LAYER);
      this.scene.add(l);
    }
    this.scene.add(key.target);

    this.sky = createSky({ stars: 9000, radius: 700 });
    this.scene.add(this.sky);
    this._skyFlight = new THREE.Quaternion(); // set per launch in setVehicle

    // Vehicle-mode backdrop: real Earth curving away below the stack. Purely
    // scenic — this is a model view, and the copy never places the vehicle.
    this.backdrop = createEarth(140, {
      atmosphere: 1.03, maxAniso: this.renderer.capabilities.getMaxAnisotropy(),
    });
    this.backdrop.position.set(-70, -168, -150);
    this._orientBackdrop(26, -97); // Starbase until a vehicle's data arrives
    // Low sun from the right: a long terminator and city lights on the left.
    this.backdrop.userData.setSunDir(new THREE.Vector3(0.95, 0.38, -0.45).normalize());
    this.scene.add(this.backdrop);

    // --- vehicle mode ---
    this.vehicleKey = 'starship';
    this._setModel('starship', null);

    // --- profile mode ---
    this.globe = new THREE.Group();
    this.globe.visible = false;
    // Earth-fixed +Z north -> world +Y, so north is up on screen and the
    // camera's idle orbit (around +Y) turns about Earth's axis.
    this.globe.rotation.x = -Math.PI / 2;
    this.earth = createEarth(EARTH_R, {
      atmosphere: 1.045, maxAniso: this.renderer.capabilities.getMaxAnisotropy(),
    });
    this.earth.userData.setSunDir(new THREE.Vector3(1, 0.4, 0.3).normalize());
    this.globe.add(this.earth);
    this.scene.add(this.globe);

    this.composer = createComposer(this.renderer, this.scene, this.camera, {
      strength: 0.6, threshold: BLOOM_THRESHOLD.vehicle,
    });
    this._bloom = { strength: 0.6, radius: this.composer.userData.bloom.radius };
    this._lineMaterials = [];
    this._labels = [];
    this.missions = [];
    this.flight = null; // made on first use

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
    this.setMode('vehicle');
  }

  /** Turn the backdrop globe so a launch site sits under the stack, north up. */
  _orientBackdrop(lat, lon) {
    const site = geoDir(lat, lon);
    const underStack = this.backdrop.position.clone().negate().normalize();
    this.backdrop.quaternion.setFromUnitVectors(site, underStack);
    const north = new THREE.Vector3(0, 0, 1).applyQuaternion(this.backdrop.quaternion);
    const wantNorth = new THREE.Vector3(0, 1, 0).projectOnPlane(underStack).normalize();
    const twist = new THREE.Quaternion().setFromUnitVectors(north.projectOnPlane(underStack).normalize(), wantNorth);
    this.backdrop.quaternion.premultiply(twist);
  }

  /**
   * Build the model for a vehicle. Details follow the data: Falcon first
   * stages carry soot in proportion to the booster's real flight count (a
   * first-flight core is clean), and Falcon 9 carries Dragon instead of a
   * fairing when its next flight has a spacecraft stage.
   */
  _setModel(key, rocket) {
    if (this.stack) {
      this.scene.remove(this.stack);
      // Every texture slot: the Starship steel's roughness maps and the grid
      // fins' alpha map were left on the GPU by a map-only dispose.
      disposeObject(this.stack);
    }
    const model = standing(vehicleFor(key, rocket?.next));
    this.stack = setLayer(model, MODEL_LAYER);
    // Open on a three-quarter angle; for Starship that is the bare-steel
    // side, with the tiled windward face turning into view.
    this.stack.rotation.y = 2.6;
    this.stack.visible = this.mode !== 'profile';
    this.scene.add(this.stack);

    // Key light and its shadow camera follow the vehicle's mid-height.
    const mid = new THREE.Vector3(0, (model.userData.totalHeight ?? 10) / 2, 0);
    this.key.target.position.copy(mid);
    this.key.position.copy(mid).add(new THREE.Vector3(6, 9, 8));
    const half = (model.userData.totalHeight ?? 10) * 0.62;
    Object.assign(this.key.shadow.camera, { left: -half, right: half, top: half, bottom: -half });
    this.key.shadow.camera.updateProjectionMatrix();
  }

  /**
   * Inclination implied by the orbit class, or null when it is not implied.
   * LL2 does not publish inclination. Sun-synchronous and polar orbits fix it
   * by definition; a GTO/GEO mission flies due east, so its inclination is
   * the launch latitude. Anything else (plain "LEO", ISS, Starlink shells…)
   * is left undrawn rather than guessed. Starship keeps its original rule:
   * the planned profile flies due east from Starbase.
   */
  static inclinationFor(key, next, lat) {
    const abbrev = (next?.mission?.orbitAbbrev ?? '').toUpperCase();
    if (key === 'starship') return { deg: Math.max(Math.abs(lat) + 0.5, 26.5), basis: 'due east from the launch site' };
    if (abbrev === 'SSO') return { deg: 97.6, basis: 'typical sun-synchronous inclination' };
    if (abbrev === 'PO') return { deg: 90, basis: 'polar orbit' };
    if (['GTO', 'GEO', 'GSO', 'SUB-GTO', 'SUPER-GTO'].includes(abbrev)) {
      return { deg: Math.max(Math.abs(lat) + 0.5, 0.5), basis: 'due east from the launch site, as GTO missions fly' };
    }
    return null;
  }

  /** Select a vehicle and its data (`spacex.json`'s `rockets[key]`). */
  setVehicle(key, rocket, { accent = SHIP_COLORS.track, later = false } = {}) {
    this.vehicleKey = key;
    this.data = rocket;
    this._setModel(key, rocket);
    this.missions = missionsFor(key, rocket);
    this.mission = -1;
    if (this.mode === 'flight' && !later) this.loadMission(0);

    const next = rocket?.next;
    const pad = next?.pad;
    // A site only from a real next flight. The old default (Starbase) pinned
    // "Launch site" on a pad Falcon Heavy never uses, turned the globe to it,
    // and drew Starship a due-east track for a flight that didn't exist.
    this.hasSite = Number.isFinite(pad?.latitude) && Number.isFinite(pad?.longitude);
    const lat = this.hasSite ? pad.latitude : 0;
    const lon = this.hasSite ? pad.longitude : 0;
    // With no site, the backdrop is plain scenery (the view note says so):
    // equator below the stack, north up.
    this._orientBackdrop(lat, this.hasSite ? lon : -30);

    // Clear the previous vehicle's pin, label, tracks and ring — and free them;
    // this runs on every rocket tab switch.
    for (const o of [...this.globe.children]) {
      if (o === this.earth) continue;
      this.globe.remove(o);
      disposeObject(o);
    }
    this._lineMaterials.length = 0;
    this._labels.length = 0;
    this.track = null;
    this.flow = null;
    this.tracer = null;
    this.siteRing = null;
    this._siteDir = null;

    const site = geo(lat, lon, 0);
    if (this.hasSite) {
      const pin = createGlowSprite(SHIP_COLORS.site, 0.7);
      pin.position.copy(site);
      this.globe.add(pin);
      const siteLabel = createLabel(pad?.location ?? 'Launch site', { color: '#86efac', size: 34 });
      siteLabel.userData.anchor = site.clone();
      this.globe.add(siteLabel);
      this._labels.push(siteLabel);
    }

    // Light the globe as it will be at the scheduled launch time: the
    // terminator is real for that moment, and the copy says so.
    const net = Date.parse(next?.net ?? '');
    const at = Number.isFinite(net) ? new Date(net) : new Date();
    this._sunEarthFixed = sunDirectionEarthFixed(at);
    this.earth.userData.setSunDir(this._sunEarthFixed.clone().applyEuler(this.globe.rotation));
    // The stars over the globe are the ones over it at that moment, too.
    this._skyFlight.copy(this.globe.quaternion).multiply(eclipticToEarthFixed(at));

    const inc = this.hasSite ? RocketScene.inclinationFor(key, next, lat) : null;
    this.profileInfo = inc
      ? { ...inc, orbit: next?.mission?.orbit ?? null }
      : { deg: null, orbit: next?.mission?.orbit ?? null, noSite: !this.hasSite };
    // US polar and sun-synchronous launches head south; everything else here
    // flies its ascending pass, eastward.
    const southbound = inc && inc.deg >= 80;
    if (this.hasSite) {
      this._siteDir = geoDir(lat + (southbound ? -10 : 10), lon + (southbound ? -8 : 32)).applyEuler(this.globe.rotation);
    }

    if (inc) {
      const track = groundTrack({
        lat0: lat, lon0: lon, inclinationDeg: inc.deg, revolutions: 1.35, descending: southbound,
      });
      const color = new THREE.Color(accent);
      const line = makeThickLine(track, {
        colors: gradientColors(track, color.clone().multiplyScalar(0.25), color),
        width: 2.8,
      });
      this.globe.add(line);
      this._lineMaterials.push(line.userData.material);
      const glowLine = makeThickLine(track, {
        colors: gradientColors(track, 0x000000, color),
        width: 16, opacity: 0.3, soft: true,
      });
      this.globe.add(glowLine);
      this._lineMaterials.push(glowLine.userData.material);
      this.track = track;

      this.flow = createFlow(track, color, { count: 40, period: 18, size: 6 });
      this.globe.add(this.flow);

      // A travelling marker so the direction of flight is unmistakable.
      this.tracer = createGlowSprite(SHIP_COLORS.flame, 0.55);
      this.globe.add(this.tracer);
    }

    // Launch-site beacon: a ring on the surface that ripples outward.
    if (this.hasSite) this._addSiteRing(site);

    this.resize();
    // Re-frame for the new model or track.
    if (!later) this.setMode(this.mode);
  }

  _addSiteRing(site) {
    this.siteRing = new THREE.Mesh(
      new THREE.RingGeometry(0.06, 0.08, 48),
      new THREE.MeshBasicMaterial({
        color: SHIP_COLORS.site, transparent: true, opacity: 0.8,
        side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    );
    this.siteRing.position.copy(site).multiplyScalar(1.002);
    this.siteRing.lookAt(site.clone().multiplyScalar(2));
    this.globe.add(this.siteRing);
  }

  _flightScene() {
    this.flight ??= new FlightScene(this.renderer, {
      maxAniso: this.renderer.capabilities.getMaxAnisotropy(),
      still: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
  }

  /** Fly one of `missions`, from the start. */
  loadMission(i) {
    const m = this.missions[i];
    if (!m) return;
    this._flightScene();
    this.mission = i;
    // Rendezvous fixes a flight to the Space Station; the feed says so in words.
    const toStation = /space station|\bISS\b/i.test(m.destination ?? '');
    const inclination = toStation ? 51.64
      : RocketScene.inclinationFor(this.vehicleKey, { mission: { orbitAbbrev: m.orbitAbbrev } }, m.pad.latitude)?.deg ?? null;
    this.flight.load(this.vehicleKey, m, { inclination });
    this.resize();
  }

  get flying() { return this.mode === 'flight' && !!this.flight?.flight; }

  setMode(mode) {
    this.mode = mode;
    this._zoom.cancel();
    if (mode === 'flight' && this.mission < 0) this.loadMission(0);
    // Until a mission is loaded there is only the standing vehicle to show.
    const flying = this.flying;
    this.controls.enabled = !flying;
    const pass = this.composer.passes[0], bloom = this.composer.userData.bloom;
    pass.scene = flying ? this.flight.scene : this.scene;
    pass.camera = flying ? this.flight.camera : this.camera;
    Object.assign(bloom, flying ? FLIGHT_BLOOM : this._bloom);
    if (flying) { this.resize(); return; }
    this.renderer.toneMappingExposure = 1;
    const vehicle = mode !== 'profile';
    this.stack.visible = vehicle;
    this.backdrop.visible = vehicle;
    this.globe.visible = !vehicle;
    this.sky.quaternion.copy(vehicle ? SCENIC_SKY : this._skyFlight);
    // The stack turns on its own axis in front of fixed lights and a fixed
    // Earth; orbiting the camera instead would swing the backdrop out of view.
    this.controls.autoRotate = !vehicle && !REDUCED_MOTION;
    this.composer.userData.bloom.threshold = vehicle ? BLOOM_THRESHOLD.vehicle : BLOOM_THRESHOLD.profile;

    const el = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    const wide = w > 900;
    const shift = wide ? this.panelShift : 0;
    if (shift) this.camera.setViewOffset(w, h, -shift * w, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();

    if (vehicle) {
      this._dragging = false;
      this._spinResumeAt = 0;
      this._spinFactor = 1;
      const fit = frameObjects(this.camera, this.controls, [this.stack], {
        padding: 1.22, xBias: shift, aspectW: w, aspectH: h,
      });
      this.controls.minDistance = 3;
      this.controls.maxDistance = 90;
      if (fit) {
        this.controls.target.copy(fit.center);
        // Three-quarter view from slightly above the midpoint.
        this.camera.position.copy(fit.center).add(
          new THREE.Vector3(0.52, 0.30, 0.80).normalize().multiplyScalar(fit.distance),
        );
      }
    } else {
      this.controls.target.set(0, 0, 0);
      this.controls.minDistance = EARTH_R * 1.6;
      this.controls.maxDistance = 60;
      // Far enough back that the globe and the full ground track both fit.
      const fit = frameObjects(this.camera, this.controls, [this.globe], {
        padding: 1.15, xBias: shift, aspectW: w, aspectH: h,
      });
      const dist = fit ? fit.distance : EARTH_R * 3.4;
      // Look down on the first stretch of the track, just east of the pad.
      const dir = (this._siteDir ?? new THREE.Vector3(0.78, -0.52, 0.35)).clone().normalize();
      this.camera.position.copy(dir.multiplyScalar(dist));
    }
    this.controls.update();
    this._fitKey = `${w}x${h}`;
  }

  resize() {
    const el = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    const sizeKey = `${w}x${h}@${this.renderer.getPixelRatio()}`;
    if (sizeKey !== this._sizeKey) { // it reallocates every render target
      this._sizeKey = sizeKey;
      this.renderer.setSize(w, h, false);
      this.composer.setSize(w, h);
    }
    this.camera.aspect = w / h;
    const shift = w > 900 ? this.panelShift : 0;
    if (shift) this.camera.setViewOffset(w, h, -shift * w, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    if (this.flight) {
      const cam = this.flight.camera;
      if (shift) cam.setViewOffset(w, h, -shift * w, 0, w, h);
      else cam.clearViewOffset();
      this.flight.resize(w, h);
    }
    fitLineWidths(this._lineMaterials, w, h);
    for (const o of [this.sky, this.flow]) {
      if (o) o.userData.material.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
    }
    // Same reason as L2Scene.resize: the fit is aspect-dependent.
    if (!this.flying && this._fitKey && this._fitKey !== `${w}x${h}`) {
      clearTimeout(this._refit);
      this._refit = setTimeout(() => this.setMode(this.mode), 150);
    }
  }

  /** Render at `ratio` device pixels per CSS pixel (createResolutionGovernor). */
  setPixelRatio(ratio) {
    this.renderer.setPixelRatio(ratio);
    this.composer.setPixelRatio(ratio);
    this.resize();
  }

  /**
   * Do the first frame's one-off work ahead of the first rocket tab: this scene
   * has its own GL context, so every shader and Earth image starts over, and
   * all at once that froze the switch for a fifth of a second. `pause` resolves
   * when the page has a moment to spare; one thing is done in each.
   */
  async prewarm(pause, vehicle = null, abort = () => false) {
    // Built a piece at a time: all at once is a 190 ms freeze on the page in front.
    if (vehicle) {
      for (const job of [() => puffAtlas(), () => this._flightScene(), () => vehicle()]) {
        await pause();
        if (abort()) return;
        job();
      }
    }
    if (this.mode === 'flight' && this.missions.length) {
      if (!this.flying) {
        await pause();
        if (abort() || this.mode !== 'flight') return;
        this.setMode('flight');
      }
      const f = this.flight;
      await pause();
      if (abort() || !this.flying) return;
      f.seek(0, 0);
      f.update(0);
      await f.compile(this.composer.readBuffer);
      if (abort() || !this.flying) return;
      await this._warmTextures(f.scene, pause, abort);
      if (abort() || !this.flying) return;
      await pause();
      if (abort() || !this.flying) return;
      this.render(0);
      return;
    }
    const { renderer, camera } = this;
    const mask = camera.layers.mask;
    // Shaders depend on where they draw to and which lights they see: the
    // scene goes to the composer's target, the vehicle straight to the canvas.
    renderer.setRenderTarget(this.composer.readBuffer);
    const jobs = [compileShaders(renderer, this.scene, camera)];
    renderer.setRenderTarget(null);
    camera.layers.set(MODEL_LAYER);
    jobs.push(compileShaders(renderer, this.stack, camera, this.scene));
    camera.layers.mask = mask;
    await Promise.all(jobs);
    if (abort()) return;

    await this._warmTextures(this.scene, pause, abort);
    if (abort()) return;
    await pause();
    if (abort()) return;
    this.render(0);
  }

  /** Send a scene's pictures to the GPU one at a time, in moments the page has to spare. */
  async _warmTextures(scene, pause, abort = () => false) {
    const textures = new Set();
    scene.traverse((o) => {
      for (const m of [o.material ?? []].flat()) {
        for (const t of [...Object.values(m), ...Object.values(m.uniforms ?? {}).map((u) => u?.value)]) {
          if (t?.isTexture && !t.isRenderTargetTexture && (t.image?.width || t.image?.length)) textures.add(t);
        }
      }
    });
    for (const t of textures) {
      await pause();
      if (abort()) return;
      this.renderer.initTexture(t);
    }
  }

  render(dt) {
    if (this._lost) return;
    this._t += dt;
    if (this.flying) {
      this.flight.update(dt);
      this.renderer.toneMappingExposure = this.flight.exposure;
      this.composer.render(dt);
      return;
    }

    if (this.mode === 'profile') {
      if (this.track?.length && this.tracer) {
        if (REDUCED_MOTION) {
          this.tracer.position.copy(this.track[0]);
          this.tracer.scale.setScalar(0.55);
        } else {
          // Loop the tracer along the planned track, ~18 s per pass.
          const f = (this._t % 18) / 18;
          // Between points, not at them: a jump every third frame read as stutter.
          const at = f * (this.track.length - 1);
          const idx = Math.floor(at);
          this.tracer.position.lerpVectors(this.track[idx], this.track[Math.min(idx + 1, this.track.length - 1)], at - idx);
          this.tracer.scale.setScalar(0.55 * (1 + Math.sin(this._t * 4) * 0.12));
        }
      }
      if (!REDUCED_MOTION) this.flow?.userData.update(this._t);
      if (this.siteRing) {
        this.siteRing.visible = !REDUCED_MOTION;
        if (!REDUCED_MOTION) {
          const k = (this._t * 0.6) % 1;
          this.siteRing.scale.setScalar(1 + k * 3);
          this.siteRing.material.opacity = 0.85 * (1 - k);
        }
      }
      if (!REDUCED_MOTION) this.earth.userData.tick(dt);
    }
    if (this.mode !== 'profile' && !REDUCED_MOTION) {
      const wantSpin = !this._dragging && this._t >= this._spinResumeAt ? 1 : 0;
      const easeRate = wantSpin ? 2.5 : 14;
      this._spinFactor += (wantSpin - this._spinFactor) * (1 - Math.exp(-dt * easeRate));
      this.stack.rotation.y += dt * 0.14 * this._spinFactor;
      this.backdrop.userData.tick(dt);
    }

    this._zoom.update(dt);
    this.controls.update(dt);
    this.camera.updateMatrixWorld();
    if (this.mode === 'profile') this._layoutLabels();

    this.composer.render();
    renderOverlay(this.renderer, this.scene, this.camera);
  }

  /** Position launch-site labels in profile mode; skipped in vehicle mode where the globe is hidden. */
  _layoutLabels() {
    _camUp.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
    for (const l of this._labels) {
      _sitePos.copy(l.userData.anchor);
      this.globe.localToWorld(_sitePos);
      const d = this.camera.position.distanceTo(_sitePos);
      const s = THREE.MathUtils.clamp(d * 0.02, 0.25, 1.1);
      l.scale.set(s * (l.userData.aspect ?? 3), s, 1);
      // Above the pin on screen, not over it; gone once the site turns past the
      // horizon — labels ignore depth, and this one floated over the far side.
      const height = _sitePos.dot(this.camera.position) / (EARTH_R * EARTH_R) - 1;
      l.material.opacity = THREE.MathUtils.smoothstep(height, 0, 0.35);
      l.visible = l.material.opacity > 0.01;
      l.position.copy(this.globe.worldToLocal(_sitePos.addScaledVector(_camUp, s * 1.15)));
    }
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    clearTimeout(this._refit);
    this.controls.dispose();
    this.flight?.dispose();
    disposeObject(this.scene);
    this.composer.dispose?.();
    this.renderer.dispose();
  }
}
