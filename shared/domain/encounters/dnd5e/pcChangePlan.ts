import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcChange, PcChangeEntity, PcChangeInput, PcChangePlan, PcChangeRemoval } from "shared/DTO/pcSheets/changePlan.js";
import type {
  PcAbility, PcBuild, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcOrigin, PcPoolId, PcSkill, PcSpellId,
} from "shared/DTO/pcSheets/types.js";
import {
  detachRemovedClasses, isPcOriginKind, pcNewBuildOrigin, pcOtherGrants, resolveAcquirePlan, sensePattern, withoutLostPoolLinks, withoutPcBackgroundCustom, withoutPoolLinks, type PcAcquireContext,
} from "./pcAcquire.js";
import { pcTotalLevel } from "./pcLevels.js";
import { calculatePcSheet, PC_SKILL_ABILITIES } from "./pcSheet.js";
import { ABILITY_KEYS } from "./playerCharacter.js";

// ─── Change plans ─────────────────────────────────────────────────────────────
// resolveAcquirePlan says what an option adds; resolveChangePlan says what replacing or taking back an
// earlier answer takes away. It never adds: the caller runs the new option's acquire preview on the
// plan's build and sends one build save. What the player wrote or changed stays and is listed in `keeps`.

const GRANTING = new Set(["progression", "feature", "grant"]);
const CLASS_KINDS = new Set(["class", "subclass", "classFeature", "subclassFeature"]);
/** How deep the features a removed feature granted in turn are followed, as in the client's preview. */
const DEPTH = 6;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const abilityOf = (value: string | undefined): PcAbility | undefined => ABILITY_KEYS.find(key => key === value?.trim().toLowerCase().slice(0, 3));
const modifier = (score: number) => Math.floor((score - 10) / 2);
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The class a removal is limited to; undefined for an answer that belongs to no class. */
type Scope = PcClassId | undefined;
/** A feature belongs to a class's answer when it is linked to that class or to none. Another answer's feature links no class. */
const inScope = (feature: PcFeature, scope: Scope) => scope === undefined ? feature.classId === undefined : feature.classId === undefined || feature.classId === scope;

/** An option whose uses and spell list go with it, unless a feature that stays still holds it. */
interface GoneOption { id: number; scope: Scope; heldAsFeature: boolean }
type FilterChoice = Extract<PcCatalogChoice, { kind: "feat" | "optionalFeature" }>;

interface Draft {
  input: PcChangeInput;
  options: ReadonlyMap<number, PcCatalogOptionDetail>;
  total: number;
  classes: PcClass[];
  build: PcBuild;
  scores: Record<PcAbility, number>;
  hp: number;
  goneFeatures: Set<string>;
  goneOptions: GoneOption[];
  /** Options that went, whose speeds and senses are settled once the build is. */
  goneDetails: PcCatalogOptionDetail[];
  /** The answer the change sets: the new option is not a remaining answer, its acquire runs after the plan. */
  replaced?: Extract<PcChange, { kind: "subclass" | "species" | "background" }>;
  goneSpells: Set<string>;
  gonePools: Set<string>;
  increases: PcChangeRemoval[];
  lastRemoves: PcChangeRemoval[];
  keeps: PcChangeRemoval[];
  touched: Set<number>;
}

/**
 * What replacing or taking back one answer removes and keeps, with the build and entity fields after
 * the removal. Pure. `options` holds the old answer's catalog options and those they reference; other
 * held options it also holds let a +2/+1 split of a background or species be told apart.
 */
export function resolveChangePlan(
  input: PcChangeInput, change: PcChange, options: ReadonlyMap<number, PcCatalogOptionDetail>,
): PcChangePlan {
  const { build } = input;
  const draft: Draft = {
    input, options, total: pcTotalLevel(build), classes: build.classes, build, scores: { ...input.entity.abilityScores }, hp: input.entity.hp,
    goneFeatures: new Set(), goneOptions: [], goneDetails: [], goneSpells: new Set(), gonePools: new Set(), increases: [], lastRemoves: [], keeps: [], touched: new Set(),
  };
  switch (change.kind) {
    case "subclass": {
      draft.replaced = change;
      const entry = build.classes.find(candidate => candidate.id === change.classId);
      if (!entry) return refused(input, "The character has no such class.");
      if (!entry.subclass && !change.to) return refused(input);
      if (entry.subclass) dropSubclass(draft, entry);
      draft.classes = draft.classes.map(candidate => candidate.id === entry.id ? { ...withoutSubclass(candidate), ...(change.to ? { subclass: pcNewBuildOrigin(change.to) } : {}) } : candidate);
      break;
    }
    case "species":
    case "background": {
      const old = build[change.kind];
      if (!old && !change.to) return refused(input);
      draft.replaced = change;
      const next = { ...build };
      delete next[change.kind];
      if (change.to) next[change.kind] = pcNewBuildOrigin(change.to);
      if (change.kind === "species" && next.lineage !== undefined) {
        draft.lastRemoves.push({ what: "lineage", label: next.lineage });
        delete next.lineage;
      }
      draft.build = next;
      if (old && change.kind === "background") dropBackgroundCustom(draft, old);
      if (old) dropOrigin(draft, old, undefined, { training: true });
      break;
    }
    case "removeLevels": {
      const records = build.levels ?? [];
      const first = records[0]?.level;
      if (first === undefined) return refused(input, "No level of this character was recorded, so none can be taken back.");
      if (change.fromLevel < first) return refused(input, `Levels below ${first} were built before level tracking.`);
      if (change.fromLevel > draft.total) return refused(input, `The character is level ${draft.total}.`);
      const gone = records.filter(record => record.level >= change.fromLevel);
      for (const record of gone) {
        loseHitPoints(draft, record.hp);
        draft.lastRemoves.push({ what: "level", id: String(record.level), label: `Level ${record.level}` });
      }
      for (let level = change.fromLevel; level <= draft.total; level++) draft.touched.add(level);
      const lost = new Map<PcClassId, number>();
      gone.forEach(record => lost.set(record.classId, (lost.get(record.classId) ?? 0) + 1));
      // A feature taken at a removed level goes, whichever answer of that level added it.
      for (const feature of build.features) {
        if (feature.acquiredAtLevel !== undefined && feature.acquiredAtLevel >= change.fromLevel
          && (feature.classId === undefined || lost.has(feature.classId))) dropOrHold(draft, feature);
      }
      for (const [classId, count] of lost) lowerClass(draft, classId, count);
      draft.build = { ...draft.build, levels: records.filter(record => record.level < change.fromLevel) };
      break;
    }
    case "class": {
      const records = build.levels ?? [];
      const record = records.find(candidate => candidate.level === change.level);
      if (!record) return refused(input, `Level ${change.level} has no record.`);
      if (!build.classes.some(entry => entry.id === change.toClassId)) return refused(input, "The character has no such class.");
      if (record.classId === change.toClassId) return refused(input);
      if (change.level === 1) return refused(input, "The first level's class is the starting class; it cannot move to another class.");
      lowerClass(draft, record.classId, 1);
      draft.classes = draft.classes.map(entry => entry.id === change.toClassId ? { ...entry, level: entry.level + 1 } : entry);
      // The hit points were rolled on the old class's die: the stop asks for them again.
      loseHitPoints(draft, record.hp);
      if (record.hp) draft.lastRemoves.push({ what: "level", id: String(record.level), label: `Hit points of level ${record.level}` });
      draft.build = { ...draft.build, levels: records.map(entry => entry === record ? { level: entry.level, classId: change.toClassId, spells: [] } : entry) };
      draft.touched.add(change.level);
      records.filter(entry => entry.level > change.level && (entry.classId === record.classId || entry.classId === change.toClassId))
        .forEach(entry => draft.touched.add(entry.level));
      break;
    }
  }
  return settle(draft);
}

// ─── Refusals ─────────────────────────────────────────────────────────────────

const entityOf = (entity: PcChangeInput["entity"]): PcChangeEntity => ({
  abilityScores: entity.abilityScores, speeds: entity.speeds, ...(entity.senses ? { senses: entity.senses } : {}), hp: entity.hp,
});

/** No change. With a reason, the plan's one `keeps` line says why the change was refused. */
const refused = ({ build, entity }: PcChangeInput, reason?: string): PcChangePlan => ({
  build, entity: entityOf(entity), removes: [], keeps: reason ? [{ what: "level", label: reason }] : [], touchedLevels: [],
  drops: { preparedSpellIds: [], spentPoolIds: [] },
});

// ─── Levels ───────────────────────────────────────────────────────────────────

/** A recorded gain of hit points, with Constitution and at least 1, comes off the maximum. A level without one takes nothing. */
function loseHitPoints(draft: Draft, hp: { value: number } | undefined) {
  if (hp) draft.hp -= Math.max(1, hp.value + modifier(draft.input.entity.abilityScores.con));
}

/** The class level at which a class option's subclass arrives. */
function subclassLevel(option: PcCatalogOptionDetail | undefined): number | undefined {
  const granted = option?.references.flatMap(reference => reference.grantsSubclass && reference.level !== undefined ? [reference.level] : []) ?? [];
  return option?.metadata.subclassEntryLevel ?? (granted.length > 0 ? Math.min(...granted) : undefined);
}

/** The class level each record of a class stands for: the last record is the class's level, the ones before count down. */
function classLevelOf(build: PcBuild, entry: PcClass, level: number): number | undefined {
  const records = (build.levels ?? []).filter(record => record.classId === entry.id);
  const at = records.findIndex(record => record.level === level);
  return at < 0 ? undefined : entry.level - (records.length - 1 - at);
}

/** A class loses its top `count` levels: what arrived at them goes, and its subclass when it arrived above them. */
function lowerClass(draft: Draft, classId: PcClassId, count: number) {
  const entry = draft.input.build.classes.find(candidate => candidate.id === classId);
  if (!entry) return;
  const level = entry.level - count;
  const option = entry.origin.catalogId !== undefined ? draft.options.get(entry.origin.catalogId) : undefined;
  // A feature of a class level the class no longer has, also one taken before levels were recorded.
  for (const feature of draft.input.build.features) {
    if (feature.classId === classId && feature.level !== undefined && feature.level > level) dropOrHold(draft, feature);
  }
  if (level <= 0) {
    dropOrigin(draft, entry.origin, classId, { training: false });
    if (entry.subclass) dropSubclass(draft, entry);
    draft.classes = draft.classes.filter(candidate => candidate.id !== classId);
    return;
  }

  let lowered: PcClass = { ...entry, level };
  const left = subtractMarks(draft, entry.origin, option, contextOf(draft, classId), level);
  if (left) lowered = { ...lowered, origin: withApplied(entry.origin, left) };
  const arrives = subclassLevel(option);
  if (entry.subclass && arrives !== undefined && level < arrives) {
    dropSubclass(draft, entry);
    lowered = withoutSubclass(lowered);
  } else if (entry.subclass) {
    const subclass = entry.subclass.catalogId !== undefined ? draft.options.get(entry.subclass.catalogId) : undefined;
    const kept = subtractMarks(draft, entry.subclass, subclass, contextOf(draft, classId), level);
    if (kept) lowered = { ...lowered, subclass: withApplied(entry.subclass, kept) };
    if (subclass) dropSuggestedSpells(draft, classId, subclass, level);
  }
  if (option) dropSuggestedSpells(draft, classId, option, level);
  draft.classes = draft.classes.map(candidate => candidate.id === classId ? lowered : candidate);

  // A use whose table starts above the new level, as the acquire plan leaves it out until then.
  for (const pool of draft.input.build.pools) {
    const { scaling } = pool;
    if (pool.resourceKey !== undefined && scaling?.kind === "table" && scaling.by === "classLevel" && scaling.classId === classId
      && scaling.table[Math.min(level, scaling.table.length) - 1] === 0) draft.gonePools.add(pool.id);
  }
}

function withApplied<T extends PcOrigin>(origin: T, applied: string[]): T {
  const next: T = { ...origin, applied };
  if (applied.length === 0) delete next.applied;
  return next;
}

/** A subclass link's casting block is the subclass's while it links the catalog, so it goes with it. */
function withoutSubclass(entry: PcClass): PcClass {
  const next = { ...entry };
  delete next.subclass;
  if (entry.subclass?.catalogId !== undefined && entry.rules && "subclassSpellcasting" in entry.rules) {
    const rules = { ...entry.rules };
    delete rules.subclassSpellcasting;
    next.rules = rules;
  }
  return next;
}

function dropSubclass(draft: Draft, entry: PcClass) {
  if (!entry.subclass) return;
  dropOrigin(draft, entry.subclass, entry.id, { training: true });
  const arrives = subclassLevel(entry.origin.catalogId !== undefined ? draft.options.get(entry.origin.catalogId) : undefined);
  const record = (draft.input.build.levels ?? []).find(candidate => candidate.classId === entry.id && classLevelOf(draft.input.build, entry, candidate.level) === arrives);
  if (record) draft.touched.add(record.level);
}

// ─── Origins and features ─────────────────────────────────────────────────────

const contextOf = (draft: Draft, classId?: PcClassId, featureId?: PcFeature["id"]): PcAcquireContext => ({
  build: draft.input.build, entity: draft.input.entity, characterLevel: draft.total,
  ...(classId !== undefined ? { classId } : {}), ...(featureId !== undefined ? { featureId } : {}),
});

/** The level up to which an option's references were reached: its class's level for a class option, else the character's. */
function reachedLevel(draft: Draft, option: PcCatalogOptionDetail, scope: Scope): number {
  const entry = scope !== undefined && CLASS_KINDS.has(option.kind) ? draft.input.build.classes.find(candidate => candidate.id === scope) : undefined;
  return entry?.level ?? draft.total;
}

/** How many copies of each option an option grants directly, as its acquire plan adds them. */
function grantedCopies(draft: Draft, option: PcCatalogOptionDetail, scope: Scope): Map<number, number> {
  const limit = reachedLevel(draft, option, scope);
  const offered = new Set(option.choices.flatMap(choice => "options" in choice ? choice.options.map(target => target.id) : []));
  const copies = new Map<number, number>();
  const count = (id: number) => copies.set(id, (copies.get(id) ?? 0) + 1);
  for (const reference of option.references) {
    if (!GRANTING.has(reference.relation) || offered.has(reference.option.id)) continue;
    const level = reference.level ?? (reference.relation === "grant" ? undefined : reference.option.level);
    if (level === undefined || level <= limit) count(reference.option.id);
  }
  // A class, species or background keeps no answers: each pick from a list became a feature.
  if (isPcOriginKind(option.kind)) offered.forEach(count);
  return copies;
}

/**
 * A replaced background's custom parts go with it, all of them: the increases, the skills and tools (unlike
 * standard ones, the build says these are the background's; one another held source also gives stays), and
 * the feat that stood in for its own.
 */
function dropBackgroundCustom(draft: Draft, old: PcOrigin) {
  const { custom } = old;
  if (!custom) return;
  const { entity } = draft.input;
  const cleared = withoutPcBackgroundCustom(draft.input.build, { abilityScores: draft.scores, speeds: entity.speeds, ...(entity.senses ? { senses: entity.senses } : {}) },
    pcOtherGrants(draft.input.build, draft.options));
  draft.scores = { ...cleared.entity.abilityScores };
  for (const { ability, amount } of custom.abilities ?? []) {
    draft.increases.push({ what: "abilityIncrease", id: `custom.${ability}`, label: `${old.name}: ${ability.toUpperCase()} +${amount}` });
  }
  draft.build = { ...draft.build, skills: cleared.build.skills, training: cleared.build.training };
  for (const label of [...custom.skills ?? [], ...custom.tools ?? []]) draft.lastRemoves.push({ what: "training", label: titleCase(label) });
  const feat = custom.feat === undefined ? undefined : draft.input.build.features.find(feature => feature.id === custom.feat);
  if (feat) dropOrHold(draft, feat);
}

/**
 * An answer's own things go: its ability increases, the features its option granted (the player's own
 * text and features stay), the spells it added to its class's list, and its uses and spell lists.
 */
function dropOrigin(draft: Draft, origin: PcOrigin, scope: Scope, { training }: { training: boolean }) {
  const option = origin.catalogId !== undefined ? draft.options.get(origin.catalogId) : undefined;
  subtractMarks(draft, origin, option, contextOf(draft, scope));
  if (origin.catalogId !== undefined) draft.goneOptions.push({ id: origin.catalogId, scope, heldAsFeature: false });
  if (option) {
    draft.goneDetails.push(option);
    dropCopies(draft, grantedCopies(draft, option, scope), scope, 0);
    if (scope !== undefined) dropSuggestedSpells(draft, scope, option);
    else holdFilteredPicks(draft, origin, option);
    if (training) keepTraining(draft, option);
  }
  // A feature the player typed under this answer's name, or one of its features' names.
  const names = [origin.name, ...[...(option ? grantedCopies(draft, option, scope).keys() : [])].map(id => draft.options.get(id)?.name ?? "")];
  for (const feature of draft.input.build.features) {
    if (feature.source.catalogId === undefined && inScope(feature, scope) && names.some(name => name && same(name, feature.source.name))) hold(draft, feature, "custom");
  }
}

/**
 * Takes the copies an answer granted. For a class's answer, those linked to the class first, then the
 * latest. Another answer grants its copies with no level and no picks, so a copy the player took at a
 * level never goes in its place; the copy without picks goes first, then the latest.
 */
function dropCopies(draft: Draft, copies: ReadonlyMap<number, number>, scope: Scope, depth: number) {
  const rank = ({ feature, index }: { feature: PcFeature; index: number }) => scope !== undefined
    ? [Number(feature.classId === scope), index]
    : [Number(feature.choices.length === 0), index];
  for (const [id, count] of copies) {
    const candidates = draft.input.build.features
      .map((feature, index) => ({ feature, index }))
      .filter(({ feature }) => feature.source.catalogId === id && inScope(feature, scope) && !draft.goneFeatures.has(feature.id) && !isHeld(draft, feature)
        && (scope !== undefined || feature.acquiredAtLevel === undefined))
      .sort((a, b) => {
        const [first, second] = [rank(a), rank(b)];
        return second[0] - first[0] || second[1] - first[1];
      });
    candidates.slice(0, count).forEach(({ feature }) => dropOrHold(draft, feature, depth));
  }
}

/**
 * A feat picked through a filtered choice of a species or background: the build does not say which answer
 * gave it, so it is never removed by guess. Each candidate (a feat with no class link and no level, that the
 * filter matches as far as `options` tell, and that no other origin of the build grants) stays, listed.
 */
function holdFilteredPicks(draft: Draft, origin: PcOrigin, option: PcCatalogOptionDetail) {
  const choices = option.choices.filter((choice): choice is FilterChoice => choice.kind === "feat" || choice.kind === "optionalFeature");
  if (choices.length === 0) return;
  const { build } = draft.input;
  const others = new Map<number, number>();
  for (const other of [build.species, build.background]) {
    const held = other && other !== origin && other.catalogId !== undefined ? draft.options.get(other.catalogId) : undefined;
    if (held) grantedCopies(draft, held, undefined).forEach((count, id) => others.set(id, (others.get(id) ?? 0) + count));
  }
  const matches = (feature: PcFeature, catalogId: number) => {
    const known = draft.options.get(catalogId);
    return choices.some(({ kind, filter }) => known
      ? known.kind === kind && (known.families ?? []).some(family => filter.families.some(wanted => same(family, wanted)))
        && (!filter.sources?.length || filter.sources.some(source => same(source, known.source)))
      : kind === "feat" && feature.category === "feat");
  };
  for (const feature of build.features) {
    const { catalogId } = feature.source;
    if (catalogId === undefined || feature.classId !== undefined || feature.acquiredAtLevel !== undefined
      || draft.goneFeatures.has(feature.id) || isHeld(draft, feature) || !matches(feature, catalogId)) continue;
    const granted = others.get(catalogId) ?? 0;
    if (granted > 0) others.set(catalogId, granted - 1);
    else hold(draft, feature, "unattributed");
  }
}

const isHeld = (draft: Draft, feature: PcFeature) => draft.keeps.some(entry => entry.what === "feature" && entry.id === feature.id);

function hold(draft: Draft, feature: PcFeature, kept: NonNullable<PcChangeRemoval["kept"]>) {
  if (isHeld(draft, feature) || draft.goneFeatures.has(feature.id)) return;
  draft.keeps.push({ what: "feature", id: feature.id, label: feature.name, kept });
  if (feature.acquiredAtLevel !== undefined) draft.touched.add(feature.acquiredAtLevel);
}

/** A feature goes with what it brought, unless the player wrote it or changed its text. */
function dropOrHold(draft: Draft, feature: PcFeature, depth = 0) {
  if (draft.goneFeatures.has(feature.id) || isHeld(draft, feature)) return;
  if (feature.source.catalogId === undefined) return hold(draft, feature, "custom");
  if (feature.sourceParagraphs) return hold(draft, feature, "customText");
  draft.goneFeatures.add(feature.id);
  if (feature.acquiredAtLevel !== undefined) draft.touched.add(feature.acquiredAtLevel);
  draft.goneOptions.push({ id: feature.source.catalogId, scope: feature.classId, heldAsFeature: true });
  const option = draft.options.get(feature.source.catalogId);
  subtractMarks(draft, feature.source, option, contextOf(draft, feature.classId, feature.id), undefined, feature.name);
  if (!option) return;
  draft.goneDetails.push(option);
  if (feature.classId !== undefined) dropSuggestedSpells(draft, feature.classId, option);
  if (depth < DEPTH) dropCopies(draft, grantedCopies(draft, option, feature.classId), feature.classId, depth + 1);
}

/**
 * Spells an option added to its class's own list go when the option suggests them; with `aboveLevel`,
 * only those it suggests above that class level. A spell the player put on the list (`preparable`) stays,
 * and so does one the class itself suggests at a level it still has.
 */
function dropSuggestedSpells(draft: Draft, classId: PcClassId, option: PcCatalogOptionDetail, aboveLevel?: number) {
  const entry = draft.input.build.classes.find(candidate => candidate.id === classId);
  if (!entry) return;
  const classOption = entry.origin.catalogId !== undefined && entry.origin.catalogId !== option.id ? draft.options.get(entry.origin.catalogId) : undefined;
  const classLevel = aboveLevel ?? entry.level;
  const suggestions = (from: PcCatalogOptionDetail | undefined, spell: { name: string; source?: string }) => (from?.metadata.spellSuggestions ?? [])
    .filter(suggestion => suggestion.mode !== "expanded" && same(suggestion.name, spell.name) && (!spell.source || same(suggestion.source, spell.source)));
  const goes = (level: number | undefined) => aboveLevel === undefined || (level !== undefined && level > aboveLevel);
  for (const source of draft.input.build.spellSources) {
    if (source.classId !== classId) continue;
    for (const spell of source.spells) {
      if (spell.availability === "preparable") continue;
      const own = suggestions(option, spell);
      const byClass = suggestions(classOption, spell).some(suggestion => suggestion.level === undefined || suggestion.level <= classLevel);
      if (own.length > 0 && own.every(suggestion => goes(suggestion.level)) && !byClass) draft.goneSpells.add(spell.id);
    }
  }
}

/** The proficiencies an answer names stay: another answer can give the same one, and the build does not say which did. */
function keepTraining(draft: Draft, option: PcCatalogOptionDetail) {
  const { build } = draft.input;
  const lists = { armor: "armor", weapon: "weapons", tool: "tools", language: "languages" } as const;
  for (const { kind, value, label } of option.metadata.proficiencies ?? []) {
    if (kind === "save") continue;
    const skill = (Object.keys(PC_SKILL_ABILITIES) as PcSkill[]).find(key => same(key, value));
    const holds = kind === "skill"
      ? skill !== undefined && ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? "")
      : build.training[lists[kind]].some(known => same(known, label));
    if (holds) draft.keeps.push({ what: "training", label });
  }
}

// ─── Ability increases ────────────────────────────────────────────────────────

interface Increase { ability: PcAbility; amount: number; level?: number; label: string }

/** `choice.<key>.<ability>` → key and ability. */
function choiceMark(mark: string): { key: string; ability: PcAbility } | undefined {
  if (!mark.startsWith("choice.")) return undefined;
  const at = mark.lastIndexOf(".");
  const ability = abilityOf(mark.slice(at + 1));
  return ability && at > 7 ? { key: mark.slice(7, at), ability } : undefined;
}

/**
 * The increases behind an origin's marks, as its option's plan names them now. A class, species or
 * background keeps no answers, so they are read back from the marks; a weighted split only when one
 * weighting fits.
 */
function namedIncreases(draft: Draft, origin: PcOrigin, option: PcCatalogOptionDetail, context: PcAcquireContext, weighted: boolean): Map<string, Increase> {
  const marks = origin.applied ?? [];
  let selections: PcFeatureChoice[] | undefined;
  if (isPcOriginKind(option.kind)) {
    selections = [];
    for (const choice of option.choices) {
      if (choice.kind !== "ability" && choice.kind !== "weightedAbility") continue;
      const abilities = marks.flatMap(mark => {
        const parsed = choiceMark(mark);
        return parsed?.key === choice.key ? [parsed.ability] : [];
      });
      const values = abilities.flatMap(ability => choice.values.filter(value => abilityOf(value.value) === ability).slice(0, 1));
      if (abilities.length === 0 || values.length !== abilities.length) continue;
      const weights = choice.kind === "weightedAbility" ? weighted ? weightsOf(draft, choice, abilities) : undefined : [];
      if (!weights) continue;
      selections.push({ key: choice.key, selections: values.map((value, index) => ({
        key: value.value, label: value.label, ...(weights[index] !== undefined ? { weight: weights[index] } : {}),
      })) });
    }
  }
  const named = new Map<string, Increase>();
  for (const line of resolveAcquirePlan(option, { ...context, ...(selections ? { selections } : {}) }).lines) {
    if (line.apply?.kind === "abilityIncrease" && marks.includes(line.apply.mark)) {
      named.set(line.apply.mark, { ability: line.apply.ability, amount: line.apply.amount, level: line.level, label: line.label });
    }
  }
  return named;
}

/** Every increase the build's answers can name without guessing a weighted split. */
function knownIncreases(draft: Draft): Map<PcAbility, number> {
  const { build } = draft.input;
  const holders: { origin: PcOrigin; context: PcAcquireContext }[] = [
    ...build.classes.flatMap(entry => [entry.origin, ...(entry.subclass ? [entry.subclass] : [])].map(origin => ({ origin, context: contextOf(draft, entry.id) }))),
    ...[build.species, build.background].filter(origin => origin !== undefined).map(origin => ({ origin, context: contextOf(draft) })),
    ...build.features.map(feature => ({ origin: feature.source, context: contextOf(draft, feature.classId, feature.id) })),
  ];
  const sums = new Map<PcAbility, number>();
  for (const { origin, context } of holders) {
    const option = origin.catalogId !== undefined && origin.applied?.length ? draft.options.get(origin.catalogId) : undefined;
    if (!option) continue;
    namedIncreases(draft, origin, option, context, false).forEach(({ ability, amount }) => sums.set(ability, (sums.get(ability) ?? 0) + amount));
  }
  return sums;
}

function permutations(weights: readonly number[]): number[][] {
  if (weights.length <= 1) return [[...weights]];
  return weights.flatMap((weight, index) => permutations([...weights.slice(0, index), ...weights.slice(index + 1)]).map(rest => [weight, ...rest]));
}

/**
 * The weights of a weighted pick, read from the scores: each ability's rise above its base, less the
 * increases other answers name, must cover its weight. Undefined when no single weighting fits.
 */
function weightsOf(draft: Draft, choice: Extract<PcCatalogChoice, { kind: "weightedAbility" }>, abilities: PcAbility[]): number[] | undefined {
  const base = draft.input.build.originScores?.base;
  const known = base ? knownIncreases(draft) : new Map<PcAbility, number>();
  const fitsScores = (weights: number[]) => !base || weights.every((weight, index) =>
    weight <= draft.input.entity.abilityScores[abilities[index]] - base[abilities[index]] - (known.get(abilities[index]) ?? 0));
  const fits = new Map<string, number[]>();
  for (const distribution of choice.distributions.filter(entry => entry.length === abilities.length)) {
    for (const weights of permutations(distribution)) if (fitsScores(weights)) fits.set(weights.join(","), weights);
  }
  return fits.size === 1 ? [...fits.values()][0] : undefined;
}

/**
 * Subtracts the increases an origin's marks stand for, never below the base score (or the score
 * itself when it is already lower). With `aboveLevel`, only those arriving above that class level, and
 * the marks left are returned. Otherwise a mark the plan cannot name is kept and listed.
 */
function subtractMarks(
  draft: Draft, origin: PcOrigin, option: PcCatalogOptionDetail | undefined, context: PcAcquireContext, aboveLevel?: number, name = origin.name,
): string[] | undefined {
  const marks = origin.applied ?? [];
  if (marks.length === 0) return undefined;
  const named = option ? namedIncreases(draft, origin, option, context, true) : new Map<string, Increase>();
  const left: string[] = [];
  for (const mark of marks) {
    const increase = named.get(mark);
    if (aboveLevel !== undefined && (increase?.level === undefined || increase.level <= aboveLevel)) {
      left.push(mark);
      continue;
    }
    if (!increase) {
      const ability = choiceMark(mark)?.ability ?? abilityOf(mark.replace(/^fixed\./, ""));
      draft.keeps.push({ what: "abilityIncrease", id: mark, label: `${name}: ${ability ? `${ability.toUpperCase()} increase` : mark}` });
      continue;
    }
    const score = draft.scores[increase.ability];
    const floor = Math.min(draft.input.build.originScores?.base[increase.ability] ?? 1, score);
    draft.scores[increase.ability] = Math.min(30, Math.max(1, floor, score - increase.amount));
    draft.increases.push({ what: "abilityIncrease", id: mark, label: `${name}: ${increase.label}` });
  }
  return aboveLevel !== undefined && left.length !== marks.length ? left : undefined;
}

// ─── Settling the build ───────────────────────────────────────────────────────

function settle(draft: Draft): PcChangePlan {
  const { input } = draft;
  const before = input.build;
  const features = draft.build.features.filter(feature => !draft.goneFeatures.has(feature.id));
  const stillHeld = (gone: GoneOption) => gone.heldAsFeature && features.some(feature => feature.source.catalogId === gone.id && inScope(feature, gone.scope));
  const goneWith = (catalogId: number | undefined, linked: PcClassId | undefined) => draft.goneOptions
    .some(gone => gone.id === catalogId && (linked === undefined || linked === gone.scope) && !stillHeld(gone));

  const pools = draft.build.pools.filter(pool => {
    if (draft.gonePools.has(pool.id)) return false;
    if (pool.resourceKey === undefined || !goneWith(pool.source.catalogId, pool.scaling?.classId)) return true;
    if (pool.scaling) return false;
    draft.keeps.push({ what: "pool", id: pool.id, label: pool.label, kept: "custom" });
    return true;
  });
  const spellSources = draft.build.spellSources
    .filter(source => source.featureId !== undefined ? !draft.goneFeatures.has(source.featureId) : !goneWith(source.origin.catalogId, source.classId))
    .map(source => source.spells.some(spell => draft.goneSpells.has(spell.id)) ? { ...source, spells: source.spells.filter(spell => !draft.goneSpells.has(spell.id)) } : source);

  let build: PcBuild = { ...draft.build, classes: draft.classes, features, pools, spellSources };
  if (build.levels?.length === 0) delete build.levels;
  if (build.startingClassId !== undefined && !build.classes.some(entry => entry.id === build.startingClassId)) delete build.startingClassId;
  const keptPools = new Set(pools.map(pool => pool.id));
  build = withoutPoolLinks(build, new Set(before.pools.filter(pool => !keptPools.has(pool.id)).map(pool => pool.id)));
  build = withoutLostPoolLinks(before, detachRemovedClasses(before, build, input.entity));
  build = { ...build, attacks: settledAttacks(draft, build) };

  const movement = settledMovement(draft, build);
  const entity: PcChangeEntity = { ...entityOf(input.entity), ...movement.entity, abilityScores: draft.scores, hp: draft.hp };
  const ids = <T extends { id: string }>(list: readonly T[]) => new Set(list.map(entry => entry.id));
  const spellsOf = (of: PcBuild) => of.spellSources.flatMap(source => source.spells);
  const [featureIds, poolIds, sourceIds, spellIds] = [ids(build.features), ids(build.pools), ids(build.spellSources), ids(spellsOf(build))];
  const removes: PcChangeRemoval[] = [
    ...before.features.filter(entry => !featureIds.has(entry.id)).map(entry => ({ what: "feature" as const, id: entry.id, label: entry.name })),
    ...before.pools.filter(entry => !poolIds.has(entry.id)).map(entry => ({ what: "pool" as const, id: entry.id, label: entry.label })),
    ...before.spellSources.filter(entry => !sourceIds.has(entry.id)).map(entry => ({ what: "spellSource" as const, id: entry.id, label: entry.origin.name })),
    ...spellsOf(before).filter(entry => !spellIds.has(entry.id)).map(entry => ({ what: "spell" as const, id: entry.id, label: entry.name })),
    ...draft.increases, ...movement.removes, ...draft.lastRemoves,
  ];

  // Play state is not this plan's to write: it names what the change leaves without meaning.
  const poolsOf = (of: PcBuild, scores: PcChangeEntity["abilityScores"]) =>
    new Set(calculatePcSheet({ ...input.entity, abilityScores: scores }, of, input.play).pools.map(pool => pool.id));
  const [poolsBefore, poolsAfter] = [poolsOf(before, input.entity.abilityScores), poolsOf(build, draft.scores)];
  const spellsBefore = ids(spellsOf(before));
  const drops = {
    preparedSpellIds: input.play.preparedSpellIds.filter((id: PcSpellId) => spellsBefore.has(id) && !spellIds.has(id)),
    spentPoolIds: (Object.keys(input.play.spent) as PcPoolId[]).filter(id => (input.play.spent[id] ?? 0) > 0 && poolsBefore.has(id) && !poolsAfter.has(id)),
  };
  return { build, entity, removes, keeps: draft.keeps, touchedLevels: [...draft.touched].sort((a, b) => a - b), drops };
}

/**
 * What the answers that stay say about speeds and senses: the modes and senses they name. Undefined when
 * one of them is not in `options`, so it could name anything.
 */
function remainingMovement(draft: Draft, build: PcBuild): { speeds: Set<string>; senses: Set<string> } | undefined {
  const { replaced } = draft;
  const held = [
    ...build.classes.flatMap(entry => [entry.origin, ...(entry.subclass && !(replaced?.kind === "subclass" && replaced.classId === entry.id) ? [entry.subclass] : [])]),
    ...(["species", "background"] as const).flatMap(kind => build[kind] && replaced?.kind !== kind ? [build[kind]] : []),
    ...build.features.map(feature => feature.source),
  ];
  const named = { speeds: new Set<string>(), senses: new Set<string>() };
  for (const { catalogId } of held) {
    if (catalogId === undefined) continue;
    const option = draft.options.get(catalogId);
    if (!option) return undefined;
    Object.keys(option.metadata.speeds ?? {}).forEach(mode => named.speeds.add(mode.toLowerCase()));
    Object.keys(option.metadata.senses ?? {}).forEach(sense => named.senses.add(sense.toLowerCase()));
  }
  return named;
}

/**
 * The speeds and senses of the options that went. A sense, or a speed other than walking, at the distance
 * the option gave and that no remaining answer names goes. Any other, and the walking speed, stays, listed.
 */
function settledMovement(draft: Draft, build: PcBuild): { entity: Pick<PcChangeEntity, "speeds" | "senses">; removes: PcChangeRemoval[] } {
  const { entity } = draft.input;
  const speeds = { ...entity.speeds };
  let senses = entity.senses;
  const removes: PcChangeRemoval[] = [];
  const remaining = draft.goneDetails.some(option => option.metadata.speeds || option.metadata.senses) ? remainingMovement(draft, build) : undefined;
  const seen = new Set<string>();
  const settle = (what: "speed" | "sense", key: string, current: number, given: number, named: Set<string> | undefined, remove: () => void) => {
    if (seen.has(`${what}:${key}`)) return;
    seen.add(`${what}:${key}`);
    const label = what === "speed" ? `${titleCase(key)} speed ${current} ft.` : `${titleCase(key)} ${current} ft.`;
    const goes = current === given && named !== undefined && !named.has(key.toLowerCase()) && (what === "sense" || key !== "walk");
    if (!goes) return draft.keeps.push({ what, id: key, label });
    remove();
    removes.push({ what, id: key, label });
  };
  for (const option of draft.goneDetails) {
    for (const [mode, distance] of Object.entries(option.metadata.speeds ?? {})) {
      const current = speeds[mode];
      if (current !== undefined) settle("speed", mode, current, distance, remaining?.speeds, () => delete speeds[mode]);
    }
    for (const [sense, distance] of Object.entries(option.metadata.senses ?? {})) {
      const text = senses?.find(entry => sensePattern(sense).test(entry));
      const current = text === undefined ? undefined : Number(sensePattern(sense).exec(text)?.[1]);
      if (current !== undefined) settle("sense", sense, current, distance, remaining?.senses, () => senses = senses?.filter(entry => entry !== text));
    }
  }
  return { entity: { speeds, ...(senses ? { senses } : {}) }, removes };
}

/** The player's attacks stay. One drawn with a removed feature loses the link; one rolled with a removed spell keeps its name as text. */
function settledAttacks(draft: Draft, build: PcBuild): PcBuild["attacks"] {
  const features = new Set(build.features.map(feature => feature.id));
  const spells = new Set(build.spellSources.flatMap(source => source.spells.map(spell => `${source.id}/${spell.id}`)));
  const spellName = (spellId: string) => draft.input.build.spellSources.flatMap(source => source.spells).find(spell => spell.id === spellId)?.name ?? "";
  return build.attacks.map(attack => {
    let next = attack;
    if (attack.featureId !== undefined && !features.has(attack.featureId)) {
      next = { ...next };
      delete next.featureId;
    }
    const { roll } = attack;
    if (roll.kind === "spell" && !spells.has(`${roll.sourceId}/${roll.spellId}`)) next = { ...next, roll: { kind: "manual", text: spellName(roll.spellId) } };
    if (next !== attack) draft.keeps.push({ what: "attack", id: attack.id, label: attack.name, kept: "custom" });
    return next;
  });
}
