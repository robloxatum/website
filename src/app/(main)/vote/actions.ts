"use server";

import { redirect } from "next/navigation";
import { votePoll } from "../checkin/actions";

/** A vote from the plain page. Its answer is the page itself: the poll says "Vote received", or why not. */
export async function plainVote(formData: FormData): Promise<void> {
  const poll = String(formData.get("poll") ?? "");
  const res = await votePoll(poll, formData.getAll("option").map(String));
  if (res.ok || res.already) redirect("/vote");
  redirect(`/vote?problem=${res.closed ? "closed" : res.error === "Pick an option first." ? "pick" : "failed"}`);
}
