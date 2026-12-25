import "server-only";
import { cache } from "react";
import { createClient } from "./supabase/server";
import type { MyTeam } from "./teams";

/** The signed-in member's own team at each live event, once per request; null if it couldn't be read. */
export const getMyTeams = cache(async (): Promise<MyTeam[] | null> => {
  const { data, error } = await (await createClient()).rpc("my_event_teams");
  if (error) console.error("Failed to load the member's teams", error.message);
  return !error && Array.isArray(data) ? (data as MyTeam[]) : null;
});
