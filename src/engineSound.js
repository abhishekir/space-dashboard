/**
 * Procedural rocket audio, synthesised on the spot rather than recorded:
 *   1. Sub-bass body rumble (30–90 Hz) with slow pressure-wave swell
 *   2. Broadband jet roar shaped by an altitude-driven lowpass filter
 *   3. Asymmetric supersonic exhaust crackle (sharp positive shock spikes with
 *      slower negative rarefactions), fading out as the rocket climbs into thin air
 *   4. Vacuum transition: atmospheric crackle and upper roar attenuate smoothly
 *      into muffled structure-borne vibration
 *
 * Off until toggled; suspended automatically when muted or when the tab is hidden.
 */
export function createEngineSound() {
  let ctx = null, masterGain = null;
  let roarFilter = null, roarGain = null;
  let subFilter = null, subGain = null;
  let crackleFilter = null, crackleGain = null;
  let on = false;
  let suspendTimer = 0, lastLevel = -1, lastDeep = null, lastAlt = -1;

  function crossfadeLoop(d, sr) {
    const f = Math.floor(sr * 0.25);
    const n = d.length;
    for (let i = 0; i < f; i++) {
      const k = i / f;
      d[i] = d[i] * k + d[n - f + i] * (1 - k);
    }
  }

  function build() {
    ctx = new AudioContext();
    const sr = ctx.sampleRate;
    const n = sr * 4;

    // 1 & 2. Stereo brown/rumble noise for broadband jet roar + sub-bass body rumble.
    const roarBuf = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = roarBuf.getChannelData(c);
      let brown = 0, swell = 0;
      for (let i = 0; i < n; i++) {
        const white = Math.random() * 2 - 1;
        brown = (brown + 0.022 * white) / 1.022;
        swell += ((Math.random() ** 6) - swell) * 0.0012;
        d[i] = brown * 3.1 * (0.72 + swell * 2.2) + white * 0.04 * swell;
      }
      crossfadeLoop(d, sr);
    }

    // 3. Stereo asymmetric supersonic crackle (shock-associated sharp positive spikes
    //    followed by a softer negative rarefaction tail).
    const crackleBuf = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = crackleBuf.getChannelData(c);
      let burst = 0, tail = 0;
      for (let i = 0; i < n; i++) {
        burst += ((Math.random() < 0.0014 ? 1 : 0) - burst) * 0.003;
        const hit = Math.random() < (0.0045 + 0.018 * burst);
        if (hit) {
          const amp = 0.45 + Math.random() * 0.55;
          d[i] += amp; // sharp positive compression spike
          tail -= amp * 0.24; // asymmetric negative rarefaction recovery
        }
        tail *= 0.94;
        d[i] = Math.max(-1, Math.min(1, d[i] + tail));
      }
      crossfadeLoop(d, sr);
    }

    masterGain = ctx.createGain();
    masterGain.gain.value = 0;
    masterGain.connect(ctx.destination);

    // Broadband jet roar path
    const roarSrc = ctx.createBufferSource();
    roarSrc.buffer = roarBuf;
    roarSrc.loop = true;
    roarSrc.loopEnd = 3.75;
    roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'lowpass';
    roarFilter.frequency.value = 420;
    roarFilter.Q.value = 0.7;
    roarGain = ctx.createGain();
    roarGain.gain.value = 0.7;
    roarSrc.connect(roarFilter).connect(roarGain).connect(masterGain);

    // Sub-bass body rumble path (30–90 Hz) with gentle slow modulation
    const subSrc = ctx.createBufferSource();
    subSrc.buffer = roarBuf;
    subSrc.loop = true;
    subSrc.loopEnd = 3.75;
    subFilter = ctx.createBiquadFilter();
    subFilter.type = 'bandpass';
    subFilter.frequency.value = 56;
    subFilter.Q.value = 1.4;
    subGain = ctx.createGain();
    subGain.gain.value = 0.85;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 3.8;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 12;
    lfo.connect(lfoDepth).connect(subFilter.frequency);
    subSrc.connect(subFilter).connect(subGain).connect(masterGain);

    // Supersonic exhaust crackle path
    const crackleSrc = ctx.createBufferSource();
    crackleSrc.buffer = crackleBuf;
    crackleSrc.loop = true;
    crackleSrc.loopEnd = 3.75;
    crackleFilter = ctx.createBiquadFilter();
    crackleFilter.type = 'bandpass';
    crackleFilter.frequency.value = 1650;
    crackleFilter.Q.value = 0.75;
    crackleGain = ctx.createGain();
    crackleGain.gain.value = 0;
    crackleSrc.connect(crackleFilter).connect(crackleGain).connect(masterGain);

    roarSrc.start();
    subSrc.start();
    crackleSrc.start();
    lfo.start();
  }

  // The volume follows the flight, which stops while the tab is hidden: left
  // alone, the engines would run on at their last level behind another tab.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) ctx?.suspend();
    else if (on) ctx?.resume();
  });

  return {
    toggle() {
      on = !on;
      clearTimeout(suspendTimer);
      if (on && !ctx) build();
      if (on) {
        lastLevel = -1;
        ctx.resume();
      } else if (ctx && masterGain) {
        const now = ctx.currentTime;
        masterGain.gain.cancelScheduledValues(now);
        masterGain.gain.setTargetAtTime(0, now, 0.08);
        suspendTimer = setTimeout(() => { if (!on) ctx?.suspend(); }, 350);
      }
      return on;
    },
    get active() { return on; },
    /**
     * `level` 0–1; `deep`: a bigger rocket (Starship) is lower and heavier;
     * `altitudeKm`: attenuates atmospheric crackle & treble into muffled vacuum
     * structural vibration as the vehicle climbs out of the air.
     */
    set(level, deep = false, altitudeKm = 0) {
      if (!ctx || !on) return;
      const alt = Math.max(0, altitudeKm);
      if (Math.abs(level - lastLevel) < 1e-3 && deep === lastDeep && Math.abs(alt - lastAlt) < 0.25) return;
      lastLevel = level;
      lastDeep = deep;
      lastAlt = alt;

      const now = ctx.currentTime;
      // 1 at sea level, ~0.16 at 25 km, <0.01 above 65 km.
      const air = Math.exp(-alt / 14);
      const vac = 1 - air;

      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(level * 0.52, now, 0.12);

      // Broadband roar: full open roar in dense air, muffled structural thrum in vacuum.
      const roarCut = air * ((deep ? 220 : 300) + level * (deep ? 620 : 960)) + vac * (deep ? 105 : 140);
      roarFilter.frequency.cancelScheduledValues(now);
      roarFilter.frequency.setTargetAtTime(roarCut, now, 0.18);
      roarGain.gain.cancelScheduledValues(now);
      roarGain.gain.setTargetAtTime(0.45 + 0.45 * air, now, 0.18);

      // Sub-bass body rumble (30–90 Hz): deeper for Starship, persists softly as hull vibration in vacuum.
      const subHz = (deep ? 44 : 62) * (0.85 + 0.2 * air) + level * (deep ? 14 : 18) * air;
      subFilter.frequency.cancelScheduledValues(now);
      subFilter.frequency.setTargetAtTime(subHz, now, 0.2);
      subGain.gain.cancelScheduledValues(now);
      subGain.gain.setTargetAtTime((deep ? 1.15 : 0.85) * (0.48 + 0.52 * air), now, 0.18);

      // Supersonic exhaust crackle: intense in thick lower atmosphere, silent in vacuum.
      const crackle = Math.max(0, level - 0.12) * (air ** 1.35) * (deep ? 0.46 : 0.38);
      crackleGain.gain.cancelScheduledValues(now);
      crackleGain.gain.setTargetAtTime(crackle, now, 0.14);
      crackleFilter.frequency.cancelScheduledValues(now);
      crackleFilter.frequency.setTargetAtTime(deep ? 1350 : 1950, now, 0.2);
    },
  };
}
