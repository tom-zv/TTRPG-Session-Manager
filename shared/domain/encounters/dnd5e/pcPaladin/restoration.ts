import {
  GREATER_RESTORATION, LESSER_RESTORATION, type HealingTarget, type PaladinRestoration, type RestorationEffect,
} from "shared/DTO/pcSheets/paladin.js";
import type { PcConditionId, PcInventoryRow, PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { castPaladinSpell, paladinSpells, revisedSpell } from "./casting.js";
import { validHealingTarget } from "./healing.js";
import { paladinConditions } from "./state.js";
import type { Paladin } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

export const restorationSpell = (spell: PcSpellView) =>
  revisedSpell(spell, "Greater Restoration", 5) ? "Greater Restoration"
    : revisedSpell(spell, "Lesser Restoration", 2) ? "Lesser Restoration" : undefined;
export const restorationSpells = (sheet: PcSheet, paladin: Paladin) => paladinSpells(sheet, paladin).filter(restorationSpell);

/** Loose spell components are custom gear. Read only an explicit per-unit price. Never use a
 * linked item's editable nickname, a bare number in prose or a purse balance as its value. */
export function diamondDust(row: PcInventoryRow) {
  if (row.copy || row.itemId !== undefined || row.equipped || row.requiresAttunement || row.chargeCapacity !== undefined) return;
  const match = /^diamond dust(?:\s*(?:[·,:]\s*)?(.+))?$/i.exec(row.name.trim());
  if (!match) return;
  const label = (match[1] || row.notes || "").trim();
  const price = /^(?:\(([1-9]\d{0,6})\s*gp(?: each)?\)|([1-9]\d{0,6})\s*gp(?: each)?)$/i.exec(label);
  if (!price) return;
  const unit = Number(price[1] ?? price[2]);
  const amount = Math.ceil(100 / unit);
  return { unit, amount, value: unit * amount, enough: row.quantity >= amount };
}

interface RestorationChoice {
  effect: RestorationEffect;
  title: string;
  conditionId?: PcConditionId;
  item?: PcInventoryRow;
  needsSource?: boolean;
}

const condition = (effect: RestorationEffect) =>
  effect === "Charmed" || effect === "Petrified" || LESSER_RESTORATION.some(name => name === effect);

/** Offer only current conditions for self. Multiple causes have separate lifetimes. On another
 * sheet or the board, the table applies the result; no granted right to write that character. */
export function restorationChoices(sheet: PcSheet, target: HealingTarget, greater: boolean) {
  const choices: RestorationChoice[] = [];
  const own = target.kind !== "other";
  for (const effect of greater ? GREATER_RESTORATION : LESSER_RESTORATION) {
    if (effect === "Exhaustion") {
      if (!own || sheet.vitals.exhaustion > 0) choices.push({ effect, title: own
        ? `Exhaustion · ${sheet.vitals.exhaustion} → ${sheet.vitals.exhaustion - 1}` : "One level of Exhaustion" });
      continue;
    }
    const ailment = condition(effect);
    const curse = effect === "Curse";
    const label = ailment || curse ? effect : `${effect} reduction`;
    const matches = (row: { name: string }) => row.name.trim().toLowerCase() === label.toLowerCase();
    // A saved "Strength reduction" can be ended directly. Untracked table effects never
    // change the permanent ability score or write to the character's base maximum HP.
    if (target.kind === "self") {
      const rows = sheet.vitals.conditions.filter(matches);
      rows.forEach((row, index) => choices.push({
        effect, conditionId: row.id,
        title: [label, row.source, rows.length > 1 ? `#${index + 1}` : undefined].filter(Boolean).join(" · "),
      }));
    }
    if (ailment) {
      if (!own || target.kind === "board" && paladinConditions(sheet).some(matches)) choices.push({ effect, title: label });
      continue;
    }
    if (curse && target.kind === "self" && sheet.context.capabilities.commands.includes("endAttunement")) {
      for (const item of sheet.inventory.items) {
        if (item.copy?.attuned) choices.push({ effect, title: `Break cursed attunement · ${item.name}`, item });
      }
    }
    choices.push({ effect, title: curse ? "One curse at the table" : `${label} at the table`, needsSource: true });
  }
  return choices;
}

function payDust(context: PaladinUse, dust: PaladinRestoration["dust"], lines: string[]): PaladinPlan {
  if (!dust) return refuse("Greater Restoration consumes diamond dust worth at least 100 GP.");
  if (dust.kind === "table") {
    if (!dust.consumed || !Number.isInteger(dust.valueGp) || dust.valueGp < 100) return refuse("Confirm at least 100 GP of diamond dust.");
    lines.push(`Consumed ${dust.valueGp} GP of diamond dust at the table`);
    return { change: {} };
  }
  const { sheet } = context;
  if (dust.revision !== sheet.inventory.revision) return refuse("Gear changed. Check the selected diamond dust again.", "stale");
  const row = sheet.inventory.items.find(entry => entry.rowId === dust.rowId);
  const dose = row && diamondDust(row);
  if (!dose?.enough || !sheet.context.capabilities.commands.includes("consumeItem")) {
    return refuse("Choose a carried stack worth at least 100 GP of diamond dust.", "stock");
  }
  lines.push(`Consumed ${dose.amount} × diamond dust · ${dose.value} GP`);
  return context.consumeDust(dust.rowId, dose.amount);
}

export function restoreBySpell(context: PaladinUse, action: PaladinRestoration): PaladinPlan {
  const { sheet, state, paladin } = context;
  const { target, effect, attunement, dust, swift, source, conditionId } = action;
  const issue = validHealingTarget(sheet, target);
  if (issue) return issue;
  if (target.kind === "other" && (!target.name.trim() || target.feet > 5)) return refuse("Choose a creature you can touch.");
  const paid = castPaladinSpell(context, action.cast, spell => !!restorationSpell(spell));
  if ("ok" in paid) return paid;
  const title = restorationSpell(paid.spell)!;
  const greater = title === "Greater Restoration";
  if (swift && !(greater && paladin.traits.elder && state.effects?.elder)) return refuse("Only Greater Restoration can use Swift Spells during Elder Champion.");
  if (!greater && dust) return refuse("Lesser Restoration uses no diamond dust.");
  const choice = restorationChoices(sheet, target, greater).find(option => option.effect === effect
    && option.item?.rowId === attunement?.rowId && option.conditionId === conditionId);
  if (!choice) return refuse("Choose one current effect that this spell can end.");
  if (!!choice.needsSource !== !!source?.trim()) return refuse("Identify the curse or reduction to end.");
  const name = target.kind === "other" ? target.name.trim() : "You";
  const lines = [`${name} · ${choice.title}${source ? ` · ${source.trim()}` : ""}`];
  const cost = greater ? payDust(context, dust, lines) : undefined;
  if (cost && "ok" in cost) return cost;
  let items = cost?.change.items;
  if (attunement) {
    if (!attunement.cursed || attunement.revision !== sheet.inventory.revision) return refuse("Check this cursed bond against your current gear.", "stale");
    const after = items ? { ...sheet, inventory: { ...sheet.inventory, items } } : sheet;
    const ended = context.breakAttunement(after, attunement.rowId);
    if ("ok" in ended) return ended;
    if (!ended.change.items) return refuse("The selected item is no longer attuned.");
    items = ended.change.items;
  }
  let play = paid.play;
  if (target.kind === "self" && effect === "Exhaustion") play = { ...play, exhaustion: play.exhaustion - 1 };
  if (conditionId) play = { ...play, conditions: play.conditions.filter(row => row.id !== conditionId) };
  if (target.kind !== "self" || source) {
    lines.push(target.kind === "board" ? "Apply this on the encounter board." : "Apply this to the named effect at the table.");
  }
  const result = use(context, { rule: "casting", title, timing: greater && !swift ? "action" : "bonus action", lines, play, cast: paid.cast });
  if (!("ok" in result) && items) result.change.items = items;
  return result;
}
