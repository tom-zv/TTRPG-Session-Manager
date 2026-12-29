import { readRowsWithRulesByEntity } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import type { ArtificerStand, FieldGear } from "src/api/pcSheets/artificerReaction.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";
import { replayDruidGear } from "./druidReplay.js";
import type { FieldReplay } from "./fieldReplay.js";
import { replayFields, wearsGuardian, type ArtificerFieldChange } from "./artificerField.js";
import type { ReversalContext } from "./planReversal.js";

// Only a deliberate grant or refresh leaves a live source in this journal. Older amount-only records spent it.
const raised = (change: ArtificerFieldChange) => "after" in change && !!change.after.field;

export function artificerFieldUsers(action: ActionRecord) {
  return action.artificerFields?.filter(raised).map(change => change.entityId) ?? [];
}

/** A hit can spend someone else's Field. Read that consequence privately, without widening the attacker's sheet access. */
export async function artificerFieldStands(db: SqlExecutor, campaignId: number, actions: readonly ActionRecord[], lock = false) {
  const stands = new Map<number, Pick<ArtificerStand, "buildRevision" | "state" | "wearsGuardian">>();
  const changes = actions.flatMap(action => action.artificerFields ?? []);
  const ids = new Set(changes.filter(change => !raised(change)).map(change => change.entityId));
  if (!ids.size) return stands;
  const gear = await readRowsWithRulesByEntity(db, [...ids], { isGm: true, campaignId });
  for (const entityId of ids) {
    const row = await readPcSheetRow(db, entityId, lock);
    stands.set(entityId, { buildRevision: row.buildRevision, state: row.play?.artificer,
      wearsGuardian: wearsGuardian(row, gear.get(entityId) ?? []) });
  }
  return stands;
}

/** Redo needs usable armor at each raise. An earlier hit can end a form in this same group.
 * Overlay only gear changes from those actions. The Druid journal checks their before states separately. */
function canRedoRaises(actor: ArtificerStand, entityId: number, targets: readonly ActionRecord[], replay: FieldReplay) {
  const gear: FieldGear = {};
  for (const action of targets) {
    if (action.artificerFields?.some(change => change.entityId === entityId && raised(change)) &&
      !actor.canRaiseField?.(gear)) return false;
    for (const change of action.druid ?? []) {
      if (change.entityId !== entityId) continue;
      replayDruidGear(gear, change, replay);
    }
  }
  return true;
}

/** One source per bound character. An older mismatch cancels all tentative changes to that source, including
 * a newer matching grant. An automatic loss never blocks undoing a hit. An explicit use still needs the sheet. */
export function planArtificerFields(
  context: ReversalContext, targets: readonly ActionRecord[], replay: FieldReplay,
) {
  const { redo } = replay;
  const artificerFields = new Map<number, ArtificerFieldChange[]>();
  const changes = targets.flatMap(action => action.artificerFields?.map(change => ({ action, change })) ?? []);
  const balance = (entityId: number) => replay.track(entityId, "artificer/field");
  for (const { action, change } of redo ? changes : changes.reverse()) {
    const { entityId, instanceId } = change;
    if (!context.bindings.some(link => link.kind === "bound" && link.encounterId === context.encounterId &&
      link.entityId === entityId && link.instanceId === instanceId)) return "handoff";
    const group = artificerFields.get(entityId) ?? [];
    group.push(change);
    artificerFields.set(entityId, group);
    // Only ownership that moved with this use participates in its payment.
    if (raised(change) || (!action.actionUse && action.sheetUse?.entityId === entityId) ||
      action.druid?.some(row => row.entityId === entityId && (row.use || row.pools.length))) {
      balance(entityId).pair(replay.payment(entityId, action.operationId));
    }
  }
  for (const [entityId, group] of artificerFields) {
    const use = group.some(raised);
    if (use && !context.mayReadCast?.(entityId)) return "forbidden";
    const field = balance(entityId);
    if (replay.previous?.keptArtificerFields?.includes(entityId)) field.kept = true;
    const stand = use ? context.artificerOf?.(entityId) : context.artificerBoardFields?.get(entityId);
    field.check(!!(stand?.wearsGuardian && stand.state &&
      group.every(change => change.buildRevision === undefined || change.buildRevision === stand.buildRevision) &&
      replayFields(stand.state, group, redo)));
  }
  return () => {
    const keptArtificerFields: number[] = [];
    for (const [entityId, group] of artificerFields) {
      if (balance(entityId).kept) {
        artificerFields.delete(entityId);
        keptArtificerFields.push(entityId);
      } else if (redo && group.some(raised)) {
        const actor = context.artificerOf?.(entityId);
        if (!actor || !canRedoRaises(actor, entityId, targets, replay)) return "resource";
      }
    }
    return { artificerFields, keptArtificerFields };
  };
}
