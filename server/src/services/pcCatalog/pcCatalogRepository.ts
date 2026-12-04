import type { RowDataPacket } from "mysql2/promise";
import { dnd5ePool, type SqlExecutor } from "src/db.js";
import type {
  PcCatalogAssignmentQuery, PcCatalogChoice, PcCatalogChoiceInput, PcCatalogEdition, PcCatalogKind, PcCatalogOptionAuthoring,
  PcCatalogOptionDetail, PcCatalogOptionIdentity, PcCatalogReferenceInput, PcCatalogRelationKind, PcCatalogSection, PcCatalogSectionInput,
} from "shared/DTO/pcCatalog/types.js";
import type { PcCatalogContent, PcCatalogStoredSection } from "src/utils/5etools/pc-catalog-transformer.js";

export interface PcCatalogVisibility {
  /** Null represents the GM's global library context. */
  campaignId: number | null;
  includeHidden?: boolean;
}

/** Apply to both root and joined target aliases. The caller still checks the actor's campaign access. */
export function pcCatalogOptionVisibility(alias: string, scope: PcCatalogVisibility): { sql: string; params: number[] } {
  if (!/^[a-z_]\w*$/i.test(alias)) throw new Error("Invalid catalog SQL alias.");
  const placement = scope.campaignId === null
    ? { sql: `${alias}.campaign_id IS NULL`, params: [] }
    : {
        sql: `(${alias}.campaign_id IS NULL OR ${alias}.campaign_id = ?)
          AND EXISTS (SELECT 1 FROM core.campaigns WHERE id = ? AND archived_at IS NULL)`,
        params: [scope.campaignId, scope.campaignId],
      };
  if (scope.includeHidden) return placement;

  // A hidden or out-of-scope option also blocks its descendants through resolved parent edges
  // (subclasses, nested features, lineages and variants), as does a parent edge whose stored kind
  // no longer matches its target. Unresolved edges have no target ID, so they keep their readable
  // text and do not block the child. The set is uncorrelated so MySQL builds it once per
  // statement; a per-row ancestor walk cost seconds on a full catalog.
  const outOfScope = scope.campaignId === null ? "b.campaign_id IS NOT NULL" : "b.campaign_id <> ?";
  return {
    sql: `${placement.sql} AND ${alias}.is_hidden = 0 AND ${alias}.id NOT IN (
      WITH RECURSIVE blocked(id) AS (
        SELECT b.id FROM dnd5e.pc_catalog_options b WHERE b.is_hidden = 1 OR ${outOfScope}
        UNION DISTINCT
        SELECT r.option_id
        FROM dnd5e.pc_catalog_relations r
        JOIN dnd5e.pc_catalog_options p ON p.id = r.target_id
        WHERE r.relation = 'parent' AND p.kind <> r.target_kind
        UNION DISTINCT
        SELECT r.option_id
        FROM blocked b
        JOIN dnd5e.pc_catalog_relations r ON r.target_id = b.id AND r.relation = 'parent'
      )
      SELECT id FROM blocked
    )`,
    params: scope.campaignId === null ? [] : [...placement.params, scope.campaignId],
  };
}

export interface PcCatalogIdentityRow {
  id: number;
  kind: PcCatalogKind;
  name: string;
  source: string;
  imported: number;
  edition: PcCatalogEdition | null;
  level: number | null;
  families: string[];
}

interface DetailRow extends PcCatalogIdentityRow, RowDataPacket {
  campaign_id: number | null;
  is_hidden: number;
  page: number | null;
  content: PcCatalogContent;
  position: number | null;
  relation: PcCatalogRelationKind | null;
  target_id: number | null;
  relation_level: number | null;
  grants_subclass: number | null;
  target_unavailable: number;
  target: PcCatalogIdentityRow | null;
}

export function projectPcCatalogIdentity(row: PcCatalogIdentityRow): PcCatalogOptionIdentity {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    source: row.source,
    origin: row.imported ? "imported" : "homebrew",
    edition: row.edition ?? undefined,
    level: row.level ?? undefined,
    families: row.families.length ? row.families : undefined,
  };
}

/**
 * Rebuild the GM's write input from storage, mapping each stored position to its target ID whether
 * or not the target is visible. A link whose target was deleted has no ID; its guard no longer
 * applies on read either, so it is dropped here too.
 */
function authoringInput(row: DetailRow, rows: DetailRow[]): PcCatalogOptionAuthoring {
  const targetIds = new Map<number, number>();
  for (const link of rows) if (link.position !== null && link.target_id !== null) targetIds.set(link.position, link.target_id);
  const idsAt = (positions: number[] = []) => [...new Set(positions.flatMap(position => targetIds.get(position) ?? []))];
  const section = ({ title, text, requires }: PcCatalogStoredSection): PcCatalogSectionInput => {
    const requiresOptionIds = idsAt(requires);
    return { title, text, requiresOptionIds: requiresOptionIds.length ? requiresOptionIds : undefined };
  };
  const references = rows.flatMap<PcCatalogReferenceInput>(({ relation, target_id: optionId, relation_level, grants_subclass }) =>
    relation && relation !== "parent" && optionId !== null
      ? [{ relation, optionId, level: relation_level ?? undefined, grantsSubclass: Boolean(grants_subclass) || undefined }]
      : []);
  const { sections, prerequisites = [], metadata, choices } = row.content;
  return {
    kind: row.kind, name: row.name, source: row.source, edition: row.edition ?? undefined, level: row.level ?? undefined,
    families: row.families.length ? row.families : undefined,
    sections: sections.map(section),
    prerequisites: prerequisites.length ? prerequisites.map(section) : undefined,
    metadata,
    choices: choices.map<PcCatalogChoiceInput>(choice => {
      if (!("positions" in choice)) return choice;
      const { positions, ...definition } = choice;
      return { ...definition, optionIds: idsAt(positions) };
    }),
    parentId: rows.find(link => link.relation === "parent")?.target_id ?? undefined,
    references,
  };
}

function visibleSections(sections: PcCatalogStoredSection[], unavailablePositions: ReadonlySet<number>): PcCatalogSection[] {
  return sections.flatMap(({ text, title, requires }) => requires?.some(position => unavailablePositions.has(position)) ? [] : [{ title, text }]);
}

export async function readPcCatalogOption(
  query: PcCatalogVisibility & { optionId: number },
  executor: SqlExecutor = dnd5ePool,
): Promise<PcCatalogOptionDetail | null> {
  const root = pcCatalogOptionVisibility("o", query);
  const target = pcCatalogOptionVisibility("t", query);
  const [rows] = await executor.execute<DetailRow[]>(
    `SELECT o.id, o.kind, o.name, o.source, o.import_key IS NOT NULL AS imported, o.edition, o.level, o.families,
          o.campaign_id, o.is_hidden, o.page, o.content, r.position, r.relation, r.target_id, r.level AS relation_level, r.grants_subclass,
          r.target_id IS NOT NULL AND t.id IS NULL AS target_unavailable,
          CASE WHEN t.id IS NOT NULL THEN JSON_OBJECT(
            'id', t.id, 'kind', t.kind, 'name', t.name, 'source', t.source, 'imported', t.import_key IS NOT NULL,
            'edition', t.edition, 'level', t.level, 'families', t.families
          ) END AS target
     FROM dnd5e.pc_catalog_options o
     LEFT JOIN dnd5e.pc_catalog_relations r ON r.option_id = o.id
     LEFT JOIN dnd5e.pc_catalog_options t ON t.id = r.target_id AND t.kind = r.target_kind AND ${target.sql}
     WHERE o.id = ? AND ${root.sql}
     ORDER BY r.position`,
    [...target.params, query.optionId, ...root.params],
  );
  const row = rows[0];
  if (!row) return null;
  const targets = new Map<number, PcCatalogOptionIdentity>();
  const unavailablePositions = new Set<number>();
  const references = rows.flatMap(row => {
    if (row.position === null || !row.relation) return [];
    if (row.target_unavailable) unavailablePositions.add(row.position);
    if (!row.target) return [];
    const option = projectPcCatalogIdentity(row.target);
    targets.set(row.position, option);
    return [{
      relation: row.relation, option, level: row.relation_level ?? undefined, grantsSubclass: Boolean(row.grants_subclass) || undefined,
    }];
  });
  const { sections, prerequisites, metadata, choices } = row.content;
  return {
    ...projectPcCatalogIdentity(row),
    parent: references.find(ref => ref.relation === "parent")?.option,
    placement: query.includeHidden ? { campaignId: row.campaign_id, hidden: Boolean(row.is_hidden) } : undefined,
    page: row.page ?? undefined,
    sections: visibleSections(sections, unavailablePositions),
    prerequisiteText: visibleSections(prerequisites ?? [], unavailablePositions).map(section => section.text).join(" or ") || undefined,
    metadata,
    choices: choices.flatMap<PcCatalogChoice>(choice => {
      if (!("positions" in choice)) return [choice];
      const { positions, ...definition } = choice;
      const options = positions.flatMap(position => targets.get(position) ?? []);
      return options.length >= definition.count ? [{ ...definition, options }] : [];
    }),
    references,
    // Imported rules are edited through the importer, and their pending links have no ID to send.
    authoring: query.includeHidden && !row.imported ? authoringInput(row, rows) : undefined,
  };
}

export function findAssignablePcOption(
  query: PcCatalogAssignmentQuery,
  executor: SqlExecutor = dnd5ePool,
): Promise<PcCatalogOptionDetail | null> {
  if (!Number.isSafeInteger(query.campaignId) || query.campaignId < 1) return Promise.resolve(null);
  return readPcCatalogOption({ campaignId: query.campaignId, optionId: query.optionId }, executor);
}
