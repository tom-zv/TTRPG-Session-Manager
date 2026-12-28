import assert from "node:assert/strict";
import type { PcClassId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects, endConcentration, prune, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { afterDamage, resolveSaves } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { druidConcentration, endDruidConcentration, maintainDruidConcentration } from "shared/domain/encounters/dnd5e/pcDruid/concentration.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { effectReplay } from "src/services/encounters/dnd5e/dnd5eRequestExecutor.js";
import { classTurn, concentrationId } from "src/services/encounters/dnd5e/classBoard.js";
import { druidBoardEffects } from "src/services/encounters/dnd5e/druidBoard.js";
import type { DruidStand } from "src/services/encounters/dnd5e/history/druidHistory.js";
import type { ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { recordMove, type ReversalScenario } from "../support/reversalSequences.js";
import { combatProfile, damage, encounterEntity, encounterState } from "./encounters.js";

const pc = 100;
const actor = (table: ReversalContext) => table.druids!.get(pc)!;
const live = (state: DruidStand["state"]): PcDruidPlay => ({ classId: "druid" as PcClassId, known: [], ...state });
const owner = { entityId: pc, instanceId: 0, buildRevision: 1 };

function sheet(table: ReversalContext, stand: DruidStand, balance?: PoolStand): ReversalContext {
  return { ...table, druids: new Map([[pc, stand]]), ...(balance && { poolOf: () => balance }) };
}

// Use the same board and sheet consequences as a live hit or effect edit.
// Only the bound PC row and its write are in memory.
function board(table: ReversalContext, ...events: DnD5eEncounterEvent[]) {
  const stand = actor(table), before = stand.state;
  const previous = rosterState(table.state);
  let move = recordMove(table, events);
  const after = rosterState(move.table.state);
  const member = after.entityStates[0];
  const play = { ...initialPcPlayState(), druid: live(before) };
  const changed = druidBoardEffects(play, member, events, classTurn(previous, after, events), { before: previous, after });
  if (changed === play) return move.table;
  const { shape, call, clocks } = changed.druid!;
  const next = { shape, call, clocks };
  if (sameJson(before, next)) return move.table;
  if (before.shape?.guardianTemp && !shape && member.tempHp) {
    move = recordMove(table, [...events, { type: "setTempHp", values: { targetId: 0, tempHp: 0 } }]);
  }
  move.row.druid = [{ ...owner, before, after: next, pools: [] }];
  return sheet(move.table, { ...stand, state: next });
}

function effect(table: ReversalContext, command: EffectChange) {
  const from = table.state.effects!;
  const next = changeEffects(from, rosterState(table.state), command)!;
  return board(table, { type: "effectChange", values: effectReplay(from, next, command)! });
}

export function druidReversals(kind: "call" | "guardian", { turns = false, manual = false } = {}): ReversalScenario {
  const hide = kind === "guardian";
  const poolId = (hide ? "hide" : "slot:4") as PcPoolId;
  const pool = (table: ReversalContext) => table.poolOf!(pc, poolId)!;
  const start = sheet({
    encounterId: 12, runId: "run", history: [],
    state: normalizeDnD5eEncounterState(encounterState([encounterEntity(0, { currentHp: 200, maxHp: 200 })])),
    viewer: { isGm: true, userId: 1, isCurrentMember: true },
    mayReadCast: id => id === pc,
    profilesByTemplateId: new Map([[pc, combatProfile(pc, { role: "pc" })]]),
    bindings: [{ kind: "bound", encounterId: 12, entityId: pc, instanceId: 0, bindingGeneration: "binding" }],
  }, { buildRevision: 1, state: {} }, { spent: 0, at: null });

  function cast(table: ReversalContext, at: number) {
    // A second Hide charge is supplied by the fixture as in the socket test.
    const before = hide && at > 1 ? { spent: 0, at: at * 2 - 1 } : pool(table);
    const after = { spent: before.spent + 1, at: at * 2 };
    const state: DruidStand["state"] = {
      clocks: [{ effect: kind, rounds: 600, countedRound: table.state.currentRound }],
      ...(hide ? { shape: { form: "guardian", guardianAt: at, hours: 1, worn: [], guardianTemp: true } }
        : { call: { at, kind: "beast", choice: 0, rank: 4, hp: 30, attack: 6, dc: 14, proficiency: 3, modifier: 3 } }),
    };
    const stand = { state, buildRevision: 1, guardianAt: hide ? at : undefined };
    // The ordinary sheet recast is private. Give the opening summon a paid
    // journal entry too, to exercise a slot refund when that move is selected.
    if (!hide && at > 1) return sheet(table, stand, after);
    const move = recordMove(table, [hide ? { type: "setTempHp", values: { targetId: 0, tempHp: 66 } }
      : { type: "namedReaction", values: { targetId: 0 } }]);
    move.row.druid = [{ ...owner, use: "druid", pools: [{ poolId, label: poolId, before, after }],
      before: actor(table).state, after: state }];
    return sheet(move.table, stand, after);
  }

  return {
    start,
    *moves(table, step) {
      if (!step) {
        const initial = cast(table, 1);
        if (manual) {
          // A legacy board opened with this spell already in effect.
          initial.history = [];
          projectBoard(initial.state, { ...initial.state.effects!, manualConcentration: [0] });
          druidConcentration(live(actor(initial).state))!.boardLink = 0;
        }
        yield [manual ? "legacy" : "cast", initial];
        return;
      }
      const stand = actor(table), state = stand.state;
      const effects = table.state.effects!;
      const application = effects.applications[0];
      const member = table.state.entityStates[0];
      if (hide ? !state.shape : pool(table).spent < 3) yield ["recast", cast(table, step + 1)];
      if (effects.manualConcentration.includes(0)) {
        yield ["remove", effect(table, { type: "endConcentration", instanceId: 0 })];
      } else if (application) {
        yield ["remove", effect(table, { type: "remove", applicationId: application.id, revision: application.revision })];
      } else {
        yield ["link", effect(table, { type: "apply", source: 0, targets: [{ instanceId: 0 }],
          preset: { name: "Concentration", concentration: true } })];
      }
      const amount = step % 2 ? 4 : 24;
      const hit = damage(0, amount);
      const checks = effectReplay(effects, afterDamage(effects, 0, amount, false));
      yield ["hit", checks ? board(table, hit, { type: "effectChange", values: { ...checks, kind: "hit" } }) : board(table, hit)];
      const prompt = effects.pending[0];
      if (prompt) {
        for (const outcome of ["success", "failure"] as const) {
          const result = resolveSaves(effects, [{ pendingId: prompt.id, revision: prompt.revision, outcome }])!;
          const delta = effectReplay(effects, result.state, undefined, result.results)!;
          yield [`prompt ${outcome}`, board(table, { type: "effectChange", values: { ...delta, kind: "resolution", results: result.results } })];
        }
      }
      const updated = live(state);
      if (maintainDruidConcentration(updated)) {
        yield ["answer save", sheet(table, { ...stand, state: { ...state, shape: updated.shape, call: updated.call } })];
        if (state.shape) {
          const leave = recordMove(table, [{ type: "setTempHp", values: { targetId: 0, tempHp: 0 } }]);
          leave.row.druid = [{ ...owner, use: "druid", before: state, after: {}, pools: [] }];
          yield ["fail save", sheet(leave.table, { ...stand, state: {} })];
        }
      }
      if (state.call) {
        const call = { ...state.call, hp: state.call.hp === 12 ? 18 : 12 };
        yield ["edit HP", sheet(table, { ...stand, state: { ...state, call } })];
        // A failed private save and an HP correction to zero end the summon identically.
        const ended = endDruidConcentration({ ...initialPcPlayState(), druid: live(state) }).druid!;
        yield ["end call", sheet(table, { ...stand, state: { call: ended.call, clocks: ended.clocks } })];
      }
      const adjust = (tempHp: number) => board(table, { type: "setTempHp", values: { targetId: 0, tempHp, correction: true } });
      if (member.tempHp) yield ["zero", adjust(0)];
      if (!hide || state.shape) yield ["correct", adjust(member.tempHp === 13 ? 17 : 13)];
      if (turns) yield ["tick", board(table, { type: "nextTurn", values: {} })];
    },
    apply(current, plan) {
      const stand = actor(current);
      const next = sheet(current, { ...stand, state: plan.druids.get(pc) ?? stand.state }, plan.pools.get(pc)?.get(poolId));
      const costs = plan.targets.flatMap(row => row.druid?.flatMap(change => change.pools) ?? []);
      const paid = plan.preview.kept?.some(row => row.entityId === pc && row.poolId === poolId);
      const expected = !costs.length || paid ? pool(current)
        : plan.preview.kind === "redo" ? costs.at(-1)!.after : costs[0].before;
      assert.deepEqual(pool(next), expected, "wrong pool count or stamp");
      if (paid && stand.state.call) {
        assert.equal(actor(next).state.call?.at, stand.state.call.at, "kept slot lost its active summon");
        assert.equal(actor(next).state.call?.hp, stand.state.call.hp, "lost private summon HP");
      }
      return next;
    },
    pairedWithSkip(key, skips, rewind, singles) {
      if (!skips.has(hide ? "100/druid/shape" : "100/druid/call")) return false;
      if (hide && key === "100/pool/hide") return true;
      // Rewind may abandon the whole tentative restoration of B because
      // the earlier A cannot return. Nothing belonging to B can exist alone.
      if (!skips.has("100/druid/concentration") || druidConcentration(live(actor(rewind).state))) return false;
      const { shape, call } = actor(singles).state;
      const at = shape?.guardianAt ?? call?.at;
      return !!at && ["clock", "link", "checks"].some(field => key === `100/druid/${field}/${kind}/${at}`);
    },
    detachedOnRedo(key, intermediate, actual, expected) {
      // Redoing the effect before the casting can leave the two unlinked.
      // The effect must still exist and the same casting must return.
      const target = actor(expected).state;
      const at = target.shape?.guardianAt ?? target.call?.at;
      const link = druidConcentration(live(target))?.boardLink;
      return key === `100/druid/link/${kind}/${at}` && link !== undefined &&
        concentrationId(intermediate.state.effects, 0) === link && !druidConcentration(live(actor(intermediate).state)) &&
        druidConcentration(live(actor(actual).state))?.boardLink === undefined;
    },
    boardAfterSkips(original, skips, targets) {
      const source = original.state;
      if (!skips.size) return source;
      const held = druidConcentration(live(actor(original).state));
      const lostBeast = hide && skips.has("100/druid/shape") && skips.has("100/pool/hide") && !!held;
      const changes = targets.flatMap(row => row.druid ?? []);
      const last = changes.at(-1)?.after;
      const casting = last && druidConcentration(live(last));
      const id = last?.shape?.guardianAt ?? last?.call?.at;
      const link = concentrationId(source.effects, 0);
      // A private dismissal cannot erase an independent board effect.
      // Only a casting bought in this group can lose its effect with it.
      const started = id !== undefined && changes.some(({ before, after }) =>
        (after.shape?.guardianAt ?? after.call?.at) === id && (before.shape?.guardianAt ?? before.call?.at) !== id);
      const lostLink = started && link !== undefined && casting?.boardLink === link && skips.has(`100/druid/link/${kind}/${id}`);
      if (!lostBeast && !lostLink) return source;
      const expected = structuredClone(source);
      if (lostBeast) expected.entityStates[0].tempHp = 0;
      if (lostLink) {
        const effects = expected.effects!;
        endConcentration(effects, 0);
        prune(effects, source.effects!);
        projectBoard(expected, effects);
      }
      return expected;
    },
    fields(table) {
      const { state } = actor(table);
      const held = druidConcentration(live(state));
      const at = state.shape?.guardianAt ?? state.call?.at;
      const id = `${kind}/${at}`;
      return {
        [`100/pool/${poolId}`]: pool(table),
        [hide ? "100/druid/shape" : "100/druid/call"]: held && { ...held, boardLink: undefined, concentrationSaves: undefined },
        [`100/druid/link/${id}`]: held?.boardLink,
        [`100/druid/checks/${id}`]: held?.concentrationSaves,
        [`100/druid/clock/${id}`]: state.clocks,
      };
    },
    check(table) {
      const { state, guardianAt } = actor(table);
      const held = druidConcentration(live(state));
      const effects = table.state.effects!;
      for (const { id } of effects.applications) {
        const applied = table.history.some(row => row.isEffective && row.changes.some(change => change.scope === "effects"
          && !change.before.applications.some(app => app.id === id) && change.after.applications.some(app => app.id === id)));
        assert(applied, "effect returned while its application was undone");
      }
      for (const pending of effects.pending) {
        assert.equal(concentrationId(effects, pending.instanceId), pending.applicationId, "orphaned concentration prompt");
      }
      assert(!(state.shape && state.call), "two bodies");
      assert.equal(state.clocks?.length ?? 0, held ? 1 : 0, "unowned or missing clock");
      if (hide) assert.equal(!!table.state.entityStates[0].tempHp, !!held, "orphaned Polymorph balance");
      if (!held) return;
      assert.equal(state.clocks![0].effect, kind);
      assert(pool(table).spent > 0, "a casting without a payment");
      // Stored Hide snapshots are replaced on a recast. A restored summon
      // can predate a later paid summon that the player dismissed privately.
      if (hide) assert.equal(pool(table).at, guardianAt! * 2, "another casting's payment");
      else assert(pool(table).at! >= state.call!.at! * 2, "a slot older than the summon");
      if (held.boardLink !== undefined) assert.equal(held.boardLink, concentrationId(table.state.effects, 0), "missing adopted effect");
      if (state.shape) {
        assert.equal(state.shape.guardianAt, guardianAt, "wrong stored Beast");
        assert(state.shape.guardianTemp, "lost grant ownership");
      }
    },
  };
}
