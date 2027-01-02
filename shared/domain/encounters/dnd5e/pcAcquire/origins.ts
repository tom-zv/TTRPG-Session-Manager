import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail, PcCatalogOptionIdentity, PcCatalogSection } from "shared/DTO/pcCatalog/types.js";
import { importedAsWords, parseRichTextBlocks, stripInlineTags } from "../../../dnd5e/richText.js";
import type { PcAbility, PcAcquireEntity, PcBuild, PcSkill, PcBuildOrigin, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureChoiceSelection, PcFeatureId, PcOrigin, PcOriginCustom, PcOriginRef, PcSheet } from "shared/DTO/pcSheets/types.js";
import { ABILITY_KEYS } from "../playerCharacter.js";
import { PC_CAPPED_MARK } from "./marks.js";
import { pcUnarmedDieFollowsClass } from "../pcUnarmedRules.js";
import { pcValueFollowsClass } from "../pcFeatureValueMarks.js";
import { isOptionalMonkRule, pcMonk } from "../pcMonk/grants.js";
import { byClassLevel } from "shared/domain/dnd5e/statChange.js";

// ─── Origins ──────────────────────────────────────────────────────────────────

/** The feature category a catalog kind is filed under on the sheet. */
export const PC_KIND_CATEGORY: Record<PcCatalogKind, PcFeature["category"]> = {
  class: "class", subclass: "subclass", classFeature: "class", subclassFeature: "subclass", species: "species",
  lineage: "species", background: "background", feat: "feat", optionalFeature: "class",
};

export const pcCatalogOrigin = (option: PcCatalogOptionDetail): PcOrigin => ({
  name: option.name, book: option.source, ...(option.page !== undefined ? { page: option.page } : {}), catalogId: option.id,
  ...(option.revision !== undefined ? { catalogRevision: option.revision } : {}),
});

/**
 * Whether two origins read the same. A viewer who cannot see an entry gets its text without the link, and the save
 * keeps the link only while all of that text comes back.
 */
export const pcSameOriginText = (a: PcOrigin, b: PcOrigin): boolean => a.name === b.name && a.book === b.book && a.page === b.page;

/** A class, subclass, species or background newly linked to an option: it has answered none of its choices yet. */
export const pcBuildOrigin = (option: PcCatalogOptionDetail): PcBuildOrigin => ({ ...pcCatalogOrigin(option), catalogId: option.id, choices: [] });

/** An origin placed on the build in place of another: linked, it starts with no answers; typed, it has none. */
export function pcNewBuildOrigin(origin: PcOrigin): PcBuildOrigin {
  const { catalogId, ...rest } = origin;
  delete rest.choices;
  return catalogId === undefined ? rest : { ...rest, catalogId, choices: [] };
}

/**
 * A section as one rich text: its title run into the first paragraph, or above it when the text opens on a
 * list, a table or a lead-in of its own. `bold` marks the title as a lead-in.
 */
export function pcSectionText({ title, text }: PcCatalogSection, bold = false): string {
  if (!title) return text;
  const lead = bold ? `**${title}.**` : `${title}.`;
  const [first] = parseRichTextBlocks(text);
  const opensBlock = first !== undefined && (first.type !== "paragraph" || first.lead !== undefined);
  return `${lead}${opensBlock ? "\n\n" : " "}${text}`;
}

/** The paragraphs a character keeps of an option it acquires. */
export const pcCatalogParagraphs = (option: Pick<PcCatalogOptionDetail, "sections">): string[] =>
  option.sections.map(section => pcSectionText(section));

/**
 * Whether a feature's text is the one acquired from its option: each paragraph as it was acquired, as the feature editor
 * shows it, or its bare words. A copy from before the import wrote links holds the words only.
 */
export const pcIsAcquiredText = (paragraphs: readonly string[], acquired: readonly string[]): boolean =>
  paragraphs.length === acquired.length && paragraphs.every((text, at) =>
    text === acquired[at] || text === importedAsWords(acquired[at]) || text === stripInlineTags(acquired[at]));

export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const replaceWhere = <T>(list: T[], matches: (entry: T) => boolean, update: (entry: T) => T): T[] =>
  list.map(entry => matches(entry) ? update(entry) : entry);

/** Every origin of a build that can link the catalog. */
export function pcBuildOrigins(build: PcBuild): { ref: PcOriginRef; origin: PcOrigin }[] {
  return [
    ...build.classes.flatMap(entry => [
      { ref: `class:${entry.id}` as const, origin: entry.origin },
      ...(entry.subclass ? [{ ref: `subclass:${entry.id}` as const, origin: entry.subclass }] : []),
    ]),
    ...(build.species ? [{ ref: "species" as const, origin: build.species }] : []),
    ...(build.background ? [{ ref: "background" as const, origin: build.background }] : []),
    ...build.features.map(feature => ({ ref: `feature:${feature.id}` as const, origin: feature.source })),
    ...build.spellSources.map(source => ({ ref: `spellSource:${source.id}` as const, origin: source.origin })),
    ...build.pools.map(pool => ({ ref: `pool:${pool.id}` as const, origin: pool.source })),
  ];
}

export const pcOriginAt = (build: PcBuild, ref: PcOriginRef): PcOrigin | undefined =>
  pcBuildOrigins(build).find(entry => entry.ref === ref)?.origin;

/** An origin reference's kind and local ID, which can contain colons itself. */
export function parsePcOriginRef(ref: string): { kind: string; id: string } {
  const at = ref.indexOf(":");
  return at < 0 ? { kind: ref, id: "" } : { kind: ref.slice(0, at), id: ref.slice(at + 1) };
}

export function updateOwnerOrigin(build: PcBuild, ref: PcOriginRef, update: <T extends PcOrigin>(origin: T) => T): PcBuild {
  const { kind, id } = parsePcOriginRef(ref);
  switch (kind) {
    case "class": return { ...build, classes: replaceWhere(build.classes, entry => entry.id === id, entry => ({ ...entry, origin: update(entry.origin) })) };
    case "subclass": return { ...build, classes: replaceWhere(build.classes, entry => entry.id === id,
      entry => entry.subclass ? { ...entry, subclass: update(entry.subclass) } : entry) };
    case "species": return build.species ? { ...build, species: update(build.species) } : build;
    case "background": return build.background ? { ...build, background: update(build.background) } : build;
    default: return { ...build, features: replaceWhere(build.features, feature => feature.id === id,
      feature => ({ ...feature, source: update(feature.source) })) };
  }
}

/** Whether a reference names one of the build's own origins: a class, subclass, species or background (they hold `choices`). */
export const isPcBuildOriginRef = (ref: string | undefined): ref is PcOriginRef =>
  ref === "species" || ref === "background" || ref?.startsWith("class:") === true || ref?.startsWith("subclass:") === true;

/**
 * The build with answers stored on the class, subclass, species or background they answer (10-r7): each replaces the
 * stored answer to the same choice key, the rest stay. Any other reference stores nothing here.
 */
export function pcWithOriginAnswers(build: PcBuild, ref: PcOriginRef, answers: readonly PcFeatureChoice[]): PcBuild {
  if (!isPcBuildOriginRef(ref) || answers.length === 0) return build;
  return updateOwnerOrigin(build, ref, origin => ({
    ...origin, choices: [...new Map([...origin.choices ?? [], ...answers].map(choice => [choice.key, choice])).values()],
  }));
}

/** The build with these answers of a class, subclass, species or background gone, and their `choice.<key>.` marks. */
export function pcWithoutOriginAnswers(build: PcBuild, ref: PcOriginRef, keys: ReadonlySet<string>): PcBuild {
  if (!isPcBuildOriginRef(ref) || keys.size === 0) return build;
  return updateOwnerOrigin(build, ref, origin => {
    const kept = { ...origin, applied: (origin.applied ?? []).filter(mark => !markOf(mark, keys)) };
    if ("choices" in origin && Array.isArray(origin.choices)) Object.assign(kept, { choices: origin.choices.filter(answer => !keys.has(answer.key)) });
    if (kept.applied.length === 0) delete (kept as PcOrigin).applied;
    return kept;
  });
}

export interface PcAcquireContext {
  build: PcBuild;
  /** Shows which speeds and senses the character already has. */
  entity?: PcAcquireEntity;
  classId?: PcClassId;
  /** Defaults to the class's level in `build`. */
  classLevel?: number;
  characterLevel: number;
  /** The feature that holds the option, for one that can be taken twice. Defaults to the last one. */
  featureId?: PcFeatureId;
  /** Answers by choice key. Defaults to the holding feature's. */
  selections?: PcFeatureChoice[];
  /**
   * The answers are ones the character already took, re-read for what they gave (a change plan): a value they made
   * held is not judged ineligible again (02). Without it every pick is judged before it is taken.
   */
  answered?: boolean;
  /**
   * The owner's saved answers, given by the client's preview only. A substitute whose picks are exactly the saved ones,
   * all made, is read again for what it gave: the training it gave itself does not rule it out. Other picks are judged.
   */
  saved?: readonly PcFeatureChoice[];
  /** The owner's saved answers, as the server holds them: an `upgrade` pick among them is read as it was taken, not judged again. */
  persisted?: readonly PcFeatureChoice[];
  /**
   * Other options the plan reads: the held feats of Potent Dragonmark, a species' lineages, and for a species or lineage
   * both origins and the starting class (`pcOriginPackageIds`). Without those, its increases are offered as printed.
   * A feature's family picks (`pcFamilyPickIds`) too: one that is missing here is hidden or unread, and makes no line.
   */
  options?: ReadonlyMap<number, PcCatalogOptionDetail>;
  /**
   * The species' chosen lineage and the ones picked in it, given by the client's preview when one below the species is only
   * drafted. Defaults to the ones the build holds (`pcSpeciesLineageIds`).
   */
  lineages?: readonly number[];
  /** The sheet read's `leftOutClassFeatures`. */
  leftOut?: PcSheet["leftOutClassFeatures"];
  /** The save takes this option: the stored build did not hold its owner with it. A substitute is then asked of a held primary. */
  taking?: boolean;
  /** Skills a held option's fixed grant has doubled (`pcDoubledSkills`): an Expertise choice does not offer them again. */
  doubled?: ReadonlySet<PcSkill>;
}

export const CLASS_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "classFeature", "subclassFeature"];
/** The level an origin's links are reached by: its class's for a class feature or subclass, else the character's. */
export function pcReachedLevel(build: PcBuild, ref: PcOriginRef, kind: PcCatalogKind): number {
  const { kind: origin, id } = parsePcOriginRef(ref);
  const classId = origin === "class" || origin === "subclass" ? id : origin === "feature" ? ownerFeature(build, ref)?.classId : undefined;
  const classLevel = CLASS_KINDS.includes(kind) ? build.classes.find(entry => entry.id === classId)?.level : undefined;
  return classLevel ?? Math.max(1, build.classes.reduce((sum, entry) => sum + entry.level, 0));
}

const ORIGIN_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "species", "background"];

/** Held as an origin of the build itself. Every other kind is held as a feature. */
export const isPcOriginKind = (kind: PcCatalogKind) => ORIGIN_KINDS.includes(kind);

export const CLASS_FEATURE_KINDS: readonly PcCatalogKind[] = ["classFeature", "subclassFeature"];
export const isClassFeatureKind = (kind: PcCatalogKind) => CLASS_FEATURE_KINDS.includes(kind);
const isFeatKind = (kind: PcCatalogKind) => kind === "feat" || kind === "optionalFeature";

/**
 * Whether the character held this copy before the level that asks the choice, as one a player or GM gave by hand ahead of it
 * (C6c-1-R7). A copy that does not say when it came, or a class whose levels are not recorded, says nothing.
 */
export function pcHeldAhead(build: PcBuild, feature: PcFeature, classId: PcClassId | undefined, classLevel: number | undefined): boolean {
  if (feature.from !== undefined || feature.acquiredAtLevel === undefined || classId === undefined || classLevel === undefined) return false;
  const reached = build.levels?.filter(record => record.classId === classId)[classLevel - 1]?.level;
  return reached !== undefined && feature.acquiredAtLevel < reached;
}

/** A copy of the option linked to no pick, of this class or of none: one held from before a choice asked for it. */
export const pcHeldCopy = (features: readonly PcFeature[], catalogId: number, classId: PcClassId | undefined) => features.find(feature =>
  feature.from === undefined && feature.source.catalogId === catalogId
  && (classId === undefined || feature.classId === undefined || feature.classId === classId));

/**
 * Whether a pick of `owner`'s choice becomes a feature of its own. A class, subclass, species or background keeps no pick
 * itself, so each does. A class feature's pick does when it is a class feature too (Divine Order's Protector, a totem's
 * animal), and a feat's or optional feature's pick does when it is one of those two (Magic Initiate's Cleric, Martial
 * Adept's maneuvers, Lessons of the First Ones' feat), and a lineage's pick of a lineage (a Dragonborn's color, a Half-Elf
 * descent's trait): that one has text, training, questions and spells the parent's label cannot hold. Any other pick of a
 * feature (a class feature's style or feat) stays its answer.
 */
export const pcPickIsFeature = (owner: PcCatalogKind, target: PcCatalogKind) =>
  isPcOriginKind(owner) || (isClassFeatureKind(owner) && isClassFeatureKind(target)) || (isFeatKind(owner) && isFeatKind(target))
  || (owner === "lineage" && target === "lineage");

export type PcFamilyChoice = Extract<PcCatalogChoice, { kind: "feat" | "optionalFeature" }>;

/** Whether a family choice, which lists no targets, takes this option: its kind, a family and the book it asks for. */
export const pcFitsFamily = ({ kind, filter }: PcFamilyChoice, option: Pick<PcCatalogOptionIdentity, "kind" | "families" | "source">) =>
  option.kind === kind && (filter.families.length === 0 || (option.families ?? []).some(family => filter.families.includes(family)))
  && (!filter.sources?.length || filter.sources.includes(option.source));

/**
 * The targets a feat's or optional feature's family choices name in these answers. The option does not list them, so the
 * plan needs their own details (`PcAcquireContext.options`) to tell that each can be seen and still fits.
 */
export const pcFamilyPickIds = (option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[]): number[] =>
  isPcOriginKind(option.kind) ? [] : option.choices.flatMap(choice => (choice.kind === "feat" || choice.kind === "optionalFeature") && pcPickIsFeature(option.kind, choice.kind)
    ? answers.filter(answer => answer.key === choice.key).flatMap(answer => answer.selections.flatMap(pick => pick.catalogId ?? [])) : []);

/** The features this one was picked in (`from`), the nearest first. Links that form a cycle end. */
export function pcPickAncestors(build: Pick<PcBuild, "features">, feature: PcFeature): PcFeature[] {
  const found = [feature];
  for (let at: PcFeature | undefined = feature; at?.from;) {
    const ref: string = at.from.ref;
    at = build.features.find(entry => `feature:${entry.id}` === ref);
    if (!at || found.includes(at)) break;
    found.push(at);
  }
  return found.slice(1);
}

/** A feature the player wrote, or whose text they changed: it outlives the pick it was held for. */
export const pcKeepsOwnText = (feature: PcFeature) => feature.source.catalogId === undefined || feature.sourceParagraphs !== undefined;

/** Whether an option is the species or background the build holds: a feature that links it shows that origin's text. */
export const pcLinksOwnOrigin = (build: Pick<PcBuild, "species" | "background">, catalogId: number | undefined): boolean =>
  catalogId !== undefined && (build.species?.catalogId === catalogId || build.background?.catalogId === catalogId);

/**
 * Whether a feature is only the printed text of the build's species or background (`pcSettledOriginTexts`). The origin
 * itself owns everything it gives, so this entry is no owner. An older feature that keeps answers or marks of its own is one.
 */
export const isPcOriginText = (build: Pick<PcBuild, "species" | "background">, { source, choices }: Pick<PcFeature, "source" | "choices">): boolean =>
  pcLinksOwnOrigin(build, source.catalogId) && choices.length === 0 && !source.applied?.length;

/**
 * What the features held for this one's picks (`from`) do when it goes: `gone` with it, and theirs in turn, or `kept` as the
 * player's own (`pcKeepsOwnText`), with whatever is held for that one.
 */
export function pcPickedFrom(build: Pick<PcBuild, "features">, id: PcFeatureId): { gone: PcFeature[]; kept: PcFeature[] } {
  const seen = new Set<string>([id]);
  const gone: PcFeature[] = [];
  const kept: PcFeature[] = [];
  const visit = (parent: PcFeatureId) => {
    for (const feature of build.features) {
      if (feature.from?.ref !== `feature:${parent}` || seen.has(feature.id)) continue;
      seen.add(feature.id);
      if (pcKeepsOwnText(feature)) kept.push(feature);
      else {
        gone.push(feature);
        visit(feature.id);
      }
    }
  };
  visit(id);
  return { gone, kept };
}

/** The plan detail of a choice's pick held as a feature. The second and later copies of one repeatable option are numbered. */
export const pcPickDetail = (choice: string, target: number, copy = 1): string => `choice.${choice}.${target}${copy > 1 ? `#${copy}` : ""}`;

/** The choice and copy such a line's key names, for its option and target. */
export function pcPickedLine(optionId: number, key: string, target: number): { choice: string; copy: number } | undefined {
  const prefix = `${optionId}:feature:choice.`;
  const copy = /#(\d+)$/.exec(key);
  const body = copy ? key.slice(0, copy.index) : key;
  return body.startsWith(prefix) && body.endsWith(`.${target}`)
    ? { choice: body.slice(prefix.length, body.length - `.${target}`.length), copy: copy ? Number(copy[1]) : 1 } : undefined;
}

/**
 * Which selection a feature held for a choice (`from`) answers: the one with its target. A repeatable option picked more than
 * once in one question has a feature for each pick, matched in order: both lists grow at the end and lose entries in place.
 */
export function pcAnswersPick(build: PcBuild, { id, from, source }: PcFeature): (selection: PcFeatureChoiceSelection) => boolean {
  const target = source.catalogId;
  const isTarget = (selection: PcFeatureChoiceSelection) => target !== undefined && selection.catalogId === target;
  const answers = from && (ownerFeature(build, from.ref)?.choices ?? pcOriginAt(build, from.ref)?.choices);
  const picks = answers?.find(answer => answer.key === from!.choice)?.selections.filter(isTarget) ?? [];
  if (picks.length < 2) return isTarget;
  const own = picks[build.features.filter(feature => feature.source.catalogId === target && feature.from?.ref === from!.ref
    && feature.from.choice === from!.choice).findIndex(feature => feature.id === id)];
  return selection => own !== undefined && isTarget(selection) && selection.key === own.key;
}

/** The build with these features no longer held for a choice. */
export function pcWithoutPickLink(build: PcBuild, ids: ReadonlySet<string>): PcBuild {
  if (ids.size === 0) return build;
  return { ...build, features: replaceWhere(build.features, feature => ids.has(feature.id), feature => {
    const own = { ...feature };
    delete own.from;
    return own;
  }) };
}

export function pcAcquireOwner(option: PcCatalogOptionDetail, { build, classId, featureId }: Pick<PcAcquireContext, "build" | "classId" | "featureId">): PcOriginRef | undefined {
  const ref = option.kind === "class" || option.kind === "subclass" ? classId && `${option.kind}:${classId}` as const
    : option.kind === "species" || option.kind === "background" ? option.kind
      : undefined;
  if (isPcOriginKind(option.kind)) return ref && pcOriginAt(build, ref)?.catalogId === option.id ? ref : undefined;
  const copies = build.features.filter(entry => entry.source.catalogId === option.id && (!featureId || entry.id === featureId));
  const feature = classId && !featureId ? copies.filter(entry => entry.classId === classId).at(-1) ?? copies.filter(entry => !entry.classId).at(-1) : copies.at(-1);
  return feature && `feature:${feature.id}`;
}

export const ownerFeature = (build: PcBuild, owner: PcOriginRef | undefined) =>
  owner?.startsWith("feature:") ? build.features.find(feature => `feature:${feature.id}` === owner) : undefined;

/**
 * Uses, which name each other within one class, costs, counters, per-class-level maximum HP and dice by class level (`featureDice`, catalog-effects-gaps 04, and an unarmed strike's) and attacks
 * per action by class level, a change to a number that goes by one, and an infusion's bonus that rises with one, count only toward one class, so they need an unambiguous owner.
 */
export const followsOneClass = ({ metadata, choices }: PcCatalogOptionDetail) =>
  isOptionalMonkRule(metadata.monkRule)
  || metadata.spellSuggestions?.some(spell => spell.spellGrant?.terms && spell.spellGrant.levelBasis === "classLevel")
  || choices.some(choice => choice.kind === "spell" && choice.spellGrant?.terms && choice.spellGrant.levelBasis === "classLevel")
  || !!metadata.consumes?.length || !!metadata.uses?.length || !!metadata.resources?.length || metadata.hitPointBonus?.by === "class" || !!metadata.featureDice?.length || (metadata.featureValues?.some(pcValueFollowsClass) ?? false) || !!metadata.attacksByLevel?.length || !!metadata.slotConversion || !!metadata.useRestores?.length || !!metadata.pactRecovery || !!metadata.psionicSorcery
  || metadata.changes?.some(({ row }) => "amount" in row && byClassLevel(row.amount))
  || (metadata.unarmedRules?.some(pcUnarmedDieFollowsClass) ?? false) || !!metadata.itemPick?.bonus?.raised;

/** A class option that grants or asks for spells: what it grants waits on the level of the class that owns it. */
export const pcHoldsClassSpells = ({ kind, metadata, choices }: PcCatalogOptionDetail) =>
  CLASS_KINDS.includes(kind) && Boolean(metadata.spellSuggestions?.length || choices.some(choice => choice.kind === "spell"));

/** The class a class option belongs to: the one named, else the one that links its parent. */
export function owningClass(option: PcCatalogOptionDetail, { build, classId, featureId }: Pick<PcAcquireContext, "build" | "classId" | "featureId">): PcClass | undefined {
  const linked = featureId && build.features.find(feature => feature.id === featureId)?.classId;
  if (linked || classId) return build.classes.find(entry => entry.id === (linked || classId));
  // TCE pp48–49. A separately chosen option still points to the PHB printing, even on an approved revised Monk.
  if (option.origin === "imported" && isOptionalMonkRule(option.metadata.monkRule)) {
    const monk = pcMonk(build);
    if (monk) return monk.entry;
  }
  const parent = option.parent?.id;
  if (parent === undefined) return undefined;
  const owners = build.classes.filter(entry => entry.origin.catalogId === parent || entry.subclass?.catalogId === parent);
  if (owners.length > 1 && followsOneClass(option)) return undefined;
  return owners[0];
}

/**
 * The class a class option with uses, costs, counters, maximum HP per class level or dice by class level follows when the player
 * names none ("Its own class"): the one class that holds its parent, so its costs reach that class's pools (13-F001), its
 * HP counts that class's levels (catalog-vitals 02) and its dice read that class's level (catalog-effects-gaps 04). An ambiguous owner, or an option with nothing to link, names none.
 */
export function pcOwningClassId(option: PcCatalogOptionDetail, build: PcBuild): PcClassId | undefined {
  if (!followsOneClass(option)) return undefined;
  return owningClass(option, { build })?.id;
}

/** A progression heading (e.g. Champion) passes its class on to the class features it grants in turn. */
export function pcGrantClassId(owner: PcCatalogKind, target: PcCatalogKind, classId: PcClassId | undefined) {
  if (owner === "class" || owner === "subclass") return classId;
  if ((owner === "classFeature" || owner === "subclassFeature") && (target === "classFeature" || target === "subclassFeature")) return classId;
  return undefined;
}

export const abilityOf = (value: string | undefined): PcAbility | undefined => ABILITY_KEYS.find(key => key === value?.trim().toLowerCase().slice(0, 3));

export const selectionsOf = (choice: Pick<PcCatalogChoice, "key">, selections: PcFeatureChoice[]) =>
  selections.find(entry => entry.key === choice.key)?.selections ?? [];

/** The custom parts of the background an option is, when the build holds it as its background. */
export function backgroundCustomOf(option: PcCatalogOptionDetail, build: PcBuild): PcOriginCustom | undefined {
  return option.kind === "background" && build.background?.catalogId === option.id ? build.background.custom : undefined;
}

/** The stored answers of the owner that asks the plan: an origin's own, or a feature's. */
export function storedAnswers(option: PcCatalogOptionDetail, context: Pick<PcAcquireContext, "build" | "classId" | "featureId">): PcFeatureChoice[] {
  const owner = pcAcquireOwner(option, context);
  if (!owner) return [];
  return owner.startsWith("feature:") ? ownerFeature(context.build, owner)?.choices ?? [] : pcOriginAt(context.build, owner)?.choices ?? [];
}

/** An owner of training on the build: a class, subclass, species, background or feature, with its stored answers. */
export interface PcTrainingOwner {
  ref: PcOriginRef;
  origin: PcOrigin;
  classId?: PcClassId;
  featureId?: PcFeatureId;
  selections: PcFeatureChoice[];
}

export function pcTrainingOwners(build: PcBuild): PcTrainingOwner[] {
  return [
    ...build.classes.flatMap(entry => [
      { ref: `class:${entry.id}` as const, origin: entry.origin, classId: entry.id, selections: entry.origin.choices ?? [] },
      ...(entry.subclass ? [{ ref: `subclass:${entry.id}` as const, origin: entry.subclass, classId: entry.id, selections: entry.subclass.choices ?? [] }] : []),
    ]),
    ...(build.species ? [{ ref: "species" as const, origin: build.species, selections: build.species.choices ?? [] }] : []),
    ...(build.background ? [{ ref: "background" as const, origin: build.background, selections: build.background.choices ?? [] }] : []),
    ...build.features.filter(feature => !isPcOriginText(build, feature)).map(feature => ({
      ref: `feature:${feature.id}` as const, origin: feature.source, featureId: feature.id, selections: feature.choices,
      ...(feature.classId !== undefined ? { classId: feature.classId } : {}),
    })),
  ];
}

/** The catalog options `pcTrainingClaims` reads: every linked owner's. */
export const pcTrainingOwnerIds = (build: PcBuild): number[] =>
  [...new Set(pcTrainingOwners(build).flatMap(owner => owner.origin.catalogId ?? []))];

export const isStartingClass = (option: PcCatalogOptionDetail, build: PcBuild, entry: PcClass | undefined) =>
  option.kind === "class" && (build.startingClassId ?? build.classes[0]?.id) === entry?.id;

/** `choice.<key>.<value>` of one of these choices, or the points a maximum left of it. */
export const markOf = (mark: string, keys: ReadonlySet<string>) =>
  [...keys].some(key => mark.startsWith(`choice.${key}.`) || mark.startsWith(`${PC_CAPPED_MARK}choice.${key}.`));
