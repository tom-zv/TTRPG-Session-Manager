import { once, settledAmount } from "./reasons.js";
import { amountText, armorChangeText, askedText, isArmorChange, WORN_TEXT, type ArmorAdd, type ArmorBase, type HolderAmount, type StatChange, type WornNeed } from "./statChange.js";

// The one place that adds up Armor Class. Each thing that changes it is a reason with rows. The sheet, the board and the
// stat block say what their reasons are and never add anything themselves.

/** Something that changes Armor Class now. An item that is not worn or an effect that has ended is not one. */
export interface ArmorReason {
  /** As the reader may see it. */
  source: string;
  /** What counts once: the spell, the feature, the item. Absent: every reason counts beside the others. */
  id?: string;
  rows: readonly StatChange[];
  /** Worn armor: its base and what it adds are one offer. A shield: one counts. */
  worn?: "armor" | "shield";
  /** The board adds it to whatever the character has. A total typed on the sheet does not stand for it. */
  running?: true;
  /** It gives nothing, whatever its rows say. */
  barred?: string;
}

export interface ArmorWorn {
  armor: ReadonlySet<string>;
  shield: boolean;
}

/** A way to work out Armor Class that the character has beside its rows, ready made. */
export interface ArmorOffer {
  source: string;
  total: number;
}

export interface ArmorQuestion {
  /** The base that is already chosen. A reason's base takes its place where it is higher. */
  own: ArmorOffer;
  reasons: readonly ArmorReason[];
  worn: ArmorWorn;
  number: (of: HolderAmount["of"]) => number | undefined;
  /** `lasting`: typed on the sheet, stands for all that the sheet knows. `fight`: typed on the board, wins. */
  typed?: { lasting?: number; fight?: number };
}

export interface StatCard {
  total: number;
  base: ArmorOffer;
  counts: { source: string; amount: number }[];
  /** Only the table can say whether it counts. Without an amount somebody still has to name it. */
  calls: { source: string; amount?: number; when: string }[];
  lost: { source: string; why: string }[];
  /** Typed for this fight. `total` is this number, and `calculated` what it would be. */
  typed?: number;
  calculated?: number;
  /** A shield in Gear, and the total with it and without it. `turnsOff`: the base that it ends. */
  shield?: { rowId: string; with: number; without: number; turnsOff?: string };
}

/** What each row did, for a reader that marks the things on a list. */
export interface ArmorAnswer {
  card: StatCard;
  /** The rows that are part of the total or wait for the table, by reason. */
  used: ReadonlyMap<ArmorReason, ReadonlySet<StatChange>>;
}

export const TYPED_ON_SHEET = "Typed on the sheet";
/** Everybody has 10 + Dexterity, so it is never listed as something that lost. */
export const UNARMORED = "No armor";

export function wornMeets(need: WornNeed | undefined, { armor, shield }: ArmorWorn): boolean {
  switch (need) {
    case undefined: return true;
    case "noArmor": return armor.size === 0;
    case "noArmorOrShield": return armor.size === 0 && !shield;
    case "noShield": return !shield;
    case "armor": return armor.size > 0;
    case "heavyArmor": return armor.has("heavy");
    case "notHeavyArmor": return !armor.has("heavy");
  }
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** The row with the number of whoever has it. What nobody knows stays a question. */
export function heldArmor<Row extends StatChange>(row: Row, number: ArmorQuestion["number"]): Row {
  const amount = isArmorChange(row) && row.kind === "add" ? settledAmount(row.amount, number) : undefined;
  return amount === undefined ? row : { ...row, amount };
}

interface Part { reason: ArmorReason; rows: ArmorAdd[]; amount: number }

export function armorClass({ own, reasons, worn, number, typed = {} }: ArmorQuestion): ArmorAnswer {
  const open: { reason: ArmorReason; amount?: number; when: string }[] = [], lost: StatCard["lost"] = [];
  const used = new Map<ArmorReason, Set<StatChange>>();
  const use = (reason: ArmorReason, ...rows: StatChange[]) => used.set(reason, new Set([...used.get(reason) ?? [], ...rows]));
  const lose = ({ source }: { source: string }, why: string) => {
    if (!lost.some(entry => entry.source === source && entry.why === why)) lost.push({ source, why });
  };

  const bases: { reason: ArmorReason; row: ArmorBase; total: number }[] = [], parts: Part[] = [], floors: { reason: ArmorReason; row: StatChange; amount: number }[] = [];
  for (const reason of reasons) {
    const rows = reason.rows.filter(isArmorChange);
    if (rows.length && reason.barred) {
      lose(reason, reason.barred);
      continue;
    }
    const groups = new Map<string | undefined, ArmorAdd[]>();
    const amountOf = (row: ArmorAdd) => settledAmount(row.amount, number) ?? 0;
    for (const row of rows) {
      if (row.kind === "atLeast") {
        floors.push({ reason, row, amount: row.amount });
      } else if (!wornMeets(row.needs, worn)) {
        lose(reason, `counts ${WORN_TEXT[row.needs!]}`);
      } else if (row.kind === "base") {
        const abilities = row.abilities.map(number);
        if (abilities.every(ability => ability !== undefined)) bases.push({ reason, row, total: row.base + Math.min(sum(abilities), row.dexCap ?? Infinity) });
        else {
          open.push({ reason, when: armorChangeText(row) });
          use(reason, row);
        }
      } else if (row.when !== undefined || settledAmount(row.amount, number) === undefined) {
        const amount = settledAmount(row.amount, number);
        const asked = typeof row.amount === "object" && "ask" in row.amount ? askedText(row.amount) : amount === undefined && amountText(row.amount);
        open.push({ reason, amount, when: [asked, row.when].filter(Boolean).join(", ") });
        use(reason, row);
      } else {
        groups.set(row.group, [...groups.get(row.group) ?? [], row]);
      }
    }
    for (const [, added] of groups) parts.push({ reason, rows: added, amount: sum(added.map(amountOf)) });
  }

  // The same thing under the same condition is one line for the table too, the stronger.
  const asks = new Map<string | object, typeof open>();
  for (const line of open) {
    const key = line.amount === undefined ? line : `${reasons.indexOf(line.reason)}|${line.when}`;
    asks.set(key, [...asks.get(key) ?? [], line]);
  }
  const calls = once([...asks.values()], ([{ reason: { id }, amount, when }, ...more]) => id === undefined || amount === undefined ? [more] : `${id}|${when}`,
    lines => sum(lines.map(({ amount = 0 }) => amount)), ([{ reason }], why) => lose(reason, why), ([{ reason }]) => !!reason.running)
    .flat().map(({ reason: { source }, amount, when }) => ({ source, ...(amount !== undefined && { amount }), when }));

  // What worn armor adds belongs to its own offer. Everything else is added to whichever base is used.
  const ofArmor = parts.filter(({ reason }) => reason.worn === "armor");
  const magic = (reason: ArmorReason) => sum(ofArmor.filter(part => part.reason === reason).map(part => part.amount));
  const gives = ({ reason, amount }: Part) => reason.worn !== "shield" || amount > 0;
  for (const part of parts) if (!gives(part)) lose(part.reason, "gives nothing");
  // One of a group, one shield, and each thing once.
  const added = once(parts.filter(part => part.reason.worn !== "armor" && gives(part)),
    ({ reason, rows }) => rows[0].group ?? reason.worn ?? (reason.id === undefined ? rows : `id:${reason.id}`), ({ amount }) => amount, ({ reason }, why) => lose(reason, why), ({ reason }) => !!reason.running);

  // A typed total holds what the sheet adds already, so only whole totals can be compared.
  const onSheet = sum(added.filter(({ reason }) => !reason.running).map(({ amount }) => amount));
  const { lasting } = typed;
  const held = lasting === undefined ? { ...own, whole: own.total + onSheet } : { source: TYPED_ON_SHEET, total: lasting, whole: lasting };
  type Offer = ArmorOffer & { whole: number; reason?: ArmorReason; row?: ArmorBase };
  const offers = bases.map(({ reason, row, total }): Offer => {
    const own = total + (reason.worn === "armor" ? magic(reason) : 0);
    return { source: reason.source, total: own, whole: own + onSheet, reason, row };
  });
  let base: Offer = held;
  for (const offer of offers) if ((lasting === undefined || offer.reason?.running) && offer.whole > base.whole) base = offer;
  for (const offer of offers) {
    if (offer !== base) lose(offer, lasting !== undefined && base === held ? "the typed total stands for it" : `${offer.total}, and ${base.source} gives ${base.total}`);
  }
  if (base !== held && held.source !== UNARMORED && Number.isFinite(held.total)) lose(held, `${held.total}, and ${base.source} gives ${base.total}`);
  if (base.reason) {
    use(base.reason, base.row!);
    if (base.reason.worn === "armor") for (const part of ofArmor) if (part.reason === base.reason) use(part.reason, ...part.rows);
  }

  const stands = lasting !== undefined && base === held;
  const counted = added.filter(({ reason }) => !stands || reason.running);
  for (const { reason } of added) if (stands && !reason.running) lose(reason, "the typed total stands for it");
  for (const { reason, rows } of counted) use(reason, ...rows);
  const counts = counted.map(({ reason, amount }) => ({ source: reason.source, amount }));
  let total = base.total + sum(counts.map(({ amount }) => amount));
  for (const { reason, row, amount } of floors) {
    if (stands && !reason.running) {
      lose(reason, "the typed total stands for it");
    } else if (total < amount) {
      counts.push({ source: reason.source, amount: amount - total });
      total = amount;
      use(reason, row);
    } else lose(reason, `at least ${amount}, and it is ${total}`);
  }

  const { fight } = typed;
  const card: StatCard = { total: fight ?? total, base: { source: base.source, total: base.total }, counts, calls, lost, ...(fight !== undefined && { typed: fight, calculated: total }) };
  return { card, used };
}
