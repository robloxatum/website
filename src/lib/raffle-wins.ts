// Raffle wins on the winner's own phone. No runtime imports: the unit tests run this file.

/** One of the member's own wins (public.my_raffle_wins()): announced, in the last 12 hours. */
export type MyWin = { draw_id: string; event_id: string; event_title: string; prize: string };

const KEY = "raffle-wins-seen";
const KEEP = 20;

function read(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

export const wasWinSeen = (drawId: string) => read().includes(drawId);

/** They closed "You won!": it doesn't pop up again on this device (Play still shows it). */
export function winSeen(drawId: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...read().filter((id) => id !== drawId), drawId].slice(-KEEP)));
  } catch {
    // Private mode or storage full: it can pop up again after a reload.
  }
}
