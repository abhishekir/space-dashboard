/**
 * Engine noise, made on the spot rather than recorded: brown noise through a
 * low-pass filter, with the crackle of a slower one over it. Off until asked for.
 */
export function createEngineSound() {
  let ctx = null, gain = null, filter = null, on = false;
  let suspendTimer = 0, lastLevel = -1, lastDeep = null;

  function build() {
    ctx = new AudioContext();
    const n = ctx.sampleRate * 4;
    const buffer = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buffer.getChannelData(c);
      let brown = 0, swell = 0;
      for (let i = 0; i < n; i++) {
        const white = Math.random() * 2 - 1;
        brown = (brown + 0.02 * white) / 1.02;
        swell += ((Math.random() ** 6) - swell) * 0.0012;
        d[i] = brown * 3.2 * (0.7 + swell * 2.4) + white * 0.05 * swell;
      }
      // The two ends have to meet, or it ticks once every four seconds.
      const f = Math.floor(ctx.sampleRate * 0.25);
      for (let i = 0; i < f; i++) d[i] = d[i] * (i / f) + d[n - f + i] * (1 - i / f);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopEnd = 3.75;
    filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 400;
    gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(ctx.destination);
    source.start();
  }

  // The volume follows the flight, which stops while the tab is hidden: left
  // alone, the engines would run on at their last level behind another tab.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) ctx?.suspend();
    else if (on) ctx.resume();
  });

  return {
    toggle() {
      on = !on;
      clearTimeout(suspendTimer);
      if (on && !ctx) build();
      if (on) {
        lastLevel = -1;
        ctx.resume();
      } else if (ctx && gain) {
        const now = ctx.currentTime;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setTargetAtTime(0, now, 0.08);
        suspendTimer = setTimeout(() => { if (!on) ctx?.suspend(); }, 350);
      }
      return on;
    },
    /** `level` 0–1; `deep`: a bigger rocket is lower as well as louder. */
    set(level, deep = false) {
      if (!ctx || !on) return;
      if (Math.abs(level - lastLevel) < 1e-3 && deep === lastDeep) return;
      lastLevel = level;
      lastDeep = deep;
      const now = ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(level * 0.5, now, 0.12);
      filter.frequency.cancelScheduledValues(now);
      filter.frequency.setTargetAtTime((deep ? 180 : 260) + level * (deep ? 520 : 900), now, 0.2);
    },
  };
}
