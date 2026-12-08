// Sounds for the Epic raffle spin, all made here with the Web Audio API (no
// audio files, nothing copyrighted): a drumroll, wheel ticks, a big hit, a win
// fanfare and a crowd-like cheer. Nothing is created until `unlockSound()` runs
// from a click (browsers only allow audio after one), and nothing plays while
// the sound is off.

type Ctx = { ctx: AudioContext; out: GainNode; noise: AudioBuffer };

let audio: Ctx | null = null;
let enabled = false;
// Everything plays through this, so silence() can cut it all at once (even
// sounds already scheduled); a new one is made for the next sound.
let bus: GainNode | null = null;
let roll: { level: GainNode; stop: (at: number) => void } | null = null;

/** Call from a click. Creates (or wakes) the audio, if the sound is on. */
export function unlockSound() {
  if (!enabled || typeof window === "undefined") return;
  if (!audio) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    // A limiter, so stacked hits never clip on a projector's speakers.
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -10;
    limit.ratio.value = 12;
    const out = ctx.createGain();
    out.gain.value = 0.8;
    out.connect(limit).connect(ctx.destination);
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    audio = { ctx, out, noise };
  }
  if (audio.ctx.state === "suspended") void audio.ctx.resume();
}

/** Sound on or off. Off silences anything playing at once. */
export function setSoundEnabled(on: boolean) {
  enabled = on;
  if (!audio) return;
  const { ctx, out } = audio;
  out.gain.cancelScheduledValues(ctx.currentTime);
  out.gain.setTargetAtTime(on ? 0.8 : 0, ctx.currentTime, 0.02);
  if (!on) stopDrumroll(false);
}

function ready(): Ctx | null {
  return enabled && audio && audio.ctx.state !== "closed" ? audio : null;
}

function out(a: Ctx): GainNode {
  if (!bus) {
    bus = a.ctx.createGain();
    bus.connect(a.out);
  }
  return bus;
}

function noiseHit(a: Ctx, at: number, opts: { type: BiquadFilterType; freq: number; q?: number; gain: number; decay: number; dest?: AudioNode }) {
  const src = a.ctx.createBufferSource();
  src.buffer = a.noise;
  src.playbackRate.value = 0.9 + Math.random() * 0.2;
  const f = a.ctx.createBiquadFilter();
  f.type = opts.type;
  f.frequency.value = opts.freq;
  if (opts.q) f.Q.value = opts.q;
  const g = a.ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(opts.gain, at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, at + opts.decay);
  src.connect(f).connect(g).connect(opts.dest ?? out(a));
  src.start(at, Math.random() * Math.max(0, 1.9 - opts.decay), opts.decay + 0.05);
}

function tone(a: Ctx, at: number, opts: { type: OscillatorType; from: number; to?: number; gain: number; decay: number; attack?: number; dest?: AudioNode }) {
  const o = a.ctx.createOscillator();
  o.type = opts.type;
  o.frequency.setValueAtTime(opts.from, at);
  if (opts.to) o.frequency.exponentialRampToValueAtTime(opts.to, at + opts.decay);
  const g = a.ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(opts.gain, at + (opts.attack ?? 0.005));
  g.gain.exponentialRampToValueAtTime(0.0001, at + opts.decay);
  o.connect(g).connect(opts.dest ?? out(a));
  o.start(at);
  o.stop(at + opts.decay + 0.05);
}

/**
 * A snare drumroll that swells over `ms` milliseconds, then holds until
 * drumrollTo() or stopDrumroll(). A continuous buzz roll (noise whose loudness
 * pulses about 22 times a second), so it never sounds like separate ticks.
 */
export function startDrumroll(ms: number) {
  const a = ready();
  if (!a) return;
  stopDrumroll(false);
  const { ctx } = a;
  const now = ctx.currentTime;
  const level = ctx.createGain();
  level.gain.value = 1;
  level.connect(out(a));
  const swell = ctx.createGain();
  swell.gain.setValueAtTime(0.0001, now);
  swell.gain.exponentialRampToValueAtTime(0.35, now + 0.12);
  swell.gain.linearRampToValueAtTime(1, now + Math.max(0.2, ms / 1000));
  swell.connect(level);
  const src = ctx.createBufferSource();
  src.buffer = a.noise;
  src.loop = true;
  // The snare wires, and a little of the drum's body.
  const wires = ctx.createBiquadFilter();
  wires.type = "bandpass";
  wires.frequency.value = 3000;
  wires.Q.value = 0.6;
  const body = ctx.createBiquadFilter();
  body.type = "bandpass";
  body.frequency.value = 230;
  body.Q.value = 1.5;
  const bodyGain = ctx.createGain();
  bodyGain.gain.value = 1.2;
  // The strokes: a sawtooth on the loudness (a quick rise, then a decay).
  const strokes = ctx.createGain();
  strokes.gain.value = 0.55;
  const lfo = ctx.createOscillator();
  lfo.type = "sawtooth";
  lfo.frequency.value = 22;
  const depth = ctx.createGain();
  depth.gain.value = -0.3;
  lfo.connect(depth).connect(strokes.gain);
  const flutter = ctx.createOscillator();
  flutter.frequency.value = 0.9;
  const flutterDepth = ctx.createGain();
  flutterDepth.gain.value = 0.08;
  flutter.connect(flutterDepth).connect(strokes.gain);
  src.connect(wires).connect(strokes);
  src.connect(body).connect(bodyGain).connect(strokes);
  strokes.connect(swell);
  src.start(now);
  lfo.start(now);
  flutter.start(now);
  roll = {
    level,
    stop: (at) => {
      for (const n of [src, lfo, flutter]) n.stop(at);
    },
  };
}

/** Takes the drumroll to `level` (1 = full) over about `sec` seconds. */
export function drumrollTo(level: number, sec: number) {
  if (!roll || !audio) return;
  roll.level.gain.setTargetAtTime(level, audio.ctx.currentTime, Math.max(0.01, sec / 3));
}

/** Ends the drumroll (a short fade, or a cut if `fade` is false). */
export function stopDrumroll(fade = true) {
  if (!roll || !audio) {
    roll = null;
    return;
  }
  const { level, stop } = roll;
  const now = audio.ctx.currentTime;
  level.gain.cancelScheduledValues(now);
  level.gain.setTargetAtTime(0, now, fade ? 0.05 : 0.006);
  stop(now + (fade ? 0.4 : 0.08));
  setTimeout(() => level.disconnect(), 500);
  roll = null;
}

/** The low boom under each countdown number. */
export function boom() {
  const a = ready();
  if (!a) return;
  const at = a.ctx.currentTime;
  tone(a, at, { type: "sine", from: 140, to: 42, gain: 0.9, decay: 0.55 });
  noiseHit(a, at, { type: "lowpass", freq: 500, gain: 0.5, decay: 0.18 });
}

/**
 * One wheel tick, `inSec` seconds from now (to keep ticks evenly spaced when
 * several fall in one frame). `loud` 0 to 1: the slower the wheel, the louder.
 * How many play is up to the caller (epicTicker caps them).
 */
export function tick(loud: number, inSec = 0) {
  const a = ready();
  if (!a) return;
  const at = a.ctx.currentTime + Math.max(0, inSec);
  const l = Math.max(0.05, Math.min(1, loud));
  tone(a, at, { type: "square", from: 2400, to: 1300, gain: 0.05 + 0.4 * l, decay: 0.03 + 0.03 * l, attack: 0.001 });
  noiseHit(a, at, { type: "highpass", freq: 4000, gain: 0.08 + 0.45 * l, decay: 0.02 + 0.02 * l });
}

/** The big hit at the reveal: a boom, a crack and a crash cymbal. */
export function bigHit() {
  const a = ready();
  if (!a) return;
  stopDrumroll(false);
  const at = a.ctx.currentTime;
  tone(a, at, { type: "sine", from: 120, to: 35, gain: 1, decay: 0.9 });
  noiseHit(a, at, { type: "bandpass", freq: 900, q: 0.8, gain: 0.9, decay: 0.25 });
  noiseHit(a, at, { type: "highpass", freq: 5000, gain: 0.55, decay: 2.2 });
}

/** A short brass-like fanfare, then a crowd-like cheer. */
export function winSting() {
  const a = ready();
  if (!a) return;
  const at = a.ctx.currentTime + 0.05;
  const brass = a.ctx.createBiquadFilter();
  brass.type = "lowpass";
  brass.frequency.value = 2600;
  brass.connect(out(a));
  // G4 C5 E5, then a held C major chord.
  const notes: [number, number, number][] = [
    [392, 0, 0.16],
    [523.25, 0.13, 0.16],
    [659.25, 0.26, 0.16],
  ];
  for (const [f, t, d] of notes) {
    for (const detune of [-4, 4]) {
      const o = a.ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = f;
      o.detune.value = detune;
      const g = a.ctx.createGain();
      g.gain.setValueAtTime(0.0001, at + t);
      g.gain.exponentialRampToValueAtTime(0.12, at + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, at + t + d);
      o.connect(g).connect(brass);
      o.start(at + t);
      o.stop(at + t + d + 0.05);
    }
  }
  for (const f of [523.25, 659.25, 783.99, 1046.5]) {
    for (const detune of [-5, 5]) {
      const o = a.ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = f;
      o.detune.value = detune;
      const g = a.ctx.createGain();
      g.gain.setValueAtTime(0.0001, at + 0.4);
      g.gain.exponentialRampToValueAtTime(0.09, at + 0.45);
      g.gain.setValueAtTime(0.09, at + 1.1);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 1.9);
      o.connect(g).connect(brass);
      o.start(at + 0.4);
      o.stop(at + 2);
    }
  }
  cheer(a, at + 0.2);
}

// Filtered noise that swells and flickers, like a crowd cheering.
function cheer(a: Ctx, at: number) {
  const { ctx } = a;
  const src = ctx.createBufferSource();
  src.buffer = a.noise;
  src.loop = true;
  const bands = [
    [700, 0.9],
    [1600, 1.2],
    [3200, 1.5],
  ].map(([freq, q]) => {
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  });
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(0.5, at + 0.35);
  env.gain.setValueAtTime(0.5, at + 1.8);
  env.gain.exponentialRampToValueAtTime(0.0001, at + 3.6);
  // Many voices: a few slow, random wobbles on the loudness.
  const wobble = ctx.createGain();
  wobble.gain.value = 0.7;
  for (const rate of [5.3, 7.9, 11.3]) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = rate + Math.random();
    const depth = ctx.createGain();
    depth.gain.value = 0.12;
    lfo.connect(depth).connect(wobble.gain);
    lfo.start(at);
    lfo.stop(at + 3.7);
  }
  for (const b of bands) src.connect(b).connect(wobble);
  wobble.connect(env).connect(out(a));
  src.start(at);
  src.stop(at + 3.7);
}

/** Every sound stops at once, even ones already scheduled (Exit, or skipping to the end). */
export function silence() {
  stopDrumroll(false);
  if (bus && audio) {
    const b = bus;
    b.gain.cancelScheduledValues(audio.ctx.currentTime);
    b.gain.setTargetAtTime(0, audio.ctx.currentTime, 0.004);
    setTimeout(() => b.disconnect(), 120);
  }
  bus = null;
}
