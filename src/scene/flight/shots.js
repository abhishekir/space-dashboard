import * as THREE from 'three';

/**
 * Cameras for a flight.
 *
 * Every shot is a function of where the show is, not of what the last frame did,
 * so scrubbing to a moment gives the same picture as playing up to it. Cuts are
 * hard, as in a broadcast.
 *
 * A view gets `u`, 0–1 through its own shot, and `c`, the scene at that instant:
 *   mid, base   middle and tail of the craft being followed; axis, its nose direction
 *   H, R        its length and radius
 *   side        +1 or −1: which side of the flight plane the Sun is on
 *   site        the pad's or landing site's place on the ground
 *   h           height, metres
 *   mate        middle of Falcon Heavy's other side booster, coming home beside this one
 * It returns { pos, look, fov, up? }. Metres, in the craft's own local frame:
 * +X downrange, +Y up.
 */
const { lerp, clamp } = THREE.MathUtils;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const ease = (u) => u * u * (3 - 2 * u);
const add = (a, x, y, z) => a.clone().add(V(x, y, z));

/** Field of view that makes something `size` metres tall fill `part` of the frame from `dist` away. */
const fit = (size, dist, part, lo = 1.2, hi = 60) => clamp(2 * Math.atan(size / (2 * part * dist)) * 180 / Math.PI, lo, hi);

/** Around the craft: `along` its nose, `out` to the sunlit side, `over` above, all in its own lengths. */
function around(c, along, out, over, fov = 38, aim = 0) {
  const k = c.H;
  return {
    pos: c.mid.clone().addScaledVector(c.axis, along * k).add(V(0, over * k, out * k * c.side)),
    look: c.mid.clone().addScaledVector(c.axis, aim * k), fov,
  };
}

/** Around the craft again, but turned over its back by `turn` radians, so three cores side by side don't hide one another. */
function over(c, along, out, turn, fov = 42, aim = 0) {
  const k = c.H;
  return {
    pos: c.mid.clone().addScaledVector(c.axis, along * k).addScaledVector(c.normal, -Math.sin(turn) * out * k).add(V(0, 0, Math.cos(turn) * out * k * c.side)),
    look: c.mid.clone().addScaledVector(c.axis, aim * k), fov,
  };
}

/** Bolted to the skin at `y` metres up the craft, looking back down it. */
function aboard(c, y, { off = 1.4, down = 22, fov = 66, out = 0.35, tip = off * -0.4 } = {}) {
  // Out of the flight plane a little, so there is hull on one side and Earth on the other.
  const away = c.normal.clone().multiplyScalar(-1).applyAxisAngle(c.axis, out * c.side).normalize();
  const pos = c.base.clone().addScaledVector(c.axis, y).addScaledVector(away, c.R + off);
  return { pos, look: pos.clone().addScaledVector(c.axis, -down).addScaledVector(away, tip), up: away, fov };
}

/** From a spot on the ground, `x` downrange and `z` to the side of the site, zoomed to hold the craft. */
function ground(c, x, y, z, part = 0.5, { lo = 1.6, hi = 50, size = c.H, aim = null } = {}) {
  const pos = add(c.site, x, y, z * c.side);
  const look = aim ?? c.mid;
  return { pos, look, fov: fit(size, pos.distanceTo(look), part, lo, hi) };
}

/* ------------------------------------------------------------------ *
 * The director's cut, chapter by chapter: [mission time it starts, view]
 * ------------------------------------------------------------------ */

export function shotsFor(chapter, f) {
  const e = f.events;
  const starship = f.key === 'starship';
  const big = starship ? 1.75 : f.heavy ? 1.35 : 1; // everything on the ground scales with the rocket
  const go = starship ? 1.5 : 1;
  switch (chapter.id) {
    case 'launch': {
      // Square on to the flame trench, so the exhaust goes left and right of frame:
      // downrange of Starship's, to the side of a Falcon's.
      const pad = starship
        ? (c, far, y, slide) => add(c.site, far, y, slide * c.side)
        : (c, far, y, slide) => add(c.site, slide, y, far * c.side);
      return [
        [-Infinity, (u, c) => ({ pos: pad(c, lerp(300, 262, ease(u)) * go * 0.72, 6, lerp(72, 58, u) * go), look: add(c.site, 0, starship ? 66 : 36, 0), fov: starship ? 34 : 26 })],
        [-3.4, (u, c) => ({ pos: pad(c, lerp(118, 108, u) * big, lerp(12, 9, u) * big, 34 * big), look: add(c.site, 0, c.mount + lerp(9, 22, ease(u)) * big, 0), fov: 34 })],
        [3.4 * go, (u, c) => ({ ...ground(c, -70 * big, 30 * big, 110 * big, 0.6, { hi: 58, lo: 20 }) })],
        [9.5 * go, (u, c) => around(c, lerp(-0.45, -0.7, u), lerp(1.75, 1.95, u), -0.08, 42, -0.3)],
        [17, (u, c) => aboard(c, starship ? 96 : 52, { off: starship ? 2.6 : 1.3, down: 40, fov: 74 })],
        [28, (u, c) => ground(c, -420, 3, 1500, 0.3, { lo: 1.5, size: c.H * 2.4 })],
        [e.maxq - 9, f.heavy
          ? (u, c) => over(c, lerp(-0.55, 0.05, ease(u)), 1.8, lerp(0.6, 0.95, u), 42, -0.12)
          : (u, c) => around(c, lerp(-0.35, 0.1, ease(u)), 1.75, lerp(-0.1, 0.12, u), 42, -0.12)],
      ];
    }
    case 'separation': {
      const sep = f.heavy ? e.sideSep : e.sep;
      const list = [
        [-Infinity, (u, c) => ground(c, -900, 4, 5200, 0.42, { lo: 0.4, hi: 9, size: c.H * 3.2 })],
        [Math.min(sep - (f.heavy ? 14 : 4.5), e.meco - 4.5), f.heavy ? (u, c) => over(c, lerp(-0.3, -0.7, ease(u)), 1.5, lerp(1.0, 0.8, u), 42, -0.12) : (u, c) => around(c, lerp(-0.35, -0.18, ease(u)), lerp(1.45, 1.2, ease(u)), 0.18, 40, -0.12)],
      ];
      if (f.heavy) {
        // From behind, so the pair peel away toward the camera as the core pulls ahead.
        list.push([e.sideSep - 1, (u, c) => around(c, lerp(-1.5, -1.9, u), lerp(0.7, 0.85, u), 0.3, 46, -0.35)]);
        list.push([e.sideSep + 7, (u, c) => around(c, 0.55, 1.2, 0.5, 40)]);
        list.push([e.meco - 3, (u, c) => around(c, lerp(-0.6, -0.2, u), 1.25, 0.22, 42, -0.3)]);
      }
      const free = Math.max(f.ignition, e.sep);
      list.push([free + (starship ? 3.5 : 3), (u, c) => aboard(c, starship ? 30 : 7.5, { off: starship ? 2.4 : 1.6, down: 30, fov: 72 })]);
      list.push([free + (starship ? 8 : 9), (u, c) => around(c, lerp(0.9, 0.5, ease(u)), lerp(1.7, 1.45, u), 0.35, 42)]);
      if (e.fairing && f.mission.payload !== 'dragon') {
        list.push([e.fairing - 3, (u, c) => around(c, lerp(1.35, 1.0, ease(u)), lerp(1.0, 1.35, ease(u)), lerp(0.55, 0.3, u), 44, 0.18)]);
      }
      return list;
    }
    case 'orbit': return [
      [-Infinity, (u, c) => around(c, lerp(-1.6, -0.6, ease(u)), lerp(1.3, 1.9, u), lerp(0.45, 0.3, u), 42)],
      [lerp(chapter.t0, e.seco1, 0.5), (u, c) => around(c, lerp(2.2, 1.5, ease(u)), lerp(0.6, 1.1, ease(u)), lerp(0.4, 0.32, u), 44)],
      [e.seco1 - 6, (u, c) => around(c, lerp(-1.15, -0.9, u), lerp(0.85, 1.25, ease(u)), lerp(0.1, 0.42, ease(u)), 40, -0.12)],
      [e.seco1 + 6, (u, c) => around(c, lerp(0.4, 1.1, ease(u)), lerp(2.0, 2.5, u), lerp(0.7, 1.0, u), 42)],
    ];
    case 'deploy': {
      if (starship) {
        return [
          [-Infinity, (u, c) => around(c, lerp(-0.2, 0.25, u), lerp(1.2, 0.9, ease(u)), lerp(0.75, 0.6, u), 42, 0.1)],
          [e.deploy - 1.5, (u, c) => {
            // Above the slot, on the leeward side, as the first ones come up at the camera.
            const at = c.base.clone().addScaledVector(c.axis, 35);
            const pos = at.clone().addScaledVector(c.normal, -lerp(17, 27, ease(u))).addScaledVector(c.axis, lerp(17, 22, u)).add(V(0, 0, lerp(13, 19, u) * c.side));
            return { pos, look: at.clone().addScaledVector(c.normal, -lerp(5, 11, u)), fov: 50 };
          }],
          [e.deploy + 14, (u, c) => ({ ...around(c, lerp(-0.7, -0.2, ease(u)), lerp(1.2, 1.7, u), lerp(0.75, 1.0, u), 44, 0.2), look: c.mid.clone().add(V(0, c.H * 0.25, 0)) })],
          [chapter.t1 - 45, (u, c) => around(c, 1.6, lerp(1.4, 1.9, u), 0.7, 44, 0.1)],
        ];
      }
      const lift = f.mission.payload === 'dragon' ? 0.35 : 0.25;
      return [
        [-Infinity, (u, c) => around(c, lerp(-0.7, 0.2, ease(u)), lerp(1.9, 1.5, ease(u)), lerp(0.6, 0.35, u), 40, 0.1)],
        [e.deploy - 1.6, (u, c) => around(c, lerp(0.85, 1.35, ease(u)), lerp(0.75, 1.15, ease(u)), lerp(0.28, 0.42, u), 44, lerp(lift, lift + 0.55, ease(u)))],
        [e.deploy + 13, (u, c) => {
          // Riding on the stage, watching it go.
          const pos = c.base.clone().addScaledVector(c.axis, c.bare * 0.86).add(V(0, 0, (c.R + 2.2) * c.side)).addScaledVector(c.normal, -2.4);
          return { pos, look: c.base.clone().addScaledVector(c.axis, c.bare + 16), up: c.normal.clone().negate(), fov: 56 };
        }],
        [e.deploy + 30, (u, c) => around(c, lerp(2.0, 2.6, u), lerp(2.3, 2.9, u), 1.0, 46, lerp(0.8, 1.15, u))],
      ];
    }
    case 'landing': {
      const lb = e.landingBurnStart;
      const td = e.touchdown;
      const h = f.heavy;
      const list = [
        [-Infinity, (u, c) => around(c, lerp(-0.4, 0.1, u), 1.55, 0.35, 42)],
      ];
      if (f.landing !== 'ship' && Number.isFinite(e.boostbackStart) && Number.isFinite(e.boostbackEnd)) {
        list.push([e.boostbackStart - 1, (u, c) => around(c, lerp(0.6, 0.2, ease(u)), lerp(1.3, 1.7, u), 0.42, 42)]);
        list.push([lerp(e.boostbackStart, e.boostbackEnd, 0.55), (u, c) => aboard(c, c.H * (h ? 0.8 : 0.86), { off: 2, down: c.H * 0.6, fov: 70 })]);
        list.push([e.boostbackEnd + 2, (u, c) => around(c, lerp(1.0, 0.5, u), lerp(1.5, 1.1, u), lerp(0.25, 0.6, u), 42)]);
      } else {
        list.push([f.boosterSep + 9, (u, c) => around(c, lerp(0.9, 0.2, ease(u)), 1.5, lerp(0.35, 0.6, u), 42)]);
      }
      if (Number.isFinite(e.entryBurnStart)) {
        list.push([e.entryBurnStart - 2.5, (u, c) => around(c, lerp(-0.55, -0.35, u), 1.45, 0.1, 44, -0.25)]);
        if (Number.isFinite(e.entryBurnEnd)) {
          list.push([lerp(e.entryBurnStart, e.entryBurnEnd, 0.6), (u, c) => aboard(c, c.H * (h ? 0.8 : 0.9), { off: 2, down: c.H * 0.6, fov: 72 })]);
        }
      }
      // Down the length of it with the ground coming up, then from the ground.
      const s = starship ? 1.9 : 1;
      list.push([lb - 7.5, (u, c) => aboard(c, c.H * (h ? 0.8 : 0.9), { off: 2.2, down: c.H * 0.6, fov: 74, tip: c.H * 0.22 })]);
      const pair = (view, alone) => (u, c) => {
        if (!c.mate) return alone(u, c);
        const to = c.mate.clone().sub(c.mid).setY(0);
        if (to.lengthSq() < 1) return alone(u, c);
        return view(u, c, to);
      };
      const far = (u, c) => ground(c, -260 * s, 5, 330 * s, 0.4, { lo: 5, hi: 40, size: c.H * 1.5 });
      const close = (u, c) => ground(c, lerp(104, 96, u) * s, (f.landing === 'ship' ? 17 : 8) * (starship ? 2.2 : 1), lerp(92, 84, u) * s, 1, {
        lo: 34, hi: 34, aim: c.site.clone().lerp(c.mid, 0.9),
      });
      if (h) {
        // Both at once: abreast in the sky, then one behind the other's shoulder.
        list.push([lb + (td - lb) * 0.05, pair((u, c, to) => {
          const wide = to.length(), out = V(-to.z, 0, to.x).normalize();
          if (out.z * c.side < 0) out.negate();
          const pos = c.site.clone().addScaledVector(to, 0.5).addScaledVector(out, 520).add(V(0, 6, 0));
          const look = c.mid.clone().addScaledVector(to, 0.5);
          return { pos, look, fov: fit(Math.max(wide * 0.8, c.H * 2.2), pos.distanceTo(look), 0.62, 4, 40) };
        }, far)]);
        list.push([lb + (td - lb) * 0.55, pair((u, c, to) => {
          const wide = to.length(), dir = to.clone().divideScalar(wide), out = V(-dir.z, 0, dir.x);
          if (out.z * c.side < 0) out.negate();
          const pos = c.site.clone().addScaledVector(dir, -lerp(98, 90, u)).addScaledVector(out, lerp(58, 52, u)).add(V(0, 7, 0));
          return { pos, look: c.site.clone().lerp(c.mid, 0.85).addScaledVector(dir, Math.min(60, wide * 0.3)), fov: 42 };
        }, close)]);
        return list;
      }
      list.push([lb + (td - lb) * 0.12, far], [lb + (td - lb) * 0.62, close]);
      return list;
    }
    case 'return': {
      const out = e.deorbitEnd ?? e.reentry - 30;
      const lb = e.shipBurnStart, td = e.shipTouchdown;
      const transonic = e.shipTransonic ?? lb - 160;
      return [
        [-Infinity, (u, c) => around(c, lerp(1.2, 0.6, u), lerp(1.0, 1.5, u), 0.45, 42)],
        [out + 3, (u, c) => around(c, lerp(-0.6, 0.6, ease(u)), lerp(2.0, 1.5, u), lerp(0.9, 0.35, u), 42)],
        [e.reentry + 40, (u, c) => around(c, lerp(0.35, -0.25, u), lerp(1.15, 1.35, u), lerp(0.45, 0.28, u), 42)],
        [e.reentry + 190, (u, c) => {
          const at = c.base.clone().addScaledVector(c.axis, 41);
          return { pos: at.clone().addScaledVector(c.normal, -9).add(V(0, 0, 5.5 * c.side)).addScaledVector(c.axis, 4), look: c.base.clone().addScaledVector(c.axis, 6).add(V(0, 0, 5 * c.side)), up: c.normal.clone().negate(), fov: 62 };
        }],
        [e.reentry + (transonic - e.reentry) * 0.5, (u, c) => around(c, lerp(1.0, 0.2, u), 1.3, lerp(-0.25, 0.15, u), 44)],
        [transonic, (u, c) => around(c, lerp(-0.5, 0.35, u), lerp(1.5, 1.2, u), lerp(0.5, 0.2, u), 42)],
        [lb - 9, (u, c) => ground(c, -330, 6, 560, 0.42, { lo: 4, hi: 40, size: c.H * 1.5 })],
        [lb + (td - lb) * 0.5, (u, c) => ground(c, lerp(185, 172, u), 20, lerp(150, 138, u), 1, { lo: 36, hi: 36, aim: c.site.clone().lerp(c.mid, 0.92) })],
      ];
    }
    default: return [[-Infinity, (u, c) => around(c, 0, 1.6, 0.3)]];
  }
}

/** The other cameras a viewer can pick. */
export const CAMERAS = {
  chase: (c, clock) => {
    const a = clock * 0.05;
    return around(c, -0.35 + 0.35 * Math.sin(a), 1.45 + 0.15 * Math.cos(a * 1.3), 0.28 + 0.12 * Math.sin(a * 0.7), 42, -0.05);
  },
  onboard: (c) => aboard(c, c.bare * (c.craft === 'ship' ? 0.62 : 0.88), { off: Math.max(1.4, c.R * 0.5), down: Math.max(14, c.H * 0.5), fov: 70 }),
  ground: (c) => ground(c, -60 * (c.big ? 1.75 : 1), 4, 420 * (c.big ? 1.75 : 1), 0.42, { lo: 0.9, hi: 46, size: c.H * 1.4 }),
};
