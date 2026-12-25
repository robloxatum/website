import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the officer panels' server fallback reads as the signed-in user, never with the secret key", () => {
  const route = read("src/app/(officer)/officer/events/[id]/live/route.ts");
  assert.match(route, /import \{ createClient \} from "@\/lib\/supabase\/server";/);
  // The files it reads through, down to the client it's given.
  for (const file of [route, read("src/lib/panel-reads.ts"), read("src/lib/auth.ts"), read("src/lib/supabase/server.ts")]) {
    assert.doesNotMatch(file, /supabase\/admin|\.\/admin|SECRET|SERVICE_ROLE|supabaseSecret/);
  }
});
