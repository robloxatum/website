"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { RoleList } from "@/components/content/SiteContent";
import { button, field, label } from "@/components/ui/styles";
import { attemptForm } from "@/lib/attempt";
import { cleanText, type InvolvedRole, type LastEdit, LIMITS, normalizeInvolved } from "@/lib/site-content";
import { type InvolvedState, saveInvolved } from "./actions";
import { RowControls, SectionCard, useKeyedList } from "./Shared";

export function InvolvedSection({ roles, edit }: { roles: InvolvedRole[]; edit: LastEdit }) {
  const [state, action, pending] = useActionState<InvolvedState, FormData>(attemptForm(saveInvolved), {});
  return <InvolvedForm key={state.version ?? 0} initial={state.content ?? roles} edit={state.lastEdit ?? edit} state={state} action={action} pending={pending} />;
}

function InvolvedForm({
  initial,
  edit,
  state,
  action,
  pending,
}: {
  initial: InvolvedRole[];
  edit: LastEdit;
  state: InvolvedState;
  action: (formData: FormData) => void;
  pending: boolean;
}) {
  const list = useKeyedList(initial);
  const roles = list.items;
  const preview = roles.map((r) => ({ name: cleanText(r.name) || "Untitled", blurb: cleanText(r.blurb) }));
  return (
    <SectionCard
      id="involved"
      title="Get involved"
      description={
        <>
          The committees and roles members can pick on the Get involved page. Open or close the form, and read the answers, under{" "}
          <Link href="/officer/involved" className="font-semibold text-maize underline underline-offset-2">
            Get involved
          </Link>
          . If you remove one someone picked, you still see it in their answer.
        </>
      }
      edit={edit}
      error={state.error}
      saved={!!state.version}
      pending={pending}
      dirty={JSON.stringify(roles) !== JSON.stringify(initial)}
      action={action}
      hidden={{ roles: JSON.stringify(roles), expected: edit?.at ?? "" }}
      check={() => {
        const r = normalizeInvolved(roles);
        return "error" in r ? r.error : null;
      }}
      preview={preview.length ? <RoleList roles={preview} /> : <p className="text-sm text-fg-3">Nothing on the list: the form stays closed.</p>}
    >
      {list.rows.length === 0 && <p className="text-sm text-fg-3">Nothing on the list yet, so the form can&apos;t open.</p>}
      <ol className="space-y-4">
        {list.rows.map(({ key, item }, i) => (
          <li key={key} className="rounded-xl border border-line/60 bg-bg-2/40 p-4">
            <div className="flex items-center justify-between gap-3">
              <p className="min-w-0 truncate font-semibold text-fg">{cleanText(item.name) || `Number ${i + 1}`}</p>
              <RowControls name={cleanText(item.name) || `number ${i + 1}`} index={i} count={list.rows.length} onMove={list.move} onRemove={list.remove} />
            </div>
            <label htmlFor={`role-${key}-name`} className={`${label} mt-3`}>
              Committee or role
            </label>
            <input id={`role-${key}-name`} value={item.name} maxLength={LIMITS.roleName} onChange={(e) => list.update(i, { name: e.target.value })} className={field} />
            <label htmlFor={`role-${key}-blurb`} className={`${label} mt-3`}>
              What it does <span className="font-normal text-fg-3">(optional)</span>
            </label>
            <textarea
              id={`role-${key}-blurb`}
              value={item.blurb}
              rows={2}
              maxLength={LIMITS.roleBlurb}
              onChange={(e) => list.update(i, { blurb: e.target.value })}
              className={`${field} resize-y`}
            />
          </li>
        ))}
      </ol>
      <button
        type="button"
        disabled={list.rows.length >= LIMITS.roles}
        onClick={() => list.add({ id: null, name: "", blurb: "" })}
        className={button({ variant: "secondary" })}
      >
        <Plus aria-hidden="true" />
        Add a committee or role
      </button>
    </SectionCard>
  );
}
