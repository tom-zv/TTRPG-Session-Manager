import { reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import assert from "node:assert/strict";
import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcClassId, PcPlayState, PcPoolId } from "shared/DTO/pcSheets/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { sameJson } from "shared/domain/sameJson.js";
import { reactionCast, reverseReactionCasts } from "src/api/pcSheets/pcReactionCast.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import type { ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { paladinChange } from "src/services/encounters/dnd5e/history/paladinHistory.js";
import { wizardStand } from "src/services/encounters/dnd5e/history/wizardHistory.js";
import { paladinBoardEffects, paladinBoundary } from "src/services/encounters/dnd5e/paladinBoard.js";
import { recordMove, type ReversalScenario } from "../support/reversalSequences.js";
import { combatProfile, damage, encounterEntity, encounterState } from "./encounters.js";

const pc = 100;
const owner = "paladin" as PcClassId;
const slot = "slot:4" as PcPoolId;
const actor = (table: ReversalContext) => table.paladins!.get(pc)!;
const held = (table: ReversalContext) => actor(table).play!.paladin!;
const balance = (table: ReversalContext) => table.poolOf!(pc, slot)!;

/** A preserved paid result can cover earlier receipts. Prove every link,
 * including the exact paid operation inside this Rewind, before allowing
 * any difference from a successful series of individual Undos. */
function behindPaidRoll(key: string, rewind: ReversalContext, singles: ReversalContext) {
  const range = rewind.history.at(-1)?.reversal;
  const paid = actor(rewind).play?.spellRecall;
  if (range?.kind !== "rewind" || !paid || paid.retained || paid.revision !== balance(rewind).at ||
    !range.kept?.some(row => row.entityId === pc && row.poolId === slot)) return false;
  let result: PcPlayState["spellRecall"] = paid;
  for (let i = rewind.history.length - 2; i >= 0 && result; i--) {
    const { operationId, sheetUse } = rewind.history[i];
    if (sheetUse?.entityId !== pc || !sheetUse.cast?.recall) continue;
    const { before, after } = sheetUse.cast.recall;
    // Successfully unwound later receipts precede the kept result in this walk.
    if (after.revision > paid.revision) continue;
    if (!range.targets.some(target => target.operationId === operationId) || !sameJson(after, result)) return false;
    if (result === paid && !sheetUse.pools.some(pool => pool.poolId === slot && pool.after.at === paid.revision &&
      pool.after.spent === balance(rewind).spent && pool.after.spent > balance(singles).spent)) return false;
    if (key === "100/wizard/recall/" + after.revision) return true;
    result = before;
  }
  return false;
}

function sheet(table: ReversalContext, paladin: PaladinState, pool?: PoolStand, prior: PcPlayState = table.paladins?.get(pc)?.play ?? initialPcPlayState()): ReversalContext {
  const row = { buildRevision: 1, play: { ...prior, paladin } };
  return { ...table, paladins: new Map([[pc, row]]), wizards: new Map([[pc, wizardStand(row)]]), ...(pool && { poolOf: () => pool }) };
}

function board(table: ReversalContext, revision: number, event: DnD5eEncounterEvent) {
  const move = recordMove(table, [event]);
  const before = rosterState(table.state), after = rosterState(move.table.state);
  const next = paladinBoardEffects(actor(table).play!, after.entityStates[0], [event],
    paladinBoundary(before, after, [event]), revision, { before, after });
  const change = paladinChange(pc, 0, actor(table), next);
  if (change) move.row.paladin = [change];
  return sheet(move.table, next.paladin!);
}

function shield(table: ReversalContext, revision: number, spend: boolean, recall: boolean) {
  const move = recordMove(table, [{ type: "namedReaction", values: { targetId: 0 } }]);
  const before = balance(table);
  const after = spend ? { spent: before.spent + 1, at: revision } : before;
  const spell = { name: "Divine Shield", detail: "Immune", rounds: 1, revision };
  const state = held(table);
  const play = actor(table).play!;
  const rolled: PcPlayState = recall
    ? { ...play, spellRecall: { slotLevel: 4, roll: spend ? 1 : 4, revision, retained: !spend } } : play;
  const next = sheet(move.table, { ...state, spells: [...state.spells ?? [], spell],
    ...(spend && { slotCast: true, slotRevision: revision }) }, after, rolled);
  move.row.sheetUse = {
    entityId: pc, use: { name: spell.name, spell: true, costs: [] },
    cast: reactionCast(play, rolled, 1),
    pools: spend ? [{ poolId: slot, label: "Spell slot", before, after }] : [],
  };
  move.row.paladin = [paladinChange(pc, 0, actor(table), actor(next).play!, "reaction")!];
  return next;
}

export function paladinReversals(reactions = false, recall = false): ReversalScenario {
  const start = sheet({
    encounterId: 12, runId: "run", history: [],
    state: normalizeDnD5eEncounterState(encounterState([encounterEntity(0, { currentHp: 200, maxHp: 200 })])),
    viewer: { isGm: true, userId: 1, isCurrentMember: true },
    profilesByTemplateId: new Map([[pc, combatProfile(pc, { role: "pc" })]]),
    mayReadCast: id => id === pc,
    bindings: [{ kind: "bound", encounterId: 12, entityId: pc, instanceId: 0, bindingGeneration: "binding" }],
  }, { owner, turn: {}, turnRevision: 1, effects: { sense: { rounds: 6 } },
    spells: [{ name: "Aura of Life", detail: "30 ft.", rounds: 10, focus: true, revision: 1 }] }, { spent: 0, at: null });

  return {
    start,
    *moves(table, step) {
      const state = held(table);
      const revision = step + 2;
      const focus = state.spells?.find(row => row.focus);
      yield ["turn", board(table, revision, { type: "nextTurn", values: {} })];
      if (!state.turn?.action) yield ["attack", sheet(table, { ...state, turn: { action: "Attack" }, attacks: { count: 1 } })];
      if (reactions) {
        if (!state.spells?.some(row => row.name === "Divine Shield")) yield ["hit", board(table, revision, damage(0, 2))];
        if (!state.slotCast && !reactionSpent(table.state, 0) && !state.spells?.some(row => row.name === "Divine Shield")) {
          yield ["paid", shield(table, revision, true, recall)];
          yield ["free", shield(table, revision, false, recall)];
        }
        if (balance(table).spent) yield ["restore", sheet(table, state, { spent: balance(table).spent - 1, at: revision })];
      } else {
        if (focus) yield ["hit", board(table, revision, damage(0, step % 2 ? 28 : 4))];
        if (focus?.saves?.length) {
          yield ["save", sheet(table, { ...state, spells: [{ ...focus, saves: focus.saves.slice(1) }] })];
          yield ["fail", sheet(table, { ...state, spells: [] })];
        }
        if (!state.effects?.peace) yield ["peace", sheet(table, { ...state, effects: { ...state.effects, peace: { rounds: 10 } } })];
      }
    },
    apply(current, plan) {
      const next = plan.paladins.get(pc);
      assert(next !== null, "lost the character's Paladin actions");
      const play = reverseReactionCasts(actor(current).play!, 1, plan.casts.get(pc) ?? [], plan.preview.kind === "redo");
      return sheet(current, next ?? held(current), plan.pools.get(pc)?.get(slot), play);
    },
    pairedWithSkip(key, skips, rewind, singles) {
      // A private Attack between a turn start and a paid reaction makes that earlier
      // turn impossible to reverse. Single Undo can refund the more recent reaction,
      // but a range must keep its slot, effect and entire turn together.
      if (!skips.has("100/paladin/turn")) return false;
      if (key.startsWith("100/wizard/recall/")) return behindPaidRoll(key, rewind, singles);
      if (key === "100/pool/" + slot) {
        // A later turn may have already expired the Shield and cleared slotRevision.
        const { at, spent } = balance(rewind);
        return spent > balance(singles).spent && rewind.history.some(row => row.sheetUse?.pools.some(pool =>
          pool.poolId === slot && pool.after.at === at && pool.after.spent === spent));
      }
      const shield = held(rewind).spells?.find(row => row.name === "Divine Shield");
      if (!shield || shield.revision !== held(rewind).slotRevision || !held(rewind).slotCast
        || held(singles).spells?.some(row => row.name === shield.name && row.revision === shield.revision)) return false;
      // Restoring an older casting in place of the retained Shield would bring
      // back its own clock. The two casting identities cannot coexist.
      const prior = held(singles).spells?.find(row => row.name === shield.name);
      if (prior && key === "100/paladin/clock/" + prior.name + "/" + prior.revision) return true;
      return key === "100/paladin/spell/" + shield.name ||
        key === "100/paladin/clock/" + shield.name + "/" + shield.revision;
    },
    fields(table) {
      const { spells, effects, turn, turnRevision, attacks, slotCast, slotRevision } = held(table);
      const fields: Record<string, unknown> = {
        ["100/pool/" + slot]: balance(table),
        "100/paladin/turn": [turn, turnRevision, attacks, slotCast, slotRevision],
      };
      // Follow the actual result back through the receipts. Rewinding a newer
      // roll reveals a prior kept result even when its Shield has expired.
      let result = actor(table).play?.spellRecall;
      while (result) {
        fields["100/wizard/recall/" + result.revision] = result;
        result = table.history.find(row => row.sheetUse?.cast?.recall?.after.revision === result?.revision)?.sheetUse?.cast?.recall?.before;
      }
      for (const [key, effect] of Object.entries(effects ?? {})) fields["100/paladin/effect/" + key] = effect;
      for (const row of spells ?? []) {
        const id = row.name + "/" + row.revision;
        fields[row.focus ? "100/paladin/focus" : "100/paladin/spell/" + row.name] = id;
        fields["100/paladin/clock/" + id] = [row.rounds, row.countedRound, row.detail];
        fields["100/paladin/saves/" + id] = row.saves;
      }
      return fields;
    },
    check(table) {
      const { spells, turn, attacks, slotCast, slotRevision } = held(table);
      assert.equal(!!attacks, turn?.action === "Attack");
      assert.equal(!!slotCast, !!slotRevision);
      assert.equal(new Set(spells?.map(row => row.name)).size, spells?.length ?? 0);
      assert((spells?.filter(row => row.focus).length ?? 0) <= 1);
      assert(balance(table).spent >= 0);
    },
  };
}
