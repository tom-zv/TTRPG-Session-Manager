import { useReleasedIncreases, useSavedVitals } from "./useConstitutionVitals.js";
import { useMemo } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { pcTrainingOwners } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcPriorRanks } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { pcTrainingClaims } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { pcWithoutLostArmorFormula, withoutFeature } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { pcSkillOf } from "shared/domain/encounters/dnd5e/pcTraining.js";
import type { PcChange, PcChangePlan, PcChangeRemoval } from "shared/DTO/pcSheets/changePlan.js";
import type { PcBuild, PcBuildSave, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcAcquiredTrim, pcPlanUnprepared, pcWithMovedOutsidePicks, pcWithoutReleasedTraining, resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { PC_SPELL_POOL } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { changeAcquisitions, NO_ANSWERS, type AcquireAnswers } from "../features/acquireDraft.js";
import { fitsFamilyChoice } from "../features/choosers/fits.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { pcWithHiddenTableRows } from "./hiddenLosses.js";
import { asiLinesOf, heldItems, type AnsweredChoice } from "./buildStatus.js";

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

/** Report the old names, after checking which ids really are gone from the saved sheet or kept there unprepared (Q69). */
export function droppedNames(before: PcSheet, after: PcSheet, drops: PcChangePlan["drops"]) {
  const kept = (id: string) => after.build.spellSources.some(source => source.spells.some(entry => entry.id === id));
  const spells = before.build.spellSources.flatMap(source => source.spells)
    .filter(spell => drops.preparedSpellIds.includes(spell.id) && (!kept(spell.id) || !after.play.preparedSpellIds.includes(spell.id)));
  const pools = before.calculated.pools.filter(pool => drops.spentPoolIds.includes(pool.id) && !after.calculated.pools.some(entry => entry.id === pool.id));
  return [
    spells.length ? `No longer prepared: ${spells.map(spell => spell.name).join(", ")}.` : "",
    pools.length ? `Spent uses removed: ${pools.map(pool => pool.label).join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

/** What each removed row is, where another row has its name (a Signature Spell, its free cast and its spellbook entry). */
export function removalNotes(rows: readonly PcChangeRemoval[], build: PcBuild): (string | undefined)[] {
  const note = ({ what, id }: PcChangeRemoval) => {
    if (what === "feature") return "Feature";
    if (what === "spellSource") return "Spell list";
    if (what === "class") return "Class";
    if (what === "subclass") return "Subclass";
    if (what === "pool") return id?.startsWith(PC_SPELL_POOL) ? "Free cast" : "Uses";
    if (what !== "spell") return undefined;
    const source = build.spellSources.find(entry => entry.spells.some(spell => spell.id === id));
    const spell = source?.spells.find(entry => entry.id === id);
    return spell && (spell.inSpellbook && spell.availability !== "alwaysPrepared" ? "In the spellbook" : `Granted by ${source!.origin.name}`);
  };
  return rows.map(row => rows.some(other => other !== row && other.label === row.label) ? note(row) : undefined);
}

/**
 * `build` without the feats only the save can settle (`pending`), so the new option asks for its own copy of one: should the
 * save take the old one, the request still brings it. Should it stay, the save finds it held.
 */
const withoutChecked = (build: PcBuild, pending: readonly PcChangeRemoval[] = []): PcBuild => build.features
  .filter(feature => feature.category === "feat" && feature.source.catalogId !== undefined && pending.some(row => row.what === "feature" && row.id === feature.id))
  .reduce((next, feature) => withoutFeature(next, feature.id), build);

/** `plan` without the rows of such feats that the new option gives anyway. */
function withoutTakenAgain<T extends PcChangePlan & { pending: PcChangeRemoval[] }>(plan: T, after: PcBuild): T {
  const pending = plan.pending.filter(({ what, id }) => {
    const catalogId = what === "feature" ? plan.build.features.find(feature => feature.id === id)?.source.catalogId : undefined;
    return catalogId === undefined || !after.features.some(feature => feature.source.catalogId === catalogId);
  });
  return pending.length === plan.pending.length ? plan : { ...plan, pending };
}

/** Keep only the intended replacement in state. A new sheet (including a 409) always gets a new plan and revision. */
export function useChangePlan(change: PcChange | undefined, answers: AcquireAnswers = NO_ANSWERS) {
  const { sheet, context } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const replacementId = change?.kind === "class" || change?.kind === "removeLevels" ? undefined : change?.to?.catalogId;
  const ids = useMemo(() => {
    const options = new Set(heldItems(sheet.build).map(item => item.optionId));
    if (replacementId !== undefined) options.add(replacementId);
    return [...options];
  }, [sheet.build, replacementId]);
  const details = (catalog?.useDetails ?? noDetails)(ids);
  const planned = useMemo(() => change ? resolveChangePlan(sheet, change, details.options) : undefined, [change, sheet, details.options]);
  const items = change && planned ? changeAcquisitions(sheet, planned, change, details.options) : [];
  // What the save releases of the plan's build before it acquires anything, a stored answer the option no longer asks included.
  const released = useReleasedIncreases(sheet, { build: planned?.build ?? sheet.build, sent: planned?.entity.abilityScores });
  // What a moved level gave another id is held already: the preview compares it with itself, as the save does.
  const stored = useMemo(() => planned ? pcWithMovedOutsidePicks(sheet.build, planned.build) : sheet.build, [planned, sheet.build]);
  const base = {
    build: useMemo(() => withoutChecked(released.build, planned?.pending), [released.build, planned]), entity: { ...sheet.entity, ...planned?.entity, abilityScores: released.scores },
    stored, previous: change?.kind === "class" ? stored : undefined,
    // The change preview draws no package question, so a substitute grant stays open for the stop that does.
    defaults: false,
  };
  // An improvement the change gives stays open on its level, as a level taken there asks it: taken as a class feature, it would count as answered.
  const first = useAcquirePreview(catalog, base, items, NO_ANSWERS, { takeIncreases: true }).preview;
  const given = useMemo(() => ({ ...NO_ANSWERS, ticks: Object.fromEntries(asiLinesOf(first.nodes).map(({ view }) => [view.id, false])) }), [first.nodes]);
  const { preview, refresh } = useAcquirePreview(catalog, base, items, given, { takeIncreases: true });
  const saved = useSavedVitals(sheet, { ...released, unread: released.unread || !!planned?.pending.some(row => row.what === "feature") }, preview, answers, { hp: planned?.entity.hp });
  const loading = details.loading || first.loading || preview.loading || saved.loading;
  const undo = change?.kind === "removeLevels";
  // A level change shows and confirms the trim of the build its save stores, after the acquisitions it sends (19-R3).
  const levels = undo || change?.kind === "class";
  const { build: acquiredBuild, entity: acquiredEntity } = preview;
  const settled = levels && !loading;
  const plan = useMemo(() => planned && settled ? pcAcquiredTrim(sheet, planned, { build: acquiredBuild, entity: acquiredEntity }) : planned,
    [sheet, planned, settled, acquiredBuild, acquiredEntity]);
  const bound = isBound(context);
  // An encounter holds the hit points: a level change that takes recorded ones waits, any other leaves the maximum as it is.
  // Its own hit points decide, before Constitution: an increase taken with it cannot stand in for a roll it erases (B-R9).
  // The records tell: what a counted roll below lost since can outweigh the roll that goes.
  const lowers = plan !== undefined && sheet.build.levels?.some(record => record.hp && !plan.build.levels?.find(next => next.level === record.level)?.hp) === true;
  const { vitals } = saved;
  const refusal = plan?.keeps.find(row => row.what === "level")?.label;
  const unavailable = preview.unavailable.length > 0 || preview.nodes.some(node => node.lines.some(view => view.unavailable));
  const problem = refusal ?? (undo && change.fromLevel !== sheet.build.levels?.at(-1)?.level ? "The last level changed. Cancel and choose again."
    : bound && levels && (undo || lowers) ? "The encounter controls hit points. Change this level after the encounter."
    : unavailable ? "An option is no longer available in this campaign. Choose another." : undefined);
  let save: PcBuildSave | undefined;
  let error = problem;
  if (plan && !loading && !problem) {
    const entity: NonNullable<PcBuildSave["entity"]> = { ...plan.entity };
    // Only a level change has hit points of its own to send. The save moves the maximum for Constitution.
    if (bound || !levels) delete entity.hp;
    // A level change names what it unprepares, so the save refuses a trim this preview did not show (19-R3).
    const decoded = validatePcBuildSave({
      expectedRevision: sheet.revisions.build, build: plan.build, entity,
      ...(preview.requests.length ? { acquire: preview.requests } : {}),
      ...(levels ? { unprepared: pcPlanUnprepared(plan) } : {}),
    });
    if (decoded.ok) save = vitals.confirm(decoded.value);
    else error = decoded.issues.map(issue => issue.message).join(" ");
  }
  const shown = useMemo(() => plan && !loading ? pcWithHiddenTableRows(sheet.build, withoutTakenAgain(plan, acquiredBuild), acquiredBuild) : plan, [sheet, plan, loading, acquiredBuild]);
  return { plan: shown, preview, vitals, loading, save, error, refresh };
}

export type LineageTarget = {
  optionId: number;
  rowKey: string;
  featureId: PcFeatureId;
  key: string;
  kind: "trait" | "feat";
  current: string;
};

function lineageChoice(option: PcCatalogOptionDetail | undefined, choice: PcCatalogChoice | undefined) {
  if (option?.kind !== "species" || option.origin === "homebrew" || option.source !== "TCE" || option.name !== "Custom Lineage") return;
  if (choice?.kind === "lineage" && choice.key === "lineage" && choice.count === 1) return choice;
  if (choice?.kind === "feat" && choice.key === "custom-lineage-feat" && choice.count === 1) return choice;
}

export function lineageTarget(build: PcBuild, option: PcCatalogOptionDetail | undefined, entry: AnsweredChoice): LineageTarget | undefined {
  const choice = lineageChoice(option, entry.choice);
  if (!option || !choice) return;
  const award = build.features.find(feature => feature.from?.ref === "species" && feature.from.choice === choice.key);
  if (!award) return;
  return { optionId: option.id, featureId: award.id, rowKey: entry.key, key: choice.key, kind: choice.kind === "feat" ? "feat" : "trait", current: entry.values.join(", ") };
}

/** Re-answer one held species choice. Only its acquire requests travel with the unchanged saved build. */
export function useLineageChange(target: LineageTarget, answers: AcquireAnswers) {
  const { sheet } = usePcSheetAdapter();
  const { build, entity } = sheet;
  const catalog = usePcCatalogAdapter();
  const { optionId, key } = target;
  const pick = answers.choices[optionId]?.[key]?.picks[0];
  const id = pick?.catalogId;
  // Explicitly take this award even if the character has an unrelated typed feature with the same name.
  const ticks = id === undefined ? {} : { [`${optionId}|${optionId}:feature:choice.${key}.${id}`]: true };
  const { preview, refresh } = useAcquirePreview(catalog, { build, entity, previous: build }, [{ optionId }], { ...answers, ticks }, { takeIncreases: true });
  const root = preview.nodes[0];
  const choice = lineageChoice(root?.option, root?.reached.find(entry => entry.key === key));
  const granted = preview.nodes.find(node => node.depth === 1 && node.option.id === id)?.option;
  const held = build.features.filter(feature => feature.from?.ref === "species");
  const old = held.find(feature => feature.from?.choice === key);
  const same = id !== undefined && old?.source.catalogId === id;
  const offered = granted && granted.name === pick?.label && (choice?.kind === "lineage"
    ? granted.kind === "lineage" && choice.options.some(option => option.id === id && !option.hidden)
    : choice?.kind === "feat" && fitsFamilyChoice(choice, granted));
  const unavailable = !choice || (id !== undefined && !same && !offered)
    || preview.nodes.some(node => node.lines.some(line => line.unavailable));
  const stale = build.species?.catalogId !== optionId || old?.id !== target.featureId;

  // Displacement detaches both typed and redacted awards. Only a catalog state proves the
  // locked sheet will restore a link and release the unedited copy. Keep the submitted build intact.
  const displacedHidden = old && old.source.catalogId === undefined && !old.sourceParagraphs
    && sheet.catalogStates?.[`feature:${old.id}`] !== undefined
    && preview.build.features.some(feature => feature.id === old.id && !feature.from);
  const projected = displacedHidden ? pcWithoutLostArmorFormula(build, withoutFeature(preview.build, old.id)) : preview.build;
  // The build is sent unchanged: only the acquisition releases the feature this answer displaces, and the preview has done so.
  const released = useReleasedIncreases(sheet, { build });
  const { vitals, loading: vitalsLoading } = useSavedVitals(sheet, released, { build: projected, entity: preview.entity }, answers);

  // The acquire preview releases displaced features and senses. The server settles their training
  // separately against the other owners, so only show a skill loss when those claims are known.
  const lostAnswers = old && !projected.features.some(feature => feature.id === old.id) && old.choices.length > 0;
  const details = (catalog?.useDetails ?? noDetails)(lostAnswers ? heldItems(build).map(item => item.optionId) : []);
  const loading = preview.loading || details.loading || vitalsLoading;
  const adds = preview.nodes.flatMap(node => node.lines.filter(line => line.state === "add" && line.ticked));
  const removes: string[] = [];
  const keeps: string[] = [];
  const pending: string[] = [];
  for (const feature of held) {
    if (displacedHidden && feature.id === old.id) pending.push(feature.name);
    else if (projected.features.some(next => next.id === feature.id)) keeps.push(feature.name);
    else removes.push(feature.name);
  }
  for (const sense of entity.senses ?? []) {
    if (!preview.entity.senses?.includes(sense)) removes.push(sense);
  }
  for (const sense of preview.entity.senses ?? []) {
    if (!entity.senses?.includes(sense) && !adds.some(({ line }) => line.kind === "sense")) keeps.push(sense);
  }
  if (lostAnswers) {
    const options = new Map(details.options);
    for (const node of preview.nodes) options.set(node.option.id, node.option);
    const was = pcTrainingClaims(build, options, owner => owner.featureId === old.id);
    const claims = pcTrainingClaims(projected, options);
    const owners = pcTrainingOwners(build);
    const hidden = owners.some(owner => owner.origin.catalogId === undefined && sheet.catalogStates?.[owner.ref]);
    const ranks = pcPriorRanks(owners.map(owner => owner.origin));
    const after = pcWithoutReleasedTraining(projected, was.certain, claims.identities, ranks, claims.upgraded);
    for (const selection of old.choices.flatMap(answer => answer.selections)) {
      const skill = pcSkillOf(selection.key.replace(/^skill:/i, ""));
      if (!skill) continue;
      if (was.incomplete || claims.incomplete || hidden) pending.push(selection.label);
      else if (after.skills[skill]?.rank !== build.skills[skill]?.rank) removes.push(selection.label);
      else keeps.push(selection.label);
    }
  }
  let save: PcBuildSave | undefined;
  let error = stale ? "This answer has changed. Cancel and choose again."
    : loading ? "Reading the Compendium…"
    : unavailable ? "This option is no longer available. Choose another."
    : !pick || same ? `Choose a different ${target.kind}.`
    : preview.invalid ? "Check the new answers." : undefined;
  if (!error) {
    const decoded = validatePcBuildSave({ expectedRevision: sheet.revisions.build, build, acquire: preview.requests });
    if (decoded.ok) save = vitals.confirm(decoded.value);
    else error = decoded.issues.map(issue => issue.message).join(" ");
  }
  return { preview, refresh, vitals, save, error, adds, removes, keeps, pending, unavailable, loading, stale };
}
