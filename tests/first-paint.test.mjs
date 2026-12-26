// The script that marks the page before it's first drawn. Run: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { firstPaintScript, INSTALL_BAR_KEY } from "../src/lib/first-paint.ts";
import { detectInAppBrowser, IN_APP_PATTERN } from "../src/lib/in-app-browser.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.71 Mobile Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const COOKIE = "theme=x; sb-abc-auth-token.0=base64-xyz; sb-abc-auth-token.1=rest";
const DAY = 24 * 60 * 60 * 1000;

function marks({ ua = IPHONE, cookie = COOKIE, touch = 5, standalone, displayMode = false, closed = null, blocked = false } = {}) {
  const dataset = {};
  const run = new Function("document", "navigator", "localStorage", "matchMedia", firstPaintScript(IN_APP_PATTERN));
  run(
    { documentElement: { dataset }, cookie },
    { userAgent: ua, maxTouchPoints: touch, standalone },
    { getItem: (key) => { if (blocked) throw new Error("blocked"); return key === INSTALL_BAR_KEY ? closed : null; } },
    () => ({ matches: displayMode }),
  );
  return Object.keys(dataset).sort();
}
const BOTH = ["installBar", "signedIn"];

describe("before the first paint", () => {
  it("members on a phone or iPad browser: signed in, and the bar", () => {
    assert.deepEqual(marks(), BOTH);
    assert.deepEqual(marks({ ua: ANDROID }), BOTH);
    assert.deepEqual(marks({ ua: MAC }), BOTH); // iPadOS says it's a Mac, with a touch screen
    assert.deepEqual(marks({ cookie: "sb-abc-auth-token=base64-xyz" }), BOTH);
  });
  it("signed out: neither (half-way through signing in isn't signed in)", () => {
    for (const cookie of ["", "theme=x", "sb-abc-auth-token=", "sb-abc-auth-token-code-verifier=base64-xyz"]) assert.deepEqual(marks({ cookie }), [], cookie);
  });
  it("no bar on a computer, in the installed app, in another app, or where storage is blocked", () => {
    assert.deepEqual(marks({ ua: MAC, touch: 0 }), ["signedIn"]);
    assert.deepEqual(marks({ standalone: true }), ["signedIn"]);
    assert.deepEqual(marks({ displayMode: true }), ["signedIn"]);
    assert.deepEqual(marks({ ua: `${IPHONE} Instagram 330.0` }), ["signedIn"]);
    assert.deepEqual(marks({ blocked: true }), ["signedIn"]);
  });
  it("closed: back after 30 days", () => {
    assert.deepEqual(marks({ closed: String(Date.now() - 29 * DAY) }), ["signedIn"]);
    assert.deepEqual(marks({ closed: String(Date.now() - 31 * DAY) }), BOTH);
  });
  it("the one pattern for other apps' browsers agrees with detectInAppBrowser", () => {
    const wv = ANDROID.replace("Pixel 8", "Pixel 8 Build/AP1A; wv");
    for (const ua of [IPHONE, ANDROID, MAC, wv, ...["Instagram 330", "[FBAN/FBIOS;FBAV/467]", "GroupMe/5.84.0", "Discord/235.0", "Snapchat/13.1", "musical_ly_34.5.0 ByteLocale/en", "LinkedInApp/9", "Line/14.1"].flatMap((a) => [`${IPHONE} ${a}`, `${wv} ${a}`])])
      assert.equal(new RegExp(IN_APP_PATTERN, "i").test(ua), !!detectInAppBrowser(ua), ua);
  });
});
