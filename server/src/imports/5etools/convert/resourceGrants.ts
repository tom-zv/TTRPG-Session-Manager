import type { PcCatalogDice, PcCatalogMetadata, PcCatalogPoolRule, PcCatalogResource, PcCatalogUseRestore } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import type { WornNeed } from "shared/domain/dnd5e/statChange.js";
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

/** Points for one slot of level 1, 2, …, each with the lowest class level that may pay it. */
const slotCosts = (...costs: Array<[points: number, level?: number]>) => costs.map(([points, level]) => ({ points, ...(level ? { level } : {}) }));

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

interface PrintedClassPool {
  resource: PcCatalogResource;
  progression: string[];
  nested: string[];
}

const channelDivinity = (...from: Array<[level: number, value: number]>): PcCatalogResource => ({
  key: "channel-divinity", label: "Channel Divinity", capacity: { kind: "table", by: "classLevel", table: steps(...from), acrossClasses: true }, recovery: shortOrLong,
});

// PHB pp. 56 and 82 print 2014 Channel Divinity in prose, with no class table column: every use returns on a Short or Long Rest.
// The Paladin's table names Sacred Oath, and the oath text holds the Channel Divinity rule. P. 164 gives a character of both
// classes one pool. The 2024 classes each keep their own.
// PHB p. 47 prints the 2014 Rages column with the word Unlimited at 20, so the column reader leaves it out. Only a Long Rest
// returns them. PHB pp. 66-67 print Wild Shape in prose: twice between rests, and any number of times from Archdruid (20). It is
// the class's, as the circles of other books pay with it.
const PRINTED_CLASS_POOLS: Readonly<Record<string, PrintedClassPool>> = {
  // WoW: the Soul Fragments of the only Demon Hunter subclass, printed on the class so that the features beside them find the counter.
  "class:demon hunter|wow": {
    resource: { ...counter("soul-fragments", "Soul Fragments", {
      kind: "formula", fromClassLevel: 3, by: "proficiency", factor: 0, ability: "wis", minimum: 1, bonusByClassLevel: steps([13, 1], [17, 2]),
    }),
      // Soul Shatter.
      recovery: [{ on: "long", kind: "all" }, { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 15 }] },
    progression: ["classFeature:demon hunter subclass|demon hunter|wow|3|wow"], nested: [],
  },
  "class:cleric|phb": {
    resource: channelDivinity([2, 1], [6, 2], [18, 3]),
    progression: [2, 6, 18].map(level => `classFeature:channel divinity|cleric|phb|${level}|phb`), nested: [],
  },
  "class:paladin|phb": {
    resource: channelDivinity([3, 1]), progression: ["classFeature:sacred oath|paladin|phb|3|phb"],
    nested: ["classFeature:channel divinity|paladin|phb|3|phb"],
  },
  "class:barbarian|phb": {
    resource: counter("rages", "Rages", { kind: "table", by: "classLevel", table: steps([1, 2], [3, 3], [6, 4], [12, 5], [17, 6]), unlimitedFrom: 20 }),
    progression: ["classFeature:rage|barbarian|phb|1|phb"], nested: [],
  },
  "class:druid|phb": {
    resource: { ...counter("wild-shape", "Wild Shape", { kind: "table", by: "classLevel", table: steps([2, 2]), unlimitedFrom: 20 }), recovery: shortOrLong },
    progression: ["classFeature:wild shape|druid|phb|2|phb"], nested: [],
  },
};

/** The class's columns plus its reviewed printed pool. A progression or column that no longer fits adds nothing. */
export function withPrintedClassPool(
  owner: string, resources: PcCatalogResource[] | undefined, progression: Set<string>, known: (key: string) => boolean,
  unsupported: (message: string) => void,
): PcCatalogResource[] | undefined {
  if (!Object.hasOwn(PRINTED_CLASS_POOLS, owner)) return resources;
  const { resource, progression: grants, nested } = PRINTED_CLASS_POOLS[owner];
  if (!grants.every(key => progression.has(key)) || !nested.every(known) || resources?.some(entry => entry.key === resource.key)) {
    unsupported(`Changed ${resource.key} feature progression or class column. ${resource.label} stays manual.`);
    return resources;
  }
  return [...resources ?? [], structuredClone(resource)];
}

// Printed text that spends a use although the record has no `consumes` field (PHB p. 66, and PHB options of PSA pp. 24, 26 and DMG p. 97).
const UNMARKED_COSTS: Readonly<Record<string, string | { name: string; amount: number }>> = {
  "classFeature:wild shape|druid|phb|2|phb": "Wild Shape",
  "subclassFeature:wrath of the wild|ranger|xphb|hollow warden|rhw|3|rhw": "Favored Enemy",
  "subclassFeature:runic power|death knight|wow|ebon blade|wow|3|wow": "Channel Divinity",
  "subclassFeature:oketra's blessing|cleric|phb|solidarity (psa)|psa|6|psa": "Channel Divinity",
  "subclassFeature:rhonas's blessing|cleric|phb|strength (psa)|psa|6|psa": "Channel Divinity",
  "subclassFeature:control undead|paladin|phb|oathbreaker|dmg|3|dmg": "Channel Divinity",
  "subclassFeature:dreadful aspect|paladin|phb|oathbreaker|dmg|3|dmg": "Channel Divinity",
  "subclassFeature:guarded mind|fighter|phb|psi warrior|tce|10|tce": "Psionic Energy Die",
  // TCE p. 63 spends one die.
  "subclassFeature:psychic teleportation|rogue|phb|soulknife|tce|9|tce": "Psionic Energy Die",
  // TCE pp. 66 and 68, DSotDQ p. 34: the points that give the feature's use back.
  "subclassFeature:warping implosion|sorcerer|phb|aberrant mind|tce|18|tce": { name: "Sorcery Point", amount: 5 },
  "subclassFeature:trance of order|sorcerer|phb|clockwork soul|tce|14|tce": { name: "Sorcery Point", amount: 5 },
  "subclassFeature:clockwork cavalcade|sorcerer|phb|clockwork soul|tce|18|tce": { name: "Sorcery Point", amount: 7 },
  "subclassFeature:lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq": { name: "Sorcery Point", amount: 5 },
};

/** The record's cost as reviewed: an unmarked one added, a misprinted one corrected, otherwise the record's own. */
export function reviewedCost(key: string, raw: unknown): unknown {
  if (raw === undefined) {
    if (!Object.hasOwn(UNMARKED_COSTS, key)) return undefined;
    const cost = UNMARKED_COSTS[key];
    return typeof cost === "string" ? { name: cost } : { ...cost };
  }
  // FRHoF p. 25 restores Crown of Spellfire for 5 Sorcery Points; the pinned field says 7.
  return key === "subclassFeature:crown of spellfire|sorcerer|xphb|spellfire|frhof|18|frhof" && isRecord(raw) && raw.amount === 7
    ? { ...raw, amount: 5 } : raw;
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
// TCE pp. 42 and 63 give no table: twice the proficiency bonus, in either class.
const PSI_WARRIOR_TCE = "subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce";
const SOULKNIFE_TCE = "subclassFeature:psionic power|rogue|phb|soulknife|tce|3|tce";
const PSI_COSTS = new Map([
  ["subclassFeature:guarded mind|fighter|phb|psi warrior|tce|10|tce", PSI_WARRIOR_TCE],
  ["subclassFeature:guarded mind|fighter|xphb|psi warrior|xphb|10|xphb", PSI_WARRIOR],
  ["subclassFeature:protective field|fighter|xphb|psi warrior|xphb|3|xphb", PSI_WARRIOR],
  ["subclassFeature:psionic strike|fighter|xphb|psi warrior|xphb|3|xphb", PSI_WARRIOR],
  ["subclassFeature:psychic teleportation|rogue|xphb|soulknife|xphb|9|xphb", SOULKNIFE],
  ["subclassFeature:protective field|fighter|phb|psi warrior|tce|3|tce", PSI_WARRIOR_TCE],
  ["subclassFeature:psionic strike|fighter|phb|psi warrior|tce|3|tce", PSI_WARRIOR_TCE],
  ["subclassFeature:psychic teleportation|rogue|phb|soulknife|tce|9|tce", SOULKNIFE_TCE],
]);

// Both XPHB tables change die size alone at 11. Only the Number column supplies capacity.
const PSI_ROWS = [
  ["3", "{@dice D6}", "4"], ["5", "{@dice D8}", "6"], ["9", "{@dice D8}", "8"],
  ["11", "{@dice D10}", "8"], ["13", "{@dice D10}", "10"], ["17", "{@dice D12}", "12"],
];

/** The XPHB table as one counter and one die size per class level; levels 1 and 2 repeat level 3 as filler the reader never shows. */
function psionicDice(key: string, entries: unknown): { resource: PcCatalogResource; dice: PcCatalogDice[] } | undefined {
  const tables = Array.isArray(entries) ? entries.filter(isRecord).filter(entry => entry.type === "table") : [];
  const [table] = tables;
  const fighter = key === PSI_WARRIOR;
  if (tables.length !== 1 || table.caption !== (fighter ? "Psi Warrior Energy Dice" : "Soulknife Energy Dice")
    || JSON.stringify(table.colLabels) !== JSON.stringify([fighter ? "Fighter Level" : "Rogue Level", "Die Size", "Number"])
    || JSON.stringify(table.rows) !== JSON.stringify(PSI_ROWS)) return undefined;
  const counts = steps(...PSI_ROWS.map(([level, , count]): [number, number] => [Number(level), Number(count)]));
  while (counts.length < 20) counts.push(counts[counts.length - 1]);
  const faces = steps(...PSI_ROWS.map(([level, die]): [number, number] => [Number(level), Number(die.slice("{@dice D".length, -1))]));
  return {
    resource: {
      ...counter("psionic-energy-dice", "Psionic Energy Dice", { kind: "table", by: "classLevel", table: counts }),
      recovery: oneOnShort,
    },
    dice: counts.map((count, index) => ({
      count: count || Number(PSI_ROWS[0][2]), faces: (faces[Math.min(index, faces.length - 1)] || faces[2]) as PcCatalogDice["faces"],
    })),
  };
}

const onLong: PcCatalogResource["recovery"] = [{ on: "long", kind: "all" }];
const byClass = (...from: Array<[level: number, value: number]>): PcCatalogResource["capacity"] =>
  ({ kind: "table", by: "classLevel", table: steps(...from) });
const sized = (ability: PcAbility): PcCatalogResource["capacity"] => ({ kind: "formula", by: "proficiency", factor: 0, ability, minimum: 1 });
const use = (
  key: string, label: string, capacity: PcCatalogResource["capacity"] = once, recovery: PcCatalogResource["recovery"] = onLong,
): PcCatalogResource => ({ key, label, capacity, recovery });
// TCE p. 45: Master of Runes (Fighter 15) lets a Rune Knight invoke every rune twice.
const rune = (key: string, label: string) => [use(key, label, byClass([1, 1], [15, 2]), shortOrLong)];

// Printed limits the rest reader (printedUses) cannot state: level steps, several abilities, partial refills and wording.
const REVIEWED_USES: Readonly<Record<string, PcCatalogResource[]>> = {
  // PHB p. 72: Action Surge twice from 17, Indomitable twice from 13 and three times from 17.
  "classFeature:action surge|fighter|phb|2|phb": [use("action-surge", "Action Surge", byClass([2, 1], [17, 2]), shortOrLong)],
  "classFeature:indomitable|fighter|phb|9|phb": [use("indomitable", "Indomitable", byClass([9, 1], [13, 2], [17, 3]))],
  // TCE p. 143: the Warrior sidekick's second use comes at 20 and at 18.
  "classFeature:second wind|warrior sidekick|tce|2|tce": [use("second-wind", "Second Wind", byClass([2, 1], [20, 2]), shortOrLong)],
  "classFeature:indomitable|warrior sidekick|tce|11|tce": [use("indomitable", "Indomitable", byClass([11, 1], [18, 2]))],
  // UATheMysticClass: once, twice from 13, three times from 15, four from 17.
  "classFeature:psionic mastery (1/day)|mystic|uathemysticclass|11|uathemysticclass": [
    use("psionic-mastery", "Psionic Mastery", byClass([11, 1], [13, 2], [15, 3], [17, 4])),
  ],
  "optionalFeature:cloud rune|tce": rune("cloud-rune", "Cloud Rune"),
  "optionalFeature:fire rune|tce": rune("fire-rune", "Fire Rune"),
  "optionalFeature:frost rune|tce": rune("frost-rune", "Frost Rune"),
  "optionalFeature:hill rune|tce": rune("hill-rune", "Hill Rune"),
  "optionalFeature:stone rune|tce": rune("stone-rune", "Stone Rune"),
  "optionalFeature:storm rune|tce": rune("storm-rune", "Storm Rune"),
  // PHB p. 84: 1 plus the Charisma modifier.
  "classFeature:divine sense|paladin|phb|1|phb": [
    use("divine-sense", "Divine Sense", { kind: "formula", by: "proficiency", factor: 0, plus: 1, ability: "cha" }),
  ],
  // TCE: its own uses, beside the Channel Divinity each one spends.
  "classFeature:channel divinity: harness divine power|cleric|phb|2|tce": [
    use("harness-divine-power", "Harness Divine Power", byClass([2, 1], [6, 2], [18, 3])),
  ],
  "classFeature:channel divinity: harness divine power|paladin|phb|3|tce": [
    use("harness-divine-power", "Harness Divine Power", byClass([3, 1], [7, 2], [15, 3])),
  ],
  // EFA p. 10: Advanced Artifice (14) gives one use back on a Short Rest.
  "classFeature:flash of genius|artificer|efa|7|efa": [
    use("flash-of-genius", "Flash of Genius", sized("int"), [...onLong, { on: "short", kind: "fixed", amount: 1, fromLevel: 14 }]),
  ],
  // XPHB: Improved Warding Flare (6) gives every use back on a Short Rest.
  "subclassFeature:warding flare|cleric|xphb|light|xphb|3|xphb": [
    use("warding-flare", "Warding Flare", sized("wis"), [...onLong, { on: "short", kind: "all", fromLevel: 6 }]),
  ],
  // FRHoF: Dread Incarnate (Rogue 17) gives one Bloodthirst back on a Short Rest.
  "subclassFeature:bloodthirst|rogue|xphb|scion of the three|frhof|3|frhof": [
    use("bloodthirst", "Bloodthirst", sized("int"), [...onLong, { on: "short", kind: "fixed", amount: 1, fromLevel: 17 }]),
  ],
  // XPHB: Nature Magician. Evergreen Wild Shape beside it has no limit.
  "classFeature:archdruid|druid|xphb|20|xphb": [use("nature-magician", "Nature Magician")],
  // XPHB: the slot recovery, and one cast of a prepared Circle spell. The land changes on a rest, so no spell row owns the cast.
  "subclassFeature:natural recovery|druid|xphb|land|xphb|6|xphb": [
    use("natural-recovery", "Natural Recovery"), use("natural-recovery-free-cast", "Natural Recovery (free Circle spell)"),
  ],
  // DSotDQ pp. 35-36: one 1st-level spell of the current phase. From 6, Waxing and Waning's own free casts replace it.
  "subclassFeature:lunar embodiment|sorcerer|phb|lunar|dsotdq|1|dsotdq": [
    use("lunar-embodiment", "Lunar Embodiment (free phase spell, levels 1–5)", byClass([1, 1], [6, 0])),
  ],
  // XPHB: any prepared spell, so no spell payment holds it.
  "classFeature:divine intervention|cleric|xphb|10|xphb": [use("divine-intervention", "Divine Intervention")],
  // PHB: the stolen spell, one theft per Long Rest.
  "subclassFeature:spell thief|rogue|phb|arcane trickster|phb|17|phb": [use("spell-thief", "Spell Thief")],
  // XGE: "can't capture another one" until a Short or Long Rest.
  // RHW: how often Spirit Guardians can give Half Cover too. Its cast without a slot is a payment of the spell.
  "subclassFeature:empowered channeling|bard|xphb|spirits|rhw|6|rhw": [use("spiritual-manifestation", "Spiritual Manifestation", once, shortOrLong)],
  "subclassFeature:mantle of whispers|bard|phb|whispers|xge|6|xge": [use("mantle-of-whispers", "Mantle of Whispers", once, shortOrLong)],
  "subclassFeature:mantle of majesty|bard|xphb|glamour|xphb|6|xphb": [use("mantle-of-majesty", "Mantle of Majesty")],
  "subclassFeature:mantle of majesty|bard|phb|glamour|xge|6|xge": [use("mantle-of-majesty", "Mantle of Majesty")],
  // PHB: "until you finish a rest".
  "subclassFeature:the third eye|wizard|phb|divination|phb|10|phb": [use("the-third-eye", "The Third Eye", once, shortOrLong)],
  // XPHB: casting a spell with a slot also restores it, by hand.
  "subclassFeature:tides of chaos|sorcerer|xphb|wild magic|xphb|3|xphb": [use("tides-of-chaos", "Tides of Chaos")],
  // TCE p. 63: a soul trinket repeats it, by hand.
  "subclassFeature:ghost walk|rogue|phb|phantom|tce|13|tce": [use("ghost-walk", "Ghost Walk")],
  // WoW p. 13.
  "subclassFeature:runic mastery|death knight|wow|ebon blade|wow|15|wow": [use("runic-mastery", "Runic Mastery")],
  "subclassFeature:aspect of the horsemen|death knight|wow|ebon blade|wow|20|wow": [use("aspect-of-the-horsemen", "Aspect of the Horsemen")],
  // DMG p. 97.
  "subclassFeature:dread lord|paladin|phb|oathbreaker|dmg|20|dmg": [use("dread-lord", "Dread Lord")],
  // DSotDQ: one use of each phase's benefit.
  "subclassFeature:lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq": [
    use("lunar-phenomenon-full-moon", "Lunar Phenomenon (Full Moon)"),
    use("lunar-phenomenon-new-moon", "Lunar Phenomenon (New Moon)"),
    use("lunar-phenomenon-crescent-moon", "Lunar Phenomenon (Crescent Moon)"),
  ],
  // TCE: conjuring the mind, and casting through it.
  "subclassFeature:manifest mind|wizard|phb|scribes|tce|6|tce": [
    use("manifest-mind", "Manifest Mind"), use("manifest-mind-spellcasting", "Manifest Mind Spellcasting", proficiency),
  ],
  // VRGR and TCE: back after 1d4 Long Rests, which no rest rule says, so each is marked by hand.
  "subclassFeature:necrotic husk|warlock|phb|undead|vrgr|10|vrgr": [use("necrotic-husk", "Necrotic Husk", once, [])],
  "subclassFeature:limited wish|warlock|phb|genie|tce|14|tce": [use("limited-wish", "Limited Wish", once, [])],
  // XPHB and TCE: one shared rescue per Long Rest, whoever is saved.
  "optionalFeature:gift of the protectors|xphb": [use("gift-of-the-protectors", "Gift of the Protectors")],
  "optionalFeature:gift of the protectors|tce": [use("gift-of-the-protectors", "Gift of the Protectors")],
  // AU p. 32: the pool rule gives it the raised score's modifier.
  "feat:spell subterfuge|au": [use("spell-subterfuge", "Spell Subterfuge", { kind: "formula", by: "proficiency", factor: 0 })],
  // XGE p. 42.
  "subclassFeature:ethereal step|ranger|phb|horizon walker|xge|7|xge": [use("ethereal-step", "Ethereal Step", once, shortOrLong)],
  // WoW p. 85: no rest gives the use back by itself.
  "feat:arathi heritage|wow": [use("lethargy-resilience", "Lethargy Resilience (back after 1d4 Long Rests)", once,
    [{ on: "manual", kind: "manual", description: "Restore it by hand after 1d4 Long Rests." }])],
  // BGG p. 19: a Strike taken on its own keeps the parent feat's counter. A sheet that took it through the parent has that one.
  ...Object.fromEntries(["cloud", "fire", "frost", "hill", "stone", "storm"].map(giant =>
    [`feat:strike of the giants; ${giant}|bgg`, [use("strike-of-the-giants", "Strike of the Giants", proficiency)]])),
  // XPHB: Quick Ritual, one Ritual spell at its normal casting time.
  "feat:ritual caster|xphb": [use("quick-ritual", "Quick Ritual")],
};

// EFA pp. 43-44 and AU p. 32: what a later feat changes on a counter. The counter stays the earlier feat's.
const POOL_RULES: Readonly<Record<string, PcCatalogPoolRule[]>> = {
  "feat:greater aberrant mark|efa": [{ resourceKey: "aberrant-fortitude", shortRest: true }],
  "feat:greater mark of healing|efa": [{ spell: "Cure Wounds", of: { name: "Mark of Healing", book: "EFA" }, uses: "proficiency" }],
  // The modifier of the score this feat raised, whichever it is now.
  "feat:spell subterfuge|au": [{ resourceKey: "spell-subterfuge", uses: { abilityOf: "ability-1" } }],
};

// Only the printed feature and its subclass below, or class for the Shaman's totem, can exchange uses.
const FIGHTER_USES: Record<string, PcCatalogMetadata["fighterUse"]> = {
  "subclass:arcane archer|fighter|xphb|au": "archer",
  "subclassFeature:magical ammunition|fighter|xphb|arcane archer|au|7|au": "ammunition",
  "subclassFeature:psionic power|fighter|xphb|psi warrior|xphb|3|xphb": "psiDice",
  "subclassFeature:telekinetic movement|fighter|xphb|psi warrior|xphb|3|xphb": "psiUse",
  "subclassFeature:psi-powered leap|fighter|xphb|psi warrior|xphb|7|xphb": "psiUse",
  "subclassFeature:bulwark of force|fighter|xphb|psi warrior|xphb|15|xphb": "psiUse",
  "subclassFeature:telekinetic master|fighter|xphb|psi warrior|xphb|18|xphb": "telekinesis",
  "subclass:psi warrior|fighter|xphb|xphb": "psi",
  "subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce": "psiDiceTce",
  "subclassFeature:telekinetic movement|fighter|phb|psi warrior|tce|3|tce": "psiUseTce",
  "subclassFeature:psi-powered leap|fighter|phb|psi warrior|tce|7|tce": "psiUseTce",
  "subclassFeature:bulwark of force|fighter|phb|psi warrior|tce|15|tce": "psiUseTce",
  "subclassFeature:telekinetic master|fighter|phb|psi warrior|tce|18|tce": "telekinesisTce",
  "subclass:psi warrior|fighter|phb|tce": "psiTce",
  "subclass:psi warrior|fighter|xphb|tce": "psiTce",
  "subclass:soulknife|rogue|xphb|xphb": "soulknife",
  "subclass:soulknife|rogue|wow|wow": "soulknife",
  [SOULKNIFE]: "soulknifeDice",
  "subclassFeature:psychic veil|rogue|xphb|soulknife|xphb|13|xphb": "soulknifeUse",
  "subclassFeature:rend mind|rogue|xphb|soulknife|xphb|17|xphb": "soulknifeUse",
  "subclass:soulknife|rogue|phb|tce": "soulknifeTce",
  "subclass:soulknife|rogue|xphb|tce": "soulknifeTce",
  [SOULKNIFE_TCE]: "soulknifeDiceTce",
  "subclassFeature:psychic veil|rogue|phb|soulknife|tce|13|tce": "soulknifeUseTce",
  "subclassFeature:rend mind|rogue|phb|soulknife|tce|17|tce": "soulknifeUseTce",
  "subclass:battle master|fighter|xphb|xphb": "master",
  "subclass:battle master|warrior|wow|wow": "master",
  "subclassFeature:combat superiority|fighter|xphb|battle master|xphb|3|xphb": "superiority",
  "subclassFeature:know your enemy|fighter|xphb|battle master|xphb|7|xphb": "enemy",
  "subclassFeature:relentless|fighter|xphb|battle master|xphb|15|xphb": "relentless",
  "class:shaman|wow": "shaman",
  "classFeature:totems|barbarian|xphb|3|wow": "totem",
  "subclass:berserker|barbarian|xphb|xphb": "berserker",
  "subclass:berserker|shaman|wow|wow": "berserker",
  "subclassFeature:intimidating presence|barbarian|xphb|berserker|xphb|14|xphb": "intimidating",
  "subclass:zealot|barbarian|xphb|xphb": "zealot",
  "subclassFeature:zealous presence|barbarian|xphb|zealot|xphb|10|xphb": "zealous",
};

const slot = (level: number): PcCatalogUseRestore["price"] => ({ kind: "slot", level });
/** A single level is printed, and no higher one. */
const slotOf = (level: number): PcCatalogUseRestore["price"] => ({ kind: "slot", level, exact: true });
const pact: PcCatalogUseRestore["price"] = { kind: "pact" };
const sorcery = (amount: number): PcCatalogUseRestore["price"] => ({ kind: "points", resourceKey: "sorcery-points", amount });
/** The use comes back and is there for later. */
const restores = (resourceKey: string, price: PcCatalogUseRestore["price"]): PcCatalogUseRestore[] => [{ resourceKey, price }];
/** The price buys the next use alone. */
const again = (resourceKey: string, price: PcCatalogUseRestore["price"], takes?: PcCatalogUseRestore["takes"]): PcCatalogUseRestore[] => [{ resourceKey, price, again: true, ...(takes && { takes }) }];

// A spell slot or points for a spent use, as each book words it. What a class's own controls already sell is not here: Wild Resurgence,
// Moonlight Step, Frozen Haunt, the Drakewarden, the Artificer's companions and cannons, and the Wizard's Illusory Self and Conjurer.
const USE_RESTORES: Readonly<Record<string, PcCatalogUseRestore[]>> = {
  "classFeature:font of inspiration|bard|xphb|5|xphb": restores("bardic-inspiration", slot(1)),
  "subclassFeature:mantle of majesty|bard|xphb|glamour|xphb|6|xphb": restores("mantle-of-majesty", slot(3)),
  "subclassFeature:universal speech|bard|phb|eloquence|tce|6|tce": again("universal-speech", slot(1)),
  "subclassFeature:performance of creation|bard|phb|creation|tce|3|tce": again("performance-of-creation", slot(2), "action"),
  "subclassFeature:animating performance|bard|phb|creation|tce|6|tce": again("animating-performance", slot(3), "action"),

  "subclassFeature:eyes of night|cleric|phb|twilight|tce|1|tce": again("eyes-of-night", slot(1)),
  "subclassFeature:divine foreknowledge|cleric|xphb|knowledge|frhof|17|frhof": restores("divine-foreknowledge", slot(6)),
  "subclassFeature:divine reaper|cleric|xphb|grave|rhw|17|rhw": restores("keeper-of-souls", slot(6)),

  // The Aspect also gives the earlier feature's use back, for a slot of its own level.
  "subclassFeature:aspect of the horsemen|death knight|wow|ebon blade|wow|20|wow": [
    ...restores("aspect-of-the-horsemen", slotOf(5)), { resourceKey: "runic-mastery", price: slotOf(4), during: true },
  ],
  "subclassFeature:avenging angel|paladin|xphb|vengeance|xphb|20|xphb": restores("avenging-angel", slotOf(5)),
  "subclassFeature:elder champion|paladin|xphb|ancients|xphb|20|xphb": restores("elder-champion", slotOf(5)),
  "subclassFeature:holy nimbus|paladin|xphb|devotion|xphb|20|xphb": restores("holy-nimbus", slotOf(5)),
  "subclassFeature:living legend|paladin|xphb|glory|xphb|20|xphb": restores("living-legend", slotOf(5)),
  "subclassFeature:living legend|paladin|phb|glory|tce|20|tce": again("living-legend", slotOf(5)),
  "subclassFeature:mortal bulwark|paladin|phb|watchers|tce|20|tce": again("mortal-bulwark", slotOf(5)),
  "subclassFeature:noble scion|paladin|xphb|noble genies|frhof|20|frhof": restores("noble-scion", slotOf(5)),
  "subclassFeature:holy deliverance|paladin|xphb|holy|wow|20|wow": restores("holy-deliverance", slotOf(5)),

  "subclassFeature:ancient might|ranger|xphb|hollow warden|rhw|15|rhw": restores("persistent-wrath", slot(4)),
  "subclassFeature:aspect of the wyrm|monk|phb|ascendant dragon|ftd|11|ftd": again("aspect-of-the-wyrm", { kind: "points", resourceKey: "ki-points", amount: 3 }),

  "subclassFeature:clockwork cavalcade|sorcerer|xphb|clockwork|xphb|18|xphb": restores("clockwork-cavalcade", sorcery(7)),
  "subclassFeature:clockwork cavalcade|sorcerer|phb|clockwork soul|tce|18|tce": again("clockwork-cavalcade", sorcery(7)),
  "subclassFeature:trance of order|sorcerer|xphb|clockwork|xphb|14|xphb": restores("trance-of-order", sorcery(5)),
  "subclassFeature:trance of order|sorcerer|phb|clockwork soul|tce|14|tce": again("trance-of-order", sorcery(5)),
  "subclassFeature:warping implosion|sorcerer|xphb|aberrant|xphb|18|xphb": restores("warping-implosion", sorcery(5)),
  "subclassFeature:warping implosion|sorcerer|phb|aberrant mind|tce|18|tce": again("warping-implosion", sorcery(5)),
  "subclassFeature:dragon wings|sorcerer|xphb|draconic|xphb|14|xphb": restores("dragon-wings", sorcery(3)),
  "subclassFeature:crown of spellfire|sorcerer|xphb|spellfire|frhof|18|frhof": restores("crown-of-spellfire", sorcery(5)),
  "subclassFeature:umbral form|sorcerer|xphb|shadow|rhw|18|rhw": restores("umbral-form", sorcery(6)),
  "subclassFeature:lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq":
    ["full-moon", "new-moon", "crescent-moon"].flatMap(phase => again(`lunar-phenomenon-${phase}`, sorcery(5))),

  "subclassFeature:clairvoyant combatant|warlock|xphb|great old one|xphb|6|xphb": restores("clairvoyant-combatant", pact),
  "subclassFeature:beguiling defenses|warlock|xphb|archfey|xphb|10|xphb": restores("beguiling-defenses", pact),
  "subclassFeature:hurl through hell|warlock|xphb|fiend|xphb|14|xphb": restores("hurl-through-hell", pact),

  "subclassFeature:manifest mind|wizard|phb|scribes|tce|6|tce": again("manifest-mind", slot(1)),
  "subclassFeature:event horizon|wizard|phb|graviturgy|egw|14|egw": again("event-horizon", slot(3), "action"),
  "feat:strixhaven mascot|scc": again("strixhaven-mascot", slot(2), "action"),
};

/** The features whose use a slot or points give back, for a test that buys each. */
export const USE_RESTORE_KEYS = Object.keys(USE_RESTORES);

// XPHB pp. 153, 155 and PHB p. 108: features that restore expended Pact Magic slots (half rounded up, or all).
const PACT_RECOVERY: Readonly<Record<string, NonNullable<PcCatalogMetadata["pactRecovery"]>>> = {
  "classFeature:magical cunning|warlock|xphb|2|xphb": "half",
  "classFeature:eldritch master|warlock|xphb|20|xphb": "all",
  "classFeature:eldritch master|warlock|phb|20|phb": "all",
};

/** Only the reviewed printing owns a counter. Repeated lineage text and later upgrades grant nothing. */
export function resourceGrants(key: string, metadata: PcCatalogMetadata, entries: unknown, unsupported: (message: string) => void): void {
  if (Object.hasOwn(FIGHTER_USES, key)) metadata.fighterUse = FIGHTER_USES[key];
  if (Object.hasOwn(REVIEWED_USES, key)) metadata.resources = REVIEWED_USES[key].map(entry => ({ ...entry, recovery: entry.recovery.map(rule => ({ ...rule })) }));
  if (Object.hasOwn(USE_RESTORES, key)) metadata.useRestores = structuredClone(USE_RESTORES[key]);
  if (Object.hasOwn(PACT_RECOVERY, key)) metadata.pactRecovery = PACT_RECOVERY[key];
  if (Object.hasOwn(POOL_RULES, key)) metadata.poolRules = structuredClone(POOL_RULES[key]);
  switch (key) {
    case "class:wizard|phb":
    case "class:wizard|xphb":
    // WoW: the Mage is a copy of the XPHB Wizard and takes its Arcane Recovery feature.
    case "class:mage|wow":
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
    // EFA p. 45: the extra slot. The sheet gives it its level and the spells it casts.
    case "feat:potent dragonmark|efa":
      metadata.resources = [use("dragonmark-slot", "Potent Dragonmark slot", once, shortOrLong)];
      metadata.featSpellSlot = { resourceKey: "dragonmark-slot", family: "D" };
      break;
    // FRHoF p. 39, Wish Magic: the one use casts any of the feat's spells, at the level the feat gives.
    case "feat:genie magic|frhof":
      metadata.spellUse = { resourceKey: "wish-magic", castLevelAt: [1, 11, 17] };
      break;
    // FRHoF p. 25: once per Long Rest. `USE_RESTORES` has the points that give it back.
    case "subclassFeature:crown of spellfire|sorcerer|xphb|spellfire|frhof|18|frhof":
      metadata.resources = [counter("crown-of-spellfire", "Crown of Spellfire", once)];
      break;
    case "classFeature:persistent rage|barbarian|xphb|15|xphb":
      metadata.resources = [counter("persistent-rage", "Persistent Rage", once)];
      break;
    case "classFeature:sorcerous restoration|sorcerer|xphb|5|xphb":
      metadata.resources = [counter("sorcerous-restoration", "Sorcerous Restoration", once)];
      break;
    // Font of Magic, XPHB p. 140, prints a lowest Sorcerer level per slot level. PHB p. 99, Flexible Casting, prints none.
    case "classFeature:font of magic|sorcerer|xphb|2|xphb":
      metadata.slotConversion = { resourceKey: "sorcery-points", slot: "create", costs: slotCosts([2, 2], [3, 3], [5, 5], [6, 7], [7, 9]), takes: { slot: "bonus" } };
      break;
    case "classFeature:flexible casting|sorcerer|phb|2|phb":
      metadata.slotConversion = { resourceKey: "sorcery-points", slot: "create", costs: slotCosts([2], [3], [5], [6], [7]), takes: { slot: "bonus", points: "bonus" } };
      break;
    // UA Mystic p. 8, Arcane Dabbler: a slot for 2, 3, 5, 6 or 7 psi points, under the psi limit (5 at Mystic 5, 6 at 7,
    // 7 at 9, from the class table), until it is used or a Long Rest ends.
    case "subclassFeature:arcane dabbler|mystic|uathemysticclass|wu jen|uathemysticclass|6|uathemysticclass":
      metadata.slotConversion = { resourceKey: "psi-points", slot: "create", costs: slotCosts([2], [3], [5], [6, 7], [7, 9]), takes: { slot: "bonus" } };
      break;
    // AU p. 12: Focus brings back an expended slot, never an extra one. When it may stays in the text.
    case "subclassFeature:mystic focus|monk|xphb|mystic arts|au|6|au":
      metadata.slotConversion = { resourceKey: "focus-points", slot: "recover", costs: slotCosts([2, 6], [3, 7], [5, 13], [6, 19]) };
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
      const psi = psionicDice(key, entries);
      if (psi) {
        metadata.resources = [psi.resource];
        metadata.featureDice = psi.dice;
      } else unsupported("Unrecognized Psionic Energy Dice table stays manual.");
      break;
    }
    // The die size stays in the text: a die by class level would print the wrong count for a multiclass character.
    case PSI_WARRIOR_TCE:
    case SOULKNIFE_TCE:
      metadata.resources = [counter("psionic-energy-dice", "Psionic Energy Dice", { kind: "formula", by: "proficiency", factor: 2 })];
      break;
    // PHB p. 84 and XPHB p. 109: five points per Paladin level.
    case "classFeature:lay on hands|paladin|phb|1|phb":
    case "classFeature:lay on hands|paladin|xphb|1|xphb":
      metadata.resources = [counter("lay-on-hands", "Lay on Hands", { kind: "formula", by: "classLevel", factor: 5 })];
      break;
    // XGE p. 54 and XPHB p. 160: d6s equal to 1 plus the Warlock level.
    case "subclassFeature:healing light|warlock|phb|celestial|xge|1|xge":
    case "subclassFeature:healing light|warlock|xphb|celestial|xphb|3|xphb":
      metadata.resources = [counter("healing-light", "Healing Light Dice", { kind: "formula", by: "classLevel", factor: 1, plus: 1 })];
      break;
    // XGE p. 22: d6s equal to the Druid level.
    case "subclassFeature:balm of the summer court|druid|phb|dreams|xge|2|xge":
      metadata.resources = [counter("balm-of-the-summer-court", "Balm of the Summer Court Dice", { kind: "formula", by: "classLevel", factor: 1 })];
      break;
    // XPHB p. 57: four d12s, one more at Barbarian 6, 12 and 17.
    case "subclassFeature:warrior of the gods|barbarian|xphb|zealot|xphb|3|xphb":
      metadata.resources = [counter("warrior-of-the-gods", "Warrior of the Gods Dice",
        { kind: "table", by: "classLevel", table: steps([3, 4], [6, 5], [12, 6], [17, 7]) })];
      break;
    // WoW p. 12: d8s equal to 1 plus the Charisma modifier, at least one.
    case "classFeature:death coil|death knight|wow|1|wow":
      metadata.resources = [counter("death-coil", "Death Coil Dice",
        { kind: "formula", by: "classLevel", factor: 0, plus: 1, ability: "cha", minimum: 1 })];
      break;
    // WoW p. 44. An enhanced drink can outlast another short rest. Only a fresh Dip refills its dice.
    case "subclassFeature:mystic brew|monk|xphb|mystic brews|wow|6|wow":
      metadata.resources = [use("mystic-brew", "Mystic Brew", once, shortOrLong), {
        ...counter("refreshing-dip", "Refreshing Dip Dice", { kind: "formula", by: "classLevel", factor: 0.5, ability: "wis" }),
        recovery: [{ on: "manual", kind: "manual", description: "When you drink a new Refreshing Dip" }],
      }];
      break;
    // XPHB p. 211: ten d10s.
    case "feat:boon of recovery|xphb":
      metadata.resources = [counter("recover-vitality", "Recover Vitality Dice", { kind: "fixed", amount: 10 })];
      break;
    // PHB p. 168 and TCE p. 41: one more d6 superiority die. Its own key, so a Battle Master's maneuvers still find one pool.
    case "feat:martial adept|phb":
    case "optionalFeature:superior technique|tce":
      metadata.resources = [{
        ...key.startsWith("feat:")
          ? counter("martial-adept-die", "Martial Adept Superiority Die", { kind: "fixed", amount: 1 })
          : counter("superior-technique-die", "Superior Technique Superiority Die", { kind: "fixed", amount: 1 }),
        recovery: shortOrLong,
      }];
      break;
    // TCE p. 80: two sorcery points that pay for Metamagic only, so they stay apart from a Sorcerer's points.
    case "feat:metamagic adept|tce":
      metadata.resources = [counter("metamagic-adept-points", "Metamagic Adept Points", { kind: "fixed", amount: 2 })];
      break;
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
    // EFA p. 11 and TCE p. 9: the stored spell works twice Intelligence modifier times, and only storing again refills it.
    case "classFeature:spell-storing item|artificer|efa|11|efa":
    case "classFeature:spell-storing item|artificer|tce|11|tce":
      metadata.resources = [counter("spell-storing-item", "Spell-Storing Item (refills when you store a spell after a Long Rest)",
        { kind: "formula", by: "classLevel", factor: 0, ability: "int", abilityTimes: 2, minimum: 2 })];
      break;
    // EFA p. 13 and TCE p. 14: the elixirs a Long Rest makes. Those made with a spell slot are not counted.
    case "subclassFeature:experimental elixir|artificer|efa|alchemist|efa|3|efa":
    case "subclassFeature:experimental elixir|artificer|tce|alchemist|tce|3|tce":
      metadata.resources = [counter("experimental-elixir", "Experimental Elixirs from a Long Rest (not those made with a spell slot)", {
        kind: "table", by: "classLevel", table: key.includes("|efa|3|") ? steps([3, 2], [5, 3], [9, 4], [15, 5]) : steps([3, 1], [6, 2], [15, 3]),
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
  "classFeature:sneak attack|rogue|phb|1|phb": { owner: "class:rogue|phb", column: "Sneak Attack" },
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

type Vitals = Pick<PcCatalogMetadata, "hitPointBonus" | "armorFormulas" | "changes" | "mediumArmorDexterity" | "sizeByLevel">;
const formulas = (...ids: Array<keyof typeof PC_ARMOR_FORMULAS>): Vitals["armorFormulas"] => ids.map(id => ({ ...PC_ARMOR_FORMULAS[id] }));

const ac = (amount: number, needs?: WornNeed): NonNullable<Vitals["changes"]>[number] => ({ row: { kind: "add", to: "ac", amount, ...(needs && { needs }) } });

/**
 * Maximum HP, armor formulas, additive armor bonuses and size by level (catalog-vitals design §7), by catalog key. Each
 * row names its raw record (file, then name|source or the feature's identity). Only the owner that states a rule
 * carries it: a lineage or subrace that inherits its species' rule (the Goblin PSZ tribes) carries nothing of its own,
 * and a printing's copy (Dwarf WoW `_copy` of Dwarf XPHB) is keyed beside the original. Conditional, temporary,
 * item and other-creature rules stay manual (Circle Forms, Tortle Shell
 * Defense, Undead Thralls, Tenacity, Simic Hybrid Carapace).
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
  // races.json Tortle|MPMM Natural Armor: 17, cannot wear armor, so none replaces it. Tortle|TTP: 17, worn armor confers nothing.
  "species:tortle|mpmm": { armorFormulas: formulas("tortle") },
  "species:tortle|ttp": { armorFormulas: formulas("tortleTtp") },
  // races.json Warforged|EFA, Warforged|ERLW Integrated Protection, Troglodyte|DMG Natural Armor: +1 always.
  "species:warforged|efa": { changes: [ac(1)] },
  "species:warforged|erlw": { changes: [ac(1)] },
  "species:troglodyte|dmg": { changes: [ac(1)] },
  // races.json Lizardfolk|DMG Natural Armor: +3 always. The later MPMM and VGM printings are 13 + DEX without armor.
  "species:lizardfolk|dmg": { changes: [ac(3)] },
  "species:lizardfolk|mpmm": { armorFormulas: formulas("lizardfolk") },
  "species:lizardfolk|vgm": { armorFormulas: formulas("lizardfolk") },
  // races.json Locathah|LR: 12 + DEX, Loxodon|GGR: 12 + CON, each without armor and with a Shield as normal.
  "species:locathah|lr": { armorFormulas: formulas("locathah") },
  "species:loxodon|ggr": { armorFormulas: formulas("loxodon") },
  // races.json Tauren|WoW, the Taunka of its lineages alone: +1 always. The species, which lists all three, carries nothing.
  "lineage:tauren; taunka lineage|tauren|wow|wow": { changes: [ac(1)] },
  // class/class-sidekick.json Improved Defense|Warrior Sidekick|TCE|10: "Armor Class increases by 1".
  "classFeature:improved defense|warrior sidekick|tce|10|tce": { changes: [ac(1)] },
  // feats.json Dragon Hide|XGE: 13 + DEX without armor, Shield allowed.
  "feat:dragon hide|xge": { armorFormulas: formulas("dragonHide") },
  // feats.json Medium Armor Master|XPHB, |PHB: 3 rather than 2 from Dexterity 16 on, which is a cap of 3.
  // feats.json Revenant Blade|ERLW, Dual Wielder|PHB: nothing here knows what the hands hold, so the table says whether it counts.
  "feat:revenant blade|erlw": { changes: [{ row: { kind: "add", to: "ac", amount: 1, when: "with a double-bladed scimitar in both hands" } }] },
  "feat:dual wielder|phb": { changes: [{ row: { kind: "add", to: "ac", amount: 1, when: "with a melee weapon in each hand" } }] },
  "feat:medium armor master|xphb": { mediumArmorDexterity: 3 },
  "feat:medium armor master|phb": { mediumArmorDexterity: 3 },
  // feats.json Defense|XPHB, optionalfeatures.json Defense|PHB (Fighting Style): +1 while wearing armor.
  "feat:defense|xphb": { changes: [ac(1, "armor")] },
  "optionalFeature:defense|phb": { changes: [ac(1, "armor")] },
  // class/class-cleric.json subclassFeature Soul of the Forge|Cleric|PHB|Forge|XGE|6: +1 while wearing heavy armor.
  "subclassFeature:soul of the forge|cleric|phb|forge|xge|6|xge": { changes: [ac(1, "heavyArmor")] },
  // races.json Verdan|AI Size (V): Small, Medium from character level 5.
  "species:verdan|ai": { sizeByLevel: [{ level: 1, size: "small" }, { level: 5, size: "medium" }] },
};

/** The reviewed vitals of one catalog key, copied so no two rows share an object. */
export function vitalGrants(key: string, metadata: PcCatalogMetadata): void {
  const grants = VITAL_GRANTS[key];
  if (!grants) return;
  if (grants.hitPointBonus) metadata.hitPointBonus = { ...grants.hitPointBonus };
  if (grants.armorFormulas) metadata.armorFormulas = grants.armorFormulas.map(entry => ({ ...entry, abilities: [...entry.abilities] }));
  if (grants.changes) metadata.changes = grants.changes.map(({ row }) => ({ row: { ...row } }));
  if (grants.mediumArmorDexterity) metadata.mediumArmorDexterity = grants.mediumArmorDexterity;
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
  // Both Arcane Archers count it under this key. No other class has it.
  if (key.startsWith("optionalFeature:") && Array.isArray(featureType) && featureType.includes("AS") && name === "arcane shot") return [{ resourceKey: "arcane-shot", amount }];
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
