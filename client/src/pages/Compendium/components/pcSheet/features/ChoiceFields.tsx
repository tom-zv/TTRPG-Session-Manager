import { useId, useState } from "react";
import type { PcCatalogChoice, PcCatalogOptionSummary, PcCatalogSpellFilter } from "shared/DTO/pcCatalog/types.js";
import type { PcFeatureChoice, PcFeatureChoiceSelection } from "shared/DTO/pcSheets/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { Button } from "src/components/Button/Button.js";
import { RichText } from "../../RichText/RichText.js";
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

const lower = (value: string) => value.split("|")[0].trim().toLowerCase();

/**
 * Whether a visible spell fits a catalog spell choice, with the predicates step 05 applies on save
 * (levels, class list, source book, damage type; case-insensitive).
 */
export function spellFitsFilter(filter: PcCatalogSpellFilter, spell: SpellSummary): boolean {
  const has = (values: string[], wanted: string[] | undefined) =>
    !wanted?.length || wanted.some(entry => values.some(value => lower(value) === lower(entry)));
  return (!filter.levels?.length || filter.levels.includes(spell.level))
    && has(spell.classes, filter.classes)
    && has([spell.source], filter.sources)
    && has(spell.damageTypes, filter.damageTypes);
}

const sameWeights = (a: number[], b: number[] | undefined) => !!b && a.length === b.length && a.every((weight, index) => weight === b[index]);

/** Drafts for an existing feature's answers, so Edit choices starts from them. */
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
  const answered = new Map<string, PcFeatureChoice | null>();
  const errors: Record<string, string> = {};
  for (const definition of definitions) {
    const draft = drafts[definition.key];
    if (!draft?.dirty) continue;
    const answer = (choice: PcFeatureChoice | null) => answered.set(definition.key, choice);
    switch (definition.kind) {
      case "manual": {
        const text = draft.text?.trim() ?? "";
        answer(text ? { key: definition.key, selections: [{ key: "manual", label: text }] } : null);
        break;
      }
      case "weightedAbility": {
        const weights = draft.distribution === undefined ? undefined : definition.distributions[draft.distribution];
        if (!weights) {
          answer(null);
          break;
        }
        const chosen = weights.flatMap((weight, index) => {
          const value = definition.values.find(entry => entry.value === draft.weighted?.[index]);
          return value ? [{ key: value.value, label: value.label, weight }] : [];
        });
        if (chosen.length !== weights.length) {
          errors[definition.key] = `Choose an ability for each increase (${weights.map(weight => `+${weight}`).join(", ")}).`;
        } else if (new Set(chosen.map(pick => pick.key)).size !== chosen.length) {
          errors[definition.key] = "Each increase must go to a different ability.";
        } else {
          answer({ key: definition.key, distribution: [...weights], selections: chosen });
        }
        break;
      }
      default: {
        if (draft.picks.length > definition.count) errors[definition.key] = `Choose at most ${definition.count}.`;
        else answer(draft.picks.length > 0 ? { key: definition.key, selections: draft.picks } : null);
      }
    }
  }
  // Stored answers keep their order. Untouched ones (and any whose definition this viewer does not
  // get: removed by a reimport, or left out because too few linked targets are visible) go back
  // exactly as stored; a cleared answer is dropped. New answers follow in definition order.
  const choices = original.flatMap(answer => {
    if (!answered.has(answer.key)) return [answer];
    const next = answered.get(answer.key);
    return next ? [next] : [];
  });
  for (const definition of definitions) {
    const next = answered.get(definition.key);
    if (next && !original.some(answer => answer.key === definition.key)) choices.push(next);
  }
  return { choices, errors };
}

const toggle = (picks: Pick[], pick: Pick, on: boolean) => (on ? [...picks, pick] : picks.filter(entry => entry.key !== pick.key));

const sameTarget = (a: Pick, b: Pick) =>
  (a.catalogId !== undefined && a.catalogId === b.catalogId) || (a.spellId !== undefined && a.spellId === b.spellId);

/**
 * The rows a linked picker lists. A pick the character already holds stands in for the candidate
 * with the same target, so it reads as checked and is sent back exactly as stored (keeping its
 * server key and acquired snapshot). Held picks the current candidates do not include, such as a
 * redacted link or one outside this search, stay listed first.
 */
export function linkedOptions(candidates: Pick[], picks: Pick[]): Pick[] {
  return [
    ...picks.filter(pick => !candidates.some(candidate => sameTarget(candidate, pick))),
    ...candidates.map(candidate => picks.find(pick => sameTarget(pick, candidate)) ?? candidate),
  ];
}

function CheckList({ name, count, picks, options, onChange }: {
  name: string; count: number; picks: Pick[]; options: Pick[]; onChange: (picks: Pick[]) => void;
}) {
  const groupName = useId();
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
                name={groupName}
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

const PICKER_PAGE = 25;

type FamilyChoice = Extract<PcCatalogChoice, { kind: "feat" | "optionalFeature" }>;

/**
 * Step 05's save predicate for a feat or optional-feature pick, with its exact string comparisons.
 * The search narrows by the same fields in SQL, whose collation may ignore case, so each returned
 * row is checked again: a row the save would refuse is never offered.
 */
export function fitsFamilyChoice(definition: FamilyChoice, row: Omit<PcCatalogOptionSummary, "id" | "name" | "origin">): boolean {
  const { families, sources } = definition.filter;
  return row.kind === definition.kind
    && (families.length === 0 || (row.families ?? []).some(family => families.includes(family)))
    && (!sources?.length || sources.includes(row.source));
}

/**
 * Feats or optional features from the visible catalog, matching the server's predicates (kind, one
 * of the allowed families, one of the allowed sources). Each allowed family and source can be
 * searched, and every page is reachable.
 */
function FamilyPicker({ definition, draft, onChange }: {
  definition: FamilyChoice; draft: ChoiceDraft; onChange: (picks: Pick[]) => void;
}) {
  const catalog = usePcCatalogAdapter();
  const { families } = definition.filter;
  const sources = definition.filter.sources ?? [];
  const [q, setQ] = useState("");
  const [family, setFamily] = useState(families[0] ?? "");
  const [source, setSource] = useState(sources[0] ?? "");
  const [offset, setOffset] = useState(0);
  const ids = { search: useId(), family: useId(), source: useId() };
  const page = catalog?.useSearch(
    { q: q.trim() || undefined, kind: definition.kind, family: family || undefined, source: source || undefined, limit: PICKER_PAGE, offset },
    { enabled: !!catalog },
  );
  if (!catalog || !page) return <p className={styles.muted}>Option lookup is not available here. Record the pick as a custom feature.</p>;
  const reset = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setOffset(0);
  };
  const total = page.data?.total ?? 0;
  // The query keeps paging on the server; the save predicate decides what is offered.
  const candidates = (page.data?.rows ?? []).filter(row => fitsFamilyChoice(definition, row))
    .map(row => ({ key: `new-${row.id}`, label: row.name, catalogId: row.id }));
  return (
    <>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.search} className={styles.muted}>Search {definition.label}</label>
          <input id={ids.search} type="search" value={q} onChange={event => reset(setQ)(event.target.value)} />
        </div>
        {families.length > 1 && (
          <div className={styles.field}>
            <label htmlFor={ids.family} className={styles.muted}>Option family</label>
            <select id={ids.family} value={family} onChange={event => reset(setFamily)(event.target.value)}>
              {families.map(entry => <option key={entry} value={entry}>{entry}</option>)}
            </select>
          </div>
        )}
        {sources.length > 1 && (
          <div className={styles.field}>
            <label htmlFor={ids.source} className={styles.muted}>Source</label>
            <select id={ids.source} value={source} onChange={event => reset(setSource)(event.target.value)}>
              {sources.map(entry => <option key={entry} value={entry}>{entry}</option>)}
            </select>
          </div>
        )}
      </div>
      {page.status === "error" && <p className={styles.error}>Could not load options. <button type="button" className={styles.linkButton} onClick={page.retry}>Retry</button></p>}
      <CheckList name={definition.label} count={definition.count} picks={draft.picks} options={linkedOptions(candidates, draft.picks)} onChange={onChange} />
      {total > PICKER_PAGE && (
        <nav className={styles.pager} aria-label={`${definition.label} pages`}>
          <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PICKER_PAGE))}>Previous page</Button>
          <span className={styles.muted}>{offset + 1}–{Math.min(offset + PICKER_PAGE, total)} of {total}</span>
          <Button size="sm" disabled={offset + PICKER_PAGE >= total} onClick={() => setOffset(offset + PICKER_PAGE)}>Next page</Button>
        </nav>
      )}
    </>
  );
}

/** Spells matching the choice's filter (levels, classes, sources and damage types), from the visible spell index. */
function SpellPicker({ definition, draft, onChange }: {
  definition: Extract<PcCatalogChoice, { kind: "spell" }>; draft: ChoiceDraft; onChange: (picks: Pick[]) => void;
}) {
  const catalog = usePcCatalogAdapter();
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PICKER_PAGE);
  const searchId = useId();
  const { filter } = definition;
  const result = catalog?.useSpellSearch(
    { q: q.trim(), levels: filter.levels, classes: filter.classes, sources: filter.sources, damageTypes: filter.damageTypes, limit },
    { enabled: !!catalog },
  );
  if (!catalog || !result) return <p className={styles.muted}>Spell lookup is not available here.</p>;
  const found = result.data ?? [];
  const candidates = found.filter(spell => spellFitsFilter(filter, spell))
    .map(spell => ({ key: `new-spell-${spell.id}`, label: spell.name, spellId: spell.id }));
  return (
    <>
      <label htmlFor={searchId} className={styles.muted}>Search spells</label>
      <input id={searchId} type="search" value={q} onChange={event => { setQ(event.target.value); setLimit(PICKER_PAGE); }} />
      {result.status === "error" && <p className={styles.error}>Could not load spells. <button type="button" className={styles.linkButton} onClick={result.retry}>Retry</button></p>}
      <CheckList name={definition.label} count={definition.count} picks={draft.picks} options={linkedOptions(candidates, draft.picks)} onChange={onChange} />
      {found.length >= limit && <Button size="sm" onClick={() => setLimit(limit + PICKER_PAGE)}>Show more spells</Button>}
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
                options={linkedOptions(definition.options.map(option => ({ key: `new-${option.id}`, label: option.name, catalogId: option.id })), draft.picks)}
                onChange={setPicks}
              />
            )}
            {(definition.kind === "feat" || definition.kind === "optionalFeature") && (
              <FamilyPicker definition={definition} draft={draft} onChange={setPicks} />
            )}
            {definition.kind === "spell" && <SpellPicker definition={definition} draft={draft} onChange={setPicks} />}
            {definition.kind === "manual" && (
              <>
                <label htmlFor={`${baseId}-${definition.key}`} className={styles.muted}><RichText inline text={definition.text} /></label>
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
