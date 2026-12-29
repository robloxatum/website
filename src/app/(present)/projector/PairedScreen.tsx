"use client";

import { MonitorPlay, PartyPopper } from "lucide-react";
import { useCallback, useState } from "react";
import { CodeTiles } from "@/components/present/CodeTiles";
import { ProjectorFrame } from "@/components/projector/ProjectorFrame";
import { ProjectorStage } from "@/components/projector/ProjectorStage";
import { TimerCorner } from "@/components/projector/ProjectorTimer";
import { parseProjectorPayload, type ProjectorPayload, type ScreenReply, timerWillRing } from "@/lib/projector";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";

const ASK_MS = 3000;

type Shown = { payload: ProjectorPayload } | { code: string; thanks: boolean } | null;

/**
 * A screen nobody is signed in on. Our own server holds its key (a cookie this
 * page can't read) and asks the database for it, so all that ever arrives here
 * is a pairing code or the view for the room. If the connection drops, the last
 * view stays up and it keeps asking.
 */
export function PairedScreen() {
  const [shown, setShown] = useState<Shown>(null);
  const [channel, setChannel] = useState<string | null>(null);
  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const res = await fetch("/projector/screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw new Error(`projector ${res.status}`);
      const reply = (await res.json()) as ScreenReply;
      if (!isNewest()) return;
      setChannel(reply.status === "ended" ? null : reply.channel);
      if (reply.status === "paired") {
        const payload = parseProjectorPayload(reply.payload);
        if (payload) setShown({ payload });
      } else if (reply.status === "waiting") {
        setShown((was) => ({ code: reply.code, thanks: !!was && "thanks" in was && was.thanks }));
      } else {
        setShown({ code: "", thanks: true }); // over: thanks now, and a new code with the next question
      }
    }, []),
  );
  useLiveTopics(channel ? [`screen:${channel}`] : [], () => void reload(), ASK_MS, true);

  const timer = shown && "payload" in shown ? shown.payload.timer : null;
  return (
    <ProjectorFrame rings={timerWillRing(timer)} corner={timer && !timer.big && <TimerCorner timer={timer} />}>
      {!shown ? (
        <p className="grid min-h-0 flex-1 place-items-center font-display text-2xl font-bold text-maize sm:text-5xl">Getting a code…</p>
      ) : "payload" in shown ? (
        <ProjectorStage payload={shown.payload} checkinUrl={`${window.location.origin}/checkin`} />
      ) : (
        <Pairing {...shown} />
      )}
    </ProjectorFrame>
  );
}

function Pairing({ code, thanks }: { code: string; thanks: boolean }) {
  const Icon = thanks ? PartyPopper : MonitorPlay;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-center sm:gap-8" data-testid="pairing">
      <Icon aria-hidden="true" className="size-14 text-maize sm:size-24" />
      <h1 className="text-3xl leading-tight text-balance text-fg sm:text-7xl">{thanks ? "Thanks for coming!" : "Pair this screen"}</h1>
      {code && (
        <>
          <CodeTiles
            code={code}
            className="gap-1.5 sm:gap-3"
            tileClassName={
              thanks
                ? "size-8 rounded-md text-xl shadow-[0_3px_0_0_#8a6f05] sm:size-12 sm:text-3xl"
                : "size-11 rounded-xl text-3xl shadow-[0_5px_0_0_#8a6f05] sm:size-28 sm:rounded-2xl sm:text-7xl sm:shadow-[0_8px_0_0_#8a6f05]"
            }
          />
          <p className={`max-w-4xl text-fg-2 ${thanks ? "text-sm sm:text-xl" : "text-base sm:text-3xl"}`}>
            Officers: open the event, tap <strong className="text-fg">Projector</strong> and enter this code.
          </p>
        </>
      )}
    </div>
  );
}
