"use client";

import { TriangleAlert } from "lucide-react";
import { useActionState, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useLeaveGuard } from "@/lib/use-leave-guard";
import { watchAnswer } from "@/lib/no-answer";
import { submitKeepingFields } from "@/lib/form-submit";
import { Alert } from "@/components/ui/Alert";
import { button, card, field, label } from "@/components/ui/styles";
import { attemptForm, CHECK_FIRST } from "@/lib/attempt";
import { CATEGORIES, CATEGORY_KEYS } from "@/lib/categories";
import {
  COVER_TYPES,
  type Cover,
  coverFileError,
  coverSizeError,
  FLYER_BUCKET,
  FLYER_MAX_DIMENSION,
  FLYER_TYPES,
  type Flyer,
  flyerFileError,
} from "@/lib/flyers";
import { eventTimeWarning } from "@/lib/event-times";
import { fromClubInputValue } from "@/lib/time";
import { RECAP_MAX } from "@/lib/recap";
import { stripImageMetadata, sniffImageType } from "@/lib/strip-metadata";
import { createClient } from "@/lib/supabase/client";
import type { EventCategory } from "@/lib/types";
import { saveEvent, type EventFormState } from "../actions";
import { CoverField } from "./CoverField";
import { FlyerField } from "./FlyerField";

type Defaults = {
  id?: string;
  /** The details this form was filled in from (eventVersion()). */
  version?: string;
  title?: string;
  location?: string;
  description?: string;
  starts_at?: string; // "YYYY-MM-DDTHH:mm" in club time
  ends_at?: string;
  category?: EventCategory;
  capacity?: number | null;
  flyer?: Flyer | null;
  cover?: Cover | null;
  recapUrl?: string | null;
};

type Upload = { path: string; width: number; height: number };

/**
 * Reads the image's size, checks it, removes its metadata (a phone photo's
 * EXIF can include where it was taken) and uploads it to Storage under a new name.
 */
async function uploadImage(
  file: File,
  kind: "flyer" | "cover",
): Promise<{ upload: Upload } | { error: string }> {
  const problem = kind === "cover" ? coverFileError(file) : flyerFileError(file);
  if (problem) return { error: problem };
  let width: number, height: number;
  try {
    const bitmap = await createImageBitmap(file);
    ({ width, height } = bitmap);
    bitmap.close();
  } catch {
    return { error: `That ${kind} file isn't a readable image.` };
  }
  if (kind === "cover") {
    const sizeProblem = coverSizeError(width, height);
    if (sizeProblem) return { error: sizeProblem };
  } else if (width > FLYER_MAX_DIMENSION || height > FLYER_MAX_DIMENSION) {
    return { error: "That image is too large (20,000 px max per side)." };
  }

  // The type from the file's bytes (its name can say otherwise), then the
  // same file without metadata: GPS, camera, XMP, comments (audit 3, L-1).
  const original = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(original) ?? "";
  const ext = kind === "cover" ? COVER_TYPES[type] : FLYER_TYPES[type];
  const clean = ext ? stripImageMetadata(original, type) : null;
  if (!ext || !clean) {
    return { error: `That ${kind} file isn't a ${kind === "cover" ? "JPG, PNG or WebP" : "PNG or JPG"} image we can use. Try saving it again as one.` };
  }
  const path = `${kind === "cover" ? "covers/" : ""}${crypto.randomUUID()}.${ext}`;
  // Each file gets a new name, so it can be cached for a year.
  const { error } = await createClient()
    .storage.from(FLYER_BUCKET)
    .upload(path, new Blob([clean as BlobPart], { type }), { contentType: type, cacheControl: "31536000", upsert: false });
  if (error) return { error: `Couldn't upload the ${kind}. Check your connection and try again.` };
  return { upload: { path, width, height } };
}

/**
 * Uploads a chosen flyer and/or cover straight from the browser to Storage
 * (officer RLS; the bucket enforces type and 5 MB), then hands only their names
 * and sizes to saveEvent, so files never pass through a server action.
 */
async function saveWithImages(prev: EventFormState, formData: FormData): Promise<EventFormState> {
  const uploaded: string[] = [];
  const cleanUp = () => (uploaded.length ? createClient().storage.from(FLYER_BUCKET).remove(uploaded) : undefined);

  for (const kind of ["flyer", "cover"] as const) {
    const file = formData.get(`${kind}_file`);
    formData.delete(`${kind}_file`);
    if (!(file instanceof File) || file.size === 0) continue;
    const result = await uploadImage(file, kind);
    if ("error" in result) {
      await cleanUp();
      return { error: result.error };
    }
    uploaded.push(result.upload.path);
    formData.set(`${kind}_action`, "replace");
    formData.set(`${kind}_path`, result.upload.path);
    formData.set(`${kind}_width`, String(result.upload.width));
    formData.set(`${kind}_height`, String(result.upload.height));
  }

  const result = await watchAnswer(saveEvent(prev, formData)); // redirects on success
  if (result?.error) await cleanUp(); // not saved: don't leave files behind
  return result;
}

function plusHours(local: string, hours: number) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + hours, +m[5]));
  return d.toISOString().slice(0, 16);
}

const saveCarefully = attemptForm(saveWithImages, CHECK_FIRST, 90_000);

/**
 * The event's details may change while this is open (another officer, or
 * "Extend 30 min" on this page). Untouched, the form shows the new ones.
 * Edited, it keeps what was typed and the version it started from, so saving
 * says that somebody else changed the event instead of undoing their change.
 */
export function EventForm({ defaults = {} }: { defaults?: Defaults }) {
  const [version, setVersion] = useState(defaults.version);
  const [round, setRound] = useState(0);
  const [touched, setTouched] = useState<"no" | "yes" | "saving">("no");
  if (defaults.version !== version && touched !== "yes") {
    // Our own save, or nothing typed to lose: start again from what's saved.
    setVersion(defaults.version);
    setRound((r) => r + 1);
    setTouched("no");
  }
  const isNew = !defaults.id;
  useLeaveGuard(isNew && touched === "yes"); // a new event only exists here
  // Next keeps a page you leave mounted but hidden. Start over by then: the next
  // new event is another one, with its own text and id.
  useLayoutEffect(
    () => () => {
      if (!isNew) return;
      setRound((r) => r + 1);
      setTouched("no");
    },
    [isNew],
  );
  return <Fields key={round} defaults={defaults} version={version} onTouched={setTouched} />;
}

function Fields({ defaults, version, onTouched }: { defaults: Defaults; version?: string; onTouched: (state: "yes" | "saving") => void }) {
  // A new event's id: the same on every try (see saveEvent).
  const newId = useRef<string | null>(null);
  const [state, action, pending] = useActionState<EventFormState, FormData>(async (prev, formData) => {
    onTouched("saving");
    if (!defaults.id) formData.set("new_id", (newId.current ??= crypto.randomUUID()));
    const result = await saveCarefully(prev, formData);
    onTouched("yes"); // refused (a save that worked redirects)
    return result;
  }, {});
  const endsRef = useRef<HTMLInputElement>(null);
  const [, startSubmit] = useTransition();
  const startsRef = useRef<HTMLInputElement>(null);
  const [timeWarning, setTimeWarning] = useState<string | null>(null);
  const checkTimes = () => {
    const iso = (v?: string) => (v ? fromClubInputValue(v) : null);
    const warning = eventTimeWarning(
      { startsAt: iso(startsRef.current?.value), endsAt: iso(endsRef.current?.value) },
      { startsAt: iso(defaults.starts_at), endsAt: iso(defaults.ends_at) },
    );
    setTimeWarning(warning);
    return warning;
  };

  return (
    // Keeps what was typed (and chosen images) when the save is refused.
    <form action={action} onChange={() => onTouched("yes")} onSubmit={(e) => {
        const warning = checkTimes();
        if (warning && !window.confirm(`${warning}\n\nSave these times anyway?`)) return e.preventDefault();
        submitKeepingFields(e, action, startSubmit);
      }} className={`${card} min-w-0 space-y-5 p-5 sm:p-6`}>
      {defaults.id && <input type="hidden" name="id" value={defaults.id} />}
      {version && <input type="hidden" name="version" value={version} />}

      <div>
        <label htmlFor="title" className={label}>Title</label>
        <input id="title" name="title" required maxLength={120} defaultValue={defaults.title} className={field} placeholder="Scripting Workshop" />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="category" className={label}>Category</label>
          <select id="category" name="category" defaultValue={defaults.category ?? "meeting"} className={field}>
            {CATEGORY_KEYS.map((key) => (
              <option key={key} value={key}>{CATEGORIES[key].label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="capacity" className={label}>
            Capacity <span className="font-normal text-fg-3">(optional)</span>
          </label>
          <input
            id="capacity"
            name="capacity"
            type="number"
            inputMode="numeric"
            min={1}
            max={100000}
            step={1}
            defaultValue={defaults.capacity ?? ""}
            className={field}
            placeholder="e.g. 120"
            aria-describedby="capacity-help"
          />
          <p id="capacity-help" className="mt-1 text-xs text-fg-3">Shows a progress bar for officers. Never shown publicly.</p>
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="starts_at" className={label}>Starts</label>
          <input
            ref={startsRef}
            id="starts_at"
            name="starts_at"
            type="datetime-local"
            required
            defaultValue={defaults.starts_at}
            className={field}
            onChange={(e) => {
              if (endsRef.current && !endsRef.current.value) {
                endsRef.current.value = plusHours(e.target.value, 2);
              }
              checkTimes();
            }}
          />
        </div>
        <div>
          <label htmlFor="ends_at" className={label}>Ends</label>
          <input ref={endsRef} id="ends_at" name="ends_at" type="datetime-local" required defaultValue={defaults.ends_at} onChange={checkTimes} className={field} aria-describedby="times-help" />
        </div>
      </div>
      <div aria-live="polite" className="empty:hidden">
        {timeWarning && (
          <p className="flex items-start gap-2 rounded-xl border border-maize/50 bg-maize/10 px-4 py-3 text-sm text-fg">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-maize" />
            {timeWarning}
          </p>
        )}
      </div>
      <p id="times-help" className="-mt-2 text-sm text-fg-2">
        Ann Arbor time. Check-in closes automatically at the end time; you can extend the event or reopen check-in for an hour.
      </p>

      <div>
        <label htmlFor="location" className={label}>Location</label>
        <input id="location" name="location" maxLength={200} defaultValue={defaults.location} className={field} placeholder="BBB 1670" />
      </div>

      <div>
        <label htmlFor="description" className={label}>Description</label>
        <textarea id="description" name="description" rows={5} maxLength={5000} defaultValue={defaults.description} className={field} placeholder="What are we doing? Bring a laptop?" />
      </div>

      <CoverField current={defaults.cover ?? null} title={defaults.title} />

      <FlyerField current={defaults.flyer ?? null} title={defaults.title} />

      {defaults.id && (
        <div>
          <label htmlFor="recap_url" className={label}>
            Recap post link <span className="font-normal text-fg-3">(optional)</span>
          </label>
          <input
            id="recap_url"
            name="recap_url"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={RECAP_MAX * 2}
            defaultValue={defaults.recapUrl ?? ""}
            className={field}
            placeholder="instagram.com/p/…"
            aria-describedby="recap-help"
          />
          <p id="recap-help" className="mt-1 text-xs text-fg-3">The club&apos;s Instagram or TikTok post. Once the event is over, its page shows &ldquo;See the recap&rdquo;.</p>
        </div>
      )}

      {state.error && <Alert tone="error" title={state.error} />}

      <button type="submit" disabled={pending} className={button({ size: "lg", className: "w-full sm:w-auto" })}>
        {pending ? "Saving…" : defaults.id ? "Save changes" : "Create event"}
      </button>
    </form>
  );
}
