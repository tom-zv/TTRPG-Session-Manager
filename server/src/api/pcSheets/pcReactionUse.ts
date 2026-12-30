import type { PoolConnection } from "mysql2/promise";
import type { ReactionCost, ReactionPayment, ReactionRequest, ReactionUse } from "shared/DTO/pcSheets/reactions.js";
import type { Drake } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId, PcPoolView, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { acquiredFeatures, actionEntries, entrySpell, isNamedReaction, linkedPools, type ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { sheetReactionIssue } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { isResistance } from "shared/domain/encounters/dnd5e/pcDrakewarden.js";
import { pcPoolSpent, pcPoolStored } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { monkActions } from "shared/domain/encounters/dnd5e/pcMonk/actions.js";
import { monkReactions } from "shared/domain/encounters/dnd5e/pcMonk/reactions.js";
import { sameJson } from "shared/domain/sameJson.js";
import { activeGear } from "shared/domain/encounters/dnd5e/pcDruid/projection.js";
import { INNERVATE_LABEL, INNERVATE_SLOT } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import { wearsGuardian } from "src/services/encounters/dnd5e/history/artificerField.js";
import { monkReactionChange, type MonkReactionChange } from "src/services/encounters/dnd5e/history/monkHistory.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import type { PcSheetRow } from "./pcSheetModel.js";
import { commandOnLockedSheet, readScopedSheet } from "./pcSheetService.js";
import { artificerReaction, type ArtificerReaction, type FieldGear } from "./artificerReaction.js";
import { reactionCast, type ReactionCast } from "./pcReactionCast.js";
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
  cast?: ReactionCast;
  /** Reflexive Resistance: the drake it was used beside. Redo needs the same one alive. */
  drake?: Pick<Drake, "classId" | "featureId" | "stamp">;
  /** Fixed cost of Blood Runic Mastery. Derived from the locked reaction, never a client amount. */
  bloodLoss?: number;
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

/** Compare the locked sheet with the accepted command. Every named use journals the same stamped resource facts. */
export function reactionPayment(
  { locked, input, row }: Pick<Awaited<ReturnType<typeof commandOnLockedSheet>>, "locked" | "input" | "row">,
  payment?: ReactionPayment,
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
    if (is > was) costs.push(costOf(pool, is - was, payment));
  }
  return {
    pools, costs,
    ...(row.play?.monk && (payment?.kind === "monk" || !sameJson(input.play.monk, row.play.monk)) && {
      monk: monkReactionChange(locked.row.buildRevision, input.play.monk, row.play.monk),
    }),
  };
}

/**
 * Pay for one named reaction on the caller's transaction. Timing, name and cost come from the locked sheet, never from
 * the request. The caller has checked that the user may run this combatant, and holds its board and every character on it.
 */
export async function payForReaction(
  connection: PoolConnection, viewer: PcSheetViewer, entityId: number, request: ReactionRequest, before: PcSheetRow,
  paladinBoardTurn?: "own" | "other",
): Promise<PaidReaction & { changed: boolean; after: PcSheetRow }> {
  const { key, payment, override, expected } = request;
  let entry: ActionEntry | undefined;
  const { locked, input, row, changed } = await commandOnLockedSheet(connection, viewer, entityId, (sheet, catalog) => {
    // A use without a cost has no command to check these for it.
    if (sheet.revisions.build !== expected.build || sheet.revisions.play !== expected.play) throw refuse("The character has changed. Review the reaction and try again.");
    const issue = sheetReactionIssue(sheet);
    if (issue) throw refuse(issue);
    entry = actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), spell => catalog?.(spell)?.castingTime)
      .find(candidate => candidate.key === key && isNamedReaction(candidate));
    if (!entry) throw refuse("This reaction is no longer on the sheet.");
    return commandFor(sheet, entry, request);
  }, { row: before, reaction: true, paladinBoardTurn });
  const { costs, pools, monk } = reactionPayment({ locked, input, row }, payment);
  const artificer = request.artificer && row.play && artificerReaction(input.play, row.play, input.revisions.build);
  const spell = entrySpell(input, entry!) !== undefined;
  const cast = row.play && row.playRevision !== input.revisions.play
    ? reactionCast(input.play, row.play, input.revisions.build) : undefined;
  const knight = paladinOf(input.build);
  const bloodLoss = entry?.kind === "feature" && knight?.traits.runicMastery?.id === entry.feature.id ? knight.entry.level : undefined;
  const { drake } = input.play;
  const beside = drake && entry?.kind === "feature" && isResistance(input, entry.feature)
    ? { classId: drake.classId, featureId: drake.featureId, stamp: drake.stamp } : undefined;
  const result = cast?.recall?.after;
  const spellRecall = result && { roll: result.roll, slotLevel: result.slotLevel, retained: result.retained };
  return {
    use: { name: entry!.label, spell, costs, ...(override && { override }), ...(spellRecall && { spellRecall }) },
    pools, changed, after: row, ...(beside && { drake: beside }), ...(bloodLoss && { bloodLoss }), ...(cast && { cast }), ...artificer && { artificer },
    ...(monk && { monk }),
  };
}

/** The pools of a sheet as an undo is judged by them, or null for a viewer who may not read it now. `lock` is for a writer
 * that holds the character: it reads the sheet as it is now, not as the transaction first saw it. */
export async function readPoolStands(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, lock = false) {
  const sheet = await readScopedSheet(connection, entityId, viewer, lock);
  if (!sheet) return null;
  const row = await readPcSheetRow(connection, entityId, lock);
  const { spentAt, buildRevision, play } = row;
  const armor = play?.artificer?.armor;
  const pools = new Map(sheet.calculated.pools.map(({ id, label, capacity }) =>
    [id, { label, capacity, spent: pcPoolSpent(sheet.play.spent, id), at: spentAt[id] ?? null }]));
  // The last use disappears from the spell picker. History still needs the exact paid stand until the grant expires.
  if (play?.innervate?.length && !pools.has(INNERVATE_SLOT)) pools.set(INNERVATE_SLOT, {
    label: INNERVATE_LABEL, capacity: play.innervate.length,
    spent: pcPoolSpent(play.spent, INNERVATE_SLOT), at: spentAt[INNERVATE_SLOT] ?? null,
  });
  return {
    monk: { buildRevision, state: play?.monk },
    // Wild Shape can meld an equipped suit. It still owns earlier points but cannot raise a new Field.
    artificer: {
      buildRevision, state: play?.artificer, items: sheet.inventory.items,
      wearsGuardian: !!armor && wearsGuardian(row, sheet.inventory.items),
      canRaiseField: (gear: FieldGear) => {
        const { druid } = sheet.play;
        const projected = druid ? { ...sheet.play, druid: { ...druid, ...gear } } : sheet.play;
        return activeGear({ ...sheet, play: projected }).some(item => item.rowId === armor);
      },
    },
    pools,
  };
}
