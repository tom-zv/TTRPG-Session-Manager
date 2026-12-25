import type { SqlExecutor } from "../../../db.js";

/**
 * Number the members of the collections from 0 without gaps, in the order they are shown: files and
 * macros share a single sequence in an sfx collection, and at equal positions files come first.
 * The caller's transaction holds the collections' rows.
 */
export async function closePositionGaps(db: SqlExecutor, collectionIds: number[]): Promise<void> {
  if (!collectionIds.length) return;
  const ids = collectionIds.map(() => "?").join(", ");
  await db.execute(
    `WITH members AS (
       SELECT collection_id, file_id, NULL AS macro_id, position
       FROM collection_files WHERE collection_id IN (${ids})
       UNION ALL
       SELECT collection_id, NULL, macro_id, position
       FROM collection_sfx_macros WHERE collection_id IN (${ids})
     ), ordered AS (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY collection_id ORDER BY position, macro_id, file_id) - 1 AS pos
       FROM members
     )
     UPDATE ordered o
     LEFT JOIN collection_files f ON f.collection_id = o.collection_id AND f.file_id = o.file_id
     LEFT JOIN collection_sfx_macros m ON m.collection_id = o.collection_id AND m.macro_id = o.macro_id
     SET f.position = o.pos, m.position = o.pos`,
    [...collectionIds, ...collectionIds]
  );
}
