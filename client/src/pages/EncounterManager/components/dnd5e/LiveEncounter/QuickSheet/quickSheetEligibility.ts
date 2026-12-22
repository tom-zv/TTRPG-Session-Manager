import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { controlsEntity, type EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";

export type QuickSheetEligibilityInput = {
  viewer: EncounterViewer;
  isGm: boolean;
  /** The board's entities this viewer is shown (`isVisibleTo`), in board order. */
  visibleEntities: readonly DnD5eEntity[];
  /** The board's current action source; its combatant is the player's default. */
  actionSource: CombatEventSource;
  /**
   * The PC templates this player may open: step 08's My Characters list for the board's campaign.
   * `undefined` (not loaded) opens nothing. Ignored for the GM.
   */
  authorizedTemplateIds: ReadonlySet<number> | undefined;
  /** A past fight, or a board that may no longer be acted on (ended or deleted). */
  isHistory: boolean;
  /** The visible members of the current turn. Absent: the action source stands in. */
  activeIds?: readonly number[];
  /** The last eligible PC this player opened in this encounter. */
  lastChosenId?: number;
};

export type QuickSheetEligibility = {
  openable: DnD5eEntity[];
  defaultInstanceId: number | undefined;
};

/**
 * Which PC instances this viewer may open in the quick sheet on this board (surfaces U7).
 *
 * A player opens the visible PCs they control whose template is in their authorized My Characters
 * list; a GM opens every non-reserve PC. Duplicate copies of one PC are separate instances that open the
 * same durable sheet by template ID. Nothing here reads the private sheet.
 */
export function quickSheetEligibility({
  viewer, isGm, visibleEntities, actionSource, authorizedTemplateIds, isHistory, activeIds, lastChosenId,
}: QuickSheetEligibilityInput): QuickSheetEligibility {
  if (isHistory) return { openable: [], defaultInstanceId: undefined };
  const pcs = visibleEntities.filter(entity => entity.role === "pc" && !entity.inReserve);
  const openable = isGm
    ? pcs
    : pcs.filter(entity => controlsEntity(viewer, entity) && (authorizedTemplateIds?.has(entity.templateId) ?? false));
  // The GM's default is the action source's PC, else the first: no player rules apply (Grave limits, several characters).
  if (isGm) {
    const source = actionSource.kind === "combatant"
      ? openable.find(entity => entity.instanceId === actionSource.instanceId)
      : undefined;
    return { openable, defaultInstanceId: (source ?? openable[0])?.instanceId };
  }
  // The last choice, the sole acting PC, then roster order with in-play PCs before a Grave entry.
  const remembered = lastChosenId === undefined ? undefined : openable.find(entity => entity.instanceId === lastChosenId);
  const acting = activeIds
    ? openable.filter(entity => activeIds.includes(entity.instanceId))
    : actionSource.kind === "combatant" ? openable.filter(entity => entity.instanceId === actionSource.instanceId) : [];
  const sole = acting.length === 1 ? acting[0] : undefined;
  const inPlay = openable.find(entity => !entity.inGrave);
  return { openable, defaultInstanceId: (remembered ?? sole ?? inPlay ?? openable[0])?.instanceId };
}
