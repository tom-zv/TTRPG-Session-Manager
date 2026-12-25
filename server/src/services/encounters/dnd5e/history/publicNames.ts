import { explicitName } from "shared/domain/encounters/dnd5e/combat/credit.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import {
  type IdentityProfile, legacyProfile, playerIdentities, type PublicIdentity, publicIdentityOf,
} from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { isVisibleTo } from "shared/domain/encounters/dnd5e/view.js";
import type { ActionParticipant, ActionRecord } from "./actionRecord.js";

type Profiles = ReadonlyMap<number, IdentityProfile>;

const PLAYER = { userId: undefined, isGm: false };

/** Who was out of the players' sight: hidden or waiting now, or when they last left. */
export function membersOutOfSight(state: DnD5eEncounterState, history: readonly ActionRecord[]): Set<number> {
  const outOfSight = new Set<number>();
  const present = new Set(state.entityStates.map(member => member.instanceId));
  for (const action of history) {
    for (const change of action.changes) {
      if (change.scope !== "entity" || change.after || present.has(change.instanceId)) continue;
      if (isVisibleTo(PLAYER, change.before)) outOfSight.delete(change.instanceId);
      else outOfSight.add(change.instanceId);
    }
  }
  for (const member of state.entityStates) if (!isVisibleTo(PLAYER, member)) outOfSight.add(member.instanceId);
  return outOfSight;
}

/**
 * Everyone the run knows, as they stand now or stood when they left, with the last identity players were
 * given for them. That is the board's own while the fight runs, and the one recorded by End afterwards, so
 * later template edits cannot change it. Someone who left keeps what their last action recorded. Records from
 * before identities were kept fall back to the saved name and stay disguised unless that name was automatic or
 * they were a PC: by their last action, else by `roleInEvents`, the role their combat events agree on.
 */
export function runMembers(state: DnD5eEncounterState, history: readonly ActionRecord[], profiles: Profiles,
  roleInEvents: (instanceId: number) => IdentityProfile["role"] | undefined) {
  const members = new Map<number, DnD5eEntityState>();
  const recorded = new Map<number, ActionParticipant>();
  for (const action of history) {
    // A reversal repeats the participants of its older targets.
    if (action.reversal) continue;
    for (const participant of action.participants) recorded.set(participant.instanceId, participant);
    for (const change of action.changes) {
      if (change.scope !== "entity") continue;
      if (!change.after) members.set(change.instanceId, change.before);
      else if (!change.before) members.set(change.instanceId, change.after);
    }
  }
  for (const member of state.entityStates) members.set(member.instanceId, member);
  const roleThen = (id: number) => recorded.get(id)?.role ?? roleInEvents(id);
  const board = playerIdentities(state, profiles, roleThen);
  return {
    members,
    /** The role on record in this fight, or undefined when nothing tells. */
    roleThen,
    /** Hidden or waiting now, or when they last left. Nothing about them reaches a player. */
    outOfSight: membersOutOfSight(state, history),
    /** Undefined when nothing left tells, as for someone who left before actions were kept. */
    identity(instanceId: number): PublicIdentity | undefined {
      const member = members.get(instanceId);
      const last = recorded.get(instanceId);
      const shown = board.get(instanceId);
      // A deleted template names nobody on the board any more, unless End recorded them.
      if (shown?.role) return shown;
      if (last?.identity) return last.identity;
      const profile = member && legacyProfile(member, profiles.get(member.templateId), roleThen(instanceId));
      const name = (member && explicitName(member, profile?.name)) ?? last?.publicName;
      if (name === undefined) return undefined;
      const disguised = roleThen(instanceId) !== "pc";
      if (member && disguised) return { ...publicIdentityOf(member, profile), name };
      return { name, disguised, art: { kind: disguised ? "token" : "template" } };
    },
  };
}
