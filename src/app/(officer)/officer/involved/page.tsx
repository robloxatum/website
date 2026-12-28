import { ExternalLink, FilePenLine } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { Alert } from "@/components/ui/Alert";
import { PageHeader, Skeleton } from "@/components/ui/Primitives";
import { button, card } from "@/components/ui/styles";
import { getOfficer } from "@/lib/auth";
import { officerName } from "@/lib/names";
import { createClient } from "@/lib/supabase/server";
import { formatDateYearIfOld } from "@/lib/time";
import { OpenButton } from "./OpenButton";

export const metadata: Metadata = { title: "Get involved" };

export default function InvolvedPage({ searchParams }: PageProps<"/officer/involved">) {
  return (
    <div>
      <PageHeader
        label="Officer portal"
        title="Get involved"
        description="Members who want to help run the club, and what they picked. All officers can see this. An answer is deleted a year after it was last saved."
      />
      <Suspense fallback={<Skeleton className="h-96" />}>
        <Answers searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

type Role = { id: string; name: string; position: number; removed: boolean };
type Answer = {
  user_id: string;
  why: string;
  updated_at: string;
  profiles: { full_name: string; uniqname: string; nickname: string | null };
  involved_picks: { involved_roles: Role }[];
};

/** Officers only: row level security shows anyone else their own answer at most. */
async function Answers({ searchParams }: Pick<PageProps<"/officer/involved">, "searchParams">) {
  if (!(await getOfficer("/officer/involved"))) return <OfficersOnly />;
  const supabase = await createClient();
  const [form, roles, answers] = await Promise.all([
    supabase.from("involved_form").select("is_open").maybeSingle<{ is_open: boolean }>(),
    supabase.from("involved_roles").select("id, name, position, removed").order("removed").order("position").returns<Role[]>(),
    supabase
      .from("involved_answers")
      .select("user_id, why, updated_at, profiles(full_name, uniqname, nickname), involved_picks(involved_roles(id, name, position, removed))")
      .order("updated_at", { ascending: false })
      .returns<Answer[]>(),
  ]);
  const failed = form.error ?? roles.error ?? answers.error;
  if (failed || !form.data) {
    console.error("Failed to load Get involved answers", failed?.message);
    return (
      <Alert tone="error" title="Couldn’t load the answers">
        Reload the page to try again.
      </Alert>
    );
  }
  const all = answers.data ?? [];
  const { role } = await searchParams;
  const picked = (a: Answer, id: string) => a.involved_picks.some((p) => p.involved_roles.id === id);
  const filter = roles.data?.find((r) => r.id === role);
  const shown = filter ? all.filter((a) => picked(a, filter.id)) : all;
  const open = form.data.is_open;
  const hasRoles = roles.data?.some((r) => !r.removed);

  return (
    <div className="space-y-6">
      <section aria-labelledby="form-state" className={`${card} flex flex-col gap-4 p-5 xl:flex-row xl:items-center xl:justify-between`}>
        <div>
          <h2 id="form-state" className="text-lg text-fg">
            {!open ? "The form is closed" : hasRoles ? "The form is open" : "The form is open, but the list is empty"}
          </h2>
          <p className="mt-1 text-sm text-fg-2">
            {!open
              ? "Members can't answer or change an answer. They can still withdraw one."
              : hasRoles
                ? "Members can answer and change their answer. It's linked from About and Links."
                : "Members see it as closed until there's something to pick."}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-3">
          <OpenButton open={open} />
          <Link href="/officer/content#involved-title" className={button({ variant: "secondary", className: "max-sm:w-full" })}>
            <FilePenLine aria-hidden="true" />
            Edit the list
          </Link>
          <Link href="/get-involved" className={button({ variant: "ghost", className: "max-sm:w-full" })}>
            <ExternalLink aria-hidden="true" />
            See the page
          </Link>
        </div>
      </section>

      {all.length > 0 && (
        <nav aria-label="Filter by committee or role" className="flex flex-wrap gap-2">
          {[{ id: null, name: "Everyone", removed: false }, ...(roles.data ?? [])].map((r) => {
            const on = (filter?.id ?? null) === r.id;
            const n = r.id ? all.filter((a) => picked(a, r.id)).length : all.length;
            return (
              <Link
                key={r.id ?? "all"}
                href={r.id ? `/officer/involved?role=${r.id}` : "/officer/involved"}
                aria-current={on ? "page" : undefined}
                className={button({ variant: on ? "primary" : "secondary", size: "sm", className: "max-w-full whitespace-normal! py-1.5" })}
              >
                <span className="min-w-0 break-words">
                  {r.name} ({n}){r.removed && ", off the list"}
                </span>
              </Link>
            );
          })}
        </nav>
      )}

      {shown.length ? (
        <ul aria-label="Answers" className="space-y-3">
          {shown.map((a) => {
            const email = `${a.profiles.uniqname}@umich.edu`;
            const roles = a.involved_picks.map((p) => p.involved_roles).sort((x, y) => Number(x.removed) - Number(y.removed) || x.position - y.position);
            return (
              <li key={a.user_id} className={`${card} p-4 sm:p-5`}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <h2 className="min-w-0 text-lg break-words text-fg">{officerName(a.profiles)}</h2>
                  <p className="text-sm text-fg-3">{formatDateYearIfOld(a.updated_at)}</p>
                </div>
                <a href={`mailto:${email}`} className="inline-flex min-h-11 items-center text-sm font-semibold break-all text-maize hover:underline">
                  {email}
                </a>
                <ul aria-label="Interested in" className="flex flex-wrap gap-2">
                  {roles.map((r) => (
                    <li key={r.id} className="max-w-full rounded-lg border border-line bg-bg-2/60 px-2.5 py-1 text-sm font-semibold break-words text-fg">
                      {r.name}
                      {r.removed && <span className="font-normal text-fg-3"> (off the list)</span>}
                    </li>
                  ))}
                </ul>
                {a.why && <p className="mt-3 break-words whitespace-pre-line text-fg-2">{a.why}</p>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={`${card} p-5 text-fg-2`}>{filter ? "Nobody picked this one." : "No answers yet."}</p>
      )}
    </div>
  );
}
