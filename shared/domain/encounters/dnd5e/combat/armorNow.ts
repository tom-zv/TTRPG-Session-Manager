import { armorClass, type StatCard } from "shared/domain/dnd5e/armorClass.js";
import { isArmorChange, type ArmorChange } from "shared/domain/dnd5e/statChange.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { recipientEffect } from "./applications.js";
import type { EffectApplication, EffectsState } from "./effectsState.js";

/** What an effect on the board changes about a creature's Armor Class. `id`: the same effect twice counts once. */
export interface BoardArmorChange {
  source: string;
  id: string;
  rows: ArmorChange[];
}

const shown = (row: ArmorChange, text: (stored: string) => string): ArmorChange => row.kind !== "add" ? row : {
  ...row, ...(row.when && { when: text(row.when) }), ...(typeof row.amount === "object" && "ask" in row.amount && { amount: { ask: text(row.amount.ask) } }),
};

/** `readerOf`: the effect as its reader may know it (`reasonReader`). Which rows count is settled on the stored ones, and only then are they put in words. */
export function armorChangesNow(
  effects: Pick<EffectsState, "applications"> | undefined, instanceId: number,
  readerOf: (app: EffectApplication) => { name: string; text: (stored: string) => string } = app => ({ name: app.snapshot.name, text: stored => stored }),
): BoardArmorChange[] {
  return (effects?.applications ?? []).flatMap(app => app.recipients.flatMap(recipient => {
    if (recipient.instanceId !== instanceId || recipient.dormant) return [];
    const rows = recipientEffect(app, recipient).changes?.filter(isArmorChange) ?? [];
    // Two creatures can give the same thing. Its name follows theirs.
    if (!rows.length) return [];
    const { name, text } = readerOf(app);
    return [{ source: name, id: `effect:${app.snapshot.name.split(" — ").at(-1)!.trim().toLowerCase()}`, rows: rows.map(row => shown(row, text)) }];
  }));
}

const PRINTED_ARMOR = /\b(?:leather|hide|mail|plate|splint|breastplate|padded|chain shirt|scale)\b/i;

/** A creature's Armor Class: the printed total and what the board has added since. `fight`: typed for this fight. What it wears is known from the printed line alone. */
export function creatureArmor({ ac, abilityScores, printedDetails }: Pick<DnD5eEntityDetails, "ac" | "abilityScores" | "printedDetails">,
  changes: readonly BoardArmorChange[], fight?: number): StatCard {
  const line = printedDetails?.ac ?? "";
  return armorClass({
    typed: { fight },
    own: { source: line ? `Printed: ${line}` : "Printed", total: ac },
    reasons: changes.map(change => ({ ...change, running: true })),
    worn: { armor: new Set(PRINTED_ARMOR.test(line) ? ["other"] : []), shield: /\bshield\b/i.test(line) },
    // An effect holds settled numbers. Only a base still reads its bearer.
    number: of => of === "proficiency" ? 0 : Math.floor((abilityScores[of] - 10) / 2),
  }).card;
}
