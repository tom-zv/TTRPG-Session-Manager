import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcBuild, type PcClass, type PcClassId, type PcFeature, type PcOrigin, type PcPoolDefinition } from "shared/DTO/pcSheets/types.js";

/** The old traditions enter the revised class at 3, including the features printed at 2. */
export const WIZARD_TRADITIONS = [
  "abjurer", "diviner", "evoker", "illusionist", "bladesinger", "conjurer", "enchanter",
  "necromancer", "transmuter", "war", "chronurgy", "graviturgy", "scribes",
] as const;
export type WizardTradition = typeof WIZARD_TRADITIONS[number];

const features = {
  ritualAdept: [1], memorize: [5], mastery: [18], signatures: [20],
  ward: [3, "abjurer"], projectedWard: [6, "abjurer"], spellBreaker: [10, "abjurer"], spellResistance: [14, "abjurer"],
  portent: [3, "diviner"], expertDivination: [6, "diviner"], thirdEye: [10, "diviner"], greaterPortent: [14, "diviner"],
  potentCantrip: [3, "evoker"], sculpt: [6, "evoker"], empoweredEvocation: [10, "evoker"], overchannel: [14, "evoker"],
  improvedIllusions: [3, "illusionist"], phantasmal: [6, "illusionist"], illusorySelf: [10, "illusionist"], reality: [14, "illusionist"],
  bladesong: [3, "bladesinger"], bladeAttack: [6, "bladesinger"], defense: [10, "bladesinger"], victory: [14, "bladesinger"],
  teleport: [3, "conjurer"], distant: [6, "conjurer"], durable: [6, "conjurer"], focused: [10, "conjurer"], splinter: [14, "conjurer"],
  hypnotic: [3, "enchanter"], split: [6, "enchanter"], charm: [10, "enchanter"], memories: [14, "enchanter"],
  undeadBook: [3, "necromancer"], gravePower: [6, "necromancer"], thralls: [6, "necromancer"],
  harvest: [10, "necromancer"], deathsMaster: [14, "necromancer"],
  stone: [3, "transmuter"], alteration: [3, "transmuter"], empoweredTransmutation: [6, "transmuter"],
  potentStone: [10, "transmuter"], shapeShifter: [10, "transmuter"], masterTransmuter: [14, "transmuter"],
  deflection: [3, "war"], surge: [6, "war"], durableMagic: [10, "war"], shroud: [14, "war"],
  chronalShift: [3, "chronurgy"], stasis: [6, "chronurgy"], abeyance: [10, "chronurgy"], future: [14, "chronurgy"],
  density: [3, "graviturgy"], well: [6, "graviturgy"], attraction: [10, "graviturgy"], horizon: [14, "graviturgy"],
  quill: [3, "scribes"], awakened: [3, "scribes"], mind: [6, "scribes"], scrivener: [10, "scribes"], word: [14, "scribes"],
} satisfies Record<string, [number, WizardTradition?]>;

export type WizardFeature = keyof typeof features;
export type WizardRule = "wizard" | "mage" | WizardTradition | WizardFeature;
export const WIZARD_RULES: WizardRule[] = ["wizard", "mage", ...WIZARD_TRADITIONS, ...Object.keys(features) as WizardFeature[]];
export const WIZARD_MARK = PC_EFFECT_MARK + "wizard=";

/** An imported record copied into a house option keeps its prose, but no official action. */
export function wizardMarks(option: PcCatalogOptionDetail): string[] {
  const rule = option.metadata.wizardRule;
  return rule && option.origin === "imported" ? [WIZARD_MARK + rule] : [];
}

const holds = (origin: PcOrigin | undefined, rule: WizardRule) => origin?.applied?.includes(WIZARD_MARK + rule) === true;
export const isWizard = (entry: PcClass) => holds(entry.origin, "wizard") || holds(entry.origin, "mage");

export function wizardClass(build: PcBuild, classId: PcClassId | undefined): PcClass | undefined {
  return build.classes.find(entry => entry.id === classId && isWizard(entry));
}

export function wizardTradition(entry: PcClass): WizardTradition | undefined {
  return entry.level < 3 ? undefined : WIZARD_TRADITIONS.find(name => holds(entry.subclass, name));
}

/** A feature has to follow this instance and its current tradition. A retained custom copy after Undo gives no action. */
export function wizardFeature(build: PcBuild, entry: PcClass, key: WizardFeature): PcFeature | undefined {
  const [level, tradition] = features[key];
  if (!isWizard(entry) || entry.level < level || (tradition && !holds(entry.subclass, tradition))) return;
  return build.features.find(row => row.classId === entry.id && holds(row.source, key));
}

export function wizardCounter(build: PcBuild, entry: PcClass, key: WizardFeature, resourceKey: string): PcPoolDefinition | undefined {
  const feature = wizardFeature(build, entry, key);
  if (!feature) return;
  const [pool, duplicate] = build.pools.filter(row => row.resourceKey === resourceKey && row.scaling &&
    feature.poolIds?.includes(row.id) && (row.scaling.classId === undefined || row.scaling.classId === entry.id)
    && (feature.source.catalogId === undefined || row.source.catalogId === feature.source.catalogId));
  return duplicate ? undefined : pool;
}
