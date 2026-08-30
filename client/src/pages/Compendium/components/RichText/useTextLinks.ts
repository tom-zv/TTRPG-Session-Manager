import { useItemLinks } from "../items/ItemLink.js";
import { renderSpellLink } from "../spells/SpellLink.js";
import { useReferenceLinks } from "./ReferenceLinks.js";

/** RichText's renderers for every kind of mention in one document; disabled, all of them are plain text. */
export function useTextLinks(texts: ReadonlyArray<string | undefined>, options: { enabled?: boolean } = {}) {
  const renderItem = useItemLinks(texts, options);
  const renderReference = useReferenceLinks(texts, options);
  return { renderItem, renderReference, renderSpell: options.enabled === false ? undefined : renderSpellLink };
}
