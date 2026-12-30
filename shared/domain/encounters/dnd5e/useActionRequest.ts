import { publicIdentityOf, type IdentityProfile } from "./publicIdentity.js";
import type { DnD5eEntityState } from "./entity.js";
import type { UseIntent, UseBoard } from "./useAction/types.js";
import { currentSlot, turnToken } from "./combat/turnSlots.js";
import type { RosterState } from "./combat/rosterTypes.js";
import { heldConcentration, projectEffects } from "./combat/applications.js";
import { normalizeEffects } from "./combat/legacyConditions.js";
import type { RecipientDefenses } from "./combat/damageDefenses.js";

/** Private action use. The transport request ID changes on retry, the use ID does not. */
export interface UseActionRequest {
  useId: string;
  controllerRevision: number;
  intent: UseIntent;
  /** A GM's single weapon hit. No final-amount overrides. */
  defenses?: Extract<RecipientDefenses, { status: "known" }>;
  /** One per hit in attack order, including repeats. Misses consume no entry. */
  attackDefenses?: Extract<RecipientDefenses, { status: "known" }>[];
  /** In target order. Required for a damaging save. */
  saveDefenses?: Extract<RecipientDefenses, { status: "known" }>[];
  saveDc?: number;
  /** GM approval of a particular pending player submission. */
  proposalRevision?: number;
}

/** A legacy PC may have the default enemy placement. An explicit choice of side wins. */
export function directBenefitTarget(target: DnD5eEntityState, profile: IdentityProfile | undefined): boolean {
  if (!profile || target.hidden || target.inGrave || target.inReserve || publicIdentityOf(target, profile).disguised) return false;
  const { role } = profile;
  return target.affiliation === "party" || target.affiliation === "ally" ||
    (role === "pc" && target.affiliationSource !== "explicit" &&
      (target.affiliation === undefined || target.affiliation === "enemy"));
}

export function deadForHealing(board: RosterState, target: DnD5eEntityState) {
  return (target.currentHp === 0 && target.deathSaveFailures >= 3) || (target.exhaustion ?? 0) >= 6 ||
    projectEffects(normalizeEffects(board), target.instanceId).badges.has("dead");
}

/** Build the same seat-specific review on both sides. Only a legacy PC needs a default side. */
export function actionBoardFacts(
  board: RosterState, runId: string, gm: boolean, actor: DnD5eEntityState,
  members: readonly DnD5eEntityState[], profileOf: (id: number) => IdentityProfile & { creatureType?: string | null } | undefined,
): UseBoard {
  const state = normalizeEffects(board);
  const effects = projectEffects(state, actor.instanceId);
  return {
    seat: gm ? "gm" : "player",
    turn: turnToken(board, runId),
    ownTurn: currentSlot(board)?.memberIds.includes(actor.instanceId) ?? false,
    actor: { ...actor, conditions: [...actor.conditions ?? [], ...[...effects.badges.keys()].map(name => ({ name }))] },
    participants: members.filter(row => gm || !row.hidden).map(row => {
      const profile = profileOf(row.templateId);
      return {
        instanceId: row.instanceId, templateId: row.templateId, inGrave: row.inGrave, inReserve: row.inReserve,
        affiliation: directBenefitTarget(row, profile) ? "ally" : row.affiliation,
        ...(gm && profile?.creatureType && { creatureType: profile.creatureType }),
      };
    }),
    held: heldConcentration(state, actor.instanceId),
  };
}
