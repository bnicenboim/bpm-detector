// Node-only tests of tempo.js: node tests/tempo-test.js
const assert = require('node:assert');
const T = require('../tempo.js');

const base = { method: 'fit', win: 8, alpha: 0.3, strays: true, tol: 0.25 };
const beats = (bpm, n, t0 = 1000) => Array.from({ length: n }, (_, i) => t0 + i * 60000 / bpm);
const near = (x, y, d, msg) => assert.ok(Math.abs(x - y) <= d, `${msg}: ${x} vs ${y}`);

// Steady taps give the tempo with every method.
for (const method of ['fit', 'mean', 'median', 'ema', 'all']) {
  near(T.process(beats(120, 10), { ...base, method }).bpm, 120, 1e-9, method);
}

// A missed tap is filled in with the stray-tap rule, and lowers the tempo without it.
const missed = beats(120, 10).filter((_, i) => i !== 6);
const r1 = T.process(missed, base);
near(r1.bpm, 120, 1e-9, 'missed tap, rule on');
assert.strictEqual(r1.taps[6].kind, 'missed');
assert.ok(T.process(missed, { ...base, strays: false }).bpm < 110, 'missed tap, rule off');

// An extra tap between two beats is ignored.
const extra = [...beats(120, 10)];
extra.splice(6, 0, extra[5] + 220);
const r2 = T.process(extra, base);
near(r2.bpm, 120, 1e-9, 'extra tap');
assert.strictEqual(r2.taps[6].kind, 'stray');

// Tempo changes are followed once three taps agree on the new tempo.
for (const to of [90, 60, 80, 180, 240]) {
  const jump = [...beats(120, 8), ...beats(to, 8, 1000 + 8 * 500)];
  near(T.process(jump, base).bpm, to, 1e-9, `jump from 120 to ${to}`);
}

// An echo or a two-finger touch at the start is dropped.
for (const start of [[0, 120], [0, 4], [0, 500, 620]]) {
  const taps = [...start, ...beats(120, 10, start[start.length - 1] + 500)];
  near(T.process(taps, base).bpm, 120, 1e-9, `start ${start}`);
}

// Uneven taps: the fit varies less than the mean of the intervals.
let seed = 1;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
const sd = a => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const est = { fit: [], mean: [], median: [] };
for (let i = 0; i < 2000; i++) {
  const taps = beats(120, 8).map(t => t + 20 * gauss());
  for (const method in est) est[method].push(T.process(taps, { ...base, method, strays: false }).bpm);
}
const sds = Object.fromEntries(Object.entries(est).map(([m, v]) => [m, sd(v)]));
console.log('sd of the bpm from 8 taps with 20 ms jitter:', sds);
assert.ok(sds.fit < sds.mean && sds.fit < sds.median, 'fit is the steadiest');

// MIDI clock: 24 pulses per beat with 1 ms jitter.
const pulses = Array.from({ length: 24 * 16 }, (_, i) => 1000 + i * 2500 / 96 + gauss());
const r4 = T.process(pulses, { ...base, per: 24 });
near(r4.bpm, 96, 0.1, 'midi clock');
assert.strictEqual(r4.beats.length, 16);

// MIDI time stamps rounded to 1 ms do not bias the median.
for (const bpm of [97, 120, 133]) {
  const rounded = Array.from({ length: 24 * 16 }, (_, i) => Math.round(1000 + i * 2500 / bpm));
  near(T.process(rounded, { ...base, method: 'median', per: 24 }).bpm, bpm, 0.1, `median of rounded clock at ${bpm}`);
}

console.log('tempo tests passed');
