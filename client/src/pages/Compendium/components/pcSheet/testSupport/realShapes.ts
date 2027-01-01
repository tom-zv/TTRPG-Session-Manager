// Real-shape fixtures (step 10-r7, owner decision 2026-12-12): catalog options and player sheets as the app really
// gets them. `realShapes.generated.ts` is written by `server/tests/integration/entities/pcBuilderRealShapes.int.test.ts`
// from the real 5etools entries (`server/tests/fixtures/5eToolsPcBuilder.ts`) through the real importer, catalog read,
// build save and player projection, and that test fails when the file drifts. New tests read the shapes from here.
import type { PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcAcquireRequest, PcBuild, PcPlayState, PcSheet, PcSheetContext, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { pcSelectedBranches } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcWithoutLostFeaturePicks } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { isPcBuildOriginRef, ownerFeature, pcAcquireOwner, pcFamilyPickIds, pcOriginAt, pcWithOriginAnswers } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcWithoutDisplacedBranches } from "shared/domain/encounters/dnd5e/pcAcquire/replacements.js";
import { pcAbilityAward, pcReleaseAbilityAnswers } from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { applyAcquireLines } from "shared/domain/encounters/dnd5e/pcAcquire/apply.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { persistentContext } from "./fixtures.js";
import { REAL_OPTIONS, REAL_SHEETS } from "./realShapes.generated.js";

/** A sheet response's stored parts, as the JSON the player read returned (its nulls and plain-string IDs included). */
export type PcRealSheet = { build: unknown; entity: unknown; play: unknown; featureCatalog?: unknown; catalogStates?: unknown };

/** A catalog option as the JSON the player read returned: its branded IDs (armor, formula) are plain strings there. */
export type PcRealOption = unknown;

/** The generated options, read as the catalog detail the read returned (the drift test compares them to it). */
const OPTIONS = REAL_OPTIONS as PcCatalogOptionDetail[];

/** Every imported option, as a player of the campaign reads it (a GM's read adds only authoring and placement). */
export const realCatalog = (): PcCatalogOptionDetail[] => OPTIONS.map(option => structuredClone(option));

/** One imported option by kind and name, as the player read returns it. */
export function realOption(kind: PcCatalogKind, name: string): PcCatalogOptionDetail {
  const found = OPTIONS.find(option => option.kind === kind && option.name === name);
  if (!found) throw new Error(`No real ${kind} named ${name}`);
  return structuredClone(found);
}

/**
 * A player's sheet response: `highElfHeld` is an XPHB Elf with the High Elf lineage (Perception for Keen Senses,
 * Intelligence for its spells); `highElfHidden` is the same character after the GM hid the lineage. `build` may replace
 * the stored build (for a case built on top of the real one).
 */
export function realSheet(name: keyof typeof REAL_SHEETS, context: PcSheetContext = persistentContext(), build?: PcBuild): PcSheet {
  const stored = structuredClone(REAL_SHEETS[name]);
  const sheet = projectPcSheet({
    entity: stored.entity as DnD5eEntityDetails, build: build ?? stored.build as PcBuild, play: stored.play as PcPlayState,
    revisions: { build: 3, play: 0, inventory: 0 }, context,
  });
  return { ...sheet, ...(stored.featureCatalog ? { featureCatalog: stored.featureCatalog as PcSheet["featureCatalog"] } : {}), ...(stored.catalogStates ? { catalogStates: stored.catalogStates as PcSheet["catalogStates"] } : {}) };
}

/** Every imported option by ID, as the Build view's catalog holds them once read. */
export const realOptions = (options: readonly PcCatalogOptionDetail[] = realCatalog()): Map<number, PcCatalogOptionDetail> =>
  new Map(options.map(option => [option.id, option]));

/**
 * A save's acquire requests applied as the server's resolver applies them (`pcBuildResolver.acquire`): a held feature's
 * answers merged into it, a class's, subclass's, species' or background's stored on it per key (10-r7), and every
 * requested line applied by the shared `applyAcquireLines` (which names the choice a feature was acquired for).
 */
export function acquireAsServer(build: PcBuild, entity: DnD5eEntityDetails, requests: readonly PcAcquireRequest[], options: ReadonlyMap<number, PcCatalogOptionDetail>, stored = build): PcBuild {
  return acquiredAsServer(build, entity, requests, options, stored).build;
}

/** `acquireAsServer` with the scores it leaves: a displaced pick and a replaced award of the `stored` build give theirs back first. */
export function acquiredAsServer(
  build: PcBuild, entity: DnD5eEntityDetails, requests: readonly PcAcquireRequest[], options: ReadonlyMap<number, PcCatalogOptionDetail>, stored: PcBuild,
): { build: PcBuild; entity: PcAcquireEntity } {
  let current = pcWithoutLostFeaturePicks(stored, build);
  let state: PcAcquireEntity = { abilityScores: entity.abilityScores, speeds: entity.speeds, senses: entity.senses };
  let ids = 0;
  for (const request of requests) {
    const option = options.get(request.optionId);
    if (!option) throw new Error(`No option ${request.optionId}`);
    // The feature the request answers, named or not, as the server finds it.
    const owner = pcAcquireOwner(option, { build: current, classId: request.classId, featureId: request.featureId });
    const held = ownerFeature(current, owner);
    if (held && request.selections) {
      const choices = [...new Map([...held.choices, ...request.selections].map(choice => [choice.key, choice])).values()];
      current = { ...current, features: current.features.map(feature => feature === held ? { ...feature, choices } : feature) };
    }
    if (owner && request.selections) current = pcWithOriginAnswers(current, owner, request.selections);
    if (isPcBuildOriginRef(owner) && request.selections) {
      const selected = pcSelectedBranches(option, request.selections, pcOriginAt(current, owner)?.choices ?? []);
      ({ build: current, entity: state } = pcWithoutDisplacedBranches({ build: current, entity: state }, owner, option, selected, { answers: request.selections, options }));
    }
    if (held && owner && request.selections) {
      const selected = pcSelectedBranches(option, request.selections, held.choices);
      ({ build: current, entity: state } = pcWithoutDisplacedBranches({ build: current, entity: state }, owner, option, selected, { answers: request.selections, options }));
    }
    const answers = current.features.find(feature => feature.id === held?.id)?.choices ?? [];
    const replaced = held && stored.features.find(feature => feature.id === held.id)?.choices.filter(old => pcAbilityAward(option, old.key)
      && answers.some(answer => answer.key === old.key && JSON.stringify(answer) !== JSON.stringify(old)));
    if (held && replaced?.length) ({ build: current, entity: state } = pcReleaseAbilityAnswers({ build: current, entity: state }, `feature:${held.id}`, held.source, option, replaced));
    const context = {
      build: current, entity: state, characterLevel: pcTotalLevel(current), ...(request.classId ? { classId: request.classId } : {}),
      ...(request.featureId ? { featureId: request.featureId } : {}), ...(request.selections ? { selections: request.selections } : {}),
      // The server reads each family pick a feature's answers name.
      options: new Map(pcFamilyPickIds(option, request.selections ?? answers).flatMap(id => { const read = options.get(id); return read ? [[id, read] as const] : []; })),
    };
    const lines = resolveAcquirePlan(option, context).lines.filter(line => request.keys.includes(line.key));
    const spells = new Map(lines.flatMap(({ key, apply }) => apply?.kind === "spell"
      ? [[key, { name: apply.spell.name, level: 1, ...(apply.spell.spellId !== undefined ? { spellId: apply.spell.spellId } : {}) } as Omit<PcSpell, "id" | "availability">] as const] : []));
    ({ build: current, entity: state } = applyAcquireLines(option, context, lines, { options, spells, newId: prefix => `saved-${prefix}-${++ids}` }));
  }
  return { build: current, entity: state };
}
