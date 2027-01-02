import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type {
  PcAcquireEntity, PcAcquireLine, PcAcquireRequest, PcArmorId, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcManualPoolId, PcOrigin, PcOriginRef, PcPoolDefinition, PcPoolId, PcSheet, PcSkill, PcSpell, PcSpellId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { pcSpellMarks, pcSpellKey } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import {
  isPcBuildOriginRef, isPcOriginKind, isPcOriginText, parsePcOriginRef, pcAcquireOwner, pcFamilyPickIds, pcOriginAt, pcPickDetail, pcOwningClassId, pcWithOriginAnswers, pcPickedFrom, pcPickedLine,
  pcTrainingOwnerIds, pcTrainingOwners,
} from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcPriorRanks, pcTrainingMark, pcWithOptionMarks } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { isPcBranchChoice, PC_BRANCH_CHOICE, pcAdoptsHeld, pcBranchChoices, pcAskedAnswers, pcRepeatedNames, pcSelectedBranches } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { PC_LINEAGE_DEPTH, pcLineageChain, pcSelectedLineages, pcSpeciesLineageIds } from "shared/domain/encounters/dnd5e/pcAcquire/lineage.js";
import { pcSettledOriginTexts } from "shared/domain/encounters/dnd5e/pcAcquire/originText.js";
import { pcOriginPackageIds } from "shared/domain/encounters/dnd5e/pcAcquire/originPackage.js";
import { pcMayChangeHiddenTable, pcSlotOwners, pcSlotTableChange, pcWithSlotTable } from "shared/domain/encounters/dnd5e/pcAcquire/slotTables.js";
import { pcCopyOwner, pcHeirOptionIds } from "shared/domain/encounters/dnd5e/pcAcquire/sharedFeats.js";
import { PC_INITIATE_ABILITY, pcAbilityFollowers, pcDefaultPackage, pcHeldFeatSources, pcSameListPicks, pcFeatureChoiceAnswered, pcHeldPicks, PC_PICKED_CHOICES } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import {
  pcAcquireChoices, pcGrantedPackages, pcInitiateAbilities, pcExpertiseOffers, pcExpertiseSkillOf, pcDoubledSkills, pcExpertiseSkills,
} from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { pcAcquireEntity, pcReconcileTraits, titleCase } from "shared/domain/encounters/dnd5e/pcAcquire/traits.js";
import { pcAbilityIssue } from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { pcAddedScaling } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { pcTrainingClaims, resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { pcWithoutLostArmorFormula } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { pcFollowedPackages, pcFollowedPicks, pcFollowerIds, pcFollowers } from "shared/domain/encounters/dnd5e/pcAcquire/follows.js";
import { pcReconcileSpellGrants } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { pcDisplacedFeatures, pcGivenUpCopies, pcPickedSpeedOwnerIds, pcReleasePickedSpeeds, pcWithLineageReplacement, pcWithoutDisplacedBranches, pcWithoutPickedFeatures } from "shared/domain/encounters/dnd5e/pcAcquire/replacements.js";
import { pcLineageLosses, pcLostTrainingAndTraits } from "shared/domain/encounters/dnd5e/pcAcquire/lineageLosses.js";
import type { PcChange } from "shared/DTO/pcSheets/changePlan.js";
import { pcReplacesClassFeature } from "shared/domain/encounters/dnd5e/pcAcquire/classReplacements.js";
import { pcRemovedEntries, pcWithoutReleasedTraining } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { applyAcquireLines } from "shared/domain/encounters/dnd5e/pcAcquire/apply.js";
import { poolCapacity, poolUnlimited } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcAwaitsAbility, pcHeldPoolRule, pcPoolRuleMark, pcRuledPools } from "shared/domain/encounters/dnd5e/pcPoolRules.js";
import { isPcMasteryChoice, pcMasteryOwnerIds, pcMasteryTaken } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { pcHoldsTraining, pcTypedAnswer, pcTypedLines } from "shared/domain/encounters/dnd5e/pcTraining.js";
import {
  calculatePcSheet, initialPcPlayState, isPcManualPoolId, PC_LIMITS, pcGrantedEffects, pcJackOfAllTrades,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { newLocalId } from "./buildChanges.js";
import type { AcquirePreviewBase } from "./useAcquirePreview.js";
import { askedSubstitutes, choicesFromDrafts, draftsFromChoices, type ChoiceDrafts } from "./ChoiceFields.js";
import { isNewCopy, type Pick } from "./choosers/draft.js";
import { UNLIMITED_USES } from "../play/counterText.js";
import { castingText, scalingText } from "./rulesText.js";

// What acquiring catalog options will do, for the preview and the save. The same rules the server runs
// (resolveAcquirePlan, applyAcquireLines) are applied to a copy of the build, so a feature granted by a
// class shows its own uses and choices before anything is saved. The save sends the ticked keys only.

/** One option to acquire, or one the character holds and may get more from. */
export type AcquireItem = {
  optionId: number;
  classId?: PcClassId;
  featureId?: PcFeatureId;
  /** The saved build already has this feature's answers. */
  answered?: boolean;
  /** A held feature's answers are being edited: every question it reaches is asked, not only the unanswered ones (12-R4, R5). */
  editing?: boolean;
  /**
   * A held feature whose picks follow an answer edited in the same change: they move with it. Only a
   * casting ability that none of the several it can follow has is asked.
   */
  following?: boolean;
  /** A saved answer that differs from the inferred pick stays until its replacement is ticked. */
  repair?: PcAcquireLine;
  /**
   * Picks a held class's, species' or background's half-answered choice holds, by choice key: its stored answer. The
   * chooser starts from them.
   */
  partial?: Readonly<Record<string, Pick[]>>;
  /** Only these lines of the plan, and no questions: what a subclass change gives back to the class. */
  only?: readonly string[];
};

/** Everything the user decided in a preview. It survives a conflict: the preview is worked out again around it. */
export type AcquireAnswers = {
  /** Only a choice about a currently offered formula can affect this save. */
  armor?: { offers: string; selected?: PcArmorId };
  /** Lines turned on or off, by `AcquireLineView.id`. */
  ticks: Record<string, boolean>;
  /** Answers by `AcquireNode.id`. */
  choices: Record<string, ChoiceDrafts>;
};
export const NO_ANSWERS: AcquireAnswers = { ticks: {}, choices: {} };

export type AcquireLineView = {
  id: string;
  line: PcAcquireLine;
  /** The projected copy when this line is restored separately from the rest of the plan. */
  grantedFeature?: PcFeature;
  /** `open`: waits for an answer. `fixed`: part of what is being added, not a choice of its own. */
  state: "add" | "held" | "open" | "fixed";
  ticked: boolean;
  detail?: string;
  /** Why the line starts unticked. */
  reason?: string;
  /** Offered at an earlier level already, so it is kept apart from what is new. */
  earlier?: boolean;
  unavailable?: boolean;
};

export type AcquireNode = {
  id: string;
  option: PcCatalogOptionDetail;
  /** 0 for a requested option, more for what it grants. */
  depth: number;
  /** A picked or granted node's own feature in the preview: the option can be held twice. */
  ownerId?: PcFeatureId;
  /** A held feature that follows the edited one and must choose its casting ability anew: its question is `reached`. */
  follows?: PcFeature;
  fresh: boolean;
  lines: AcquireLineView[];
  choices: PcCatalogChoice[];
  earlierChoices: PcCatalogChoice[];
  /** Every question the option reaches now, in order, whether asked or not. */
  reached: PcCatalogChoice[];
  drafts: ChoiceDrafts;
  /** The answers given here to the questions this option reaches now, as sent: a package's other questions are never in it. */
  given: PcFeatureChoice[];
  errors: Record<string, string>;
  /** Training substitutes the character answered whose trigger is gone (policy 1): kept as picked and flagged for review. */
  review: string[];
  /** The held features the answers given here take off the character, and what a lineage answered here takes from its species. */
  removes: string[];
  /** The spells among them, by the question whose changed answer lets each go. */
  spellLosses?: Record<string, string[]>;
  /** Redacted picks and feats that an unseen owner may still give. Only the save can tell. */
  checks?: string[];
  /** A finished stop can edit several saved choices on this node at once. */
  hiddenPicks?: Map<string, string>;
};

export type AcquirePreview = {
  nodes: AcquireNode[];
  requests: PcAcquireRequest[];
  /** The node each request comes from, by position. */
  requestNodes: string[];
  /** The build and entity as they will be, with stand-in IDs. */
  build: PcBuild;
  entity: PcAcquireEntity;
  /** Every option the preview reads. */
  needed: number[];
  loading: boolean;
  /** Requested options that cannot be read. */
  unavailable: number[];
  /** An answer is half given. */
  invalid: boolean;
  /** What a feat that holds another feat's spells loses and gets as that one is replaced (`pcSlotTableChange`), beyond the lines above. */
  tables: SlotTableView[];
};

/** `hidden`: the player's sheet leaves out one of the feats, so only the save can tell. */
export type SlotTableView = { name: string; goes: string[]; comes: string[] } | { hidden: true };

export type AcquireCatalog = { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> };

/** The ability a spell source that follows no class casts with, when its option asks it (`pcAcquire`'s casting choice). */
export const isCastingAbilityChoice = (choice: PcCatalogChoice): choice is Extract<PcCatalogChoice, { kind: "ability" | "skill" | "proficiency" | "expertise" }> =>
  choice.kind === "ability" && choice.context === "spellcasting";

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const characterLevelOf = (build: PcBuild) => Math.max(1, build.classes.reduce((sum, entry) => sum + entry.level, 0));

function answersMerged(held: PcFeatureChoice[], given: PcFeatureChoice[]): PcFeatureChoice[] {
  return [...new Map([...held, ...given].map(choice => [choice.key, choice])).values()];
}

/** A feature or counter the player typed by hand under the same name. */
function typedTwin(build: PcBuild, { apply }: PcAcquireLine): string | undefined {
  if (apply?.kind === "feature" && build.features.some(feature => feature.source.catalogId === undefined && sameName(feature.name, apply.name))) {
    return "The character has a feature with this name.";
  }
  if (apply?.kind === "pool" && build.pools.some(pool => pool.resourceKey === undefined && sameName(pool.label, apply.resource.label))) {
    return "The character has a counter with this name.";
  }
  return undefined;
}

/** Ticked lines in the groups they are sent in. An option granted twice goes in two groups, so each copy gets its own answers. */
function batches(lines: PcAcquireLine[]): PcAcquireLine[][] {
  const groups: PcAcquireLine[][] = [[]];
  const copies = new Map<number, number>();
  for (const line of lines) {
    const copy = line.apply?.kind === "feature" ? copies.get(line.apply.optionId) ?? 0 : 0;
    if (line.apply?.kind === "feature") copies.set(line.apply.optionId, copy + 1);
    (groups[copy] ??= []).push(line);
  }
  return groups;
}

/**
 * What a picked feature's node is named by: its line, and for another copy of a repeatable option its pick. The line counts the
 * copies, so taking the first one off would give its answers to the next.
 */
function copyKey(optionId: number, key: string, target: number, answers: readonly PcFeatureChoice[]): string {
  const line = pcPickedLine(optionId, key, target);
  const pick = line && answers.find(answer => answer.key === line.choice)?.selections.filter(({ catalogId }) => catalogId === target)[line.copy - 1];
  if (!pick || (line.copy === 1 && !isNewCopy(pick))) return key;
  return `${optionId}:feature:${pcPickDetail(line.choice, target)}#${pick.key}`;
}

const MAX_DEPTH = 6;

/** The save's own refusal (`pcMasteryIssue`), shown before the save. */
const MASTERY_TAKEN = "The character already has this weapon's mastery: choose another.";

/**
 * The option as the plan reads it over saved answers. Training the character "lacks" (Whispers of the Dead, Trance) is
 * held by the saved pick itself once saved, so that pick no longer has to be lacked. Any other pick still does.
 */
function withSavedPicksHeld(option: PcCatalogOptionDetail, saved: readonly PcFeatureChoice[] | undefined): PcCatalogOptionDetail {
  if (!saved?.length) return option;
  return { ...option, choices: option.choices.map(choice => {
    // A substitute has its own replay rule in the plan.
    if ((choice.kind !== "skill" && choice.kind !== "proficiency") || ("substituteFor" in choice && choice.substituteFor)) return choice;
    const picked = new Set(saved.find(answer => answer.key === choice.key)?.selections.map(pick => pick.key));
    return { ...choice, values: choice.values.map(value => picked.has(value.value) && value.eligibility === "untrained"
      ? { ...value, eligibility: undefined } : value) };
  }) };
}

/** A direct link gets its effects even when the option has no lines to request. Never refresh a held owner. */
function previewLinks(build: PcBuild, stored: PcBuild, catalog: AcquireCatalog): PcBuild {
  const fresh = (origin: PcOrigin, previous?: PcOrigin) =>
    origin.catalogId !== undefined && origin.catalogId !== previous?.catalogId ? catalog.options.get(origin.catalogId) : undefined;
  const marked = <T extends PcOrigin>(origin: T, previous?: PcOrigin) => {
    const option = fresh(origin, previous);
    return option ? pcWithOptionMarks(origin, option) : origin;
  };
  return {
    ...build,
    ...(build.species && { species: marked(build.species, stored.species) }),
    ...(build.background && { background: marked(build.background, stored.background) }),
    classes: build.classes.map(entry => {
      const previous = stored.classes.find(row => row.id === entry.id);
      return {
        ...entry, origin: marked(entry.origin, previous?.origin),
        ...(entry.subclass && { subclass: marked(entry.subclass, previous?.subclass) }),
      };
    }),
    features: build.features.map(feature => {
      const option = fresh(feature.source, stored.features.find(row => row.id === feature.id)?.source);
      if (!option || isPcOriginText(build, feature)) return feature;
      const classId = feature.classId ?? pcOwningClassId(option, build);
      return { ...feature, source: pcWithOptionMarks(feature.source, option), ...(classId && { classId }) };
    }),
  };
}

/** `previous`: the build before the change. What a held option offered to it starts unticked. */
export function previewAcquire(
  base: AcquirePreviewBase, items: readonly AcquireItem[], answers: AcquireAnswers, catalog: AcquireCatalog,
): AcquirePreview {
  const first = planAcquire(base, items, answers, catalog, new Map());
  // A package default is judged again on everything the save takes, so the order of the grants does not matter. What the
  // grant itself gives is no evidence.
  const moved = new Map(first.drafted.flatMap(({ id, option, owner, alternativeId, own }, index) => {
    const others = { ...first.preview.build, spellSources: first.preview.build.spellSources.map(source => ({ ...source, spells: source.spells.filter(spell => !own.has(spell.id)) })) };
    // A spell granted by name joins the build only at the save, so the plan's lines name it. Of two grants that would
    // each start on a substitute for the other, the earlier keeps the named spell.
    const skipped = new Set([id, ...first.drafted.slice(index + 1).map(entry => entry.id)]);
    const granted = first.preview.nodes.filter(node => !skipped.has(node.id)).flatMap(node => node.lines.flatMap(view =>
      view.ticked && view.line.apply?.kind === "spell" ? [view.line.apply.spell.name] : []));
    const wanted = pcDefaultPackage(option, others, owner, [...base.spells ?? [], ...granted])?.alternativeId;
    return wanted !== undefined && wanted !== alternativeId ? [[id, wanted] as const] : [];
  }));
  return moved.size > 0 ? planAcquire(base, items, answers, catalog, moved).preview : first.preview;
}

/** The package a background leaves its feat, when it leaves one: nothing is asked of the player then. */
function onlyPackage(option: PcCatalogOptionDetail, packages: readonly string[] | undefined) {
  const group = packages?.length === 1 ? option.metadata.groups?.find(entry => entry.alternatives.some(({ id }) => id === packages[0])) : undefined;
  return group && packages && { key: `${PC_BRANCH_CHOICE}${group.id}`, alternativeId: packages[0] };
}

/** Whether held training (`pcTrainingMark`) may go at the save with a pick answered anew, as an owner cannot be read. */
type UnsureTraining = (identity: string) => boolean;

/**
 * `next` without the training only the features gone from `held` gave, as the save releases it before it acquires: what
 * the new pick gives again is then a line of its own to ask for. Nothing goes while an owner is still being read, or when
 * one cannot be: `unsure` then tells which held training may go at the save, so the new pick asks for it too.
 */
export function releaseFeatureTraining(
  held: PcBuild, next: PcBuild, options: AcquireCatalog["options"], need?: (id: number) => void,
): { build: PcBuild; unsure?: UnsureTraining } {
  if (held === next) return { build: next };
  const gone = (owner: { featureId?: PcFeatureId }) => owner.featureId !== undefined && !next.features.some(entry => entry.id === owner.featureId);
  const was = pcTrainingClaims(held, options, gone);
  // A pick without its link is hidden from the viewer. It reads as the player's own text, so here it may only lose `from`.
  const goneUnread = was.incomplete || held.features.some(entry => entry.from && entry.source.catalogId === undefined
    && !next.features.some(kept => kept.id === entry.id && kept.from));
  if (was.certain.size === 0 && !goneUnread) return { build: next };
  if (need) pcTrainingOwnerIds(next).forEach(need);
  const claims = pcTrainingClaims(next, options);
  const ranks = pcPriorRanks(pcTrainingOwners(held).map(owner => owner.origin));
  return {
    build: pcWithoutReleasedTraining(next, was.certain, claims.incomplete ? undefined : claims.identities, ranks, claims.upgraded),
    ...(goneUnread || claims.incomplete ? { unsure: identity => !claims.identities.has(identity) && (goneUnread || was.certain.has(identity)) } : {}),
  };
}

/** A node whose package was drafted by the rules: which, and the spells the node itself added. */
type DraftedPackage = { id: string; option: PcCatalogOptionDetail; owner: PcOriginRef | undefined; alternativeId: string; own: Set<PcSpellId> };

function planAcquire(
  base: AcquirePreviewBase, items: readonly AcquireItem[], answers: AcquireAnswers, catalog: AcquireCatalog, packages: ReadonlyMap<string, string>,
): { preview: AcquirePreview; drafted: DraftedPackage[] } {
  const drafts: DraftedPackage[] = [];
  const stored = base.stored ?? base.previous;
  // What the sheet holds saved: its answers are replayed, never an answer only drafted here.
  const savedBuild = stored ?? base.build;
  let build = stored ? previewLinks(base.build, stored, catalog) : base.build;
  const start = build;
  let entity: PcAcquireEntity = base.entity;
  const characterLevel = characterLevelOf(build);
  const nodes: AcquireNode[] = [];
  const requests: PcAcquireRequest[] = [];
  const requestNodes: string[] = [];
  const settledLater: (() => void)[] = [];
  const needed = new Set<number>();
  const unavailable: number[] = [];
  let loading = false;
  let ids = 0;
  // The mastery kinds each node's answers pick here, so no two awards of one stop take the same kind (design §5).
  const masteryGiven: { node: string; key: string; values: string[] }[] = [];
  // The owners whose held mastery picks a chooser leaves out are read too.
  for (const ownerId of pcMasteryOwnerIds(stored ?? base.build)) needed.add(ownerId);

  /** The scaling a new counter gets, after what the option's own answers and the options held change on it. */
  const addedScaling = (line: PcAcquireLine, option: PcCatalogOptionDetail, classId: PcClassId | undefined, choices: readonly PcFeatureChoice[]) => {
    if (line.apply?.kind !== "pool") return undefined;
    const { key, label, recovery } = line.apply.resource;
    const pool: PcPoolDefinition = { id: "preview-pool" as PcManualPoolId, label, capacity: 0, source: { name: option.name }, resourceKey: key, recovery,
      scaling: pcAddedScaling(build, line.apply.resource, classId ?? pcOwningClassId(option, build)) };
    const own = (option.metadata.poolRules ?? []).flatMap(rule => pcHeldPoolRule(pcPoolRuleMark(rule), choices) ?? []);
    return pcRuledPools({ ...build, pools: [pool] }, [...pcGrantedEffects(build).poolRules ?? [], ...own])[0].scaling;
  };

  const capacityText = (line: PcAcquireLine, option: PcCatalogOptionDetail, classId: PcClassId | undefined, choices: readonly PcFeatureChoice[]): string | undefined => {
    const scaling = addedScaling(line, option, classId, choices);
    if (!scaling || pcAwaitsAbility(scaling)) return undefined;
    const { proficiency, abilities } = calculatePcSheet({ ...base.entity, ...entity }, build, initialPcPlayState());
    const modifiers = Object.fromEntries(Object.entries(abilities).map(([key, value]) => [key, value.modifier])) as Parameters<typeof poolCapacity>[1]["modifiers"];
    const capacity = poolCapacity({ capacity: 0, scaling }, { classes: build.classes, characterLevel, proficiency, modifiers });
    if (poolUnlimited({ scaling }, { classes: build.classes, characterLevel })) return `${UNLIMITED_USES} uses · ${scalingText(scaling, build.classes)}`;
    return `${capacity} ${capacity === 1 ? "use" : "uses"} · ${scalingText(scaling, build.classes)}`;
  };

  const withoutGoneTraining = (held: PcBuild, next: PcBuild) => releaseFeatureTraining(held, next, catalog.options, ownerId => {
    needed.add(ownerId);
    if (!catalog.options.has(ownerId) && !catalog.failed.has(ownerId)) loading = true;
  });

  /**
   * The species' lineages with the ones only drafted below it, by the answers of the nodes that ask them: a descent's drafted
   * trait can replace what the species asks (Aquatic Elf's swim speed, the two skills). Undefined when none is drafted there.
   */
  const draftedLineages = (species: PcCatalogOptionDetail, id: string, answered: readonly PcFeatureChoice[]): number[] | undefined => {
    const key = species.choices.find(choice => choice.kind === "lineage")?.key;
    if (key === undefined) return undefined;
    const chain = pcSelectedLineages(build, species.id, key, answered);
    let changed = false;
    let node = id;
    let owner = species.id;
    for (let at = 0; at < chain.length && at < PC_LINEAGE_DEPTH - 1; at += 1) {
      const row = chain[at];
      node = `${node}>${owner}:feature:choice.${key}.${row.id}`;
      owner = row.id;
      const asked = row.feature && acquireItemId({ optionId: row.id, featureId: row.feature.id, ...(row.feature.classId ? { classId: row.feature.classId } : {}) });
      const draft = answers.choices[node]?.[key] ?? (asked === undefined ? undefined : answers.choices[asked]?.[key]);
      if (!draft?.dirty) continue;
      const picked = draft.picks[0]?.catalogId;
      chain.splice(at + 1, chain.length, ...(picked === undefined ? [] : [{ id: picked }]));
      changed = true;
    }
    return changed ? chain.map(row => row.id) : undefined;
  };

  const replacements = new Map<AcquireNode, { before: LossState; released: LossState }>();

  /**
   * Names what a lineage answered here takes from the species the character holds saved (a Tiefling's Infernal Legacy, the
   * two skills of a Half-Elf), on the question that asks it: the species' own, or that of a lineage held in it. What the
   * lineage or another owner gives again is not named, and nothing is while an owner cannot be read.
   */
  const noteLineageLosses = () => {
    const species = build.species?.catalogId === undefined ? undefined : catalog.options.get(build.species.catalogId);
    const node = nodes.find(entry => entry.depth === 0 && entry.given.some(answer => entry.reached.some(choice => choice.kind === "lineage" && choice.key === answer.key)));
    if (node && build.species?.catalogId !== undefined) needed.add(build.species.catalogId);
    if (!node || !species || savedBuild.species?.catalogId !== species.id) return;
    const ids = pcSpeciesLineageIds(species, build);
    const chain = pcLineageChain(species, ids, catalog.options);
    if (!chain.known || pcSpeciesLineageIds(species, savedBuild).join() === ids.join()) return;
    const settled = pcWithLineageReplacement({ build, entity }, species, chain.details);
    const own = pcTrainingClaims(savedBuild, catalog.options, owner => owner.ref === "species").certain;
    if (own.size > 0) for (const ownerId of pcTrainingOwnerIds(settled.build)) {
      needed.add(ownerId);
      if (!catalog.options.has(ownerId) && !catalog.failed.has(ownerId)) loading = true;
    }
    const claims = pcTrainingClaims(settled.build, catalog.options);
    const ranks = pcPriorRanks(pcTrainingOwners(savedBuild).map(owner => owner.origin));
    const after = pcWithoutReleasedTraining(settled.build, own, claims.incomplete ? undefined : claims.identities, ranks, claims.upgraded);
    const before = { ...settled.build, species: start.species, spellSources: start.spellSources, pools: start.pools.filter(pool => pool.source.catalogId === species.id) };
    // A spell or counter given again is a new copy. It is matched by name, as the Compendium's name of a saved spell and the
    // one a record writes differ in case.
    const nameKey = (name: string) => name.trim().toLowerCase();
    const had = new Set([...start.spellSources.flatMap(source => source.spells), ...start.pools].map(entry => entry.id as string));
    const again = new Set([
      ...settled.build.spellSources.flatMap(source => source.spells).filter(spell => !had.has(spell.id)).map(spell => nameKey(spell.name)),
      ...settled.build.pools.filter(pool => !had.has(pool.id)).map(pool => nameKey(pool.label)),
    ]);
    const { issues } = pcLineageLosses({ build: before, entity: base.entity }, { build: after, entity: settled.entity });
    node.removes = [...new Set([...node.removes, ...issues.map(issue => issue.message).filter(name => !again.has(nameKey(name)))])];
  };

  const visit = (item: AcquireItem, id: string, depth: number, unsure?: UnsureTraining) => {
    needed.add(item.optionId);
    const option = catalog.options.get(item.optionId);
    if (!option) {
      if (!catalog.failed.has(item.optionId)) loading = true;
      else if (depth === 0) unavailable.push(item.optionId);
      return;
    }
    const { classId, featureId } = item;
    // A held feature the change itself takes away (a subclass in place of a class's) is not sent again.
    const held = (features: PcBuild["features"]) => features.some(entry => entry.id === featureId);
    if (featureId && base.previous && held(base.previous.features) && !held(build.features)) return;
    // A class's plan reads its subclass, which can take the place of a feature of the class.
    const subclassId = option.kind === "class" ? build.classes.find(entry => entry.id === classId)?.subclass?.catalogId : undefined;
    if (subclassId !== undefined) {
      needed.add(subclassId);
      if (!catalog.options.has(subclassId) && !catalog.failed.has(subclassId)) loading = true;
    }
    const owner = pcAcquireOwner(option, { build, classId, featureId });
    const feature = build.features.find(entry => `feature:${entry.id}` === owner);
    const fresh = depth > 0 || !base.previous || pcAcquireOwner(option, { build: base.previous, classId, featureId }) !== owner || owner === undefined;
    const earlierContext = fresh || !base.previous ? undefined
      : { build: base.previous, entity, classId, featureId, characterLevel: characterLevelOf(base.previous), options: catalog.options };
    const earlierKeys = new Set(earlierContext && resolveAcquirePlan(option, earlierContext).lines.map(line => line.key));
    const earlierQuestions = new Set(earlierContext && pcAcquireChoices(option, earlierContext).map(choice => choice.key));

    // A class, species or background stores its answers on itself (10-r7), but not free text: its typed (manual) choices
    // are asked, and the answer is kept as a mark on the origin, not sent to the server.
    for (const source of pcHeldFeatSources(option, build)) needed.add(source);
    // A grant that reads "if you already know it, a different spell", taken now, starts on the package the rules give. The
    // player can switch. One the character holds already is left as it is.
    const taken = feature ? savedBuild.features.some(entry => entry.id === feature.id && entry.source.catalogId === option.id)
      : owner !== undefined && pcOriginAt(savedBuild, owner)?.catalogId === option.id;
    const granter = option.kind === "feat" && option.metadata.groups ? build.background?.catalogId : undefined;
    if (granter !== undefined) needed.add(granter);
    const fallback = taken || base.defaults === false ? undefined : pcDefaultPackage(option, build, owner, base.spells)
      ?? onlyPackage(option, pcGrantedPackages(option, { build, classId, featureId, characterLevel, options: catalog.options }));
    // An untouched default is worked out again, not read back as the player's answer.
    const typed: ChoiceDrafts = Object.fromEntries(Object.entries(answers.choices[id] ?? {}).filter(([, draft]) => !draft.fallback));
    let draftedPackage: DraftedPackage | undefined;
    if (fallback && !typed[fallback.key] && !feature?.choices.some(entry => entry.key === fallback.key)) {
      const alternativeId = packages.get(id) ?? fallback.alternativeId;
      const question = pcBranchChoices(option).find(choice => choice.key === fallback.key);
      const label = question?.kind === "proficiency" ? question.values.find(entry => entry.value === alternativeId)?.label : undefined;
      if (label) {
        typed[fallback.key] = { picks: [{ key: alternativeId, label }], dirty: true, fallback: true };
        draftedPackage = { id, option, owner, alternativeId, own: new Set() };
        drafts.push(draftedPackage);
      }
    }
    // A pick that follows another feature's saved answer is made by it, for a feature taken now or when that answer moves.
    const repairId = item.repair && `${id}|${item.repair.key}`;
    const repair = repairId && answers.ticks[repairId];
    const followed = fresh || item.following || repair ? pcFollowedPicks(option, build, feature?.classId ?? classId) : new Map<string, never>();
    for (const [key, target] of followed) {
      const held = feature?.choices.find(answer => answer.key === key)?.selections[0];
      if (held?.catalogId === target.id) delete typed[key];
      else typed[key] = { picks: [{ key: `${target.id}`, label: target.name, catalogId: target.id }], dirty: true, fallback: true };
    }
    for (const [key, alternative] of fresh || item.following ? pcFollowedPackages(option, build, feature?.classId ?? classId) : []) {
      if (feature?.choices.find(answer => answer.key === key)?.selections[0]?.key === alternative.key) delete typed[key];
      else typed[key] = { picks: [alternative], dirty: true, fallback: true };
    }
    // The casting ability of the feat it follows, once that one's answer moved. With several to follow the player chooses.
    let openAbilities: ReadonlySet<string> | undefined;
    if (item.following && feature) {
      const question = option.choices.find(choice => choice.key === PC_INITIATE_ABILITY);
      const abilities = question && pcInitiateAbilities(option, { build, featureId, characterLevel, options: catalog.options, selections: feature.choices });
      const held = feature.choices.find(answer => answer.key === PC_INITIATE_ABILITY)?.selections[0]?.key;
      const moves = question?.kind === "ability" && held !== undefined && abilities !== undefined && !abilities.has(held);
      const value = moves && abilities.size === 1 ? question.values.find(entry => abilities.has(entry.value)) : undefined;
      if (moves && abilities.size > 1) openAbilities = abilities;
      if (value) typed[PC_INITIATE_ABILITY] = { picks: [{ key: value.value, label: value.label }], dirty: true, fallback: true };
      // An answer given while the question stood otherwise does not count.
      else if (!openAbilities || typed[PC_INITIATE_ABILITY]?.picks.some(pick => !abilities!.has(pick.key))) delete typed[PC_INITIATE_ABILITY];
    }
    const reachedWith = (drafted?: PcFeatureChoice[], lineages?: readonly number[]) => askedSubstitutes(option, { build, classId, featureId, characterLevel, options: catalog.options, selections: drafted, lineages, taking: !taken },
      pcAcquireChoices(option, { build, classId, featureId, characterLevel, options: catalog.options, selections: drafted, lineages })).choices
      .filter(choice => !isPcOriginKind(option.kind) || (choice.kind === "manual" || !(choice.kind === "spell" && (choice.filter.known || choice.key.includes("-expanded-")))));
    // A package or lineage drafted here decides which choices are asked (14b): the questions are read again with it.
    const first = reachedWith();
    // A spell the text says you know until you exchange it starts the question (XPHB p189, TCE pp. 66, 68).
    // One taken or answered earlier is left alone; a new level on a held option still starts on its printed spells.
    // Exact printing first, with PHB falling back to XPHB when PHB is not imported: otherwise open and marked missing (D3).
    const missingDefaults = new Set<string>();
    const heldChoices = feature?.choices ?? (owner && isPcBuildOriginRef(owner) ? pcOriginAt(build, owner)?.choices : undefined) ?? [];
    const canDefault = base.defaults !== false && (!taken || base.previous !== undefined);
    const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    for (const choice of canDefault ? first : []) {
      if (choice.kind !== "spell" || !choice.startsAs || !base.cantrips || typed[choice.key]
        || heldChoices.some(entry => entry.key === choice.key) || (taken && earlierQuestions.has(choice.key))) continue;
      const { name, source } = choice.startsAs;
      const spell = base.cantrips.find(entry => sameText(entry.name, name) && sameText(entry.source ?? "", source))
        ?? (source.trim().toLowerCase() === "phb" ? base.cantrips.find(entry => sameText(entry.name, name) && sameText(entry.source ?? "", "xphb")) : undefined);
      if (spell) typed[choice.key] = { picks: [{ key: `new-spell-${spell.id}`, label: spell.name, spellId: spell.id }], dirty: true, fallback: true };
      else missingDefaults.add(choice.key);
    }
    const answeredHere = choicesFromDrafts(first, typed);
    // A stored answer the player emptied is gone at the save: it must not hold an alternative or a name in this preview.
    const cleared = new Set((feature?.choices ?? []).map(answer => answer.key).filter(key => typed[key]?.dirty
      && !answeredHere.errors[key] && !answeredHere.choices.some(answer => answer.key === key)
      && first.some(choice => choice.key === key && (isPcBranchChoice(key) || choice.kind === "manual"))));
    const drafted = [...answeredHere.choices, ...[...cleared].filter(isPcBranchChoice).map(key => ({ key, selections: [] }))];
    const lineages = option.kind === "species" ? draftedLineages(option, id, drafted) : undefined;
    const reached = drafted.length > 0 || lineages ? reachedWith(drafted, lineages) : first;
    // A species plan reads its lineage's detail, which names the species grants it replaces. Whether its increases and its
    // lineage's are offered also takes the background and the starting class.
    if (option.kind === "species" || option.kind === "lineage") {
      for (const other of [...lineages ?? pcSpeciesLineageIds(option, build, drafted), ...pcOriginPackageIds(build)]) {
        needed.add(other);
        if (!catalog.options.has(other) && !catalog.failed.has(other)) loading = true;
      }
    }
    const manualKeys = new Set(reached.filter(choice => choice.kind === "manual").map(choice => choice.key));
    // A spellcasting ability its spell source never took is asked again, with no answer drawn (P7-origin-R1).
    const isAnswered = (choice: PcCatalogChoice) => feature !== undefined && pcFeatureChoiceAnswered(build, option, feature, choice);
    // A half-answered typed training choice keeps its stored values as its draft, so reopening edits them (09-R6); any other
    // unanswered choice is asked fresh.
    const stored = (feature?.choices ?? []).filter(entry => !reached.some(choice => choice.key === entry.key && !isAnswered(choice) && !(choice.kind === "manual" && choice.training)));
    const { choices: given, errors } = choicesFromDrafts(reached, typed);
    const kept = (feature?.choices ?? []).filter(answer => !cleared.has(answer.key));
    const selections = given.length > 0 || cleared.size > 0 ? pcAskedAnswers(option, answersMerged(kept, given)) : undefined;
    // A substitute kept after its trigger went is asked again, as a row to look at, though it is answered (09-R3).
    const { review } = askedSubstitutes(option, { build, classId, featureId, characterLevel, options: catalog.options, selections, lineages, taking: !taken }, reached);
    const opened = reached.flatMap(choice => openAbilities && choice.key === PC_INITIATE_ABILITY && choice.kind === "ability"
      ? [{ ...choice, values: choice.values.filter(({ value }) => openAbilities.has(value)) }] : []);
    const asked = item.only ? opened : reached.filter(choice => !followed.has(choice.key)).filter(choice => fresh || item.editing || !isAnswered(choice) || review.includes(choice.key));
    let dropped: UnsureTraining | undefined;
    const before = { build, entity };
    const featuresBefore = build.features;
    // A copy of a repeatable option given up here goes before the answer that keeps the others is read.
    const givenUp = owner && !item.answered ? pcGivenUpCopies(build, owner, given) : [];
    if (givenUp.length > 0) {
      const going = givenUp.flatMap(gone => [gone, ...pcPickedFrom(build, gone.id).gone]);
      for (const goneId of [...going.map(({ source }) => source.catalogId), ...pcPickedSpeedOwnerIds(build, going), ...pcHeirOptionIds(build, givenUp)]) if (goneId !== undefined) needed.add(goneId);
      const held = build;
      ({ build, entity } = pcWithoutPickedFeatures({ build, entity }, givenUp, catalog.options, undefined, base.states));
      const settled = withoutGoneTraining(held, build);
      ({ build } = settled);
      dropped = settled.unsure;
    }
    if (feature && selections) {
      build = { ...build, features: build.features.map(entry => entry.id === feature.id ? { ...entry, choices: selections } : entry) };
      // A class feature's pick given anew gives up the feature held for the old one, as an origin's does below.
      if (owner && !item.answered && (option.metadata.groups || option.choices.some(choice => pcAdoptsHeld(option, choice))
        || build.features.some(entry => entry.from?.ref === owner))) {
        const selected = pcSelectedBranches(option, selections);
        const going = pcDisplacedFeatures(build, owner, option, selected, given).flatMap(gone => [gone, ...pcPickedFrom(build, gone.id).gone]);
        for (const { source } of going) if (source.catalogId !== undefined) needed.add(source.catalogId);
        for (const id of [...pcPickedSpeedOwnerIds(build, going), ...pcHeirOptionIds(build, going)]) needed.add(id);
        const held = build;
        ({ build, entity } = pcWithoutDisplacedBranches({ build, entity }, owner, option, selected, { answers: given, options: catalog.options, states: base.states }));
        const settled = withoutGoneTraining(held, build);
        ({ build } = settled);
        dropped = settled.unsure;
      }
    }

    // A class's, subclass's, species' or background's answers are stored on it before its plan, as the save stores them
    // (`pcBuildResolver.acquire`): a later request's Expertise sees the skill this one claims, in request order (10cut-A1).
    const originAnswers = isPcBuildOriginRef(owner) && !item.answered ? given.filter(choice => !manualKeys.has(choice.key)) : [];
    // A package switched gives up the answers and picks of the one it replaces, and a pick given anew its previous one,
    // with the points they applied, as the save does (14b-R1, R2).
    if (owner && originAnswers.length > 0) {
      const selected = pcSelectedBranches(option, originAnswers, pcOriginAt(build, owner)?.choices);
      const going = pcDisplacedFeatures(pcWithOriginAnswers(build, owner, originAnswers), owner, option, selected, originAnswers);
      for (const id of [...going.flatMap(({ source }) => source.catalogId ?? []), ...pcHeirOptionIds(build, going)]) needed.add(id);
      const held = pcWithOriginAnswers(build, owner, originAnswers);
      ({ build, entity } = pcWithoutDisplacedBranches({ build: held, entity }, owner, option, selected, { answers: originAnswers, options: catalog.options, states: base.states }));
    }

    const saved = feature ? savedBuild.features.find(entry => entry.id === feature.id && entry.source.catalogId === option.id)?.choices
      : isPcBuildOriginRef(owner) && pcOriginAt(savedBuild, owner)?.catalogId === option.id ? pcOriginAt(savedBuild, owner)?.choices : undefined;
    // A feat's or optional feature's family pick is a feature of its own once its option is read (`resolveAcquirePlan`).
    for (const pickId of pcFamilyPickIds(option, selections ?? feature?.choices ?? [])) {
      needed.add(pickId);
      if (!catalog.options.has(pickId) && !catalog.failed.has(pickId)) loading = true;
    }
    // Expertise is not offered again on a skill a held option already doubled: read the owners that say so.
    if (option.choices.some(choice => choice.kind === "expertise")) {
      for (const ownerId of pcTrainingOwnerIds(build)) {
        needed.add(ownerId);
        if (!catalog.options.has(ownerId) && !catalog.failed.has(ownerId)) loading = true;
      }
    }
    const context = { build, entity, classId, featureId, characterLevel, selections, saved, options: catalog.options, lineages, leftOut: base.leftOut, taking: !taken,
      doubled: pcDoubledSkills(build, catalog.options) };
    const ownLine = `${option.id}:feature:${option.id}`;
    const owningClassId = (featureId ? feature?.classId : undefined) ?? classId;
    const unseen = new Set(base.withoutHidden && depth > 0 ? option.references.flatMap(({ option: target }) => target.hidden ? [target.id] : []) : []);
    const lines = resolveAcquirePlan(withSavedPicksHeld(option, saved), context).lines.filter(line => line.key !== ownLine && (item.only?.includes(line.key) ?? true)
      && !(line.apply?.kind === "feature" && unseen.has(line.apply.optionId))).map((line): AcquireLineView => {
      const view = { id: `${id}|${line.key}`, line };
      const entry = build.classes.find(candidate => candidate.id === classId);
      if (line.kind === "hitDie" && fresh) {
        if (line.alreadyPresent) return { ...view, state: "fixed", ticked: true };
        return { ...view, state: "add", ticked: answers.ticks[view.id] ?? false, reason: entry ? `You chose d${entry.hitDie}.` : undefined };
      }
      if (line.alreadyPresent) return { ...view, state: "held", ticked: true };
      // A held feature's spells that waited on its spellcasting ability come with the answer given here (P6-N1b).
      const waited = line.apply?.kind === "spellSource" && given.some(answer => reached.some(choice => choice.key === answer.key && isCastingAbilityChoice(choice)));
      const earlier = (!waited && earlierKeys.has(line.key)) || undefined;
      if (!line.apply) return { ...view, state: "open", ticked: false, earlier, reason: line.unticked === "class" ? "Choose the class it follows." : "Waits for your choice." };
      if (line.apply.kind === "feature" && catalog.failed.has(line.apply.optionId)) {
        return { ...view, state: "open", ticked: false, earlier, unavailable: true, reason: "Not available in this campaign." };
      }
      // An increase just picked for a new feat is meant. Any other may be in the scores already.
      const picked = line.kind === "abilityIncrease" && !isPcOriginKind(option.kind) && given.some(choice => line.key.startsWith(`${option.id}:abilityIncrease:choice.${choice.key}.`));
      const reason = earlier ? "Offered at an earlier level."
        : line.unticked === "abilityIncrease" && !picked ? "Tick it if your scores do not include it yet."
          : line.unticked === "choice" ? "Depends on a choice."
            : typedTwin(build, line);
      const detail = capacityText(line, option, owningClassId, selections ?? feature?.choices ?? [])
        ?? (line.apply.kind === "classRules" ? castingText(line.apply.spellcasting)
          : line.apply.kind === "feature" && line.apply.level !== undefined ? `Level ${line.apply.level}` : undefined);
      return { ...view, state: "add", earlier, reason, detail, ticked: answers.ticks[view.id] ?? reason === undefined };
    });
    // An Expertise choice offers the skills the character is proficient in, with those this plan gives (N2): only
    // a proficiency line that is ticked, as the server raises a skill only when its proficiency is sent (F3-R1).
    // An unticked one leaves the pick in place, an error until it is ticked again or the pick changes. A skill another
    // answer claims stays out either way (10cut-A3).
    const givenHere = lines.flatMap(({ line, state, ticked }) => line.apply?.kind === "skill" && !line.apply.rank && state === "add" && ticked ? [line.apply.skill] : []);
    // A tool this plan gives before its Expertise (02-R10: PHB Rogue's thieves' tools), ticked.
    const toolsHere = lines.flatMap(({ line, state, ticked }) => line.apply?.kind === "training" && line.apply.list === "tools" && !line.apply.rank && state === "add" && ticked ? [line.apply.value] : []);
    // As the plan judges them: in order, a skill an earlier Expertise choice of this option took is not offered to a later
    // one (10cut-A3).
    const planned = context.selections ?? feature?.choices ?? [];
    const issue = pcAbilityIssue(option, given, lines.map(view => view.line), new Set(lines.filter(view => view.ticked).map(view => view.line.key)), entity.abilityScores);
    if (issue) errors[issue.key] = issue.message;
    for (const { key, selections: picked } of given) {
      const others = pcSameListPicks(option, key, planned);
      if (picked.some(pick => pick.spellId !== undefined && others.has(pick.spellId))) errors[key] = "Another choice of this option already has this spell.";
    }
    const repeated = pcRepeatedNames(option, planned);
    for (const { key } of given) if (repeated.has(key)) errors[key] = "Another choice of this option already names this.";
    const reserved = new Set<PcSkill>();
    const eligibleFor = new Map<string, Set<PcSkill>>();
    for (const choice of reached) {
      if (choice.kind !== "expertise") continue;
      const eligible = pcExpertiseSkills(build, owner, [choice.key, ...planned.map(answer => answer.key)], givenHere);
      pcDoubledSkills(build, catalog.options).forEach(skill => eligible.delete(skill));
      reserved.forEach(skill => eligible.delete(skill));
      for (const pick of planned.find(answer => answer.key === choice.key)?.selections ?? []) {
        const skill = pcExpertiseSkillOf(pick.key);
        if (skill && eligible.has(skill)) reserved.add(skill);
      }
      eligibleFor.set(choice.key, eligible);
    }
    // A weapon mastery award offers the kinds no other award of the character holds; a kind this answer keeps stays, so it
    // can be let go, and is flagged. Later awards of this stop are judged after the loop.
    const masteryTaken = (key: string) => pcMasteryTaken(build, catalog.options, owner ?? `feature:${id}` as PcOriginRef, key);
    for (const choice of reached) {
      if (!isPcMasteryChoice(choice)) continue;
      const picked = given.find(answer => answer.key === choice.key)?.selections.map(pick => pick.key) ?? [];
      if (picked.length) masteryGiven.push({ node: id, key: choice.key, values: picked });
      if (picked.some(value => masteryTaken(choice.key).has(value))) errors[choice.key] = MASTERY_TAKEN;
    }
    // Two training substitutes never take the same value: what one holds is left out of the other's list.
    const substituteKeys = new Set(reached.filter(choice => choice.kind === "proficiency" && choice.substituteFor).map(choice => choice.key));
    const offered = asked.map(choice => {
      if (isPcMasteryChoice(choice)) {
        const taken = masteryTaken(choice.key);
        const picked = given.find(answer => answer.key === choice.key)?.selections ?? [];
        return { ...choice, values: choice.values.filter(value => !taken.has(value.value) || picked.some(pick => pick.key === value.value)) };
      }
      if (choice.kind === "proficiency" && choice.substituteFor) {
        const taken = new Set(given.filter(answer => answer.key !== choice.key && substituteKeys.has(answer.key)).flatMap(answer => answer.selections.map(pick => pick.key)));
        return { ...choice, values: choice.values.filter(value => !taken.has(value.value)) };
      }
      if (choice.kind !== "expertise") return choice;
      const eligible = eligibleFor.get(choice.key) ?? new Set<PcSkill>();
      const picked = given.find(answer => answer.key === choice.key)?.selections ?? [];
      // What the saved answer already raised stays offered; a tool already at Expertise is not offered anew (09-R5).
      const heldAnswers = base.previous ? feature ? base.previous.features.find(entry => entry.id === feature.id)?.choices
        : isPcBuildOriginRef(owner) ? pcOriginAt(base.previous, owner)?.choices : undefined : undefined;
      const own = heldAnswers?.find(answer => answer.key === choice.key)?.selections.map(pick => pick.key) ?? [];
      // A typed value (`skill:stealth`, `tool:thieves-tools`) is offered as the plan judges it.
      const offers = (key: string) => {
        // A skill the saved answer raised stays its own pick while it is held, though a fixed grant doubles it too.
        const skill = pcExpertiseSkillOf(key);
        if (own.includes(key) && skill && pcHoldsTraining(build, "skill", skill)) return true;
        const value = choice.values.find(entry => entry.value === key);
        return value ? pcExpertiseOffers(value, eligible, build, toolsHere, own) : eligible.has(key as PcSkill);
      };
      const ineligible = picked.filter(pick => !offers(pick.key));
      const unticked = ineligible.filter(pick => lines.some(view => view.state === "add" && !view.ticked
        && view.line.apply?.kind === "skill" && !view.line.apply.rank && view.line.apply.skill === pcExpertiseSkillOf(pick.key)));
      if (unticked.length > 0) errors[choice.key] = `${unticked.map(pick => pick.label).join(", ")}: its proficiency is not added here. Tick it again, or choose another skill.`;
      else if (ineligible.length > 0) errors[choice.key] = "Choose skills the character is proficient in.";
      return { ...choice, values: choice.values.filter(value => offers(value.value) || picked.some(pick => pick.key === value.value)) };
    });
    const gone = () => featuresBefore.filter(entry => !build.features.some(kept => kept.id === entry.id));
    // A feat that lost its pick here and has no other owner this player can see.
    const checks = featuresBefore.filter(({ id: heldId, from }) => from && build.features.some(kept => kept.id === heldId && pcCopyOwner(kept) === undefined && !kept.sourceParagraphs && kept.category === "feat"))
      .map(entry => entry.name);
    const hiddenPicks = new Map<string, string>();
    // A redacted pick has no catalog ID. The saved selection's key still distinguishes it from a retained copy.
    for (const answer of saved ?? []) {
      const draft = typed[answer.key];
      if (!draft?.dirty) continue;
      for (const pick of answer.selections) {
        if (pick.catalogId !== undefined || draft.picks.some(kept => kept.key === pick.key)) continue;
        const hidden = savedBuild.features.some(entry => entry.from && entry.from.ref === owner && entry.from.choice === answer.key
          && entry.source.catalogId === undefined && entry.name === pick.label && base.states?.[`feature:${entry.id}`]);
        if (hidden) {
          checks.push(pick.label);
          hiddenPicks.set(pick.label, answer.key);
        }
      }
    }
    const node: AcquireNode = {
      ...(hiddenPicks.size ? { hiddenPicks } : {}),
      id, option, removes: [], ...(checks.length ? { checks } : {}), depth, ...(depth > 0 && feature ? { ownerId: feature.id } : {}), ...(openAbilities && feature ? { follows: feature } : {}), fresh, lines, errors, review, given,
      choices: offered.filter(choice => !earlierQuestions.has(choice.key))
        .map(choice => missingDefaults.has(choice.key) ? { ...choice, missingDefault: true } : choice), earlierChoices: offered.filter(choice => earlierQuestions.has(choice.key)), reached: offered,
      drafts: {
        // A half-answered typed training choice starts from the values it still holds, one per line.
        ...Object.fromEntries(Object.entries(item.partial ?? {}).map(([key, picks]) => [key, manualKeys.has(key) ? { picks: [], text: picks.map(pick => pick.label).join("\n") } : { picks }])),
        // A held feature's answer given in part, or left short by a lost pick, keeps what it holds, so the next pick
        // completes the answer sent (12-R2, 09-R3).
        ...Object.fromEntries(reached.flatMap(choice => {
          const held = !item.answered && feature && (PC_PICKED_CHOICES.has(choice.kind) || isPcMasteryChoice(choice)) && !isAnswered(choice)
            ? feature.choices.find(entry => entry.key === choice.key) : undefined;
          const picks = held && pcHeldPicks(build, choice, held);
          return picks?.length ? [[choice.key, { picks }]] : [];
        })),
        ...draftsFromChoices(reached, item.answered ? [] : openAbilities ? stored.filter(answer => answer.key !== PC_INITIATE_ABILITY) : stored), ...typed,
      },
    };
    // A spell answered anew leaves its old copy at the save (`applyAcquireLines`), so that is a loss to name too.
    const answersSpell = owner !== undefined && given.some(answer => reached.some(choice => choice.kind === "spell" && choice.key === answer.key));
    const released = answersSpell ? pcReconcileSpellGrants(before.build, isPcBuildOriginRef(owner) ? pcWithOriginAnswers(build, owner, originAnswers) : build) : build;
    const heldSpells = new Set(released.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
    if (gone().length || (answersSpell && before.build.spellSources.some(source => source.spells.some(spell => !heldSpells.has(spell.id))))) {
      replacements.set(node, { before, released: { build: released, entity } });
    }
    if (answersSpell) {
      // Which question gave each copy that goes, by the grant mark's choice.
      const marks = pcSpellMarks(pcOriginAt(before.build, owner));
      const lost = before.build.spellSources.flatMap(source => source.spells).filter(spell => !heldSpells.has(spell.id));
      node.spellLosses = Object.fromEntries(reached.filter(choice => choice.kind === "spell").map(choice => {
        const ids = new Set(marks.filter(mark => mark.choice === pcSpellKey(choice.key)).map(mark => mark.id));
        return [choice.key, lost.filter(spell => ids.has(spell.id)).map(spell => spell.name)];
      }));
    }
    nodes.push(node);
    if (item.repair && repairId && !repair) lines.push({ id: repairId, line: item.repair, state: "add", ticked: false });
    // A counter that follows an answered ability counts the score this save leaves, so it is read once every line is applied.
    if (option.metadata.poolRules?.some(rule => typeof rule.uses === "object")) for (const view of lines) {
      if (view.state === "add" && view.line.apply?.kind === "pool") settledLater.push(() => { view.detail = capacityText(view.line, option, owningClassId, planned); });
    }

    if (issue) return;
    // Held training the save may release with the pick this one replaces. The save adds it, or takes it as held already.
    const doubted = ({ line, state, id: lineId }: AcquireLineView) => {
      const identity = pcTrainingMark(line.apply);
      return state === "held" && answers.ticks[lineId] !== false && identity !== undefined && !!unsure?.(identity);
    };
    for (const group of batches(lines.filter(view => (view.state === "add" && view.ticked) || doubted(view)).map(view => view.line))) {
      const own = isPcOriginKind(option.kind) ? given.filter(choice => !manualKeys.has(choice.key)) : given;
      const sent = item.answered || own.length === 0 ? undefined : own;
      if (group.length === 0 && !sent) continue;
      requestNodes.push(id);
      requests.push({
        optionId: option.id, ...(classId ? { classId } : {}), ...(featureId ? { featureId } : {}), ...(sent ? { selections: sent } : {}), keys: group.map(line => line.key),
      });
      const before = new Set<PcFeature["id"]>(build.features.map(entry => entry.id));
      const options = new Map(catalog.options);
      for (const { apply } of group) {
        if (apply?.kind !== "feature" || options.has(apply.optionId)) continue;
        needed.add(apply.optionId);
        loading = true;
      }
      const spells = new Map(group.flatMap(({ key, apply }) => apply?.kind === "spell"
        ? [[key, { name: apply.spell.name, level: 1, ...(apply.spell.spellId !== undefined ? { spellId: apply.spell.spellId } : {}) } as Omit<PcSpell, "id" | "availability">] as const] : []));
      const next = applyAcquireLines(option, { ...context, build, entity: { ...base.entity, ...entity } }, group, { options, spells, newId: prefix => `preview-${prefix}-${++ids}`, stored: base.previous, recordAwards: true });
      const had = new Set(build.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
      for (const spell of next.build.spellSources.flatMap(source => source.spells)) if (!had.has(spell.id)) draftedPackage?.own.add(spell.id);
      build = next.build;
      entity = pcAcquireEntity(next.entity);
      if (depth >= MAX_DEPTH) continue;
      const added = new Map(build.features.filter(entry => !before.has(entry.id)).map(entry => [entry.source.catalogId, entry]));
      // By level, so a save that takes an earlier level's pick with a later feature reaches the scores two saves would.
      for (const { key, apply } of group.toSorted((a, b) => (a.level ?? 0) - (b.level ?? 0))) {
        if (apply?.kind !== "feature") continue;
        const granted = added.get(apply.optionId);
        if (!granted) continue;
        const view = lines.find(candidate => candidate.line.key === key);
        if (view) view.grantedFeature = granted;
        // A feat's or optional feature's pick can follow no class. Naming one would find an older copy the class holds.
        const ownClass = granted.classId === undefined && granted.from?.ref.startsWith("feature:") ? undefined : classId;
        visit({ optionId: apply.optionId, ...(ownClass ? { classId: ownClass } : {}) }, `${id}>${copyKey(option.id, key, apply.optionId, planned)}`, depth + 1, dropped ?? unsure);
      }
    }
    // A subclass's lines take the class features it replaces.
    if (option.kind === "subclass") node.removes = gone().map(entry => entry.name);
  };
  // Answer a held source before the level grants a follower. Its nested visit then takes
  // the correct pick once, even when the player drafted a different answer there first.
  const answeredHere = (item: AcquireItem) => item.featureId && Object.values(answers.choices[acquireItemId(item)] ?? {}).some(draft => draft.dirty && !draft.fallback);
  const sources = new Set(items.filter(item => {
    const option = answeredHere(item) && catalog.options.get(item.optionId);
    return option && pcFollowerIds(option).size > 0;
  }));
  // A held follower can itself mention a later feature. Resolve its source first even
  // when the sheet lists the follower above it.
  const level = (item: AcquireItem) => catalog.options.get(item.optionId)?.level ?? 0;
  const ordered = [...sources].sort((a, b) => level(a) - level(b));
  const following = new Map<PcFeatureId, AcquireItem>();
  for (const item of [...ordered, ...items.filter(item => !sources.has(item))]) {
    const follower = item.featureId && following.get(item.featureId);
    visit(follower ? { ...item, ...follower } : item, acquireItemId(item), 0);
    const option = item.editing || sources.has(item) ? catalog.options.get(item.optionId) : undefined;
    if (!option || !nodes.some(node => node.id === acquireItemId(item) && node.given.length > 0)) continue;
    for (const { id: featureId, classId, source } of pcFollowers(option, start, start.features.find(entry => entry.id === item.featureId)?.classId ?? item.classId)) {
      // Level-up already visits held features under their own draft IDs. Use that visit
      // for both the inferred pick and any other answers the player gave there.
      if (following.has(featureId)) continue;
      const linked: AcquireItem = { optionId: source.catalogId!, featureId, ...(classId ? { classId } : {}), following: true };
      following.set(featureId, linked);
      if (!items.some(entry => entry.featureId === featureId)) visit(linked, acquireItemId(linked), 0);
    }
    if (!item.editing) continue;
    // A held feat that casts with this one's ability takes the new one, and nothing else of its plan.
    const casters = new Set(nodes.flatMap(({ option: { id, kind }, given, reached }) => kind === "feat"
      && given.some(answer => reached.some(choice => choice.kind === "ability" && choice.key === answer.key)) ? [id] : []));
    if (!casters.size) continue;
    for (const { source: { catalogId }, category } of build.features) {
      if (catalogId === undefined || category !== "feat") continue;
      needed.add(catalogId);
      if (!catalog.options.has(catalogId) && !catalog.failed.has(catalogId)) loading = true;
    }
    for (const { id: featureId, classId, source } of pcAbilityFollowers(casters, build, catalog.options)) {
      if (featureId === item.featureId || catalog.options.get(source.catalogId!)?.placement?.hidden) continue;
      const follower: AcquireItem = { optionId: source.catalogId!, featureId, ...(classId ? { classId } : {}), following: true, only: [] };
      visit(follower, acquireItemId(follower), 0);
    }
  }
  settledLater.forEach(settle => settle());
  noteLineageLosses();
  // Each award also leaves out what the stop's other awards pick, in both directions; a kind picked twice is flagged on both.
  for (const node of nodes) {
    const elsewhere = (key: string) => new Set(masteryGiven.filter(entry => entry.node !== node.id || entry.key !== key).flatMap(entry => entry.values));
    const narrow = (choice: PcCatalogChoice): PcCatalogChoice => {
      if (!isPcMasteryChoice(choice)) return choice;
      const taken = elsewhere(choice.key);
      const picked = node.drafts[choice.key]?.picks ?? [];
      if (picked.some(pick => taken.has(pick.key))) node.errors[choice.key] = MASTERY_TAKEN;
      return { ...choice, values: choice.values.filter(value => !taken.has(value.value) || picked.some(pick => pick.key === value.value)) };
    };
    node.choices = node.choices.map(narrow);
    node.earlierChoices = node.earlierChoices.map(narrow);
    node.reached = node.reached.map(narrow);
  }
  // As the save does: a selected formula whose last owner a displaced pick took goes, unless a new pick grants it (02-R2).
  build = pcWithoutLostArmorFormula(stored ?? base.build, build);
  // And the printed text of a species or background linked here, one copy with its lineage's.
  build = pcSettledOriginTexts(stored ?? base.build, build, catalog.options, { newId: () => `preview-feature-${++ids}` as PcFeatureId });
  // The table of a feat whose slot pays for another's spells follows that one (Potent Dragonmark).
  const tables: SlotTableView[] = [];
  const read = (id: number) => {
    needed.add(id);
    if (!catalog.options.has(id) && !catalog.failed.has(id)) loading = true;
    return catalog.options.get(id);
  };
  for (const { ref, optionId } of pcSlotOwners(build)) {
    const option = read(optionId);
    if (!option) continue;
    pcHeldFeatSources(option, build).forEach(read);
    const change = pcSlotTableChange(build, ref, option, catalog.options);
    if (!change) continue;
    const spells = new Map(change.lines.flatMap(({ key, apply }) => apply?.kind === "spell" ? [[key, { name: apply.spell.name, level: 1 }] as const] : []));
    build = pcWithSlotTable(change, entity, catalog.options, spells, prefix => `preview-${prefix}-${++ids}`);
    if (change.goes.length || spells.size) tables.push({ name: option.name, goes: change.goes, comes: change.lines.map(line => line.label) });
  }
  // Wait for all the new grants before naming losses. Origin answers leave training release to the server.
  for (const [node, { before, released }] of replacements) {
    const training = withoutGoneTraining(before.build, build);
    const losses = featureLosses(before, { build: training.build, entity }, catalog.options, base.states, training.unsure);
    const own = replacements.size > 1 ? replacementLosses(before, released, catalog.options, base.states, losses) : losses;
    // The feature that goes stands before what its species loses with it.
    node.removes = [...new Set([...own.removes, ...node.removes])];
    const checks = [...new Set([...node.checks ?? [], ...own.checks])];
    if (checks.length) node.checks = checks;
  }
  if (pcMayChangeHiddenTable(savedBuild, build, catalog.options)) tables.push({ hidden: true });
  return { drafted: drafts, preview: {
    nodes, requests, requestNodes, build, entity, needed: [...needed], loading, unavailable, tables,
    invalid: nodes.some(node => Object.keys(node.errors).length > 0),
  } };
}

type LossState = { build: PcBuild; entity: PcAcquireEntity };

/** Compare with the settled replacement. A new copy of the same grant has a different local ID. */
export function featureLosses(
  before: LossState, next: LossState, options: AcquireCatalog["options"], states: PcSheet["catalogStates"], unsure?: UnsureTraining,
) {
  const traits = pcReconcileTraits(before.build, next);
  const after = { build: traits.build, entity: pcReleasePickedSpeeds(before.build, traits, options) };
  const { rows } = pcRemovedEntries(before.build, after.build, options);
  const names = pcLostTrainingAndTraits(before, after);
  for (const tool of before.build.toolExpertise ?? []) {
    if (!after.build.toolExpertise?.includes(tool)) names.push(`${tool} Expertise`);
  }
  for (const sense of before.entity.senses ?? []) {
    if (after.entity.senses?.includes(sense)) continue;
    const range = /^(.+?)\s+(\d+)(.*)$/.exec(sense);
    if (range && after.entity.senses?.some(text => {
      const kept = /^(.+?)\s+(\d+)(.*)$/.exec(text);
      return kept && kept[1].toLowerCase() === range[1].toLowerCase() && Number(kept[2]) >= Number(range[2]);
    })) continue;
    names.push(titleCase(sense));
  }
  for (const [mode, distance] of Object.entries(before.entity.speeds)) {
    if (distance !== undefined && (after.entity.speeds[mode] ?? 0) < distance) names.push(`${titleCase(mode)} speed ${distance} ft.`);
  }
  const walking = new Set(pcGrantedEffects(after.build).walking.map(entry => entry.mode));
  for (const { mode } of pcGrantedEffects(before.build).walking) {
    if (!walking.has(mode) && before.entity.speeds[mode] === undefined) names.push(`${titleCase(mode)} speed equal to walking speed`);
  }
  const key = (row: typeof rows[number]) => `${row.what}:${row.label.trim().toLowerCase()}`;
  const returned = new Set(pcRemovedEntries(after.build, before.build, options).rows.map(key));
  const lost = rows.filter(row => !returned.has(key(row)));
  // An unseen owner could still grant the training or trait. Only the locked save can tell.
  const hidden = pcTrainingOwners(after.build).some(({ ref, origin }) => origin.catalogId === undefined && states?.[ref]);
  const checks = hidden ? [...new Set(names.splice(0))] : [];
  if (unsure) checks.push("Proficiencies");
  const removes = [...new Set([...lost.map(row => row.label), ...names])];
  return { after, rows: lost, names, checks, removes };
}

/** For simultaneous edits, intersect each release with the losses left after all the new grants. */
export function replacementLosses(
  before: LossState, next: LossState, options: AcquireCatalog["options"], states: PcSheet["catalogStates"],
  settled?: { removes: string[]; checks: string[] },
) {
  const training = releaseFeatureTraining(before.build, next.build, options);
  const { removes, checks } = featureLosses(before, { ...next, build: training.build }, options, states, training.unsure);
  if (!settled) return { removes, checks };
  const own = new Set([...removes, ...checks]);
  return { removes: settled.removes.filter(name => own.has(name)), checks: settled.checks.filter(name => own.has(name)) };
}

/** The mark an origin keeps for a typed answer: `choice.<key>.<text>`, beside the increases it marked as applied. */
const typedAnswerMark = (key: string, text: string) => `choice.${key}.${text.trim()}`.slice(0, PC_LIMITS.label);

/**
 * The build with the typed answers (a class's, species' or background's `manual` choices) kept as marks on
 * the origins that asked, replacing an earlier answer to the same choice. The server never sees them: it
 * keeps `applied` as sent (work item 7).
 */
export function withTypedAnswers(build: PcBuild, preview: AcquirePreview): PcBuild {
  let result = build;
  for (const node of preview.nodes) {
    if (node.depth !== 0 || !isPcOriginKind(node.option.kind)) continue;
    const classId = node.id.split("@")[1] as PcClassId | undefined;
    const ref = pcAcquireOwner(node.option, { build: result, classId });
    if (!ref) continue;
    // A typed training answer is one mark per checked value (the server's `choice.<key>.<text>`, read back one value each);
    // any other text is a single note mark.
    const marks = [...node.choices, ...node.earlierChoices].flatMap(choice => {
      if (choice.kind !== "manual") return [];
      const text = node.drafts[choice.key]?.text?.trim();
      if (!text) return [];
      const { training } = choice;
      if (!training) return [{ key: choice.key, mark: typedAnswerMark(choice.key, text) }];
      // The same real, distinct values the plan and the saved status count (09-R1).
      return pcTypedAnswer(training.kind, pcTypedLines(text), training.count).entries.map(({ text: value }) => ({ key: choice.key, mark: typedAnswerMark(choice.key, value) }));
    });
    if (marks.length === 0) continue;
    const { kind, id } = parsePcOriginRef(ref);
    const update = <T extends PcOrigin>(origin: T): T => ({
      ...origin,
      applied: [...(origin.applied ?? []).filter(mark => !marks.some(entry => mark.startsWith(`choice.${entry.key}.`))), ...marks.map(entry => entry.mark)],
    });
    result = kind === "class" ? { ...result, classes: result.classes.map(entry => entry.id === id ? { ...entry, origin: update(entry.origin) } : entry) }
      : kind === "subclass" ? { ...result, classes: result.classes.map(entry => entry.id === id && entry.subclass ? { ...entry, subclass: update(entry.subclass) } : entry) }
        : kind === "species" && result.species ? { ...result, species: update(result.species) }
          : kind === "background" && result.background ? { ...result, background: update(result.background) } : result;
  }
  return result;
}

/**
 * What a build change acquires from the catalog: a class, subclass, species or background that is new
 * or replaced, and for a class that went up, the class and its subclass again for the new levels. When
 * the character level went up, held species, background and catalog features may give more too.
 */
export function changedAcquisitions(previous: PcBuild, next: PcBuild): AcquireItem[] {
  const items: AcquireItem[] = [];
  const levelledUp = previous.classes.length > 0 && characterLevelOf(next) > characterLevelOf(previous);
  for (const entry of next.classes) {
    const held = previous.classes.find(candidate => candidate.id === entry.id);
    const optionId = entry.origin.catalogId;
    const replaced = !held || held.origin.catalogId !== optionId;
    const raised = !replaced && entry.level > held.level;
    if (optionId !== undefined && (replaced || raised)) items.push({ optionId, classId: entry.id });
    const subclassId = entry.subclass?.catalogId;
    if (subclassId !== undefined && (replaced || raised || held?.subclass?.catalogId !== subclassId)) {
      items.push({ optionId: subclassId, classId: entry.id });
    }
  }
  for (const key of ["species", "background"] as const) {
    const optionId = next[key]?.catalogId;
    if (optionId !== undefined && (optionId !== previous[key]?.catalogId || levelledUp)) items.push({ optionId });
  }
  if (levelledUp) {
    for (const feature of next.features) {
      const optionId = feature.source.catalogId;
      if (optionId !== undefined && !isPcOriginText(next, feature) && previous.features.some(entry => entry.id === feature.id)) items.push({ optionId, featureId: feature.id });
    }
  }
  return items;
}

/**
 * What the change acquires beside the plan: the new option, and what the class gets back from the old one. A moved level
 * acquires only its new class level. A replacement takes the whole option anew, even the same background.
 */
export function changeAcquisitions(sheet: PcSheet, plan: { build: PcBuild }, change: PcChange, options: ReadonlyMap<number, PcCatalogOptionDetail>): AcquireItem[] {
  if (change.kind === "class") return changedAcquisitions(sheet.build, plan.build);
  if (change.kind === "removeLevels") return [];
  const back = change.kind === "subclass" ? givenBack(sheet.build, change.classId, change.to?.catalogId, options) : [];
  if (change.to?.catalogId === undefined) return back;
  return [...back, { optionId: change.to.catalogId, ...(change.kind === "subclass" ? { classId: change.classId } : {}) }];
}

/** The class features the old subclass took the place of and the new one does not, which the class gives again. */
function givenBack(build: PcBuild, classId: PcClassId, to: number | undefined, options: ReadonlyMap<number, PcCatalogOptionDetail>): AcquireItem[] {
  const entry = build.classes.find(candidate => candidate.id === classId);
  const read = (id: number | undefined) => id === undefined ? undefined : options.get(id);
  const option = read(entry?.origin.catalogId);
  if (!entry || !option) return [];
  const only = option.references.flatMap(({ option: target, level }) => {
    const feature = { ...target, level: level ?? target.level };
    return pcReplacesClassFeature(read(entry.subclass?.catalogId), feature) && !pcReplacesClassFeature(read(to), feature)
      && (feature.level ?? 1) <= entry.level ? [`${option.id}:feature:${target.id}`] : [];
  });
  return only.length ? [{ optionId: option.id, classId, only }] : [];
}

/**
 * What an Update of a held origin also adds, as the preview of a save reads it: the `keys` picked of its own plan, then
 * what the features they add bring. `ticks` are the answers so far; a feature's own choices stay open.
 */
export function updateAdditions(ref: PcOriginRef, option: PcCatalogOptionDetail, build: PcBuild, keys: readonly string[], ticks: Readonly<Record<string, boolean>> = {}): {
  items: AcquireItem[]; answers: AcquireAnswers;
} {
  if (keys.length === 0) return { items: [], answers: NO_ANSWERS };
  const { kind, id } = parsePcOriginRef(ref);
  const classId = kind === "class" || kind === "subclass" ? id as PcClassId : build.features.find(entry => kind === "feature" && entry.id === id)?.classId;
  const item: AcquireItem = { optionId: option.id, ...(classId ? { classId } : {}), ...(kind === "feature" ? { featureId: id as PcFeatureId } : {}), only: keys };
  return { items: [item], answers: { ...NO_ANSWERS, ticks: { ...ticks, ...Object.fromEntries(keys.map(key => [`${acquireItemId(item)}|${key}`, true])) } } };
}

/** The picked `keys` and the preview's requests as `refreshOrigin` takes them: the origin's own first lines, then the rest in a save's order. */
export function updateCommandLines(option: PcCatalogOptionDetail, keys: readonly string[], requests: readonly PcAcquireRequest[]): { keys?: string[]; acquire?: PcAcquireRequest[] } {
  const acquire = requests.slice(1);
  const later = new Set(acquire.filter(({ optionId }) => optionId === option.id).flatMap(request => request.keys));
  const own = keys.filter(key => !later.has(key));
  return { ...(own.length ? { keys: own } : {}), ...(acquire.length ? { acquire } : {}) };
}

export const acquireItemId = ({ optionId, classId, featureId }: AcquireItem) => [optionId, classId, featureId].filter(Boolean).join("@");

// ─── Benefits lost on a rules change ─────────────────────────────────────────

/** A benefit the new class rules no longer give. */
export type LostRule = { label: string; poolId?: PcPoolId; classId?: PcClassId };

export function lostRules(entity: DnD5eEntityDetails, before: PcBuild, after: PcBuild): LostRule[] {
  const pools = (build: PcBuild) => calculatePcSheet(entity, build, initialPcPlayState()).pools.filter(pool => pool.kind === "arcaneRecovery");
  const left = new Set(pools(after).map(pool => pool.id));
  // Jack of All Trades is lost only where the class name gave it and nothing gives it after: an accepted feature's mark
  // or the player's own setting keeps it, so keeping it as a setting is offered only for the name fallback (08-R6).
  const byName = (build: PcBuild) => build.jackOfAllTrades === undefined && pcGrantedEffects(build).jack.size === 0 && pcJackOfAllTrades(build) !== undefined;
  return [
    ...pools(before).filter(pool => !left.has(pool.id)).map(pool => ({ label: pool.label, poolId: pool.id, classId: pool.classId })),
    ...(byName(before) && pcJackOfAllTrades(after) === undefined ? [{ label: "Jack of All Trades" }] : []),
  ];
}

/**
 * Keeps lost rules as the player's own: a counter that refills on a long rest, or the half-proficiency
 * setting. The features that used a lost pool in `before` use the counter. A rule already kept as a
 * counter of that name is not added twice.
 */
export function keepRules(build: PcBuild, lost: readonly LostRule[], before: PcBuild = build): PcBuild {
  return lost.reduce<PcBuild>((current, { label, poolId, classId }) => {
    if (!poolId) return { ...current, jackOfAllTrades: true };
    const name = current.classes.find(entry => entry.id === classId)?.origin.name ?? label;
    if (current.pools.some(pool => isPcManualPoolId(pool.id) && pool.label === label && pool.source.name === name)) return current;
    const id = newLocalId("pool") as PcManualPoolId;
    const users = new Set(before.features.filter(feature => feature.poolIds?.includes(poolId)).map(feature => feature.id));
    return {
      ...current,
      pools: [...current.pools, { id, label, capacity: 1, source: { name }, recovery: [{ on: "long", kind: "all" }] }],
      features: current.features.map(feature => !users.has(feature.id) ? feature : {
        ...feature,
        poolIds: feature.poolIds?.includes(poolId) ? feature.poolIds.map(linked => linked === poolId ? id : linked) : [...feature.poolIds ?? [], id],
      }),
    };
  }, build);
}

/**
 * Where a refused save names a line: `acquire.<n>.keys.<m>` is that line of the n-th request. Other
 * refusals of a request name its option.
 */
export function refusedLines(preview: AcquirePreview, issues: readonly { path: string; message: string }[]): { lines: Record<string, string>; other: string[] } {
  const lines: Record<string, string> = {};
  const other: string[] = [];
  for (const { path, message } of issues) {
    const match = /^acquire\.(\d+)(?:\.keys\.(\d+))?/.exec(path);
    const request = match ? preview.requests[Number(match[1])] : undefined;
    const node = match ? preview.requestNodes[Number(match[1])] : undefined;
    const key = match?.[2] !== undefined ? request?.keys[Number(match[2])] : undefined;
    if (node && key) lines[`${node}|${key}`] = message;
    else {
      const name = node ? preview.nodes.find(entry => entry.id === node)?.option.name : undefined;
      other.push(name ? `${name}: ${message}` : message);
    }
  }
  return { lines, other };
}
