import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireLine, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcFeatureChoiceSelection, PcLevelRecord, PcOrigin, PcPlayState, PcSkill } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { isPcBuildOriginRef, isPcOriginKind, pcAcquireOwner, pcBuildOrigins, pcFeatureChoiceAnswered, pcOriginAt } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { pcAvailableLevel, pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { subclassLevel } from "../../options/editor/classTableModel.js";
import { isOutsideFeature, customMarks, outsideFeatureId, type DetachedCounter, type MarkSource, type CustomMark } from "./marks.js";
import { NO_ANSWERS, isCastingAbilityChoice, previewAcquire, type AcquireCatalog, type AcquireItem, type AcquireNode } from "../features/acquireDraft.js";
import type { Pick as ChoicePick } from "../features/choosers/draft.js";
import { fitsFamilyChoice } from "../features/choosers/fits.js";
import { proficiencyKindOf, valueLabel } from "../features/choosers/valueLabels.js";
import { openOriginRows } from "./originRows.js";
import { scoresProgress } from "./scores.js";

/** One stop on the Build track (design §4). */
export type BuildStop =
  /** Background, species, languages and ability scores; first on the track. */
  | { kind: "origin"; label: string }
  /** Levels below the first record: built before level tracking (D2). */
  | { kind: "untracked"; from: 1; to: number; label: string }
  /** A level taken with a record. */
  | { kind: "recorded"; level: number; classId: PcClassId; label: string }
  /** The next level, when one is available. */
  | { kind: "next"; level: number; label: string };

/** A choice answered without a plan line: typed words, or the ability a feature's spells are cast with. */
export type LinelessChoice = Extract<PcCatalogChoice, { kind: "manual" }> | Extract<PcCatalogChoice, { kind: "ability" | "skill" | "proficiency" | "expertise" }>;

/** A stop that holds decisions: Origin, the levels built before tracking, or one recorded level. */
export type StopKey = "origin" | "untracked" | `level:${number}`;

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
 * A choice a held option or origin feature answered, on the stop that asked it, with its answer (N10): a feature's and a
 * stored origin's as stored, a legacy origin's read back as `originChoicesAnswered` matches them.
 */
export type AnsweredChoice = {
  key: string; stop: StopKey; label: string; source: string; values: string[];
  /** The held option that asked it, or the origin feature that holds it. */
  optionId?: number; featureId?: PcFeature["id"]; choice?: PcCatalogChoice;
};

/** What the catalog says about a build's stops: its open decisions and the recorded levels with nothing to show. */
export type OpenFound = {
  decisions: OpenDecision[];
  /** The choices answered, each on its stop: what a reopened finished stop shows. */
  answered: AnsweredChoice[];
  /** Recorded levels whose class plan has nothing at that class level and no feature was taken there (J4 case 2). */
  holes: StopKey[];
  /** The class level each held class's subclass arrives at, when the class says so. */
  subclassAt: Partial<Record<PcClassId, number>>;
  /** Counters a class plan gives that the build holds as hand-made ones (a mark, design §5). */
  detached: DetachedCounter[];
  /** Decisions answered outside the standard (a note), kept so a mark's way back can show its chooser again. Never counted as open. */
  setAside: OpenDecision[];
  /** The class level of each recorded level, by stop key. */
  classLevels: Partial<Record<StopKey, number>>;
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
  holes: StopKey[];
  subclassAt: Partial<Record<PcClassId, number>>;
  detached: DetachedCounter[];
  setAside: OpenDecision[];
  classLevels: Partial<Record<StopKey, number>>;
};

const levelsLabel = (to: number) => `${to === 1 ? "Level 1" : `Levels 1–${to}`} (built before level tracking)`;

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
      levels[`level:${record.level}`] = entry.level - (own.length - 1 - index);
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
  const firstRecorded = records[0]?.level ?? total + 1;
  const names = new Map(build.classes.map(entry => [entry.id, entry.origin.name]));
  const stops: BuildStop[] = [];
  if (firstRecorded > 1) stops.push({ kind: "untracked", from: 1, to: firstRecorded - 1, label: levelsLabel(firstRecorded - 1) });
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
    classLevels, detached: counted?.detached,
    feats: new Set((counted?.setAside ?? []).flatMap(decision => decision.kind === "line" && decision.asiFeat ? [decision.key] : [])),
  });
  return {
    origin, stops, total, available, ...(nextLevel !== undefined ? { nextLevel } : {}),
    open: counted?.decisions.length ?? 0, custom: marks.length, marks,
    decisions: counted?.decisions ?? [], answered: counted?.answered ?? [], holes: counted?.holes ?? [], subclassAt: counted?.subclassAt ?? {}, classLevels,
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
    if (optionId !== undefined) items.push({ optionId, featureId: feature.id, ...(feature.classId ? { classId: feature.classId } : {}) });
  }
  return items;
}

/** What held options give as fixed lines (not picks of a choice): skills, proficiencies and feats. */
type FixedClaims = { skills: ReadonlySet<string>; training: ReadonlySet<string>; feats: ReadonlySet<number> };

/**
 * The skills, proficiencies and feats that the given plan lines give outright: lines with something to
 * apply whose key is not a choice's pick (`<option>:<kind>:choice.<key>.<value>`).
 */
function fixedClaims(lines: Iterable<PcAcquireLine>): FixedClaims {
  const skills = new Set<string>();
  const training = new Set<string>();
  const feats = new Set<number>();
  for (const { key, apply } of lines) {
    if (!apply || key.includes(":choice.")) continue;
    if (apply.kind === "skill") skills.add(apply.skill);
    else if (apply.kind === "training") training.add(apply.value.trim().toLowerCase());
    else if (apply.kind === "feature" && apply.optionKind === "feat") feats.add(apply.optionId);
  }
  return { skills, training, feats };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isProficient = (rank: string | undefined) => rank === "proficient" || rank === "expertise";
const CLASS_KINDS = new Set(["class", "subclass", "classFeature", "subclassFeature"]);

const isLinked = (choice: PcCatalogChoice): choice is Extract<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }> =>
  choice.kind === "lineage" || choice.kind === "variant" || choice.kind === "catalog";

/**
 * The held lineage that Origin saved as the build's lineage: the catalog feature named as `build.lineage`, which the
 * species' lineage row saves with the pick (P5-U5). It still answers that choice when the choice no longer offers it,
 * hidden in the campaign since it was taken (P6-N2). A player's sheet keeps that feature without its catalog link
 * (the server drops a hidden option's id, `pcSheetView` `redactOrigin`), but with its book, which a typed feature has
 * not. A lineage only named (typed, or named before the choice was asked) has no such feature, so its choice stays
 * open (P5c-R1).
 */
export function savedLineage(build: PcBuild): PcFeature | undefined {
  const { lineage, species } = build;
  if (!lineage || species?.catalogId === undefined) return undefined;
  return build.features.find(({ category, classId, source, name }) => category === "species" && classId === undefined
    && (source.catalogId !== undefined || source.book !== undefined) && source.catalogId !== species.catalogId && same(name, lineage));
}

/** The held features that answer a lineage, variant or catalog choice: its targets, and for a species' lineage the one saved as its lineage. */
function linkedPicks(build: PcBuild, option: PcCatalogOptionDetail, choice: Extract<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }>): PcFeature[] {
  const ids = new Set(choice.options.map(target => target.id));
  const picks = build.features.filter(feature => feature.source.catalogId !== undefined && ids.has(feature.source.catalogId));
  const saved = choice.kind === "lineage" && option.kind === "species" && option.id === build.species?.catalogId ? savedLineage(build) : undefined;
  return saved && !picks.includes(saved) ? [...picks, saved] : picks;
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

/**
 * The answers a held class, subclass, species or background stores (10-r7), or undefined for a legacy one, saved before
 * answers were stored, whose answers the matching below reads back from what the build holds.
 */
export const storedAnswersOf = (build: PcBuild, option: PcCatalogOptionDetail): readonly PcFeatureChoice[] | undefined => heldOriginOf(build, option)?.choices;

/**
 * The kinds a legacy origin's answers are inferred for (the matching, and Expertise from the build's ranks). A stored
 * origin answers them only with what it stored; the other kinds keep their own record (increase and typed marks, the
 * features that are a choice's own targets, the class's features and spells) where no answer is stored.
 */
const INFERRED = new Set<PcCatalogChoice["kind"]>(["skill", "proficiency", "feat", "expertise"]);

/** Whether a stored answer fills its choice: every weight placed, the text given, or all its picks made. */
const fills = (choice: PcCatalogChoice, answer: PcFeatureChoice) => choice.kind === "weightedAbility"
  ? answer.selections.length > 0 && answer.selections.length === (answer.distribution?.length ?? answer.selections.length)
  : choice.kind === "manual" ? answer.selections.length > 0 : answer.selections.length >= choice.count;

/** A stored answer as a row reads it: an increase as "DEX +2", anything else by its label. */
const storedValues = (choice: PcCatalogChoice, answer: PcFeatureChoice) => answer.selections.map(selection => {
  if (choice.kind !== "ability" && choice.kind !== "weightedAbility") return selection.label;
  const amount = selection.weight ?? ("amount" in choice ? choice.amount : undefined);
  return amount !== undefined ? `${selection.key.toUpperCase()} +${amount}` : selection.key.toUpperCase();
});

/** The kinds a half-answered stored choice reopens with its picks: those drawn as picks in a chooser. */
const PICKED = new Set<PcCatalogChoice["kind"]>(["skill", "proficiency", "expertise", "feat", "optionalFeature", "spell", "lineage", "variant", "catalog"]);

/**
 * Whether a held class, species or background has its choice answered (X35), for the kinds judged one
 * at a time. They store no answers, only what the answers gave, so a choice counts as answered when the
 * build holds as many of its picks as it asks for: the increases it marked as applied, the features it
 * can grant, the spells of the option's source. Skill, proficiency and feat choices are judged together
 * by `originChoicesAnswered`; on their own here they count every matching value the build holds.
 */
export function originChoiceAnswered(option: PcCatalogOptionDetail, choice: PcCatalogChoice, build: PcBuild): boolean {
  const entry = option.kind === "class" ? build.classes.find(candidate => candidate.origin.catalogId === option.id)
    : option.kind === "subclass" ? build.classes.find(candidate => candidate.subclass?.catalogId === option.id) : undefined;
  const owner = pcAcquireOwner(option, { build, classId: entry?.id });
  switch (choice.kind) {
    case "ability":
    case "weightedAbility": {
      const applied = (owner && pcOriginAt(build, owner)?.applied) ?? [];
      return applied.some(mark => mark.startsWith(`choice.${choice.key}.`));
    }
    case "skill": {
      const skills = Object.entries(build.skills).filter(([, value]) => isProficient(value?.rank)).map(([skill]) => skill as PcSkill);
      const allowed = choice.values.length === 0 ? skills : skills.filter(skill => choice.values.some(value => same(value.value, skill) || same(value.label, skill)));
      return allowed.length >= choice.count;
    }
    case "expertise": {
      const raised = Object.entries(build.skills).filter(([, value]) => value?.rank === "expertise").map(([skill]) => skill);
      return raised.filter(skill => choice.values.some(value => same(value.value, skill) || same(value.label, skill))).length >= choice.count;
    }
    case "proficiency": {
      const known = Object.values(build.training).flat();
      if (choice.values.length === 0) return known.length >= choice.count;
      return choice.values.filter(value => known.some(entry => same(entry, value.label) || same(entry, value.value))).length >= choice.count;
    }
    case "lineage":
    case "variant":
    case "catalog":
      return linkedPicks(build, option, choice).length >= choice.count;
    case "feat":
    case "optionalFeature": {
      const fixed = new Set(givenReferences(option).map(reference => reference.option.id));
      const picks = build.features.filter(feature => feature.source.catalogId !== undefined && !fixed.has(feature.source.catalogId) && !isOutsideFeature(feature)
        && (choice.kind === "feat" ? feature.category === "feat"
          : feature.category === "class" && (entry === undefined || feature.classId === undefined || feature.classId === entry.id)));
      return picks.length >= choice.count;
    }
    case "spell": {
      const sources = build.spellSources.filter(source => entry ? source.classId === entry.id : source.origin.catalogId === option.id);
      const spells = sources.flatMap(source => source.spells)
        .filter(spell => !choice.filter.levels?.length || choice.filter.levels.includes(spell.level));
      return spells.length >= choice.count;
    }
    case "manual": {
      // A typed answer is kept as a mark on the origin that asked (work item 7).
      const applied = (owner && pcOriginAt(build, owner)?.applied) ?? [];
      return applied.some(mark => mark.startsWith(`choice.${choice.key}.`));
    }
  }
}

const titled = (value: string) => value.replace(/\b\w/g, letter => letter.toUpperCase());
/** A value as the choice lists it, or as the build holds it. */
const labelIn = (choice: PcCatalogChoice, value: string) =>
  ("values" in choice ? choice.values.find(entry => same(entry.value, value) || same(entry.label, value))?.label : undefined) ?? titled(value);

/**
 * What the build holds for a held option's choice it answered, judged one at a time as `originChoiceAnswered`
 * judges it: the increases its marks stand for, the features it can grant, the spells of the option's source.
 */
function originChoiceValues(option: PcCatalogOptionDetail, choice: PcCatalogChoice, build: PcBuild): string[] {
  const entry = option.kind === "class" ? build.classes.find(candidate => candidate.origin.catalogId === option.id)
    : option.kind === "subclass" ? build.classes.find(candidate => candidate.subclass?.catalogId === option.id) : undefined;
  const owner = pcAcquireOwner(option, { build, classId: entry?.id });
  const marks = ((owner && pcOriginAt(build, owner)?.applied) ?? []).filter(mark => mark.startsWith(`choice.${choice.key}.`))
    .map(mark => mark.slice(`choice.${choice.key}.`.length));
  switch (choice.kind) {
    case "ability":
      return marks.map(ability => "amount" in choice && choice.amount !== undefined ? `${ability.toUpperCase()} +${choice.amount}` : ability.toUpperCase());
    case "weightedAbility": {
      const weights = choice.distributions.find(distribution => distribution.length === marks.length) ?? [];
      return marks.map((ability, at) => `${ability.toUpperCase()} +${weights[at] ?? 1}`);
    }
    case "manual":
      return marks;
    case "skill":
      return Object.entries(build.skills).filter(([skill, value]) => isProficient(value?.rank)
        && (choice.values.length === 0 || choice.values.some(entry => same(entry.value, skill) || same(entry.label, skill)))).map(([skill]) => labelIn(choice, skill));
    case "expertise":
      return Object.entries(build.skills).filter(([skill, value]) => value?.rank === "expertise"
        && choice.values.some(entry => same(entry.value, skill) || same(entry.label, skill))).map(([skill]) => labelIn(choice, skill));
    case "proficiency":
      return Object.values(build.training).flat().filter(known => choice.values.length === 0 || choice.values.some(value => same(known, value.label) || same(known, value.value)));
    case "lineage":
    case "variant":
    case "catalog":
      return linkedPicks(build, option, choice).map(feature => feature.name);
    case "feat":
    case "optionalFeature": {
      const fixed = new Set(givenReferences(option).map(reference => reference.option.id));
      return build.features.filter(feature => feature.source.catalogId !== undefined && !fixed.has(feature.source.catalogId) && !isOutsideFeature(feature)
        && (choice.kind === "feat" ? feature.category === "feat"
          : feature.category === "class" && (entry === undefined || feature.classId === undefined || feature.classId === entry.id))).map(feature => feature.name);
    }
    case "spell":
      return build.spellSources.filter(source => entry ? source.classId === entry.id : source.origin.catalogId === option.id).flatMap(source => source.spells)
        .filter(spell => !choice.filter.levels?.length || choice.filter.levels.includes(spell.level)).map(spell => spell.name);
  }
}

/**
 * The Ability Score Improvement feat a class feature links, by any relation (text-only included): at such a
 * level the Level stop asks "Choose a feat" in place of the class-feature line (work item 6, X33).
 */
export function asiFeatOf(option: PcCatalogOptionDetail) {
  if (option.kind !== "classFeature") return undefined;
  return option.references.find(reference => reference.option.kind === "feat" && /ability score improvement/i.test(reference.option.name))?.option;
}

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
 * answer, so a feat added from the Features tab is not taken for one (F2-R2); a legacy origin's is still inferred.
 */
export function isOriginFeature(build: PcBuild, feature: PcFeature, options: ReadonlyMap<number, PcCatalogOptionDetail>): boolean {
  if (feature.classId !== undefined) return false;
  if (feature.id === build.background?.custom?.feat) return true;
  if (feature.from) return feature.from.ref === "species" || feature.from.ref === "background";
  if (feature.acquiredAtLevel !== undefined) return false;
  if (isOutsideFeature(feature)) return feature.id.startsWith(outsideFeatureId("origin:"));
  const held = (["background", "species"] as const).flatMap(kind => {
    const id = build[kind]?.catalogId;
    const option = id === undefined ? undefined : options.get(id);
    return option ? [option] : [];
  });
  const id = feature.source.catalogId;
  if (id !== undefined && held.some(option => givenReferences(option).some(reference => reference.option.id === id))) return true;
  if (id !== undefined && held.some(option => option.choices.some(choice => isLinked(choice) && choice.options.some(target => target.id === id)))) return true;
  if (feature === savedLineage(build)) return true;
  return feature.category === "feat" && !isAsiFeat(feature) && held.some(option => {
    if (!option.choices.some(choice => choice.kind === "feat")) return false;
    const stored = storedAnswersOf(build, option);
    return stored === undefined || (id !== undefined && stored.some(answer => answer.selections.some(selection => selection.catalogId === id)));
  });
}

/** A held class, subclass, species or background as the preview resolves it, with no answers. */
export type HeldOrigin = { option: PcCatalogOptionDetail; lines: readonly PcAcquireLine[]; choices: readonly PcCatalogChoice[] };
type Shared = PcCatalogChoice & { kind: "skill" | "proficiency" | "feat" };
const isShared = (choice: PcCatalogChoice): choice is Shared => choice.kind === "skill" || choice.kind === "proficiency" || choice.kind === "feat";

/**
 * Which choices of the held classes, subclasses, species and backgrounds are answered (X35, 08-R1). An origin
 * saved since answers are stored (10-r7) is read from its stored answers. A legacy one kept its skill picks as
 * plain skills, so a skill, proficiency or feat is not tied to the choice it answered. Those choices are judged
 * together: the pool is what the build holds that no held
 * option gives as a fixed line (and no held feature's own answers picked), and each choice takes values
 * from its own list only, each held value going to one choice at most. Narrower value lists take theirs first,
 * and a choice is answered only when all its picks come from the pool. So a Human Fighter's two class
 * skills answer the class's choice, not the species' "any skill" as well; and a feat taken through
 * another feature's choice answers no origin-feat choice. Other kinds are judged one at a time.
 *
 * A choice answered from outside its list (an `outsideList` note) is never answered while its note stands,
 * and the feature that outside pick made answers no choice (design §5, §8 4). This is the one judgement the
 * open decisions, the Level stop's earlier choices and every plan list share, so a reopened choice gets its
 * standard chooser wherever it is drawn. For a legacy origin, a note whose outside feature is not held (saved
 * before outside picks were named after their decision, or deleted since from the Features tab) cannot tell
 * which feature it made: its choice still takes one held value, so that value answers nothing else (X42). A
 * stored origin takes no part in the matching, so its other choices keep their own answers.
 */
export function originChoicesAnswered(held: readonly HeldOrigin[], build: PcBuild): (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => boolean {
  return matchOriginChoices(held, build).answered;
}

/**
 * `originChoicesAnswered`, with what the build holds for each answered choice: the values matched to it. A held origin
 * that stores its answers (10-r7) is read from them and takes no part in the matching; its picks leave the pool, as a
 * feature's do. The matching is the fallback for legacy origins only.
 */
function matchOriginChoices(held: readonly HeldOrigin[], build: PcBuild): {
  answered: (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => boolean;
  values: (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => string[];
  /** A choice left half answered: the picks it holds (a legacy origin's skill or proficiency picks the build holds), as its chooser makes them. */
  partial: (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => ChoicePick[];
  /**
   * A legacy origin's answers as the matching reads them, for the inferred kinds: what the save that first answers one of
   * its choices sends with it, so the origin becomes stored with the rows reading as before. Undefined for a stored one.
   */
  attributed: (option: PcCatalogOptionDetail, options?: ReadonlyMap<number, PcCatalogOptionDetail>) => PcFeatureChoice[] | undefined;
} {
  // A background's custom parts are its own, as fixed lines are: they answer no other choice.
  const own = build.background?.custom;
  const fixed = fixedClaims(held.flatMap(origin => origin.lines));
  const claimed: FixedClaims = {
    skills: new Set([...fixed.skills, ...own?.skills ?? []]),
    training: new Set([...fixed.training, ...(own?.tools ?? []).map(tool => tool.trim().toLowerCase())]),
    feats: fixed.feats,
  };
  const references = new Set(held.flatMap(origin => givenReferences(origin.option).map(reference => reference.option.id)));
  // A held feature's answers and a stored origin's are their own: what they picked answers no legacy origin's choice.
  const storedOrigins = pcBuildOrigins(build).flatMap(({ ref, origin }) => isPcBuildOriginRef(ref) ? origin.choices ?? [] : []);
  // An Expertise answer names a skill it raised, not one it gave.
  const featurePicks = [...build.features.flatMap(feature => feature.choices), ...storedOrigins]
    .flatMap(choice => choice.rank === "expertise" ? [] : choice.selections);
  // A feature acquired for an origin's choice answers that one (its stored pick may be redacted for this viewer).
  const pickedFeats = new Set([...featurePicks.flatMap(selection => selection.catalogId === undefined ? [] : [selection.catalogId]),
    ...build.features.flatMap(feature => feature.from && feature.source.catalogId !== undefined ? [feature.source.catalogId] : [])]);
  const storedOf = (option: PcCatalogOptionDetail) => storedAnswersOf(build, option);
  const pickedBy = (value: string) => featurePicks.some(selection => same(selection.key, value) || same(selection.label, value));

  const pool = {
    skill: Object.entries(build.skills)
      .filter(([skill, value]) => isProficient(value?.rank) && !claimed.skills.has(skill) && !pickedBy(skill)).map(([skill]) => skill),
    proficiency: [...new Set(Object.values(build.training).flat().map(entry => entry.trim().toLowerCase()))]
      .filter(entry => !claimed.training.has(entry) && !pickedBy(entry)),
    // A feat taken at an Ability Score Improvement level answers that line only, never an origin's feat choice.
    feat: build.features.flatMap(feature => feature.category === "feat" && !isAsiFeat(feature) && !isOutsideFeature(feature) && feature.id !== own?.feat
      && feature.source.catalogId !== undefined
      && !claimed.feats.has(feature.source.catalogId) && !references.has(feature.source.catalogId) && !pickedFeats.has(feature.source.catalogId)
      ? [String(feature.source.catalogId)] : []),
  };
  const fits = (choice: Shared, value: string) => choice.kind === "feat" || choice.values.length === 0
    || choice.values.some(entry => same(entry.value, value) || same(entry.label, value));

  const listSize = (choice: Shared) => choice.kind === "feat" || choice.values.length === 0 ? Infinity : choice.values.length;
  const keyOf = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => `${option.id}:${choice.key}`;
  // Whose outside pick is a feature named after its decision: that pair is custom and claims nothing.
  const outsideHeld = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => notesFor(build, option, choice)
    .some(note => note.kind === "outsideList" && build.features.some(feature => feature.id === outsideFeatureId(note.decision)));
  const answered = new Set<string>();
  const matched = new Map<string, string[]>();
  for (const kind of ["skill", "proficiency", "feat"] as const) {
    const values = pool[kind];
    const asked = held.filter(origin => storedOf(origin.option) === undefined)
      .flatMap(origin => origin.choices.filter(isShared).filter(choice => choice.kind === kind && !outsideHeld(origin.option, choice))
      .map(choice => ({ key: keyOf(origin.option, choice), choice, allowed: values.filter(value => fits(choice, value)) })))
      .sort((a, b) => listSize(a.choice) - listSize(b.choice) || a.allowed.length - b.allowed.length);
    // Each value's slot holder; slots are `<choice>#<n>`. Augmenting paths move earlier picks without dropping them.
    let owner = new Map<string, string>();
    const allowedOf = new Map(asked.map(entry => [entry.key, entry.allowed]));
    const place = (slot: string, seen: Set<string>): boolean => {
      for (const value of allowedOf.get(slot.slice(0, slot.lastIndexOf("#"))) ?? []) {
        if (seen.has(value)) continue;
        seen.add(value);
        const holder = owner.get(value);
        if (holder === undefined || place(holder, seen)) {
          owner.set(value, slot);
          return true;
        }
      }
      return false;
    };
    for (const { key, choice } of asked) {
      if (answered.has(key)) continue;
      const before = new Map(owner);
      let filled = true;
      for (let n = 0; n < choice.count && filled; n++) filled = place(`${key}#${n}`, new Set());
      if (filled) answered.add(key);
      else owner = before;
    }
    // A legacy choice saved half answered (its picks were not stored) then takes what it can, by the same augmenting
    // paths: an answered choice may move to another of its values, but keeps every pick, so it stays answered.
    for (const { key, choice } of asked) {
      if (answered.has(key)) continue;
      for (let n = 0; n < choice.count && place(`${key}#${n}`, new Set()); n++);
    }
    for (const [value, slot] of owner) {
      const key = slot.slice(0, slot.lastIndexOf("#"));
      matched.set(key, [...matched.get(key) ?? [], value]);
    }
  }
  const named = (choice: Shared, value: string) => choice.kind === "feat"
    ? build.features.find(feature => String(feature.source.catalogId) === value)?.name ?? value
    : choice.kind === "proficiency" ? Object.values(build.training).flat().find(known => same(known, value)) ?? value : labelIn(choice, value);
  const storedEntry = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => storedOf(option)?.find(entry => entry.key === choice.key);
  /** A stored origin's choice: its stored answer, or for a kind never inferred the record that kind keeps. */
  const storedAnswered = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => {
    const entry = storedEntry(option, choice);
    return (entry !== undefined && fills(choice, entry)) || (!INFERRED.has(choice.kind) && originChoiceAnswered(option, choice, build));
  };
  const isAnswered = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => !outsideNoted(build, option, choice)
    && (storedOf(option) !== undefined ? storedAnswered(option, choice)
      : isShared(choice) ? answered.has(keyOf(option, choice)) : originChoiceAnswered(option, choice, build));
  const values = (option: PcCatalogOptionDetail, choice: PcCatalogChoice): string[] => {
    if (!isAnswered(option, choice)) return [];
    if (storedOf(option) !== undefined) {
      const entry = storedEntry(option, choice);
      return entry !== undefined && fills(choice, entry) ? storedValues(choice, entry) : originChoiceValues(option, choice, build);
    }
    return isShared(choice) ? (matched.get(keyOf(option, choice)) ?? []).map(value => named(choice, value)) : originChoiceValues(option, choice, build);
  };
  const partial = (option: PcCatalogOptionDetail, choice: PcCatalogChoice): ChoicePick[] => {
    if (isAnswered(option, choice) || outsideNoted(build, option, choice)) return [];
    if (storedOf(option) !== undefined) return PICKED.has(choice.kind) ? storedEntry(option, choice)?.selections ?? [] : [];
    return !isShared(choice) || choice.kind === "feat" ? []
      : (matched.get(keyOf(option, choice)) ?? []).map(value => {
        const listed = choice.values.find(entry => same(entry.value, value) || same(entry.label, value));
        return listed ? { key: listed.value, label: valueLabel(listed.label, proficiencyKindOf(choice.label)) } : { key: value, label: named(choice, value) };
      });
  };
  const attributed = (option: PcCatalogOptionDetail, options?: ReadonlyMap<number, PcCatalogOptionDetail>): PcFeatureChoice[] | undefined => {
    if (storedOf(option) !== undefined) return undefined;
    const asked = [...new Map(held.filter(origin => origin.option.id === option.id).flatMap(origin => origin.choices).map(choice => [choice.key, choice])).values()];
    // An Expertise answer of a feature names the skills it raised; what is left at Expertise is the origin's.
    const raisedElsewhere = new Set(build.features.flatMap(feature => feature.choices.filter(choice => choice.rank === "expertise"))
      .flatMap(choice => choice.selections.map(selection => selection.key.toLowerCase())));
    return asked.flatMap((choice): PcFeatureChoice[] => {
      if (outsideNoted(build, option, choice) || !INFERRED.has(choice.kind)) return [];
      const listed = (value: string): PcFeatureChoiceSelection[] => {
        const entry = "values" in choice ? choice.values.find(candidate => same(candidate.value, value) || same(candidate.label, value)) : undefined;
        return entry ? [{ key: entry.value, label: entry.label }] : [];
      };
      let selections: PcFeatureChoiceSelection[] = [];
      if (choice.kind === "skill" || choice.kind === "proficiency") selections = (matched.get(keyOf(option, choice)) ?? []).flatMap(listed);
      else if (choice.kind === "feat") {
        selections = (matched.get(keyOf(option, choice)) ?? []).flatMap(value => {
          const feature = build.features.find(candidate => String(candidate.source.catalogId) === value);
          const detail = options?.get(Number(value));
          // A held feat the choice's own filter would refuse is not sent as its answer: the save would be refused.
          return feature && !(detail && !fitsFamilyChoice(choice, detail)) ? [{ key: `new-${value}`, label: feature.name, catalogId: Number(value) }] : [];
        });
      } else if (choice.kind === "expertise") {
        selections = Object.entries(build.skills).filter(([skill, value]) => value?.rank === "expertise" && !raisedElsewhere.has(skill))
          .flatMap(([skill]) => listed(skill)).slice(0, choice.count);
      }
      return selections.length > 0 ? [{ key: choice.key, ...(choice.kind === "expertise" ? { rank: "expertise" as const } : {}), selections }] : [];
    });
  };
  return { answered: isAnswered, values, partial, attributed };
}

/**
 * Held class, subclass, species and background items with their answers as the stops send them (10-r7): the picks a
 * half-answered choice holds (`AcquireItem.partial`, so a further pick keeps them), and for a legacy origin what the
 * matching reads for its choices (`AcquireItem.attributed`), so its first answered save stores them all and its rows
 * read the same after it.
 */
export function withHeldAnswers<T extends AcquireItem>(
  items: readonly T[], held: readonly HeldOrigin[], build: PcBuild, options?: ReadonlyMap<number, PcCatalogOptionDetail>,
): T[] {
  const matching = matchOriginChoices(held, build);
  return items.map(item => {
    const origin = item.featureId === undefined ? held.find(entry => entry.option.id === item.optionId && isPcOriginKind(entry.option.kind)) : undefined;
    if (!origin) return item;
    const partial = Object.fromEntries(origin.choices.flatMap(choice => {
      const picks = matching.partial(origin.option, choice);
      return picks.length > 0 ? [[choice.key, picks] as const] : [];
    }));
    const attributed = matching.attributed(origin.option, options);
    return {
      ...item, ...(Object.keys(partial).length > 0 ? { partial: { ...item.partial, ...partial } } : {}), ...(attributed?.length ? { attributed } : {}),
    };
  });
}

/** A preview node of a held origin option, as `originChoicesAnswered` takes it. */
export const heldOrigin = (node: AcquireNode): HeldOrigin =>
  ({ option: node.option, lines: node.lines.map(view => view.line), choices: [...node.choices, ...node.earlierChoices] });

/** A choice's open line is `<option>:<kind>:choice.<key>`; a pick's line has one more part. */
/** The id of the feat a Level stop takes in place of its Ability Score Improvement line (work item 6). */
export const asiFeatId = (level: number) => `feature-feat-at-level-${level}`;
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
 * Origin, any other to the record at the line's character level; without such a record it goes to the
 * levels built before tracking. A missing subclass sits where the class says it arrives, and a record
 * saved without hit points keeps "Hit points" open.
 */
export function openDecisions(build: PcBuild, entity: DnD5eEntityDetails, catalog: AcquireCatalog): OpenFound {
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
    return record ? `level:${record.level}` : "untracked";
  };
  const atCharacterLevel = (level: number | undefined): StopKey =>
    level !== undefined && records.some(record => record.level === level) ? `level:${level}` : "untracked";
  const keyOn = (stop: StopKey, rest: string) => stop === "untracked" ? `untracked:${rest}` : `${stop}:${rest}`;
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
    const arrives = subclassLevel(detail.references, detail.metadata.subclassEntryLevel);
    if (arrives === undefined) continue;
    subclassAt[entry.id] = arrives;
    if (!entry.subclass && entry.level >= arrives) {
      const stop = atClassLevel(entry.id, arrives);
      decisions.push({
        kind: "subclass", key: keyOn(stop, stop === "untracked" ? `subclass:${entry.id}` : "subclass"), stop,
        label: `${entry.origin.name} subclass`, classId: entry.id, level: arrives,
      });
    }
  }

  const previews = heldItems(build).map(item => {
    const preview = previewAcquire({ build, entity }, [item], NO_ANSWERS, catalog);
    preview.needed.forEach(id => needed.add(id));
    if (preview.loading) loading = true;
    return { item, node: preview.nodes.find(candidate => candidate.depth === 0) };
  });
  const matching = matchOriginChoices(previews.flatMap(({ node }) => node && isPcOriginKind(node.option.kind) ? [heldOrigin(node)] : []), build);
  const isAnswered = matching.answered;
  const answered: AnsweredChoice[] = [];
  // A saved lineage its species' choice no longer offers (hidden in the campaign since, P6-N2) keeps what it gave, and
  // asks nothing: its option cannot be taken now, so a save that answered its choices would be refused.
  const speciesOption = build.species?.catalogId === undefined ? undefined : catalog.options.get(build.species.catalogId);
  const lineage = savedLineage(build);
  const lineageChoice = speciesOption?.choices.find(choice => choice.kind === "lineage");
  const unoffered = lineage !== undefined && lineageChoice?.kind === "lineage" && !lineageChoice.options.some(target => target.id === lineage.source.catalogId);

  for (const { item: heldItem, node } of previews) {
    if (!node) continue;
    const { option } = node;
    // A held origin's half-answered choice is reopened with the picks it holds, so its chooser starts from them (F2-R1).
    const ownOrigin = isPcOriginKind(option.kind) && !heldItem.featureId;
    const partial = ownOrigin ? Object.fromEntries([...node.choices, ...node.earlierChoices]
      .flatMap(choice => { const picks = matching.partial(option, choice); return picks.length > 0 ? [[choice.key, picks] as const] : []; })) : {};
    // A legacy origin's first answered save also sends what the matching reads for its other choices (10-r7).
    const attributed = ownOrigin ? matching.attributed(option, catalog.options) : undefined;
    const item: AcquireItem = {
      ...heldItem, ...(Object.keys(partial).length > 0 ? { partial } : {}), ...(attributed?.length ? { attributed } : {}),
    };
    const feature = item.featureId ? build.features.find(entry => entry.id === item.featureId) : undefined;
    if (unoffered && feature === lineage) continue;
    const byClass = CLASS_KINDS.has(option.kind) && item.classId !== undefined;
    // "With the option itself": a class at its first level, a subclass where it arrives, a feature where it was taken.
    const ownLevel = option.kind === "class" ? 1
      : option.kind === "subclass" ? (item.classId && subclassAt[item.classId]) ?? option.level ?? 1
        : feature?.acquiredAtLevel ?? (byClass ? option.level : undefined);
    const fromOrigin = feature !== undefined && isOriginFeature(build, feature, catalog.options);
    // A held feature's own decisions sit where it was taken. One taken with no level, before any class or kept from an
    // origin it no longer answers, was gained before Level 1: Origin, a stop the track always draws (D17, 10r7-R3).
    const featureStop = (taken: PcFeature): StopKey => fromOrigin || (taken.acquiredAtLevel === undefined && !byClass)
      ? "origin" : atCharacterLevel(taken.acquiredAtLevel);
    const stopOf = (line: PcAcquireLine): StopKey => {
      if (option.kind === "species" || option.kind === "background" || fromOrigin) return "origin";
      if (feature && line.level === undefined) return featureStop(feature);
      const level = line.level ?? ownLevel;
      return byClass ? (level === undefined ? "untracked" : atClassLevel(item.classId, level)) : atCharacterLevel(level);
    };
    if (option.kind === "class" || option.kind === "subclass") {
      for (const view of node.lines) {
        const stop = stopOf(view.line);
        if (stop !== "untracked" && stop !== "origin") linesAt.add(stop);
      }
    }
    for (const view of node.lines) {
      const { line } = view;
      if (line.alreadyPresent || view.state === "held" || view.state === "fixed" || view.unavailable) continue;
      if (NOT_DECISIONS.has(line.kind)) continue;
      if (typedTwin(build, line)) {
        // A class's pool the player made by hand is a mark: the build follows its own counter, not the class (design §5).
        const applied = line.apply;
        if (byClass && applied?.kind === "pool" && (option.kind === "class" || option.kind === "subclass")
          && build.pools.some(pool => pool.resourceKey === undefined && !pool.scaling && same(pool.label, applied.resource.label))) {
          const stop = stopOf(line);
          detached.push({ key: keyOn(stop, `line:${line.key}`), stop, label: line.label });
        }
        continue;
      }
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
      const choice = choiceKey === undefined ? undefined : option.choices.find(entry => entry.key === choiceKey);
      const stop = stopOf(line);
      const key = keyOn(stop, `line:${line.key}`);
      // A choice answered from outside its list is not answered (`originChoicesAnswered`): it is kept below as
      // set aside, so "Reset to standard" can reopen its standard chooser (design §5).
      if (choice && isPcOriginKind(option.kind) && isAnswered(option, choice)) continue;
      const found: OpenDecision = { kind: "line", key, stop, label: line.label, source: option.name, item, line, ...(choice ? { choice } : {}),
        ...(asiFeat && /^level:\d+$/.test(stop) ? { asiFeat: { id: asiFeat.id, name: asiFeat.name } } : {}) };
      if (ruleAside.has(key)) setAside.push(found);
      else decisions.push(found);
    }
    // A held class, subclass, species or background asks its typed choices too, open until the origin keeps an answer.
    if (!feature && isPcOriginKind(option.kind)) {
      for (const choice of [...node.choices, ...node.earlierChoices]) {
        if (choice.kind !== "manual" || isAnswered(option, choice)) continue;
        const stop = option.kind === "species" || option.kind === "background" ? "origin"
          : item.classId !== undefined ? atClassLevel(item.classId, choice.level ?? (option.kind === "class" ? 1 : ownLevel ?? 1)) : "untracked";
        const key = keyOn(stop, `choice:${option.id}:${choice.key}`);
        const found: OpenDecision = { kind: "manual", key, stop, label: choice.label, source: option.name, item, choice };
        if (ruleAside.has(key)) setAside.push(found);
        else decisions.push(found);
      }
    }
    // What a held option's answered choices gave, on the stop that asked them (N10): a stored origin's and a feature's
    // answers as stored, a legacy origin's read back from the build.
    if (!feature && isPcOriginKind(option.kind)) {
      const seen = new Set<string>();
      const stored = storedAnswersOf(build, option);
      for (const choice of [...node.choices, ...node.earlierChoices]) {
        if (seen.has(choice.key) || !isAnswered(option, choice)) continue;
        seen.add(choice.key);
        // A legacy class's spells are one list across its levels: which level took which is not known, so no level lists
        // them. A stored answer says which choice took them.
        if (choice.kind === "spell" && !(option.kind === "species" || option.kind === "background") && !stored?.some(entry => entry.key === choice.key)) continue;
        const stop = option.kind === "species" || option.kind === "background" ? "origin"
          : item.classId !== undefined ? atClassLevel(item.classId, choice.level ?? (option.kind === "class" ? 1 : ownLevel ?? 1)) : "untracked";
        answered.push({
          key: keyOn(stop, `answered:${option.id}:${choice.key}`), stop, label: choice.label, source: option.name, values: matching.values(option, choice),
          optionId: option.id, choice,
        });
      }
    }
    if (feature && fromOrigin) {
      for (const choice of feature.choices) {
        if (choice.selections.length === 0) continue;
        // With its choice, so Origin names it by the rule its open row followed ("High Elf · Skill proficiency").
        const asked = [...node.choices, ...node.earlierChoices].find(entry => entry.key === choice.key);
        // An ability its spell source never took is asked again below, not answered (P7-origin-R1).
        if (asked && !pcFeatureChoiceAnswered(build, option, feature, asked)) continue;
        answered.push({ key: `origin:answered:${feature.id}:${choice.key}`, stop: "origin", label: asked?.label ?? choice.key, source: feature.name,
          values: choice.selections.map(selection => selection.label), featureId: feature.id, ...(asked ? { choice: asked } : {}) });
      }
    }
    // A feature's manual choice and its spellcasting ability make no plan line; each is open until the feature holds an
    // answer to it, on the feature's stop (P6-N1b: a lineage's ability stays Origin's after Confirm, its spells line or not).
    if (feature) {
      for (const choice of node.choices) {
        if (!(choice.kind === "manual" || isCastingAbilityChoice(choice)) || pcFeatureChoiceAnswered(build, option, feature, choice)) continue;
        const stop = featureStop(feature);
        decisions.push({ kind: "manual", key: keyOn(stop, `choice:${feature.id}:${choice.key}`), stop, label: choice.label, source: option.name, item, choice });
      }
    }
  }

  // Origin's own rows, by the rules the stop draws them with (D17); a held background's or species' choices are lines above.
  decisions.unshift(...openOriginRows(build, catalog.options, entity.abilityScores).map(({ key, label }): OpenDecision => ({ kind: "origin", key: `origin:row:${key}`, stop: "origin", label, row: key })));

  for (const record of records) {
    if (record.hp) continue;
    const stop: StopKey = `level:${record.level}`;
    decisions.push({ kind: "hp", key: `${stop}:hp`, stop, label: "Hit points", record });
  }

  const holes = loading ? [] : records.flatMap((record): StopKey[] => {
    const stop: StopKey = `level:${record.level}`;
    const taken = build.features.some(feature => feature.acquiredAtLevel === record.level);
    return !taken && !linesAt.has(stop) && record.level <= total ? [stop] : [];
  });
  return { decisions, answered, holes, subclassAt, detached, setAside, classLevels, loading, needed: [...needed] };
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
