// In the browser: tells the site that a page crashed here (api/report-error).

import { describeError } from "./message";

const sent = new Set<string>();

/** Once per error, at most 3 until the page is reloaded. */
export function reportBrowserError(error: Error & { digest?: string }) {
  // With a digest it crashed on the server, which has reported it already.
  if (error.digest || !navigator.onLine) return;
  const message = describeError(error).slice(0, 300);
  if (sent.has(message) || sent.size >= 3) return;
  sent.add(message);
  void fetch("/api/report-error", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, page: location.pathname.slice(0, 200) }),
    keepalive: true,
  }).catch(() => {});
}
