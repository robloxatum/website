// Sounds for the Epic raffle spin. The drumroll, the launch whoosh, the big
// hit and the cheer are recordings (public/sounds, all CC0: see CREDITS.md
// there); the wheel ticks and the countdown booms are made here with the Web
// Audio API. Nothing plays until `unlockSound()` runs from a click (browsers
// only allow audio after one), and nothing plays while the sound is off.

/** A sound that can't play must never interrupt the draw or the show. */
function quiet<A extends unknown[]>(play: (...args: A) => void) {
  return (...args: A) => {
    try {
      play(...args);
    } catch (e) {
      console.warn("Raffle sound failed", e);
    }
  };
}

type Ctx = { ctx: AudioContext; out: GainNode; noise: AudioBuffer };

let audio: Ctx | null = null;
let enabled = false;
// Everything plays through this, so silence() can cut it all at once (even
// sounds already scheduled); a new one is made for the next sound.
let bus: GainNode | null = null;
let roll: { level: GainNode | null; src: AudioBufferSourceNode | null; cancelled: boolean } | null = null;

type SoundName = "drumroll" | "whoosh" | "bigHit" | "cheer";
const FILES: Record<SoundName, string> = {
  drumroll: "/sounds/drumroll.mp3",
  whoosh: "/sounds/whoosh.mp3",
  bigHit: "/sounds/big-hit.mp3",
  cheer: "/sounds/cheer.mp3",
};
// Where the drumroll recording peaks (seconds in): the moment the wheel launches.
const DRUMROLL_PEAK_S = 4.15;
const buffers = new Map<SoundName, AudioBuffer>();
let loading: Promise<void> | null = null;

/**
 * Fetches and decodes the recordings, so they're ready before the spin.
 * Decoded on an offline context: no click needed, and an AudioBuffer plays on
 * any context. A file that fails is not played this time; the next call (each
 * spin with sound on makes one) tries it again, and only it.
 */
export function preloadSounds(): Promise<void> {
  if (loading) return loading;
  const missing = (Object.entries(FILES) as [SoundName, string][]).filter(([name]) => !buffers.has(name));
  if (!missing.length || typeof window === "undefined" || typeof OfflineAudioContext === "undefined") return Promise.resolve();
  loading = Promise.all(
    missing.map(async ([name, url]) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) }); // a stuck download can't block the next try
        if (!res.ok) return;
        const decoder = new OfflineAudioContext(2, 1, 48000);
        buffers.set(name, await decoder.decodeAudioData(await res.arrayBuffer()));
      } catch {
        // Missing or undecodable: silent until the next try.
      }
    }),
  ).then(() => {
    loading = null;
  });
  return loading;
}

/** Plays a recording through the show's bus; `offset`: seconds into it. */
function play(name: SoundName, opts: { gain: number; at?: number; offset?: number; fadeIn?: number }) {
  const a = ready();
  const buffer = buffers.get(name);
  if (!a || !buffer) return null;
  const at = opts.at ?? a.ctx.currentTime;
  const src = a.ctx.createBufferSource();
  src.buffer = buffer;
  const level = a.ctx.createGain();
  if (opts.fadeIn) {
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(opts.gain, at + opts.fadeIn);
  } else {
    level.gain.value = opts.gain;
  }
  src.connect(level).connect(out(a));
  src.start(at, Math.max(0, opts.offset ?? 0));
  src.onended = () => level.disconnect();
  return { src, level };
}

/** Call from a click. Creates (or wakes) the audio, if the sound is on. */
export const unlockSound = quiet(() => {
  if (!enabled || typeof window === "undefined") return;
  if (!audio) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    try {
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
    } catch (e) {
      void ctx.close().catch(() => {});
      throw e; // the next click tries again
    }
  }
  if (audio.ctx.state === "suspended") void audio.ctx.resume().catch(() => {});
});

/** Sound on or off. Off silences anything playing at once. */
export const setSoundEnabled = quiet((on: boolean) => {
  enabled = on;
  if (!audio) return;
  const { ctx, out } = audio;
  out.gain.cancelScheduledValues(ctx.currentTime);
  out.gain.setTargetAtTime(on ? 0.8 : 0, ctx.currentTime, 0.02);
  if (!on) stopDrumroll(false);
});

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
 * The drumroll, for the countdown: `ms` from now it reaches its peak (when
 * the wheel launches; stopDrumroll() then). Started part-way in so the build
 * fills the countdown. If the recording is still loading, it starts when it
 * arrives, at the point it would have reached by then.
 */
export const startDrumroll = quiet((ms: number) => {
  const a = ready();
  if (!a) return;
  stopDrumroll(false);
  const peakAt = a.ctx.currentTime + ms / 1000;
  const r: NonNullable<typeof roll> = { level: null, src: null, cancelled: false };
  roll = r;
  const go = quiet(() => {
    const b = ready();
    if (r.cancelled || !b) return;
    const now = b.ctx.currentTime;
    const left = peakAt - now;
    if (left <= 0.05) return;
    // A long countdown: wait, so the build still ends on the peak.
    const at = now + Math.max(0, left - DRUMROLL_PEAK_S);
    const played = play("drumroll", { gain: 0.9, at, offset: DRUMROLL_PEAK_S - Math.min(left, DRUMROLL_PEAK_S), fadeIn: 0.12 });
    if (played) Object.assign(r, played);
  });
  if (buffers.has("drumroll")) go();
  else void preloadSounds().then(go);
});

/** Ends the drumroll (a quick fade, or a cut if `fade` is false). */
export const stopDrumroll = quiet((fade: boolean = true) => {
  const r = roll;
  roll = null;
  if (!r) return;
  r.cancelled = true;
  if (!r.level || !r.src || !audio) return;
  const now = audio.ctx.currentTime;
  r.level.gain.cancelScheduledValues(now);
  r.level.gain.setTargetAtTime(0, now, fade ? 0.03 : 0.006);
  try {
    r.src.stop(now + (fade ? 0.2 : 0.05));
  } catch {
    // Already stopped.
  }
});

/** A short, soft whoosh as the wheel launches. */
export const whoosh = quiet(() => {
  play("whoosh", { gain: 0.55 });
});

/** The low boom under each countdown number. */
export const boom = quiet(() => {
  const a = ready();
  if (!a) return;
  const at = a.ctx.currentTime;
  tone(a, at, { type: "sine", from: 140, to: 42, gain: 0.9, decay: 0.55 });
  noiseHit(a, at, { type: "lowpass", freq: 500, gain: 0.5, decay: 0.18 });
});

/**
 * One wheel tick, `inSec` seconds from now (to keep ticks evenly spaced when
 * several fall in one frame). `loud` 0 to 1: the slower the wheel, the louder.
 * How many play is up to the caller (epicTicker caps them).
 */
export const tick = quiet((loud: number, inSec: number = 0) => {
  const a = ready();
  if (!a) return;
  const at = a.ctx.currentTime + Math.max(0, inSec);
  const l = Math.max(0.05, Math.min(1, loud));
  tone(a, at, { type: "square", from: 2400, to: 1300, gain: 0.05 + 0.4 * l, decay: 0.03 + 0.03 * l, attack: 0.001 });
  noiseHit(a, at, { type: "highpass", freq: 4000, gain: 0.08 + 0.45 * l, decay: 0.02 + 0.02 * l });
});

/** The big hit at the reveal (cuts any drumroll). */
export const bigHit = quiet(() => {
  stopDrumroll(false);
  play("bigHit", { gain: 0.85 });
});

/** The crowd cheering the winner. */
export const cheer = quiet(() => {
  play("cheer", { gain: 0.8, fadeIn: 0.05 });
});

/** The projector timer reached zero: a two-note bell, four times. */
export const timerBell = quiet(() => {
  const a = ready();
  if (!a) return;
  for (let i = 0; i < 4; i++) {
    const at = a.ctx.currentTime + 0.02 + i * 0.7;
    tone(a, at, { type: "triangle", from: 1047, gain: 0.7, decay: 0.45 });
    tone(a, at + 0.18, { type: "triangle", from: 1319, gain: 0.7, decay: 0.5 });
  }
});
export const TIMER_BELL_MS = 3000;

/** Every sound stops at once, even ones already scheduled (Exit, or skipping to the end). */
export const silence = quiet(() => {
  stopDrumroll(false);
  if (bus && audio) {
    const b = bus;
    b.gain.cancelScheduledValues(audio.ctx.currentTime);
    b.gain.setTargetAtTime(0, audio.ctx.currentTime, 0.004);
    setTimeout(() => b.disconnect(), 120);
  }
  bus = null;
});
