import type { CombatRestore, RestoredState } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { endGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { sameJson } from "shared/domain/sameJson.js";
import { concentrationId } from "../druidBoard.js";
import type { ActionRecord } from "./actionRecord.js";
import type { BoardRepair, CrossedRepair } from "./boardRepairs.js";
import type { DruidChange, DruidStand } from "./druidHistory.js";
import { concentrationOwner } from "./druidReplay.js";

type State = DruidChange["before"];
const held = (state: State) => state.shape?.form === "guardian" ? state.shape : state.call;
const castingKey = (instanceId: number, state: State) => `${instanceId}/${concentrationOwner(state)}`;

function bindingKey(instanceId: number, state: State) {
  const link = held(state)?.boardLink;
  if (link !== undefined) return `${castingKey(instanceId, state)}/${link}`;
}

/** Losing the last temporary HP can end Polymorph without editing the
 * effect. Its Undo needs that effect to be present. A later removal has
 * no sheet change of its own, so it cannot safely run ahead on Redo. */
export function guardianLinkDependency(earlier: ActionRecord, later: ActionRecord, redo: boolean) {
  return earlier.druid?.some(({ instanceId, before, after }) => {
    if (before.shape?.form !== "guardian") return false;
    const link = before.shape.boardLink;
    if (concentrationOwner(before) !== concentrationOwner(after)) {
      return link !== undefined && later.changes.some(change => change.scope === "effects"
        && concentrationId(change.before, instanceId) === link && concentrationId(change.after, instanceId) !== link);
    }
    // On Redo, an already suspended repair can restore the grant and
    // the application in either order. Only Undo needs the adoption.
    const adopted = bindingKey(instanceId, after);
    return !redo && adopted !== undefined && link !== after.shape?.boardLink && later.druid?.some(change =>
      bindingKey(change.instanceId, change.before) === adopted &&
      concentrationOwner(change.before) !== concentrationOwner(change.after));
  }) ?? false;
}

function dropClock(state: State, effect: "guardian" | "shape" | "call" | "spores" | "cube") {
  if (!state.clocks) return;
  state.clocks = state.clocks.filter(clock => clock.effect !== effect);
  if (!state.clocks.length) delete state.clocks;
}

/** The board may have returned to the first spell while a later payment or
 * casting was kept. Only the stored Beast of the exact casting can come back.
 * Ownership belongs to the restored grant, even if its amount was corrected. */
export function reconcileForms(
  ordered: readonly ActionRecord[], restore: CombatRestore, board: RestoredState,
  stands: ReadonlyMap<number, DruidStand> | undefined, states: Map<number, State>, crossed: readonly CrossedRepair[],
) {
  const repairs: BoardRepair[] = [];
  const last = new Map<number, { operationId: string; version: number; entityId: number; target: State }>();
  const changed = new Set<string>();
  const adopted = new Set<string>();
  const started = new Set<string>();
  const redo = restore.direction === "after";
  for (const { operationId, druid, version } of ordered) {
    if (!druid) continue;
    for (const change of redo ? druid : [...druid].reverse()) {
      last.set(change.instanceId, { operationId, version, entityId: change.entityId, target: change[restore.direction] });
      const next = concentrationOwner(change.after);
      const sameCast = concentrationOwner(change.before) === next;
      if (!sameCast && next !== undefined) started.add(castingKey(change.instanceId, change.after));
      const before = bindingKey(change.instanceId, change.before), after = bindingKey(change.instanceId, change.after);
      if (before === after) continue;
      if (before) changed.add(before);
      if (after) {
        changed.add(after);
        if (sameCast) adopted.add(after);
      }
    }
  }
  // Public edits to the amount or effect need not change the private sheet.
  // Before a repair the lost grant/link is still unsupported. After it a new
  // grant is independent of the Beast recorded by the earlier hits.
  const cleared = new Set<number>();
  for (const { operationId, version, change } of crossed) {
    for (const { instanceId } of board.entityStates) {
      const write = last.get(instanceId);
      if (write && (redo ? write.version > version : write.version < version)) continue;
      const removeGrant = change.scope === "entity" && change.instanceId === instanceId;
      const link = change.scope === "effects" ? concentrationId(change.after, instanceId) : undefined;
      const endLink = change.scope === "effects" && link !== undefined
        && link !== concentrationId(change.before, instanceId) && link === concentrationId(board.effects, instanceId);
      if (removeGrant) cleared.add(instanceId);
      if (!redo && (removeGrant || endLink)) repairs.push({ operationId, instanceId, removeGrant, endLink });
    }
  }
  for (const [instanceId, { operationId, entityId, target }] of last) {
    const stand = stands?.get(entityId);
    const member = board.entityStates.find(row => row.instanceId === instanceId);
    if (!stand || !member) continue;
    const state = { ...(states.get(entityId) ?? stand.state) };
    const link = concentrationId(board.effects, instanceId);
    // An earlier shape or a kept summon can shed a later adoption. A Beast
    // whose own grant is being reversed cannot live on another source's HP.
    const binding = bindingKey(instanceId, state);
    const missing = binding !== undefined && held(state)?.boardLink !== link;
    const unsupported = missing && (!adopted.has(binding)
      || state.shape?.form === "guardian" && started.has(castingKey(instanceId, state)));
    if (missing && !unsupported) {
      if (state.shape?.form === "guardian") state.shape = { ...state.shape, boardLink: undefined };
      else if (state.call) state.call = { ...state.call, boardLink: undefined };
    }
    const restoredTemp = restore.steps.some(step => step.some(change => change.scope === "entity"
      && change.instanceId === instanceId && change[restore.direction]?.tempHp !== undefined));
    const owned = restoredTemp ? !cleared.has(instanceId) && target.shape?.guardianTemp : state.shape?.guardianTemp;
    const source = restoredTemp ? target.shape?.guardianAt : state.shape?.guardianAt;
    const invalidBeast = state.shape?.form === "guardian" && state.shape.guardianAt !== stand.guardianAt;
    const removeGrant = !!member.tempHp && !!owned && (unsupported || invalidBeast
      || state.shape?.form !== "guardian" || state.shape.guardianAt !== source);
    const noTemp = !member.tempHp || removeGrant || !redo && cleared.has(instanceId);
    if (state.shape?.form === "guardian") {
      if (unsupported || invalidBeast || noTemp) {
        endGuardian(state);
        dropClock(state, "guardian");
      } else if (state.shape.guardianTemp && !owned) {
        state.shape = { ...state.shape };
        delete state.shape.guardianTemp;
      }
    } else if (unsupported && state.call) {
      delete state.call;
      dropClock(state, "call");
    }
    if (state.shape?.form === "fluid" && noTemp) {
      delete state.shape;
      dropClock(state, "shape");
    }
    if (noTemp) delete state.symbiosis;
    if (!state.symbiosis) dropClock(state, "spores");
    if (state.symbiosis !== "cube") dropClock(state, "cube");
    // An effect adopted after casting can stay on the board when the
    // player ends the spell privately. Redo must put that effect back
    // unless it is also restoring the casting that owned it.
    const restored = bindingKey(instanceId, target);
    const endLink = restored !== undefined && changed.has(restored) && link === held(target)?.boardLink
      && (!redo || started.has(castingKey(instanceId, target)))
      && (held(state)?.boardLink !== link || concentrationOwner(state) !== concentrationOwner(target));
    if (removeGrant || endLink) repairs.push({ operationId, instanceId, removeGrant, endLink });
    if (sameJson(state, stand.state)) states.delete(entityId);
    else states.set(entityId, state);
  }
  return repairs;
}
