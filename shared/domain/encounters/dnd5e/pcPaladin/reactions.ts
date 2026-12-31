import type { PcFeature, PcSheet } from "shared/DTO/pcSheets/types.js";
import { devoutOptions } from "./devout.js";
import { currentPaladinState, paladinPool } from "./state.js";
import { PALADIN_TRAITS, paladinOf, paladinTrait, type PaladinTrait } from "./traits.js";

const REACTIONS: Partial<Record<PaladinTrait, { title?: string; costs?: true }>> = {
  runicMastery: { title: "Runic Mastery · Blood", costs: true },
  gloriousDefense: { costs: true },
  relentless: {},
  soul: {},
  rebuke: { costs: true },
  allegiance: {},
  guardian: {},
  violent: { costs: true },
  vigilant: {},
  intercept: {},
  protect: {},
};
/** The reaction of a capstone, beside the bonus action that starts it. */
const REROLLS: Partial<Record<PaladinTrait, string>> = { legend: "Saving Throw Reroll", scion: "Minor Wish" };

/**
 * The encounter and both Play hosts use this same list: a reaction is there while its feature and counter are. Whether
 * its moment has come is for the table. A removed counter never turns into a free board reaction.
 */
export function paladinActions(sheet: PcSheet, features: PcFeature[]): PcFeature[] {
  const paladin = paladinOf(sheet.build);
  if (!paladin) return features;
  return features.flatMap(feature => {
    const key = paladinTrait(feature);
    if (!key || paladin.traits[key]?.id !== feature.id) return [feature];
    const base = { ...feature, timing: key === "runicMastery" ? "reaction" as const : feature.timing ?? PALADIN_TRAITS[key].timing };
    const reroll = REROLLS[key];
    if (reroll) return [base, { ...feature, timing: "reaction" as const, name: reroll, id: `paladin:${key}:reaction` as PcFeature["id"], poolIds: [] }];
    const rule = REACTIONS[key];
    if (!rule) return [base];
    if (!rule.costs) return [{ ...base, poolIds: [] }];
    const pool = paladinPool(sheet, paladin, key);
    if (!pool) return [];
    if (key === "runicMastery") {
      return currentPaladinState(sheet.play, paladin).forging?.inscribed?.rune === "Blood"
        ? [{ ...base, name: `${rule.title} · Lose ${paladin.entry.level} HP`, poolIds: [pool.id] }] : [];
    }
    return [{ ...base, poolIds: [pool.id, ...key === "violent" ? devoutOptions(sheet).map(item => item.id) : []] }];
  });
}
