import type { Instrumentation } from "next";

/** Every page, action or route that crashes on the server: email the club (lib/error-alerts). */
export const onRequestError: Instrumentation.onRequestError = async (error, request) => {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { alertServerError } = await import("@/lib/error-alerts/alert");
  const { describeError } = await import("@/lib/error-alerts/message");
  const digest = typeof error === "object" && error !== null && "digest" in error ? String(error.digest) : undefined;
  await alertServerError(describeError(error), request.path, digest);
};
