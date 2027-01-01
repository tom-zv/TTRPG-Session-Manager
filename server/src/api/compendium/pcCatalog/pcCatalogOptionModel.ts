import { isDeepStrictEqual } from "node:util";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { PcPrerequisiteBranch } from "shared/domain/encounters/dnd5e/pcPrerequisites.js";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { pcSpellKey } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { buildSpellLookup, resolveSpell, spellKey } from "shared/domain/dnd5e/spell.js";
import { formerSpellName } from "src/imports/5etools/convert/spell-references.js";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { dnd5ePool, type SqlExecutor } from "src/db.js";
import type {
  PcCatalogAssignmentQuery, PcCatalogChoice, PcCatalogChoiceInput, PcCatalogEdition, PcCatalogKind, PcCatalogLinkedOption, PcCatalogMetadata, PcCatalogOptionAuthoring,
  PcCatalogOptionDetail, PcCatalogOptionIdentity, PcCatalogOrigin, PcCatalogPlacement, PcCatalogReferenceInput, PcCatalogRelationKind, PcCatalogSection, PcCatalogSectionInput,
} from "shared/DTO/pcCatalog/types.js";
import { reprintKeys, type PcCatalogContent, type PcCatalogImportRow, type PcCatalogStoredSection } from "src/imports/5etools/convert/pc-catalog-converter.js";

export interface PcCatalogVisibility {
  /** Null represents the GM's global library context. */
  campaignId: number | null;
  includeHidden?: boolean;
}

/** Apply to both root and joined target aliases. The caller still checks the actor's campaign access. */
export function pcCatalogOptionVisibility(alias: string, scope: PcCatalogVisibility): { sql: string; params: number[] } {
  if (!/^[a-z_]\w*$/i.test(alias)) throw new Error("Invalid catalog SQL alias.");
  const { campaignId } = scope;
  const available = campaignId === null
    ? { sql: `${alias}.deleted_at IS NULL AND ${alias}.availability = 'all'`, params: [] }
    : {
        sql: `${alias}.deleted_at IS NULL
          AND (${alias}.availability = 'all' OR EXISTS (
            SELECT 1 FROM dnd5e.pc_catalog_campaigns WHERE option_id = ${alias}.id AND campaign_id = ?))
          AND EXISTS (SELECT 1 FROM core.campaigns WHERE id = ? AND archived_at IS NULL)`,
        params: [campaignId, campaignId],
      };
  if (scope.includeHidden) return available;

  // A hidden, deleted or out-of-scope option also blocks its descendants through resolved parent
  // edges (subclasses, nested features, lineages and variants), as does a parent edge whose stored
  // kind no longer matches its target. Hidden means the campaign's own flag, else the library
  // default. Unresolved edges have no target ID, so they keep their readable text and do not block
  // the child. The set is uncorrelated so MySQL builds it once per statement; a per-row ancestor
  // walk cost seconds on a full catalog.
  return {
    sql: `${available.sql} AND ${alias}.id NOT IN (
      WITH RECURSIVE blocked(id) AS (
        SELECT b.id FROM dnd5e.pc_catalog_options b
        LEFT JOIN dnd5e.pc_catalog_campaigns bc ON bc.option_id = b.id AND bc.campaign_id = ${campaignId === null ? "NULL" : "?"}
        WHERE b.deleted_at IS NOT NULL OR COALESCE(bc.is_hidden, b.is_hidden) = 1
          OR (b.availability = 'listed' AND bc.option_id IS NULL)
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
    params: campaignId === null ? [] : [...available.params, campaignId],
  };
}

/** The derived origin of an option row (PcCatalogOrigin). */
export const pcCatalogOriginSql = (alias: string) =>
  `IF(${alias}.import_key IS NULL, 'homebrew', IF(${alias}.locally_edited, 'edited', 'imported'))`;

/** Editing the text changes the origin. Only the two official keys carry the fixed hero rule. */
export const pcDemonHunterSql = (alias: string) =>
  `((${alias}.kind = 'class' AND ${alias}.import_key <=> 'class:demon hunter|wow')
    OR (${alias}.kind = 'subclass' AND ${alias}.import_key <=> 'subclass:demon hunter|demon hunter|wow|wow'))`;

export interface PcCatalogPlacementRow {
  availability: "all" | "listed";
  library_hidden: number;
  campaign_hidden: number | null;
  campaign_ids: number[] | null;
}

/** Columns of PcCatalogPlacementRow. Binds the read's campaign ID (or null) once. */
export const pcCatalogPlacementSql = (alias: string) => `${alias}.availability, ${alias}.is_hidden AS library_hidden,
  (SELECT c.is_hidden FROM dnd5e.pc_catalog_campaigns c WHERE c.option_id = ${alias}.id AND c.campaign_id = ?) AS campaign_hidden,
  IF(${alias}.availability = 'listed', (SELECT JSON_ARRAYAGG(c.campaign_id)
    FROM dnd5e.pc_catalog_campaigns c WHERE c.option_id = ${alias}.id), NULL) AS campaign_ids`;

export function projectPcCatalogPlacement(row: PcCatalogPlacementRow, campaignId: number | null): PcCatalogPlacement {
  const hidden = Boolean(row.campaign_hidden ?? row.library_hidden);
  if (row.availability === "listed") return { campaignId, hidden, campaignIds: (row.campaign_ids ?? []).sort((a, b) => a - b) };
  return {
    campaignId: null, hidden, libraryHidden: Boolean(row.library_hidden), overridden: row.campaign_hidden === null ? undefined : true,
  };
}

export interface PcCatalogIdentityRow {
  id: number;
  kind: PcCatalogKind;
  name: string;
  source: string;
  origin: PcCatalogOrigin;
  demon_hunter: number;
  edition: PcCatalogEdition | null;
  level: number | null;
  families: string[];
}

/**
 * A link as stored. An imported link names its target by import key, and `id` stays null while that
 * option is not in the catalog (pending). A homebrew target has no key.
 */
export interface PcCatalogStoredLink {
  relation: PcCatalogRelationKind;
  target: { kind: PcCatalogKind; id: number | null; key: string | null };
  level?: number;
  grantsSubclass?: boolean;
}

/** An option's editable state. `content` refers to `links` by position. */
export interface PcCatalogStoredOption {
  kind: PcCatalogKind;
  name: string;
  source: string;
  edition?: PcCatalogEdition;
  page?: number;
  level?: number;
  families: string[];
  content: PcCatalogContent;
  links: PcCatalogStoredLink[];
}

/**
 * The `official` column: the option as last imported. Its links stay by import key, because a target
 * may be imported later; resolvePcCatalogOfficial turns them into IDs.
 */
export type PcCatalogOfficial = Omit<PcCatalogImportRow, "key" | "upstream">;

interface OptionRow extends RowDataPacket {
  kind: PcCatalogKind;
  name: string;
  source: string;
  edition: PcCatalogEdition | null;
  page: number | null;
  level: number | null;
  families: string[];
  content: PcCatalogContent;
  relation: PcCatalogRelationKind | null;
  target_kind: PcCatalogKind | null;
  target_key: string | null;
  target_id: number | null;
  relation_level: number | null;
  grants_subclass: number | null;
}

interface GrantLinkRow extends PcCatalogIdentityRow, RowDataPacket {
  position: number;
  relation: PcCatalogRelationKind;
  relation_level: number | null;
  content: PcCatalogContent;
}

interface DetailRow extends OptionRow, PcCatalogIdentityRow, PcCatalogPlacementRow {
  kind: PcCatalogKind;
  name: string;
  source: string;
  edition: PcCatalogEdition | null;
  level: number | null;
  families: string[];
  revision: number;
  derived_from_id: number | null;
  position: number | null;
  target_unavailable: number;
  inherited_fey_spells: number | null;
  ranger_grants: number | null;
  printed_spells: PcCatalogMetadata["spellSuggestions"] | null;
  deft_explorer: NonNullable<PcCatalogOptionDetail["deftExplorer"]> | null;
  target: PcCatalogIdentityRow & { repeatable: true | null } | null;
  /** GM reads: the target is out of the players' visibility in the read's campaign. */
  target_hidden?: number | null;
}

export function projectPcCatalogIdentity(row: PcCatalogIdentityRow): PcCatalogOptionIdentity {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    source: row.source,
    origin: row.origin,
    demonHunter: row.demon_hunter ? true : undefined,
    edition: row.edition ?? undefined,
    level: row.level ?? undefined,
    families: row.families.length ? row.families : undefined,
  };
}

const OPTION_COLUMNS = `o.kind, o.name, o.source, o.edition, o.page, o.level, o.families, o.content,
  r.relation, r.target_kind, r.target_key, r.target_id, r.level AS relation_level, r.grants_subclass`;

/** One option from its rows, one per link in position order. */
function storedOption(rows: OptionRow[]): PcCatalogStoredOption {
  const [row] = rows;
  return {
    kind: row.kind, name: row.name, source: row.source, edition: row.edition ?? undefined, page: row.page ?? undefined,
    level: row.level ?? undefined, families: row.families, content: row.content,
    links: rows.flatMap(({ relation, target_kind, target_key, target_id, relation_level, grants_subclass }) => relation && target_kind ? [{
      relation, target: { kind: target_kind, id: target_id, key: target_key },
      level: relation_level ?? undefined, grantsSubclass: Boolean(grants_subclass) || undefined,
    }] : []),
  };
}

/** A link to an option that is not in the catalog yet; a later import resolves it. */
export const isPendingLink = ({ target }: PcCatalogStoredLink) => target.id === null && target.key !== null;

/**
 * The GM's write input for a stored option, mapping each stored position to its target ID whether or
 * not the target is visible. A pending link has no ID: its guards and choices carry its key, and the
 * link itself is server-owned. A link whose target was hard-deleted has neither; its guard no longer
 * applies on read either, so it is dropped here too.
 */
export function pcCatalogAuthoring({ content, links, ...option }: PcCatalogStoredOption): PcCatalogOptionAuthoring {
  const idsAt = (positions: number[] = []) => [...new Set(positions.flatMap(position => links[position]?.target.id ?? []))];
  const pendingAt = (positions: number[] = []) => {
    const keys = new Set(positions.flatMap(position => links[position] && isPendingLink(links[position]) ? links[position].target.key ?? [] : []));
    return keys.size ? [...keys] : undefined;
  };
  const section = ({ title, text, requires }: PcCatalogStoredSection): PcCatalogSectionInput => {
    const requiresOptionIds = idsAt(requires);
    return { title, text, requiresOptionIds: requiresOptionIds.length ? requiresOptionIds : undefined, requiresPendingKeys: pendingAt(requires) };
  };
  const { sections, prerequisites = [], metadata, choices } = content;
  return {
    kind: option.kind, name: option.name, source: option.source, edition: option.edition, level: option.level,
    families: option.families.length ? option.families : undefined,
    sections: sections.map(section),
    prerequisites: prerequisites.length ? prerequisites.map(section) : undefined,
    metadata,
    choices: choices.map<PcCatalogChoiceInput>(choice => {
      if (!("positions" in choice)) return choice;
      const { positions, ...definition } = choice;
      return { ...definition, optionIds: idsAt(positions), pendingKeys: pendingAt(positions) };
    }),
    parentId: links.find(link => link.relation === "parent")?.target.id ?? undefined,
    references: links.flatMap<PcCatalogReferenceInput>(({ relation, target, level, grantsSubclass }) =>
      relation !== "parent" && target.id !== null ? [{ relation, optionId: target.id, level, grantsSubclass: grantsSubclass || undefined }] : []),
  };
}

/**
 * `next` with the server-only prerequisite rules `stored` holds, when an edit leaves them true: the
 * same kind and the same prerequisite text guarded by the same targets. Their guards move to the
 * positions those targets hold in `next`. Any other change drops the rules, so the option's
 * prerequisites are left to its text until an import or a reset restores them.
 */
export function carryPcPrerequisiteRules(stored: PcCatalogStoredOption, next: PcCatalogStoredOption): PcCatalogStoredOption {
  const { prerequisiteRules, ...content } = next.content;
  const without = prerequisiteRules === undefined ? next : { ...next, content };
  const rules = stored.content.prerequisiteRules;
  if (!rules || stored.kind !== next.kind) return without;
  const targetOf = ({ target }: PcCatalogStoredLink) => target.id !== null ? `id:${target.id}` : target.key !== null ? `key:${target.key}` : undefined;
  const guarded = ({ content: { prerequisites = [] }, links }: PcCatalogStoredOption) => prerequisites.map(({ title, text, requires = [] }) => ({
    title: title ?? null, text,
    guards: [...new Set(requires.flatMap(position => links[position] ? targetOf(links[position]) ?? [] : []))].sort(),
  }));
  if (!isDeepStrictEqual(guarded(stored), guarded(next))) return without;
  const positions = new Map<string, number>();
  next.links.forEach((link, position) => {
    const target = targetOf(link);
    if (target !== undefined && !positions.has(target)) positions.set(target, position);
  });
  const moved: PcPrerequisiteBranch[] = [];
  for (const rule of rules) {
    const requires = rule.requires.map(position => stored.links[position] && positions.get(targetOf(stored.links[position]) ?? ""));
    // A guard that no longer names a target cannot be kept, and dropping it would reveal the branch.
    if (requires.some(position => position === undefined)) return without;
    moved.push({ ...rule, requires: requires as number[] });
  }
  return { ...next, content: { ...content, prerequisiteRules: moved } };
}

/** The current stored option for a write. The caller holds the option row's lock. */
export async function lockStoredPcCatalogOption(connection: PoolConnection, id: number): Promise<PcCatalogStoredOption> {
  const [rows] = await connection.execute<OptionRow[]>(
    `SELECT ${OPTION_COLUMNS} FROM dnd5e.pc_catalog_options o
     LEFT JOIN dnd5e.pc_catalog_relations r ON r.option_id = o.id
     WHERE o.id = ? ORDER BY r.position FOR UPDATE`, [id],
  );
  return storedOption(rows);
}

interface ImportTarget extends RowDataPacket {
  id: number;
  import_key: string;
  kind: PcCatalogKind;
}

/**
 * The official option with each link resolved to its current row, also a hidden or deleted one. A
 * target of another kind (the GM changed it) leaves the link pending. A write passes `lock`, which
 * share-locks the targets in ID order like lockTargets, so none changes kind before the links commit.
 */
export async function resolvePcCatalogOfficial(
  executor: SqlExecutor, official: PcCatalogOfficial, { lock = false } = {},
): Promise<PcCatalogStoredOption> {
  const { references, ...option } = official;
  const keys = [...new Set(references.map(({ target }) => target.key))];
  const read = async (column: "id" | "import_key", values: Array<string | number>, locking = "") => {
    if (values.length === 0) return [];
    const [rows] = await executor.execute<ImportTarget[]>(
      `SELECT id, import_key, kind FROM dnd5e.pc_catalog_options WHERE ${column} IN (${values.map(() => "?").join(", ")}) ${locking}`, values,
    );
    return rows;
  };
  // Keys never move to another row. Locking by ID avoids gap locks on keys that are not imported yet.
  const found = await read("import_key", keys);
  const targets = lock ? await read("id", found.map(target => target.id), "ORDER BY id FOR SHARE") : found;
  const byKey = new Map(targets.map(target => [target.import_key, target]));
  return {
    ...option,
    links: references.map(({ target, relation, level, grantsSubclass }) => {
      const match = byKey.get(target.key);
      return { relation, target: { ...target, id: match?.kind === target.kind ? match.id : null }, level, grantsSubclass: grantsSubclass || undefined };
    }),
  };
}

export const pcCatalogParentId = (option: PcCatalogStoredOption) =>
  option.links.find(link => link.relation === "parent")?.target.id ?? undefined;

/**
 * The words a reader sees, without tag syntax. Guarded text can be projected for a visible detail but
 * cannot be used as unconditional search text.
 */
export const pcCatalogSearchText = ({ sections, prerequisites = [] }: Pick<PcCatalogContent, "sections" | "prerequisites">) =>
  stripInlineTags([...sections, ...prerequisites]
    .filter(section => !section.requires?.length)
    .map(({ title, text }) => [title, text].filter(Boolean).join(" ")).join("\n"));

const LIVE_COLUMNS = ["kind", "name", "source", "edition", "page", "level", "families", "search_text", "content"];
const liveValues = (option: PcCatalogStoredOption) => [
  option.kind, option.name, option.source, option.edition ?? null, option.page ?? null, option.level ?? null,
  JSON.stringify(option.families), pcCatalogSearchText(option.content), JSON.stringify(option.content),
];

async function insertLinks(connection: PoolConnection, id: number, links: PcCatalogStoredLink[]): Promise<void> {
  if (links.length === 0) return;
  await connection.execute(
    `INSERT INTO dnd5e.pc_catalog_relations
       (option_id, position, relation, target_kind, target_key, target_id, level, grants_subclass)
     VALUES ${links.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
    links.flatMap(({ relation, target, level, grantsSubclass }, position) =>
      [id, position, relation, target.kind, target.key, target.id, level ?? null, grantsSubclass ? 1 : 0]),
  );
}

export async function insertPcCatalogOption(
  connection: PoolConnection, option: PcCatalogStoredOption,
  { placement = { campaignIds: null, hidden: false }, importKey = null, derivedFromId = null }:
    { placement?: CompendiumPlacement; importKey?: string | null; derivedFromId?: number | null } = {},
): Promise<number> {
  const columns = ["import_key", ...LIVE_COLUMNS, "derived_from_id", "availability", "is_hidden"];
  const [{ insertId }] = await connection.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.pc_catalog_options (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    [importKey, ...liveValues(option), derivedFromId, placement.campaignIds ? "listed" : "all", placement.hidden ? 1 : 0],
  );
  await insertLinks(connection, insertId, option.links);
  if (placement.campaignIds) {
    await insertPcCatalogCampaigns(connection, insertId, placement.campaignIds.map(campaignId => ({ campaignId, hidden: placement.hidden })));
  }
  return insertId;
}

/**
 * Replaces the rules, text and links, and bumps the revision unless `revised` is false, for a change no reader
 * of the words sees. `edited` marks an imported row as edited, or clears the mark.
 */
export async function updatePcCatalogOption(
  connection: PoolConnection, id: number, option: PcCatalogStoredOption,
  { edited, revised = true }: { edited: boolean; revised?: boolean },
): Promise<void> {
  await connection.execute(
    `UPDATE dnd5e.pc_catalog_options SET ${LIVE_COLUMNS.map(column => `${column} = ?`).join(", ")},
       locally_edited = (import_key IS NOT NULL AND ?), revision = revision + ? WHERE id = ?`,
    [...liveValues(option), edited ? 1 : 0, revised ? 1 : 0, id],
  );
  await connection.execute("DELETE FROM dnd5e.pc_catalog_relations WHERE option_id = ?", [id]);
  await insertLinks(connection, id, option.links);
}

export async function insertPcCatalogCampaigns(
  connection: PoolConnection, id: number, rows: Array<{ campaignId: number; hidden: boolean }>,
): Promise<void> {
  if (rows.length === 0) return;
  await connection.query(
    "INSERT INTO dnd5e.pc_catalog_campaigns (option_id, campaign_id, is_hidden) VALUES ?",
    [rows.map(row => [id, row.campaignId, row.hidden])],
  );
}

function visibleSections(sections: PcCatalogStoredSection[], unavailablePositions: ReadonlySet<number>): PcCatalogSection[] {
  return sections.flatMap(({ text, title, requires }) => requires?.some(position => unavailablePositions.has(position)) ? [] : [{ title, text }]);
}

/**
 * The metadata of an option without the name of a class feature this viewer cannot read: a printed pair is labelled with
 * its two features' names (C6c-1-R5). The question and the other side keep theirs.
 */
function pairLabelsFor(
  metadata: PcCatalogMetadata, choices: PcCatalogContent["choices"], unavailablePositions: ReadonlySet<number>,
): PcCatalogMetadata {
  if (!unavailablePositions.size || !metadata.groups?.some(group => group.printed !== undefined)) return metadata;
  return { ...metadata, groups: metadata.groups.map(group => {
    if (group.printed === undefined) return group;
    // A hidden later improvement does not hide the feature it improves.
    const hidden = new Set(choices.flatMap(choice => "positions" in choice && choice.branch?.groupId === group.id && choice.level === group.level
      && choice.positions.some(position => unavailablePositions.has(position)) ? [choice.branch.alternativeId] : []));
    if (!hidden.size) return group;
    return { ...group, ...(hidden.has(group.printed) ? { label: "A class feature" } : {}), alternatives: group.alternatives.map(alternative =>
      !hidden.has(alternative.id) ? alternative : { ...alternative, label: alternative.id === group.printed ? "The printed feature" : "Its replacement" }) };
  }) };
}

/** Resolve the current reference, including a GM replacement, to the spelling used by its import.
 * A deleted printing can identify a held award only. Visibility and new grants still use findGrantSpellIds. */
async function withPrintedGrantKeys(executor: SqlExecutor, metadata: PcCatalogMetadata, row: DetailRow): Promise<PcCatalogMetadata> {
  const suggestions = metadata.spellSuggestions;
  if (!row.ranger_grants || !suggestions) return metadata;
  const grants = suggestions.filter(spell => spell.spellGrant);
  if (!grants.length) return metadata;

  const names = grants.map(spell => spell.name.trim());
  const params = names.map(() => "?").join(", ");
  const [rows] = await executor.execute<(RowDataPacket & {
    name: string; source: string; import_key: string | null; deleted: number; aliases: string[] | null;
  })[]>(
    `SELECT s.name, s.source, s.import_key, s.deleted_at IS NOT NULL AS deleted,
       (SELECT JSON_ARRAYAGG(tag) FROM dnd5e.spell_tags WHERE spell_id = s.id AND tag_type = 'alias') AS aliases
     FROM dnd5e.spells s
     WHERE s.name IN (${params}) OR s.import_key IN (${params})
       OR s.id IN (SELECT spell_id FROM dnd5e.spell_tags WHERE tag_type = 'alias' AND tag IN (${params}))
     ORDER BY s.id`,
    [...names, ...grants.map(spell => spellKey(spell.name, spell.source)), ...names],
  );
  const spells = rows.map(spell => ({ ...spell, aliases: spell.aliases ?? [], formerly: formerSpellName(spell) }));
  const live = buildSpellLookup(spells.filter(spell => !spell.deleted));
  const deleted = buildSpellLookup(spells.filter(spell => spell.deleted));
  return { ...metadata, spellSuggestions: suggestions.map(current => {
    if (!current.spellGrant) return current;
    const spell = resolveSpell(live, current) ?? resolveSpell(deleted, current);
    if (!spell?.import_key || spell.import_key === spellKey(current.name, current.source)) return current;
    const original = spell.formerly ?? spell;
    return { ...current, printedGrantKey: pcSpellKey(current.spellGrant.groupId, original.name.toLowerCase(), original.source.toLowerCase()) };
  }) };
}

/**
 * For each of these feats and optional features, the ones the import names as its other printings: its `reprintedAs`, or
 * theirs. Never by name. Edited, hidden and deleted records count: the pairing is what keeps a held one on Update.
 */
export async function readPcPrintings(executor: SqlExecutor, ids: readonly number[]): Promise<Map<number, number[]>> {
  if (!ids.length) return new Map();
  const read = async (where: string, values: (number | string)[]) => {
    const [rows] = await executor.execute<(RowDataPacket & { id: number; kind: PcCatalogKind; import_key: string; reprinted: unknown })[]>(
      `SELECT id, kind, import_key, upstream->'$.reprintedAs' AS reprinted FROM dnd5e.pc_catalog_options
       WHERE kind IN ('feat', 'optionalFeature') AND import_key IS NOT NULL AND (${where})`,
      values,
    );
    return rows.map(row => ({ id: row.id, key: row.import_key, reprints: reprintKeys(row.kind, row.reprinted) }));
  };
  const marks = (values: readonly unknown[]) => values.map(() => "?").join(", ");
  // The asked records and every one that names a reprint; then those the asked ones name, which name none themselves.
  const named = await read(`id IN (${marks(ids)}) OR JSON_CONTAINS_PATH(upstream, 'one', '$.reprintedAs')`, [...ids]);
  const asked = named.filter(record => ids.includes(record.id));
  const keys = [...new Set(asked.flatMap(record => record.reprints))];
  const records = keys.length ? [...new Map([...named, ...await read(`import_key IN (${marks(keys)})`, keys)].map(record => [record.id, record])).values()] : named;
  return new Map(asked.flatMap(record => {
    const other = records.filter(entry => record.reprints.includes(entry.key) || entry.reprints.includes(record.key)).map(entry => entry.id);
    return other.length ? [[record.id, other]] : [];
  }));
}

export async function readPcCatalogOption(
  query: PcCatalogVisibility & { optionId: number },
  executor: SqlExecutor = dnd5ePool,
): Promise<PcCatalogOptionDetail | null> {
  const root = pcCatalogOptionVisibility("o", query);
  const target = pcCatalogOptionVisibility("t", query);
  // A GM's read joins hidden targets too. Each is marked by the players' rule for this campaign
  // (overrides, listing and hidden ancestors), which is also the one a character's save assigns by.
  const assignable = query.includeHidden ? pcCatalogOptionVisibility("t", { campaignId: query.campaignId }) : undefined;
  const [rows] = await executor.execute<DetailRow[]>(
    `SELECT ${OPTION_COLUMNS}, o.id, ${pcCatalogOriginSql("o")} AS origin, ${pcDemonHunterSql("o")} AS demon_hunter,
          o.revision, o.derived_from_id, ${pcCatalogPlacementSql("o")},
          r.position, r.target_id IS NOT NULL AND t.id IS NULL AS target_unavailable,
          (o.locally_edited AND o.import_key = 'subclass:fey wanderer|ranger|xphb|tce'
            AND t.import_key = 'class:ranger|xphb') AS inherited_fey_spells,
          (o.kind IN ('subclass', 'subclassFeature')
            AND SUBSTRING_INDEX(SUBSTRING_INDEX(o.import_key, '|', 2), '|', -1) = 'ranger') AS ranger_grants,
          CASE WHEN o.import_key = 'subclass:fey wanderer|ranger|xphb|tce'
            THEN o.official->'$.content.metadata.spellSuggestions' END AS printed_spells,
          CASE
            WHEN o.import_key = 'classFeature:deft explorer|demon hunter|wow|2|wow' AND t.import_key = 'class:demon hunter|wow' THEN 'demonHunter'
            WHEN o.import_key = 'classFeature:deft explorer|ranger|xphb|2|xphb' AND t.import_key = 'class:ranger|xphb' THEN 'ranger'
          END AS deft_explorer,
          CASE WHEN t.id IS NOT NULL THEN JSON_OBJECT(
            'id', t.id, 'kind', t.kind, 'name', t.name, 'source', t.source, 'origin', ${pcCatalogOriginSql("t")},
            'demon_hunter', ${pcDemonHunterSql("t")}, 'edition', t.edition, 'level', t.level, 'families', t.families,
            'repeatable', IF(t.kind = 'feat', JSON_EXTRACT(t.content, '$.metadata.repeatable'), NULL)
          ) END AS target${assignable ? `,
          t.id IS NOT NULL AND NOT (${assignable.sql}) AS target_hidden` : ""}
     FROM dnd5e.pc_catalog_options o
     LEFT JOIN dnd5e.pc_catalog_relations r ON r.option_id = o.id
     LEFT JOIN dnd5e.pc_catalog_options t ON t.id = r.target_id AND t.kind = r.target_kind AND ${target.sql}
     WHERE o.id = ? AND ${root.sql}
     ORDER BY r.position`,
    [query.campaignId, ...assignable?.params ?? [], ...target.params, query.optionId, ...root.params],
  );
  const row = rows[0];
  if (!row) return null;
  const targets = new Map<number, PcCatalogLinkedOption>();
  const unavailablePositions = new Set<number>();
  const references = rows.flatMap(row => {
    if (row.position === null || !row.relation) return [];
    if (row.target_unavailable) unavailablePositions.add(row.position);
    if (!row.target) return [];
    const identity = projectPcCatalogIdentity(row.target);
    const option: PcCatalogLinkedOption = {
      ...identity, ...(row.target_hidden ? { hidden: true } : {}), ...(row.target.repeatable ? { repeatable: true } : {}),
    };
    targets.set(row.position, option);
    return [{
      relation: row.relation, option, level: row.relation_level ?? undefined, grantsSubclass: Boolean(row.grants_subclass) || undefined,
    }];
  });
  const parent = rows.find(entry => entry.relation === "parent");
  const { sections, prerequisites, metadata, choices } = row.content;
  // By the players' rule for the GM too: a feat not imported, hidden or out of the campaign. One a choice offers is asked there.
  const chosen = new Set(choices.flatMap(choice => "positions" in choice ? choice.positions : []));
  const unavailableFeat = row.kind === "background" && rows.some(entry => entry.relation === "grant" && entry.target_kind === "feat"
    && !chosen.has(entry.position!) && (entry.target_id === null ? entry.target_key !== null : Boolean(entry.target_unavailable || entry.target_hidden)));
  const printings = await readPcPrintings(executor, [...new Set([...chosen].flatMap(position => {
    const target = targets.get(position);
    return target?.kind === "feat" || target?.kind === "optionalFeature" ? [target.id] : [];
  }))]);
  // A player is not told the ID of a record the campaign does not show; the server's own read holds them all.
  if (!query.includeHidden) {
    const shown = await readVisiblePcOptionIds({ campaignId: query.campaignId, optionIds: [...new Set([...printings.values()].flat())] }, executor);
    for (const [id, others] of printings) {
      const visible = others.filter(other => shown.has(other));
      if (visible.length) printings.set(id, visible);
      else printings.delete(id);
    }
  }
  return {
    ...projectPcCatalogIdentity(row),
    // The option's own parent, without the players' mark: a hidden parent hides this option from them too.
    parent: parent?.target ? projectPcCatalogIdentity(parent.target) : undefined,
    // Moving a progression link edits the option without changing its inherited PHB spell list.
    inheritedFeySpells: parent?.inherited_fey_spells && isDeepStrictEqual(row.printed_spells, metadata.spellSuggestions) ? true : undefined,
    deftExplorer: row.kind === "classFeature" && parent?.target?.kind === "class" ? parent.deft_explorer ?? undefined : undefined,
    placement: query.includeHidden ? projectPcCatalogPlacement(row, query.campaignId) : undefined,
    page: row.page ?? undefined,
    sections: visibleSections(sections, unavailablePositions),
    prerequisiteText: visibleSections(prerequisites ?? [], unavailablePositions).map(section => section.text).join(" or ") || undefined,
    metadata: await withPrintedGrantKeys(executor, pairLabelsFor(metadata, choices, unavailablePositions), row),
    choices: choices.flatMap<PcCatalogChoice>(choice => {
      if (!("positions" in choice)) return [choice];
      const { positions, ...definition } = choice;
      const options = positions.flatMap(position => targets.get(position) ?? [])
        .map(target => printings.has(target.id) ? { ...target, printings: printings.get(target.id)! } : target);
      return options.length >= definition.count ? [{ ...definition, options }] : [];
    }),
    references,
    unavailableFeat: unavailableFeat || undefined,
    authoring: query.includeHidden ? pcCatalogAuthoring(storedOption(rows)) : undefined,
    revision: row.revision,
    derivedFromId: query.includeHidden ? row.derived_from_id ?? undefined : undefined,
  };
}

/**
 * What an option grants by a link, whatever its target's visibility: not what one of its choices offers, and no deleted
 * target. The level is the link's, else a feature's own.
 */
export async function readPcGrantLinks(
  optionId: number, executor: SqlExecutor = dnd5ePool,
): Promise<{ target: PcCatalogOptionIdentity; level?: number }[]> {
  const [rows] = await executor.execute<GrantLinkRow[]>(
    `SELECT r.position, r.relation, r.level AS relation_level, o.content, t.id, t.kind, t.name, t.source,
            ${pcCatalogOriginSql("t")} AS origin, ${pcDemonHunterSql("t")} AS demon_hunter, t.edition, t.level, t.families
     FROM dnd5e.pc_catalog_options o
     JOIN dnd5e.pc_catalog_relations r ON r.option_id = o.id AND r.relation IN ('progression', 'feature', 'grant')
     JOIN dnd5e.pc_catalog_options t ON t.id = r.target_id AND t.kind = r.target_kind AND t.deleted_at IS NULL
     WHERE o.id = ? ORDER BY r.position`,
    [optionId],
  );
  const offered = new Set(rows[0]?.content.choices.flatMap(choice => "positions" in choice ? choice.positions : []));
  return rows.flatMap(row => {
    if (offered.has(row.position)) return [];
    const target = projectPcCatalogIdentity(row);
    const level = row.relation_level ?? (row.relation === "grant" ? undefined : target.level);
    return [{ target, ...(level !== undefined ? { level } : {}) }];
  });
}

interface OptionStateRow extends RowDataPacket {
  id: number;
  revision: number;
  deleted: number;
  casting: number;
  recovery: number;
}

/** Which of these options the query's viewer may read: one statement, the same root rule as readPcCatalogOption. */
export async function readVisiblePcOptionIds(
  query: PcCatalogVisibility & { optionIds: number[] },
  executor: SqlExecutor = dnd5ePool,
): Promise<Set<number>> {
  if (query.optionIds.length === 0) return new Set();
  const root = pcCatalogOptionVisibility("o", query);
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT o.id FROM dnd5e.pc_catalog_options o WHERE o.id IN (${query.optionIds.map(() => "?").join(", ")}) AND ${root.sql}`,
    [...query.optionIds, ...root.params],
  );
  return new Set(rows.map(row => row.id as number));
}

/** The current revision and deletion of the options a character links, whatever their visibility. */
export async function readPcCatalogOptionStates(ids: number[], executor: SqlExecutor = dnd5ePool): Promise<Map<number, { revision: number; deleted: boolean; casting: boolean; recovery: boolean }>> {
  if (ids.length === 0) return new Map();
  const [rows] = await executor.execute<OptionStateRow[]>(
    `SELECT id, revision, deleted_at IS NOT NULL AS deleted,
       JSON_CONTAINS_PATH(content, 'one', '$.metadata.spellcasting') AS casting,
       JSON_UNQUOTE(JSON_EXTRACT(content, '$.metadata.arcaneRecovery')) = 'true' AS recovery
     FROM dnd5e.pc_catalog_options WHERE id IN (${ids.map(() => "?").join(", ")})`, ids,
  );
  return new Map(rows.map(row => [row.id, { revision: row.revision, deleted: Boolean(row.deleted), casting: Boolean(row.casting), recovery: Boolean(row.recovery) }]));
}

export function findAssignablePcOption(
  query: PcCatalogAssignmentQuery,
  executor: SqlExecutor = dnd5ePool,
): Promise<PcCatalogOptionDetail | null> {
  if (!Number.isSafeInteger(query.campaignId) || query.campaignId < 1) return Promise.resolve(null);
  return readPcCatalogOption({ campaignId: query.campaignId, optionId: query.optionId }, executor);
}
