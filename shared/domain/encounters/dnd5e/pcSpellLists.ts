import type { PcCatalogBranch } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcFeatureChoice, PcOrigin } from "shared/DTO/pcSheets/types.js";
import type { SpellListQuery } from "shared/domain/dnd5e/spell.js";
import { PC_BRANCH_CHOICE, isPcBranchChoice, pcCastingListIds } from "./pcAcquire.js";

export interface PcSpellListOwner {
  kind: "class" | "subclass" | "background" | "feat";
  optionId: number;
  classLevel: number;
  branches?: PcCatalogBranch[];
}

/** GET spells serializes listOwners as one JSON array alongside listOptionId. */
export interface PcSpellListQuery extends SpellListQuery {
  listOwners?: PcSpellListOwner[];
}

/** Only the casting instance contributes class links. Background and feat packages follow every caster. */
export function pcSpellListOwners(build: Pick<PcBuild, "background" | "features">, entry: PcClass): PcSpellListOwner[] {
  if (!pcCastingListIds({ classes: [entry] }).length) return [];
  const { spellcasting, subclassSpellcasting } = entry.rules ?? {};
  if (spellcasting?.progression === "none" && !subclassSpellcasting) return [];

  const owners: PcSpellListOwner[] = [];
  function add(kind: PcSpellListOwner["kind"], origin?: PcOrigin, choices: PcFeatureChoice[] = origin?.choices ?? []) {
    if (origin?.catalogId === undefined) return;
    const branches = choices.flatMap(({ key, selections }) => isPcBranchChoice(key) && selections.length
      ? [{ groupId: key.slice(PC_BRANCH_CHOICE.length), alternativeId: selections[0].key }] : []);
    owners.push({ kind, optionId: origin.catalogId, classLevel: entry.level, ...(branches.length ? { branches } : {}) });
  }
  add("class", entry.origin);
  add("subclass", entry.subclass);
  add("background", build.background);
  for (const feature of build.features) {
    if (feature.category === "feat") add("feat", feature.source, feature.choices);
  }
  return owners;
}
