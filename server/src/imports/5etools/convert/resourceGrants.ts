import type { PcCatalogMetadata, PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { isRecord } from "./primitives.js";

const proficiency: PcCatalogResource["capacity"] = { kind: "formula", by: "proficiency", factor: 1 };
const once: PcCatalogResource["capacity"] = { kind: "fixed", amount: 1 };

function counter(key: string, label: string, capacity: PcCatalogResource["capacity"]): PcCatalogResource {
  return { key, label, capacity, recovery: [{ on: "long", kind: "all" }] };
}

/** Only the reviewed printing owns a counter. Repeated lineage text and later upgrades grant nothing. */
export function resourceGrants(key: string, metadata: PcCatalogMetadata): void {
  switch (key) {
    case "class:wizard|phb":
    case "class:wizard|xphb":
      metadata.arcaneRecovery = true;
      break;
    case "classFeature:arcane recovery|wizard|phb|1|phb":
    case "classFeature:arcane recovery|wizard|xphb|1|xphb":
      metadata.consumes = [{ resourceKey: "arcane-recovery", amount: 1 }];
      break;
    case "feat:lucky|phb":
    case "feat:lucky|xphb":
      metadata.resources = [counter("luck-points", "Luck Points", key === "feat:lucky|phb" ? { kind: "fixed", amount: 3 } : proficiency)];
      break;
    case "classFeature:uncanny metabolism|monk|xphb|2|xphb":
      metadata.resources = [counter("uncanny-metabolism", "Uncanny Metabolism", once)];
      break;
    case "subclassFeature:portent|wizard|phb|divination|phb|2|phb":
    case "subclassFeature:portent|wizard|xphb|diviner|xphb|3|xphb":
      metadata.resources = [counter("portent", "Portent", {
        kind: "table", by: "classLevel", table: [0, key.includes("|divination|") ? 2 : 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3],
      })];
      break;
    case "subclassFeature:dreadnaught|artificer|efa|armorer|efa|3|efa":
      metadata.resources = [counter("giant-stature", "Giant Stature", {
        kind: "formula", by: "classLevel", factor: 0, ability: "int", minimum: 1,
      })];
      break;
    case "species:dragonborn|phb":
      metadata.resources = [{ ...counter("breath-weapon", "Breath Weapon", once), recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] }];
      break;
    case "species:dragonborn|xphb":
    case "species:dragonborn (chromatic)|ftd":
    case "species:dragonborn (gem)|ftd":
    case "species:dragonborn (metallic)|ftd":
      metadata.resources = [counter("breath-weapon", "Breath Weapon", proficiency)];
      break;
    case "species:goliath|xphb":
      metadata.resources = [
        counter("giant-ancestry", "Giant Ancestry", proficiency),
        counter("large-form", "Large Form", { kind: "table", by: "characterLevel", table: [0, 0, 0, 0, 1] }),
      ];
  }
}

type Vitals = Pick<PcCatalogMetadata, "hitPointBonus" | "armorFormulas" | "armorBonus" | "sizeByLevel">;
const formulas = (...ids: Array<keyof typeof PC_ARMOR_FORMULAS>): Vitals["armorFormulas"] => ids.map(id => ({ ...PC_ARMOR_FORMULAS[id] }));

/**
 * Maximum HP, armor formulas, additive armor bonuses and size by level (catalog-vitals design §7), by catalog key. Each
 * row names its raw record (file, then name|source or the feature's identity). Only the owner that states a rule
 * carries it: a lineage or subrace that inherits its species' rule (the Goblin PSZ tribes) carries nothing of its own,
 * and a printing's copy (Dwarf WoW `_copy` of Dwarf XPHB) is keyed beside the original. Conditional, temporary,
 * item and other-creature rules stay manual (Lizardfolk MPMM/VGM, Loxodon, Locathah, Circle Forms, Tortle Shell
 * Defense, Undead Thralls, Tenacity, Simic Hybrid Carapace, Dragon Hide).
 */
const VITAL_GRANTS: Readonly<Record<string, Vitals>> = {
  // feats.json Tough|PHB, Tough|XPHB: twice the level, +2 per level after.
  "feat:tough|phb": { hitPointBonus: { by: "level", amount: 2 } },
  "feat:tough|xphb": { hitPointBonus: { by: "level", amount: 2 } },
  // races.json subrace Stensia|PSI (Human (Innistrad)) trait Tough: +2, and +2 per level. Its own owner, not the feat.
  "lineage:stensia|human (innistrad)|psi|psi": { hitPointBonus: { by: "level", amount: 2 } },
  // races.json Dwarf|XPHB, Dwarf|WoW (_copy of XPHB), Dwarf (Kaladesh)|PSK, subrace Hill|PHB: Dwarven Toughness +1 per level.
  // The PHB Dwarf itself grants none; only the Hill subrace does.
  "species:dwarf|xphb": { hitPointBonus: { by: "level", amount: 1 } },
  "species:dwarf|wow": { hitPointBonus: { by: "level", amount: 1 } },
  "species:dwarf (kaladesh)|psk": { hitPointBonus: { by: "level", amount: 1 } },
  "lineage:hill|dwarf|phb|phb": { hitPointBonus: { by: "level", amount: 1 } },
  // class/class-sorcerer.json subclassFeature Draconic Resilience|Sorcerer|PHB|Draconic|PHB|1: +1 per Sorcerer level, 13 + DEX.
  "subclassFeature:draconic resilience|sorcerer|phb|draconic|phb|1|phb": { hitPointBonus: { by: "class", amount: 1 }, armorFormulas: formulas("draconic2014") },
  // … Draconic Resilience|Sorcerer|XPHB|Draconic|XPHB|3: +3 at 3, +1 per Sorcerer level after, 10 + DEX + CHA.
  "subclassFeature:draconic resilience|sorcerer|xphb|draconic|xphb|3|xphb": { hitPointBonus: { by: "class", amount: 1 }, armorFormulas: formulas("draconic2024") },
  // class/class-mystic.json subclassFeature Immortal Durability|Mystic|UATheMysticClass|Immortal|…|1: +1 per Mystic level,
  // 10 + DEX + CON without armor or shield.
  "subclassFeature:immortal durability|mystic|uathemysticclass|immortal|uathemysticclass|1|uathemysticclass": {
    hitPointBonus: { by: "class", amount: 1 }, armorFormulas: formulas("immortal"),
  },
  // feats.json Boon of Fortitude|XPHB: +40 (its healing clause stays text).
  "feat:boon of fortitude|xphb": { hitPointBonus: { by: "flat", amount: 40 } },
  // class/class-barbarian.json, class-monk.json classFeature Unarmored Defense, level 1, PHB and XPHB.
  "classFeature:unarmored defense|barbarian|phb|1|phb": { armorFormulas: formulas("barbarian") },
  "classFeature:unarmored defense|barbarian|xphb|1|xphb": { armorFormulas: formulas("barbarian") },
  "classFeature:unarmored defense|monk|phb|1|phb": { armorFormulas: formulas("monk") },
  "classFeature:unarmored defense|monk|xphb|1|xphb": { armorFormulas: formulas("monk") },
  // class/class-bard.json subclassFeature Unarmored Defense|Bard|XPHB|Dance|XPHB|3, under Dazzling Footwork (no armor, no
  // Shield): the base rule lives on the child, once; the parent carries nothing.
  "subclassFeature:unarmored defense|bard|xphb|dance|xphb|3|xphb": { armorFormulas: formulas("dance") },
  // class/class-paladin.json subclassFeature Genie's Splendor|Paladin|XPHB|Noble Genies|FRHoF|3: 10 + DEX + CHA, Shield allowed.
  "subclassFeature:genie's splendor|paladin|xphb|noble genies|frhof|3|frhof": { armorFormulas: formulas("genie") },
  // races.json Autognome|AAG Armored Casing, Thri-kreen|AAG Chameleon Carapace: 13 + DEX without armor.
  "species:autognome|aag": { armorFormulas: formulas("autognome") },
  "species:thri-kreen|aag": { armorFormulas: formulas("thriKreen") },
  // races.json Goblin|PSZ Grit: 11 + DEX without armor. Its PSX and PSZ tribes inherit it through the species.
  "species:goblin|psz": { armorFormulas: formulas("goblin") },
  // races.json Tortle|MPMM Natural Armor: 17, cannot wear armor. Tortle|TTP: 17, worn armor confers nothing.
  "species:tortle|mpmm": { armorFormulas: formulas("tortle") },
  "species:tortle|ttp": { armorFormulas: formulas("tortleTtp") },
  // races.json Warforged|EFA, Warforged|ERLW Integrated Protection, Troglodyte|DMG Natural Armor: +1 always.
  "species:warforged|efa": { armorBonus: { when: "always", amount: 1 } },
  "species:warforged|erlw": { armorBonus: { when: "always", amount: 1 } },
  "species:troglodyte|dmg": { armorBonus: { when: "always", amount: 1 } },
  // races.json Lizardfolk|DMG Natural Armor: +3 always (the later MPMM and VGM printings are conditional bases, manual).
  "species:lizardfolk|dmg": { armorBonus: { when: "always", amount: 3 } },
  // feats.json Defense|XPHB, optionalfeatures.json Defense|PHB (Fighting Style): +1 while wearing armor.
  "feat:defense|xphb": { armorBonus: { when: "body", amount: 1 } },
  "optionalFeature:defense|phb": { armorBonus: { when: "body", amount: 1 } },
  // class/class-cleric.json subclassFeature Soul of the Forge|Cleric|PHB|Forge|XGE|6: +1 while wearing heavy armor.
  "subclassFeature:soul of the forge|cleric|phb|forge|xge|6|xge": { armorBonus: { when: "heavy", amount: 1 } },
  // races.json Verdan|AI Size (V): Small, Medium from character level 5.
  "species:verdan|ai": { sizeByLevel: [{ level: 1, size: "small" }, { level: 5, size: "medium" }] },
};

/** The reviewed vitals of one catalog key, copied so no two rows share an object. */
export function vitalGrants(key: string, metadata: PcCatalogMetadata): void {
  const grants = VITAL_GRANTS[key];
  if (!grants) return;
  if (grants.hitPointBonus) metadata.hitPointBonus = { ...grants.hitPointBonus };
  if (grants.armorFormulas) metadata.armorFormulas = grants.armorFormulas.map(entry => ({ ...entry, abilities: [...entry.abilities] }));
  if (grants.armorBonus) metadata.armorBonus = { ...grants.armorBonus };
  if (grants.sizeByLevel) metadata.sizeByLevel = grants.sizeByLevel.map(entry => ({ ...entry }));
}

const aliases = new Map([
  ["rage", "rages"], ["ki", "ki points"], ["ki point", "ki points"], ["focus point", "focus points"],
  ["sorcery point", "sorcery points"], ["psi point", "psi points"], ["superiority die", "superiority dice"],
  ["psionic energy die", "psionic energy dice"], ["soul fragment", "soul fragments"], ["arcane shot", "arcane shots"],
]);

/** An optional feature can have several possible classes. Only a common, unique key is portable between them. */
export function consumption(raw: unknown, resources: PcCatalogResource[], unsupported: (message: string) => void): PcCatalogMetadata["consumes"] {
  if (!isRecord(raw) || typeof raw.name !== "string" || !raw.name.trim()) {
    unsupported("Unnamed resource consumption stays manual.");
    return undefined;
  }
  const name = raw.name.trim().toLowerCase();
  const amount = raw.amount === undefined ? 1 : raw.amount;
  if (raw.amountMin !== undefined || raw.amountMax !== undefined || typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > 100) {
    unsupported(`Variable or unsupported cost for "${raw.name}" stays manual.`);
    return undefined;
  }
  const matches = resources.filter(resource => {
    const label = resource.label.toLowerCase();
    return label === name || aliases.get(name) === label || aliases.get(label) === name;
  });
  const keys = new Set(matches.map(resource => resource.key));
  if (keys.size !== 1) {
    unsupported(`${keys.size ? "Ambiguous" : "Unresolved"} resource "${raw.name}" stays manual.`);
    return undefined;
  }
  return [{ resourceKey: matches[0].key, amount }];
}
