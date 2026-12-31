import { saveCatalog } from "src/api/compendium/entities/dnd5e/catalogModel.js";
import { catalogChange, type CatalogReview } from "./catalogReview.js";
import { prepareRename, retryRename, sameRecord, StaleRename } from "src/api/compendium/references/renameReferences.js";
import { audioPool, corePool, dnd5ePool, withTransaction } from "src/db.js";
import type { PoolConnection } from "mysql2/promise";
import type { DnD5eEntityWriteDB } from "src/api/compendium/entities/dnd5e/types.js";
import {
  insertCoreEntity,
  updateCoreEntity,
} from "src/api/compendium/entities/entityModel.js";
import {
  readEntity,
  insertEntity as insertDnd5eEntity,
  updateEntity as updateDnd5eEntity,
} from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import {
  entityImportKey,
  fillReactions,
  findImportedEntity,
  isStoredEntityCurrent,
  lockImportedEntity,
  replaceImportedEntityTags,
  refreshEntityOfficial,
  setEntityRevision,
  writeEntityProvenance,
  writeImportedEntityTags,
  type EntityProvenanceWrite,
  type ImportedEntityRow,
} from "./5eToolsEntityImportModel.js";
import { registerOfficialSource, vocabularyCodes } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { transform5eToolsMonster } from "src/imports/5etools/convert/monster-converter.js";
import type { Replacements } from "src/imports/5etools/convert/replacements.js";
import { dnd5eEntityWriteDbToOfficial } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import type {
  FiveEToolsMonster,
  EntityTagDB,
} from "src/imports/5etools/convert/monster-converter.js";

export type FiveEToolsImportMode = "insert" | "upsert" | "skip";

export interface FiveEToolsImportOptions {
  mode?: FiveEToolsImportMode;
  continueOnError?: boolean;
  /** Overwrite entities edited in the app (locally_edited = 1) too, which clears the flag. Never restores a deleted one. */
  force?: boolean;
  /** Upstream commit or input hash, stored in import_revision. */
  revision?: string;
  /** Trusted offline approvals by import key. The CLI supplies those in `creatureCatalog.json`. */
  catalogReviews?: ReadonlyMap<string, CatalogReview>;
  /** Moves references off left-out records; absent for --file. */
  replacements?: Replacements;
}

export interface FiveEToolsImportItemResult {
  name: string;
  source?: string;
  entityId?: number;
  status: "inserted" | "updated" | "unchanged" | "skipped" | "failed";
  reason?: string;
  warnings: string[];
  error?: string;
}

export interface FiveEToolsImportResult {
  total: number;
  inserted: number;
  updated: number;
  /** Already held what this import would write: at most `import_revision` was written. */
  unchanged: number;
  skipped: number;
  failed: number;
  /** Set when a failure stopped the run (no --continue-on-error); later records were not attempted. */
  stoppedAt?: string;
  results: FiveEToolsImportItemResult[];
}

export const ENTITY_SKIP_REASONS = {
  deleted: "deleted in the app",
  exists: "already imported",
  edited: "edited in the app (use --force to overwrite)",
} as const;

interface WritePayload {
  entity: DnD5eEntityWriteDB;
  tags: EntityTagDB[];
  provenance: EntityProvenanceWrite;
  reactions?: number;
}

type Written = Pick<FiveEToolsImportItemResult, "reason"> & { entityId: number; status: "inserted" | "updated" | "unchanged" | "skipped" };

// Provenance lives in dnd5e.entities columns; the other tags stay in entity_tags.
const PROVENANCE_TAG_TYPES = new Set(["source", "page"]);
const MAX_PAGE = 65_535;

/**
 * Imports monsters one transaction each. Rows are matched by import_key, so a rename in the app
 * keeps the match. A row edited in the app is skipped unless `force`. A row that already holds what
 * the import would write is `unchanged` and keeps its live columns and child rows. An overwrite that
 * changes the name or source repairs the references to the creature, as a rename in the app does.
 * Those repaired rows are not counted. The book of each creature it writes or refreshes becomes an
 * official source with it.
 */
export async function import5eToolsEntities(
  monsters: FiveEToolsMonster[],
  options: FiveEToolsImportOptions = {}
): Promise<FiveEToolsImportResult> {
  const mode = options.mode ?? "upsert";

  const summary: FiveEToolsImportResult = {
    total: monsters.length,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    failed: 0,
    results: [],
  };

  const vocabulary = await vocabularyCodes();

  for (const monster of monsters) {
    const transformed = transform5eToolsMonster(monster, options.replacements);
    const label = { name: transformed.entity.name, source: transformed.source };
    const warnings = [...transformed.warnings];

    try {
      assertKnownTerms(transformed.entity, vocabulary);
      const provenance = importProvenance(
        transformed.entity, transformed.tags, transformed.page, warnings, options.revision ?? null,
      );
      const payload: WritePayload = {
        entity: transformed.entity,
        tags: transformed.tags.filter(tag => !PROVENANCE_TAG_TYPES.has(tag.tag_type)),
        provenance,
        reactions: transformed.reactions,
      };
      const written = await retryRename(() =>
        withTransaction(corePool, async connection => {
          const result = await writeMonster(connection, payload, mode, options);
          // Last, since the app also locks a creature before its source.
          if ((mode === "upsert" || result.status !== "skipped") && provenance.source.trim()) {
            await registerOfficialSource(connection, provenance.source);
          }
          return result;
        }, "READ COMMITTED"));
      summary[written.status] += 1;
      summary.results.push({ ...label, ...written, warnings });
    } catch (error) {
      summary.failed += 1;
      summary.results.push({
        ...label,
        status: "failed",
        warnings,
        error: error instanceof Error ? error.message : String(error),
      });

      if (!options.continueOnError) {
        summary.stoppedAt = `${label.name}|${label.source ?? ""}`;
        break;
      }
    }
  }

  return summary;
}

/** What this run does with the creature, given its stored row. */
async function decide(
  connection: PoolConnection, existing: ImportedEntityRow | undefined, payload: WritePayload,
  mode: FiveEToolsImportMode, force: boolean | undefined,
): Promise<{ skipReason?: string; current: boolean; renames: boolean }> {
  if (!existing) return { current: false, renames: false };
  if (mode === "insert") throw new Error(`${ENTITY_SKIP_REASONS.exists} (use --mode upsert or skip)`);
  const skipReason = mode === "skip" ? ENTITY_SKIP_REASONS.exists
    : existing.deleted ? ENTITY_SKIP_REASONS.deleted
    : existing.locallyEdited && !force ? ENTITY_SKIP_REASONS.edited : undefined;
  if (skipReason) return { skipReason, current: false, renames: false };
  // An edited row that is not skipped is forced, and is then overwritten whatever it holds.
  const current = !existing.locallyEdited && await isStoredEntityCurrent(connection, existing, payload.provenance, payload.tags);
  // Player characters are not link targets.
  return { current, renames: !current && existing.role !== "pc" && !sameRecord(nameOf(existing), upstreamName(payload)) };
}

const nameOf = ({ name, source }: { name: string; source: string }) => ({ name, source });
const upstreamName = ({ entity, provenance }: WritePayload) => ({ name: entity.name, source: provenance.source });

/** One attempt at a creature, in its transaction. Counts nothing: a stale or deadlocked attempt runs again. */
async function writeMonster(
  connection: PoolConnection, payload: WritePayload, mode: FiveEToolsImportMode, options: FiveEToolsImportOptions,
): Promise<Written> {
  const { provenance } = payload;
  const to = upstreamName(payload);
  // Records that refer to a renamed creature are locked before it, as in the app, so an overwrite that
  // changes the name (a forced import undoing a rename) is planned from an unlocked read.
  const before = await findImportedEntity(connection, provenance.importKey);
  const repair = before && !sameRecord(nameOf(before), to) && (await decide(connection, before, payload, mode, options.force)).renames
    ? await prepareRename(connection, "creature", before.id, nameOf(before), to)
    : null;

  const existing = before && await lockImportedEntity(connection, before.id);
  const { skipReason, current, renames } = await decide(connection, existing, payload, mode, options.force);
  if (renames !== (repair !== null) || renames && before && existing && !sameRecord(nameOf(existing), nameOf(before))) {
    throw new StaleRename("The creature was renamed during the import.");
  }

  if (existing && skipReason) {
    // `--mode skip` leaves the row untouched. Otherwise the live row stays as the GM left it,
    // but its upstream version and revision follow the import.
    if (mode !== "skip") {
      await refreshEntityOfficial(connection, existing, provenance);
      const change = catalogChange(existing.catalog, provenance);
      if (change) await saveCatalog(connection, existing.id, change);
    }
    return { entityId: existing.id, status: "skipped", reason: skipReason };
  }

  let entityId: number;
  if (existing && current) {
    entityId = existing.id;
    if (existing.revision !== provenance.revision) await setEntityRevision(connection, entityId, provenance.revision);
  } else {
    if (existing) {
      entityId = await updateImportedEntity(connection, existing.id, payload);
      await repair?.();
    } else {
      entityId = await insertImportedEntity(connection, payload);
    }
    await writeEntityProvenance(connection, entityId, provenance);
  }

  const filled = payload.reactions !== undefined && await fillReactions(connection, entityId, payload.reactions);

  // Force replaces the stat block, but does not grant approval for an edited creature.
  const review = existing?.locallyEdited ? undefined : options.catalogReviews?.get(provenance.importKey);
  const live = review ? await readEntity(connection, entityId) : undefined;
  const change = catalogChange(existing?.catalog, provenance, review, live);
  if (change) await saveCatalog(connection, entityId, change);

  if (!existing) return { entityId, status: "inserted" };
  return { entityId, status: current && !change && !filled ? "unchanged" : "updated" };
}

/** A monster whose size, damage type or condition is not in the vocabulary registry fails, like an app write. */
function assertKnownTerms(
  entity: DnD5eEntityWriteDB,
  vocabulary: Awaited<ReturnType<typeof vocabularyCodes>>
): void {
  const known = (kind: "creatureSize" | "damageType" | "condition", value: string) =>
    vocabulary[kind].some(code => code.toLowerCase() === value.toLowerCase());
  const unknown: string[] = [];
  if (!known("creatureSize", entity.size)) unknown.push(`size "${entity.size}"`);
  for (const row of [...(entity.resistances ?? []), ...(entity.immunities ?? []), ...(entity.vulnerabilities ?? [])]) {
    if (!known("damageType", row.damage_type)) unknown.push(`damage type "${row.damage_type}"`);
  }
  for (const row of entity.condition_immunities ?? []) {
    if (!known("condition", row.condition_name)) unknown.push(`condition "${row.condition_name}"`);
  }
  if (unknown.length) throw new Error(`Not in the vocabulary: ${[...new Set(unknown)].join(", ")}. Add the term first.`);
}

/** The identity and official version an import of this monster stores. */
export function monsterProvenance(
  monster: FiveEToolsMonster, revision: string | null, replacements?: Replacements,
): EntityProvenanceWrite {
  const { entity, tags, page } = transform5eToolsMonster(monster, replacements);
  return importProvenance(entity, tags, page, [], revision);
}

/** Identity from the stored name and the normalized source tag, as the migration backfill reads them. */
function importProvenance(
  entity: DnD5eEntityWriteDB,
  tags: EntityTagDB[],
  page: number | undefined,
  warnings: string[],
  revision: string | null
): EntityProvenanceWrite {
  const name = entity.name;
  const source = tags.find(tag => tag.tag_type === "source")?.tag;
  if (!source) throw new Error("The monster has no source, so it has no import identity.");

  const validPage = page !== undefined && Number.isInteger(page) && page >= 0 && page <= MAX_PAGE;
  if (page !== undefined && !validPage) warnings.push(`page ${page} is not a page number from 0 to ${MAX_PAGE}; stored without one.`);
  const official = { ...dnd5eEntityWriteDbToOfficial(asModelWriteData(entity)), source };
  return { importKey: entityImportKey(name, source), source, page: validPage ? page : null, revision, official };
}

export async function close5eToolsImportPools(): Promise<void> {
  await Promise.all([corePool.end(), dnd5ePool.end(), audioPool.end()]);
}

async function insertImportedEntity(connection: PoolConnection, payload: WritePayload): Promise<number> {
  const entityId = await insertCoreEntity(connection, payload.entity);
  await insertDnd5eEntity(connection, entityId, asModelWriteData(payload.entity));
  await writeImportedEntityTags(connection, entityId, payload.tags);

  return entityId;
}

async function updateImportedEntity(
  connection: PoolConnection,
  entityId: number,
  payload: WritePayload
): Promise<number> {
  await updateCoreEntity(connection, entityId, payload.entity);
  // The importer owns the stat block, not the GM's role: a forced import must not reset an NPC to
  // "creature" (X3). Settings are left alone for the same reason; only `fillReactions` adds to them.
  await updateDnd5eEntity(connection, entityId, { ...asModelWriteData(payload.entity), role: undefined, settings: undefined });
  await replaceImportedEntityTags(connection, entityId, payload.tags);

  return entityId;
}

function asModelWriteData(entity: DnD5eEntityWriteDB): DnD5eEntityWriteDB {
  return {
    ...entity,
    creature_type: entity.creature_type ?? null,
    type_tags: entity.type_tags ?? null,
    cr: entity.cr ?? null,
    hp_formula: entity.hp_formula ?? null,
    printed_details: entity.printed_details ?? null,
    saves: entity.saves ?? null,
    skills: entity.skills ?? null,
    passive_perception: entity.passive_perception ?? null,
    languages: entity.languages ?? null,
    legendary_action_count: entity.legendary_action_count ?? 0,
    legendary_header: entity.legendary_header ?? null,
    // Other child normalizers already return arrays. An omitted upstream sense list clears old senses.
    senses: entity.senses ?? [],
  };
}
