// An event's recap: a link to the club's Instagram or TikTok post. No runtime
// imports: the unit tests run this file directly with Node.

/** Keep in step with events_recap_url_check. */
export const RECAP_MAX = 300;

const SITES: Record<string, string> = {
  "instagram.com": "Instagram",
  "www.instagram.com": "Instagram",
  "tiktok.com": "TikTok",
  "www.tiktok.com": "TikTok",
  "m.tiktok.com": "TikTok",
  "vm.tiktok.com": "TikTok",
  "vt.tiktok.com": "TikTok",
};

/** "Instagram" or "TikTok", or null if it's a link to neither. */
export function recapSite(url: string): string | null {
  return URL.canParse(url) ? (SITES[new URL(url).hostname] ?? null) : null;
}

const WRONG = { error: "The recap link has to be an Instagram or TikTok post." };

/**
 * Checks and tidies an officer-pasted link; empty means none. Always https, and
 * without what follows the "?": the path is enough to find the post, and the
 * rest can say who shared it. The database enforces the same rule.
 */
export function normalizeRecapUrl(raw: string): { url: string | null } | { error: string } {
  const text = raw.trim();
  if (!text) return { url: null };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return WRONG;
  }
  if (!["https:", "http:"].includes(u.protocol) || !recapSite(u.href) || u.username || u.password || u.port) return WRONG;
  if (u.pathname === "/") return { error: "That goes to the site's home page. Copy the link of the post itself." };
  const url = `https://${u.hostname}${u.pathname}`;
  if (/[\s"'<>\\]/.test(url)) return WRONG;
  if (url.length > RECAP_MAX) return { error: `The recap link is too long (${RECAP_MAX} characters max).` };
  return { url };
}
