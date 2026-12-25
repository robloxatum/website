import { Star, Users } from "lucide-react";
import { ROLE_NAMES } from "@/lib/roles";
import type { ClubTitle } from "@/lib/types";

/** Director or Committee. Shown to officers and on the member's own profile, nowhere public. */
export function TitleBadge({ title }: { title: ClubTitle }) {
  const Icon = title === "director" ? Star : Users;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold ${
        title === "director" ? "bg-maize/15 text-maize" : "border border-line text-fg-2"
      }`}
    >
      <Icon aria-hidden="true" className="size-3.5" /> {ROLE_NAMES[title]}
    </span>
  );
}
