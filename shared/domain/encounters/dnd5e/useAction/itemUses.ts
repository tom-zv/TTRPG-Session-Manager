import type { PcInventoryRow, PcItemSpell, PcItemSpellSource, PcSheet } from "../../../../DTO/pcSheets/types.js";
import type { ItemNumber, ItemUse } from "../../../dnd5e/itemUse.js";
import { MASTERY_USES } from "../../../dnd5e/weaponMastery.js";
import { elixirUse } from "../artificer/elixirUse.js";
import { itemCastSpell } from "../pcCastingTime.js";
import { pcWeaponTrained } from "../pcItemEffects.js";
import { pcHeldMasteries } from "../pcMastery.js";
import type { UseSource } from "./types.js";

/** One use of something carried, with the numbers of whoever carries it, and the Compendium record it was read from. */
export interface CarriedUse {
  row: PcInventoryRow;
  /** What the table reads: the item, and which of its uses where it has several. */
  title: string;
  use: ItemUse & { dc?: number; attack?: number };
  item: { id: number; revision: number } | null;
}

type CarryingSheet = Pick<PcSheet, "build" | "calculated" | "inventory">;

/** The mastery properties of the weapons in hand that the character has the mastery of. Two weapons with the same one and the same DC offer it once. */
function masteryUses({ build, calculated, inventory }: CarryingSheet): CarriedUse[] {
  const held = pcHeldMasteries(build).map(({ label }) => label);
  if (!held.length) return [];
  const all = calculated.suggestedAttacks.flatMap(({ rowId, roll }) => {
    const row = inventory.items.find(entry => entry.rowId === rowId), { weapon, record } = row?.rules ?? {};
    if (!row || !record || !weapon || roll.kind !== "attack" || !pcWeaponTrained(held, undefined, weapon.kind ?? weapon.name ?? row.name)) return [];
    const dc = 8 + calculated.proficiency + calculated.abilities[roll.ability].modifier;
    return (weapon.mastery ?? []).flatMap((name): CarriedUse[] => {
      const use = MASTERY_USES.get(name);
      return use ? [{ row, title: name, item: record, use: numbered(use.steps[0].test ? { ...use, dc } : use, calculated) }] : [];
    });
  });
  return all.filter(({ use }, index) => all.findIndex(other => other.use.key === use.key && other.use.dc === use.dc) === index);
}

/** A use whose numbers are the character's, not the item's, with those filled in. */
function numbered({ dc, attack, ...use }: ItemUse, { proficiency, abilities }: PcSheet["calculated"]): CarriedUse["use"] {
  const own = (value: ItemNumber, base: number) => typeof value === "number" ? value : base + proficiency + abilities[value].modifier;
  return { ...use, ...(dc !== undefined && { dc: own(dc, 8) }), ...(attack !== undefined && { attack: own(attack, 0) }) };
}

/** What the things a character carries let them do. One that needs attunement has to be attuned. */
export const carriedUses = (sheet: CarryingSheet): CarriedUse[] => [
  ...sheet.inventory.items.flatMap((row): CarriedUse[] => {
    const { uses = [], record, requiresAttunement } = row.rules ?? {}, elixir = elixirUse(row, sheet);
    if (elixir) return [{ row, title: row.name, use: numbered(elixir, sheet.calculated), item: null }];
    return !record || requiresAttunement && !row.copy?.attuned ? [] : uses.map(use => ({ row, title: uses.length > 1 ? `${use.name} (${row.name})` : row.name, use: numbered(use, sheet.calculated), item: record }));
  }),
  ...masteryUses(sheet),
];

export type ItemCast = Omit<Extract<UseSource, { kind: "itemSpell" }>, "spell">;

/** How a use names a spell that an item casts. Nothing while its counter is not on the sheet. */
export function itemCastOf({ rowId }: Pick<PcItemSpellSource, "rowId">, { name, level, cost, poolId }: PcItemSpell): ItemCast | undefined {
  const payment = cost.kind === "perRest" ? poolId && { kind: cost.kind, poolId } : cost;
  return payment ? { kind: "itemSpell", rowId, name, ...(level && { level }), payment } : undefined;
}

export const castCommandOf = ({ revisions }: Pick<PcSheet, "revisions">, { rowId, name, level, payment }: ItemCast) =>
  ({ kind: "castItem", rowId, name, ...(level && { level }), payment, expected: revisions }) as const;

/** The spell of an item as the sheet has it now, with the item's numbers, or the character's where it prints none. */
export function carriedSpell(sheet: PcSheet, cast: ItemCast) {
  const source = sheet.calculated.itemSpells.find(entry => entry.rowId === cast.rowId), spell = itemCastSpell(sheet, castCommandOf(sheet, cast));
  return source && spell && { spell, dc: spell.saveDc ?? source.dc, attack: spell.attackBonus ?? source.attack, modifier: source.modifier,
    /** The item gives what the spell does without a casting, so that nothing asks for concentration. */
    direct: sheet.inventory.items.find(row => row.rowId === cast.rowId)?.rules?.directMagic };
}

/** What an item asks for one use or spell and has left of it, and whether some was spent before. Nothing for what it gives free. */
export function itemPrice(sheet: PcSheet, source: Pick<Extract<UseSource, { kind: "item" }>, "kind" | "rowId" | "use"> | ItemCast): { text: string; spent: boolean } | undefined {
  const row = sheet.inventory.items.find(entry => entry.rowId === source.rowId);
  if (!row) return undefined;
  const cost = source.kind === "itemSpell" ? source.payment : carriedUses(sheet).find(held => held.row === row && held.use.key === source.use)?.use.cost;
  if (!cost || "kind" in cost && cost.kind === "atWill") return undefined;
  if ("poolId" in cost) {
    const pool = sheet.calculated.pools.find(entry => entry.id === cost.poolId);
    return pool && { text: `${row.name} · ${pool.current} of ${pool.capacity} left`, spent: pool.current < pool.capacity };
  }
  // One that is used up can have been taken off the row before.
  if ("one" in cost && cost.one) return { text: `One ${row.name} · ${row.quantity} left`, spent: true };
  const amount = "amount" in cost ? cost.amount : cost.charges ?? 0, capacity = row.copy?.charges?.max ?? row.chargeCapacity ?? 0, current = row.copy?.charges?.current ?? capacity;
  return { text: `${amount} ${amount === 1 ? "charge" : "charges"} · ${current} of ${capacity} left`, spent: current < capacity || row.quantity > 1 };
}
