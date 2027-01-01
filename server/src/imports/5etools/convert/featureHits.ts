import type { HitChange } from "shared/domain/dnd5e/statChange.js";
import { ANY_DAMAGE, extra, growing, HANDS, toHit, WEAPON } from "./effectRules.js";
import { RAGE_DAMAGE } from "./featureUses/barbarian.js";

// What a feature, a feat or a species adds to attacks and damage for as long as somebody has it, by import key. Each row was read
// from the record's own text. What a use puts on somebody for a time stands with that use, in `featureUses/`. An extra that is
// paid for each time has no row, or the price would never be paid. Styles and the rules of a class that the sheet knows in
// code (`pcWeaponRules.ts`, `pcModelWeapons.ts`) are not here.

const MELEE_HIT = ["meleeWeapon", "unarmed"] as const;
const YOUR_TURN = "once on each of your turns", RAGING = "while you rage";
const HOLY = ["necrotic", "radiant"], ELEMENTS = ["cold", "fire", "lightning", "thunder"], ACIDIC = ["acid", ...ELEMENTS], CHROMATIC = ["acid", "cold", "fire", "lightning", "poison"];
const SPELL = ["spell"] as const;
const PROFICIENCY = { of: "proficiency" } as const;
const printed = { printed: true } as const;

const strike = (type?: string | string[]) => [extra(growing("classLevel", [8, "1d8"], [14, "2d8"]), type, { with: WEAPON, when: YOUR_TURN })];
const feyOrFrost = (type: string) => [extra(growing("classLevel", [3, "1d4"], [11, "1d6"]), type, { with: WEAPON, when: "once a turn for each creature" })];
const cantrip = (of: "wis" | "cha", when: string) => [extra({ of }, undefined, { with: SPELL, when })];
const mortality = (when: string) => [extra(growing("classLevel", [1, "1d4"], [11, "1d6"]), "necrotic", { with: ANY_DAMAGE, when })];
const surprise = (when: string) => [extra("2d6", undefined, { when })];
export const wounded = extra("1d8", undefined, { with: WEAPON, when: "once a turn, against a creature that is missing Hit Points" });
const CLERIC_CANTRIP = cantrip("wis", "with a Cleric cantrip"), sneak = [extra(printed, undefined, { with: HANDS, when: "once a turn, with Sneak Attack" })];
const divineFury = (kinds: readonly (typeof HANDS)[number][]) => [extra("1d6", HOLY, { with: kinds, when: `${RAGING}, on the first hit of your turn` }),
  extra({ of: "classLevel", times: 0.5 }, HOLY, { with: kinds, when: `${RAGING}, on the first hit of your turn` })];
const revelation = (type: string) => [extra(PROFICIENCY, type, { with: ANY_DAMAGE, when: "once on each of your turns, while transformed" })];
/** The 2014 revelations of the first book deal the level. */
const older = (type: string) => [extra({ ask: "your level" }, type, { with: ANY_DAMAGE, when: "once on each of your turns, while transformed" })];

export const FEATURE_HITS: Readonly<Record<string, HitChange[]>> = {
  // ── Every hit ──
  "classFeature:radiant strikes|paladin|xphb|11|xphb": [extra("1d8", "radiant", { with: MELEE_HIT })],
  "classFeature:improved divine smite|paladin|phb|11|phb": [extra("1d8", "radiant", { with: ["meleeWeapon"] })],
  "classFeature:runic strikes|death knight|wow|11|wow": [extra("1d8", "necrotic", { with: MELEE_HIT })],

  // ── Once a turn, or while something is so ──
  "classFeature:sneak attack|rogue|phb|1|phb": sneak,
  "classFeature:sneak attack|rogue|xphb|1|xphb": sneak,
  "subclassFeature:assassinate|rogue|xphb|assassin|xphb|3|xphb": [extra({ of: "classLevel" }, undefined, { with: HANDS, when: "with Sneak Attack in the first round" })],
  "classFeature:divine strike|cleric|xphb|7|xphb": [extra(printed, HOLY, { with: WEAPON, when: YOUR_TURN })],
  "classFeature:primal strike|druid|xphb|7|xphb": [extra(printed, ELEMENTS, { with: WEAPON, when: YOUR_TURN })],
  "subclassFeature:divine strike|cleric|phb|death|dmg|8|dmg": strike("necrotic"),
  "subclassFeature:divine strike|cleric|phb|life|phb|8|phb": strike("radiant"),
  "subclassFeature:divine strike|cleric|phb|nature|phb|8|phb": strike(["cold", "fire", "lightning"]),
  "subclassFeature:divine strike|cleric|phb|tempest|phb|8|phb": strike("thunder"),
  "subclassFeature:divine strike|cleric|phb|trickery|phb|8|phb": strike("poison"),
  "subclassFeature:divine strike|cleric|phb|war|phb|8|phb": strike(),
  "subclassFeature:divine strike|cleric|phb|order|tce|8|tce": strike("psychic"),
  "subclassFeature:divine strike|cleric|phb|twilight|tce|8|tce": strike("radiant"),
  "subclassFeature:divine strike|cleric|phb|forge|xge|8|xge": strike("fire"),
  "subclassFeature:circle of mortality|cleric|xphb|grave|rhw|3|rhw": mortality("once a turn, against a creature that is missing Hit Points"),
  "subclassFeature:torment|demon hunter|wow|demon hunter|wow|7|wow": [
    extra("1d8", "fire", { with: [...WEAPON, "meleeSpell", "rangedSpell"],
      when: "once per turn on your Hunter's Mark by weapon or Ranger spell attack. Chaos Strike or Aura of Pain" }),
  ],
  "subclassFeature:dreadful strikes|ranger|phb|fey wanderer|tce|3|tce": feyOrFrost("psychic"),
  "subclassFeature:dreadful strikes|ranger|xphb|fey wanderer|xphb|3|xphb": feyOrFrost("psychic"),
  "subclassFeature:frigid explorer|ranger|xphb|winter walker|frhof|3|frhof": feyOrFrost("cold"),
  "subclassFeature:colossus slayer|ranger|phb|hunter|phb|3|phb": [wounded],
  "subclassFeature:dread ambusher|ranger|phb|gloom stalker|xge|3|xge": [extra("1d8", undefined, { with: WEAPON, when: "with the additional attack of your first turn" })],
  "subclassFeature:ancient might|ranger|xphb|hollow warden|rhw|15|rhw": [extra({ of: "wis" }, undefined, { when: "against a Frightened creature" })],
  "classFeature:foe slayer|ranger|phb|20|phb": [
    toHit({ of: "wis" }, { when: "once on each of your turns, against a favored enemy, if not on the damage" }),
    extra({ of: "wis" }, undefined, { when: "once on each of your turns, against a favored enemy, if not on the attack roll" }),
  ],
  "subclassFeature:divine fury|barbarian|phb|zealot|xge|3|xge": divineFury(WEAPON),
  "subclassFeature:divine fury|barbarian|xphb|zealot|xphb|3|xphb": divineFury(HANDS),
  "subclassFeature:frenzy|barbarian|xphb|berserker|xphb|3|xphb": [extra(growing("classLevel", ...RAGE_DAMAGE.map(([level, count]): [number, string] => [level, `${count}d6`])), undefined,
    { with: HANDS, abilities: ["str"], when: `${RAGING}, on the first hit of your turn after Reckless Attack` })],
  "subclassFeature:giant's havoc|barbarian|phb|giant|bgg|3|bgg": [extra(growing("classLevel", ...RAGE_DAMAGE), undefined, { with: ["rangedWeapon", "meleeWeapon"], abilities: ["str"], when: `${RAGING}, when thrown` })],
  "subclassFeature:elemental cleaver|barbarian|phb|giant|bgg|6|bgg": [extra(growing("classLevel", [6, "1d6"], [14, "2d6"]), ACIDIC, { with: WEAPON, when: `${RAGING}, with the infused weapon` })],
  "subclassFeature:body of the astral self|monk|phb|astral self|tce|11|tce": [extra(growing("classLevel", [11, "1d8"], [17, "1d10"]), undefined, { with: ["unarmed"], when: "once on each of your turns, with the arms" })],
  "subclassFeature:kensei's shot|monk|phb|kensei|xge|3|xge": [extra("1d4", undefined, { with: ["rangedWeapon"], when: "on the turn you take the Bonus Action, with a Kensei weapon" })],
  "subclassFeature:elemental epitome|monk|xphb|elements|xphb|17|xphb": [extra("1d12", undefined, { with: ["unarmed"], when: "once on each of your turns, while attuned" })],
  "subclassFeature:genie's wrath|warlock|phb|genie|tce|1|tce": [extra(PROFICIENCY, ["bludgeoning", "cold", "fire", "thunder"], { when: YOUR_TURN })],
  "subclassFeature:runeforging|death knight|wow|ebon blade|wow|3|wow": [
    extra("1d4", "cold", { with: WEAPON, when: "with the inscribed weapon, on the extra attack of the Light property" }),
    extra({ of: "cha", atLeast: 1 }, "necrotic", { with: WEAPON, when: "with the inscribed Heavy weapon, on the first hit on each creature in a turn" }),
  ],
  "classFeature:coordinated strike|expert sidekick|tce|6|tce": [extra("2d6", undefined, { when: "on the next hit after you help against it" })],
  "optionalFeature:lifedrinker|phb": [extra({ of: "cha", atLeast: 1 }, "necrotic", { with: WEAPON, when: "with your pact weapon" })],
  "optionalFeature:lifedrinker|xphb": [extra("1d6", ["necrotic", "psychic", "radiant"], { with: WEAPON, when: "once a turn, with your pact weapon" })],
  "species:bugbear|mpmm": surprise("against a creature that has not taken a turn yet"),
  "species:bugbear|erlw": surprise("once, against a surprised creature on your first turn"),
  "species:bugbear|vgm": surprise("once, against a surprised creature on your first turn"),
  "lineage:aasimar; necrotic shroud|aasimar|mpmm|mpmm": revelation("necrotic"),
  "lineage:aasimar; radiant consumption|aasimar|mpmm|mpmm": revelation("radiant"),
  "lineage:aasimar; radiant soul|aasimar|mpmm|mpmm": revelation("radiant"),
  "lineage:fallen|aasimar|vgm|vgm": older("necrotic"),
  "lineage:protector|aasimar|vgm|vgm": older("radiant"),
  "lineage:scourge|aasimar|vgm|vgm": older("radiant"),
  "feat:great weapon master|xphb": [extra(PROFICIENCY, undefined, { with: WEAPON, when: "with a Heavy weapon, as part of the Attack action on your turn" })],
  "feat:charger|xphb": [extra("1d8", undefined, { with: MELEE_HIT, reach: "melee", when: "once on each of your turns, after 10 feet straight toward it" })],
  "feat:boon of bloodshed|frhof": [extra(PROFICIENCY, undefined, { when: "once a turn, while Bloodied" })],
  "feat:boon of irresistible offense|xphb": [extra({ ask: "the score that this boon raised" }, undefined, { when: "on a 20" })],
  "feat:fists of fury|wow": [extra({ ask: "1 for each earlier melee hit on it this turn" }, undefined, { with: ["unarmed"] })],
  "feat:gift of the chromatic dragon|ftd": [extra("1d4", CHROMATIC, { with: WEAPON, when: "with the infused weapon" })],

  // ── Damage of spells. What a Druid adds to cantrips the sheet knows in code (`druidSpellHits`). ──
  "classFeature:potent spellcasting|cleric|xphb|7|xphb": CLERIC_CANTRIP,
  "subclassFeature:potent spellcasting|cleric|phb|knowledge|phb|8|phb": CLERIC_CANTRIP,
  "subclassFeature:potent spellcasting|cleric|phb|light|phb|8|phb": CLERIC_CANTRIP,
  "subclassFeature:potent spellcasting|cleric|phb|arcana|scag|8|scag": CLERIC_CANTRIP,
  "subclassFeature:potent spellcasting|cleric|phb|peace|tce|8|tce": CLERIC_CANTRIP,
  "subclassFeature:potent spellcasting|cleric|phb|grave|xge|8|xge": CLERIC_CANTRIP,
  "classFeature:potent cantrips|spellcaster sidekick|tce|6|tce": [extra({ ask: "your spellcasting modifier" }, undefined, { with: SPELL, when: "with a cantrip" })],
  "classFeature:empowered spells|spellcaster sidekick|tce|14|tce": [extra({ ask: "your spellcasting modifier" }, undefined, { with: SPELL, when: "with a slot, in the chosen school" })],
  "optionalFeature:agonizing blast|phb": cantrip("cha", "with Eldritch Blast"),
  "optionalFeature:agonizing blast|xphb": cantrip("cha", "with the chosen cantrip"),
  "subclassFeature:elemental affinity|sorcerer|phb|draconic|phb|6|phb": cantrip("cha", "on one damage roll of your ancestry's type"),
  "subclassFeature:elemental affinity|sorcerer|xphb|draconic|xphb|6|xphb": cantrip("cha", "on one damage roll of the chosen type"),
  "subclassFeature:radiant soul|warlock|phb|celestial|xge|6|xge": [extra({ of: "cha" }, undefined, { with: SPELL, when: "on one Radiant or Fire damage roll, against one target" })],
  "subclassFeature:radiant soul|warlock|xphb|celestial|xphb|6|xphb": [extra({ of: "cha" }, undefined, { with: SPELL, when: "once a turn, with Radiant or Fire damage, against one target" })],
  "subclassFeature:empowered evocation|wizard|phb|evocation|phb|10|phb": [extra({ of: "int" }, undefined, { with: SPELL, when: "on one damage roll of a Wizard Evocation" })],
  "subclassFeature:empowered evocation|wizard|xphb|evoker|xphb|10|xphb": [extra({ of: "int" }, undefined, { with: SPELL, when: "on one damage roll of a Wizard Evocation" })],
  "subclassFeature:arcane firearm|artificer|efa|artillerist|efa|5|efa": [extra("1d8", undefined, { with: SPELL, when: "on one damage roll, cast through the firearm" })],
  "subclassFeature:arcane firearm|artificer|tce|artillerist|tce|5|tce": [extra("1d8", undefined, { with: SPELL, when: "on one damage roll, cast through the firearm" })],
  "subclassFeature:alchemical savant|artificer|tce|alchemist|tce|5|tce": [extra({ of: "int", atLeast: 1 }, undefined, { with: SPELL, when: "on one Acid, Fire, Necrotic or Poison roll, cast through Alchemist's Supplies" })],
  "subclassFeature:enhanced bond|druid|phb|wildfire|tce|6|tce": [extra("1d8", undefined, { with: SPELL, when: "on one damage roll of a spell that deals Fire damage, while your wildfire spirit is summoned" })],
  "subclassFeature:guided precision|artificer|efa|cartographer|efa|5|efa": [extra({ of: "int" }, undefined, { with: ANY_DAMAGE, when: "once a turn, with a Cartographer spell or against a creature in your Faerie Fire" })],
  "subclassFeature:strange modifications|artificer|efa|reanimator|rhw|5|rhw": [extra({ of: "int" }, undefined, { with: SPELL, when: "once a turn, with an Evocation or Necromancy near your companion" })],
  "feat:arcane overload|au": [extra(PROFICIENCY, undefined, { with: SPELL, when: "on one damage roll of an Evocation" })],
};
