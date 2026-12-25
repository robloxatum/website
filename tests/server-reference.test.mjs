// Security audit 3, L-8: "use cache" functions must not be callable as Server Actions.
// proxy.ts refuses a Next-Action header that names one. Run: npm test
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { formNamesCacheFunction, isCacheFunctionReference } from "../src/lib/server-reference.ts";

const require = createRequire(import.meta.url);
// Next's own decoder of the ID's info byte: if an upgrade changes the format, these tests fail.
const { extractInfoFromServerReferenceId, SERVER_REFERENCE_ID_LENGTH } = require("next/dist/shared/lib/server-reference-info.js");

const hex = (firstByte) => firstByte.toString(16).padStart(2, "0") + "a1".repeat(20);

describe("isCacheFunctionReference", () => {
  it("agrees with Next's decoder for every possible info byte", () => {
    assert.equal(SERVER_REFERENCE_ID_LENGTH, 42);
    for (let b = 0; b < 256; b++) {
      const id = hex(b);
      assert.equal(isCacheFunctionReference(id), extractInfoFromServerReferenceId(id).type === "use-cache", id);
    }
  });

  it("is false for missing or malformed headers (left to Next, which refuses them)", () => {
    for (const v of [null, undefined, "", "80", "zz" + "a1".repeat(20), hex(0x80) + "0", hex(0x80).slice(1)]) {
      assert.equal(isCacheFunctionReference(v), false, String(v));
    }
  });

  it("accepts upper-case hex like Next does", () => {
    assert.equal(isCacheFunctionReference(hex(0xc0).toUpperCase()), true);
  });

  // With a build present (npm run build or npm run test:e2e), check the real IDs:
  // every "use cache" function is refused and every Server Action is let through.
  for (const dir of [".next", ".next-e2e"]) {
    const file = `${dir}/server/server-reference-manifest.json`;
    it(`classifies every ID in ${file} correctly`, { skip: !existsSync(file) && `no ${dir} build` }, () => {
      const refs = Object.entries(JSON.parse(readFileSync(file, "utf8")).node);
      assert.ok(refs.length > 0);
      let cache = 0, actions = 0;
      for (const [id, ref] of refs) {
        const isCache = String(ref.exportedName).startsWith("$$RSC_SERVER_CACHE");
        assert.equal(isCacheFunctionReference(id), isCache, `${ref.exportedName} in ${ref.filename}`);
        if (isCache) cache++;
        else actions++;
      }
      assert.ok(cache > 0 && actions > 0, `cache=${cache} actions=${actions}`);
    });
  }
});

describe("proxy.ts runs the check on every path that names an action", () => {
  const src = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
  it("refuses before touching the session", () => {
    const check = src.indexOf("isCacheFunctionReference(request.headers.get(\"next-action\"))");
    assert.ok(check > 0, "check missing");
    assert.ok(check < src.indexOf("createServerClient("), "check must come first");
  });
  it("has a matcher entry for the next-action header on any path", () => {
    assert.match(src, /\{\s*source:\s*"\/:path\*",\s*has:\s*\[\{\s*type:\s*"header",\s*key:\s*"next-action"\s*\}\]\s*\}/);
  });
});

describe("proxy.ts skips only what needs no session", () => {
  // Next's own matcher, on the config as written in proxy.ts (a plain literal).
  globalThis.AsyncLocalStorage ??= require("node:async_hooks").AsyncLocalStorage;
  const { unstable_doesMiddlewareMatch } = require("next/experimental/testing/server");
  const src = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
  const literal = src.slice(src.indexOf("export const config = ") + "export const config = ".length, src.lastIndexOf("};") + 1);
  const config = new Function(`return (${literal});`)();
  const runs = (url, headers) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url, headers });

  it("skips the raffle's sound files: /sounds/<file>.mp3 only", () => {
    assert.equal(runs("/sounds/drumroll.mp3"), false);
    assert.equal(runs("/sounds/big-hit.mp3"), false);
  });
  it("still checks every other path ending in .mp3", () => {
    for (const url of [
      "/officer/events/123/raffle/456.mp3",
      "/officer/x.mp3",
      "/officer/sounds/drumroll.mp3",
      "/sounds/nested/drumroll.mp3",
      "/sounds.mp3",
      "/x.mp3",
      "/sounds/drumroll.mp3x",
    ]) {
      assert.equal(runs(url), true, url);
    }
  });
  it("still checks pages, and a sound path that names a Server Action", () => {
    assert.equal(runs("/officer/events/123"), true);
    assert.equal(runs("/sounds/drumroll.mp3", { "next-action": "abc" }), true);
  });
});

describe("formNamesCacheFunction", () => {
  const action = hex(0x40);
  const cache = hex(0xc0);
  const form = (fields) => {
    const f = new FormData();
    for (const [k, v] of fields) f.append(k, v);
    return f;
  };

  it("lets through what React writes for a real action, and ordinary fields", () => {
    assert.equal(formNamesCacheFunction(form([["name", "x"]])), false);
    assert.equal(formNamesCacheFunction(form([[`$ACTION_ID_${action}`, ""]])), false);
    assert.equal(formNamesCacheFunction(form([["$ACTION_REF_1", ""], ["$ACTION_1:0", `{"id":"${action}","bound":"$@1"}`], ["$ACTION_1:1", "[]"], ["$ACTION_KEY", "k1"]])), false);
  });

  it("refuses a cache function, however it's named", () => {
    assert.equal(formNamesCacheFunction(form([[`$ACTION_ID_${cache}`, ""]])), true);
    for (const value of [
      `{"id":"${cache}","bound":"$@1"}`,
      `{"id":"${cache}","bound":null}`,
      `{"id":"${action}","id":"${cache}","bound":null}`, // JSON.parse keeps the second
      `{"id":"${action}","\\u0069d":"${cache}","bound":null}`,
      `{"id":"${action}","id":"$2","bound":null}`,
      "not json",
    ]) {
      assert.equal(formNamesCacheFunction(form([["$ACTION_REF_1", ""], ["$ACTION_1:0", value]])), true, value);
    }
    // Among other fields, or repeated.
    assert.equal(formNamesCacheFunction(form([[`$ACTION_ID_${action}`, ""], [`$ACTION_ID_${cache}`, ""]])), true);
    assert.equal(formNamesCacheFunction(form([["$ACTION_REF_1", ""], ["$ACTION_1:0", `{"id":"${action}","bound":null}`], ["$ACTION_1:0", `{"id":"${cache}","bound":null}`]])), true);
  });
});
