import type { GlobalEvent, GlobalHandlerMap } from "../types.js";
import type { DnD5eEncounterState } from "../../encounter.js";
import { restoreCombat } from "../../combat/restore.js";
import type { DnD5eEntityState } from "../../entity.js";
import { openingSlots } from "../../initiative.js";
import { replayRosterChange, rosterState } from "../../combat/rosterReplay.js";
import { normalizeTurns, openTurns, replayTurn } from "../../combat/turnSlots.js";
import { changeSchedule, planReminders, recordDue, resetSchedule, scheduleOf } from "../../combat/encounterSchedule.js";
import { mergeSettings } from "../../../settings.js";

export const makeEntityStateful = (templateId: number, instanceId: number, hp: number, displayName?: string, hidden = false): DnD5eEntityState => ({
    templateId,
    inGrave: false,
    hidden,
    instanceId, 
    displayName,
    maxHp: hp,
    currentHp: hp,
    tempHp: 0,
    initiative: 0,
    isConcentrating: false,
    deathSaveSuccesses: 0,
    deathSaveFailures: 0,
    lastStart: 0,
    conditions: [],
});

/** The PCs that can take a starting HP choice, once each: the copy Start would claim, if it opens
 * in the fight on the party's side. Leaves out companions, reserves, graves and later copies. */
export function openingPartyPcs<T extends Pick<DnD5eEntityState, "instanceId" | "templateId" | "inReserve" | "inGrave" | "affiliation">>(
  members: readonly T[], isPc: (templateId: number) => boolean,
): T[] {
  const first = new Map<number, T>();
  for (const member of members) {
    const { templateId, instanceId, inReserve } = member;
    if (inReserve || !isPc(templateId)) continue;
    const earlier = first.get(templateId);
    if (!earlier || instanceId < earlier.instanceId) first.set(templateId, member);
  }
  return [...first.values()].filter(member => !member.inGrave && member.affiliation === "party");
}

/** Clients can supply a plain snapshot when the destination is an Immer draft. */
export function applyCombatRestore(
  state: DnD5eEncounterState, event: Extract<GlobalEvent, { type: "restoreCombat" }>, snapshot = state,
) {
  const restored = restoreCombat(snapshot, event.values);
  if (!restored) throw new Error("Combat state changed. Refresh the encounter and try again.");
  if (!("secondaryPcIds" in restored)) delete state.secondaryPcIds;
  Object.assign(state, restored);
}

export const globalHandler = {
    restoreCombat: applyCombatRestore,
    addEntity(state, event) {
      const { templateId, name, hp, currentHp, hidden } = event.values;
      const member = makeEntityStateful(templateId, state.nextInstanceId, hp, undefined, hidden);
      if (currentHp !== undefined) member.currentHp = Math.min(Math.max(0, currentHp), hp);
      // The legacy event contains no party information.
      replayRosterChange(state, { type: "add", member, name, partyMember: false });
    },

    markSecondaryPc(state, event) {
      (state.secondaryPcIds ??= []).push(event.values.templateId);
    },

    removeEntity(state, event) {
      const { instanceId, name } = event.values;
      replayRosterChange(state, { type: "remove", instanceId });
      if (name !== undefined) state.formerNames = { ...state.formerNames, [instanceId]: name };
    },

    /** Setup to running: round 1 begins with whoever is first in initiative. */
    startCombat(state, event) {
      if (state.phase !== "setup") return;
      const board = rosterState(state);
      Object.assign(state, openTurns({
        ...board, phase: "running", currentRound: 1,
        roster: event.values.blanksLast ? { ...board.roster, blanksLast: true } : board.roster,
        turnGeneration: board.turnGeneration + 1,
      }, openingSlots(board, event.values.blanksLast)));
    },

    endCombat(state, event) {
      if (state.phase !== "running") return;
      state.phase = "ended";
      const { identities } = event.values;
      if (identities) state.finalIdentities = identities;
      else delete state.finalIdentities;
    },

    advanceTurn() {
      throw new Error("Turn requests must be resolved by the server");
    },

    nextTurn(state) {
      if (state.phase !== "running") return;
      const next = replayTurn(rosterState(state));
      if (next) Object.assign(state, next.state);
      else state.currentTurn = 0;
    },

    schedule(state, event) {
      const next = changeSchedule(state, event.values);
      if ("refusal" in next) throw new Error("The schedule changed. Refresh the encounter and try again.");
      state.schedule = next;
    },

    privateWork(state) {
      const schedule = scheduleOf(state);
      state.schedule = { ...schedule, edits: schedule.edits + 1 };
    },

    remindersPlanned(state, event) {
      state.schedule = planReminders(scheduleOf(state), event.values.plans);
    },

    remindersDue(state, event) {
      state.schedule = recordDue(scheduleOf(state), event.values);
    },

    resetEncounter(state) {
      const board = rosterState(state);
      const groups = board.roster.groups.map(group => ({ ...group, initiative: 0, initiativeEntered: false }));
      const extraTurns = board.roster.extraTurns?.map(({ instanceId }) =>
        ({ instanceId, initiative: 0, initiativeEntered: false }));
      const entityStates = board.entityStates.map(entity => {
        const reset = {
          ...entity,
          inGrave: false,
          initiative: 0,
          initiativeEntered: false,
          currentHp: entity.maxHp,
          tempHp: 0,
          deathSaveSuccesses: 0,
          deathSaveFailures: 0,
          lastStart: 0,
          isConcentrating: false,
          conditions: [],
        };
        delete reset.burial;
        delete reset.stable;
        delete reset.pcCarryRevision;
        delete reset.hpTypedOver;
        delete reset.exhaustion;
        delete reset.typedAc;
        return reset;
      });
      Object.assign(state, normalizeTurns({
        ...board, phase: "setup", currentRound: 0, currentTurn: 0, initiativeOrder: [],
        roster: { ...board.roster, blanksLast: undefined, groups, ...(extraTurns && { extraTurns }) }, entityStates,
      }));
      delete state.secondaryPcIds;
      delete state.finalIdentities;
      delete state.spends;
      if (state.schedule) state.schedule = resetSchedule(state.schedule);
    },
    updateEncounterSettings(state, event) {
      state.settings = mergeSettings(state.settings, event.values.patch);
    },
} as GlobalHandlerMap
