import type { BeastTurn, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay } from "./fieldReplay.js";

type Body = { beast: PrimalBeast; vanished: boolean };
const body = (play?: PcPlayState | null): Body | undefined => {
  const beast = play?.primalBeast ?? play?.beastOnReset;
  return beast && { beast, vanished: !play?.primalBeast };
};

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
  const before = body(row.play);
  const after = body(next);
  if (!before || !after || sameJson(before, after)) return;
  return { entityId, instanceId, buildRevision: row.buildRevision, before, after, ...(pools && { pools }), ...(cast && { cast: true }) };
}

export function putBeast(play: PcPlayState, state: Body): PcPlayState {
  const next = { ...play };
  delete next.primalBeast;
  delete next.beastOnReset;
  if (state.vanished) next.beastOnReset = state.beast;
  else next.primalBeast = state.beast;
  return next;
}

export async function beastStands(db: SqlExecutor, actions: readonly ActionRecord[], lock = false) {
  const stands = new Map<number, { buildRevision: number; body?: Body }>();
  for (const id of new Set(actions.flatMap(row => row.beasts?.map(change => change.entityId) ?? []))) {
    const row = await readPcSheetRow(db, id, lock);
    stands.set(id, { buildRevision: row.buildRevision, body: body(row.play) });
  }
  return stands;
}

// Magic and attacks compete for the same action. An order carries its maneuver and price,
// but only the payment of that order links it to the action or bonus it used.
const turnParts = {
  action: ["action", "attacks"], bonus: ["bonus"], order: ["order", "cost", "maneuver"],
  reaction: ["reaction"], markedHit: ["markedHit"], spell: ["spell"],
} as const satisfies Record<string, readonly (keyof BeastTurn)[]>;
const health = ["hp", "tempHp", "returning", "returnRound"] as const;
type Part = keyof typeof turnParts | "health" | "vanished";
const parts: Part[] = ["vanished", "health", ...Object.keys(turnParts) as (keyof typeof turnParts)[]];

function value({ beast, vanished }: Body, part: Part) {
  if (part === "vanished") return vanished;
  if (part === "health") return health.map(key => beast[key]);
  return turnParts[part].map(key => beast.turn?.[key]);
}

/** Action and bonus costs are independent of which cast the player can still share. */
export function beastParts({ before, after }: BeastChange) {
  return parts.filter(part => !sameJson(value(before, part), value(after, part)));
}

function restore(state: Body, part: Part, to: Body) {
  if (part === "vanished") {
    state.vanished = to.vanished;
  } else if (part === "health") {
    for (const key of health) {
      if (to.beast[key] === undefined) delete state.beast[key];
      else Object.assign(state.beast, { [key]: to.beast[key] });
    }
  } else {
    const turn = { ...state.beast.turn };
    for (const key of turnParts[part]) {
      if (to.beast.turn?.[key] === undefined) delete turn[key];
      else Object.assign(turn, { [key]: to.beast.turn[key] });
    }
    if (Object.keys(turn).length) state.beast.turn = turn;
    else delete state.beast.turn;
  }
}

/** Walk back through the offers this correction can actually expose. A later
 * replacement or expiry can hide an offer without being a private edit. */
function offerSteps(ordered: readonly ActionRecord[], history: ReadonlyMap<string, ActionRecord>) {
  type Step = { version: number; prior: Body };
  const steps = new Map<BeastChange, Step>();
  if (!ordered.some(action => action.beasts?.some(row => row.before.beast.turn?.spell || row.after.beast.turn?.spell))) return steps;
  const selected = new Set(ordered);
  // Per body, null means a later offer change stays in place.
  const next = new Map<string, Step | null>();
  for (const action of [...history.values()].reverse()) {
    if (!action.beasts || action.reversal) continue;
    const included = selected.has(action);
    for (const change of [...action.beasts].reverse()) {
      const { entityId, before, after } = change;
      const at = after.beast.turn?.spell?.at;
      // Confirming a share keeps the owner and has its own strict check.
      if (at === before.beast.turn?.spell?.at) continue;
      const key = `${entityId}/${before.beast.stamp}`;
      const later = next.get(key);
      if (!included && !action.isEffective) {
        // The later step remembered a cast refunded while hidden. Follow its
        // predecessor instead. Members of a grouped Redo are included above.
        const refund = action.lastReversalId && history.get(action.lastReversalId);
        if (later && at !== undefined && later.prior.beast.turn?.spell?.at === at && refund && refund.version > later.version) {
          later.prior = before;
        }
        continue;
      }
      // If the stamps differ, the later step saw a separate sheet cast.
      if (!included || (at !== undefined && later !== undefined && later?.prior.beast.turn?.spell?.at !== at)) {
        next.set(key, null);
        continue;
      }
      const step = { version: action.version, prior: before };
      steps.set(change, step);
      next.set(key, step);
    }
  }
  return steps;
}

/** Compare every step before applying any. A mismatch keeps just that field and its
 * paired payment across the range, including any other fields bought by that payment. */
export function planBeastChanges(stands: Awaited<ReturnType<typeof beastStands>> | undefined, ordered: readonly ActionRecord[],
  replay: FieldReplay, history: ReadonlyMap<string, ActionRecord>) {
  const offers = offerSteps(ordered, history);
  const results = new Map<number, Body>();
  const edits: (() => void)[] = [];
  for (const action of ordered) {
    const changes = action.beasts ?? [];
    for (const change of replay.redo ? changes : [...changes].reverse()) {
      const { entityId, before, after } = change;
      const stand = stands?.get(entityId);
      const current = stand?.body;
      const valid = !!current && current.beast.stamp === before.beast.stamp && current.beast.classId === before.beast.classId
        && current.beast.featureId === before.beast.featureId && stand?.buildRevision === change.buildRevision;
      const payment = change.pools || change.cast ? replay.payment(entityId, action.operationId) : undefined;
      payment?.check(valid);
      if (!current) continue;
      const field = (part: Part) => replay.field(entityId, `beast/${before.beast.stamp}/${part}`);
      for (const part of beastParts(change)) {
        const prior = part === "spell" && before.beast.turn?.spell?.at !== after.beast.turn?.spell?.at
          ? offers.get(change)?.prior : before;
        if (!prior) continue;
        const step = field(part);
        step.check(valid);
        step.walk(value(current, part), value(prior, part), value(after, part));
        // The last-cast offer follows its payment. A newer offer does not own the old
        // payment. Confirming Share Spells itself still requires that exact offer.
        if (payment && part === "spell" && change.cast) step.dependsOn(payment);
        else if (payment) step.pair(payment);
        // A turn refresh can also clear a paid order. Restore the cost with it.
        if (part === "order") {
          const cost = before.beast.turn?.cost ?? after.beast.turn?.cost;
          if (cost === "attack" || cost === "bonus") step.pair(field(cost === "attack" ? "action" : "bonus"));
        }
        edits.push(() => {
          if (step.kept) return;
          const state = results.get(entityId) ?? { ...current, beast: { ...current.beast } };
          restore(state, part, replay.redo ? after : prior);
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
