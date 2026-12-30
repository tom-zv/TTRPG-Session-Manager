import type { BeastTurn, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { readPcSheetRow, type PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import type { PoolFact } from "src/api/pcSheets/pcReactionUse.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay } from "./fieldReplay.js";

/** `used`: its specialization's spell is spent. Absent: not spent, or for `putBeast` nothing to change. */
type Body = { beast: PrimalBeast; vanished: boolean; used?: boolean };
const body = (play?: PcPlayState | null): Body | undefined => {
  const beast = play?.primalBeast ?? play?.beastOnReset;
  return beast && { beast, vanished: !play?.primalBeast, ...(play?.beastSpellSpent && { used: true }) };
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
  if (state.used) next.beastSpellSpent = true;
  else if (state.used === false) delete next.beastSpellSpent;
  return next;
}

export async function beastStands(db: SqlExecutor, actions: readonly ActionRecord[], lock = false) {
  const stands = new Map<number, { buildRevision: number; body?: Body; owner?: Pick<PcSheetRow, "build" | "play"> }>();
  for (const id of new Set(actions.flatMap(row => row.beasts?.map(change => change.entityId) ?? []))) {
    const row = await readPcSheetRow(db, id, lock);
    stands.set(id, { buildRevision: row.buildRevision, body: body(row.play), owner: row });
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
type Part = keyof typeof turnParts | "health" | "vanished" | "used" | "apart";
const parts: Part[] = ["vanished", "health", "used", "apart", ...Object.keys(turnParts) as (keyof typeof turnParts)[]];

function value({ beast, vanished, used }: Body, part: Part) {
  if (part === "vanished") return vanished;
  if (part === "used") return !!used;
  if (part === "apart") return !!beast.apart;
  if (part === "health") return health.map(key => beast[key]);
  return turnParts[part].map(key => beast.turn?.[key]);
}

/** Action and bonus costs are independent of which cast the player can still share. A beast returns beside its Ranger with the
 * HP that being near gives, so its return always owns the distance too. */
export function beastParts({ before, after }: BeastChange) {
  const returned = !!before.beast.returning && after.beast.hp > 0;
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
    const turn = { ...state.beast.turn };
    for (const key of turnParts[part]) {
      const value = key === "spell" ? offer : to.beast.turn?.[key];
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

/** Compare every step before applying any. A mismatch keeps just that field and its
 * paired payment across the range, including any other fields bought by that payment. */
export function planBeastChanges(stands: Awaited<ReturnType<typeof beastStands>> | undefined, ordered: readonly ActionRecord[],
  replay: FieldReplay, history: ReadonlyMap<string, ActionRecord>) {
  const selected = new Set(ordered);
  const projected = new Set<number>();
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
          if (cost === "attack" || cost === "bonus") step.pair(field(cost === "attack" ? "action" : "bonus"));
        }
        edits.push(() => {
          if (step.kept) return;
          const state = results.get(entityId) ?? { ...current, beast: { ...current.beast } };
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
