import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeRecapUrl, RECAP_MAX, recapSite } from "../src/lib/recap.ts";

test("recap link: Instagram and TikTok posts, tidied", () => {
  const same = ["https://www.instagram.com/p/Abc_1-2/", "https://instagram.com/reel/x", "https://www.tiktok.com/@robloxatum/video/123", "https://vm.tiktok.com/ZMabc/", "https://vt.tiktok.com/x", "https://m.tiktok.com/v/1.html"];
  for (const url of same) assert.deepEqual(normalizeRecapUrl(url), { url });
  assert.deepEqual(normalizeRecapUrl("  www.instagram.com/p/x/?igsh=abc%3D#top "), { url: "https://www.instagram.com/p/x/" });
  assert.deepEqual(normalizeRecapUrl("http://WWW.TikTok.com/@robloxatum/video/1?_t=8&_r=1"), { url: "https://www.tiktok.com/@robloxatum/video/1" });
  assert.deepEqual(normalizeRecapUrl("  "), { url: null });
});

test("recap link: nothing else", () => {
  const bad = ["https://youtube.com/x", "https://instagram.com.evil.example/p/x", "https://evilinstagram.com/p/x", "https://evil.example/instagram.com/p/x", "https://instagram.com@evil.example/x",
    "https://me@instagram.com/p/x", "https://instagram.com:8443/p/x", "javascript:alert(1)", "javascript://instagram.com/%0aalert(1)", "ftp://instagram.com/p/x", "https://instagram.com/", "instagram.com", "see our post", "https://instagram.com/p/it's", `https://instagram.com/${"x".repeat(RECAP_MAX)}`];
  for (const url of bad) assert.ok("error" in normalizeRecapUrl(url), url);
});

test("recap link: which site it's on", () => {
  assert.equal(recapSite("https://www.instagram.com/p/x"), "Instagram");
  assert.equal(recapSite("https://vm.tiktok.com/x"), "TikTok");
  assert.equal(recapSite("https://evil.example/"), null);
  assert.equal(recapSite("nope"), null);
});
