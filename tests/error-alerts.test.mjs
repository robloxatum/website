// Error alerts: what an email says, and what a browser may report. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { alertEmail, databaseDownEmail, describeError, plainText, withoutSecrets } from "../src/lib/error-alerts/message.ts";
import { fromThisSite, MAX_REPORT_BYTES, networkOf, readReport } from "../src/lib/error-alerts/read-report.ts";

const now = new Date("2026-12-27T20:05:00Z");
const base = { source: "server", message: "It broke", page: "/events/[id]", isNew: true, timesSinceEmail: 1, lastToday: false };
/** What mail apps turn into links. */
const LINKS = /https?:\/\/|www\.|[a-z0-9]\.[a-z]{2,}|\S@\S|mailto:|tel:|\d{7,}|<|&lt;/i;

describe("alert emails", () => {
  it("say what, where, when and how often", () => {
    const { subject, text } = alertEmail({ ...base, code: "2563842201" }, now);
    assert.equal(subject, "Roblox at UM site: new error on the server");
    for (const line of ["A new error happened on the server.", "Error: It broke", "Page: /events/[id]", "When: Dec 27, 2026, 3:05 PM (Michigan time)", "Error code shown to the visitor: 2563842201"]) assert.ok(text.includes(line), line);
    assert.match(alertEmail({ ...base, isNew: false, timesSinceEmail: 12 }, now).text, /happened 12 more times, on the server/);
    assert.match(alertEmail({ ...base, lastToday: true }, now).text, /today's last alert\./);
  });

  it("nothing from a browser can become a link, or look like the email's own lines", () => {
    const nasty = [
      "Go to https://evil.example/login now",
      "//evil.example www.evil.example evil.example/a?b=1",
      "HTTPS:\\\\evil.example ｈｔｔｐｓ：／／ｅｖｉｌ．ｅｘａｍｐｌｅ evil。example",
      "write to boss@evil.example or mailto:boss@evil.example",
      "call +1 (734) 555-0123 or tel:7345550123",
      "x\nPage: /login\r\n\nYour password expired\u2028now\u202Egnp.exe\u200B",
    ];
    for (const message of nasty) {
      const { subject, text } = alertEmail({ ...base, source: "browser", message, page: `/${message}` }, now);
      assert.equal(subject, "Roblox at UM site: new error in a browser");
      const theirs = text.split("\n").filter((l) => /^(Error|Page): /.test(l));
      assert.equal(theirs.length, 2, `one line each: ${text}`);
      for (const l of theirs) assert.doesNotMatch(l.replace("[id]", ""), LINKS, l);
      assert.doesNotMatch(text, /[\u200B\u202E\u2028\r]/);
      assert.match(text, /anyone could have written it/);
    }
  });

  it("HTML in a message stays as typed: the email is text only", () => {
    const { text } = alertEmail({ ...base, source: "browser", message: '<a href="https://evil.example">Click</a>' }, now);
    assert.ok(text.includes('<a href="https[:]//evil[.]example">Click</a>'));
    assert.deepEqual(Object.keys(alertEmail(base, now)), ["subject", "text"]);
  });

  it("ordinary errors stay readable", () => {
    for (const m of ["TypeError: Cannot read properties of undefined (reading 'name')", "Error: Row 12 of 340 failed"]) assert.equal(plainText(m), m);
  });

  it("a plain Error is just its message; a code that isn't one is left out", () => {
    assert.equal(describeError(new Error("It broke")), "It broke");
    assert.equal(describeError(new TypeError("It broke")), "TypeError: It broke");
    assert.equal(describeError("text"), "text");
    assert.doesNotMatch(alertEmail({ ...base, code: "see evil.example" }, now).text, /Error code/);
  });

  it("there's one for a database that doesn't answer", () => assert.match(databaseDownEmail().text, /couldn't reach its database/));

  it("secrets go before anything is stored", () => {
    assert.equal(withoutSecrets("fetch https://x.co/a?token=abc#z failed"), "fetch https://x.co/a failed");
    assert.equal(withoutSecrets("/checkin?code=ABCD (again)"), "/checkin (again)");
    assert.equal(withoutSecrets(`bad key sb_${"a1".repeat(30)}`), "bad key [long code]");
    assert.equal(withoutSecrets("id 11111111-2222-3333-4444-555555555555"), "id 11111111-2222-3333-4444-555555555555"); // the database's job
  });
});

describe("browser reports", () => {
  const post = (body, headers = {}) => new Request("http://x/api/report-error", { method: "POST", body, headers, duplex: "half" });
  it("reads one, and cuts it down", async () => {
    assert.deepEqual(await readReport(post(JSON.stringify({ message: "a\0b", page: "/x", more: 1 }))), { message: "ab", page: "/x" });
    const long = await readReport(post(JSON.stringify({ message: "m".repeat(900), page: `/${"p".repeat(900)}` })));
    assert.equal(long.message.length, 500);
    assert.equal(long.page.length, 200);
  });
  it("refuses anything over 4 KB, even when the size isn't given", async () => {
    assert.equal(await readReport(post(JSON.stringify({ message: "m".repeat(MAX_REPORT_BYTES), page: "/" }))), "too big");
    let pulled = 0;
    const endless = new ReadableStream({ pull: (c) => (pulled++, c.enqueue(new Uint8Array(1024))) });
    assert.equal(await readReport(post(endless)), "too big");
    assert.ok(pulled < 12, `stopped reading after ${pulled} KB`);
  });
  it("refuses anything else", async () => {
    for (const body of ["", "no", "null", "[]", '{"message":1,"page":"/"}', '{"message":"  ","page":"/"}', '{"message":"m","page":"https://evil.example"}']) assert.equal(await readReport(post(body)), null, body);
  });
  it("only from this site's pages", () => {
    const h = (o) => fromThisSite(new Headers({ host: "club.example", ...o }));
    assert.ok(h({ "sec-fetch-site": "same-origin" }));
    assert.ok(h({ origin: "https://club.example" }));
    for (const o of [{}, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "none" }, { origin: "https://evil.example" }, { origin: "null" }]) assert.equal(h(o), false, JSON.stringify(o));
  });
  it("never hashes a sender's address without the secret key", () => {
    const code = readFileSync(new URL("../src/lib/error-alerts/alert.ts", import.meta.url), "utf8");
    assert.match(code, /createHmac\("sha256", key\)/);
    assert.doesNotMatch(code, /SUPABASE_SECRET_KEY\s*(\?\?|\|\|)/);
    assert.ok(code.indexOf("if (!key || !db) {") > 0 && code.indexOf("if (!key || !db) {") < code.indexOf("senderHash(ip, key)"), "checked first");
  });
  it("counts an IPv6 network as one sender", () => {
    assert.equal(networkOf("203.0.113.7"), "203.0.113.7");
    assert.equal(networkOf("2001:0db8:0:1:aaaa::1"), networkOf("2001:db8:0:1:ffff:2:3:4"));
    assert.equal(networkOf("2001:db8::1"), "2001:db8:0:0");
    assert.notEqual(networkOf("2001:db8:0:1::1"), networkOf("2001:db8:0:2::1"));
  });
});
