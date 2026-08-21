import { useId, useRef, useState } from "react";
import {
  PC_CATALOG_KINDS, type PcCatalogChoiceInput, type PcCatalogCreateInput, type PcCatalogEdition, type PcCatalogKind, type PcCatalogOptionDetail,
  type PcCatalogOptionIdentity, type PcCatalogOptionInput, type PcCatalogOptionSummary, type PcCatalogReferenceInput, type PcCatalogSectionInput,
} from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS, validatePcCatalogCreate, validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { Button } from "src/components/Button/Button.js";
import { ComboboxInput } from "src/components/FormControls/ComboboxInput.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../catalogAdapter.js";
import { CATALOG_KIND_LABELS, sameJson } from "./buildChanges.js";
import { FeatureEditor, filledSections, TextSections, useDiscard } from "./FeatureEditor.js";
import editorStyles from "./FeatureEditor.module.css";
import styles from "./FeaturesTab.module.css";

export type OptionAuthoringMode =
  | { kind: "create" }
  /** `customize`: Edit on an imported option, which saves a homebrew copy under the same name. */
  | { kind: "copy"; detail: PcCatalogOptionDetail; customize?: boolean }
  | { kind: "edit"; detail: PcCatalogOptionDetail };

/** Parent kinds per option kind, as step 04 accepts them. */
export const PARENT_KINDS: Partial<Record<PcCatalogKind, readonly PcCatalogKind[]>> = {
  subclass: ["class"],
  classFeature: ["class", "classFeature"],
  subclassFeature: ["subclass", "subclassFeature"],
  lineage: ["species", "lineage"],
  feat: ["feat"],
};

/** The feature kind a class or subclass lists by level (step 04's progression links). */
export const PROGRESSION_KINDS: Partial<Record<PcCatalogKind, PcCatalogKind>> = { class: "classFeature", subclass: "subclassFeature" };

type Draft = {
  kind: PcCatalogKind;
  name: string;
  source: string;
  level: string;
  families: string;
  sections: PcCatalogSectionInput[];
  prerequisites: PcCatalogSectionInput[];
  choices: PcCatalogChoiceInput[];
  /**
   * The stored parent link. It is kept as stored, even when this view cannot show its target, until
   * the user clears or replaces it (or picks a kind that takes no parent).
   */
  parentId?: number;
  /** The parent's identity when it is visible here, for display. */
  parent?: PcCatalogOptionIdentity;
  /** Links picked in this form that exist only in this campaign; a global option cannot keep them. */
  campaignOnly: number[];
  /** Every non-parent link in stored order; progression rows are edited here, the rest kept. */
  references: PcCatalogReferenceInput[];
  /** Names of linked options, for display. */
  names: Record<number, string>;
  /** The starting write body: fields this form does not edit (edition, metadata, …) go back unchanged. */
  base: Partial<PcCatalogOptionInput>;
};

/** The public (redacted) fields of an option as an editable input, for a copy without `authoring`. */
function publicInput(detail: PcCatalogOptionDetail): PcCatalogOptionInput {
  return {
    kind: detail.kind,
    name: detail.name,
    source: detail.source,
    ...(detail.edition ? { edition: detail.edition } : {}),
    ...(detail.level !== undefined ? { level: detail.level } : {}),
    ...(detail.families ? { families: detail.families } : {}),
    metadata: detail.metadata,
    sections: detail.sections.map(section => ({ ...section })),
    prerequisites: detail.prerequisiteText ? [{ text: detail.prerequisiteText }] : [],
    choices: detail.choices.map((choice): PcCatalogChoiceInput => {
      if ("options" in choice) {
        const { options, ...rest } = choice;
        return { ...rest, optionIds: options.map(option => option.id) };
      }
      return choice;
    }),
    ...(detail.parent ? { parentId: detail.parent.id } : {}),
    references: detail.references.filter(reference => reference.relation !== "parent").map((reference): PcCatalogReferenceInput => ({
      relation: reference.relation as PcCatalogReferenceInput["relation"],
      optionId: reference.option.id,
      ...(reference.level !== undefined ? { level: reference.level } : {}),
      ...(reference.grantsSubclass !== undefined ? { grantsSubclass: reference.grantsSubclass } : {}),
    })),
  };
}

/** A copy's starting input: links that are still waiting for an import belong to the original only. */
function withoutPending(input: PcCatalogOptionInput): PcCatalogOptionInput {
  const section = (entry: PcCatalogSectionInput): PcCatalogSectionInput => {
    const copy = { ...entry };
    delete copy.requiresPendingKeys;
    return copy;
  };
  const { sections, prerequisites, choices } = input;
  return {
    ...input,
    ...(sections ? { sections: sections.map(section) } : {}),
    ...(prerequisites ? { prerequisites: prerequisites.map(section) } : {}),
    ...(choices ? { choices: choices.flatMap((choice): PcCatalogChoiceInput[] => {
      if (!("optionIds" in choice) || !choice.pendingKeys) return [choice];
      const copy = { ...choice };
      delete copy.pendingKeys;
      return copy.optionIds.length >= copy.count ? [copy] : [];
    }) } : {}),
  };
}

/** The draft an authoring mode starts from, or why it cannot start. */
function initialDraft(mode: OptionAuthoringMode): Draft | { error: string } {
  if (mode.kind === "create") {
    return {
      kind: "feat", name: "", source: "homebrew", level: "", families: "", sections: [{ text: "" }], prerequisites: [], choices: [],
      references: [], names: {}, base: { metadata: {} }, campaignOnly: [],
    };
  }
  const { detail } = mode;
  // An edit is a whole replacement, so it must start from the GM authoring body (step 04): it keeps
  // every guard, prerequisite branch, link and choice target that the public fields leave out.
  if (mode.kind === "edit" && !detail.authoring) return { error: "This option's authoring copy is not available. Reload it and try again." };
  const source: PcCatalogOptionInput = detail.authoring ?? publicInput(detail);
  const input = mode.kind === "copy" ? withoutPending(source) : source;
  // A variant link says the target names this option as its parent. Those are the original's
  // children, so a copy cannot carry them (step 04 refuses the create).
  const references = (input.references ?? []).filter(reference => mode.kind === "edit" || reference.relation !== "variant");
  const names = Object.fromEntries(detail.references.map(reference => [reference.option.id, reference.option.name]));
  return {
    kind: input.kind,
    name: mode.kind === "copy" && !mode.customize ? `${input.name} (copy)` : input.name,
    source: mode.kind === "copy" && detail.origin === "imported" ? "homebrew" : input.source ?? detail.source,
    level: input.level !== undefined ? String(input.level) : "",
    families: (input.families ?? []).join(", "),
    sections: input.sections ?? [],
    prerequisites: input.prerequisites ?? [],
    choices: input.choices ?? [],
    parentId: input.parentId,
    parent: input.parentId !== undefined && detail.parent?.id === input.parentId ? detail.parent : undefined,
    campaignOnly: [],
    references,
    names,
    base: input,
  };
}

function toInput(draft: Draft): PcCatalogOptionInput {
  const level = draft.level.trim() === "" ? undefined : Number(draft.level);
  const families = draft.families.split(",").map(entry => entry.trim()).filter(Boolean);
  const prerequisites = draft.prerequisites.filter(entry => entry.text.trim());
  const input: PcCatalogOptionInput = {
    ...draft.base,
    kind: draft.kind,
    name: draft.name.trim(),
    source: draft.source.trim() || "homebrew",
    sections: filledSections(draft.sections),
    prerequisites,
    level,
    families,
    choices: draft.choices,
    metadata: draft.base.metadata ?? {},
    parentId: draft.parentId,
    references: draft.references,
  };
  // Empty optional fields are left out rather than sent empty.
  for (const key of ["description", "prerequisiteText", "level", "parentId"] as const) if (input[key] === undefined) delete input[key];
  if (families.length === 0) delete input.families;
  if (prerequisites.length === 0) delete input.prerequisites;
  return input;
}

const PICKER_PAGE = 10;

/** Whether a search row exists in every campaign. GM rows carry their placement; imported rows are global. */
export const isGlobalRow = (row: PcCatalogOptionSummary) => (row.placement?.campaignId ?? null) === null;

/**
 * Chooses one visible catalog option of the given kinds by name, through the catalog seam. Used for
 * a parent, a progression feature and the Browse parent filter. `globalOnly` limits the matches to
 * options in every campaign, the only links a global option can keep (step 04 checks the destination's
 * scope); the search runs in the viewing scope, so the matches are filtered here. "Show more" raises
 * the limit up to the API's page size, then moves on by offset so later matches stay reachable.
 */
export function OptionPicker({ label, kinds, value, onChange, globalOnly = false }: {
  label: string; kinds: readonly PcCatalogKind[]; value: PcCatalogOptionIdentity | undefined;
  onChange: (option: PcCatalogOptionSummary | undefined) => void;
  globalOnly?: boolean;
}) {
  const catalog = usePcCatalogAdapter();
  const [kind, setKind] = useState<PcCatalogKind>(kinds[0]);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PICKER_PAGE);
  const [offset, setOffset] = useState(0);
  const reset = () => { setLimit(PICKER_PAGE); setOffset(0); };
  const ids = { kind: useId(), search: useId() };
  const searchKind = kinds.includes(kind) ? kind : kinds[0];
  const page = catalog?.useSearch({ q: q.trim() || undefined, kind: searchKind, limit, offset }, { enabled: !!catalog && !value });
  const inputRef = useRef<HTMLInputElement>(null);
  const rows = page?.status === "ready" ? page.data?.rows.filter(row => !globalOnly || isGlobalRow(row)) ?? [] : [];
  const showMore = () => {
    if (limit < PC_CATALOG_LIMITS.pageSize) setLimit(Math.min(limit + PICKER_PAGE, PC_CATALOG_LIMITS.pageSize));
    else setOffset(offset + limit);
  };

  if (value) {
    return (
      <div className={styles.inlineRow}>
        <span>{label}: <strong>{value.name}</strong> <span className={styles.muted}>({CATALOG_KIND_LABELS[value.kind]})</span></span>
        <Button size="sm" onClick={() => onChange(undefined)}>Clear {label.toLowerCase()}</Button>
      </div>
    );
  }
  if (!page) return null;
  return (
    <div className={styles.pickerField} role="group" aria-label={label}>
      <div className={styles.fieldRow}>
        {kinds.length > 1 && (
          <div className={styles.field}>
            <label htmlFor={ids.kind}>{label} kind</label>
            <select id={ids.kind} value={searchKind} onChange={event => { setKind(event.target.value as PcCatalogKind); reset(); }}>
              {kinds.map(entry => <option key={entry} value={entry}>{CATALOG_KIND_LABELS[entry]}</option>)}
            </select>
          </div>
        )}
        <div className={styles.field}>
          <label htmlFor={ids.search}>Find {label.toLowerCase()}</label>
          <ComboboxInput
            id={ids.search}
            inputRef={inputRef}
            value={q}
            onChange={text => { setQ(text); reset(); }}
            options={rows.map(row => ({ value: String(row.id), label: `${row.name} · ${row.source}${row.edition ? ` · ${row.edition}` : ""}` }))}
            onPick={id => {
              const row = rows.find(option => String(option.id) === id);
              if (!row) return;
              onChange(row);
              setQ("");
              reset();
            }}
            onKeyDown={event => {
              // An unmatched search should never submit the surrounding authoring form.
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </div>
      </div>
      {globalOnly && <p className={styles.muted}>Only options in every campaign can be linked from a global option.</p>}
      {page.status === "error" && <p className={styles.error}>Could not load options. <Button size="sm" onClick={page.retry}>Retry</Button></p>}
      {page.status === "ready" && page.data && (
        <>
          {rows.length === 0 && <p className={styles.muted} role="status">No visible match.</p>}
          <div className={styles.inlineRow}>
            {offset > 0 && <Button size="sm" onClick={() => { setOffset(Math.max(0, offset - limit)); inputRef.current?.click(); inputRef.current?.focus(); }}>Earlier {label.toLowerCase()} matches</Button>}
            {page.data.total > page.data.offset + page.data.rows.length && (
              <Button size="sm" onClick={() => { showMore(); inputRef.current?.click(); inputRef.current?.focus(); }}>Show more {label.toLowerCase()} matches</Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** A class's or subclass's features by level: progression links, edited in place among the other links. */
function ProgressionFields({ draft, featureKind, globalOnly, onChange }: {
  draft: Draft; featureKind: PcCatalogKind; globalOnly: boolean; onChange: (patch: Partial<Draft>) => void;
}) {
  const [feature, setFeature] = useState<PcCatalogOptionSummary>();
  const [level, setLevel] = useState("1");
  const [grantsSubclass, setGrantsSubclass] = useState(false);
  const ids = { level: useId() };
  const levelNumber = Number(level);
  const validLevel = Number.isInteger(levelNumber) && levelNumber >= 1 && levelNumber <= 20;
  const rows = draft.references.flatMap((reference, index) => (reference.relation === "progression" ? [{ reference, index }] : []));
  return (
    <fieldset className={styles.fieldset}>
      <legend>Features by level</legend>
      {rows.length === 0 ? <p className={styles.muted}>No features listed.</p> : (
        <ul className={styles.plainList}>
          {rows.map(({ reference, index }) => {
            const name = draft.names[reference.optionId] ?? `Option ${reference.optionId}`;
            return (
              <li key={`${reference.optionId}-${index}`} className={styles.inlineRow}>
                <span>Level {reference.level}: {name}{reference.grantsSubclass ? <span className={styles.muted}> · grants the subclass</span> : null}</span>
                <Button size="sm" variant="danger-ghost" onClick={() => onChange({ references: draft.references.filter((_, position) => position !== index) })}>
                  Remove {name}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <OptionPicker label="Feature" kinds={[featureKind]} value={feature} onChange={setFeature} globalOnly={globalOnly} />
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.level}>Feature level</label>
          <input id={ids.level} type="number" min={1} max={20} step={1} value={level} onChange={event => setLevel(event.target.value)} />
        </div>
        {draft.kind === "class" && (
          <label className={styles.checkRow}>
            <input type="checkbox" checked={grantsSubclass} onChange={event => setGrantsSubclass(event.target.checked)} />
            Grants the subclass
          </label>
        )}
      </div>
      <Button
        size="sm"
        disabled={!feature || !validLevel}
        onClick={() => {
          if (!feature || !validLevel) return;
          onChange({
            references: [...draft.references, { relation: "progression", optionId: feature.id, level: levelNumber, ...(draft.kind === "class" && grantsSubclass ? { grantsSubclass: true } : {}) }],
            names: { ...draft.names, [feature.id]: feature.name },
            ...(isGlobalRow(feature) ? {} : { campaignOnly: [...draft.campaignOnly, feature.id] }),
          });
          setFeature(undefined);
          setGrantsSubclass(false);
        }}
      >
        Add feature
      </Button>
    </fieldset>
  );
}

const choiceKey = (label: string, taken: PcCatalogChoiceInput[]) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "choice";
  let key = base;
  for (let index = 2; taken.some(choice => choice.key === key); index += 1) key = `${base}-${index}`;
  return key;
};

type FiniteChoice = Extract<PcCatalogChoiceInput, { kind: "ability" | "skill" | "proficiency" }>;

/** Labels as choice values. A label among the `stored` values keeps its value, which answers refer to. */
const choiceValues = (labels: string[], kind: FiniteChoice["kind"], stored: FiniteChoice["values"] = []): FiniteChoice["values"] =>
  labels.map(entry => entry.trim()).filter(Boolean).map(label => stored.find(value => value.label === label)
    ?? { value: kind === "ability" ? label.toLowerCase().slice(0, 3) : label.toLowerCase(), label });

/** One stored choice. Its key stays, so characters that answered it keep their answer; link targets and filters are kept. */
function ChoiceEntry({ choice, onChange, onRemove }: {
  choice: PcCatalogChoiceInput; onChange: (choice: PcCatalogChoiceInput) => void; onRemove: () => void;
}) {
  const ids = { label: useId(), count: useId(), text: useId() };
  const finite = choice.kind === "ability" || choice.kind === "skill" || choice.kind === "proficiency";
  const [stored] = useState(finite ? choice.values : []);
  const [values, setValues] = useState(() => stored.map(value => value.label).join("\n"));
  return (
    <li className={editorStyles.choice} aria-label={choice.label}>
      <div className={editorStyles.choiceFields}>
        <div className={editorStyles.field}>
          <label htmlFor={ids.label}>Label ({choice.kind})</label>
          <input id={ids.label} value={choice.label} onChange={event => onChange({ ...choice, label: event.target.value })} />
        </div>
        {"count" in choice && (
          <div className={editorStyles.field}>
            <label htmlFor={ids.count}>Number of picks</label>
            <input id={ids.count} type="number" min={1} step={1} value={choice.count || ""} onChange={event => onChange({ ...choice, count: Number(event.target.value) })} />
          </div>
        )}
        <Button size="sm" variant="danger-ghost" onClick={onRemove}>Remove {choice.label}</Button>
      </div>
      {choice.kind === "manual" && (
        <div className={editorStyles.field}>
          <label htmlFor={ids.text}>What to choose</label>
          <textarea id={ids.text} rows={2} value={choice.text} onChange={event => onChange({ ...choice, text: event.target.value })} />
        </div>
      )}
      {finite && (
        <div className={editorStyles.field}>
          <label htmlFor={ids.text}>Values (one per line)</label>
          <textarea id={ids.text} rows={3} value={values} onChange={event => {
            setValues(event.target.value);
            onChange({ ...choice, values: choiceValues(event.target.value.split("\n"), choice.kind, stored) });
          }} />
        </div>
      )}
    </li>
  );
}

/** Edits the stored choices, and adds manual or finite-value ones. */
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
      onChange([...choices, { kind, key, label: label.trim(), count: Number(count) || 1, values: choiceValues(text.split(","), kind) }]);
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
            <ChoiceEntry
              key={choice.key}
              choice={choice}
              onChange={next => onChange(choices.map(entry => (entry.key === choice.key ? next : entry)))}
              onRemove={() => onChange(choices.filter(entry => entry.key !== choice.key))}
            />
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
export function OptionAuthoringForm(props: OptionAuthoringFormProps) {
  const [start] = useState(() => initialDraft(props.mode));
  if ("error" in start) {
    return (
      <div role="alert" className={styles.form}>
        <p>{start.error}</p>
        <Button onClick={props.onCancel}>Back</Button>
      </div>
    );
  }
  return <AuthoringForm {...props} start={start} />;
}

function AuthoringForm({ mode, onDone, onCancel, start }: OptionAuthoringFormProps & { start: Draft }) {
  const catalog = usePcCatalogAdapter() as PcCatalogAdapter;
  const [draft, setDraft] = useState(start);
  const [placement, setPlacement] = useState<"global" | "campaign">(catalog.campaignId === null ? "global" : "campaign");
  const [issues, setIssues] = useState<WriteIssue[]>([]);
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);
  const ids = { edition: useId(), families: useId(), placement: useId() };
  const [startPlacement] = useState(placement);
  const discard = useDiscard(!sameJson(draft, start) || placement !== startPlacement, onCancel);
  const creating = mode.kind !== "edit";
  const set = (patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch }));
  const setKind = (kind: PcCatalogKind) => setDraft(current => ({
    ...current,
    kind,
    // A parent or progression of the wrong kind for the new kind would be refused; drop it. A stored
    // parent this view cannot show stays while the new kind takes a parent (step 04 checks its kind).
    ...(!PARENT_KINDS[kind] || (current.parent && !PARENT_KINDS[kind]?.includes(current.parent.kind))
      ? { parent: undefined, parentId: undefined } : {}),
    references: PROGRESSION_KINDS[kind] === PROGRESSION_KINDS[current.kind] ? current.references
      : current.references.filter(reference => reference.relation !== "progression"),
  }));
  const parentKinds = PARENT_KINDS[draft.kind];
  const progressionKind = PROGRESSION_KINDS[draft.kind];
  const droppedVariants = mode.kind === "copy" && (mode.detail.authoring ?? publicInput(mode.detail)).references?.some(reference => reference.relation === "variant");
  // Links must exist where the option will: a global option can link only to global options.
  const targetGlobal = mode.kind === "edit"
    ? (mode.detail.placement ? mode.detail.placement.campaignId === null : catalog.campaignId === null)
    : placement === "global";
  // A copy starts with the original's parent, whose placement the copied detail does not carry. Look
  // it up so a global copy cannot keep a campaign-only parent: until it is known to be in every
  // campaign it counts as campaign-only, and the GM clears it and picks a global one.
  const inheritedParent = catalog.useDetail(mode.kind === "copy" && start.parentId !== undefined ? start.parentId : null);
  const inheritedCampaignOnly = mode.kind === "copy" && draft.parentId !== undefined && draft.parentId === start.parentId
    && !(inheritedParent.status === "ready" && inheritedParent.data && isGlobalRow(inheritedParent.data));
  const unplaceable = targetGlobal
    ? [draft.parentId, ...draft.references.map(reference => reference.optionId)].filter((id): id is number =>
      id !== undefined && (draft.campaignOnly.includes(id) || (id === draft.parentId && inheritedCampaignOnly)))
    : [];

  const submit = async () => {
    if (unplaceable.length > 0) {
      setIssues([{ path: "references", message: `${unplaceable.map(id => (id === draft.parentId ? draft.parent?.name : draft.names[id]) ?? `Option ${id}`).join(", ")} exists only in this campaign. Remove it or place the option in this campaign.` }]);
      return;
    }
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

  const customizing = mode.kind === "copy" && mode.customize;
  const title = mode.kind === "create" ? "New option" : mode.kind === "copy" && !customizing ? `Copy ${mode.detail.name}` : `Edit ${mode.detail.name}`;
  const destination = mode.kind === "create" ? "Creates a homebrew option in the Compendium."
    : mode.kind === "edit" ? "Saves to the Compendium. Characters that already have it keep the text they acquired."
      : `Saving creates a homebrew copy of ${mode.detail.name} (${mode.detail.source}).`;
  return (
    <FeatureEditor
      title={title}
      showHeading
      destination={destination}
      identity={draft}
      onIdentityChange={set}
      classification={{ label: "Kind", value: draft.kind, options: PC_CATALOG_KINDS.map(kind => ({ value: kind, label: CATALOG_KIND_LABELS[kind] })), onChange: setKind }}
      fields={
        <>
          <div className={editorStyles.field}>
            <label htmlFor={ids.edition}>Edition</label>
            <select id={ids.edition} value={draft.base.edition ?? ""}
              onChange={event => set({ base: { ...draft.base, edition: (event.target.value || undefined) as PcCatalogEdition | undefined } })}>
              <option value="">Any</option>
              <option value="2024">2024</option>
              <option value="2014">2014</option>
            </select>
          </div>
          <div className={editorStyles.field}>
            <label htmlFor={ids.families}>Option families</label>
            <input id={ids.families} value={draft.families} onChange={event => set({ families: event.target.value })} />
          </div>
        </>
      }
      before={
        <>
          {parentKinds && (
            <fieldset className={styles.fieldset}>
              <legend>Parent</legend>
              {draft.parentId !== undefined && !draft.parent ? (
                <div className={styles.inlineRow}>
                  <span>Parent: option {draft.parentId} <span className={styles.muted}>(stored link, not shown in this view)</span></span>
                  <Button size="sm" onClick={() => set({ parentId: undefined })}>Clear parent</Button>
                </div>
              ) : (
                <OptionPicker
                  label="Parent"
                  kinds={parentKinds}
                  value={draft.parent}
                  globalOnly={targetGlobal}
                  onChange={parent => setDraft(current => ({
                    ...current,
                    parent,
                    parentId: parent?.id,
                    campaignOnly: parent && !isGlobalRow(parent) ? [...current.campaignOnly, parent.id] : current.campaignOnly,
                  }))}
                />
              )}
            </fieldset>
          )}
          {progressionKind && <ProgressionFields draft={draft} featureKind={progressionKind} globalOnly={targetGlobal} onChange={set} />}
          {droppedVariants && (
            <p className={styles.muted}>Variants of {mode.detail.name} stay with the original; the copy starts without variants.</p>
          )}
        </>
      }
      sections={draft.sections}
      onSectionsChange={sections => set({ sections })}
      feedback={
        <>
          {issues.length > 0 && (
            <ul className={styles.error} role="alert">
              {issues.map((issue, index) => <li key={index}>{issue.path ? `${issue.path}: ` : ""}{issue.message}</li>)}
            </ul>
          )}
          {failure && <p className={styles.error} role="alert">{failure}</p>}
        </>
      }
      saveLabel={mode.kind === "edit" ? "Save option" : customizing ? "Save as custom copy" : "Create option"}
      saving={pending}
      onSubmit={() => void submit()}
      discard={discard}
    >
      <TextSections legend="Prerequisites (guidance)" itemLabel="Prerequisite" entries={draft.prerequisites} onChange={prerequisites => set({ prerequisites })} />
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
    </FeatureEditor>
  );
}
