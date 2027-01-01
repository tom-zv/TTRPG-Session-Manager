import type { PoolConnection } from "mysql2/promise";
import type { ReactionCost, ReactionPayment, ReactionRequest, ReactionUse } from "shared/DTO/pcSheets/reactions.js";
import type { Drake } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId, PcSlotPoolId, PcPoolView, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { acquiredFeatures, actionEntries, entrySpell, isNamedReaction, linkedPools, type ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { isResistance } from "shared/domain/encounters/dnd5e/pcDrakewarden.js";
import { pcPoolSpent, pcPoolStored } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { INNERVATE_LABEL, INNERVATE_SLOT } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import { pcCreatableLevels, pcCreatedSlots, pcSlotPoolId } from "shared/domain/encounters/dnd5e/pcSlotConversion.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import type { PcSheetRow } from "./pcSheetModel.js";
import { commandOnLockedSheet, readScopedSheet } from "./pcSheetService.js";
import type { ArtificerReaction } from "./artificerReaction.js";
import { publicRecall, reactionCast, type ReactionCast } from "./pcReactionCast.js";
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
  /** The spell without the caster's private options or their prices. */
  publicUse?: ReactionUse;
  pools: PoolFact[];
  /** The made slots of one level, which a trade raised. `pools` has the pool of that level too, whether or not its count moved. */
  created?: { poolId: PcSlotPoolId; before: number; after: number };
  artificer?: ArtificerReaction;
  cast?: ReactionCast;
  /** Reflexive Resistance: the drake it was used beside. Redo needs the same one alive. */
  drake?: Pick<Drake, "classId" | "featureId" | "stamp">;
  /** It was cast as a spell that needs concentration, whatever that did to the board. */
  concentration?: true;
  /** The Compendium spell that it was a cast of without concentration, which makes way for the next such cast. */
  brief?: number;
  /** Fixed cost of Blood Runic Mastery. Derived from the locked reaction, never a client amount. */
  bloodLoss?: number;
}

const refuse = (message: string) => new ConflictError(message);

/** The command that pays, from the sheet alone. Null when the use costs nothing. */
function commandFor(sheet: PcSheet, entry: ActionEntry, { payment, expected, artificer }: ReactionRequest): PcSheetCommand | null {
  const revisions = { build: expected.build, play: expected.play };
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

export function costOf(pool: PcPoolView, amount: number, payment?: ReactionPayment): ReactionCost {
  if (pool.kind === "slot") return { kind: "slot", label: `level ${pool.slotLevel} slot`, amount };
  if (pool.kind === "pact") return { kind: "slot", label: "Pact Magic slot", amount };
  // An item's own name is for those who may read the sheet.
  if (pool.kind === "item") return { kind: "pool", label: "Item use", amount };
  if (payment?.kind === "freeUse" && payment.poolId === pool.id) return { kind: "freeUse", amount };
  return { kind: "pool", label: pool.label, amount };
}

/** Compare the locked sheet with the accepted command. Every named use journals the same stamped resource facts.
 * `extra`: the pool that also paid for something only its player is told of. The facts have it and the costs do not. */
export function reactionPayment(
  { locked, input, row }: Pick<Awaited<ReturnType<typeof commandOnLockedSheet>>, "locked" | "input" | "row">,
  payment?: ReactionPayment, extra?: PcPoolId,
) {
  const { spentAt } = locked.row;
  const pools: PoolFact[] = [];
  const costs: ReactionCost[] = [];
  for (const pool of input.calculated.pools) {
    const was = pcPoolStored(input.play.spent, pool);
    const is = pcPoolStored(row.play?.spent ?? {}, pool);
    if (was === is) continue;
    const at = spentAt[pool.id] ?? (pool.legacyId === undefined ? undefined : spentAt[pool.legacyId]) ?? null;
    pools.push({ poolId: pool.id, label: pool.label, before: { spent: was, at }, after: { spent: is, at: row.playRevision } });
    // A slotted abjuration can restore the ward. Undo needs that fact, but the recharge isn't a cost.
    const told = is - was - (pool.id === extra ? 1 : 0);
    if (told > 0) costs.push(costOf(pool, told, payment));
  }
  return { pools, costs };
}

/**
 * Pay for one named reaction on the caller's transaction. Timing, name and cost come from the locked sheet, never from
 * the request. The caller has checked that the user may run this combatant, and holds its board and every character on it.
 */
export async function payForReaction(
  connection: PoolConnection, viewer: PcSheetViewer, entityId: number, request: ReactionRequest, before: PcSheetRow,
): Promise<PaidReaction & { changed: boolean; after: PcSheetRow; turnSlot?: true; levelled?: true }> {
  const { key, payment, override, expected } = request;
  let entry: ActionEntry | undefined;
  const { locked, input, row, changed, takesConcentration, turnSlot } = await commandOnLockedSheet(connection, viewer, entityId, (sheet, catalog) => {
    // A use without a cost has no command to check these for it.
    if (sheet.revisions.build !== expected.build || sheet.revisions.play !== expected.play) throw refuse("The character has changed. Review the reaction and try again.");
    entry = actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), spell => catalog?.(spell)?.castingTime)
      .find(candidate => candidate.key === key && isNamedReaction(candidate));
    if (!entry) throw refuse("This reaction is no longer on the sheet.");
    return commandFor(sheet, entry, request);
  }, { row: before });
  const { costs, pools } = reactionPayment({ locked, input, row }, payment);
  const copy = entrySpell(input, entry!), spell = copy !== undefined;
  const cast = row.play && row.playRevision !== input.revisions.play
    ? reactionCast(input.play, row.play, input.revisions.build) : undefined;
  const knight = paladinOf(input.build);
  const bloodLoss = entry?.kind === "feature" && knight?.traits.runicMastery?.id === entry.feature.id ? knight.entry.level : undefined;
  const { drake } = input.play;
  const beside = drake && entry?.kind === "feature" && isResistance(input, entry.feature)
    ? { classId: drake.classId, featureId: drake.featureId, stamp: drake.stamp } : undefined;
  return {
    use: { name: entry!.label, spell, costs, ...(override && { override }), ...publicRecall(cast) },
    pools, changed, after: row, ...(copy && copy.level > 0 && !turnSlot && { levelled: true as const }), ...(turnSlot && { turnSlot }), ...(beside && { drake: beside }), ...(bloodLoss && { bloodLoss }), ...(takesConcentration && { concentration: true }), ...(cast && { cast }),
  };
}

/** The pools of a sheet as an undo is judged by them, or null for a viewer who may not read it now. `lock` is for a writer
 * that holds the character: it reads the sheet as it is now, not as the transaction first saw it. */
export async function readPoolStands(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, lock = false) {
  const sheet = await readScopedSheet(connection, entityId, viewer, lock);
  if (!sheet) return null;
  const row = await readPcSheetRow(connection, entityId, lock);
  const { spentAt, buildRevision, play } = row;
  const pools = new Map(sheet.calculated.pools.map(({ id, label, capacity }) =>
    [id, { label, capacity, spent: pcPoolSpent(sheet.play.spent, id), at: spentAt[id] ?? null }]));
  // The last use disappears from the spell picker. History still needs the exact paid stand until the grant expires.
  if (play?.innervate?.length && !pools.has(INNERVATE_SLOT)) pools.set(INNERVATE_SLOT, {
    label: INNERVATE_LABEL, capacity: play.innervate.length,
    spent: pcPoolSpent(play.spent, INNERVATE_SLOT), at: spentAt[INNERVATE_SLOT] ?? null,
  });
  // A slot of a level the class does not reach has no pool before it is made, nor after that is undone.
  const made = pcCreatedSlots(sheet.build, sheet.play);
  const creatable = new Map([...pcCreatableLevels(sheet.build)].map(level => {
    const id = pcSlotPoolId(level);
    return [id, { count: made.get(level) ?? 0, spent: pcPoolSpent(sheet.play.spent, id), at: spentAt[id] ?? null }] as const;
  }));
  return {
    creatable,
    artificer: { buildRevision, state: play?.artificer, items: sheet.inventory.items, attunementLimit: sheet.calculated.attunement.limit },
    pools,
  };
}
