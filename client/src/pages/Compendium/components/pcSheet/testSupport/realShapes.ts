// Real-shape fixtures (step 10-r7, owner decision 2026-12-12): catalog options and player sheets as the app really
// gets them. `realShapes.generated.ts` is written by `server/tests/integration/entities/pcBuilderRealShapes.int.test.ts`
// from the real 5etools entries (`server/tests/fixtures/5eToolsPcBuilder.ts`) through the real importer, catalog read,
// build save and player projection, and that test fails when the file drifts. New tests read the shapes from here.
import type { PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcAcquireRequest, PcBuild, PcFeature, PcOrigin, PcPlayState, PcSheet, PcSheetContext, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { applyAcquireLines, pcAcquireOwner, pcWithOriginAnswers, resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { persistentContext } from "./fixtures.js";
import { REAL_OPTIONS, REAL_SHEETS } from "./realShapes.generated.js";

/** A sheet response's stored parts, as the JSON the player read returned (its nulls and plain-string IDs included). */
export type PcRealSheet = { build: unknown; entity: unknown; play: unknown; featureCatalog?: unknown; catalogStates?: unknown };

/** Every imported option, as a player of the campaign reads it (a GM's read adds only authoring and placement). */
export const realCatalog = (): PcCatalogOptionDetail[] => REAL_OPTIONS.map(option => structuredClone(option));

/** One imported option by kind and name, as the player read returns it. */
export function realOption(kind: PcCatalogKind, name: string): PcCatalogOptionDetail {
  const found = REAL_OPTIONS.find(option => option.kind === kind && option.name === name);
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
export function acquireAsServer(build: PcBuild, entity: DnD5eEntityDetails, requests: readonly PcAcquireRequest[], options: ReadonlyMap<number, PcCatalogOptionDetail>): PcBuild {
  let current = build;
  let state: PcAcquireEntity = { abilityScores: entity.abilityScores, speeds: entity.speeds, senses: entity.senses };
  let ids = 0;
  for (const request of requests) {
    const option = options.get(request.optionId);
    if (!option) throw new Error(`No option ${request.optionId}`);
    const held = request.featureId === undefined ? undefined : current.features.find(feature => feature.id === request.featureId);
    if (held && request.selections) {
      const choices = [...new Map([...held.choices, ...request.selections].map(choice => [choice.key, choice])).values()];
      current = { ...current, features: current.features.map(feature => feature === held ? { ...feature, choices } : feature) };
    }
    const owner = pcAcquireOwner(option, { build: current, classId: request.classId, featureId: request.featureId });
    if (owner && request.selections) current = pcWithOriginAnswers(current, owner, request.selections);
    const context = {
      build: current, entity: state, characterLevel: pcTotalLevel(current), ...(request.classId ? { classId: request.classId } : {}),
      ...(request.featureId ? { featureId: request.featureId } : {}), ...(request.selections ? { selections: request.selections } : {}),
    };
    const lines = resolveAcquirePlan(option, context).lines.filter(line => request.keys.includes(line.key));
    const spells = new Map(lines.flatMap(({ key, apply }) => apply?.kind === "spell"
      ? [[key, { name: apply.spell.name, level: 1 } as Omit<PcSpell, "id" | "availability">] as const] : []));
    ({ build: current, entity: state } = applyAcquireLines(option, context, lines, { options, spells, newId: prefix => `saved-${prefix}-${++ids}` }));
  }
  return current;
}

/** A build as it was saved before answers were stored (10-r7): no origin keeps its answers, no feature names its choice. */
export function legacyBuild(build: PcBuild): PcBuild {
  const bare = (origin: PcOrigin): PcOrigin => {
    const next = { ...origin };
    delete next.choices;
    return next;
  };
  const unlinked = (feature: PcFeature): PcFeature => {
    const next = { ...feature };
    delete next.from;
    return next;
  };
  return {
    ...build,
    ...(build.species ? { species: bare(build.species) } : {}),
    ...(build.background ? { background: bare(build.background) } : {}),
    classes: build.classes.map(entry => ({ ...entry, origin: bare(entry.origin), ...(entry.subclass ? { subclass: bare(entry.subclass) } : {}) })),
    features: build.features.map(unlinked),
  };
}
