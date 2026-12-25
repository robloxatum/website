"use client";

import { Plus } from "lucide-react";
import { useActionState, useState } from "react";
import { AboutStory, Timeline } from "@/components/content/About";
import { button, field, label } from "@/components/ui/styles";
import { type AboutContent, type LastEdit, type Milestone, LIMITS, cleanText, normalizeAbout } from "@/lib/site-content";
import { attemptForm } from "@/lib/attempt";
import { type AboutState, saveAbout } from "./actions";
import { PreviewLabel, RowControls, SectionCard, useKeyedList } from "./Shared";

export function AboutSection({ content, edit }: { content: AboutContent; edit: LastEdit }) {
  const [state, action, pending] = useActionState<AboutState, FormData>(attemptForm(saveAbout), {});
  return (
    <AboutForm
      key={state.version ?? 0}
      initial={state.content ?? content}
      edit={state.lastEdit ?? edit}
      state={state}
      action={action}
      pending={pending}
    />
  );
}

const EMPTY_MILESTONE: Milestone = { date_label: "", title: "", body: "" };

function AboutForm({
  initial,
  edit,
  state,
  action,
  pending,
}: {
  initial: AboutContent;
  edit: LastEdit;
  state: AboutState;
  action: (formData: FormData) => void;
  pending: boolean;
}) {
  const start = { story: initial.story, timeline: initial.timeline };
  const [story, setStory] = useState(start.story);
  const timeline = useKeyedList(start.timeline);
  const about = { story, timeline: timeline.items };
  const dirty = JSON.stringify(about) !== JSON.stringify(start);

  return (
    <SectionCard
      id="about"
      title="About page"
      description="The story and milestones on /about. Plain text only (line breaks become spaces). The founders are set in the site's code (src/content/founders.ts)."
      edit={edit}
      error={state.error}
      saved={!!state.version}
      pending={pending}
      dirty={dirty}
      action={action}
      hidden={{ about: JSON.stringify(about), expected: edit?.at ?? "" }}
      check={() => {
        const a = normalizeAbout(about);
        return "error" in a ? a.error : null;
      }}
      preview={
        <div className="space-y-6">
          <div>
            <PreviewLabel>Story</PreviewLabel>
            <AboutStory story={cleanText(story)} />
          </div>
          <div>
            <PreviewLabel>Milestones</PreviewLabel>
            {timeline.items.length ? (
              <Timeline
                items={timeline.items.map((m) => ({ date_label: cleanText(m.date_label), title: cleanText(m.title) || "Untitled", body: cleanText(m.body) }))}
              />
            ) : (
              <p className="text-sm text-fg-3">No milestones: the timeline is hidden.</p>
            )}
          </div>
        </div>
      }
    >
      <div>
        <label htmlFor="about-story" className={label}>
          Story
        </label>
        <textarea
          id="about-story"
          value={story}
          rows={5}
          maxLength={LIMITS.story}
          onChange={(e) => setStory(e.target.value)}
          className={`${field} resize-y`}
        />
      </div>

      <fieldset className="space-y-4">
        <legend className="mb-3 text-lg font-semibold text-fg">Timeline</legend>
        {timeline.rows.length === 0 && <p className="text-sm text-fg-3">No milestones. The page hides the timeline.</p>}
        <ol className="space-y-4">
          {timeline.rows.map(({ key, item }, i) => {
            const idp = `milestone-${key}`;
            return (
              <li key={key} className="rounded-xl border border-line/60 bg-bg-2/40 p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-semibold text-fg">Milestone {i + 1}</p>
                  <RowControls name={`milestone ${i + 1}`} index={i} count={timeline.rows.length} onMove={timeline.move} onRemove={timeline.remove} />
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-[10rem_1fr]">
                  <div>
                    <label htmlFor={`${idp}-date`} className={label}>
                      Date
                    </label>
                    <input
                      id={`${idp}-date`}
                      value={item.date_label}
                      maxLength={LIMITS.dateLabel}
                      onChange={(e) => timeline.update(i, { date_label: e.target.value })}
                      className={field}
                      placeholder="Oct 2025"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${idp}-title`} className={label}>
                      Title
                    </label>
                    <input
                      id={`${idp}-title`}
                      value={item.title}
                      maxLength={LIMITS.milestoneTitle}
                      onChange={(e) => timeline.update(i, { title: e.target.value })}
                      className={field}
                      placeholder="First game night"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor={`${idp}-body`} className={label}>
                      Short text <span className="font-normal text-fg-3">(optional)</span>
                    </label>
                    <input
                      id={`${idp}-body`}
                      value={item.body}
                      maxLength={LIMITS.milestoneBody}
                      onChange={(e) => timeline.update(i, { body: e.target.value })}
                      className={field}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        <button
          type="button"
          disabled={timeline.rows.length >= LIMITS.timeline}
          onClick={() => timeline.add(EMPTY_MILESTONE)}
          className={button({ variant: "secondary" })}
        >
          <Plus aria-hidden="true" />
          Add milestone
        </button>
      </fieldset>

    </SectionCard>
  );
}
