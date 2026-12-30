import type { BeastTurn, Drake, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { withCompanionTurn, type CompanionTurn } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { sameJson } from "shared/domain/sameJson.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay } from "./fieldReplay.js";

type Held = Pick<PrimalBeast, "classId" | "featureId" | "stamp"> & Partial<Omit<PrimalBeast, "turn">> & { turn?: CompanionTurn };
/** `kind`: a 2014 companion or a drake, whose record names only what an encounter can change. Absent: a Primal Companion's whole body.
 * `used`: its specialization's spell is spent. Absent: not spent, or for `putBeast` nothing to change. */
type Body = ({ kind?: undefined; beast: PrimalBeast } | { kind: "bonded" | "drake"; beast: Held }) & { vanished: boolean; used?: boolean };
type Kind = Body["kind"] | "primal";

/** A drake that is present wins on an older pair of grants, as it does on the sheet. */
function kindOf({ drake, drakeTurn, drakeOnReset, primalBeast, beastOnReset, bondedBeast }: PcPlayState): Kind {
  if (drake || drakeTurn || drakeOnReset) return "drake";
  return primalBeast || beastOnReset ? "primal" : bondedBeast && "bonded";
}

function body(play: PcPlayState | null | undefined, kind: Kind, owner?: Pick<Held, "classId" | "featureId">): Body | undefined {
  if (!play || !kind) return;
  if (kind === "drake") {
    const { drake, drakeTurn, drakeOnReset } = play;
    const held = drake ?? drakeOnReset;
    const { classId, featureId, ...turn } = drakeTurn ?? held ?? owner ?? {};
    if (!classId || !featureId) return;
    // Its Ranger can pay with no drake present. No body has the stamp 0.
    return { kind, beast: { classId, featureId, stamp: held?.stamp ?? 0, ...(drakeTurn && { turn }) }, vanished: !drake && !!drakeOnReset };
  }
  if (kind === "bonded") {
    if (!play.bondedBeast) return;
    const { classId, featureId, stamp, turn } = play.bondedBeast;
    return { kind, beast: { classId, featureId, stamp, ...(turn && { turn }) }, vanished: false };
  }
  const beast = play.primalBeast ?? play.beastOnReset;
  return beast && { beast, vanished: !play.primalBeast, ...(play.beastSpellSpent && { used: true }) };
}

/** Its Ranger's death alone hides a drake for a later correction. */
export function vanishDrake(play: PcPlayState, drake: Drake): PcPlayState {
  const next = { ...play, drakeOnReset: drake };
  delete next.drake;
  return next;
}

export interface BeastChange {
  entityId: number;
  instanceId: number;
  buildRevision: number;
  before: Body;
  after: Body;
  /** Present even for a deliberate action with no pool. Casts have their own payment. */
  pools?: PoolFact[];
  cast?: true;
}

export function beastChange(entityId: number, instanceId: number, row: PcSheetRow, next: PcPlayState, pools?: PoolFact[], cast = false): BeastChange | undefined {
  const kind = kindOf(next) ?? (row.play ? kindOf(row.play) : undefined);
  const held = body(row.play, kind);
  // A Drakewarden with no drake is known only by the turn, so each side can name the owner of the other's empty one.
  const after = body(next, kind, held?.beast) ?? held;
  const before = held ?? body(row.play, kind, after?.beast);
  if (!before || !after || sameJson(before, after)) return;
  return { entityId, instanceId, buildRevision: row.buildRevision, before, after, ...(pools && { pools }), ...(cast && { cast: true }) };
}

export function putBeast(play: PcPlayState, state: Body): PcPlayState {
  if (state.kind) {
    const { drake, drakeOnReset } = play;
    let next = play;
    if (state.kind === "drake") {
      if (state.vanished && drake) next = vanishDrake(play, drake);
      else if (!state.vanished && drakeOnReset) {
        next = { ...play, drake: drake ?? drakeOnReset };
        delete next.drakeOnReset;
      }
    }
    return withCompanionTurn(next, { kind: state.kind, grant: state.beast }, state.beast.turn);
  }
  const next = { ...play };
  delete next.primalBeast;
  delete next.beastOnReset;
  if (state.vanished) next.beastOnReset = state.beast;
  else next.primalBeast = state.beast;
  if (state.used) next.beastSpellSpent = true;
  else if (state.used === false) delete next.beastSpellSpent;
  return next;
}

export async function beastStands(db: SqlExecutor, actions: readonly ActionRecord[], lock = false) {
  const stands = new Map<number, { buildRevision: number; body?: Body; owner?: Pick<PcSheetRow, "build" | "play"> }>();
  const changes = new Map<number, { kind?: Body["kind"]; beast: Pick<Held, "classId" | "featureId"> }>(actions.flatMap(({ sheetUse }) =>
    sheetUse?.drake ? [[sheetUse.entityId, { kind: "drake", beast: sheetUse.drake }]] : []));
  for (const { entityId, after } of actions.flatMap(row => row.beasts ?? [])) changes.set(entityId, after);
  for (const [id, { kind = "primal", beast }] of changes) {
    const row = await readPcSheetRow(db, id, lock);
    stands.set(id, { buildRevision: row.buildRevision, body: body(row.play, kind, beast), owner: row });
  }
  return stands;
}

// Magic and attacks compete for the same action. An order carries its maneuver and price,
// but only the payment of that order links it to the action or bonus it used.
const turnParts = {
  action: ["action", "attacks"], bonus: ["bonus"], order: ["order", "cost", "maneuver"],
  reaction: ["reaction"], markedHit: ["markedHit"], spell: ["spell"], due: ["due"],
} as const satisfies Record<string, readonly (keyof CompanionTurn)[]>;
const health = ["hp", "tempHp", "returning", "returnRound"] as const;
type Part = keyof typeof turnParts | "health" | "vanished" | "used" | "apart";
const parts: Part[] = ["vanished", "health", "used", "apart", ...Object.keys(turnParts) as (keyof typeof turnParts)[]];

function value({ beast, vanished, used }: Body, part: Part) {
  const turn: CompanionTurn | undefined = beast.turn;
  if (part === "vanished") return vanished;
  if (part === "used") return !!used;
  if (part === "apart") return !!beast.apart;
  if (part === "health") return health.map(key => beast[key]);
  return turnParts[part].map(key => turn?.[key]);
}

/** Action and bonus costs are independent of which cast the player can still share. A beast returns beside its Ranger with the
 * HP that being near gives, so its return always owns the distance too. */
export function beastParts({ before, after }: BeastChange) {
  const returned = !!before.beast.returning && !!after.beast.hp;
  return parts.filter(part => part === "apart" && returned || !sameJson(value(before, part), value(after, part)));
}

function restore(state: Body, part: Part, to: Body, offer?: BeastTurn["spell"]) {
  if (part === "vanished") {
    state.vanished = to.vanished;
  } else if (part === "used") {
    state.used = !!to.used;
  } else if (part === "apart") {
    if (to.beast.apart) state.beast.apart = true;
    else delete state.beast.apart;
  } else if (part === "health") {
    for (const key of health) {
      if (to.beast[key] === undefined) delete state.beast[key];
      else Object.assign(state.beast, { [key]: to.beast[key] });
    }
  } else {
    const turn: CompanionTurn = { ...state.beast.turn };
    const source: CompanionTurn | undefined = to.beast.turn;
    for (const key of turnParts[part]) {
      const value = key === "spell" ? offer : source?.[key];
      if (value === undefined) delete turn[key];
      else Object.assign(turn, { [key]: value });
    }
    if (Object.keys(turn).length) state.beast.turn = turn;
    else delete state.beast.turn;
  }
}

type Offer = BeastTurn["spell"];

/** The last effective cast owns the offer until an effective turn ends it.
 * Fold the entire run twice in lockstep. The only difference is membership of
 * the correction. A sheet cast first appears as an input, never as a board
 * output. Observe each stamp once, even when an Undo exposed it again. */
function projectOffers(history: ReadonlyMap<string, ActionRecord>, selected: ReadonlySet<ActionRecord>, redo: boolean,
  { entityId, instanceId, before: { beast } }: BeastChange) {
  const seen = new Set<number>();
  let current: Offer;
  let corrected: Offer;
  for (const action of history.values()) {
    if (action.reversal) continue;
    for (const change of action.beasts ?? []) {
      const body = change.before.beast;
      if (change.entityId !== entityId || change.instanceId !== instanceId || body.stamp !== beast.stamp ||
          body.classId !== beast.classId || body.featureId !== beast.featureId) continue;
      const before = body.turn?.spell;
      const after = change.after.beast.turn?.spell;
      if (before && !seen.has(before.at)) {
        seen.add(before.at);
        current = corrected = before;
      }
      if (sameJson(before, after)) continue;
      if (after) seen.add(after.at);
      // A confirmation belongs only to the cast it originally used.
      const apply = (offer: Offer) => after?.shared && offer?.at !== after.at ? offer : after;
      if (action.isEffective) current = apply(current);
      if (selected.has(action) ? redo : action.isEffective) corrected = apply(corrected);
    }
  }
  return { current, corrected };
}

const paidForDrake = new Set<Part>(["order", "reaction", "due"]);

/** A drake can go at 0 HP while what its Ranger paid still stands. Taking or clearing that needs no drake. Giving it an order, a
 * Reaction or a turn again does, and so does whatever else the drake itself did. */
function needsDrake({ after }: BeastChange, part: Part, redo: boolean) {
  if (part === "vanished") return true;
  if (!redo) return false;
  if (part === "action") return after.beast.turn?.action === "drakeBreath";
  return paidForDrake.has(part) && (value(after, part) as unknown[]).some(given => given !== undefined);
}

/** Compare every step before applying any. A mismatch keeps just that field and its
 * paired payment across the range, including any other fields bought by that payment. */
export function planBeastChanges(stands: Awaited<ReturnType<typeof beastStands>> | undefined, ordered: readonly ActionRecord[],
  replay: FieldReplay, history: ReadonlyMap<string, ActionRecord>) {
  const selected = new Set(ordered);
  const projected = new Set<number>();
  const results = new Map<number, Body>();
  const edits: (() => void)[] = [];
  for (const action of ordered) {
    const { sheetUse } = action;
    const requireDrake = (entityId: number, { classId, featureId, stamp }: Pick<Held, "classId" | "featureId" | "stamp">) => {
      const drake = stands?.get(entityId)?.owner?.play?.drake;
      replay.require(!!drake?.hp && drake.stamp === stamp && drake.classId === classId && drake.featureId === featureId);
    };
    if (replay.redo && sheetUse?.drake) requireDrake(sheetUse.entityId, sheetUse.drake);
    const changes = action.beasts ?? [];
    for (const change of replay.redo ? changes : [...changes].reverse()) {
      const { entityId, before, after } = change;
      const stand = stands?.get(entityId);
      const current = stand?.body;
      const changed = beastParts(change);
      const drake = before.kind === "drake";
      const owned = !!current && current.beast.classId === before.beast.classId
        && current.beast.featureId === before.beast.featureId && stand?.buildRevision === change.buildRevision;
      const present = current?.beast.stamp === before.beast.stamp;
      const fits = (part: Part) => owned && (present || drake && !needsDrake(change, part, replay.redo));
      const payment = change.pools || change.cast ? replay.payment(entityId, action.operationId) : undefined;
      payment?.check(owned && changed.every(fits));
      if (payment && drake && replay.redo && changed.some(part => needsDrake(change, part, true))) requireDrake(entityId, before.beast);
      if (!current) continue;
      const field = (part: Part) => replay.field(entityId, `beast/${before.kind === "drake" ? before.kind : before.beast.stamp}/${part}`);
      for (const part of changed) {
        // One use stands or falls as a whole. A new turn returns its Ranger's costs whether or not the drake is there for the rest.
        const valid = fits(part);
        const step = field(part);
        step.check(valid);
        let offer: Offer;
        if (part === "spell") {
          // Confirming the share is strict. Passive replacement and expiry
          // cannot keep an unrelated payment or another cast's offer.
          if (payment && !change.cast) step.pair(payment);
          if (!valid || projected.has(entityId)) continue;
          projected.add(entityId);
          const { current: expected, corrected } = projectOffers(history, selected, replay.redo, change);
          // A later private edit outside the journal keeps its value through Redo.
          step.check(sameJson(current.beast.turn?.spell, expected));
          if (sameJson(expected, corrected)) continue;
          offer = corrected;
        } else {
          step.walk(value(current, part), value(before, part), value(after, part));
          if (payment) step.pair(payment);
        }
        // A turn refresh can also clear a paid order. Restore the cost with it.
        if (part === "order") {
          const cost = before.beast.turn?.cost ?? after.beast.turn?.cost;
          if (cost && cost !== "free") step.pair(field(cost === "bonus" ? "bonus" : "action"));
        }
        edits.push(() => {
          if (step.kept) return;
          const state = results.get(entityId) ?? structuredClone(current);
          restore(state, part, replay.redo ? after : before, offer);
          results.set(entityId, state);
        });
      }
    }
  }
  return () => {
    for (const edit of edits) edit();
    return results;
  };
}
