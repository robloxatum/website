// LOCAL DEMO ONLY (npm run demo). The ".demo.tsx" extension means Next compiles
// this page only in demo mode (pageExtensions in next.config.ts); normal builds
// don't contain it, and e2e/prod-build.check.mjs proves that.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Alert } from "@/components/ui/Alert";
import { BrandIcon } from "@/components/Logo";
import { button, card, container } from "@/components/ui/styles";
import { demoEnabled } from "@/lib/e2e";
import { DEMO_ACCOUNTS, type DemoAccount } from "./accounts";

export const metadata: Metadata = { title: "Local demo", robots: { index: false, follow: false } };

type Shortcut = { label: string; who: DemoAccount; path: string };

function SignIn({ who, next, children, variant = "secondary" }: { who: DemoAccount; next: string; children: React.ReactNode; variant?: "primary" | "secondary" }) {
  return (
    <form method="post" action="/demo/sign-in">
      <input type="hidden" name="who" value={who} />
      <input type="hidden" name="next" value={next} />
      <button type="submit" className={button({ variant, full: true })}>
        {children}
      </button>
    </form>
  );
}

export default function DemoPage() {
  if (!demoEnabled()) notFound();
  // Made by scripts/demo.mjs, which knows the fake event's address.
  const shortcuts = JSON.parse(process.env.DEMO_SHORTCUTS ?? "[]") as Shortcut[];
  return (
    <main className={`${container} max-w-4xl! space-y-8 py-10`}>
      <div>
        <BrandIcon className="size-14" alt="" />
        <h1 className="mt-4 text-4xl text-fg">Local demo</h1>
      </div>
      <Alert tone="info" title="Fake data, on this computer only">
        Everyone here is made up. Nothing you do reaches the real site. Running the demo again starts over.
      </Alert>

      <section aria-labelledby="accounts">
        <h2 id="accounts" className="text-2xl text-fg">
          Sign in as
        </h2>
        <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {(Object.keys(DEMO_ACCOUNTS) as DemoAccount[]).map((who) => {
            const a = DEMO_ACCOUNTS[who];
            return (
              <li key={who} className={`${card} flex flex-col gap-3 p-4`}>
                <div className="flex-1">
                  <h3 className="text-lg text-fg">{a.name}</h3>
                  <p className="mt-1 text-sm text-fg-2">{a.about}</p>
                </div>
                <SignIn who={who} next={a.start} variant="primary">
                  {a.label}
                </SignIn>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="screens">
        <h2 id="screens" className="text-2xl text-fg">
          Go straight to a screen
        </h2>
        <p className="mt-1 text-sm text-fg-2">Each one signs you in as the account in brackets.</p>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shortcuts.map((s) => (
            <li key={s.label}>
              <SignIn who={s.who} next={s.path}>
                {s.label} ({DEMO_ACCOUNTS[s.who].label})
              </SignIn>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
