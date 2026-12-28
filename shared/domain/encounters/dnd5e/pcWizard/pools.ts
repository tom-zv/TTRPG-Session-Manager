import type { PcBuild, PcClass, PcManualPoolId, PcPlayState, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcSpellKey } from "../pcSpellGrants.js";
import { wizardCounter, wizardFeature, type WizardFeature } from "./features.js";

const counters = {
  ward: "arcane-ward", portent: "portent", thirdEye: "the-third-eye", bladesong: "bladesong", illusorySelf: "illusory-self",
  teleport: "benign-transposition", splinter: "splintered-summons", hypnotic: "hypnotic-presence", split: "split-enchantment",
  charm: "instinctive-charm", deathsMaster: "bolster-undead", empoweredTransmutation: "empowered-transmutation", shapeShifter: "shape-shifter",
  chronalShift: "chronal-shift", stasis: "momentary-stasis", abeyance: "arcane-abeyance", attraction: "violent-attraction",
  horizon: "event-horizon", awakened: "awakened-spellbook", mind: "manifest-mind", word: "one-with-the-word",
} satisfies Partial<Record<WizardFeature, string>>;

export type WizardCounter = keyof typeof counters | "castFromMind";

export function wizardPool(sheet: PcSheet, entry: PcClass, key: WizardCounter): PcPoolView | undefined {
  const definition = key === "castFromMind" ? wizardCounter(sheet.build, entry, "mind", "manifest-mind-spellcasting")
    : wizardCounter(sheet.build, entry, key, counters[key]);
  return definition && sheet.calculated.pools.find(pool => pool.id === definition.id);
}

/** A real slot, not a feat's counter restricted to its own list. */
export function wizardSlots(sheet: PcSheet, minimum = 1) {
  return sheet.calculated.pools.filter(pool => (pool.kind === "pact" || pool.kind === "slot") && !pool.slotFor && (pool.slotLevel ?? 0) >= minimum);
}

export function wizardSpend(play: PcPlayState, pool: PcPoolView, amount = 1): PcPlayState {
  const spent = { ...play.spent };
  const count = pool.spent + amount;
  if (count <= 0) delete spent[pool.id];
  else spent[pool.id] = count;
  return { ...play, spent };
}

export const WARD_PREFIX = "wizard-ward-hp-";
export const wardId = (entry: PcClass) => (WARD_PREFIX + pcSpellKey(entry.id)) as PcManualPoolId;

export function wardMaximum(entry: PcClass, intelligence: number) {
  return Math.max(0, entry.level * 2 + intelligence);
}

/** The ward itself persists at zero. Its HP is distinct from its once-per-rest creation allowance.
 * Both are ordinary pool balances, so a named reaction's recharge participates in the board's Undo. */
export function withWardPools(build: PcBuild, play: PcPlayState, pools: PcPoolView[], intelligence: number) {
  for (const entry of build.classes) {
    const feature = wizardFeature(build, entry, "ward");
    if (!feature) continue;
    const tracker = wizardCounter(build, entry, "ward", counters.ward);
    const id = wardId(entry);
    if (!tracker || !play.spent[tracker.id] || pools.some(pool => pool.id === id)) continue;
    const capacity = wardMaximum(entry, intelligence);
    const spent = Math.min(capacity, play.spent[id] ?? 0);
    pools.push({
      id, capacity, spent, current: capacity - spent, kind: "manual", label: "Arcane Ward HP",
      source: feature.source, classId: entry.id, recovery: [{ kind: "all", on: "long" }],
    });
  }
  return pools;
}

export function wardPool(sheet: PcSheet, entry: PcClass) {
  return sheet.calculated.pools.find(pool => pool.id === wardId(entry) && pool.classId === entry.id && pool.kind === "manual");
}

export function absorbWizardDamage(sheet: PcSheet, amount: number) {
  let play = sheet.play;
  for (const entry of sheet.build.classes) {
    const ward = wardPool(sheet, entry);
    if (ward?.current && amount) {
      const absorbed = Math.min(ward.current, amount);
      play = wizardSpend(play, ward, absorbed);
      amount -= absorbed;
    }
  }
  return { amount, play };
}
