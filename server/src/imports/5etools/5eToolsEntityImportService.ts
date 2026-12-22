import { saveCatalog } from "src/api/compendium/entities/dnd5e/catalogModel.js";
import { catalogChange, type CatalogReview } from "./catalogReview.js";
import { audioPool, corePool, dnd5ePool } from "src/db.js";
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
  findImportedEntity,
  replaceImportedEntityTags,
  refreshEntityOfficial,
  writeEntityProvenance,
  writeImportedEntityTags,
  type EntityProvenanceWrite,
} from "./5eToolsEntityImportModel.js";
import { vocabularyCodes } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { transform5eToolsMonster } from "src/imports/5etools/convert/monster-converter.js";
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
  /** Trusted offline approvals by entity id. The CLI has no approved batch. */
  catalogReviews?: ReadonlyMap<number, CatalogReview>;
}

export interface FiveEToolsImportItemResult {
  name: string;
  source?: string;
  entityId?: number;
  status: "inserted" | "updated" | "skipped" | "failed";
  reason?: string;
  warnings: string[];
  error?: string;
}

export interface FiveEToolsImportResult {
  total: number;
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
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
}

// Provenance lives in dnd5e.entities columns; the other tags stay in entity_tags.
const PROVENANCE_TAG_TYPES = new Set(["source", "page"]);
const MAX_PAGE = 65_535;

/**
 * Imports monsters one transaction each. Rows are matched by import_key, so a rename in the app
 * keeps the match. A row edited in the app is skipped unless `force`.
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
    skipped: 0,
    failed: 0,
    results: [],
  };

  const vocabulary = await vocabularyCodes();

  for (const monster of monsters) {
    const transformed = transform5eToolsMonster(monster);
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
      };
      const connection = await corePool.getConnection();
      await connection.beginTransaction();

      try {
        const existing = await findImportedEntity(connection, provenance.importKey);
        const skipReason = existing && (mode === "skip"
          ? ENTITY_SKIP_REASONS.exists
          : existing.deleted ? ENTITY_SKIP_REASONS.deleted
          : existing.locallyEdited && !options.force ? ENTITY_SKIP_REASONS.edited : undefined);
        if (existing && mode === "insert") {
          throw new Error(`${ENTITY_SKIP_REASONS.exists} (use --mode upsert or skip)`);
        }

        if (existing && skipReason) {
          // `--mode skip` leaves the row untouched. Otherwise the live row stays as the GM left it,
          // but its upstream version and revision follow the import.
          if (mode === "skip") await connection.rollback();
          else {
            await refreshEntityOfficial(connection, existing.id, provenance);
            const change = catalogChange(existing.catalog, provenance);
            if (change) await saveCatalog(connection, existing.id, change);
            await connection.commit();
          }
          connection.release();
          summary.skipped += 1;
          summary.results.push({ ...label, entityId: existing.id, status: "skipped", reason: skipReason, warnings });
          continue;
        }

        const entityId = existing
          ? await updateImportedEntity(connection, existing.id, payload)
          : await insertImportedEntity(connection, payload);
        await writeEntityProvenance(connection, entityId, provenance);

        // Force replaces the stat block, but does not grant approval for an edited creature.
        const review = existing?.locallyEdited ? undefined : options.catalogReviews?.get(entityId);
        const live = review ? await readEntity(connection, entityId) : undefined;
        const change = catalogChange(existing?.catalog, provenance, review, live);
        if (change) await saveCatalog(connection, entityId, change);

        await connection.commit();
        connection.release();

        const status = existing ? "updated" : "inserted";
        summary[status] += 1;
        summary.results.push({ ...label, entityId, status, warnings });
      } catch (error) {
        await connection.rollback();
        connection.release();
        throw error;
      }
    } catch (error) {
      summary.failed += 1;
      summary.results.push({
        ...label,
        status: "failed",
        warnings,
        error: error instanceof Error ? error.message : String(error),
      });

      if (!options.continueOnError) throw error;
    }
  }

  return summary;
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
  // "creature" (X3). Settings are left alone for the same reason; the transformer never sets them.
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
