import { PartialEntityHandlerMap } from "../types.js";
import { replayRosterChange, rosterState } from "../../combat/rosterReplay.js";
import { normalizeEffects, seedEffectCarry } from "../../combat/legacyConditions.js";
import { projectBoard } from "../../combat/applicationEvents.js";
import { inThisTurn, spend, unspend } from "../../combat/turnSpends.js";
import { effectClock } from "../../combat/timing.js";

export const statHandlers = {
  setSpend(state, entity, event): void {
    const { kind, used, on, thisTurn } = event.values, holder = thisTurn ? inThisTurn(rosterState(state), entity) : entity;
    state.spends = used ? spend(state, holder, kind, on, event.values.levelled ? inThisTurn(rosterState(state), entity).lastStart : undefined) : unspend(state, holder, kind);
  },
  namedReaction(state, entity, event): void {
    state.spends = spend(state, entity, "reaction", event.values.use?.name, event.values.levelled ? inThisTurn(rosterState(state), entity).lastStart : undefined);
  },
  /** Its counters are on the sheet, and its mark is a `setSpend` of its own. */
  sheetTrade(): void {},
  setConditions(state, entity, event): void {
    const board = rosterState(state);
    const effects = state.effects ?? normalizeEffects(board);
    const { instanceId } = entity;
    const previous = effects.legacy.filter(fact => fact.instanceId === instanceId);
    const legacy = effects.legacy.filter(fact => fact.instanceId !== instanceId);
    let nextId = effects.nextId;
    for (const { name, duration, carry } of event.values.conditions) {
      const index = previous.findIndex(({ condition }) => condition.name === name &&
        condition.duration === duration && condition.carry?.id === carry?.id);
      if (index >= 0) {
        legacy.push(...previous.splice(index, 1));
        continue;
      }
      const startedOnRound = duration === null ? null : Math.max(1, state.currentRound);
      const clock = duration === null ? null : effectClock(
        { kind: "rounds", count: duration, anchor: "target", boundary: "start" }, board, undefined, instanceId);
      legacy.push({ id: nextId++, instanceId, condition: { name, duration, startedOnRound, ...(carry && { carry }) }, clock });
    }
    // An old GM editor can omit sheet tags. Only a sheet seed replaces them.
    legacy.push(...previous.filter(fact => fact.condition.carry));
    projectBoard(state, { ...effects, nextId, legacy: legacy.sort((a, b) => a.id - b.id) });
    if (event.values.exhaustion !== undefined) entity.exhaustion = event.values.exhaustion;
  },
  seedPcVitals(state, entity, event): void {
    const { carryRevision, vitals, hpTypedOver } = event.values;
    entity.pcCarryRevision = carryRevision;
    if (hpTypedOver) entity.hpTypedOver = { ...hpTypedOver };
    else delete entity.hpTypedOver;
    delete entity.stable;
    entity.deathSaveSuccesses = 0;
    entity.deathSaveFailures = 0;
    if (vitals) {
      const effects = state.effects ?? normalizeEffects(rosterState(state));
      const seeded = seedEffectCarry(effects, entity.instanceId, (vitals.conditions ?? []).flatMap(c => c.carry ?? []));
      Object.assign(entity, vitals);
      seeded.legacy.sort((a, b) => a.id - b.id);
      projectBoard(state, seeded);
    }
  },
  setArmorClass(_state, entity, event): void {
    if (event.values.ac === null) delete entity.typedAc;
    else entity.typedAc = event.values.ac;
  },
  setHidden(state, entity, event): void {
    replayRosterChange(state, { type: "edit", instanceId: entity.instanceId, hidden: event.values.hidden });
  },
  setInitiative(state, entity, event): void {
    replayRosterChange(state, { type: "initiative", instanceId: entity.instanceId, initiative: event.values.initiative });
  },
} satisfies PartialEntityHandlerMap;
