import type { PoolConnection } from "mysql2/promise";
import type { ReactionCost, ReactionPayment, ReactionRequest, ReactionUse } from "shared/DTO/pcSheets/reactions.js";
import type { PcPoolId, PcPoolView, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { acquiredFeatures, actionEntries, entrySpell, isNamedReaction, linkedPools, untimedSpells, type ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { pcPoolSpent, pcPoolStored } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { commandOnLockedSheet, readCastingTimes, readScopedSheet } from "./pcSheetService.js";
import { readPcSheetRow } from "./pcSheetModel.js";

/** A pool's stored count and the play revision that count is from. Null while no change was ever stamped. */
export interface PoolStand {
  spent: number;
  at: number | null;
}

/** What one use did to one pool. Server only: an undo puts `before` back while the pool still stands at `after`. */
export interface PoolFact {
  poolId: PcPoolId;
  label: string;
  before: PoolStand;
  after: PoolStand;
}

export interface PaidReaction {
  use: ReactionUse;
  pools: PoolFact[];
}

const refuse = (message: string) => new ConflictError(message);

/** The command that pays, from the sheet alone. Null when the use costs nothing. */
function commandFor(sheet: PcSheet, entry: ActionEntry, payment: ReactionPayment | undefined, expected: ReactionRequest["expected"]): PcSheetCommand | null {
  const revisions = { build: expected.build, play: expected.play };
  const spell = entrySpell(sheet, entry);
  if (spell || entry.kind === "spell") {
    if (!spell || !payment || payment.kind === "pool") throw refuse("Choose what pays for this spell.");
    return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment, expected: revisions };
  }
  const pools = linkedPools(sheet, entry);
  if (!pools.length) {
    if (payment) throw refuse("This reaction's cost has changed. Review it and try again.");
    return null;
  }
  if (payment?.kind !== "pool" || !pools.some(({ id }) => id === payment.poolId)) {
    throw refuse("This reaction's cost has changed. Review it and try again.");
  }
  return { kind: "spendPool", poolId: payment.poolId, amount: 1, expected: revisions };
}

function costOf(pool: PcPoolView, amount: number, payment: ReactionPayment | undefined): ReactionCost {
  if (pool.kind === "slot") return { kind: "slot", label: `level ${pool.slotLevel} slot`, amount };
  if (pool.kind === "pact") return { kind: "slot", label: "Pact Magic slot", amount };
  if (payment?.kind === "freeUse") return { kind: "freeUse", amount };
  return { kind: "pool", label: pool.label, amount };
}

/**
 * Pay for one named reaction on the caller's transaction. Timing, name and cost come from the locked sheet, never from
 * the request. The caller has checked that the user may run this combatant, and holds its board and every character on it.
 */
export async function payForReaction(
  connection: PoolConnection, viewer: PcSheetViewer, entityId: number, { key, payment, override, expected }: ReactionRequest,
): Promise<PaidReaction> {
  let entry: ActionEntry | undefined;
  const { locked, input, row } = await commandOnLockedSheet(connection, viewer, entityId, async sheet => {
    // A use without a cost has no command to check these for it.
    if (sheet.revisions.build !== expected.build || sheet.revisions.play !== expected.play) throw refuse("The character has changed. Review the reaction and try again.");
    const castingTimes = untimedSpells(sheet).length ? await readCastingTimes(connection, viewer) : undefined;
    entry = actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), castingTimes)
      .find(candidate => candidate.key === key && isNamedReaction(candidate));
    if (!entry) throw refuse("This reaction is no longer on the sheet.");
    return commandFor(sheet, entry, payment, expected);
  });
  const { spentAt } = locked.row;
  const pools: PoolFact[] = [];
  const costs: ReactionCost[] = [];
  for (const pool of input.calculated.pools) {
    const was = pcPoolStored(input.play.spent, pool);
    const is = pcPoolStored(row.play?.spent ?? {}, pool);
    if (was === is) continue;
    const at = spentAt[pool.id] ?? (pool.legacyId === undefined ? undefined : spentAt[pool.legacyId]) ?? null;
    pools.push({ poolId: pool.id, label: pool.label, before: { spent: was, at }, after: { spent: is, at: row.playRevision } });
    costs.push(costOf(pool, is - was, payment));
  }
  return {
    use: { name: entry!.label, spell: entrySpell(input, entry!) !== undefined, costs, ...(override && { override }) },
    pools,
  };
}

/** The pools of a sheet as an undo is judged by them, or null for a viewer who may not read it now. `lock` is for a writer
 * that holds the character: it reads the sheet as it is now, not as the transaction first saw it. */
export async function readPoolStands(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, lock = false) {
  const sheet = await readScopedSheet(connection, entityId, viewer, lock);
  if (!sheet) return null;
  const { spentAt } = await readPcSheetRow(connection, entityId, lock);
  return new Map(sheet.calculated.pools.map(({ id, label, capacity }) =>
    [id, { label, capacity, spent: pcPoolSpent(sheet.play.spent, id), at: spentAt[id] ?? null }]));
}
