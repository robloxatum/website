// The site never emails members: the only email it sends is an error alert, to
// ERROR_ALERT_EMAIL (see CLAUDE.md). Fails if any code could send another email,
// or send that one to anyone else. Run: npm test
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { canEmailAlerts, emailErrorAlert } from "../src/lib/error-alerts/send-email.ts";

const root = new URL("..", import.meta.url).pathname;
const SENDER = "src/lib/error-alerts/send-email.ts";

/** Everything that runs for the site: its code, scripts, database, settings and CI. */
const files = ["src", "scripts", "public", "supabase", ".github", "next.config.ts", "vercel.json"].flatMap((p) => {
  const full = join(root, p);
  if (!existsSync(full)) return [];
  if (!statSync(full).isDirectory()) return [p];
  return readdirSync(full, { recursive: true }).map((f) => join(p, String(f)));
}).filter((f) => /\.(m?[jt]sx?|sql|toml|json|ya?ml|py|html)$/.test(f) && statSync(join(root, f)).isFile());

const MAIL_PACKAGE = /^(@?resend|@react-email\/|react-email|nodemailer|emailjs|@emailjs\/|@sendgrid\/|sendgrid|mailgun|postmark|@aws-sdk\/client-ses|aws-sdk|mailjet|node-mailjet|@getbrevo\/|sib-api|@mailchimp\/|mailersend|@plunk\/|loops|sendmail|smtp)/;
const RULES = [
  ["an email service", /api\.resend\.com|api\.sendgrid\.com|api\.mailgun\.net|api\.postmarkapp\.com|api\.brevo\.com|api\.sendinblue\.com|api\.mailjet\.com|api\.mailersend\.com|api\.emailjs\.com|mandrillapp\.com|email\.[a-z0-9-]+\.amazonaws\.com|gmail\.googleapis\.com|smtp\.[a-z0-9-]+\.[a-z]+|smtps?:\/\/|^\s*\[auth\.email\.smtp\]/im],
  ["an email package", /(?:from|import|require)\s*\(?\s*["'](?:resend|nodemailer|react-email|@react-email\/[^"']+|@sendgrid\/[^"']+|postmark|mailgun[^"']*|smtplib)["']|import smtplib/],
  ["the email key", /RESEND_API_KEY/],
  // Supabase's own emails: invitations, sign-in links, password resets, address changes.
  ["a Supabase sign-in email", /\.(?:inviteUserByEmail|resetPasswordForEmail|signInWithOtp|generateLink|reauthenticate)\s*\(|auth\s*\.\s*(?:signUp|resend)\s*\(|updateUser\s*\(\s*\{[^}]*\bemail\b/],
];
/** What in this text could send an email. */
const found = (text) => RULES.filter(([, rule]) => rule.test(text)).map(([name]) => name);

describe("the site never emails members", () => {
  it("nothing but the error alerts can send email", () => {
    assert.ok(files.length > 200 && files.includes(SENDER), "the site's files are read");
    const senders = files
      // The end-to-end tests' made-up key, for a local stand-in.
      // (And the Supabase settings' commented-out samples do nothing.)
      .map((f) => [f, readFileSync(join(root, f), "utf8").replace(f.endsWith(".toml") ? /^\s*#.*$/gm : /$^/, "").replace('RESEND_API_KEY: "e2e-not-a-key"', "")])
      .filter(([, text]) => found(text).length)
      .map(([f, text]) => `${f}: ${found(text).join(", ")}`);
    assert.deepEqual(senders, [`${SENDER}: an email service, the email key`]);
  });

  it("no email package is installed", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    assert.deepEqual(names.filter((n) => MAIL_PACKAGE.test(n)), []);
  });

  it("the check notices email code", () => {
    for (const sample of [
      'fetch("https://api.resend.com/emails")',
      'import { Resend } from "resend";',
      'const mail = require("nodemailer")',
      "db.auth.admin.inviteUserByEmail(member.email)",
      "supabase.auth.signInWithOtp({ email })",
      "supabase.auth.resetPasswordForEmail(email)",
      "[auth.email.smtp]",
      "select net.http_post('https://api.sendgrid.com/v3/mail/send')",
    ]) assert.ok(found(sample).length, sample);
    assert.ok(["resend", "nodemailer", "@sendgrid/mail"].every((n) => MAIL_PACKAGE.test(n)));
  });

  it("the sender's code names one recipient: ERROR_ALERT_EMAIL", () => {
    const code = readFileSync(join(root, SENDER), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    assert.equal(code.match(/\bfetch\(/g).length, 1, "one request");
    assert.match(code, /JSON\.stringify\(\{ from: FROM, to: \[to\], subject, text \}\)/);
    assert.match(code, /const to = alertAddress\(\);/);
    assert.match(code, /const address = process\.env\.ERROR_ALERT_EMAIL\?\.trim\(\)/);
    assert.doesNotMatch(code, /\b(cc|bcc|reply_to|replyTo|html)\b/);
    assert.deepEqual(code.match(/[\w.+-]+@[\w-]+\.[\w.]+/g), ["onboarding@resend.dev"], "no other address in the code");
  });
});

describe("sending an alert", () => {
  const realFetch = globalThis.fetch;
  const saved = { key: process.env.RESEND_API_KEY, to: process.env.ERROR_ALERT_EMAIL };
  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const [name, value] of [["RESEND_API_KEY", saved.key], ["ERROR_ALERT_EMAIL", saved.to]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const send = async (address, email, options) => {
    const sent = [];
    globalThis.fetch = async (url, init) => (sent.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers }), new Response("{}"));
    process.env.RESEND_API_KEY = "test";
    if (address === undefined) delete process.env.ERROR_ALERT_EMAIL;
    else process.env.ERROR_ALERT_EMAIL = address;
    const ok = await emailErrorAlert(email, options);
    return { ok, sent };
  };

  it("goes to ERROR_ALERT_EMAIL only, whatever it's given, as text", async () => {
    const extra = { subject: "S", text: "T", to: "member@umich.edu", cc: "member@umich.edu", bcc: ["member@umich.edu"], html: "<a>" };
    const { ok, sent } = await send("alerts@example.com", extra, { to: "member@umich.edu", once: "k" });
    assert.ok(ok);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, "https://api.resend.com/emails");
    assert.deepEqual(sent[0].body, { from: "Roblox at UM site <onboarding@resend.dev>", to: ["alerts@example.com"], subject: "S", text: "T" });
    assert.equal(sent[0].headers["Idempotency-Key"], "k");
  });

  it("sends nothing without exactly one address", async () => {
    for (const address of [undefined, "", "not an address", "a@example.com, member@umich.edu", "a@example.com member@umich.edu", "Someone <a@example.com>"]) {
      const { ok, sent } = await send(address, { subject: "S", text: "T" });
      assert.equal(ok, false, String(address));
      assert.equal(sent.length, 0, String(address));
      assert.equal(canEmailAlerts(), false);
    }
  });
});
