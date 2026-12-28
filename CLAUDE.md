@AGENTS.md

## Email

The site never emails members. Resend is only for error alerts to `ERROR_ALERT_EMAIL`, sent by `src/lib/error-alerts/send-email.ts`. Don't add any other email, recipient or email service; `tests/no-member-email.test.mjs` fails if you do.

## Commits and pull requests

Commits, commit messages and pull requests in this repo must never name or credit any AI tool: no `Co-Authored-By` lines for one, no "Generated with" lines, no mention in the title, body or branch name.
