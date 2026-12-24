/**
 * Runs `read` one at a time. Calls that arrive while one is running share ONE
 * more run, right after it, so a burst of changes means two reads, not one per
 * change, and every finished read can be shown (none is thrown away because a
 * newer one started). The promise resolves after a read that STARTED after the
 * call, so `await refresh()` always sees the caller's own change. A read that
 * takes over `stuckMs` no longer holds up the next one; `isNewest()` is then
 * false for it, so it can't put back old data. Errors are swallowed: these
 * screens re-read on a timer anyway.
 */
export function singleFlight(read: (isNewest: () => boolean) => Promise<void>, stuckMs = 10_000): () => Promise<void> {
  let newest = 0;
  let running: Promise<void> | null = null;
  let next: Promise<void> | null = null;

  const start = () => {
    const mine = ++newest;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stuck = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, stuckMs);
    });
    const done = (async () => read(() => mine === newest))().catch(() => {});
    running = Promise.race([done, stuck]).then(() => {
      clearTimeout(timer);
      running = null;
    });
    return running;
  };

  return () => {
    if (next) return next;
    if (!running) return start();
    next = running.then(() => {
      next = null;
      return start();
    });
    return next;
  };
}
