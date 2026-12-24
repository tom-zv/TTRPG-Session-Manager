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
 * redacted link or one outside this search, stay listed first. The copies of one repeatable option share its row.
 */
export function linkedOptions(candidates: Pick[], picks: Pick[]): Pick[] {
  return [
    ...picks.filter((pick, at) => !candidates.some(candidate => sameTarget(candidate, pick)) && !picks.slice(0, at).some(other => sameTarget(other, pick))),
    ...candidates.map(candidate => picks.find(pick => sameTarget(pick, candidate)) ?? candidate),
  ];
}

/** The picks of one target, the row's own first. */
export const copiesOf = (picks: readonly Pick[], option: Pick): Pick[] => picks.filter(pick => pick.key === option.key || sameTarget(pick, option));

const NEW_COPY = /^new-\d+-\d+$/;

/** Whether a pick is a new copy beside another of its option (`newCopy`), not saved yet. */
export const isNewCopy = (pick: Pick): boolean => NEW_COPY.test(pick.key);

/** One more pick of a repeatable option, under a key of its own. */
export function newCopy(picks: readonly Pick[], { label, catalogId }: Pick): Pick {
  let copy = 2;
  while (picks.some(pick => pick.key === `new-${catalogId}-${copy}`)) copy += 1;
  return { key: `new-${catalogId}-${copy}`, label, catalogId };
}

/** The copies of one option told apart: by what each is for, or by number while it has no target or shares it. */
export function copyNames(picks: readonly Pick[], targets?: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  return new Map(picks.flatMap(pick => {
    const copies = copiesOf(picks, pick);
    if (copies.length < 2) return [];
    const target = targets?.get(pick.key);
    const number = target && copies.filter(copy => targets?.get(copy.key) === target).length === 1 ? "" : ` (${copies.indexOf(pick) + 1})`;
    return [[pick.key, `${pick.label}${target ? ` · ${target}` : ""}${number}`] as const];
  }));
}

/** What pressing `option` does to `picks` when `count` may be chosen: switch at one, ignore when full. */
export function pressPick(picks: Pick[], option: Pick, count: number): Pick[] {
  const chosen = picks.some(pick => pick.key === option.key);
  if (chosen) return toggle(picks, option, false);
  if (count === 1) return [option];
  return picks.length >= count ? picks : toggle(picks, option, true);
}
