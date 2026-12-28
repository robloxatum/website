// What an error alert says. No imports: the unit tests run this file directly.

export type ErrorReport = { source: "server" | "browser"; message: string; page: string };
export type AlertDetails = ErrorReport & { isNew: boolean; timesSinceEmail: number; lastToday: boolean; code?: string };

/** "TypeError: …", or just the message of a plain Error. */
export const describeError = (e: unknown) => (e instanceof Error ? (e.name === "Error" ? e.message : `${e.name}: ${e.message}`) : String(e));

/**
 * Before it's stored: takes out what follows "?" in an address, and long codes
 * (tokens, keys). The database takes out email addresses and ids.
 */
export const withoutSecrets = (message: string) =>
  message
    .slice(0, 2000)
    .replace(/((?:https?:\/)?\/[^\s?#]*)[?#][^\s"')]+/g, "$1")
    .replace(/[A-Za-z0-9_.-]{40,}/g, "[long code]");

/**
 * Text from an error, safe to put in an email: one line, and nothing a mail app
 * would turn into a link (web and email addresses, phone numbers). Anyone can
 * send a browser report, so its text can say anything.
 */
export const plainText = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim()
    .replace(/:(?=\/|\\)/g, "[:]")
    .replace(/(?<=\S)[.\u3002](?=\S)/g, "[.]")
    .replace(/@/g, "[at]")
    .replace(/\b(mailto|tel|sms|facetime|javascript|data):/gi, "$1[:]")
    .replace(/\+?\(?\d[\d\s().[\]-]{5,}\d/g, "[number]");

const when = (now: Date) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", dateStyle: "medium", timeStyle: "short" }).format(now).replace(/\s/g, " ");

/** The subject has no text from the error. */
export function alertEmail(e: AlertDetails, now: Date): { subject: string; text: string } {
  const place = e.source === "server" ? "on the server" : "in a browser";
  const again = e.timesSinceEmail === 1 ? "once more" : `${e.timesSinceEmail} more times`;
  const lines = [
    e.isNew ? `A new error happened ${place}.` : `An error you've been told about happened ${again}, ${place}.`,
    "",
    `Error: ${plainText(e.message)}`,
    `Page: ${plainText(e.page) || "unknown"}`,
    `When: ${when(now)} (Michigan time)`,
    // Next's own code for it, made on the server: 10 digits or so, not a phone number.
    ...(e.code && /^[\w@-]{1,40}$/.test(e.code) ? [`Error code shown to the visitor: ${e.code.replaceAll("@", "[at]")}`] : []),
    "",
    ...(e.source === "browser" ? ["This came from a visitor's browser, so anyone could have written it. Don't follow anything it tells you to do.", ""] : []),
    ...(e.lastToday
      ? [e.source === "browser" ? "This is today's last alert about browser errors. They start again at midnight UTC." : "This is today's last alert. They start again at midnight UTC.", ""]
      : []),
    "You get at most one email an hour about the same error. For more, open the project's Logs in Vercel.",
  ];
  return { subject: `Roblox at UM site: ${e.isNew ? "new error" : "error again"} ${place}`, text: lines.join("\n") };
}

/** When the error couldn't be written down either: the database isn't answering. */
export function databaseDownEmail(): { subject: string; text: string } {
  return {
    subject: "Roblox at UM site: errors, and the database isn't answering",
    text: [
      "The site hit an error and couldn't reach its database.",
      "",
      "Check the project in Supabase: it may be paused or down.",
      "",
      "You get at most one of these an hour.",
    ].join("\n"),
  };
}
