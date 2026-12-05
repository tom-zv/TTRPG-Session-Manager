import { useId, useState } from "react";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcFeatureChoice, PcFeatureChoiceSelection } from "shared/DTO/pcSheets/types.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import styles from "./FeaturesTab.module.css";

type Pick = PcFeatureChoiceSelection;

/** One choice's answer while the form is open. Weighted picks sit at their weight's position. */
export type ChoiceDraft = {
  picks: Pick[];
  /** weightedAbility: index into the definition's `distributions`. */
  distribution?: number;
  /** weightedAbility: the chosen ability value per weight, by position ("" = not chosen). */
  weighted?: string[];
  /** manual: the free text. */
  text?: string;
  /** Changed since the form opened (an untouched answer is sent back exactly as received). */
  dirty?: boolean;
};

export type ChoiceDrafts = Record<string, ChoiceDraft>;

const sameWeights = (a: number[], b: number[] | undefined) => !!b && a.length === b.length && a.every((weight, index) => weight === b[index]);

/** Drafts for an existing grant's answers, so Edit choices starts from them. */
export function draftsFromChoices(definitions: PcCatalogChoice[], answers: PcFeatureChoice[]): ChoiceDrafts {
  const drafts: ChoiceDrafts = {};
  for (const answer of answers) {
    const definition = definitions.find(entry => entry.key === answer.key);
    if (definition?.kind === "manual") {
      drafts[answer.key] = { picks: [], text: answer.selections.map(selection => selection.label).join("\n") };
    } else if (definition?.kind === "weightedAbility") {
      const distribution = definition.distributions.findIndex(entry => sameWeights(entry, answer.distribution));
      drafts[answer.key] = {
        picks: [],
        distribution: distribution >= 0 ? distribution : undefined,
        weighted: answer.selections.map(selection => selection.key),
      };
    } else {
      drafts[answer.key] = { picks: answer.selections };
    }
  }
  return drafts;
}

export type ChoiceResult = { choices: PcFeatureChoice[]; errors: Record<string, string> };

/**
 * The answers to send, plus per-choice errors found before submit (counts, distinct weighted
 * picks). Unanswered choices are left out. Untouched answers from `original` are kept verbatim,
 * including selections whose link the viewer cannot see (step 05 keeps the stored pick).
 */
export function choicesFromDrafts(definitions: PcCatalogChoice[], drafts: ChoiceDrafts, original: PcFeatureChoice[] = []): ChoiceResult {
  const choices: PcFeatureChoice[] = [];
  const errors: Record<string, string> = {};
  for (const definition of definitions) {
    const draft = drafts[definition.key];
    const kept = original.find(entry => entry.key === definition.key);
    if (!draft?.dirty) {
      if (kept) choices.push(kept);
      continue;
    }
    switch (definition.kind) {
      case "manual": {
        const text = draft.text?.trim() ?? "";
        if (text) choices.push({ key: definition.key, selections: [{ key: "manual", label: text }] });
        break;
      }
      case "weightedAbility": {
        const weights = draft.distribution === undefined ? undefined : definition.distributions[draft.distribution];
        if (!weights) break;
        const chosen = weights.flatMap((weight, index) => {
          const value = definition.values.find(entry => entry.value === draft.weighted?.[index]);
          return value ? [{ key: value.value, label: value.label, weight }] : [];
        });
        if (chosen.length !== weights.length) {
          errors[definition.key] = `Choose an ability for each increase (${weights.map(weight => `+${weight}`).join(", ")}).`;
        } else if (new Set(chosen.map(pick => pick.key)).size !== chosen.length) {
          errors[definition.key] = "Each increase must go to a different ability.";
        } else {
          choices.push({ key: definition.key, distribution: [...weights], selections: chosen });
        }
        break;
      }
      default: {
        if (draft.picks.length > definition.count) {
          errors[definition.key] = `Choose at most ${definition.count}.`;
        } else if (draft.picks.length > 0) {
          choices.push({ key: definition.key, selections: draft.picks });
        }
      }
    }
  }
  return { choices, errors };
}

const toggle = (picks: Pick[], pick: Pick, on: boolean) => (on ? [...picks, pick] : picks.filter(entry => entry.key !== pick.key));

function CheckList({ name, count, picks, options, onChange }: {
  name: string; count: number; picks: Pick[]; options: Pick[]; onChange: (picks: Pick[]) => void;
}) {
  const full = picks.length >= count;
  return (
    <ul className={styles.checkList} aria-label={name}>
      {options.map(option => {
        const checked = picks.some(pick => pick.key === option.key);
        return (
          <li key={option.key}>
            <label className={styles.checkRow}>
              <input
                type={count === 1 ? "radio" : "checkbox"}
                name={name}
                checked={checked}
                disabled={!checked && full && count !== 1}
                onChange={event => onChange(count === 1 ? [option] : toggle(picks, option, event.target.checked))}
              />
              {option.label}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/** Feats or optional features filtered by family, from the visible catalog. */
function FamilyPicker({ definition, draft, onChange }: {
  definition: Extract<PcCatalogChoice, { kind: "feat" | "optionalFeature" }>; draft: ChoiceDraft; onChange: (picks: Pick[]) => void;
}) {
  const catalog = usePcCatalogAdapter();
  const [q, setQ] = useState("");
  const searchId = useId();
  const page = catalog?.useSearch(
    { q: q.trim() || undefined, kind: definition.kind, family: definition.filter.families[0], limit: 25 },
    { enabled: !!catalog },
  );
  if (!catalog || !page) return <p className={styles.muted}>Option lookup is not available here. Record the pick as a custom feature.</p>;
  const sources = definition.filter.sources;
  const rows = (page.data?.rows ?? []).filter(row => !sources?.length || sources.includes(row.source));
  const options = rows.map(row => ({ key: `new-${row.id}`, label: row.name, catalogId: row.id }));
  // Keep chosen picks listed even when the search no longer returns them.
  const listed = [...draft.picks.filter(pick => !options.some(option => option.catalogId === pick.catalogId)), ...options];
  return (
    <>
      <label htmlFor={searchId} className={styles.muted}>Search {definition.label}</label>
      <input id={searchId} type="search" value={q} onChange={event => setQ(event.target.value)} />
      {page.status === "error" && <p className={styles.error}>Could not load options. <button type="button" className={styles.linkButton} onClick={page.retry}>Retry</button></p>}
      <CheckList name={definition.label} count={definition.count} picks={draft.picks} options={listed} onChange={onChange} />
    </>
  );
}

/** Spells matching the choice's filter, from the visible spell index. */
function SpellPicker({ definition, draft, onChange }: {
  definition: Extract<PcCatalogChoice, { kind: "spell" }>; draft: ChoiceDraft; onChange: (picks: Pick[]) => void;
}) {
  const catalog = usePcCatalogAdapter();
  const [q, setQ] = useState("");
  const searchId = useId();
  const { filter } = definition;
  const result = catalog?.useSpellSearch(
    { q: q.trim(), levels: filter.levels, classes: filter.classes, sources: filter.sources, limit: 25 },
    { enabled: !!catalog },
  );
  if (!catalog || !result) return <p className={styles.muted}>Spell lookup is not available here.</p>;
  const options = (result.data ?? []).map(spell => ({ key: `new-spell-${spell.id}`, label: spell.name, spellId: spell.id }));
  const listed = [...draft.picks.filter(pick => !options.some(option => option.spellId === pick.spellId)), ...options];
  return (
    <>
      <label htmlFor={searchId} className={styles.muted}>Search spells</label>
      <input id={searchId} type="search" value={q} onChange={event => setQ(event.target.value)} />
      {result.status === "error" && <p className={styles.error}>Could not load spells. <button type="button" className={styles.linkButton} onClick={result.retry}>Retry</button></p>}
      <CheckList name={definition.label} count={definition.count} picks={draft.picks} options={listed} onChange={onChange} />
    </>
  );
}

function WeightedFields({ definition, draft, onChange }: {
  definition: Extract<PcCatalogChoice, { kind: "weightedAbility" }>; draft: ChoiceDraft; onChange: (draft: ChoiceDraft) => void;
}) {
  const groupName = useId();
  const baseId = useId();
  const weights = draft.distribution === undefined ? undefined : definition.distributions[draft.distribution];
  return (
    <>
      <fieldset className={styles.inlineFieldset}>
        <legend className={styles.muted}>Distribution</legend>
        {definition.distributions.map((distribution, index) => (
          <label key={index} className={styles.checkRow}>
            <input
              type="radio"
              name={groupName}
              checked={draft.distribution === index}
              onChange={() => onChange({ ...draft, distribution: index, weighted: [], dirty: true })}
            />
            {distribution.map(weight => `+${weight}`).join(" / ")}
          </label>
        ))}
      </fieldset>
      {weights?.map((weight, index) => (
        <div key={index} className={styles.field}>
          <label htmlFor={`${baseId}-${index}`}>Increase {index + 1} (+{weight})</label>
          <select
            id={`${baseId}-${index}`}
            value={draft.weighted?.[index] ?? ""}
            onChange={event => {
              const weighted = weights.map((_, position) => draft.weighted?.[position] ?? "");
              weighted[index] = event.target.value;
              onChange({ ...draft, weighted, dirty: true });
            }}
          >
            <option value="">Choose…</option>
            {definition.values.map(value => <option key={value.value} value={value.value}>{value.label}</option>)}
          </select>
        </div>
      ))}
    </>
  );
}

type ChoiceFieldsProps = {
  definitions: PcCatalogChoice[];
  value: ChoiceDrafts;
  onChange: (value: ChoiceDrafts) => void;
  errors?: Record<string, string>;
};

/**
 * Inputs for a catalog option's choices (surfaces U9): finite values, weighted ability
 * distributions, linked options, feat/optional-feature groups, spells and manual text. It only
 * presents them; the save's validators and the server decide what is accepted.
 */
export function ChoiceFields({ definitions, value, onChange, errors = {} }: ChoiceFieldsProps) {
  const baseId = useId();
  if (definitions.length === 0) return null;
  const draftFor = (key: string): ChoiceDraft => value[key] ?? { picks: [] };
  const set = (key: string, draft: ChoiceDraft) => onChange({ ...value, [key]: { ...draft, dirty: true } });

  return (
    <div className={styles.choices}>
      {definitions.map(definition => {
        const draft = draftFor(definition.key);
        const setPicks = (picks: Pick[]) => set(definition.key, { ...draft, picks });
        const error = errors[definition.key];
        const count = "count" in definition ? definition.count : undefined;
        return (
          <fieldset key={definition.key} className={styles.fieldset} aria-invalid={error ? true : undefined}>
            <legend>
              {definition.label}
              {count !== undefined && <span className={styles.muted}> · choose {count}</span>}
              {definition.level !== undefined && <span className={styles.muted}> · level {definition.level}</span>}
            </legend>
            {(definition.kind === "ability" || definition.kind === "skill" || definition.kind === "proficiency") && (
              <CheckList
                name={definition.label}
                count={definition.count}
                picks={draft.picks}
                options={definition.values.map(entry => ({ key: entry.value, label: entry.label }))}
                onChange={setPicks}
              />
            )}
            {definition.kind === "weightedAbility" && (
              <WeightedFields definition={definition} draft={draft} onChange={next => set(definition.key, next)} />
            )}
            {(definition.kind === "lineage" || definition.kind === "variant" || definition.kind === "catalog") && (
              <CheckList
                name={definition.label}
                count={definition.count}
                picks={draft.picks}
                options={[
                  ...draft.picks.filter(pick => !definition.options.some(option => option.id === pick.catalogId)),
                  ...definition.options.map(option => ({ key: `new-${option.id}`, label: option.name, catalogId: option.id })),
                ]}
                onChange={setPicks}
              />
            )}
            {(definition.kind === "feat" || definition.kind === "optionalFeature") && (
              <FamilyPicker definition={definition} draft={draft} onChange={setPicks} />
            )}
            {definition.kind === "spell" && <SpellPicker definition={definition} draft={draft} onChange={setPicks} />}
            {definition.kind === "manual" && (
              <>
                <label htmlFor={`${baseId}-${definition.key}`} className={styles.muted}>{definition.text}</label>
                <textarea
                  id={`${baseId}-${definition.key}`}
                  rows={2}
                  value={draft.text ?? ""}
                  onChange={event => set(definition.key, { ...draft, text: event.target.value })}
                />
              </>
            )}
            {error && <p className={styles.error} role="alert">{error}</p>}
          </fieldset>
        );
      })}
    </div>
  );
}
