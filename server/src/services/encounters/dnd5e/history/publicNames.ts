import { explicitName } from "shared/domain/encounters/dnd5e/combat/credit.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { ActionRecord } from "./actionRecord.js";

type Templates = ReadonlyMap<number, { name: string }>;

/** What the player board shows (useComposedDnD5eEncounter). Copies are numbered in instance
 * order among the visible ones, so a number never betrays a hidden or waiting copy. */
export function publicNames(members: readonly DnD5eEntityState[],
  profilesByTemplateId: Templates) {
  const names = new Map<number, string>();
  const copies = new Map<number, number[]>();
  for (const member of [...members].sort((a, b) => a.instanceId - b.instanceId)) {
    const { instanceId, templateId, displayName } = member;
    const name = profilesByTemplateId.get(templateId)?.name ?? "Unknown";
    const explicit = explicitName(member, name);
    names.set(instanceId, explicit ?? name);
    if (explicit !== undefined || displayName === undefined || member.hidden || member.inReserve) continue;
    copies.set(templateId, [...copies.get(templateId) ?? [], instanceId]);
  }
  for (const ids of copies.values()) {
    if (ids.length > 1) ids.forEach((id, index) => names.set(id, `${names.get(id)} ${index + 1}`));
  }
  return names;
}

/** Everyone the run knows, as they stand now or stood when they left, with the name players' boards show
 * for them. Older records hold the template name, so never trust a record over the board. */
export function runMembers(state: DnD5eEncounterState, history: readonly ActionRecord[], profilesByTemplateId: Templates) {
  const shown = publicNames(state.entityStates, profilesByTemplateId);
  const members = new Map<number, DnD5eEntityState>();
  const recorded = new Map<number, string>();
  for (const action of history) {
    // A reversal repeats the participants of its older targets.
    if (action.reversal) continue;
    for (const { instanceId, publicName } of action.participants) recorded.set(instanceId, publicName);
    for (const change of action.changes) {
      if (change.scope !== "entity") continue;
      if (!change.after) members.set(change.instanceId, change.before);
      else if (!change.before) members.set(change.instanceId, change.after);
    }
  }
  for (const member of state.entityStates) members.set(member.instanceId, member);
  return {
    members,
    /** Undefined when nothing left tells, as for someone who left before actions were kept. */
    publicName(instanceId: number): string | undefined {
      const member = members.get(instanceId);
      const template = member && profilesByTemplateId.get(member.templateId)?.name;
      const explicit = member && explicitName(member, template);
      // A deleted template names nobody on the board any more.
      return explicit ?? (template === undefined ? undefined : shown.get(instanceId)) ?? recorded.get(instanceId);
    },
  };
}
