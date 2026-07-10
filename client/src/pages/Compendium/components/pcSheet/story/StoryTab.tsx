import { useId, useRef, useState } from "react";
import type { PcStory } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "./StoryTab.module.css";

type StoryField = keyof PcStory;

const FIELDS: { field: StoryField; label: string; short?: boolean }[] = [
  { field: "appearance", label: "Appearance" },
  { field: "alignment", label: "Alignment", short: true },
  { field: "personality", label: "Personality" },
  { field: "ideals", label: "Ideals" },
  { field: "bonds", label: "Bonds" },
  { field: "flaws", label: "Flaws" },
  { field: "allies", label: "Allies & organizations" },
  { field: "backstory", label: "Backstory" },
  { field: "notes", label: "Notes" },
];

const paragraphs = (text: string) => text.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);

function StorySection({ field, label, short, canEdit }: { field: StoryField; label: string; short?: boolean; canEdit: boolean }) {
  const { sheet, saveBuild } = usePcSheetAdapter();
  const command = useCommand();
  const headingId = useId();
  const inputId = useId();
  const errorId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const stored = sheet.build.story[field] ?? (field === "alignment" ? sheet.entity.alignment : "") ?? "";

  if (!canEdit && !stored.trim()) return null;

  const issues = command.note?.kind === "invalid"
    ? command.note.issues.filter(issue => issue.path === "" || issue.path.endsWith(field) || issue.path.includes(`story.${field}`))
    : [];

  const cancel = () => {
    setDraft(null);
    command.dismiss();
    requestAnimationFrame(() => editButton.current?.focus());
  };

  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <div className={styles.sectionHeader}>
        <h3 id={headingId} className={styles.heading}>{label}</h3>
        {canEdit && draft === null && (
          <Button ref={editButton} size="sm" variant="ghost" onClick={() => setDraft(stored)} aria-label={`Edit ${label}`}>
            Edit
          </Button>
        )}
      </div>
      {draft === null ? (
        stored.trim() ? (
          <div className={styles.text}>{paragraphs(stored).map((text, index) => <p key={index}>{text}</p>)}</div>
        ) : <p className={styles.placeholder}>Not written yet.</p>
      ) : (
        <form
          className={styles.form}
          onSubmit={async event => {
            event.preventDefault();
            const outcome = await command.submit(
              () => saveBuild({
                expectedRevision: sheet.revisions.build,
                build: { ...sheet.build, story: { ...sheet.build.story, [field]: draft } },
              }),
              { describe: () => `${label} saved.`, current: () => "Your text is still in the editor." },
            );
            if (outcome?.kind === "ok") {
              setDraft(null);
              requestAnimationFrame(() => editButton.current?.focus());
            }
          }}
        >
          <label htmlFor={inputId} className="visually-hidden">{label}</label>
          {short ? (
            <input
              id={inputId}
              value={draft}
              maxLength={PC_LIMITS.label}
              aria-invalid={issues.length > 0 || undefined}
              aria-describedby={issues.length > 0 ? errorId : undefined}
              onChange={event => setDraft(event.target.value)}
            />
          ) : (
            <textarea
              id={inputId}
              className={styles.textarea}
              value={draft}
              rows={field === "backstory" || field === "notes" ? 8 : 4}
              maxLength={PC_LIMITS.text}
              aria-invalid={issues.length > 0 || undefined}
              aria-describedby={issues.length > 0 ? errorId : undefined}
              onChange={event => setDraft(event.target.value)}
            />
          )}
          {issues.length > 0 && (
            <p id={errorId} className={styles.error}>{issues.map(issue => issue.message).join(" ")}</p>
          )}
          {command.note?.kind !== "invalid" && <CommandNote command={command} />}
          <div className={styles.actions}>
            <Button type="submit" variant="primary" size="sm" disabled={command.locked} loading={command.pending}>Save</Button>
            <Button size="sm" onClick={cancel}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Story: identity and authored text; each section edits separately (step 06 Work 6). */
export function StoryTab() {
  const { sheet, context } = usePcSheetAdapter();
  const canEdit = context.capabilities.editBuild;
  const size = sheet.entity.size;
  const anyText = FIELDS.some(({ field }) => (sheet.build.story[field] ?? "").trim()) || !!sheet.entity.alignment;
  return (
    <div className={styles.story}>
      <dl className={styles.facts}>
        <div>
          <dt>Size</dt>
          <dd>{size.charAt(0).toUpperCase() + size.slice(1)}</dd>
        </div>
      </dl>
      {!canEdit && !anyText && <p className={styles.placeholder}>No story written yet.</p>}
      {FIELDS.map(entry => <StorySection key={entry.field} {...entry} canEdit={canEdit} />)}
    </div>
  );
}
