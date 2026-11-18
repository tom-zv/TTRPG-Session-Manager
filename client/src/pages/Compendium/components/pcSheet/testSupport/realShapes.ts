// Real-shape fixtures (step 10-r7, owner decision 2026-12-12): catalog options and player sheets as the app really
// gets them. `realShapes.generated.ts` is written by `server/tests/integration/entities/pcBuilderRealShapes.int.test.ts`
// from the real 5etools entries (`server/tests/fixtures/5eToolsPcBuilder.ts`) through the real importer, catalog read,
// build save and player projection, and that test fails when the file drifts. New tests read the shapes from here.
import type { PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcPlayState, PcSheet, PcSheetContext } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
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
