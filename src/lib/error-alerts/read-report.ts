// Reading a browser's error report (api/report-error). Anyone can send one, so
// its size is capped while reading, whatever its headers say. No imports: the
// unit tests run this file directly.

export const MAX_REPORT_BYTES = 4096;

/** The report, "too big", or null if it isn't one. */
export async function readReport(request: Request): Promise<{ message: string; page: string } | "too big" | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_REPORT_BYTES) return "too big";
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_REPORT_BYTES) {
      await reader.cancel().catch(() => {});
      return "too big";
    }
    chunks.push(value);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const { message, page } = body as Record<string, unknown>;
  if (typeof message !== "string" || typeof page !== "string" || !message.trim() || !page.startsWith("/")) return null;
  // Postgres can't store a NUL.
  return { message: message.replaceAll("\0", "").slice(0, 500), page: page.replaceAll("\0", "").slice(0, 200) };
}

/** What counts as one sender. A home or phone has a whole IPv6 /64 to itself. */
export function networkOf(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const start = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const groups = tail === undefined ? start : [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0"), ...end];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

/** Sent by a page of this site, not another one's. */
export function fromThisSite(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  // Older Safari doesn't say, but does send where the page is.
  try {
    return new URL(headers.get("origin") ?? "").host === headers.get("host");
  } catch {
    return false;
  }
}
