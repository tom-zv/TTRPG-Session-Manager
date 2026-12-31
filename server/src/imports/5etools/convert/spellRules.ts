import { isDeepStrictEqual } from "node:util";
import { spellEffectPreset } from "shared/domain/dnd5e/spellEffect.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { Amount, CastAbility, CastResult, CastStep, CastTargets, Moment, SpellCast, SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import { impose, manual, minutes, next, remind, repeat, whileConcentrating } from "../encounterEffects/spellVariants.js";
import { asString } from "./primitives.js";
import { deriveSpellCast } from "./spell-cast.js";

/**
 * Everything special about one revised spell: the effect it leaves, written out from its rules text, and the steps the
 * derivation reads wrong. Dice, saves and slot rules that a step already says stay out of the reminders.
 */
export interface SpellRule {
  effect?: Omit<SpellEffect, "variants" | "bySlot">;
  /** The key of each comes from its name. */
  variants?: { name: string; rules: NonNullable<SpellEffect["variants"]>[number]["rules"] }[];
  bySlot?: SpellEffect["bySlot"];
  /** Only for the copy in the Effect Library, which knows no spell. The spell's own field decides. */
  concentration?: true;
  steps?: Correction;
}

interface Correction {
  page: number;
  /** What the import derives from the pinned record. Anything else means that the text or the reading changed, and stays. */
  from: CastStep[];
  to: CastStep[];
}

type Creatures = Extract<CastTargets, { who: "creatures" }>;

const creatures = (count: number | null, perLevel?: number): Creatures =>
  ({ who: "creatures", count: count === null ? null : { base: count, ...(perLevel ? { perLevel } : {}) } });
const only = (targets: Creatures, ...creatureTypes: string[]): Creatures => ({ ...targets, creatureTypes });
const humanoids = (count: number | null) => only(creatures(count), "humanoid");
const OUTSIDERS = ["celestial", "elemental", "fey", "fiend", "undead"];
const area = creatures(null);
const dice = (base: number, sides: number, perLevel?: number): Amount => ({ dice: { base, sides, ...(perLevel ? { perLevel } : {}) } });
const always = (targets: CastTargets, ...results: CastResult[]): CastStep => ({ targets, test: null, results });
const save = (targets: CastTargets, ability: CastAbility, ...results: CastResult[]): CastStep => ({ targets, test: { kind: "save", ability }, results });
const attack = (reach: "melee" | "ranged", ...results: CastResult[]): CastStep => ({ targets: creatures(1), test: { kind: "attack", reach }, results });
const damage = (on: CastResult["on"], amount: Amount, ...damageTypes: string[]): CastResult => ({ on, kind: "damage", damageTypes, amount });
const halved = (amount: Amount, ...damageTypes: string[]): CastResult => ({ on: "landed", kind: "damage", damageTypes, amount, half: true });
const effect = (on: CastResult["on"], variant?: string): CastResult => ({ on, kind: "effect", ...(variant ? { variant } : {}) });
const on = (when: Moment[], step: CastStep): CastStep => ({ when, ...step });
/** The caster keeps the spell going. */
const held = always({ who: "self" }, effect("always"));
const affected: CastTargets = { who: "affected" };
/** A later save that ends it. */
const released: CastResult = { on: "resisted", kind: "end" };

/** By printed name. A spell without a row leaves only what its text says. */
export const SPELL_RULES: Record<string, SpellRule> = {
  "Aid": {
    steps: {
      page: 239,
      from: [always(creatures(3), effect("always"))],
      to: [always(creatures(3), { on: "always", kind: "heal", amount: { flat: { base: 5, perLevel: 5 } } }, effect("always"))],
    },
    effect: { duration: minutes(480), ...remind("Raises the Hit Point maximum by the same amount. Reverse at expiry.") },
  },
  "Alarm": {
    effect: { duration: minutes(480), ...remind("Record the perimeter, exempt creatures and alert method.") },
    variants: [
      { name: "Audible Alarm", rules: { ...remind("A touch or entry by a creature that isn't exempt rings a handbell for 10 seconds, heard within 60 feet of the ward.") } },
      { name: "Mental Alarm", rules: { ...remind("A touch or entry by a creature that isn't exempt pings the caster within 1 mile of the ward and wakes them if asleep.") } },
    ],
  },
  "Alter Self": {
    concentration: true,
    effect: { duration: minutes(60) },
    variants: [
      { name: "Aquatic Adaptation", rules: { ...remind("Breathes underwater and has a Swim Speed equal to Speed. A Magic action switches option.") } },
      { name: "Change Appearance", rules: { ...remind("Record the new appearance. A Magic action changes it again or switches option.") } },
      { name: "Natural Weapons", rules: { ...remind("Unarmed Strikes with the growth deal 1d6 damage (claws Slashing, fangs or horns Piercing, hooves Bludgeoning) and use the spellcasting ability for attack and damage. A Magic action switches option.") } },
    ],
  },
  "Animal Friendship": {
    effect: { duration: minutes(1440), ...impose("charmed"), ...remind("End for a recipient harmed by the caster or allies.") },
  },
  "Animal Messenger": {
    effect: { duration: minutes(1440), ...remind("Record delivery.") },
    bySlot: [{ from: 3, duration: minutes(4320) }, { from: 4, duration: minutes(7200) }, { from: 5, duration: minutes(10080) }, { from: 6, duration: minutes(12960) }, { from: 7, duration: minutes(15840) }, { from: 8, duration: minutes(18720) }, { from: 9, duration: minutes(21600) }],
  },
  "Animal Shapes": {
    effect: { duration: minutes(1440), ...remind("The Temporary HP are granted once, never again on a later transformation, and clear when the spell ends. Each target can revert as a Bonus Action, which ends it for that target only. Transformed targets can't cast spells or use their equipment. A Magic action on later turns transforms them again.") },
  },
  "Animate Dead": {
    effect: { duration: minutes(1440), ...remind("Raise one servant, or renew control of up to four before their 24 hours end, plus two per slot level above 3. A Bonus Action commands them within 60 feet. Without orders they Dodge.") },
  },
  "Animate Objects": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Bonus Action commands the objects within 500 feet. At 0 HP an object reverts and takes the excess damage. Slam damage rises per slot level above 5 by 1d4 (Medium or smaller), 1d6 (Large) or 1d12 (Huge).") },
  },
  "Antilife Shell": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("A 10-foot Emanation: creatures other than Constructs and Undead can't pass or reach through, though spells and Ranged or Reach weapons can. The spell ends if your movement forces an affected creature through.") },
  },
  "Antimagic Field": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Inside the 10-foot Emanation spells and magic don't work. Suppressed effects keep using up their duration, so restore only what hasn't expired. Effects cast by an Artifact or deity are unaffected.") },
  },
  "Antipathy/Sympathy": {
    // Those who come near make the save, not the target.
    steps: {
      page: 242,
      from: [save(creatures(1), "wis", effect("landed"))],
      to: [always(creatures(1), effect("always")), on(["enters"], save(area, "wis", effect("landed"), effect("resisted", "ending-the-effect")))],
    },
    effect: { duration: minutes(14400), ...remind("Creatures of the chosen kind are tested on coming within 120 feet of the target.") },
    variants: [
      { name: "Antipathy", rules: { duration: manual, ...impose("frightened"), ...remind("Uses its movement to get as far from the target as possible by the safest route. Ending its turn more than 120 feet away, it makes a Wisdom save; success ends the effect with 1 minute of immunity. Ends with the spell.") } },
      { name: "Ending the Effect", rules: { duration: minutes(1), ...remind("Saved: immune to this target for 1 minute, then it can be affected again.") } },
      { name: "Sympathy", rules: { duration: manual, ...impose("charmed"), ...remind("Uses its movement to get as close as possible by the safest route and can't willingly leave once within 5 feet. It can make a Wisdom save when the target damages it, and makes one on ending its turn more than 120 feet away. Success ends the effect with 1 minute of immunity. Ends with the spell.") } },
    ],
  },
  "Arcane Eye": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Move the invisible sensor separately. Its caster remains visible.") },
  },
  "Arcane Gate": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("The portals block sight and work only from their open sides. A Bonus Action changes the facing.") },
  },
  "Arcane Lock": {
    effect: { duration: manual, ...remind("Record who can open it and any password until dispelled. The password spoken within 5 feet unlocks it for 1 minute.") },
  },
  "Armor of Agathys": {
    effect: { duration: minutes(60), ...remind("A creature hitting with a melee attack roll takes the Cold damage. Ends when no Temporary HP remain.") },
  },
  "Arms of Hadar": {
    effect: { duration: next("target", "start"), ...remind("No reactions.") },
  },
  "Astral Projection": {
    // The caster travels too.
    steps: {
      page: 243,
      from: [held, always(creatures(9), effect("always", "resting-body"))],
      to: [always({ who: "self" }, effect("always", "resting-body")), always(creatures(8), effect("always", "resting-body"))],
    },
    effect: { duration: manual, ...remind("Track each sleeping body apart from its astral form. Either dropping to 0 HP ends the spell for that traveler, a Magic action by the caster ends it for all, and a cut silver cord kills both.") },
    variants: [
      { name: "Resting body", rules: { ...impose("unconscious"), ...remind("Clear when the traveler returns: body or astral form at 0 HP, or the caster dismisses the spell.") } },
    ],
  },
  "Augury": {
    effect: { duration: manual, ...remind("Count this caster's uses of this spell. Each cast after the first adds 25% to the risk of no answer. Reset after a long rest.") },
  },
  "Aura of Life": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("You and allies within 30 feet have Resistance to Necrotic damage and can't have Hit Point maximums reduced. An ally with 0 HP starting its turn there is healed.") },
  },
  "Aura of Purity": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("You and allies within 30 feet have Resistance to Poison damage and Advantage on saves to avoid or end Blinded, Charmed, Deafened, Frightened, Paralyzed, Poisoned or Stunned.") },
  },
  "Aura of Vitality": {
    steps: {
      page: 244,
      from: [held, on(["casterTurnStart"], always(creatures(1), { on: "always", kind: "heal", amount: { dice: { base: 2, sides: 6 } } }))],
      to: [held, on(["cast", "casterTurnStart"], always(creatures(1), { on: "always", kind: "heal", amount: dice(2, 6) }))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("On casting and at the start of each of your turns, you can heal one creature within 30 feet.") },
  },
  "Awaken": {
    effect: { duration: minutes(43200), ...impose("charmed"), ...remind("The charm ends early only if you or your allies damage the target.") },
  },
  "Bane": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Subtract 1d4 from attack rolls and saves.") },
  },
  "Banishing Smite": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("incapacitated"), ...remind("The save is only for a target left with 50 HP or fewer. It returns when this ends.") },
  },
  "Banishment": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("incapacitated"), ...remind("An Aberration, Celestial, Elemental, Fey or Fiend kept away the full minute doesn't return and goes to a plane of its type; anyone else returns.") },
  },
  "Barkskin": {
    effect: { duration: minutes(60), ...remind("AC is 17 if it would be lower.") },
  },
  "Beacon of Hope": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Maximize healing and check Wisdom and death saves.") },
  },
  "Beast Sense": {
    concentration: true,
    effect: { duration: minutes(60) },
  },
  "Befuddlement": {
    steps: {
      page: 245,
      from: [save(creatures(1), "int", halved(dice(10, 12), "psychic"), effect("landed"))],
      to: [
        save(creatures(1), "int", halved(dice(10, 12), "psychic"), effect("landed")),
        on(["trigger"], save(affected, "int", released)),
      ],
    },
    effect: { duration: manual, ...remind("Can't cast spells or take the Magic action. Repeat the Intelligence save every 30 days, ending on success. Greater Restoration, Heal or Wish also ends it.") },
  },
  "Bestow Curse": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Record the curse and its ability.") },
    variants: [
      { name: "Ability penalty", rules: { ...remind("Disadvantage on checks and saves with the chosen ability.") } },
      { name: "Attack penalty", rules: { ...remind("Disadvantage on attack rolls against the caster.") } },
      { name: "Compelled dodge", rules: { ...repeat("wis", "start", "manual", "manual"), ...remind("In combat, on a failed save it must take the Dodge action this turn. The curse continues either way.", "start") } },
      { name: "Extra necrotic damage", rules: { ...remind("Takes an extra 1d8 Necrotic damage when the caster damages it with an attack roll or spell.") } },
    ],
    bySlot: [{ from: 4, duration: minutes(10) }, { from: 5, duration: minutes(480), concentration: false }, { from: 7, duration: minutes(1440), concentration: false }, { from: 9, duration: manual, concentration: false }],
  },
  "Bigby's Hand": {
    // The fist. The other three hands stay with the table.
    steps: {
      page: 246,
      from: [held],
      to: [held, on(["cast", "bonusAction"], attack("melee", damage("landed", dice(5, 8, 2), "force")))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("The hand has AC 20 and HP equal to your Hit Point maximum; the spell ends at 0. A Bonus Action moves it up to 60 feet and uses one maneuver.") },
    variants: [
      { name: "Grasping Hand", rules: { ...impose("grappled"), ...remind("Escape DC is the caster's spell save DC. A Bonus Action crushes for 4d6 plus spellcasting modifier Bludgeoning, +2d6 per slot level above 5.") } },
      { name: "Interposing Hand", rules: { ...remind("Half Cover against attacks and effects from or through the hand. Its space is Difficult Terrain for enemies.") } },
    ],
  },
  "Blade Barrier": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("The wall gives Three-Quarters Cover and is Difficult Terrain. A creature is tested at most once per turn.") },
  },
  "Blade Ward": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Subtract d4 from incoming attacks.") },
  },
  "Bless": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Add 1d4 to attack rolls and saves.") },
  },
  "Blinding Smite": {
    effect: { duration: minutes(1), ...impose("blinded"), ...repeat("con") },
  },
  "Blindness/Deafness": {
    effect: { duration: minutes(1), ...repeat("con"), ...remind("Choose sight or hearing loss before applying.") },
    variants: [
      { name: "Blinded", rules: { ...impose("blinded") } },
      { name: "Deafened", rules: { ...impose("deafened") } },
    ],
  },
  "Blink": {
    effect: { duration: minutes(1), ...remind("Roll 1d6 at the end of each turn. On 4-6 the caster is in the Ethereal Plane until the start of their next turn or the spell ends, then returns within 10 feet of the space left.") },
  },
  "Blur": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Check attacker senses before applying disadvantage.") },
  },
  "Call Lightning": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("A Magic action calls another bolt within 5 feet of the point. It deals 1d10 more if the spell took over a storm.") },
  },
  "Calm Emotions": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Choose immunity to charm and fear or indifference for each creature that fails.") },
    variants: [
      { name: "Suppress charm and fear", rules: { ...remind("Immune to Charmed and Frightened. Existing ones are suppressed and resume if still running when this ends.") } },
      { name: "Indifference", rules: { ...remind("Indifferent toward the chosen creatures. Ends if the target takes damage or sees its allies take damage.") } },
    ],
  },
  "Chain Lightning": {
    // The first target and three more.
    steps: {
      page: 249,
      from: [save(creatures(1), "dex", halved(dice(10, 8), "lightning"))],
      to: [save(creatures(4, 1), "dex", halved(dice(10, 8), "lightning"))],
    },
  },
  "Charm Monster": {
    effect: { duration: minutes(60), ...impose("charmed"), ...remind("Friendly to the caster. Ends for a recipient the caster or allies damage. It then knows it was charmed.") },
  },
  "Charm Person": {
    effect: { duration: minutes(60), ...impose("charmed"), ...remind("Friendly to the caster. Ends for a recipient the caster or allies damage. It then knows it was charmed.") },
  },
  "Chill Touch": {
    effect: { duration: next("source", "end"), ...remind("Block healing.") },
  },
  "Circle of Power": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("You and allies within 30 feet have Advantage on saves against spells and magical effects, and take no damage on a successful save that would halve it.") },
  },
  "Clairvoyance": {
    concentration: true,
    effect: { duration: minutes(10) },
    variants: [
      { name: "Hearing", rules: { ...remind("Listen through the sensor.") } },
      { name: "Seeing", rules: { ...remind("Watch through the sensor.") } },
    ],
  },
  "Clone": {
    steps: {
      page: 251,
      from: [held],
      to: [always(creatures(1), effect("always"))],
    },
    effect: { duration: manual, ...remind("Record maturation after 120 days and check vessel on death.") },
  },
  "Cloud of Daggers": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A creature takes the damage at most once per turn, also when the Cube moves onto it. A Magic action moves it up to 30 feet.") },
  },
  "Cloudkill": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Heavily Obscured. A creature is tested at most once per turn, also when it moves onto them. It moves 10 feet away at the start of your turns. Strong wind ends the spell.") },
  },
  "Color Spray": {
    effect: { duration: next("source", "end"), ...impose("blinded") },
  },
  "Command": {
    effect: { duration: next("target", "end"), ...remind("Resolve on the next turn. Apply prone during Grovel only.") },
    variants: [
      { name: "Approach", rules: { ...remind("Moves toward the caster by the shortest route and ends its turn within 5 feet of them.") } },
      { name: "Drop", rules: { ...remind("Drops whatever it is holding and ends its turn.") } },
      { name: "Flee", rules: { ...remind("Spends the turn moving away by the fastest means.") } },
      { name: "Grovel", rules: { ...remind("Apply prone on the ordered turn and retain until standing, then end the turn.") } },
      { name: "Halt", rules: { ...remind("Doesn't move and takes no action or Bonus Action on the ordered turn.") } },
    ],
  },
  "Commune": {
    effect: { duration: minutes(1), ...remind("Ask up to three yes-or-no questions. Count this caster's uses of this spell. Each cast after the first adds 25% to the risk of no answer. Reset after a long rest.") },
  },
  "Compelled Duel": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Disadvantage attacking anyone but the caster and can't willingly move more than 30 feet from them. Ends if the caster makes an attack roll against another creature, casts a spell on another enemy or ends a turn more than 30 feet away, or an ally damages the target.") },
  },
  "Comprehend Languages": {
    effect: { duration: minutes(60) },
  },
  "Compulsion": {
    steps: {
      page: 252,
      from: [save(area, "wis", effect("landed"))],
      to: [save(area, "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Choose direction and repeat Wisdom save after compelled movement.") },
  },
  "Confusion": {
    concentration: true,
    effect: { duration: minutes(1), ...repeat("wis"), reminders: [
      { context: "active", text: "No Bonus Actions or Reactions." },
      { context: "start", text: "Roll 1d10: 1, move in a random direction (1d4) with no action; 2-6, no movement or action; 7-8, one melee attack on a random creature in reach without moving; 9-10, act freely. The area radius grows 5 feet per slot level above 4." },
    ] },
  },
  "Conjure Animals": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("At most once per turn, when the pack moves within 10 feet of a creature you see, or one enters that range or ends a turn there, you can force the save. You have Advantage on Strength saves within 5 feet of it and, when you move on your turn, can move it up to 30 feet to an unoccupied space you can see.") },
  },
  "Conjure Celestial": {
    // One of the two for each creature.
    steps: {
      page: 254,
      from: [held],
      to: [
        held,
        on(["cast", "enters", "targetTurnEnd"], always(area, { on: "always", kind: "heal", amount: { ...dice(4, 12, 1), modifier: true } })),
        on(["cast", "enters", "targetTurnEnd"], save(area, "dex", halved(dice(6, 12, 1), "radiant"))),
      ],
    },
    concentration: true,
    effect: { duration: minutes(10), ...remind("For each creature you see in the Cylinder choose healing or damage, at most once per turn. When you move on your turn, you can move it up to 30 feet, and moving onto a creature counts.") },
  },
  "Conjure Elemental": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Choose an element: air Lightning, earth Thunder, fire Fire, water Cold. While the spirit restrains no one, you can force the save when a creature you see enters its space or starts a turn within 5 feet.") },
    variants: [
      { name: "Air", rules: { ...remind("Lightning damage.") } },
      { name: "Earth", rules: { ...remind("Thunder damage.") } },
      { name: "Fire", rules: { ...remind("Fire damage.") } },
      { name: "Water", rules: { ...remind("Cold damage.") } },
      { name: "Captured", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...repeat("dex", "start"), ...remind("A failed repeat deals damage of the spirit's type. Success frees the target.") } },
    ],
  },
  "Conjure Fey": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("A Bonus Action on later turns teleports the spirit up to 30 feet and attacks within 5 feet of it.") },
    variants: [
      { name: "Spirit fear", rules: { duration: next("source", "start"), concentration: false, ...impose("frightened"), ...remind("Frightened of both the caster and the spirit.") } },
    ],
  },
  "Conjure Minor Elementals": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Every attack of yours that hits a creature within 15 feet deals an extra 2d8 (+1d8 per slot level above 4) Acid, Cold, Fire or Lightning, chosen per attack. The ground there is Difficult Terrain for your enemies.") },
  },
  "Conjure Woodland Beings": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("At most once per turn, when the 10-foot Emanation moves onto a creature you see, or one enters it or ends a turn there, you can force the save. You can Disengage as a Bonus Action.") },
  },
  "Contact Other Plane": {
    // The questions follow only on a success.
    steps: {
      page: 255,
      from: [held, save({ who: "self" }, "int", damage("landed", dice(6, 6), "psychic"), effect("landed", "failed-contact"))],
      to: [save({ who: "self" }, "int", damage("landed", dice(6, 6), "psychic"), effect("landed", "failed-contact"), effect("resisted"))],
    },
    effect: { duration: minutes(1), ...remind("The save is against DC 15. Success allows five questions within the minute.") },
    variants: [
      { name: "Failed contact", rules: { duration: manual, ...impose("incapacitated"), ...remind("Incapacitated until a Long Rest ends or Greater Restoration.") } },
    ],
  },
  "Contagion": {
    effect: { duration: minutes(10080), ...impose("poisoned"), ...repeat("con", "end", "manual", "manual"), ...remind("Choose an ability; Disadvantage on its saves while Poisoned. Three successes end the spell, three failures keep it for 7 days. Any effect that would end Poisoned needs a successful Constitution save.") },
    variants: [
      { name: "Persistent poison", rules: { saves: [], ...remind("Three failures: stop rolling. Disadvantage on the chosen saves while Poisoned, and removing Poisoned needs a successful Constitution save.") } },
    ],
  },
  "Contingency": {
    effect: { duration: minutes(14400), ...remind("The stored spell takes effect on you at the first trigger, wanted or not, and then this ends. Recasting replaces it, and it ends if the material component leaves your person.") },
  },
  "Continual Flame": {
    effect: { duration: manual, ...remind("Record light source until dispelled.") },
  },
  "Control Water": {
    // The whirlpool.
    steps: {
      page: 256,
      from: [held],
      to: [held, on(["enters", "targetTurnEnd"], save(area, "str", halved(dice(2, 8), "bludgeoning")))],
    },
    concentration: true,
    effect: { duration: minutes(10) },
    variants: [
      { name: "Flood", rules: { ...remind("A wave repeats at the start of your next turn while the flood lasts. A Magic action switches or repeats the effect.") } },
      { name: "Part Water", rules: { ...remind("When it ends or you switch, the water refills the trench over one round. A Magic action switches or repeats the effect.") } },
      { name: "Redirect Flow", rules: { ...remind("Water in the area flows as directed until you switch with a Magic action.") } },
      { name: "Whirlpool", rules: { ...remind("Creatures in water within 25 feet are pulled 10 feet. Creatures are tested on first entering on a turn or ending one inside. Leaving takes an action and Athletics against your spell save DC.") } },
    ],
  },
  "Control Weather": {
    concentration: true,
    effect: { duration: minutes(480), ...remind("Record the weather stage. A change takes 1d4 × 10 minutes. The spell ends if you go indoors.") },
  },
  "Cordon of Arrows": {
    effect: { duration: minutes(480), ...remind("Ignores you and designated creatures. Others take a shot when they come within 30 feet or end a turn there. Each shot uses one piece; the spell ends when none remain. Four pieces, plus two per slot level above 2.") },
  },
  "Create Food and Water": {
    effect: { duration: minutes(1440), ...remind("Mark food spoilage after 24 hours.") },
  },
  "Create Undead": {
    effect: { duration: minutes(1440), ...remind("Raise, or renew within 24 hours, 3 Ghouls (slot 7: 4; slot 8: 5, or 2 Ghasts or Wights; slot 9: 6, or 3 Ghasts or Wights, or 2 Mummies). A Bonus Action commands them within 120 feet. Without orders they Dodge.") },
  },
  "Creation": {
    effect: { duration: manual, ...remind("Lasts by material, the shortest if mixed: vegetable 24 hours, stone or crystal 12 hours, precious metals 1 hour, gems 10 minutes, adamantine or mithral 1 minute. The Cube grows 5 feet per slot level above 5.") },
  },
  "Crown of Madness": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("charmed"), ...repeat("wis"), ...remind("Before moving, it must use its action for a melee attack on a creature you choose; it acts normally if none is chosen or in reach. Take the Magic action on each of your turns or the spell ends.") },
  },
  "Crusader's Mantle": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("You and allies within 30 feet deal an extra 1d4 Radiant damage on weapon and Unarmed Strike hits.") },
  },
  "Dancing Lights": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Bonus Action moves the lights up to 60 feet. Each stays within 20 feet of another and vanishes beyond range.") },
  },
  "Darkness": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Darkvision can't see through it and nonmagical light can't fill it. Covering a source object blocks it. Dispels overlapping light from spells of level 2 or lower.") },
  },
  "Darkvision": {
    effect: { duration: minutes(480), ...remind("Darkvision out to 150 feet.") },
  },
  "Daylight": {
    effect: { duration: minutes(60), ...remind("Sunlight: 60 feet Bright, 60 more Dim. Covering a source object blocks it. Dispels overlapping Darkness from spells of level 3 or lower.") },
  },
  "Death Ward": {
    effect: { duration: minutes(480), ...remind("The first time the target would drop to 0 HP it drops to 1 instead and the spell ends. It also negates one instant death without damage, then ends.") },
  },
  "Delayed Blast Fireball": {
    steps: {
      page: 261,
      from: [held],
      to: [held, on(["trigger"], save(area, "dex", halved(dice(12, 6, 1), "fire")))],
    },
    concentration: true,
    effect: { duration: minutes(1), reminders: [
      { context: "end", text: "The damage rises by 1d6 at the end of each of your turns while the bead waits." },
      { context: "active", text: "A creature touching the bead makes a Dexterity save: failure detonates it; success lets it throw the bead 40 feet, detonating on a creature's space or a solid object. The blast has a 20-foot radius; unworn, uncarried flammables burn." },
    ] },
  },
  "Demiplane": {
    // Those who leave as the door vanishes.
    steps: {
      page: 261,
      from: [held],
      to: [held, on(["trigger"], always(area, effect("always", "knocked-prone")))],
    },
    effect: { duration: minutes(60), ...remind("When the door vanishes, creatures inside stay unless they take the chance to be shunted out, landing Prone beside the doorway.") },
    variants: [
      { name: "Knocked prone", rules: { duration: manual, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Destructive Wave": {
    effect: { duration: manual, ...impose("prone"), ...remind("Clear when the recipient stands.") },
  },
  "Detect Evil and Good": {
    concentration: true,
    effect: { duration: minutes(10) },
  },
  "Detect Magic": {
    concentration: true,
    effect: { duration: minutes(10) },
  },
  "Detect Poison and Disease": {
    concentration: true,
    effect: { duration: minutes(10) },
  },
  "Detect Thoughts": {
    // Probing deeper.
    steps: {
      page: 262,
      from: [held],
      to: [held, on(["action"], save(creatures(1), "wis"))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Magic action on later turns activates either detection effect.") },
    variants: [
      { name: "Read Thoughts", rules: { ...remind("A target with no language or telepathy yields nothing. A Magic action on your next turn can probe deeper, forcing a Wisdom save; success ends the spell. The target knows, and until your attention shifts it can use an action for Intelligence (Arcana) against your spell save DC to end the spell.") } },
      { name: "Sense Thoughts", rules: { ...remind("Senses thinking creatures within 30 feet that know a language or are telepathic. 1 foot of stone, dirt or wood, 1 inch of metal or thin lead blocks it. A Magic action switches effect.") } },
    ],
  },
  "Disguise Self": {
    effect: { duration: minutes(60) },
  },
  "Dispel Evil and Good": {
    // Dismissal.
    steps: {
      page: 263,
      from: [held],
      to: [held, on(["action"], save(only(creatures(1), ...OUTSIDERS), "cha"))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("Celestials, Elementals, Fey, Fiends and Undead have Disadvantage attacking you. Break Enchantment or Dismissal ends the spell early.") },
  },
  "Divination": {
    effect: { duration: manual, ...remind("Count this caster's uses of this spell. Each cast after the first adds 25% to the risk of no answer. Reset after a long rest.") },
  },
  "Divine Favor": {
    effect: { duration: minutes(1), ...remind("Your weapon hits deal an extra 1d4 Radiant damage.") },
  },
  "Divine Word": {
    steps: {
      page: 265,
      from: [save(area, "cha")],
      to: [save(area, "cha", effect("landed"))],
    },
    effect: { duration: manual, ...remind("Apply by current HP. A failed Celestial, Elemental, Fey or Fiend also returns to its home plane, whatever its HP, and can't come back for 24 hours except by Wish. At 20 HP or fewer it dies.") },
    variants: [
      { name: "21-30 HP", rules: { duration: minutes(60), ...impose("blinded", "deafened", "stunned") } },
      { name: "31-40 HP", rules: { duration: minutes(10), ...impose("blinded", "deafened") } },
      { name: "41-50 HP", rules: { duration: minutes(1), ...impose("deafened") } },
      { name: "Planar exclusion", rules: { duration: minutes(1440), ...remind("Sent home regardless of HP. Can't return to this plane for 24 hours except by Wish.") } },
    ],
  },
  "Dominate Beast": {
    steps: {
      page: 265,
      from: [save(only(creatures(1), "beast"), "wis", effect("landed"))],
      to: [save(only(creatures(1), "beast"), "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    bySlot: [{ from: 5, duration: minutes(10) }, { from: 6, duration: minutes(60) }, { from: 7, duration: minutes(480) }],
  },
  "Dominate Monster": {
    steps: {
      page: 265,
      from: [save(creatures(1), "wis", effect("landed"))],
      to: [save(creatures(1), "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
    },
    concentration: true,
    effect: { duration: minutes(60), ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    bySlot: [{ from: 9, duration: minutes(480) }],
  },
  "Dominate Person": {
    steps: {
      page: 266,
      from: [save(humanoids(1), "wis", effect("landed"))],
      to: [save(humanoids(1), "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    bySlot: [{ from: 6, duration: minutes(10) }, { from: 7, duration: minutes(60) }, { from: 8, duration: minutes(480) }],
  },
  "Dragon's Breath": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Magic action exhales a 15-foot Cone of the chosen type.") },
    variants: [
      { name: "Acid", rules: { ...remind("A Magic action exhales a 15-foot Cone of Acid.") } },
      { name: "Cold", rules: { ...remind("A Magic action exhales a 15-foot Cone of Cold.") } },
      { name: "Fire", rules: { ...remind("A Magic action exhales a 15-foot Cone of Fire.") } },
      { name: "Lightning", rules: { ...remind("A Magic action exhales a 15-foot Cone of Lightning.") } },
      { name: "Poison", rules: { ...remind("A Magic action exhales a 15-foot Cone of Poison.") } },
    ],
  },
  "Drawmij's Instant Summons": {
    effect: { duration: manual, ...remind("Record sapphire and object. End on activation or dispelling.") },
  },
  "Dream": {
    // The messenger is in the trance. The dreamer is tested only by a nightmare.
    steps: {
      page: 266,
      from: [held, save(creatures(1), "wis", damage("landed", dice(3, 6), "psychic"))],
      to: [always(creatures(1), effect("always")), on(["trigger"], save(creatures(1), "wis", effect("landed", "nightmare")))],
    },
    effect: { duration: minutes(480), ...impose("incapacitated"), ...remind("Track the immobile messenger until the trance ends. For a nightmare, the save comes after the message.") },
    variants: [
      { name: "Nightmare", rules: { duration: manual, conditions: [], ...remind("No benefit from this rest and 3d6 Psychic damage on waking, then clear.") } },
    ],
  },
  "Druidcraft": {
    effect: { duration: next("source", "start"), ...remind("Only the forecast has a round timer.") },
    variants: [
      { name: "Weather Sensor", rules: { ...remind("Remove forecast after one round.") } },
    ],
  },
  "Earthquake": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Difficult Terrain. Grounded creatures are tested on casting and at the end of each of your turns. A failure also ends Concentration.") },
    variants: [
      { name: "Fissures", rules: { ...remind("At the end of the casting turn 1d6 fissures open; a creature in one's space makes a Dexterity save or falls in.") } },
      { name: "Structures", rules: { ...remind("Structures take 50 Bludgeoning on casting and at each of your turn ends and collapse at 0 HP. Creatures within half its height make a Dexterity save: 12d6 Bludgeoning, Prone and buried (action and DC 20 Athletics to escape); success halves the damage only.") } },
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Elemental Weapon": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("The weapon has +1 to attacks and 1d4 extra damage of the chosen element (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") },
    variants: [
      { name: "Acid", rules: { ...remind("+1 to attacks and 1d4 extra Acid damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Cold", rules: { ...remind("+1 to attacks and 1d4 extra Cold damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Fire", rules: { ...remind("+1 to attacks and 1d4 extra Fire damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Lightning", rules: { ...remind("+1 to attacks and 1d4 extra Lightning damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
      { name: "Thunder", rules: { ...remind("+1 to attacks and 1d4 extra Thunder damage (slot 5-6: +2 and 2d4; slot 7+: +3 and 3d4).") } },
    ],
  },
  "Elementalism": {
    effect: { duration: manual, ...remind("Choose the lasting creation and track its expiry.") },
    variants: [
      { name: "Beckon Fire", rules: { duration: minutes(1) } },
      { name: "Beckon Water", rules: { duration: minutes(1) } },
      { name: "Sculpt Element", rules: { duration: minutes(60) } },
    ],
  },
  "Enhance Ability": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Choose one ability per recipient for check advantage.") },
    variants: [
      { name: "Strength", rules: { ...remind("Grant advantage on Strength checks.") } },
      { name: "Dexterity", rules: { ...remind("Grant advantage on Dexterity checks.") } },
      { name: "Intelligence", rules: { ...remind("Grant advantage on Intelligence checks.") } },
      { name: "Wisdom", rules: { ...remind("Grant advantage on Wisdom checks.") } },
      { name: "Charisma", rules: { ...remind("Grant advantage on Charisma checks.") } },
    ],
  },
  "Enlarge/Reduce": {
    concentration: true,
    effect: { duration: minutes(1) },
    variants: [
      { name: "Enlarge", rules: { ...remind("One size larger. Advantage on Strength checks and saves. Hits with weapons resized with it, or with Unarmed Strikes, deal an extra 1d4.") } },
      { name: "Reduce", rules: { ...remind("One size smaller. Disadvantage on Strength checks and saves. Hits with weapons resized with it, or with Unarmed Strikes, deal 1d4 less, to a minimum of 1.") } },
    ],
  },
  "Ensnaring Strike": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("restrained"), ...remind("Takes the Piercing damage at the start of its turns. It or a creature in reach can use an action for Athletics against the spell DC to end the spell.", "start") },
  },
  "Entangle": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Mark difficult terrain. The caster is never caught.") },
    variants: [
      { name: "Initial failure", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Keep difficult terrain. On a successful Strength (Athletics) action check against the spell DC, release only that recipient.") } },
    ],
  },
  "Enthrall": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("-10 to Wisdom (Perception) checks and Passive Perception.") },
  },
  "Etherealness": {
    effect: { duration: minutes(480), ...remind("From slot 8, up to three willing creatures including you per slot level above 7, all within 10 feet. Check occupied spaces on return.") },
  },
  "Evard's Black Tentacles": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Difficult Terrain. A creature is tested at most once per turn.") },
    variants: [
      { name: "Trapped", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("An action and Athletics against the spell save DC ends it for that creature. Ends with the area.") } },
    ],
  },
  "Expeditious Retreat": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Can take the Dash action as a Bonus Action.") },
  },
  "Eyebite": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Magic action on each later turn targets another creature within 60 feet, never one that already saved against this casting.") },
    variants: [
      { name: "Asleep", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("unconscious"), ...remind("Wakes on damage or when another creature uses an action to shake it.") } },
      { name: "Panicked", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("frightened"), ...remind("Each turn it must Dash away by the safest, shortest route. Ends once it is at least 60 feet away and can't see the caster.") } },
      { name: "Sickened", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("poisoned"), ...remind("Track poison for the remaining spell time.") } },
    ],
  },
  "Faerie Fire": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Objects in the area and affected creatures shed Dim Light in 10 feet and gain nothing from being Invisible. Attackers who can see them have Advantage.") },
  },
  "Fear": {
    steps: {
      page: 271,
      from: [save(area, "wis", effect("landed"))],
      to: [save(area, "wis", effect("landed")), on(["targetTurnEnd"], save(affected, "wis", released))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("frightened"), ...remind("Drops what it holds. Each turn it Dashes away by the safest route unless it can't move. Ending a turn without line of sight to the caster, it makes a Wisdom save; success ends the spell on it.") },
  },
  "Feather Fall": {
    effect: { duration: minutes(1), ...remind("Falls 60 feet per round and takes no damage from landing. The spell ends for each creature as it lands.") },
  },
  "Feign Death": {
    effect: { duration: minutes(60), ...impose("blinded", "incapacitated"), ...remind("Appears dead. Speed 0, Resistance to all damage except Psychic, and Immunity to Poisoned.") },
  },
  "Find Familiar": {
    effect: { duration: manual, ...remind("Record form and link. The familiar rolls its own Initiative and can't attack. Recasting changes its form instead of adding one. At 0 HP it disappears until recast.") },
    variants: [
      { name: "Disappearance of the Familiar", rules: { ...remind("Track temporary dismissal and equipment left behind.") } },
      { name: "Telepathic Connection", rules: { duration: next("source", "start"), ...remind("Check borrowed senses until next turn and range for touch spells.") } },
    ],
  },
  "Find Steed": {
    effect: { duration: manual, endsWhen: ["sourceDead"], ...remind("Record form and link. The steed shares your Initiative and, if you are Incapacitated, takes its own turn right after yours. It disappears at 0 HP, on your death or when a new cast replaces it.") },
    variants: [
      { name: "Disappearance of the Steed", rules: { ...remind("Remove at 0 HP, on the caster's death or on a replacing cast. Carried items stay behind.") } },
    ],
  },
  "Find the Path": {
    concentration: true,
    effect: { duration: minutes(1440), ...remind("While on the same plane you know the distance and direction to the destination and the most direct path at each choice.") },
  },
  "Finger of Death": {
    // A Humanoid it kills.
    steps: {
      page: 273,
      from: [save(creatures(1), "con", halved({ ...dice(7, 8), flat: { base: 30 } }, "necrotic"))],
      to: [save(creatures(1), "con", halved({ ...dice(7, 8), flat: { base: 30 } }, "necrotic")), on(["trigger"], always(humanoids(1), effect("always")))],
    },
    effect: { duration: next("source", "start"), ...remind("Only a Humanoid killed by this spell rises, at the start of your next turn, as a Zombie that follows your verbal orders.") },
  },
  "Fire Shield": {
    effect: { duration: minutes(10) },
    variants: [
      { name: "Warm", rules: { ...remind("Resistance to Cold damage. A creature within 5 feet that hits you with a melee attack roll takes Fire damage.") } },
      { name: "Chill", rules: { ...remind("Resistance to Fire damage. A creature within 5 feet that hits you with a melee attack roll takes Cold damage.") } },
    ],
  },
  "Flame Blade": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("A Magic action attacks with the blade. A released blade vanishes; a Bonus Action evokes it again.") },
  },
  "Flaming Sphere": {
    // Rolling it into somebody, not walking into it.
    steps: {
      page: 275,
      from: [held, on(["enters", "targetTurnEnd"], save(area, "dex", halved(dice(2, 6, 1), "fire")))],
      to: [held, on(["targetTurnEnd", "bonusAction"], save(area, "dex", halved(dice(2, 6, 1), "fire")))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Bonus Action moves it up to 30 feet; entering a creature's space forces its save and stops the sphere for the turn, even on a success. So does ending a turn within 5 feet. Unworn, uncarried flammables it touches burn.") },
  },
  "Flesh to Stone": {
    steps: {
      page: 275,
      from: [save(creatures(1), "con", effect("landed"))],
      to: [save(creatures(1), "con", effect("landed"), effect("resisted", "initial-success"))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("restrained"), ...repeat("con", "end", "manual", "manual"), ...remind("Count three successes or failures. At three failures switch to stone for remaining duration and check permanence.") },
    variants: [
      { name: "Initial success", rules: { duration: next("source", "start"), concentration: false, conditions: [], saves: [], ...remind("Speed zero.") } },
      { name: "Stone", rules: { ...impose("petrified"), saves: [], ...remind("Petrified. If Concentration lasts the full duration, switch to Permanent stone.") } },
      { name: "Permanent stone", rules: { duration: manual, concentration: false, ...impose("petrified"), saves: [], ...remind("Petrified until Greater Restoration or similar magic ends it.") } },
    ],
  },
  "Fly": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Fly Speed 60 feet and can hover; falls if still aloft when it ends.") },
  },
  "Fog Cloud": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Add twenty feet of radius per extra slot level. Check wind dispersal.") },
  },
  "Forbiddance": {
    steps: {
      page: 276,
      from: [held, on(["enters", "targetTurnEnd"], always(area, damage("always", dice(5, 10), "radiant", "necrotic")))],
      to: [
        held,
        on(["enters", "targetTurnEnd"], always(only(area, "aberration", ...OUTSIDERS), damage("always", dice(5, 10), "radiant", "necrotic"))),
      ],
    },
    effect: { duration: minutes(1440), ...remind("No teleporting, portals or planar travel into the area. Only chosen creature types take the damage, unless they spoke the password. Thirty daily castings make it last until dispelled.") },
  },
  "Forcecage": {
    // The save is to get out.
    steps: {
      page: 276,
      from: [save(area, "cha", effect("landed"))],
      to: [held, on(["trigger"], save(creatures(1), "cha"))],
    },
    concentration: true,
    effect: { duration: minutes(60), ...remind("No nonmagical exit. A teleport or planar exit needs a Charisma save; failure wastes it. Dispel Magic has no effect.") },
    variants: [
      { name: "Box", rules: { ...remind("Solid walls block matter and spells. No nonmagical exit. A teleport or planar exit needs a Charisma save; failure wastes it. Dispel Magic has no effect.") } },
      { name: "Cage", rules: { ...remind("Barred cage. No nonmagical exit. A teleport or planar exit needs a Charisma save; failure wastes it. Dispel Magic has no effect.") } },
    ],
  },
  "Foresight": {
    effect: { duration: minutes(480), ...remind("Advantage on D20 Tests, and attack rolls against the target have Disadvantage. Ends if the spell is cast again.") },
  },
  "Fount of Moonlight": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Resistance to Radiant damage; melee hits add 2d6 Radiant. A Reaction after damage from a visible creature within 60 feet can force a save.") },
    variants: [
      { name: "Retaliation", rules: { duration: next("source", "end"), concentration: false, ...impose("blinded"), ...remind("Blinded until the end of the caster's next turn.") } },
    ],
  },
  "Freedom of Movement": {
    effect: { duration: minutes(60), ...remind("Ignores Difficult Terrain; magic can't reduce Speed, Paralyze or Restrain. Swim Speed equals Speed. 5 feet of movement escapes nonmagical restraints or a grapple.") },
  },
  "Friends": {
    steps: {
      page: 277,
      from: [save(humanoids(1), "wis", effect("landed"))],
      to: [save(humanoids(1), "wis", effect("landed"), effect("always", "repeat-immunity"))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Ends if the target takes damage or the caster makes an attack roll, deals damage or forces a save. The target then knows it was Charmed. It succeeds automatically against this caster's Friends for 24 hours.") },
    variants: [
      { name: "Repeat immunity", rules: { duration: minutes(1440), concentration: false, conditions: [], ...remind("Automatically succeeds against this caster's Friends.") } },
    ],
  },
  "Gaseous Form": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Only movement is a 10-foot hovering Fly Speed. Can't talk, handle objects, attack or cast. Resistance to Bludgeoning, Piercing and Slashing, Immunity to Prone, Advantage on Strength, Dexterity and Constitution saves. Ends for a target at 0 HP or by its Magic action.") },
  },
  "Gate": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Travel only through the front of the portal; a traveller appears in the nearest unoccupied space on the other plane.") },
  },
  "Geas": {
    // The damage comes only from disobeying.
    steps: {
      page: 278,
      from: [save(creatures(1), "wis", effect("landed"), damage("landed", dice(5, 10), "psychic"))],
      to: [save(creatures(1), "wis", effect("landed")), on(["trigger"], always({ who: "affected" }, damage("always", dice(5, 10), "psychic")))],
    },
    effect: { duration: minutes(43200), ...impose("charmed"), ...remind("Acting directly against the command deals the Psychic damage, at most once a day. Ends on Remove Curse, Greater Restoration, Wish or a suicidal command.") },
    bySlot: [{ from: 7, duration: minutes(525600) }, { from: 9, duration: manual }],
  },
  "Gentle Repose": {
    steps: {
      page: 278,
      from: [held],
      to: [always(creatures(1), effect("always"))],
    },
    effect: { duration: minutes(14400), ...remind("No decay or undeath; these days don't count against raising the dead.") },
  },
  "Giant Insect": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Select form and slot statistics. Act after caster and dismiss at zero HP.") },
    variants: [
      { name: "Centipede", rules: { ...remind("Use Centipede statistics for the slot. Act after caster and remove at zero HP.") } },
      { name: "Spider", rules: { ...remind("Use Spider statistics for the slot. Act after caster and remove at zero HP.") } },
      { name: "Wasp", rules: { ...remind("Use Wasp statistics for the slot. Act after caster and remove at zero HP.") } },
    ],
  },
  "Glibness": {
    effect: { duration: minutes(60), ...remind("On Charisma checks you may replace the roll with 15. Magic that tests truth reads you as truthful.") },
  },
  "Globe of Invulnerability": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("The 10-foot barrier doesn't move. Spells of level 5 or lower cast from outside (+1 level per slot above 6) have no effect inside.") },
  },
  "Glyph of Warding": {
    // The explosive rune.
    steps: {
      page: 279,
      from: [held],
      to: [held, on(["trigger"], save(area, "dex", halved(dice(5, 8, 1), "acid", "cold", "fire", "lightning", "thunder")))],
    },
    effect: { duration: manual, ...remind("Record trigger and payload. The glyph breaks if its surface or object is moved more than 10 feet, and the spell ends when triggered.") },
    variants: [
      { name: "Explosive Rune", rules: { ...remind("Record element, trigger and exceptions. On trigger the spell ends in a 20-foot-radius blast. Breaks if moved more than 10 feet.") } },
      { name: "Set the Trigger", rules: { ...remind("Record the trigger and who doesn't activate it, then track the Explosive Rune or Spell Glyph. Breaks if moved more than 10 feet.") } },
      { name: "Spell Glyph", rules: { ...remind("Record the stored spell, trigger and exceptions. On trigger the glyph ends: a targeted spell targets the intruder, an area centers on them, and hostile summons or harmful objects and traps appear as close as possible and attack. A Concentration spell lasts its full duration. Breaks if moved more than 10 feet.") } },
    ],
  },
  "Goodberry": {
    effect: { duration: minutes(1440), ...remind("Ten berries. A Bonus Action eats one.") },
  },
  "Grasping Vine": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Attacks within 30 feet of the vine on casting and by a Bonus Action later, and pulls 30 feet. It grapples only if Huge or smaller. One grapple, +1 per slot level above 4.") },
    variants: [
      { name: "Held", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("grappled"), ...remind("Escape DC is the caster's spell save DC. Release on escape, dismissal or loss of the vine.") } },
    ],
  },
  "Grease": {
    effect: { duration: minutes(1), ...remind("Difficult Terrain.") },
    variants: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Greater Invisibility": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("invisible") },
  },
  "Greater Restoration": {
    steps: {
      page: 281,
      from: [],
      to: [always(creatures(1), { on: "always", kind: "end", conditions: ["charmed", "petrified"], one: true })],
    },
  },
  "Guardian of Faith": {
    effect: { duration: minutes(480), ...remind("Tests an enemy that first moves within 10 feet on a turn or starts its turn there. Gone after 60 damage dealt.") },
  },
  "Guards and Wards": {
    effect: { duration: minutes(1440), ...remind("Record the area, exempt creatures and password. Dispel Magic ends one of the four effects, never the ward itself, which ends when all four are gone.") },
    variants: [
      { name: "Corridors", rules: { ...remind("Heavily Obscured. At each branch a creature other than you has a 50% chance to believe it goes the opposite way from the one chosen.") } },
      { name: "Doors", rules: { ...remind("Track locked and concealed exits.") } },
      { name: "Other Spell Effect", rules: { ...remind("Record added magic and affected locations.") } },
      { name: "Stairs", rules: { ...remind("Start a ten-minute regrowth timer after web destruction.") } },
    ],
  },
  "Guidance": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Add 1d4 to ability checks using the chosen skill.") },
  },
  "Guiding Bolt": {
    effect: { duration: next("source", "end"), ...remind("Spend advantage on the next attack against this target.") },
  },
  "Gust of Wind": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A failed save pushes 15 feet. Moving toward the caster costs double. A Bonus Action changes direction.") },
  },
  "Hallow": {
    effect: { duration: manual, ...remind("Record ward and optional extra effect until dispelled. Apply only to selected groups.") },
    variants: [
      { name: "Extra Effect", rules: { ...remind("Record which of the ten listed extra effects applies.") } },
      { name: "Courage", rules: { ...remind("Prevent new fear for selected groups inside.") } },
      { name: "Darkness", rules: { ...remind("Check vision and conflicting light effects.") } },
      { name: "Daylight", rules: { ...remind("Check illumination and competing darkness.") } },
      { name: "Extradimensional Interference", rules: { ...remind("Chosen types can't teleport or travel between planes into or out of the area.") } },
      { name: "Fear", rules: { ...impose("frightened"), ...remind("Clear fear on exit.") } },
      { name: "Peaceful Rest", rules: { ...remind("Check protection against undeath.") } },
      { name: "Resistance", rules: { ...remind("Record protected type and groups.") } },
      { name: "Silence", rules: { ...remind("Block sound across the boundary.") } },
      { name: "Tongues", rules: { ...remind("Check shared speech inside.") } },
      { name: "Vulnerability", rules: { ...remind("Record damage type and affected groups.") } },
      { name: "Hallowed Ward", rules: { ...remind("Chosen types can't willingly enter; their possession, Charmed and Frightened don't affect creatures inside.") } },
    ],
  },
  "Hallucinatory Terrain": {
    effect: { duration: minutes(1440), ...remind("Touch is unchanged. A Study action with Intelligence (Investigation) against the spell DC disbelieves it.") },
  },
  "Harm": {
    effect: { duration: manual, ...remind("Record maximum HP loss on failure until restored.") },
  },
  "Haste": {
    // When the spell ends.
    steps: {
      page: 284,
      from: [always(creatures(1), effect("always"))],
      to: [always(creatures(1), effect("always")), on(["trigger"], always(affected, effect("always", "lethargy")))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("Speed doubled, +2 AC, Advantage on Dexterity saves and an extra action each turn: one attack only, Dash, Disengage, Hide or Utilize. When the spell ends, apply Lethargy.") },
    variants: [
      { name: "Lethargy", rules: { duration: next("target", "end"), concentration: false, ...impose("incapacitated"), ...remind("Speed zero.") } },
    ],
  },
  "Heat Metal": {
    // Everyone who touches the metal is hurt. Whoever holds or wears it also makes the save, and a success keeps the object.
    steps: {
      page: 284,
      from: [
        held,
        save(creatures(1), "con", damage("always", dice(2, 8, 1), "fire")),
        on(["bonusAction"], always(area, damage("always", dice(2, 8, 1), "fire"))),
      ],
      to: [
        held,
        on(["cast", "bonusAction"], always(area, damage("always", dice(2, 8, 1), "fire"))),
        on(["cast", "bonusAction"], save(area, "con", effect("resisted", "retained-object"))),
      ],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Bonus Action deals the damage again while in range. Only a holder or wearer damaged by it makes the save: it drops the object on a failure if it can. Whoever keeps it gets Retained object.") },
    variants: [
      { name: "Retained object", rules: { duration: next("source", "start"), concentration: false, ...remind("Disadvantage on attack rolls and ability checks until the caster's next turn starts.") } },
    ],
  },
  "Heroes' Feast": {
    steps: {
      page: 284,
      from: [held],
      to: [always(creatures(12), effect("always"))],
    },
    effect: { duration: minutes(1440), ...remind("After the hour-long meal: Resistance to Poison, Immunity to Frightened and Poisoned, +2d10 maximum HP and that many HP.") },
  },
  "Heroism": {
    steps: {
      page: 285,
      from: [always(creatures(1, 1), effect("always"))],
      to: [always(creatures(1, 1), effect("always")), on(["targetTurnStart"], always({ who: "affected" }, { on: "always", kind: "tempHp", amount: { modifier: true } }))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("Immune to Frightened.") },
  },
  "Hex": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Your attack hits on the target add 1d6 Necrotic; it has Disadvantage on checks with the chosen ability. If the target drops to 0 HP, even while making death saves, you may transfer the curse to a new creature as a Bonus Action on a later turn. Keep concentration and remaining time.") },
    bySlot: [{ from: 2, duration: minutes(240) }, { from: 3, duration: minutes(480) }, { from: 5, duration: minutes(1440) }],
  },
  "Hold Monster": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("paralyzed"), ...repeat("wis") },
  },
  "Hold Person": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("paralyzed"), ...repeat("wis") },
  },
  "Holy Aura": {
    steps: {
      page: 286,
      from: [held, on(["trigger"], save(area, "con", effect("landed", "attacker")))],
      to: [held, on(["trigger"], save(only(creatures(1), "fiend", "undead"), "con", effect("landed", "attacker")))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("Chosen creatures within 30 feet have Advantage on saves and attack rolls against them have Disadvantage. A Fiend or Undead hitting one with a melee attack roll makes the save.") },
    variants: [
      { name: "Attacker", rules: { duration: next("target", "end"), concentration: false, ...impose("blinded"), ...remind("Hit a protected creature with a melee attack roll.") } },
    ],
  },
  "Hunger of Hadar": {
    steps: {
      page: 286,
      from: [
        held,
        on(["targetTurnStart"], always(area, damage("always", dice(2, 6, 1), "cold"))),
        on(["targetTurnEnd"], save(area, "dex", damage("landed", dice(2, 6, 1), "acid"))),
      ],
      to: [
        held,
        on(["cast", "enters"], always(area, effect("always", "fully-inside"))),
        on(["targetTurnStart"], always(area, damage("always", dice(2, 6, 1), "cold"))),
        on(["targetTurnEnd"], save(area, "dex", damage("landed", dice(2, 6, 1), "acid"))),
      ],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("Difficult Terrain; Blinded while fully inside. Only one of the two damage rolls grows on a higher level.") },
    variants: [
      { name: "Fully inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("blinded") } },
    ],
  },
  "Hunter's Mark": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Your attack hits add 1d6 Force; Advantage on Perception and Survival to find the target. If it drops to 0 HP, a Bonus Action moves the mark to a creature you see in range. Keep the remaining time.") },
    bySlot: [{ from: 3, duration: minutes(480) }, { from: 5, duration: minutes(1440) }],
  },
  "Hypnotic Pattern": {
    concentration: true,
    effect: { duration: minutes(1), conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }], ...remind("Speed 0 while Charmed. Ends for a creature that takes damage or that someone uses an action to shake.") },
  },
  "Ice Storm": {
    // The ground stays difficult.
    steps: {
      page: 287,
      from: [save(area, "dex", halved(dice(2, 10, 1), "bludgeoning"), halved(dice(4, 6), "cold"))],
      to: [held, save(area, "dex", halved(dice(2, 10, 1), "bludgeoning"), halved(dice(4, 6), "cold"))],
    },
    effect: { duration: next("source", "end"), ...remind("Mark difficult terrain.") },
  },
  "Illusory Script": {
    effect: { duration: minutes(14400), ...remind("Record authorized readers. Truesight reads the hidden message.") },
  },
  "Imprisonment": {
    steps: {
      page: 288,
      from: [save(creatures(1), "wis", effect("landed"))],
      to: [save(creatures(1), "wis", effect("landed"), effect("resisted", "successful-save"))],
    },
    effect: { duration: manual, ...remind("Record release terms and chosen prison until freed.") },
    variants: [
      { name: "Successful save", rules: { duration: minutes(1440), ...remind("Target is immune to Imprisonment from any caster.") } },
      { name: "Burial", rules: { ...remind("Record burial location. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { name: "Chaining", rules: { ...impose("restrained"), ...remind("Can't be moved. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { name: "Ending the Spell", rules: { ...remind("Record the trigger. A level 9 Dispel Magic on the prison or component also ends it.") } },
      { name: "Hedged Prison", rules: { ...remind("Record the demiplane. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { name: "Minimus Containment", rules: { ...remind("Record the container. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
      { name: "Slumber", rules: { ...impose("unconscious"), ...remind("Can't be woken. No teleporting or Divination finding; needs no air, food or drink and doesn't age. Ends on the chosen trigger or a level 9 Dispel Magic on prison or component.") } },
    ],
  },
  "Incendiary Cloud": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Heavily Obscured. A creature is tested at most once per turn, also when it moves onto them. At your turn start it moves 10 feet away in a direction you choose. Strong wind ends it.") },
  },
  "Insect Plague": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Lightly Obscured, Difficult Terrain; the swarm doesn't move. A creature is tested at most once per turn.") },
  },
  "Invisibility": {
    concentration: true,
    effect: { duration: minutes(60), ...impose("invisible"), ...remind("Ends for a recipient after it makes an attack roll, deals damage or casts a spell.") },
  },
  "Jallarzi's Storm of Radiance": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Inside: Blinded, Deafened, no Verbal components. A creature is tested at most once per turn.") },
    variants: [
      { name: "Inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("blinded", "deafened"), ...remind("Also can't cast spells with a Verbal component while inside.") } },
    ],
  },
  "Jump": {
    effect: { duration: minutes(1), ...remind("Once on each of its own turns, a recipient can jump up to 30 feet for 10 feet of movement.") },
  },
  "Knock": {
    effect: { duration: minutes(10), ...remind("Suppress an Arcane Lock only. Ordinary unlocking is immediate.") },
  },
  "Leomund's Secret Chest": {
    effect: { duration: manual, ...remind("After 60 days there is a cumulative 5% chance at the end of each day that the spell ends. It also ends if recast or the replica is destroyed.") },
  },
  "Leomund's Tiny Hut": {
    effect: { duration: minutes(480), ...remind("Only creatures and objects inside at casting pass through. Spells of level 3 or lower can't be cast through it, nor their effects extend in. Opaque outside, clear inside. Ends if the caster leaves or recasts.") },
  },
  "Levitate": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Moves only by pushing or pulling on surfaces in reach. The caster can change height up to 20 feet per turn (Magic action, or part of the move on self). Floats down when it ends.") },
  },
  "Light": {
    effect: { duration: minutes(60), ...remind("Bright Light 20 feet, Dim 20 more. Opaque cover blocks it. Ends if recast.") },
  },
  "Lightning Arrow": {
    // The attack that set it off is the first test.
    steps: {
      page: 292,
      from: [save(area, "dex", damage("always", dice(4, 8, 1), "lightning"), halved(dice(2, 8, 1), "lightning"))],
      to: [attack("ranged", halved(dice(4, 8, 1), "lightning")), save(area, "dex", halved(dice(2, 8, 1), "lightning"))],
    },
  },
  "Locate Creature": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Know the direction to the creature within 1,000 feet. Fails through lead or if the creature has changed form.") },
  },
  "Locate Object": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Know the direction to the object within 1,000 feet. Fails through lead.") },
  },
  "Longstrider": {
    effect: { duration: minutes(60), ...remind("Speed +10 feet.") },
  },
  "Mage Armor": {
    effect: { duration: minutes(480), ...remind("Base AC 13 plus Dexterity modifier. Ends if the target dons armor.") },
  },
  "Mage Hand": {
    effect: { duration: minutes(1), ...remind("A Magic action controls the hand and moves it 30 feet. It can't attack, activate magic items or carry over 10 pounds. Vanishes beyond 30 feet or on recast.") },
  },
  "Magic Circle": {
    // Magical travel through the circle is tested.
    steps: {
      page: 293,
      from: [held],
      to: [held, on(["trigger"], save(only(creatures(1), ...OUTSIDERS), "cha"))],
    },
    effect: { duration: minutes(60), ...remind("Choose direction and creature types.") },
    variants: [
      { name: "Normal", rules: { ...remind("Chosen types can't willingly enter (teleport or planar entry needs a Charisma save), have Disadvantage attacking those inside and can't possess, Charm or Frighten them.") } },
      { name: "Reversed", rules: { ...remind("Chosen types can't willingly leave (teleport or planar exit needs a Charisma save), have Disadvantage attacking those outside and can't possess, Charm or Frighten them.") } },
    ],
    bySlot: [{ from: 4, duration: minutes(120) }, { from: 5, duration: minutes(180) }, { from: 6, duration: minutes(240) }, { from: 7, duration: minutes(300) }, { from: 8, duration: minutes(360) }, { from: 9, duration: minutes(420) }],
  },
  "Magic Jar": {
    // The soul moves into the container first and tries a body with a later action.
    steps: {
      page: 294,
      from: [held, save(humanoids(null), "cha"), on(["action"], save(area, "cha"))],
      to: [held, on(["action"], save(humanoids(1), "cha", effect("landed", "trapped-soul"), effect("resisted", "resisted-possession")))],
    },
    effect: { duration: manual, ...remind("In the container: no movement or Reactions, only projecting up to 100 feet. In a host: use its HP, Hit Dice, Str, Dex, Con, Speed and senses. If the host dies, Charisma save against your own DC: success returns you to a container within 100 feet, else you die. When it ends, you die if your body is more than 100 feet away or dead.") },
    variants: [
      { name: "Trapped soul", rules: { ...impose("incapacitated"), ...remind("The soul can't move. The host body still acts under the caster.") } },
      { name: "Resisted possession", rules: { duration: minutes(1440), ...remind("Block another attempt against this target.") } },
    ],
  },
  "Magic Mouth": {
    effect: { duration: manual, ...remind("Record message, trigger and whether it resets after playback.") },
  },
  "Magic Weapon": {
    effect: { duration: minutes(60), ...remind("Use +2 at slots 3–5 or +3 above that. Clear on recast.") },
  },
  "Major Image": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("A Magic action moves and changes the image. Touch or a Study action with Investigation against the spell DC reveals it. It can't deal damage or cause conditions.") },
    bySlot: [{ from: 4, duration: manual, concentration: false }],
  },
  "Mass Suggestion": {
    effect: { duration: minutes(1440), ...impose("charmed"), ...remind("Record the suggestion. Release a target when it completes the task or takes damage from the caster or the caster's allies.") },
    bySlot: [{ from: 7, duration: minutes(14400) }, { from: 8, duration: minutes(43200) }, { from: 9, duration: minutes(527040) }],
  },
  "Maze": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("A Study action with a DC 20 Intelligence (Investigation) check escapes and ends the spell. Returns to the space left or the nearest free one.") },
  },
  "Meld into Stone": {
    // Only when the stone breaks. How badly decides the damage.
    steps: {
      page: 296,
      from: [held, always(creatures(1), damage("always", dice(6, 6), "force"), damage("always", { flat: { base: 50 } }, "force"), effect("always", "knocked-prone"))],
      to: [held, on(["trigger"], always({ who: "self" }, effect("always", "knocked-prone")))],
    },
    effect: { duration: minutes(480), ...remind("Can't move or see outside; Disadvantage to hear outside; can cast on self. 5 feet of movement leaves and ends it. Expelled Prone with 6d6 Force if the stone no longer fits, 50 Force if destroyed.") },
    variants: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Melf's Acid Arrow": {
    effect: { duration: next("target", "end"), ...remind("Takes the later Acid damage at the end of this turn.", "end") },
  },
  "Mind Blank": {
    effect: { duration: minutes(1440), ...remind("Immune to Psychic damage and Charmed. No magic can read, locate, observe or control the target.") },
  },
  "Mind Sliver": {
    effect: { duration: next("source", "end"), ...remind("Spend the d4 penalty on the next save.") },
  },
  "Mind Spike": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("The caster knows the target's location on the same plane. It can't hide from the caster and gains nothing from being Invisible against them.") },
  },
  "Minor Illusion": {
    effect: { duration: minutes(1) },
    variants: [
      { name: "Image", rules: { ...remind("Physical interaction reveals the image; a Study action with Investigation against the spell DC too. Ends if recast. Only Improved Illusions lets one casting hold both sound and image.") } },
      { name: "Sound", rules: { ...remind("A Study action with Investigation against the spell DC reveals the sound. Ends if recast. Only Improved Illusions lets one casting hold both sound and image.") } },
    ],
  },
  "Mirage Arcane": {
    effect: { duration: minutes(14400), ...remind("The illusion is tangible and can make or remove Difficult Terrain. Truesight sees through it but it can still be touched.") },
  },
  "Mirror Image": {
    effect: { duration: minutes(1), ...remind("When hit, roll 1d6 per duplicate; any 3+ destroys a duplicate instead. No effect against Blinded attackers, Blindsight or Truesight. Ends when none remain.") },
  },
  "Mislead": {
    concentration: true,
    effect: { duration: minutes(60), ...impose("invisible"), ...remind("Invisibility ends after an attack roll, damage dealt or any spell cast; keep the effect for the double. A Magic action moves the double up to twice Speed; you see and hear through it.") },
  },
  "Modify Memory": {
    concentration: true,
    effect: { duration: minutes(1), conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }], ...remind("Unaware of surroundings but hears the caster. Damage, or another spell targeting it, ends it with no memory changed. The target must understand your language for changes to take root. A finished new memory takes hold when it ends and lasts until Remove Curse or Greater Restoration.") },
  },
  "Moonbeam": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A creature is tested at most once per turn, also when it moves onto them. An already shape-shifted creature that fails also reverts and can't shape-shift again until it leaves. A Magic action moves it 60 feet.") },
  },
  "Mordenkainen's Faithful Hound": {
    effect: { duration: minutes(480), ...remind("At your turn start it bites one enemy within 5 feet. A Magic action moves it 30 feet. It barks at Small or larger creatures within 30 feet without the password; Truesight 30 feet. Ends beyond 300 feet from you.") },
  },
  "Mordenkainen's Magnificent Mansion": {
    effect: { duration: minutes(1440), ...remind("Only the caster and designated creatures enter while the door is open. At the end everything inside is expelled to the entrance.") },
  },
  "Mordenkainen's Private Sanctum": {
    effect: { duration: minutes(1440), ...remind("Record the Cube (up to 100 feet, +100 per slot level above 4) and which protections are active: sound, vision, sensors, Divination targeting, teleporting, planar travel.") },
  },
  "Mordenkainen's Sword": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Attacks within 5 feet of it on casting and by a Bonus Action after moving it 30 feet.") },
  },
  "Move Earth": {
    concentration: true,
    effect: { duration: minutes(120), ...remind("A change takes 10 minutes; every 10 minutes of Concentration you may choose a new area. Not natural stone or stone construction.") },
  },
  "Nondetection": {
    effect: { duration: minutes(480), ...remind("Can't be targeted by Divination spells or seen through scrying sensors.") },
  },
  "Nystul's Magic Aura": {
    steps: {
      page: 302,
      from: [always(creatures(1), effect("always"))],
      to: [always(creatures(1), effect("always", "mask-creature"))],
    },
    effect: { duration: minutes(1440) },
    variants: [
      { name: "False Aura (Object)", rules: { ...remind("Record apparent school. Thirty daily castings make it last until dispelled.") } },
      { name: "Mask (Creature)", rules: { ...remind("Record assumed creature type. Thirty daily castings make it last until dispelled.") } },
    ],
  },
  "Otiluke's Freezing Sphere": {
    // At once or when a held globe shatters, and what it leaves on water.
    steps: {
      page: 302,
      from: [save(area, "con", halved(dice(10, 6, 1), "cold"))],
      to: [
        on(["cast", "trigger"], save(area, "con", halved(dice(10, 6, 1), "cold"))),
        on(["trigger"], always({ who: "self" }, effect("always", "frozen-surface"))),
        on(["trigger"], always(area, effect("always", "trapped-swimmer"))),
      ],
    },
    effect: { duration: minutes(1), ...remind("Track an unthrown globe separately from ice and trapped swimmers.") },
    variants: [
      { name: "Delayed globe", rules: { ...remind("Explodes as on casting, on impact or after 1 minute.") } },
      { name: "Frozen surface", rules: { ...remind("Track melting and trapped swimmers.") } },
      { name: "Trapped swimmer", rules: { ...impose("restrained"), ...remind("An action and Athletics against the spell save DC breaks free.") } },
    ],
  },
  "Otiluke's Resilient Sphere": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Nothing passes in or out and nothing inside or outside is damaged across it. An action rolls the sphere at half Speed. Disintegrate on it destroys it harmlessly.") },
  },
  "Otto's Irresistible Dance": {
    // The later save takes the target's own action.
    steps: {
      page: 303,
      from: [save(creatures(1), "wis", effect("landed"))],
      to: [save(creatures(1), "wis", effect("landed"), effect("resisted", "initial-success")), on(["trigger"], save(affected, "wis", released))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("All movement is spent dancing in place. Disadvantage on Dexterity saves and attacks; attacks against it have Advantage. It can use an action for a Wisdom save to end the spell.") },
    variants: [
      { name: "Initial success", rules: { duration: next("target", "end"), concentration: false, conditions: [], ...remind("Spend movement dancing in place.") } },
    ],
  },
  "Pass without Trace": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("You and chosen creatures within 30 feet have +10 to Stealth checks and leave no tracks.") },
  },
  "Passwall": {
    effect: { duration: minutes(60), ...remind("When the passage closes, creatures and objects inside are ejected safely to the nearest free space.") },
  },
  "Phantasmal Force": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Study action with Investigation against the spell DC ends it. On your turns a dangerous phantasm can hurt the target if it is in it or within 5 feet.") },
  },
  "Phantasmal Killer": {
    concentration: true,
    effect: { duration: minutes(1), ...repeat("wis"), ...remind("Disadvantage on ability checks and attack rolls. A failed repeat deals the damage again.") },
  },
  "Phantom Steed": {
    effect: { duration: minutes(60), ...remind("A Riding Horse with Speed 100 feet. Ends early if it takes any damage. The rider has 1 minute to dismount when it fades.") },
  },
  "Planar Ally": {
    effect: { duration: manual, ...remind("Record service terms and agreed end.") },
  },
  "Planar Binding": {
    effect: { duration: minutes(1440), ...remind("Record the service. Extend a linked summon to the same end.") },
    bySlot: [{ from: 6, duration: minutes(14400) }, { from: 7, duration: minutes(43200) }, { from: 8, duration: minutes(259200) }, { from: 9, duration: minutes(527040) }],
  },
  "Plant Growth": {
    effect: { duration: manual, ...remind("Mark overgrown terrain or record one year of enrichment.") },
    variants: [
      { name: "Enrichment", rules: { duration: minutes(525600), ...remind("Plants within half a mile yield double when harvested.") } },
      { name: "Overgrowth", rules: { ...remind("Each foot moved costs 4 feet. Record excluded areas.") } },
    ],
  },
  "Polymorph": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("The spell ends on the target when the Temporary HP are gone, and remove what is left when the spell ends. Use the Beast's statistics but keep HP and creature type. No speech, spellcasting or gear.") },
  },
  "Power Word Stun": {
    steps: {
      page: 306,
      from: [{ targets: creatures(1), test: { kind: "hp", atMost: 150 }, results: [effect("landed")] }],
      to: [{ targets: creatures(1), test: { kind: "hp", atMost: 150 }, results: [effect("landed"), effect("resisted", "above-150-hp")] }],
    },
    effect: { duration: manual, ...impose("stunned"), ...repeat("con"), ...remind("Lasts until a save ends it.") },
    variants: [
      { name: "Above 150 HP", rules: { duration: next("source", "start"), conditions: [], saves: [], ...remind("Speed zero.") } },
    ],
  },
  "Prayer of Healing": {
    steps: {
      page: 307,
      from: [always(creatures(5), { on: "always", kind: "heal", amount: dice(2, 8, 1) })],
      to: [always(creatures(5), { on: "always", kind: "heal", amount: dice(2, 8, 1) }, effect("always"))],
    },
    effect: { duration: manual, ...remind("Can't be affected by Prayer of Healing again, healing included, until it finishes a Long Rest.") },
  },
  "Prestidigitation": {
    effect: { duration: minutes(60), ...remind("Up to three lasting creations at once across mark, sensation and creation.") },
    variants: [
      { name: "Magic Mark", rules: { ...remind("The mark lasts one hour. It counts toward the three lasting creations.") } },
      { name: "Minor Creation", rules: { duration: next("source", "end"), ...remind("The trinket or image lasts until the end of your next turn. It counts toward the three lasting creations.") } },
      { name: "Minor Sensation", rules: { ...remind("Temperature or flavor lasts one hour. It counts toward the three lasting creations.") } },
    ],
  },
  "Prismatic Spray": {
    // Five of the eight rays.
    steps: {
      page: 307,
      from: [save(area, "dex")],
      to: [save(area, "dex", halved(dice(12, 6), "fire", "acid", "lightning", "poison", "cold"))],
    },
    effect: { duration: manual, ...remind("Choose a lingering ray result.") },
    variants: [
      { name: "Indigo", rules: { duration: manual, ...impose("restrained"), ...repeat("con", "end", "manual", "manual"), ...remind("Count successes and failures separately. Three successes end it; three failures turn it Petrified until Greater Restoration or similar.") } },
      { name: "Petrified", rules: { duration: manual, ...impose("petrified"), ...remind("Clear when restored.") } },
      { name: "Violet", rules: { duration: next("source", "start"), ...impose("blinded"), ...remind("At expiry make a Wisdom save. Blindness ends either way; a failure sends it to another plane.") } },
    ],
  },
  "Prismatic Wall": {
    // Near the wall, and then in it: one save for each layer, five of which hurt.
    steps: {
      page: 308,
      from: [held, save(creatures(1), "dex", effect("landed")), on(["targetTurnStart"], save(area, "con", effect("landed")))],
      to: [
        held,
        on(["enters", "targetTurnStart"], save(area, "con", effect("landed", "nearby"))),
        on(["trigger"], save(area, "dex", halved(dice(12, 6), "fire", "acid", "lightning", "poison", "cold"))),
        on(["trigger"], save(area, "dex", effect("landed", "indigo"))),
        on(["trigger"], save(area, "dex", effect("landed", "violet"))),
      ],
    },
    effect: { duration: minutes(10), ...remind("You and designated creatures pass unharmed. Others that see it are tested on coming within 20 feet or starting there. Crossing makes a Dexterity save per layer. Layers are destroyed one at a time, red to violet; track which remain.") },
    variants: [
      { name: "Nearby", rules: { duration: minutes(1), ...impose("blinded") } },
      { name: "Indigo", rules: { duration: manual, ...impose("restrained"), ...repeat("con", "end", "manual", "manual"), ...remind("Count successes and failures separately. Three successes end it; three failures turn it Petrified until Greater Restoration or similar.") } },
      { name: "Petrified", rules: { duration: manual, ...impose("petrified"), ...remind("Clear when restored.") } },
      { name: "Violet", rules: { duration: next("source", "start"), ...impose("blinded"), ...remind("At expiry make a Wisdom save. Blindness ends either way; a failure sends it to another plane.") } },
    ],
  },
  "Produce Flame": {
    effect: { duration: minutes(10), ...remind("Bright Light 20 feet, Dim 20 more. A Magic action hurls it up to 60 feet. Ends if recast.") },
  },
  "Programmed Illusion": {
    effect: { duration: manual, ...remind("Performs up to 5 minutes when triggered, then lies dormant 10 minutes and can rearm until dispelled. Touch or a Study action with Investigation against the spell DC reveals it.") },
  },
  "Project Image": {
    concentration: true,
    effect: { duration: minutes(1440), ...remind("Ends if the duplicate takes any damage. See and hear through it. A Magic action moves it 60 feet. Touch or a Study action with Investigation against the spell DC reveals it.") },
  },
  "Protection from Energy": {
    concentration: true,
    effect: { duration: minutes(60) },
    variants: [
      { name: "Acid", rules: { ...remind("Resist damage of type acid.") } },
      { name: "Cold", rules: { ...remind("Resist damage of type cold.") } },
      { name: "Fire", rules: { ...remind("Resist damage of type fire.") } },
      { name: "Lightning", rules: { ...remind("Resist damage of type lightning.") } },
      { name: "Thunder", rules: { ...remind("Resist damage of type thunder.") } },
    ],
  },
  "Protection from Evil and Good": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Aberrations, Celestials, Elementals, Fey, Fiends and Undead have Disadvantage attacking it and can't possess, Charm or Frighten it. It has Advantage on new saves against such effects already on it.") },
  },
  "Protection from Poison": {
    effect: { duration: minutes(60), ...remind("Clear existing poison. Grant poison damage resistance and advantage against poisoning.") },
  },
  "Raise Dead": {
    steps: {
      page: 310,
      from: [always(creatures(1), { on: "always", kind: "life", becomes: "alive" }, { on: "always", kind: "heal", amount: { flat: { base: 1 } } })],
      to: [always(creatures(1), { on: "always", kind: "life", becomes: "alive" }, { on: "always", kind: "heal", amount: { flat: { base: 1 } } }, effect("always"))],
    },
    effect: { duration: manual, ...remind("-4 to D20 Tests, easing by 1 after each Long Rest until gone.") },
  },
  "Rary's Telepathic Bond": {
    effect: { duration: minutes(60), ...remind("Only creatures that know a language. Telepathy at any distance on the same plane.") },
  },
  "Ray of Enfeeblement": {
    steps: {
      page: 311,
      from: [save(creatures(1), "con", effect("landed"))],
      to: [save(creatures(1), "con", effect("landed"), effect("resisted", "initial-success"))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...repeat("con"), ...remind("Disadvantage on Strength D20 Tests and subtract 1d8 from damage rolls.") },
    variants: [
      { name: "Initial success", rules: { duration: next("source", "start"), saves: [], ...remind("Disadvantage on its next attack roll.") } },
    ],
  },
  "Ray of Frost": {
    effect: { duration: next("source", "start"), ...remind("Reduce speed by ten.") },
  },
  "Ray of Sickness": {
    effect: { duration: next("source", "end"), ...impose("poisoned") },
  },
  "Regenerate": {
    effect: { duration: minutes(60), ...remind("Regains 1 HP. Severed parts regrow after 2 minutes.", "start") },
  },
  "Reincarnate": {
    steps: {
      page: 311,
      from: [],
      to: [always(humanoids(1), { on: "always", kind: "life", becomes: "alive" })],
    },
  },
  "Resistance": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Record the damage type. Reduce damage of that type by 1d4, once per turn.") },
  },
  "Resurrection": {
    steps: {
      page: 312,
      from: [always(creatures(1), { on: "always", kind: "life", becomes: "alive" }, { on: "always", kind: "heal", amount: "full" })],
      to: [always(creatures(1), { on: "always", kind: "life", becomes: "alive" }, { on: "always", kind: "heal", amount: "full" }, effect("always"))],
    },
    effect: { duration: manual, ...remind("-4 to D20 Tests, easing by 1 after each Long Rest until gone.") },
    variants: [
      { name: "Caster fatigue", rules: { ...remind("Only if the dead creature had been dead 365 days or more: no spellcasting and Disadvantage on D20 Tests until a Long Rest.") } },
    ],
  },
  "Reverse Gravity": {
    steps: {
      page: 312,
      from: [save(creatures(1), "dex", effect("landed"))],
      to: [held, save(area, "dex")],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("Creatures fall up unless anchored; a successful save grabs a fixed object. At the top they hover until the spell ends, then fall.") },
  },
  "Rope Trick": {
    effect: { duration: minutes(60), ...remind("Up to eight Medium or smaller creatures. No attacks or effects cross the portal; occupants see out. Contents drop out when it ends.") },
  },
  "Sanctuary": {
    // Whoever attacks it is tested.
    steps: {
      page: 313,
      from: [always(creatures(1), effect("always"))],
      to: [always(creatures(1), effect("always")), on(["trigger"], save(creatures(1), "wis"))],
    },
    effect: { duration: minutes(1), ...remind("A creature targeting it with an attack roll or damaging spell makes a Wisdom save or picks a new target or loses it. Areas still affect it. Ends if the warded creature makes an attack roll, casts a spell or deals damage.") },
  },
  "Scrying": {
    steps: {
      page: 313,
      from: [save(creatures(1), "wis", effect("landed"))],
      to: [save(creatures(1), "wis", effect("landed"), effect("resisted", "successful-save"))],
    },
    concentration: true,
    effect: { duration: minutes(10), ...remind("See and hear through an invisible sensor that stays within 10 feet of the target, or stays put at a location.") },
    variants: [
      { name: "Successful save", rules: { duration: minutes(1440), concentration: false, ...remind("Only this caster is barred from scrying on this target.") } },
    ],
  },
  "Searing Smite": {
    effect: { duration: minutes(1), ...repeat("con", "start"), ...remind("Takes the Fire damage, then makes the save.", "start") },
  },
  "See Invisibility": {
    effect: { duration: minutes(60), ...remind("Sees Invisible creatures and objects, and into the Ethereal Plane.") },
  },
  "Seeming": {
    effect: { duration: minutes(480) },
  },
  "Sending": {
    // The effect is only for somebody who blocks the sender.
    steps: {
      page: 314,
      from: [held],
      to: [on(["trigger"], always(creatures(1), effect("always")))],
    },
    effect: { duration: minutes(480), ...remind("Apply only if the recipient blocks this sender. Further attempts by that sender fail.") },
  },
  "Sequester": {
    steps: {
      page: 315,
      from: [always(creatures(1), effect("always"))],
      to: [always(creatures(1), effect("always", "creature"))],
    },
    effect: { duration: manual, ...impose("invisible"), ...remind("Can't be targeted by Divination, detected by magic or viewed remotely. Ends on damage or the recorded trigger. Select Creature for suspended animation.") },
    variants: [
      { name: "Creature", rules: { ...impose("invisible", "unconscious") } },
    ],
  },
  "Shapechange": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("The Temporary HP are granted once; remove what is left when the spell ends. A Magic action changes form without a new grant. Keep HP and your Intelligence, Wisdom and Charisma.") },
  },
  "Shield": {
    effect: { duration: next("source", "start"), ...remind("Raise AC by five including the triggering attack. Block Magic Missile.") },
  },
  "Shield of Faith": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("+2 AC.") },
  },
  "Shillelagh": {
    effect: { duration: minutes(1), ...remind("The held club or quarterstaff may use the spellcasting ability for attack and damage, with a d8 die (d10 at level 5, d12 at 11, 2d6 at 17), dealing Force or its normal type. Ends if recast or released.") },
  },
  "Shining Smite": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Attack rolls against it have Advantage. It sheds Bright Light 5 feet and gains nothing from being Invisible.") },
  },
  "Shocking Grasp": {
    effect: { duration: next("target", "start"), ...remind("Block opportunity attacks only.") },
  },
  "Silence": {
    steps: {
      page: 316,
      from: [held, always(area, effect("always", "inside"))],
      to: [held, on(["cast", "enters"], always(area, effect("always", "inside")))],
    },
    concentration: true,
    effect: { duration: minutes(10), ...remind("No sound in or through the sphere. Wholly inside: Deafened, immune to Thunder damage and unable to cast with a Verbal component.") },
    variants: [
      { name: "Inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("deafened"), ...remind("Immune to Thunder damage and can't cast with a Verbal component while wholly inside.") } },
    ],
  },
  "Silent Image": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Visual only. A Magic action moves it. Touch, or a Study action with Investigation against the spell DC, reveals it and lets the viewer see through it.") },
  },
  "Simulacrum": {
    effect: { duration: manual, ...remind("A Construct with half HP maximum that obeys and acts on your turn. No rests or levels; repaired only during your Long Rest within 5 feet, 100 GP per HP. Gone at 0 HP or on recast.") },
  },
  "Sleep": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("incapacitated"), ...repeat("wis", "end", "endRecipient", "manual"), ...remind("After one repeat save switch failures to unconscious for remaining time. Ends on damage or an action to shake within 5 feet. Creatures that don't sleep or are immune to Exhaustion succeed.") },
    variants: [
      { name: "Second failure", rules: { ...impose("unconscious"), saves: [], ...remind("Keep remaining time. Ends on damage or an action to shake within 5 feet.") } },
    ],
  },
  "Sleet Storm": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("40-foot-tall, 20-foot-radius area: Heavily Obscured, Difficult Terrain, flames doused. A failed save also ends Concentration.") },
    variants: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Slow": {
    concentration: true,
    effect: { duration: minutes(1), ...repeat("wis"), ...remind("Speed halved, -2 AC and Dexterity saves, no Reactions, an action or a Bonus Action but not both, only one attack when taking the Attack action, 25% chance a Somatic spell fails.") },
  },
  "Speak with Animals": {
    effect: { duration: minutes(10), ...remind("Understand and speak with Beasts, and use any Influence skill option on them.") },
  },
  "Speak with Dead": {
    steps: {
      page: 318,
      from: [held],
      to: [always(creatures(1), effect("always"))],
    },
    effect: { duration: minutes(10), ...remind("Ask up to five questions. The same corpse can't be targeted again for 10 days.") },
  },
  "Speak with Plants": {
    effect: { duration: minutes(10), ...remind("Choose terrain change and track plant assistance.") },
  },
  "Spider Climb": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Climb Speed equal to Speed, on walls and ceilings with hands free.") },
  },
  "Spike Growth": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("20-foot radius, Difficult Terrain: the damage counts for every 5 feet moved into or within it. Unseen casting: Search with Perception or Survival against the spell DC to spot it.") },
  },
  "Spirit Guardians": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Designated creatures are unaffected. Others within 15 feet have halved Speed and are tested at most once per turn. Necrotic if you are evil.") },
  },
  "Spiritual Weapon": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Attacks within 5 feet of it on casting and by a Bonus Action after moving it 20 feet.") },
  },
  "Staggering Smite": {
    effect: { duration: next("source", "end"), ...impose("stunned") },
  },
  "Starry Wisp": {
    effect: { duration: next("source", "end"), ...remind("Sheds Dim Light 10 feet and gains nothing from being Invisible.") },
  },
  "Stinking Cloud": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Heavily Obscured, 20-foot radius; strong wind disperses it.") },
    variants: [
      { name: "Poison", rules: { duration: manual, concentration: false, ...impose("poisoned"), ...remind("No action or Bonus Action. Clear at this turn’s end.") } },
    ],
  },
  "Stoneskin": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Resistance to Bludgeoning, Piercing and Slashing damage.") },
  },
  "Storm of Vengeance": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Change stage at your turn start.") },
    variants: [
      { name: "Turn 2", rules: { ...remind("Keep the storm's original expiry. 4d6 Acid to every creature and object under the cloud.") } },
      { name: "Turn 3", rules: { ...remind("Keep the storm's original expiry. Six different targets: Dexterity save, 10d6 Lightning, half on success.") } },
      { name: "Turn 4", rules: { ...remind("Keep the storm's original expiry. 2d6 Bludgeoning to every creature under the cloud.") } },
      { name: "Turns 5-10", rules: { ...remind("Keep the storm's original expiry. 1d6 Cold each turn. Difficult Terrain, Heavily Obscured, strong wind, no ranged weapon attacks.") } },
      { name: "Initial failure", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("deafened"), ...remind("Deafened for as long as the storm lasts. Change the storm's stage at your turn start.") } },
    ],
  },
  "Suggestion": {
    concentration: true,
    effect: { duration: minutes(480), ...impose("charmed"), ...remind("Record the suggestion. Ends when the task is completed or the caster or the caster's allies damage the target.") },
  },
  "Summon Aberration": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Beholderkin", rules: { ...remind("Use Beholderkin statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Mind Flayer", rules: { ...remind("Use Mind Flayer statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Slaad", rules: { ...remind("Use Slaad statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Beast": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Air", rules: { ...remind("Use Air statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Land", rules: { ...remind("Use Land statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Water", rules: { ...remind("Use Water statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Celestial": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Avenger", rules: { ...remind("Use Avenger statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Defender", rules: { ...remind("Use Defender statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Construct": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Clay", rules: { ...remind("Use Clay statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Metal", rules: { ...remind("Use Metal statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Stone", rules: { ...remind("Use Stone statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Dragon": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
  },
  "Summon Elemental": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Air", rules: { ...remind("Use Air statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Earth", rules: { ...remind("Use Earth statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Fire", rules: { ...remind("Use Fire statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Water", rules: { ...remind("Use Water statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Fey": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Fuming", rules: { ...remind("Use Fuming statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Mirthful", rules: { ...remind("Use Mirthful statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Tricksy", rules: { ...remind("Use Tricksy statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Fiend": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Demon", rules: { ...remind("Use Demon statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Devil", rules: { ...remind("Use Devil statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Yugoloth", rules: { ...remind("Use Yugoloth statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Undead": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Ghostly", rules: { ...remind("Use Ghostly statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Putrid", rules: { ...remind("Use Putrid statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Skeletal", rules: { ...remind("Use Skeletal statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Sunbeam": {
    steps: {
      page: 329,
      from: [held, save(area, "con", halved(dice(6, 8), "radiant"), effect("landed", "beam"))],
      to: [held, on(["cast", "action"], save(area, "con", halved(dice(6, 8), "radiant"), effect("landed", "beam")))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Magic action fires another 60-by-5-foot Line. Sunlight: Bright 30 feet, Dim 30 more.") },
    variants: [
      { name: "Beam", rules: { duration: next("source", "start"), concentration: false, ...impose("blinded"), ...remind("Blinded until the start of the caster's next turn.") } },
    ],
  },
  "Sunburst": {
    effect: { duration: minutes(1), ...impose("blinded"), ...repeat("con") },
  },
  "Swift Quiver": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("On casting and by a Bonus Action, make two attacks with an Arrow or Bolt weapon. The spell supplies nonmagical ammunition that vanishes after use.") },
  },
  "Symbol": {
    effect: { duration: manual, ...remind("Mark the trigger. Moving an inscribed object over 10 feet or dispelling ends a dormant glyph.") },
    variants: [
      { name: "Discord", rules: { duration: minutes(1), ...remind("Argues, can't communicate meaningfully and has Disadvantage on attacks and ability checks.") } },
      { name: "Fear", rules: { duration: minutes(1), ...impose("frightened"), ...remind("Moves at least 30 feet away from the glyph each turn if able.") } },
      { name: "Pain", rules: { duration: minutes(1), ...impose("incapacitated"), ...remind("Incapacitated for 1 minute.") } },
      { name: "Set the Trigger", rules: { ...remind("Record trigger and exceptions. Moving an inscribed object over 10 feet or dispelling ends the glyph.") } },
      { name: "Sleep", rules: { duration: minutes(10), ...impose("unconscious"), ...remind("Wakes on damage or an action to shake it awake.") } },
      { name: "Stunning", rules: { duration: minutes(1), ...impose("stunned"), ...remind("Stunned for 1 minute.") } },
      { name: "Activated", rules: { duration: minutes(10), ...remind("Creatures in the 60-foot glow at activation, or first entering or ending a turn there, are targeted once per turn. Death: Constitution save, 10d10 Necrotic, half on success. Con save for Pain; Wisdom for the others.") } },
    ],
  },
  "Synaptic Static": {
    effect: { duration: minutes(1), ...repeat("int"), ...remind("Apply d6 penalty on attacks, ability checks and concentration saves.") },
  },
  "Tasha's Bubbling Cauldron": {
    effect: { duration: minutes(10), ...remind("Immobile. A Bonus Action by you or an ally withdraws one potion; spellcasting modifier potions (minimum 1), the last ends the spell. Unused potions vanish if recast.") },
  },
  "Tasha's Hideous Laughter": {
    steps: {
      page: 331,
      from: [save(creatures(1, 1), "wis", effect("landed"))],
      to: [save(creatures(1, 1), "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
    },
    concentration: true,
    effect: { duration: minutes(1), ...impose("prone", "incapacitated"), ...repeat("wis"), ...remind("Repeat Wisdom save with advantage on damage. Prevent standing until released.", "damage") },
  },
  "Telekinesis": {
    steps: {
      page: 331,
      from: [held],
      to: [held, on(["cast", "action"], save(creatures(1), "str", effect("landed", "creature")))],
    },
    concentration: true,
    effect: { duration: minutes(10), ...remind("A Magic action acts on one creature or object; switching releases the last.") },
    variants: [
      { name: "Creature", rules: { duration: next("source", "end"), concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Moved up to 30 feet; Restrained, and suspended if lifted, until the end of your next turn. Huge or smaller only. Falls unless renewed by another failed save. Switching targets releases the previous one at once, even one suspended.") } },
      { name: "Object", rules: { ...remind("Huge or smaller only: an unattended object moves 30 feet; a worn or carried one needs the bearer to fail a Strength save. Switching targets releases the previous one at once, even a suspended creature.") } },
    ],
  },
  "Telepathy": {
    effect: { duration: minutes(1440), ...remind("Words and senses pass between you. Ends at once if you are no longer on the same plane.") },
  },
  "Teleportation Circle": {
    effect: { duration: next("source", "end"), ...remind("Close the portal after the caster's next turn.") },
  },
  "Tenser's Floating Disk": {
    effect: { duration: minutes(60), ...remind("Follows beyond 20 feet. Can't cross elevation changes of 10 feet or more. Ends over 500 pounds or if you are over 100 feet away.") },
  },
  "Thaumaturgy": {
    effect: { duration: minutes(1) },
    variants: [
      { name: "Altered Eyes", rules: { ...remind("Record eye appearance. At most three one-minute effects at once.") } },
      { name: "Booming Voice", rules: { ...remind("Advantage on Intimidation checks. At most three one-minute effects at once.") } },
      { name: "Fire Play", rules: { ...remind("Track changes to flames. At most three one-minute effects at once.") } },
      { name: "Tremors", rules: { ...remind("Mark area of harmless shaking. At most three one-minute effects at once.") } },
    ],
  },
  "Thunderous Smite": {
    effect: { duration: manual, ...impose("prone"), ...remind("Clear when the recipient stands.") },
  },
  "Time Stop": {
    effect: { duration: manual, ...remind("Take 1d4 + 1 turns in a row. Ends if an action or effect affects another creature or what it wears or carries, or if you move over 1,000 feet from where you cast it.") },
  },
  "Tongues": {
    effect: { duration: minutes(60), ...remind("Understands any spoken or signed language. Anyone who knows a language understands its speech or signs.") },
  },
  "Transport via Plants": {
    effect: { duration: minutes(1), ...remind("Any creature can spend 5 feet of movement to step into the plant and out of the destination plant.") },
  },
  "Tree Stride": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Once on each of your turns, 5 feet of movement to enter a same-kind tree and 5 to leave one within 500 feet. Must end each turn outside.") },
  },
  "True Polymorph": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Ends if the target dies or is destroyed. Held the full hour, switch to Sustained.") },
    variants: [
      { name: "Creature into Creature", rules: { ...remind("Temporary HP equal to the new form's HP, removed at the end. Keeps HP, Hit Dice, alignment and personality; no speech, spells or gear. In the first hour it also ends if the target dies or is destroyed. Held the full hour, switch to Sustained.") } },
      { name: "Creature into Object", rules: { ...remind("Uses the object's statistics; gear transforms too and no memory of the time remains. In the first hour it also ends if the target dies or is destroyed. Held the full hour, switch to Sustained.") } },
      { name: "Object into Creature", rules: { ...remind("Friendly, CR 9 or lower, obeys and acts after you. In the first hour it also ends if the target dies or is destroyed. Held the full hour, switch to Sustained and control ends.") } },
      { name: "Sustained", rules: { duration: manual, concentration: false, ...remind("Until dispelled. A creature made from an object is no longer controlled. Temporary HP from a new form vanishes when the spell ends.") } },
    ],
  },
  "True Seeing": {
    effect: { duration: minutes(60), ...remind("Truesight out to 120 feet.") },
  },
  "Tsunami": {
    // The wall moves over them, not they into the wall.
    steps: {
      page: 336,
      from: [
        held,
        save(area, "str", halved(dice(6, 10), "bludgeoning")),
        on(["enters"], save(area, "str", damage("landed", dice(5, 10), "bludgeoning"))),
      ],
      to: [held, save(area, "str", halved(dice(6, 10), "bludgeoning")), on(["casterTurnStart"], save(area, "str", damage("landed", dice(5, 10), "bludgeoning")))],
    },
    concentration: true,
    effect: { duration: { kind: "rounds", count: 6, anchor: "source", boundary: "start" }, ...remind("At your turn start the wall and those in it move 50 feet away; Huge or smaller creatures inside or swept into are tested once per round. At the end of that turn of yours it loses 50 feet of height and later rounds lose 1d10 damage, ending at 0 height. Caught creatures need Athletics against the spell DC to move; leaving the wall they fall.") },
  },
  "Unseen Servant": {
    effect: { duration: minutes(60), ...remind("AC 10, 1 HP. A Bonus Action moves it 15 feet to interact; it can't attack. Ends at 0 HP or if a task takes it over 60 feet from you.") },
  },
  "Vampiric Touch": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Magic action each turn repeats the attack, healing you half the damage dealt.") },
  },
  "Vicious Mockery": {
    effect: { duration: next("target", "end"), ...remind("Spend disadvantage on the next attack.") },
  },
  "Vitriolic Sphere": {
    effect: { duration: next("target", "end"), ...remind("Takes the later Acid damage at the end of this turn.", "end") },
  },
  "Wall of Fire": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Opaque. A creature entering the wall first time on a turn or ending a turn inside or within 10 feet of the hot side takes the damage.") },
  },
  "Wall of Force": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Invisible. Nothing passes physically or ethereally. Immune to damage and Dispel Magic; Disintegrate destroys it.") },
  },
  "Wall of Ice": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("AC 12, 30 HP per 10-foot section; immune Cold, Poison and Psychic, vulnerable to Fire. A destroyed section leaves frigid air: a creature crossing it is tested at most once per turn.") },
  },
  "Wall of Stone": {
    // The save is to get out.
    steps: {
      page: 339,
      from: [save(creatures(1), "dex", effect("landed"))],
      to: [held, save(area, "dex")],
    },
    concentration: true,
    effect: { duration: minutes(10), ...remind("Each panel: AC 15, 30 HP per inch, immune Poison and Psychic. Held the full duration it becomes permanent.") },
    variants: [
      { name: "Permanent", rules: { duration: manual, concentration: false, ...remind("Wall persists until destroyed. It can't be dispelled.") } },
    ],
  },
  "Wall of Thorns": {
    concentration: true,
    effect: { duration: minutes(10), ...remind("Blocks sight; each foot through it costs 4. The later damage is Slashing, at most once per turn.") },
  },
  "Warding Bond": {
    effect: { duration: minutes(60), ...remind("Within 60 feet the target has +1 AC and saves and Resistance to all damage, and you take the same damage it takes. Ends if you drop to 0 HP, you separate over 60 feet or it is recast on either of you.") },
  },
  "Water Breathing": {
    effect: { duration: minutes(1440), ...remind("Breathes underwater and keeps normal breathing.") },
  },
  "Water Walk": {
    effect: { duration: minutes(60), ...remind("Walks on liquids; a Bonus Action passes into or out of them. A fall goes through the surface. Lava still burns.") },
  },
  "Web": {
    concentration: true,
    effect: { duration: minutes(60), ...remind("Difficult Terrain, Lightly Obscured. Unless anchored between two solid masses or layered across a floor, wall or ceiling, the webs collapse and the spell ends at your next turn start.") },
    variants: [
      { name: "Trapped", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Ends on leaving or losing the webs, or an action with Athletics against the spell save DC.") } },
      { name: "Burning", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...remind("Note when the 5-foot cube caught fire; it burns away 1 round later, so clear it then. A creature starting its turn in the fire takes the Fire damage.") } },
    ],
  },
  "Weird": {
    concentration: true,
    effect: { duration: minutes(1), ...impose("frightened"), ...repeat("wis"), ...remind("A failed repeat save deals the later Psychic damage.") },
  },
  "Wind Walk": {
    // The caster travels too. Each can turn back with an action of its own.
    steps: {
      page: 341,
      from: [always(creatures(11), effect("always"))],
      to: [held, always(creatures(10), effect("always")), on(["trigger"], always(affected, effect("always", "transformation")))],
    },
    effect: { duration: minutes(480), ...remind("You and up to ten: Fly Speed 300 feet, hover, immune to Prone, Resistance to Bludgeoning, Piercing and Slashing; only Dash or a Magic action to revert. Track transformations per traveler.") },
    variants: [
      { name: "Transformation", rules: { duration: minutes(1), ...impose("stunned"), ...remind("Reverting from cloud takes this minute Stunned. Returning to cloud also takes a Magic action and a minute, with no stun. The spell's own expiry is unchanged.") } },
      { name: "Descent", rules: { duration: minutes(1), ...remind("Flying as the spell ends, it descends 60 feet a round and lands safely; still aloft after 1 minute, it falls.") } },
    ],
  },
  "Wind Wall": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("Keeps out gases and gaseous creatures; Small or smaller flyers can't pass. Arrows and similar miss targets behind it; boulders and siege shot pass.") },
  },
  "Wish": {
    // It copies another spell, or does what the table agrees on. The effect is only the stress.
    steps: {
      page: 341,
      from: [held],
      to: [],
    },
    effect: { duration: manual, ...remind("Stress only from a use other than duplicating a spell: until a Long Rest each spell you cast deals you 1d10 Necrotic per spell level, which nothing can reduce or prevent. Separately, Strength is 3 for 2d4 days (each day of light rest counts as two). Also roll the 33% chance that you can never cast Wish again.") },
    variants: [
      { name: "Reshape Reality", rules: { ...remind("Record the agreed change and ending criteria.") } },
      { name: "Resistance", rules: { ...remind("Up to ten creatures, permanent Resistance to one damage type.") } },
      { name: "Spell Immunity", rules: { duration: minutes(480), ...remind("Up to ten creatures, all immune to the same spell or magical effect.") } },
    ],
  },
  "Witch Bolt": {
    // The arc holds the target even after a miss.
    steps: {
      page: 343,
      from: [held, attack("ranged", damage("landed", dice(2, 12, 1), "lightning")), on(["bonusAction"], always(area, damage("always", dice(1, 12), "lightning")))],
      to: [
        attack("ranged", damage("landed", dice(2, 12, 1), "lightning"), effect("always")),
        on(["bonusAction"], always({ who: "affected" }, damage("always", dice(1, 12), "lightning"))),
      ],
    },
    concentration: true,
    effect: { duration: minutes(1), ...remind("A Bonus Action on later turns deals the later Lightning damage, even after a miss. Ends if the target leaves range or has Total Cover.") },
  },
  "Wrathful Smite": {
    effect: { duration: minutes(1), ...impose("frightened"), ...repeat("wis") },
  },
  "Yolande's Regal Presence": {
    concentration: true,
    effect: { duration: minutes(1), ...remind("At most once per turn, when the 10-foot Emanation moves onto a creature you see, or one enters or ends a turn there, you can force the save. A failure also allows a 10-foot push.") },
    variants: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Zone of Truth": {
    steps: {
      page: 343,
      from: [held, on(["enters", "targetTurnStart"], save(area, "cha", effect("landed")))],
      to: [held, on(["enters", "targetTurnStart"], save(area, "cha", effect("landed", "bound-to-truth")))],
    },
    effect: { duration: minutes(10), ...remind("A creature is tested again even after an earlier failure. You know the result. A creature that failed can't deliberately lie inside.") },
    variants: [
      { name: "Bound to truth", rules: { duration: manual, ...remind("Can't speak a deliberate lie inside the zone. Clear when it ends.") } },
    ],
  },
};

export const variantKey = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "");

export function effectOf({ effect, variants, bySlot }: SpellRule): SpellEffect | undefined {
  return effect && {
    ...effect,
    ...(variants && { variants: variants.map(({ name, rules }) => ({ key: variantKey(name), name, rules })) }),
    ...(bySlot && { bySlot }),
  };
}

/** The effect of a revised spell for a cast at a fixed level, as an item or a monster makes it. Without a level it is the spell's own. */
export function fixedCastEffect(name: string, castLevel?: number): EffectPreset | undefined {
  const { concentration = false, ...rule } = SPELL_RULES[name] ?? {};
  return spellEffectPreset({ name, level: 0, concentration, cast: { steps: [], effect: effectOf(rule) } }, { castLevel });
}

const amountsOf = (steps: CastStep[]) => steps.flatMap(({ results }) => results.flatMap(result =>
  "amount" in result && typeof result.amount === "object" ? [result.amount] : [])).flatMap(({ dice: roll, flat }) => [
  ...(roll ? [`${roll.base}d${roll.sides}`] : []), ...(flat ? [String(flat.base)] : []),
]);

/** An amount that a correction adds must be one the record prints, so a changed number is never covered by an old row. */
function printsAdded({ from, to }: Correction, spell: Record<string, unknown>): boolean {
  const read = new Set(amountsOf(from));
  const printed = new Set(JSON.stringify(spell.entries ?? []).match(/\b\d+(?:d\d+)?\b/g));
  return amountsOf(to).every(amount => read.has(amount) || printed.has(amount));
}

/** What casting an imported spell does: derived from its record, with what SPELL_RULES says about a revised one. */
export function spellCastOf(spell: Record<string, unknown>): SpellCast {
  const name = asString(spell.name)?.trim() ?? "";
  if (spell.source !== "XPHB" || !Object.hasOwn(SPELL_RULES, name)) return deriveSpellCast(spell);
  const rule = SPELL_RULES[name];
  const derived = deriveSpellCast(spell, effectOf(rule) ?? null);
  const { steps: correction } = rule;
  return correction && spell.page === correction.page && isDeepStrictEqual(derived.steps, correction.from) && printsAdded(correction, spell)
    ? { ...derived, steps: correction.to } : derived;
}
