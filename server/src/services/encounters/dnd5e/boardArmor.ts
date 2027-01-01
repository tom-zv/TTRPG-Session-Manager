import type { SqlExecutor } from "src/db.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { armorChangesNow, type BoardArmorChange } from "shared/domain/encounters/dnd5e/combat/armorNow.js";
import type { EffectApplication } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { effectNameFor, effectsForPlayer, hasUnknownSource, withoutCreature, type NamedCombatant } from "shared/domain/encounters/dnd5e/view.js";

const NAMELESS = "Something";

/** What the board changes about a combatant's Armor Class, with the names that `viewer` may read. */
export async function readBoardArmor(
  db: SqlExecutor, board: Pick<DnD5eEncounterState, "entityStates" | "effects">, viewer: { isGm: boolean; userId?: number },
): Promise<(instanceId: number) => BoardArmorChange[]> {
  if (viewer.isGm) return instanceId => armorChangesNow(board.effects, instanceId);
  const applications = (board.effects?.applications ?? []).filter(app => app.recipients.some(({ instanceId }) => armorChangesNow({ applications: [app] }, instanceId).length));
  const sources = new Set(applications.flatMap(({ source, formerSources = [] }) => [source, ...formerSources]));
  const members = board.entityStates.filter(({ instanceId }) => sources.has(instanceId));
  const names = new Map((await getCombatProfiles([...new Set(members.map(({ templateId }) => templateId))], db)).map(({ id, name }) => [id, name]));
  const combatants = new Map<number, NamedCombatant>(members.map(member => [member.instanceId, { ...member, name: names.get(member.templateId) ?? "" }]));
  const combatantOf = (instanceId: number) => combatants.get(instanceId);
  const nameOf = (app: EffectApplication) => {
    const reader = { isGm: false, userId: viewer.userId }, name = effectNameFor(reader, app, combatantOf);
    // The name of a spell is everybody's.
    if (app.preset?.kind === "spell" || !hasUnknownSource(reader, app, combatantOf)) return name;
    return withoutCreature(name, [...combatants.values()].map(row => row.name)) === name ? name : NAMELESS;
  };
  if (!applications.length) return () => [];
  // The conditions as a player reads them. `nameOf` still needs the stored name.
  const read = effectsForPlayer({ ...board.effects!, applications }, combatantOf, instanceId => combatantOf(instanceId)?.name).applications
    .map((app, index) => ({ ...app, snapshot: { ...app.snapshot, name: applications[index].snapshot.name } }));
  return instanceId => armorChangesNow({ applications: read }, instanceId, nameOf);
}
