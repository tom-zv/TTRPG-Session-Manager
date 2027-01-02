import type { CastChoice } from "./useAction/castOptions.js";
import type { Spell as CompendiumSpell } from "../../dnd5e/spell.js";
import type { PcItemSpell, PcSheet, PcSheetCommand, PcSpell, PcSpellView, PcTiming } from "shared/DTO/pcSheets/types.js";
import type { PcCastTerms } from "shared/DTO/pcCatalog/types.js";
import type { WizardScroll } from "shared/DTO/pcSheets/wizard.js";
import { timingSpends, type TurnKind } from "./combat/turnSpends.js";
import { pcPlantGrowth } from "./pcPlantGrowth.js";
import type { PcCastingLookup, PcCastingRef } from "./pcPlayEntries.js";
import type { PcCastOutcome } from "./pcResources.js";

/** With the terms that a choice made for this cast gives it. They join those of its grant. */
export interface PcCastRules extends Pick<PcCastTerms, "takes" | "brief"> {
  catalog?: PcCastingLookup;
  /** The current visible printing, after resolving a linked cast on the locked sheet. */
  printed?: { castingTime?: string; concentration?: boolean };
  /** The full Compendium spell when loaded, for checking cast option rules. */
  spell?: CompendiumSpell | null;
  /** Only a verified choice of the longer casting time, e.g. Plant Growth. */
  longCast?: boolean;
  /** A verified use of Awakened Spellbook (TCE p79) removes the extra ten minutes only. */
  fastRitual?: boolean;
}

/** What the options of a cast make of its terms. An action can be shortened even when the action came from a grant. */
export function optionTerms(spell: Spell, payment: Payment, choices: CastChoice[] = [], rules?: PcCastRules) {
  const takes = choices.find(row => row.rule.takes)?.rule.takes;
  const brief = choices.find(row => row.rule.brief)?.rule.brief, quick = takes && pcCastTiming(spell, payment, rules).spends === "action";
  return quick || brief ? { ...rules, ...(quick && { takes }), ...(brief && { brief }) } : rules;
}

/** Whether a shorter casting time has an action to replace. One whose time is unknown stays with the player. */
export function canQuicken(spell: Spell, payment: Payment, rules?: PcCastRules) {
  const { longCast, spends } = pcCastTiming(spell, payment, rules);
  return !longCast && (spends ? spends === "action" : castTermsOf(spell, payment.payment, rules)?.takes !== "nothing");
}

/** The timing a cast's own options choose, each only on a spell that offers it. */
export function chosenCasting(
  spell: PcSpellView, { plantGrowth, feyMinute }: Pick<Extract<PcSheetCommand, { kind: "cast" }>, "plantGrowth" | "feyMinute">, rules?: PcCastRules,
): PcCastRules | undefined {
  if (plantGrowth === "enrichment" && pcPlantGrowth(spell)) return { ...rules, longCast: true };
  if (feyMinute && spell.rangerGrant === "reinforcements") return { ...rules, brief: "minute" };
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

/** `spends`: what the cast takes of a turn. Nothing for a longer casting or one whose time is unknown. */
export type PcCastTiming = { longCast: boolean; sustained: boolean; spends: TurnKind | null };
export const replacesConcentration = ({ longCast, sustained }: Pick<PcCastTiming, "longCast" | "sustained">) => longCast || sustained;
type Payment = Pick<PcCastOutcome, "payment" | "castLevel"> | { payment: { kind: "item" }; castLevel: number };
type Spell = PcCastingRef & Partial<Pick<PcSpell, "level" | "details" | "magic" | "binding" | "castTerms">>;

/** The terms of one cast: those of its grant, where the grant itself pays, with what was chosen for this cast over them. */
export function castTermsOf({ castTerms }: Pick<PcSpell, "castTerms">, payment?: { kind: Payment["payment"]["kind"] }, { takes, brief }: Pick<PcCastTerms, "takes" | "brief"> = {}): PcCastTerms | undefined {
  const kind = payment?.kind;
  const own = !kind || kind === "atWill" || kind === "freeUse" || kind === "resource" ? castTerms : undefined;
  return takes || brief ? { ...own, ...(takes && { takes }), ...(brief && { brief }) } : own;
}

/** In words, for the cast dialog and the fight's form. */
export const castTermsText = ({ takes, brief, highest, noMaterials, note }: PcCastTerms = {}) => [
  takes && `Takes ${{ action: "an action", "bonus action": "a Bonus Action", nothing: "nothing of your turn" }[takes]}.`,
  brief && "Lasts 1 minute without Concentration.",
  brief === true && "Ends if you are Incapacitated, die or cast it this way again.",
  highest && "Its dice give their highest number.",
  noMaterials && "Needs no Material components.", note,
].filter(Boolean).join(" ");

/** The casting time a spell is listed under. One whose grant says its own is cast by that grant alone. */
export function listedCastingTime(spell: Pick<PcSpell, "castTerms" | "details">, catalog?: string) {
  const takes = castTermsOf(spell)?.takes;
  return takes === "nothing" ? "No action" : takes ? `1 ${takes}` : spell.details?.castingTime || catalog;
}

/** "1 bonus action" → bonus action. Anything slower than an action ("10 minutes") is `other`. */
export function spellTiming(castingTime: string | undefined): PcTiming {
  const unit = /^\s*(?:\d+\s+)?(bonus action|reaction|action)\b/i.exec(castingTime ?? "")?.[1].toLowerCase();
  return unit === "bonus action" || unit === "reaction" || unit === "action" ? unit : "other";
}

/** XPHB pp236, 246, 295, 363. Separate concentrating during a long casting from
 * maintaining the finished spell. An action from Pact of the Chain replaces the hour. */
export function pcCastTiming(
  spell: Spell, { payment, castLevel }: Payment, { catalog, longCast, fastRitual, printed, ...chosen }: PcCastRules = {},
): PcCastTiming {
  const { takes, brief } = castTermsOf(spell, payment, chosen) ?? {};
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
  const long = !!longCast || (payment.kind === "ritual" && !fastRitual) || (!chain && !takes && printedLong);
  // A build's own copy can name the unit alone.
  const spends = long ? null : takes ? timingSpends(takes) : chain ? "action" : timingSpends(spellTiming(details?.castingTime || catalog?.(spell)?.castingTime));
  return { longCast: long, sustained, spends };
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
  return { longCast: false, spends: "bonus", sustained: !!(spell.details ?? rules?.catalog?.(spell))?.concentration };
}

export function scrollCastingTime(sheet: PcSheet, scroll: WizardScroll, rules?: PcCastRules): Pick<PcCastTiming, "longCast" | "sustained"> {
  if (scroll.timing) return scroll.timing;
  const { name, level, source } = scroll;
  const linked = sheet.calculated.spells.find(row => row.name === name && row.level === level && (!source || row.source === source));
  return pcCastTiming(linked ?? { name, level, source }, { payment: { kind: "item" }, castLevel: level }, rules);
}

export const castNeedsConcentration = (spell: Spell, payment: Payment, rules?: PcCastRules) =>
  replacesConcentration(pcCastTiming(spell, payment, rules));
