import type { PcCatalogOptionDetail, PcCatalogProficiency } from "shared/DTO/pcCatalog/types.js";
import { ARTIFICER_MARK, artificerMark } from "../artificer/rules.js";
import { BARBARIAN_MARK, barbarianMarks, FIGHTER_MARK, fighterMarks, RANGER_MARK, rangerMarks, ROGUE_MARK, rogueMarks } from "../pcClassPrintings.js";
import { FIGHTER_USE_MARK, fighterUseMarks } from "../pcFighterResources.js";
import { PC_NO_SHIELD_MARK } from "../pcVitals.js";
import { SPELL_RECALL_MARK } from "../pcSpellRecall.js";
import { WARCRAFT_MARK, warcraftMarks } from "../pcWarcraft/identity.js";
import { WIZARD_MARK, wizardMarks } from "../pcWizard/features.js";
import type { PcAbility, PcAcquireLine, PcBuild, PcBuildPatch, PcClassId, PcFeatureChoice, PcFeatureChoiceSelection, PcOrigin, PcOriginRef, PcRank, PcSkill } from "shared/DTO/pcSheets/types.js";
import { PC_SPELL_MARK } from "../pcSpellGrants.js";
import { PC_SPELL_USE_MARK, pcSpellUseMark } from "../pcFeatSpellSlot.js";
import { pcBranchedMark, pcMarkSelected } from "../pcBranchMarks.js";
import { PC_ATTACK_COUNT_MARKS, pcAttacksMark, pcPactAttacksMark } from "../pcAttackCount.js";
import { PC_SLOT_CONVERSION_MARK, pcSlotConversionMark } from "../pcSlotConversion.js";
import { PC_MONK_MARK } from "../pcMonk/grants.js";
import { PC_FEATURE_DICE_MARK, pcFeatureDiceMark } from "../pcFeatureDice.js";
import { PC_FEATURE_VALUE_MARK, pcFeatureValueMark } from "../pcFeatureValueMarks.js";
import { PC_MASTERY_MARK } from "../pcMastery.js";
import { PC_ITEM_PICK_MARK, pcItemPickMark } from "../pcItemPicks.js";
import { PALADIN_MARK, paladinMarks } from "../pcPaladin/traits.js";
import { pcPoolRuleMark } from "../pcPoolRules.js";
import { PC_ATTUNEMENT_MARK, PC_EFFECT_MARK, PC_FIXED_SPEED_MODES, PC_LIMITS, PC_RESTING_MARK, pcEffectMark, pcFixedSpeedMark, pcSpeedBonusMark, pcWalkingMark } from "../pcSheet.js";
import { pcRollBonusMark } from "../pcRollBonuses.js";
import { pcFixedIdentity, pcHeldIdentity, pcSaveOf, pcTrainingKey, pcTypedFallback } from "../pcTraining.js";
import { pcOriginAt, type PcTrainingOwner, pcTrainingOwners, updateOwnerOrigin } from "./origins.js";
import { druidMarks, PC_DRUID_MARK } from "../pcDruid/rules.js";

// ─── Training ownership ───────────────────────────────────────────────────────
// Server-owned marks on the owning origin (design §1, 06-F003). `prior.<line>` names one training line of the owner's
// plan (its key without the option ID: `skill:perception`, `training:choice.tools-2.tool:lute`) that the owner does not
// own: the character held that value as its own (no other catalog owner claimed it) when the line was decided, or the
// line was declined. Removing the owner keeps such a value, and the owner is no evidence for keeping it either. A line
// applied later loses its mark. `grant.<grantId>=<identity>` says the option gave its named fixed grant itself, so a
// substitute for it is not asked again, and names the training it gave so a refresh that drops the grant can release it.
// `share.<grantId>=<identity>` says the owner accepted its named fixed grant while another owner already gave that value
// (a second claim, Q57): it names the app-owned training the owner claims through the last release, so a refresh that
// drops the grant releases it after the first owner left, and it never touches a substitute's trigger, which reads
// `grant.` alone. It becomes `grant.` once its owner is the only one left that claims the value and has not answered the
// grant's substitute (`BuildResolver.soleGrants`).
// `claim.<identity>` (`skill:arcana`, `tool:drum`) keeps the owner's claim on a proficiency its answer gave
// after a partial retake reopened that answer for its Expertise alone (Q39, 02-R22): the owner's removal releases it, unless another
// owner claims it, until the pick is acquired again. `own.<line>` is the opposite of `prior.`:
// the owner gave, or accepted as a second claim, a line that leaves no `grant.` or `share.` mark (a grant without an ID).
// Only the marks and the stored answers say what an owner gave once its record has changed (`pcLineOwnership`). The server
// writes them all (`BuildResolver`); a request can neither add nor drop one.

// A parent may be the only acquisition request. Keep the child's resource key on its own source
// so a pool confirmed after the feature can still be linked, without matching display names.
export const CONSUMES = "consumes.";
export const UNLINKED = "unlinked.";

/** Server-owned on a feature whose option is a subclass's and pays or provides its subclass's dice: `subclass.<catalogId>`. */
export const PC_SUBCLASS_MARK = "subclass.";

export const PC_REPLACED_MARK = "replaced.";

/**
 * Beside an increase's mark that met its maximum, the points it really gave: `capped.<ability>=<points>` for a
 * `fixed.<ability>`, `capped.choice.<key>.<ability>=<points>` for a chosen one. Without one the increase gave its full
 * printed amount.
 */
export const PC_CAPPED_MARK = "capped.";
const cappedPrefix = (increase: string) => `${PC_CAPPED_MARK}${increase.replace(/^fixed\./, "")}=`;
export const pcCappedMark = (increase: string, points: number): string => `${cappedPrefix(increase)}${points}`;
/** Whether `mark` is the capped mark that goes with `increase`, a `fixed.` or `choice.` mark. */
export const isPcCappedMarkOf = (mark: string, increase: string): boolean =>
  /^(fixed|choice)\./.test(increase) && mark.startsWith(cappedPrefix(increase));

/** The points a held increase gave when its maximum cut it short, by its mark. Undefined: its full printed amount. */
export function pcCappedPoints(marks: readonly string[] | undefined, increase: string): number | undefined {
  const mark = marks?.find(entry => isPcCappedMarkOf(entry, increase));
  const points = mark === undefined ? NaN : Number(mark.slice(mark.indexOf("=") + 1));
  return Number.isInteger(points) ? points : undefined;
}

/** The identity of a training line: `skill:perception`, `save:wis`, `tool:smith-s-tools`, with `expertise.` for a rank. */
export function pcTrainingMark(apply: PcBuildPatch | undefined): string | undefined {
  if (apply?.kind === "skill") return `${apply.rank ? "expertise." : ""}skill:${apply.skill}`;
  if (apply?.kind === "save") return `save:${apply.ability}`;
  if (apply?.kind === "training") return `${apply.rank ? "expertise." : ""}${pcHeldIdentity(apply.list, apply.value)}`;
  return undefined;
}
export const PC_PRIOR_MARK = "prior.";
export const PC_GRANT_MARK = "grant.";
export const PC_CLAIM_MARK = "claim.";
export const PC_SHARE_MARK = "share.";
export const PC_OWN_MARK = "own.";

/** A fixed award, distinct from a picked feature (`from`) or an independently linked copy.
 * Only the local owner reference is recorded. A redacted source exposes neither the mark nor a catalog ID. */
export const PC_AWARD_MARK = "award.";
/** A linked copy of a companion or Winter Walker feature that no owner awarded (`settleBeastAwards`). */
export const PC_COPY_MARK = "copy.";

/**
 * A package pick Another feat set aside, on the background: `aside.<choice key>=<catalog ID>` (17-R1–R3). Only the server
 * writes it, from the owned copy the custom feat displaced, and only it restores that exact target to that slot when the
 * same background gives Another feat up. A response leaves it out where the viewer cannot read the target.
 */
export const PC_ASIDE_MARK = "aside.";
export const pcAsideMark = (key: string, id: number): string => `${PC_ASIDE_MARK}${key}=${id}`;

/** An aside mark's choice key and target. */
export function pcAsideOf(mark: string): { key: string; id: number } | undefined {
  if (!mark.startsWith(PC_ASIDE_MARK)) return undefined;
  const at = mark.lastIndexOf("=");
  const id = Number(mark.slice(at + 1));
  return at > PC_ASIDE_MARK.length && Number.isInteger(id) && id > 0 ? { key: mark.slice(PC_ASIDE_MARK.length, at), id } : undefined;
}

/**
 * On a feat taken for an improvement, the class level it stood on when a class change moved it to another one:
 * `improvement.<class level>.<class id>`. A later class change returns the feat there once that level's improvement is
 * open again, and the mark goes. The server writes it (`pcWithMovedOutsidePicks`).
 */
export const PC_IMPROVEMENT_MARK = "improvement.";
export const pcImprovementMark = (home: { classId: PcClassId; level: number }): string => `${PC_IMPROVEMENT_MARK}${home.level}.${home.classId}`;

export function pcImprovementHome(origin: PcOrigin): { classId: PcClassId; level: number } | undefined {
  const [, level, classId] = origin.applied?.map(mark => /^improvement\.(\d+)\.(.+)$/.exec(mark)).find(found => found) ?? [];
  return classId === undefined ? undefined : { classId: classId as PcClassId, level: Number(level) };
}

/** Marks only the server writes: a save keeps the stored ones and refuses new ones (`BuildResolver.origin`). */
const PC_LEFT_OUT_MARK = "unavailable.";

/**
 * A link of the option that the save or Update left out because its target was not available to the character's campaign:
 * `unavailable.<level>.<target>`, level 0 for a grant without one, or `unavailable.spell.<line>` for a granted spell, by
 * the line its spell mark would carry. The sheet offers Update once the target is available to a viewer who has reached
 * the level. The server writes these and no response carries them: a hidden target is not named.
 */
export const pcLeftOutMark = (level: number | undefined, targetId: number): string => `${PC_LEFT_OUT_MARK}${level ?? 0}.${targetId}`;
const PC_LEFT_OUT_SPELL = `${PC_LEFT_OUT_MARK}spell.`;
export const pcLeftOutSpellMark = (line: string): string => `${PC_LEFT_OUT_SPELL}${line}`;
export const isPcLeftOut = (mark: string) => mark.startsWith(PC_LEFT_OUT_MARK);
export const pcLeftOutSpellOf = (mark: string): string | undefined => mark.startsWith(PC_LEFT_OUT_SPELL) ? mark.slice(PC_LEFT_OUT_SPELL.length) : undefined;

export function pcLeftOutOf(mark: string): { level: number; id: number } | undefined {
  if (!isPcLeftOut(mark) || pcLeftOutSpellOf(mark) !== undefined) return undefined;
  const [level, id] = mark.slice(PC_LEFT_OUT_MARK.length).split(".").map(Number);
  return { level, id };
}

/**
 * A line of the owner's plan the player turned down: `declined.<line key>`. The save or Update that decided the line did not
 * take it, or a save took it off the sheet by hand (`BuildResolver.turnedDownMarks`). A review of an Update starts it
 * unticked. The mark goes once the line is held again. The server writes it, and only `PcSheet.turnedDownLines` tells of it.
 */
const PC_TURNED_DOWN_MARK = "declined.";
export const pcTurnedDownMark = (key: string): string => PC_TURNED_DOWN_MARK + key;
export const pcTurnedDownOf = (mark: string): string | undefined => mark.startsWith(PC_TURNED_DOWN_MARK) ? mark.slice(PC_TURNED_DOWN_MARK.length) : undefined;
/** Marks no response carries. */
export const isPcUnsentMark = (mark: string): boolean => isPcLeftOut(mark) || mark.startsWith(PC_TURNED_DOWN_MARK);

export const isPcOwnershipMark = (mark: string) => mark.startsWith(PC_PRIOR_MARK) || mark.startsWith(PC_GRANT_MARK) || mark.startsWith(PC_CLAIM_MARK)
  || mark.startsWith(PC_AWARD_MARK) || mark === PC_COPY_MARK || mark.startsWith(PC_SHARE_MARK) || mark.startsWith(PC_OWN_MARK) || mark.startsWith(CONSUMES) || mark.startsWith(UNLINKED) || mark.startsWith(PC_SUBCLASS_MARK)
  || mark.startsWith(PC_REPLACED_MARK) || mark.startsWith(PC_CAPPED_MARK) || mark.startsWith(TRAIT_MARK) || mark.startsWith(PC_ATTUNEMENT_MARK) || mark.startsWith(PC_RANK_MARK)
  || mark.startsWith(PC_EFFECT_MARK) || mark.startsWith(PC_SPELL_MARK) || mark.startsWith(PC_ASIDE_MARK) || mark.startsWith(PC_MASTERY_MARK) || mark.startsWith(PC_RESTING_MARK)
  || isPcUnsentMark(mark) || mark.startsWith(PC_IMPROVEMENT_MARK);

/** The mark a fixed grant the option gave itself leaves on its owner: `grant.<grantId>=<identity>` (`grant.save-wis=save:wis`). */
export const pcGrantMark = (grant: PcCatalogProficiency & { grantId: string }): string => `${PC_GRANT_MARK}${grant.grantId}=${pcFixedIdentity(grant)}`;

/** The mark a fixed grant accepted as a second claim leaves on its owner: `share.<grantId>=<identity>` (`share.weapon-martial=weapon:martial`). */
export const pcShareMark = (grant: PcCatalogProficiency & { grantId: string }): string => `${PC_SHARE_MARK}${grant.grantId}=${pcFixedIdentity(grant)}`;

/** Whether an owner's marks say its option gave the fixed grant `grantId` itself. */
export const hasGrantMark = (marks: readonly string[], grantId: string) => marks.some(mark => mark.startsWith(`${PC_GRANT_MARK}${grantId}=`));

/**
 * The grant and share marks an owner holds for fixed grants its option no longer has (15-R4, Q57): each with the training
 * identity it names, for a refresh to release unless another owner claims it.
 */
export function pcObsoleteGrantMarks(origin: PcOrigin | undefined, option: PcCatalogOptionDetail): { mark: string; identity: string }[] {
  const current = new Set(pcGrantMarks(option).flatMap(({ mark, share }) => [mark, share]));
  return (origin?.applied ?? []).flatMap(mark => {
    const at = mark.indexOf("=");
    const named = mark.startsWith(PC_GRANT_MARK) || mark.startsWith(PC_SHARE_MARK);
    return named && at > 0 && !current.has(mark) ? [{ mark, identity: mark.slice(at + 1) }] : [];
  });
}

/**
 * `build` with a share mark on `ref` for each named fixed grant of `option` whose line is among `lines` (Q57): lines the
 * owner accepted as a second claim (held already, another owner claiming the value). An owner that gave the grant itself
 * keeps its grant mark alone.
 */
export function pcWithShareMarks(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, lines: readonly PcAcquireLine[]): PcBuild {
  const origin = pcOriginAt(build, ref);
  if (!origin || origin.catalogId !== option.id || lines.length === 0) return build;
  const keys = new Set(lines.map(line => line.key));
  const held = origin.applied ?? [];
  const add = pcGrantMarks(option).filter(({ mark, share, grant }) => keys.has(fixedLineKey(option, grant)) && !held.includes(mark) && !held.includes(share))
    .map(({ share }) => share);
  if (add.length === 0) return build;
  return updateOwnerOrigin(build, ref, entry => ({ ...entry, applied: [...entry.applied ?? [], ...add] }));
}

/**
 * `build` with these `share.` marks of `ref` made the `grant.` marks beside them: no other owner gives the value any more,
 * so the grant is this owner's alone, and its substitute is not asked.
 */
export function pcWithSoleGrants(build: PcBuild, ref: PcOriginRef, grants: readonly { mark: string; share: string }[]): PcBuild {
  if (grants.length === 0) return build;
  const marks = new Map(grants.map(({ mark, share }) => [share, mark]));
  return updateOwnerOrigin(build, ref, origin => ({ ...origin, applied: (origin.applied ?? []).map(mark => marks.get(mark) ?? mark) }));
}

/** `build` with these marks gone from one owner (a refresh's obsolete grant marks, 15-R4). */
export function pcWithoutOwnerMarks(build: PcBuild, ref: PcOriginRef, marks: ReadonlySet<string>): PcBuild {
  if (marks.size === 0 || !pcOriginAt(build, ref)?.applied?.some(mark => marks.has(mark))) return build;
  return updateOwnerOrigin(build, ref, origin => {
    const next = { ...origin, applied: (origin.applied ?? []).filter(mark => !marks.has(mark)) };
    if (next.applied.length === 0) delete (next as PcOrigin).applied;
    return next;
  });
}

/**
 * `rank.<identity>=<rank>` (`rank.save:wis=half`, `rank.skill:insight=half`): the rank a save or skill had below
 * proficiency when a grant raised it (15-R9, R11). It names the proficiency only, never a separate Expertise rank. The
 * release of the last claim gives that rank back instead of none. While the value is held, one owner that still claims
 * it carries the mark (`pcWithCarriedRanks`).
 */
export const PC_RANK_MARK = "rank.";

const rankMarkOf = (mark: string): { identity: string; rank: PcRank } | undefined => {
  const at = mark.lastIndexOf("=");
  const rank = mark.slice(at + 1);
  return mark.startsWith(PC_RANK_MARK) && at > PC_RANK_MARK.length && rank === "half" ? { identity: mark.slice(PC_RANK_MARK.length, at), rank } : undefined;
};

/** The ranks the given owners' grants raised, by training identity (`save:wis` → `half`). */
export function pcPriorRanks(origins: Iterable<PcOrigin | undefined>): Map<string, PcRank> {
  const ranks = new Map<string, PcRank>();
  for (const origin of origins) {
    for (const mark of origin?.applied ?? []) {
      const read = rankMarkOf(mark);
      if (read) ranks.set(read.identity, read.rank);
    }
  }
  return ranks;
}

/** Whether `build` holds a save or skill identity (`save:wis`, `skill:insight`) at proficiency or above. */
function holdsProficiency(build: PcBuild, identity: string): boolean {
  const [category, key] = identity.split(":");
  const rank = category === "save" ? build.saves[key as PcAbility]?.rank : category === "skill" ? build.skills[key as PcSkill]?.rank : undefined;
  return rank === "proficient" || rank === "expertise";
}

/**
 * `build` with each baseline rank of `stored` or `build` (`rank.` marks) on one owner that claims its value now (15-R9):
 * an owner that leaves, or loses the grant (a changed answer, a refresh), hands it to a surviving claimant, so the last
 * release gives the baseline back. An owner already carrying it keeps it; else the first claimant `preferred` accepts,
 * else the first claimant. A baseline goes when no owner claims the value or the build no longer holds it at proficiency
 * (released, or lowered or raised past it by hand and then released). `claims` is each owner's claims now (by ref);
 * undefined when an owner cannot be read, which moves nothing.
 */
export function pcWithCarriedRanks(
  stored: PcBuild | null | undefined, build: PcBuild, claims: ReadonlyMap<PcOriginRef, ReadonlySet<string>> | undefined,
  preferred: (owner: PcTrainingOwner) => boolean = () => true,
): PcBuild {
  const baselines = new Map<string, string>();
  for (const owner of [...stored ? pcTrainingOwners(stored) : [], ...pcTrainingOwners(build)]) {
    for (const mark of owner.origin.applied ?? []) {
      const read = rankMarkOf(mark);
      if (read && !baselines.has(read.identity)) baselines.set(read.identity, mark);
    }
  }
  if (baselines.size === 0 || !claims) return build;
  let next = build;
  for (const [identity, mark] of baselines) {
    const owners = pcTrainingOwners(next);
    const carries = (owner: PcTrainingOwner) => (owner.origin.applied ?? []).some(entry => rankMarkOf(entry)?.identity === identity);
    const claimants = holdsProficiency(next, identity) ? owners.filter(owner => claims.get(owner.ref)?.has(identity)) : [];
    const keeper = claimants.find(carries) ?? claimants.find(preferred) ?? claimants[0];
    for (const owner of owners) {
      if (owner === keeper ? carries(owner) : !carries(owner)) continue;
      next = updateOwnerOrigin(next, owner.ref, origin => {
        const applied = (origin.applied ?? []).filter(entry => rankMarkOf(entry)?.identity !== identity);
        if (owner === keeper) applied.push(mark);
        const result = { ...origin, applied };
        if (applied.length === 0) delete (result as PcOrigin).applied;
        return result;
      });
    }
  }
  return next;
}

/**
 * An owner's origin with the marks of what its option grants while held: its attunement limit as its one
 * `attunement.<limit>` mark (15), and its initiative and Jack of All Trades as `effect.initiative=` and `effect.jack=` marks
 * (08), its bonuses to saves, checks, initiative and passive scores as `effect.bonus=` marks (`pcRollBonuses.ts`), or none when the option grants none. The sheet reads the held marks (`pcAttunementLimit`, `pcGrantedEffects`), so
 * each goes with its owner. A speed equal to the walking speed is accepted by its own line; its mark stays only while
 * the option still grants that speed with that restriction. Its vitals (catalog-vitals 02) are automatic too: maximum HP
 * `effect.hp=<by>:<n>`, each armor formula by ID `effect.armor=<id>`, an additive `effect.armorBonus=<when>:<n>`,
 * `effect.mediumArmorDexterity=<n>`, a bonus to attack rolls `effect.attackBonus=<n>`, a
 * species' `effect.size=<size>@<level>,…` a bonus to speed `effect.speedBonus=<n>:<modes>`, a weapon rule by ID `effect.weapon=<id>`,
 * an unarmed strike or natural attack by ID `effect.unarmed=<id>`
 * and each fixed speed but the walk `effect.fixedSpeed=<mode>:<n>`, with the armor that bars it. A feature's dice by class level are `effect.dice=` (`pcFeatureDice.ts`), its other values `effect.value=` (`pcFeatureValueMarks.ts`). Its attacks
 * per action are `effect.attacks=` and `effect.pactAttacks=` (`pcAttackCount.ts`), points for spell slots `effect.slotConversion=` (`pcSlotConversion.ts`). A refresh that
 * drops one drops its mark. What only one alternative of a group gives waits for its answer (`pcWithBranchEffects`).
 */
export function pcWithOptionMarks<T extends PcOrigin>(origin: T, option: PcCatalogOptionDetail): T {
  const { attunementLimit, initiative, jackOfAllTrades, rollBonuses, walkingSpeeds, speeds, speedBranches, speedRestrictions, speedBonus, spellUse, weaponRules, unarmedRules, unarmedBranches, hitPointBonus, armorFormulas, armorBonus, mediumArmorDexterity, sizeByLevel, featureDice, featureValues, attacksByLevel, pactWeaponAttacks, attackBonus, slotConversion } = option.metadata;
  const walking = new Set((walkingSpeeds ?? []).map(pcWalkingMark));
  const branched = new Set(branchMarks(option).map(entry => entry.mark));
  // A record that states no proficiency at all says nothing about shields either.
  const trains = [...option.metadata.startingProficiencies ?? [], ...option.metadata.multiclassProficiencies ?? []];
  const noShield = option.kind === "class" && trains.length > 0 && !trains
    .some(entry => entry.kind === "armor" && /shield|\ball\b/i.test(`${entry.value} ${entry.label}`));
  const automatic = [ARTIFICER_MARK, FIGHTER_USE_MARK, PALADIN_MARK, ...(["initiative", "jack", "toolExpertise", "bonus", "hp", "armor", "armorBonus", "attackBonus", "mediumArmorDexterity", "size", "fixedSpeed", "speedBonus", "saveSwap", "weapon", "unarmed", "poolRule", "shieldTraining"] as const).map(effect => pcEffectMark(effect, "")), PC_FEATURE_DICE_MARK, PC_FEATURE_VALUE_MARK, ...PC_ATTACK_COUNT_MARKS, PC_SLOT_CONVERSION_MARK, PC_SPELL_USE_MARK, PC_ITEM_PICK_MARK, PC_DRUID_MARK, FIGHTER_MARK, ROGUE_MARK, BARBARIAN_MARK, RANGER_MARK, WIZARD_MARK, WARCRAFT_MARK, SPELL_RECALL_MARK];
  const kept = (origin.applied ?? []).filter(mark => !mark.startsWith(PC_ATTUNEMENT_MARK) && !mark.startsWith(PC_MONK_MARK) && !automatic.some(prefix => mark.startsWith(prefix))
    && (!mark.startsWith(pcEffectMark("walking", "")) || walking.has(mark)))
    .concat((origin.applied ?? []).filter(mark => branched.has(mark)));
  const applied = [
    ...fighterUseMarks(option),
    ...druidMarks(option),
    ...kept, ...artificerMark(option), ...attunementLimit === undefined ? [] : [`${PC_ATTUNEMENT_MARK}${attunementLimit}`],
    ...initiative ? [pcEffectMark("initiative", initiative)] : [], ...jackOfAllTrades ? [pcEffectMark("jack", jackOfAllTrades)] : [],
    ...option.metadata.toolExpertise ? [pcEffectMark("toolExpertise", "all")] : [],
    ...noShield ? [PC_NO_SHIELD_MARK] : [],
    ...(rollBonuses ?? []).map(pcRollBonusMark),
    ...hitPointBonus ? [pcEffectMark("hp", `${hitPointBonus.by}:${hitPointBonus.amount}`)] : [],
    ...[...new Set((armorFormulas ?? []).map(entry => entry.id))].map(id => pcEffectMark("armor", id)),
    ...armorBonus && !armorBonus.branch ? [pcEffectMark("armorBonus", `${armorBonus.when}:${armorBonus.amount}`)] : [],
    ...attackBonus && !attackBonus.branch ? [pcEffectMark("attackBonus", String(attackBonus.amount))] : [],
    ...mediumArmorDexterity ? [pcEffectMark("mediumArmorDexterity", String(mediumArmorDexterity))] : [],
    ...sizeByLevel?.length ? [pcEffectMark("size", sizeByLevel.map(entry => `${entry.size}@${entry.level}`).join(","))] : [],
    ...PC_FIXED_SPEED_MODES.flatMap(mode => speeds?.[mode] && !speedBranches?.[mode] ? [pcFixedSpeedMark({
      mode, distance: speeds[mode], restriction: speedRestrictions?.find(entry => entry.mode === mode)?.restriction,
    })] : []),
    ...speedBonus && !speedBonus.branches ? [pcSpeedBonusMark(speedBonus)] : [],
    ...(weaponRules ?? []).map(rule => pcEffectMark("weapon", rule)),
    ...spellUse ? [pcSpellUseMark(spellUse)] : [],
    ...option.metadata.itemPick ? [pcItemPickMark(option.metadata.itemPick)] : [],
    ...paladinMarks(option),
    ...(option.metadata.poolRules ?? []).map(pcPoolRuleMark),
    ...(unarmedRules ?? []).filter(rule => !unarmedBranches?.[rule]).map(rule => pcEffectMark("unarmed", rule)),
    ...featureDice?.length ? [pcFeatureDiceMark(featureDice)] : [],
    ...(featureValues ?? []).map(pcFeatureValueMark),
    ...attacksByLevel?.length ? [pcAttacksMark(attacksByLevel)] : [], ...pactWeaponAttacks ? [pcPactAttacksMark(pactWeaponAttacks)] : [],
    ...slotConversion ? [pcSlotConversionMark(slotConversion)] : [],
    ...wizardMarks(option),
    ...fighterMarks(option),
    ...rogueMarks(option),
    ...barbarianMarks(option),
    ...rangerMarks(option),
    ...warcraftMarks(option),
    ...option.kind === "feat" && option.origin === "imported" && option.metadata.spellRecall ? [SPELL_RECALL_MARK] : [],
    ...option.origin === "imported" && option.metadata.monkRule ? [PC_MONK_MARK + option.metadata.monkRule] : [],
  ];
  // The same marks in another order are no change: a refresh must not rewrite an origin that gains nothing.
  if (applied.length === (origin.applied ?? []).length && applied.every(mark => origin.applied?.includes(mark))) return origin;
  const next: T = { ...origin, applied };
  if (applied.length === 0) delete next.applied;
  return next;
}

/** The automatic effects that only one alternative of a group gives, each with its mark. */
const branchMarks = ({ metadata: { armorBonus, attackBonus, unarmedRules, unarmedBranches, speedBonus, saveSwaps } }: PcCatalogOptionDetail) => [
  ...(speedBonus?.branches ?? []).map(branch => ({ mark: pcBranchedMark(pcSpeedBonusMark(speedBonus!), branch), branch })),
  ...(saveSwaps ?? []).map(({ from, to, branch }) => ({ mark: pcBranchedMark(pcEffectMark("saveSwap", `${from}:${to}`), branch), branch })),
  ...attackBonus?.branch ? [{ mark: pcBranchedMark(pcEffectMark("attackBonus", String(attackBonus.amount)), attackBonus.branch), branch: attackBonus.branch }] : [],
  ...armorBonus?.branch ? [{ mark: pcBranchedMark(pcEffectMark("armorBonus", `${armorBonus.when}:${armorBonus.amount}`), armorBonus.branch), branch: armorBonus.branch }] : [],
  ...(unarmedRules ?? []).flatMap(rule => {
    const branch = unarmedBranches?.[rule];
    return branch ? [{ mark: pcBranchedMark(pcEffectMark("unarmed", rule), branch), branch }] : [];
  }),
];

/** Whether an answer of the option can give an effect that no plan line names, so the save needs its request. */
export const pcHasBranchEffects = (option: PcCatalogOptionDetail): boolean => branchMarks(option).length > 0;

/** An owner's origin with the automatic effects of the alternatives `answers` select, and no other alternative's. */
export function pcWithBranchEffects<T extends PcOrigin>(origin: T, option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[]): T {
  const marks = branchMarks(option).map(entry => entry.mark);
  const held = origin.applied ?? [];
  const given = marks.filter(mark => pcMarkSelected(mark, answers));
  const applied = [...held.filter(mark => !marks.includes(mark) || given.includes(mark)), ...given.filter(mark => !held.includes(mark))];
  return applied.length === held.length && applied.every((mark, index) => mark === held[index]) ? origin : { ...origin, applied };
}

/** The training an origin still claims apart from its answers (`claim.` marks), by `pcTrainingMark`. */
export const pcClaimedTraining = (origin: PcOrigin | undefined): string[] =>
  (origin?.applied ?? []).filter(mark => mark.startsWith(PC_CLAIM_MARK)).map(mark => mark.slice(PC_CLAIM_MARK.length));

/** A plan line's key without its option ID: what a `prior.` mark names. */
export const pcLineMark = (key: string): string => key.slice(key.indexOf(":") + 1);

/** The plan lines an origin does not own (its `prior.` marks), by `pcLineMark`. */
export const pcPriorTraining = (origin: PcOrigin | undefined): Set<string> =>
  new Set((origin?.applied ?? []).filter(mark => mark.startsWith(PC_PRIOR_MARK)).map(mark => mark.slice(PC_PRIOR_MARK.length)));

/** Whether an owner's record changed after the owner was taken or last updated. An owner without a revision has nothing to compare. */
export const pcIsOutdated = (origin: PcOrigin, option: PcCatalogOptionDetail): boolean =>
  origin.catalogRevision !== undefined && option.revision !== undefined && origin.catalogRevision < option.revision;

/**
 * Whether a training line needs a mark to be its owner's: a fixed line, or the Expertise a pick's value adds. Any other
 * pick's line is there because the owner stores that answer.
 */
const needsEvidence = (key: string): boolean => !key.includes(":choice.") || key.endsWith(".expertise");

/** Whether an owner's marks say it gave this line, or raised or shares the training the line gives. */
function hasEvidence(origin: PcOrigin, line: PcAcquireLine): boolean {
  const identity = pcTrainingMark(line.apply);
  return (origin.applied ?? []).some(mark => mark === `${PC_OWN_MARK}${pcLineMark(line.key)}`
    || ((mark.startsWith(PC_GRANT_MARK) || mark.startsWith(PC_SHARE_MARK)) && mark.slice(mark.indexOf("=") + 1) === identity)
    || rankMarkOf(mark)?.identity === identity);
}

/**
 * Whose a training line of an owner's plan is, read from its record as it is now:
 * - `none`: the owner's `prior.` mark says it is not the owner's.
 * - `owned`: the owner gave it, so it goes with its last owner.
 * - `uncertain`: the record changed since the owner was taken and nothing says the owner gave this line, so the value may be
 *   one the player typed before the record had it. It is never taken away for this owner, and still keeps the value from
 *   going with another one. An Update settles it (`BuildResolver.settleUpdated`).
 */
export function pcLineOwnership(origin: PcOrigin, option: PcCatalogOptionDetail, line: PcAcquireLine): "none" | "owned" | "uncertain" {
  if (origin.applied?.includes(`${PC_PRIOR_MARK}${pcLineMark(line.key)}`)) return "none";
  return pcIsOutdated(origin, option) && needsEvidence(line.key) && !hasEvidence(origin, line) ? "uncertain" : "owned";
}

/** `build` with an `own.` mark on `ref` for each of these training lines, its own now, that no other mark says it gave. */
export function pcWithOwnMarks(build: PcBuild, ref: PcOriginRef, lines: readonly PcAcquireLine[]): PcBuild {
  const origin = pcOriginAt(build, ref);
  if (!origin) return build;
  const add = lines.filter(line => pcTrainingMark(line.apply) !== undefined && needsEvidence(line.key) && !hasEvidence(origin, line))
    .map(line => `${PC_OWN_MARK}${pcLineMark(line.key)}`);
  if (add.length === 0) return build;
  return updateOwnerOrigin(build, ref, entry => ({ ...entry, applied: [...new Set([...entry.applied ?? [], ...add])] }));
}

/** The `prior.` mark of a climb, swim or fly speed the sheet showed already, typed there, when its owner came (`…:speed:<mode>`). */
export const pcTypedSpeedMark = (mode: string): string => `${PC_PRIOR_MARK}speed:${mode}`;

/** Whether a `prior.` mark names a line of one of these choices' answers (`…:choice.<key>.…`). */
export const isPcPriorMarkOf = (mark: string, choiceKeys: Iterable<string>): boolean =>
  mark.startsWith(PC_PRIOR_MARK) && [...choiceKeys].some(key => mark.includes(`:choice.${key}.`));

/**
 * The training lines of one acquisition its owner does not own (design §1, 02-R1, R3): of the lines `decided` now, one
 * the build held already that no other catalog owner claims (`claimed`, by `pcTrainingMark`), and one declined (neither
 * held nor applied). A held value another owner claims is a second claim, owned too: it stays with either owner.
 */
export function pcUnownedLines(
  lines: readonly PcAcquireLine[], applied: ReadonlySet<string>, decided: (line: PcAcquireLine) => boolean, claimed: ReadonlySet<string>,
): PcAcquireLine[] {
  return lines.filter(line => {
    const identity = pcTrainingMark(line.apply);
    if (identity === undefined || applied.has(line.key) || !decided(line)) return false;
    return !line.alreadyPresent || !claimed.has(identity);
  });
}

/**
 * `build` with these lines marked `prior.` on their owner and these other lines' marks dropped (they are the owner's now):
 * their `prior.` marks, and a `claim.` mark on the same training, which the line claims itself again (Q39). A line that is
 * not the owner's loses its `own.` mark.
 */
export function pcWithOwnershipMarks(build: PcBuild, owner: PcOriginRef, unowned: readonly PcAcquireLine[], owned: readonly PcAcquireLine[] = []): PcBuild {
  const add = unowned.map(line => `${PC_PRIOR_MARK}${pcLineMark(line.key)}`);
  const drop = new Set([...unowned.map(line => `${PC_OWN_MARK}${pcLineMark(line.key)}`), ...owned.flatMap(line => {
    const identity = pcTrainingMark(line.apply);
    return [`${PC_PRIOR_MARK}${pcLineMark(line.key)}`, ...identity !== undefined ? [`${PC_CLAIM_MARK}${identity}`] : []];
  })]);
  const origin = pcOriginAt(build, owner);
  const before = origin?.applied ?? [];
  if (!origin || (add.every(mark => before.includes(mark)) && !before.some(mark => drop.has(mark)))) return build;
  return updateOwnerOrigin(build, owner, held => {
    const applied = [...new Set([...(held.applied ?? []).filter(mark => !drop.has(mark)), ...add])];
    const next: typeof held = { ...held, applied };
    if (applied.length === 0) delete next.applied;
    return next;
  });
}

/** What a partial retake gives up of an origin (`pcWithReleasedLines`). */
export interface PcReleasedLines {
  /** The training lines it gives up. */
  lines: readonly PcAcquireLine[];
  /** Released increase, grant and claim marks. */
  marks?: ReadonlySet<string>;
  /** The training lines the origin owns that the request still holds. */
  retained?: readonly PcAcquireLine[];
  /** The origin's option, to match a typed answer to its line. */
  option?: PcCatalogOptionDetail | null;
}

/**
 * An origin after a partial retake gives up these training lines and `marks` (design §1, Q39). A pick of a stored answer
 * leaves that answer and reopens its slot, and so does a typed answer, stored as a selection or as its `choice.<key>.<text>`
 * mark (02-R20). The answer's other picks stay. A reopened pick's line the request still holds stays the origin's claim
 * (`claim.`, 02-R22): giving up only an Expertise keeps the proficiency the pick gave attributed to its owner. Any other
 * line is declined (`prior.`), so a value set by hand later stays the character's own until the line is acquired again.
 * The rest of the origin, other typed answers and notes among them, is kept.
 */
export function pcWithReleasedLines<T extends PcOrigin>(origin: T, { lines, marks = new Set(), retained = [], option }: PcReleasedLines): T {
  // The line detail a typed answer's text makes (`resolveAcquirePlan`), by its choice.
  const typedDetail = (choiceKey: string, text: string): string | undefined => {
    const choice = option?.choices.find(entry => entry.key === choiceKey);
    const value = choice?.kind === "manual" && choice.training ? pcTypedFallback(choice.training.kind, text, PC_LIMITS.label) : undefined;
    return value === undefined ? undefined : `choice.${choiceKey}.${pcTrainingKey(value)}`;
  };
  const ofDetail = (key: string, detail: string) => key.endsWith(`:${detail}`) || key.endsWith(`:${detail}.expertise`);
  const ofPick = (key: string, answer: PcFeatureChoice, pick: PcFeatureChoiceSelection) => {
    const typed = typedDetail(answer.key, pick.label || pick.key);
    return ofDetail(key, `choice.${answer.key}.${pick.key}`) || (typed !== undefined && ofDetail(key, typed));
  };
  // A typed answer stored as its mark: `choice.<key>.<text>` of a manual training choice.
  const typedMarks = new Map<string, string>();
  for (const mark of origin.applied ?? []) {
    const choice = option?.choices.find(entry => entry.kind === "manual" && entry.training && mark.startsWith(`choice.${entry.key}.`));
    const detail = choice && typedDetail(choice.key, mark.slice(`choice.${choice.key}.`.length));
    if (detail) typedMarks.set(mark, detail);
  }
  const reopened: string[] = [];
  const releasedMark = (mark: string) => {
    const detail = typedMarks.get(mark);
    if (detail === undefined || !lines.some(line => ofDetail(line.key, detail))) return false;
    reopened.push(detail);
    return true;
  };
  const choices = origin.choices?.flatMap(answer => {
    const selections = answer.selections.filter(pick => {
      // An increase is no training line: its released mark says it went.
      const gone = lines.some(line => ofPick(line.key, answer, pick)) || marks.has(`choice.${answer.key}.${pcSaveOf(pick.key)}`);
      const typed = typedDetail(answer.key, pick.label || pick.key);
      if (gone) reopened.push(`choice.${answer.key}.${pick.key}`, ...typed !== undefined ? [typed] : []);
      return !gone;
    });
    if (selections.length === answer.selections.length) return [answer];
    const weights = answer.distribution && selections.flatMap(pick => pick.weight ?? []);
    return selections.length > 0 ? [{ ...answer, selections, ...(weights?.length ? { distribution: weights } : {}) }] : [];
  });
  const kept = (origin.applied ?? []).filter(mark => !releasedMark(mark));
  const ofReopened = (key: string) => reopened.some(detail => ofDetail(key, detail));
  const declined = lines.filter(line => !ofReopened(line.key));
  // A reopened pick's own `prior.` marks go with it.
  const given = new Set(lines.map(line => `${PC_OWN_MARK}${pcLineMark(line.key)}`));
  const stale = (mark: string) => marks.has(mark) || [...marks].some(gone => isPcCappedMarkOf(mark, gone)) || given.has(mark) || (mark.startsWith(PC_PRIOR_MARK) && ofReopened(mark));
  const claims = retained.filter(line => ofReopened(line.key)).flatMap(line => pcTrainingMark(line.apply) ?? []);
  const applied = [...new Set([
    ...kept.filter(mark => !stale(mark)), ...declined.map(line => `${PC_PRIOR_MARK}${pcLineMark(line.key)}`), ...claims.map(identity => `${PC_CLAIM_MARK}${identity}`),
  ])];
  const next: T = { ...origin, applied, ...(choices ? { choices } : {}) };
  if (applied.length === 0) delete next.applied;
  return next;
}

/** A speed a feature picked in another gave the character: it goes with the pick (`pcReleasePickedSpeeds`). One held before has no mark. */
export const pcPickedSpeedMark = (mode: string, distance: number) => `speed.${mode}.${distance}`;
export const TRAIT_MARK = "trait.";

/** The line key a fixed proficiency's grant has in its option's plan. */
export const fixedLineKey = (option: PcCatalogOptionDetail, { kind, value }: PcCatalogProficiency) =>
  kind === "save" ? `${option.id}:save:${value}` : kind === "skill" ? `${option.id}:skill:${value}` : `${option.id}:training:${kind}.${value}`;

/**
 * An option's fixed grants with a `grantId`, by the ownership mark applying them leaves (`grant.<grantId>=<identity>`)
 * and the one accepting them as a second claim leaves (`share.`, Q57).
 */
export function pcGrantMarks(option: PcCatalogOptionDetail): { mark: string; share: string; grant: PcCatalogProficiency }[] {
  const { metadata } = option;
  return [...metadata.proficiencies ?? [], ...metadata.startingProficiencies ?? [], ...metadata.multiclassProficiencies ?? []]
    .flatMap(grant => grant.grantId ? [{ mark: pcGrantMark({ ...grant, grantId: grant.grantId }), share: pcShareMark({ ...grant, grantId: grant.grantId }), grant }] : []);
}
