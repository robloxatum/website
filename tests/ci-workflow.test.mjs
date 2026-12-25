// Security audit 3, L-6: the CI workflow's token is read-only and every action
// is pinned to a full commit SHA (a tag can be moved to other code). Run: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const dir = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));

describe("GitHub Actions workflows", () => {
  it("exist", () => assert.ok(workflows.length > 0));
  for (const f of workflows) {
    const yml = readFileSync(new URL(f, dir), "utf8");
    it(`${f}: token is read-only`, () => {
      assert.match(yml, /^permissions:\n {2}contents: read\s*$/m);
      assert.doesNotMatch(yml, /:\s*write\b/, "no write permissions");
      assert.doesNotMatch(yml, /pull_request_target/, "no pull_request_target trigger");
    });
    it(`${f}: every action is pinned to a commit SHA`, () => {
      const uses = [...yml.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
      assert.ok(uses.length > 0);
      for (const u of uses) if (!u.startsWith("./")) assert.match(u, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, u);
    });
  }
});

describe("Our own actions", () => {
  const actions = new URL("../.github/actions/", import.meta.url);
  for (const f of readdirSync(actions, { recursive: true }).map(String).filter((f) => /\.ya?ml$/.test(f))) {
    it(`${f}: every action is pinned to a commit SHA`, () => {
      const uses = [...readFileSync(new URL(f, actions), "utf8").matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
      assert.ok(uses.length > 0);
      for (const u of uses) assert.match(u, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, u);
    });
  }
});

describe("CI runs every test suite", () => {
  const yml = readFileSync(new URL("e2e.yml", dir), "utf8");
  const runs = yml.split("\n").map((line) => line.trim());
  for (const cmd of ["npm test", "npm run test:db", "npm run test:demo", "npm run test:prod-build"]) {
    it(`e2e.yml runs ${cmd}`, () => assert.ok(runs.includes(`- run: ${cmd}`)));
  }
  it("e2e.yml runs every part of the browser tests, both screen sizes, and nothing picks tests out", () => {
    const line = runs.find((l) => l.startsWith("- run: npm run test:e2e"));
    const total = Number(/^- run: npm run test:e2e -- --no-reset --shard=\$\{\{ matrix\.part \}\}\/(\d+)$/.exec(line)?.[1]);
    const parts = /^ +part: \[([\d, ]+)\]$/m.exec(yml)?.[1].split(",").map(Number);
    assert.deepEqual(parts, Array.from({ length: total }, (_, i) => i + 1));
    assert.doesNotMatch(yml, /continue-on-error/);
  });
});
