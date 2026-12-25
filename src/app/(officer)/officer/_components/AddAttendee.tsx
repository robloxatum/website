"use client";

import { Search, UserPlus } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import { button, card, field, label } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { useFocusBack } from "@/lib/use-focus-back";
import { type MemberMatch, ownerAddAttendance, searchMembersForAttendance } from "../actions";

/**
 * Owner only (the page renders it only for the owner; the database refuses
 * everyone else): find a member by name, nickname or uniqname and mark them as
 * attended, after a confirmation.
 */
export function AddAttendee({ eventId, eventTitle }: { eventId: string; eventTitle: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<MemberMatch[]>([]);
  const [searched, setSearched] = useState("");
  const [picked, setPicked] = useState<MemberMatch | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [searching, startSearch] = useTransition();
  const [saving, startSave] = useTransition();
  const id = useId();
  const openButton = useFocusBack(open);

  // Search as they type (after a short pause).
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) return;
    const timer = setTimeout(() => {
      startSearch(async () => {
        const res = await attempt(() => searchMembersForAttendance(eventId, q));
        setMatches(res.matches ?? []);
        if (!res.error) setSearched(q);
        if (res.error) setMessage({ tone: "bad", text: res.error });
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [eventId, open, query]);

  const close = () => {
    setOpen(false);
    setQuery("");
    setMatches([]);
    setSearched("");
    setPicked(null);
  };

  const confirm = (m: MemberMatch) =>
    startSave(async () => {
      const res = await attempt(() => ownerAddAttendance(eventId, m.id));
      if (res.error) {
        setMessage({ tone: "bad", text: res.error });
        return;
      }
      setMessage(
        res.status === "added"
          ? { tone: "ok", text: `Marked ${m.short} as attended.` }
          : { tone: "ok", text: `${m.short} was already marked as attended. Nothing changed.` },
      );
      close();
    });

  const showResults = query.trim().length >= 2 && searched === query.trim();

  return (
    <div className="space-y-3">
      {!open && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            ref={openButton}
            type="button"
            className={button({ variant: "secondary", size: "sm" })}
            onClick={() => {
              setMessage(null);
              setOpen(true);
            }}
          >
            <UserPlus aria-hidden="true" />
            Add attendee
          </button>
          {message && (
            <p role={message.tone === "bad" ? "alert" : "status"} className={`text-sm font-semibold ${message.tone === "bad" ? "text-bad" : "text-ok"}`}>
              {message.text}
            </p>
          )}
        </div>
      )}

      {open && (
        <div className={`${card} space-y-4 p-4 sm:p-5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-fg">Add attendee</h3>
            <p className="text-sm text-fg-3">Only you (the owner) can do this. It shows as “Added manually”.</p>
          </div>

          {picked ? (
            <div className="space-y-3">
              <p className="text-fg">
                Mark {picked.short} as attended {eventTitle}?
              </p>
              <div className="flex flex-wrap gap-3">
                <button type="button" className={button({ size: "sm" })} disabled={saving} autoFocus onClick={() => confirm(picked)}>
                  {saving ? "Saving…" : "Mark attended"}
                </button>
                <button type="button" className={button({ variant: "secondary", size: "sm" })} disabled={saving} onClick={() => setPicked(null)}>
                  Back
                </button>
              </div>
            </div>
          ) : (
            <>
              <div>
                <label htmlFor={id} className={label}>
                  Search members
                </label>
                <div className="relative">
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-fg-3" />
                  <input
                    id={id}
                    type="search"
                    autoFocus
                    autoComplete="off"
                    value={query}
                    maxLength={50}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Name, nickname or uniqname"
                    className={`${field} pl-10`}
                  />
                </div>
              </div>
              <div aria-live="polite">
                {searching && !showResults && <p className="text-sm text-fg-3">Searching…</p>}
                {showResults && matches.length === 0 && <p className="text-sm text-fg-3">No members match “{searched}”.</p>}
                {showResults && matches.length > 0 && (
                  <ul className="divide-y divide-line/40 rounded-xl border border-line/50">
                    {matches.map((m) => (
                      <li key={m.id} className="flex min-h-14 items-center justify-between gap-3 px-3 py-2">
                        <span className="min-w-0">
                          <span className="block truncate font-semibold text-fg">{m.name}</span>
                          <span className="block truncate text-sm text-fg-2">{m.uniqname}</span>
                        </span>
                        {m.attended ? (
                          <span className="shrink-0 text-sm text-fg-3">Already attended</span>
                        ) : (
                          <button
                            type="button"
                            className={button({ variant: "secondary", size: "sm" })}
                            aria-label={`Pick ${m.name} (${m.uniqname})`}
                            onClick={() => setPicked(m)}
                          >
                            Pick
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <button type="button" className={button({ variant: "secondary", size: "sm" })} onClick={close}>
                Cancel
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
