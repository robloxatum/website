// A phone's push subscription in tests: saved straight to the database, sent to
// the local mock push service (e2e/mock-push.mjs) and decrypted like a phone would.
import { expect } from "@playwright/test";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { decrypt } from "http_ece";
import { admin, type TestUser } from "./db";

export type Received = { path: string; headers: IncomingMessage["headers"]; body: Buffer };
/** The local mock push service (e2e/mock-push.mjs); E2E builds deliver every push there. */
const MOCK_PUSH = "http://127.0.0.1:3298";
/** Devices use real push-service URLs (the database only accepts those). */
export const PUSH_BASE = "https://fcm.googleapis.com/fcm/send";

/** A phone's push keys, so the test can decrypt what it's sent. */
export function device(kind: "ok" | "gone" = "ok") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16).toString("base64url");
  const endpoint = `${PUSH_BASE}/e2e-${kind}-${randomUUID()}`;
  return { endpoint, p256dh: ecdh.getPublicKey().toString("base64url"), auth, ecdh };
}
export type Device = ReturnType<typeof device>;

export async function register(user: TestUser, d: Device, prefs: { event_reminders?: boolean; game_links?: boolean } = {}) {
  const { error } = await admin
    .from("push_subscriptions")
    .insert({ user_id: user.id, endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth, ...prefs });
  expect(error).toBeNull();
}

const pathOf = (d: Device) => new URL(d.endpoint).pathname;
/** What the mock push service received for this device. */
export async function to(d: Device): Promise<Received[]> {
  const res = await fetch(`${MOCK_PUSH}/received?path=${encodeURIComponent(pathOf(d))}`);
  const list = (await res.json()) as { path: string; headers: IncomingMessage["headers"]; body: string }[];
  return list.map((r) => ({ ...r, body: Buffer.from(r.body, "base64") }));
}

export function open(d: Device, r: Received) {
  expect(r.headers["content-encoding"]).toBe("aes128gcm");
  expect(r.headers["authorization"]).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
  return JSON.parse(decrypt(r.body, { version: "aes128gcm", privateKey: d.ecdh, authSecret: d.auth }).toString()) as {
    title: string;
    body: string;
    url: string;
    tag: string;
  };
}
