import { publicIdentityOf, type IdentityProfile } from "./publicIdentity.js";
import { usesDeathSaves, type EntitySettings } from "./settings.js";
import { hpDisplayFor, isInPlay } from "./view.js";
import type { DnD5eEntity, DnD5eEntityState } from "./entity.js";
import { LESSER_RESTORATION } from "../../../DTO/pcSheets/paladin.js";
import type { RestorationCause, UseIntent, UseBoard } from "./useAction/types.js";
import { currentSlot, turnToken } from "./combat/turnSlots.js";
import type { RosterState } from "./combat/rosterTypes.js";
import { heldConcentration, projectEffects, spellRiders, type HeldConcentration } from "./combat/applications.js";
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

/** A Hex cast through Use, whatever its preset is called, or one applied by hand. */
export const isHex = ({ cast, snapshot: { name, sources } }: EffectApplication) => cast?.name === "hex" || /^hex$/i.test(name.trim()) ||
  sources.some(row => row.candidateId === "2024|xphb|spell|hex");

/** A Death Ward cast through Use, whatever its preset is called, or one applied by hand, an item's included. */
export const isDeathWard = ({ cast, snapshot: { name, sources } }: EffectApplication) => cast?.name === "deathWard" ||
  /(?:^|—\s*)death ward$/i.test(name.trim()) || sources.some(row => row.candidateId === "2024|xphb|spell|death%20ward");

/** Who takes extra damage from this caster's hits. A Hex that moved to a new creature is applied by hand, so its
 * source is enough. Hunter's Mark, and a Hex that names no caster, leave the hit to the manual tools.
 * The older paid Hunter's Mark only adds damage to weapon hits. */
function spellHitRiders(state: EffectsState, caster: number, held?: HeldConcentration) {
  /** Whether ending what the caster concentrates on also ends every Hex on that creature. */
  const hexed = new Map<number, boolean>();
  const byHand = new Map<number, string>();
  for (const app of state.applications) {
    if (app.source !== caster && app.source !== "manual" || app.cast?.printing === "older") continue;
    const { name, sources } = app.snapshot;
    const mark = app.cast?.name === "huntersMark" || /^hunter['’]s mark$/i.test(name.trim()) ||
      sources.some(row => row.candidateId === "2024|xphb|spell|hunter's%20mark");
    const hex = isHex(app);
    if (!mark && !hex) continue;
    for (const { id, dormant, instanceId } of app.recipients) {
      if (dormant) continue;
      if (!mark && app.source === caster) {
        // One recipient can keep the curse without concentration while another loses it.
        const ends = !!held?.applications.some(row => row.id === app.id && row.recipients.includes(id));
        hexed.set(instanceId, ends && hexed.get(instanceId) !== false);
      }
      else byHand.set(instanceId, mark ? "Hunter’s Mark" : "Hex from an unnamed caster");
    }
  }
  return { hexed, byHand };
}

/** Even an unverified manual casting can make the outcome ambiguous. A separate cause of blindness alone does not. */
export function isBlindnessDeafness({ cast, snapshot }: EffectApplication) {
  // Library snapshots strip source links. The spell and Goblin Hexer presets retain
  // the selected variant even if their display names were changed.
  return cast?.name === "blindnessDeafness" || /(?:^|—\s*)blindness\s*\/\s*deafness$/i.test(snapshot.name.trim()) ||
    snapshot.variant?.key === "blinded" || snapshot.variant?.key === "deafened";
}

export function isRestorationCondition(key: string) {
  return LESSER_RESTORATION.some(name => name.toLowerCase() === key.trim());
}

/** Never infer the spell from a badge or a matching name. Only the recipient of a
 * verified, unchanged cast can be removed without also ending an unrelated rule. */
export function restorationCause(board: RosterState, instanceId: number,
  profileOf: (id: number) => IdentityProfile | undefined): RestorationCause | undefined {
  const state = normalizeEffects(board);
  const { badges } = projectEffects(state, instanceId);
  const causes = [...badges].flatMap(([key, rows]) => isRestorationCondition(key) ? rows : []);
  const [cause] = causes;
  if (causes.length !== 1 || cause === "fall" || !("applicationId" in cause)) return;
  const app = state.applications.find(row => row.id === cause.applicationId);
  if (app?.cast?.printing !== "revised" || app.formerSources?.length || app.boundTo !== undefined) return;
  // Only Blindness/Deafness had a verified marker before originalTracking was recorded.
  if (!app.originalTracking && !(app.cast.name === "blindnessDeafness" && app.revision === 1)) return;
  const source = board.entityStates.find(row => row.instanceId === app.source);
  if (!source || !isInPlay(source) || profileOf(source.templateId)?.role !== "pc") return;
  const { variant, conditions, concentration, saves, duration, suppress, damageTiming, endsWhen } = app.snapshot;
  if (conditions.length !== 1 || conditions[0].dependsOn || concentration || suppress.length || damageTiming || endsWhen?.length) return;
  if (app.cast.name === "colorSpray" || app.cast.name === "rayOfSickness") {
    const condition = app.cast.name === "colorSpray" ? "blinded" : "poisoned";
    if (variant || conditions[0].name !== condition || saves.length ||
        duration.kind !== "nextTurn" || duration.anchor !== "source" || duration.boundary !== "end") return;
    return { ...cause, revision: app.revision, condition };
  }
  const condition = variant?.key;
  const [save] = saves;
  if (app.cast.name !== "blindnessDeafness" || (condition !== "blinded" && condition !== "deafened") ||
      conditions[0].name !== condition ||
      duration.kind !== "rounds" || duration.count !== 10 || duration.anchor !== "source" || duration.boundary !== "start" ||
      saves.length !== 1 || save.ability !== "con" || save.dc === null || save.anchor !== "target" || save.boundary !== "end" ||
      save.onSuccess !== "endRecipient" || save.onFailure !== "continue") return;
  // Even a suppressed second casting can outlast this one.
  if (state.applications.some(other => other !== app && isBlindnessDeafness(other) &&
      other.recipients.some(row => row.instanceId === instanceId && !row.dormant))) return;
  return { ...cause, revision: app.revision, condition };
}

/** A manual preset is a table reminder. Never infer a penalty from its display name. */
function bladeWard(state: EffectsState, id: number, gm: boolean) {
  const wards = spellRiders(state, id, "bladeWard");
  if (!wards.length) return;
  const [ward] = wards;
  if (wards.length !== 1 || !ward.originalTracking || ward.source !== id || ward.formerSources?.length ||
      !ward.snapshot.concentration || ward.recipients.length !== 1) return gm ? "edited" : "ruling";
  if (state.pending.some(check => check.reason === "concentration" && check.instanceId === id)) return gm ? "pending" : "ruling";
  return ward.id;
}

/** Whoever such an application is running on. */
const recipientsOf = ({ applications }: EffectsState, test: (app: EffectApplication) => boolean) => new Set(applications.filter(test)
  .flatMap(app => app.recipients.filter(row => !row.dormant).map(row => row.instanceId)));

/** Build the same seat-specific review on both sides. Only a legacy PC needs a default side. */
export function actionBoardFacts(
  board: RosterState, runId: string, gm: boolean, actor: DnD5eEntityState,
  members: readonly (DnD5eEntityState & Pick<DnD5eEntity, "identity">)[],
  profileOf: (id: number) => IdentityProfile & { settings?: EntitySettings; creatureType?: string | null } | undefined,
  restoreTarget?: number,
): UseBoard {
  const state = normalizeEffects(board);
  const effects = projectEffects(state, actor.instanceId);
  const held = heldConcentration(state, actor.instanceId);
  const { hexed, byHand } = spellHitRiders(state, actor.instanceId, held);
  const impairments = gm ? recipientsOf(state, isBlindnessDeafness) : undefined;
  const warded = gm ? recipientsOf(state, isDeathWard) : undefined;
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
        bladeWard: bladeWard(state, row.instanceId, gm),
        affiliation: directBenefitTarget(row, profile) ? "ally" : row.affiliation,
        ...(visible && { canStabilize: row.currentHp === 0 && usesDeathSaves(profile) && !deadForHealing(board, row) }),
        ...(gm && row.conditions?.some(condition => /^petrified$/i.test(condition.name.trim())) && { petrified: true }),
        ...(gm && { wounded: row.currentHp < row.maxHp }),
        ...(warded && profile && { standing: { hp: row.currentHp, deathSaves: usesDeathSaves(profile), deathWard: warded.has(row.instanceId) } }),
        ...(gm && profile?.creatureType && { creatureType: profile.creatureType }),
        ...(row.instanceId === restoreTarget && { restoration: restorationCause(board, row.instanceId, profileOf) }),
        ...(impairments?.has(row.instanceId) && { hasBlindnessDeafness: true }),
        ...(hexed.has(row.instanceId) && { hexed: true, ...(hexed.get(row.instanceId) && { hexHeld: true }) }),
        ...(gm && byHand.has(row.instanceId) && { hitRider: byHand.get(row.instanceId) }),
      };
    }),
    held,
  };
}
