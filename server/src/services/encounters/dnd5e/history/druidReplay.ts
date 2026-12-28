import type { PcDruidClock, PcDruidShape } from "shared/DTO/pcSheets/druid.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { FieldGear } from "src/api/pcSheets/artificerReaction.js";
import type { ActionRecord } from "./actionRecord.js";
import { privateFields, type DruidChange, type DruidStand } from "./druidHistory.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";

type State = DruidChange["before"];
type Key = Exclude<keyof State, "clocks">;
type Effect = PcDruidClock["effect"];

function part(state: State, key: Key) {
  const value = state[key];
  if (key === "symbiosis") return !!value;
  if (key !== "shape" && key !== "call") return value;
  const held = state[key];
  return held && { ...held, concentrationSaves: undefined, boardLink: undefined };
}

function applyPart(state: State, key: Key, to: State) {
  if (to[key] === undefined) delete state[key];
  else if (key === "symbiosis") state.symbiosis = "halo";
  else if (key === "shape" || key === "call") {
    // Neither the board link nor the check queue is part of the body. Both
    // have their own edits and neither can transfer between castings.
    const current = concentrationOwner(state) === concentrationOwner(to) ? state[key] : undefined;
    Object.assign(state, { [key]: { ...to[key], concentrationSaves: current?.concentrationSaves, boardLink: current?.boardLink } });
  } else Object.assign(state, { [key]: to[key] });
}

export function concentrationOwner(state: State) {
  if (state.shape?.form === "guardian") return "guardian/" + state.shape.guardianAt;
  if (state.call) return "call/" + (state.call.at ?? state.call.kind);
}

function queue(state: State, id: string) {
  if (concentrationOwner(state) !== id) return;
  return (state.shape?.form === "guardian" ? state.shape : state.call)?.concentrationSaves ?? [];
}

function applyQueue(state: State, id: string, to: State) {
  if (concentrationOwner(state) !== id) return;
  const checks = queue(to, id);
  const concentrationSaves = checks?.length ? checks : undefined;
  if (state.shape?.form === "guardian") state.shape = { ...state.shape, concentrationSaves };
  else if (state.call) state.call = { ...state.call, concentrationSaves };
}

function boardLink(state: State, id: string) {
  if (concentrationOwner(state) !== id) return;
  return (state.shape?.form === "guardian" ? state.shape : state.call)?.boardLink;
}

function applyBoardLink(state: State, id: string, to: State) {
  if (concentrationOwner(state) !== id) return;
  const link = boardLink(to, id);
  if (state.shape?.form === "guardian") state.shape = { ...state.shape, boardLink: link };
  else if (state.call) state.call = { ...state.call, boardLink: link };
}

function clock(state: State, effect: Effect) {
  const rows = state.clocks?.filter(row => row.effect === effect);
  if (!rows?.length) return;
  const ordinary = state.shape?.form === "guardian" ? state.covered : state.shape;
  const at = effect === "call" ? state.call?.at : effect === "guardian" ? state.shape?.guardianAt
    : effect === "shape" || effect === "prowl" ? ordinary?.fluidAt ?? ordinary?.form : undefined;
  return { rows, at };
}

function applyClock(state: State, effect: Effect, to: State) {
  const current = state.clocks ?? [];
  const remaining = current.filter(row => row.effect !== effect);
  const replacement = to.clocks?.filter(row => row.effect === effect) ?? [];
  if (replacement.length) {
    const old = current.findIndex(row => row.effect === effect);
    const position = old >= 0 ? old : to.clocks!.findIndex(row => row.effect === effect);
    remaining.splice(position, 0, ...replacement);
  }
  if (remaining.length) state.clocks = remaining;
  else delete state.clocks;
}

function available(shape: PcDruidShape | undefined, stand: DruidStand) {
  if (shape?.form === "fluid") return !!shape.fluidAt && shape.fluidAt === stand.fluidAt;
  if (shape?.form === "guardian") return !!shape.guardianAt && shape.guardianAt === stand.guardianAt;
  return typeof shape?.form !== "number" || stand.knownCount === undefined || shape.form < stand.knownCount;
}

const owners: Record<Exclude<Effect, "cube">, Key> = {
  guardian: "shape", shape: "shape", prowl: "shape", call: "call", tree: "tree", sea: "sea", stars: "constellation",
  spores: "symbiosis", totem: "totem", sanctuary: "sanctuary", zombie: "zombies",
  wildfire: "spiritHp", summons: "summonsExpired",
};

interface Edit {
  entityId: number;
  field: ReplayField;
  apply(state: State): void;
}

/** Build an ordered set of independent edits. A clock expiring its effect and a
 * discontinuity of concentration are linked. A simple tick or save stays independent. */
export function planDruidChanges(
  stands: ReadonlyMap<number, DruidStand> | undefined, ordered: readonly ActionRecord[], replay: FieldReplay,
) {
  const edits: Edit[] = [];
  for (const action of ordered) {
    const changes = action.druid ?? [];
    for (const change of replay.redo ? changes : [...changes].reverse()) {
      const { before, after, entityId } = change;
      const stand = stands?.get(entityId);
      if (!stand) return "resource";
      const { state } = stand;
      const valid = stand.buildRevision === change.buildRevision;
      const payment = change.use || change.pools.length ? replay.payment(entityId, action.operationId) : undefined;
      payment?.check(valid);
      const to = replay.redo ? after : before;
      const moved = new Map<Key, ReplayField>();
      const visit = (key: string, read: (value: State) => unknown, write?: (value: State) => void, owner?: ReplayField) => {
        const a = read(before), b = read(after);
        if (sameJson(a, b)) return;
        const field = replay.field(entityId, "druid/" + key);
        field.check(valid);
        field.walk(read(state), a, b);
        if (owner) {
          field.dependsOn(owner);
          if (payment) field.dependsOn(payment);
        } else if (payment) field.pair(payment);
        if (write) edits.push({ entityId, field, apply: write });
        return field;
      };
      for (const key of privateFields) {
        if (key === "clocks") continue;
        const field = visit(key, row => part(row, key), row => applyPart(row, key, to));
        if (!field) continue;
        moved.set(key, field);
        if (key === "shape" || key === "covered") {
          field.check(available(to[key], stand));
          // A player explicitly leaving a restored form invalidates Redo of its removal.
          if (replay.redo && before[key]?.form !== after[key]?.form) field.strict = true;
        }
      }
      const link = (key: Key, other?: ReplayField) => {
        if (other) moved.get(key)?.pair(other);
      };
      link("shape", moved.get("covered"));
      link("shape", moved.get("call"));
      link("symbiosis", moved.get("symbiosisOnReset"));
      // Spreading the Halo privately changes only the cube. It cannot keep
      // the activation, its Wild Shape charge or its temporary HP.
      const symbiosis = replay.field(entityId, "druid/symbiosis");
      const spread = visit("spread", row => row.symbiosis === "cube", row => {
        if (row.symbiosis) row.symbiosis = to.symbiosis === "cube" ? "cube" : "halo";
      }, symbiosis);
      const concentration = visit("concentration", concentrationOwner);
      link("shape", concentration);
      link("call", concentration);
      for (const id of new Set([concentrationOwner(before), concentrationOwner(after)])) {
        if (!id) continue;
        // Resolve after the whole walk. Only a start or end of this very
        // casting can keep its dependents, even if a different spell moved.
        const owner = replay.track(entityId, "druid/cast/" + id);
        if (concentration) owner.dependsOn(concentration);
        visit("checks/" + id, row => queue(row, id), row => applyQueue(row, id, to), owner);
        visit("link/" + id, row => boardLink(row, id), row => applyBoardLink(row, id, to), owner);
        const effect = id.startsWith("guardian/") ? "guardian" : "call";
        const timer = visit("clock/" + id, row => concentrationOwner(row) === id ? clock(row, effect) : undefined,
          undefined, owner);
        // A kept tick cannot leave an orphan timer or recreate a spell
        // without its initial duration. The transition owns both operations.
        if (timer) edits.push({ entityId, field: concentration ?? timer, apply: row => applyClock(row, effect, to) });
      }
      for (const effect of new Set([...before.clocks ?? [], ...after.clocks ?? []].map(row => row.effect))) {
        if (effect === "call" && (before.call || after.call)) continue;
        if (effect === "guardian" && (before.shape?.form === "guardian" || after.shape?.form === "guardian")) continue;
        const timer = visit("clock/" + effect, row => clock(row, effect), row => applyClock(row, effect, to),
          effect === "cube" ? symbiosis : undefined);
        if (effect !== "cube") link(owners[effect], timer);
        else if (timer && spread) timer.pair(spread);
        if (effect === "shape" || effect === "prowl") link("covered", timer);
      }
    }
  }
  return () => {
    const states = new Map<number, State>();
    for (const { field, entityId, apply } of edits) {
      if (field.kept) continue;
      const state = states.get(entityId) ?? { ...stands!.get(entityId)!.state };
      apply(state);
      states.set(entityId, state);
    }
    for (const [entityId, state] of states) if (sameJson(state, stands!.get(entityId)!.state)) states.delete(entityId);
    return states;
  };
}

/** The armor check at each raise sees exactly the form transitions accepted for Redo. */
export function replayDruidGear(gear: FieldGear, { before, after, entityId }: DruidChange, replay: FieldReplay) {
  for (const key of ["shape", "dropped"] as const) {
    if (!sameJson(part(before, key), part(after, key)) && !replay.field(entityId, "druid/" + key).kept) {
      Object.assign(gear, { [key]: after[key] });
    }
  }
}
