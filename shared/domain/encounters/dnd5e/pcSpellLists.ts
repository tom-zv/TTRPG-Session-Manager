import type { PcCatalogBranch } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcFeatureChoice, PcOrigin } from "shared/DTO/pcSheets/types.js";
import type { SpellListQuery } from "shared/domain/dnd5e/spell.js";
import { PC_BRANCH_CHOICE, isPcBranchChoice } from "./pcAcquire/branches.js";
import { pcSelectedLineages } from "./pcAcquire/lineage.js";
import { pcCastingListIds } from "./pcAcquire/casting.js";

type OwnerLink = { kind: "class" | "subclass" | "background" | "feat" } | { kind: "lineage"; speciesId: number };

export const PC_LIST_LINEAGE_CHOICE = "lineage";

export type PcSpellListOwner = OwnerLink & {
  optionId: number;
  classLevel: number;
  branches?: PcCatalogBranch[];
};

/** GET spells serializes listOwners as one JSON array alongside listOptionId. */
export interface PcSpellListQuery extends SpellListQuery {
  listOwners?: PcSpellListOwner[];
}

/** Only the casting instance contributes class links. Background, feat and lineage packages follow every caster. */
export function pcSpellListOwners(build: Pick<PcBuild, "background" | "features" | "species">, entry: PcClass): PcSpellListOwner[] {
  if (!pcCastingListIds({ classes: [entry] }).length) return [];
  const { spellcasting, subclassSpellcasting } = entry.rules ?? {};
  if (spellcasting?.progression === "none" && !subclassSpellcasting) return [];

  const owners: PcSpellListOwner[] = [];
  function add(link: OwnerLink, origin?: Pick<PcOrigin, "catalogId" | "choices">, choices: PcFeatureChoice[] = origin?.choices ?? []) {
    if (origin?.catalogId === undefined) return;
    const branches = choices.flatMap(({ key, selections }) => isPcBranchChoice(key) && selections.length
      ? [{ groupId: key.slice(PC_BRANCH_CHOICE.length), alternativeId: selections[0].key }] : []);
    owners.push({ ...link, optionId: origin.catalogId, classLevel: entry.level, ...(branches.length ? { branches } : {}) });
  }
  add({ kind: "class" }, entry.origin);
  add({ kind: "subclass" }, entry.subclass);
  add({ kind: "background" }, build.background);
  for (const feature of build.features) {
    if (feature.category === "feat") add({ kind: "feat" }, feature.source, feature.choices);
  }
  const speciesId = build.species?.catalogId;
  if (speciesId !== undefined) {
    // Imported species use this choice key. The server checks the corresponding visible catalog links.
    for (const { id, feature } of pcSelectedLineages(build, speciesId, PC_LIST_LINEAGE_CHOICE)) {
      add({ kind: "lineage", speciesId }, { catalogId: id }, feature?.choices);
    }
  }
  return owners;
}
