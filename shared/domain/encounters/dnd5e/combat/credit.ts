import type { CombatEventCredit, CombatEventGroup, CombatEventSource } from "shared/DTO/combatStats.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "../entity.js";
import type { Affiliation, RosterMember, TurnGroup } from "./rosterTypes.js";

type Role = DnD5eEntityDetails["role"];
/** A null role is one no record of the event can tell. */
type Profiles<R extends Role | null = Role | null> = ReadonlyMap<number, { name: string; role: R }>;

/** The members and groups at one moment of a fight. */
export interface CreditBoard {
  members: readonly RosterMember[];
  groups: readonly TurnGroup[];
}

/** A name the GM chose, as opposed to an automatic copy number. Legacy saves can only
 * identify an exact match to the current template. */
export function explicitName(member: DnD5eEntityState, templateName: string | undefined) {
  const { displayName, displayNameSource, copyNumber } = member;
  const automatic = displayNameSource === "automatic" ||
    (displayNameSource === undefined && displayName === `${templateName} ${copyNumber}`);
  return automatic ? undefined : displayName;
}

/** The side to record. A PC outside the party list starts out as `enemy`, which says nothing about who it
 * fights for, so that is left out unless the GM moved it there. */
function recordedSide({ affiliation, affiliationSource }: RosterMember, role: Role | null): Affiliation | null {
  const isDefault = affiliation === "enemy" && affiliationSource === undefined;
  return isDefault && (role === "pc" || role === null) ? null : affiliation;
}

const shared = <T>(values: readonly T[]) => values.length && values.every(value => value === values[0]) ? values[0] : null;

function readGroup({ members }: CreditBoard, group: TurnGroup, profiles: Profiles) {
  const all = members.filter(member => group.memberIds.includes(member.instanceId));
  // A PC never disappears into a group's figures, even beside a companion.
  const others = all.filter(member => profiles.get(member.templateId)?.role !== "pc");
  const alike = shared(all.map(member => member.templateId)) !== null;
  // Someone who may have been a PC cannot be counted in, nor left out.
  const known = all.every(member => profiles.get(member.templateId)?.role);
  const pooled = known && others.length > 0 && (group.credit ?? (alike ? "pooled" : "individual")) === "pooled";
  const counted = pooled ? others : all;
  const templateId = shared(counted.map(member => member.templateId));
  const template = templateId === null ? undefined : profiles.get(templateId);
  const fact: CombatEventGroup = {
    id: group.id, name: group.name, templateId, pooled, memberIds: counted.map(member => member.instanceId),
    publicName: template && counted.every(member => explicitName(member, template.name) === undefined) ? template.name : null,
  };
  return { fact, counted };
}

/** The member's group at this moment. Equal initiative or a shared name never makes one. */
export function groupAt(board: CreditBoard, instanceId: number, profiles: Profiles): CombatEventGroup | null {
  const group = board.groups.find(item => item.memberIds.includes(instanceId));
  return group ? readGroup(board, group, profiles).fact : null;
}

export function actorAt<R extends Role | null>(board: CreditBoard, instanceId: number, profiles: Profiles<R>) {
  const member = board.members.find(item => item.instanceId === instanceId);
  const profile = member && profiles.get(member.templateId);
  return member && profile ? {
    instanceId, entityId: member.templateId, name: member.displayName ?? profile.name, role: profile.role,
    side: recordedSide(member, profile.role),
  } : null;
}

export function uncredited(kind: "environment" | "unknown"): CombatEventCredit {
  return { kind, instanceId: null, entityId: null, name: null, role: null, side: null, group: null };
}

/** Whether a record's credit goes to a group. A PC keeps its own even inside a pooled one. */
export function isPooled(group: CombatEventGroup | null, role: CombatEventCredit["role"]): group is CombatEventGroup {
  return !!group?.pooled && role !== "pc";
}

/** Credit for a choice on this board, or null when it holds no such source. A group with individual
 * credit is not one, since that would leave the choice of member to a guess. */
export function creditAt(board: CreditBoard, source: CombatEventSource, profiles: Profiles): CombatEventCredit | null {
  if (source.kind === "environment" || source.kind === "unknown") return uncredited(source.kind);
  if (source.kind === "combatant") {
    const actor = actorAt(board, source.instanceId, profiles);
    if (!actor) return null;
    const group = groupAt(board, source.instanceId, profiles);
    return { ...actor, kind: isPooled(group, actor.role) ? "group" : "combatant", group };
  }
  const group = board.groups.find(item => item.id === source.groupId);
  if (!group) return null;
  const { fact, counted } = readGroup(board, group, profiles);
  if (!fact.pooled) return null;
  return {
    kind: "group", instanceId: null, entityId: fact.templateId, name: fact.name, group: fact,
    role: shared(counted.map(member => profiles.get(member.templateId)?.role ?? null)),
    side: shared(counted.map(member => recordedSide(member, profiles.get(member.templateId)?.role ?? null))),
  };
}
