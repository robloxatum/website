"use client";

import { useCallback, useState } from "react";
import { ProjectorFrame } from "@/components/projector/ProjectorFrame";
import { ProjectorStage } from "@/components/projector/ProjectorStage";
import { TimerCorner } from "@/components/projector/ProjectorTimer";
import { timerWillRing, type ProjectorPayload } from "@/lib/projector";
import { readPanel } from "@/lib/read-panel";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";

/** How often it asks again on its own, live updates or not. */
const ASK_MS = 3000;

/**
 * An event's projector window, on a computer an officer is signed in on. It
 * follows what officers pick from their own screens. If it can't reach the
 * site, the last view stays up (never an error), and it keeps asking.
 */
export function ProjectorWindow({ eventId, initial, checkinUrl }: { eventId: string; initial: ProjectorPayload; checkinUrl: string }) {
  const [payload, setPayload] = useState(initial);
  const reload = useRefresh(
    useCallback(
      async (isNewest) => {
        const next = await readPanel("projector", eventId);
        if (next && isNewest()) setPayload(next);
      },
      [eventId],
    ),
  );
  useLiveTopics(
    ["projector", "poll-results", "question", "answers", "team", "presence", "rollcall"].map((t) => `${t}:${eventId}`),
    () => void reload(),
    ASK_MS,
  );
  return (
    <ProjectorFrame exitHref={`/officer/events/${eventId}`} rings={timerWillRing(payload.timer)} corner={payload.timer && !payload.timer.big && <TimerCorner timer={payload.timer} />}>
      <ProjectorStage payload={payload} checkinUrl={checkinUrl} />
    </ProjectorFrame>
  );
}
