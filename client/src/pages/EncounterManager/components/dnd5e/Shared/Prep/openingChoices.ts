import type { OpeningHpReview, OpeningVitals } from "shared/domain/encounters/dnd5e/openingHp.js";
import type { OpeningHp, OpeningHpChoice } from "shared/domain/encounters/dnd5e/events/types.js";

export type Choice = OpeningHpChoice["hp"];

/** The GM's starting HP choices and the vitals each was made against. */
export interface Choices {
  /** Set all to full HP. Every PC in the reviewed party then carries a choice, `keep` for a PC taken back out. */
  wholeParty: boolean;
  byPc: ReadonlyMap<number, { hp: Choice; reviewed: OpeningVitals }>;
}

export const noChoices: Choices = { wholeParty: false, byPc: new Map() };

const same = (a: OpeningVitals, b: OpeningVitals) =>
  a.carryRevision === b.carryRevision && a.currentHp === b.currentHp && a.maxHp === b.maxHp && a.fullHp === b.fullHp &&
  a.tempHp === b.tempHp && a.source?.encounterId === b.source?.encounterId &&
  a.source?.instanceId === b.source?.instanceId;

export function setAllFull(review: OpeningHpReview): Choices {
  return { wholeParty: true, byPc: new Map(review.party.map(pc => [pc.instanceId, { hp: "full", reviewed: pc.reviewed }])) };
}

/** An individual choice. Backing one out of a whole-party change keeps the PC as reviewed. */
export function choose(choices: Choices, review: OpeningHpReview, instanceId: number, hp: Choice | undefined): Choices {
  const reviewed = review.party.find(pc => pc.instanceId === instanceId)?.reviewed;
  if (!reviewed) return choices;
  const byPc = new Map(choices.byPc);
  if (hp === undefined) {
    if (choices.wholeParty) byPc.set(instanceId, { hp: "keep", reviewed });
    else byPc.delete(instanceId);
  } else byPc.set(instanceId, { hp, reviewed });
  return { ...choices, byPc };
}

/** What changed on a read after a refusal. Choices made on vitals that moved are dropped, and the
 * GM looks again. Everything else stays, including a whole-party change whose set is the same. */
export function reconcile(choices: Choices, review: OpeningHpReview): { choices: Choices; changed: number[]; setChanged: boolean } {
  const byPc = new Map<number, { hp: Choice; reviewed: OpeningVitals }>();
  const changed: number[] = [];
  for (const [instanceId, choice] of choices.byPc) {
    const now = review.party.find(pc => pc.instanceId === instanceId);
    if (now && same(now.reviewed, choice.reviewed)) byPc.set(instanceId, choice);
    else changed.push(instanceId);
  }
  const setChanged = choices.wholeParty && (review.party.length !== choices.byPc.size ||
    review.party.some(pc => !choices.byPc.has(pc.instanceId)));
  const wholeParty = choices.wholeParty && !setChanged && !changed.length;
  // A set that moved turns Set all into the individual choices that still hold.
  if (!wholeParty) for (const [id, choice] of byPc) if (choice.hp === "keep") byPc.delete(id);
  return { choices: { wholeParty, byPc }, changed, setChanged };
}

export function openingRequest(choices: Choices, review: OpeningHpReview): OpeningHp | undefined {
  const picked = [...choices.byPc].filter(([, { hp }]) => choices.wholeParty || hp !== "keep")
    .map(([instanceId, { hp, reviewed }]) => ({ instanceId, hp, reviewed }));
  if (!picked.length) return undefined;
  return { expectedVersion: review.version, ...(choices.wholeParty ? { wholeParty: true as const } : {}), choices: picked };
}

/** PCs whose start differs from what the sheet carries, for the folded summary. */
export function changedChoices(choices: Choices): number[] {
  return [...choices.byPc].filter(([, choice]) => choice.hp !== "keep").map(([id]) => id);
}
