import { isCompendiumId } from "shared/domain/compendiumScope.js";
import type { UserDB } from "src/api/users/types.js";
import entityModel from "../entities/dnd5e/dnd5eEntityModel.js";
import { fetchItemById } from "../items/itemModel.js";
import { readPcCatalogOption } from "../pcCatalog/pcCatalogOptionModel.js";
import { fetchSpellById } from "../spells/spellModel.js";
import type { EffectAccess } from "./effectService.js";

const canReadSource: NonNullable<EffectAccess["canReadSource"]> = async (db, viewer, source, binding) => {
  // A player can open their personal library without selecting a campaign, but
  // no Compendium read is authorized until they select one.
  const { campaignId, isGm } = viewer;
  if (campaignId === null && !isGm) return false;
  const local = /^local:(spell|item|option|entity):([1-9]\d*)$/.exec(source.candidateId);
  const id = binding?.id ?? Number(local?.[2]);
  if (!isCompendiumId(id)) return false;
  switch (binding?.kind ?? local?.[1]) {
    case "spell": return !!await fetchSpellById(db, id, viewer);
    case "item": return !!await fetchItemById(db, id, viewer);
    case "option": return !!await readPcCatalogOption({ campaignId, includeHidden: isGm, optionId: id }, db);
    case "entity": return !!await entityModel.getEntitySummaryById(viewer, id, db);
    default: return false;
  }
};

/** The service checks current campaign access inside the read or write transaction. */
export function effectAccess(user: Pick<UserDB, "id" | "is_gm">, campaignId: number | null): EffectAccess {
  return { userId: user.id, isGm: user.is_gm, campaignId, canReadSource };
}
