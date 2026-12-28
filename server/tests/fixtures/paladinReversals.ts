import assert from "node:assert/strict";
import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcClassId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import type { ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { paladinChange } from "src/services/encounters/dnd5e/history/paladinHistory.js";
import { paladinBoardEffects, paladinBoundary } from "src/services/encounters/dnd5e/paladinBoard.js";
import { recordMove, type ReversalScenario } from "../support/reversalSequences.js";
import { combatProfile, damage, encounterEntity, encounterState } from "./encounters.js";

const pc = 100;
const owner = "paladin" as PcClassId;
const slot = "slot:4" as PcPoolId;
const actor = (table: ReversalContext) => table.paladins!.get(pc)!;
const held = (table: ReversalContext) => actor(table).play!.paladin!;
const balance = (table: ReversalContext) => table.poolOf!(pc, slot)!;

function sheet(table: ReversalContext, paladin: PaladinState, pool?: PoolStand): ReversalContext {
  const play = { ...initialPcPlayState(), paladin };
  return { ...table, paladins: new Map([[pc, { buildRevision: 1, play }]]), ...(pool && { poolOf: () => pool }) };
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

function shield(table: ReversalContext, revision: number, spend: boolean) {
  const move = recordMove(table, [{ type: "namedReaction", values: { targetId: 0 } }]);
  const before = balance(table);
  const after = spend ? { spent: before.spent + 1, at: revision } : before;
  const spell = { name: "Divine Shield", detail: "Immune", rounds: 1, revision };
  const state = held(table);
  const next = sheet(move.table, { ...state, spells: [...state.spells ?? [], spell],
    ...(spend && { slotCast: true, slotRevision: revision }) }, after);
  move.row.sheetUse = {
    entityId: pc, use: { name: spell.name, spell: true, costs: [] },
    pools: spend ? [{ poolId: slot, label: "Spell slot", before, after }] : [],
  };
  move.row.paladin = [paladinChange(pc, 0, actor(table), actor(next).play!, "reaction")!];
  return next;
}

export function paladinReversals(reactions = false): ReversalScenario {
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
        if (!state.slotCast && !table.state.entityStates[0].reactionUsed && !state.spells?.some(row => row.name === "Divine Shield")) {
          yield ["paid", shield(table, revision, true)];
          yield ["free", shield(table, revision, false)];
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
      return sheet(current, next ?? held(current), plan.pools.get(pc)?.get(slot));
    },
    pairedWithSkip(key, skips, rewind, singles) {
      // A private Attack between a turn start and a paid reaction makes that earlier
      // turn impossible to reverse. Single Undo can refund the more recent reaction,
      // but a range must keep its slot, effect and entire turn together.
      if (!skips.has("100/paladin/turn")) return false;
      if (key === "100/pool/" + slot) {
        // A later turn may have already expired the Shield and cleared slotRevision.
        const { at, spent } = balance(rewind);
        return spent > balance(singles).spent && rewind.history.some(row => row.sheetUse?.pools.some(pool =>
          pool.poolId === slot && pool.after.at === at && pool.after.spent === spent));
      }
      const shield = held(rewind).spells?.find(row => row.name === "Divine Shield");
      if (!shield || shield.revision !== held(rewind).slotRevision || !held(rewind).slotCast
        || held(singles).spells?.some(row => row.name === shield.name && row.revision === shield.revision)) return false;
      return key === "100/paladin/spell/" + shield.name ||
        key === "100/paladin/clock/" + shield.name + "/" + shield.revision;
    },
    fields(table) {
      const { spells, effects, turn, turnRevision, attacks, slotCast, slotRevision } = held(table);
      const fields: Record<string, unknown> = {
        ["100/pool/" + slot]: balance(table),
        "100/paladin/turn": [turn, turnRevision, attacks, slotCast, slotRevision],
      };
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
