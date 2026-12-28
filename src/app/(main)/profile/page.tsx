import type { EventState } from "@/lib/types";
import { CalendarCheck, HandHeart } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { NotificationSettings } from "@/components/push/NotificationSettings";
import { SignOutButton } from "@/components/push/SignOutButton";
import { EmptyState } from "@/components/ui/Blocks";
import { CategoryBadge, Skeleton } from "@/components/ui/Primitives";
import { card, container } from "@/components/ui/styles";
import { Avatar } from "@/components/ui/Avatar";
import { TitleBadge } from "@/components/ui/TitleBadge";
import { requireMember } from "@/lib/auth";
import { pushConfigured } from "@/lib/push/send";
import { callName } from "@/lib/names";
import { headshotFor } from "@/lib/roblox";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/time";
import { ProfileForm } from "./ProfileForm";

export const metadata: Metadata = { title: "Your profile" };

export default function ProfilePage() {
  return (
    <div className={`${container} max-w-2xl! pt-10`}>
      <Suspense fallback={<Skeleton className="h-[32rem]" />}>
        <ProfileContent />
      </Suspense>
    </div>
  );
}

type AttendanceRow = {
  checked_in_at: string;
  events: { id: string; title: string; starts_at: string; category: string; state: EventState } | null;
};

async function ProfileContent() {
  const profile = await requireMember("/profile");
  const supabase = await createClient();
  const [{ data }, avatar, involved] = await Promise.all([
    supabase
    .from("attendance")
    .select("checked_in_at, events(id, title, starts_at, category, state)")
    .eq("user_id", profile.id)
    .order("checked_in_at", { ascending: false })
    .returns<AttendanceRow[]>(),
    headshotFor(profile),
    supabase.from("involved_answers").select("user_id").eq("user_id", profile.id).maybeSingle(),
  ]);
  // Newest event first. By the event's start, not checked_in_at: an entry the
  // owner added by hand later still sits at its event's date.
  const attendance = [...(data ?? [])].sort((a, b) =>
    (b.events?.starts_at ?? b.checked_in_at).localeCompare(a.events?.starts_at ?? a.checked_in_at),
  );
  const name = profile.full_name.trim() || profile.uniqname;

  return (
    <div className="space-y-8">
      <div className="flex items-center gap-4">
        <Avatar name={name} src={avatar} size="lg" tone="maize" />
        <div className="min-w-0">
          <p className="text-sm font-semibold tracking-[0.18em] text-fg-2 uppercase">Your profile</p>
          {/* Greets by nickname (or first name); the full name is in the form below. */}
          <h1 className="truncate text-3xl text-fg">Hey {callName(profile)}!</h1>
          {/* Only they see it here. */}
          {profile.club_title && (
            <p className="mt-1">
              <span className="sr-only">Your club title: </span>
              <TitleBadge title={profile.club_title} />
            </p>
          )}
        </div>
      </div>

      <ProfileForm
        mode="edit"
        uniqname={profile.uniqname}
        fullName={profile.full_name}
        nickname={profile.nickname}
        robloxUsername={profile.roblox_username}
      />

      <section>
        <h2 className="mb-3 flex items-center gap-2.5 text-xl text-fg">
          <CalendarCheck aria-hidden="true" className="size-6 text-maize" />
          Your attendance
          <span className="rounded-md bg-maize px-2 py-0.5 text-sm font-bold text-navy tabular-nums">{attendance.length}</span>
        </h2>
        {attendance.length ? (
          <ul className={`${card} divide-y divide-line/50`}>
            {attendance.map((a) => (
              <li key={a.checked_in_at + a.events?.id}>
                {a.events?.state === "archived" ? (
                  // Archived: still counts, but its page is no longer public.
                  <span className="flex min-h-14 items-center justify-between gap-3 px-4 py-3">
                    <span className="min-w-0">
                      <CategoryBadge category={a.events.category} />
                      <span className="mt-1 block truncate font-semibold text-fg">{a.events.title}</span>
                    </span>
                    <span className="shrink-0 text-sm text-fg-2">{formatDate(a.events.starts_at)}</span>
                  </span>
                ) : a.events ? (
                  <Link href={`/events/${a.events.id}`} className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 hover:bg-white/[0.03]">
                    <span className="min-w-0">
                      <CategoryBadge category={a.events.category} />
                      <span className="mt-1 block truncate font-semibold text-fg">{a.events.title}</span>
                    </span>
                    <span className="shrink-0 text-sm text-fg-2">{formatDate(a.events.starts_at)}</span>
                  </Link>
                ) : (
                  <span className="flex justify-between px-4 py-3 text-fg-2">
                    Event <span>{formatDate(a.checked_in_at)}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className={card}>
            <EmptyState title="No check-ins yet">See you at the next event!</EmptyState>
          </div>
        )}
      </section>

      {/* The way back to their answer, also once the form is closed. */}
      {involved.data && (
        <Link href="/get-involved" className={`${card} flex min-h-14 items-center gap-3 px-4 py-3 font-semibold text-fg hover:bg-white/[0.03]`}>
          <HandHeart aria-hidden="true" className="size-6 shrink-0 text-maize" />
          Your Get involved answer
        </Link>
      )}

      {/* Opt-in push notifications (hidden until the server has its keys). */}
      {pushConfigured() && <NotificationSettings vapidPublicKey={process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!} />}

      <SignOutButton />
    </div>
  );
}
