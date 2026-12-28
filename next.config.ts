import { join } from "node:path";
import type { NextConfig } from "next";
import { readCoverManifest } from "./src/lib/cover-manifest";
import { demoEnabled, demoSupabase, e2eEnabled } from "./src/lib/e2e";
import { secureAuthCookies } from "./src/lib/supabase/cookie-options";

// End-to-end test builds (scripts/e2e.mjs) only. Refuse to make one that could
// reach the real database: the test sign-in route must never exist there.
const e2e = e2eEnabled();
if (process.env.E2E_TEST_AUTH === "1" && !e2e) {
  throw new Error("E2E_TEST_AUTH=1 needs a local NEXT_PUBLIC_SUPABASE_URL (and not Vercel). Refusing to build.");
}

// The local demo (scripts/demo.mjs) only: the same rule, and `next dev` only.
const demo = demoEnabled();
if (process.env.DEMO_MODE === "1" && !demo) {
  throw new Error("DEMO_MODE=1 is for `npm run demo` only: next dev with a local NEXT_PUBLIC_SUPABASE_URL (and not Vercel). Refusing to run.");
}

const demoDatabase = demoSupabase();
if (demo && !demoDatabase) throw new Error("DEMO_MODE=1 needs a local DEMO_SUPABASE_URL. Refusing to run.");

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Check-in URLs contain the code; don't leak full URLs to other sites.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

// Event flyers are served from the public Supabase Storage bucket; allow only that path.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
const supabaseOrigin = supabaseUrl ? new URL(supabaseUrl).origin : "";

/**
 * Content Security Policy. 'unsafe-inline' scripts are needed because pages
 * are prerendered (Partial Prerendering) with Next's inline bootstrap scripts;
 * nonces would force every page to render per request. The rest is strict:
 * no embedding (frame-ancestors), no plugins, no <base> or off-site form
 * targets, and the browser only talks to this site and our Supabase project.
 */
const isDev = process.env.NODE_ENV === "development";
const isPreview = process.env.VERCEL_ENV === "preview"; // Vercel's preview toolbar
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}${isPreview ? " https://vercel.live" : ""}`,
  `style-src 'self' 'unsafe-inline'${isPreview ? " https://vercel.live" : ""}`,
  `img-src 'self' data: blob: https://*.rbxcdn.com ${supabaseOrigin}${isPreview ? " https://vercel.live https://vercel.com" : ""}`,
  `font-src 'self'${isPreview ? " https://vercel.live https://assets.vercel.com" : ""}`,
  `connect-src 'self' ${supabaseOrigin} ${supabaseOrigin.replace(/^http/, "ws")}${isDev ? " ws://localhost:* ws://127.0.0.1:*" : ""}${isPreview ? " https://vercel.live wss://ws-us3.pusher.com" : ""}`,
  `frame-src ${isPreview ? "https://vercel.live" : "'none'"}`,
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  // Not in E2E builds: they're served over http://localhost with a local database.
  ...(isDev || e2e ? [] : ["upgrade-insecure-requests"]),
]
  .map((d) => d.replace(/\s+/g, " ").trim())
  .join("; ");
const flyerImages = supabaseUrl ? [new URL(`${supabaseUrl}/storage/v1/object/public/event-flyers/**`)] : [];

// Default event covers: whatever images are in public/art/covers at build time
// (restart `next dev` after adding one). Inlined as process.env.DEFAULT_COVERS.
const defaultCovers = readCoverManifest(join(process.cwd(), "public", "art", "covers"));

// Link-preview crawlers get the page's metadata (og:title, og:image) in the
// <head> up front instead of streamed (they don't run JavaScript). Next's own
// list (copied from next/dist/shared/lib/router/utils/html-bots.js, covers
// iMessage/Instagram via facebookexternalhit + Twitterbot, Discord, WhatsApp,
// Slack, ...) plus GroupMe, Snapchat, Telegram and generic preview bots.
const htmlLimitedBots = new RegExp(
  [
    "[\\w-]+-Google|Google-[\\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare",
    "quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot",
    "LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight",
    "GroupMe|Snapchat|TelegramBot|Pinterest|Iframely|Embedly|bot\\b|crawler|spider|preview",
  ].join("|"),
  "i",
);

const nextConfig: NextConfig = {
  // E2E builds also compile *.e2e.ts(x) route files (the test sign-in and a page that crashes) and go to
  // their own folder, so they never mix with a normal build.
  ...(e2e ? { pageExtensions: ["e2e.tsx", "e2e.ts", "tsx", "ts", "jsx", "js"], distDir: ".next-e2e" } : {}),
  // The demo also compiles *.demo.ts(x): the fake accounts' sign-in page.
  ...(demo ? { pageExtensions: ["demo.tsx", "demo.ts", "tsx", "ts", "jsx", "js"], distDir: ".next-demo", devIndicators: false } : {}),
  // The demo's database, on the site's own address (websockets too).
  ...(demoDatabase ? { rewrites: async () => ({ beforeFiles: [{ source: "/supabase/:path*", destination: `${demoDatabase}/:path*` }], afterFiles: [], fallback: [] }) } : {}),
  htmlLimitedBots,
  // Read from disk to draw an event's link preview (events/[id]/card.jpg).
  outputFileTracingIncludes: { "/events/[id]/card.jpg": ["./public/art/covers/*", "./src/assets/fonts/*.ttf", "./src/assets/brand/wordmark-white.png"] },
  // AUTH_COOKIE_SECURE: auth cookies are Secure in production builds only (see cookie-options.ts).
  env: { DEFAULT_COVERS: JSON.stringify(defaultCovers), AUTH_COOKIE_SECURE: secureAuthCookies(process.env.VERCEL_ENV) ? "1" : "" },
  cacheComponents: true,
  partialPrefetching: true,
  // AVIF first (smallest), WebP for browsers without AVIF. 75 is the default
  // quality; 50 is left in for art that compresses well at lower quality.
  // Only flyers from the public Supabase Storage bucket go through the
  // optimizer. Roblox avatars are loaded straight from Roblox's CDN
  // (`unoptimized` in Avatar/FounderAvatar), so nobody can make our optimizer
  // fetch arbitrary *.rbxcdn.com images (audit 3, M-1). Only the demo's
  // database is on this computer, so only the demo may fetch flyers from it.
  images: { formats: ["image/avif", "image/webp"], qualities: [50, 75], remotePatterns: flyerImages, ...(demo ? { dangerouslyAllowLocalIP: true } : {}) },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: [...securityHeaders, { key: "Content-Security-Policy", value: csp }] },
      // The service worker: always re-checked, so a new version arrives on the next visit.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, max-age=0" }] },
    ];
  },
};

export default nextConfig;
