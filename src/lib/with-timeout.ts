/** Rejects with this when `withTimeout` gives up waiting. */
export class TimeoutError extends Error {
  constructor() {
    super("No answer in time");
    this.name = "TimeoutError";
  }
}

/** The promise's own result, or a TimeoutError if it takes longer than `ms`. What it started isn't stopped. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
