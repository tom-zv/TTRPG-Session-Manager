import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";

/** Each of them is enough. A correction can bring back one while another still held. */
export const deathCauses = (board: RosterState, target: DnD5eEntityState) => [
  target.currentHp === 0 && target.deathSaveFailures >= 3,
  (target.exhaustion ?? 0) >= 6,
  projectEffects(normalizeEffects(board), target.instanceId).badges.has("dead"),
];

/** Past healing, wherever the board has put them. */
export const isDead = (board: RosterState, target: DnD5eEntityState) => deathCauses(board, target).includes(true);
