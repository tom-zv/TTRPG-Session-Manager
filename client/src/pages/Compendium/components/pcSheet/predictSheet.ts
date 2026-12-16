import type { PcRevisions, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { calculatePcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";

/** A write the sheet shows before the server has answered it. */
export type Prediction = {
  /** The command as it is built from the sheet it applies to (the same builder the write uses). */
  build: (sheet: PcSheet) => PcSheetCommand | undefined;
  /** Set when the server accepted the write: once the real sheet reaches these revisions it holds the change. */
  landed?: PcRevisions;
};

/** Whether a sheet at `revisions` already includes everything up to `landed`. */
export const covers = (revisions: PcRevisions, landed: PcRevisions) =>
  revisions.build >= landed.build && revisions.play >= landed.play && revisions.inventory >= landed.inventory;

/**
 * The sheet as it will read once the pending writes are applied. It runs each one through the same
 * planner the server uses (`applyPcSheetCommand`), so a spend stops at zero and Damage drains temporary
 * HP first, exactly as the answer will. A write the planner refuses is skipped and simply shows when
 * the server answers. Revisions stay the real ones: the prediction is for display, not for sending.
 */
export function predictSheet(real: PcSheet, predictions: readonly Prediction[]): PcSheet {
  let sheet = real;
  for (const prediction of predictions) {
    if (prediction.landed && covers(real.revisions, prediction.landed)) continue;
    const command = prediction.build(sheet);
    if (!command) continue;
    const result = applyPcSheetCommand(sheet, command);
    if (!result.ok) continue;
    const { change } = result;
    const play = change.play ?? sheet.play;
    const items = change.items ?? sheet.inventory.items;
    const calculated = calculatePcSheet(sheet.entity, sheet.build, play, items);
    // Play and inventory writes cannot change grant ownership. Redaction may have removed
    // the evidence needed to derive it locally. Keep the server's decision in both directions.
    for (const spell of calculated.spells) {
      if (!spell.binding) continue;
      const granted = real.calculated.spells.find(row => row.sourceId === spell.sourceId && row.id === spell.id);
      if (granted) {
        spell.rights = granted.rights;
        spell.eligible = granted.eligible;
        spell.prepared = granted.prepared;
      }
    }
    sheet = {
      ...sheet,
      play,
      inventory: { ...sheet.inventory, items },
      vitals: sheet.context.authority.kind === "persistent"
        ? { ...sheet.vitals, currentHp: change.currentHp ?? sheet.vitals.currentHp, tempHp: play.tempHp, exhaustion: play.exhaustion }
        : sheet.vitals,
      calculated,
    };
  }
  return sheet;
}
