import type { PcCatalogChoice, PcCatalogLinkedOption, PcCatalogOptionDetail } from "./types.js";

const isHidden = (option: PcCatalogLinkedOption) => option.hidden === true;

/**
 * An option's detail as a character in the read's campaign can take it: the references and linked
 * choices a player's read of it returns. A GM's read also names the targets players cannot see (marked
 * `hidden`) so the library can show and author them, but a character's save resolves every link with
 * player visibility and refuses those. Like the player's read, a linked choice left with fewer
 * targets than its count is left out; answers already stored for it stay with the character.
 * Returns `detail` itself when it names no hidden target.
 */
export function assignablePcCatalogDetail(detail: PcCatalogOptionDetail): PcCatalogOptionDetail {
  const linked = detail.choices.some(choice => "options" in choice && choice.options.some(isHidden));
  if (!linked && !detail.references.some(reference => isHidden(reference.option))) return detail;
  return {
    ...detail,
    references: detail.references.filter(reference => !isHidden(reference.option)),
    choices: detail.choices.flatMap<PcCatalogChoice>(choice => {
      if (!("options" in choice)) return [choice];
      const options = choice.options.filter(option => !isHidden(option));
      return options.length >= choice.count ? [{ ...choice, options }] : [];
    }),
  };
}
