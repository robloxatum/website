import type { Metadata } from "next";
import { Suspense } from "react";
import { TableScreen } from "./TableScreen";

export const metadata: Metadata = { title: "Join us", robots: { index: false } };

/** The big screen at a table, on any computer, nobody signed in: a QR code to join, with the session's label. No counts here. */
export default function TablePage() {
  return (
    <Suspense fallback={null}>
      <TableScreen base={process.env.NEXT_PUBLIC_SITE_URL ?? null} />
    </Suspense>
  );
}
