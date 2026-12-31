import type { PcBuild, PcClass, PcManualPoolId, PcPlayState, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { linkedPayer, pcSpellKey } from "../pcSpellGrants.js";
import { wizardFeature, type WizardFeature } from "./features.js";
import { setSpentCount } from "../pcPoolCounts.js";

const counters = {
  ward: "arcane-ward", portent: "portent", thirdEye: "the-third-eye", bladesong: "bladesong", illusorySelf: "illusory-self",
  teleport: "benign-transposition", splinter: "splintered-summons", hypnotic: "hypnotic-presence", split: "split-enchantment",
  charm: "instinctive-charm", deathsMaster: "bolster-undead", empoweredTransmutation: "empowered-transmutation", shapeShifter: "shape-shifter",
  chronalShift: "chronal-shift", stasis: "momentary-stasis", abeyance: "arcane-abeyance", attraction: "violent-attraction",
  horizon: "event-horizon", awakened: "awakened-spellbook", mind: "manifest-mind", word: "one-with-the-word",
} satisfies Partial<Record<WizardFeature, string>>;

export type WizardCounter = keyof typeof counters | "castFromMind";

export function wizardPool(sheet: PcSheet, entry: PcClass, key: WizardCounter): PcPoolView | undefined {
  const casts = key === "castFromMind";
  const feature = wizardFeature(sheet.build, entry, casts ? "mind" : key);
  return feature && linkedPayer(sheet, feature, casts ? "manifest-mind-spellcasting" : counters[key]);
}

/** What the feature prints, whatever its counter was set to. */
export const portentMaximum = (build: PcBuild, entry: PcClass) => wizardFeature(build, entry, "greaterPortent") ? 3 : 2;

/** The dice of one Long Rest and how many are left. A counter set by hand can lower them, never add any. */
export function portentDice(sheet: PcSheet, entry: PcClass) {
  const pool = wizardPool(sheet, entry, "portent");
  if (!pool) return;
  const count = Math.min(pool.capacity, portentMaximum(sheet.build, entry));
  return { pool, count, left: Math.max(0, count - pool.spent) };
}

/** A real slot, not a feat's counter restricted to its own list. */
export function wizardSlots(sheet: PcSheet, minimum = 1) {
  return sheet.calculated.pools.filter(pool => (pool.kind === "pact" || pool.kind === "slot") && !pool.slotFor && (pool.slotLevel ?? 0) >= minimum);
}

export function wizardSpend(play: PcPlayState, pool: PcPoolView, amount = 1): PcPlayState {
  const spent = { ...play.spent };
  setSpentCount(spent, pool.id, pool.spent + amount);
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
    const tracker = linkedPayer({ build, calculated: { pools } }, feature, counters.ward);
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
