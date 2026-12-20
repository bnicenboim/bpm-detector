/* Tempo from a list of event times (ms). No page access: runs in the browser and in Node.

   Each event gets a beat index k. Normally k goes up by one per event; with the
   stray-tap rule on, an event that lands about m beats after the previous kept
   one gets k + m (a missed tap), and one that fits no beat is ignored. MIDI clock
   sends 24 pulses per beat, so there k counts pulses and `per` is 24. */
(function (root) {
  'use strict';

  const median = a => {
    const s = [...a].sort((x, y) => x - y), h = s.length >> 1;
    return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  };

  // Least-squares line t = a + p * k through the events in s.
  function fit(s) {
    let mk = 0, mt = 0;
    for (const x of s) { mk += x.k; mt += x.t; }
    mk /= s.length; mt /= s.length;
    let sxy = 0, sxx = 0;
    for (const x of s) { const d = x.k - mk; sxy += d * (x.t - mt); sxx += d * d; }
    const p = sxy / sxx;
    return { p, a: mt - p * mk };
  }

  // Milliseconds per index step from the kept events.
  function estimate(kept, method, win, ema, per) {
    if (kept.length < 2) return null;
    if (method === 'ema') return ema;
    const s = method === 'all' ? kept : kept.slice(-win);
    const first = s[0], last = s[s.length - 1];
    if (method === 'mean' || method === 'all') return (last.t - first.t) / (last.k - first.k);
    if (method === 'median') {
      // Gaps of a whole beat: for MIDI, single pulse gaps rounded to 1 ms would bias the median.
      const r = [], g = Math.min(per, s.length - 1);
      for (let i = g; i < s.length; i++) r.push((s[i].t - s[i - g].t) / (s[i].k - s[i - g].k));
      return median(r);
    }
    return fit(s).p;
  }

  /* times: ascending event times in ms.
     o.method: 'fit' | 'mean' | 'median' | 'ema' | 'all'
     o.win: taps (or beats, for MIDI) used by fit, mean and median
     o.alpha: share of each new interval that the 'ema' estimate takes in
     o.strays, o.tol: stray-tap rule and its tolerance (share of a beat)
     o.per: events per beat (1 for taps, 24 for MIDI clock)
     o.since: the per-beat estimates kept for display start here (ms); the final one is always computed */
  function process(times, o) {
    const per = o.per || 1;
    const win = Math.max(2, Math.round((o.win - 1) * per) + 1);
    const alpha = 1 - Math.pow(1 - o.alpha, 1 / per);
    const strays = o.strays && per === 1;
    const since = o.since == null ? -Infinity : o.since;
    const same = (x, y) => Math.abs(y / x - 1) <= o.tol;
    let kept = [], p = null, ema = null;
    const taps = [], beats = [];

    for (const t of times) {
      const tap = { t, k: 0, kind: 'ok' };
      taps.push(tap);
      if (!kept.length) { kept.push(tap); beats.push(tap); continue; }
      const prev = kept[kept.length - 1];
      let dk = 1;
      if (strays && p > 0) {
        const r = (t - prev.t) / p;
        if (Math.abs(r - 1) > o.tol) {
          // Off the expected beat. If the last three taps agree on another tempo, start over from them.
          const a = taps[taps.length - 3], b = taps[taps.length - 2];
          if (a && same(b.t - a.t, t - b.t)) {
            kept = [a, b, tap];
            kept.forEach((x, j) => Object.assign(x, { k: j, kind: 'ok' }));
            p = ema = (t - a.t) / 2;
            for (const x of [b, tap]) {
              x.inst = 60000 / (x === b ? b.t - a.t : t - b.t);
              x.est = 60000 / p;
              if (!beats.includes(x)) beats.push(x);
            }
            continue;
          }
          if (Math.abs(r - 2) <= o.tol) { dk = 2; tap.kind = 'missed'; }
          else { tap.kind = 'stray'; continue; }
        }
      }
      tap.k = prev.k + dk;
      kept.push(tap);
      const step = (t - prev.t) / dk;
      ema = ema == null ? step : ema + alpha * (step - ema);
      const onBeat = tap.k % per === 0, last = t === times[times.length - 1];
      if (strays || last || (onBeat && t >= since)) p = estimate(kept, o.method, win, ema, per);
      if (onBeat) {
        // For display: the tempo of this beat alone, and the estimate after it.
        const b = beats[beats.length - 1];
        tap.inst = 60000 * (tap.k - b.k) / per / (t - b.t);
        if (t >= since && p > 0) tap.est = 60000 / (p * per);
        beats.push(tap);
      }
    }

    const out = { taps, beats, kept, bpm: null, period: null, a: null, spread: null };
    if (!(p > 0) || !isFinite(p)) return out;
    out.period = p * per;
    out.bpm = 60000 / out.period;
    // Phase of the beat grid and how far the recent events sit from it.
    const s = o.method === 'all' ? kept : kept.slice(-win);
    out.a = s.reduce((acc, x) => acc + x.t - p * x.k, 0) / s.length;
    const dof = s.length - (o.method === 'fit' ? 2 : 1);
    if (dof > 0) {
      const ss = s.reduce((acc, x) => acc + (x.t - out.a - p * x.k) ** 2, 0);
      out.spread = Math.sqrt(ss / dof);
    }
    out.k0 = kept[0].k;
    out.per = per;
    return out;
  }

  const Tempo = { process, fit, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = Tempo;
  else root.Tempo = Tempo;
})(this);
