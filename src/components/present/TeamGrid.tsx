"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { fitNames, gridColumns, teamLabel, textOn } from "@/lib/teams";

const GAP = 12;

/** A team as the room sees it: names are "First L.". */
export type ProjectorTeam = { id: string; name: string; color: string; max_size: number | null; names: string[] };

/** Width × height of an element's content box (padding excluded), kept up to date. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const box = entry.contentBoxSize?.[0];
      const width = box ? box.inlineSize : entry.contentRect.width;
      const height = box ? box.blockSize : entry.contentRect.height;
      setSize((s) => (Math.abs(s.width - width) < 0.5 && Math.abs(s.height - height) < 0.5 ? s : { width, height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Every team as a colored card with its names, sized to fill its (sized) parent with no scrolling. */
export function TeamGrid({ teams }: { teams: ProjectorTeam[] }) {
  const [gridRef, area] = useSize<HTMLDivElement>();
  const cols = gridColumns(teams.length, area.width, area.height, GAP);
  const rows = Math.max(1, Math.ceil(teams.length / cols));
  return (
    <div ref={gridRef} className="h-full w-full">
      <ul
        aria-label="Teams"
        className="grid h-full w-full"
        style={{ gap: GAP, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
      >
        {teams.map((t, i) => (
          <TeamCard key={t.id} team={t} index={i} />
        ))}
      </ul>
    </div>
  );
}

function TeamCard({ team, index }: { team: ProjectorTeam; index: number }) {
  const label = teamLabel(team.name);
  const names = [...team.names].sort((a, b) => a.localeCompare(b));
  const [bodyRef, body] = useSize<HTMLUListElement>();
  const longest = names.reduce((n, s) => Math.max(n, s.length), 5);
  const fit = fitNames(names.length, body.width, body.height, { max: 48, min: 8, charsPerName: longest });
  // The estimate is a guess about the font: if anything still doesn't fit
  // (cut off or wrapped out of the box), step down until it does.
  const [shrink, setShrink] = useState({ key: "", by: 0 });
  const key = `${names.join("|")}@${Math.round(body.width)}x${Math.round(body.height)}`;
  const by = shrink.key === key ? shrink.by : 0;
  const fontSize = Math.max(8, fit.fontSize - by);
  const columns = fit.columns;
  useLayoutEffect(() => {
    const ul = bodyRef.current;
    if (!ul || !body.width || fontSize <= 8) return;
    // Each name is an inline-block span, so its real width can be measured
    // (with text-overflow, the browser reports only the clipped width).
    const overflowing =
      ul.scrollHeight > ul.clientHeight + 1 ||
      [...ul.children].some((li) => {
        const name = li.firstElementChild as HTMLElement | null;
        return !!name && name.getBoundingClientRect().width > (li as HTMLElement).clientWidth + 0.5;
      });
    if (overflowing) setShrink({ key, by: by + 1 }); // ends: the font only gets smaller, down to 8px
  }, [bodyRef, body.width, fontSize, key, by]);
  return (
    <li
      aria-label={`${label}: ${names.length} ${names.length === 1 ? "member" : "members"}${team.max_size != null ? ` of ${team.max_size}` : ""}`}
      data-testid="team-card"
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border-2 [container-type:size]"
      style={{ borderColor: team.color, background: `color-mix(in srgb, ${team.color} 14%, #102c46)` }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1 sm:px-4 sm:py-1.5" style={{ backgroundColor: team.color, color: textOn(team.color) }}>
        {/* Narrow cards (16 teams on a phone) drop "Team ": "Red", "9"; sooner when a "12/20" badge shares the
            header. The card's aria-label has it all. */}
        <span aria-hidden="true" className="min-w-0 overflow-hidden whitespace-nowrap font-display font-extrabold" style={{ fontSize: "clamp(10px, min(13cqh, 9cqw), 44px)" }}>
          <span className="inline-block" data-team-name>
            <span className={team.max_size != null ? "@max-[15rem]:hidden" : "@max-[10rem]:hidden"}>Team </span>
            {label.replace(/^team\s+/i, "")}
          </span>
        </span>
        <span className="shrink-0 rounded-md bg-black/20 px-1.5 font-bold tabular-nums" style={{ fontSize: "clamp(10px, min(10cqh, 7cqw), 34px)" }} aria-hidden="true" data-team-size>
          {names.length}
          {/* "12/20"; the tiniest cards (16 teams on a phone) show just the count. */}
          {team.max_size != null && <span className="@max-[8rem]:hidden">/{team.max_size}</span>}
        </span>
      </div>
      {/* A grid, not CSS columns: columns overflow sideways unpredictably in a fixed-height box. */}
      <ul
        ref={bodyRef}
        aria-label={`${label} members`}
        className="grid min-h-0 flex-1 content-start overflow-hidden px-3 py-1.5 leading-[1.25] font-semibold text-fg sm:px-4 sm:py-2"
        style={{ fontSize, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, columnGap: fontSize }}
      >
        {names.map((n, i) => (
          <li key={`${n}-${i}`} className="overflow-hidden whitespace-nowrap motion-safe:animate-pop" style={{ animationDelay: `${Math.min(index * 60 + i * 35, 900)}ms` }}>
            <span className="inline-block">{n}</span>
          </li>
        ))}
        {names.length === 0 && <li className="text-fg-3">No one yet</li>}
      </ul>
    </li>
  );
}
