import { isCompendiumId } from "shared/domain/compendiumScope.js";
import type { UserDB } from "src/api/users/types.js";
import { effectSourceRecord, type EffectSourceKind } from "shared/DTO/effects/library.js";
import entityModel from "../entities/dnd5e/dnd5eEntityModel.js";
import { fetchItemById, readVisibleItemIds } from "../items/itemModel.js";
import { readPcCatalogOption, readVisiblePcOptionIds } from "../pcCatalog/pcCatalogOptionModel.js";
import { fetchSpellById, readVisibleSpellIds } from "../spells/spellModel.js";
import type { EffectAccess } from "./effectService.js";

const canReadSource: NonNullable<EffectAccess["canReadSource"]> = async (db, viewer, source) => {
  // A player can open their own homebrew without selecting a campaign, but
  // no Compendium read is authorized until they select one.
  const { campaignId, isGm } = viewer;
  if (campaignId === null && !isGm) return false;
  const record = effectSourceRecord(source);
  if (!record || !isCompendiumId(record.id)) return false;
  const { kind, id } = record;
  switch (kind) {
    case "spell": return !!await fetchSpellById(db, id, viewer);
    case "item": return !!await fetchItemById(db, id, viewer);
    case "option": return !!await readPcCatalogOption({ campaignId, includeHidden: isGm, optionId: id }, db);
    case "entity": return !!await entityModel.getEntitySummaryById(viewer, id, db);
  }
};

/** The same answers as canReadSource for many links: one statement per source kind. */
const readableSources: NonNullable<EffectAccess["readableSources"]> = async (db, viewer, links) => {
  const { campaignId, isGm } = viewer;
  const answers = links.map(() => false);
  if (campaignId === null && !isGm) return answers;
  const wanted = new Map<EffectSourceKind, Set<number>>();
  const targets = links.map(source => {
    const record = effectSourceRecord(source);
    if (!record || !isCompendiumId(record.id)) return null;
    const ids = wanted.get(record.kind) ?? new Set<number>();
    wanted.set(record.kind, ids.add(record.id));
    return record;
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
