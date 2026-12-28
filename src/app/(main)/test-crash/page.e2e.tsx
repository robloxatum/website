// TEST-ONLY: a page that crashes, for e2e/error-alerts.spec.ts. Compiled into
// E2E builds only (see pageExtensions in next.config.ts).
import { connection } from "next/server";
import { Suspense } from "react";
import { CrashButton } from "./CrashButton";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

async function Crash({ searchParams }: Props) {
  await connection();
  const { server } = await searchParams;
  if (typeof server === "string") throw new Error(server);
  return <CrashButton />;
}

export default function TestCrashPage(props: Props) {
  return (
    <Suspense>
      <Crash {...props} />
    </Suspense>
  );
}
