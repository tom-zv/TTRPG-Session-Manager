import { reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import assert from "node:assert/strict";
import type { PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { afterDamage, resolveSaves } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { focusId, held, play, sheetOf, use } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { monkConcentration } from "shared/domain/encounters/dnd5e/pcMonk/state.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { effectReplay } from "src/services/encounters/dnd5e/dnd5eRequestExecutor.js";
import { monkReactionChange } from "src/services/encounters/dnd5e/history/monkHistory.js";
import type { ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { classTurn } from "src/services/encounters/dnd5e/classBoard.js";
import { monkBoardEffects } from "src/services/encounters/dnd5e/monkBoard.js";
import { recordMove, type ReversalScenario } from "../support/reversalSequences.js";
import { combatProfile, damage, encounterEntity, encounterState } from "./encounters.js";

const pc = 100;
const actor = (table: ReversalContext) => table.boardMonks!.get(pc)!;
const focus = (table: ReversalContext) => table.poolOf!(pc, focusId)!;

function sheet(table: ReversalContext, state?: PcMonkPlay, balance?: PoolStand): ReversalContext {
  const stand = { state, buildRevision: 1 };
  return { ...table, boardMonks: new Map([[pc, stand]]), monkOf: () => stand, ...(balance && { poolOf: () => balance }) };
}

// The same private pass and journal used after a live hit or turn. A private use
// between two board steps updates the locked sheet without adding a board event.
function board(table: ReversalContext, ...applied: DnD5eEncounterEvent[]) {
  const move = recordMove(table, applied);
  const before = rosterState(table.state), after = rosterState(move.table.state);
  const current = play({ monk: actor(table).state });
  const next = monkBoardEffects(current, after.entityStates[0], classTurn(before, after, applied), { before, after, applied });
  if (next === current) return move.table;
  move.row.monk = [{ entityId: pc, instanceId: 0, monk: monkReactionChange(1, current.monk, next.monk!) }];
  return sheet(move.table, next.monk);
}

function effect(table: ReversalContext, change: EffectChange) {
  const effects = table.state.effects!;
  const after = changeEffects(effects, rosterState(table.state), change)!;
  return board(table, { type: "effectChange", values: effectReplay(effects, after, change)! });
}

export function monkReversals({ links = false } = {}): ReversalScenario {
  const build = held(14, "shadow", ["darkness", "disciplined", "deflect", "flurry"]);
  const start = sheet({
    encounterId: 12, runId: "run", history: [],
    state: normalizeDnD5eEncounterState(encounterState([encounterEntity(0, { currentHp: 200, maxHp: 200 })])),
    viewer: { isGm: true, userId: 1, isCurrentMember: true },
    mayReadCast: id => id === pc,
    profilesByTemplateId: new Map([[pc, combatProfile(pc, { role: "pc" })]]),
    bindings: [{ kind: "bound", encounterId: 12, entityId: pc, instanceId: 0, bindingGeneration: "binding" }],
  }, undefined, { spent: 0, at: null });

  return {
    start,
    *moves(table, step) {
      const { state } = actor(table);
      const before = focus(table);
      const input = sheetOf(build, { play: play({ monk: state, spent: { [focusId]: before.spent } }), revisions: { play: step + 1 } });
      const spend = (action: string, option: string, rolls?: number[]) => {
        const result = use(input, action, option, { rolls });
        const spent = result.play.spent[focusId] ?? 0;
        return sheet(table, result.play.monk, spent === before.spent ? before : { spent, at: result.revisions.play });
      };
      const held = state?.effects.find(monkConcentration);
      const member = table.state.entityStates[0];
      if (member.conditions?.some(row => row.name === "Stunned")) {
        yield ["recover", board(table, { type: "setConditions", values: { targetId: 0, conditions: [], exhaustion: 0 } })];
        return;
      }
      yield ["cast", spend("darkness", "cast")];
      if (links) {
        const graph = table.state.effects!;
        if (graph.applications.length) {
          yield ["remove", effect(table, { type: "endConcentration", instanceId: 0 })];
        } else {
          for (const name of ["Darkness", "Fly"]) {
            yield [name, effect(table, { type: "apply", source: 0, targets: [{ instanceId: 0 }], preset: { name, concentration: true } })];
          }
        }
        if (held) yield ["end", spend("end", "darkness")];
        if (!step) return;
        const checks = effectReplay(graph, afterDamage(graph, 0, 4, false));
        const hit = damage(0, 4);
        yield ["hit", checks ? board(table, hit, { type: "effectChange", values: { ...checks, kind: "hit" } }) : board(table, hit)];
        const prompt = graph.pending[0];
        if (prompt) {
          const result = resolveSaves(graph, [{ pendingId: prompt.id, revision: prompt.revision, outcome: "failure" }])!;
          const delta = effectReplay(graph, result.state, undefined, result.results)!;
          yield ["fail", board(table, { type: "effectChange", values: { ...delta, kind: "resolution", results: result.results } })];
        }
        yield ["turn", board(table, { type: "nextTurn", values: {} })];
        return;
      }
      if (!state?.effects.some(row => row.key === "flurry")) yield ["flurry", spend("flurry", "strike")];
      if (!reactionSpent(table.state, member.instanceId)) {
        const deflect = use(input, "deflect", "melee", { rolls: [3], incoming: 10 }, true);
        const move = recordMove(table, [{ type: "namedReaction", values: { targetId: 0 } }]);
        move.row.sheetUse = { entityId: pc, pools: [], use: { name: "Deflect", spell: false, costs: [] },
          monk: monkReactionChange(1, state, deflect.play.monk!) };
        yield ["deflect", sheet(move.table, deflect.play.monk)];
      }
      if (state?.effects.some(row => row.key === "redirect")) yield ["redirect", spend("redirectDamage", "redirect", [2, 3])];
      if (!step) return;
      yield ["turn", board(table, { type: "nextTurn", values: {} })];
      yield ["hit", board(table, damage(0, step % 2 ? 28 : 4))];
      if (held) {
        yield ["stun", board(table, { type: "setConditions", values: { targetId: 0, exhaustion: 0,
          conditions: [{ name: "Stunned", duration: 1, startedOnRound: null }] } })];
        if (held.concentrationSaves?.length) {
          yield ["save", spend("concentration", "success")];
          yield ["fail", spend("concentration", "failure")];
        }
      }
    },
    apply(current, plan) {
      assert(!plan.pools.has(pc), "a board correction changed private Focus payments");
      const change = plan.monks.get(pc);
      return sheet(current, change === undefined ? actor(current).state : change ?? undefined);
    },
    pairedWithSkip(key, skips, rewind, singles) {
      // Two separate castings ended. The newest Undo restores the second one,
      // but Rewind must leave the slot empty when the older removal conflicts.
      if (!skips.has("100/monk/concentration") || actor(rewind).state?.effects.some(monkConcentration)) return false;
      const spell = actor(singles).state?.effects.find(monkConcentration);
      return !!spell && ["clock", "checks", "link"].some(field => key === "100/monk/" + field + "/" + spell.key + "/" + spell.castAt);
    },
    fields(table) {
      const effects = actor(table).state?.effects ?? [];
      const held = effects.find(monkConcentration);
      const id = held && held.key + "/" + held.castAt;
      return {
        ["100/pool/" + focusId]: focus(table),
        ...Object.fromEntries(effects.filter(row => !monkConcentration(row)).map(row => ["100/monk/effect/" + row.key, row])),
        "100/monk/concentration": id,
        ["100/monk/link/" + id]: held?.boardLink,
        ["100/monk/checks/" + id]: held?.concentrationSaves,
        ["100/monk/clock/" + id]: held && [held.rounds, held.countedRound],
      };
    },
    check(table) {
      const effects = actor(table).state?.effects ?? [];
      assert.equal(new Set(effects.map(row => row.key)).size, effects.length);
      assert(effects.filter(monkConcentration).length <= 1);
      for (const row of effects.filter(monkConcentration)) {
        assert(row.rounds && row.rounds <= 100, "lost Darkness clock");
        if (row.boardLink !== undefined) {
          assert.equal(table.state.effects?.applications.find(app => app.id === row.boardLink)?.snapshot.name, "Darkness", "orphaned board link");
        }
      }
    },
  };
}
