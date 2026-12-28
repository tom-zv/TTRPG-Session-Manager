import assert from "node:assert/strict";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { afterDamage, resolveSaves } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { classId, wizardBuild, wizardPlay, wizardSheet, wolf } from "shared/domain/encounters/dnd5e/pcWizard/fixtures.testSupport.js";
import { withWizard } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { reverseReactionCasts } from "src/api/pcSheets/pcReactionCast.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { effectReplay } from "src/services/encounters/dnd5e/dnd5eRequestExecutor.js";
import type { ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { restoreWizardState, wizardChange, wizardStand, type WizardStand } from "src/services/encounters/dnd5e/history/wizardHistory.js";
import { linkedForm, shapeEffect, wizardBoardEffects } from "src/services/encounters/dnd5e/wizardBoard.js";
import { recordMove, type ReversalScenario } from "../support/reversalSequences.js";
import { combatProfile, damage, encounterEntity, encounterState } from "./encounters.js";

const pc = 100;
const slot = "slot:4";
const actor = (table: ReversalContext) => table.wizards!.get(pc)!;
const balance = (table: ReversalContext) => table.poolOf!(pc, slot)!;
const rows = new WeakMap<WizardStand, PcPlayState>();
const play = (table: ReversalContext) => rows.get(actor(table))!;
const row = (table: ReversalContext) => ({ play: play(table), buildRevision: actor(table).build });

function sheet(table: ReversalContext, state: PcPlayState, pool?: PoolStand, buildRevision = table.wizards?.get(pc)?.build ?? 1): ReversalContext {
  const stand = wizardStand({ play: state, buildRevision });
  rows.set(stand, state);
  return { ...table, wizards: new Map([[pc, stand]]), ...(pool && { poolOf: () => pool }) };
}

function effect(table: ReversalContext, change: EffectChange): DnD5eEncounterEvent {
  const graph = table.state.effects!;
  const next = changeEffects(graph, rosterState(table.state), change)!;
  return { type: "effectChange", values: effectReplay(graph, next, change)! };
}

export function wizardReversals(forms = false): ReversalScenario {
  const build = forms ? wizardBuild("transmuter", "shapeShifter") : wizardBuild("diviner", ["portent", "portent", 3], "greaterPortent");
  const start = sheet({
    encounterId: 12, runId: "run", history: [],
    state: normalizeDnD5eEncounterState(encounterState([encounterEntity(0, { currentHp: 200, maxHp: 200 })])),
    viewer: { isGm: true, userId: 1, isCurrentMember: true }, mayReadCast: id => id === pc,
    profilesByTemplateId: new Map([[pc, combatProfile(pc, { role: "pc" })]]),
    bindings: [{ kind: "bound", encounterId: 12, entityId: pc, instanceId: 0, bindingGeneration: "binding" }],
  }, wizardPlay(forms ? {} : { portent: [4, 11, 19] }), { spent: 0, at: null });

  function board(table: ReversalContext, ...events: DnD5eEncounterEvent[]) {
    let move = recordMove(table, events);
    const after = rosterState(move.table.state);
    const next = wizardBoardEffects(build, play(table), after.entityStates[0], events,
      rosterState(table.state), after, after.effects!.nextId);
    const follow: DnD5eEncounterEvent[] = [];
    if (next.change.effect) follow.push(effect(move.table, next.change.effect));
    if (next.change.clearHp) follow.push({ type: "setTempHp", values: { targetId: 0, tempHp: 0 } });
    if (follow.length) move = recordMove(table, [...events, ...follow]);
    const entry = wizardChange(pc, 0, row(table), next.play);
    if (entry) move.row.wizard = [entry];
    return sheet(move.table, next.play);
  }

  function cast(table: ReversalContext, at: number) {
    const before = balance(table), after = { spent: before.spent + 1, at };
    const move = recordMove(table, [effect(table, shapeEffect(0)), { type: "setTempHp", values: { targetId: 0, tempHp: wolf.hp } }]);
    const next = withWizard(play(table), {
      ...play(table).wizards?.[0], classId, form: { beast: { ...wolf, name: "Wolf " + at }, at, temporary: true,
        board: { application: move.table.state.effects!.applications[0].id } },
    });
    move.row.wizard = [wizardChange(pc, 0, row(table), next, [{ poolId: slot, label: slot, before, after }], "wizard")!];
    return sheet(move.table, next, after);
  }

  return {
    start,
    *moves(table, step) {
      const held = play(table).wizards?.[0];
      if (!forms) {
        const current = wizardSheet(build, play(table));
        const answer = applyPcSheetCommand(current, {
          kind: "wizard", classId, action: { kind: "portent", index: 0 }, expected: current.revisions,
        });
        if (answer.ok) yield ["portent", sheet(table, answer.change.play!)];
        if (!step) return;
        if (actor(table).build === 1) yield ["build", sheet(table, play(table), undefined, 2)];
        yield ["turn", board(table, { type: "nextTurn", values: {} })];
        yield ["hit", board(table, damage(0, 4))];
        return;
      }
      if (!held?.form && balance(table).spent < 3) yield ["cast", cast(table, step + 1)];
      if (!step) return;
      yield ["turn", board(table, { type: "nextTurn", values: {} })];
      const graph = table.state.effects!;
      if (held?.form) {
        yield ["end", board(table, effect(table, { type: "endConcentration", instanceId: 0 }))];
        yield ["replace", board(table, { type: "setTempHp", values: { targetId: 0, tempHp: table.state.entityStates[0].tempHp ?? 0 } })];
        const prompt = graph.pending[0];
        if (prompt) {
          const next = resolveSaves(graph, [{ pendingId: prompt.id, revision: prompt.revision, outcome: "failure" }])!;
          const delta = effectReplay(graph, next.state, undefined, next.results)!;
          yield ["failed save", board(table, { type: "effectChange", values: { ...delta, kind: "resolution", results: next.results } })];
        }
      }
      const hit = damage(0, 4);
      const checks = effectReplay(graph, afterDamage(graph, 0, 4, false));
      yield ["hit", checks ? board(table, hit, { type: "effectChange", values: { ...checks, kind: "hit" } }) : board(table, hit)];
    },
    apply(current, plan) {
      const state = reverseReactionCasts(play(current), actor(current).build, plan.casts.get(pc) ?? [], plan.preview.kind === "redo");
      return sheet(current, restoreWizardState(state, plan.wizards.get(pc)), plan.pools.get(pc)?.get(slot));
    },
    fields(table) {
      const state = play(table).wizards?.[0];
      const form = state?.form;
      return {
        "100/pool/slot:4": balance(table),
        "100/wizard/arcane/usedThisTurn": state?.usedThisTurn,
        "100/wizard/arcane/form": form && [form.at, form.beast.name, form.temporary],
        ["100/wizard/arcane/board/" + form?.at]: form?.board,
        ["100/wizard/arcane/saves/" + form?.at]: form?.saves,
        portent: state?.portent, spent: play(table).spent,
      };
    },
    check(table) {
      const form = play(table).wizards?.[0]?.form;
      if (!form) return;
      assert(linkedForm(table.state.effects, 0, form), "orphaned Shape-Shifter");
      assert.equal(form.beast.name, "Wolf " + form.at);
      assert(table.state.entityStates[0].tempHp, "no remaining temporary HP");
    },
  };
}
