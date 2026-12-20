/* BPM detector: screen taps, microphone taps, or MIDI clock. The tempo math is in tempo.js. */
(() => {
'use strict';
const $ = id => document.getElementById(id);

// ---------- settings ----------
const KEY = 'bpmDetectorSettings';
const DEF = { src: 'tap', method: 'fit', win: 8, alpha: 0.3, strays: true, tol: 0.25, reset: 2, dec: 0, sens: 5, gap: 100, midiIn: 'all', micIn: '' };
const cfg = { ...DEF };
try { Object.assign(cfg, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) { /* no storage */ }
// Stored values that are no longer valid fall back to the defaults.
const CHOICES = { src: ['tap', 'mic', 'midi'], method: ['fit', 'mean', 'median', 'ema', 'all'], dec: [0, 1] };
const RANGES = { win: [2, 16], alpha: [0.05, 0.8], tol: [0.1, 0.45], reset: [0.5, 10], sens: [1, 10], gap: [40, 300] };
for (const k in DEF) {
  const v = cfg[k], c = CHOICES[k], r = RANGES[k];
  if (typeof v !== typeof DEF[k] || (c && !c.includes(v)) || (r && !(v >= r[0] && v <= r[1]))) cfg[k] = DEF[k];
}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { /* no storage */ } };

const NOTES = {
  fit: 'Draws the straight line that comes closest to the times of the last taps; its slope is the beat. Every tap counts, so one uneven tap moves the result less than in an average.',
  mean: 'The average of the intervals between the last taps. The middle taps cancel out, so only the first and the last tap of the window decide the result.',
  median: 'The middle value of the last intervals. One wild interval does not move it, but with few taps it jumps from value to value.',
  ema: 'Each new interval moves the estimate part of the way toward it. A higher follow speed reacts faster to a tempo change, and also to every uneven tap.',
  all: 'The average from the first tap until now. The steadiest choice for a constant tempo, but it does not follow a tempo change: pause or press Reset to start over.',
};

// ---------- tempo state ----------
let times = [];      // event times (ms, page clock) of the current run
let res = null;      // Tempo.process(times) for the current run
let ghost = null;    // the previous run, drawn faded
let lastEvent = -1e9;
let midiStopped = false;

const per = () => (cfg.src === 'midi' ? 24 : 1);
const opts = () => ({
  method: cfg.method, win: cfg.win, alpha: cfg.alpha, strays: cfg.strays, tol: cfg.tol, per: per(),
  since: per() > 1 ? performance.now() - 30000 : null,   // MIDI: per-beat estimates only for the plot
});

function recompute() {
  res = times.length ? Tempo.process(times, opts()) : null;
  show();
  wake();
}

function newRun() {
  if (res) ghost = { taps: res.taps, beats: res.beats };
  times = [];
  res = null;
  clockFrom = null;
}

function reset() {
  newRun();
  ghost = null;
  show();
  wake();
}

function addEvent(t) {
  if (!(t > 0 && t < 1e11)) t = performance.now();
  const n = per();
  // A second finger or a bounce within 30 ms is the same tap.
  if (n === 1 && times.length && t - times[times.length - 1] < 30) return;
  if (times.length && t - times[times.length - 1] > cfg.reset * 1000) newRun();
  times.push(t);
  const cap = n === 24 ? 24 * 256 : 400;
  // Drop whole beats only, so that MIDI beats stay on pulse 0 of 24.
  if (times.length > cap) times.splice(0, Math.ceil((times.length - cap) / n) * n);
  lastEvent = t;
  // MIDI clock pulses are contiguous, so a beat starts every 24th one; recompute only there.
  if (n > 1 && (times.length - 1) % n !== 0) return;
  recompute();
  flash();
}

// ---------- display ----------
const pad = $('pad');
let flashTimer = 0;
function flash() {
  pad.classList.add('hit');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => pad.classList.remove('hit'), 90);
}

let hintText = '';
function hint(text) { hintText = text; show(); }

function show() {
  const big = $('bpm');
  big.firstChild.nodeValue = res && res.bpm ? res.bpm.toFixed(cfg.dec) : '\u2013';
  big.querySelector('small').hidden = !(res && res.bpm);
  let info = '';
  if (res) {
    if (cfg.src === 'midi') {
      const b = res.beats.length;
      info = `${b} beat${b === 1 ? '' : 's'}`;
      if (res.spread != null) info += `, clock jitter ${res.spread.toFixed(1)} ms`;
      if (midiStopped) info += ', clock stopped';
    } else {
      const n = res.kept.length, odd = res.taps.filter(x => x.kind === 'stray').length;
      info = `${n} tap${n === 1 ? '' : 's'}`;
      if (res.spread != null) info += `, spread ${Math.round(res.spread)} ms`;
      if (odd) info += `, ${odd} ignored`;
    }
  }
  $('info').textContent = info;
  $('hint').textContent = times.length ? '' : hintText;
  stale();
}

function stale() {
  $('bpm').classList.toggle('stale', performance.now() - lastEvent > cfg.reset * 1000);
}
setInterval(stale, 250);

// Canvas: taps on a time line (top), the tempo of each beat and the estimate (bottom).
let colors = {};
function readColors() {
  const s = getComputedStyle(document.documentElement);
  for (const k of ['fg', 'fg2', 'border', 'amber', 'green', 'red']) colors[k] = s.getPropertyValue('--' + k).trim();
}
readColors();
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { readColors(); draw(); });

let raf = 0;
function wake() { if (!raf) raf = requestAnimationFrame(loop); }
function loop() {
  raf = 0;
  draw();
  const span = viewSpan();
  if (performance.now() - lastEvent < span + 500 || listening) wake();
}
const viewSpan = () => Math.min(12000, Math.max(4000, (res && res.period ? res.period : 600) * 8));

function draw() {
  const c = $('plot'), dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const now = performance.now(), span = viewSpan();
  const xNow = w * 0.88, X = t => xNow - (now - t) / span * xNow;
  const t0 = now - span, t1 = now + span * (w - xNow) / xNow;
  const top = 16, mid = Math.round(h * 0.46), lo = mid + 22, hi = h - 16;

  // Now line, and the beat grid the estimate predicts (dashed after now).
  g.globalAlpha = 0.5;
  g.fillStyle = colors.border;
  g.fillRect(Math.round(xNow), top - 6, 1, hi - top + 12);
  if (res && res.period >= 30) {
    const P = res.period, j0 = Math.max(res.k0 / res.per, Math.ceil((t0 - res.a) / P)), j1 = Math.floor((t1 - res.a) / P);
    g.strokeStyle = colors.fg2;
    g.lineWidth = 1;
    for (let j = j0; j <= j1; j++) {
      const t = res.a + j * P, x = Math.round(X(t)) + 0.5;
      g.setLineDash(t > now ? [3, 4] : []);
      g.beginPath(); g.moveTo(x, top); g.lineTo(x, mid); g.stroke();
    }
    g.setLineDash([]);
  }
  g.globalAlpha = 1;

  // Taps (MIDI: one mark per beat).
  const marks = (run, faded) => {
    if (!run) return;
    const list = cfg.src === 'midi' ? run.beats : run.taps;
    for (const m of list) {
      if (m.t < t0 || m.t > now) continue;
      const age = (now - m.t) / span;
      g.globalAlpha = faded ? 0.25 : 1 - 0.6 * age;
      const stray = m.kind === 'stray';
      g.fillStyle = faded ? colors.fg2 : stray ? colors.red : colors.amber;
      const x = X(m.t);
      if (stray) g.fillRect(x - 1.5, top + (mid - top) * 0.45, 3, (mid - top) * 0.55);
      else g.fillRect(x - 2, top, 4, mid - top);
    }
  };
  marks(ghost, true);
  marks(res, false);
  g.globalAlpha = 1;

  // Tempo lane: a dot per beat (the tempo of that interval alone) and the running estimate.
  const center = res && res.bpm ? res.bpm : null;
  if (!center) return;
  const beats = res.beats.filter(b => b.inst && b.est && b.t >= t0 - span);
  let dev = center * 0.06;
  for (const b of beats) if (b.t >= t0) dev = Math.max(dev, Math.abs(b.inst - center) * 1.15);
  dev = Math.min(dev, center * 0.4);
  const ym = (lo + hi) / 2, half = (hi - lo) / 2;
  const Y = v => Math.max(lo, Math.min(hi, ym - (v - center) / dev * half));

  g.font = "11px 'IBM Plex Mono', monospace";
  g.fillStyle = colors.fg2;
  g.textBaseline = 'middle';
  g.fillText(Math.round(center + dev), 6, lo);
  g.fillText(Math.round(center - dev), 6, hi);
  g.globalAlpha = 0.5;
  g.fillRect(34, Math.round(ym), w - 34, 1);
  g.globalAlpha = 1;

  if (beats.length) {
    g.strokeStyle = colors.amber;
    g.lineWidth = 2;
    g.beginPath();
    beats.forEach((b, i) => {
      const x = Math.max(34, X(b.t)), x2 = i + 1 < beats.length ? X(beats[i + 1].t) : xNow;
      if (i === 0) g.moveTo(x, Y(b.est)); else g.lineTo(x, Y(b.est));
      g.lineTo(Math.max(34, x2), Y(b.est));
    });
    g.stroke();
  }
  for (const b of beats) {
    if (b.t < t0) continue;
    const d = Math.abs(b.inst / b.est - 1);
    g.fillStyle = d < 0.03 ? colors.green : d < 0.07 ? colors.amber : colors.red;
    g.beginPath(); g.arc(X(b.t), Y(b.inst), 4, 0, 2 * Math.PI); g.fill();
  }
}
new ResizeObserver(() => draw()).observe($('plot'));

// ---------- screen taps ----------
pad.addEventListener('pointerdown', e => {
  if (cfg.src !== 'tap' || e.button > 0) return;
  e.preventDefault();
  addEvent(e.timeStamp);
});
document.addEventListener('keydown', e => {
  if (e.repeat || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.code === 'Space' && cfg.src === 'tap') { e.preventDefault(); addEvent(e.timeStamp); }
  if (e.code === 'Escape') reset();
});
$('reset').addEventListener('click', reset);

// ---------- microphone ----------
// Runs on the audio thread: a high-passed level with a fast and a slow envelope;
// a tap is where the fast one jumps above both a floor and `ratio` times the slow one.
const WORKLET = `
class TapDetector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = 4; this.floor = 0.02; this.gap = 0.1;
    this.hp = 0; this.px = 0; this.fast = 0; this.slow = 0; this.last = -1; this.peak = 0; this.blocks = 0;
    this.port.onmessage = e => Object.assign(this, e.data);
  }
  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    if (!x) return true;
    const sr = sampleRate;
    const c = Math.exp(-2 * Math.PI * 150 / sr);
    const rel = Math.exp(-1 / (0.01 * sr));
    const a = 1 - Math.exp(-1 / (0.2 * sr));
    for (let i = 0; i < x.length; i++) {
      this.hp = c * (this.hp + x[i] - this.px); this.px = x[i];
      const v = Math.abs(this.hp);
      this.fast = v > this.fast ? v : this.fast * rel;
      const t = currentTime + i / sr;
      if (this.fast > this.floor && this.fast > this.slow * this.ratio && t - this.last > this.gap) {
        this.last = t;
        this.port.postMessage({ tap: t });
      }
      this.slow += a * (this.fast - this.slow);
      if (v > this.peak) this.peak = v;
    }
    if (++this.blocks % 8 === 0) { this.port.postMessage({ level: this.peak }); this.peak = 0; }
    return true;
  }
}
registerProcessor('tap-detector', TapDetector);`;

let ac = null, stream = null, node = null, source = null, sink = null, offset = 0, listening = false, workletReady = false;
let micToken = 0;   // a newer start or a stop makes an unfinished start give up

const micParams = () => ({ ratio: 1.5 + (10 - cfg.sens) * 0.5, floor: 10 ** -(1.5 + cfg.sens * 0.3), gap: cfg.gap / 1000 });

async function startMic() {
  if (!window.isSecureContext) { hint(INSECURE); return; }
  if (!navigator.mediaDevices || !window.AudioWorkletNode) {
    hint('This browser cannot listen for taps. Use a recent Chrome, Edge, Firefox, or Safari.');
    return;
  }
  const my = ++micToken;
  $('listen').disabled = true;
  hint('Asking for the microphone\u2026');
  try {
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let st;
    try {
      st = await navigator.mediaDevices.getUserMedia({ audio: cfg.micIn ? { ...audio, deviceId: { exact: cfg.micIn } } : audio });
    } catch (e) {
      if (!cfg.micIn || e.name === 'NotAllowedError') throw e;
      st = await navigator.mediaDevices.getUserMedia({ audio });   // the chosen microphone is gone
    }
    if (my !== micToken) { st.getTracks().forEach(x => x.stop()); return; }
    stream = st;
    if (!ac) {
      ac = new AudioContext({ latencyHint: 'interactive' });
      // iOS suspends audio when the screen locks or a call comes in; the detector then hears nothing.
      ac.onstatechange = () => {
        if (listening && ac.state !== 'running') { stopMic(); hint('Listening stopped because the system paused audio. Press Start listening again.'); }
      };
    }
    await ac.resume();
    if (!workletReady) {
      // A page opened as a file cannot load the detector from a blob: URL, but can from a data: URL.
      try {
        await ac.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
      } catch (e) {
        await ac.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(WORKLET));
      }
      workletReady = true;
    }
    if (my !== micToken) { stream.getTracks().forEach(x => x.stop()); stream = null; return; }
    source = ac.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ac, 'tap-detector');
    sink = ac.createGain();
    sink.gain.value = 0;
    source.connect(node).connect(sink).connect(ac.destination);
    node.port.postMessage(micParams());
    // Audio clock to page clock, fixed for the session so that intervals stay exact.
    offset = performance.now() - ac.currentTime * 1000;
    node.port.onmessage = e => {
      if (e.data.tap != null) addEvent(e.data.tap * 1000 + offset);
      else level(e.data.level);
    };
    listening = true;
    heard = 0;
    hint('Listening. Tap, clap, or play near the microphone.');
    fillMics();
    // Say why nothing happens: no sound at all, or sound that never crossed the threshold.
    setTimeout(() => {
      if (my !== micToken || times.length) return;
      hint(heard < 1e-4
        ? 'No sound is arriving from the microphone. Check that it is not muted in the system settings, or choose another one under Microphone below.'
        : 'Sound arrives, but no tap stood out. Tap louder or closer, or raise Sensitivity below.');
    }, 5000);
  } catch (err) {
    if (my !== micToken) return;
    stopMic();
    hint(err && err.name === 'NotAllowedError' ? 'The microphone was blocked. Allow it in the browser\u2019s site settings.' : 'The microphone could not start: ' + (err && err.message || err));
  }
  micButton();
  wake();
}

function stopMic() {
  micToken++;
  listening = false;
  if (source) source.disconnect();
  if (node) { node.port.onmessage = null; node.disconnect(); }
  if (sink) sink.disconnect();
  if (stream) stream.getTracks().forEach(t => t.stop());
  source = node = sink = stream = null;
  level(0);
  micButton();
}

let heard = 0;   // loudest level since listening started
function level(v) {
  if (v > heard) heard = v;
  const db = v > 0 ? 20 * Math.log10(v) : -99;
  $('level').style.width = Math.max(0, Math.min(1, (db + 80) / 80)) * 100 + '%';
}

async function fillMics() {
  try {
    const mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId);
    const sel = $('micIn');
    sel.replaceChildren(new Option('Default', ''), ...mics.filter(d => d.deviceId !== 'default').map((d, i) => new Option(d.label || 'Microphone ' + (i + 1), d.deviceId)));
    sel.value = mics.some(d => d.deviceId === cfg.micIn) ? cfg.micIn : '';
  } catch (e) { /* keep the list as it is */ }
}

function micButton() {
  const b = $('listen');
  b.disabled = false;
  b.hidden = cfg.src !== 'mic';
  b.textContent = listening ? 'Stop listening' : 'Start listening';
  b.classList.toggle('go', !listening);
}
const MIC_HINT = 'Press Start listening, then tap, clap, or play near the microphone.';
$('listen').addEventListener('click', () => (listening ? (stopMic(), hint(MIC_HINT)) : startMic()));

// ---------- MIDI clock ----------
let midi = null;
let clockFrom = null;   // with "All inputs", the input whose clock is followed
const INSECURE = 'The microphone and MIDI need a secure page. Open it over https, or on this computer as localhost.';

async function startMidi() {
  if (!window.isSecureContext) { hint(INSECURE); return; }
  if (!navigator.requestMIDIAccess) {
    hint('This browser has no Web MIDI. Use Chrome or Edge, on Android or a computer.');
    return;
  }
  try {
    midi = midi || await navigator.requestMIDIAccess();
  } catch (err) {
    hint('MIDI access was refused. Allow it in the browser\u2019s site settings.');
    return;
  }
  midi.onstatechange = () => { fillMidi(); bindMidi(); };
  fillMidi();
  bindMidi();
}

function fillMidi() {
  const sel = $('midiIn');
  const opts = [['all', 'All inputs']];
  for (const i of midi.inputs.values()) opts.push([i.id, i.name || i.id]);
  sel.replaceChildren(...opts.map(([v, t]) => new Option(t, v)));
  sel.value = opts.some(o => o[0] === cfg.midiIn) ? cfg.midiIn : 'all';
}

function bindMidi() {
  if (!midi) return;
  let n = 0;
  for (const i of midi.inputs.values()) {
    const on = cfg.src === 'midi' && (cfg.midiIn === 'all' || cfg.midiIn === i.id || !midi.inputs.has(cfg.midiIn));
    i.onmidimessage = on ? onMidi : null;
    if (on) n++;
  }
  if (cfg.src === 'midi') hint(n ? 'Waiting for MIDI clock. Start the clock on the device.' : 'No MIDI input found. Plug the device in over USB.');
}

function onMidi(e) {
  const s = e.data[0], from = e.target && e.target.id;
  if (s === 0xF8) {
    // Two ports sending the same clock would count every pulse twice: follow one.
    if (performance.now() - lastEvent > cfg.reset * 1000) clockFrom = null;
    if (clockFrom && from !== clockFrom) return;
    clockFrom = from;
    midiStopped = false;
    addEvent(e.timeStamp);
  } else if (s === 0xFA || s === 0xFB) { midiStopped = false; newRun(); show(); }   // Start, Continue
  else if (s === 0xFC) { midiStopped = true; show(); }                             // Stop
}

// ---------- source ----------
function setSrc(src) {
  if (cfg.src === 'mic' && src !== 'mic') stopMic();
  cfg.src = src;
  save();
  for (const b of document.querySelectorAll('.toggle button')) b.classList.toggle('on', b.dataset.src === src);
  pad.classList.toggle('idle', src !== 'tap');
  times = []; res = null; ghost = null; midiStopped = false;
  hintText = src === 'tap' ? (matchMedia('(hover: hover)').matches ? 'Tap here to the beat, or press the space bar.' : 'Tap here to the beat.') : src === 'mic' ? MIC_HINT : '';
  micButton();
  bindMidi();
  if (src === 'midi') startMidi();
  settingsShown();
  show();
  draw();
}
for (const b of document.querySelectorAll('.toggle button')) b.addEventListener('click', () => setSrc(b.dataset.src));

// ---------- settings controls ----------
function settingsShown() {
  $('winRow').hidden = cfg.method === 'ema' || cfg.method === 'all';
  $('alphaRow').hidden = cfg.method !== 'ema';
  $('tolRow').hidden = !cfg.strays;
  $('methodNote').textContent = NOTES[cfg.method];
  $('winOut').textContent = `${cfg.win} ${cfg.src === 'midi' ? 'beats' : 'taps'}`;
  $('alphaOut').textContent = Math.round(cfg.alpha * 100) + '%';
  $('tolOut').textContent = Math.round(cfg.tol * 100) + '%';
  $('sensOut').textContent = cfg.sens;
  $('gapOut').textContent = cfg.gap + ' ms';
}

const num = (lo, hi) => el => { const v = parseFloat(el.value); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null; };
const controls = [
  ['method', 'method', el => el.value, 'tempo'],
  ['win', 'win', num(2, 16), 'tempo'],
  ['alpha', 'alpha', num(0.05, 0.8), 'tempo'],
  ['strays', 'strays', el => el.checked, 'tempo'],
  ['tol', 'tol', num(0.1, 0.45), 'tempo'],
  ['reset_s', 'reset', num(0.5, 10), 'tempo'],
  ['dec', 'dec', num(0, 1), 'tempo'],
  ['sens', 'sens', num(1, 10), 'mic'],
  ['gap', 'gap', num(40, 300), 'mic'],
  ['midiIn', 'midiIn', el => el.value, 'midi'],
  ['micIn', 'micIn', el => el.value, 'micIn'],
];
for (const [id, key, read, kind] of controls) {
  const el = $(id);
  if (el.type === 'checkbox') el.checked = cfg[key]; else el.value = cfg[key];
  el.addEventListener(el.type === 'number' ? 'change' : 'input', () => {
    const v = read(el);
    if (v == null) { el.value = cfg[key]; return; }
    cfg[key] = v;
    save();
    settingsShown();
    if (kind === 'tempo' && times.length) recompute(); else show();
    if (kind === 'mic' && node) node.port.postMessage(micParams());
    if (kind === 'midi') bindMidi();
    if (kind === 'micIn' && listening) { stopMic(); startMic(); }
  });
}

setSrc(cfg.src);
window.app = { cfg, addEvent, reset, onMidi, get res() { return res; } }; // for tests
})();
