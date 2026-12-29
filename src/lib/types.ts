/** Titles on top of member/officer. A director is an officer (is_officer is true); a committee member isn't. */
export type ClubTitle = "director" | "committee";

export type Profile = {
  id: string;
  uniqname: string;
  /** From the member's U-M Google account; members can't edit it. */
  full_name: string;
  /** Optional; what the site calls the member (see lib/names.ts). */
  nickname: string | null;
  roblox_username: string | null;
  /** Looked up from roblox_username when saved; only used for the avatar. */
  roblox_user_id: number | null;
  is_officer: boolean;
  /** Above officer: only owners change roles. Set only via SQL. */
  is_owner: boolean;
  club_title: ClubTitle | null;
  onboarded_at: string | null;
  created_at: string;
};

export type EventCategory = "game_night" | "workshop" | "game_jam" | "social" | "meeting" | "partner";

/** Cancelled: public, marked "Cancelled". Archived: hidden from the public site. Attendance counts either way. */
export type EventState = "active" | "cancelled" | "archived";

/** Event fields that are safe to show anyone. */
export type PublicEvent = {
  id: string;
  title: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string;
  category: EventCategory;
  capacity: number | null;
  state: EventState;
  /** Object name in the public "event-flyers" bucket, with its pixel size. */
  flyer_path: string | null;
  flyer_width: number | null;
  flyer_height: number | null;
  /** Optional uploaded cover ("covers/<uuid>.ext" in the same bucket), with its pixel size. */
  cover_path: string | null;
  cover_width: number | null;
  cover_height: number | null;
  /** Last edit; the .ics file uses it so calendars pick up changes. */
  updated_at: string;
};

/** The image an event shows on cards and as its page banner. */
export type EventCoverImage = { src: string; width: number; height: number; alt: string };

export type EventStatus = "upcoming" | "live" | "completed" | "cancelled";

/** A public event with its status and (past events only) aggregate attendance. */
export type ListedEvent = PublicEvent & { status: EventStatus; attendance: number | null; cover: EventCoverImage | null };

/** Event as officers see it, including check-in state. */
export type OfficerEvent = PublicEvent & {
  /** The club's Instagram or TikTok post about it; its page links to it once it's over. */
  recap_url: string | null;
  checkin_open: boolean;
  checkin_reopened: boolean;
  /** Check-in reopened after the event closes itself then. */
  checkin_reopened_until: string | null;
  checkin_is_open: boolean;
};

export type CheckinStatus =
  | "ok"
  | "already_checked_in"
  | "closed"
  | "invalid_code"
  /** The screen has a newer code now (it changes every minute). */
  | "code_changed"
  | "rate_limited"
  | "not_signed_in"
  | "not_umich"
  | "no_profile"
  | "error";

export type CheckinEvent = Pick<PublicEvent, "id" | "title" | "starts_at" | "ends_at" | "location" | "category">;

export type CheckinResult = {
  status: CheckinStatus;
  event_title: string | null;
  /** Public details of the event the code belongs to (never the code). */
  event?: CheckinEvent | null;
};

export type MemberRow = {
  id: string;
  uniqname: string;
  full_name: string;
  roblox_username: string | null;
  is_officer: boolean;
  created_at: string;
  /** The owner deleted their account: kept for the attendance records only. */
  deactivated_at: string | null;
  total_attendance: number;
  last_checked_in_at: string | null;
  roblox_user_id: number | null;
  nickname: string | null;
  is_owner: boolean;
  club_title: ClubTitle | null;
};
