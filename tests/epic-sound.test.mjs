// The Epic raffle's sounds: a failed download is tried again on the next spin
// (and only it), and broken audio never throws into the draw.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

const file = new URL("../src/app/(present)/officer/events/[id]/raffle/[wheelId]/epicSound.ts", import.meta.url).href;
let n = 0;
const fresh = () => import(`${file}?fresh=${n++}`); // module state (loaded sounds) starts over

let failing, asked;
beforeEach(() => {
  console.warn = () => {};
  failing = new Set();
  asked = [];
  globalThis.window = globalThis;
  delete globalThis.AudioContext;
  globalThis.fetch = async (url) => {
    asked.push(url);
    if (failing.has(url)) throw new TypeError("network");
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  };
  globalThis.OfflineAudioContext = class {
    decodeAudioData = async () => ({ duration: 1 });
  };
});

describe("raffle sounds", () => {
  it("retries only what's missing, then stops asking", async () => {
    const s = await fresh();
    failing.add("/sounds/drumroll.mp3");
    await s.preloadSounds();
    assert.equal(asked.length, 4);
    asked.length = 0;
    await s.preloadSounds();
    assert.deepEqual(asked, ["/sounds/drumroll.mp3"]); // still failing: asked again
    failing.clear();
    asked.length = 0;
    await s.preloadSounds();
    assert.deepEqual(asked, ["/sounds/drumroll.mp3"]);
    asked.length = 0;
    await s.preloadSounds();
    assert.deepEqual(asked, []);
  });
  it("two calls at once share one download", async () => {
    const s = await fresh();
    await Promise.all([s.preloadSounds(), s.preloadSounds()]);
    assert.equal(asked.length, 4);
  });
  it("audio that can't start never throws", async () => {
    const s = await fresh();
    let tries = 0;
    globalThis.AudioContext = class {
      constructor() {
        tries++;
        throw new Error("no audio device");
      }
    };
    s.setSoundEnabled(true);
    s.unlockSound();
    s.unlockSound();
    assert.equal(tries, 2); // the next click tries again
    s.startDrumroll(1000);
    s.boom();
    s.tick(1);
    s.whoosh();
    s.bigHit();
    s.cheer();
    s.silence();
  });
  it("audio that breaks while playing never throws", async () => {
    const s = await fresh();
    const node = () => ({ gain: {}, threshold: {}, ratio: {}, connect: (x) => x });
    globalThis.AudioContext = class {
      state = "running";
      sampleRate = 10;
      currentTime = 0;
      createDynamicsCompressor = node;
      createGain = node;
      createBuffer = () => ({ getChannelData: () => new Float32Array(20) });
      createOscillator() {
        throw new Error("broken");
      }
    };
    s.setSoundEnabled(true);
    s.unlockSound();
    s.boom();
    s.tick(1);
  });
});
