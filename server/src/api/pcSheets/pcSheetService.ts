import { randomInt, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { projectPcAuthority, type PcSheetChange } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { dnd5ePool } from "src/db.js";
import { ConflictError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import type {
  PcAcquireEntity, PcAcquireRequest, PcBuild, PcBuildSave, PcCatalogState, PcClass, PcClassId, PcCommandIssue, PcConflictReason, PcFeatureCatalogEntry, PcFeatureChoice,
  PcFeatureChoiceSelection, PcFeature, PcFeatureId, PcFieldIssue, PcInventoryRow, PcOrigin, PcPoolDefinition,
  PcRevisions, PcSheet,
  PcSheetAuthority, PcSheetCommand, PcSheetCommandKind, PcSheetContext, PcSpell, PcSpellSource,
} from "shared/DTO/pcSheets/types.js";
import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eIdentifiedInventory, DnD5eIdentifiedInventoryItem, DnD5eStoredInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import {
  calculatePcSheet, initialPcPlayState, projectPcSheet, reconcilePcPlayState, validatePcBuild, PC_LIMITS,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { buildSpellLookup, resolveSpell } from "shared/domain/dnd5e/spell.js";
import {
  applyAcquireLines, detachRemovedClasses, isPcOriginKind, parsePcOriginRef, pcAcquireOwner, pcBuildOrigins,
  pcCatalogOrigin as originOf, pcCatalogParagraphs as sectionParagraphs, pcOriginAt, resolveAcquirePlan, type PcAcquireContext,
} from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { applyPcSheetCommand, PERSISTENT_VITALS_COMMANDS } from "shared/domain/encounters/dnd5e/pcResources.js";
import { findAssignablePcOption, pcCatalogOptionVisibility, readPcCatalogOptionStates } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { fetchSpellById, fetchSpellRefIndex, type SpellWithTags } from "src/api/compendium/spells/spellModel.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { updateCoreEntity, type InventoryViewer } from "../compendium/entities/entityModel.js";
import { isInScope, lockEntityScope } from "../compendium/entities/entityScope.js";
import dnd5eModel from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { DnD5eEntityDB } from "../compendium/entities/dnd5e/types.js";
import {
  attachItemRules, lockInventoryForWrite, newInventoryRowId, projectInventory, readInventory, storeLockedInventory, type LockedInventory,
} from "../compendium/entities/dnd5e/dnd5eInventoryModel.js";
import {
  clampPcCurrentHp, lockPcSheetRow, normalizePcBuildOverrides, pcStatBlockFields, samePcJson, readPcCurrentHp, readPcItemRules,
  readPcSheetRow, storePcBuild, storePcCurrentHp, storePcPlay, type PcSheetRow,
} from "./pcSheetModel.js";

// ─── Character sheet service ──────────────────────────────────────────────────
// GET, PUT /build and POST /commands under /api/dnd5e/entities/:id/pc-sheet?campaignId=. Owners
// reach their characters in the campaign's party (PARTY_CHARACTER_WHERE); GMs any PC available in
// the campaign, whoever runs it. Anything else, including an NPC, is the same 404. Writes lock the
// core row (and a GM's campaign rows), the dnd5e.entities row, then the pc_sheets row, on one
// connection, and recheck access under those locks. Successes and 409s project through `project`,
// which leaves out catalog and spell links outside the viewer's campaign scope.

/** Who asks, in which campaign. */
export interface PcSheetViewer {
  isGm: boolean;
  userId: number;
  campaignId: number;
}

type SheetUser = Pick<UserDB, "id" | "is_gm">;

/**
 * Runtime bindings step 07 replaces: the authority for this scope (live vitals of a bound running
 * instance, or combat elsewhere) and the post-commit change signal. Defaults: persistent, no signal.
 */
export interface PcSheetRuntime {
  authority(input: {
    connection: PoolConnection;
    entityId: number;
    viewer: PcSheetViewer;
    row: PcSheetRow;
  }): Promise<{ authority: PcSheetAuthority; liveActions: boolean }>;
  changed(change: PcSheetChange): void;
}

const defaultRuntime: PcSheetRuntime = {
  authority: projectPcAuthority,
  changed: () => undefined,
};
let runtime: PcSheetRuntime = defaultRuntime;

/** Install runtime bindings (step 07, tests). Returns a function restoring the previous ones. */
export function setPcSheetRuntime(next: Partial<PcSheetRuntime>): () => void {
  const previous = runtime;
  runtime = { ...runtime, ...next };
  return () => { runtime = previous; };
}

/** Post-commit signal for writes outside this service, e.g. a legacy template save. */
export function notifyPcSheetChanged(entityId: number): void {
  publishPcSheetChanges([{ entityId, reason: "sheet" }]);
}

export function publishPcSheetChanges(changes: readonly PcSheetChange[]): void {
  for (const change of changes) runtime.changed(change);
}

const COMMANDS = Object.keys({
  setHp: true, damage: true, setPrepared: true, spendPool: true, restorePool: true, correctPool: true, cast: true, rest: true,
  setTempHp: true, setConditions: true, setExhaustion: true, setInspiration: true, setXp: true, addCoin: true,
  spendCoin: true, consumeItem: true, spendCharge: true, setCharges: true,
  endAttunement: true, attune: true, refreshOrigin: true,
} satisfies Record<PcSheetCommandKind, true>) as PcSheetCommandKind[];

const notFound = () => new NotFoundError("Character not found");

const inventoryViewer = (viewer: PcSheetViewer): InventoryViewer => viewer.isGm
  ? { isGm: true, campaignId: viewer.campaignId }
  : { isGm: false, party: { userId: viewer.userId, campaignId: viewer.campaignId } };

async function viewerFor(user: SheetUser, campaignId: number): Promise<PcSheetViewer> {
  await campaignService.assertCampaignAccess(user, campaignId);
  return { isGm: user.is_gm, userId: user.id, campaignId };
}

async function readOnly<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await dnd5ePool.getConnection();
  try {
    // One read view for the character, its sheet, gear and catalog links.
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function inTransaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await dnd5ePool.getConnection();
  try {
    // The character lock serializes binding changes, including changes in other campaigns.
    // Read their current selection and snapshot without locking their campaign afterward.
    await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function contextFor(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, row: PcSheetRow): Promise<PcSheetContext> {
  const { authority, liveActions } = await runtime.authority({ connection, entityId, viewer, row });
  const commands = authority.kind === "persistent"
    ? [...COMMANDS]
    : COMMANDS.filter(kind => !PERSISTENT_VITALS_COMMANDS.has(kind));
  return { campaignId: viewer.campaignId, authority, capabilities: { editBuild: true, commands, liveActions } };
}

// ─── Catalog links in responses ───────────────────────────────────────────────
// A build's acquired catalog options (classes, subclasses, species, background, features, spell
// sources, pools and linked choice selections) and spell picks keep their character-owned
// snapshot. Their live link reaches a viewer only while the target is in the viewer's campaign
// scope (players: shown; GMs: hidden ones too), the same visibility as the catalog and spell
// reads. A hidden, out-of-campaign or deleted target loses the link, and saving the redacted value
// back keeps the stored link (BuildResolver).

interface LinkScope {
  options: ReadonlyMap<number, PcFeatureCatalogEntry>;
  spells: ReadonlySet<number>;
}

interface CatalogLinkRow extends RowDataPacket {
  id: number;
  kind: PcCatalogKind;
  families: string[];
  imported: number;
  choices: Array<Pick<PcCatalogChoice, "key" | "level">>;
  grantedFeatIds: number[] | null;
}

const SPECIAL_FEATURE_FAMILIES = [
  { family: "maneuver", pattern: /^(MV:.+|(?:combat )?maneuvers?)$/i },
  { family: "invocation", pattern: /^(EI|(?:eldritch )?invocations?)$/i },
  { family: "metamagic", pattern: /^(MM|metamagic)$/i },
] as const;

const buildSelections = (build: PcBuild): PcFeatureChoiceSelection[] =>
  build.features.flatMap(feature => feature.choices.flatMap(choice => choice.selections));

async function linkScope(connection: PoolConnection, build: PcBuild | null, viewer: PcSheetViewer): Promise<LinkScope> {
  const options = new Map<number, PcFeatureCatalogEntry>();
  const spells = new Set<number>();
  if (!build) return { options, spells };
  const selections = buildSelections(build);
  const optionIds = [...new Set([
    ...pcBuildOrigins(build).flatMap(({ origin }) => origin.catalogId ?? []),
    ...selections.flatMap(selection => selection.catalogId ?? []),
  ])];
  const spellIds = [...new Set(selections.flatMap(selection => selection.spellId ?? []))];
  if (optionIds.length > 0) {
    const visible = pcCatalogOptionVisibility("o", { campaignId: viewer.campaignId, includeHidden: viewer.isGm });
    const [rows] = await connection.execute<CatalogLinkRow[]>(
      `SELECT o.id, o.kind, o.families, o.import_key IS NOT NULL AS imported, JSON_EXTRACT(o.content, '$.choices') AS choices,
              (SELECT JSON_ARRAYAGG(r.target_id) FROM dnd5e.pc_catalog_relations r
               WHERE r.option_id = o.id AND r.relation = 'grant' AND r.target_kind = 'feat' AND r.target_id IS NOT NULL) AS grantedFeatIds
       FROM dnd5e.pc_catalog_options o
       WHERE o.id IN (${optionIds.map(() => "?").join(", ")}) AND ${visible.sql}`,
      [...optionIds, ...visible.params]
    );
    const visibleIds = new Set(rows.map(row => row.id));
    for (const row of rows) {
      const family = row.kind === "optionalFeature" ? SPECIAL_FEATURE_FAMILIES.find(({ pattern }) =>
        row.families.some(label => pattern.test(label.trim())))?.family : undefined;
      const originFeat = row.kind === "feat" && row.families.some(label => /^(O|origin(?: feat)?)$/i.test(label.trim()));
      const progression = row.choices.flatMap(({ key, level }) => level === undefined ? [] : [{ key, level }]);
      const grantedFeatIds = row.grantedFeatIds?.filter(id => visibleIds.has(id));
      options.set(row.id, {
        kind: row.kind, origin: row.imported ? "imported" : "homebrew",
        ...(family ? { family } : {}),
        ...(originFeat ? { originFeat: true } : {}),
        ...(progression.length ? { progression } : {}),
        ...(grantedFeatIds?.length ? { grantedFeatIds } : {}),
      });
    }
  }
  for (const spellId of spellIds) {
    if (await fetchSpellById(connection, spellId, { isGm: viewer.isGm, campaignId: viewer.campaignId })) spells.add(spellId);
  }
  return { options, spells };
}

function redactOrigin(origin: PcOrigin, scope: LinkScope): PcOrigin {
  if (origin.catalogId === undefined || scope.options.has(origin.catalogId)) return origin;
  return typedOrigin(origin);
}

/** An origin without its catalog link and what the server keeps beside it. */
function typedOrigin({ name, book, page }: PcOrigin): PcOrigin {
  return { name, ...(book !== undefined ? { book } : {}), ...(page !== undefined ? { page } : {}) };
}

/**
 * How each acquired origin compares with the catalog now. An origin acquired before revisions were
 * recorded has nothing to compare. An option this viewer cannot see (hidden, or not in the campaign)
 * never shows that it changed.
 */
async function catalogStates(connection: PoolConnection, build: PcBuild | null, scope: LinkScope): Promise<PcSheet["catalogStates"]> {
  const origins = build ? pcBuildOrigins(build).filter(({ origin }) => origin.catalogId !== undefined) : [];
  if (origins.length === 0) return undefined;
  const options = await readPcCatalogOptionStates([...new Set(origins.flatMap(({ origin }) => origin.catalogId ?? []))], connection);
  return Object.fromEntries(origins.map(({ ref, origin }): [string, PcCatalogState] => {
    const option = options.get(origin.catalogId!);
    if (!option || option.deleted) return [ref, "removed"];
    const changed = scope.options.has(origin.catalogId!) && origin.catalogRevision !== undefined && origin.catalogRevision !== option.revision;
    return [ref, changed ? "changed" : "current"];
  }));
}

function redactSelection(selection: PcFeatureChoiceSelection, scope: LinkScope): PcFeatureChoiceSelection {
  const redacted = { ...selection };
  if (redacted.catalogId !== undefined && !scope.options.has(redacted.catalogId)) delete redacted.catalogId;
  if (redacted.spellId !== undefined && !scope.spells.has(redacted.spellId)) delete redacted.spellId;
  return redacted;
}

function redactBuild(build: PcBuild, scope: LinkScope): PcBuild {
  return {
    ...build,
    classes: build.classes.map(entry => ({
      ...entry, origin: redactOrigin(entry.origin, scope), ...(entry.subclass ? { subclass: redactOrigin(entry.subclass, scope) } : {}),
    })),
    ...(build.species ? { species: redactOrigin(build.species, scope) } : {}),
    ...(build.background ? { background: redactOrigin(build.background, scope) } : {}),
    features: build.features.map(feature => ({
      ...feature, source: redactOrigin(feature.source, scope),
      choices: feature.choices.map(choice => ({ ...choice, selections: choice.selections.map(selection => redactSelection(selection, scope)) })),
    })),
    spellSources: build.spellSources.map(source => ({ ...source, origin: redactOrigin(source.origin, scope) })),
    pools: build.pools.map(pool => ({ ...pool, source: redactOrigin(pool.source, scope) })),
  };
}

/** The one scoped projection for reads, successful writes and conflicts. */
async function project(
  connection: PoolConnection, viewer: PcSheetViewer,
  entity: DnD5eEntityDB, row: PcSheetRow, currentHp: number | null, inventory: DnD5eIdentifiedInventory, context: PcSheetContext,
): Promise<PcSheet> {
  // The projected inventory already removed links this viewer cannot read. Only those
  // remaining in scope can supply item metadata for a previously untracked copy.
  const visibleItemIds = inventory.items.flatMap(row => row.item && row.itemId !== undefined ? [row.itemId] : []);
  const rules = await readPcItemRules(connection, visibleItemIds);
  const items = inventory.items.map(row => {
    const itemRule = row.item && row.itemId !== undefined ? rules.get(row.itemId) : undefined;
    const chargeCapacity = itemRule?.chargeCapacity ?? (row.itemId === undefined ? row.chargeCapacity : undefined);
    const attunement = itemRule?.attunement
      ? {
        ...(itemRule.attunement.optional ? { optional: true as const } : {}),
        ...(itemRule.attunement.prerequisite ? { prerequisite: itemRule.attunement.prerequisite } : {}),
      }
      : undefined;
    if (chargeCapacity === undefined && attunement === undefined) return row;
    return {
      ...row,
      ...(chargeCapacity !== undefined ? { chargeCapacity } : {}),
      ...(attunement !== undefined ? { attunement } : {}),
    };
  });
  const scope = await linkScope(connection, row.build, viewer);
  const sheet = projectPcSheet({
    entity: dnd5eEntityDbToDomain(entity),
    build: row.build && redactBuild(row.build, scope),
    play: row.play,
    currentHp,
    inventory: items,
    revisions: { build: row.buildRevision, play: row.playRevision, inventory: inventory.revision },
    context,
    asOf: Date.now(),
  });
  const states = await catalogStates(connection, row.build, scope);
  return {
    ...sheet,
    ...(scope.options.size ? { featureCatalog: Object.fromEntries(scope.options) } : {}),
    ...(states ? { catalogStates: states } : {}),
  };
}

// ─── Read ─────────────────────────────────────────────────────────────────────

async function canRead(connection: PoolConnection, entityId: number, viewer: PcSheetViewer): Promise<boolean> {
  if (!await hasSheetScope(connection, entityId, viewer)) return false;
  if (!viewer.isGm) return true;
  const summary = await dnd5eModel.getEntitySummaryById({ isGm: true, campaignId: viewer.campaignId }, entityId, connection);
  return summary?.role === "pc";
}

/** Watch admission uses the same access checks as the sheet GET. */
export async function canWatchPcSheet(user: SheetUser, campaignId: number, entityId: number): Promise<boolean> {
  try {
    const viewer = await viewerFor(user, campaignId);
    return await readOnly(connection => canRead(connection, entityId, viewer));
  } catch (error) {
    if (error instanceof NotFoundError) return false;
    throw error;
  }
}

/** The scoped sheet, from one consistent read. Never writes: a legacy PC projects its defaults. */
async function getPcSheet(user: SheetUser, campaignId: number, entityId: number): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  return readOnly(async connection => {
    if (!await canRead(connection, entityId, viewer)) throw notFound();
    const entity = await dnd5eModel.readEntity(connection, entityId);
    const inventory = await readInventory(connection, entityId, inventoryViewer(viewer));
    if (!entity || entity.role !== "pc" || !inventory) throw notFound();
    const row = await readPcSheetRow(connection, entityId);
    const currentHp = await readPcCurrentHp(connection, entityId);
    return project(connection, viewer, entity, row, currentHp, inventory, await contextFor(connection, entityId, viewer, row));
  });
}

// ─── Locked writes ────────────────────────────────────────────────────────────

interface LockedSheet {
  entity: DnD5eEntityDB;
  currentHp: number | null;
  inventory: LockedInventory;
  row: PcSheetRow;
  context: PcSheetContext;
}

/** Used in the GET snapshot and rechecked after locking a character for a write. */
async function hasSheetScope(connection: PoolConnection, entityId: number, viewer: PcSheetViewer): Promise<boolean> {
  const [rows] = viewer.isGm
    ? await connection.execute<RowDataPacket[]>(
      "SELECT c.id FROM core.campaigns c WHERE c.id = ? AND c.archived_at IS NULL", [viewer.campaignId])
    : await connection.execute<RowDataPacket[]>(
      `SELECT c.id FROM core.campaigns c
       JOIN core.campaign_members m ON m.campaign_id = c.id AND m.user_id = ?
       JOIN core.campaign_party cp ON cp.campaign_id = c.id AND cp.entity_id = ?
       JOIN core.user_entities ue ON ue.entity_id = cp.entity_id AND ue.user_id = ?
       JOIN dnd5e.entities e ON e.id = cp.entity_id AND e.role = 'pc'
       WHERE c.id = ? AND c.archived_at IS NULL`,
      [viewer.userId, entityId, viewer.userId, viewer.campaignId]);
  return rows.length > 0;
}

/**
 * Lock order: core.entities (a GM's campaign rows with it), dnd5e.entities FOR UPDATE (which also
 * rechecks a player's party placement and control), the template claim for build saves, then
 * pc_sheets. A missing, out-of-campaign or unassigned character, or an NPC, is the same 404.
 * Campaign access is checked again last, after everything the write reads. The write reads this without locking campaign rows after the entity.
 */
async function lockSheet(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, templateEdit: boolean): Promise<LockedSheet> {
  if (viewer.isGm) {
    const scope = await lockEntityScope(connection, entityId);
    if (!scope || !isInScope(scope, { isGm: true, campaignId: viewer.campaignId })) throw notFound();
  } else {
    const [core] = await connection.execute<RowDataPacket[]>("SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [entityId]);
    if (core.length === 0) throw notFound();
  }
  const inventory = await lockInventoryForWrite(connection, entityId, inventoryViewer(viewer));
  if (!inventory) throw notFound();
  const entity = await dnd5eModel.readEntity(connection, entityId);
  if (!entity || entity.role !== "pc") throw notFound();
  if (templateEdit) await dnd5eModel.lockTemplate(connection, entityId);
  const row = await lockPcSheetRow(connection, entityId);
  const currentHp = await readPcCurrentHp(connection, entityId);
  const context = await contextFor(connection, entityId, viewer, row);
  if (!await hasSheetScope(connection, entityId, viewer)) throw notFound();
  return { entity, currentHp, inventory, row, context };
}

/** A 409 carrying the latest scoped sheet, projected from the locked (unchanged) state. */
async function conflict(
  connection: PoolConnection, locked: LockedSheet, viewer: PcSheetViewer,
  reason: PcConflictReason, message: string, domain?: keyof PcRevisions,
): Promise<ConflictError> {
  const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
  const sheet = await project(connection, viewer, locked.entity, locked.row, locked.currentHp, inventory, locked.context);
  return new ConflictError(message, { reason, ...(domain ? { domain } : {}), sheet });
}

const buildIssue = (path: string, message: string) => new ValidationError("Invalid character build.", [{ path, message }]);

// ─── Catalog references ───────────────────────────────────────────────────────

const LINKED_CHOICES: readonly PcCatalogChoice["kind"][] = ["lineage", "variant", "catalog", "feat", "optionalFeature"];
const linked = (selection: PcFeatureChoiceSelection) => selection.catalogId !== undefined || selection.spellId !== undefined;
const sameOriginText = (a: PcOrigin, b: PcOrigin) => a.name === b.name && a.book === b.book && a.page === b.page;

/** A compendium spell against a catalog spell filter (levels, classes, sources, damage types). */
function spellFits(filter: Extract<PcCatalogChoice, { kind: "spell" }>["filter"], found: SpellWithTags): boolean {
  const lower = (value: string) => value.split("|")[0].trim().toLowerCase();
  const tagged = (type: string) => new Set(found.tags.filter(tag => tag.tag_type === type).map(tag => lower(tag.tag)));
  const { spell } = found;
  if (filter.levels?.length && !filter.levels.includes(spell.level)) return false;
  if (filter.classes?.length && !filter.classes.some(name => tagged("class").has(lower(name)))) return false;
  if (filter.sources?.length && !filter.sources.some(source => lower(source) === lower(spell.source))) return false;
  if (filter.damageTypes?.length && !filter.damageTypes.some(type => tagged("damage").has(lower(type)))) return false;
  return true;
}

const textParagraphs = (value: string): string[] => value.split(/\n\s*\n/).map(text => text.trim()).filter(text => text.length > 0);

/** A compendium spell as a character acquires it, with its text. */
function acquiredSpell({ spell }: SpellWithTags): Omit<PcSpell, "id" | "availability"> {
  const components = [spell.comp_v ? "V" : "", spell.comp_s ? "S" : "", spell.comp_m ? (spell.material ? `M (${spell.material})` : "M") : ""];
  const cost = [spell.material_cost_cp ? `worth ${spell.material_cost_cp / 100} GP` : "", spell.material_consumed ? "consumed" : ""];
  const clip = (parts: string[]) => parts.filter(Boolean).join(", ").slice(0, PC_LIMITS.label);
  const materialCost = clip(cost);
  return {
    name: spell.name, source: spell.source, spellId: spell.id, level: spell.level, ...(spell.ritual ? { ritual: true } : {}),
    details: {
      castingTime: spell.casting_time, range: spell.range_text, duration: spell.duration, components: clip(components),
      ...(spell.concentration ? { concentration: true } : {}), ...(materialCost ? { materialCost } : {}),
      paragraphs: textParagraphs(spell.description), ...(spell.higher_levels ? { higherLevels: textParagraphs(spell.higher_levels) } : {}),
    },
  };
}

/** Linked picks get server-owned keys (`pick-<n>`), so a redacted pick never shows its target's ID. */
function withPickKeys(selections: PcFeatureChoiceSelection[]): PcFeatureChoiceSelection[] {
  const used = new Set(selections.map(selection => selection.key).filter(key => key !== ""));
  let next = 0;
  return selections.map(selection => {
    if (selection.key !== "") return selection;
    do next += 1; while (used.has(`pick-${next}`));
    used.add(`pick-${next}`);
    return { ...selection, key: `pick-${next}` };
  });
}

function withoutSourceText(feature: PcFeature): PcFeature {
  const next = { ...feature };
  delete next.sourceParagraphs;
  return next;
}

/**
 * A held catalog feature's text. The acquired text is server-owned: a save that marks its text as custom
 * (`sourceParagraphs`) keeps the acquired text beside it, and any other save gets the acquired text.
 */
function withFeatureText(feature: PcFeature, previous: PcFeature): PcFeature {
  const acquired = previous.sourceParagraphs ?? previous.paragraphs;
  return feature.sourceParagraphs && !samePcJson(feature.paragraphs, acquired)
    ? { ...feature, sourceParagraphs: acquired }
    : { ...withoutSourceText(feature), paragraphs: acquired };
}

/**
 * A catalog class or subclass keeps the rules the server copied from its option, whatever the request
 * says; a newly linked one gets them through its acquire plan. A custom one keeps its typed rules.
 */
function withOwnedRules(entry: PcClass, previous: PcClass | undefined): PcClass {
  const block = (key: "spellcasting" | "subclassSpellcasting", origin: PcOrigin | undefined, before: PcOrigin | undefined) => {
    if (!origin) return undefined;
    if (origin.catalogId === undefined) return entry.rules?.[key];
    return before?.catalogId === origin.catalogId ? previous?.rules?.[key] : undefined;
  };
  const spellcasting = block("spellcasting", entry.origin, previous?.origin);
  const subclassSpellcasting = block("subclassSpellcasting", entry.subclass, previous?.subclass);
  const ruled = entry.origin.catalogId === undefined ? entry.rules !== undefined
    : previous?.origin.catalogId === entry.origin.catalogId && previous.rules !== undefined;
  const next = { ...entry };
  delete next.rules;
  return ruled || subclassSpellcasting
    ? { ...next, rules: { ...(spellcasting ? { spellcasting } : {}), ...(subclassSpellcasting ? { subclassSpellcasting } : {}) } }
    : next;
}

/** A catalog pool's scaling comes from its option. A request can drop it, which makes the pool manual. */
function withOwnedScaling(pool: PcPoolDefinition, previous: PcPoolDefinition | undefined): PcPoolDefinition {
  const next = { ...pool };
  delete next.resourceKey;
  if (pool.source.catalogId === undefined) return next;
  delete next.scaling;
  const held = previous?.source.catalogId === pool.source.catalogId ? previous : undefined;
  return {
    ...next, ...(held?.resourceKey !== undefined ? { resourceKey: held.resourceKey } : {}),
    ...(pool.scaling && held?.scaling ? { scaling: held.scaling } : {}),
  };
}

/**
 * Resolves new or changed catalog references in the requested campaign with player visibility
 * (also for GMs), saving the approved catalog text. An unchanged reference, choice or selection
 * keeps the snapshot stored with the character, so catalog edits and reimports never rewrite
 * acquired choices or text. A redacted stored link sent back unchanged keeps its stored link. An
 * unassignable option or spell (hidden, out of campaign, wrong kind, filtered out or missing) is a
 * 400 on its path.
 */
class BuildResolver {
  private readonly cache = new Map<number, Promise<PcCatalogOptionDetail | null>>();
  private scope: LinkScope = { options: new Map(), spells: new Set() };

  constructor(private readonly connection: PoolConnection, private readonly viewer: PcSheetViewer) {}

  option(optionId: number): Promise<PcCatalogOptionDetail | null> {
    let found = this.cache.get(optionId);
    if (!found) {
      found = findAssignablePcOption({ campaignId: this.viewer.campaignId, optionId }, this.connection);
      this.cache.set(optionId, found);
    }
    return found;
  }

  async require(optionId: number, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcCatalogOptionDetail> {
    const detail = await this.option(optionId);
    if (!detail || (kinds && !kinds.includes(detail.kind))) throw buildIssue(path, "The option is not available.");
    return detail;
  }

  /** The stored origin when the request repeats its redacted form (same text, link out of scope). */
  private restore(origin: PcOrigin, previous: PcOrigin | undefined): PcOrigin {
    return origin.catalogId === undefined && previous?.catalogId !== undefined && !this.scope.options.has(previous.catalogId)
      && sameOriginText(origin, previous) ? previous : origin;
  }

  /**
   * A stored linked selection, only where the request repeats exactly the redacted form this viewer
   * reads (same key, label, paragraphs and weight; the out-of-scope link removed). Any other
   * selection is a new or changed pick and is validated as one: a changed label without a link is
   * refused, never replaced by the stored pick.
   */
  private restoreChoices(choices: PcFeatureChoice[], previous: PcFeatureChoice[] | undefined): PcFeatureChoice[] {
    return choices.map(choice => {
      const stored = previous?.find(entry => entry.key === choice.key);
      if (!stored) return choice;
      return {
        ...choice,
        selections: choice.selections.map(selection => linked(selection)
          ? selection
          : stored.selections.find(entry => entry.key === selection.key && linked(entry)
            && samePcJson(redactSelection(entry, this.scope), selection)) ?? selection),
      };
    });
  }

  async origin(origin: PcOrigin, previous: PcOrigin | undefined, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcOrigin> {
    const requested = this.restore(origin, previous);
    if (requested.catalogId === undefined) return typedOrigin(requested);
    if (previous?.catalogId === requested.catalogId) return previous;
    return originOf(await this.require(requested.catalogId, `${path}.catalogId`, kinds));
  }

  /** One new or changed answer against the option's current choice definition. */
  private async choice(
    definition: PcCatalogChoice, choice: PcFeatureChoice, stored: PcFeatureChoice | undefined, at: string,
  ): Promise<PcFeatureChoice> {
    const issue = (path: string, message: string) => buildIssue(`${at}.${path}`, message);
    // A selection the character already holds keeps its acquired snapshot.
    const kept = (selection: PcFeatureChoiceSelection) => stored?.selections.find(entry => samePcJson(entry, selection));
    if (definition.kind !== "weightedAbility" && choice.distribution !== undefined) {
      throw issue("distribution", "Only a weighted ability choice takes a distribution.");
    }
    const count = definition.kind === "manual" ? PC_LIMITS.entries
      : definition.kind === "weightedAbility" ? choice.distribution?.length ?? 0 : definition.count;
    if (definition.kind === "weightedAbility" ? choice.selections.length !== count : choice.selections.length > count) {
      throw issue("selections", definition.kind === "weightedAbility" ? `Choose ${count} different abilities.` : `Choose at most ${count}.`);
    }

    switch (definition.kind) {
      case "ability":
      case "skill":
      case "proficiency":
      case "weightedAbility": {
        const weights = definition.kind === "weightedAbility" ? choice.distribution : undefined;
        if (weights && definition.kind === "weightedAbility" && !definition.distributions.some(entry => samePcJson(entry, weights))) {
          throw issue("distribution", "Not one of this choice's distributions.");
        }
        const selections = choice.selections.map((selection, s): PcFeatureChoiceSelection => {
          const value = definition.values.find(entry => entry.value === selection.key);
          if (!value || linked(selection)) throw issue(`selections.${s}.key`, "Not one of this choice's values.");
          const weight = weights?.[s];
          if (selection.weight !== weight) {
            throw issue(`selections.${s}.weight`, weight === undefined ? "Only a weighted ability choice takes weights." : `Expected the weight ${weight}.`);
          }
          return kept(selection) ?? { key: value.value, label: value.label, ...(weight !== undefined ? { weight } : {}) };
        });
        return { key: choice.key, ...(weights ? { distribution: [...weights] } : {}), selections };
      }
      case "spell": {
        const selections: PcFeatureChoiceSelection[] = [];
        for (const [s, selection] of choice.selections.entries()) {
          const held = kept(selection);
          if (held) {
            selections.push(held);
            continue;
          }
          const found = selection.spellId === undefined || selection.catalogId !== undefined || selection.weight !== undefined ? null
            : await fetchSpellById(this.connection, selection.spellId, { isGm: false, campaignId: this.viewer.campaignId });
          if (!found || !spellFits(definition.filter, found)) throw issue(`selections.${s}.spellId`, "The spell is not available.");
          selections.push({ key: "", label: found.spell.name, paragraphs: textParagraphs(found.spell.description), spellId: found.spell.id });
        }
        if (new Set(selections.map(selection => selection.spellId)).size !== selections.length) throw issue("selections", "A selection is repeated.");
        return { key: choice.key, selections: withPickKeys(selections) };
      }
      case "manual": {
        const at = choice.selections.findIndex(selection => linked(selection) || selection.weight !== undefined);
        if (at >= 0) throw issue(`selections.${at}`, "A manual choice takes text only.");
        return { key: choice.key, selections: choice.selections };
      }
      default: {
        if (!LINKED_CHOICES.includes(definition.kind)) throw issue("key", "Unsupported choice.");
        const selections: PcFeatureChoiceSelection[] = [];
        for (const [s, selection] of choice.selections.entries()) {
          const held = kept(selection);
          if (held) {
            selections.push(held);
            continue;
          }
          const picked = selection.catalogId === undefined || selection.spellId !== undefined || selection.weight !== undefined ? null
            : await this.option(selection.catalogId);
          const fits = picked !== null && ("options" in definition
            ? definition.options.some(option => option.id === picked.id)
            : picked.kind === definition.kind
              && (definition.filter.families.length === 0 || (picked.families ?? []).some(family => definition.filter.families.includes(family)))
              && (!definition.filter.sources?.length || definition.filter.sources.includes(picked.source)));
          if (!picked || !fits) throw issue(`selections.${s}.catalogId`, "The option is not available.");
          selections.push({ key: "", label: picked.name, paragraphs: sectionParagraphs(picked), catalogId: picked.id });
        }
        if (new Set(selections.map(selection => selection.catalogId)).size !== selections.length) throw issue("selections", "A selection is repeated.");
        return { key: choice.key, selections: withPickKeys(selections) };
      }
    }
  }

  private async choices(
    detail: PcCatalogOptionDetail, choices: PcFeatureChoice[], stored: PcFeatureChoice[], path: string,
  ): Promise<PcFeatureChoice[]> {
    const resolved: PcFeatureChoice[] = [];
    for (const [index, choice] of choices.entries()) {
      const at = `${path}.${index}`;
      if (resolved.some(entry => entry.key === choice.key)) throw buildIssue(`${at}.key`, "Unknown or repeated choice.");
      const previous = stored.find(entry => entry.key === choice.key);
      // An unchanged answer stays as acquired, even if a reimport changed or removed its definition.
      if (previous && samePcJson(previous, choice)) {
        resolved.push(previous);
        continue;
      }
      const definition = detail.choices.find(entry => entry.key === choice.key);
      if (!definition) throw buildIssue(`${at}.key`, "Unknown or repeated choice.");
      const keys = choice.selections.map(selection => selection.key);
      if (new Set(keys).size !== keys.length) throw buildIssue(`${at}.selections`, "A selection is repeated.");
      resolved.push(await this.choice(definition, choice, previous, at));
    }
    return resolved;
  }

  async feature(feature: PcFeature, previous: PcFeature | undefined, path: string): Promise<PcFeature> {
    const source = this.restore(feature.source, previous?.source);
    const choices = this.restoreChoices(feature.choices, previous?.choices);
    const catalogId = source.catalogId;
    if (catalogId === undefined) {
      const at = choices.findIndex(choice => choice.distribution !== undefined
        || choice.selections.some(selection => linked(selection) || selection.weight !== undefined));
      if (at >= 0) throw buildIssue(`${path}.choices.${at}`, "Only a catalog feature's choices link or weigh selections.");
      return { ...feature, source: typedOrigin(source), choices };
    }
    const sameSource = previous?.source.catalogId === catalogId;
    if (sameSource && samePcJson(previous.choices, choices)) {
      return { ...withFeatureText(feature, previous), source: previous.source, choices: previous.choices };
    }
    // A new reference, or new choices on an existing one, needs the option to be assignable now.
    const detail = await this.require(catalogId, `${path}.source.catalogId`);
    const resolved = await this.choices(detail, choices, sameSource ? previous.choices : [], `${path}.choices`);
    return sameSource
      ? { ...withFeatureText(feature, previous), source: previous.source, choices: resolved }
      : { ...withoutSourceText(feature), name: detail.name, source: originOf(detail), paragraphs: sectionParagraphs(detail), choices: resolved };
  }

  /**
   * A held feature's answers against the option as it is now. An answer that no longer fits is dropped
   * and reported. A pick the campaign hides at the moment cannot be judged, so it stays.
   */
  async fitChoices(detail: PcCatalogOptionDetail, stored: PcFeatureChoice[]): Promise<{ choices: PcFeatureChoice[]; issues: PcFieldIssue[] }> {
    const choices: PcFeatureChoice[] = [];
    const issues: PcFieldIssue[] = [];
    for (const choice of stored) {
      const judged: PcFeatureChoiceSelection[] = [];
      for (const selection of choice.selections) {
        const hidden = selection.catalogId !== undefined ? !await this.option(selection.catalogId)
          : selection.spellId !== undefined && !await this.spell(selection.spellId);
        if (!hidden) judged.push(selection);
      }
      const definition = detail.choices.find(entry => entry.key === choice.key);
      let fits = judged.length < choice.selections.length;
      if (definition && (judged.length > 0 || !fits)) {
        try {
          await this.choice(definition, { ...choice, selections: judged }, undefined, choice.key);
          fits = true;
        } catch (error) {
          if (!(error instanceof ValidationError)) throw error;
          fits = false;
        }
      }
      if (fits) choices.push(choice);
      else issues.push({
        field: `choices.${choice.key}`,
        message: `${definition?.label ?? "A choice"} no longer fits and was removed: ${choice.selections.map(selection => selection.label).join(", ") || "no selection"}.`,
      });
    }
    return { choices, issues };
  }

  private spell(id: number): Promise<SpellWithTags | null> {
    return fetchSpellById(this.connection, id, { isGm: false, campaignId: this.viewer.campaignId });
  }

  private async findSpells(refs: { name: string; source?: string }[]): Promise<(ref: { name: string; source?: string }) => number | undefined> {
    const lookup = buildSpellLookup(await fetchSpellRefIndex(this.connection, [...new Set(refs.map(ref => ref.name))]));
    return ref => resolveSpell(lookup, { name: ref.name, source: ref.source })?.id;
  }

  /**
   * Links new sheet spells to the compendium spell they name, so they follow a rename. A held spell
   * keeps its link. A new link must name a spell this viewer can read.
   */
  private async linkSpells(sources: PcSpellSource[], stored: PcBuild | null): Promise<PcSpellSource[]> {
    const held = new Map(stored?.spellSources.flatMap(source => source.spells).map(spell => [spell.id, spell]));
    const heldIds = new Set([...held.values()].map(spell => spell.spellId));
    const viewer = { isGm: this.viewer.isGm, campaignId: this.viewer.campaignId };
    const isSame = (spell: PcSpell) => {
      const previous = held.get(spell.id);
      return previous !== undefined && previous.name === spell.name && previous.source === spell.source;
    };
    const unlinked = sources.flatMap(source => source.spells)
      .filter(spell => spell.spellId === undefined && spell.source !== undefined && !isSame(spell));
    const find = unlinked.length ? await this.findSpells(unlinked) : undefined;
    const linkedSources: PcSpellSource[] = [];
    for (const [s, source] of sources.entries()) {
      const spells: PcSpell[] = [];
      for (const [index, spell] of source.spells.entries()) {
        let spellId = spell.spellId;
        if (spellId !== undefined) {
          if (!heldIds.has(spellId) && !await fetchSpellById(this.connection, spellId, viewer)) {
            throw buildIssue(`build.spellSources.${s}.spells.${index}.spellId`, "The spell is not available.");
          }
        } else if (isSame(spell)) spellId = held.get(spell.id)?.spellId;
        else if (spell.source !== undefined) {
          const match = find?.(spell);
          if (match !== undefined && await fetchSpellById(this.connection, match, viewer)) spellId = match;
        }
        spells.push(spellId === undefined || spellId === spell.spellId ? spell : { ...spell, spellId });
      }
      linkedSources.push({ ...source, spells });
    }
    return linkedSources;
  }

  /**
   * Applies the confirmed lines of one option's acquire plan. The plan is resolved here from the option
   * a player of the campaign sees, so a request can only pick from what the option grants. A refused
   * key, option or owner is a 400 on its path.
   */
  async acquire(
    state: { build: PcBuild; entity: PcAcquireEntity }, request: PcAcquireRequest, path: string,
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const issue = (field: string, message: string) => buildIssue(path ? `${path}.${field}` : field, message);
    const { classId, featureId, keys } = request;
    const option = await this.require(request.optionId, path ? `${path}.optionId` : "originRef");
    let { build } = state;
    const entry = build.classes.find(candidate => candidate.id === classId);
    if (classId !== undefined && !entry) throw issue("classId", "Unknown class.");
    if (request.classLevel !== undefined && (!entry || request.classLevel > entry.level)) {
      throw issue("classLevel", "The character has not reached this class level.");
    }
    const owner = pcAcquireOwner(option, { build, classId, featureId });
    if (!owner && isPcOriginKind(option.kind)) {
      throw issue(option.kind === "class" || option.kind === "subclass" ? "classId" : "optionId", `The character does not have this ${option.kind}.`);
    }
    if (!owner && featureId !== undefined) throw issue("featureId", "The character does not have this feature.");

    let selections: PcFeatureChoice[] | undefined;
    if (request.selections) {
      const feature = build.features.find(candidate => `feature:${candidate.id}` === owner);
      selections = await this.choices(option, request.selections, feature?.choices ?? [], path ? `${path}.selections` : "selections");
      if (feature) {
        const answered = new Map([...feature.choices, ...selections].map(choice => [choice.key, choice]));
        selections = [...answered.values()];
        build = { ...build, features: build.features.map(candidate => candidate === feature ? { ...feature, choices: [...answered.values()] } : candidate) };
      }
    }

    const context: PcAcquireContext & { entity: PcAcquireEntity } = {
      build, entity: state.entity, classId, classLevel: request.classLevel, featureId, selections,
      characterLevel: Math.max(1, build.classes.reduce((sum, candidate) => sum + candidate.level, 0)),
    };
    const { lines } = resolveAcquirePlan(option, context);
    const confirmed = new Map<string, string>();
    for (const [index, key] of keys.entries()) {
      const line = lines.find(candidate => candidate.key === key);
      if (!line) throw issue(`keys.${index}`, "The option does not grant this.");
      if (!line.apply && !line.alreadyPresent) {
        throw issue(`keys.${index}`, line.unticked === "class" ? "Choose the class this belongs to." : "Answer the choice first.");
      }
      confirmed.set(key, `keys.${index}`);
    }
    if (!owner && !isPcOriginKind(option.kind) && keys.length > 0 && !confirmed.has(`${option.id}:feature:${option.id}`)) {
      throw issue("keys", "Add the feature itself first.");
    }

    const added = lines.filter(line => confirmed.has(line.key) && !line.alreadyPresent);
    const options = new Map<number, PcCatalogOptionDetail>();
    const spells = new Map<string, Omit<PcSpell, "id" | "availability">>();
    for (const { key, apply } of added) {
      const at = confirmed.get(key)!;
      if (apply?.kind === "feature") options.set(apply.optionId, await this.require(apply.optionId, path ? `${path}.${at}` : at));
      if (apply?.kind === "spell") {
        const { spell } = apply;
        const id = spell.spellId ?? (await this.findSpells([spell]))(spell);
        const found = id === undefined ? null : await this.spell(id);
        if (!found) throw issue(at, `${spell.name} is not available.`);
        spells.set(key, acquiredSpell(found));
      }
    }
    return applyAcquireLines(option, context, added, { options, spells, newId: prefix => `${prefix}-${randomUUID()}` });
  }

  async build(build: PcBuild, stored: PcBuild | null): Promise<PcBuild> {
    this.scope = await linkScope(this.connection, stored, this.viewer);
    const byId = <T extends { id: string }>(list: readonly T[] | undefined, id: string) => list?.find(entry => entry.id === id);
    const classes = [];
    for (const [index, entry] of build.classes.entries()) {
      const previous = byId(stored?.classes, entry.id);
      const path = `build.classes.${index}`;
      classes.push(withOwnedRules({
        ...entry,
        origin: await this.origin(entry.origin, previous?.origin, `${path}.origin`, ["class"]),
        ...(entry.subclass ? { subclass: await this.origin(entry.subclass, previous?.subclass, `${path}.subclass`, ["subclass"]) } : {}),
      }, previous));
    }
    const features = [];
    for (const [index, feature] of build.features.entries()) {
      features.push(await this.feature(feature, byId(stored?.features, feature.id), `build.features.${index}`));
    }
    const spellSources = [];
    for (const [index, source] of build.spellSources.entries()) {
      spellSources.push({ ...source, origin: await this.origin(source.origin, byId(stored?.spellSources, source.id)?.origin, `build.spellSources.${index}.origin`) });
    }
    const pools = [];
    for (const [index, pool] of build.pools.entries()) {
      const previous = byId(stored?.pools, pool.id);
      pools.push(withOwnedScaling({ ...pool, source: await this.origin(pool.source, previous?.source, `build.pools.${index}.source`) }, previous));
    }
    return {
      ...build,
      classes,
      ...(build.species ? { species: await this.origin(build.species, stored?.species, "build.species", ["species"]) } : {}),
      ...(build.background ? { background: await this.origin(build.background, stored?.background, "build.background", ["background"]) } : {}),
      features,
      spellSources: await this.linkSpells(spellSources, stored),
      pools,
    };
  }
}

// ─── Build save ───────────────────────────────────────────────────────────────

/**
 * Save the build under its expected revision with the shared stat-block fields it carries: catalog
 * references resolve and confirmed acquire-plan lines apply on the server, the build owns languages, alignment and the derived skills,
 * saves, AC and passive Perception and writes them through to the stat block, and the locked play
 * state is reconciled. Stale: 409 with the latest sheet; invalid: 400 by path; nothing is written.
 */
async function savePcBuild(user: SheetUser, campaignId: number, entityId: number, save: PcBuildSave): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  const { sheet, changed } = await inTransaction(async connection => {
    const locked = await lockSheet(connection, entityId, viewer, true);
    if (save.expectedRevision !== locked.row.buildRevision) {
      throw await conflict(connection, locked, viewer, "stale", "The character has changed.", "build");
    }
    if (locked.row.buildRevision >= PC_LIMITS.revision) {
      throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "build");
    }
    const patch = save.entity ?? {};
    if (patch.hp !== undefined && patch.hp !== locked.entity.hp && locked.context.authority.kind !== "persistent") {
      throw await conflict(connection, locked, viewer, "liveAuthority", "Change maximum HP on the live encounter board.", "play");
    }
    const resolver = new BuildResolver(connection, viewer);
    const currentDomain = dnd5eEntityDbToDomain(locked.entity);
    const resolved = detachRemovedClasses(locked.row.build, await resolver.build(save.build, locked.row.build), currentDomain);
    let state = { build: resolved, entity: acquireEntity({ ...currentDomain, ...patch }) };
    for (const [index, request] of (save.acquire ?? []).entries()) state = await resolver.acquire(state, request, `acquire.${index}`);
    return storeBuild(connection, entityId, viewer, locked, state.build, save.acquire?.length ? { ...patch, ...state.entity } : patch);
  });
  if (changed) runtime.changed({ entityId, reason: "sheet" });
  return sheet;
}

const acquireEntity = ({ abilityScores, speeds, senses }: PcAcquireEntity): PcAcquireEntity =>
  ({ abilityScores, speeds, ...(senses ? { senses } : {}) });

/** Stores a resolved build and its stat-block patch under the locked revision plus one, or nothing when both are unchanged. */
async function storeBuild(
  connection: PoolConnection, entityId: number, viewer: PcSheetViewer, locked: LockedSheet, resolved: PcBuild, patch: NonNullable<PcBuildSave["entity"]>,
): Promise<{ sheet: PcSheet; changed: boolean }> {
  const currentDomain = dnd5eEntityDbToDomain(locked.entity);
  const maxHpChanged = patch.hp !== undefined && patch.hp !== locked.entity.hp;
  const entity: DnD5eEntityDetails = { ...currentDomain, ...patch };
  const build = normalizePcBuildOverrides(resolved, entity, locked.row.build);
  const issues = validatePcBuild(build);
  if (issues.length > 0) {
    throw new ValidationError("Invalid character build.", issues.map((issue): WriteIssue => ({ path: `build.${issue.field}`, message: issue.message })));
  }

  const lockedPlay = locked.row.play ?? initialPcPlayState();
  const play = reconcilePcPlayState(build, lockedPlay);
  const carried = await attachItemRules(connection, locked.inventory.items, inventoryViewer(viewer));
  const calculated = calculatePcSheet(entity, build, play, carried);
  const data = dnd5eEntityToWriteDb({ ...patch, ...pcStatBlockFields(build, calculated) });
  const currentHp = patch.hp !== undefined ? clampPcCurrentHp(locked.currentHp, patch.hp) : locked.currentHp;
  const currentDb = dnd5eEntityToWriteDb(currentDomain) as Record<string, unknown>;
  const entityUnchanged = Object.entries(data).every(([key, value]) => isDeepStrictEqual(value, currentDb[key]));
  if (
    locked.row.build !== null
    && entityUnchanged
    && play === lockedPlay
    && currentHp === locked.currentHp
    && samePcJson(build, locked.row.build)
  ) {
    const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
    return {
      sheet: await project(connection, viewer, locked.entity, locked.row, locked.currentHp, inventory, locked.context),
      changed: false,
    };
  }

  await updateCoreEntity(connection, entityId, data);
  await dnd5eModel.updateEntity(connection, entityId, data);
  // A new maximum HP is a vitals change: stored current HP is lowered to it (null stays full),
  // and the play and carry revisions advance with it.
  if (currentHp !== locked.currentHp) await storePcCurrentHp(connection, entityId, currentHp);

  const row: PcSheetRow = { ...locked.row, build, buildRevision: locked.row.buildRevision + 1 };
  await storePcBuild(connection, entityId, build, row.buildRevision);
  if (play !== lockedPlay || maxHpChanged) {
    if (row.playRevision >= PC_LIMITS.revision || (maxHpChanged && row.carryRevision >= PC_LIMITS.revision)) {
      throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "play");
    }
    row.play = play;
    row.playRevision += 1;
    row.carryRevision += Number(maxHpChanged);
    await storePcPlay(connection, entityId, play !== lockedPlay ? play : null, { play: row.playRevision, carry: row.carryRevision });
  }

  const saved = await dnd5eModel.readEntity(connection, entityId);
  const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
  return {
    sheet: await project(connection, viewer, saved ?? locked.entity, row, currentHp, inventory, locked.context),
    changed: true,
  };
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/**
 * A custom (unlinked) row first attuned gets the server-owned identity its copies share: the ID of
 * the row it is attuned from. On a stack the marker belongs to the split copy only.
 */
function withCustomAttunement(items: DnD5eIdentifiedInventoryItem[], command: PcSheetCommand) {
  if (command.kind !== "attune") return { items, stack: undefined };
  const row = items.find(entry => entry.rowId === command.rowId);
  if (!row || row.itemId !== undefined || row.copy?.customAttunement || !row.requiresAttunement) {
    return { items, stack: undefined };
  }
  const marked = { ...row, copy: { ...row.copy, customAttunement: { identity: row.rowId } } };
  return { items: items.map(entry => entry === row ? marked : entry), stack: row.quantity > 1 ? row.rowId : undefined };
}

/** The planner's rows as stored rows: projected fields dropped, the stack's provisional marker removed. */
function storedRows(items: PcInventoryRow[], stack: string | undefined): DnD5eStoredInventoryItem[] {
  return items.map(({ name, quantity, notes, itemId, rowId, copy, category, rarity, requiresAttunement, chargeCapacity, equipped }) => {
    let state = copy;
    if (state && rowId === stack) {
      const rest = { ...state };
      delete rest.customAttunement;
      state = Object.keys(rest).length > 0 ? rest : undefined;
    }
    return {
      name, quantity, rowId,
      ...(notes !== undefined ? { notes } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
      ...(itemId === undefined && category !== undefined ? { category } : {}),
      ...(itemId === undefined && rarity !== undefined ? { rarity } : {}),
      ...(itemId === undefined && requiresAttunement ? { requiresAttunement: true } : {}),
      ...(itemId === undefined && chargeCapacity !== undefined ? { chargeCapacity } : {}),
      ...(equipped ? { equipped } : {}),
      ...(state ? { copy: state } : {}),
    };
  });
}

const carriedChanged = (before: PcSheetRow["play"], after: PcSheetRow["play"]): boolean => {
  const from = before ?? initialPcPlayState();
  const to = after ?? from;
  return from.tempHp !== to.tempHp || from.exhaustion !== to.exhaustion || !samePcJson(from.conditions, to.conditions);
};

async function rejected(connection: PoolConnection, locked: LockedSheet, viewer: PcSheetViewer, issue: PcCommandIssue): Promise<Error> {
  return issue.kind === "invalid"
    ? new ValidationError("Invalid command.", issue.issues.map((entry): WriteIssue => ({ path: entry.field, message: entry.message })))
    : conflict(connection, locked, viewer, issue.reason, issue.message, issue.domain);
}

/**
 * `refreshOrigin`: a build write, so it takes a build save's locks and writes the stat block through.
 * The option is read as the campaign's players see it, also for a GM: a hidden or deleted one is refused.
 */
async function refreshOrigin(
  user: SheetUser, campaignId: number, entityId: number, command: Extract<PcSheetCommand, { kind: "refreshOrigin" }>,
): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  const { sheet, changed, issues } = await inTransaction(async connection => {
    const locked = await lockSheet(connection, entityId, viewer, true);
    const { build, buildRevision } = locked.row;
    const entity = dnd5eEntityDbToDomain(locked.entity);
    const resolver = new BuildResolver(connection, viewer);
    const { kind, id } = parsePcOriginRef(command.originRef);
    const catalogId = build && command.expected.build === buildRevision ? pcOriginAt(build, command.originRef)?.catalogId : undefined;
    const option = catalogId === undefined ? null : await resolver.option(catalogId);
    const feature = kind === "feature" ? build?.features.find(entry => entry.id === id) : undefined;
    const fitted = option && feature ? await resolver.fitChoices(option, feature.choices) : undefined;
    const outcome = applyPcSheetCommand(projectPcSheet({
      entity, build, play: locked.row.play, currentHp: locked.currentHp,
      revisions: { build: buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision }, context: locked.context,
    }), command, option ? { refresh: { option, choices: fitted?.choices } } : {});
    if (!outcome.ok) throw await rejected(connection, locked, viewer, outcome.issue);

    let state = { build: outcome.change.build!, entity: acquireEntity(entity) };
    if (command.keys?.length) {
      if (kind === "pool" || kind === "spellSource") throw new ValidationError("Invalid command.", [{ path: "keys", message: "Add lines through the option itself." }]);
      state = await resolver.acquire(state, {
        optionId: option!.id, keys: command.keys,
        ...(kind === "class" || kind === "subclass" ? { classId: id as PcClassId } : {}),
        ...(kind === "feature" ? { featureId: id as PcFeatureId } : {}),
      }, "");
    }
    return { ...await storeBuild(connection, entityId, viewer, locked, state.build, command.keys?.length ? state.entity : {}), issues: fitted?.issues };
  });
  if (changed) runtime.changed({ entityId, reason: "sheet" });
  return issues?.length ? { ...sheet, refreshIssues: issues } : sheet;
}

/**
 * One validated command over the locked character, sheet and gear, using the shared planner with
 * trusted per-row item rules (whatever the viewer may see of a link). Gear is stored first, so a
 * rejection at any point leaves every row, counter and revision as it was.
 */
async function runPcSheetCommand(user: SheetUser, campaignId: number, entityId: number, command: PcSheetCommand): Promise<PcSheet> {
  if (command.kind === "refreshOrigin") return refreshOrigin(user, campaignId, entityId, command);
  const viewer = await viewerFor(user, campaignId);
  const { sheet, changed } = await inTransaction(async connection => {
    const locked = await lockSheet(connection, entityId, viewer, false);
    const asOf = Date.now();
    const { items, stack } = withCustomAttunement(locked.inventory.items, command);
    const input = projectPcSheet({
      entity: dnd5eEntityDbToDomain(locked.entity), build: locked.row.build, play: locked.row.play, currentHp: locked.currentHp,
      inventory: await attachItemRules(connection, items, inventoryViewer(viewer)),
      revisions: { build: locked.row.buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision },
      context: locked.context, asOf,
    });
    const rulesByItem = await readPcItemRules(connection, items.flatMap(row => row.itemId === undefined ? [] : [row.itemId]));
    const itemRules = new Map(items.flatMap(row => {
      const rules = row.itemId === undefined ? undefined : rulesByItem.get(row.itemId);
      return rules ? [[row.rowId, rules] as const] : [];
    }));
    const splitRowId = newInventoryRowId();
    const outcome = applyPcSheetCommand(input, command, { itemRules, splitRowId, asOf, rollDie: sides => randomInt(1, sides + 1) });
    if (!outcome.ok) throw await rejected(connection, locked, viewer, outcome.issue);

    const { change } = outcome;
    let inventory: DnD5eIdentifiedInventory | undefined;
    let entity = locked.entity;
    if (change.items) {
      const rows = storedRows(change.items, stack);
      const splits = "rowId" in command && rows.some(row => row.rowId === splitRowId)
        ? [{ sourceRowId: command.rowId, rowId: splitRowId }] : [];
      const saved = await storeLockedInventory(connection, locked.inventory, rows, inventoryViewer(viewer), { splits });
      if (saved.status === "full") throw await conflict(connection, locked, viewer, "stock", "The inventory has no space for this change.", "inventory");
      if (saved.status === "invalidLink") throw await conflict(connection, locked, viewer, "eligibility", "A linked item is unavailable.", "inventory");
      inventory = saved.inventory;
      // Attuning or unattuning can change the stat block.
      entity = await dnd5eModel.readEntity(connection, entityId) ?? entity;
    }

    let row = locked.row;
    let currentHp = locked.currentHp;
    if (change.play !== undefined || change.currentHp !== undefined) {
      const carried = change.currentHp !== undefined || carriedChanged(locked.row.play, change.play ?? null);
      if (carried && row.carryRevision >= PC_LIMITS.revision) {
        throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "play");
      }
      row = {
        ...row,
        play: change.play ?? row.play,
        playRevision: outcome.revisions.play,
        carryRevision: row.carryRevision + Number(carried),
      };
      await storePcPlay(connection, entityId, change.play ?? null, { play: row.playRevision, carry: row.carryRevision });
      if (change.currentHp !== undefined) {
        currentHp = change.currentHp;
        await storePcCurrentHp(connection, entityId, currentHp);
      }
    }
    inventory ??= await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
    const anyChange = change.items !== undefined || change.play !== undefined || change.currentHp !== undefined;
    return { sheet: await project(connection, viewer, entity, row, currentHp, inventory, locked.context), changed: anyChange };
  });
  if (changed) runtime.changed({ entityId, reason: "sheet" });
  return sheet;
}

export default {
  getPcSheet,
  savePcBuild,
  runPcSheetCommand,
};
