import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcBackgroundCustom } from "shared/domain/encounters/dnd5e/pcAcquire/background.js";
import { pcCountedScore, pcReleaseSavedIncreases, pcScoreDecrease } from "shared/domain/encounters/dnd5e/pcAcquire/savedIncreases.js";
import { pcConstitutionGain, pcConstitutionHitPoints, pcWithMovedOutsidePicks } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { pcSettledMaximum, pcWithRebasedCovered } from "shared/domain/encounters/dnd5e/pcVitals.js";
import type { PcBuildChange, PcCommandOutcome } from "../adapter.js";
import { reprojectSheet } from "./fixtures.js";
import { acquiredAsServer } from "./realShapes.js";
import { saveLocally } from "./renderSheet.js";

/**
 * A build save settled as `pcSheetService.savePcBuild` settles its scores and maximum HP, with the server's own shared
 * functions: the background's custom parts, what the save gives up, its acquisitions, then the maximum moved once and the
 * HP credit. A confirmed maximum that differs is refused, as there.
 */
export function saveAsServer(change: PcBuildChange, sheet: PcSheet, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcCommandOutcome {
  const { entity } = sheet;
  const stored = pcWithMovedOutsidePicks(sheet.build, change.build);
  const held = entity.abilityScores;
  const sent = change.entity?.abilityScores;
  const background = change.build.background?.catalogId;
  let state: { build: PcBuild; entity: PcAcquireEntity } = applyPcBackgroundCustom(stored, change.build, { ...entity, ...change.entity },
    background === undefined ? undefined : options.get(background));
  state = pcReleaseSavedIncreases(stored, state, options, pcScoreDecrease(stored, change.build, sent, held));
  const bound = sheet.context.authority.kind !== "persistent";
  const counted = change.scoresCountForMaximum && (bound || change.entity?.hp === undefined) ? held.con : pcCountedScore(stored, state.build, "con", held.con, (sent ?? held).con, options);
  state = acquiredAsServer(state.build, { ...entity, ...change.entity, ...state.entity }, change.acquire ?? [], options, stored);
  const typed = change.typedMaximum && change.entity?.hp !== undefined;
  const base = change.entity?.hp ?? entity.hp;
  const { con } = state.entity.abilityScores;
  const rows = sheet.inventory.items;
  if (!change.scoresCountForMaximum && !typed) state = { ...state, build: pcWithRebasedCovered(state.build, held.con, counted, rows) };
  const moved = bound || typed ? base : pcConstitutionHitPoints(base, stored, state.build, counted, con, rows);
  const { maximum: hp, credit } = pcSettledMaximum(state.build, rows, { base: moved, credit: stored.hpCredit, held: held.con, con, typed, bound,
    gained: bound ? pcConstitutionGain(stored, state.build, counted, con, rows) : 0 });
  const { confirmedMaximum } = change;
  if (confirmedMaximum && (confirmedMaximum.maximum !== hp || confirmedMaximum.credit !== credit)) return { kind: "conflict", sheet, reason: "The character has changed." };
  const credited: PcBuild = { ...state.build, hpCredit: credit };
  if (credit === 0) delete credited.hpCredit;
  return saveLocally(reprojectSheet(sheet, { entity: { ...entity, ...change.entity, ...state.entity, hp } }),
    { ...change, build: credited });
}
