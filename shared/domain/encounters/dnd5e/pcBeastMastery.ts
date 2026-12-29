import type { BeastMastery, BeastMasteryAnswer, PrimalBeastGrant, WeaponMasteryPick } from "shared/DTO/pcSheets/ranger.js";
import type { PcBuild, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { pcOriginAt } from "./pcAcquire/origins.js";
import { pcHeldMasteries, pcHoldsOwner } from "./pcMastery.js";
import { sameFamily, type PetFamily } from "./pcPetFamilies.js";

// A Warcraft Hunter can give up one weapon mastery they hold for the mastery of their beast's family (WoW 35). The choice
// comes with Primal Companion and again at each completed Long Rest. The weapon's answer stays in Build, so no other award
// can take that weapon. The commitment is one weapon in one award, for one pet family. Without that weapon it is idle.

type Gift = NonNullable<BeastMastery["given"]>;
type State = Omit<BeastMastery, "classId" | "featureId">;

/** The mastery that pays now. While its award does not have that weapon, nothing pays and nothing is gained. */
export function spentMastery(given: Gift | undefined, held: readonly WeaponMasteryPick[]): WeaponMasteryPick | undefined {
  return given && held.find(pick => pick.ref === given.ref && pick.key === given.key && pick.weapon === given.weapon);
}

/** The weapon whose mastery its holder can no longer use. */
export const givenWeapon = (play: PcPlayState, build: PcBuild) => spentMastery(play.beastMastery?.given, pcHeldMasteries(build))?.weapon;

const owns = (grant: PrimalBeastGrant, state: BeastMastery) => !!grant.warcraft && grant.classId === state.classId && grant.featureId === state.featureId;

/** What was decided for this feature. Nothing yet means that the choice it came with is still open. */
export function masteryState(play: PcPlayState, grant: PrimalBeastGrant): State {
  const state = play.beastMastery;
  return state && owns(grant, state) ? state : { open: true };
}

/** A Long Rest that brings a different family asks again: a mastery for that family, or none. */
export const needsMasteryAnswer = (given: Gift | undefined, family: PetFamily | undefined, answer?: BeastMasteryAnswer) =>
  !!given && !!family && !answer && !sameFamily(given.family, family);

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
  const { ref, key, weapon } = pick;
  return { ...own, given: { ref, key, weapon, family } };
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

/** The commitment under the ID its feat has after a save moved the feat to another level. `moved` is `stored` with those
 * new IDs, row by row. An award that another option has taken over since is lost. */
export function followBeastMastery(play: PcPlayState, stored: PcBuild | null, moved: PcBuild | null, build: PcBuild): PcPlayState {
  const state = play.beastMastery;
  const given = state?.given;
  if (!given || !stored || !moved) return play;
  const at = stored.features.findIndex(row => `feature:${row.id}` === given.ref);
  const ref = at < 0 ? given.ref : `feature:${moved.features[at].id}` as const;
  const lost = pcOriginAt(moved, ref)?.catalogId !== pcOriginAt(build, ref)?.catalogId;
  if (!lost && ref === given.ref) return play;
  const next = { ...state };
  if (lost) delete next.given;
  else next.given = { ...given, ref };
  return { ...play, beastMastery: next };
}
