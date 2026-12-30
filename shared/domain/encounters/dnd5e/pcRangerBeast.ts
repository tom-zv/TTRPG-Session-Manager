import type { DnD5eEntityState } from "./entity.js";
import { beastOrder, commandBeast, ownerTurn, planBeastOrder, rangerUnable, type BeastBoard } from "./pcBeastTurn.js";
import type { BeastDamage, BeastFamilyChoice, BeastForm, BeastTurn, DrakeTurn, BondedBeast, PrimalBeast, PrimalBeastAction, PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import type { PcBuild, PcPlayState, PcPoolId, PcPoolView, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { hasFoeSlayer } from "./pcRangerFocus.js";
import { beastBranch, beastFeature, olderCompanion, type BeastPrintings } from "./pcBeastAwards.js";
import {
  BEAST_GONE, changeBeastHp, refuseBeast, restBeastFully, spendBeastDice, type BeastFailure, type BeastPlan,
} from "./pcBeastBody.js";
import { answerMastery, followBeastMastery, masteryState, needsMasteryAnswer, settleBeastMastery, spentMastery } from "./pcBeastMastery.js";
import { linkedBeastPools, withOneBeastSpell } from "./pcBeastSpell.js";
import { bondedMax, planBondedBeast, restBondedBeast, type BondOptions } from "./pcBondedBeast.js";
import { pcSpellItemBonuses } from "./pcCastingItems.js";
import { pcIncapacitated } from "./pcConditions.js";
import { drakeCompanion, planDrake, restDrake, settleDrake } from "./pcDrakewarden.js";
import { pcHeldMasteries } from "./pcMastery.js";
import { PET_FAMILIES, sameFamily, SPECIALIZATIONS, type BeastSpecialization } from "./pcPetFamilies.js";
import { hasPcConditionExpired, pcGrantedEffects } from "./pcSheet.js";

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

/** TCE's stat blocks where they differ from the revised ones. The Ranger's Proficiency Bonus stands in for their Wisdom. */
const OLDER_BEASTS = {
  land: { strike: "Maul", damage: "slashing" }, sea: { strike: "Binding Strike", damage: "piercing or bludgeoning" }, sky: { strike: "Shred", damage: "slashing" },
} as const satisfies Record<BeastForm, object>;
const OLDER_DARKVISION = 60;

/** The option keys the level 3 question is saved under. */
const FORMS: Partial<Record<string, BeastForm>> = {
  "beast-of-the-land": "land", "beast-of-the-sea": "sea", "beast-of-the-sky": "sky",
};
const FORM_CHOICE = "primal-companion";
const isBeastFormChoice = (key: string) => key.split(".").includes(FORM_CHOICE);

/** Whether a build could hold the feature, judged by its links alone. An unanswered form or a missing other grant says nothing. */
export const mayHoldPrimalBeast = (build: PcBuild) => build.classes.some(({ id, level, origin, subclass }) => level >= 3
  && origin.catalogId !== undefined && subclass?.catalogId !== undefined
  && build.features.some(row => row.classId === id && row.source.catalogId !== undefined));

/** The revised feature, reached through the revised subclass of a revised Ranger, or through either revised Beast Master of a
 * Warcraft Hunter. Or the one companion of the 2014 subclass that either parent borrows, which has no pet family. Its catalog
 * IDs are read from the printed keys, so a namesake, another printing or a subclass on loan to another class never matches. */
export function primalBeastGrants(build: PcBuild, printed: BeastPrintings): PrimalBeastGrant[] {
  const { companion, petSpecialization } = printed;
  return build.classes.flatMap((entry): PrimalBeastGrant[] => {
    const { id, level } = entry;
    const branch = beastBranch(entry, printed);
    const older = branch?.older ? olderCompanion(build, id, printed) : undefined;
    const feature = branch?.older ? older?.feature : branch && companion ? beastFeature(build, id, companion, printed) : undefined;
    if (!branch || !feature) return [];
    const { direct } = branch;
    const warcraft = branch.warcraft && !older;
    const answer = feature.choices.find(choice => isBeastFormChoice(choice.key))?.selections[0]?.key;
    const form = answer === undefined ? undefined : FORMS[answer];
    const specialized = direct && level >= 6 && petSpecialization !== undefined && !!beastFeature(build, id, petSpecialization, printed);
    const earned = (at: number, key?: number) => level >= at && key && beastFeature(build, id, key, printed);
    const awards = {
      ...(earned(7, older ? printed.olderTraining : printed.training) && { training: true as const }),
      ...(earned(11, older ? printed.olderFury : printed.fury) && { fury: true as const }),
      ...(earned(15, older ? printed.olderShare : printed.share) && { share: true as const }),
    };
    if (older) return [{ classId: id, featureId: feature.id, printing: older.printing, ...awards, ...(form && { form }) }];
    const revised = {
      ...awards,
      ...(printed.classes && hasFoeSlayer(build, { ...printed, classes: printed.classes }) && { markDie: "1d10" as const }),
    };
    return [{ classId: id, featureId: feature.id, ...revised, ...(form && { form }), ...(warcraft && { warcraft: {
      ...(specialized && { specialized: true as const }), masteries: pcHeldMasteries(build),
    } }) }];
  });
}

type Held = Pick<PrimalBeast, "classId" | "featureId">;
const owns = (grant: PrimalBeastGrant, beast: Held) => grant.classId === beast.classId && grant.featureId === beast.featureId;
const holds = (grant: PrimalBeastGrant, beast: PrimalBeast) => grant.printing === beast.printing && owns(grant, beast);
const bonds = (grant: PrimalBeastGrant, beast: BondedBeast) => grant.printing === "phb" && owns(grant, beast);

/** The one companion of the character: the present one's right, else the first. */
function companionOf({ ranger, play, build }: Pick<PcSheet, "ranger" | "play" | "build">) {
  if (play.drake && drakeCompanion({ ranger, play, build })?.beast) return;
  const grants = ranger?.beasts ?? [];
  const { primalBeast, bondedBeast } = play;
  const summoned = primalBeast && grants.find(grant => holds(grant, primalBeast));
  const bonded = !summoned && bondedBeast ? grants.find(grant => bonds(grant, bondedBeast)) : undefined;
  const grant = summoned ?? bonded ?? grants[0];
  const level = build.classes.find(entry => entry.id === grant?.classId)?.level;
  return grant && level ? { grant, level, beast: summoned && primalBeast, bonded: bonded && bondedBeast } : undefined;
}

/** The present body with the Ranger who holds it, or the right to summon one. */
export function primalCompanion(sheet: Pick<PcSheet, "ranger" | "play" | "build">) {
  const companion = companionOf(sheet);
  if (!companion || companion.grant.printing === "phb") return undefined;
  const { grant, level, beast } = companion;
  return { grant, level, beast };
}

/** The 2014 Ranger's Companion, or the right to bond with one. */
export function bondedCompanion(sheet: Pick<PcSheet, "ranger" | "play" | "build">) {
  const companion = companionOf(sheet);
  if (companion?.grant.printing !== "phb") return undefined;
  const { grant, level, bonded: beast } = companion;
  return { grant, level, beast };
}

/** The one companion of the character with the part of the sheet that holds it. A Drakewarden has a turn even with no drake. */
export function liveCompanion(sheet: Pick<PcSheet, "ranger" | "play" | "build">) {
  const drake = drakeCompanion(sheet);
  if (drake) return { kind: "drake" as const, ...drake };
  const bonded = bondedCompanion(sheet);
  if (bonded) return { kind: "bonded" as const, ...bonded };
  const primal = primalCompanion(sheet);
  return primal && { kind: "primal" as const, ...primal };
}

/** Whether a bound sheet could keep a companion's turn, before its grants are read. */
export const mayKeepCompanionTurn = (build: PcBuild | null, play: PcPlayState | null) =>
  !!(play?.primalBeast ?? play?.beastOnReset ?? play?.bondedBeast ?? play?.drake ?? play?.drakeTurn ?? play?.drakeOnReset)
  || !!build?.pools.some(pool => pool.resourceKey === "drake-s-breath");

export type LiveCompanion = NonNullable<ReturnType<typeof liveCompanion>>;
export type CompanionTurn = BeastTurn & Pick<DrakeTurn, "due">;

/** `turn` as the new record of that companion. A drake's is kept beside its body. */
export function withCompanionTurn(play: PcPlayState, { kind, grant: { classId, featureId } }: Pick<LiveCompanion, "kind"> & { grant: Pick<PrimalBeastGrant, "classId" | "featureId"> }, turn: CompanionTurn | undefined): PcPlayState {
  const next = { ...play };
  const kept = !!turn && Object.values(turn).some(value => value !== undefined);
  const put = <T extends { turn?: BeastTurn }>(beast: T): T => {
    const body = { ...beast };
    if (kept) body.turn = turn;
    else delete body.turn;
    return body;
  };
  if (kind === "primal" && next.primalBeast) next.primalBeast = put(next.primalBeast);
  if (kind === "bonded" && next.bondedBeast) next.bondedBeast = put(next.bondedBeast);
  if (kind === "drake") {
    if (kept) next.drakeTurn = { ...turn, classId, featureId };
    else delete next.drakeTurn;
  }
  return next;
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
  const { bondedBeast } = play;
  const bond = bondedBeast && grants.find(row => bonds(row, bondedBeast));
  let kept = beast && !grant ? withoutPrimalBeast(play) : play;
  if (kept.beastOnReset && !grants.some(row => holds(row, kept.beastOnReset!))) {
    kept = { ...kept };
    delete kept.beastOnReset;
  }
  if (bondedBeast && !bond) {
    kept = { ...kept };
    delete kept.bondedBeast;
  }
  if (!build) return kept;
  const bondLevel = bond && build.classes.find(entry => entry.id === bond.classId)?.level;
  if (bondLevel && bondedBeast.hp > bondedMax(bondedBeast, bondLevel)) kept = { ...kept, bondedBeast: { ...bondedBeast, hp: bondedMax(bondedBeast, bondLevel) } };
  const level = grant && build.classes.find(entry => entry.id === grant.classId)?.level;
  const max = level && beastMax(grant, beast, level);
  if (max && beast.hp > max) kept = { ...kept, primalBeast: { ...beast, hp: max } };
  return settleBeastMastery(kept, grants, build);
}

/** Play as a build save leaves it: `moved` is the stored build with its feats under the IDs that the save gives them. */
export function settleRangerPlay(
  play: PcPlayState, { stored, moved, build }: { stored: PcBuild | null; moved: PcBuild | null; build: PcBuild }, printed: BeastPrintings | undefined,
): PcPlayState {
  const pools = (held: PcBuild | null) => held ? linkedBeastPools(held, printed?.petSpecialization) : [];
  const grants = printed ? primalBeastGrants(build, printed) : [];
  // A use counted by a counter that goes with this save stays used.
  const spent = withOneBeastSpell(withOneBeastSpell(play, pools(stored)), pools(build));
  const kept = settlePrimalBeast(followBeastMastery(spent, stored, moved, build), grants, build);
  return printed ? settleDrake(kept, stored, build, printed) : kept;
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

/** A condition may have expired while the board was saved. Keep ordinary combat conditions. */
export function rangerDiedOnBoard(member: DnD5eEntityState, now: number) {
  return rangerDied({ ...member, conditions: member.conditions?.filter(row => !row.carry || !hasPcConditionExpired(row.carry, now)) });
}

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
export function primalBeastStats(form: BeastForm, level: number, { wis, proficiency, attack, dc }: ReturnType<typeof primalBeastCasting>, special?: BeastSpecialization, printing?: "phb" | "tce") {
  const { name, size, speed, darkvision, die, scores, strike } = BEASTS[form];
  const older = printing === "tce" ? OLDER_BEASTS[form] : undefined;
  const bonus = older ? proficiency : wis;
  const abilities = (["str", "dex", "con", "int", "wis", "cha"] as const).map(ability => ({
    ability, score: scores[ability], modifier: modifier(scores[ability]), check: modifier(scores[ability]) + proficiency,
  }));
  return {
    name, size, speed: special === "cunning" ? speed.replace(/\d+/g, feet => String(Number(feet) + 10)) : speed,
    darkvision: older ? OLDER_DARKVISION : darkvision, die, dice: level, max: primalBeastMax(form, level) + (special === "tenacity" ? level : 0), con: modifier(scores.con),
    ac: 13 + bonus, abilities, attack, dc,
    strike: { name: older?.strike ?? "Beast’s Strike", die: strike.die, bonus: strike.bonus + bonus, ...(older && { damage: older.damage }) },
  };
}

/** Unrestricted slots of any level. A resource that merely stands in for a slot is not one. */
export const revivalSlots = (pools: readonly PcPoolView[]) =>
  pools.filter(pool => pool.slotLevel && (pool.kind === "slot" || pool.kind === "pact") && !pool.slotFor);

/** A quick sheet of a copy that does not hold the character's sheet. */
export const BEAST_ELSEWHERE = "This copy doesn’t hold the character’s sheet. Use the copy that does, or the full sheet.";
export const BEAST_IN_COMBAT = "Your Primal Companion can’t be summoned, replaced or revived from the sheet during an encounter.";

export const BEAST_SPELL_IN_COMBAT = "Record the beast’s spell in Companion turn on My Sheet of the running encounter.";

/** The Strike's damage as asked: a revised beast's type is chosen, TCE prints its own. */
function damageOf({ printing }: PrimalBeastGrant, form: BeastForm, damage: BeastDamage | true | undefined): { damage?: BeastDamage } | BeastFailure {
  if (printing) return damage === undefined || damage === true ? {} : refuseBeast("This beast’s damage type is printed, not chosen.");
  if (damage === undefined || damage === true) return refuseBeast("Choose the Strike’s damage type.");
  return BEASTS[form].damage.some(type => type === damage) ? { damage } : refuseBeast(`The ${BEASTS[form].name} can’t deal that damage.`);
}

function body(sheet: PcSheet, grant: PrimalBeastGrant, level: number, damage: BeastDamage | true | undefined, { family, tamed }: BeastFamilyChoice): PrimalBeast | BeastFailure {
  const { classId, featureId } = grant;
  if (!grant.warcraft && (family || tamed)) return refuseBeast("Pet families belong to a Warcraft Hunter’s beast.");
  if (grant.warcraft && !family) return refuseBeast("Choose the beast’s pet family.");
  const pet = family && PET_FAMILIES[family];
  if (pet?.special && !tamed) return refuseBeast(`Taming a ${pet.name} needs a separate ability. Confirm it with your GM.`);
  const form = pet ? pet.form : grant.form;
  if (!form) return refuseBeast("Choose the beast’s form for Primal Companion in Build first.");
  const strike = damageOf(grant, form, damage);
  if ("ok" in strike) return strike;
  const next: PrimalBeast = { classId, featureId, form, ...strike, ...(grant.printing === "tce" && { printing: "tce" }), ...(family && { family }), hp: 0, stamp: sheet.revisions.play + 1 };
  return { ...next, hp: beastMax(grant, next, level) };
}

export function planPrimalBeast(sheet: PcSheet, action: PrimalBeastAction, spend: (poolId: PcPoolId) => BeastPlan, options: BondOptions & { beastLive?: BeastBoard } = {}): BeastPlan {
  const drake = drakeCompanion(sheet);
  if (drake) return planDrake(sheet, drake, action, spend, options.beastLive);
  if (action.type === "summonDrake" || action.type === "breath") return refuseBeast("Only a Drakewarden can do that.");
  const bonded = bondedCompanion(sheet);
  if (bonded) return planBondedBeast(sheet, bonded, action, options);
  const companion = primalCompanion(sheet);
  if (!companion) return refuseBeast("Primal Companion comes from the Beast Master at Ranger level 3.");
  const { grant, level, beast } = companion;
  if (action.type === "bond") return refuseBeast("A Primal Companion is summoned. Only the 2014 Ranger’s Companion is an existing beast.");
  const persistent = sheet.context.authority.kind === "persistent";
  const board = sheet.context.authority.kind === "live" ? options.beastLive : undefined;
  if (beastOrder(action)) {
    if (!board) return refuseBeast("Use My Sheet on the running board.", "liveAuthority");
    if (!beast || beast.stamp !== action.stamp) return refuseBeast(BEAST_GONE, "stale");
    const turn = planBeastOrder(sheet, grant, beast, action, board);
    return "ok" in turn ? turn : { change: { play: { ...sheet.play, primalBeast: { ...beast, turn } } } };
  }
  if (!persistent && !board && (action.type === "summon" || action.type === "revive" || action.type === "return")) return refuseBeast(BEAST_IN_COMBAT, "liveAuthority");
  const store = (next: PrimalBeast, play = sheet.play): BeastPlan => ({ change: { play: { ...play, primalBeast: next } } });

  if (action.type === "summon") {
    if (beast) return refuseBeast("You already have a beast. Replace it when you finish a Long Rest.");
    if (sheet.vitals.currentHp < 1 || rangerDied(sheet.vitals)) return refuseBeast("Recover first. You can’t summon a beast at 0 HP.");
    if (action.mastery && grant.warcraft && !masteryState(sheet.play, grant).open) return refuseBeast("You can change this mastery when you finish a Long Rest.");
    const next = body(sheet, grant, level, action.damage, action);
    if ("ok" in next) return next;
    const mastery = answerMastery(sheet.play, grant, action.mastery, action.family);
    if (typeof mastery === "string") return refuseBeast(mastery);
    return store(next, mastery ? { ...sheet.play, beastMastery: mastery } : sheet.play);
  }
  if (!beast || beast.stamp !== action.stamp) return refuseBeast(BEAST_GONE, "stale");
  const max = beastMax(grant, beast, level);
  const hp = Math.min(beast.hp, max);
  const pet = petFamily(grant, beast);
  switch (action.type) {
    case "ownerDied":
      if (sheet.vitals.currentHp > 0 && !rangerDied(sheet.vitals)) return refuseBeast("The beast vanishes only if you die.");
      return { change: { play: withoutPrimalBeast(sheet.play) } };
    case "revive": {
      if (hp || beast.returning) return refuseBeast(hp ? "The beast has not fallen." : "The slot is already spent. The beast returns after 1 minute.");
      if (board ? !board.own || rangerUnable(sheet) : pcIncapacitated(sheet.vitals)) return refuseBeast(`You can’t take ${grant.printing ? "an" : "a Magic"} action right now.`);
      if (!revivalSlots(sheet.calculated.pools).some(pool => pool.id === action.poolId)) return refuseBeast("Choose a spell slot.", "resource");
      if (board && !ownerTurn(sheet, beast.turn).action) return refuseBeast("The Magic action needs your action.");
      const paid = spend(action.poolId);
      return "ok" in paid ? paid : store({ ...beast, returning: true, ...(board && {
        returnRound: board.round + 10, turn: { ...beast.turn, action: "magic" as const },
      }) }, paid.change.play);
    }
    case "return": {
      if (!beast.returning) return refuseBeast("Touch the fallen beast and spend a spell slot first.");
      const next = { ...beast };
      if (board && beast.returnRound !== undefined && (board.round < beast.returnRound || board.round === beast.returnRound && !board.own)) {
        return refuseBeast("Wait for a full minute after the touch.");
      }
      delete next.returnRound;
      delete next.returning;
      // The Ranger touched it, so it returns beside them.
      delete next.apart;
      return store({ ...next, hp: beastMax(grant, next, level) });
    }
    case "distance": {
      if (!grant.warcraft?.specialized || !pet) return refuseBeast("Only Beast Mastery’s specialization depends on this distance.");
      const next = { ...beast };
      delete next.apart;
      if (!action.within) next.apart = true;
      // HP above a lowered maximum are gone, and coming back restores only the maximum.
      return store({ ...next, hp: Math.min(beast.hp, beastMax(grant, next, level)) });
    }
    case "spell": {
      if (!grant.warcraft?.specialized || !pet) return refuseBeast("The beast’s spell comes from Beast Mastery at Hunter level 6.");
      if (persistent && (action.cost || action.maneuver)) return refuseBeast("An order needs a running encounter.");
      if (!persistent && (!board || !action.cost)) return refuseBeast(BEAST_SPELL_IN_COMBAT, "liveAuthority");
      if (!hp) return refuseBeast("The beast has fallen.");
      if (beast.apart) return refuseBeast("The beast must be within 60 feet of you.");
      if (sheet.play.beastSpellSpent) return refuseBeast(`The beast can cast ${SPECIALIZATIONS[pet.specialization].spell} again when you finish a Long Rest.`, "resource");
      const play = withOneBeastSpell({ ...sheet.play, beastSpellSpent: true }, sheet.ranger?.beastSpellPools);
      if (!board || !action.cost) return { change: { play } };
      const turn = { ...beast.turn };
      return commandBeast(sheet, grant, turn, { order: "spell", cost: action.cost, maneuver: action.maneuver }, board) ?? store({ ...beast, turn }, play);
    }
  }
  if (!hp) return refuseBeast("The beast has fallen. Revive it, or replace it when you finish a Long Rest.");
  const next = changeBeastHp({ ...beast, hp }, action.type, action.amount, max);
  return "ok" in next ? next : store(next);
}

/** The beast's share of a rest that was finished. A fallen or returning beast gains nothing from it. */
export function restPrimalBeast(sheet: PcSheet, rested: PcPlayState, rest: Completed): BeastFailure | undefined {
  if (rest.kind === "long") {
    delete rested.retiredDrakeUses;
    delete rested.beastSpellSpent;
  }
  const drake = drakeCompanion(sheet);
  if (drake) return restDrake(drake, rested, rest);
  const bonded = bondedCompanion(sheet);
  if (bonded) return restBondedBeast(bonded, rested, rest);
  const companion = primalCompanion(sheet);
  const beast = companion?.beast;
  if (rest.beast && beast?.stamp !== rest.beast.stamp) return refuseBeast(BEAST_GONE, "stale");
  if (!companion) return;
  const { grant, level } = companion;
  if (grant.warcraft) {
    // Time has passed, so the choice that came with the feature is over. A Long Rest without a beast leaves it to the next one.
    const choice = rest.kind === "long" ? rest.beast : undefined;
    const given = masteryState(sheet.play, grant).given;
    if (given && choice?.replace && choice.family && needsMasteryAnswer(given, choice.family, choice.mastery)) {
      return refuseBeast(`The mastery you gave up was for a ${PET_FAMILIES[given.family].name}. Choose one to give up for the ${PET_FAMILIES[choice.family].name}, or none.`);
    }
    const mastery = answerMastery(sheet.play, grant, choice?.mastery, choice?.replace ? choice.family : beast?.family);
    if (typeof mastery === "string") return refuseBeast(mastery);
    if (mastery) rested.beastMastery = { ...mastery, ...(rest.kind === "long" && !beast && { open: true as const }) };
  }
  if (!beast) return;
  const { die, con, dice, max } = primalBeastStats(beast.form, level, primalBeastCasting(sheet, grant), activeSpecialization(grant, beast), grant.printing);
  const hp = Math.min(beast.hp, max);
  if (rest.kind === "long") {
    const choice = rest.beast;
    if (choice && !choice.replace && (choice.family || choice.tamed || !choice.mastery || !grant.warcraft)) return refuseBeast("Choose what this rest changes for the beast.");
    if (choice?.replace) {
      if (choice.mastery && !grant.warcraft) return refuseBeast("Only a Warcraft Hunter gives a weapon mastery to the beast.");
      const next = body(sheet, grant, level, choice.replace, choice);
      if ("ok" in next) return next;
      rested.primalBeast = next;
    } else if (hp) {
      rested.primalBeast = restBeastFully(beast, max);
    }
    return;
  }
  if (!rest.beast?.hitDice.length) return;
  const next = spendBeastDice({ ...beast, hp }, rest.beast.hitDice, { die, dice, con, max });
  if ("ok" in next) return next;
  rested.primalBeast = next;
}
