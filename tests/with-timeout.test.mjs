import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeoutError, withTimeout } from "../src/lib/with-timeout.ts";

test("withTimeout: the result, the error, or a TimeoutError when it takes too long", async () => {
  assert.equal(await withTimeout(Promise.resolve(3), 50), 3);
  await assert.rejects(withTimeout(Promise.reject(new Error("no")), 50), /no/);
  await assert.rejects(withTimeout(new Promise(() => {}), 10), TimeoutError);
});
