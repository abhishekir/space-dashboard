import * as THREE from 'three';
import { sunDirectionEarthFixed, disposeObject, compileShaders } from '../common.js';
import { createSky, eclipticToEarthFixed } from '../sky.js';
import { falconVehicle, starshipVehicle } from '../rockets.js';
import {
  EARTH_R, buildFlight, density, pressureRatio, smoothstep, upperAttitude, boosterAttitude, shipAttitude,
} from '../../flight/trajectory.js';
import { chaptersFor, callouts, OPENING } from '../../flight/program.js';
import { createSkyEarth, sunlightAt, siteLook } from './skyEarth.js';
import { createPlume, createNozzleFlames } from './plume.js';
import { createSmoke, padCloud, delugeCloud, trail } from './smoke.js';
import { falconPad, starbasePad, landingZone, droneShip, PLACES } from './sites.js';
import { cargoFor, slotSatellites } from './cargo.js';
import { shotsFor, CAMERAS } from './shots.js';

/**
 * A launch, flown: pad to orbit, payload away, and the stages that come back.
 *
 * Everything on screen is worked out from one number, the mission time, every
 * frame: nothing is carried over from the frame before. That is what lets the
 * viewer drag through the flight in either direction.
 *
 * Metres. The craft being followed is always at the origin, with +X downrange and
 * +Y up *at that craft*, so 32-bit positions stay good to a millimetre near the
 * camera however far round Earth it is. Everything else (the pad, the other
 * stage) is placed relative to it in 64 bits.
 *
 * It shares RocketScene's renderer and composer, and draws everything through the
 * bloom pass: the light runs from starlight to an engine, and the threshold sits
 * between sunlit steel and flame.
 */
const DEG = Math.PI / 180;
const { clamp, lerp } = THREE.MathUtils;
const UP = new THREE.Vector3(0, 1, 0);
const SUN_POWER = 5.2;

/** Open sea with nothing near it, for a splashdown the feed gives no place for. */
const OPEN_SEA = [[-22, 90], [2, -150], [-28, -22], [-30, -105], [25, 165], [-15, -170]];

const unit = (lat, lon) => new THREE.Vector3(
  Math.cos(lat * DEG) * Math.cos(lon * DEG), Math.cos(lat * DEG) * Math.sin(lon * DEG), Math.sin(lat * DEG));

/** Unit heading at a place on Earth, `az` degrees clockwise from north, in Earth-fixed axes. */
function headingAt(lat, lon, az) {
  const p = unit(lat, lon);
  const east = new THREE.Vector3(-Math.sin(lon * DEG), Math.cos(lon * DEG), 0);
  const north = new THREE.Vector3().crossVectors(p, east);
  return north.multiplyScalar(Math.cos(az * DEG)).addScaledVector(east, Math.sin(az * DEG));
}

/** Which way it leaves: from the orbit's inclination, or the coast's usual way when that is not known. */
export function launchHeading(inclination, lat, lon) {
  if (inclination == null) return { deg: lon < -110 ? 180 : 90, known: false };
  const s = clamp(Math.cos(inclination * DEG) / Math.cos(lat * DEG), -1, 1);
  const north = Math.asin(s) / DEG;
  // Polar and sun-synchronous launches from the US go south.
  return { deg: inclination >= 80 ? 180 - north : north, known: true };
}

/** Soot for a booster on its nth flight: none on a first. */
export function sootFor(b) {
  const n = b?.flightNumber ?? 1;
  return n > 1 ? Math.min(1, 0.3 + (n - 1) * 0.06) : 0;
}

/** The vehicle as this launch flies it. `launch`: one of the snapshot's, or a mission from missions.js. */
export function vehicleFor(key, launch, { payload = null } = {}) {
  if (key === 'starship') return starshipVehicle();
  const all = launch?.boosters ?? [];
  const core = all.find((b) => b.type === 'Core') ?? all[0];
  const side = all.find((b) => b.type !== 'Core');
  const heavy = key === 'falconheavy';
  const dragon = payload ? payload === 'dragon' : !heavy && !!launch?.spacecraft;
  return falconVehicle({
    heavy, soot: sootFor(core), sideSoot: sootFor(side ?? core),
    payload: dragon ? 'dragon' : 'fairing',
    cargo: payload && !dragon ? cargoFor(payload) : null,
    // A core with nowhere to land flies without legs or fins.
    coreReturns: !(heavy && core?.landing?.attempt === false),
  });
}

const _m = new THREE.Matrix4(), _basis = new THREE.Matrix4();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _z = new THREE.Vector3(), _v = new THREE.Vector3();
const _at = new THREE.Vector3(), _tail = new THREE.Vector3();
const _up = new THREE.Vector3(), _fwd = new THREE.Vector3(), _across = new THREE.Vector3();
const _sunEF = new THREE.Vector3(), _sunLoc = new THREE.Vector3();
const _qSky = new THREE.Quaternion(), _siteAtHome = new THREE.Vector3(), _seaDir = new THREE.Vector2();
const _mid = new THREE.Vector3(), _ctxAxis = new THREE.Vector3(), _ctxNormal = new THREE.Vector3();
const _ctxMate = new THREE.Vector3(), _freePos = new THREE.Vector3();
const _sunView = new THREE.Vector3(), _firePos = new THREE.Vector3(), _negBack = new THREE.Vector3();
const _viewLook = new THREE.Vector3();

function wrapAngle(a) {
  let d = (a + Math.PI) % (Math.PI * 2);
  if (d < 0) d += Math.PI * 2;
  return d - Math.PI;
}

/** Pure finite-difference angular acceleration (rad/s²) for deterministic, scrubbable RCS jets. */
function angularAccel(fn, t, dt = 0.6) {
  const a0 = fn(t - dt);
  const a1 = fn(t);
  const a2 = fn(t + dt);
  return (wrapAngle(a2 - a1) - wrapAngle(a1 - a0)) / (dt * dt);
}

export class FlightScene {
  constructor(renderer, { maxAniso = 1, still = false } = {}) {
    this.renderer = renderer;
    this.still = still; // the viewer prefers reduced motion: no shake
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.3, 4e5);

    this.stars = createSky({ stars: 9000, radius: 9e4 });
    this.stars.traverse((o) => { o.renderOrder = -100; o.frustumCulled = false; });
    this.scene.add(this.stars);
    this.sky = createSkyEarth({ maxAniso });
    this.sky.userData.uniforms.uSunPower.value = SUN_POWER;
    this.scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.radius = 2.5;
    this.fill = new THREE.HemisphereLight(0xffffff, 0x222222, 1);
    // Enough to see a craft by in Earth's shadow, which the notes own up to.
    this.moon = new THREE.DirectionalLight(0x9fb8ff, 0);
    this.fire = new THREE.PointLight(0xffa860, 0, 0, 2);
    // Warm bounce light off the flame trench & water-deluge steam deck during liftoff.
    this.bounce = new THREE.PointLight(0xffb470, 0, 0, 2);
    this.scene.add(this.sun, this.sun.target, this.fill, this.moon, this.moon.target, this.fire, this.bounce);
    this._partBases = { booster: new THREE.Vector3(), side: new THREE.Vector3(), upper: new THREE.Vector3() };
    this._ctx = {};
    this._viewOut = { look: _viewLook, gap: 0 };

    // What metal reflects: this same sky, baked again as it changes.
    this._pmrem = new THREE.PMREMGenerator(renderer);
    this._around = new THREE.Scene();
    this._around.add(this.sky.userData.twin());
    this._baked = null;

    this._shadowGround = new THREE.Mesh(
      new THREE.PlaneGeometry(1600, 1600).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.5, depthWrite: false }));
    this._shadowGround.receiveShadow = true;
    this._shadowGround.renderOrder = -10;

    this.cameraMode = 'cinematic';
    this.free = { yaw: 0.6, pitch: 0.15, dist: 120 };
    this.chapter = 0;
    this.s = 0;
    this.clock = 0; // seconds of watching, for things that idle
    this.flight = null;
    this.markers = [];
  }

  /* ---------------------------------------------------------------- *
   * Loading a mission
   * ---------------------------------------------------------------- */

  /** `inclination`: degrees, or null when the feed does not fix it. */
  load(key, mission, { inclination = null } = {}) {
    // The old one goes only once the new one has been drawn: a shader nobody is
    // using is thrown away, and building the same ones again took a quarter second.
    this._retire();
    const f = buildFlight(key, mission);
    this.key = key;
    this.flight = f;
    this.chapters = chaptersFor(f);
    this.callouts = callouts(f);
    this.shots = this.chapters.map((ch) => shotsFor(ch, f).sort((a, b) => a[0] - b[0]));
    this.net = Date.parse(mission.net);
    const starship = key === 'starship';
    const heavy = f.heavy;

    const { latitude: lat, longitude: lon } = mission.pad;
    this.heading = launchHeading(inclination, lat, lon);
    this._pad = { p: unit(lat, lon), dir: headingAt(lat, lon, this.heading.deg), look: siteLook(lat, lon), az: this.heading.deg };

    const v = vehicleFor(key, mission, { payload: mission.payload });
    this.vehicle = v;
    this.world = new THREE.Group();
    this.scene.add(this.world);
    // Each stage is placed by itself from here on.
    this.world.add(v.root);

    // --- exhaust ---
    const fuel = starship ? 'methane' : 'kerosene';
    const eb = v.engines.booster, eu = v.engines.upper;
    const plumeOn = (group, y, options) => { const p = createPlume({ fuel, ...options }); p.position.y = y; group.add(p); return p; };
    const flamesOn = (group, e) => {
      const n = createNozzleFlames(e.places, { radius: e.radius, length: e.radius * 5, fuel });
      n.position.y = e.y;
      group.add(n);
      return n;
    };
    const main = starship ? { radius: 5.4, length: 230, power: 1.3, diamonds: 0.35 } : { radius: 1.75, length: 92, power: 1.35, diamonds: 0.2 };
    this.plumes = {
      booster: plumeOn(v.booster, eb.y - 0.05, main),
      upper: plumeOn(v.upper, eu.y - 0.05, starship ? { radius: 3.6, length: 95, power: 1.0 } : { radius: 1.5, length: 34, power: 0.9 }),
      sides: v.sides.map((s) => plumeOn(s, eb.y - 0.05, main)),
    };
    this.flames = { booster: flamesOn(v.booster, eb), upper: flamesOn(v.upper, eu), sides: v.sides.map((s) => flamesOn(s, eb)) };
    const rcsPair = (group, y, r, length, radius) => {
      const pos = createRcsJet({ length, radius });
      pos.position.set(0, y, r);
      pos.rotation.x = Math.PI / 2;
      const neg = createRcsJet({ length, radius });
      neg.position.set(0, y, -r);
      neg.rotation.x = -Math.PI / 2;
      group.add(pos, neg);
      return { pos, neg };
    };
    const rcsLen = starship ? 22 : 11;
    const rcsRad = starship ? 4.4 : 2.3;
    this.rcs = {
      booster: rcsPair(v.booster, v.boosterHeight - (starship ? 5.2 : 2.8), v.radius * 1.02, rcsLen, rcsRad),
      upper: rcsPair(v.upper, (starship ? v.upperHeight - 6.5 : 8.6), v.radius * 0.96, rcsLen * 0.85, rcsRad * 0.85),
      sides: v.sides.map((s) => rcsPair(s, v.sideHeight - 2.6, v.radius * 1.02, rcsLen, rcsRad)),
      dragon: mission.payload === 'dragon' && v.payload
        ? rcsPair(v.payload, 3.2, v.radius * 1.02, 7.5, 1.6)
        : null,
    };
    if (f.ship) {
      this.plasma = createPlume({ radius: 9, length: 90, fuel: 'plasma', power: 1, diamonds: 0 });
      this.world.add(this.plasma);
      this.shock = createShock(v);
      v.upper.add(this.shock);
    }
    this.cone = createVapourCone();
    this.world.add(this.cone);

    // --- places ---
    this.sites = [];
    const pad = starship ? starbasePad() : falconPad({ name: mission.pad.name, crew: mission.payload === 'dragon' });
    this.padSite = this._addSite(pad, { phi: 0, z: 0 });
    this._landing = null;
    if (f.booster) this._landing = this._landingSite(f, mission);
    this._home = null;
    if (f.ship) {
      const tower = mission.shipReturn === 'tower';
      this._home = { tower, site: tower ? this.padSite : null, ...(tower ? this._pad : this._openSea(f.events.shipTouchdown)) };
      if (tower) {
        // It comes in from the west, over land, whatever way it left.
        this._home.dir = headingAt(lat, lon, 90);
        this._home.az = 90;
      }
    }
    this.world.add(this._shadowGround);

    // --- payload out of Starship's side ---
    if (mission.payload === 'starshipStarlinks') {
      this.dispensed = slotSatellites(v.slot);
      v.upper.add(this.dispensed);
    }

    // --- smoke, each cloud fixed to the place it was made ---
    const nozzleAt = (state, base) => (t, out) => { const s = state(t).s; out.set((EARTH_R + s[0]) * Math.sin(s[1]), s[0] + base, 0); return out; };
    const wide = starship ? 17 : heavy ? 12 : 8.5;
    const launchSmoke = [
      ...padCloud({ from: starship ? -2.6 : -2.9, to: starship ? 9 : 7, scale: wide, count: starship ? 900 : 640, trench: pad.trench, height: starship ? 1.1 : 0.8 }),
      ...trail({
        from: 1.2, to: 66, path: nozzleAt(f.stack, pad.mount - (starship ? 60 : 30)), density: (h) => density(h) / 1.225,
        width: wide * 0.9, count: 900, strength: starship ? 0.34 : 0.5, life: 34,
      }),
    ];
    this.smoke = [
      { mesh: createSmoke(launchSmoke, { tint: starship ? [0.92, 0.93, 0.95] : [0.88, 0.87, 0.86], deep: wide * 5 }), site: this.padSite, from: -4, to: 100 },
      {
        mesh: createSmoke(delugeCloud({
          from: -2.0, to: 8.0,
          scale: starship ? 17 : heavy ? 13 : 9.5,
          count: starship ? 400 : heavy ? 320 : 220,
          power: starship ? 1.45 : heavy ? 1.2 : 0.9,
        }), { tint: [0.97, 0.98, 1.0], deep: wide * 4 }),
        site: this.padSite, from: -2.5, to: 44,
      },
    ];
    if (f.booster) {
      const e = f.events;
      const sea = f.landing === 'ship' || f.landing === 'sea';
      const tall = f.landing === 'tower' ? 0.55 : 1;
      // Falcon Heavy's side boosters each land on their own.
      for (const [site, seed] of [[this._landing, 29], [this._second, 37]]) if (site) this.smoke.push({
        mesh: createSmoke(padCloud({
          from: e.touchdown - (starship ? 6 : 3.2), to: e.touchdown + 0.4, scale: (starship ? 7.5 : 3.7) * tall, count: 280, trench: [1, -0.5], seed, height: 0.2, thin: 0.5,
        }), { tint: sea ? [0.95, 0.97, 1] : [0.80, 0.74, 0.65], deep: 20 }),
        site, from: e.touchdown - 8, to: e.touchdown + 60,
      });
    }
    if (f.ship) {
      const e = f.events;
      this.smoke.push({
        mesh: createSmoke(padCloud({
          from: e.shipTouchdown - 5, to: e.shipTouchdown + 0.4, scale: this._home.tower ? 5 : 7, count: 320, trench: [1, -0.5], seed: 31, height: 0.2, thin: 0.5,
        }), { tint: [0.94, 0.95, 0.97], deep: 20 }),
        site: 'home', from: e.shipTouchdown - 6, to: e.shipTouchdown + 60,
      });
    }
    for (const c of this.smoke) { c.group = new THREE.Group(); c.group.add(c.mesh); this.world.add(c.group); }

    this._sides = this.chapters.map((ch) => {
      const craft = ch.craft === 'ship' ? 'ship' : ch.craft === 'booster' ? 'booster' : 'upper';
      return this._frameAt(craft, craft === 'ship' ? ch.t1 : (ch.t0 + ch.t1) / 2).sun.z < -0.05 ? -1 : 1;
    });
    this.seek(0, 0);
    this._baked = null;
  }

  _addSite(built, at) {
    const site = { ...built, ...at, at: new THREE.Vector3() };
    this.world.add(site.group);
    this.sites.push(site);
    return site;
  }

  /** The place the first stage (or the side boosters) comes down. */
  _landingSite(f, mission) {
    const track = f.boosterTrack;
    if (f.landing === 'tower') return this.padSite;
    if (f.landing === 'ship') return Object.assign(this._addSite(droneShip(), { phi: track.landing, z: 0 }), { sea: true });
    if (f.landing === 'sea') return Object.assign(this._addSite({ group: new THREE.Group(), mount: 0, trench: [1, 0], set() {} }, { phi: track.landing, z: 0 }), { sea: true });
    const { latitude: lat, longitude: lon } = mission.pad;
    const places = mission.landingSites.map((n) => PLACES[n.toLowerCase()]).filter(Boolean);
    const across = (p) => {
      const n = (p[0] - lat) * 111200, e = (p[1] - lon) * 111200 * Math.cos(lat * DEG);
      const a = this.heading.deg * DEG;
      return { x: n * Math.cos(a) + e * Math.sin(a), z: e * Math.cos(a) - n * Math.sin(a) };
    };
    const first = this._addSite(landingZone(), { phi: 0, z: 0 });
    // The pad, from the landing zone's point of view.
    if (places[0]) {
      const p = across(places[0]);
      first.padX = -p.x; first.padZ = -p.z;
    }
    if (f.heavy && places[1]) {
      const a = across(places[0]), b = across(places[1]);
      if (Math.hypot(b.x - a.x, b.z - a.z) >= 1) {
        this._second = this._addSite(landingZone(), { phi: (b.x - a.x) / EARTH_R, z: b.z - a.z });
      }
    }
    return first;
  }

  _openSea(t) {
    const sun = sunDirectionEarthFixed(new Date(this.net + t * 1000));
    const best = OPEN_SEA.map(([lat, lon]) => ({ lat, lon, up: unit(lat, lon).dot(sun) }))
      // Mid-morning light rather than overhead.
      .sort((a, b) => Math.abs(a.up - 0.6) - Math.abs(b.up - 0.6))[0];
    return { p: unit(best.lat, best.lon), dir: headingAt(best.lat, best.lon, 90), look: null, az: 90 };
  }

  _retire() {
    if (!this.world) return;
    this._drop();
    this.scene.remove(this.world);
    this.world.remove(this._shadowGround);
    this._old = { world: this.world, frames: 3 };
    this.world = this.vehicle = this.plasma = this.shock = this.dispensed = this._second = this.rcs = null;
    this.flight = null;
  }

  /** Free the mission before this one. Shared pictures come back by themselves if wanted. */
  _drop() {
    if (this._old) disposeObject(this._old.world);
    this._old = null;
  }

  /* ---------------------------------------------------------------- *
   * Where the show is
   * ---------------------------------------------------------------- */

  seek(chapter, s, { discontinuous = false } = {}) {
    const prevChapter = this.chapter;
    const prevT = this.t;
    this.chapter = clamp(chapter, 0, this.chapters.length - 1);
    this.s = clamp(s, 0, this.chapters[this.chapter].length);
    this.t = this.chapters[this.chapter].time(this.s).t;
    // Invalidate baked metal reflections on chapter cuts or explicit discontinuous
    // scrubs/jumps (> 8 s) so steel matches space/re-entry immediately without
    // bypassing the 220 ms cache during fast continuous cinematic coasts.
    if (this.chapter !== prevChapter || !Number.isFinite(prevT) || (discontinuous && Math.abs(this.t - prevT) > 8)) {
      this._baked = null;
    }
  }

  get current() { return this.chapters[this.chapter]; }

  /** Which craft the current chapter is following right now. */
  get craft() {
    const f = this.flight, c = this.current.craft;
    if (c === 'booster') return this.t < f.boosterSep ? 'stack' : 'booster';
    if (c === 'ship') return 'ship';
    return this.t < f.events.sep ? 'stack' : 'upper';
  }

  /** Height, speed and distance of the craft being followed; `known` false where the feed gives no orbit. */
  readout() {
    const f = this.flight, c = this.craft;
    const got = c === 'ship' ? f.ship(this.t) : c === 'booster' ? f.booster(this.t) : f.upper(this.t);
    const [h, phi, vr, vt] = got.s;
    const down = { ship: f.events.shipTouchdown, booster: f.events.touchdown }[c];
    return { t: this.t, craft: c, h, v: this.t >= down ? 0 : Math.hypot(vr, vt), range: Math.abs(phi) * EARTH_R, known: got.known };
  }

  /* ---------------------------------------------------------------- *
   * One frame
   * ---------------------------------------------------------------- */

  update(dt) {
    if (!this.flight) return;
    if (this._old && --this._old.frames <= 0) this._drop();
    this.clock += dt;
    this._layout();
    this._light();
    this._aim();
    this._effects();
    this._reflections();
  }

  /** Place of (h, phi) in the frame of the craft being followed, and how far "up" has turned there. */
  _rel(h, phi, out) {
    const d = phi - this._o.phi;
    const s = Math.sin(d / 2);
    out.set((EARTH_R + h) * Math.sin(d), h - this._o.h - (EARTH_R + h) * 2 * s * s, 0);
    return d;
  }

  /** Stand a stage up: `base` is its tail, `angle` its nose from the horizontal. */
  _stand(group, base, angle, roll = 0) {
    const axis = _a.set(Math.cos(angle), Math.sin(angle), 0);
    const belly = _b.set(Math.sin(angle), -Math.cos(angle), 0);
    _m.makeBasis(_z.set(0, 0, -1), axis, belly);
    group.quaternion.setFromRotationMatrix(_m);
    if (roll) group.rotateY(roll);
    group.position.copy(base);
  }

  /** Tail position for a craft whose weight is `anchor` up it: it turns about that, not its tail. */
  _tail(at, anchor, angle, tilt, out) {
    return out.copy(at).add(_v.set(Math.sin(tilt) * anchor, Math.cos(tilt) * anchor, 0)).addScaledVector(_a.set(Math.cos(angle), Math.sin(angle), 0), -anchor);
  }

  /** Where a craft is over Earth at `t`, which way its own axes point, and where the Sun is from it. */
  _frameAt(craft, t) {
    const f = this.flight;
    const home = craft === 'ship';
    const lead = home ? f.ship(t).s : craft === 'booster' ? f.booster(t).s : f.upper(t).s;
    const place = home ? this._home : this._pad;
    const cos = Math.cos(lead[1]), sin = Math.sin(lead[1]);
    const up = _up.copy(place.p).multiplyScalar(cos).addScaledVector(place.dir, sin);
    const fwd = _fwd.copy(place.p).multiplyScalar(-sin).addScaledVector(place.dir, cos);
    // In orbit Earth turns underneath; going up and coming down, it carries the rocket with it.
    if (!home && t > f.events.seco1) {
      const turn = -7.2921e-5 * (t - f.events.seco1);
      up.applyAxisAngle(_v.set(0, 0, 1), turn);
      fwd.applyAxisAngle(_v.set(0, 0, 1), turn);
    }
    const across = _across.crossVectors(fwd, up);
    const when = new Date(this.net + t * 1000);
    const s = sunDirectionEarthFixed(when, _sunEF);
    const sun = _sunLoc.set(s.dot(fwd), s.dot(up), s.dot(across));
    return { lead, place, up, fwd, across, when, sun };
  }

  _layout() {
    const { flight: f, vehicle: v, t } = this;
    const e = f.events;
    const starship = f.key === 'starship';
    const craft = this.craft;
    const chapter = this.current.id;
    const home = craft === 'ship';

    const { lead, place, up, fwd, across, sun, when } = this._frameAt(craft, t);
    this._o = { h: lead[0], phi: lead[1], v: lead };
    this._toEarth = (this._toEarth ?? new THREE.Matrix3()).set(fwd.x, up.x, across.x, fwd.y, up.y, across.y, fwd.z, up.z, across.z);
    this._sunLocal = sun;
    _basis.makeBasis(fwd, up, across).transpose();
    this.stars.quaternion.setFromRotationMatrix(_basis).multiply(eclipticToEarthFixed(when, _qSky));

    // --- the rocket ---
    const lift = (h, k) => k * (1 - smoothstep(1500, 15000, h));
    const mount = this.padSite.mount;
    const at = _at, tail = _tail;
    const flying = !home;
    const upState = f.upper(t).s;
    const upAngle = upperAttitude(f, t);
    const landed = f.booster ? { pad: (v.feet ?? 0) + 0.16, ship: (v.feet ?? 0) + (this._landing?.mount ?? 0), tower: 0, sea: 0 }[f.landing] : 0;
    this.parts = {};
    v.root.visible = true;

    // First stage: on the stack until it lets go, then its own way.
    const coreSep = e.sep;
    const boosterState = !f.heavy && t >= f.boosterSep ? (f.booster ?? f.spent) : f.heavy && t >= coreSep ? f.spent : null;
    {
      const s = flying ? (boosterState ? boosterState(t).s : upState) : null;
      v.booster.visible = flying;
      if (flying) {
        const tilt = -this._rel(s[0], s[1], at);
        let angle = boosterState && !f.heavy && f.booster ? boosterAttitude(f, t) : boosterState ? this._tumble(t - (f.heavy ? coreSep : f.boosterSep), upperAttitude(f, f.heavy ? coreSep : f.boosterSep)) : upAngle;
        angle += tilt;
        const down = boosterState && f.booster && !f.heavy && t > e.meco + 20;
        at.y += lift(s[0], down ? landed : mount);
        this._tail(at, v.anchor, angle, -tilt, tail);
        if (boosterState) {
          // Pushed clear by springs before anything lights; the sums have both
          // halves coasting together until then.
          const tau = t - (f.heavy ? coreSep : f.boosterSep);
          const push = starship ? 0 : 1.9 * tau * (1 - smoothstep(25, 60, tau));
          tail.addScaledVector(_a.set(Math.cos(upAngle), Math.sin(upAngle), 0), -push);
        }
        this._topple(f, t, e.touchdown, f.landing === 'sea' && !!boosterState, tail, (a) => { angle += a; });
        this._stand(v.booster, tail, angle);
        this.parts.booster = { base: this._partBases.booster.copy(tail), angle, s };
        v.booster.visible = tail.length() < 9e4;
      }
    }

    // Side boosters.
    if (f.heavy) {
      const own = f.booster && t >= f.boosterSep;
      const gone = !own && t >= f.boosterSep;
      const s = own ? f.booster(t).s : upState;
      v.sides.forEach((side, i) => {
        side.visible = flying && !gone;
        if (!side.visible) return;
        const k = side.userData.side;
        if (!own) {
          // Still bolted on: carried along by the core's own placement.
          side.quaternion.copy(v.booster.quaternion);
          side.position.copy(v.booster.position).add(_v.set(k * v.pitch, 0, 0).applyQuaternion(v.booster.quaternion));
          return;
        }
        const tau = t - f.boosterSep;
        const tilt = -this._rel(s[0], s[1], at);
        const angle = boosterAttitude(f, t) + tilt;
        const homeFrom = e.boostbackEnd ?? f.boosterSep + 20;
        at.y += lift(s[0], t > homeFrom ? landed : mount);
        // Two real places to land, or side by side until one is out of the story.
        const apart = this._second ? this._second.z : null;
        const clear = 4.5 * tau + 0.5 * Math.min(tau, 12) ** 2;
        const home_ = smoothstep(homeFrom, e.landingBurnStart - 25, t);
        const z0 = -k * (v.pitch + clear * (1 - home_));
        const z = i === 0 ? lerp(z0, 0, home_) : lerp(z0, apart ?? -k * 900, home_);
        this._tail(at, v.anchor, angle, -tilt, tail);
        tail.z = z;
        if (i === 1 && this._second) tail.x += this._second.phi * EARTH_R * home_;
        this._stand(side, tail, angle, k * 0.5 * smoothstep(2, 14, tau) * (1 - home_));
        side.visible = tail.length() < 9e4 && !(i === 1 && apart == null && t > e.landingBurnStart - 60);
        if (i === 0) this.parts.side = { base: this._partBases.side.copy(tail), angle, s };
      });
      for (const st of v.struts) {
        st.visible = flying && t < f.boosterSep;
        if (!st.visible) continue;
        st.userData.home ??= st.position.clone();
        st.userData.turn ??= st.quaternion.clone();
        st.quaternion.copy(v.booster.quaternion).multiply(st.userData.turn);
        st.position.copy(v.booster.position).add(_v.copy(st.userData.home).applyQuaternion(v.booster.quaternion));
      }
    }

    // Second stage: rides the stack, then flies on, then (Ship) comes home.
    {
      const s = home ? f.ship(t).s : upState;
      const tilt = -this._rel(s[0], s[1], at);
      let angle = (home ? shipAttitude(f, t) : upAngle) + tilt;
      if (home) {
        this._tail(at, v.upperAnchor, angle, -tilt, tail);
        this._topple(f, t, e.shipTouchdown, !this._home.tower, tail, (a) => { angle += a; });
      } else {
        at.y += lift(s[0], mount);
        this._tail(at, v.anchor, angle, -tilt, tail);
        tail.addScaledVector(_a.set(Math.cos(angle), Math.sin(angle), 0), v.upperY);
      }
      this._stand(v.upper, tail, angle);
      v.upper.visible = home || tail.length() < 9e4;
      this.parts.upper = { base: this._partBases.upper.copy(tail), angle, s };
    }

    // --- places on the ground ---
    for (const site of this.sites) {
      let { phi, z } = site;
      let shown = true;
      if (home) shown = site === this._home.site;
      else if (site === this.padSite) {
        // Seen from a landing zone, the launch pad is off to one side.
        if (chapter === 'landing' && this._landing?.padX !== undefined) { phi = this._landing.padX / EARTH_R; z = this._landing.padZ; }
        else if (chapter === 'landing' && f.landing === 'pad') shown = false;
      } else shown = chapter === 'landing';
      const tilt = this._rel(0, phi, at);
      at.z = z;
      site.group.visible = shown && at.length() < 45000;
      site.group.position.copy(at);
      site.group.rotation.z = -tilt;
      // A Falcon pad's tower goes on the side the cameras are not.
      if (site === this.padSite && f.key !== 'starship') site.group.scale.z = this._side();
      site.at.copy(at);
    }
    const focus = home ? this._home : chapter === 'landing' ? this._landing ?? this.padSite : this.padSite;
    this._focus = home ? { mount: this._home.tower ? this.padSite.mount : 0, tower: this._home.tower } : focus;
    this._siteAt = home ? (this._rel(0, 0, _siteAtHome), _siteAtHome) : focus.at;
    this._shadowGround.position.copy(this._siteAt).add(_v.set(0, focus.sea || home ? 0 : 0.2, 0));
    if (f.landing === 'ship' && focus === this._landing) this._shadowGround.position.y -= 0.5;
    this._shadowGround.visible = this._siteAt.length() < 3000;

    const seaAz = place.look ? (place.look.sea - place.az) * DEG : 0;
    this.sky.userData.ground(home || focus.sea ? (this._home?.tower && home ? place.look : null) : place.look, _seaDir.set(Math.cos(seaAz), Math.sin(seaAz)));
    this.sky.userData.place({
      h: lead[0], toEarth: this._toEarth, sun: this._sunLocal, sitePos: this._siteAt,
      strength: 1 - smoothstep(60000, 160000, this._siteAt.length()), clock: this.clock,
    });

    this._pose(craft);
  }

  /** A stage let go for good turns end over end, slowly. */
  _tumble(tau, from) { return from + 0.012 * tau * Math.min(1, tau / 8) * 6; }

  /** Set down on water it stands for a moment, then falls over. */
  _topple(f, t, touchdown, wet, tail, turn) {
    if (!wet || !(t > touchdown)) return;
    const x = t - touchdown;
    tail.y -= 3 * (1 - Math.exp(-x));
    turn(-Math.min(1.45, 0.0045 * Math.max(0, x - 0.8) ** 2.6));
  }

  /** Legs, fins, flaps, fairing, payload, doors. */
  _pose(craft) {
    const { flight: f, vehicle: v, t } = this;
    const e = f.events;
    const burn = this.burn = this._burns();
    const chapter = this.current.id;
    const falling = f.booster && craft === 'booster' && t > f.boosterSep;
    const fins = f.booster ? smoothstep(f.boosterSep + 6, f.boosterSep + 13, t) : 0;
    const legs = f.booster && (f.landing === 'pad' || f.landing === 'ship') ? smoothstep(e.touchdown - 7.5, e.touchdown - 3.2, t) : 0;
    const steer = falling ? 0.16 * Math.sin(t * 1.7) * smoothstep(e.landingBurnStart - 90, e.landingBurnStart - 40, t) * (1 - smoothstep(e.touchdown - 5, e.touchdown, t)) : 0;
    const home = craft === 'ship';
    const inAir = home ? smoothstep(e.reentry, e.reentry + 120, t) : 0;
    const flip = home ? smoothstep(e.shipBurnStart - 1.5, e.shipBurnStart + 1.5, t) : 0;
    const work = home ? 0.16 * Math.sin(t * 1.3) * inAir * (1 - flip) : 0;
    this.heat = home ? this._heating() : 0;
    const opened = chapter === 'deploy' ? smoothstep(e.deploy - 9, e.deploy - 3, t) : 0;
    v.pose({
      legs, fins, steer,
      core: { fins: 0, legs: 0 },
      nose: chapter === 'deploy' || chapter === 'orbit' ? smoothstep((e.deploy ?? Infinity) + 20, (e.deploy ?? Infinity) + 60, t) : 0,
      flapsAft: home ? lerp(0.35, 0.55, inAir) + work + (flip ? lerp(0, 0.5, flip) : 0) : 0.0,
      flapsFore: home ? lerp(0.35, 0.6, inAir) - work + lerp(0, -0.5, flip) : 0.0,
      boosterHeat: burn.booster.heat, upperHeat: burn.upper.heat, sideHeat: burn.sides.heat,
      tileHeat: this.heat * 15, door: opened,
    });

    // Fairing halves: blown apart, and left behind by a stage still speeding up.
    const tau = t - (e.fairing ?? Infinity);
    for (const half of v.fairing) {
      const k = half.userData.side;
      half.userData.y ??= half.position.y;
      half.visible = tau < 26;
      const x = Math.max(0, tau);
      half.position.set(k * (3.4 * x), half.userData.y + 1.0 * x - 0.5 * 4.6 * Math.max(0, x - 0.25) ** 2, 0);
      half.rotation.set(0, 0, -k * Math.min(2.8, 0.2 * x + 0.05 * x * x));
    }
    if (v.payload?.userData.release) {
      v.payload.userData.release(t - (e.deploy ?? Infinity));
    } else if (v.payload) {
      const inner = v.payload.children[0];
      if (inner?.userData.release) inner.userData.release(t - (e.deploy ?? Infinity));
      else v.payload.position.y = 9.2 + 0.6 * Math.max(0, t - (e.deploy ?? Infinity)); // Dragon
    }
    if (this.dispensed) {
      this.dispensed.visible = chapter === 'deploy' && t > e.deploy - 8;
      if (this.dispensed.visible) this.dispensed.userData.release(t - e.deploy);
    }
    for (const s of this.sites) {
      if (!s.group.visible) continue;
      s.set(this._siteState(s, craft));
    }
  }

  _siteState(site, craft) {
    const { flight: f, t } = this;
    const e = f.events;
    if (site !== this.padSite || f.key !== 'starship') return { t };
    // The arms: wide open, then closed round a stage as it stops between them.
    if (craft === 'ship') return { t, armsY: 62 + 37, open: 1 - smoothstep(e.shipTouchdown - 3.6, e.shipTouchdown - 0.2, t) };
    if (this.current.id === 'landing' && f.landing === 'tower') return { t, armsY: 24 + 63, open: 1 - smoothstep(e.touchdown - 3.6, e.touchdown - 0.2, t) };
    return { t, armsY: 96, open: 1, fuelling: t < 60 };
  }

  /** What is burning now, 0–1, how many nozzles, and how hot they have got. */
  _burns() {
    const { flight: f, t } = this;
    const e = f.events;
    const starship = f.key === 'starship';
    const span = (a, b, rise = 0.35, fall = 0.45) => (Number.isFinite(a) && Number.isFinite(b) ? smoothstep(a, a + rise, t) * (1 - smoothstep(b - 0.05, b + fall, t)) : 0);
    const hot = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? smoothstep(a, a + 6, t) * (1 - smoothstep(b, b + 26, t)) : 0);
    const home = this.craft === 'ship';
    const all = starship ? 33 : 9;
    const off = { on: 0, count: all, size: 1, heat: 0 };
    const up = (until) => ({ on: smoothstep(-2.7, -1.1, t) * (1 - smoothstep(until - 0.05, until + 0.5, t)), count: all, size: 1, heat: hot(-2, until) });

    // A first stage on its way down: a few engines, fewer at the end.
    const back = () => {
      const some = starship ? { count: 13, size: 0.6 } : { count: 3, size: 0.55 };
      const few = starship ? { count: 3, size: 0.33 } : { count: 1, size: 0.36 };
      const bb = f.landing === 'ship' ? 0 : span(e.boostbackStart, e.boostbackEnd);
      const en = f.boosterTrack.hasEntry ? span(e.entryBurnStart, e.entryBurnEnd) : 0;
      const ld = span(e.landingBurnStart, e.touchdown, 0.5, 0.25);
      const last = starship ? t > e.landingBurnStart + (e.touchdown - e.landingBurnStart) * 0.42 : true;
      return { on: Math.max(bb, en, ld), ...(ld > 0 && last ? few : some), heat: Math.max(hot(e.boostbackStart, e.boostbackEnd), hot(e.entryBurnStart, e.entryBurnEnd), hot(e.landingBurnStart, e.touchdown)) * 0.8 };
    };

    let booster = off, sides = off;
    if (!home) {
      if (f.heavy) {
        booster = t < e.sep ? up(e.meco) : off;
        sides = t < f.boosterSep ? up(e.beco) : f.booster ? back() : off;
      } else if (t < f.boosterSep) {
        booster = up(e.meco);
        // Super Heavy keeps its middle engines lit through the parting.
        if (starship && t > e.meco - 0.4) {
          const keep = smoothstep(e.meco - 0.4, e.meco + 0.2, t);
          booster = { on: lerp(booster.on, 0.55, keep), count: keep > 0.5 ? 3 : 33, size: lerp(1, 0.33, keep), heat: 0.7 };
        }
      } else if (f.booster) booster = back();
    }

    const u = [[f.ignition, e.seco1], [e.ses2, e.seco2], [e.ses3, e.seco3]];
    const homeward = home ? [[e.deorbitStart, e.deorbitEnd], [e.shipBurnStart, e.shipTouchdown]] : u;
    const upper = {
      on: Math.max(...homeward.map(([a, b]) => span(a, b, 0.5, 0.35))),
      heat: Math.max(...homeward.map(([a, b]) => hot(a, b))),
      count: starship ? 6 : 1, size: 1,
    };
    if (home) {
      const landing = t > e.shipBurnStart - 1;
      const last = t > e.shipBurnStart + (e.shipTouchdown - e.shipBurnStart) * 0.6;
      Object.assign(upper, landing ? { count: 3, size: last ? 0.3 : 0.42 } : { count: 3, size: 0.42 });
    }
    return { booster, sides, upper };
  }

  /** How hard the air is heating a returning ship, 0–1: density^½ · speed³. */
  _heating() {
    const s = this.flight.ship(this.t).s;
    const v = Math.hypot(s[2], s[3]);
    const q = Math.sqrt(density(s[0])) * (v / 7600) ** 3;
    return clamp((q / 0.0125) ** 0.8, 0, 1);
  }

  /* ---------------------------------------------------------------- *
   * Light
   * ---------------------------------------------------------------- */

  _light() {
    const { t } = this;
    const h = this._o.h, sun = this._sunLocal;
    const c = this._sunColour = sunlightAt(h / 1000, sun.y, this._sunColour);
    const day = Math.max(...c);
    this.sun.color.setRGB(c[0], c[1], c[2]);
    this.sun.intensity = SUN_POWER;
    const L = this._length();
    const mid = this._middle();
    this.sun.target.position.copy(mid);
    this.sun.position.copy(mid).addScaledVector(sun, 600);
    const near = this._siteAt.length() < 2500;
    const half = L * (near ? 0.95 : 0.6);
    const cam = this.sun.shadow.camera;
    if (Math.abs(cam.right - half) > 0.5) {
      Object.assign(cam, { left: -half, right: half, top: half, bottom: -half, near: 100, far: 1100 });
      cam.updateProjectionMatrix();
      this.sun.shadow.normalBias = half * 0.0011;
    }
    this.sun.castShadow = day > 0.01;

    // Light from the sky and off the ground.
    const thick = Math.exp(-h / 9000);
    const lit = clamp(sun.y * 3 + 0.35, 0, 1);
    this.fill.color.setRGB(0.32, 0.5, 0.85).multiplyScalar(lerp(0.05, 0.75, thick) * lit).addScalar(0.02);
    this.fill.groundColor.setRGB(0.42, 0.47, 0.5).multiplyScalar(lerp(0.34, 0.3, thick) * lit).addScalar(0.012);
    this.fill.intensity = 1.0;
    // In the dark: floodlights at a pad, and a stand-in for moonlight everywhere else.
    const dark = 1 - smoothstep(0.0, 0.35, day);
    const low = near ? 1 - smoothstep(150, 900, h) : 0;
    this.moon.intensity = dark * lerp(1.15, 1.9, low);
    this.moon.color.setRGB(lerp(0.62, 1, low), lerp(0.74, 0.95, low), lerp(1, 0.86, low));
    this.moon.target.position.copy(mid);
    // Up high it comes from over the camera's shoulder: in Earth's shadow the
    // side that shows is otherwise as likely as not the black one.
    _a.copy(this.camera.position).sub(mid).normalize().multiplyScalar(420);
    _v.set(-260, 320, 420 * this._side()).multiplyScalar(0.45).add(_a);
    this.moon.position.copy(mid).add(_v.lerp(_b.set(-260, 90, 420 * this._side()), low));

    // Engines.
    const f = this.flight;
    const lead = this._leadBurn();
    const starship = f.key === 'starship';
    const flick = 1 + 0.1 * Math.sin(t * 53) * Math.sin(t * 37);
    const power = lead.on * (0.35 + 0.65 * lead.size) * flick;
    const reach = (starship ? 14 : 7);
    const g = lead.group;
    this.fire.position.set(0, lead.y - reach, 0).applyQuaternion(g.quaternion).add(g.position);
    this.fire.color.setRGB(...(starship ? [0.95, 0.72, 0.95] : [1, 0.62, 0.3]));
    this.fire.intensity = power * (starship ? 11000 : 2100) * lerp(0.1, 1, thick);
    // Liftoff pad bounce-light off the deluge steam deck & flame trench (T−2 s to T+8 s).
    const padWindow = near && this.craft === 'stack'
      ? smoothstep(-2.4, -0.5, t) * (1 - smoothstep(4.5, 9.2, t)) * lead.on
      : 0;
    this.bounce.position.set(this._siteAt.x, this._siteAt.y + (starship ? 10 : 5), this._siteAt.z);
    this.bounce.color.setRGB(1, starship ? 0.72 : 0.66, starship ? 0.56 : 0.36);
    this.bounce.intensity = padWindow * (starship ? 15000 : f.heavy ? 5200 : 2400) * flick;
    const lamp = near ? power * (starship ? 26 : 4.2) * (1 + 0.55 * padWindow) : 0;
    this.sky.userData.glow(this.fire.position, lamp * 1.0, lamp * (starship ? 0.72 : 0.6), lamp * (starship ? 0.9 : 0.3));

    // The camera's iris: open at dawn, closed a little under a high Sun.
    const bright = day * clamp(Math.max(sun.y, 0.12) + (1 - thick) * 0.5, 0, 1);
    this.exposure = lerp(1.9, 0.92, smoothstep(0, 0.55, bright)) * (1 - 0.18 * this._leadBurn().on * low);

    // Stars show only against a dark exposure: a sunlit craft in frame hides most of them.
    this.sky.userData.uniforms.uStars.value = lerp(1, 0.42, day);
  }

  _leadBurn() {
    const v = this.vehicle, c = this.craft;
    if (c === 'upper' || c === 'ship') return { ...this.burn.upper, group: v.upper, y: v.engines.upper.y };
    if (this.flight.heavy && c === 'booster') return { ...this.burn.sides, group: v.sides[0], y: v.engines.booster.y };
    return { ...this.burn.booster, group: v.booster, y: v.engines.booster.y };
  }

  /** The sunlit side of the flight plane, fixed for a whole chapter or a camera would jump across it. */
  _side() { return this._sides[this.chapter]; }

  _length() {
    const v = this.vehicle, c = this.craft;
    if (c === 'stack') return v.height;
    if (c === 'booster') return this.flight.heavy ? v.sideHeight : v.boosterHeight;
    // The upper stage without its fairing is shorter to frame.
    return this.flight.key === 'starship' ? v.upperHeight : this.t > (this.flight.events.fairing ?? Infinity) + 4 ? 9.2 + (this.vehicle.payload ? 5.5 : 0) + 5 : v.upperHeight + 4;
  }

  _middle(out = _mid) {
    const p = this._leadPart();
    const falcon = this.craft === 'upper' && this.flight.key !== 'starship';
    const L = this._length() - (falcon ? 10 : 0);
    return out.set(Math.cos(p.angle), Math.sin(p.angle), 0).multiplyScalar(L / 2).add(p.base);
  }

  _leadPart() {
    const c = this.craft;
    if (c === 'upper' || c === 'ship') return this.parts.upper;
    if (c === 'booster' && this.flight.heavy) return this.parts.side;
    return this.parts.booster;
  }

  /* ---------------------------------------------------------------- *
   * Cameras
   * ---------------------------------------------------------------- */

  _context() {
    const p = this._leadPart();
    const v = this.vehicle;
    const starship = this.flight.key === 'starship';
    const mid = this._middle(_mid);
    const hasMate = this._second
      && Math.hypot(this._second.phi * EARTH_R, this._second.z) >= 1
      && Math.hypot(this._second.phi * EARTH_R, this._second.z) < 900
      && this.craft === 'booster' && v.sides[1]?.visible;
    const ctx = this._ctx;
    ctx.craft = this.craft;
    ctx.base = p.base;
    ctx.mid = mid;
    ctx.H = this._length();
    ctx.R = v.radius;
    ctx.side = this._side();
    ctx.axis = _ctxAxis.set(Math.cos(p.angle), Math.sin(p.angle), 0);
    ctx.normal = _ctxNormal.set(Math.sin(p.angle), -Math.cos(p.angle), 0);
    ctx.site = this._siteAt;
    ctx.mount = this._focus?.mount ?? 0;
    ctx.h = this._o.h;
    ctx.big = starship;
    // Falcon Heavy's other side booster, where the two land next door to each
    // other. Not always: Roman's went to zones 8.6 km apart.
    ctx.mate = hasMate ? _ctxMate.copy(v.sides[1].position).sub(v.sides[0].position).add(mid) : null;
    // The craft's own height without what it carries: where a camera can be bolted on.
    ctx.bare = this.craft === 'upper' || this.craft === 'ship' ? (starship ? v.upperHeight : 9.2) : this.craft === 'booster' ? ctx.H : v.upperY;
    return ctx;
  }

  _view(c) {
    const mode = this.cameraMode;
    if (mode === 'free') {
      const { yaw, pitch, dist } = this.free;
      const pos = _freePos.copy(c.mid).add(_v.set(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)).multiplyScalar(dist));
      return { pos, look: c.mid, fov: 42 };
    }
    if (mode !== 'cinematic') {
      // From the ground there is nothing to see of a craft past the horizon.
      if (mode === 'ground' && this._siteAt.length() > 260000) return CAMERAS.chase(c, this.clock);
      return CAMERAS[mode](c, this.clock);
    }
    const ch = this.current, list = this.shots[this.chapter];
    let i = 0;
    while (i < list.length - 1 && list[i + 1][0] <= this.t) i++;
    const a = Math.max(0, ch.show(Math.max(list[i][0], ch.t0)));
    const b = i < list.length - 1 ? ch.show(list[i + 1][0]) : ch.length;
    this.shot = i;
    return list[i][1](clamp((this.s - a) / Math.max(0.01, b - a), 0, 1), c);
  }

  _aim() {
    const c = this._context();
    const { pos, look, fov, up } = this._view(c);
    const cam = this.camera;
    // Never below the ground.
    const floor = this._siteAt.y + 1.6;
    if (this._siteAt.length() < 8e4 && pos.y < floor) pos.y = floor;
    cam.up.copy(up ?? UP);
    cam.position.copy(pos);
    cam.lookAt(look);
    const wide = this._narrow ? 1.35 : 1;
    if (Math.abs(cam.fov - fov * wide) > 0.01) { cam.fov = Math.min(80, fov * wide); }
    // The rumble of it, near the ground and near the engines.
    if (!this.still && this.cameraMode !== 'free') {
      const lead = this._leadBurn();
      const d = pos.distanceTo(c.base);
      const k = lead.on * Math.exp(-this._o.h / 14000) * clamp(140 / d, 0, 1) * (this.flight.key === 'starship' ? 1.5 : 1) * 0.0022 * (fov / 45);
      const t = this.t;
      cam.rotateX(k * (Math.sin(t * 61) + Math.sin(t * 97 + 1)));
      cam.rotateY(k * (Math.sin(t * 71 + 2) + Math.sin(t * 113)));
    }
    const gap = pos.distanceTo(look);
    cam.near = clamp(gap * 0.012, 0.15, 40);
    cam.far = 4e5;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.stars.position.copy(cam.position);
    this._viewOut.look.copy(look);
    this._viewOut.gap = gap;
    this.view = this._viewOut;
  }

  /** 0–1: how loud the engines would be at the camera. Bolted to the rocket, some still comes through the frame in space. */
  loudness() {
    if (!this.burn || !this.view) return 0;
    const b = this._leadBurn();
    const d = this.camera.position.distanceTo(b.group.position);
    const near = 1 / (1 + (d / (this.key === 'starship' ? 420 : 240)) ** 1.1);
    const air = Math.exp(-this._o.h / 12000);
    return clamp(b.on * (0.45 + 0.55 * b.size) * near * Math.max(air, d < 90 ? 0.28 : 0.06), 0, 1);
  }

  /** Take the free camera from wherever the current shot is. */
  freeFrom() {
    const c = this._context();
    const d = this.camera.position.clone().sub(c.mid);
    const dist = clamp(d.length(), c.H * 0.35, c.H * 12);
    this.free = { yaw: Math.atan2(d.x, d.z), pitch: clamp(Math.asin(clamp(d.y / d.length(), -1, 1)), -1.5, 1.5), dist };
    this.cameraMode = 'free';
  }

  orbitBy(dx, dy) {
    this.free.yaw -= dx;
    this.free.pitch = clamp(this.free.pitch + dy, -1.5, 1.5);
  }

  zoomBy(k) {
    const H = this._length();
    this.free.dist = clamp(this.free.dist * k, H * 0.25, H * 40);
  }

  /** Where something is on screen, 0–1 each way, or null when out of view. */
  project(point, out = { x: 0, y: 0 }) {
    _v.copy(point).project(this.camera);
    if (_v.z < -1 || _v.z > 1 || Math.abs(_v.x) > 0.98 || Math.abs(_v.y) > 0.98) return null;
    out.x = _v.x * 0.5 + 0.5;
    out.y = 0.5 - _v.y * 0.5;
    return out;
  }

  /** The stage not being followed: { id, at } while it is visible and has a chapter covering this second. */
  other() {
    const f = this.flight, c = this.craft, v = this.vehicle, t = this.t;
    const has = (ids) => this.chapters.some((ch) => ids.includes(ch.id) && t >= ch.t0 - 0.5 && t <= ch.t1);
    if (c === 'upper' && f.booster && t > f.boosterSep && has(['landing'])) {
      const group = f.heavy ? v.sides[0] : v.booster;
      if (group.visible) return { id: 'booster', at: group.position };
    }
    if (c === 'booster' && t < f.events.seco1 && v.upper.visible && has(['separation', 'orbit'])) {
      return { id: 'upper', at: v.upper.position };
    }
    return null;
  }

  /* ---------------------------------------------------------------- *
   * Fire, smoke, vapour
   * ---------------------------------------------------------------- */

  _effects() {
    const { flight: f, vehicle: v, plumes, flames, burn, t } = this;
    const groundY = this._siteAt.y;
    const near = this._siteAt.length() < 4000;
    const fly = (plume, flame, b, state, group, y) => {
      const p = pressureRatio(state[0]);
      // How far the exhaust gets before it hits the ground, along its own length.
      const nozzleY = group.position.y + _v.set(0, y, 0).applyQuaternion(group.quaternion).y;
      const down = Math.max(0.05, -(_v.set(0, -1, 0).applyQuaternion(group.quaternion).y));
      const floor = near ? Math.max(0.5, (nozzleY - groundY) / down) : 1e6;
      plume.userData.set({ on: b.on, pressure: p, t, floor, size: b.size });
      flame.userData.set(b.on, b.count);
    };
    const bs = this.parts.booster?.s ?? this.parts.upper.s;
    fly(plumes.booster, flames.booster, burn.booster, bs, v.booster, v.engines.booster.y);
    fly(plumes.upper, flames.upper, burn.upper, this.parts.upper.s, v.upper, v.engines.upper.y);
    v.sides.forEach((s, i) => fly(plumes.sides[i], flames.sides[i], burn.sides, this.parts.side?.s ?? bs, s, v.engines.booster.y));

    // Deterministic cold-gas RCS thruster puffs derived from finite-difference angular acceleration.
    if (this.rcs) {
      const e = f.events;
      const setPair = (pair, posOn, negOn, p) => {
        pair.pos.userData.set(posOn, p, t);
        pair.neg.userData.set(negOn, p, t);
      };
      const pulse = (a, b, amp = 0.72) => (Number.isFinite(a) && Number.isFinite(b)
        ? smoothstep(a, a + 0.3, t) * (1 - smoothstep(b - 0.5, b, t)) * amp * (0.58 + 0.42 * Math.sin(t * 16.0))
        : 0);
      const duty = 0.62 + 0.38 * Math.sin(t * 19.0);

      // Booster RCS (single-stick F9/Starship on v.booster, side boosters on v.sides for FH).
      const bReturning = f.booster && t >= f.boosterSep && t < (e.touchdown ?? Infinity) - 1.5;
      const bState = f.heavy ? (this.parts.side?.s ?? bs) : bs;
      const bP = pressureRatio(bState[0]);
      const bThin = smoothstep(3500, 16000, bState[0]);
      let bPos = 0, bNeg = 0;
      if (bReturning && this.craft !== 'ship') {
        const alpha = angularAccel((tau) => boosterAttitude(f, tau), t, 0.55);
        const mag = clamp((Math.abs(alpha) - 0.0012) * 32, 0, 1) * (0.35 + 0.65 * bThin) * duty;
        if (alpha > 0) bPos = mag; else bNeg = mag;
        const sepTrim = pulse(f.boosterSep + 0.4, f.boosterSep + 6.5, 0.65);
        const flipKick = pulse(f.boosterSep + 3.5, Math.min(f.boosterSep + 18, e.boostbackStart ?? f.boosterSep + 15), 0.55);
        bPos = Math.max(bPos, sepTrim + flipKick * 0.75);
        bNeg = Math.max(bNeg, sepTrim * 0.6);
      }
      if (f.heavy) {
        setPair(this.rcs.booster, 0, 0, bP);
        for (const sPair of this.rcs.sides) setPair(sPair, bPos, bNeg, bP);
      } else {
        setPair(this.rcs.booster, bPos, bNeg, bP);
      }

      // Upper stage / Ship RCS.
      const uState = this.parts.upper.s;
      const uP = pressureRatio(uState[0]);
      const home = this.craft === 'ship';
      let uPos = 0, uNeg = 0;
      if (home && t < (e.shipTouchdown ?? Infinity) - 1.5) {
        const alpha = angularAccel((tau) => shipAttitude(f, tau), t, 0.55);
        const mag = clamp((Math.abs(alpha) - 0.001) * 30, 0, 1) * duty;
        if (alpha > 0) uPos = mag; else uNeg = mag;
        const trim = pulse(e.deorbitStart - 6, e.deorbitStart, 0.55);
        uPos = Math.max(uPos, trim);
        uNeg = Math.max(uNeg, trim * 0.6);
      } else if (!home && t >= e.sep) {
        const alpha = angularAccel((tau) => upperAttitude(f, tau), t, 0.7);
        const mag = clamp((Math.abs(alpha) - 0.0005) * 48, 0, 1) * duty;
        if (alpha > 0) uPos = mag; else uNeg = mag;
        const sepPuff = pulse(e.sep + 0.25, e.sep + 4.0, 0.58);
        const ullage = pulse((e.ses2 ?? Infinity) - 4.5, e.ses2 ?? Infinity, 0.62);
        const deployTrim = pulse((e.deploy ?? Infinity) - 1.5, (e.deploy ?? Infinity) + 4.5, 0.5);
        uPos = Math.max(uPos, sepPuff, ullage, deployTrim);
        uNeg = Math.max(uNeg, sepPuff * 0.7, ullage * 0.7, deployTrim * 0.7);
      }
      setPair(this.rcs.upper, uPos, uNeg, uP);

      // Dragon cold-gas Draco thrusters pulsing as it separates from Stage 2.
      if (this.rcs.dragon) {
        const dSep = pulse((e.deploy ?? Infinity) + 0.4, (e.deploy ?? Infinity) + 9.5, 0.85);
        const dTrim = pulse((e.deploy ?? Infinity) + 2.5, (e.deploy ?? Infinity) + 14.0, 0.5);
        setPair(this.rcs.dragon, dSep, dTrim, uP);
      }
    }

    // Air squeezed round the nose near the speed of sound.
    const st = this._leadPart().s;
    const speed = Math.hypot(st[2], st[3]);
    const mach = speed / lerp(340, 296, clamp(st[0] / 11000, 0, 1));
    const cone = this.craft === 'stack' ? Math.exp(-(((mach - 1.0) / 0.075) ** 2)) * smoothstep(600, 2500, st[0]) * (1 - smoothstep(11000, 15000, st[0])) : 0;
    this.cone.visible = cone > 0.02;
    if (this.cone.visible) {
      this.cone.quaternion.copy(v.booster.quaternion);
      this.cone.position.set(0, v.height * (f.key === 'starship' ? 0.86 : 0.8), 0).applyQuaternion(v.booster.quaternion).add(v.booster.position);
      const k = v.radius * 4.6 * (0.8 + 0.4 * (mach - 0.9) * 5);
      this.cone.scale.set(k * (f.heavy ? 1.7 : 1), k, k);
      this.cone.material.uniforms.uA.value = cone * (0.75 + 0.25 * Math.sin(t * 9) * Math.sin(t * 13.7));
      this.cone.material.uniforms.uLight.value.set(...this._sunColour).multiplyScalar(1.3).addScalar(0.05);
    }

    // Glowing air round a ship coming home.
    if (this.plasma) {
      const hot = this.craft === 'ship' ? this.heat : 0;
      this.shock.visible = hot > 0.01;
      const m = this._middle(_mid);
      if (hot > 0.01) {
        const s = this.parts.upper.s;
        const back = _a.set(-s[3], -s[2], 0).normalize();
        _negBack.copy(back).negate();
        // The wake streams up and back; the box it is drawn in is long across the hull.
        this.plasma.position.copy(m).addScaledVector(back, -3);
        const axis = _b.set(Math.cos(this.parts.upper.angle), Math.sin(this.parts.upper.angle), 0);
        const along = axis.addScaledVector(back, -axis.dot(back)).normalize();
        _m.makeBasis(along, _negBack, _z.crossVectors(along, _negBack));
        this.plasma.quaternion.setFromRotationMatrix(_m);
        this.plasma.scale.set(2.6, 1, 0.62);
        this.shock.material.uniforms.uA.value = hot;
        this.shock.material.uniforms.uT.value = t % 100;
      }
      this.plasma.userData.set({ on: hot * 0.5, pressure: 0.02, t: t * 6 });
    }

    // Smoke.
    _sunView.copy(this._sunLocal).transformDirection(this.camera.matrixWorldInverse);
    const c = this._sunColour;
    const lit = clamp(this._sunLocal.y * 3 + 0.35, 0.02, 1);
    const lead = this._leadBurn();
    const heat = lead.on * (f.key === 'starship' ? 2.8 : 2.6);
    const fire = f.key === 'starship' ? [1, 0.62, 0.42] : [1, 0.5, 0.18];
    _firePos.copy(this.fire.position).applyMatrix4(this.camera.matrixWorldInverse);
    for (const s of this.smoke) {
      const homeCloud = s.site === 'home';
      const on = t > s.from && t < s.to && (homeCloud ? this.craft === 'ship' : this.craft !== 'ship' && (s.site.group.visible || s.site.sea));
      s.group.visible = on;
      if (!on) continue;
      if (homeCloud) { s.group.position.copy(this._siteAt); } else { s.group.position.copy(s.site.at); s.group.rotation.z = s.site.group.rotation.z; }
      if (s.site.mount && s.site !== this.padSite && !homeCloud) s.group.position.y += f.landing === 'ship' ? s.site.mount : 0;
      const u = s.mesh.userData.uniforms;
      u.uSun.value.copy(_sunView);
      u.uSunColor.value.set(c[0], c[1], c[2]).multiplyScalar(SUN_POWER / Math.PI * 0.8);
      u.uSky.value.set(0.32, 0.38, 0.47).multiplyScalar(lit * 0.55).addScalar(0.012);
      u.uFire.value.set(...fire).multiplyScalar(heat);
      u.uFirePos.value.copy(_firePos);
      u.uFireSize.value = f.key === 'starship' ? 50 : 26;
      s.group.updateMatrixWorld();
      s.mesh.userData.update(t, this.camera);
    }
  }

  /** Bake what the metal sees, when it has changed enough to notice. */
  _reflections() {
    const h = this._o.h, sun = this._sunLocal;
    const b = this._baked;
    const now = performance.now();
    if (b && (now - b.at < 220 || (Math.abs(Math.log((h + 400) / (b.h + 400))) < 0.12 && b.sun.angleTo(sun) < 0.06))) {
      return;
    }
    const u = this.sky.userData.uniforms;
    u.uDisc.value = 0; // the Sun is a light already; baked, one hot pixel sparkles
    const target = this._pmrem.fromScene(this._around, 0, 1, 1000);
    u.uDisc.value = 1;
    this._env?.dispose();
    this._env = target;
    this.scene.environment = target.texture;
    this.scene.environmentIntensity = 1;
    this._baked = { h, sun: sun.clone(), at: now };
  }

  /** The GPU forgot everything drawn on it. */
  restore() {
    this._pmrem = new THREE.PMREMGenerator(this.renderer);
    this._baked = null;
    this._env = null;
  }

  resize(w, h) {
    this.camera.aspect = w / h;
    this._narrow = w / h < 0.95;
    this.camera.updateProjectionMatrix();
  }

  async compile(target) {
    this.renderer.setRenderTarget(target);
    await compileShaders(this.renderer, this.scene, this.camera);
    this.renderer.setRenderTarget(null);
  }

  dispose() {
    this._retire();
    this._drop();
    this._env?.dispose();
    this._pmrem.dispose();
    disposeObject(this.scene);
  }
}

/* ------------------------------------------------------------------ *
 * Small effects
 * ------------------------------------------------------------------ */

/** The disc of cloud that flashes round a rocket near the speed of sound. */
function createVapourCone() {
  const pts = [[0.24, 0.05], [0.42, -0.02], [0.68, -0.16], [0.92, -0.40], [1.0, -0.60]].map(([x, y]) => new THREE.Vector2(x, y));
  const geo = new THREE.LatheGeometry(new THREE.SplineCurve(pts).getPoints(24), 72);
  const material = new THREE.ShaderMaterial({
    uniforms: { uA: { value: 0 }, uLight: { value: new THREE.Vector3(1, 1, 1) } },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying float vFace;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vFace = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uA; uniform vec3 uLight; varying vec2 vUv; varying float vFace;
      void main() {
        float edge = smoothstep(0.0, 0.25, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
        float a = uA * edge * mix(0.75, 0.32, vFace);
        gl_FragColor = vec4(uLight * 0.95, a);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  });
  const m = new THREE.Mesh(geo, material);
  m.renderOrder = 5;
  m.visible = false;
  return m;
}

/** The layer of glowing air standing off a ship's belly. */
function createShock(v) {
  const H = v.upperHeight, R = v.radius;
  const pts = [[0.9, -2.5], [1.32, 0], [1.36, H * 0.5], [1.3, H * 0.76], [1.06, H * 0.9], [0.5, H + 1.6], [0.05, H + 2.4]]
    .map(([x, y]) => new THREE.Vector2(x * R, y));
  const geo = new THREE.LatheGeometry(new THREE.SplineCurve(pts).getPoints(40), 56, -Math.PI * 0.62, Math.PI * 1.24);
  const material = new THREE.ShaderMaterial({
    uniforms: { uA: { value: 0 }, uT: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying float vFace; varying vec3 vP;
      void main() {
        vUv = uv; vP = position;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vFace = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uA; uniform float uT; varying vec2 vUv; varying float vFace; varying vec3 vP;
      void main() {
        // Seen edge-on there is more of it to look through.
        float rim = pow(max(1.0 - vFace, 0.0), 2.2);
        float side = sin(vUv.x * 3.14159);
        float flick = 0.86 + 0.14 * sin(uT * 23.0 + vP.y * 0.9) * sin(uT * 17.0 + vUv.x * 14.0);
        float a = uA * side * (0.10 + 1.1 * rim) * flick * smoothstep(0.0, 0.06, vUv.y) * (1.0 - smoothstep(0.93, 1.0, vUv.y));
        vec3 c = mix(vec3(1.0, 0.20, 0.10), vec3(1.0, 0.48, 0.34), rim * uA);
        gl_FragColor = vec4(c * a * 2.6, 1.0);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false,
  });
  const m = new THREE.Mesh(geo, material);
  m.renderOrder = 5;
  m.frustumCulled = false;
  m.visible = false;
  return m;
}

/** Deterministic cold-gas RCS jet cone expanding into a ghostly vacuum fan at high altitude. */
function createRcsJet({ length = 11, radius = 2.3 } = {}) {
  // Cone apex at y = 0 (thruster nozzle), expanding outward to y = +1.
  const geo = new THREE.ConeGeometry(1, 1, 18, 1, true);
  geo.translate(0, -0.5, 0);
  geo.rotateX(Math.PI);
  const uniforms = { uA: { value: 0 }, uSpread: { value: 1 }, uT: { value: 0 } };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uSpread;
      varying float vAlong; varying float vFace;
      void main() {
        vAlong = clamp(position.y, 0.0, 1.0);
        vec3 p = position;
        // Tighter jet in air, wider fan in vacuum.
        p.xz *= mix(0.34, 1.25, uSpread);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vFace = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uA; uniform float uT;
      varying float vAlong; varying float vFace;
      void main() {
        float axial = smoothstep(0.0, 0.08, vAlong) * pow(max(1.0 - vAlong, 0.0), 1.9);
        float soft = pow(max(vFace, 0.0), 0.75);
        float shimmer = 0.84 + 0.16 * sin(uT * 42.0 - vAlong * 18.0);
        float a = uA * axial * soft * shimmer;
        vec3 col = mix(vec3(0.68, 0.84, 1.0), vec3(0.95, 0.98, 1.0), pow(max(1.0 - vAlong, 0.0), 3.0));
        gl_FragColor = vec4(col * a * 1.45, 1.0);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending, toneMapped: false,
  });
  const m = new THREE.Mesh(geo, material);
  m.scale.set(radius, length, radius);
  m.renderOrder = 6;
  m.frustumCulled = false;
  m.visible = false;
  m.userData.set = (on, pressure, t) => {
    m.visible = on > 0.02;
    if (!m.visible) return;
    const spread = clamp(1 - Math.sqrt(Math.max(pressure, 0)) * 0.9, 0.15, 1);
    uniforms.uA.value = on;
    uniforms.uSpread.value = spread;
    uniforms.uT.value = t % 100;
    const len = length * (0.55 + 0.45 * on) * (0.7 + 0.35 * spread);
    m.scale.set(radius * (0.75 + 0.25 * on), len, radius * (0.75 + 0.25 * on));
  };
  return m;
}

export { OPENING };
