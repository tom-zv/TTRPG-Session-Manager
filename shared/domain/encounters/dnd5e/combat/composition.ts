import type { CompositionDefinition, CompositionGroup, CompositionMember, CompositionReminder, StartingEffect } from "shared/DTO/encounterLibrary.js";
import { scheduleOf } from "./encounterSchedule.js";
import type { RosterState } from "./rosterTypes.js";

/** What refers to members by their local keys. */
export type CompositionParts = Pick<CompositionDefinition, "members" | "groups" | "effects" | "reminders">;

/** Something that names a member who is left out. `leaving` and `staying` are the keys it names. */
export type Omission = { id: string; leaving: string[]; staying: string[] } & (
  | { kind: "turn"; group: CompositionGroup }
  | { kind: "effect"; effect: StartingEffect; sourceLeft: boolean }
  | { kind: "reminder"; reminder: CompositionReminder }
);

/** A shared turn goes on under this roller, or everyone who stays gets a turn. An effect or reminder stays
 * for those who stay, or goes too. A reminder is kept without a link once nobody of it stays. */
export type OmissionAnswer = { rollerKey: string } | "apart" | "keep" | "drop";
export type OmissionAnswers = Readonly<Record<string, OmissionAnswer | undefined>>;

/** Everything that leaving these members out touches, for saving a roster and for editing an entry. */
export function omissionsOf({ members, groups = [], effects = [], reminders = [] }: CompositionParts, leftOut: ReadonlySet<string>): Omission[] {
  const stays = new Set(members.flatMap(({ key }) => leftOut.has(key) ? [] : [key]));
  const split = (keys: string[]) => ({ leaving: keys.filter(key => !stays.has(key)), staying: keys.filter(key => stays.has(key)) });
  const omissions: Omission[] = [
    ...groups.map(group => {
      const keys = members.flatMap(member => member.groupKey === group.key ? [member.key] : []);
      // The roller may be in the Grave, which is never saved.
      return { id: "turn:" + group.key, kind: "turn" as const, group, ...split([...new Set([...keys, group.rollerKey])]) };
    }).filter(({ staying }) => staying.length),
    ...effects.map((effect, index) => {
      const source = typeof effect.source === "object" ? effect.source.key : undefined;
      const { leaving, staying } = split(effect.targets.map(target => target.key));
      const sourceLeft = source !== undefined && !stays.has(source);
      return { id: "effect:" + index, kind: "effect" as const, effect, sourceLeft, staying,
        leaving: sourceLeft && !leaving.includes(source) ? [source, ...leaving] : leaving };
    }),
    ...reminders.map((reminder, index) => ({ id: "reminder:" + index, kind: "reminder" as const, reminder, ...split(reminder.link ?? []) })),
  ];
  return omissions.filter(({ leaving }) => leaving.length);
}

function fits(omission: Omission, answer: OmissionAnswer | undefined) {
  if (answer === undefined) return false;
  if (omission.kind === "turn") return answer === "apart" || (typeof answer === "object" && omission.staying.includes(answer.rollerKey));
  return answer === "drop" || (answer === "keep" && (omission.kind === "reminder" || omission.staying.length > 0));
}

/** The rest without these members. Null while something that names them has no answer. */
export function leaveOut(parts: CompositionParts, leftOut: ReadonlySet<string>, answers: OmissionAnswers): CompositionParts | null {
  const omissions = omissionsOf(parts, leftOut);
  if (!omissions.every(omission => fits(omission, answers[omission.id]))) return null;
  const touched = new Map(omissions.map(omission => [omission.id, omission]));
  const groups: CompositionGroup[] = [];
  const apart = new Map<string, CompositionGroup>();
  for (const group of parts.groups ?? []) {
    const answer = answers["turn:" + group.key];
    if (!parts.members.some(member => member.groupKey === group.key && !leftOut.has(member.key))) continue;
    if (!touched.has("turn:" + group.key)) groups.push(group);
    else if (typeof answer === "object") groups.push({ ...group, rollerKey: answer.rollerKey });
    else apart.set(group.key, group);
  }
  const members = parts.members.filter(({ key }) => !leftOut.has(key)).map(member => {
    const group = member.groupKey === undefined ? undefined : apart.get(member.groupKey);
    if (!group) return member;
    const { groupKey, ...own } = member;
    void groupKey;
    return { ...own, ...(member.role !== "pc" && group.initiative !== undefined && { initiative: group.initiative }) };
  });
  const effects = parts.effects?.flatMap((effect, index): StartingEffect[] => {
    const omission = touched.get("effect:" + index);
    if (omission?.kind !== "effect") return [effect];
    return answers[omission.id] === "drop" ? [] : [{ ...effect, source: omission.sourceLeft ? "manual" : effect.source,
      targets: effect.targets.filter(target => omission.staying.includes(target.key)) }];
  });
  const reminders = parts.reminders?.flatMap((reminder, index): CompositionReminder[] => {
    if (!touched.has("reminder:" + index)) return [reminder];
    const { link = [], ...plan } = reminder;
    const staying = link.filter(key => !leftOut.has(key) && parts.members.some(member => member.key === key));
    return answers["reminder:" + index] === "drop" ? [] : [staying.length ? { ...plan, link: staying } : plan];
  });
  return { members, groups, ...(effects && { effects }), ...(reminders?.length && { reminders }) };
}

export interface RosterSelection {
  /** Who is saved, by local key and in this order. */
  keys: ReadonlyMap<number, string>;
  includeInitiative?: boolean;
  includeReminders?: boolean;
}

/** Everyone who can be saved from this board, whether chosen or not, with what only the board knows. A template
 * that is gone answers undefined. */
export function rosterParts(board: RosterState, templateOf: (templateId: number) => Pick<CompositionMember, "templateName" | "role"> | undefined,
  { keys, includeInitiative, includeReminders }: RosterSelection): { parts: CompositionParts; leftOut: Set<string> } {
  const keyOf = (instanceId: number) => keys.get(instanceId) ?? "out:" + instanceId;
  // The table enters the total of every turn with a player character, whoever else is in it. So one that anyone
  // belongs to who is, or may be, a player character is saved blank, also when they stay behind or lie in the Grave.
  const roles = new Map(board.entityStates.map(member => [member.instanceId, templateOf(member.templateId)?.role]));
  const mayHavePlayer = (ids: readonly number[]) => ids.some(id => (roles.get(id) ?? "pc") === "pc");
  const available = new Map(board.entityStates.flatMap(member => member.inGrave ? [] : [[member.instanceId, member] as const]));
  const groups: CompositionGroup[] = [];
  const members: CompositionMember[] = [];
  const leftOut = new Set<string>();
  const seen = new Set<number>();
  for (const instanceId of [...keys.keys(), ...available.keys()]) {
    if (seen.has(instanceId)) continue;
    const group = board.roster.groups.find(entry => entry.memberIds.includes(instanceId));
    const groupKey = group && "g" + group.id;
    if (group && groupKey) groups.push({ key: groupKey, name: group.name, rollerKey: keyOf(group.rollerId),
      initiative: includeInitiative && group.initiativeEntered && !mayHavePlayer(group.memberIds) ? group.initiative : undefined });
    for (const id of group?.memberIds ?? [instanceId]) {
      seen.add(id);
      const member = available.get(id);
      if (!member) continue;
      if (!keys.has(id)) leftOut.add(keyOf(id));
      const { templateId, displayName, displayNameSource, publicIdentity, hidden, inReserve, affiliation, privateLabel } = member;
      const { templateName, role } = templateOf(templateId) ?? { templateName: "Unavailable", role: "creature" as const };
      const isPc = role === "pc";
      // A number without provenance may be the GM's or the app's. It is never saved, as it would tell of hidden
      // siblings: the copy stays disguised and is numbered again on its next roster.
      const legacyNumber = displayNameSource === undefined && displayName === `${templateName} ${member.copyNumber}`;
      const publicName = legacyNumber || displayNameSource === "automatic" ? undefined : displayName;
      const disguised = !isPc && !publicName && (legacyNumber || !!publicIdentity);
      const extra = board.roster.extraTurns?.find(turn => turn.instanceId === id);
      members.push({ key: keyOf(id), templateId, templateName, role, groupKey, hidden, inReserve, affiliation,
        privateLabel, displayName: publicName,
        // A copy starts disguised in its next fight, so a reveal in this one stays behind.
        icon: !isPc && (publicName || disguised) ? publicIdentity?.icon : undefined,
        disguised: disguised || undefined,
        initiative: !group && !isPc && includeInitiative && member.initiativeEntered ? member.initiative : undefined,
        extraTurn: extra && (!isPc && includeInitiative && extra.initiativeEntered ? { initiative: extra.initiative } : {}) });
    }
  }
  const reminders = includeReminders ? scheduleOf(board).reminders.map(({ id: _id, revision: _revision, link, ...plan }) =>
    ({ ...plan, ...(link && { link: link.memberIds.map(keyOf) }) })) : [];
  return { parts: { members, groups, ...(reminders.length && { reminders }) }, leftOut };
}

/**
 * What became of an addition that got no answer, on a board read since. Instance IDs are never used twice,
 * so only those that are new since it was sent can be its members. Null means nobody can tell.
 */
export function additionArrived(members: readonly Pick<CompositionMember, "templateId">[], before: ReadonlySet<number>,
  now: readonly { instanceId: number; templateId: number }[]): boolean | null {
  const templates = now.flatMap(({ instanceId, templateId }) => before.has(instanceId) ? [] : [templateId]);
  if (!templates.length) return false;
  const sorted = (ids: number[]) => ids.sort((a, b) => a - b).join();
  return sorted(templates) === sorted(members.map(({ templateId }) => templateId)) || null;
}
