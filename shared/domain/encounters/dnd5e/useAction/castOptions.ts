import type { PcCastOption, PcClassId, Transmutable, PcPoolView, PcSheet, PcSpellView } from "../../../../DTO/pcSheets/types.js";
import type { CastOption } from "../../../dnd5e/featureUse.js";
import { linkedPayer } from "../pcSpellGrants.js";
import { activeFeatures, heldUses, type HeldUse } from "./heldUses.js";
import { priceOf } from "./price.js";

export interface CastChoice {
  pick: PcCastOption;
  types?: Transmutable[];
  name: string;
  note?: string;
  rule: CastOption;
  amount: number;
  payers: PcPoolView[];
  limit?: string;
  classId?: PcClassId;
}

/** Class points can pay for a feat's option and vice versa. Adept's own points never qualify for an ordinary use. */
function payersOf(sheet: PcSheet, { feature, use }: HeldUse, rule: CastOption) {
  if (!use.cost) return [];
  const own = linkedPayer(sheet, feature, use.cost.pool);
  const payers = own ? [own] : [];
  if (rule.group === "metamagic" && use.cost.pool === "sorcery-points") {
    for (const { id, resourceKey } of sheet.build.pools) {
      if (id === own?.id || resourceKey !== "sorcery-points" && resourceKey !== "metamagic-adept-points") continue;
      const pool = sheet.calculated.pools.find(row => row.id === id);
      if (pool) payers.push(pool);
    }
  }
  return payers;
}

export const sameChoice = (a: PcCastOption, b: PcCastOption) => a.featureId === b.featureId && a.use === b.use;

/** Both the form and the sheet pay the price of the actual cast, before any increase in its effective level. */
export function castOptionsOf(sheet: PcSheet, spell: Pick<PcSpellView, "name">, level: number): CastChoice[] {
  return heldUses(sheet).flatMap((held): CastChoice[] => {
    const { feature, use, option } = held, rule = use.onCast;
    if (typeof rule !== "object" || rule.spells && !rule.spells.some(name => name.toLowerCase() === spell.name.toLowerCase())) return [];
    const payers = payersOf(sheet, held, rule);
    return [{ pick: { featureId: feature.id, use: use.key, option }, name: use.name, note: use.note, rule, payers,
      amount: use.cost ? priceOf(use.cost, [], level).amount : 0, ...(use.limit && { limit: use.limitName ?? use.name }),
      ...(feature.classId && { classId: feature.classId }) }];
  });
}

export interface SelectedOption extends CastChoice {
  payer?: PcPoolView;
}

export function selectedOptions(choices: CastChoice[], picks: PcCastOption[]) {
  const selected: SelectedOption[] = [];
  for (const pick of picks) {
    const choice = choices.find(row => sameChoice(row.pick, pick));
    if (!choice || choice.pick.option.id !== pick.option.id || choice.pick.option.revision !== pick.option.revision) {
      return { message: "A cast option changed in the Compendium or on the sheet. Open it again." };
    }
    if (selected.some(row => row.pick.option.id === pick.option.id && row.pick.use === pick.use)) return { message: `Choose ${choice.name} once.` };
    if (choice.rule.change === "transmute" ? !pick.swap || pick.swap.from === pick.swap.to : !!pick.swap) {
      return { message: "Choose the damage type to replace and a different type to use." };
    }
    const payer = pick.poolId === undefined ? choice.payers[0] : choice.payers.find(row => row.id === pick.poolId);
    if ((choice.amount || pick.poolId !== undefined) && !payer) return { message: `Choose a counter that pays for ${choice.name}.` };
    const name = pick.swap ? `${choice.name} (${pick.swap.from} → ${pick.swap.to})` : choice.name;
    selected.push({ ...choice, pick, name, payer });
  }
  return { selected };
}

/** Whether Sorcery Incarnate allows two Metamagic options on this cast: both the feature and a running Innate Sorcery effect are required. */
export function twoMetamagicAllowed(sheet: PcSheet, runningInnate = false) {
  const hasIncarnate = heldUses(sheet).some(({ use }) => use.key === "innate-points")
    || activeFeatures(sheet.build).some(feature => /^sorcery incarnate$/i.test(feature.source.name) || /^sorcery incarnate$/i.test(feature.name));
  if (!hasIncarnate) return false;
  return runningInnate || sheet.calculated.rolls.some(reason =>
    reason.running && (reason.id === "effect:innate sorcery" || /^innate sorcery$/i.test(reason.source)));
}

export function combinationNote(choices: CastChoice[], twoAllowed = false) {
  const count = choices.filter(({ rule }) => rule.group === "metamagic" && !rule.beside).length;
  if (twoAllowed) return count > 2 ? "Sorcery Incarnate allows up to two Metamagic options while Innate Sorcery is active." : undefined;
  if (count > 1) return "Normally one Metamagic option. Sorcery Incarnate allows two while Innate Sorcery is active.";
}
