// Club roles, as the owner sets them on the officers' Members page. Access comes
// only from is_officer / is_owner (the database checks those); a title adds a name.
import type { MemberRow } from "./types";

export const ROLES = ["member", "committee", "officer", "director"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_NAMES: Record<Role, string> = {
  member: "Member",
  committee: "Committee",
  officer: "Officer",
  director: "Director",
};

export const isRole = (value: unknown): value is Role => ROLES.includes(value as Role);

/** Their role below owner. */
export const roleOf = (m: Pick<MemberRow, "is_officer" | "club_title">): Role => m.club_title ?? (m.is_officer ? "officer" : "member");

/** For exports: "Director", "Committee" or nothing. */
export const titleName = (m: Pick<MemberRow, "club_title">) => (m.club_title ? ROLE_NAMES[m.club_title] : "");
