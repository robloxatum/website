"use client";

import { Crown, Download, Search, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { TitleBadge } from "@/components/ui/TitleBadge";
import { button, card, field, label } from "@/components/ui/styles";
import { officerName } from "@/lib/names";
import { formatDateYearIfOld } from "@/lib/time";
import type { MemberRow } from "@/lib/types";
import { clearNickname } from "../actions";
import { ActionButton } from "../_components/ActionButton";
import { ChangeRoleDialog } from "./ChangeRoleDialog";
import { DeleteAccountDialog } from "./DeleteAccountDialog";

type Sort = "attendance" | "name" | "joined";
const th = "px-4 py-3 text-xs font-semibold tracking-wider text-fg-3 uppercase";

/** Owner (always also an officer), Director, Officer or Committee badge, or "Account deleted"; nothing for members. */
function RoleBadge({ m }: { m: MemberRow }) {
  if (m.deactivated_at) {
    return (
      <span className="rounded-md border border-line px-2 py-0.5 text-xs font-semibold text-fg-2" title="Kept for attendance records">
        Account deleted
      </span>
    );
  }
  if (m.is_owner) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-maize px-2 py-0.5 text-xs font-bold text-navy">
        <Crown aria-hidden="true" className="size-3.5" /> Owner
      </span>
    );
  }
  if (m.club_title) return <TitleBadge title={m.club_title} />;
  if (!m.is_officer) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-maize/15 px-2 py-0.5 text-xs font-bold text-maize">
      <ShieldCheck aria-hidden="true" className="size-3.5" /> Officer
    </span>
  );
}

/** Officers can remove a nickname (e.g. an inappropriate one); members pick their own. */
function ClearNickname({ m, className = "" }: { m: MemberRow; className?: string }) {
  if (!m.nickname) return null;
  return (
    <ActionButton
      action={clearNickname.bind(null, m.id)}
      confirmText={`Clear the nickname “${m.nickname}” for ${m.full_name || m.uniqname}? They'll be called by their first name until they pick a new one.`}
      className={button({ variant: "ghost", size: "sm", className: `text-xs ${className}` })}
    >
      Clear nickname
    </ActionButton>
  );
}

/** Opens "Manage": owners only (the database enforces it too), never on owners. */
function ManageButton({ m, canManage, onClick }: { m: MemberRow; canManage: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  if (!canManage || m.is_owner || m.deactivated_at) return null;
  return (
    <button type="button" aria-haspopup="dialog" onClick={onClick} className={button({ variant: "secondary", size: "sm" })}>
      Manage<span className="sr-only"> {officerName(m)}</span>
    </button>
  );
}

export function MembersTable({
  members,
  currentUserId,
  canManageOfficers,
}: {
  /** Each member with their Roblox headshot URL (null: initial-letter icon). */
  members: (MemberRow & { avatar: string | null })[];
  currentUserId: string;
  /** Owners only: shows Manage (change role, delete account). */
  canManageOfficers: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("attendance");
  const [managing, setManaging] = useState<MemberRow | null>(null);
  const [deleting, setDeleting] = useState<MemberRow | null>(null);
  const [changing, setChanging] = useState<MemberRow | null>(null);
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // After a deletion its button is gone, so focus goes to the message (once the
  // dialog has closed: until then the page behind it can't take focus).
  useEffect(() => {
    if (deletedName && !deleting) status.current?.focus();
  }, [deletedName, deleting]);

  // Manage, and what it leads to, give focus back to the button it came from.
  const manageButton = useRef<HTMLButtonElement>(null);
  const manage = (m: MemberRow, from: HTMLButtonElement) => {
    manageButton.current = from;
    setManaging(m);
  };
  const busy = !!(managing || changing || deleting);
  useEffect(() => {
    if (busy || !manageButton.current) return;
    if (!deletedName) manageButton.current.focus();
    manageButton.current = null;
  }, [busy, deletedName]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? members.filter((m) => [m.full_name, m.nickname ?? "", m.uniqname, m.roblox_username ?? ""].some((v) => v.toLowerCase().includes(q)))
      : members;
    return [...filtered].sort((a, b) => {
      if (sort === "name") return a.full_name.localeCompare(b.full_name);
      if (sort === "joined") return b.created_at.localeCompare(a.created_at);
      return b.total_attendance - a.total_attendance || a.full_name.localeCompare(b.full_name);
    });
  }, [members, query, sort]);

  const openDelete = (m: MemberRow) => {
    setDeletedName(null); // so cancelling this one gives focus back to its button
    setDeleting(m);
  };

  const search = useRef<HTMLInputElement>(null);
  const noMatch = (
    <>
      <p className="break-words">No members match “{query.trim()}”.</p>
      <button
        type="button"
        onClick={() => {
          setQuery("");
          search.current?.focus();
        }}
        className={button({ variant: "secondary", size: "sm", className: "mt-3" })}
      >
        Clear search
      </button>
    </>
  );
  const officerCount = members.filter((m) => m.is_officer).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <label htmlFor="member-search" className={label}>Search</label>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-fg-3" />
            <input
              ref={search}
              id="member-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, uniqname, Roblox"
              className={`${field} pl-10`}
            />
          </div>
        </div>
        <div>
          <label htmlFor="member-sort" className={label}>Sort</label>
          <select id="member-sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={field}>
            <option value="attendance">Most attendance</option>
            <option value="name">Name</option>
            <option value="joined">Newest</option>
          </select>
        </div>
        <a href="/officer/members.csv" className={button({ variant: "secondary", className: "min-h-12" })} download>
          <Download aria-hidden="true" />
          Export CSV
        </a>
      </div>

      <p className="text-sm text-fg-2" aria-live="polite">
        {members.length} members · {officerCount} {officerCount === 1 ? "officer" : "officers"}
        {query && ` · ${rows.length} shown`}
      </p>

      <p ref={status} role="status" tabIndex={-1} className={deletedName ? "text-sm font-semibold text-ok" : "sr-only"}>
        {deletedName && `${deletedName}'s account is deleted. Their name and attendance stay.`}
      </p>
      <ConfirmDialog
        open={!!managing}
        title={managing && `Manage ${officerName(managing)}`}
        onCancel={() => setManaging(null)}
        actions={
          <div className="grid w-full gap-2">
            <button
              type="button"
              onClick={() => {
                setChanging(managing);
                setManaging(null);
              }}
              className={button({ variant: "secondary", full: true })}
            >
              <ShieldCheck aria-hidden="true" />
              Change role
            </button>
            <button
              type="button"
              onClick={() => {
                if (managing) openDelete(managing);
                setManaging(null);
              }}
              className={button({ variant: "danger", full: true })}
            >
              <Trash2 aria-hidden="true" />
              Delete account
            </button>
            <button type="button" onClick={() => setManaging(null)} className={button({ variant: "ghost", full: true })}>
              Cancel
            </button>
          </div>
        }
      >
        {managing && <p>{managing.uniqname}@umich.edu</p>}
      </ConfirmDialog>
      {changing && <ChangeRoleDialog key={changing.id} member={changing} onClose={() => setChanging(null)} />}
      {deleting && (
        <DeleteAccountDialog
          key={deleting.id}
          member={deleting}
          onClose={(deleted) => {
            if (deleted) setDeletedName(deleting.full_name || deleting.uniqname);
            setDeleting(null);
          }}
        />
      )}

      {/* Table from xl up (below that, next to the officer sidebar, it doesn't fit) */}
      <div className={`${card} relative hidden overflow-x-auto xl:block`}>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line/60 bg-bg-2/60">
            <tr>
              <th scope="col" className={th}>Name</th>
              <th scope="col" className={th}>Uniqname</th>
              <th scope="col" className={th}>Roblox</th>
              <th scope="col" className={`${th} text-right`}>Events</th>
              <th scope="col" className={th}>Last seen</th>
              <th scope="col" className={th}>Role</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line/40">
            {rows.map((m) => {
              const isMe = m.id === currentUserId;
              return (
                <tr key={m.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 font-semibold text-fg">
                    <span className="flex items-center gap-2.5">
                      <Avatar name={m.full_name || m.uniqname} src={m.avatar} size="sm" />
                      <span className="flex flex-col items-start">
                        <span>
                          {officerName(m)} {isMe && <span className="font-normal text-fg-3">(you)</span>}
                        </span>
                        <ClearNickname m={m} className="-ml-3.5 min-h-9!" />
                      </span>
                    </span>
                  </td>
                  <td className="px-4 py-3 text-fg-2">{m.uniqname}</td>
                  <td className="px-4 py-3 text-fg-2">{m.roblox_username ?? ""}</td>
                  <td className="px-4 py-3 text-right font-display text-lg font-bold text-fg tabular-nums">{m.total_attendance}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-fg-2">{m.last_checked_in_at ? formatDateYearIfOld(m.last_checked_in_at) : "—"}</td>
                  <td className="px-4 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <RoleBadge m={m} />
                      <ManageButton m={m} canManage={canManageOfficers} onClick={(e) => manage(m, e.currentTarget)} />
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="p-6 text-center text-fg-2">{noMatch}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Cards on phones and narrower windows */}
      <ul className="space-y-3 xl:hidden">
        {rows.map((m) => {
          const isMe = m.id === currentUserId;
          return (
            <li key={m.id} className={`${card} p-4`}>
              <div className="flex items-start justify-between gap-3">
                <Avatar name={m.full_name || m.uniqname} src={m.avatar} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-fg">
                    {officerName(m)} {isMe && <span className="font-normal text-fg-3">(you)</span>}
                  </p>
                  <p className="truncate text-sm text-fg-2">
                    {m.uniqname}
                    {m.roblox_username && ` · ${m.roblox_username}`}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-display text-2xl leading-none font-extrabold text-fg tabular-nums">{m.total_attendance}</p>
                  <p className="text-xs text-fg-3">events</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-fg-3">
                  Last seen {m.last_checked_in_at ? formatDateYearIfOld(m.last_checked_in_at) : "—"}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <ClearNickname m={m} />
                  <RoleBadge m={m} />
                  <ManageButton m={m} canManage={canManageOfficers} onClick={(e) => manage(m, e.currentTarget)} />
                </div>
              </div>
            </li>
          );
        })}
        {rows.length === 0 && <li className="p-6 text-center text-fg-2">{noMatch}</li>}
      </ul>
    </div>
  );
}
