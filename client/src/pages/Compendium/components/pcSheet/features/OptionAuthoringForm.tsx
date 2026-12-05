import { useId, useState } from "react";
import {
  PC_CATALOG_KINDS, type PcCatalogChoiceInput, type PcCatalogCreateInput, type PcCatalogKind, type PcCatalogOptionDetail,
  type PcCatalogOptionInput, type PcCatalogReferenceInput, type PcCatalogSectionInput,
} from "shared/DTO/pcCatalog/types.js";
import { validatePcCatalogCreate, validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { Button } from "src/components/Button/Button.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../catalogAdapter.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import styles from "./FeaturesTab.module.css";

export type OptionAuthoringMode = { kind: "create" } | { kind: "copy"; detail: PcCatalogOptionDetail } | { kind: "edit"; detail: PcCatalogOptionDetail };

type Draft = {
  kind: PcCatalogKind;
  name: string;
  source: string;
  level: string;
  families: string;
  sections: PcCatalogSectionInput[];
  prerequisites: PcCatalogSectionInput[];
  choices: PcCatalogChoiceInput[];
  /** Kept from the source option, never edited here. */
  base: Pick<PcCatalogOptionInput, "edition" | "metadata" | "parentId" | "references">;
};

/** The public (redacted) fields of an option as an editable input, for a copy without `authoring`. */
function publicInput(detail: PcCatalogOptionDetail): Required<Pick<PcCatalogOptionInput, "sections" | "prerequisites" | "choices" | "references">> {
  return {
    sections: detail.sections.map(section => ({ ...section })),
    prerequisites: detail.prerequisiteText ? [{ text: detail.prerequisiteText }] : [],
    choices: detail.choices.map((choice): PcCatalogChoiceInput => {
      if ("options" in choice) {
        const { options, ...rest } = choice;
        return { ...rest, optionIds: options.map(option => option.id) };
      }
      return choice;
    }),
    references: detail.references.filter(reference => reference.relation !== "parent").map((reference): PcCatalogReferenceInput => ({
      relation: reference.relation as PcCatalogReferenceInput["relation"],
      optionId: reference.option.id,
      ...(reference.level !== undefined ? { level: reference.level } : {}),
      ...(reference.grantsSubclass !== undefined ? { grantsSubclass: reference.grantsSubclass } : {}),
    })),
  };
}

function initialDraft(mode: OptionAuthoringMode): Draft {
  if (mode.kind === "create") {
    return {
      kind: "feat", name: "", source: "homebrew", level: "", families: "", sections: [{ text: "" }], prerequisites: [], choices: [],
      base: { metadata: {} },
    };
  }
  const { detail } = mode;
  // GM authoring input keeps every guard and link (step 04); the public fields are the fallback for imported rows.
  const input = detail.authoring ?? { ...publicInput(detail), source: detail.source, metadata: detail.metadata, parentId: detail.parent?.id };
  return {
    kind: detail.kind,
    name: mode.kind === "copy" ? `${detail.name} (copy)` : detail.name,
    source: mode.kind === "copy" && detail.origin === "imported" ? "homebrew" : input.source ?? detail.source,
    level: detail.level !== undefined ? String(detail.level) : "",
    families: (detail.families ?? []).join(", "),
    sections: input.sections ?? [],
    prerequisites: input.prerequisites ?? [],
    choices: input.choices ?? [],
    base: { edition: detail.edition, metadata: input.metadata ?? {}, parentId: input.parentId, references: input.references },
  };
}

function toInput(draft: Draft): PcCatalogOptionInput {
  const level = draft.level.trim() === "" ? undefined : Number(draft.level);
  const families = draft.families.split(",").map(entry => entry.trim()).filter(Boolean);
  return {
    kind: draft.kind,
    name: draft.name.trim(),
    source: draft.source.trim() || "homebrew",
    sections: draft.sections.filter(section => section.text.trim() !== ""),
    ...(draft.prerequisites.some(entry => entry.text.trim()) ? { prerequisites: draft.prerequisites.filter(entry => entry.text.trim()) } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(families.length > 0 ? { families } : {}),
    choices: draft.choices,
    ...(draft.base.edition ? { edition: draft.base.edition } : {}),
    metadata: draft.base.metadata ?? {},
    ...(draft.base.parentId !== undefined ? { parentId: draft.base.parentId } : {}),
    references: draft.base.references ?? [],
  };
}

const choiceKey = (label: string, taken: PcCatalogChoiceInput[]) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "choice";
  let key = base;
  for (let index = 2; taken.some(choice => choice.key === key); index += 1) key = `${base}-${index}`;
  return key;
};

/** Adds a manual or finite-value choice; other structured choices are kept as they are. */
function ChoiceAuthoring({ choices, onChange }: { choices: PcCatalogChoiceInput[]; onChange: (choices: PcCatalogChoiceInput[]) => void }) {
  const [kind, setKind] = useState<"manual" | "ability" | "skill" | "proficiency">("manual");
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");
  const [count, setCount] = useState("1");
  const ids = { kind: useId(), label: useId(), text: useId(), count: useId() };
  const add = () => {
    if (!label.trim() || !text.trim()) return;
    const key = choiceKey(label, choices);
    if (kind === "manual") {
      onChange([...choices, { kind: "manual", key, label: label.trim(), text: text.trim() }]);
    } else {
      const values = text.split(",").map(entry => entry.trim()).filter(Boolean)
        .map(entry => ({ value: entry.toLowerCase(), label: entry }));
      onChange([...choices, { kind, key, label: label.trim(), count: Number(count) || 1, values }]);
    }
    setLabel("");
    setText("");
  };
  return (
    <fieldset className={styles.fieldset}>
      <legend>Choices</legend>
      {choices.length === 0 ? <p className={styles.muted}>No choices.</p> : (
        <ul className={styles.plainList}>
          {choices.map(choice => (
            <li key={choice.key} className={styles.inlineRow}>
              <span>{choice.label} <span className={styles.muted}>({choice.kind})</span></span>
              <Button size="sm" variant="danger-ghost" onClick={() => onChange(choices.filter(entry => entry.key !== choice.key))}>
                Remove {choice.label}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.kind}>New choice type</label>
          <select id={ids.kind} value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
            <option value="manual">Manual text</option>
            <option value="ability">Ability</option>
            <option value="skill">Skill</option>
            <option value="proficiency">Proficiency or option</option>
          </select>
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.label}>Choice label</label>
          <input id={ids.label} value={label} onChange={event => setLabel(event.target.value)} />
        </div>
        {kind !== "manual" && (
          <div className={styles.field}>
            <label htmlFor={ids.count}>Picks</label>
            <input id={ids.count} type="number" min={1} step={1} value={count} onChange={event => setCount(event.target.value)} />
          </div>
        )}
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.text}>{kind === "manual" ? "Instructions" : "Allowed values (comma-separated)"}</label>
        <input id={ids.text} value={text} onChange={event => setText(event.target.value)} />
      </div>
      <Button size="sm" onClick={add} disabled={!label.trim() || !text.trim()}>Add choice</Button>
    </fieldset>
  );
}

type OptionAuthoringFormProps = {
  mode: OptionAuthoringMode;
  /** After a successful write; the host refreshes catalog reads. */
  onDone: (detail?: PcCatalogOptionDetail) => void;
  onCancel: () => void;
};

/**
 * GM homebrew authoring in the catalog's curated shape (surfaces U9, step 04). Placement appears on
 * create only; an edit sends the GM authoring input with this form's changes, keeping every guard.
 */
export function OptionAuthoringForm({ mode, onDone, onCancel }: OptionAuthoringFormProps) {
  const catalog = usePcCatalogAdapter() as PcCatalogAdapter;
  const [draft, setDraft] = useState(() => initialDraft(mode));
  const [placement, setPlacement] = useState<"global" | "campaign">(catalog.campaignId === null ? "global" : "campaign");
  const [issues, setIssues] = useState<WriteIssue[]>([]);
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);
  const ids = { kind: useId(), name: useId(), source: useId(), level: useId(), families: useId(), placement: useId() };
  const creating = mode.kind !== "edit";
  const set = (patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch }));

  const submit = async () => {
    const input = toInput(draft);
    const body: PcCatalogOptionInput | PcCatalogCreateInput = creating ? { ...input, placement } : input;
    const checked = creating ? validatePcCatalogCreate(body) : validatePcCatalogOption(body);
    if (!checked.ok) {
      setIssues(checked.issues);
      return;
    }
    setIssues([]);
    setFailure(undefined);
    setPending(true);
    const outcome = mode.kind === "edit" ? await catalog.update(mode.detail.id, checked.value) : await catalog.create(checked.value as PcCatalogCreateInput);
    setPending(false);
    if (outcome.kind === "ok") onDone(outcome.detail);
    else if (outcome.kind === "invalid") setIssues(outcome.issues);
    else if (outcome.kind === "unavailable") setFailure("This option is no longer available.");
    else setFailure(outcome.message);
  };

  const title = mode.kind === "create" ? "New option" : mode.kind === "copy" ? `Copy ${mode.detail.name}` : `Edit ${mode.detail.name}`;
  return (
    <form
      noValidate
      className={styles.form}
      aria-label={title}
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <h4 className={styles.formHeading}>{title}</h4>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.kind}>Kind</label>
          <select id={ids.kind} value={draft.kind} onChange={event => set({ kind: event.target.value as PcCatalogKind })}>
            {PC_CATALOG_KINDS.map(kind => <option key={kind} value={kind}>{CATALOG_KIND_LABELS[kind]}</option>)}
          </select>
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.name}>Name</label>
          <input id={ids.name} required value={draft.name} onChange={event => set({ name: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.source}>Source label</label>
          <input id={ids.source} value={draft.source} onChange={event => set({ source: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.level}>Level</label>
          <input id={ids.level} type="number" min={1} max={20} step={1} value={draft.level} onChange={event => set({ level: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.families}>Option families</label>
          <input id={ids.families} value={draft.families} onChange={event => set({ families: event.target.value })} />
        </div>
      </div>
      <TextList
        legend="Rules text"
        itemLabel="Section"
        entries={draft.sections}
        onChange={sections => set({ sections })}
        withTitle
      />
      <TextList legend="Prerequisites (guidance)" itemLabel="Prerequisite" entries={draft.prerequisites} onChange={prerequisites => set({ prerequisites })} />
      <ChoiceAuthoring choices={draft.choices} onChange={choices => set({ choices })} />
      {creating && (
        <fieldset className={styles.fieldset}>
          <legend>Placement</legend>
          {catalog.campaignId !== null && (
            <label className={styles.checkRow}>
              <input type="radio" name={ids.placement} checked={placement === "campaign"} onChange={() => setPlacement("campaign")} />
              This campaign
            </label>
          )}
          <label className={styles.checkRow}>
            <input type="radio" name={ids.placement} checked={placement === "global"} onChange={() => setPlacement("global")} />
            Every campaign (global)
          </label>
        </fieldset>
      )}
      {issues.length > 0 && (
        <ul className={styles.error} role="alert">
          {issues.map((issue, index) => <li key={index}>{issue.path ? `${issue.path}: ` : ""}{issue.message}</li>)}
        </ul>
      )}
      {failure && <p className={styles.error} role="alert">{failure}</p>}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" loading={pending}>{mode.kind === "edit" ? "Save option" : "Create option"}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** Editable text entries. Guards (`requiresOptionIds`) on existing entries are carried unchanged. */
function TextList({ legend, itemLabel, entries, onChange, withTitle }: {
  legend: string; itemLabel: string; entries: PcCatalogSectionInput[]; onChange: (entries: PcCatalogSectionInput[]) => void; withTitle?: boolean;
}) {
  const baseId = useId();
  const update = (index: number, patch: Partial<PcCatalogSectionInput>) =>
    onChange(entries.map((entry, position) => (position === index ? { ...entry, ...patch } : entry)));
  return (
    <fieldset className={styles.fieldset}>
      <legend>{legend}</legend>
      {entries.map((entry, index) => (
        <div key={index} className={styles.textEntry}>
          {withTitle && (
            <div className={styles.field}>
              <label htmlFor={`${baseId}-title-${index}`}>{itemLabel} {index + 1} title</label>
              <input
                id={`${baseId}-title-${index}`}
                value={entry.title ?? ""}
                onChange={event => update(index, { title: event.target.value || undefined })}
              />
            </div>
          )}
          <div className={styles.field}>
            <label htmlFor={`${baseId}-text-${index}`}>{itemLabel} {index + 1}</label>
            <textarea id={`${baseId}-text-${index}`} rows={3} value={entry.text} onChange={event => update(index, { text: event.target.value })} />
          </div>
          {entry.requiresOptionIds?.length ? <p className={styles.muted}>Shown only while its linked options are visible.</p> : null}
          <Button size="sm" variant="danger-ghost" onClick={() => onChange(entries.filter((_, position) => position !== index))}>
            Remove {itemLabel.toLowerCase()} {index + 1}
          </Button>
        </div>
      ))}
      <Button size="sm" onClick={() => onChange([...entries, { text: "" }])}>Add {itemLabel.toLowerCase()}</Button>
    </fieldset>
  );
}
