import type { PcItemSpell, PcSheet, PcSheetCommand, PcSpell, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardScroll } from "shared/DTO/pcSheets/wizard.js";
import { pcPlantGrowth } from "./pcPlantGrowth.js";
import type { PcCastingLookup, PcCastingRef } from "./pcPlayEntries.js";
import type { PcCastOutcome } from "./pcResources.js";

export interface PcCastRules {
  catalog?: PcCastingLookup;
  /** The current visible printing, after resolving a linked cast on the locked sheet. */
  printed?: { castingTime?: string; concentration?: boolean };
  /** Only a verified choice of the longer casting time, e.g. Plant Growth. */
  longCast?: boolean;
  /** A verified use of Awakened Spellbook (TCE p79) removes the extra ten minutes only. */
  fastRitual?: boolean;
  /** Only a verified choice of a duration without Concentration, e.g. Fey Reinforcements. */
  brief?: boolean;
}

/** The timing a cast's own options choose, each only on a spell that offers it. */
export function chosenCasting(
  spell: PcSpellView, { plantGrowth, feyMinute }: Pick<Extract<PcSheetCommand, { kind: "cast" }>, "plantGrowth" | "feyMinute">, rules?: PcCastRules,
): PcCastRules | undefined {
  if (plantGrowth === "enrichment" && pcPlantGrowth(spell)) return { ...rules, longCast: true };
  if (feyMinute && spell.rangerGrant === "reinforcements") return { ...rules, brief: true };
  return rules;
}

/** Use the exact paid row when one item offers two printings or prices for the same spell. */
export function itemCastSpell(sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "castItem" }>) {
  const { rowId, name, level, payment } = command;
  const source = sheet.calculated.itemSpells.find(entry => entry.rowId === rowId);
  return source?.spells.find(spell => spell.name === name && spell.level === level && spell.cost.kind === payment.kind
    && (payment.kind !== "charges" || (spell.cost.kind === "charges" && payment.amount === spell.cost.amount))
    && (payment.kind !== "perRest" || payment.poolId === spell.poolId));
}

/** Item level is an override. Its absence does not mean the spell is a cantrip. */
export const itemSpellLevel = (spell: PcItemSpell, catalog?: PcCastingLookup) => spell.level ?? catalog?.(spell)?.level;

export type PcCastTiming = { longCast: boolean; sustained: boolean };
export const replacesConcentration = ({ longCast, sustained }: PcCastTiming) => longCast || sustained;
type Payment = Pick<PcCastOutcome, "payment" | "castLevel"> | { payment: { kind: "item" }; castLevel: number };
type Spell = PcCastingRef & Partial<Pick<PcSpell, "level" | "details" | "magic" | "binding">>;

/** XPHB pp236, 246, 295, 363. Separate concentrating during a long casting from
 * maintaining the finished spell. An action from Pact of the Chain replaces the hour. */
export function pcCastTiming(
  spell: Spell, { payment, castLevel }: Payment, { catalog, longCast, fastRitual, brief, printed }: PcCastRules = {},
): PcCastTiming {
  const details = printed ?? spell.details ?? catalog?.(spell);
  const first = details?.castingTime?.split(/\s+or\s+/i, 1)[0];
  const chain = payment.kind === "atWill" && spell.binding?.kind === "chain";
  const printedLong = first ? /^\s*(?:[1-9]\d*\s+)?(?:minutes?|hours?)\b/i.test(first)
    : spell.magic?.castingUnit === "minute" || spell.magic?.castingUnit === "hour";
  let sustained = !brief && !!details?.concentration;
  if (payment.kind === "slot" && spell.spellId && spell.level === 3 && (spell.source === "XPHB" || spell.source === "PHB")) {
    if (spell.name === "Bestow Curse" && castLevel >= 5) sustained = false;
    if (spell.name === "Major Image" && castLevel >= (spell.source === "XPHB" ? 4 : 6)) sustained = false;
  }
  return { longCast: !!longCast || (payment.kind === "ritual" && !fastRitual) || (!chain && printedLong), sustained };
}

/** Walker in Dreams can be paid on a Short Rest earned by an interrupted Long Rest. */
export function walkerSpell(command: PcSheetCommand) {
  if (command.kind !== "rest") return;
  const { rest } = command;
  if (rest.completed) return rest.kind === "short" ? rest.walkerInDreams?.spellId : undefined;
  return rest.kind === "long" ? rest.completedShortRest?.walkerInDreams?.spellId : undefined;
}

/** XDMG p317. A spell from the Tome takes a Bonus Action even when it usually takes an hour. */
export function tomeCastingTime(spell: PcSpell, rules?: PcCastRules): PcCastTiming {
  return { longCast: false, sustained: !!(spell.details ?? rules?.catalog?.(spell))?.concentration };
}

export function scrollCastingTime(sheet: PcSheet, scroll: WizardScroll, rules?: PcCastRules) {
  if (scroll.timing) return scroll.timing;
  const { name, level, source } = scroll;
  const linked = sheet.calculated.spells.find(row => row.name === name && row.level === level && (!source || row.source === source));
  return pcCastTiming(linked ?? { name, level, source }, { payment: { kind: "item" }, castLevel: level }, rules);
}

export const castNeedsConcentration = (spell: Spell, payment: Payment, rules?: PcCastRules) =>
  replacesConcentration(pcCastTiming(spell, payment, rules));
