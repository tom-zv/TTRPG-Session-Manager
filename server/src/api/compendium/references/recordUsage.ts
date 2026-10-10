import type { PoolConnection } from "mysql2/promise";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { readFamilyTexts, readReferringEntities, readReferringItems, readReferringOptions, readReferringSpells } from "./referenceModel.js";
import { findCandidates, mentions, type ReferencingIds, type RenamedRecord } from "./renameReferences.js";

const jsonStrings = (value: unknown): string[] => typeof value === "string" ? [value]
  : typeof value === "object" && value !== null ? Object.values(value).flatMap(jsonStrings) : [];

/** The live records whose text has a tag that means the record. */
async function findMentions(connection: PoolConnection, record: RenamedRecord): Promise<ReferencingIds> {
  const ids = await findCandidates(connection, record);
  for (const family of ["entities", "items", "options", "spells"] as const) {
    if (ids[family].size === 0) continue;
    const mentioning = new Set<number>();
    for (const row of await readFamilyTexts(connection, family, [...ids[family]])) {
      if (jsonStrings(row.text).some(text => mentions(text, record))) mentioning.add(row.id);
    }
    ids[family] = mentioning;
  }
  return ids;
}

/**
 * The records that mention `record` in their text, and those in `structured` (which hold a link to
 * it), as a GM finds them in the campaign. The record itself, `self`, is left out.
 */
export async function readRecordUsage(
  connection: PoolConnection, campaignId: number | null, record: RenamedRecord,
  self: { family: keyof ReferencingIds; id: number }, structured: Partial<Record<keyof ReferencingIds, number[]>>,
): Promise<RecordUsage> {
  const found = await findMentions(connection, record);
  const idsOf = (family: keyof ReferencingIds) => {
    const ids = new Set([...found[family], ...structured[family] ?? []]);
    if (family === self.family) ids.delete(self.id);
    return ids.size > 0 ? [...ids] : [0];
  };

  const entities = await readReferringEntities(connection, campaignId, idsOf("entities"));
  const items = await readReferringItems(connection, campaignId, idsOf("items"));
  const spells = await readReferringSpells(connection, campaignId, idsOf("spells"));
  const options = await readReferringOptions(connection, campaignId, idsOf("options"));
  const named = (rows: typeof entities) => rows.map(({ id, name }) => ({ id, name }));
  return {
    entities: named(entities.filter(entity => entity.role !== "pc")),
    items,
    spells,
    options,
    characters: named(entities.filter(entity => entity.role === "pc")),
  };
}
