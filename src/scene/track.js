import * as THREE from 'three';

/**
 * A sampled path that can be read at any moment inside its window: the arc,
 * continued by the packed look-ahead (fetch-telescopes.mjs) that the
 * time-lapse plays through. Kept free of the DOM so `npm run test:track` can
 * load it in Node.
 *
 * Interpolation is cubic Hermite with tangents taken in TIME, not per sample.
 * Plain Catmull-Rom assumes every interval is the same length; Hubble's and
 * Fermi's 3-minute arcs join 5-minute look-aheads, and at that join it put
 * Hubble ~70 km off with a 10% speed error (`npm run test:track`).
 */
export class Track {
  /** `scale` converts the snapshot's km into scene units. */
  constructor(arc, lookahead = null, scale = 1) {
    this.t = arc.map((p) => Date.parse(p.t));
    this.p = arc.map((p) => new THREE.Vector3(p.x * scale, p.y * scale, p.z * scale));
    if (lookahead?.xyz?.length) {
      const t0 = Date.parse(lookahead.start);
      const step = lookahead.stepMinutes * 60000;
      const xyz = lookahead.xyz;
      for (let i = 0; i < xyz.length / 3; i++) {
        const t = t0 + i * step;
        if (t <= this.t.at(-1)) continue;
        this.t.push(t);
        this.p.push(new THREE.Vector3(xyz[i * 3] * scale, xyz[i * 3 + 1] * scale, xyz[i * 3 + 2] * scale));
      }
    }
    this.start = this.t[0];
    this.end = this.t.at(-1);
    // The last interval has no sample beyond it, so its tangents come from a
    // one-sided stencil — worse than inside the series. Real time may pass
    // through it (a snapshot 16 days stale); the time-lapse, which shows speed
    // and altitude four times a second, stops short of it.
    this.safeEnd = this.t.length > 2 ? this.t.at(-2) : this.end;
    this.m = this._tangents();
  }

  /**
   * Velocity (units per ms) at every sample: the slope, at that sample, of the
   * polynomial through the five nearest samples, from their real times (the
   * Lagrange derivative weights below). Catmull-Rom takes a three-point slope,
   * whose error grows with the square of the step: at Hubble's 3 minutes that
   * alone was a 0.6% speed error inside the arc and 1.7% at the 3/5 join.
   * Five points make it fourth order. At either end the stencil slides
   * inward, so the end tangents are no longer a repeated point.
   */
  _tangents() {
    const { t, p } = this;
    const n = t.length;
    const k = Math.min(5, n);
    const m = [];
    for (let i = 0; i < n; i++) {
      const lo = Math.min(Math.max(0, i - 2), n - k);
      const ti = t[i];
      const out = new THREE.Vector3();
      for (let j = lo; j < lo + k; j++) {
        let w;
        if (j === i) {
          w = 0;
          for (let q = lo; q < lo + k; q++) if (q !== i) w += 1 / (ti - t[q]);
        } else {
          w = 1 / (t[j] - ti);
          for (let q = lo; q < lo + k; q++) if (q !== i && q !== j) w *= (ti - t[q]) / (t[j] - t[q]);
        }
        out.addScaledVector(p[j], w);
      }
      m.push(out);
    }
    return m;
  }

  /** Position at `ms`, written into `out`; false outside the window. */
  at(ms, out) {
    const { t, p, m } = this;
    if (!(ms >= this.start && ms <= this.end) || t.length < 2) return false;
    let lo = 0, hi = t.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= ms) lo = mid; else hi = mid;
    }
    const h = t[hi] - t[lo];
    const u = (ms - t[lo]) / h;
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = (u3 - 2 * u2 + u) * h;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = (u3 - u2) * h;
    const a = p[lo], b = p[hi], ma = m[lo], mb = m[hi];
    out.set(
      h00 * a.x + h10 * ma.x + h01 * b.x + h11 * mb.x,
      h00 * a.y + h10 * ma.y + h01 * b.y + h11 * mb.y,
      h00 * a.z + h10 * ma.z + h01 * b.z + h11 * mb.z,
    );
    return true;
  }

  /** Analytic velocity (units per ms) at `ms`, written into `out`; false outside the window. */
  velocityAt(ms, out) {
    const { t, p, m } = this;
    if (!(ms >= this.start && ms <= this.end) || t.length < 2) return false;
    let lo = 0, hi = t.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= ms) lo = mid; else hi = mid;
    }
    const h = t[hi] - t[lo];
    const u = (ms - t[lo]) / h;
    const u2 = u * u;
    const dh00 = (6 * u2 - 6 * u) / h;
    const dh10 = 3 * u2 - 4 * u + 1;
    const dh01 = (-6 * u2 + 6 * u) / h;
    const dh11 = 3 * u2 - 2 * u;
    const a = p[lo], b = p[hi], ma = m[lo], mb = m[hi];
    out.set(
      dh00 * a.x + dh10 * ma.x + dh01 * b.x + dh11 * mb.x,
      dh00 * a.y + dh10 * ma.y + dh01 * b.y + dh11 * mb.y,
      dh00 * a.z + dh10 * ma.z + dh01 * b.z + dh11 * mb.z,
    );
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
