import { levelSummaryGains } from "../build/levelGains.js";
import { useUnreadLoss } from "../build/useConstitutionVitals.js";
import { previewVitals, VitalsPreview } from "../build/VitalsPreview.js";
import { pcConstitutionGain, pcConstitutionHitPoints } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { Fragment, useContext, useEffect, useId, useState, type ReactNode } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogOptionIdentity, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcBuildOrigin, PcBuildSave, PcClass, PcClassId, PcFeature, PcFeatureId, PcLevelRecord, PcCustomNote } from "shared/DTO/pcSheets/types.js";
import { classCasting, PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcBookPickRows, pcSpellPickOwnerIds } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { isPcOriginKind, pcBuildOrigin, PC_KIND_CATEGORY } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcAvailableLevel, pcCoveredLevels, pcOwesRoll, pcTotalLevel, pcWithFirstMaximum } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { unmetMulticlassRequirements, type PcMulticlassClass, type PcUnmetRequirement } from "shared/domain/encounters/dnd5e/pcMulticlass.js";
import { classPrintings, demonHunterPrinting, holdsDemonHunter } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { directDemonHunter, pcSubclassLevel } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { pcConstitutionWithItems, pcHitPointBonus, pcItemHitPoints, pcItemMaximum } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { PC_LIMITS, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { DEFAULT_PLAYER_CHARACTER, PLAYER_CHARACTER_LIMITS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { eligibilityDraft, usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import {
  acquireItemId, changedAcquisitions, characterLevelOf, withTypedAnswers, keepRules, lostRules, NO_ANSWERS, refusedLines,
  type AcquireAnswers, type AcquireNode,
} from "../features/acquireDraft.js";
import { blankHint } from "../build/blankHint.js";
import type { ChoiceDraft } from "../features/ChoiceFields.js";
import { addFeature, catalogOrigin, catalogParagraphs, newLocalId, linkedName } from "../features/buildChanges.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { usePaladinOath } from "../features/PaladinOath.js";
import { PendingOptionTag } from "../features/choosers/OptionChooser.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
import { asiFeatId, asiLinesOf, choiceNoted, heldItems, isOriginFeature, originChoiceAnswered, withHeldAnswers } from "../build/buildStatus.js";
import { isCustomOrigin, liveNotes, outsideFeatureId, withNotes } from "../build/marks.js";
import { BuildLayoutContext, StopShell, useDecisionFocus, useStopEffects, type StopDecision } from "../build/BuildShell.js";
import { choiceDecisions, describeAnswer, RemovesNote, SlotTablesNote } from "../build/choiceDecisions.js";
import { StartingClassContext } from "../build/LooseEnds.js";
import { StopSummary, summaryGroups } from "../build/StopSummary.js";
import { mysticExchanges, type MysticDraft } from "../monk/MysticExchanges.js";
import {
  ClassSpellsAskedContext, ClassSpellsPanel, classSpellAsk, useOfficialGrants, classSpellAdditions, classSpellSelections, classSpellsAnswer, NO_CLASS_SPELLS, spellsToPrepare,
  useClassSpellData, useSchoolMark, useSpellChanges, withClassSpells, type ClassSpellPicks,
} from "../build/classSpells.js";
import {
  packageSpellsTaken, RefusedLines, summaryGist, tickRow, twinRows, typedTwins, useStandardPreview, withoutReplacedTwins, withPackageChoices,
} from "../build/stopLines.js";
import { ClassRulesFields } from "./ClassRulesFields.js";
import { ABILITY_NAMES } from "../play/AbilitiesAndSkills.js";
import styles from "./LevelUp.module.css";

/** Every decision of one level-up, in one object, so a host can keep it across a conflict or a step change. */
export type LevelUpState = {
  /** Custom casting rules belong to the class being levelled. */
  classRules?: Record<PcClassId, PcClass["rules"]>;
  /** The class that gains the level. */
  classId?: PcClassId;
  /** A class added at level 1: from the catalog, or typed by the player. */
  newClass?: { id: PcClassId; origin: PcBuildOrigin; hitDie?: PcClass["hitDie"]; hero?: "deathKnight" | "demonHunter"; approved?: boolean };
  /** A subclass chosen at this level. */
  subclass?: PcBuildOrigin;
  answers: AcquireAnswers;
  /** Hit points gained before Constitution: typed, rolled or the average. A first level (no class yet)
   *  sets the maximum instead: the class maximum, or the stored maximum kept as it is (design §9). */
  hitPoints: { method: "average" | "roll" | "manual" | "max" | "keep" | "total"; value: string };
  /** The total level the level-up started from (0 without a class). "Level up again" moves it to the current one. */
  startLevel: number;
  /** The subclass answer of the class that had the level, kept while another class takes it, so undoing
   *  the new class gives that answer back. */
  heldSubclass?: { subclass?: PcBuildOrigin };
  /** The class's subclass decision is offered before its level ("Show all subclasses", design §5). */
  showSubclass?: boolean;
  /** Choices answered from outside their list: the option picked is acquired as its own feature, and a note says so. */
  outside?: Record<string, { optionId: number; label: string; name: string; feature: PcFeature }>;
  /** What a typed class gives at this level, named by the player; each is added as a feature of the class at this level. */
  given?: string[];
  /**
   * The "Choose a feat" decision at an Ability Score Improvement level (work item 6): a feat picked here,
   * (blank: the level's Ability Score Improvement feat stands, and the decision stays open).
   */
  feat?: { kind: "picked"; feature: PcFeature };
  /** Class spells picked at this level (O11), by the class that takes it. */
  spells?: Partial<Record<PcClassId, ClassSpellPicks>>;
  mystic?: MysticDraft;
};

/**
 * Use the first maximum left by an undo or manual edit. Older classless builds have only the typed
 * note or a maximum different from the creation default to show what the player chose.
 */
export const initialLevelUp = (build: PcBuild, hp?: number): LevelUpState => ({
  classId: build.classes.length === 1 ? build.classes[0].id : undefined,
  answers: NO_ANSWERS,
  hitPoints: {
    method: build.classes.length > 0 ? "average" : build.startingHitPoints ??
      (build.customNotes?.some(note => note.kind === "typedValue" && note.decision === "hp") || (hp !== undefined && hp !== DEFAULT_PLAYER_CHARACTER.hp) ? "keep" : "max"),
    value: "",
  },
  startLevel: pcTotalLevel(build),
});

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });
const answered = (draft: ChoiceDraft | undefined) =>
  draft !== undefined && (draft.picks.length > 0 || draft.distribution !== undefined || Boolean(draft.text?.trim()));
const average = (faces: number) => Math.floor(faces / 2) + 1;
/** Above this many, the open choices from earlier levels wait behind one row. */
const EARLIER_SHOWN = 3;

/** "Strength 13 or Dexterity 13": any one side is enough, every ability within it is needed. */
const shortText = ({ unmet }: PcUnmetRequirement) => unmet.map(minimums =>
  Object.entries(minimums).map(([ability, minimum]) => `${ABILITY_NAMES[ability as PcAbility]} ${minimum}`).join(" and ")).join(" or ");
const classesShort = (short: readonly PcUnmetRequirement[]) => short.map(entry => `${entry.name} needs ${shortText(entry)}`).join(", ");
const multiclassClass = (option: PcCatalogOptionDetail): PcMulticlassClass =>
  ({ catalogId: option.id, name: option.name, requirements: option.metadata.multiclassRequirements });

/**
 * Where an earlier choice was first asked: its class level (a subclass's own, the level it arrives at), or Origin for a
 * species, a background or a feature taken with them (`fromOrigin`: a lineage, P6-N1b), whose open choices Origin counts.
 */
const earlierPlace = (node: AcquireNode, choice: PcCatalogChoice, fromOrigin: boolean) => {
  const level = choice.level ?? (node.option.kind === "subclass" ? node.option.level : undefined);
  return level !== undefined ? `Level ${level}`
    : node.option.kind === "species" || node.option.kind === "background" || fromOrigin ? "Origin" : "Level 1";
};

/** The build one level up, with what the state chose. */
function levelledBuild(build: PcBuild, state: LevelUpState): PcBuild {
  if (state.newClass) {
    const { id, origin, hitDie } = state.newClass;
    const added: PcClass = { id, origin, ...(state.subclass ? { subclass: state.subclass } : {}), level: 1, hitDie: hitDie ?? 8, ...(origin.catalogId === undefined ? { rules: state.classRules?.[id] ?? {} } : {}) };
    // The first class is the starting class (a stale id on a build without classes is replaced).
    const startingClassId = build.classes.length === 0 ? id : build.startingClassId ?? build.classes[0].id;
    return { ...build, classes: [...build.classes, added], startingClassId };
  }
  return {
    ...build,
    classes: build.classes.map(entry => entry.id !== state.classId ? entry : {
      ...entry, level: entry.level + 1,
      ...(entry.origin.catalogId === undefined && state.classRules?.[entry.id] ? { rules: state.classRules[entry.id] } : {}),
      ...(state.subclass && !entry.subclass ? { subclass: state.subclass } : {}),
    }),
  };
}

type LevelUpBodyProps = {
  state: LevelUpState;
  earlierOrigin: string[];
  onOrigin: () => void;
  onState: (state: LevelUpState) => void;
  onDone: () => void;
  /** Drops the answers; the stop starts again. */
  onCancel: () => void;
  /** Why Confirm cannot be pressed now (another draft holds the build), shown beside it. */
  blocked?: string;
  /** Whether this stop's save is in flight, for the host's other save and its leave guard. */
  onPendingChange?: (pending: boolean) => void;
  /** Opens on the class picker (a character just created takes its first decision, design §9, J1). */
  startWithClassPicker?: boolean;
};

/**
 * One level for the character (design §2 step 7, §4.1): the class that gains it (or a new one), a subclass at
 * its entry level, what the class, its subclass and the character's other options add at the new level
 * with their choices, and the hit points. Confirming sends one build save with the level's record.
 */
export function LevelUpBody({ earlierOrigin, onOrigin, state, onState, onDone, onCancel, blocked, onPendingChange, startWithClassPicker }: LevelUpBodyProps) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const id = useId();
  const [picker, setPicker] = useState<"class" | "subclass" | "feat" | { outside: string; kind: "feat" | "optionalFeature"; label: string; row: string } | null>(() =>
    startWithClassPicker && catalog && !state.newClass ? "class" : null);
  // At the wide layout a chooser is drawn in the workspace of its decision; otherwise it is the modal.
  const inPlace = useContext(BuildLayoutContext) === "wide";
  const focus = useDecisionFocus(picker === "class" ? "class" : undefined);
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [issues, setIssues] = useState<string[]>([]);
  // More than a few open choices from earlier levels wait behind one row until it is opened.
  const [earlierOpen, setEarlierOpen] = useState(false);
  const set = (patch: Partial<LevelUpState>) => onState({ ...state, ...patch });
  const blockedId = useId();
  useEffect(() => {
    onPendingChange?.(command.pending);
  }, [command.pending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);

  const previous = sheet.build;
  const level = characterLevelOf(previous);
  const total = pcTotalLevel(previous);
  // characterLevelOf says 1 for a build without classes too: only the total says this is the first level.
  const firstLevel = total === 0;
  const chosen = state.newClass ? undefined : previous.classes.find(entry => entry.id === state.classId);
  const oath = usePaladinOath(sheet, chosen?.id, state.subclass, chosen && chosen.level + 1);
  // Both heroes commit at creation. Their level 3 benefits still follow class progression.
  const hero = state.newClass?.hero;
  const early = hero && pcAvailableLevel(previous, sheet.play) < 3;
  const heroId = state.newClass?.origin.catalogId;
  const fixedName = hero === "demonHunter" ? "Demon Hunter" : "Oath of the Ebon Blade";
  // The scoped Demon Hunter list contains only the fixed printing, even after a GM edit.
  const options = catalog?.useSearch({ kind: "subclass", parentId: heroId, limit: 10,
    ...hero === "deathKnight" && { q: fixedName, match: "name", source: "WoW", origin: "imported" } }, { enabled: !!hero });
  const matches = (row: PcCatalogOptionSummary) => !row.placement?.hidden && (hero === "demonHunter"
    ? directDemonHunter(row, heroId)
    : row.kind === "subclass" && row.origin === "imported" && row.source === "WoW" && row.name === fixedName && row.parent?.id === heroId);
  const locked = hero && options?.status === "ready" && options.data?.rows.find(matches);
  const fixed = catalog?.useDetails(locked ? [locked.id] : []);
  const detail = locked && fixed?.options.get(locked.id);
  const reading = options?.status === "loading" || fixed?.loading;
  const fixedSubclass = detail && detail.id === locked.id && matches(detail)
    && (hero === "demonHunter" || detail.metadata.paladin === "ebon") ? detail : undefined;
  const retrySubclass = () => { options?.retry(); fixed?.refresh(); };
  const heroIssue = !hero ? undefined : reading || !fixedSubclass
    ? reading ? "Reading the fixed subclass…" : `The ${fixedName} subclass is unavailable.`
    : early && !state.newClass?.approved ? "Confirm DM permission to start below level 3." : undefined;
  const oathIssue = hero ? heroIssue : oath.issue;
  const ready = state.newClass !== undefined || chosen !== undefined;
  const leveled = ready ? Object.values(state.outside ?? {}).reduce((build, entry) => addFeature(build, entry.feature), levelledBuild(previous,
    fixedSubclass ? { ...state, subclass: pcBuildOrigin(fixedSubclass) } : state)) : previous;
  // A class that is not in the Compendium gives nothing by itself: the player names what the level gives (design §5, J4 case 3).
  const manualClass = ready && (state.newClass ? state.newClass.origin.catalogId === undefined : chosen?.origin.catalogId === undefined);
  const manualClassId = state.newClass?.id ?? chosen?.id;
  const givenBuild = manualClass && manualClassId !== undefined
    ? (state.given ?? []).reduce((build, name, index) => addFeature(build, {
      id: `${manualClassId}-given-${total + 1}-${index}-${name.length}` as PcFeatureId, name, source: { name }, category: "class", classId: manualClassId,
      acquiredAtLevel: total + 1, choices: [], paragraphs: [],
    }), leveled)
    : leveled;
  const nextEntry = givenBuild.classes.find(entry => entry.id === (state.newClass?.id ?? state.classId));
  // An option picked outside a choice's list is acquired as its own feature, through the same planned acquire.
  const outsideItems = Object.values(state.outside ?? {}).map(entry => ({ optionId: entry.optionId, featureId: entry.feature.id }));
  // A held class's stored half answers go with its item: their picks start its chooser, so a further pick keeps them (10-r7).
  const storedHeld = useAcquirePreview(catalog, { build: previous, entity: sheet.entity }, ready ? heldItems(previous).filter(item => item.featureId === undefined) : [], NO_ANSWERS).preview;
  const storedOrigins = storedHeld.nodes.filter(node => node.depth === 0 && isPcOriginKind(node.option.kind));
  const changedItems = ready ? changedAcquisitions(previous, givenBuild) : [];
  const items = ready ? [
    ...(storedHeld.loading ? changedItems : withHeldAnswers(changedItems, previous, new Map(storedOrigins.map(node => [node.option.id, node.option])))),
    ...outsideItems,
  ] : [];
  // An Ability Score Improvement level: its class feature links the feat of that name, so the stop asks "Choose a
  // feat" in place of the class-feature line (work item 6). The line is read from a first pass of the preview.
  // The class spells picked here join the build after the preview: a package default counts them by name.
  const spells = nextEntry ? classSpellAdditions(state.spells?.[nextEntry.id] ?? NO_CLASS_SPELLS).map(pick => pick.label) : [];
  const first = useAcquirePreview(catalog, { build: givenBuild, entity: sheet.entity, previous, spells }, items, state.answers).preview;
  const [asked] = asiLinesOf(first.nodes);
  const asi = asked && { lineId: asked.view.id, lineKey: asked.view.line.key, label: asked.view.line.label, feat: asked.feat };
  const asiDetail = (catalog?.useDetails ?? noDetails)(asi ? [asi.feat.id] : []).options.get(asi?.feat.id ?? -1);
  const featFor = (option: PcCatalogOptionDetail): PcFeature => ({
    id: asiFeatId(total + 1) as PcFeatureId, name: option.name, source: catalogOrigin(option), category: PC_KIND_CATEGORY[option.kind],
    ...(option.level !== undefined ? { level: option.level } : {}), acquiredAtLevel: total + 1, choices: [], paragraphs: catalogParagraphs(option),
  });
  const levelFeat = state.feat?.kind === "picked" ? state.feat.feature : state.feat === undefined && asiDetail ? featFor(asiDetail) : undefined;
  const next = levelFeat ? addFeature(givenBuild, levelFeat) : givenBuild;
  const featItems = levelFeat?.source.catalogId === undefined ? [] : [{ optionId: levelFeat.source.catalogId, featureId: levelFeat.id }];
  // The class-feature line is taken out of the plan while the decision stands in for it; not a mark of its own.
  const answers = asi ? { ...state.answers, ticks: { ...state.answers.ticks, [asi.lineId]: false } } : state.answers;
  // What a pick made here gives is taken by default (p4d-R1): a new feat's or subclass's fixed ability increase.
  const { preview, refresh, readFailed } = useStandardPreview(catalog, { build: next, entity: sheet.entity, previous, spells, requireDetails: true }, [...items, ...featItems], answers);
  // A Compendium feature named like one the player typed waits for their word, on a tick row of its own.
  const twins = ready ? typedTwins(preview.nodes, previous) : [];
  // The held options, for the features taken with the origin (below).
  const held = useAcquirePreview(catalog, { build: next, entity: sheet.entity }, ready ? heldItems(next).filter(item => item.featureId === undefined) : [], NO_ANSWERS).preview;
  const lost = items.length > 0 || (manualClassId && state.classRules?.[manualClassId]) ? lostRules(sheet.entity, previous, preview.build) : [];
  const kept = lost.filter(rule => state.answers.ticks[`keep:${rule.label}`]);

  // A subclass is offered once the class reaches the level its subclasses start at: the class says so
  // (a progression row that grants it, or its entry level); otherwise the lowest level among its subclasses.
  // A new class whose subclasses start at level 1 (PHB Sorcerer, Cleric, Warlock, Mystic) asks on level 1 too.
  const subclassClass = hero ? undefined
    : state.newClass ? { origin: state.newClass.origin, nextLevel: 1, held: false }
    : chosen && chosen.subclass === undefined ? { origin: chosen.origin, nextLevel: chosen.level + 1, held: true }
    : undefined;
  const parentId = subclassClass?.origin.catalogId;
  const classDetail = (catalog?.useDetails ?? noDetails)(parentId === undefined ? [] : [parentId]).options.get(parentId ?? -1);
  const legacyHero = chosen && !chosen.subclass && holdsDemonHunter(chosen, classDetail);
  const declared = classDetail && pcSubclassLevel(classDetail.references, classDetail.metadata.subclassEntryLevel);
  const subclasses = catalog?.useSearch({ kind: "subclass", parentId, limit: 100 }, { enabled: parentId !== undefined && declared === undefined });
  const lowestRow = subclasses?.data?.rows.reduce<number | undefined>((low, row) =>
    row.level === undefined ? low : Math.min(low ?? row.level, row.level), undefined);
  const subclassAt = declared ?? lowestRow;
  const offersSubclass = subclassClass !== undefined && (!legacyHero || parentId !== undefined)
    && ((subclassClass.held && (state.showSubclass === true || parentId === undefined))
      || (subclassAt !== undefined && subclassClass.nextLevel >= subclassAt));
  const openChoices = preview.nodes.flatMap(node => node.choices.map(choice => ({ node, choice })));
  /** Each open choice with its decision key (§3.8), when the plan has an open line for it. */
  const choiceRows = openChoices.map(({ node, choice }) => {
    const line = node.lines.find(view => !view.line.apply && !view.earlier && view.line.key.endsWith(`:choice.${choice.key}`));
    return { node, choice, decision: line ? `level:${total + 1}:line:${line.line.key}` : undefined };
  });
  // The class spells this level lets the character pick (O11), read from the class as it will be (its rules
  // come with the acquire) against what its source held before the level.
  const spellEntry = ready && !manualClass && !preview.loading && !readFailed ? preview.build.classes.find(entry => entry.id === nextEntry?.id) : undefined;
  const modifiers = Object.fromEntries(Object.entries(preview.entity.abilityScores).map(([key, score]) => [key, scoreModifier(score)])) as Record<PcAbility, number>;
  const spellClass = preview.nodes.find(node => node.option.id === spellEntry?.origin.catalogId)?.option;
  // What Spell Mastery and the like picked from the book, now and before, is no copy that keeps a spell out of it.
  const pickOwners = new Map(preview.nodes.map(node => [node.option.id, node.option]));
  // Asked from the saved build alone: the plan reads some of the same records, so a read that waited for the plan would set
  // it loading again, be dropped for that, and start over without end.
  const heldOwners = (catalog?.useDetails ?? noDetails)(ready && previous.classes.some(entry => classCasting(entry).book) ? pcSpellPickOwnerIds(previous) : []).options;
  const fromBook = new Set([preview.build, previous].flatMap(build => [...pcBookPickRows(build, id => pickOwners.get(id) ?? heldOwners.get(id))]));
  const officialGrants = useOfficialGrants(preview.build, previous);
  const spellAsk = catalog && spellEntry
    ? classSpellAsk(spellEntry, preview.build, previous, modifiers, sheet.play.preparedSpellIds, spellClass, fromBook, sheet, officialGrants) : undefined;
  const spellPicks = (spellAsk && state.spells?.[spellAsk.classId]) ?? NO_CLASS_SPELLS;
  const spellData = useClassSpellData(spellAsk, spellPicks);
  const spellsTaken = spellData.picks;
  const schoolMark = useSchoolMark(preview.build, spellEntry, spellsTaken.spells);
  const spellChanges = useSpellChanges(spellEntry);
  // The class spells this stop adds: its other choices take them as held (a `known` target may be one of them).
  const addedSpellIds = spellAsk ? classSpellAdditions(spellsTaken).flatMap(pick => pick.spellId !== undefined && pick.spell ? [pick.spellId] : []) : [];
  const exchanges = mysticExchanges(previous, spellEntry, state.mystic, addedSpellIds, mystic => set({ mystic }), command.locked);
  // A typed class without a chosen die has none: no number is shown until it is chosen (X22).
  const faces = state.newClass && state.newClass.hitDie === undefined ? undefined : nextEntry?.hitDie;
  const { con: heldCon } = sheet.entity.abilityScores;
  const { con: nextCon } = preview.entity.abilityScores;
  const [conBefore, conAfter] = [scoreModifier(heldCon), scoreModifier(nextCon)];
  // A first level sets the maximum: the class maximum (the Hit Die's faces), or the stored one kept.
  const keepMaximum = firstLevel && state.hitPoints.method === "keep";
  // "Type a total" (design §5): the maximum as a number, stored with a `typedValue` note on `hp`. The record
  // keeps the gain that total implies, so the level has hit points and Derive can sum the records later. The total
  // holds the HP bonus still owed after this level (catalog-vitals D1), which the server books inside it, so the
  // record's gain leaves it out and an Undo takes it back with its owners. So does what worn items add through Constitution.
  const typedTotal = !firstLevel && state.hitPoints.method === "total";
  const carried = sheet.inventory.items;
  const withItems = (own: number) => pcConstitutionWithItems(previous, own, carried);
  const owedHp = typedTotal ? pcHitPointBonus(preview.build) + pcItemMaximum(preview.build, sheet.calculated.itemModifiers).reduce((sum, { amount }) => sum + amount, 0)
    + pcItemHitPoints(previous, heldCon, withItems(heldCon)) - (sheet.build.hpCredit ?? 0) : 0;
  const totalValue = Number(state.hitPoints.value);
  const validTotal = typedTotal && state.hitPoints.value.trim() !== "" && Number.isInteger(totalValue)
    && totalValue >= PLAYER_CHARACTER_LIMITS.hp[0] && totalValue <= PLAYER_CHARACTER_LIMITS.hp[1];
  const hpMethod: NonNullable<PcLevelRecord["hp"]>["method"] | undefined = typedTotal ? "manual" : firstLevel ? (keepMaximum ? undefined : "max")
    : state.hitPoints.method === "max" || state.hitPoints.method === "keep" || state.hitPoints.method === "total" ? undefined : state.hitPoints.method;
  /** The maximum of the levels already held, at the Constitution this level leaves. */
  const earlierMaximum = pcConstitutionHitPoints(sheet.entity.hp, previous, previous, heldCon, nextCon, carried);
  // The total counts a roll an earlier level still owes, with what the items worn add there: they take that part with them.
  const bound = isBound(context);
  const covers = typedTotal && validTotal && !bound;
  const earlierLevels = covers ? pcCoveredLevels(previous.levels ?? [], total + 1, conAfter) : previous.levels ?? [];
  const coveredItems = covers ? (previous.levels ?? []).filter(pcOwesRoll).length * (scoreModifier(withItems(nextCon)) - conAfter) : 0;
  const rolled = typedTotal ? (validTotal ? Math.max(1, totalValue - earlierMaximum - owedHp - coveredItems - scoreModifier(withItems(nextCon))) : undefined)
    : hpMethod === "max" ? faces
      : hpMethod === "average" ? (faces ? average(faces) : undefined) : Number(state.hitPoints.value);
  const validRoll = typedTotal ? validTotal
    : hpMethod !== undefined && rolled !== undefined && Number.isInteger(rolled) && rolled >= 1 && (!faces || rolled <= faces);
  // The level is sent at the Constitution held. The save then moves every level, this one too, for an increase taken with it.
  const levelRecord: PcLevelRecord | undefined = nextEntry && hpMethod && validRoll && rolled !== undefined
    ? { level: total + 1, classId: nextEntry.id, hp: { method: hpMethod, value: rolled }, spells: [] } : undefined;
  const baseHp = typedTotal ? (validTotal ? totalValue : undefined)
    : levelRecord && rolled !== undefined ? Math.min(PLAYER_CHARACTER_LIMITS.hp[1], (firstLevel ? 0 : sheet.entity.hp) + Math.max(1, rolled + conBefore)) : undefined;
  // The level as this save records it: what items add to it follows its own hit points, and a level without any owes them.
  const levels: PcLevelRecord[] = [...earlierLevels, ...(levelRecord && !bound ? [levelRecord] : nextEntry
    ? [{ level: total + 1, classId: nextEntry.id, spells: [], ...(keepMaximum ? {} : { rollOwed: true as const }) }] : [])];
  const newMaximum = typedTotal || baseHp === undefined ? baseHp
    : pcConstitutionHitPoints(baseHp, previous, { ...next, levels: levelRecord ? levels : previous.levels }, heldCon, nextCon, carried);
  // A maximum kept still moves as the save moves it: an increase taken with the class changes what a worn item adds.
  const keptMaximum = keepMaximum && !bound ? pcConstitutionHitPoints(sheet.entity.hp, previous, { ...next, levels }, heldCon, nextCon, carried) : undefined;
  const gained = pcConstitutionGain(previous, { ...next, levels }, heldCon, nextCon, carried);
  const movedOn = total > state.startLevel;
  const newLevel = total + 1;
  const conText = `${conAfter >= 0 ? "+" : "−"} ${Math.abs(conAfter)} CON`;
  const lostHere = useUnreadLoss(sheet, preview.build);
  const vitals = previewVitals(sheet, { ...preview, build: { ...preview.build, levels } }, state.answers,
    { base: newMaximum ?? keptMaximum, typed: typedTotal, unread: lostHere.unread, gained });
  const { maximum } = vitals;
  const maximumChanges = ready && !preview.loading && (newMaximum !== undefined || keepMaximum) && maximum !== sheet.entity.hp;
  const sources = vitals.hpSources.length ? ` (${vitals.hpSources.join(", ")})` : "";
  useStopEffects([
    // No level number until the first class is confirmed (a new character has none yet).
    ...(firstLevel ? [] : [{ label: "Level", was: String(total), now: String(newLevel) }]),
    maximumChanges ? { label: "Max HP", was: String(sheet.entity.hp), now: String(maximum) } : { label: "Max HP", now: String(sheet.entity.hp) },
  ]);

  const cannotConfirm = !ready || movedOn || command.locked || readFailed || preview.loading || lostHere.loading
    || spellData.reading || blocked !== undefined || !!oathIssue;
  const submit = async () => {
    if (cannotConfirm) return;
    const problems = [
      ...exchanges?.issues ?? [],
      ...(preview.invalid ? ["Finish or clear the half-answered choices."] : []),
      ...(spellData.missing.length > 0 ? [`${spellData.missing.join(", ")} could not be read from the Compendium: pick again or clear ${spellData.missing.length === 1 ? "it" : "them"} in Spells.`] : []),
      ...(nextEntry && state.newClass && state.newClass.hitDie === undefined ? [`Choose a Hit Die for ${nextEntry.origin.name}.`] : []),
      // A first level without a Hit Die is already asked for one above.
      ...(!bound && !firstLevel && newMaximum === undefined
        ? [typedTotal ? `Enter a maximum from ${PLAYER_CHARACTER_LIMITS.hp[0]} to ${PLAYER_CHARACTER_LIMITS.hp[1]}.`
          : faces ? `Enter hit points from 1 to ${faces}.` : "Enter the hit points gained."] : []),
    ];
    // The level as it was taken (design §3.1). Without hit points while an encounter controls them: its roll is then owed,
    // unless the first level keeps the maximum.
    // The class spells picked here are the level's own, so its finished stop can list them (10-r7).
    const record: PcLevelRecord | undefined = nextEntry && {
      level: newLevel, classId: nextEntry.id,
      ...(!bound && validRoll && hpMethod && rolled !== undefined ? { hp: { method: hpMethod, value: rolled } } : {}),
      ...(bound && !keepMaximum ? { rollOwed: true as const } : {}),
      spells: addedSpellIds,
    };
    // Custom answers of this stop are part of its one save (design §5): a note is written here and
    // removed in the save that takes the standard answer.
    const added: PcCustomNote[] = [
      ...choiceRows.flatMap((row): PcCustomNote[] => {
        if (row.decision === undefined) return [];
        const outside = state.outside?.[row.decision];
        if (outside) return [{ decision: row.decision, kind: "outsideList", label: `${row.choice.label}: ${outside.name} (outside the list)` }];
        return [];
      }),
      ...(typedTotal && validTotal ? [{ decision: "hp", kind: "typedValue" as const, label: `Maximum HP typed: ${totalValue}` }] : []),
    ];
    const taken = new Set(preview.requests.flatMap(request => request.keys.map(key => `level:${newLevel}:line:${key}`)));
    const replaced = new Set(added.map(note => note.decision));
    const kept_ = liveNotes(previous).filter(note => !replaced.has(note.decision) && !taken.has(note.decision));
    const notes = [...kept_, ...added];
    const levelled = { ...withNotes(withTypedAnswers(keepRules(withoutReplacedTwins(next, twins), kept), preview), notes), ...(record ? { levels: [...earlierLevels, record] } : {}) };
    const recorded = firstLevel ? pcWithFirstMaximum(levelled, keepMaximum) : levelled;
    const preparing = spellsToPrepare(spellAsk, spellsTaken);
    const change: PcBuildSave = {
      ...(early && state.newClass?.approved && (hero === "demonHunter"
        ? { earlyDemonHunter: true as const } : { paladinOath: { kind: "earlyHero" as const, approved: true as const } })),
      expectedRevision: sheet.revisions.build,
      ...(spellAsk && preparing.length > 0 ? {
        levelPreparation: { classId: spellAsk.classId, spellIds: preparing, expectedPlay: sheet.revisions.play },
      } : {}),
      ...(exchanges?.requests.length ? { mysticReplacements: exchanges.requests } : {}),
      // The class spells go into the class's source in this save; a class acquired here finds that source.
      build: spellAsk ? withClassSpells(recorded, spellAsk, spellsTaken) : recorded,
      ...(!bound && baseHp !== undefined ? { entity: { hp: baseHp }, ...(typedTotal ? { typedMaximum: true as const } : {}) } : {}),
      ...(preview.requests.length > 0 ? { acquire: preview.requests } : {}),
    };
    const decoded = validatePcBuildSave(oath.confirm(change));
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(vitals.confirm(decoded.value)), {
      describe: after => `${sheet.entity.name} is now level ${pcTotalLevel(after.build)}.`,
    });
    if (outcome?.kind === "ok") {
      onDone();
    } else if (outcome?.kind === "invalid" && hero && outcome.issues.some(issue => issue.path.includes(".subclass"))) {
      retrySubclass();
    } else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  /** Another class takes the level. The class that had it stays in the state with its subclass answer,
   *  so undoing the new class gives both back as they were. */
  const takeNewClass = (newClass: NonNullable<LevelUpState["newClass"]>) => set({
    newClass,
    subclass: undefined,
    heldSubclass: state.newClass ? state.heldSubclass : { subclass: state.subclass },
  });
  const takeHeldClass = (classId: PcClassId) =>
    set({ classId, newClass: undefined, subclass: undefined, heldSubclass: undefined });
  const undoNewClass = () => set({ newClass: undefined, heldSubclass: undefined, ...state.heldSubclass ?? { subclass: undefined } });
  /**
   * A class the character has takes the level as its own radio does (undoing a new class gives the
   * held answers back); another one starts at 1. The chooser leaves held classes out; this covers a pick that
   * slips past it.
   */
  const pickClass = (option: PcCatalogOptionDetail) => {
    const held = previous.classes.find(entry => entry.origin.catalogId === option.id);
    if (!held) takeNewClass({ id: newLocalId("class") as PcClassId, origin: pcBuildOrigin(option), hitDie: option.metadata.hitDie?.faces,
      hero: demonHunterPrinting(option) ? "demonHunter"
        : option.origin === "imported" && option.metadata.paladin === "deathKnight" ? "deathKnight" : undefined });
    else if (state.newClass && held.id === state.classId) undoNewClass();
    else if ((state.newClass || held.id !== state.classId) && held.level < PC_LIMITS.level) takeHeldClass(held.id);
    closePicker();
  };
  /** Opens a chooser from its decision, which comes into focus. */
  const openPicker = (kind: "class" | "subclass" | "feat") => {
    focus.set(kind);
    setPicker(kind);
  };
  /** Closes the chooser; drawn in place, it returns focus to its decision's row. */
  const closePicker = () => {
    if (picker && inPlace) focus.returnTo(typeof picker === "string" ? picker : picker.row);
    setPicker(null);
  };

  // Multiclass requirements and a subclass's species restriction are marked, never enforced. Scores are the sheet's
  // own, items included. A class or species that is typed, hidden or not yet read is unknown.
  const linkedIds = [
    ...previous.classes.flatMap(entry => entry.origin.catalogId ?? []),
    ...(state.newClass?.origin.catalogId === undefined ? [] : [state.newClass.origin.catalogId]),
    ...(previous.species?.catalogId === undefined ? [] : [previous.species.catalogId]),
    ...(state.subclass?.catalogId === undefined ? [] : [state.subclass.catalogId]),
  ];
  const judged = (catalog?.useDetails ?? noDetails)(linkedIds).options;
  const finalScores = Object.fromEntries(Object.entries(sheet.calculated.abilities).map(([key, { score }]) => [key, score])) as Record<PcAbility, number>;
  const heldClasses = previous.classes.map((entry): PcMulticlassClass => {
    const option = judged.get(entry.origin.catalogId ?? -1);
    return option ? multiclassClass(option) : { catalogId: entry.origin.catalogId, name: entry.origin.name };
  });
  const incoming = state.newClass && judged.get(state.newClass.origin.catalogId ?? -1);
  const short = unmetMulticlassRequirements(finalScores, heldClasses, incoming && multiclassClass(incoming));
  const species = judged.get(previous.species?.catalogId ?? -1);
  const speciesShort = (option: PcCatalogOptionDetail | undefined) => {
    const required = option?.metadata.requiredSpecies;
    if (!required || !species || [species.name, species.parent?.name].some(name => name !== undefined && required.includes(name))) return undefined;
    return `${required[0]} only, unless the DM allows it`;
  };
  const subclassShort = speciesShort(judged.get(state.subclass?.catalogId ?? -1));
  const heldShort = unmetMulticlassRequirements(finalScores, heldClasses);
  const heldPrintings = classPrintings.filter(({ holds }) =>
    previous.classes.some(entry => holds(entry, judged.get(entry.origin.catalogId ?? -1))));
  const classPrerequisites = {
    exclude: (row: PcCatalogOptionIdentity) => heldPrintings.some(rule => rule.printing(row)),
    notice: heldShort.length > 0 ? `Prerequisite not met for another class: ${classesShort(heldShort)}` : undefined,
    unmet: (option: PcCatalogOptionDetail) => {
      const own = unmetMulticlassRequirements(finalScores, heldClasses, multiclassClass(option)).find(entry => entry.catalogId === option.id);
      return own && `needs ${shortText(own)}`;
    },
  };

  // Classes the character has are taken from their radios, so the chooser offers only other classes.
  const heldCatalogIds = new Set(previous.classes.flatMap(entry => entry.origin.catalogId ?? []));
  const outsidePicker = typeof picker === "object" && picker !== null ? picker : undefined;
  const chooser = (
    <PcOptionPicker
      isOpen={picker !== null}
      presentation={inPlace ? "inline" : "modal"}
      title={outsidePicker ? `Pick another ${outsidePicker.kind === "feat" ? "feat" : "option"}: ${outsidePicker.label}` : picker === "feat" ? "Choose a feat" : picker === "subclass" ? `Choose ${subclassClass?.origin.name ?? ""} subclass` : firstLevel ? "Choose a class" : "Take this level in another class"}
      filter={outsidePicker ? { kind: outsidePicker.kind === "feat" ? "feat" : undefined } : picker === "feat" ? { kind: "feat" } : picker === "subclass" ? { kind: "subclass", parentId: subclassClass?.origin.catalogId } : { kind: "class" }}
      excludeIds={picker === "class" ? heldCatalogIds : undefined}
      prerequisites={picker === "class" ? (firstLevel ? undefined : classPrerequisites) : picker === "subclass" ? { unmet: speciesShort, paladinLevel: subclassClass?.nextLevel } : undefined}
      // Independent additions are judged on the pending build; class and subclass browsing stay unassigned.
      assignment={outsidePicker || picker === "feat" ? eligibilityDraft(preview.build, undefined,
        outsidePicker ? [outsideFeatureId(outsidePicker.outside)] : levelFeat ? [levelFeat.id] : []) : undefined}
      onClose={closePicker}
      onPick={option => {
        if (outsidePicker) {
          set({
            outside: { ...state.outside, [outsidePicker.outside]: {
              optionId: option.id, label: outsidePicker.label, name: option.name,
              feature: {
                id: outsideFeatureId(outsidePicker.outside), name: option.name, source: catalogOrigin(option), category: PC_KIND_CATEGORY[option.kind],
                ...(option.level !== undefined ? { level: option.level } : {}), acquiredAtLevel: total + 1, choices: [], paragraphs: catalogParagraphs(option),
              },
            } },
          });
          closePicker();
        } else if (picker === "feat") {
          set({ feat: { kind: "picked", feature: featFor(option) } });
          closePicker();
        } else if (picker === "subclass") {
          set({ subclass: pcBuildOrigin(option) });
          closePicker();
        } else pickClass(option);
      }}
      onCustom={outsidePicker || picker === "feat" || (picker === "subclass" && legacyHero) ? undefined : name => {
        if (picker === "subclass") set({ subclass: { name } });
        else takeNewClass({ id: newLocalId("class") as PcClassId, origin: { name } });
        closePicker();
      }}
    />
  );
  const inWorkspace = (kind: "class" | "subclass" | "feat") => inPlace && picker === kind ? chooser : null;

  const classAnswer = state.newClass ? `${state.newClass.origin.name} 1${firstLevel ? "" : " (new class)"}`
    : chosen ? `${chosen.origin.name} ${chosen.level} → ${chosen.level + 1}` : "Not chosen yet";
  // A level goes to one class: the usual case is the class the character has. Another class is the
  // exception, so it is one quiet button in the panel; with one class it is the only change there is.
  const changeClass = () => {
    if (previous.classes.length === 1 && catalog) openPicker("class");
    else focus.set("class");
  };
  let classAction: ReactNode;
  if (firstLevel && !state.newClass && catalog) {
    classAction = <Button size="sm" variant="primary" onClick={() => openPicker("class")}>Choose a class…</Button>;
  } else if (ready && !firstLevel && (catalog || previous.classes.length > 1)) {
    // With one class and no Compendium to take another from, the panel has nothing to change.
    classAction = <Button size="sm" variant="secondary" onClick={changeClass}>Change class…</Button>;
  }
  // One row per choice the level asks (O9), each after the row that brings it: the class's, the subclass's
  // and the feat's own, then those of the other options the character holds.
  const scores = sheet.entity.abilityScores;
  const choiceAt = new Map<string, { node: AcquireNode; choice: PcCatalogChoice }>(preview.nodes.flatMap(node => [...node.choices, ...node.earlierChoices].map(choice => [`${node.id}:${choice.key}`, { node, choice }] as const)));
  const outsideKeys = new Map<string, string>(choiceRows.flatMap(row => row.decision ? [[`${row.node.id}:${row.choice.key}`, row.decision] as const] : []));
  const rootOf = (node: AcquireNode) => node.id.split(">")[0];
  const classRoot = nextEntry?.origin.catalogId !== undefined ? acquireItemId({ optionId: nextEntry.origin.catalogId, classId: nextEntry.id }) : undefined;
  const subclassRoot = offersSubclass && nextEntry?.subclass?.catalogId !== undefined
    ? acquireItemId({ optionId: nextEntry.subclass.catalogId, classId: nextEntry.id }) : undefined;
  const featRoot = asi && levelFeat?.source.catalogId !== undefined ? acquireItemId({ optionId: levelFeat.source.catalogId, featureId: levelFeat.id }) : undefined;
  const nodesFrom = (root: string | undefined) => root === undefined ? [] : preview.nodes.filter(node => rootOf(node) === root);
  const otherNodes = preview.nodes.filter(node => ![classRoot, subclassRoot, featRoot].includes(rootOf(node)));
  /** "Pick another feat…" under a feat or optional-feature chooser: the pick is acquired as its own feature, with a note. */
  const withOutside = (rows: StopDecision[]) => rows.map((row): StopDecision => {
    const found = choiceAt.get(row.key);
    const decision = outsideKeys.get(row.key);
    if (!found || (found.choice.kind !== "feat" && found.choice.kind !== "optionalFeature")) return row;
    const { choice } = found;
    // A full question has no open line to pick outside of. Its workspace keeps the same shape, so the picker stays mounted;
    // the key keeps one question's filter out of the next one's picker.
    if (!decision || !catalog) return { ...row, workspace: <Fragment key={row.key}>{row.workspace}{null}</Fragment> };
    const outside = state.outside?.[decision];
    if (outside) {
      return {
        ...row, state: "done",
        // The tag rides the row's answer, so it stays when another decision takes focus (D4).
        answer: <>{`${outside.name} (outside the list)`}<PendingOptionTag eligibility={eligibilityDraft(preview.build)} picks={[{ key: outside.feature.id, label: outside.name, catalogId: outside.optionId }]} /></>,
        workspace: (
          <div className={styles.another}>
            <p className={styles.muted}>{outside.name} is taken from outside this list.</p>
            <Button size="sm" variant="ghost" onClick={() => set({ outside: Object.fromEntries(Object.entries(state.outside ?? {}).filter(([key]) => key !== decision)) })}>
              Reset to standard
            </Button>
          </div>
        ),
      };
    }
    const kind = choice.kind === "feat" ? "feat" : "optionalFeature";
    const picking = outsidePicker?.row === row.key;
    return {
      ...row,
      workspace: (
        <Fragment key={row.key}>
          {row.workspace}
          {picking && inPlace ? chooser : (
            <div className={styles.another}>
              <Button size="sm" variant="ghost" onClick={() => {
                focus.set(row.key);
                setPicker({ outside: decision, kind, label: choice.label, row: row.key });
              }}>{kind === "feat" ? "Pick another feat…" : "Pick another option…"}</Button>
            </div>
          )}
        </Fragment>
      ),
    };
  });
  // The rows of a group of options: one per choice, then a tick row per typed twin among what they add.
  // A "Spell package" row is a choice among the packages, and the spells of the one picked come with it (p4d-R1).
  const packaged = (rows: StopDecision[]) => withPackageChoices(rows, { preview, answers: state.answers, onAnswers: answers => set({ answers }), disabled: command.locked });
  const rowsFor = (nodes: AcquireNode[]) => !ready || nodes.length === 0 ? [] : [
    ...withOutside(packaged(choiceDecisions({
      preview: { ...preview, nodes }, answers: state.answers, onAnswers: answers => set({ answers }), scores, heldSpells: addedSpellIds,
      disabled: command.locked,
    }))),
    ...twinRows(twins.filter(twin => nodes.includes(twin.node)), state.answers, answers => set({ answers }), command.locked),
  ];
  // A held class's, species' or background's earlier choices come back on every level (X35): only those it stores no
  // answer to (or set aside) are asked, and one answered here stays while it is.
  const answeredOrigin = (option: PcCatalogOptionDetail, choice: PcCatalogChoice) => originChoiceAnswered(option, choice, next) || choiceNoted(next, option, choice);
  // The held features taken with the origin, by preview node: their earlier choices are Origin's.
  const heldOptions = new Map(held.nodes.map(node => [node.option.id, node.option]));
  const originFeatureNodes = new Set(previous.features.flatMap(feature => feature.source.catalogId !== undefined && isOriginFeature(previous, feature, heldOptions)
    ? [acquireItemId({ optionId: feature.source.catalogId, featureId: feature.id })] : []));
  const earlierRows: StopDecision[] = !ready ? [] : packaged(choiceDecisions({
    preview, answers: state.answers, onAnswers: answers => set({ answers }), scores, heldSpells: addedSpellIds, disabled: command.locked,
    keep: (choice, node, earlier) => earlier && (!isPcOriginKind(node.option.kind) || answered(node.drafts[choice.key]) || !answeredOrigin(node.option, choice)),
  })).map(row => {
    const found = choiceAt.get(row.key);
    return found ? { ...row, label: `${earlierPlace(found.node, found.choice, originFeatureNodes.has(found.node.id))} · ${row.label}` } : row;
  });

  const decisions: StopDecision[] = [{
    key: "class",
    label: firstLevel ? "Class" : `Class for level ${newLevel}`,
    state: ready && !heroIssue ? "done" : "open",
    stateLabel: heroIssue && "Pending",
    answer: classAnswer,
    unmet: state.newClass && short.length > 0 ? `Prerequisite not met: ${classesShort(short)}` : heroIssue,
    actions: classAction,
    workspace: (
      <>
        <fieldset className={styles.classes}>
          <legend className="visually-hidden">{firstLevel ? "Class" : `Class for level ${newLevel}`}</legend>
          {previous.classes.map(entry => (
            <label key={entry.id} className={styles.choice}>
              <input
                type="radio"
                name={`${id}-class`}
                checked={!state.newClass && state.classId === entry.id}
                disabled={entry.level >= PC_LIMITS.level}
                onChange={() => takeHeldClass(entry.id)}
              />
              <span>{entry.origin.name} {entry.level} → {entry.level + 1}</span>
            </label>
          ))}
          {state.newClass ? (
            <div className={styles.newClass}>
              <label className={styles.choice}>
                <input type="radio" name={`${id}-class`} checked readOnly />
                <span>{state.newClass.origin.name} 1{firstLevel ? "" : " (new class)"}</span>
              </label>
              {hero && <div>
                <strong>{fixedName} · fixed</strong>
                <p>{hero === "demonHunter"
                  ? "At Demon Hunter 3, choose Devourer, Havoc or Vengeance for your spells. Your Soul Fragments counter starts then. Restore one fragment by hand when a death qualifies."
                  : "Undead Paladin. Death Coil replaces Lay on Hands. Runeforging starts at Paladin 3."}</p>
                {!fixedSubclass && !reading && <Button size="sm" onClick={retrySubclass}>Retry subclass</Button>}
                {early && <label className={styles.choice}><input type="checkbox" checked={!!state.newClass.approved}
                  onChange={event => set({ newClass: { ...state.newClass!, approved: event.target.checked } })} />
                  My DM approved starting this hero class below level 3.</label>}
              </div>}
              {state.newClass.origin.catalogId === undefined || !state.newClass.hitDie ? (
                <label className={styles.inline}>
                  <span>Hit Die</span>
                  <select
                    value={state.newClass.hitDie ?? ""}
                    aria-invalid={state.newClass.hitDie === undefined || undefined}
                    onChange={event => {
                      set({ newClass: { ...state.newClass!, hitDie: Number(event.target.value) as PcClass["hitDie"] } });
                      // The message that asked for it is answered (X25).
                      setIssues(list => list.filter(text => !text.startsWith("Choose a Hit Die")));
                    }}
                  >
                    {state.newClass.hitDie === undefined && <option value="" disabled>Choose…</option>}
                    {PC_HIT_DICE.map(value => <option key={value} value={value}>d{value}</option>)}
                  </select>
                </label>
              ) : <span className={styles.muted}>Hit Die d{state.newClass.hitDie}</span>}
              <Button size="sm" variant="ghost" onClick={undoNewClass}>
                {firstLevel ? "Remove" : "Undo new class"}
              </Button>
            </div>
          ) : previous.classes.length === 0 && !picker && (
            <p className={styles.muted}>Choose the class this character starts in.</p>
          )}
        </fieldset>
        {chosen && chosen.subclass === undefined && !legacyHero && !offersSubclass && catalog && (
          <div className={styles.multiclass}>
            <Button size="sm" variant="ghost" onClick={() => set({ showSubclass: true })}>Show all subclasses</Button>
            <span className={styles.muted}>Offers the subclass decision before {chosen.origin.name} reaches it.</span>
          </div>
        )}
        {/* Replaced only by the chooser drawn in place: behind the modal it stays, to take focus back. */}
        {!firstLevel && catalog && !(inPlace && picker === "class") && (
          <div className={styles.multiclass}>
            <Button size="sm" variant="ghost" onClick={() => openPicker("class")}>
              {state.newClass ? "Choose a different class…" : "Take this level in another class…"}
            </Button>
            {!state.newClass && <span className={styles.muted}>Multiclassing: the level starts a new class at 1.</span>}
            {!state.newClass && short.length > 0 && <span className={styles.unmet}>Prerequisite not met: {classesShort(short)}</span>}
          </div>
        )}
        {inWorkspace("class")}
      </>
    ),
  }];
  if (manualClass) decisions.push({
    key: "given",
    label: "What this level gives",
    state: "done",
    answer: (state.given ?? []).length > 0 ? (state.given ?? []).join(", ") : "Nothing named",
    workspace: (
      <>
        <p className={styles.muted}>This class is not in the Compendium, so nothing is added for you. Name anything this level gives.</p>
        {(state.given ?? []).length > 0 && (
          <ul className={styles.decisions}>
            {(state.given ?? []).map((name, index) => (
              <li key={`${name}-${index}`} className={styles.decision}>
                <span className={styles.choiceName}>{name}</span>
                <Button size="sm" variant="ghost" aria-label={`Remove ${name}`} onClick={() => set({ given: (state.given ?? []).filter((_, at) => at !== index) })}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
        {nextEntry && isCustomOrigin(nextEntry.origin) && (
          <ClassRulesFields className={nextEntry.origin.name} rules={nextEntry.rules} disabled={command.locked}
            onChange={rules => set({ classRules: { ...state.classRules, [nextEntry.id]: rules } })} />
        )}
        <GivenFeatureInput onAdd={name => set({ given: [...(state.given ?? []), name] })} />
      </>
    ),
  });
  // A rule the relinked class no longer gives: a tick row of its own after the Class row, off by default.
  decisions.push(...lost.map(rule => tickRow({
    key: `keep:${rule.label}`,
    label: `Keep ${rule.label} as your own ${rule.poolId ? "counter" : "setting"}`,
    checked: state.answers.ticks[`keep:${rule.label}`] ?? false,
    onChange: checked => set({ answers: { ...state.answers, ticks: { ...state.answers.ticks, [`keep:${rule.label}`]: checked } } }),
    answer: state.answers.ticks[`keep:${rule.label}`] ? "Kept" : "Goes with the class's name",
    explain: `${rule.label} came from the class's name and the Compendium's rules do not include it, so it goes. Tick to keep it as your own ${rule.poolId ? "counter" : "setting"}.`,
    disabled: command.locked,
  })));
  decisions.push(...rowsFor(nodesFrom(classRoot)));


  if (offersSubclass) decisions.push({
    key: "subclass",
    label: oath.trial ? "Oath trial" : subclassClass ? `Subclass · arrives at ${subclassClass.origin.name} ${subclassAt ?? subclassClass.nextLevel}` : "Subclass",
    state: state.subclass ? "done" : "open",
    answer: state.subclass?.name ?? "Not chosen",
    ...oath.inProgress,
    unmet: subclassShort && `Prerequisite not met: ${subclassShort}`,
    actions: (
      <>
        {oath.trial && !state.subclass ? <Button size="sm" onClick={() => {
          if (oath.goal) set({ subclass: pcBuildOrigin(oath.goal) });
          focus.set("subclass");
        }}>{oath.goal ? "Complete trial…" : "Review trial…"}</Button> : !oath.trial && catalog && <Button size="sm" variant="secondary" onClick={() => openPicker("subclass")}>{state.subclass ? "Change…" : "Choose…"}</Button>}
        {state.subclass && <Button size="sm" variant="ghost" onClick={() => set({ subclass: undefined })}>Clear</Button>}
      </>
    ),
    workspace: inWorkspace("subclass") ?? oath.panel ?? (catalog ? undefined : (
      <p className={styles.muted}>The Compendium is not available here, so the subclass cannot be chosen.</p>
    )),
  });
  decisions.push(...rowsFor(nodesFrom(subclassRoot)));

  if (ready && asi) decisions.push({
    key: "feat",
    label: "Choose a feat",
    state: levelFeat ? "done" : "open",
    answer: levelFeat?.name ?? "Not chosen",
    note: asi.label,
    actions: (
      <>
        {catalog && <Button size="sm" variant="secondary" onClick={() => openPicker("feat")}>{levelFeat ? "Change…" : "Choose…"}</Button>}
        {state.feat !== undefined && <Button size="sm" variant="ghost" onClick={() => set({ feat: undefined })}>{`Use ${asi.feat.name}`}</Button>}
        {state.feat?.kind === "picked" && levelFeat?.source.catalogId !== undefined && (
          <PendingOptionTag eligibility={eligibilityDraft(preview.build)} picks={[{ key: levelFeat.id, label: levelFeat.name, catalogId: levelFeat.source.catalogId }]} />
        )}
      </>
    ),
    workspace: inWorkspace("feat"),
  });
  decisions.push(...rowsFor(nodesFrom(featRoot)));

  // A partly answered choice stays open after Confirm too, as its row says (p4-U5).
  const unanswered = openChoices.filter(({ node, choice }) => {
    const decision = outsideKeys.get(`${node.id}:${choice.key}`);
    return (!describeAnswer(choice, node.drafts[choice.key]).done || node.errors[choice.key]) && !(decision && state.outside?.[decision]);
  }).length;
  // The foot counts only what stays open after Confirm (p4a-R2): a subclass shown early or of a typed class does not.
  const subclassDue = parentId !== undefined && subclassClass !== undefined && subclassAt !== undefined && subclassClass.nextLevel >= subclassAt;
  // A Spells row not chosen in full stays open too, as its row says (p4-U5).
  const spellsBlank = spellAsk !== undefined && !classSpellsAnswer(spellAsk, spellsTaken).done;
  const blank = (offersSubclass && subclassDue && !state.subclass && !oath.trial ? 1 : 0) + (ready && asi && !levelFeat ? 1 : 0) + (ready ? unanswered : 0) + (spellsBlank ? 1 : 0);
  decisions.push(...rowsFor(otherNodes));

  if (spellAsk) {
    const told = classSpellsAnswer(spellAsk, spellsTaken);
    decisions.push({
      key: "spells",
      label: "Spells",
      note: spellAsk.className,
      state: told.done ? "done" : "open",
      answer: told.text,
      unmet: schoolMark,
      workspace: (
        <ClassSpellsPanel
          mark={schoolMark}
          changes={spellChanges}
          ask={spellAsk}
          picks={spellsTaken}
          onPicks={picks => set({ spells: { ...state.spells, [spellAsk.classId]: picks } })}
          disabled={command.locked}
        />
      ),
    });
  }


  if (exchanges) decisions.push(exchanges.decision);

  let hpAnswer: ReactNode;
  if (bound) hpAnswer = "The encounter controls hit points";
  else if (keepMaximum && !maximumChanges) hpAnswer = `Max HP stays ${sheet.entity.hp}`;
  else if (!keepMaximum && newMaximum === undefined) hpAnswer = firstLevel ? "Choose a hit die first" : typedTotal ? "Enter the total" : "Enter the roll";
  else hpAnswer = `${!firstLevel && maximum > sheet.entity.hp ? `+${maximum - sheet.entity.hp} · ` : ""}Max HP ${sheet.entity.hp} → ${maximum}${sources}`;
  if (ready) decisions.push({
    key: "hp",
    label: "Hit points",
    state: bound || keepMaximum || newMaximum !== undefined ? "done" : "open",
    answer: hpAnswer,
    workspace: bound ? (
      <p className={styles.muted}>The encounter controls hit points. Change maximum HP on the encounter board.</p>
    ) : firstLevel ? (
      <>
        <div className={styles.hpRow}>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={!keepMaximum}
              onChange={() => set({ hitPoints: { method: "max", value: "" } })} />
            <span>Class maximum{faces ? ` (${Math.max(1, faces + conAfter)})` : ""}</span>
          </label>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={keepMaximum}
              onChange={() => set({ hitPoints: { method: "keep", value: "" } })} />
            <span>Keep the current maximum ({sheet.entity.hp}){vitals.owed !== 0 && " before benefits"}</span>
          </label>
        </div>
        <p className={styles.result} aria-live="polite">
          {keepMaximum ? maximumChanges ? `Maximum HP ${sheet.entity.hp} → ${maximum}${sources}.` : `Maximum HP stays ${sheet.entity.hp}.`
            : newMaximum === undefined ? "Choose a hit die first."
              : `Maximum HP ${sheet.entity.hp} → ${maximum} (d${faces} maximum ${rolled} ${conText}).`}
        </p>
      </>
    ) : (
      <>
        <div className={styles.hpRow}>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={state.hitPoints.method === "average"}
              onChange={() => set({ hitPoints: { method: "average", value: "" } })} />
            <span>Average{faces ? ` (${average(faces)})` : ""}</span>
          </label>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={state.hitPoints.method !== "average" && !typedTotal}
              onChange={() => set({ hitPoints: { method: "manual", value: "" } })} />
            <span>Roll</span>
          </label>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={typedTotal}
              onChange={() => set({ hitPoints: { method: "total", value: "" } })} />
            <span>Type a total</span>
          </label>
          {typedTotal && (
            <input
              className={styles.number}
              type="number"
              inputMode="numeric"
              min={PLAYER_CHARACTER_LIMITS.hp[0]}
              max={PLAYER_CHARACTER_LIMITS.hp[1]}
              aria-label="Maximum hit points"
              value={state.hitPoints.value}
              onChange={event => set({ hitPoints: { method: "total", value: event.target.value } })}
            />
          )}
          {state.hitPoints.method !== "average" && !typedTotal && (
            <>
              <input
                className={styles.number}
                type="number"
                inputMode="numeric"
                min={1}
                max={faces}
                aria-label={faces ? `Hit points rolled on a d${faces}` : "Hit points rolled"}
                value={state.hitPoints.value}
                onChange={event => set({ hitPoints: { method: "manual", value: event.target.value } })}
              />
              {faces && (
                <Button size="sm" onClick={() => set({ hitPoints: {
                  method: "roll", value: String(adapter.rollDie?.(faces) ?? 1 + Math.floor(Math.random() * faces)),
                } })}>Roll d{faces}</Button>
              )}
            </>
          )}
        </div>
        {typedTotal && <p className={styles.muted}>Enter the whole maximum, including all benefits.</p>}
        <p className={styles.result} aria-live="polite">
          {newMaximum === undefined ? (typedTotal ? "Maximum HP stays until the total is entered." : "Maximum HP stays until the roll is entered.")
            : typedTotal ? `Maximum HP ${sheet.entity.hp} → ${maximum}, the whole maximum including benefits.`
            : `Maximum HP ${sheet.entity.hp} → ${maximum}`
              + ` (${rolled} ${conText}`
              + `${conAfter !== conBefore && earlierMaximum !== sheet.entity.hp ? `, ${earlierMaximum < sheet.entity.hp ? "−" : "+"}${Math.abs(earlierMaximum - sheet.entity.hp)} for earlier levels` : ""}).`}
        </p>
      </>
    ),
  });

  // What is still open from earlier levels comes last; more than a few wait behind one row.
  for (const label of earlierOrigin) {
    earlierRows.push({
      key: `origin:${label.replaceAll(" ", "-")}`, label: `Origin · ${label}`, state: "open", answer: "Not chosen",
      workspace: <Button size="sm" onClick={onOrigin}>Choose at Origin</Button>,
    });
  }
  const earlierStart = decisions.length;
  if (earlierRows.length > EARLIER_SHOWN && !earlierOpen) {
    const show = () => {
      setEarlierOpen(true);
      focus.set(earlierRows[0].key);
    };
    decisions.push({
      key: "earlier",
      label: `${earlierRows.length} open from earlier levels`,
      state: "open",
      actions: <Button size="sm" variant="secondary" onClick={show}>Show</Button>,
      workspace: <Button size="sm" variant="secondary" onClick={show}>{`Show the ${earlierRows.length} choices`}</Button>,
    });
  } else decisions.push(...earlierRows);
  if (earlierRows.length) decisions[earlierStart].heading = "From earlier levels";

  // The summary under the rows: what the save adds, each once, read-only.
  const summaryExtra = [
    { group: "Features", lines: [...(levelFeat ? [levelFeat.name] : []), ...Object.values(state.outside ?? {}).map(entry => entry.name), ...(manualClass ? state.given ?? [] : [])] },
    { group: "Spells", lines: [...classSpellSelections(spellsTaken).map(pick => pick.label), ...packageSpellsTaken(preview)] },
    ...(exchanges?.labels.length ? [{ group: "Mystic Arts", lines: exchanges.labels }] : []),
  ];
  if (ready && !preview.loading && nextEntry?.origin.catalogId !== undefined) {
    const gains = levelSummaryGains({ ...sheet, build: preview.build, entity: { ...sheet.entity, ...preview.entity } },
      nextEntry.id, nextEntry.level, newLevel, { previous });
    if (gains.length) summaryExtra.push({ group: "Automatic", lines: gains });
  }
  // Closed, the summary still says what the level gives, in words (owner's eye).
  const summaryCount = summaryGroups(preview, summaryExtra);
  const gist = summaryGist(summaryCount, spellsTaken.cantrips.length);
  const summary = ready && !preview.loading && summaryCount.length > 0
    ? { label: gist ? `What this level adds · ${gist}` : "What this level adds", content: <StopSummary preview={preview} extra={summaryExtra} /> } : undefined;
  /** A refused line is left out: its tick goes off, and the next Confirm sends the rest (L4). */
  const leaveOut = (lineId: string) => {
    set({ answers: { ...state.answers, ticks: { ...state.answers.ticks, [lineId]: false } } });
    setRefused(current => ({ ...current, lines: Object.fromEntries(Object.entries(current.lines).filter(([key]) => key !== lineId)) }));
  };

  // Before Level 1 is confirmed, the loose ends name the starting gear of the class taken here too (P5-U10).
  const startingClass = firstLevel && state.newClass?.origin.catalogId !== undefined
    ? preview.build.classes.find(entry => entry.id === state.newClass?.id)?.origin ?? state.newClass.origin : undefined;
  return (
    <ClassSpellsAskedContext.Provider value={spellAsk?.classId}>
    <StartingClassContext.Provider value={startingClass}>
    <StopShell
      label={`Level ${newLevel}`}
      heading={`Level ${newLevel}`}
      headingNote={chosen ? `${chosen.origin.name} ${chosen.level} → ${chosen.level + 1}` : state.newClass ? `${state.newClass.origin.name} 1` : undefined}
      decisions={decisions}
      focus={focus}
      fallback="class"
      summary={summary}
      onSubmit={() => void submit()}
      after={(
        <>
          {ready && !preview.loading && <VitalsPreview sheet={sheet} vitals={vitals} answers={state.answers} onAnswers={answers => set({ answers })} disabled={command.locked} showHp={false} />}
          {ready && readFailed && (
            <div className={styles.error} role="alert">
              Could not load all the benefits for this level from the Compendium.
              <Button size="sm" variant="ghost" disabled={command.locked} onClick={refresh}>Retry</Button>
            </div>
          )}
          {ready && !readFailed && preview.loading && <p className={styles.muted} role="status">Reading the Compendium…</p>}
          <RemovesNote names={preview.nodes.find(node => node.id === subclassRoot)?.removes}
            checks={preview.nodes.find(node => node.id === subclassRoot)?.checks} />
          {ready && !preview.loading && <SlotTablesNote tables={preview.tables} />}
          {ready && preview.unavailable.map(optionId => (
            <p key={optionId} className={styles.muted} role="status">
              No longer available: {linkedName(preview.build, optionId) ?? "an option"} was hidden or removed in the Compendium, so it adds nothing.
            </p>
          ))}
          {ready && !catalog && !manualClass && <p className={styles.muted}>The Compendium is not available here, so nothing is added but the level.</p>}
          {movedOn && (
            <div className={styles.warning} role="alert">
              <p>{sheet.entity.name} is already level {level}: the sheet changed since this opened, perhaps from this level-up.</p>
              <Button size="sm" onClick={() => set({ startLevel: total })}>Level up again</Button>
            </div>
          )}
          {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <RefusedLines preview={preview} lines={refused.lines} onLeaveOut={leaveOut} disabled={command.locked} />
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </>
      )}
      hint={blocked ?? oathIssue ?? (readFailed ? "Retry loading this level before confirming." : !ready ? "Choose a class to confirm this level." : blank ? <>This level · <span>{blankHint(blank)}</span></>
        : oath.inProgress ? "Confirm saves this level and keeps the trial open at Paladin level 3." : "Confirm saves this level.")}
      hintId={blockedId}
      actions={(
        <>
          <Button variant="ghost" onClick={onCancel}>Clear answers</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={cannotConfirm}
            loading={command.pending}
            aria-describedby={blocked || readFailed || !ready ? blockedId : undefined}
          >
            {`Confirm Level ${newLevel}`}
          </Button>
        </>
      )}
    >
      {!inPlace && chooser}
    </StopShell>
    </StartingClassContext.Provider>
    </ClassSpellsAskedContext.Provider>
  );
}

/** One line to name a feature a typed class gives at the level; Enter adds it without submitting the stop. */
function GivenFeatureInput({ onAdd }: { onAdd: (name: string) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const name = text.trim();
    if (name === "") return;
    onAdd(name.slice(0, PC_LIMITS.label));
    setText("");
  };
  return (
    <div className={styles.hpRow}>
      <input
        aria-label="Feature this level gives"
        placeholder="Feature name"
        value={text}
        maxLength={PC_LIMITS.label}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add();
        }}
      />
      <Button size="sm" onClick={add} disabled={text.trim() === ""}>Add what this level gives you</Button>
    </div>
  );
}
