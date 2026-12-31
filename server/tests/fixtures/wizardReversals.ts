import assert from "node:assert/strict";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { classId, wizardPlay, wolf } from "shared/domain/encounters/dnd5e/pcWizard/fixtures.testSupport.js";
import { afterWizardVitals, endWizardShape } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { withWizard } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import type { PoolFact, PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { shapeEffect } from "src/api/pcSheets/pcWizardUse.js";
import { effectReplay } from "src/services/encounters/dnd5e/dnd5eRequestExecutor.js";
import type { ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { restoreWizardForms, wizardChange, wizardStand, type WizardStand } from "src/services/encounters/dnd5e/history/wizardHistory.js";
import { recordMove, type ReversalScenario } from "../support/reversalSequences.js";
import { combatProfile, damage, encounterEntity, encounterState } from "./encounters.js";

const pc = 100;
const slot = "slot:4";
const actor = (table: ReversalContext) => table.wizards!.get(pc)!;
const balance = (table: ReversalContext) => table.poolOf!(pc, slot)!;
const rows = new WeakMap<WizardStand, PcPlayState>();
const play = (table: ReversalContext) => rows.get(actor(table))!;
const worn = (table: ReversalContext) => actor(table).worn.get(classId);

function sheet(table: ReversalContext, state: PcPlayState, pool?: PoolStand): ReversalContext {
  const stand = wizardStand({ play: state, buildRevision: 1 });
  rows.set(stand, state);
  return { ...table, wizards: new Map([[pc, stand]]), ...(pool && { poolOf: () => pool }) };
}

function effect(table: ReversalContext, change: EffectChange): DnD5eEncounterEvent {
  const graph = table.state.effects!;
  return { type: "effectChange", values: effectReplay(graph, changeEffects(graph, rosterState(table.state), change)!, change)! };
}

/** Shape-Shifter cast, lost with its last temporary HP, or left by its owner. */
export function wizardReversals(): ReversalScenario {
  const start = sheet({
    encounterId: 12, runId: "run", history: [],
    state: normalizeDnD5eEncounterState(encounterState([encounterEntity(0, { currentHp: 200, maxHp: 200 })])),
    viewer: { isGm: true, userId: 1, isCurrentMember: true }, mayReadCast: id => id === pc,
    profilesByTemplateId: new Map([[pc, combatProfile(pc, { role: "pc" })]]),
    bindings: [{ kind: "bound", encounterId: 12, entityId: pc, instanceId: 0, bindingGeneration: "binding" }],
  }, wizardPlay({}), { spent: 0, at: null });

  function move(table: ReversalContext, events: DnD5eEncounterEvent[], next?: PcPlayState, pools?: PoolFact[]) {
    const { table: after, row } = recordMove(table, events);
    const kept = next ?? afterWizardVitals(play(table), false, !after.state.entityStates[0].tempHp);
    const entry = wizardChange(pc, 0, { play: play(table), buildRevision: 1 }, kept, pools, next && "wizard");
    if (entry) row.wizard = [entry];
    return sheet(after, kept, pools?.[0].after);
  }
  const release = (table: ReversalContext) => effect(table, { type: "endConcentration", instanceId: 0 });

  return {
    start,
    *moves(table, step) {
      const form = play(table).wizards?.[0]?.form;
      const focused = table.state.entityStates[0].isConcentrating;
      const before = balance(table);
      if (worn(table) === undefined && !focused && before.spent < 3) {
        const at = step + 1;
        const paid = { poolId: slot, label: slot, before, after: { spent: before.spent + 1, at } } as const;
        yield ["cast", move(table, [effect(table, shapeEffect(0)), { type: "setTempHp", values: { targetId: 0, tempHp: wolf.hp } }],
          withWizard(play(table), { classId, form: { beast: { ...wolf, name: "Wolf " + at }, at } }), [paid])];
      }
      if (!step) return;
      if (worn(table) !== undefined) {
        yield ["leave", move(table, [...(focused ? [release(table)] : []), { type: "setTempHp", values: { targetId: 0, tempHp: 0 } }],
          endWizardShape(play(table), { classId, form }))];
      } else if (focused) yield ["release", move(table, [release(table)])];
      yield ["hit", move(table, [damage(0, 4)])];
      yield ["fell", move(table, [damage(0, wolf.hp)])];
      yield ["turn", move(table, [{ type: "nextTurn", values: {} }])];
    },
    apply: (current, plan) => sheet(current, restoreWizardForms(play(current), plan.wizards.get(pc)), plan.pools.get(pc)?.get(slot)),
    fields: table => ({ "100/pool/slot:4": balance(table), "100/wizard/arcane/form": worn(table) }),
    // The first Beast is gone once another was cast. A longer range keeps the newer form with its slot.
    pairedWithSkip: (_key, skips) => skips.has("100/wizard/arcane/form"),
    check(table) {
      const at = worn(table);
      if (at === undefined) return;
      assert.equal(play(table).wizards?.[0]?.form?.beast.name, "Wolf " + at);
      assert(table.state.entityStates[0].tempHp, "no remaining temporary HP");
    },
  };
}
