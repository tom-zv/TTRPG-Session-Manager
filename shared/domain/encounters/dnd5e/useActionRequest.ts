import { publicIdentityOf, type IdentityProfile } from "./publicIdentity.js";
import { usesDeathSaves, type EntitySettings } from "./settings.js";
import { hpDisplayFor } from "./view.js";
import type { DnD5eEntity, DnD5eEntityState } from "./entity.js";
import type { UseIntent, UseBoard } from "./useAction/types.js";
import { currentSlot, turnToken } from "./combat/turnSlots.js";
import type { RosterState } from "./combat/rosterTypes.js";
import { heldConcentration, projectEffects, spellRiders } from "./combat/applications.js";
import { normalizeEffects } from "./combat/legacyConditions.js";
import type { RecipientDefenses } from "./combat/damageDefenses.js";
import type { EffectApplication, EffectsState } from "./combat/effectsState.js";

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

/** An edited board effect can warn about extra dice but cannot authorize adding them.
 * The older paid Hunter's Mark only adds damage to weapon hits. */
function spellHitRiders(state: EffectsState, caster: number) {
  const riders = new Map<number, string>();
  for (const app of state.applications) {
    if (app.source !== caster && app.source !== "manual" || app.cast?.printing === "older") continue;
    const { name, sources } = app.snapshot;
    const mark = app.cast?.name === "huntersMark" || /^hunter['’]s mark$/i.test(name.trim()) ||
      sources.some(row => row.candidateId === "2024|xphb|spell|hunter's%20mark");
    const hex = /^hex$/i.test(name.trim()) || sources.some(row => row.candidateId === "2024|xphb|spell|hex");
    if (!mark && !hex) continue;
    for (const row of app.recipients) if (!row.dormant) riders.set(row.instanceId, mark ? "Hunter’s Mark" : "Hex");
  }
  return riders;
}

/** Even an unverified manual casting can make the outcome ambiguous. A separate cause of blindness alone does not. */
export function isBlindnessDeafness({ cast, snapshot }: EffectApplication) {
  // Library snapshots strip source links. The spell and Goblin Hexer presets retain
  // the selected variant even if their display names were changed.
  return cast?.name === "blindnessDeafness" || /(?:^|—\s*)blindness\s*\/\s*deafness$/i.test(snapshot.name.trim()) ||
    snapshot.variant?.key === "blinded" || snapshot.variant?.key === "deafened";
}

/** Build the same seat-specific review on both sides. Only a legacy PC needs a default side. */
export function actionBoardFacts(
  board: RosterState, runId: string, gm: boolean, actor: DnD5eEntityState,
  members: readonly (DnD5eEntityState & Pick<DnD5eEntity, "identity">)[],
  profileOf: (id: number) => IdentityProfile & { settings?: EntitySettings; creatureType?: string | null } | undefined,
): UseBoard {
  const state = normalizeEffects(board);
  const effects = projectEffects(state, actor.instanceId);
  const riders = gm ? spellHitRiders(state, actor.instanceId) : undefined;
  const impairments = gm ? new Set(state.applications.filter(isBlindnessDeafness)
    .flatMap(app => app.recipients.filter(row => !row.dormant).map(row => row.instanceId))) : undefined;
  return {
    seat: gm ? "gm" : "player",
    turn: turnToken(board, runId),
    ownTurn: currentSlot(board)?.memberIds.includes(actor.instanceId) ?? false,
    actor: { ...actor, mocked: spellRiders(state, actor.instanceId, "viciousMockery").length > 0,
      conditions: [...actor.conditions ?? [], ...[...effects.badges.keys()].map(name => ({ name }))] },
    participants: members.filter(row => gm || !row.hidden).map(row => {
      const profile = profileOf(row.templateId);
      const exact = profile && hpDisplayFor({ isGm: gm, userId: undefined }, profile, board.settings) === "exact";
      const visible = exact && (gm || !(row.identity ?? publicIdentityOf(row, profile)).disguised);
      return {
        instanceId: row.instanceId, templateId: row.templateId, inGrave: row.inGrave, inReserve: row.inReserve,
        affiliation: directBenefitTarget(row, profile) ? "ally" : row.affiliation,
        ...(visible && { canStabilize: row.currentHp === 0 && usesDeathSaves(profile) && !deadForHealing(board, row) }),
        ...(gm && { wounded: row.currentHp < row.maxHp }),
        ...(gm && profile?.creatureType && { creatureType: profile.creatureType }),
        ...(impairments?.has(row.instanceId) && { hasBlindnessDeafness: true }),
        ...(riders?.has(row.instanceId) && { hitRider: riders.get(row.instanceId) }),
      };
    }),
    held: heldConcentration(state, actor.instanceId),
  };
}
