import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { dnd5ePool } from "src/db.js";
import { ConflictError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import type {
  PcBuild, PcBuildSave, PcConflictReason, PcFeatureGrant, PcInventoryRow, PcOrigin, PcRevisions, PcSheet,
  PcSheetAuthority, PcSheetCommand, PcSheetCommandKind, PcSheetContext,
} from "shared/DTO/pcSheets/types.js";
import type { PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eIdentifiedInventory, DnD5eIdentifiedInventoryItem, DnD5eStoredInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import {
  calculatePcSheet, initialPcPlayState, projectPcSheet, reconcilePcPlayState, validatePcBuild, PC_LIMITS,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { findAssignablePcOption } from "src/services/pcCatalog/pcCatalogRepository.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/utils/format-transformers/encounter-transformers/dnd5e/entity-transformer.js";
import { updateCoreEntity, type InventoryViewer } from "../entityModel.js";
import { isInScope, lockEntityScope } from "../entityScope.js";
import dnd5eModel from "./dnd5eEntityModel.js";
import type { DnD5eEntityDB } from "./types.js";
import {
  lockInventoryForWrite, newInventoryRowId, projectInventory, readInventory, storeLockedInventory, type LockedInventory,
} from "./dnd5eInventoryModel.js";
import {
  lockPcSheetRow, normalizePcBuildOverrides, pcStatBlockFields, samePcJson, readPcCurrentHp, readPcItemRules, readPcSheetRow,
  storePcBuild, storePcCurrentHp, storePcPlay, type PcSheetRow,
} from "./pcSheetModel.js";

// ─── Character sheet service ──────────────────────────────────────────────────
// GET, PUT /build and POST /commands under /api/dnd5e/entities/:id/pc-sheet?campaignId=. Owners
// reach their characters in the campaign's party (PARTY_CHARACTER_WHERE); GMs any PC available in
// the campaign, whoever runs it. Anything else, including an NPC, is the same 404. Writes lock the
// core row (and a GM's campaign rows), the dnd5e.entities row, then the pc_sheets row, on one
// connection, and recheck access under those locks. Successes and 409s project through `project`.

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
  changed(change: { entityId: number; reason: "sheet" | "live-vitals" }): void;
}

const defaultRuntime: PcSheetRuntime = {
  authority: () => Promise.resolve({ authority: { kind: "persistent" }, liveActions: false }),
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
  runtime.changed({ entityId, reason: "sheet" });
}

const COMMANDS = Object.keys({
  setHp: true, setPrepared: true, spendPool: true, restorePool: true, correctPool: true, cast: true, rest: true,
  setTempHp: true, setConditions: true, setExhaustion: true, setInspiration: true, setXp: true, addCoin: true,
  spendCoin: true, transferCoin: true, consumeItem: true, spendCharge: true, setCharges: true, equip: true,
  endAttunement: true, attune: true,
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
  return { campaignId: viewer.campaignId, authority, capabilities: { editBuild: true, commands: [...COMMANDS], liveActions } };
}

/** The one scoped projection for reads, successful writes and conflicts. */
function project(
  entity: DnD5eEntityDB, row: PcSheetRow, currentHp: number | null, inventory: DnD5eIdentifiedInventory, context: PcSheetContext,
): PcSheet {
  return projectPcSheet({
    entity: dnd5eEntityDbToDomain(entity),
    build: row.build,
    play: row.play,
    currentHp,
    inventory: inventory.items as PcInventoryRow[],
    revisions: { build: row.buildRevision, play: row.playRevision, inventory: inventory.revision },
    context,
    asOf: Date.now(),
  });
}

// ─── Read ─────────────────────────────────────────────────────────────────────

async function canRead(connection: PoolConnection, entityId: number, viewer: PcSheetViewer): Promise<boolean> {
  if (!viewer.isGm) return dnd5eModel.isPartyCharacter(connection, { userId: viewer.userId, campaignId: viewer.campaignId }, entityId);
  const summary = await dnd5eModel.getEntitySummaryById({ isGm: true, campaignId: viewer.campaignId }, entityId, connection);
  return summary?.role === "pc";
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
    return project(entity, row, currentHp, inventory, await contextFor(connection, entityId, viewer, row));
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

/**
 * Lock order: core.entities (a GM's campaign rows with it), dnd5e.entities FOR UPDATE (which also
 * rechecks a player's party placement and control), the template claim for build saves, then
 * pc_sheets. A missing, out-of-campaign or unassigned character, or an NPC, is the same 404.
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
  if (templateEdit) await dnd5eModel.claimTemplateEdit(connection, entityId, true);
  const row = await lockPcSheetRow(connection, entityId);
  const currentHp = await readPcCurrentHp(connection, entityId);
  return { entity, currentHp, inventory, row, context: await contextFor(connection, entityId, viewer, row) };
}

/** A 409 carrying the latest scoped sheet, projected from the locked (unchanged) state. */
async function conflict(
  connection: PoolConnection, locked: LockedSheet, viewer: PcSheetViewer,
  reason: PcConflictReason, message: string, domain?: keyof PcRevisions,
): Promise<ConflictError> {
  const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
  const sheet = project(locked.entity, locked.row, locked.currentHp, inventory, locked.context);
  return new ConflictError(message, { reason, ...(domain ? { domain } : {}), sheet });
}

const buildIssue = (path: string, message: string) => new ValidationError("Invalid character build.", [{ path, message }]);

// ─── Catalog references ───────────────────────────────────────────────────────

const sectionParagraphs = (detail: PcCatalogOptionDetail): string[] =>
  detail.sections.map(section => section.title ? `${section.title}. ${section.text}` : section.text);

const originOf = (detail: PcCatalogOptionDetail): PcOrigin => ({
  name: detail.name, book: detail.source, ...(detail.page !== undefined ? { page: detail.page } : {}), catalogId: detail.id,
});

/**
 * Resolves new or changed catalog references in the requested campaign with player visibility
 * (also for GMs), saving the approved catalog text. An unchanged reference keeps the snapshot
 * stored with the character, so catalog edits and reimports never rewrite acquired choices or text.
 * An unassignable option (hidden, out of campaign, wrong kind or missing) is a 400 on its path.
 */
class BuildResolver {
  private readonly cache = new Map<number, Promise<PcCatalogOptionDetail | null>>();

  constructor(private readonly connection: PoolConnection, private readonly campaignId: number) {}

  option(optionId: number): Promise<PcCatalogOptionDetail | null> {
    let found = this.cache.get(optionId);
    if (!found) {
      found = findAssignablePcOption({ campaignId: this.campaignId, optionId }, this.connection);
      this.cache.set(optionId, found);
    }
    return found;
  }

  async require(optionId: number, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcCatalogOptionDetail> {
    const detail = await this.option(optionId);
    if (!detail || (kinds && !kinds.includes(detail.kind))) throw buildIssue(path, "The option is not available.");
    return detail;
  }

  async origin(origin: PcOrigin, previous: PcOrigin | undefined, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcOrigin> {
    if (origin.catalogId === undefined) return origin;
    if (previous?.catalogId === origin.catalogId) return previous;
    return originOf(await this.require(origin.catalogId, `${path}.catalogId`, kinds));
  }

  private async choices(detail: PcCatalogOptionDetail, choices: PcFeatureGrant["choices"], path: string): Promise<PcFeatureGrant["choices"]> {
    const resolved: PcFeatureGrant["choices"] = [];
    for (const [index, choice] of choices.entries()) {
      const at = `${path}.${index}`;
      const definition = detail.choices.find(entry => entry.key === choice.key);
      if (!definition || resolved.some(entry => entry.key === choice.key)) throw buildIssue(`${at}.key`, "Unknown or repeated choice.");
      const keys = choice.selections.map(selection => selection.key);
      if (new Set(keys).size !== keys.length) throw buildIssue(`${at}.selections`, "A selection is repeated.");
      const selections: PcFeatureGrant["choices"][number]["selections"] = [];
      let count: number;
      switch (definition.kind) {
        case "ability":
        case "skill":
        case "proficiency":
        case "weightedAbility": {
          count = definition.kind === "weightedAbility"
            ? Math.max(0, ...definition.distributions.map(weights => weights.length))
            : definition.count;
          for (const [s, selection] of choice.selections.entries()) {
            const value = definition.values.find(entry => entry.value === selection.key);
            if (!value) throw buildIssue(`${at}.selections.${s}.key`, "Not one of this choice's values.");
            selections.push({ key: value.value, label: value.label });
          }
          break;
        }
        case "lineage":
        case "variant":
        case "catalog":
        case "feat":
        case "optionalFeature": {
          count = definition.count;
          for (const [s, selection] of choice.selections.entries()) {
            const optionId = /^\d+$/.test(selection.key) ? Number(selection.key) : NaN;
            const listed = "options" in definition ? definition.options.some(option => option.id === optionId) : true;
            const picked = listed && Number.isSafeInteger(optionId) ? await this.option(optionId) : null;
            const fits = picked !== null && ("filter" in definition
              ? picked.kind === definition.kind
                && (definition.filter.families.length === 0 || (picked.families ?? []).some(family => definition.filter.families.includes(family)))
                && (!definition.filter.sources?.length || definition.filter.sources.includes(picked.source))
              : true);
            if (!picked || !fits) throw buildIssue(`${at}.selections.${s}.key`, "The option is not available.");
            selections.push({ key: String(picked.id), label: picked.name, paragraphs: sectionParagraphs(picked) });
          }
          break;
        }
        case "spell":
          count = definition.count;
          selections.push(...choice.selections);
          break;
        case "manual":
          count = PC_LIMITS.entries;
          selections.push(...choice.selections);
          break;
      }
      if (selections.length > count) throw buildIssue(`${at}.selections`, `Choose at most ${count}.`);
      resolved.push({ key: choice.key, selections });
    }
    return resolved;
  }

  async feature(grant: PcFeatureGrant, previous: PcFeatureGrant | undefined, path: string): Promise<PcFeatureGrant> {
    const catalogId = grant.source.catalogId;
    if (catalogId === undefined) return grant;
    const sameSource = previous?.source.catalogId === catalogId;
    if (sameSource && samePcJson(previous.choices, grant.choices)) {
      return { ...grant, source: previous.source, paragraphs: previous.paragraphs, choices: previous.choices };
    }
    // A new reference, or new choices on an existing one, needs the option to be assignable now.
    const detail = await this.require(catalogId, `${path}.source.catalogId`);
    const choices = await this.choices(detail, grant.choices, `${path}.choices`);
    return sameSource
      ? { ...grant, source: previous.source, paragraphs: previous.paragraphs, choices }
      : { ...grant, name: detail.name, source: originOf(detail), paragraphs: sectionParagraphs(detail), choices };
  }

  async build(build: PcBuild, stored: PcBuild | null): Promise<PcBuild> {
    const byId = <T extends { id: string }>(list: readonly T[] | undefined, id: string) => list?.find(entry => entry.id === id);
    const classes = [];
    for (const [index, entry] of build.classes.entries()) {
      const previous = byId(stored?.classes, entry.id);
      const path = `build.classes.${index}`;
      classes.push({
        ...entry,
        origin: await this.origin(entry.origin, previous?.origin, `${path}.origin`, ["class"]),
        ...(entry.subclass ? { subclass: await this.origin(entry.subclass, previous?.subclass, `${path}.subclass`, ["subclass"]) } : {}),
      });
    }
    const features = [];
    for (const [index, grant] of build.features.entries()) {
      features.push(await this.feature(grant, byId(stored?.features, grant.id), `build.features.${index}`));
    }
    const spellSources = [];
    for (const [index, source] of build.spellSources.entries()) {
      spellSources.push({ ...source, origin: await this.origin(source.origin, byId(stored?.spellSources, source.id)?.origin, `build.spellSources.${index}.origin`) });
    }
    const pools = [];
    for (const [index, pool] of build.pools.entries()) {
      pools.push({ ...pool, source: await this.origin(pool.source, byId(stored?.pools, pool.id)?.source, `build.pools.${index}.source`) });
    }
    return {
      ...build,
      classes,
      ...(build.species ? { species: await this.origin(build.species, stored?.species, "build.species", ["species"]) } : {}),
      ...(build.background ? { background: await this.origin(build.background, stored?.background, "build.background", ["background"]) } : {}),
      features,
      spellSources,
      pools,
    };
  }
}

// ─── Build save ───────────────────────────────────────────────────────────────

/**
 * Save the build under its expected revision with the shared stat-block fields it carries: catalog
 * references resolve on the server, the build owns languages, alignment and the derived skills,
 * saves, AC and passive Perception and writes them through to the stat block, and the locked play
 * state is reconciled. Stale: 409 with the latest sheet; invalid: 400 by path; nothing is written.
 */
async function savePcBuild(user: SheetUser, campaignId: number, entityId: number, save: PcBuildSave): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  const sheet = await inTransaction(async connection => {
    const locked = await lockSheet(connection, entityId, viewer, true);
    if (save.expectedRevision !== locked.row.buildRevision) {
      throw await conflict(connection, locked, viewer, "stale", "The character has changed.", "build");
    }
    if (locked.row.buildRevision >= PC_LIMITS.revision) {
      throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "build");
    }
    const resolved = await new BuildResolver(connection, campaignId).build(save.build, locked.row.build);
    const patch = save.entity ?? {};
    const entity: DnD5eEntityDetails = { ...dnd5eEntityDbToDomain(locked.entity), ...patch };
    const build = normalizePcBuildOverrides(resolved, entity, locked.row.build);
    const issues = validatePcBuild(build);
    if (issues.length > 0) {
      throw new ValidationError("Invalid character build.", issues.map((issue): WriteIssue => ({ path: `build.${issue.field}`, message: issue.message })));
    }

    const lockedPlay = locked.row.play ?? initialPcPlayState();
    const play = reconcilePcPlayState(build, lockedPlay);
    const calculated = calculatePcSheet(entity, build, play, locked.inventory.items as PcInventoryRow[]);
    const data = dnd5eEntityToWriteDb({ ...patch, ...pcStatBlockFields(build, calculated) });
    await updateCoreEntity(connection, entityId, data);
    await dnd5eModel.updateEntity(connection, entityId, data);
    // Structural changes to maximum HP keep stored current HP up to the new maximum (null stays full).
    let currentHp = locked.currentHp;
    if (patch.hp !== undefined && currentHp !== null && currentHp > patch.hp) {
      currentHp = patch.hp;
      await storePcCurrentHp(connection, entityId, currentHp);
    }

    const row: PcSheetRow = { ...locked.row, build, buildRevision: locked.row.buildRevision + 1 };
    await storePcBuild(connection, entityId, build, row.buildRevision);
    if (play !== lockedPlay) {
      if (row.playRevision >= PC_LIMITS.revision) {
        throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "play");
      }
      row.play = play;
      row.playRevision += 1;
      await storePcPlay(connection, entityId, play, { play: row.playRevision, carry: row.carryRevision });
    }

    const saved = await dnd5eModel.readEntity(connection, entityId);
    const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
    return project(saved ?? locked.entity, row, currentHp, inventory, locked.context);
  });
  runtime.changed({ entityId, reason: "sheet" });
  return sheet;
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/**
 * A custom (unlinked) row first attuned gets the server-owned identity its copies share: the ID of
 * the row it is attuned from. On a stack the marker belongs to the split copy only.
 */
function withCustomAttunement(items: DnD5eIdentifiedInventoryItem[], command: PcSheetCommand) {
  if (command.kind !== "attune") return { items, stack: undefined };
  const row = items.find(entry => entry.rowId === command.rowId);
  if (!row || row.itemId !== undefined || row.copy?.customAttunement) return { items, stack: undefined };
  const marked = { ...row, copy: { ...row.copy, customAttunement: { identity: row.rowId } } };
  return { items: items.map(entry => entry === row ? marked : entry), stack: row.quantity > 1 ? row.rowId : undefined };
}

/** The planner's rows as stored rows: projected fields dropped, the stack's provisional marker removed. */
function storedRows(items: PcInventoryRow[], stack: string | undefined): DnD5eStoredInventoryItem[] {
  return items.map(({ name, quantity, notes, itemId, rowId, copy, coinTransfer }) => {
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
      ...(state ? { copy: state } : {}),
      ...(coinTransfer ? { coinTransfer } : {}),
    };
  });
}

const carriedChanged = (before: PcSheetRow["play"], after: PcSheetRow["play"]): boolean => {
  const from = before ?? initialPcPlayState();
  const to = after ?? from;
  return from.tempHp !== to.tempHp || from.exhaustion !== to.exhaustion || !samePcJson(from.conditions, to.conditions);
};

/**
 * One validated command over the locked character, sheet and gear, using the shared planner with
 * trusted per-row item rules (whatever the viewer may see of a link). Gear is stored first, so a
 * rejection at any point leaves every row, counter and revision as it was.
 */
async function runPcSheetCommand(user: SheetUser, campaignId: number, entityId: number, command: PcSheetCommand): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  const { sheet, changed } = await inTransaction(async connection => {
    const locked = await lockSheet(connection, entityId, viewer, false);
    const asOf = Date.now();
    const { items, stack } = withCustomAttunement(locked.inventory.items, command);
    const input = projectPcSheet({
      entity: dnd5eEntityDbToDomain(locked.entity), build: locked.row.build, play: locked.row.play, currentHp: locked.currentHp,
      inventory: items as PcInventoryRow[],
      revisions: { build: locked.row.buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision },
      context: locked.context, asOf,
    });
    const rulesByItem = await readPcItemRules(connection, items.flatMap(row => row.itemId === undefined ? [] : [row.itemId]));
    const itemRules = new Map(items.flatMap(row => {
      const rules = row.itemId === undefined ? undefined : rulesByItem.get(row.itemId);
      return rules ? [[row.rowId, rules] as const] : [];
    }));
    const splitRowId = newInventoryRowId();
    const outcome = applyPcSheetCommand(input, command, { itemRules, splitRowId, asOf });
    if (!outcome.ok) {
      const { issue } = outcome;
      if (issue.kind === "invalid") {
        throw new ValidationError("Invalid command.", issue.issues.map((entry): WriteIssue => ({ path: entry.field, message: entry.message })));
      }
      throw await conflict(connection, locked, viewer, issue.reason, issue.message, issue.domain);
    }

    const { change } = outcome;
    let inventory: DnD5eIdentifiedInventory | undefined;
    if (change.items) {
      const rows = storedRows(change.items, stack);
      const splits = "rowId" in command && rows.some(row => row.rowId === splitRowId)
        ? [{ sourceRowId: command.rowId, rowId: splitRowId }] : [];
      const saved = await storeLockedInventory(connection, locked.inventory, rows, inventoryViewer(viewer), { splits });
      if (saved.status === "full") throw await conflict(connection, locked, viewer, "stock", "The inventory has no space for this change.", "inventory");
      if (saved.status === "invalidLink") throw await conflict(connection, locked, viewer, "eligibility", "A linked item is unavailable.", "inventory");
      inventory = saved.inventory;
    }

    let row = locked.row;
    let currentHp = locked.currentHp;
    if (change.play !== undefined || change.currentHp !== undefined) {
      const carried = change.currentHp !== undefined || carriedChanged(locked.row.play, change.play ?? null);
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
    return { sheet: project(locked.entity, row, currentHp, inventory, locked.context), changed: anyChange };
  });
  if (changed) runtime.changed({ entityId, reason: "sheet" });
  return sheet;
}

export default {
  getPcSheet,
  savePcBuild,
  runPcSheetCommand,
};
