import { PendingOptionTag } from "../features/choosers/OptionChooser.js";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import { isPcOriginKind, pcAcquireOwner } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { isPcBranchChoice, PC_BRANCH_CHOICE, pcListedElsewhere } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { PC_AWARD_MARK } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { eligibilityDraft } from "../catalogAdapter.js";
import type { PcAbility, PcBuild, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcTypedAnswer, pcTypedLines, pcTypedMessage } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { acquireItemId, type AcquireAnswers, type AcquireNode, type AcquirePreview } from "../features/acquireDraft.js";
import type { ChoiceDraft, Pick } from "../features/choosers/draft.js";
import { ChoiceChooser } from "../features/choosers/ChoiceChooser.js";
import { proficiencyKindOf } from "../features/choosers/valueLabels.js";
import { UNSHOWN_SPELLS } from "./hiddenLosses.js";
import { HeldPicks } from "./heldPicks.js";
import type { StopDecision } from "./BuildShell.js";
import type { OpenDecision } from "./buildStatus.js";
import styles from "../features/FeaturesTab.module.css";

/** The held features an answer given here takes off the character, said before it is saved. `checks`: those only the save can tell about. */
export function RemovesNote({ names, checks }: { names?: readonly string[]; checks?: readonly string[] }) {
  if (!names?.length && !checks?.length) return null;
  const parts = [names?.length ? `Saving removes: ${names.join(", ")}.` : "", checks?.length ? `Checked on save: ${checks.join(", ")}.` : ""];
  return <p className={styles.muted} role="status">{parts.filter(Boolean).join(" ")}</p>;
}

/** The spells a feat's list loses and gets with the feat it follows, said before it is saved (`AcquirePreview.tables`). */
export function SlotTablesNote({ tables }: { tables: AcquirePreview["tables"] }) {
  return tables.map(table => "hidden" in table
    ? <p key="hidden" className={styles.muted} role="status">Checked on save: {UNSHOWN_SPELLS}.</p>
    : (
      <p key={table.name} className={styles.muted} role="status">
        {[table.goes.length ? `Saving removes from ${table.name}: ${table.goes.join(", ")}.` : "",
          table.comes.length ? `Saving adds to ${table.name}, always prepared: ${table.comes.join(", ")}.` : ""].filter(Boolean).join(" ")}
      </p>
    ));
}

type ChoiceDecisionsOptions = {
  preview: AcquirePreview;
  answers: AcquireAnswers;
  onAnswers: (next: AcquireAnswers) => void;
  /**
   * Which choices become decisions (all of a node's current choices by default; `earlier` marks one
   * left over from an earlier level).
   */
  keep?: (choice: PcCatalogChoice, node: AcquireNode, earlier: boolean) => boolean;
  /** The character's scores before the increases, for the ability tiles. */
  scores?: Partial<Record<PcAbility, number>>;
  /** Ability choices offer all six abilities. */
  anyAbility?: (choice: PcCatalogChoice, node: AcquireNode) => boolean;
  /** Spells the character holds, by ID, not offered again. */
  heldSpells?: readonly number[];
  /** The saved picks of a held option's answered choice: they stay offered while the answer changes. */
  saved?: (choice: PcCatalogChoice, node: AcquireNode) => readonly Pick[] | undefined;
  disabled?: boolean;
  /** `false`: a caller that puts more rows beside these numbers the repeats itself, over all of them. */
  numbered?: boolean;
};

const ABILITY_NAMES: Record<string, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

const words = (text: string) => text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (noun: string) => (noun.endsWith("y") ? `${noun.slice(0, -1)}ies` : noun.endsWith("s") ? noun : `${noun}s`);

/** The importer's pool keys (pc-catalog-converter), in words. */
const POOL_NOUNS: Record<string, { one: string; many: string }> = {
  anyMusicalInstrument: { one: "Musical instrument", many: "Musical instruments" },
  anyArtisansTool: { one: "Artisan's tool", many: "Artisan's tools" },
  anyGamingSet: { one: "Gaming set", many: "Gaming sets" },
  anyStandard: { one: "Standard language", many: "Standard languages" },
};

/** The nouns of the import's other stock choices, by kind and label. */
const STOCK_NOUNS: Partial<Record<PcCatalogChoice["kind"], { label: string; one: string; many: string }>> = {
  lineage: { label: "Choose a lineage", one: "Lineage", many: "Lineages" },
  variant: { label: "Choose a variant", one: "Variant", many: "Variants" },
  feat: { label: "Choose feats", one: "Feat", many: "Feats" },
  catalog: { label: "Choose features", one: "Feature", many: "Features" },
};

/**
 * A proficiency choice the importer could not structure keeps the upstream word as its label ("All" for the
 * Monk's light martial weapons, pc-catalog-converter `${phase}-${kind}-${n}-${value}`): the kind it is of.
 */
function typedProficiencyKind(choice: PcCatalogChoice): string | undefined {
  if (choice.kind !== "manual" || /^Choose\b/.test(choice.label)) return undefined;
  const kind = /(?:^|-)(weapon|armor|tool|language|skill|save)-\d+-[^-]+$/.exec(choice.key)?.[1];
  return kind === "save" ? "saving throw" : kind;
}

/** What the choice picks, in words ("Cantrips", "Level 1 spell", "Musical instruments"), before the count. */
function pickedNoun(choice: PcCatalogChoice): { one: string; many: string } {
  const typed = typedProficiencyKind(choice);
  if (typed) return { one: `${capital(typed)} proficiencies`, many: `${capital(typed)} proficiencies` };
  const stock = STOCK_NOUNS[choice.kind];
  if (stock) return stock;
  if (choice.kind === "spell") {
    const levels = choice.filter.levels ?? [];
    if (levels.length === 1) return levels[0] === 0 ? { one: "Cantrip", many: "Cantrips" } : { one: `Level ${levels[0]} spell`, many: `Level ${levels[0]} spells` };
    return { one: "Spell", many: "Spells" };
  }
  if (choice.kind === "proficiency" || choice.kind === "skill") {
    // A pool named by the rules is the choice key's last part, as the importer writes it. Known pools read in words;
    // an unknown one falls back to its key without the upstream "any".
    const named = /-([a-z]+[A-Z][A-Za-z]*)$/.exec(choice.key)?.[1];
    const pool = named ? POOL_NOUNS[named] : undefined;
    if (pool) return pool;
    const generic = named?.replace(/^any(?=[A-Z])/, "");
    const kind = proficiencyKindOf(choice.label);
    const one = capital(generic ? words(generic) : kind ? `${kind} proficiency` : "proficiency");
    return { one, many: plural(one) };
  }
  return { one: choice.label, many: choice.label };
}

/**
 * The import's stock labels ("Choose spells", "Choose tool proficiencies", "Choose a lineage", "Choose feats", a typed
 * proficiency's bare "All") say nothing of what or from where.
 */
const isStockLabel = (choice: PcCatalogChoice) => typedProficiencyKind(choice) !== undefined || STOCK_NOUNS[choice.kind]?.label === choice.label
  || ((choice.kind === "spell" || choice.kind === "proficiency" || choice.kind === "skill") && (choice.label === "Choose spells" || /^Choose \w+ proficiencies$/.test(choice.label)));

/** A row's label: where the choice comes from and what it picks. One rule for every stop's rows; an authored label stays. */
export function choiceRowLabel(choice: PcCatalogChoice, source: string): string {
  if (!isStockLabel(choice)) return choice.label;
  const noun = pickedNoun(choice);
  const count = "count" in choice ? choice.count : 1;
  return `${source} · ${count > 1 ? `${noun.many} (${count})` : noun.one}`;
}

/**
 * What the build holds besides a choice's own picks (N9): its proficient skills, its other proficiencies and the
 * spells it knows, so a chooser marks them and no pick is wasted on one. Read from the stop's preview, so the
 * answers of the stop's other rows count too.
 */
export function heldByBuild(build: PcBuild, picks: readonly Pick[]) {
  const own = new Set(picks.flatMap(pick => [pick.key, pick.label].map(name => name.trim().toLowerCase())));
  const ownSpells = new Set(picks.flatMap(pick => pick.spellId === undefined ? [] : [pick.spellId]));
  return {
    held: {
      skills: new Set(Object.entries(build.skills).filter(([skill, value]) => (value?.rank === "proficient" || value?.rank === "expertise") && !own.has(skill)).map(([skill]) => skill)),
      proficiencies: new Set(Object.values(build.training).flat().map(name => name.trim().toLowerCase()).filter(name => !own.has(name))),
    },
    spells: build.spellSources.flatMap(source => source.spells.flatMap(spell => spell.spellId === undefined || ownSpells.has(spell.spellId) ? [] : [spell.spellId])),
  };
}

/** The choice's picks in words, and whether it is answered in full. */
export function describeAnswer(choice: PcCatalogChoice, draft: ChoiceDraft | undefined): { text: string; done: boolean } {
  const none = { text: "Not chosen", done: false };
  if (!draft) return none;
  if (choice.kind === "manual") {
    const text = draft.text?.trim() ?? "";
    if (!text) return none;
    // A typed training answer is done with its count of real values, one per line; any other text is one note.
    const { training } = choice;
    if (!training) return { text, done: true };
    const { entries, invalid } = pcTypedAnswer(training.kind, pcTypedLines(text), training.count);
    const shown = entries.map(entry => entry.text).join(", ");
    return {
      text: [shown, invalid.length > 0 ? pcTypedMessage(training.kind) : undefined, training.count > 1 && entries.length > 0 ? `${entries.length} of ${training.count}` : undefined].filter(Boolean).join(" · "),
      done: entries.length >= training.count && invalid.length === 0,
    };
  }
  if (choice.kind === "weightedAbility") {
    const weights = choice.distributions[Math.min(draft.distribution ?? 0, choice.distributions.length - 1)];
    const placed = weights.flatMap((weight, index) => {
      const key = draft.weighted?.[index];
      return key ? [`${choice.values.find(value => value.value === key)?.label ?? ABILITY_NAMES[key] ?? key} +${weight}`] : [];
    });
    return placed.length === 0 ? none : { text: placed.join(", "), done: placed.length === weights.length };
  }
  if (draft.picks.length === 0) return none;
  const labels = draft.picks.map(pick => pick.label).join(", ");
  return {
    text: choice.count > 1 ? `${labels} · ${draft.picks.length} of ${choice.count}` : labels,
    done: draft.picks.length >= choice.count,
  };
}

/**
 * The reopened decisions ("Reset to standard" of an outside pick) that hold a full standard answer: the save drops their
 * note and outside feature (`withStandardAnswers`). Read from the answers alone, so a stop takes them off its build before
 * it previews anything; one left open keeps both.
 */
export function answeredResets(decisions: readonly OpenDecision[], reopened: ReadonlySet<string> | undefined, answers: AcquireAnswers): ReadonlySet<string> {
  return new Set(decisions.flatMap(decision => {
    if (!reopened?.has(decision.key) || (decision.kind !== "line" && decision.kind !== "manual") || !decision.choice) return [];
    const { choice, item } = decision;
    const partial = item.partial?.[choice.key];
    const draft = answers.choices[acquireItemId(item)]?.[choice.key] ?? (partial && { picks: partial });
    return describeAnswer(choice, draft).done ? [decision.key] : [];
  }));
}

/** The local copy a node asks for, as previewAcquire resolves it. */
function nodeOwner(build: PcBuild, node: AcquireNode) {
  const [root, localId, featureId] = node.id.split(">")[0].split("@");
  const classId = build.classes.find(entry => entry.id === localId)?.id;
  const feature = !node.depth ? build.features.find(entry => entry.id === (featureId ?? localId)) : undefined;
  return { root, classId, owner: pcAcquireOwner(node.option, { build, classId, featureId: feature?.id ?? node.ownerId }) };
}

/** The class a node's option is taken for. */
export const nodeClassId = (build: PcBuild, node: AcquireNode) => nodeOwner(build, node).classId;

/**
 * What a feature's choice offers and the character has from elsewhere: a second Magic Initiate's Cleric (a variant, by ID),
 * a damage type, school or item plan of another take (an answer of a `distinct` group or of its `list`, by key, or the name
 * typed for it), and the cantrip another copy of a
 * repeatable option is on (a spell, by ID and name). They are marked and can still be taken (D2). Options and feats a
 * list offers are marked by the server instead (`takenIds`).
 */
export function takenAnswers(build: PcBuild, node: AcquireNode, choice: PcCatalogChoice): ReadonlySet<number | string> | undefined {
  if (isPcOriginKind(node.option.kind)) return undefined;
  const { owner } = nodeOwner(build, node);
  const others = build.features.filter(feature => `feature:${feature.id}` !== owner);
  const copy = ({ source }: PcBuild["features"][number]) => source.catalogId === node.option.id || same(source.name, node.option.name);
  if (choice.key === `${PC_BRANCH_CHOICE}spell-package`) {
    if (!node.option.metadata.groups?.some(group => group.id === "spell-package" && group.distinct)) return undefined;
    // Every record names its packages alike, so only takes of this one count; the package is the answer, with its spells.
    return new Set(others.filter(copy).flatMap(feature => feature.choices)
      .flatMap(answer => answer.key === choice.key ? answer.selections.map(pick => pick.key) : []));
  }
  // An answer completed by a question of its own (two humanoid races) says nothing alone: that question's text does.
  if (isPcBranchChoice(choice.key) || choice.kind === "manual") return pcListedElsewhere(node.option, choice, others.flatMap(feature => feature.choices));
  if (choice.kind === "spell") {
    if (!node.option.metadata.repeatable) return undefined;
    return new Set(others.filter(copy).flatMap(feature => feature.choices).flatMap(({ selections }) => selections)
      .flatMap(({ spellId, label }) => spellId === undefined ? [] : [spellId, label.toLowerCase()]));
  }
  if (choice.kind !== "variant") return undefined;
  return new Set(build.features.flatMap(({ from, source }) => source.catalogId === undefined || (from?.ref === owner && from?.choice === choice.key) ? [] : [source.catalogId]));
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Resolve the same local copy as previewAcquire, including a nested feature's actual award. */
export function choiceEligibility(build: PcBuild, node: AcquireNode, choice: PcCatalogChoice) {
  if (choice.kind !== "feat" && choice.kind !== "optionalFeature" && choice.kind !== "catalog") return;
  const { root, classId, owner } = nodeOwner(build, node);
  if (!owner) return eligibilityDraft(build);
  const held = build.features.find(entry => owner === `feature:${entry.id}`);
  const parent = classId && build.classes.find(entry => entry.id === classId);
  const fixed = held?.source.applied?.find(mark => mark.startsWith(PC_AWARD_MARK))?.slice(PC_AWARD_MARK.length);
  // Fresh fixed grants have no stored mark yet. Only a direct child of this class node is anchored.
  const grant = node.depth === 1 && parent
    ? parent.origin.catalogId === Number(root) ? `class:${classId}` : parent.subclass?.catalogId === Number(root) ? `subclass:${classId}` : undefined
    : undefined;
  const ref = held?.from?.ref ?? fixed ?? grant;
  const from = ref?.startsWith("class:") || ref?.startsWith("subclass:")
    ? { owner: ref as PcOriginRef, ...(held?.from ? { key: held.from.choice } : {}) } : undefined;
  return eligibilityDraft(build, { owner, optionId: node.option.id, key: choice.key, ...(from ? { from } : {}) });
}

/** Two rows never read alike (two Ability score increases at Level 4): repeats are numbered in the order they stand. */
export function numberedDecisions(rows: StopDecision[]): StopDecision[] {
  const seen = new Map<string, number>();
  rows.forEach(row => seen.set(row.label, (seen.get(row.label) ?? 0) + 1));
  const next = new Map<string, number>();
  return rows.map(row => {
    const total = seen.get(row.label) ?? 1;
    if (total === 1) return row;
    const index = (next.get(row.label) ?? 0) + 1;
    next.set(row.label, index);
    return { ...row, label: `${row.label} (${index} of ${total})` };
  });
}

/**
 * One decision per choice of an acquire preview, so a choice is drawn once: the row says what was
 * chosen, and its panel holds that choice's chooser and nothing else. What the stop adds as a whole
 * is the summary's, not the panel's.
 */
export function choiceDecisions({ preview, answers, onAnswers, keep = (_choice, _node, earlier) => !earlier, scores, anyAbility, heldSpells, saved, disabled, numbered = true }: ChoiceDecisionsOptions): StopDecision[] {
  const rows = preview.nodes.flatMap(node => {
    const draw = (choices: PcCatalogChoice[], earlier: boolean) => choices.filter(choice => keep(choice, node, earlier)).map((choice): StopDecision => {
      const draft = node.drafts[choice.key];
      const eligibility = choiceEligibility(preview.build, node, choice);
      const answer = describeAnswer(choice, draft);
      // A pick that cannot be taken as it stands (an Expertise skill whose proficiency is unticked) keeps the row open:
      // the pick stays, so ticking the proficiency again restores it (P5-U2).
      const error = node.errors[choice.key];
      const label = choiceRowLabel(choice, node.option.name);
      const own = saved?.(choice, node) ?? [];
      const has = heldByBuild(preview.build, [...draft?.picks ?? [], ...own]);
      // A substitute whose trigger is gone keeps its pick (policy 1) but asks to be looked at: no silent swap, no silent "done".
      const review = node.review.includes(choice.key) && answer.text !== "Not chosen";
      return {
        key: `${node.id}:${choice.key}`,
        label,
        ...(label === choice.label ? { note: node.option.name } : {}),
        promises: choice.allowances?.map(line => line.text),
        answer: error && answer.text !== "Not chosen" ? `${answer.text} · Check this choice`
          : review ? `${answer.text} · Needs review: the training this replaces is no longer held`
          : eligibility && draft?.picks.length ? <>{answer.text}<PendingOptionTag eligibility={eligibility} picks={draft.picks} /></> : answer.text,
        state: answer.done && !error && !review ? "done" : "open",
        workspace: (<>
          {/* Above the chooser: under a long list of options it would not be found. */}
          <HeldPicks choice={choice} classId={nodeClassId(preview.build, node)} />
          <ChoiceChooser
            definition={choice}
            draft={draft ?? { picks: [] }}
            onChange={next => onAnswers({ ...answers, choices: { ...answers.choices, [node.id]: { ...node.drafts, [choice.key]: next } } })}
            error={error}
            scores={scores}
            anyAbility={anyAbility?.(choice, node)}
            heldSpells={[...heldSpells ?? [], ...has.spells]}
            held={has.held}
            build={preview.build}
            eligibility={eligibility}
            taken={takenAnswers(preview.build, node, choice)}
            saved={own}
            // The kept pick waits for its trigger (policy 1): no replacement while it is gone.
            disabled={disabled || node.review.includes(choice.key)}
            owner={node.option}
            classId={nodeClassId(preview.build, node)}
          />
          {draft?.dirty && <RemovesNote names={node.removes} checks={node.checks} />}
        </>),
      };
    });
    return [...draw(node.choices, false), ...draw(node.earlierChoices, true)];
  });
  return numbered ? numberedDecisions(rows) : rows;
}
