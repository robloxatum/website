import { connectionMessage } from "@/lib/attempt";
import { watchAnswer } from "@/lib/no-answer";
import { presenceError } from "@/lib/presence";
import { loadClient } from "@/lib/supabase/client-lazy";
import { reloadPresence } from "./presence-store";

/** "I'm here" (true) or "I'm leaving" (false), then `onSaved`, then reads again. Returns what went wrong, if anything. */
export async function setMyPresence(eventId: string, here: boolean, onSaved?: () => void): Promise<string | null> {
  let problem: string | null = null;
  try {
    const supabase = await loadClient();
    const { error } = await watchAnswer(Promise.resolve(supabase.rpc("set_my_presence", { p_event_id: eventId, p_here: here })));
    if (error) problem = presenceError(error);
    else onSaved?.();
  } catch (e) {
    problem = connectionMessage(e);
  }
  await reloadPresence();
  return problem;
}
