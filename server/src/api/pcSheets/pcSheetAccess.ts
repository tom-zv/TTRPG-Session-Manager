import { projectPcAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { dnd5ePool } from "src/db.js";
import { NotFoundError } from "src/api/HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import type { PcSheetAuthority, PcSheetCommandKind, PcSheetContext } from "shared/DTO/pcSheets/types.js";
import { PERSISTENT_VITALS_COMMANDS } from "shared/domain/encounters/dnd5e/pcResources.js";
import type { InventoryViewer } from "../compendium/entities/entityModel.js";
import { isInScope, lockEntityScope } from "../compendium/entities/entityScope.js";
import dnd5eModel from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { DnD5eEntityDB } from "../compendium/entities/dnd5e/types.js";
import { lockInventoryForWrite, type LockedInventory } from "../compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { hasSheetScope, lockPcSheetRow, readPcCurrentHp, type PcSheetRow } from "./pcSheetModel.js";

/** Who asks, in which campaign. */
export interface PcSheetViewer {
  isGm: boolean;
  userId: number;
  campaignId: number;
}

export type SheetUser = Pick<UserDB, "id" | "is_gm">;

type PcAuthorityReader = (input: {
  connection: PoolConnection;
  entityId: number;
  viewer: PcSheetViewer;
  row: PcSheetRow;
}) => Promise<{ authority: PcSheetAuthority; liveActions: boolean }>;

let readAuthority: PcAuthorityReader = projectPcAuthority;

/** Replace how a sheet's authority is read (tests). Returns a function restoring the previous reader. */
export function setPcAuthorityReader(next: PcAuthorityReader): () => void {
  const previous = readAuthority;
  readAuthority = next;
  return () => { readAuthority = previous; };
}

const COMMANDS = Object.keys({
  setHp: true, damage: true, setPrepared: true, spendPool: true, restorePool: true, correctPool: true, cast: true, rest: true,
  setTempHp: true, setConditions: true, setExhaustion: true, setInspiration: true, setXp: true, addCoin: true,
  spendCoin: true, consumeItem: true, spendCharge: true, setCharges: true,
  endAttunement: true, attune: true, refreshOrigin: true,
} satisfies Record<PcSheetCommandKind, true>) as PcSheetCommandKind[];

export const notFound = () => new NotFoundError("Character not found");

export const inventoryViewer = (viewer: PcSheetViewer): InventoryViewer => viewer.isGm
  ? { isGm: true, campaignId: viewer.campaignId }
  : { isGm: false, party: { userId: viewer.userId, campaignId: viewer.campaignId } };

export async function viewerFor(user: SheetUser, campaignId: number): Promise<PcSheetViewer> {
  await campaignService.assertCampaignAccess(user, campaignId);
  return { isGm: user.is_gm, userId: user.id, campaignId };
}

export async function readOnly<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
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

export async function inTransaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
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

export async function contextFor(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, row: PcSheetRow): Promise<PcSheetContext> {
  const { authority, liveActions } = await readAuthority({ connection, entityId, viewer, row });
  const commands = authority.kind === "persistent"
    ? [...COMMANDS]
    : COMMANDS.filter(kind => !PERSISTENT_VITALS_COMMANDS.has(kind));
  return { campaignId: viewer.campaignId, authority, capabilities: { editBuild: true, commands, liveActions } };
}

export async function canRead(connection: PoolConnection, entityId: number, viewer: PcSheetViewer): Promise<boolean> {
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

// ─── Locked writes ────────────────────────────────────────────────────────────

export interface LockedSheet {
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
 * Campaign access is checked again last, after everything the write reads. The write reads this without locking campaign rows after the entity.
 */
export async function lockSheet(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, templateEdit: boolean): Promise<LockedSheet> {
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
