import type { BeastDamage, BeastFamilyChoice, BeastForm, PrimalBeast, PrimalBeastAction, PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import type { PcBuild, PcConflictReason, PcPlayState, PcPoolId, PcPoolView, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { beastBranch, beastFeature, type BeastPrintings } from "./pcBeastAwards.js";
import { answerMastery, followBeastMastery, masteryState, needsMasteryAnswer, settleBeastMastery, spentMastery } from "./pcBeastMastery.js";
import { linkedBeastPools, withOneBeastSpell } from "./pcBeastSpell.js";
import { pcSpellItemBonuses } from "./pcCastingItems.js";
import { pcIncapacitated } from "./pcConditions.js";
import { pcHeldMasteries } from "./pcMastery.js";
import { PET_FAMILIES, sameFamily, SPECIALIZATIONS, type BeastSpecialization } from "./pcPetFamilies.js";
import type { PcCommandResult } from "./pcResources.js";
import { hasPcConditionExpired, pcGrantedEffects } from "./pcSheet.js";

type Failure = Extract<PcCommandResult, { ok: false }>;
type Plan = { change: { play?: PcPlayState } } | Failure;
type Completed = Extract<PcRest, { completed: true }>;

export const BEASTS = {
  land: {
    name: "Beast of the Land", size: "Medium", speed: "40 ft. · Climb 40 ft.", darkvision: 60, die: 8, hp: 5,
    scores: { str: 14, dex: 14, con: 15, int: 8, wis: 14, cha: 11 },
    strike: { die: 8, bonus: 2 }, damage: ["bludgeoning", "piercing", "slashing"],
  },
  sea: {
    name: "Beast of the Sea", size: "Medium", speed: "5 ft. · Swim 60 ft.", darkvision: 90, die: 8, hp: 5,
    scores: { str: 14, dex: 14, con: 15, int: 8, wis: 14, cha: 11 },
    strike: { die: 6, bonus: 2 }, damage: ["bludgeoning", "piercing"],
  },
  sky: {
    name: "Beast of the Sky", size: "Small", speed: "10 ft. · Fly 60 ft.", darkvision: 60, die: 6, hp: 4,
    scores: { str: 6, dex: 16, con: 13, int: 8, wis: 14, cha: 11 },
    strike: { die: 4, bonus: 3 }, damage: ["slashing"],
  },
} as const satisfies Record<BeastForm, { damage: readonly BeastDamage[]; [key: string]: unknown }>;

/** The option keys the revised level 3 question is saved under. */
const FORMS: Partial<Record<string, BeastForm>> = {
  "beast-of-the-land": "land", "beast-of-the-sea": "sea", "beast-of-the-sky": "sky",
};
const FORM_CHOICE = "primal-companion";
const isBeastFormChoice = (key: string) => key.split(".").includes(FORM_CHOICE);

/** Whether a build could hold the feature, judged by its links alone. An unanswered form or a missing other grant says nothing. */
export const mayHoldPrimalBeast = (build: PcBuild) => build.classes.some(({ id, level, origin, subclass }) => level >= 3
  && origin.catalogId !== undefined && subclass?.catalogId !== undefined
  && build.features.some(row => row.classId === id && row.source.catalogId !== undefined));

/** Only the revised feature, reached through the revised subclass of a revised Ranger, or through either Beast Master of a
 * Warcraft Hunter. Its catalog IDs are read from the printed keys, so a namesake, another printing or a subclass on loan to
 * another class never matches. */
export function primalBeastGrants(build: PcBuild, printed: BeastPrintings): PrimalBeastGrant[] {
  const { companion, petSpecialization } = printed;
  if (!companion) return [];
  return build.classes.flatMap((entry): PrimalBeastGrant[] => {
    const { id, level } = entry;
    const branch = beastBranch(entry, printed);
    const feature = branch && beastFeature(build, id, companion);
    if (!feature) return [];
    const { warcraft, direct } = branch;
    const answer = feature.choices.find(choice => isBeastFormChoice(choice.key))?.selections[0]?.key;
    const form = answer === undefined ? undefined : FORMS[answer];
    const specialized = direct && level >= 6 && petSpecialization !== undefined && !!beastFeature(build, id, petSpecialization);
    const spellPools = direct ? linkedBeastPools(build, petSpecialization) : [];
    return [{ classId: id, featureId: feature.id, ...(form && { form }), ...(warcraft && { warcraft: {
      ...(specialized && { specialized: true as const }), masteries: pcHeldMasteries(build), ...(spellPools.length && { spellPools }),
    } }) }];
  });
}

const holds = (grant: PrimalBeastGrant, beast: PrimalBeast) => grant.classId === beast.classId && grant.featureId === beast.featureId;

/** The present body with the Ranger who holds it, or the right to summon one. */
export function primalCompanion({ ranger, play, build }: Pick<PcSheet, "ranger" | "play" | "build">) {
  const grants = ranger?.beasts ?? [];
  const stored = play.primalBeast;
  const held = stored && grants.find(grant => holds(grant, stored));
  const grant = held ?? grants[0];
  const level = build.classes.find(entry => entry.id === grant?.classId)?.level;
  return grant && level ? { grant, level, beast: held && stored } : undefined;
}

/** The family of a Hunter's present beast. */
export const petFamily = (grant: PrimalBeastGrant, beast?: PrimalBeast) => grant.warcraft && beast?.family ? PET_FAMILIES[beast.family] : undefined;

/** The specialization that works now: Beast Mastery at level 6, with a family beast within 60 feet. */
export const activeSpecialization = (grant: PrimalBeastGrant, beast?: PrimalBeast): BeastSpecialization | undefined =>
  grant.warcraft?.specialized && !beast?.apart ? petFamily(grant, beast)?.specialization : undefined;

/** The mastery a Hunter gave up, the weapon that pays for it now, the property of the family it was given up for, and
 * whether the present beast is of that family and gains it. */
export function beastMastery(sheet: Pick<PcSheet, "ranger" | "play" | "build">) {
  const companion = primalCompanion(sheet);
  if (!companion?.grant.warcraft) return undefined;
  const { grant, beast } = companion;
  const { open = false, given } = masteryState(sheet.play, grant);
  const pick = spentMastery(given, companion.grant.warcraft.masteries);
  return { open, given, pick, property: given && PET_FAMILIES[given.family].mastery, active: !!pick && !!beast?.hp && sameFamily(beast.family, given?.family) };
}

/** A body and a mastery given up for it end with the feature that gave them. Retaking the feature brings a new one. A body
 * that stays loses the HP above a lowered maximum for good. */
export function settlePrimalBeast(play: PcPlayState, grants: readonly PrimalBeastGrant[] = [], build?: PcBuild): PcPlayState {
  const beast = play.primalBeast;
  const grant = beast && grants.find(row => holds(row, beast));
  let kept = beast && !grant ? withoutPrimalBeast(play) : play;
  if (!build) return kept;
  const level = grant && build.classes.find(entry => entry.id === grant.classId)?.level;
  const max = level && beastMax(grant, beast, level);
  if (max && beast.hp > max) kept = { ...kept, primalBeast: { ...beast, hp: max } };
  return settleBeastMastery(kept, grants, build);
}

/** Play as a build save leaves it: `moved` is the stored build with its feats under the IDs that the save gives them. */
export function settleRangerPlay(
  play: PcPlayState, { stored, moved, build }: { stored: PcBuild | null; moved: PcBuild | null; build: PcBuild }, printed: BeastPrintings | undefined,
): PcPlayState {
  const before = stored && printed ? primalBeastGrants(stored, printed) : [];
  const grants = printed ? primalBeastGrants(build, printed) : [];
  // A use counted by a counter that goes with this save stays used.
  const spent = withOneBeastSpell(withOneBeastSpell(play, before), grants);
  return settlePrimalBeast(followBeastMastery(spent, stored, moved, build), grants, build);
}

export function withoutPrimalBeast(play: PcPlayState): PcPlayState {
  if (!play.primalBeast) return play;
  const next = { ...play };
  delete next.primalBeast;
  return next;
}

/** Whether stored play means death now. A stored condition can outlast its time. */
export const activeDeath = ({ exhaustion, conditions }: PcPlayState, asOf?: number) =>
  rangerDied({ exhaustion, conditions: conditions.filter(condition => !hasPcConditionExpired(condition, asOf)) });

type Vitals = { exhaustion?: number; conditions?: readonly { name: string }[] | null; deathSaveFailures?: number };
/** Dead, not merely at 0 HP. The beast vanishes only then. */
export const rangerDied = ({ exhaustion = 0, conditions, deathSaveFailures = 0 }: Vitals) => deathSaveFailures >= 3 || exhaustion >= 6
  || !!conditions?.some(({ name }) => /^dead$/i.test(name.trim()));

export const primalBeastMax = (form: BeastForm, level: number) => BEASTS[form].hp * (level + 1);
/** The maximum of the body as it is now. Tenacity adds the Ranger level while both are within 60 feet. */
export const beastMax = (grant: PrimalBeastGrant, beast: PrimalBeast, level: number) =>
  primalBeastMax(beast.form, level) + (activeSpecialization(grant, beast) === "tenacity" ? level : 0);
const modifier = (score: number) => Math.floor((score - 10) / 2);

export function primalBeastCasting(sheet: PcSheet, { classId }: PrimalBeastGrant) {
  const wis = sheet.calculated.abilities.wis.modifier;
  const { proficiency } = sheet.calculated;
  const items = pcSpellItemBonuses(sheet.calculated.itemModifiers, sheet.build.classes.find(entry => entry.id === classId));
  // The class's own typed numbers count. Those of a single spell do not.
  const own = sheet.build.spellSources.find(source => source.classId === classId && !source.featureId);
  return {
    wis, proficiency,
    attack: own?.attackOverride ?? proficiency + wis + items.attack + (pcGrantedEffects(sheet.build).attackBonus ?? 0),
    dc: own?.dcOverride ?? 8 + proficiency + wis + items.dc,
  };
}

/** Everything the stored body leaves out, from the Ranger as they are now. */
export function primalBeastStats(form: BeastForm, level: number, { wis, proficiency, attack, dc }: ReturnType<typeof primalBeastCasting>, special?: BeastSpecialization) {
  const { name, size, speed, darkvision, die, scores, strike } = BEASTS[form];
  const abilities = (["str", "dex", "con", "int", "wis", "cha"] as const).map(ability => ({
    ability, score: scores[ability], modifier: modifier(scores[ability]), check: modifier(scores[ability]) + proficiency,
  }));
  return {
    name, size, speed: special === "cunning" ? speed.replace(/\d+/g, feet => String(Number(feet) + 10)) : speed,
    darkvision, die, dice: level, max: primalBeastMax(form, level) + (special === "tenacity" ? level : 0), con: modifier(scores.con),
    ac: 13 + wis, abilities, attack, dc, strike: { die: strike.die, bonus: strike.bonus + wis },
  };
}

/** Unrestricted slots of any level. A resource that merely stands in for a slot is not one. */
export const revivalSlots = (pools: readonly PcPoolView[]) =>
  pools.filter(pool => pool.slotLevel && (pool.kind === "slot" || pool.kind === "pact") && !pool.slotFor);

const refuse = (message: string, reason: PcConflictReason = "eligibility"): Failure =>
  ({ ok: false, issue: { kind: "conflict", reason, message, domain: "play" } });
const GONE = "This beast is no longer the one at your side. Check the current one.";
/** A quick sheet of a copy that does not hold the character's sheet. */
export const BEAST_ELSEWHERE = "This copy doesn’t hold the character’s sheet. Use the copy that does, or the full sheet.";
export const BEAST_IN_COMBAT = "Your Primal Companion can’t be summoned, replaced or revived from the sheet during an encounter.";

export const BEAST_SPELL_IN_COMBAT = "Record the beast’s spell on your sheet after this encounter.";

function body(sheet: PcSheet, grant: PrimalBeastGrant, level: number, damage: BeastDamage, { family, tamed }: BeastFamilyChoice): PrimalBeast | Failure {
  const { classId, featureId } = grant;
  if (!grant.warcraft && (family || tamed)) return refuse("Pet families belong to a Warcraft Hunter’s beast.");
  if (grant.warcraft && !family) return refuse("Choose the beast’s pet family.");
  const pet = family && PET_FAMILIES[family];
  if (pet?.special && !tamed) return refuse(`Taming a ${pet.name} needs a separate ability. Confirm it with your GM.`);
  const form = pet ? pet.form : grant.form;
  if (!form) return refuse("Choose the beast’s form for Primal Companion in Build first.");
  if (!BEASTS[form].damage.some(type => type === damage)) return refuse(`The ${BEASTS[form].name} can’t deal that damage.`);
  const next: PrimalBeast = { classId, featureId, form, damage, ...(family && { family }), hp: 0, stamp: sheet.revisions.play + 1 };
  return { ...next, hp: beastMax(grant, next, level) };
}

export function planPrimalBeast(sheet: PcSheet, action: PrimalBeastAction, spendSlot: (poolId: PcPoolId) => Plan): Plan {
  const companion = primalCompanion(sheet);
  if (!companion) return refuse("Primal Companion comes from the revised Beast Master at Ranger level 3.");
  const { grant, level, beast } = companion;
  const persistent = sheet.context.authority.kind === "persistent";
  if (!persistent && (action.type === "summon" || action.type === "revive" || action.type === "return")) return refuse(BEAST_IN_COMBAT, "liveAuthority");
  const store = (next: PrimalBeast, play = sheet.play): Plan => ({ change: { play: { ...play, primalBeast: next } } });

  if (action.type === "summon") {
    if (beast) return refuse("You already have a beast. Replace it when you finish a Long Rest.");
    if (sheet.vitals.currentHp < 1 || rangerDied(sheet.vitals)) return refuse("Recover first. You can’t summon a beast at 0 HP.");
    if (action.mastery && grant.warcraft && !masteryState(sheet.play, grant).open) return refuse("You can change this mastery when you finish a Long Rest.");
    const next = body(sheet, grant, level, action.damage, action);
    if ("ok" in next) return next;
    const mastery = answerMastery(sheet.play, grant, action.mastery, action.family);
    if (typeof mastery === "string") return refuse(mastery);
    return store(next, mastery ? { ...sheet.play, beastMastery: mastery } : sheet.play);
  }
  if (!beast || beast.stamp !== action.stamp) return refuse(GONE, "stale");
  const max = beastMax(grant, beast, level);
  const hp = Math.min(beast.hp, max);
  const pet = petFamily(grant, beast);
  switch (action.type) {
    case "ownerDied":
      if (sheet.vitals.currentHp > 0 && !rangerDied(sheet.vitals)) return refuse("The beast vanishes only if you die.");
      return { change: { play: withoutPrimalBeast(sheet.play) } };
    case "revive": {
      if (hp || beast.returning) return refuse(hp ? "The beast has not fallen." : "The slot is already spent. The beast returns after 1 minute.");
      if (pcIncapacitated(sheet.vitals)) return refuse("You can’t take a Magic action right now.");
      if (!revivalSlots(sheet.calculated.pools).some(pool => pool.id === action.poolId)) return refuse("Choose a spell slot.", "resource");
      const paid = spendSlot(action.poolId);
      return "ok" in paid ? paid : store({ ...beast, returning: true }, paid.change.play);
    }
    case "return": {
      if (!beast.returning) return refuse("Touch the fallen beast and spend a spell slot first.");
      const next = { ...beast };
      delete next.returning;
      // The Ranger touched it, so it returns beside them.
      delete next.apart;
      return store({ ...next, hp: beastMax(grant, next, level) });
    }
    case "distance": {
      if (!grant.warcraft?.specialized || !pet) return refuse("Only Beast Mastery’s specialization depends on this distance.");
      const next = { ...beast };
      delete next.apart;
      if (!action.within) next.apart = true;
      // HP above a lowered maximum are gone, and coming back restores only the maximum.
      return store({ ...next, hp: Math.min(beast.hp, beastMax(grant, next, level)) });
    }
    case "spell": {
      if (!grant.warcraft?.specialized || !pet) return refuse("The beast’s spell comes from Beast Mastery at Hunter level 6.");
      if (!persistent) return refuse(BEAST_SPELL_IN_COMBAT, "liveAuthority");
      if (!hp) return refuse("The beast has fallen.");
      if (beast.apart) return refuse("The beast must be within 60 feet of you.");
      if (sheet.play.beastSpellSpent) return refuse(`The beast can cast ${SPECIALIZATIONS[pet.specialization].spell} again when you finish a Long Rest.`, "resource");
      return { change: { play: withOneBeastSpell({ ...sheet.play, beastSpellSpent: true }, sheet.ranger?.beasts) } };
    }
  }
  if (!hp) return refuse("The beast has fallen. Revive it, or replace it when you finish a Long Rest.");
  const { amount } = action;
  switch (action.type) {
    case "damage": {
      const temp = beast.tempHp ?? 0;
      return store(withTemp({ ...beast, hp: Math.max(0, hp - Math.max(0, amount - temp)) }, Math.max(0, temp - amount)));
    }
    case "heal":
      if (hp >= max) return refuse("The beast already has full HP.");
      return store({ ...beast, hp: Math.min(max, hp + amount) });
    case "tempHp": return store(withTemp({ ...beast, hp }, amount));
  }
}

/** Temporary HP end with the body they protect. */
function withTemp(beast: PrimalBeast, amount: number) {
  if (amount && beast.hp) return { ...beast, tempHp: amount };
  const next = { ...beast };
  delete next.tempHp;
  return next;
}

/** The beast's share of a rest that was finished. A fallen or returning beast gains nothing from it. */
export function restPrimalBeast(sheet: PcSheet, rested: PcPlayState, rest: Completed): Failure | undefined {
  const companion = primalCompanion(sheet);
  const beast = companion?.beast;
  if (rest.beast && beast?.stamp !== rest.beast.stamp) return refuse(GONE, "stale");
  if (rest.kind === "long") delete rested.beastSpellSpent;
  if (!companion) return;
  const { grant, level } = companion;
  if (grant.warcraft) {
    // Time has passed, so the choice that came with the feature is over. A Long Rest without a beast leaves it to the next one.
    const choice = rest.kind === "long" ? rest.beast : undefined;
    const given = masteryState(sheet.play, grant).given;
    if (given && choice?.replace && choice.family && needsMasteryAnswer(given, choice.family, choice.mastery)) {
      return refuse(`The mastery you gave up was for a ${PET_FAMILIES[given.family].name}. Choose one to give up for the ${PET_FAMILIES[choice.family].name}, or none.`);
    }
    const mastery = answerMastery(sheet.play, grant, choice?.mastery, choice?.replace ? choice.family : beast?.family);
    if (typeof mastery === "string") return refuse(mastery);
    if (mastery) rested.beastMastery = { ...mastery, ...(rest.kind === "long" && !beast && { open: true as const }) };
  }
  if (!beast) return;
  const { die, con, dice, max } = primalBeastStats(beast.form, level, primalBeastCasting(sheet, grant), activeSpecialization(grant, beast));
  let hp = Math.min(beast.hp, max);
  if (rest.kind === "long") {
    const choice = rest.beast;
    if (choice && !choice.replace && (choice.family || choice.tamed || !choice.mastery || !grant.warcraft)) return refuse("Choose what this rest changes for the beast.");
    if (choice?.replace) {
      if (choice.mastery && !grant.warcraft) return refuse("Only a Warcraft Hunter gives a weapon mastery to the beast.");
      const next = body(sheet, grant, level, choice.replace, choice);
      if ("ok" in next) return next;
      rested.primalBeast = next;
    } else if (hp) {
      rested.primalBeast = withTemp({ ...beast, hp: max }, 0);
      delete rested.primalBeast.hitDiceSpent;
    }
    return;
  }
  if (!rest.beast?.hitDice.length) return;
  if (!hp) return refuse("A fallen beast can’t spend Hit Dice.");
  let spent = beast.hitDiceSpent ?? 0;
  for (const roll of rest.beast.hitDice) {
    if (roll > die) return refuse(`Enter a d${die} roll for the beast.`);
    if (spent >= dice || hp >= max) return refuse("The beast has no Hit Die or missing HP left for this roll.", "resource");
    hp = Math.min(max, hp + Math.max(1, roll + con));
    spent += 1;
  }
  rested.primalBeast = { ...beast, hp, hitDiceSpent: spent };
}
