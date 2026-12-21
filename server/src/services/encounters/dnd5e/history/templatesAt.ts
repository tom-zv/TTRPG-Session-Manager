import type { CombatEventRecord } from "shared/DTO/combatStats.js";
import type { CreditBoard } from "shared/domain/encounters/dnd5e/combat/credit.js";
import { creditOf } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { ActionRecord, ActionTemplate } from "./actionRecord.js";

type Role = ActionTemplate["role"];

/** Values by template. Records that disagree settle nothing. */
class Evidence<T> {
  private readonly values = new Map<number, Set<T>>();
  add(id: number | null, value: T | null) {
    if (id !== null && value !== null) this.values.set(id, (this.values.get(id) ?? new Set()).add(value));
  }
  agreed(id: number): T | undefined {
    const values = this.values.get(id);
    return values?.size === 1 ? [...values][0] : undefined;
  }
}

/**
 * The name and role each template had at an event. An action with combat events records them for the whole
 * board. For an older one, only that action's participants and the event itself can tell. Other actions
 * cannot, since the template may have been edited in between, so a role neither recorded is null. Today's
 * name remains as the last label.
 * `action` is the one that recorded the event. `current` holds the templates that still exist, and no other
 * can be credited.
 */
export function templatesAt(event: CombatEventRecord, board: CreditBoard | undefined, action: ActionRecord | undefined,
  current: ReadonlyMap<number, { name: string }>) {
  const exact = new Map(action?.templates?.map(template => [template.id, template]));
  const roles = new Evidence<Role>();
  const names = new Evidence<string>();
  const unnamed = new Set(board?.members.filter(row => row.displayName === undefined).map(row => row.instanceId));

  for (const { templateId, role, instanceId, publicName } of action?.participants ?? []) {
    roles.add(templateId, role);
    // Without a name of its own, a combatant went by its template's. No role means there was no template.
    if (role && unnamed.has(instanceId)) names.add(templateId, publicName);
  }
  // A correction's credit is not evidence. The one first recorded is.
  const credit = event.correctedFrom ?? creditOf(event);
  roles.add(event.targetEntityId, event.targetRole);
  roles.add(credit.entityId, credit.role);
  if (event.actor) roles.add(event.actor.entityId, event.actor.role);

  return new Map([...current].map(([id, { name }]) => [id, exact.get(id) ?? {
    name: names.agreed(id) ?? name, role: roles.agreed(id) ?? null,
  }]));
}
