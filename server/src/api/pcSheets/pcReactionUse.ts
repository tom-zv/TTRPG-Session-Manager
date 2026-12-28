import type { PoolConnection } from "mysql2/promise";
import type { ReactionCost, ReactionPayment, ReactionRequest, ReactionUse } from "shared/DTO/pcSheets/reactions.js";
import type { PcPoolId, PcPoolView, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { acquiredFeatures, actionEntries, entrySpell, isNamedReaction, linkedPools, untimedSpells, type ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { sheetReactionIssue } from "shared/domain/encounters/dnd5e/pcReactionConditions.js";
import { pcPoolSpent, pcPoolStored } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { monkActions } from "shared/domain/encounters/dnd5e/pcMonk/actions.js";
import { monkReactions } from "shared/domain/encounters/dnd5e/pcMonk/reactions.js";
import { sameJson } from "shared/domain/sameJson.js";
import { monkReactionChange, type MonkReactionChange } from "src/services/encounters/dnd5e/history/monkHistory.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { commandOnLockedSheet, readCastingTimes, readScopedSheet } from "./pcSheetService.js";
import { artificerReaction, type ArtificerReaction } from "./artificerReaction.js";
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
  artificer?: ArtificerReaction;
  monk?: MonkReactionChange;
}

const refuse = (message: string) => new ConflictError(message);

/** The command that pays, from the sheet alone. Null when the use costs nothing. */
function commandFor(sheet: PcSheet, entry: ActionEntry, { payment, expected, artificer }: ReactionRequest): PcSheetCommand | null {
  const revisions = { build: expected.build, play: expected.play };
  if (payment?.kind === "monk") {
    const kit = monkActions(sheet);
    const action = kit?.actions.find(row => row.id === payment.action);
    if (!kit || !action?.timing.startsWith("Reaction") || entry.kind !== "feature" || kit.features.get(action.grant)?.id !== entry.feature.id) {
      throw refuse("This Monk reaction is unavailable.");
    }
    const { inventory, ...input } = payment;
    return { ...input, expected: { ...revisions, inventory } };
  }
  if (entry.kind === "feature" && monkReactions(sheet).has(entry.feature.id)) {
    throw refuse("Choose this Monk reaction’s option first.");
  }
  const spell = entrySpell(sheet, entry);
  if (spell || entry.kind === "spell") {
    if (!spell || !payment || payment.kind === "pool") throw refuse("Choose what pays for this spell.");
    if (artificer && sheet.revisions.inventory !== expected.inventory) throw refuse("Check the focus in Gear before casting again.");
    return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment, ...artificer && { artificer }, expected: revisions };
  }
  if (artificer) throw refuse("Only spells can use a focus.");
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
  connection: PoolConnection, viewer: PcSheetViewer, entityId: number, request: ReactionRequest,
): Promise<PaidReaction & { changed: boolean }> {
  const { key, payment, override, expected } = request;
  let entry: ActionEntry | undefined;
  const { locked, input, row, changed } = await commandOnLockedSheet(connection, viewer, entityId, async sheet => {
    // A use without a cost has no command to check these for it.
    if (sheet.revisions.build !== expected.build || sheet.revisions.play !== expected.play) throw refuse("The character has changed. Review the reaction and try again.");
    const issue = sheetReactionIssue(sheet);
    if (issue) throw refuse(issue);
    const castingTimes = untimedSpells(sheet).length ? await readCastingTimes(connection, viewer) : undefined;
    entry = actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), castingTimes)
      .find(candidate => candidate.key === key && isNamedReaction(candidate));
    if (!entry) throw refuse("This reaction is no longer on the sheet.");
    return commandFor(sheet, entry, request);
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
    if (is > was) costs.push(costOf(pool, is - was, payment));
  }
  const artificer = request.artificer && row.play && artificerReaction(input.play, row.play, input.revisions.build);
  return {
    use: { name: entry!.label, spell: entrySpell(input, entry!) !== undefined, costs, ...(override && { override }) },
    pools, changed, ...artificer && { artificer },
    ...(row.play?.monk && (payment?.kind === "monk" || !sameJson(input.play.monk, row.play.monk)) && {
      monk: monkReactionChange(locked.row.buildRevision, input.play.monk, row.play.monk),
    }),
  };
}

/** The pools of a sheet as an undo is judged by them, or null for a viewer who may not read it now. `lock` is for a writer
 * that holds the character: it reads the sheet as it is now, not as the transaction first saw it. */
export async function readPoolStands(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, lock = false) {
  const sheet = await readScopedSheet(connection, entityId, viewer, lock);
  if (!sheet) return null;
  const { spentAt, buildRevision, play } = await readPcSheetRow(connection, entityId, lock);
  return {
    monk: { buildRevision, state: play?.monk },
    pools: new Map(sheet.calculated.pools.map(({ id, label, capacity }) =>
      [id, { label, capacity, spent: pcPoolSpent(sheet.play.spent, id), at: spentAt[id] ?? null }])),
  };
}
