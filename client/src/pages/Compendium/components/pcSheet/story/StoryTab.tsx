import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { PcSheet, PcStory } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import { WarcraftCampaign } from "../warcraft/Renown.js";
import { PcSheetStatusContext, useCommand } from "../useCommand.js";
import styles from "./StoryTab.module.css";

type StoryField = keyof PcStory;
type FieldSpec = { field: StoryField; label: string; short?: boolean; rows?: number };

const IDENTITY: FieldSpec[] = [
  { field: "alignment", label: "Alignment", short: true },
  { field: "appearance", label: "Appearance", rows: 3 },
];
const TRAITS: FieldSpec[] = [
  { field: "personality", label: "Personality" },
  { field: "ideals", label: "Ideals" },
  { field: "bonds", label: "Bonds" },
  { field: "flaws", label: "Flaws" },
];
const NARRATIVE: FieldSpec[] = [
  { field: "backstory", label: "Backstory", rows: 6 },
  { field: "allies", label: "Allies & organizations" },
  { field: "notes", label: "Notes", rows: 6 },
];
const FIELDS = [...IDENTITY, ...TRAITS, ...NARRATIVE];

const paragraphs = (text: string) => text.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
const titleCase = (text: string) => text.replace(/\b\p{L}/gu, letter => letter.toLocaleUpperCase());

function storedText(sheet: PcSheet, field: StoryField) {
  const text = sheet.build.story[field] ?? (field === "alignment" ? sheet.entity.alignment : "") ?? "";
  return text.replaceAll("\r\n", "\n");
}

type Edit = {
  base: string;
  /** Absent until edited. During a save even typing back to the base is a new draft. */
  draft?: string;
  saving?: boolean;
  /** The other value the player has seen and can overwrite with the next Save. */
  conflict?: string;
  /** Only this opening can recognize its own write after a lost reply. */
  unconfirmed?: string;
};

/**
 * Each field saves independently against the current build revision at submit time.
 * A refused save keeps the draft open.
 */
export function StoryText({ field, label, short, rows = 3, canEdit, className, module = false }: FieldSpec & {
  canEdit: boolean;
  className?: string;
  /** Headed like a sheet module instead of a field in a card. */
  module?: boolean;
}) {
  const { sheet, latest, saveBuild } = usePcSheetAdapter();
  const { announce } = useContext(PcSheetStatusContext);
  const command = useCommand();
  const stored = storedText(sheet, field);
  const headingId = useId();
  const inputId = useId();
  const textId = useId();
  const errorId = useId();
  const displayRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const returnFocus = useRef(false);
  const editing = edit !== null;

  // A re-read can unlock the gate before the host renders the new sheet.
  if (edit && !edit.saving) {
    const current = storedText(latest?.() ?? sheet, field);
    if (edit.unconfirmed !== undefined) {
      if (!command.locked) {
        setEdit({ ...edit, base: current === edit.unconfirmed ? current : edit.base, unconfirmed: undefined });
      }
    } else if (edit.draft === undefined && current !== edit.base) {
      setEdit({ base: current });
    } else if (edit.draft === edit.base && current === edit.base) {
      setEdit({ base: current });
    } else if (edit.conflict !== undefined && (current !== edit.conflict || current === edit.draft)) {
      setEdit({ ...edit, conflict: undefined });
    }
  }

  // Closing the editor hands focus back to the text it replaced.
  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      displayRef.current?.focus();
    }
  }, [editing]);

  // Open, the field takes focus with the caret at the end of its text.
  useEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [editing]);

  const close = () => {
    returnFocus.current = true;
    setEdit(null);
  };
  const cancel = () => {
    command.dismiss();
    close();
  };
  const cancelRef = useRef(cancel);
  useEffect(() => {
    cancelRef.current = cancel;
  });

  // Escape cancels from anywhere in the open editor, its Save and Cancel buttons included. A
  // native listener, because the form element cannot take a React key handler under jsx-a11y.
  useEffect(() => {
    const form = formRef.current;
    if (!editing || !form) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      cancelRef.current();
    };
    form.addEventListener("keydown", onKey);
    return () => form.removeEventListener("keydown", onKey);
  }, [editing]);

  // A textarea grows with its text instead of scrolling it.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || short || !editing) return;
    input.style.height = "auto";
    if (input.scrollHeight > 0) input.style.height = `${input.scrollHeight}px`;
  });

  if (!canEdit && !stored.trim()) return null;

  const issues = command.note?.kind === "invalid"
    ? command.note.issues.filter(issue => issue.path === "" || issue.path.endsWith(field) || issue.path.includes(`story.${field}`))
    : [];

  const open = () => {
    if (canEdit && !editing) setEdit({ base: stored });
  };
  const changeDraft = (draft: string) => {
    if (!edit) return;
    const undo = !edit.saving && edit.unconfirmed === undefined && draft === edit.base;
    setEdit(undo ? { base: edit.base } : { ...edit, draft });
  };
  const notice = (value: string) => `${label} changed to “${value || "none"}”. Save again to use your changes.`;
  const save = async () => {
    // The input lives for exactly one opening, even if we cancel and reopen during the wait.
    const input = inputRef.current;
    if (!input || !edit || edit.saving || command.locked) return;
    const current = latest?.() ?? sheet;
    const value = storedText(current, field);
    // An untouched field may have advanced between render and submit.
    const sent = edit.draft ?? value;
    if (value !== edit.base && value !== sent && value !== edit.conflict) {
      command.dismiss();
      setEdit({ ...edit, conflict: value });
      announce(notice(value));
      return;
    }

    const submittedInput = input.value;
    const conflict = (next: PcSheet) => {
      const updated = storedText(next, field);
      return updated !== value && updated !== input.value ? updated : undefined;
    };
    // The gate can render as unlocked before this opening has handled the answer.
    setEdit({ ...edit, saving: true });
    const outcome = await command.submit(
      () => saveBuild({
        expectedRevision: current.revisions.build,
        build: { ...current.build, story: { ...current.build.story, [field]: sent } },
      }),
      {
        describe: () => `${label} saved.`,
        current: next => {
          if (inputRef.current !== input) return undefined;
          const changed = conflict(next);
          return changed === undefined ? "Your text is still in the editor." : notice(changed);
        },
      },
    );
    if (inputRef.current !== input) {
      if (outcome?.kind === "conflict" || outcome?.kind === "invalid") command.dismiss();
      return;
    }
    if (outcome?.kind === "ok") {
      if (input.value === submittedInput) close();
      else setEdit({ base: storedText(outcome.sheet, field), draft: input.value });
      return;
    }
    const changed = outcome?.kind === "conflict" ? conflict(outcome.sheet) : undefined;
    if (changed !== undefined) command.dismiss();
    setEdit(previous => previous && {
      ...previous,
      saving: false,
      unconfirmed: outcome?.kind === "failed" ? sent : undefined,
      conflict: changed ?? previous.conflict,
    });
  };
  const onDisplayKey = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  };
  const onEditorKey = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  const text = short ? titleCase(stored.trim()) : stored.trim();
  const display = !text ? (
    <span className={styles.placeholder}>+ Add {label.toLocaleLowerCase()}</span>
  ) : short ? (
    <span id={textId} className={styles.short}>{text}</span>
  ) : (
    <div id={textId} className={styles.text}>{paragraphs(text).map((part, index) => <p key={index}>{part}</p>)}</div>
  );

  return (
    <section className={`${styles.field} ${className ?? ""}`} aria-labelledby={headingId} data-short={short || undefined}>
      {module ? <h3 id={headingId} className={styles.moduleTitle}>{label}</h3> : <h4 id={headingId} className={styles.label}>{label}</h4>}
      {!editing ? (
        canEdit ? (
          <div
            ref={displayRef}
            role="button"
            tabIndex={0}
            className={styles.display}
            data-empty={!text || undefined}
            aria-label={`Edit ${label}`}
            aria-describedby={text ? textId : undefined}
            onClick={open}
            onKeyDown={onDisplayKey}
          >
            {display}
          </div>
        ) : display
      ) : (
        <form
          ref={formRef}
          className={styles.form}
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
        >
          <label htmlFor={inputId} className="visually-hidden">{label}</label>
          {short ? (
            <input
              ref={inputRef}
              id={inputId}
              className={styles.input}
              value={edit.draft ?? edit.base}
              maxLength={PC_LIMITS.label}
              aria-invalid={issues.length > 0 || undefined}
              aria-describedby={issues.length > 0 ? errorId : undefined}
              onChange={event => changeDraft(event.target.value)}
              onKeyDown={onEditorKey}
            />
          ) : (
            <textarea
              ref={inputRef}
              id={inputId}
              className={styles.input}
              value={edit.draft ?? edit.base}
              rows={rows}
              maxLength={PC_LIMITS.text}
              aria-invalid={issues.length > 0 || undefined}
              aria-describedby={issues.length > 0 ? errorId : undefined}
              onChange={event => changeDraft(event.target.value)}
              onKeyDown={onEditorKey}
            />
          )}
          {issues.length > 0 && (
            <p id={errorId} className={styles.error}>{issues.map(issue => issue.message).join(" ")}</p>
          )}
          {edit.conflict !== undefined && (
            <div className={styles.conflict} role="region" aria-label={`Current ${label}`} tabIndex={0}>
              {notice(edit.conflict)}
            </div>
          )}
          {command.note?.kind !== "invalid" && <CommandNote command={command} />}
          <div className={styles.actions}>
            <Button type="submit" variant="primary" size="sm" disabled={command.locked} loading={command.pending}>Save</Button>
            <Button size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Story: identity, roleplay traits and narrative; each field edits in place and saves on its own. */
export function StoryTab() {
  const { sheet, context } = usePcSheetAdapter();
  const canEdit = context.capabilities.editBuild;
  const size = sheet.entity.size;
  const has = (spec: FieldSpec) => !!storedText(sheet, spec.field).trim();
  const shows = (specs: FieldSpec[]) => canEdit || specs.some(has);
  const anyText = FIELDS.some(has);
  return (
    <div className={styles.story}>
      <SheetSection title="Identity" className={styles.card}>
        <div className={styles.identity}>
          <section className={styles.field} data-short aria-label="Size">
            <h4 className={styles.label}>Size</h4>
            <span className={styles.short}>{size.charAt(0).toUpperCase() + size.slice(1)}</span>
          </section>
          <StoryText {...IDENTITY[0]} canEdit={canEdit} />
        </div>
        <StoryText {...IDENTITY[1]} canEdit={canEdit} />
        <WarcraftCampaign />
      </SheetSection>
      {!canEdit && !anyText && <p className={styles.empty}>No story written yet.</p>}
      {shows(TRAITS) && (
        <SheetSection title="Roleplay traits">
          <div className={styles.traits}>
            {TRAITS.map(spec => <StoryText key={spec.field} {...spec} canEdit={canEdit} className={styles.card} />)}
          </div>
        </SheetSection>
      )}
      {shows(NARRATIVE) && (
        <SheetSection title="Narrative">
          <div className={styles.narrative}>
            {NARRATIVE.map(spec => <StoryText key={spec.field} {...spec} canEdit={canEdit} className={styles.card} />)}
          </div>
        </SheetSection>
      )}
    </div>
  );
}
