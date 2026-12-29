import type { BeastMastery, BeastMasteryAnswer, PrimalBeastGrant, WeaponMasteryPick } from "shared/DTO/pcSheets/ranger.js";
import type { PcBuild, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { pcHeldMasteries, pcHoldsOwner } from "./pcMastery.js";
import { PET_FAMILIES, type BeastProperty, type PetFamily } from "./pcPetFamilies.js";

// A Warcraft Hunter can give up one weapon mastery they hold for the mastery of their beast's family (WoW 35). The choice
// comes with Primal Companion and again at each completed Long Rest. The weapon's answer stays in Build, so no other award
// can take that weapon. The commitment names the award's place and not only the weapon: another answer there pays instead.

type Gift = NonNullable<BeastMastery["given"]>;
type State = Omit<BeastMastery, "classId" | "featureId">;

/** The mastery that pays now. An unanswered award pays nothing, and gives nothing until it is answered again. */
export function spentMastery(given: Gift | undefined, held: readonly WeaponMasteryPick[]): WeaponMasteryPick | undefined {
  if (!given) return undefined;
  const award = held.filter(pick => pick.ref === given.ref && pick.key === given.key);
  return award.find(pick => pick.weapon === given.weapon) ?? award[Math.min(given.at, award.length - 1)];
}

/** The weapon whose mastery its holder can no longer use. */
export const givenWeapon = (play: PcPlayState, build: PcBuild) => spentMastery(play.beastMastery?.given, pcHeldMasteries(build))?.weapon;

const owns = (grant: PrimalBeastGrant, state: BeastMastery) => !!grant.warcraft && grant.classId === state.classId && grant.featureId === state.featureId;

/** What was decided for this feature. Nothing yet means that the choice it came with is still open. */
export function masteryState(play: PcPlayState, grant: PrimalBeastGrant): State {
  const state = play.beastMastery;
  return state && owns(grant, state) ? state : { open: true };
}

/** Stores the answer and closes the choice, or says why it cannot stand. No answer keeps what was given before. */
export function answerMastery(play: PcPlayState, grant: PrimalBeastGrant, answer?: BeastMasteryAnswer, family?: PetFamily): BeastMastery | string | undefined {
  const { classId, featureId, warcraft } = grant;
  if (!warcraft) return answer && "Only a Warcraft Hunter gives a weapon mastery to the beast.";
  const own = { classId, featureId };
  if (answer === "none") return own;
  if (!answer) {
    const { given } = masteryState(play, grant);
    return { ...own, ...(given && { given }) };
  }
  const pick = warcraft.masteries.find(row => row.ref === answer.ref && row.key === answer.key && row.weapon === answer.weapon);
  if (!pick || !family) return "Choose a weapon mastery you have.";
  const { ref, key, at, weapon } = pick;
  const property: BeastProperty = PET_FAMILIES[family].mastery;
  return { ...own, given: { ref, key, at, weapon, property } };
}

/** The choice ends with the feature or with the class, subclass or feat that paid. A changed Build answer moves nothing. */
export function settleBeastMastery(play: PcPlayState, grants: readonly PrimalBeastGrant[], build: PcBuild): PcPlayState {
  const state = play.beastMastery;
  if (!state) return play;
  const kept = grants.some(grant => owns(grant, state));
  if (kept && (!state.given || pcHoldsOwner(build, state.given.ref))) return play;
  const next = { ...play };
  delete next.beastMastery;
  if (kept) next.beastMastery = { classId: state.classId, featureId: state.featureId };
  return next;
}
