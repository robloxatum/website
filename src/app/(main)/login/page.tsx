import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { GoogleButton } from "@/components/GoogleButton";
import { InAppBrowserSteps } from "@/components/InAppBrowserNotice";
import { BrandIcon } from "@/components/Logo";
import { Alert } from "@/components/ui/Alert";
import { Skeleton } from "@/components/ui/Primitives";
import { card, container } from "@/components/ui/styles";
import { getProfile } from "@/lib/auth";
import { getPublicEvent } from "@/lib/events";
import { CLUB_EMAIL } from "@/lib/links";
import { rsvpEventId } from "@/lib/rsvp";
import { safeNext } from "@/lib/safe-next";

export const metadata: Metadata = { title: "Sign in" };

const errors: Record<string, { title: string; body: string }> = {
  not_umich: {
    title: "That's not a umich.edu account",
    body: "Sign in with your University of Michigan Google account (uniqname@umich.edu).",
  },
  oauth: {
    title: "Sign-in didn't finish",
    body: "Something went wrong talking to Google. Please try again.",
  },
  deleted: {
    title: "This account was deleted",
    body: `You can't sign in with it anymore. Want it back? Email ${CLUB_EMAIL} from your umich.edu address.`,
  },
};

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <div className={`${container} max-w-md! pt-10 in-app:pt-6`}>
      <InAppBrowserSteps />
      <BrandIcon className="size-14" alt="" />
      <h1 className="mt-4 text-4xl text-fg">Sign in</h1>
      <div className="mt-6">
        <Suspense fallback={<Skeleton className="h-56" />}>
          <LoginPanel searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}

async function LoginPanel({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const params = await searchParams;
  const next = safeNext(typeof params.next === "string" ? params.next : null);
  const error = typeof params.error === "string" ? errors[params.error] : undefined;

  // A profile, not just a session: after an account is deleted, its other
  // devices hold a valid token for up to an hour, and would bounce between
  // here and `next` forever.
  if (await getProfile()) redirect(next);

  const rsvpTo = rsvpEventId(next);
  const event = rsvpTo ? await getPublicEvent(rsvpTo) : null;
  const why = next.startsWith("/checkin") ? "Sign in to finish checking in." : event && `Sign in to RSVP to ${event.title}.`;

  return (
    <div className="space-y-4">
      {error && (
        <Alert tone="error" title={error.title}>
          {error.body}
        </Alert>
      )}
      <div className={`${card} space-y-5 p-5 sm:p-6`}>
        <p className="text-lg break-words text-fg">
          {why ? `${why} We'll bring you right back.` : "Use your umich.edu Google account."}
        </p>
        <GoogleButton next={next} />
        <p className="text-center text-sm font-semibold text-fg-2">First time? Signing in creates your account.</p>
        <p className="text-sm text-fg-2">
          Only @umich.edu accounts can sign in. We store your name, uniqname, optional nickname and Roblox username,
          and the events you check in to or RSVP for.{" "}
          <Link href="/privacy" className="font-semibold text-maize underline underline-offset-2">
            Privacy
          </Link>
        </p>
      </div>
    </div>
  );
}
