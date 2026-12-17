import type { PcCatalogDice, PcCatalogMetadata, PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { isRecord } from "./primitives.js";

const proficiency: PcCatalogResource["capacity"] = { kind: "formula", by: "proficiency", factor: 1 };
const once: PcCatalogResource["capacity"] = { kind: "fixed", amount: 1 };

function counter(key: string, label: string, capacity: PcCatalogResource["capacity"]): PcCatalogResource {
  return { key, label, capacity, recovery: [{ on: "long", kind: "all" }] };
}

/** A value by class level from level one, each step holding from its level on: `steps([2, 1], [17, 2])` is 0 at 1, 1 at 2–16, 2 at 17. */
function steps(...from: Array<[level: number, value: number]>): number[] {
  const last = from[from.length - 1][0];
  return Array.from({ length: last }, (_, index) => from.reduce((value, [level, next]) => level <= index + 1 ? next : value, 0));
}

const shortOrLong: PcCatalogResource["recovery"] = [{ on: "short", kind: "all" }, { on: "long", kind: "all" }];

interface ClassRecovery {
  owners: string[];
  key: string;
  counts: number[];
  features: string[];
  optional?: { feature: string; rule: Extract<PcCatalogResource["recovery"][number], { kind: "optional" }> };
  recovery: PcCatalogResource["recovery"];
}

const oneOnShort: PcCatalogResource["recovery"] = [{ on: "short", kind: "fixed", amount: 1 }, { on: "long", kind: "all" }];
const points = Array.from({ length: 20 }, (_, i) => i === 0 ? 0 : i + 1);

// Exact class keys, including copies, and the feature rows in their resolved progressions.
// Missing optional features leave the verified base recovery intact.
const CLASS_RECOVERY: ClassRecovery[] = [
  {
    owners: ["class:barbarian|xphb", "class:shaman|wow"], key: "rages", counts: steps([1, 2], [3, 3], [6, 4], [12, 5], [17, 6]),
    features: ["classFeature:rage|barbarian|xphb|1|xphb"], recovery: oneOnShort,
    optional: {
      feature: "classFeature:persistent rage|barbarian|xphb|15|xphb",
      rule: { on: "initiative", kind: "optional", allowance: "persistent-rage", fromLevel: 15 },
    },
  },
  {
    owners: ["class:cleric|xphb", "class:priest|wow"], key: "channel-divinity", counts: steps([2, 2], [6, 3], [18, 4]),
    features: ["classFeature:channel divinity|cleric|xphb|2|xphb"], recovery: oneOnShort,
  },
  {
    owners: ["class:paladin|xphb", "class:paladin|wow", "class:death knight|wow"], key: "channel-divinity", counts: steps([3, 2], [11, 3]),
    features: ["classFeature:channel divinity|paladin|xphb|3|xphb"], recovery: oneOnShort,
  },
  {
    owners: ["class:druid|xphb", "class:druid|wow"], key: "wild-shape", counts: steps([2, 2], [6, 3], [17, 4]),
    features: ["classFeature:wild shape|druid|xphb|2|xphb", "classFeature:archdruid|druid|xphb|20|xphb"],
    recovery: [...oneOnShort, { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 20 }],
  },
  {
    owners: ["class:fighter|xphb", "class:warrior|wow"], key: "second-wind", counts: steps([1, 2], [4, 3], [10, 4]),
    features: ["classFeature:second wind|fighter|xphb|1|xphb"], recovery: oneOnShort,
  },
  {
    owners: ["class:monk|xphb", "class:monk|wow"], key: "focus-points", counts: points,
    features: ["classFeature:monk's focus|monk|xphb|2|xphb", "classFeature:perfect focus|monk|xphb|15|xphb"],
    recovery: [...shortOrLong, { on: "initiative", kind: "floor", amount: 4, fromLevel: 15 }],
    optional: {
      feature: "classFeature:uncanny metabolism|monk|xphb|2|xphb",
      rule: { on: "initiative", kind: "optional", allowance: "uncanny-metabolism", fromLevel: 2, healsLevelPlusDie: true },
    },
  },
  {
    owners: ["class:monk|phb"], key: "ki-points", counts: points,
    features: ["classFeature:ki|monk|phb|2|phb", "classFeature:perfect self|monk|phb|20|phb"],
    recovery: [...shortOrLong, { on: "initiative", kind: "fixed", amount: 4, whenEmpty: true, fromLevel: 20 }],
  },
  {
    owners: ["class:sorcerer|phb"], key: "sorcery-points", counts: points,
    features: ["classFeature:font of magic|sorcerer|phb|2|phb", "classFeature:sorcerous restoration|sorcerer|phb|20|phb"],
    recovery: [{ on: "short", kind: "fixed", amount: 4, fromLevel: 20 }, { on: "long", kind: "all" }],
  },
  {
    owners: ["class:sorcerer|xphb", "class:evoker|wow"], key: "sorcery-points", counts: points,
    features: ["classFeature:font of magic|sorcerer|xphb|2|xphb"],
    recovery: [{ on: "long", kind: "all" }],
    optional: {
      feature: "classFeature:sorcerous restoration|sorcerer|xphb|5|xphb",
      rule: { on: "short", kind: "optional", allowance: "sorcerous-restoration", fromLevel: 5, levelFactor: 0.5 },
    },
  },
];

export function applyClassRecovery(
  owner: string, resources: PcCatalogResource[] | undefined, progression: Set<string>, unsupported: (message: string) => void,
): void {
  const match = CLASS_RECOVERY.find(rule => rule.owners.includes(owner));
  if (!match) return;
  const { key, counts, features, recovery } = match;
  const resource = resources?.find(entry => entry.key === key);
  const table = resource?.capacity.kind === "table" ? resource.capacity.table : [];
  if (!resource || resources?.some(entry => entry.key === `${key}-2`) || table.length !== 20 ||
      table.some((count, i) => count !== counts[Math.min(i, counts.length - 1)]) || !features.every(feature => progression.has(feature))) {
    unsupported(`Missing or changed ${key} column or feature progression. Keeping default long-rest recovery.`);
    return;
  }
  resource.recovery = recovery.map(rule => ({ ...rule }));
  if (match.optional) {
    const { feature, rule } = match.optional;
    if (progression.has(feature)) resource.recovery.push({ ...rule });
    else unsupported(`Missing ${feature} in progression. Skipping optional ${key} recovery.`);
  }
}

/**
 * class/class-fighter.json Combat Superiority, both Battle Master printings: four d8 Superiority Dice, a
 * fifth at Fighter 7 and a sixth at 15; Improved Combat Superiority (10) makes them d10, Ultimate Combat Superiority (18)
 * d12. The table starts at class level one, so levels 1 and 2 repeat the level-3 dice as filler the reader never shows.
 */
const SUPERIORITY_COUNTS = steps([1, 4], [7, 5], [15, 6]);
const SUPERIORITY_FACES = steps([1, 8], [10, 10], [18, 12]);
const SUPERIORITY_DICE: PcCatalogDice[] = SUPERIORITY_FACES.map((faces, index) => ({
  count: SUPERIORITY_COUNTS[Math.min(index, SUPERIORITY_COUNTS.length - 1)], faces: faces as PcCatalogDice["faces"],
}));

const PSI_WARRIOR = "subclassFeature:psionic power|fighter|xphb|psi warrior|xphb|3|xphb";
const SOULKNIFE = "subclassFeature:psionic power|rogue|xphb|soulknife|xphb|3|xphb";
const PSI_COSTS = new Map([
  ["subclassFeature:protective field|fighter|xphb|psi warrior|xphb|3|xphb", PSI_WARRIOR],
  ["subclassFeature:psionic strike|fighter|xphb|psi warrior|xphb|3|xphb", PSI_WARRIOR],
  ["subclassFeature:psychic teleportation|rogue|xphb|soulknife|xphb|9|xphb", SOULKNIFE],
]);

// Both XPHB tables change die size alone at 11. Only the Number column supplies capacity.
const PSI_ROWS = [
  ["3", "{@dice D6}", "4"], ["5", "{@dice D8}", "6"], ["9", "{@dice D8}", "8"],
  ["11", "{@dice D10}", "8"], ["13", "{@dice D10}", "10"], ["17", "{@dice D12}", "12"],
];

function psionicDice(key: string, entries: unknown): PcCatalogResource | undefined {
  const tables = Array.isArray(entries) ? entries.filter(isRecord).filter(entry => entry.type === "table") : [];
  const [table] = tables;
  const fighter = key === PSI_WARRIOR;
  if (tables.length !== 1 || table.caption !== (fighter ? "Psi Warrior Energy Dice" : "Soulknife Energy Dice")
    || JSON.stringify(table.colLabels) !== JSON.stringify([fighter ? "Fighter Level" : "Rogue Level", "Die Size", "Number"])
    || JSON.stringify(table.rows) !== JSON.stringify(PSI_ROWS)) return undefined;
  const counts = steps(...PSI_ROWS.map(([level, , count]): [number, number] => [Number(level), Number(count)]));
  while (counts.length < 20) counts.push(counts[counts.length - 1]);
  return {
    ...counter("psionic-energy-dice", "Psionic Energy Dice", { kind: "table", by: "classLevel", table: counts }),
    recovery: oneOnShort,
  };
}

/** Only the reviewed printing owns a counter. Repeated lineage text and later upgrades grant nothing. */
export function resourceGrants(key: string, metadata: PcCatalogMetadata, entries: unknown, unsupported: (message: string) => void): void {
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
    case "classFeature:persistent rage|barbarian|xphb|15|xphb":
      metadata.resources = [counter("persistent-rage", "Persistent Rage", once)];
      break;
    case "classFeature:sorcerous restoration|sorcerer|xphb|5|xphb":
      metadata.resources = [counter("sorcerous-restoration", "Sorcerous Restoration", once)];
      break;
    case "classFeature:uncanny metabolism|monk|xphb|2|xphb":
      metadata.resources = [counter("uncanny-metabolism", "Uncanny Metabolism", once)];
      break;
    // class/class-fighter.json, XPHB base features (D3, design §4). The keys and labels are fixed: the Features tab finds
    // the dice pool by its label and goal catalog-resource-costs links maneuvers by its key. No maneuver links here (D6).
    // Action Surge|Fighter|XPHB|2: once per Short or Long Rest, twice from 17.
    case "classFeature:action surge|fighter|xphb|2|xphb":
      metadata.resources = [{
        ...counter("action-surge", "Action Surge", { kind: "table", by: "classLevel", table: steps([2, 1], [17, 2]) }), recovery: shortOrLong,
      }];
      break;
    // Indomitable|Fighter|XPHB|9: once per Long Rest, twice from 13, three times from 17.
    case "classFeature:indomitable|fighter|xphb|9|xphb":
      metadata.resources = [counter("indomitable", "Indomitable", { kind: "table", by: "classLevel", table: steps([9, 1], [13, 2], [17, 3]) })];
      break;
    case PSI_WARRIOR:
    case SOULKNIFE: {
      const dice = psionicDice(key, entries);
      if (dice) metadata.resources = [dice];
      else unsupported("Unrecognized Psionic Energy Dice table stays manual.");
      break;
    }
    case "classFeature:bardic inspiration|bard|phb|1|phb":
    case "classFeature:bardic inspiration|bard|xphb|1|xphb":
      metadata.resources = [{
        ...counter("bardic-inspiration", "Bardic Inspiration", { kind: "formula", by: "classLevel", factor: 0, ability: "cha", minimum: 1 }),
        recovery: [
          { on: "long", kind: "all" }, { on: "short", kind: "all", fromLevel: 5 },
          key.endsWith("|phb") ? { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 20 }
            : { on: "initiative", kind: "floor", amount: 2, fromLevel: 18 },
        ],
      }];
      break;
    case "subclassFeature:combat superiority|fighter|phb|battle master|phb|3|phb":
    case "subclassFeature:combat superiority|fighter|xphb|battle master|xphb|3|xphb":
      metadata.resources = [{
        ...counter("superiority-dice", "Superiority Dice", { kind: "table", by: "classLevel", table: steps([3, 4], [7, 5], [15, 6]) }),
        // Only the 2014 Relentless restores a die on initiative.
        recovery: key.endsWith("|phb")
          ? [...shortOrLong, { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 15 }]
          : shortOrLong,
      }];
      metadata.featureDice = SUPERIORITY_DICE.map(entry => ({ ...entry }));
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

/**
 * A feature whose current dice are a structured dice column of its class's resolved table (design §4): the feature row,
 * the class row whose `classTableGroups` hold the column, and the column's label. The WoW Rogue copies the XPHB Rogue
 * and reaches the same feature row, so it reads the same column.
 */
export const FEATURE_DICE_COLUMNS: Readonly<Record<string, { owner: string; column: string }>> = {
  "classFeature:uncanny metabolism|monk|xphb|2|xphb": { owner: "class:monk|xphb", column: "Martial Arts" },
  // class/class-rogue.json Rogue|XPHB, column Sneak Attack: 1d6 at 1, one more d6 every odd level to 10d6 at 19.
  "classFeature:sneak attack|rogue|xphb|1|xphb": { owner: "class:rogue|xphb", column: "Sneak Attack" },
};

/**
 * One reviewed dice column of a resolved class record, one `{ count, faces }` per class level from level one. Each cell
 * must be a single `dice` roll with a count of 1–20 and faces of a die the catalog knows, in 1–20 rows; anything else
 * is reported and gives nothing.
 */
export function diceColumn(raw: unknown, column: string, unsupported: (message: string) => void): PcCatalogDice[] | undefined {
  const groups = isRecord(raw) && Array.isArray(raw.classTableGroups) ? raw.classTableGroups.filter(isRecord) : [];
  const found = groups.flatMap(group => {
    const index = Array.isArray(group.colLabels) ? group.colLabels.indexOf(column) : -1;
    return index >= 0 && Array.isArray(group.rows) ? [{ rows: group.rows as unknown[], index }] : [];
  });
  if (found.length !== 1) {
    unsupported(`${found.length ? "Ambiguous" : "Missing"} dice column "${column}" stays text.`);
    return undefined;
  }
  const { rows, index } = found[0];
  const cells = rows.map(row => {
    const cell: unknown = Array.isArray(row) ? row[index] : undefined;
    const rolls = isRecord(cell) && cell.type === "dice" && Array.isArray(cell.toRoll) ? cell.toRoll : [];
    const roll: unknown = rolls.length === 1 ? rolls[0] : undefined;
    if (!isRecord(roll) || roll.modifier !== undefined) return undefined;
    const { number: count, faces } = roll;
    const die = PC_HIT_DICE.find(entry => entry === faces);
    return typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= 20 && die ? { count, faces: die } : undefined;
  });
  if (cells.length < 1 || cells.length > 20 || !cells.every(cell => cell !== undefined)) {
    unsupported(`Unsupported dice column "${column}" stays text.`);
    return undefined;
  }
  return cells;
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

// These prices vary even where the upstream cost gives just one endpoint.
const VARIABLE_COSTS = new Set([
  "subclassFeature:bastion of law|sorcerer|phb|clockwork soul|tce|6|tce",
  "subclassFeature:bastion of law|sorcerer|xphb|clockwork|xphb|6|xphb",
  "subclassFeature:touch of the long death|monk|phb|long death|scag|17|scag",
  "subclassFeature:sharpen the blade|monk|phb|kensei|xge|11|xge",
  "subclassFeature:searing arc strike|monk|phb|sun soul|xge|6|xge",
]);

/** An optional feature can have several possible classes. Only a common, unique key is portable between them. */
export function consumption(
  key: string, featureType: unknown, raw: unknown, resources: PcCatalogResource[],
  granted: (provider: string) => PcCatalogMetadata["resources"], unsupported: (message: string) => void,
): PcCatalogMetadata["consumes"] {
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
  const maneuver = Array.isArray(featureType) && featureType.includes("MV:B");
  const psi = PSI_COSTS.get(key);
  if (maneuver || psi || ["superiority die", "superiority dice", "psionic energy die", "psionic energy dice"].includes(name)) {
    const single = amount === 1 && Object.keys(raw).every(field => field === "name" || field === "amount");
    if (single && key.startsWith("optionalFeature:") && maneuver && featureType.length === 1 && raw.name === "Superiority Die") {
      return [{ resourceKey: "superiority-dice", amount: 1 }];
    }
    if (single && psi && raw.name === "Psionic Energy Die" && granted(psi)?.some(pool => pool.key === "psionic-energy-dice")) {
      return [{ resourceKey: "psionic-energy-dice", amount: 1 }];
    }
    unsupported(`Unresolved resource "${raw.name}" stays manual.`);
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
  if (VARIABLE_COSTS.has(key)) {
    unsupported(`Variable or unsupported cost for "${raw.name}" stays manual.`);
    return undefined;
  }
  return [{ resourceKey: matches[0].key, amount }];
}
