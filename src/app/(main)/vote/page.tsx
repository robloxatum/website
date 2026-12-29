import { CircleCheck, RotateCcw, Vote } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/Primitives";
import { button, card, container } from "@/components/ui/styles";
import { requireMember } from "@/lib/auth";
import { maxPicksFor, picksHint, starLabel, type OpenPoll } from "@/lib/live-polls";
import { createClient } from "@/lib/supabase/server";
import { plainVote } from "./actions";

export const metadata: Metadata = { title: "Vote", robots: { index: false } };

const PROBLEMS: Record<string, string> = {
  closed: "That poll just closed.",
  pick: "Pick an option first.",
  failed: "Your vote didn't go through. Pick again and tap Vote.",
};

/**
 * Live polls as a plain page, for a phone where the pop-up didn't come up (the
 * page's scripts didn't load). Nothing here needs scripts, and it has the same
 * rules as the pop-up: checked in, one vote each, never any results.
 */
export default function VotePage({ searchParams }: PageProps<"/vote">) {
  return (
    <div className={`${container} max-w-md! pt-10`}>
      <h1 className="flex items-center gap-3 text-4xl text-fg">
        <Vote aria-hidden="true" className="size-9 text-maize" />
        Vote
      </h1>
      <div className="mt-6">
        <Suspense fallback={<Skeleton className="h-48" />}>
          <Polls searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}

async function Polls({ searchParams }: { searchParams: PageProps<"/vote">["searchParams"] }) {
  await requireMember("/vote");
  const problem = PROBLEMS[String((await searchParams).problem ?? "")];
  const { data, error } = await (await createClient()).rpc("my_open_polls");
  const polls = Array.isArray(data) ? (data as OpenPoll[]).filter((p) => !p.revealed) : [];
  return (
    <div className="space-y-4">
      {problem && (
        <p role="alert" className="font-semibold text-bad">
          {problem}
        </p>
      )}
      {error && <p className="text-fg-2">Couldn&apos;t load the polls. Tap Check again.</p>}
      {!error && polls.length === 0 && <p className="text-fg-2">No poll is open right now. Polls show up here once you&apos;re checked in and an officer opens one.</p>}
      {polls.map((poll) => (
        <PollForm key={poll.poll_id} poll={poll} />
      ))}
      <a href="/vote" className={button({ variant: "secondary", full: true })}>
        <RotateCcw aria-hidden="true" />
        Check again
      </a>
    </div>
  );
}

function PollForm({ poll }: { poll: OpenPoll }) {
  const hint = picksHint(poll);
  const many = poll.kind === "multiple" && maxPicksFor(poll) > 1;
  return (
    <section className={`${card} space-y-4 p-5`} aria-labelledby={`p-${poll.poll_id}`}>
      <h2 id={`p-${poll.poll_id}`} className="text-2xl leading-snug break-words text-fg">
        {poll.question}
      </h2>
      {poll.voted ? (
        <p role="status" className="flex items-center gap-2 font-semibold text-ok">
          <CircleCheck aria-hidden="true" className="size-5 shrink-0" />
          Vote received
        </p>
      ) : (
        <form action={plainVote} className="space-y-4">
          <input type="hidden" name="poll" value={poll.poll_id} />
          <fieldset aria-labelledby={`p-${poll.poll_id}`} className="space-y-2">
            {hint && <p className="text-sm text-fg-2">{hint}</p>}
            {poll.options.map((o, i) => (
              <label key={o.id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-[10px] border border-line bg-bg-2 px-4 py-2 font-semibold text-fg has-checked:border-maize">
                <input type={many ? "checkbox" : "radio"} name="option" value={o.id} required={!many} className="size-5 shrink-0 accent-maize" />
                <span className="min-w-0 break-words">{poll.kind === "rating" ? starLabel(i + 1) : o.text}</span>
              </label>
            ))}
          </fieldset>
          <button type="submit" className={button({ size: "lg", full: true })}>
            <Vote aria-hidden="true" />
            Vote
          </button>
        </form>
      )}
    </section>
  );
}
