import type { PcCatalogDice, PcCatalogFeatureValue, PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";

/**
 * The dice, save DCs and attack bonuses the books print on a feature, reviewed per record. A plain die by class level is
 * `featureDice`; everything with a count or an addend of its own, a label, a character level or a DC is `featureValues`.
 * A later improvement is a step of the first feature's table, never a second value. A lineage prints its species' traits
 * again, so it takes its species' entry.
 */

type Faces = PcCatalogDice["faces"];
/** Level and number of dice from that level on. */
type Steps = Array<[level: number, count: number]>;
type ValueExtras = Omit<Extract<PcCatalogFeatureValue, { kind: "dice" }>, "kind" | "by" | "steps">;

const dice = (by: "classLevel" | "characterLevel", faces: Faces, steps: Steps, extras: ValueExtras = {}): PcCatalogFeatureValue =>
  ({ kind: "dice", by, steps: steps.map(([level, count]) => ({ level, count, faces })), ...extras });
const byClass = (faces: Faces, steps: Steps, extras?: ValueExtras) => dice("classLevel", faces, steps, extras);
const byCharacter = (faces: Faces, steps: Steps, extras?: ValueExtras) => dice("characterLevel", faces, steps, extras);

const dc = (abilities: PcAbility[], label?: string, from?: number): PcCatalogFeatureValue =>
  ({ kind: "dc", abilities, ...(label ? { label } : {}), ...(from ? { from } : {}) });
/** Where the rule names the spell save DC of the class. */
const spellDc = (ability: PcAbility): PcCatalogFeatureValue => ({ kind: "dc", spell: true, abilities: [ability] });
const attack = (abilities: PcAbility[], label?: string): PcCatalogFeatureValue => ({ kind: "attack", abilities, ...(label ? { label } : {}) });

/** A plain number that grows in steps. */
const numberByClass = (label: string, steps: Array<[level: number, value: number]>): PcCatalogFeatureValue =>
  ({ kind: "number", label, by: "classLevel", steps: steps.map(([level, value]) => ({ level, value })) });

/** A DC by the ability that feat's own increase was answered with. */
const increased = (feat: string, abilities: PcAbility[]): PcCatalogFeatureValue => ({ kind: "dc", abilities, answeredBy: feat });

/** A class-level table from level one. The entries below the first step are filler the reader never shows. */
function table(...steps: Array<[level: number, count: number, faces: Faces]>): PcCatalogDice[] {
  return Array.from({ length: steps[steps.length - 1][0] }, (_, index) => {
    const [, count, faces] = steps.filter(([level]) => level <= index + 1).at(-1) ?? steps[0];
    return { count, faces };
  });
}

const BARDIC_DIE = table([1, 1, 6], [5, 1, 8], [10, 1, 10], [15, 1, 12]);
// TCE pp. 42 and 63: the size alone follows the level. The number of dice is twice the Proficiency Bonus, on the counter.
const PSI_DIE = table([3, 1, 6], [5, 1, 8], [11, 1, 10], [17, 1, 12]);
// Half the Sneak Attack dice for the Rogue level, rounded up.
const WAILS = table([3, 1, 6], [5, 2, 6], [9, 3, 6], [13, 4, 6], [17, 5, 6]);
// Arcane Jolt; Improved Defender (15) doubles it.
const JOLT = table([9, 2, 6], [15, 4, 6]);

const DICE_TABLES: Readonly<Record<string, PcCatalogDice[]>> = {
  "subclassFeature:arcane jolt|artificer|efa|battle smith|efa|9|efa": JOLT,
  "subclassFeature:arcane jolt|artificer|tce|battle smith|tce|9|tce": JOLT,
  "subclassFeature:warrior of the gods|barbarian|xphb|zealot|xphb|3|xphb": table([3, 1, 12]),
  "classFeature:bardic inspiration|bard|phb|1|phb": BARDIC_DIE,
  "classFeature:bardic inspiration|bard|xphb|1|xphb": BARDIC_DIE,
  "subclassFeature:spirits from beyond|bard|xphb|spirits|rhw|3|rhw": BARDIC_DIE,
  "subclassFeature:tales from beyond|bard|phb|spirits|vrgr|3|vrgr": BARDIC_DIE,
  "subclassFeature:moon's inspiration|bard|xphb|moon|frhof|3|frhof": BARDIC_DIE,
  "subclassFeature:combat inspiration|bard|xphb|valor|xphb|3|xphb": BARDIC_DIE,
  "subclassFeature:combat inspiration|bard|phb|valor|phb|3|phb": BARDIC_DIE,
  "subclassFeature:cutting words|bard|phb|lore|phb|3|phb": BARDIC_DIE,
  "subclassFeature:cutting words|bard|xphb|lore|xphb|3|xphb": BARDIC_DIE,
  "subclassFeature:peerless skill|bard|phb|lore|phb|14|phb": BARDIC_DIE,
  "subclassFeature:peerless skill|bard|xphb|lore|xphb|14|xphb": BARDIC_DIE,
  "subclassFeature:mobile flourish|bard|phb|swords|xge|3|xge": BARDIC_DIE,
  "subclassFeature:inspiring movement|bard|xphb|dance|xphb|6|xphb": BARDIC_DIE,
  "subclassFeature:tandem footwork|bard|xphb|dance|xphb|6|xphb": BARDIC_DIE,
  "subclassFeature:mantle of inspiration|bard|xphb|glamour|xphb|3|xphb": BARDIC_DIE,
  "subclassFeature:mote of potential|bard|phb|creation|tce|3|tce": BARDIC_DIE,
  "subclassFeature:unsettling words|bard|phb|eloquence|tce|3|tce": BARDIC_DIE,
  "subclassFeature:infectious inspiration|bard|phb|eloquence|tce|14|tce": BARDIC_DIE,
  "subclassFeature:defensive flourish|bard|phb|swords|xge|3|xge": BARDIC_DIE,
  "subclassFeature:slashing flourish|bard|phb|swords|xge|3|xge": BARDIC_DIE,
  "subclassFeature:psychic blades|bard|phb|whispers|xge|3|xge": table([3, 2, 6], [5, 3, 6], [10, 5, 6], [15, 8, 6]),
  "classFeature:song of rest (d6)|bard|phb|2|phb": table([2, 1, 6], [9, 1, 8], [13, 1, 10], [17, 1, 12]),
  // XPHB pp. 71 and 81, raised to 2d8 by Improved Blessed Strikes (14) and Improved Elemental Fury (15).
  "classFeature:divine strike|cleric|xphb|7|xphb": table([7, 1, 8], [14, 2, 8]),
  "classFeature:primal strike|druid|xphb|7|xphb": table([7, 1, 8], [15, 2, 8]),
  // XPHB p. 158 (Foe Slayer): the Hunter's Mark die, which a WoW Demon Hunter takes too.
  "classFeature:foe slayer|ranger|xphb|20|xphb": table([20, 1, 10]),
  "classFeature:favored foe|ranger|phb|1|tce": table([1, 1, 4], [6, 1, 6], [14, 1, 8]),
  // Stalker's Flurry (11) raises Dreadful Strike, and Foe Slayer (20) the Hunter's Mark die that Superior Hunter's Prey deals.
  "subclassFeature:dread ambusher|ranger|xphb|gloom stalker|xphb|3|xphb": table([3, 2, 6], [11, 2, 8]),
  "subclassFeature:superior hunter's prey|ranger|xphb|hunter|xphb|11|xphb": table([11, 1, 6], [20, 1, 10]),
  "subclassFeature:drake's breath|ranger|phb|drakewarden|ftd|11|ftd": table([11, 8, 6], [15, 10, 6]),
  "subclassFeature:land's aid|druid|xphb|land|xphb|3|xphb": table([3, 2, 6], [10, 3, 6], [14, 4, 6]),
  "subclassFeature:halo of spores|druid|phb|spores|tce|2|tce": table([2, 1, 4], [6, 1, 6], [10, 1, 8], [14, 1, 10]),
  // The cube deals the damage of Halo of Spores, always with the second die of Symbiotic Entity, which it needs.
  "subclassFeature:spreading spores|druid|phb|spores|tce|10|tce": table([10, 2, 8], [14, 2, 10]),
  "subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce": PSI_DIE,
  "subclassFeature:psionic power|rogue|phb|soulknife|tce|3|tce": PSI_DIE,
  "subclassFeature:arcane shot|fighter|xphb|arcane archer|au|3|au": table([3, 1, 6], [10, 1, 8], [15, 1, 10], [18, 1, 12]),
  "subclassFeature:wails from the grave|rogue|xphb|phantom|rhw|3|rhw": WAILS,
  "subclassFeature:wails from the grave|rogue|phb|phantom|tce|3|tce": WAILS,
  // The same dice, for both creatures.
  "subclassFeature:death's friend|rogue|xphb|phantom|rhw|17|rhw": table([17, 5, 6]),
  "subclassFeature:death's friend|rogue|phb|phantom|tce|17|tce": table([17, 5, 6]),
  "classFeature:inspiring help|expert sidekick|tce|11|tce": table([11, 1, 6], [20, 2, 6]),
};

/** A die of one size that grows, with an addend. */
const growing = (steps: Array<[level: number, faces: Faces]>, extras?: ValueExtras): PcCatalogFeatureValue =>
  ({ kind: "dice", by: "classLevel", steps: steps.map(([level, faces]) => ({ level, count: 1, faces })), ...extras });
// The Superiority Die, the Psionic Energy Die and the Arcane Shot Die where a feature deals or gives what they show.
const SUPERIORITY: Array<[number, Faces]> = [[3, 8], [10, 10], [18, 12]];
const psionicStrike = [growing([[3, 6], [5, 8], [11, 10], [17, 12]], { plus: "int" })];
const arrow = [byClass(6, [[3, 2], [18, 4]])];
const arcaneDice = (count: number): PcCatalogFeatureValue =>
  ({ kind: "dice", by: "classLevel", steps: ([[3, 6], [10, 8], [15, 10], [18, 12]] as const).map(([level, faces]) => ({ level, count, faces })) });
const intDc = dc(["int"]), maneuverDc = dc(["str", "dex"]);

const stormNumber = (label: string) => numberByClass(label, [[3, 2], [5, 3], [10, 4], [15, 5], [20, 6]]);
const plusLevel = (level: number) => [byClass(10, [[level, 1]], { plus: "classLevel" })];
const starForm = (level: number) => [byClass(8, [[level, 1], [10, 2]], { plus: "wis" })];
const starArrow = (level: number) => [...starForm(level), attack(["wis"])];
// What a use of a later feature does again stands on its card too, as a use rests on the numbers of its own card.
const starChange = [byClass(8, [[10, 2]], { plus: "wis", label: "Archer and Chalice" }), attack(["wis"], "Archer")];
const seaSpray = (level: number) => [byClass(6, [[level, 1]], { count: "wis" }), spellDc("wis")];
const breath = (faces: Faces, steps: Steps) => [byCharacter(faces, steps, { label: "Breath Weapon" }), dc(["con"], "Breath Weapon")];
const dragonBreath = breath(10, [[1, 1], [5, 2], [11, 3], [17, 4]]);
// MPMM p. 7 and XPHB p. 186: Healing Hands, and Necrotic Shroud from level 3. An MPMM Aasimar chooses one revelation, a
// lineage, so only that lineage holds its save; an XPHB Aasimar chooses at each use.
const healingHands = byCharacter(4, [[1, 1]], { label: "Healing Hands", count: "proficiency" });
const necroticShroud = dc(["cha"], "Necrotic Shroud", 3);
const horns = [dc(["str"], "Hammering Horns")];
const stone = [byCharacter(12, [[1, 1]], { label: "Stone's Endurance", plus: "con" })];
// PHB p. 168 and TCE p. 41: the one die and the maneuvers' DC.
const oneManeuver = [byCharacter(6, [[1, 1]], { label: "Superiority die" }), dc(["str", "dex"], "Maneuver")];
const combatSuperiority = [dc(["str", "dex"], "Maneuver")];

/** EFA pp. 41-45: each Mark's d4, which its Greater Mark makes a d6. */
const MARKS: ReadonlyArray<[mark: string, greater: string, trait: string]> = [
  ["aberrant dragonmark", "greater aberrant mark", "Aberrant Fortitude"],
  ...([["detection", "Deductive Intuition"], ["finding", "Hunter's Intuition"], ["handling", "Wild Intuition"], ["healing", "Medical Intuition"],
    ["hospitality", "Ever Hospitable"], ["making", "Artisan's Intuition"], ["passage", "Intuitive Motion"], ["scribing", "Gifted Scribe"],
    ["sentinel", "Sentinel's Intuition"], ["shadow", "Cunning Intuition"], ["storm", "Windwright's Intuition"], ["warding", "Warder's Intuition"],
  ] as const).map(([name, trait]): [string, string, string] => [`mark of ${name}`, `greater mark of ${name}`, trait]),
];

const VALUES: Readonly<Record<string, PcCatalogFeatureValue[]>> = {
  "subclassFeature:experimental elixir|artificer|efa|alchemist|efa|3|efa": [
    byClass(8, [[3, 2], [9, 3], [15, 4]], { label: "Healing elixir", plus: "int" })],
  "subclassFeature:experimental elixir|artificer|tce|alchemist|tce|3|tce": [byClass(4, [[3, 2]], { label: "Healing elixir", plus: "int" })],
  "subclassFeature:reanimator's skill set|artificer|efa|reanimator|rhw|3|rhw": [byClass(4, [[3, 2], [11, 3], [17, 4]], { label: "Jolt to Life" }), spellDc("int")],
  // Explosive Cannon (9) gives the EFA Protector one more die, and the TCE one only its damage.
  "subclassFeature:eldritch cannon|artificer|efa|artillerist|efa|3|efa": [byClass(8, [[3, 1], [9, 2]], { label: "Protector", plus: "int" }), spellDc("int"), attack(["int"])],
  "subclassFeature:eldritch cannon|artificer|tce|artillerist|tce|3|tce": [byClass(8, [[3, 1]], { label: "Protector", plus: "int" }), spellDc("int"), attack(["int"])],
  "subclassFeature:explosive cannon|artificer|efa|artillerist|efa|9|efa": [spellDc("int"), attack(["int"])],
  "subclassFeature:explosive cannon|artificer|tce|artillerist|tce|9|tce": [spellDc("int"), attack(["int"])],
  "subclassFeature:intimidating presence|barbarian|xphb|berserker|xphb|14|xphb": [dc(["str"])],
  "subclassFeature:intimidating presence|barbarian|phb|berserker|phb|10|phb": [dc(["cha"])],
  // Vitality of the Tree rolls as many d6s as the Rage Damage says.
  "subclassFeature:vitality of the tree|barbarian|xphb|world tree|xphb|3|xphb": [byClass(6, [[3, 2], [9, 3], [16, 4]], { label: "Life-Giving Force" })],
  "subclassFeature:storm aura|barbarian|phb|storm herald|xge|3|xge": [dc(["con"])],
  "subclassFeature:sea|barbarian|phb|storm herald|xge|3|xge": [byClass(6, [[3, 1], [10, 2], [15, 3], [20, 4]]), dc(["con"])],
  "subclassFeature:desert|barbarian|phb|storm herald|xge|3|xge": [stormNumber("Fire damage")],
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|3|xge": [stormNumber("Temporary Hit Points")],
  "subclassFeature:desert|barbarian|phb|storm herald|xge|14|xge": [dc(["con"])],
  "subclassFeature:sea|barbarian|phb|storm herald|xge|14|xge": [dc(["con"])],
  "subclassFeature:tundra|barbarian|phb|storm herald|xge|14|xge": [dc(["con"])],
  "subclassFeature:infectious fury|barbarian|phb|beast|tce|10|tce": [dc(["con"])],
  "subclassFeature:wild surge|barbarian|phb|wild magic|tce|3|tce": [dc(["con"])],
  "subclassFeature:mighty impel|barbarian|phb|giant|bgg|10|bgg": [dc(["str"])],
  "subclassFeature:branches of the tree|barbarian|xphb|world tree|xphb|6|xphb": [dc(["str"])],
  "subclassFeature:raging elements|barbarian|xphb|elements|wow|3|wow": [dc(["con"], "Raging Elements"), attack(["con"], "Icefury")],
  // FTD p. 13: two rolls of the Martial Arts die, three from level 11. The PHB and the XPHB Monk both take it.
  "subclassFeature:breath of the dragon|monk|phb|ascendant dragon|ftd|3|ftd": [
    { kind: "dice", by: "classLevel", facesFrom: "martialArts", steps: [{ level: 3, count: 2 }, { level: 11, count: 3 }] }, dc(["wis"])],
  "classFeature:divine spark|cleric|xphb|2|xphb": [byClass(8, [[2, 1], [7, 2], [13, 3], [18, 4]], { plus: "wis" }), spellDc("wis")],
  "classFeature:turn undead|cleric|xphb|2|xphb": [spellDc("wis")],
  "subclassFeature:channel divinity: radiance of the dawn|cleric|phb|light|phb|2|phb": [spellDc("wis")],
  "subclassFeature:channel divinity: radiance of the dawn|cleric|xphb|light|phb|3|phb": [spellDc("wis")],
  "subclassFeature:radiance of the dawn|cleric|xphb|light|xphb|3|xphb": [spellDc("wis")],
  "subclassFeature:channel divinity: charm animals and plants|cleric|phb|nature|phb|2|phb": [spellDc("wis")],
  "subclassFeature:channel divinity: charm animals and plants|cleric|xphb|nature|phb|3|phb": [spellDc("wis")],
  "subclassFeature:channel divinity: order's demand|cleric|phb|order|tce|2|tce": [spellDc("wis")],
  "subclassFeature:channel divinity: order's demand|cleric|xphb|order|tce|3|tce": [spellDc("wis")],
  "subclassFeature:channel divinity: arcane abjuration|cleric|phb|arcana|scag|2|scag": [spellDc("wis")],
  "subclassFeature:channel divinity: arcane abjuration|cleric|xphb|arcana|scag|3|scag": [spellDc("wis")],
  "subclassFeature:channel divinity: read thoughts|cleric|phb|knowledge|phb|6|phb": [spellDc("wis")],
  "subclassFeature:wrath of the storm|cleric|phb|tempest|phb|1|phb": [spellDc("wis")],
  "subclassFeature:holy bolt|cleric|xphb|discipline|wow|3|wow": [attack(["wis"])],
  "subclassFeature:beguiling magic|bard|xphb|glamour|xphb|3|xphb": [spellDc("cha")],
  "subclassFeature:unbreakable majesty|bard|phb|glamour|xge|14|xge": [spellDc("cha")],
  "subclassFeature:unbreakable majesty|bard|xphb|glamour|xphb|14|xphb": [spellDc("cha")],
  "subclassFeature:beguiling twist|ranger|phb|fey wanderer|tce|7|tce": [spellDc("wis")],
  "subclassFeature:mantle of inspiration|bard|phb|glamour|xge|3|xge": [numberByClass("Temporary HP", [[3, 5], [5, 8], [10, 11], [15, 14]])],
  "subclassFeature:enthralling performance|bard|phb|glamour|xge|3|xge": [spellDc("cha")],
  "subclassFeature:spirits from beyond|bard|xphb|spirits|rhw|3|rhw": [spellDc("cha")],
  "subclassFeature:tales from beyond|bard|phb|spirits|vrgr|3|vrgr": [spellDc("cha"), attack(["cha"])],
  "subclassFeature:mote of potential|bard|phb|creation|tce|3|tce": [spellDc("cha")],
  "subclassFeature:words of terror|bard|phb|whispers|xge|3|xge": [spellDc("cha")],
  "subclassFeature:shadow lore|bard|phb|whispers|xge|14|xge": [spellDc("cha")],
  "subclassFeature:beguiling twist|ranger|xphb|fey wanderer|xphb|7|xphb": [spellDc("wis")],
  "subclassFeature:drake's breath|ranger|phb|drakewarden|ftd|11|ftd": [spellDc("wis")],
  "subclassFeature:magic-user's nemesis|ranger|phb|monster slayer|xge|11|xge": [spellDc("wis")],
  "subclassFeature:gathered swarm|ranger|phb|swarmkeeper|tce|3|tce": [spellDc("wis")],
  "subclassFeature:mighty swarm|ranger|phb|swarmkeeper|tce|11|tce": [spellDc("wis")],
  "subclassFeature:chilling retribution|ranger|xphb|winter walker|frhof|11|frhof": [spellDc("wis")],
  "subclassFeature:wrath of the wild|ranger|xphb|hollow warden|rhw|3|rhw": [spellDc("wis")],
  "subclassFeature:rot and violence|ranger|xphb|hollow warden|rhw|11|rhw": [spellDc("wis")],
  "subclassFeature:stalker's flurry|ranger|xphb|gloom stalker|xphb|11|xphb": [spellDc("wis")],
  "subclassFeature:draconic presence|sorcerer|phb|draconic|phb|18|phb": [spellDc("cha")],
  "subclassFeature:warping implosion|sorcerer|xphb|aberrant|xphb|18|xphb": [spellDc("cha")],
  "subclassFeature:warping implosion|sorcerer|phb|aberrant mind|tce|18|tce": [spellDc("cha")],
  "subclassFeature:lunar phenomenon|sorcerer|phb|lunar|dsotdq|18|dsotdq": [spellDc("cha")],
  "subclassFeature:storm's fury|sorcerer|phb|storm|xge|14|xge": [spellDc("cha")],
  "subclassFeature:fey presence|warlock|phb|archfey|phb|1|phb": [spellDc("cha")],
  "subclassFeature:beguiling defenses|warlock|phb|archfey|phb|10|phb": [spellDc("cha")],
  "subclassFeature:dark delirium|warlock|phb|archfey|phb|14|phb": [spellDc("cha")],
  "subclassFeature:form of dread|warlock|phb|undead|vrgr|1|vrgr": [spellDc("cha")],
  "subclassFeature:form of dread|warlock|xphb|undead|rhw|3|rhw": [spellDc("cha")],
  "subclassFeature:necrotic husk|warlock|xphb|undead|rhw|10|rhw": [spellDc("cha")],
  "optionalFeature:curse of corruption|wow": [spellDc("cha")],
  // TCE p. 72: the tentacle's die doubles at Warlock 10, and it strikes with the spell attack.
  "subclassFeature:tentacle of the deeps|warlock|phb|fathomless|tce|1|tce": [byClass(8, [[1, 1], [10, 2]]), attack(["cha"])],
  "subclassFeature:steps of the fey|warlock|xphb|archfey|xphb|3|xphb": [spellDc("cha")],
  "subclassFeature:misty escape|warlock|xphb|archfey|xphb|6|xphb": [spellDc("cha")],
  "subclassFeature:hurl through hell|warlock|xphb|fiend|xphb|14|xphb": [spellDc("cha")],
  "subclassFeature:clairvoyant combatant|warlock|xphb|great old one|xphb|6|xphb": [spellDc("cha")],
  "classFeature:channel divinity: turn undead|cleric|phb|2|phb": [spellDc("wis")],
  "classFeature:death coil|death knight|wow|1|wow": [byClass(8, [[1, 1]], { count: "cha" }), spellDc("cha")],
  "classFeature:improved death coil|death knight|wow|14|wow": [spellDc("cha")],
  "subclassFeature:runic mastery|death knight|wow|ebon blade|wow|15|wow": [spellDc("cha")],
  // Soul Shatter (15) raises Soul Cleave.
  "subclassFeature:soul cleave|demon hunter|wow|demon hunter|wow|3|wow": [byClass(12, [[3, 1], [15, 2]], { plus: "wis" }), spellDc("wis")],
  "classFeature:sear undead|cleric|xphb|5|xphb": [byClass(8, [[5, 1]], { count: "wis" })],
  "subclassFeature:land's aid|druid|xphb|land|xphb|3|xphb": [spellDc("wis")],
  "subclassFeature:wrath of the sea|druid|xphb|sea|xphb|3|xphb": seaSpray(3),
  "subclassFeature:stormborn|druid|xphb|sea|xphb|10|xphb": seaSpray(10),
  "subclassFeature:oceanic gift|druid|xphb|sea|xphb|14|xphb": seaSpray(14),
  "subclassFeature:archer|druid|xphb|stars|xphb|3|xphb": starArrow(3),
  "subclassFeature:chalice|druid|xphb|stars|xphb|3|xphb": starForm(3),
  "subclassFeature:archer|druid|phb|stars|tce|2|tce": starArrow(2),
  "subclassFeature:chalice|druid|phb|stars|tce|2|tce": starForm(2),
  "subclassFeature:twinkling constellations|druid|xphb|stars|xphb|10|xphb": starChange,
  "subclassFeature:twinkling constellations|druid|phb|stars|tce|10|tce": starChange,
  "subclassFeature:full of stars|druid|xphb|stars|xphb|14|xphb": starChange,
  "subclassFeature:full of stars|druid|phb|stars|tce|14|tce": starChange,
  "subclassFeature:halo of spores|druid|phb|spores|tce|2|tce": [spellDc("wis")],
  "subclassFeature:spreading spores|druid|phb|spores|tce|10|tce": [spellDc("wis")],
  "subclassFeature:summon wildfire spirit|druid|phb|wildfire|tce|2|tce": [spellDc("wis")],
  "subclassFeature:cauterizing flames|druid|phb|wildfire|tce|10|tce": [byClass(10, [[10, 2]], { plus: "wis" })],
  "subclassFeature:hypnotic presence|wizard|xphb|enchanter|au|3|au": [spellDc("int")],
  "subclassFeature:hypnotic gaze|wizard|phb|enchantment|phb|2|phb": [spellDc("int")],
  "subclassFeature:command undead|wizard|phb|necromancy|phb|14|phb": [spellDc("int")],
  "subclassFeature:momentary stasis|wizard|phb|chronurgy|egw|6|egw": [spellDc("int")],
  // The Paladin's Channel Divinity and forms have the spell save DC of the class.
  "classFeature:abjure foes|paladin|xphb|9|xphb": [spellDc("cha")],
  "subclassFeature:turn the unholy|paladin|phb|devotion|phb|3|phb": [spellDc("cha")],
  "subclassFeature:nature's wrath|paladin|xphb|ancients|xphb|3|xphb": [spellDc("cha")],
  "subclassFeature:nature's wrath|paladin|phb|ancients|phb|3|phb": [spellDc("cha")],
  "subclassFeature:turn the faithless|paladin|phb|ancients|phb|3|phb": [spellDc("cha")],
  "subclassFeature:abjure enemy|paladin|phb|vengeance|phb|3|phb": [spellDc("cha")],
  "subclassFeature:avenging angel|paladin|xphb|vengeance|xphb|20|xphb": [spellDc("cha")],
  "subclassFeature:avenging angel|paladin|phb|vengeance|phb|20|phb": [spellDc("cha")],
  "subclassFeature:dao's crush|paladin|xphb|noble genies|frhof|3|frhof": [spellDc("cha")],
  "subclassFeature:marid's surge|paladin|xphb|noble genies|frhof|3|frhof": [spellDc("cha")],
  "subclassFeature:champion challenge|paladin|phb|crown|scag|3|scag": [spellDc("cha")],
  "subclassFeature:abjure the extraplanar|paladin|phb|watchers|tce|3|tce": [spellDc("cha")],
  "subclassFeature:mortal bulwark|paladin|phb|watchers|tce|20|tce": [spellDc("cha")],
  "subclassFeature:conquering presence|paladin|phb|conquest|xge|3|xge": [spellDc("cha")],
  "subclassFeature:control undead|paladin|phb|oathbreaker|dmg|3|dmg": [spellDc("cha")],
  "subclassFeature:dreadful aspect|paladin|phb|oathbreaker|dmg|3|dmg": [spellDc("cha")],
  "subclassFeature:inspiring smite|paladin|xphb|glory|xphb|3|xphb": [byClass(8, [[3, 2]], { plus: "classLevel" })],
  "subclassFeature:inspiring smite|paladin|phb|glory|tce|3|tce": [byClass(8, [[3, 2]], { plus: "classLevel" })],
  "subclassFeature:turn the tide|paladin|phb|crown|scag|3|scag": [byClass(6, [[3, 1]], { plus: "cha" })],
  "subclassFeature:elemental rebuke|paladin|xphb|noble genies|frhof|15|frhof": [byClass(10, [[15, 2]], { plus: "cha" }), spellDc("cha")],
  "subclassFeature:vigilant rebuke|paladin|phb|watchers|tce|15|tce": [byClass(8, [[15, 2]], { plus: "cha" })],
  "subclassFeature:dread lord|paladin|phb|oathbreaker|dmg|20|dmg": [byClass(10, [[20, 3]], { plus: "cha" }), attack(["cha"])],
  // The 2024 printing has its DC with the other Monk rules.
  "classFeature:stunning strike|monk|phb|5|phb": [dc(["wis"])],
  "classFeature:second wind|fighter|xphb|1|xphb": plusLevel(1),
  "classFeature:second wind|fighter|phb|1|phb": plusLevel(1),
  "classFeature:second wind|warrior sidekick|tce|2|tce": plusLevel(2),
  "subclassFeature:combat superiority|fighter|xphb|battle master|xphb|3|xphb": combatSuperiority,
  "subclassFeature:combat superiority|fighter|phb|battle master|phb|3|phb": combatSuperiority,
  "subclassFeature:psionic strike|fighter|xphb|psi warrior|xphb|3|xphb": psionicStrike,
  "subclassFeature:psionic strike|fighter|phb|psi warrior|tce|3|tce": psionicStrike,
  "subclassFeature:group recovery|fighter|xphb|banneret|frhof|3|frhof": [byClass(4, [[3, 1]], { plus: "classLevel" })],
  "subclassFeature:fighting spirit|fighter|phb|samurai|xge|3|xge": [numberByClass("Temporary Hit Points", [[3, 5], [10, 10], [15, 15]])],
  "subclassFeature:reclaim potential|fighter|phb|echo knight|egw|15|egw": [byClass(6, [[15, 2]], { plus: "con" })],
  "optionalFeature:unbroken air|phb": [dc(["wis"])],
  "optionalFeature:water whip|phb": [dc(["wis"])],
  "optionalFeature:trip attack|xphb": [maneuverDc],
  "optionalFeature:trip attack|phb": [maneuverDc],
  "optionalFeature:menacing attack|xphb": [maneuverDc],
  "optionalFeature:menacing attack|phb": [maneuverDc],
  "optionalFeature:goading attack|xphb": [maneuverDc],
  "optionalFeature:goading attack|phb": [maneuverDc],
  "optionalFeature:heroic leap|wow": [growing(SUPERIORITY), maneuverDc],
  "optionalFeature:sweeping attack|xphb": [growing(SUPERIORITY)],
  "optionalFeature:sweeping attack|phb": [growing(SUPERIORITY)],
  "optionalFeature:rally|xphb": [growing(SUPERIORITY)],
  "optionalFeature:rally|phb": [growing(SUPERIORITY, { plus: "cha" })],
  "optionalFeature:fire rune|tce": [dc(["con"])],
  "optionalFeature:stone rune|tce": [dc(["con"])],
  "optionalFeature:banishing arrow|xge": [intDc],
  "optionalFeature:beguiling arrow|xge": [...arrow, intDc],
  "optionalFeature:bursting arrow|xge": arrow,
  "optionalFeature:enfeebling arrow|xge": [...arrow, intDc],
  "optionalFeature:grasping arrow|xge": [...arrow, intDc],
  "optionalFeature:shadow arrow|xge": [...arrow, intDc],
  "optionalFeature:banishing shot|au": [arcaneDice(1), intDc],
  "optionalFeature:beguiling shot|au": [arcaneDice(2), intDc],
  "optionalFeature:bursting shot|au": [arcaneDice(2)],
  "optionalFeature:enfeebling shot|au": [arcaneDice(2), intDc],
  "optionalFeature:grasping shot|au": [arcaneDice(1), intDc],
  "optionalFeature:shadow shot|au": [arcaneDice(1), intDc],
  "subclassFeature:telekinetic thrust|fighter|xphb|psi warrior|xphb|7|xphb": [dc(["int"])],
  "subclassFeature:telekinetic thrust|fighter|phb|psi warrior|tce|7|tce": [dc(["int"])],
  "subclassFeature:rune carver|fighter|phb|rune knight|tce|3|tce": [dc(["con"])],
  "subclassFeature:ferocious charger|fighter|phb|cavalier|xge|15|xge": [dc(["str"])],
  "subclassFeature:arcane shot|fighter|xphb|arcane archer|au|3|au": [dc(["int"], "Arcane Shot")],
  "subclassFeature:arcane shot|fighter|phb|arcane archer|xge|3|xge": [dc(["int"])],
  // UATheMysticClass p. 1: the disciplines' DC and attack, and the psi limit column of the class.
  "classFeature:psionics|mystic|uathemysticclass|1|uathemysticclass": [
    dc(["int"], "Discipline"), attack(["int"], "Discipline"),
    numberByClass("Psi limit", [[1, 2], [3, 3], [5, 5], [7, 6], [9, 7]]),
  ],
  "species:aasimar|xphb": [healingHands, necroticShroud],
  "species:aasimar|mpmm": [healingHands],
  "lineage:aasimar; necrotic shroud|aasimar|mpmm|mpmm": [healingHands, necroticShroud],
  "species:dragonborn|xphb": dragonBreath,
  "species:dragonborn (chromatic)|ftd": dragonBreath,
  "species:dragonborn (gem)|ftd": dragonBreath,
  "species:dragonborn (metallic)|ftd": dragonBreath,
  "species:dragonborn|phb": breath(6, [[1, 2], [6, 3], [11, 4], [16, 5]]),
  "species:earthen|wow": [byCharacter(10, [[1, 1], [5, 2], [11, 3], [17, 4]], { label: "Azerite Surge" }), dc(["con"], "Azerite Surge")],
  "species:forsaken|wow": [byCharacter(4, [[1, 1]], { label: "Touch of the Grave", count: "proficiency" })],
  "species:hadozee|aag": [byCharacter(6, [[1, 1]], { label: "Hadozee Dodge", plus: "proficiency" })],
  "species:goliath|mpmm": stone,
  "species:goliath|vgm": stone,
  "species:kenku|mpmm": [dc(["cha"], "Mimicry")],
  "species:leonin|mot": [dc(["con"], "Daunting Roar")],
  "species:lupin|rhw": [dc(["con"], "Howl")],
  "species:minotaur|mpmm": horns,
  "species:minotaur|ggr": horns,
  "species:minotaur|mot": horns,
  "species:naga|psa": [dc(["con"], "Bite"), dc(["str"], "Constrict")],
  // MTF p. 61: from level 3.
  "lineage:eladrin|elf|phb|mtf": [dc(["cha"], "Fey Step", 3)],
  "feat:agent of order|sato": [{ kind: "dc", abilities: ["int", "wis", "cha"], answeredBy: "Scion of the Outer Planes" }],
  "feat:boon of energy resistance|xphb": [
    byCharacter(12, [[1, 2]], { label: "Energy Redirection", plus: "con" }), dc(["con"], "Energy Redirection")],
  "feat:dragon fear|xge": [dc(["cha"])],
  "classFeature:monk's focus|monk|xphb|2|xphb": [dc(["wis"])],
  "classFeature:ki|monk|phb|2|phb": [dc(["wis"])],
  "subclassFeature:tranquility|monk|phb|open hand|phb|11|phb": [dc(["wis"])],
  "subclassFeature:mystic brew|monk|xphb|mystic brews|wow|6|wow": [
    { kind: "dice", label: "Cinnamon Dragon", by: "classLevel", facesFrom: "martialArts", steps: [{ level: 6, count: 4 }] }, dc(["wis"])],
  "classFeature:cunning strike|rogue|xphb|5|xphb": [dc(["dex"])],
  // Each effect of a Cunning Strike has its own record, and saves against the DC of that feature.
  "classFeature:poison (cost: 1d6)|rogue|xphb|5|xphb": [dc(["dex"])],
  "classFeature:trip (cost: 1d6)|rogue|xphb|5|xphb": [dc(["dex"])],
  "classFeature:daze (cost: 2d6)|rogue|xphb|14|xphb": [dc(["dex"])],
  "classFeature:knock out (cost: 6d6)|rogue|xphb|14|xphb": [dc(["dex"])],
  "classFeature:obscure (cost: 3d6)|rogue|xphb|14|xphb": [dc(["dex"])],
  "subclassFeature:envenom weapons|rogue|xphb|assassin|xphb|13|xphb": [dc(["dex"])],
  "subclassFeature:strike fear|rogue|xphb|scion of the three|frhof|9|frhof": [dc(["dex"])],
  "subclassFeature:panache|rogue|xphb|swashbuckler|wow|9|wow": [dc(["dex"])],
  "subclassFeature:spell thief|rogue|xphb|arcane trickster|xphb|17|xphb": [spellDc("int")],
  "subclassFeature:death strike|rogue|xphb|assassin|xphb|17|xphb": [dc(["dex"])],
  "subclassFeature:death strike|rogue|phb|assassin|phb|17|phb": [dc(["dex"])],
  "subclassFeature:rend mind|rogue|xphb|soulknife|xphb|17|xphb": [dc(["dex"])],
  "subclassFeature:rend mind|rogue|phb|soulknife|tce|17|tce": [dc(["dex"])],
  "subclassFeature:elk|barbarian|phb|totem warrior|phb|14|scag": [byClass(12, [[14, 1]], { plus: "str" }), dc(["str"])],
  "subclassFeature:arcane shot options|fighter|phb|arcane archer|xge|3|xge": [dc(["int"])],
  "feat:actor|xphb": [dc(["cha"])],
  "feat:boon of terror|frhof": [dc(["cha"])],
  "feat:cult of the dragon initiate|frhof": [dc(["wis"])],
  "feat:shield master|xphb": [dc(["str"])],
  "feat:strike of the giants|bgg": [dc(["str", "con"])],
  "feat:strike of the giants; cloud|bgg": [dc(["str", "con"])],
  "feat:strike of the giants; frost|bgg": [dc(["str", "con"])],
  "feat:strike of the giants; hill|bgg": [dc(["str", "con"])],
  "feat:strike of the giants; stone|bgg": [dc(["str", "con"])],
  "feat:strike of the giants; storm|bgg": [dc(["str", "con"])],
  // The ability this feat increased, as answered on the feat itself.
  "feat:ember of the fire giant|bgg": [increased("Ember of the Fire Giant", ["str", "con", "wis"])],
  "feat:fairy trickster|frhof": [increased("Fairy Trickster", ["dex", "cha"])],
  "feat:fury of the frost giant|bgg": [increased("Fury of the Frost Giant", ["str", "con", "wis"])],
  // FRHoF p. 39: the level of the slot the wish is cast with, and the raised ability's save DC.
  "feat:genie magic|frhof": [
    { kind: "number", label: "Wish Magic spell level", by: "characterLevel",
      steps: [{ level: 1, value: 1 }, { level: 11, value: 2 }, { level: 17, value: 3 }] },
    increased("Genie Magic", ["int", "wis", "cha"]),
  ],
  "feat:gift of the gem dragon|ftd": [increased("Gift of the Gem Dragon", ["int", "wis", "cha"])],
  "feat:keenness of the stone giant|bgg": [increased("Keenness of the Stone Giant", ["str", "con", "wis"])],
  "feat:knight of the sword|dsotdq": [increased("Knight of the Sword", ["int", "wis", "cha"])],
  "feat:mythal touched|frhof": [increased("Mythal Touched", ["int", "wis", "cha"])],
  "feat:poisoner|xphb": [increased("Poisoner", ["dex", "int"])],
  "feat:soul of the storm giant|bgg": [increased("Soul of the Storm Giant", ["str", "wis", "cha"])],
  "feat:telekinetic|xphb": [increased("Telekinetic", ["int", "wis", "cha"])],
  "feat:telekinetic|tce": [increased("Telekinetic", ["int", "wis", "cha"])],
  // AU: the familiar's ability is the one Familiar Friend was answered with.
  "feat:elemental familiar|au": [{ kind: "dc", abilities: ["int", "wis", "cha"], answeredBy: "Familiar Friend" }],
  // VGM p. 105: from level 3.
  "lineage:fallen|aasimar|vgm|vgm": [necroticShroud],
  "feat:martial adept|phb": oneManeuver,
  "optionalFeature:superior technique|tce": oneManeuver,
  ...Object.fromEntries(MARKS.flatMap(([mark, greater, trait]): [string, PcCatalogFeatureValue[]][] => [
    [`feat:${mark}|efa`, [byCharacter(4, [[1, 1]], { label: trait })]],
    // EFA p. 43: Greater Mark of Handling prints a save of its own.
    [`feat:${greater}|efa`, [byCharacter(6, [[1, 1]], { label: trait, upgrade: true }), ...greater === "greater mark of handling" ? [dc(["wis"])] : []]],
  ])),
};

/** The record a lineage's traits are reviewed under: its own entry, else its species'. */
export function reviewedKey(reviewed: object, key: string): string {
  if (Object.hasOwn(reviewed, key) || !key.startsWith("lineage:")) return key;
  const [, species, source] = key.split("|");
  return `species:${species}|${source}`;
}

export function featureValueGrants(key: string, metadata: PcCatalogMetadata): void {
  if (Object.hasOwn(DICE_TABLES, key)) metadata.featureDice = DICE_TABLES[key].map(entry => ({ ...entry }));
  const reviewed = reviewedKey(VALUES, key);
  if (Object.hasOwn(VALUES, reviewed)) metadata.featureValues = structuredClone(VALUES[reviewed]);
}

/** Every reviewed record, for the test that each still exists. */
export const FEATURE_VALUE_KEYS: readonly string[] = [...new Set([...Object.keys(DICE_TABLES), ...Object.keys(VALUES)])];
