import type { SqlExecutor } from "src/db.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { changesNow, type BoardChange } from "shared/domain/encounters/dnd5e/combat/changesNow.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { publicIdentities, publicIdentityOf } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { reasonReader, type NamedCombatant } from "shared/domain/encounters/dnd5e/view.js";

/** What the board changes about a combatant's numbers, in the words that `viewer` may read. */
export async function readBoardChanges(
  db: SqlExecutor, board: Pick<DnD5eEncounterState, "entityStates" | "effects" | "formerNames">, viewer: { isGm: boolean; userId?: number },
): Promise<(instanceId: number) => BoardChange[]> {
  const applications = (board.effects?.applications ?? []).filter(app => app.recipients.some(({ instanceId }) =>
    [instanceId, app.source].some(id => typeof id === "number" && changesNow({ applications: [app] }, id).length)));
  if (!applications.length) return () => [];
  // Copies are numbered over the whole roster.
  const members = board.entityStates;
  const profiles = new Map((await getCombatProfiles([...new Set(members.map(({ templateId }) => templateId))], db)).map(profile => [profile.id, profile]));
  const combatants = new Map<number, NamedCombatant>(members.map(member => {
    const profile = profiles.get(member.templateId);
    return [member.instanceId, { ...member, name: profile?.name ?? "", identity: publicIdentityOf(member, profile) }];
  }));
  const seen = publicIdentities(members, profiles);
  const readerOf = reasonReader({ isGm: viewer.isGm, userId: viewer.userId }, id => combatants.get(id), id => combatants.get(id)?.name ?? board.formerNames?.[id]);
  const nameOf = (id: number) => {
    if (!viewer.isGm) return seen.get(id)?.name;
    const member = members.find(row => row.instanceId === id);
    return member && (member.privateLabel || member.displayName || profiles.get(member.templateId)?.name);
  };
  return instanceId => changesNow({ applications }, instanceId, { readerOf, nameOf });
}
