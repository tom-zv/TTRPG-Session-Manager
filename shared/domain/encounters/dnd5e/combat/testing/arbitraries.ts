// Test support only: no production file imports this.
import { flipSpend, TURN_KINDS } from "../turnSpends.js";
import fc from "fast-check";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EntityControllers } from "shared/domain/encounters/coreEntity.js";
import { fullHpNow } from "../hitPointsNow.js";
import { rosterState } from "../rosterReplay.js";
import { firstOpenRound, forecastReminders, lastRoundOf, scheduleClock, scheduleOf } from "../encounterSchedule.js";
import { pendingForTurn } from "../triggers.js";
import { currentSlot, turnToken } from "../turnSlots.js";

/** One abstract move at the table. It holds picks, not IDs, so shrinking stays meaningful
 * and the same step means something on whatever board the earlier steps left behind. */
export const STEP_KINDS = [
  "damage", "heal", "setTempHp", "setCurrentHp", "bury", "unbury", "hide", "initiative",
  "applyEffect", "applyEffect", "applyEffect", "removeEffect", "endConcentration", "endConcentration", "resolveSave", "resolveSave",
  "group", "join", "split", "park", "deploy", "editName", "addCreature", "removeCreature",
  "nextTurn", "nextTurn",
  // Played by the harness, which needs the history of the run: corrections, and linked sequences that reach a
  // queued save, a buried timed source and a turn that asked for damage, which a random walk almost never meets.
  "undo", "redo", "rewind", "saveMacro", "sourceMacro", "linkedHit", "noDamage",
] as const;
/** Not in the walk above, only in a property that asks for them: `reminder` writes, edits and stops one, `reaction` marks one used. */
export type StepKind = (typeof STEP_KINDS)[number] | "reminder" | "reaction";

export interface Step {
  kind: StepKind;
  pick: number;
  pick2: number;
  amount: number;
  flag: boolean;
  variant: number;
}

export const stepOf = (kinds: readonly StepKind[]): fc.Arbitrary<Step> => fc.record({
  kind: fc.constantFrom(...kinds),
  pick: fc.nat(40),
  pick2: fc.nat(40),
  amount: fc.integer({ min: 0, max: 18 }),
  flag: fc.boolean(),
  variant: fc.nat(5),
});

export const stepArbitrary = stepOf(STEP_KINDS);

export const stepsArbitrary = (maxLength = 14) => fc.array(stepArbitrary, { minLength: 1, maxLength });

export interface ResolvedStep {
  events: DnD5eEncounterEvent[];
  /** Effect requests that name an existing record must be sent at the current board version. */
  baseVersion?: number;
  /** Per-member controller facts, for an advanceTurn request. */
  needsTurn?: boolean;
}

const pick = <T>(rows: readonly T[], n: number): T | undefined => rows.length ? rows[n % rows.length] : undefined;

/** Hand-written presets covering clocks, repeat saves, concentration, a source-bound end and damage that falls due. */
export const PRESETS: EffectPreset[] = [
  { name: "Marker", damageTiming: { anchor: "target", boundary: "start" } },
  { name: "Bless", concentration: true, duration: { kind: "rounds", count: 3, anchor: "source", boundary: "start" },
    changes: [{ kind: "add", to: "hpMax", amount: 5, current: true }] },
  { name: "Held", conditions: [{ name: "paralyzed" }], duration: { kind: "rounds", count: 5, anchor: "target", boundary: "end" },
    saves: [{ ability: "wis", dc: { kind: "fixed", value: 13 }, anchor: "target", boundary: "end",
      onSuccess: "endRecipient", onFailure: "continue" }] },
  { name: "Grappled", conditions: [{ name: "grappled" }], endsWhen: ["sourceDead"] },
  { name: "Dazed", damageTiming: { anchor: "source", boundary: "end" }, conditions: [{ name: "stunned" }], duration: { kind: "nextTurn", anchor: "source", boundary: "end" } },
  { name: "Spiked", concentration: true, conditions: [{ name: "restrained" }],
    saves: [{ ability: "str", dc: { kind: "fixed", value: 11 }, anchor: "target", boundary: "start",
      onSuccess: "endApplication", onFailure: "manual" }] },
];

/** Turn one step into a request for the board as it stands. Null means nothing sensible to ask. */
export function resolveStep(state: DnD5eEncounterState, step: Step, nextTemplateId: number): ResolvedStep | null | undefined {
  const members = state.entityStates;
  const inPlay = members.filter(member => !member.inGrave && !member.inReserve);
  const target = pick(inPlay.length ? inPlay : members, step.pick);
  const other = pick(inPlay, step.pick2);
  const effects = state.effects;
  const single = (event: DnD5eEncounterEvent): ResolvedStep => ({ events: [event] });
  const effect = (values: Extract<DnD5eEncounterEvent, { type: "effect" }>["values"]): ResolvedStep =>
    ({ events: [{ type: "effect", values }], baseVersion: state.version });
  switch (step.kind) {
    case "damage": case "heal":
      return target && single({ type: step.kind, values: { targetId: target.instanceId, amount: step.amount,
        ...(other && step.flag ? { source: { kind: "combatant" as const, instanceId: other.instanceId } } : {}) } });
    case "setTempHp":
      return target && single({ type: "setTempHp", values: { targetId: target.instanceId, tempHp: step.amount } });
    case "setCurrentHp":
      return target && single({ type: "setCurrentHp", values: { targetId: target.instanceId, hp: Math.min(step.amount, fullHpNow(target, effects)) } });
    case "bury": return target && single({ type: "moveToGrave", values: { targetId: target.instanceId } });
    case "unbury": {
      const dead = pick(members.filter(member => member.inGrave), step.pick);
      return dead && single({ type: "restoreFromGrave", values: { targetId: dead.instanceId, hp: Math.min(Math.max(1, step.amount), fullHpNow(dead, effects)) } });
    }
    case "reaction": {
      if (!target) return target;
      const kind = TURN_KINDS[step.variant % TURN_KINDS.length];
      return { events: [{ type: "setSpend", values: flipSpend(state, target, kind) }], baseVersion: state.version };
    }
    case "hide": return target && single({ type: "setHidden", values: { targetId: target.instanceId, hidden: step.flag } });
    case "initiative":
      return target && single({ type: "setInitiative", values: { targetId: target.instanceId, initiative: step.amount + (step.pick2 % 3) } });
    case "applyEffect": {
      const recipients = [...new Set([target, other].filter(Boolean).map(member => member!.instanceId))];
      const preset = PRESETS[step.variant % PRESETS.length];
      const source = step.pick2 % 7 === 0 ? "manual" : other?.instanceId ?? "manual";
      return recipients.length ? effect({
        type: "apply", source, targets: recipients.map(instanceId => ({ instanceId })), preset,
        ...(preset.concentration ? { concentration: step.flag ? "replace" as const : "without" as const } : {}),
      }) : null;
    }
    case "removeEffect": {
      const application = pick(effects?.applications ?? [], step.pick);
      return application && effect({ type: "remove", applicationId: application.id, revision: application.revision,
        ...(step.flag && application.recipients.length > 1
          ? { recipientId: application.recipients[step.pick2 % application.recipients.length].id } : {}) });
    }
    case "endConcentration": {
      const holder = pick(members.filter(member => member.isConcentrating), step.pick);
      return holder && effect({ type: "endConcentration", instanceId: holder.instanceId });
    }
    case "resolveSave": {
      const prompt = pick(effects?.pending ?? [], step.pick);
      return prompt && effect({ type: "resolve", pendingId: prompt.id, revision: prompt.revision,
        outcome: step.flag ? "success" : "failure" });
    }
    case "group": {
      const free = inPlay.filter(member => !(rosterState(state).entityStates.find(row => row.instanceId === member.instanceId)?.group));
      const chosen = [...new Set([pick(free, step.pick), pick(free, step.pick2)].filter(Boolean).map(member => member!.instanceId))];
      return chosen.length ? roster(state, { type: "group", name: `Pack ${step.variant}`, memberIds: chosen, rollerId: chosen[0] }) : null;
    }
    case "join": {
      const group = pick(state.roster?.groups ?? [], step.pick);
      const loose = target && !state.roster?.groups.some(g => g.memberIds.includes(target.instanceId)) ? target : undefined;
      return group && loose && roster(state, { type: "join", groupId: group.id, memberIds: [loose.instanceId] });
    }
    case "split": return target && roster(state, { type: "split", memberIds: [target.instanceId] });
    case "park": return target && roster(state, { type: "park", memberIds: [target.instanceId] });
    case "deploy": {
      const parked = pick(members.filter(member => rosterState(state).entityStates
        .find(row => row.instanceId === member.instanceId)?.inReserve), step.pick);
      return parked && roster(state, { type: "deploy", memberIds: [parked.instanceId], hidden: step.flag,
        timing: step.pick2 % 2 ? "actNext" : "normal" });
    }
    case "editName":
      if (target && step.variant > 1) {
        // Prefer someone already named, so reveals, icons and returns to automatic meet a saved choice.
        const named = pick(inPlay.filter(member => member.displayNameSource === "explicit"), step.pick) ?? target;
        const { instanceId } = step.variant === 2 ? target : named;
        const edit = step.variant === 2 ? { name: `Public ${step.amount}`, ...(step.flag && { icon: "chest" }) }
          : step.variant === 3 ? { name: null }
          : step.variant === 4 ? { disguised: step.flag }
          : { disguised: !step.flag, icon: step.flag ? "banner" : null };
        return roster(state, { type: "identity", instanceId, ...edit });
      }
      return target && roster(state, { type: "edit", instanceId: target.instanceId, displayName: `Renamed ${step.amount}`, hidden: step.flag });
    case "addCreature": return roster(state, { type: "add", templateId: nextTemplateId, hidden: step.flag, inReserve: step.pick2 % 4 === 0 });
    case "reminder": {
      const schedule = scheduleOf(state);
      const current = step.variant > 1 ? pick(schedule.reminders, step.pick) : undefined;
      if (current && step.variant === 5) return single({ type: "schedule", values: { type: "stop", id: current.id, revision: current.revision } });
      const place = { count: step.pick2 % 9 === 0 ? null : step.amount + 3, side: step.flag ? "start" as const : "end" as const };
      const round = firstOpenRound(place, scheduleClock(state), current && lastRoundOf(schedule, current.id));
      if (round === null) return null;
      const plan = { ...place, round, repeat: step.pick % 2 === 0, text: `Reminder ${step.pick}` };
      return single({ type: "schedule", values: current
        ? { type: "edit", id: current.id, revision: current.revision, plan } : { type: "create", id: schedule.nextId, plan } });
    }
    case "removeCreature": return target && single({ type: "removeEntity", values: { instanceId: target.instanceId } });
    case "undo": case "redo": case "rewind": case "saveMacro": case "sourceMacro":
    case "linkedHit": case "noDamage": return null;
    case "nextTurn": {
      const board = rosterState(state);
      const slot = currentSlot(board);
      const token = turnToken(board, `legacy:${state.id}`);
      if (!slot || !token) return null;
      const controllers: EntityControllers[] = slot.memberIds.map(() => ({ controllerUserIds: [], controllerRevision: 0 }));
      // Saves that fall due as this turn ends are listed: deferred, or answered when the step says so.
      const due = pendingForTurn(board);
      const resolutions = step.pick2 % 2 === 0 && due.length
        ? due.map(({ id, revision }) => ({ pendingId: id, revision, outcome: step.flag ? "success" as const : "failure" as const }))
        : undefined;
      // The GM settles some of the reminders this turn passes and puts the others off.
      const reminders = forecastReminders(board).map(({ reminderId, round, revision }, index) =>
        ({ reminderId, round, revision, ...((step.pick + index) % 2 === 0 && { done: true as const }) }));
      return { needsTurn: true, baseVersion: state.version, events: [{ type: "advanceTurn",
        values: { ...(reminders.length && { reminders }), token, controllers, pendingIds: due.map(row => String(row.id)), defer: due.length > 0 && !resolutions,
          ...(resolutions ? { resolutions } : {}) } }] };
    }
  }
}

function roster(state: DnD5eEncounterState, command: Extract<DnD5eEncounterEvent, { type: "roster" }>["values"]["command"]): ResolvedStep {
  return { events: [{ type: "roster", values: { expectedVersion: state.version, command } }] };
}
