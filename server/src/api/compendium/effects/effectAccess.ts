import { isCompendiumId } from "shared/domain/compendiumScope.js";
import type { UserDB } from "src/api/users/types.js";
import type { EffectSourceKind } from "shared/DTO/effects/library.js";
import entityModel from "../entities/dnd5e/dnd5eEntityModel.js";
import { fetchItemById, readVisibleItemIds } from "../items/itemModel.js";
import { readPcCatalogOption, readVisiblePcOptionIds } from "../pcCatalog/pcCatalogOptionModel.js";
import { fetchSpellById, readVisibleSpellIds } from "../spells/spellModel.js";
import type { EffectAccess } from "./effectService.js";

const LOCAL_SOURCE = /^local:(spell|item|option|entity):([1-9]\d*)$/;

const canReadSource: NonNullable<EffectAccess["canReadSource"]> = async (db, viewer, source, binding) => {
  // A player can open their personal library without selecting a campaign, but
  // no Compendium read is authorized until they select one.
  const { campaignId, isGm } = viewer;
  if (campaignId === null && !isGm) return false;
  const local = LOCAL_SOURCE.exec(source.candidateId);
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

/** The same answers as canReadSource for many links: one statement per source kind. */
const readableSources: NonNullable<EffectAccess["readableSources"]> = async (db, viewer, links) => {
  const { campaignId, isGm } = viewer;
  const answers = links.map(() => false);
  if (campaignId === null && !isGm) return answers;
  const wanted = new Map<EffectSourceKind, Set<number>>();
  const targets = links.map(({ source, binding }) => {
    const local = LOCAL_SOURCE.exec(source.candidateId);
    const id = binding?.id ?? Number(local?.[2]);
    const kind = binding?.kind ?? local?.[1] as EffectSourceKind | undefined;
    if (!isCompendiumId(id) || !kind) return null;
    const ids = wanted.get(kind) ?? new Set<number>();
    wanted.set(kind, ids.add(id));
    return { kind, id };
  });
  const listed = (kind: EffectSourceKind) => [...wanted.get(kind) ?? []];
  const [spell, item, option, entity] = await Promise.all([
    readVisibleSpellIds(db, listed("spell"), viewer),
    readVisibleItemIds(db, listed("item"), viewer),
    readVisiblePcOptionIds({ campaignId, includeHidden: isGm, optionIds: listed("option") }, db),
    entityModel.getVisibleEntityIds(viewer, listed("entity"), db),
  ]);
  const visible: Record<EffectSourceKind, Set<number>> = { spell, item, option, entity };
  return targets.map(target => !!target && visible[target.kind].has(target.id));
};

/** The service checks current campaign access inside the read or write transaction. */
export function effectAccess(user: Pick<UserDB, "id" | "is_gm">, campaignId: number | null): EffectAccess {
  return { userId: user.id, isGm: user.is_gm, campaignId, canReadSource, readableSources };
}
