import type { PcFeatureChoiceSelection } from "shared/DTO/pcSheets/types.js";

export type Pick = PcFeatureChoiceSelection;

/** One choice's answer while the form is open. Weighted picks sit at their weight's position. */
export type ChoiceDraft = {
  picks: Pick[];
  /** weightedAbility: index into the definition's `distributions`. */
  distribution?: number;
  /** weightedAbility: the chosen ability value per weight, by position ("" = not chosen). */
  weighted?: string[];
  /** manual: the free text. */
  text?: string;
  /** Changed since the form opened (an untouched answer is sent back exactly as received). */
  dirty?: boolean;
  /** A default the preview drafted, not the player's answer: it follows the rule until the player picks. */
  fallback?: boolean;
};

export type ChoiceDrafts = Record<string, ChoiceDraft>;

const toggle = (picks: Pick[], pick: Pick, on: boolean) => (on ? [...picks, pick] : picks.filter(entry => entry.key !== pick.key));

const sameTarget = (a: Pick, b: Pick) =>
  (a.catalogId !== undefined && a.catalogId === b.catalogId) || (a.spellId !== undefined && a.spellId === b.spellId);

/**
 * The rows a linked picker lists. A pick the character already holds stands in for the candidate
 * with the same target, so it reads as checked and is sent back exactly as stored (keeping its
 * server key and acquired snapshot). Held picks the current candidates do not include, such as a
 * redacted link or one outside this search, stay listed first.
 */
export function linkedOptions(candidates: Pick[], picks: Pick[]): Pick[] {
  return [
    ...picks.filter(pick => !candidates.some(candidate => sameTarget(candidate, pick))),
    ...candidates.map(candidate => picks.find(pick => sameTarget(pick, candidate)) ?? candidate),
  ];
}

/** What pressing `option` does to `picks` when `count` may be chosen: switch at one, ignore when full. */
export function pressPick(picks: Pick[], option: Pick, count: number): Pick[] {
  const chosen = picks.some(pick => pick.key === option.key);
  if (chosen) return toggle(picks, option, false);
  if (count === 1) return [option];
  return picks.length >= count ? picks : toggle(picks, option, true);
}
