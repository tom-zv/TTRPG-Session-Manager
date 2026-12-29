import type { PcMonkEffect, PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import { monkConcentration } from "shared/domain/encounters/dnd5e/pcMonk/state.js";
import { sameJson } from "shared/domain/sameJson.js";
import { boardConcentrationId } from "../classBoard.js";
import type { ActionRecord } from "./actionRecord.js";
import { artificerFieldUsers } from "./artificerFieldReplay.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";
import type { MonkReactionChange, MonkStand } from "./monkHistory.js";
import type { ReversalContext } from "./planReversal.js";

interface Step {
  entityId: number;
  operationId: string;
  monk: MonkReactionChange;
  stand?: MonkStand;
  deliberate: boolean;
}

function steps(context: ReversalContext, action: ActionRecord, redo: boolean): Step[] {
  const { operationId, sheetUse } = action;
  const rows: Step[] = [];
  if (sheetUse?.monk) rows.push({ operationId, entityId: sheetUse.entityId, monk: sheetUse.monk,
    stand: context.monkOf?.(sheetUse.entityId), deliberate: true });
  for (const { entityId, monk, pools } of action.monk ?? []) {
    // Mastery carries its own pools. A class command or named reaction can also end a
    // Monk effect. A later automatic damage check from the same hit is independent.
    // A used action keeps its own Monk decision on `sheetUse`, so what is listed here came from its hits.
    const deliberate = !!pools || (!action.actionUse && sheetUse?.entityId === entityId) || artificerFieldUsers(action).includes(entityId)
      || !!action.wizard?.some(row => row.entityId === entityId && (row.use || row.pools.length))
      || !!action.druid?.some(row => row.entityId === entityId && (row.use || row.pools.length));
    rows.push({ operationId, entityId, monk, stand: context.boardMonks?.get(entityId), deliberate });
  }
  return redo ? rows : rows.reverse();
}

function replace(state: PcMonkPlay, index: number, effect?: PcMonkEffect) {
  if (index >= 0) state.effects.splice(index, 1, ...effect ? [effect] : []);
  else if (effect) state.effects.push(effect);
}

const castId = (row?: PcMonkEffect) => row && row.key + "/" + (row.castAt ?? row.featureId);
const clock = (row?: PcMonkEffect) => row && { rounds: row.rounds, countedRound: row.countedRound, buried: row.buried };
const link = (row?: PcMonkEffect) => row && { boardLink: row.boardLink };
const checks = (row?: PcMonkEffect) => row && { concentrationSaves: row.concentrationSaves, failedSave: row.failedSave };

/** Register every change before resolving any of them. An older mismatch keeps
 * the original value for that key across the entire range, in either direction. */
export function planMonkChanges(context: ReversalContext, ordered: readonly ActionRecord[], replay: FieldReplay) {
  const changes = ordered.flatMap(action => steps(context, action, replay.redo));
  const stale = new Set(changes.flatMap(({ entityId, stand, monk }) =>
    stand?.buildRevision !== monk.buildRevision || (stand.state && stand.state.classId !== monk.classId) ? [entityId] : []));
  const edits: ((states: Map<number, PcMonkPlay | null>) => void)[] = [];
  for (const { entityId, operationId, monk, stand, deliberate } of changes) {
    if (!stand) return "forbidden";
    const { before, after, classId } = monk;
    const [from, to] = replay.redo ? [before, after] : [after, before];
    const valid = !stale.has(entityId);
    const use = deliberate ? replay.field(entityId, "monk/use/" + operationId) : undefined;
    use?.pair(replay.payment(entityId, operationId));
    use?.check(valid);
    const writes: ((state: PcMonkPlay) => void)[] = [];
    const visit = (key: string, current: unknown, a: unknown, b: unknown, owner?: ReplayField) => {
      const field = replay.field(entityId, "monk/" + key);
      field.check(valid);
      field.walk(current, a, b);
      if (owner) field.dependsOn(owner);
      else if (use) field.pair(use);
      return field;
    };

    const keys = new Set([...before?.effects ?? [], ...after.effects].filter(row => !monkConcentration(row)).map(row => row.key));
    for (const key of keys) {
      const matches = (row: PcMonkEffect) => row.key === key;
      const a = before?.effects.find(matches), b = after.effects.find(matches);
      const field = visit("effect/" + key, stand.state?.effects.find(matches), a, b);
      writes.push(state => {
        if (!field.kept) replace(state, state.effects.findIndex(matches), replay.redo ? b : a);
      });
    }

    const a = before?.effects.find(monkConcentration), b = after.effects.find(monkConcentration);
    const live = stand.state?.effects.find(monkConcentration);
    const transition = castId(a) !== castId(b)
      ? visit("concentration", castId(live), castId(a), castId(b)) : undefined;
    if (transition) writes.push(state => {
      if (transition.kept) return;
      const spell = replay.redo ? b : a;
      // A restored casting starts with its recorded duration, but its checks may
      // already have been answered. Only the matching queue below can put them back.
      replace(state, state.effects.findIndex(monkConcentration), spell && {
        ...spell, boardLink: undefined, concentrationSaves: undefined, failedSave: undefined,
      });
    });
    for (const id of new Set([castId(a), castId(b)])) {
      if (!id) continue;
      const owner = replay.track(entityId, "monk/cast/" + id);
      if (transition) owner.dependsOn(transition);
      const held = (row?: PcMonkEffect) => castId(row) === id ? row : undefined;
      for (const [key, read] of [["clock", clock], ["checks", checks], ["link", link]] as const) {
        const prior = read(held(a)), next = read(held(b));
        if (sameJson(prior, next)) continue;
        const field = visit(key + "/" + id, read(held(live)), prior, next, owner);
        const value = replay.redo ? next : prior;
        writes.push(state => {
          if (field.kept || !value) return;
          const i = state.effects.findIndex(row => castId(row) === id);
          if (i >= 0) state.effects[i] = { ...state.effects[i], ...value };
        });
      }
    }
    edits.push(states => {
      if (!valid || use?.kept) return;
      const current = states.has(entityId) ? states.get(entityId) : stand.state;
      const state: PcMonkPlay = { ...current, classId, effects: [...current?.effects ?? []] };
      for (const write of writes) write(state);
      // The display line alone cannot block a correction or overwrite a later use.
      if (sameJson(state.last, from?.last)) {
        if (to?.last) state.last = to.last;
        else delete state.last;
      }
      if (!current && !state.effects.length && !state.last) return;
      const result = !to && !state.effects.length && !state.last && !state.bottle && !state.untilDawn ? null : state;
      if (!sameJson(current, result)) states.set(entityId, result);
    });
  }
  return (restored: ReversalContext["state"]) => {
    const states = new Map<number, PcMonkPlay | null>();
    for (const edit of edits) edit(states);
    // A Build save can keep a casting even when the correction removes its
    // adopted public effect. Leaving that link would end the spell next turn.
    for (const { entityId, monk, stand } of changes) {
      const prior = (replay.redo ? monk.before : monk.after)?.effects.find(monkConcentration);
      if (prior?.boardLink === undefined) continue;
      const state = states.has(entityId) ? states.get(entityId) : stand?.state;
      const held = state?.effects.find(monkConcentration);
      if (state?.classId !== monk.classId || held?.boardLink !== prior.boardLink || castId(held) !== castId(prior)) continue;
      const binding = context.bindings.find(row => row.kind === "bound" && row.entityId === entityId);
      if (!binding || boardConcentrationId(restored, binding.instanceId) === held.boardLink) continue;
      const effects = state.effects.map(row => row === held ? { ...row, boardLink: undefined } : row);
      states.set(entityId, { ...state, effects });
    }
    return states;
  };
}
