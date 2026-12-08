// Sounds for the Epic raffle spin, all made here with the Web Audio API (no
// audio files, nothing copyrighted): a drumroll, wheel ticks, a big hit, a win
// fanfare and a crowd-like cheer. Nothing is created until `unlockSound()` runs
// from a click (browsers only allow audio after one), and nothing plays while
// the sound is off.

type Ctx = { ctx: AudioContext; out: GainNode; noise: AudioBuffer };

let audio: Ctx | null = null;
let enabled = false;
let rollTimer: ReturnType<typeof setInterval> | null = null;
let rollGain: GainNode | null = null;
let lastTick = 0;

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
  src.connect(f).connect(g).connect(opts.dest ?? a.out);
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
  o.connect(g).connect(opts.dest ?? a.out);
  o.start(at);
  o.stop(at + opts.decay + 0.05);
}

/**
 * A snare drumroll that swells over `ms` milliseconds, then keeps going (at
 * full strength) until stopDrumroll().
 */
export function startDrumroll(ms: number) {
  const a = ready();
  if (!a) return;
  stopDrumroll(false);
  const { ctx } = a;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.45, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(1.6, ctx.currentTime + ms / 1000);
  gain.connect(a.out);
  rollGain = gain;
  let next = ctx.currentTime + 0.05;
  let n = 0;
  const schedule = () => {
    // Schedule a little ahead, so a busy page never makes the roll stutter.
    while (next < ctx.currentTime + 0.15) {
      const accent = n % 2 === 0 ? 1 : 0.7;
      noiseHit(a, next, { type: "highpass", freq: 1800, gain: 0.35 * accent, decay: 0.07, dest: gain });
      tone(a, next, { type: "triangle", from: 190, to: 150, gain: 0.18 * accent, decay: 0.05, dest: gain });
      next += 1 / 17 + (Math.random() - 0.5) * 0.006;
      n++;
    }
  };
  schedule();
  rollTimer = setInterval(schedule, 40);
}

/** Ends the drumroll (fading it out unless `fade` is false). */
export function stopDrumroll(fade = true) {
  if (rollTimer) clearInterval(rollTimer);
  rollTimer = null;
  if (rollGain && audio) {
    const g = rollGain;
    const now = audio.ctx.currentTime;
    g.gain.cancelScheduledValues(now);
    g.gain.setTargetAtTime(0, now, fade ? 0.04 : 0.005);
    setTimeout(() => g.disconnect(), 500);
  }
  rollGain = null;
}

/** The low boom under each countdown number. */
export function boom() {
  const a = ready();
  if (!a) return;
  const at = a.ctx.currentTime;
  tone(a, at, { type: "sine", from: 140, to: 42, gain: 0.9, decay: 0.55 });
  noiseHit(a, at, { type: "lowpass", freq: 500, gain: 0.5, decay: 0.18 });
}

/** One wheel tick. `loud` 0 to 1: the slower the wheel, the louder. */
export function tick(loud: number) {
  const a = ready();
  if (!a) return;
  const at = a.ctx.currentTime;
  // At full speed the ticks would be a buzz: at most about 25 a second.
  if (at - lastTick < 0.04) return;
  lastTick = at;
  const l = Math.max(0.05, Math.min(1, loud));
  tone(a, at, { type: "square", from: 2400, to: 1300, gain: 0.05 + 0.25 * l, decay: 0.03 + 0.03 * l, attack: 0.001 });
  noiseHit(a, at, { type: "highpass", freq: 4000, gain: 0.08 + 0.3 * l, decay: 0.02 + 0.02 * l });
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
  brass.connect(a.out);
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
  wobble.connect(env).connect(a.out);
  src.start(at);
  src.stop(at + 3.7);
}

/** Everything stops (leaving the page mid-spin). */
export function silence() {
  stopDrumroll(false);
}
