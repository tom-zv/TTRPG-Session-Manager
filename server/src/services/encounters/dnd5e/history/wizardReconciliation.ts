import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import type { CombatRestore, RestoredState } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { sameJson } from "shared/domain/sameJson.js";
import { concentrationId } from "../classBoard.js";
import { linkedForm } from "../wizardBoard.js";
import type { ActionRecord } from "./actionRecord.js";
import type { BoardRepair } from "./boardRepairs.js";
import type { Changes, Status, WizardStand } from "./wizardHistory.js";

type Form = Status["form"];

/** A later removal of the public effect cannot precede its owner's loss of the final HP. */
export function wizardLinkDependency(earlier: ActionRecord, later: ActionRecord, redo: boolean) {
  return earlier.wizard?.some(({ instanceId, decisions }) => decisions.some(({ before, after }) => {
    const at = before.form?.at;
    const link = before.form?.board?.application;
    if (at === undefined) return false;
    if (after.form?.at !== at) return link !== undefined && later.changes.some(change => change.scope === "effects"
      && concentrationId(change.before, instanceId) === link && concentrationId(change.after, instanceId) !== link);
    const acquired = after.form.board?.application;
    // A tie has no public HP delta. Ending the form still reads who owns that
    // balance. Redo cannot apply the expiry before the grant that detached it.
    const replaced = before.form?.temporary && !after.form.temporary;
    const adopted = !redo && acquired !== undefined && acquired !== link;
    return (replaced || adopted) && later.wizard?.some(row => row.instanceId === instanceId
      && row.decisions.some(change => change.before.form?.at === at && change.after.form?.at !== at
        && (replaced || change.before.form.board?.application === acquired)));
  })) ?? false;
}

/** Never resurrect a Polymorph with another casting's Beast, link, or remaining grant.
 * A spell already held on entry may lose a link adopted later without losing the spell. */
export function reconcileWizardForms(
  ordered: readonly ActionRecord[], restore: CombatRestore, board: RestoredState,
  stands: ReadonlyMap<number, WizardStand> | undefined, wizards: Map<number, Changes>, repairs: BoardRepair[],
) {
  const redo = restore.direction === "after";
  const last = new Map<number, { operationId: string; entityId: number; classId: PcClassId; target: Form }>();
  const adopted = new Set<string>(), changed = new Set<string>(), started = new Set<string>();
  const casting = (id: number, form: Form) => id + "/" + form?.at;
  const binding = (id: number, form: Form) => casting(id, form) + "/" + form?.board?.application;
  for (const { operationId, wizard } of ordered) {
    if (!wizard) continue;
    for (const { entityId, instanceId, decisions } of redo ? wizard : [...wizard].reverse()) {
      for (const decision of decisions) {
        const { form: a } = decision.before, { form: b } = decision.after;
        if (!a && !b) continue;
        last.set(instanceId, { operationId, entityId, classId: decision.classId, target: decision[restore.direction].form });
        if (b && a?.at !== b.at) started.add(casting(instanceId, b));
        if (binding(instanceId, a) === binding(instanceId, b)) continue;
        if (a) changed.add(binding(instanceId, a));
        if (b) {
          changed.add(binding(instanceId, b));
          if (b.at === a?.at) adopted.add(binding(instanceId, b));
        }
      }
    }
  }
  for (const [id, { operationId, entityId, classId, target }] of last) {
    const member = board.entityStates.find(row => row.instanceId === id);
    if (!member) continue;
    const stand = stands?.get(entityId)?.snapshot.get(classId);
    const rows = wizards.get(entityId) ?? new Map<PcClassId, Status>();
    const state = { ...(rows.get(classId) ?? stand?.status) };
    const held = state.form;
    const linked = (row: Form) => row && linkedForm(board.effects, id, row);
    const missing = held?.board?.application !== undefined && !linked(held);
    const unsupported = missing && (!adopted.has(binding(id, held)) || started.has(casting(id, held)));
    const invalid = held && !stand?.beasts.has(held.at);
    const restoredTemp = restore.steps.some(step => step.some(change => change.scope === "entity"
      && change.instanceId === id && change[restore.direction]?.tempHp !== undefined));
    const source = restoredTemp ? target : held;
    const clear = repairs.some(row => row.instanceId === id && row.removeGrant);
    const removeGrant = !!member.tempHp && !!source?.temporary && !clear && (unsupported || !!invalid || held?.at !== source.at);
    if (held) {
      if (unsupported || invalid || !member.tempHp || removeGrant || clear) delete state.form;
      else {
        if (missing) state.form = { ...held, board: { ...held.board, application: undefined } };
        if (state.form?.temporary && !source?.temporary) state.form = { ...state.form, temporary: undefined };
      }
    }
    const endLink = !!linked(target) && changed.has(binding(id, target)) && (!redo || started.has(casting(id, target)))
      && (state.form?.at !== target?.at || !linked(state.form));
    if (removeGrant || endLink) repairs.push({ operationId, instanceId: id, removeGrant, endLink });
    if (sameJson(state, stand?.status ?? {})) rows.delete(classId);
    else rows.set(classId, state);
    if (rows.size) wizards.set(entityId, rows);
    else wizards.delete(entityId);
  }
}
