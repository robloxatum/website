import type { Metadata } from "next";
import { PairedScreen } from "./PairedScreen";

export const metadata: Metadata = { title: "Projector", robots: { index: false } };

/** Any computer, nobody signed in: a pairing code, then what officers put on that event's projector. */
export default function PairedProjectorPage() {
  return <PairedScreen />;
}
