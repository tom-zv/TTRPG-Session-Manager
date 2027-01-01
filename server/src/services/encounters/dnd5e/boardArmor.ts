import type { SqlExecutor } from "src/db.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { armorChangesNow, type BoardArmorChange } from "shared/domain/encounters/dnd5e/combat/armorNow.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { publicIdentityOf } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { reasonReader, type NamedCombatant } from "shared/domain/encounters/dnd5e/view.js";

/** What the board changes about a combatant's Armor Class, in the words that `viewer` may read. */
export async function readBoardArmor(
  db: SqlExecutor, board: Pick<DnD5eEncounterState, "entityStates" | "effects">, viewer: { isGm: boolean; userId?: number },
): Promise<(instanceId: number) => BoardArmorChange[]> {
  if (viewer.isGm) return instanceId => armorChangesNow(board.effects, instanceId);
  const applications = (board.effects?.applications ?? []).filter(app => app.recipients.some(({ instanceId }) => armorChangesNow({ applications: [app] }, instanceId).length));
  const sources = new Set(applications.flatMap(({ source, formerSources = [] }) => [source, ...formerSources]));
  const members = board.entityStates.filter(({ instanceId }) => sources.has(instanceId));
  const profiles = new Map((await getCombatProfiles([...new Set(members.map(({ templateId }) => templateId))], db)).map(profile => [profile.id, profile]));
  const combatants = new Map<number, NamedCombatant>(members.map(member => {
    const profile = profiles.get(member.templateId);
    return [member.instanceId, { ...member, name: profile?.name ?? "", identity: publicIdentityOf(member, profile) }];
  }));
  const readerOf = reasonReader({ isGm: false, userId: viewer.userId }, id => combatants.get(id), id => combatants.get(id)?.name);
  return instanceId => armorChangesNow({ applications }, instanceId, readerOf);
}
