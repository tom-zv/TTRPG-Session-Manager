import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireLine, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcLevelRecord, PcOrigin, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { isPcOriginKind, isPcOriginText, pcAcquireOwner, pcOriginAt, pcPickAncestors } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcManualClassPool } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { isPcPrintedPairQuestion, PC_BRANCH_CHOICE, pcChoiceDefinition } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import type { PcOwedPart } from "shared/domain/encounters/dnd5e/pcAcquire/originPackage.js";
import { pcAcquireChoices } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { isPcExchangeableSpell, isPcTrainingPick, PC_PICKED_CHOICES, pcAnswerFills, pcFeatureChoiceAnswered, pcHeldPicks } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcFeatureAwardLevel, pcFeatureDecisionLevel } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { pcTypedAnswer } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { asiFeatId, pcAvailableLevel, pcKeptFirstMaximum, pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { holdsDemonHunter } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { directDemonHunter, pcSubclassLevel } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { isOutsideFeature, customMarks, outsideFeatureId, type DetachedCounter, type MarkSource, type CustomMark } from "./marks.js";
import { NO_ANSWERS, isCastingAbilityChoice, previewAcquire, type AcquireCatalog, type AcquireItem, type AcquireNode } from "../features/acquireDraft.js";
import type { Pick as ChoicePick } from "../features/choosers/draft.js";
import { owedParts } from "./BackgroundCustom.js";
import { openOriginRows } from "./originRows.js";
import { scoresProgress } from "./scores.js";

/** One stop on the Build track (design §4). */
export type BuildStop =
  /** Background, species, languages and ability scores; first on the track. */
  | { kind: "origin"; label: string }
  /** A level taken with a record. */
  | { kind: "recorded"; level: number; classId: PcClassId; label: string }
  /** The next level, when one is available. */
  | { kind: "next"; level: number; label: string };

/** A choice answered without a plan line: typed words, or the ability a feature's spells are cast with. */
type LinelessChoice = Extract<PcCatalogChoice, { kind: "manual" | "spell" }> | Extract<PcCatalogChoice, { kind: "ability" | "skill" | "proficiency" | "expertise" }>;

/** A stop that holds decisions: Origin or one recorded level. */
export type StopKey = "origin" | `level:${number}`;

/** The key of a stop that holds decisions; the next level holds none yet. */
export function stopKey(stop: BuildStop): StopKey | undefined {
  if (stop.kind === "recorded") return `level:${stop.level}`;
  return stop.kind === "next" ? undefined : stop.kind;
}

/**
 * A decision left open on a stop (design §4.1, "Open decisions are derived"), named by its decision key
 * (§3.8). A `line` is a line of a held option's plan the build does not have: a choice not answered
 * (`choice`), or something it adds.
 */
export type OpenDecision =
  | { kind: "line"; key: string; stop: StopKey; label: string; source: string; item: AcquireItem; line: PcAcquireLine; choice?: PcCatalogChoice;
    /** An Ability Score Improvement class-feature line: the feat it links, which answers it as its own feature (work item 6). */
    asiFeat?: { id: number; name: string } }
  /**
   * A choice that makes no plan line of its own: one the catalog leaves to the player's own words (ticking it is its answer),
   * or a held feature's spellcasting ability, which its spells line waits on (P6-N1b).
   */
  | { kind: "manual"; key: string; stop: StopKey; label: string; source: string; item: AcquireItem; choice: LinelessChoice }
  | { kind: "subclass"; key: string; stop: StopKey; label: string; classId: PcClassId; level: number }
  | { kind: "hp"; key: string; stop: StopKey; label: string; record: PcLevelRecord }
  /** One of Origin's own rows left unfinished (D17): Background, Species, a custom part, Languages, Ability scores. */
  | { kind: "origin"; key: string; stop: "origin"; label: string; row: string };

/**
 * A choice a held option or origin feature answered, on the stop that asked it, with its answer (N10): a feature's and an
 * origin's as stored, or the record its kind keeps (`originChoiceAnswered`).
 */
export type AnsweredChoice = {
  key: string; stop: StopKey; label: string; source: string; values: string[];
  /** The held option that asked it, or the origin feature that holds it. */
  optionId?: number; featureId?: PcFeature["id"]; choice?: PcCatalogChoice;
  /** The class that holds what asked it; none for a species', a background's or an origin feat's. */
  classId?: PcClassId;
  /** The answer between a printed feature and its replacement. */
  pair?: boolean;
};

/** What the catalog says about a build's stops: its open decisions and the recorded levels with nothing to show. */
export type OpenFound = {
  decisions: OpenDecision[];
  /** The choices answered, each on its stop: what a reopened finished stop shows. */
  answered: AnsweredChoice[];
  /** Recorded levels whose class plan has nothing at that class level and no feature was taken there (J4 case 2). */
  awardLevels: Map<PcFeature["id"], number | undefined>;
  holes: StopKey[];
  /** The class level each held class's subclass arrives at, when the class says so. */
  subclassAt: Partial<Record<PcClassId, number>>;
  /** Counters a class plan gives that the build holds as hand-made ones (a mark, design §5). */
  detached: DetachedCounter[];
  /** Decisions answered outside the standard (a note), kept so a mark's way back can show its chooser again. Never counted as open. */
  setAside: OpenDecision[];
  /** The class level of each recorded level, by stop key. */
  classLevels: Partial<Record<StopKey, number>>;
  /** The parts the background prints none of (`metadata.owes`): its answers to them are no marks. */
  owed?: readonly PcOwedPart[];
  loading: boolean;
  /** Every option read so far and those the previews asked for. */
  needed: number[];
};

export type BuildStatus = {
  /** The Origin stop, which the track shows before `stops`. */
  origin: Extract<BuildStop, { kind: "origin" }>;
  /** The level stops, in order. */
  stops: BuildStop[];
  /** The character's total level now. */
  total: number;
  /** A level above the total may be taken now (a grant, XP, or level 1). */
  available: boolean;
  nextLevel?: number;
  /** Open decisions, counted once the catalog is read. */
  open: number;
  /** The number of custom marks. */
  custom: number;
  /** The marks themselves (design §5), each on its stop. */
  marks: CustomMark[];
  /** The open decisions themselves, each on its stop. Empty until the catalog is read. */
  decisions: OpenDecision[];
  /** The choices answered, each on its stop. Empty until the catalog is read. */
  answered: AnsweredChoice[];
  awardLevels: Map<PcFeature["id"], number | undefined>;
  holes: StopKey[];
  subclassAt: Partial<Record<PcClassId, number>>;
  detached: DetachedCounter[];
  setAside: OpenDecision[];
  classLevels: Partial<Record<StopKey, number>>;
};

/** The records that describe levels the character holds. */
const heldRecords = (build: PcBuild) => {
  const total = pcTotalLevel(build);
  return (build.levels ?? []).filter(record => record.level >= 1 && record.level <= total);
};

/** Each record's class level: a class's last record is its current level, and each earlier one is one less. */
function recordClassLevels(build: PcBuild, records: readonly PcLevelRecord[]): Partial<Record<StopKey, number>> {
  const levels: Partial<Record<StopKey, number>> = {};
  for (const entry of build.classes) {
    const own = records.filter(record => record.classId === entry.id);
    own.forEach((record, index) => {
      levels[`level:${record.level}`] = index + 1;
    });
  }
  return levels;
}

/**
 * The stops of a build and what is available, from the stored build and play state. `found` adds the
 * open decisions the catalog shows; without it (or while it loads) nothing is counted.
 */
export function buildStatus(build: PcBuild, play: PcPlayState, found?: OpenFound, source?: Omit<MarkSource, "build">): BuildStatus {
  const total = pcTotalLevel(build);
  const records = heldRecords(build);
  const names = new Map(build.classes.map(entry => [entry.id, entry.origin.name]));
  const stops: BuildStop[] = [];
  for (const record of records) {
    const name = names.get(record.classId);
    stops.push({ kind: "recorded", level: record.level, classId: record.classId, label: `Level ${record.level}${name ? ` · ${name}` : ""}` });
  }
  const available = pcAvailableLevel(build, play) > total;
  const nextLevel = available ? total + 1 : undefined;
  if (nextLevel !== undefined) stops.push({ kind: "next", level: nextLevel, label: `Level ${nextLevel}` });
  const chosen = [build.background?.name, build.species?.name].filter(Boolean).join(" · ");
  const origin = { kind: "origin" as const, label: chosen ? `Origin · ${chosen}` : "Origin" };
  const counted = found && !found.loading ? found : undefined;
  // Class levels are known from the records alone, so the typed marks show before the catalog is read.
  const classLevels = counted?.classLevels ?? recordClassLevels(build, records);
  const marks = customMarks({ build, ...source }, {
    classLevels, subclassAt: counted?.subclassAt, detached: counted?.detached, awardLevels: counted?.awardLevels, owed: found?.owed,
    feats: new Set((counted?.setAside ?? []).flatMap(decision => decision.kind === "line" && decision.asiFeat ? [decision.key] : [])),
  });
  return {
    origin, stops, total, available, ...(nextLevel !== undefined ? { nextLevel } : {}),
    open: counted?.decisions.length ?? 0, custom: marks.length, marks,
    decisions: counted?.decisions ?? [], answered: counted?.answered ?? [], holes: counted?.holes ?? [], subclassAt: counted?.subclassAt ?? {}, classLevels,
    awardLevels: counted?.awardLevels ?? new Map(),
    detached: counted?.detached ?? [], setAside: counted?.setAside ?? [],
  };
}

/** Every option the build holds from the catalog, with what the preview needs to place it (design §4.1). */
export function heldItems(build: PcBuild): AcquireItem[] {
  const items: AcquireItem[] = [];
  for (const entry of build.classes) {
    if (entry.origin.catalogId !== undefined) items.push({ optionId: entry.origin.catalogId, classId: entry.id });
    if (entry.subclass?.catalogId !== undefined) items.push({ optionId: entry.subclass.catalogId, classId: entry.id });
  }
  for (const key of ["species", "background"] as const) {
    const optionId = build[key]?.catalogId;
    if (optionId !== undefined) items.push({ optionId });
  }
  for (const feature of build.features) {
    const optionId = feature.source.catalogId;
    if (optionId !== undefined && !isPcOriginText(build, feature)) items.push({ optionId, featureId: feature.id, ...(feature.classId ? { classId: feature.classId } : {}) });
  }
  return items;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const CLASS_KINDS = new Set(["class", "subclass", "classFeature", "subclassFeature"]);

/** The class whose pick a feature is: its own, or that of the feature that offered it. */
function featureClass(build: PcBuild, feature: PcFeature): PcClassId | undefined {
  const from = feature.classId === undefined && feature.from?.ref.startsWith("feature:") ? feature.from.ref : undefined;
  const owner = from && build.features.find(entry => `feature:${entry.id}` === from);
  return owner ? featureClass(build, owner) : feature.classId;
}

const isLinked = (choice: PcCatalogChoice): choice is Extract<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }> =>
  choice.kind === "lineage" || choice.kind === "variant" || choice.kind === "catalog";

/** The held features that answer an owner's lineage, variant or catalog choice: its targets, but not one picked for another choice. */
function linkedPicks(build: PcBuild, choice: Extract<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }>, owner: string | undefined): PcFeature[] {
  const ids = new Set(choice.options.map(target => target.id));
  return build.features.filter(({ source, from }) => source.catalogId !== undefined && ids.has(source.catalogId)
    && (!from || (from.ref === owner && from.choice === choice.key)));
}

/** The class, subclass, species or background of the build that links an option, if it holds one. */
function heldOriginOf(build: PcBuild, option: PcCatalogOptionDetail): PcOrigin | undefined {
  switch (option.kind) {
    case "class": return build.classes.find(entry => entry.origin.catalogId === option.id)?.origin;
    case "subclass": return build.classes.find(entry => entry.subclass?.catalogId === option.id)?.subclass;
    case "species":
    case "background": return build[option.kind]?.catalogId === option.id ? build[option.kind] : undefined;
    default: return undefined;
  }
}

/** The answers a held class, subclass, species or background stores (10-r7): `[]` until one is answered. */
const storedAnswersOf = (build: PcBuild, option: PcCatalogOptionDetail): readonly PcFeatureChoice[] => heldOriginOf(build, option)?.choices ?? [];

/** A stored answer as a row reads it: an increase as "DEX +2", anything else by its label. */
const storedValues = (choice: PcCatalogChoice, answer: PcFeatureChoice) => answer.selections.map(selection => {
  if (choice.kind !== "ability" && choice.kind !== "weightedAbility") return selection.label;
  const amount = selection.weight ?? ("amount" in choice ? choice.amount : undefined);
  return amount !== undefined ? `${selection.key.toUpperCase()} +${amount}` : selection.key.toUpperCase();
});

type TypedChoice = Extract<PcCatalogChoice, { kind: "manual" }> & { training: NonNullable<Extract<PcCatalogChoice, { kind: "manual" }>["training"]> };
const isTypedTraining = (choice: PcCatalogChoice): choice is TypedChoice => choice.kind === "manual" && choice.training !== undefined;

/**
 * The values a typed training choice still holds (Q39): the checked values of its stored answer and of its `choice.<key>.<text>`
 * marks, as the server reads them (`pcTypedFallback`, one value each, no repeats, at most the choice's count). Text that is not
 * a real value of its destination (a skill that does not exist, a blank) holds nothing, so it never closes the choice.
 */
export function typedTrainingValues(option: PcCatalogOptionDetail, choice: TypedChoice, build: PcBuild): string[] {
  const entry = option.kind === "class" ? build.classes.find(candidate => candidate.origin.catalogId === option.id)
    : option.kind === "subclass" ? build.classes.find(candidate => candidate.subclass?.catalogId === option.id) : undefined;
  const owner = pcAcquireOwner(option, { build, classId: entry?.id });
  const prefix = `choice.${choice.key}.`;
  const marks = ((owner && pcOriginAt(build, owner)?.applied) ?? []).filter(mark => mark.startsWith(prefix)).map(mark => mark.slice(prefix.length));
  const stored = storedAnswersOf(build, option).find(answer => answer.key === choice.key)?.selections.flatMap(pick => (pick.label || pick.key).split(/\r?\n/)) ?? [];
  // The same real, distinct values the draft and the plan count (09-R1), the quota after validating.
  return pcTypedAnswer(choice.training.kind, [...stored, ...marks], choice.training.count).entries.map(entry => entry.text);
}

/**
 * What a held class's, subclass's, species' or background's own record answers a choice with where it stored no answer
 * (10-r7, "Stored origins with no entry for a choice"): increase and typed marks, the features that are a choice's own
 * targets, the class's features and spells. A skill, proficiency, Expertise or feat choice keeps none: what the build
 * holds of those may have come from anywhere, so only the stored answer answers it.
 */
function recordOf(option: PcCatalogOptionDetail, choice: PcCatalogChoice, build: PcBuild): { answered: boolean; values: string[] } {
  const entry = option.kind === "class" ? build.classes.find(candidate => candidate.origin.catalogId === option.id)
    : option.kind === "subclass" ? build.classes.find(candidate => candidate.subclass?.catalogId === option.id) : undefined;
  const owner = pcAcquireOwner(option, { build, classId: entry?.id });
  // An increase or a typed answer is kept as a mark on the origin that asked (work item 7).
  const marks = ((owner && pcOriginAt(build, owner)?.applied) ?? []).filter(mark => mark.startsWith(`choice.${choice.key}.`))
    .map(mark => mark.slice(`choice.${choice.key}.`.length));
  const counted = (values: string[], count: number) => ({ answered: values.length >= count, values });
  switch (choice.kind) {
    case "skill":
    case "proficiency":
    case "expertise":
    case "feat":
      return { answered: false, values: [] };
    case "ability":
      return { answered: marks.length > 0, values: marks.map(ability => choice.amount !== undefined ? `${ability.toUpperCase()} +${choice.amount}` : ability.toUpperCase()) };
    case "weightedAbility": {
      const weights = choice.distributions.find(distribution => distribution.length === marks.length) ?? [];
      return { answered: marks.length > 0, values: marks.map((ability, at) => `${ability.toUpperCase()} +${weights[at] ?? 1}`) };
    }
    case "manual":
      return { answered: marks.length > 0, values: marks };
    case "lineage":
    case "variant":
    case "catalog":
      return counted(linkedPicks(build, choice, owner).map(feature => feature.name), choice.count);
    case "optionalFeature":
      return counted(build.features.filter(feature => owner && feature.from?.ref === owner && feature.from.choice === choice.key)
        .map(feature => feature.name), choice.count);
    case "spell":
      // A grant-backed pick (a package's spell, not a class list) is answered by its own structured answer: another spell
      // of that rank on the source, a manual one included, never stands in for it (12-R3).
      if (!choice.filter.known) return { answered: false, values: [] };
      return counted(build.spellSources.filter(source => entry ? source.classId === entry.id : source.origin.catalogId === option.id).flatMap(source => source.spells)
        .filter(spell => !choice.filter.levels?.length || choice.filter.levels.includes(spell.level)).map(spell => spell.name), choice.count);
  }
}

const storedEntry = (build: PcBuild, option: PcCatalogOptionDetail, choice: PcCatalogChoice) => {
  const entry = storedAnswersOf(build, option).find(candidate => candidate.key === choice.key);
  return entry && pcAnswerFills(build, choice, entry) ? { filled: entry } : { partial: entry };
};

/**
 * Whether a held class, subclass, species or background has its choice answered (X35): by the answer it stored, every
 * pick made, or for a kind that keeps its own record by that record. A choice answered from outside its list is never
 * answered while its note stands, and the feature that outside pick made answers no choice (design §5, §8 4). This is
 * the one judgement the open decisions, the Level stop's earlier choices and every plan list share, so a reopened
 * choice gets its standard chooser wherever it is drawn.
 */
export function originChoiceAnswered(option: PcCatalogOptionDetail, choice: PcCatalogChoice, build: PcBuild): boolean {
  if (outsideNoted(build, option, choice)) return false;
  // A typed training choice is answered by its count of real values, not by any note kept under its key (Q39).
  if (isTypedTraining(choice)) return typedTrainingValues(option, choice, build).length >= choice.training.count;
  return storedEntry(build, option, choice).filled !== undefined || recordOf(option, choice, build).answered;
}

/** What a held origin's answered choice gave, as its row reads it: the stored answer, or the record its kind keeps. */
function originChoiceValues(option: PcCatalogOptionDetail, choice: PcCatalogChoice, build: PcBuild): string[] {
  if (!originChoiceAnswered(option, choice, build)) return [];
  if (isTypedTraining(choice)) return typedTrainingValues(option, choice, build);
  const { filled } = storedEntry(build, option, choice);
  return filled ? storedValues(choice, filled) : recordOf(option, choice, build).values;
}

/** A held origin's choices left half answered: the picks each stored answer holds, as its chooser makes them, for the kinds drawn as picks. */
function originPartials(option: PcCatalogOptionDetail, choices: readonly PcCatalogChoice[], build: PcBuild): Record<string, ChoicePick[]> {
  return Object.fromEntries(choices.flatMap(choice => {
    if (isTypedTraining(choice) && !outsideNoted(build, option, choice) && !originChoiceAnswered(option, choice, build)) {
      // The values a half-answered typed choice still holds reopen as its text, so the other answer stays across a reload (Q39).
      const held = typedTrainingValues(option, choice, build);
      return held.length > 0 ? [[choice.key, held.map(value => ({ key: value, label: value }))] as const] : [];
    }
    if (!PC_PICKED_CHOICES.has(choice.kind) || outsideNoted(build, option, choice) || originChoiceAnswered(option, choice, build)) return [];
    const { partial } = storedEntry(build, option, choice);
    const picks = partial ? pcHeldPicks(build, choice, partial) : [];
    return picks.length > 0 ? [[choice.key, picks] as const] : [];
  }));
}

/**
 * The Ability Score Improvement feat a class feature links, by any relation (text-only included): at such a
 * level the Level stop asks "Choose a feat" in place of the class-feature line (work item 6, X33).
 */
function asiFeatOf(option: PcCatalogOptionDetail) {
  if (option.kind !== "classFeature") return undefined;
  return option.references.find(reference => reference.option.kind === "feat" && /ability score improvement/i.test(reference.option.name))?.option;
}

/** The new lines of a preview whose class feature links that feat, each with the feat. Such a line is asked, never acquired. */
export const asiLinesOf = (nodes: readonly AcquireNode[]) => nodes.flatMap(({ option }) => {
  const feat = asiFeatOf(option);
  if (!feat) return [];
  return nodes.flatMap(node => node.lines).filter(view => view.line.apply?.kind === "feature" && view.line.apply.optionId === option.id
    && view.state === "add" && !view.earlier).map(view => ({ view, feat }));
});

/** What an option gives outright: its grants, features and progression, not the options its text merely mentions (X40). */
const givenReferences = (option: PcCatalogOptionDetail) =>
  option.references.filter(reference => reference.relation === "grant" || reference.relation === "feature" || reference.relation === "progression");

/**
 * Whether a feature is the origin's (p4-U3): the background's custom feat, or a feature taken with the origin
 * before any level (none recorded for it) that the held background or species gives, or the feat that answers
 * the species' or background's feat choice, or one picked outside that choice's list, or the lineage, variant or
 * catalog option that answers one of their choices (P6-N1: a lineage is linked to its species as a variant, not
 * given, and is taken before any level). Its open choices are asked at Origin, as the Origin stop's foot promised.
 * A feature acquired for a choice says whose (10-r7), and a stored species' or background's feat choice names its
 * answer, so a feat added from the Features tab is not taken for one (F2-R2).
 */
export function isOriginFeature(build: PcBuild, feature: PcFeature, options: ReadonlyMap<number, PcCatalogOptionDetail>): boolean {
  if (feature.classId !== undefined) return false;
  if (feature.id === build.background?.custom?.feat) return true;
  // A pick made in another feature stands where that one does: a background's Magic Initiate keeps its Cleric at Origin.
  const root = feature.from?.ref.startsWith("feature:") ? pcPickAncestors(build, feature).at(-1) : undefined;
  if (root && !root.from?.ref.startsWith("feature:")) return isOriginFeature(build, root, options);
  if (feature.from) return feature.from.ref === "species" || feature.from.ref === "background";
  // One picked outside a list names the decision it answers, whatever level the character had then.
  if (isOutsideFeature(feature)) return feature.id.startsWith(outsideFeatureId("origin:"));
  if (feature.acquiredAtLevel !== undefined) return false;
  const held = (["background", "species"] as const).flatMap(kind => {
    const id = build[kind]?.catalogId;
    const option = id === undefined ? undefined : options.get(id);
    return option ? [option] : [];
  });
  const id = feature.source.catalogId;
  if (id !== undefined && held.some(option => givenReferences(option).some(reference => reference.option.id === id))) return true;
  if (id !== undefined && held.some(option => option.choices.some(choice => isLinked(choice) && choice.options.some(target => target.id === id)))) return true;
  return feature.category === "feat" && !isAsiFeat(feature) && id !== undefined && held.some(option => option.choices.some(choice => choice.kind === "feat")
    && storedAnswersOf(build, option).some(answer => answer.selections.some(selection => selection.catalogId === id)));
}

/**
 * Held class, subclass, species and background items with the picks each half-answered choice stores (10-r7,
 * `AcquireItem.partial`), so a further pick at a stop keeps them.
 */
export function withHeldAnswers<T extends AcquireItem>(items: readonly T[], build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): T[] {
  return items.map(item => {
    const option = item.featureId === undefined ? options.get(item.optionId) : undefined;
    const partial = option && isPcOriginKind(option.kind) ? originPartials(option, option.choices, build) : {};
    return Object.keys(partial).length > 0 ? { ...item, partial: { ...item.partial, ...partial } } : item;
  });
}

/** A choice's open line is `<option>:<kind>:choice.<key>`; a pick's line has one more part. */
/** The id of the feat a Level stop takes in place of its Ability Score Improvement line (work item 6). */
export { asiFeatId };
const isAsiFeat = (feature: { id: string }) => feature.id.startsWith("feature-feat-at-level-");

/**
 * Whether a note of the build sets a choice aside or answers it from outside its list: that choice is no
 * longer open at any stop (design §8, 4). The note's key is `…line:<option>:<kind>:choice.<key>`, or a typed choice's `…choice:<option>:<key>`.
 */
export function choiceNoted(build: PcBuild, option: PcCatalogOptionDetail, choice: PcCatalogChoice): boolean {
  return notesFor(build, option, choice).some(note => note.kind === "ruleAside" || note.kind === "outsideList");
}

/** Whether a choice is answered from outside its list: custom, and never answered, while its note stands. */
const outsideNoted = (build: PcBuild, option: PcCatalogOptionDetail, choice: PcCatalogChoice) =>
  notesFor(build, option, choice).some(note => note.kind === "outsideList");

/** The notes of the build about one choice of an option, on whichever stop it sits. */
const notesFor = (build: PcBuild, option: PcCatalogOptionDetail, choice: PcCatalogChoice) => (build.customNotes ?? []).filter(note =>
  note.decision.includes(`line:${option.id}:`) && note.decision.endsWith(`choice.${choice.key}`)
  || note.decision.endsWith(`choice:${option.id}:${choice.key}`));

/** Whether a held feature's spellcasting ability is asked and not answered: no answer, or one its spell source never took (P7-origin-R1). */
const castingOpen = (build: PcBuild, feature: PcFeature, node: AcquireNode) =>
  node.choices.some(choice => isCastingAbilityChoice(choice) && !pcFeatureChoiceAnswered(build, node.option, feature, choice));

const choiceKeyOf = (line: PcAcquireLine) => line.apply ? undefined : /:choice\.(.+)$/.exec(line.key)?.[1];

/** Lines that are not decisions: the class's own Hit Die and rules are set by the class itself. */
const NOT_DECISIONS = new Set<PcAcquireLine["kind"]>(["hitDie", "classRules"]);

/** A feature or counter the player typed by hand under the same name holds the line already (X2). */
const typedTwin = (build: PcBuild, { apply }: PcAcquireLine) =>
  (apply?.kind === "feature" && build.features.some(feature => feature.source.catalogId === undefined && same(feature.name, apply.name)))
  || (apply?.kind === "pool" && build.pools.some(pool => pool.resourceKey === undefined && same(pool.label, apply.resource.label)));

/**
 * The open decisions of a build (design §4.1): Origin's own unfinished rows (D17), and the preview run over every option it holds, each line
 * that is not `alreadyPresent` (and has no `ruleAside` note) placed on its stop. A class or subclass
 * line goes to the record whose class level matches the line's level, a species or background line to
 * Origin. Features fall back to their class progression, current class level or Origin. A missing subclass sits where the class says it arrives, and a record
 * saved without hit points keeps "Hit points" open.
 */
export function openDecisions(
  build: PcBuild, entity: DnD5eEntityDetails, catalog: AcquireCatalog, leftOut?: PcSheet["leftOutClassFeatures"],
): OpenFound {
  const records = heldRecords(build);
  const total = pcTotalLevel(build);
  const decisions: OpenDecision[] = [];
  const needed = new Set<number>();
  let loading = false;

  // Each record's class level: a class's last record is its current level, and each earlier one is one less.
  const classLevels = recordClassLevels(build, records);
  const detached: DetachedCounter[] = [];
  const setAside: OpenDecision[] = [];
  const atClassLevel = (classId: PcClassId | undefined, level: number): StopKey => {
    const record = records.find(candidate => candidate.classId === classId && classLevels[`level:${candidate.level}`] === level);
    return record ? `level:${record.level}` : "origin";
  };
  const atCharacterLevel = (level: number | undefined): StopKey | undefined =>
    level !== undefined && records.some(record => record.level === level) ? `level:${level}` : undefined;
  // A decision answered outside the standard (set aside, or picked outside its list) is a mark, never open (§8, 4).
  const ruleAside = new Set((build.customNotes ?? []).filter(note => note.kind === "ruleAside" || note.kind === "outsideList").map(note => note.decision));

  /** Lines at each recorded level's class level, from the class and its subclass, for the holes. */
  const linesAt = new Set<StopKey>();
  const subclassAt: Partial<Record<PcClassId, number>> = {};
  for (const entry of build.classes) {
    const parentId = entry.origin.catalogId;
    if (parentId === undefined) continue;
    needed.add(parentId);
    const detail = catalog.options.get(parentId);
    if (!detail) {
      if (!catalog.failed.has(parentId)) loading = true;
      continue;
    }
    const subclass = entry.subclass?.catalogId && catalog.options.get(entry.subclass.catalogId);
    const fixed = holdsDemonHunter(entry, detail) && (!subclass || directDemonHunter(subclass, parentId));
    const arrives = fixed ? 1 : pcSubclassLevel(detail.references, detail.metadata.subclassEntryLevel);
    if (arrives === undefined) continue;
    subclassAt[entry.id] = arrives;
    if (!entry.subclass && entry.level >= arrives) {
      const stop = atClassLevel(entry.id, arrives);
      decisions.push({
        kind: "subclass", key: `${stop}:subclass`, stop,
        label: `${entry.origin.name} subclass`, classId: entry.id, level: arrives,
      });
    }
  }

  const previews = heldItems(build).map(item => {
    const preview = previewAcquire({ build, entity, leftOut }, [item], NO_ANSWERS, catalog);
    preview.needed.forEach(id => needed.add(id));
    if (preview.loading) loading = true;
    return { item, node: preview.nodes.find(candidate => candidate.depth === 0) };
  });
  const isAnswered = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => originChoiceAnswered(option, choice, build);
  const answered: AnsweredChoice[] = [];
  // A held lineage its species' choice no longer offers (hidden in the campaign since, P6-N2) keeps what it gave, and
  // asks nothing: its option cannot be taken now, so a save that answered its choices would be refused.
  const speciesOption = build.species?.catalogId === undefined ? undefined : catalog.options.get(build.species.catalogId);
  const lineageChoice = speciesOption?.choices.find(choice => choice.kind === "lineage");
  const lineage = lineageChoice && build.features.find(feature => feature.from?.ref === "species" && feature.from.choice === lineageChoice.key);
  const unoffered = lineage !== undefined && lineageChoice?.kind === "lineage" && !lineageChoice.options.some(target => target.id === lineage.source.catalogId);

  for (const { item: heldItem, node } of previews) {
    if (!node) continue;
    const { option } = node;
    // A held origin's half-answered choice is reopened with the picks it holds, so its chooser starts from them (F2-R1).
    const ownOrigin = isPcOriginKind(option.kind) && !heldItem.featureId;
    const partial = ownOrigin ? originPartials(option, [...node.choices, ...node.earlierChoices], build) : {};
    // Keep the inferred line available at the level without silently replacing an independent answer.
    const repair = heldItem.featureId && node.lines.find(({ line, state }) => {
      const target = line.apply?.kind === "feature" && line.apply.optionId;
      return state === "add" && target && node.given.some(answer => answer.selections.some(pick => pick.catalogId === target));
    })?.line;
    const item: AcquireItem = { ...heldItem, ...(repair ? { repair } : {}), ...(Object.keys(partial).length > 0 ? { partial } : {}) };
    const feature = item.featureId ? build.features.find(entry => entry.id === item.featureId) : undefined;
    if (unoffered && feature === lineage) continue;
    const byClass = CLASS_KINDS.has(option.kind) && item.classId !== undefined;
    // "With the option itself": a class at its first level, a subclass where it arrives, a feature where it was taken.
    const ownLevel = option.kind === "class" ? 1
      : option.kind === "subclass" ? (item.classId && subclassAt[item.classId]) ?? option.level ?? 1
        : feature?.acquiredAtLevel ?? (byClass ? option.level : undefined);
    const fromOrigin = feature !== undefined && isOriginFeature(build, feature, catalog.options);
    const featureStop = (taken: PcFeature, lineLevel?: number): StopKey =>
      fromOrigin ? "origin" : atCharacterLevel(pcFeatureDecisionLevel(build, taken, catalog.options, lineLevel)) ?? "origin";
    const stopOf = (line: PcAcquireLine): StopKey => {
      if (option.kind === "species" || option.kind === "background" || fromOrigin) return "origin";
      if (feature) return featureStop(feature, line.level);
      const level = line.level ?? ownLevel;
      return byClass && level !== undefined ? atClassLevel(item.classId, level) : atCharacterLevel(level) ?? "origin";
    };
    if (option.kind === "class" || option.kind === "subclass") {
      for (const view of node.lines) {
        const stop = stopOf(view.line);
        if (stop !== "origin") linesAt.add(stop);
      }
    }
    for (const view of node.lines) {
      const { line } = view;
      if (line.alreadyPresent || view.state === "held" || view.state === "fixed" || view.unavailable) continue;
      if (NOT_DECISIONS.has(line.kind)) continue;
      if (byClass && line.apply?.kind === "pool" && pcManualClassPool(build, option, line.apply.resource)) {
        const stop = stopOf(line);
        detached.push({ key: `${stop}:line:${line.key}`, stop, label: line.label });
        continue;
      }
      if (typedTwin(build, line)) continue;
      // A package of spells is one choice: its spells are not decisions of their own.
      if (line.unticked === "choice" && line.apply?.kind === "spell") continue;
      // A held feature's spells wait on its spellcasting ability, asked below: they come with its answer, not as a row of their own (P6-N1b).
      if (feature && line.unticked === "choice" && line.apply?.kind === "spellSource" && castingOpen(build, feature, node)) continue;
      // A class's Ability Score Improvement line is answered by a feat held for that level (work item 6): the
      // Level stop took the feat in its place, so the class-feature line is not left open behind it.
      const target = line.apply?.kind === "feature" ? catalog.options.get(line.apply.optionId) : undefined;
      const asiFeat = target ? asiFeatOf(target) : undefined;
      if (target && asiFeat) {
        const at = /^level:(\d+)$/.exec(stopOf(line));
        if (at && build.features.some(held => held.category === "feat" && held.id === asiFeatId(Number(at[1])))) continue;
      }
      const choiceKey = choiceKeyOf(line);
      // A package's question (14b) is the option's too.
      const choice = choiceKey === undefined ? undefined : pcChoiceDefinition(option, choiceKey);
      const stop = stopOf(line);
      const key = `${stop}:line:${line.key}`;
      // A choice answered from outside its list is not answered (`originChoiceAnswered`): it is kept below as
      // set aside, so "Reset to standard" can reopen its standard chooser (design §5).
      if (choice && isPcOriginKind(option.kind) && isAnswered(option, choice)) continue;
      const found: OpenDecision = { kind: "line", key, stop, label: line.label, source: option.name, item, line, ...(choice ? { choice } : {}),
        ...(asiFeat && /^level:\d+$/.test(stop) ? { asiFeat: { id: asiFeat.id, name: asiFeat.name } } : {}) };
      if (ruleAside.has(key)) setAside.push(found);
      else decisions.push(found);
    }
    // A substitute kept while the training it replaces is gone (policy 1, 09-R3) stays as picked, and stays open for review on the
    // stop that asked it until the character holds that training again or the player takes the pick away: never done, never swapped.
    const reviewKeys = new Set(node.review);
    for (const choice of [...node.choices, ...node.earlierChoices]) {
      if (!reviewKeys.has(choice.key) || choice.kind !== "proficiency") continue;
      const stop = feature ? featureStop(feature) : option.kind === "species" || option.kind === "background" ? "origin"
        : item.classId !== undefined ? atClassLevel(item.classId, choice.level ?? (option.kind === "class" ? 1 : ownLevel ?? 1)) : "origin";
      decisions.push({ kind: "manual", key: `${stop}:review:${feature?.id ?? option.id}:${choice.key}`, stop, label: choice.label, source: option.name, item, choice });
    }
    // A held class, subclass, species or background asks its typed choices too, open until the origin keeps an answer.
    if (!feature && isPcOriginKind(option.kind)) {
      for (const choice of [...node.choices, ...node.earlierChoices]) {
        if (choice.kind !== "manual" || isAnswered(option, choice)) continue;
        const stop = option.kind === "species" || option.kind === "background" ? "origin"
          : item.classId !== undefined ? atClassLevel(item.classId, choice.level ?? (option.kind === "class" ? 1 : ownLevel ?? 1)) : "origin";
        const key = `${stop}:choice:${option.id}:${choice.key}`;
        const found: OpenDecision = { kind: "manual", key, stop, label: choice.label, source: option.name, item, choice };
        if (ruleAside.has(key)) setAside.push(found);
        else decisions.push(found);
      }
    }
    // What a held option's answered choices gave, on the stop that asked them (N10): an origin's and a feature's answers
    // as stored, or the record a kind keeps.
    if (!feature && isPcOriginKind(option.kind)) {
      const seen = new Set<string>();
      const stored = storedAnswersOf(build, option);
      for (const choice of [...node.choices, ...node.earlierChoices]) {
        if (seen.has(choice.key) || !isAnswered(option, choice) || reviewKeys.has(choice.key)) continue;
        seen.add(choice.key);
        // A class's spells with no stored answer are one list across its levels: which level took which is not known, so
        // no level lists them. A stored answer says which choice took them.
        if (choice.kind === "spell" && !(option.kind === "species" || option.kind === "background") && !stored.some(entry => entry.key === choice.key)) continue;
        const stop = option.kind === "species" || option.kind === "background" ? "origin"
          : item.classId !== undefined ? atClassLevel(item.classId, choice.level ?? (option.kind === "class" ? 1 : ownLevel ?? 1)) : "origin";
        const pair = isPcPrintedPairQuestion(option, choice.key);
        // A saved replacement that is hidden now is not among the sides offered, and is not named.
        const side = stored.find(entry => entry.key === choice.key)?.selections[0]?.key;
        const unoffered = pair && choice.kind === "proficiency" && !choice.values.some(({ value }) => value === side);
        const isPrinted = option.metadata.groups?.some(group => choice.key === `${PC_BRANCH_CHOICE}${group.id}` && group.printed === side);
        answered.push({
          key: `${stop}:answered:${option.id}:${choice.key}`, stop, label: choice.label, source: option.name,
          values: unoffered ? [isPrinted ? "The printed feature" : "Its replacement"] : originChoiceValues(option, choice, build), optionId: option.id, choice, ...(pair ? { pair } : {}),
          ...(item.classId !== undefined ? { classId: item.classId } : {}),
        });
      }
    }
    if (feature && fromOrigin) {
      for (const choice of feature.choices) {
        if (choice.selections.length === 0 || reviewKeys.has(choice.key)) continue;
        // With its choice, so Origin names it by the rule its open row followed ("High Elf · Skill proficiency").
        const asked = [...node.choices, ...node.earlierChoices].find(entry => entry.key === choice.key);
        // An ability its spell source never took is asked again below, not answered (P7-origin-R1).
        if (asked && !pcFeatureChoiceAnswered(build, option, feature, asked)) continue;
        answered.push({ key: `origin:answered:${feature.id}:${choice.key}`, stop: "origin", label: asked?.label ?? choice.key, source: feature.name,
          values: choice.selections.map(selection => selection.label), featureId: feature.id, ...(asked ? { choice: asked } : {}),
          ...(feature.classId !== undefined ? { classId: feature.classId } : {}) });
      }
    }
    // A spell or training that a feature or feat taken at a level picked is changed on that level, as a subclass's spell is.
    if (feature && !fromOrigin) {
      const classId = featureClass(build, feature);
      const asked = pcAcquireChoices(option, { build, classId: feature.classId, featureId: feature.id, characterLevel: total, options: catalog.options, selections: feature.choices });
      for (const choice of asked) {
        const stored = feature.choices.find(entry => entry.key === choice.key);
        const stop = featureStop(feature, choice.level);
        if (!stored || stop === "origin" || !(isPcExchangeableSpell(choice) || isPcTrainingPick(choice)) || reviewKeys.has(choice.key)
          || !pcFeatureChoiceAnswered(build, option, feature, choice)) continue;
        answered.push({ key: `${stop}:answered:${feature.id}:${choice.key}`, stop, label: choice.label, source: feature.name,
          values: stored.selections.map(selection => selection.label), optionId: option.id, featureId: feature.id, choice,
          ...(classId !== undefined ? { classId } : {}) });
      }
    }
    // A feature's manual choice, its spellcasting ability and a spell picked from those known or listed make no plan line;
    // each is open until the feature holds an answer to it, on the feature's stop (P6-N1b: a lineage's ability stays
    // Origin's after Confirm, its spells line or not).
    if (feature) {
      for (const choice of node.choices) {
        const lineless = choice.kind === "manual" || isCastingAbilityChoice(choice)
          || (choice.kind === "spell" && (choice.filter.known || choice.key.includes("-expanded-")));
        if (!lineless || pcFeatureChoiceAnswered(build, option, feature, choice)) continue;
        const stop = featureStop(feature);
        decisions.push({ kind: "manual", key: `${stop}:choice:${feature.id}:${choice.key}`, stop, label: choice.label, source: option.name, item, choice });
      }
    }
  }

  // Origin's own rows, by the rules the stop draws them with (D17); a held background's or species' choices are lines above.
  decisions.unshift(...openOriginRows(build, catalog.options, entity.abilityScores).map(({ key, label }): OpenDecision => ({ kind: "origin", key: `origin:row:${key}`, stop: "origin", label, row: key })));

  for (const record of records) {
    // A roll a later typed total counts is not asked.
    if (record.hp || record.covered || pcKeptFirstMaximum(build, record)) continue;
    const stop: StopKey = `level:${record.level}`;
    decisions.push({ kind: "hp", key: `${stop}:hp`, stop, label: "Hit points", record });
  }

  const awardLevels = new Map(build.features.map(feature => [feature.id, pcFeatureAwardLevel(build, feature, catalog.options)]));
  const holes = loading ? [] : records.flatMap((record): StopKey[] => {
    const stop: StopKey = `level:${record.level}`;
    const taken = build.features.some(feature => awardLevels.get(feature.id) === record.level);
    return !taken && !linesAt.has(stop) && record.level <= total ? [stop] : [];
  });
  const { owed } = owedParts(build, catalog.options);
  return { decisions, answered, awardLevels, holes, subclassAt, detached, setAside, classLevels, owed, loading, needed: [...needed] };
}

/** The open decisions of one stop, in the order they were found. */
/** A new character, with no class, background, species or origin scores, starts at Origin (O3): Build opens there, and the sheet's chip says so. */
export const startsAtOrigin = (build: PcBuild) =>
  build.classes.length === 0 && build.background === undefined && build.species === undefined && build.originScores === undefined;

/**
 * Origin reads done once it holds a background, a species and scores: chosen in full at Origin, or a character from
 * before origin scores existed, whose scores came with its class levels (p4e-R7) and were set (P6-N6). Whether they were
 * set takes the catalog (the increases the build applied), so once the status has counted, whether it counts Ability
 * scores open says; before that, only scores stored at Origin or a class level do.
 */
export const originDone = (build: PcBuild, status: Pick<BuildStatus, "decisions">) => build.background !== undefined && build.species !== undefined
  && (status.decisions.length > 0 ? !status.decisions.some(decision => decision.kind === "origin" && decision.row === "scores")
    : build.originScores ? scoresProgress(build.originScores).complete : build.classes.length > 0);

export const decisionsOn = (status: Pick<BuildStatus, "decisions">, stop: StopKey) => status.decisions.filter(decision => decision.stop === stop);
