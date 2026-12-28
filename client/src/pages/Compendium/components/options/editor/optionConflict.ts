import { isTextSuggestion, type PcCatalogOptionAuthoring, type PcCatalogRevisionConflict } from "shared/DTO/pcCatalog/types.js";
import { parseInlineTags } from "shared/domain/dnd5e/richText.js";
import { diffFields } from "../../provenance/diffFields.js";

/** Compare the two stored copies. The GM may already have changed these fields in the draft. */
function namedReferences(option: PcCatalogOptionAuthoring) {
  const references = new Set<string>();
  const add = (type: string, { name, source }: { name: string; source?: string }) =>
    references.add(`${type} “${name}”${source ? ` (${source})` : ""}`);
  for (const choice of option.choices) {
    if (choice.kind === "spell") {
      if (choice.startsAs) add("spell", choice.startsAs);
      for (const name of choice.filter.names ?? []) add("spell", { name });
    } else if ("values" in choice) {
      for (const value of choice.values) if (value.item) add("item", value.item);
    }
  }
  for (const spell of option.metadata.spellSuggestions ?? []) add("spell", spell);
  for (const item of option.metadata.equipmentSuggestions ?? []) if (!isTextSuggestion(item)) add("item", item);
  for (const { title, text } of [...option.sections, ...option.prerequisites ?? []]) {
    for (const token of parseInlineTags(`${title ?? ""} ${text}`)) if (token.type !== "text") add(token.type, token);
  }
  return references;
}

export function optionConflictMessage(base: PcCatalogOptionAuthoring, { authoring, revision }: PcCatalogRevisionConflict): string {
  const before = namedReferences(base);
  const after = namedReferences(authoring);
  const removed = [...before].find(name => !after.has(name));
  const added = [...after].find(name => !before.has(name));
  const fields = diffFields(base, authoring, { optionalKeys: Object.keys(base) }).map(change => change.label);
  const changes = fields.length ? ` Changes affect ${fields.slice(0, 3).join(", ")}${fields.length > 3 ? " and more" : ""}.` : "";
  const example = added && removed ? ` The saved option now refers to ${added} instead of ${removed}.`
    : added ? ` The saved option now refers to ${added}.`
    : removed ? ` The saved option no longer refers to ${removed}.` : "";
  return `Not saved. This option changed to revision ${revision}.${changes}${example} Your draft is intact. Save again to overwrite revision ${revision} with this draft.`;
}
