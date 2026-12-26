import { MonitorPlay, Ticket } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/ui/Blocks";
import { button, card } from "@/components/ui/styles";
import { officerName } from "@/lib/names";
import { includesText } from "@/lib/raffle";
import { formatTime } from "@/lib/time";
import type { RaffleWheelRow } from "../data";
import { WheelOnProjector } from "./Projector";
import { RaffleCreateForm } from "./RaffleCreateForm";
import { RaffleWheelActions } from "./RaffleWheelActions";
import { SectionIntro } from "./SectionIntro";

const th = "px-4 py-3 text-xs font-semibold tracking-wider text-fg-3 uppercase";

/**
 * The event's raffle wheels: make one, open it on the projector, and see every
 * draw (full name, won or skipped, who drew it, when). Only officers see this.
 */
export function RaffleSection({ eventId, wheels }: { eventId: string; wheels: RaffleWheelRow[] }) {
  return (
    <section aria-labelledby="raffle-title">
      <h2 id="raffle-title" className="flex items-center gap-2.5 text-xl text-fg">
        <Ticket aria-hidden="true" className="size-6 text-maize" />
        Raffle
      </h2>
      <SectionIntro about="the raffle" summary="One wheel per prize, spun on the projector.">
        Make a wheel for each prize and spin it on the projector. Members checked in to this event are entered.
        Committee members, directors and officers are only in if you include them when you make the wheel; the owner never is.
        Each person can win a wheel once, and anyone marked &ldquo;not here&rdquo; is out for that wheel; a new wheel puts
        everyone back in.
      </SectionIntro>
      <div className="space-y-4">
        {wheels.length === 0 ? (
          <div className={card}>
            <EmptyState title="No wheels yet">Name a prize below, like “Robux gift card”, to make one.</EmptyState>
          </div>
        ) : (
          wheels.map((w) => <WheelCard key={w.id} eventId={eventId} wheel={w} />)
        )}
        <div className={`${card} p-5`}>
          <RaffleCreateForm eventId={eventId} wheelIds={wheels.map((w) => w.id)} />
        </div>
      </div>
    </section>
  );
}

function WheelCard({ eventId, wheel }: { eventId: string; wheel: RaffleWheelRow }) {
  const won = wheel.raffle_draws.filter((d) => d.status === "won").length;
  const included = includesText(wheel);
  return (
    <article className={`${card} overflow-hidden`} aria-labelledby={`wheel-${wheel.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 p-5">
        <div className="min-w-0">
          <h3 id={`wheel-${wheel.id}`} className="text-lg break-words text-fg">
            {wheel.name}
          </h3>
          <p className="text-sm text-fg-2">
            {wheel.entrants} in the draw · {won} {won === 1 ? "winner" : "winners"}
          </p>
          {included && <p className="text-sm text-fg-2">{included}</p>}
        </div>
        <Link
          href={`/officer/events/${eventId}/raffle/${wheel.id}`}
          className={button({ size: "lg", className: "max-sm:w-full" })}
        >
          <MonitorPlay aria-hidden="true" />
          Open wheel<span className="sr-only"> {wheel.name} on the projector</span>
        </Link>
      </div>
      <div className="px-5 pb-5">
        <WheelOnProjector wheelId={wheel.id} name={wheel.name} />
      </div>
      {wheel.raffle_draws.length === 0 ? (
        <p className="border-t border-line/50 px-5 py-4 text-sm text-fg-3">No draws yet.</p>
      ) : (
        <div className="relative overflow-x-auto border-t border-line/50">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Draws on the {wheel.name} wheel</caption>
            <thead className="bg-bg-2/60">
              <tr>
                <th scope="col" className={th}>Winner</th>
                <th scope="col" className={th}>Result</th>
                <th scope="col" className={`${th} hidden sm:table-cell`}>Drawn by</th>
                <th scope="col" className={th}>Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/40">
              {wheel.raffle_draws.map((d) => (
                <tr key={d.id}>
                  <td className="px-4 py-3 font-semibold text-fg">
                    {d.winner?.full_name.trim() || d.winner?.uniqname || "—"}
                  </td>
                  <td className="px-4 py-3">
                    {d.status === "won" ? (
                      <>
                        <span className="font-semibold text-ok">Won</span>
                        {!d.shown_at && <span className="block text-xs text-maize">Not shown yet: open the wheel</span>}
                      </>
                    ) : (
                      <span className="text-fg-3">Skipped (not here)</span>
                    )}
                  </td>
                  <td className="hidden px-4 py-3 text-fg-2 sm:table-cell">{d.drawer ? officerName(d.drawer) : "—"}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-fg-2">{formatTime(d.drawn_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* Away from Open wheel, so neither is tapped by mistake. */}
      <div className="border-t border-line/50 px-3 py-1.5">
        <RaffleWheelActions key={wheel.name} wheelId={wheel.id} name={wheel.name} />
      </div>
    </article>
  );
}
