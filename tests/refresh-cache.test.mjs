// Every save that public pages show goes through refreshPublicPages(), which
// refreshes them twice (src/lib/refresh-cache.ts says why). Run: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { it } from "node:test";

const src = new URL("../src/", import.meta.url);
const files = readdirSync(src, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f));
const read = (f) => readFileSync(new URL(f.split("/").map(encodeURIComponent).join("/"), src), "utf8");

it("nothing else refreshes the public pages' caches on its own", () => {
  const direct = files.filter((f) => /\b(updateTag|revalidateTag|revalidatePath)\(/.test(read(f)));
  assert.deepEqual(direct, ["lib/refresh-cache.ts"]);
});

it("every officer action that changes an event's public details refreshes them", () => {
  const actions = read("app/(officer)/officer/actions.ts");
  for (const name of ["saveEvent", "deleteEvent", "setEventState", "extendEvent"]) {
    const start = actions.search(new RegExp(`export async function ${name}\\b`));
    assert.ok(start >= 0, name);
    const next = actions.indexOf("\nexport ", start + 1);
    assert.match(actions.slice(start, next), /refreshPublicPages\("events", `\/events\/\$\{eventId\}`\)/, name);
  }
});
