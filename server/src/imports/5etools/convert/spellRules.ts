import { isDeepStrictEqual } from "node:util";
import type { SpellCast, SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import { rollBonus, ac, allBut, ANY_DAMAGE, change, defend, enchanted, extra, growing, HANDS, impose, manual, MELEE, minutes, next, remind, repeat, toHit, WEAPON, WEAPON_DAMAGE, whileConcentrating } from "./effectRules.js";
import { OTHER_SPELL_RULES } from "./otherSpellRules.js";
import { asString } from "./primitives.js";
import { deriveSpellCast } from "./spell-cast.js";
import {
  affected, always, area, attack, creatures, damage, dice, effect, halved, held, humanoids, on, only, OUTSIDERS, released, RETURNS, save, SKILLS, SUMMON_GONE,
  type Correction, type SpellRule,
} from "./spellRule.js";

/** What the caster chooses at the cast. A variant replaces the reminder, so each one says everything. */
const ABILITIES = ["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"];
const hexed = (ability: string) => `It has Disadvantage on checks with ${ability}. If the target drops to 0 HP, even while making death saves, you may transfer the curse to a new creature as a Bonus Action on a later turn. Keep concentration and remaining time.`;
const HEX = change(extra("1d6", "necrotic", { of: "caster" }));

/** The revised book by printed name. A spell without a row leaves only what its text says. */
export const SPELL_RULES: Record<string, SpellRule> = {
  "Aid": {
    steps: {
      page: 239,
      from: [always(creatures(3), effect("always"))],
      to: [always(creatures(3), { on: "always", kind: "heal", amount: { flat: { base: 5, perLevel: 5 } } }, effect("always"))],
    },
    effect: { duration: minutes(480), afterwards: "What Aid added goes from both its current Hit Points and its maximum, unless that was put right already.", ...remind("Raises the Hit Point maximum by the same amount.") },
  },
  "Alarm": {
    effect: { duration: minutes(480), ...remind("Record the perimeter, exempt creatures and alert method.") },
    variants: [
      { name: "Audible Alarm", rules: { ...remind("A touch or entry by a creature that isn't exempt rings a handbell for 10 seconds, heard within 60 feet of the ward.") } },
      { name: "Mental Alarm", rules: { ...remind("A touch or entry by a creature that isn't exempt pings the caster within 1 mile of the ward and wakes them if asleep.") } },
    ],
  },
  "Alter Self": {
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
    effect: { duration: minutes(1440), losesTempHp: true, ...remind("The Temporary HP are granted once, never again on a later transformation. Each target can revert as a Bonus Action, which ends it for that target only. Transformed targets can't cast spells or use their equipment. A Magic action on later turns transforms them again.") },
    note: "Temporary HP: the Hit Points of each target's first form.",
  },
  "Animate Dead": {
    effect: { duration: minutes(1440), ...remind("Raise one servant, or renew control of up to four before their 24 hours end, plus two per slot level above 3. A Bonus Action commands them within 60 feet. Without orders they Dodge.") },
  },
  "Animate Objects": {
    effect: { duration: minutes(1), afterwards: "The objects are inanimate again. Take them off the board.", ...remind("A Bonus Action commands the objects within 500 feet. At 0 HP an object reverts and takes the excess damage. Slam damage rises per slot level above 5 by 1d4 (Medium or smaller), 1d6 (Large) or 1d12 (Huge).") },
  },
  "Antilife Shell": {
    effect: { duration: minutes(60), ...remind("A 10-foot Emanation: creatures other than Constructs and Undead can't pass or reach through, though spells and Ranged or Reach weapons can. The spell ends if your movement forces an affected creature through.") },
  },
  "Antimagic Field": {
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
    effect: { duration: minutes(60), ...remind("Move the invisible sensor separately. Its caster remains visible.") },
  },
  "Arcane Gate": {
    effect: { duration: minutes(10), ...remind("The portals block sight and work only from their open sides. A Bonus Action changes the facing.") },
  },
  "Arcane Lock": {
    effect: { duration: manual, ...remind("Record who can open it and any password until dispelled. The password spoken within 5 feet unlocks it for 1 minute.") },
  },
  "Arcane Vigor": {
    note: "Roll one or two of your unspent Hit Point Dice, one more per slot level above 2, and add your spellcasting modifier.",
  },
  "Armor of Agathys": {
    effect: { duration: minutes(60), endsWithoutTempHp: true, ...remind("A creature hitting with a melee attack roll takes the Cold damage.") },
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
    effect: { duration: minutes(10), ...remind("You and allies within 30 feet have Resistance to Necrotic damage and can't have Hit Point maximums reduced. An ally with 0 HP starting its turn there is healed.") },
  },
  "Aura of Purity": {
    effect: { duration: minutes(10), ...remind("You and allies within 30 feet have Resistance to Poison damage and Advantage on saves to avoid or end Blinded, Charmed, Deafened, Frightened, Paralyzed, Poisoned or Stunned.") },
  },
  "Aura of Vitality": {
    steps: {
      page: 244,
      from: [held, on(["casterTurnStart"], always(creatures(1), { on: "always", kind: "heal", amount: { dice: { base: 2, sides: 6 } } }))],
      to: [held, on(["cast", "casterTurnStart"], always(creatures(1), { on: "always", kind: "heal", amount: dice(2, 6) }))],
    },
    effect: { duration: minutes(1), ...remind("On casting and at the start of each of your turns, you can heal one creature within 30 feet.") },
  },
  "Awaken": {
    effect: { duration: minutes(43200), ...impose("charmed"), ...remind("The charm ends early only if you or your allies damage the target.") },
  },
  "Bane": {
    effect: { duration: minutes(1), ...change(toHit("-1d4"), rollBonus("save", "-1d4")) },
  },
  "Banishing Smite": {
    effect: { duration: minutes(1), ...impose("incapacitated"), ...remind("The save is only for a target left with 50 HP or fewer."), afterwards: RETURNS },
  },
  "Banishment": {
    effect: { duration: minutes(1), ...impose("incapacitated"), afterwards: `${RETURNS} An Aberration, Celestial, Elemental, Fey or Fiend kept away the full minute stays gone.` },
  },
  "Barkskin": {
    effect: { duration: minutes(60), ...change({ kind: "atLeast", to: "ac", amount: 17 }) },
  },
  "Beacon of Hope": {
    effect: { duration: minutes(1), ...remind("Maximize healing and check Wisdom and death saves.") },
  },
  "Beast Sense": {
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
    effect: { duration: minutes(1), ...remind("Record the curse and its ability.") },
    variants: [
      { name: "Ability penalty", rules: { ...remind("Disadvantage on checks and saves with the chosen ability.") } },
      { name: "Attack penalty", rules: { ...remind("Disadvantage on attack rolls against the caster.") } },
      { name: "Compelled dodge", rules: { ...repeat("wis", "start", "manual", "manual"), ...remind("In combat, on a failed save it must take the Dodge action this turn. The curse continues either way.", "start") } },
      { name: "Extra necrotic damage", rules: { reminders: [], ...change(extra("1d8", "necrotic", { of: "caster", with: ANY_DAMAGE })) } },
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
    effect: { duration: minutes(1), ...remind("The hand has AC 20 and HP equal to your Hit Point maximum; the spell ends at 0. A Bonus Action moves it up to 60 feet and uses one maneuver.") },
    variants: [
      { name: "Grasping Hand", rules: { ...impose("grappled"), ...remind("Escape DC is the caster's spell save DC. A Bonus Action crushes for 4d6 plus spellcasting modifier Bludgeoning, +2d6 per slot level above 5.") } },
      { name: "Interposing Hand", rules: { ...remind("Half Cover against attacks and effects from or through the hand. Its space is Difficult Terrain for enemies.") } },
    ],
  },
  "Blade Barrier": {
    effect: { duration: minutes(10), ...remind("The wall gives Three-Quarters Cover and is Difficult Terrain. A creature is tested at most once per turn.") },
  },
  "Blade Ward": {
    effect: { duration: minutes(1), ...remind("Subtract d4 from incoming attacks.") },
  },
  "Bless": {
    effect: { duration: minutes(1), ...change(toHit("1d4"), rollBonus("save", "1d4")) },
  },
  "Blight": {
    note: "A Plant creature fails at once.",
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
    effect: { duration: minutes(1), afterwards: "A caster still in the Ethereal Plane is back, in a free space within 10 feet of the one left.", ...remind("Roll 1d6 at the end of each turn. On 4-6 the caster is in the Ethereal Plane until the start of their next turn, then returns within 10 feet of the space left.") },
  },
  "Blur": {
    effect: { duration: minutes(1), ...remind("Check attacker senses before applying disadvantage.") },
  },
  "Call Lightning": {
    effect: { duration: minutes(10), ...remind("A Magic action calls another bolt within 5 feet of the point. It deals 1d10 more if the spell took over a storm.") },
  },
  "Calm Emotions": {
    effect: { duration: minutes(1), ...remind("Choose immunity to charm and fear or indifference for each creature that fails.") },
    variants: [
      { name: "Suppress charm and fear", rules: { ...defend({ conditionImmune: ["charmed", "frightened"] }), ...remind("Charmed and Frightened that it had are suppressed and resume if still running when this ends.") } },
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
  "Chromatic Orb": {
    note: "Equal numbers on two d8s: a new attack with new damage on another target within 30 feet. At most one leap per slot level, and never the same creature twice.",
  },
  "Circle of Power": {
    effect: { duration: minutes(10), ...remind("You and allies within 30 feet have Advantage on saves against spells and magical effects, and take no damage on a successful save that would halve it.") },
  },
  "Clairvoyance": {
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
    effect: { duration: minutes(1), ...remind("A creature takes the damage at most once per turn, also when the Cube moves onto it. A Magic action moves it up to 30 feet.") },
  },
  "Cloudkill": {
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
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Choose direction and repeat Wisdom save after compelled movement.") },
  },
  "Confusion": {
    effect: { duration: minutes(1), ...repeat("wis"), reminders: [
      { context: "active", text: "No Bonus Actions or Reactions." },
      { context: "start", text: "Roll 1d10: 1, move in a random direction (1d4) with no action; 2-6, no movement or action; 7-8, one melee attack on a random creature in reach without moving; 9-10, act freely. The area radius grows 5 feet per slot level above 4." },
    ] },
  },
  "Conjure Animals": {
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
    effect: { duration: minutes(10), ...remind("For each creature you see in the Cylinder choose healing or damage, at most once per turn. When you move on your turn, you can move it up to 30 feet, and moving onto a creature counts.") },
  },
  "Conjure Elemental": {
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
    effect: { duration: minutes(10), ...remind("A Bonus Action on later turns teleports the spirit up to 30 feet and attacks within 5 feet of it.") },
    variants: [
      { name: "Spirit fear", rules: { duration: next("source", "start"), concentration: false, ...impose("frightened"), ...remind("Frightened of both the caster and the spirit.") } },
    ],
  },
  "Conjure Minor Elementals": {
    effect: { duration: minutes(10), ...change(extra(growing("slot", ...[4, 5, 6, 7, 8, 9].map((slot): [number, string] => [slot, `${slot - 2}d8`])), ["acid", "cold", "fire", "lightning"], { when: "against a creature within 15 feet" })),
      ...remind("The ground within 15 feet is Difficult Terrain for your enemies.") },
  },
  "Conjure Woodland Beings": {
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
    effect: { duration: minutes(10) },
    variants: [
      { name: "Flood", rules: { ...remind("A wave repeats at the start of your next turn while the flood lasts. A Magic action switches or repeats the effect.") } },
      { name: "Part Water", rules: { ...remind("When it ends or you switch, the water refills the trench over one round. A Magic action switches or repeats the effect.") } },
      { name: "Redirect Flow", rules: { ...remind("Water in the area flows as directed until you switch with a Magic action.") } },
      { name: "Whirlpool", rules: { ...remind("Creatures in water within 25 feet are pulled 10 feet. Creatures are tested on first entering on a turn or ending one inside. Leaving takes an action and Athletics against your spell save DC.") } },
    ],
  },
  "Control Weather": {
    effect: { duration: minutes(480), ...remind("Record the weather stage. A change takes 1d4 × 10 minutes. The spell ends if you go indoors.") },
  },
  "Cordon of Arrows": {
    effect: { duration: minutes(480), ...remind("Ignores you and designated creatures. Others take a shot when they come within 30 feet or end a turn there. Each shot uses one piece; the spell ends when none remain. Four pieces, plus two per slot level above 2.") },
  },
  "Counterspell": {
    note: "A failure wastes the other spell and its action, but not its slot.",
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
    effect: { duration: minutes(1), ...impose("charmed"), ...repeat("wis"), ...remind("Before moving, it must use its action for a melee attack on a creature you choose; it acts normally if none is chosen or in reach. Take the Magic action on each of your turns or the spell ends.") },
  },
  "Crusader's Mantle": {
    effect: { duration: minutes(1), ...change(extra("1d4", "radiant", { with: HANDS })), ...remind("Only within 30 feet of the caster.") },
  },
  "Dancing Lights": {
    effect: { duration: minutes(1), ...remind("A Bonus Action moves the lights up to 60 feet. Each stays within 20 feet of another and vanishes beyond range.") },
  },
  "Darkness": {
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
      to: [held, on(["ends"], save(area, "dex", halved(dice(12, 6, 1), "fire")))],
    },
    effect: { duration: minutes(1), afterwards: "Add 1d6 to the roll by hand for each turn the caster ended while the bead waited.", reminders: [
      { context: "end", text: "The damage rises by 1d6 at the end of each of your turns while the bead waits." },
      { context: "active", text: "The spell ends as the bead detonates, so end it then. A creature touching the bead makes a Dexterity save: failure detonates it; success lets it throw the bead 40 feet, detonating on a creature's space or a solid object. The blast has a 20-foot radius; unworn, uncarried flammables burn." },
    ] },
  },
  "Demiplane": {
    // Those who leave as the door vanishes.
    steps: {
      page: 261,
      from: [held],
      to: [held, on(["ends"], always(area, effect("always", "knocked-prone")))],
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
    effect: { duration: minutes(10) },
  },
  "Detect Magic": {
    effect: { duration: minutes(10) },
  },
  "Detect Poison and Disease": {
    effect: { duration: minutes(10) },
  },
  "Detect Thoughts": {
    // Probing deeper.
    steps: {
      page: 262,
      from: [held],
      to: [held, on(["action"], save(creatures(1), "wis"))],
    },
    effect: { duration: minutes(1), ...remind("A Magic action on later turns activates either detection effect.") },
    variants: [
      { name: "Read Thoughts", rules: { ...remind("A target with no language or telepathy yields nothing. A Magic action on your next turn can probe deeper, forcing a Wisdom save; success ends the spell. The target knows, and until your attention shifts it can use an action for Intelligence (Arcana) against your spell save DC to end the spell.") } },
      { name: "Sense Thoughts", rules: { ...remind("Senses thinking creatures within 30 feet that know a language or are telepathic. 1 foot of stone, dirt or wood, 1 inch of metal or thin lead blocks it. A Magic action switches effect.") } },
    ],
  },
  "Dimension Door": {
    note: "If the destination is occupied, nobody teleports and each traveler takes 4d6 Force.",
  },
  "Disguise Self": {
    effect: { duration: minutes(60) },
  },
  "Disintegrate": {
    note: "A creature that this leaves at 0 HP is dust, and only True Resurrection or Wish brings it back.",
  },
  "Dispel Evil and Good": {
    // Dismissal.
    steps: {
      page: 263,
      from: [held],
      to: [held, on(["action"], save(only(creatures(1), ...OUTSIDERS), "cha"))],
    },
    effect: { duration: minutes(1), ...remind("Celestials, Elementals, Fey, Fiends and Undead have Disadvantage attacking you. Break Enchantment or Dismissal ends the spell early.") },
  },
  "Dispel Magic": {
    note: "Ends a spell of up to the slot's level. A higher one takes an ability check with your spellcasting ability, DC 10 + its level.",
  },
  "Divination": {
    effect: { duration: manual, ...remind("Count this caster's uses of this spell. Each cast after the first adds 25% to the risk of no answer. Reset after a long rest.") },
  },
  "Divine Favor": {
    effect: { duration: minutes(1), ...change(extra("1d4", "radiant", { with: WEAPON })) },
  },
  "Divine Smite": {
    note: "1d8 more against a Fiend or an Undead.",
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
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    bySlot: [{ from: 5, duration: minutes(10) }, { from: 6, duration: minutes(60) }, { from: 7, duration: minutes(480) }],
  },
  "Dominate Monster": {
    steps: {
      page: 265,
      from: [save(creatures(1), "wis", effect("landed"))],
      to: [save(creatures(1), "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
    },
    effect: { duration: minutes(60), ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    bySlot: [{ from: 9, duration: minutes(480) }],
  },
  "Dominate Person": {
    steps: {
      page: 266,
      from: [save(humanoids(1), "wis", effect("landed"))],
      to: [save(humanoids(1), "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
    },
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Repeat Wisdom on damage and check caster reaction use.", "damage") },
    bySlot: [{ from: 6, duration: minutes(10) }, { from: 7, duration: minutes(60) }, { from: 8, duration: minutes(480) }],
  },
  "Dragon's Breath": {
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
    effect: { duration: minutes(1), ...remind("Difficult Terrain. Grounded creatures are tested on casting and at the end of each of your turns. A failure also ends Concentration.") },
    variants: [
      { name: "Fissures", rules: { ...remind("At the end of the casting turn 1d6 fissures open; a creature in one's space makes a Dexterity save or falls in.") } },
      { name: "Structures", rules: { ...remind("Structures take 50 Bludgeoning on casting and at each of your turn ends and collapse at 0 HP. Creatures within half its height make a Dexterity save: 12d6 Bludgeoning, Prone and buried (action and DC 20 Athletics to escape); success halves the damage only.") } },
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Elemental Weapon": {
    effect: { duration: minutes(60), ...remind("Choose the element.") },
    variants: ["Acid", "Cold", "Fire", "Lightning", "Thunder"].map(name => ({ name, rules: { reminders: [], ...change(
      toHit(growing("slot", [3, 1], [5, 2], [7, 3]), { with: ["this"] }), extra(growing("slot", [3, "1d4"], [5, "2d4"], [7, "3d4"]), name.toLowerCase(), { with: ["this"] })) } })),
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
    effect: { duration: minutes(1) },
    variants: [
      { name: "Enlarge", rules: { ...change(extra("1d4", undefined, { with: HANDS })), ...remind("One size larger, with its weapons. Advantage on Strength checks and saves.") } },
      { name: "Reduce", rules: { ...change(extra("-1d4", undefined, { with: HANDS })), ...remind("One size smaller, with its weapons. Disadvantage on Strength checks and saves. A hit still deals at least 1.") } },
    ],
  },
  "Ensnaring Strike": {
    effect: { duration: minutes(1), ...impose("restrained"), ...remind("Takes the Piercing damage at the start of its turns. It or a creature in reach can use an action for Athletics against the spell DC to end the spell.", "start") },
  },
  "Entangle": {
    effect: { duration: minutes(1), ...remind("Mark difficult terrain. The caster is never caught.") },
    variants: [
      { name: "Initial failure", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Keep difficult terrain. On a successful Strength (Athletics) action check against the spell DC, release only that recipient.") } },
    ],
  },
  "Enthrall": {
    effect: { duration: minutes(1), ...change(rollBonus("check", -10, { only: { skills: ["perception"] } })) },
  },
  "Etherealness": {
    effect: { duration: minutes(480), afterwards: "The travelers return where they are. In an occupied space, move one to the nearest free space: it takes Force damage equal to twice the feet moved.", ...remind("From slot 8, up to three willing creatures including you per slot level above 7, all within 10 feet.") },
  },
  "Evard's Black Tentacles": {
    effect: { duration: minutes(1), ...remind("Difficult Terrain. A creature is tested at most once per turn.") },
    variants: [
      { name: "Trapped", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("An action and Athletics against the spell save DC ends it for that creature. Ends with the area.") } },
    ],
  },
  "Expeditious Retreat": {
    effect: { duration: minutes(10), ...remind("Can take the Dash action as a Bonus Action.") },
  },
  "Eyebite": {
    effect: { duration: minutes(1), ...remind("A Magic action on each later turn targets another creature within 60 feet, never one that already saved against this casting.") },
    variants: [
      { name: "Asleep", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("unconscious"), ...remind("Wakes on damage or when another creature uses an action to shake it.") } },
      { name: "Panicked", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("frightened"), ...remind("Each turn it must Dash away by the safest, shortest route. Ends once it is at least 60 feet away and can't see the caster.") } },
      { name: "Sickened", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("poisoned"), ...remind("Track poison for the remaining spell time.") } },
    ],
  },
  "Faerie Fire": {
    effect: { duration: minutes(1), ...remind("Objects in the area and affected creatures shed Dim Light in 10 feet and gain nothing from being Invisible. Attackers who can see them have Advantage.") },
  },
  "Fear": {
    steps: {
      page: 271,
      from: [save(area, "wis", effect("landed"))],
      to: [save(area, "wis", effect("landed")), on(["targetTurnEnd"], save(affected, "wis", released))],
    },
    effect: { duration: minutes(1), ...impose("frightened"), ...remind("Drops what it holds. Each turn it Dashes away by the safest route unless it can't move. Ending a turn without line of sight to the caster, it makes a Wisdom save; success ends the spell on it.") },
  },
  "Feather Fall": {
    effect: { duration: minutes(1), ...remind("Falls 60 feet per round and takes no damage from landing. The spell ends for each creature as it lands.") },
  },
  "Feign Death": {
    effect: { duration: minutes(60), ...impose("blinded", "incapacitated"), ...defend({ resist: allBut("psychic"), conditionImmune: ["poisoned"] }), ...remind("Appears dead. Speed 0.") },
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
    effect: { duration: minutes(1440), ...remind("While on the same plane you know the distance and direction to the destination and the most direct path at each choice.") },
  },
  "Finger of Death": {
    // Whoever it kills can be buried at once, and a reminder on them with them. The table adds it, on the caster.
    effect: { duration: next("source", "start"), ...remind("Only a Humanoid killed by this spell rises, at the start of your next turn, as a Zombie that follows your verbal orders.") },
  },
  "Fire Shield": {
    effect: { duration: minutes(10) },
    variants: [
      { name: "Warm", rules: { ...defend({ resist: ["cold"] }), ...remind("A creature within 5 feet that hits you with a melee attack roll takes Fire damage.") } },
      { name: "Chill", rules: { ...defend({ resist: ["fire"] }), ...remind("A creature within 5 feet that hits you with a melee attack roll takes Cold damage.") } },
    ],
  },
  "Flame Blade": {
    effect: { duration: minutes(10), ...remind("A Magic action attacks with the blade. A released blade vanishes; a Bonus Action evokes it again.") },
  },
  "Flaming Sphere": {
    // Rolling it into somebody, not walking into it.
    steps: {
      page: 275,
      from: [held, on(["enters", "targetTurnEnd"], save(area, "dex", halved(dice(2, 6, 1), "fire")))],
      to: [held, on(["targetTurnEnd", "bonusAction"], save(area, "dex", halved(dice(2, 6, 1), "fire")))],
    },
    effect: { duration: minutes(1), ...remind("A Bonus Action moves it up to 30 feet; entering a creature's space forces its save and stops the sphere for the turn, even on a success. So does ending a turn within 5 feet. Unworn, uncarried flammables it touches burn.") },
  },
  "Flesh to Stone": {
    steps: {
      page: 275,
      from: [save(creatures(1), "con", effect("landed"))],
      to: [save(creatures(1), "con", effect("landed"), effect("resisted", "initial-success"))],
    },
    effect: { duration: minutes(1), ...impose("restrained"), ...repeat("con", "end", "manual", "manual"), ...remind("Count three successes or failures. At three failures switch to stone for remaining duration and check permanence.") },
    variants: [
      { name: "Initial success", rules: { duration: next("source", "start"), concentration: false, conditions: [], saves: [], ...remind("Speed zero.") } },
      { name: "Stone", rules: { ...impose("petrified"), saves: [], ...remind("Petrified. If Concentration lasts the full duration, switch to Permanent stone.") } },
      { name: "Permanent stone", rules: { duration: manual, concentration: false, ...impose("petrified"), saves: [], ...remind("Petrified until Greater Restoration or similar magic ends it.") } },
    ],
  },
  "Fly": {
    effect: { duration: minutes(10), afterwards: "It falls if it is still aloft.", ...remind("Fly Speed 60 feet and can hover.") },
  },
  "Fog Cloud": {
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
    effect: { duration: minutes(10), ...defend({ resist: ["radiant"] }, extra("2d6", "radiant", { with: MELEE, reach: "melee" })), ...remind("A Reaction after damage from a visible creature within 60 feet can force a save.") },
    variants: [
      { name: "Retaliation", rules: { duration: next("source", "end"), concentration: false, ...defend(), ...impose("blinded"), ...remind("Blinded until the end of the caster's next turn.") } },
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
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("Ends if the target takes damage or the caster makes an attack roll, deals damage or forces a save. The target then knows it was Charmed. It succeeds automatically against this caster's Friends for 24 hours.") },
    variants: [
      { name: "Repeat immunity", rules: { duration: minutes(1440), concentration: false, conditions: [], ...remind("Automatically succeeds against this caster's Friends.") } },
    ],
  },
  "Gaseous Form": {
    effect: { duration: minutes(60), ...defend({ resist: WEAPON_DAMAGE, conditionImmune: ["prone"] }), ...remind("Only movement is a 10-foot hovering Fly Speed. Can't talk, handle objects, attack or cast. Advantage on Strength, Dexterity and Constitution saves. Ends for a target at 0 HP or by its Magic action.") },
  },
  "Gate": {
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
    effect: { duration: minutes(10), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Act after caster and dismiss at zero HP.") },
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
    effect: { duration: minutes(1), ...impose("invisible") },
  },
  "Greater Restoration": {
    steps: {
      page: 281,
      from: [],
      to: [always(creatures(1), { on: "always", kind: "end", conditions: ["charmed", "petrified"], one: true })],
    },
    note: "Or remove one of these by hand: an Exhaustion level, a curse, a lowered ability score or a lowered Hit Point maximum.",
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
    effect: { duration: minutes(1), ...remind("Add 1d4 to ability checks using the chosen skill.") },
    variants: SKILLS.map(name => ({ name, rules: { ...change(rollBonus("check", "1d4", { only: { skills: [name.toLowerCase() as Lowercase<typeof name>] } })), reminders: [] } })),
  },
  "Guiding Bolt": {
    effect: { duration: next("source", "end"), ...remind("Spend advantage on the next attack against this target.") },
  },
  "Gust of Wind": {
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
    steps: {
      page: 284,
      from: [always(creatures(1), effect("always"))],
      to: [always(creatures(1), effect("always")), on(["ends"], always(affected, effect("always", "lethargy")))],
    },
    effect: { duration: minutes(1), extraAction: true, ...change(ac(2)), ...remind("Speed doubled, Advantage on Dexterity saves and an extra action each turn: one attack only, Dash, Disengage, Hide or Utilize. When the spell ends, apply Lethargy.") },
    variants: [
      { name: "Lethargy", rules: { duration: next("target", "end"), concentration: false, extraAction: false, ...change(), ...impose("incapacitated"), ...remind("Speed zero.") } },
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
    effect: { duration: minutes(1440), ...defend({ resist: ["poison"], conditionImmune: ["frightened", "poisoned"] }), ...remind("After the hour-long meal: +2d10 maximum HP and that many HP.") },
  },
  "Heroism": {
    steps: {
      page: 285,
      from: [always(creatures(1, 1), effect("always"))],
      to: [always(creatures(1, 1), effect("always")), on(["targetTurnStart"], always({ who: "affected" }, { on: "always", kind: "tempHp", amount: { modifier: true } }))],
    },
    effect: { duration: minutes(1), ...defend({ conditionImmune: ["frightened"] }) },
  },
  "Hex": {
    effect: { duration: minutes(60), ...HEX, ...remind(hexed("the chosen ability")) },
    variants: ABILITIES.map(name => ({ name, rules: { ...HEX, ...remind(hexed(name)) } })),
    bySlot: [{ from: 2, duration: minutes(240) }, { from: 3, duration: minutes(480) }, { from: 5, duration: minutes(1440) }],
  },
  "Hold Monster": {
    effect: { duration: minutes(1), ...impose("paralyzed"), ...repeat("wis") },
  },
  "Hold Person": {
    effect: { duration: minutes(1), ...impose("paralyzed"), ...repeat("wis") },
  },
  "Holy Aura": {
    steps: {
      page: 286,
      from: [held, on(["trigger"], save(area, "con", effect("landed", "attacker")))],
      to: [held, on(["trigger"], save(only(creatures(1), "fiend", "undead"), "con", effect("landed", "attacker")))],
    },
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
        on(["targetTurnEnd"], save(area, "dex", damage("landed", dice(2, 6), "acid"))),
      ],
    },
    effect: { duration: minutes(1), ...remind("Difficult Terrain; Blinded while fully inside. At a higher level the cold damage grows; whoever chooses acid enters both totals by hand.") },
    variants: [
      { name: "Fully inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("blinded") } },
    ],
  },
  "Hunter's Mark": {
    effect: { duration: minutes(60), ...change(extra("1d6", "force", { of: "caster" })), ...remind("The caster has Advantage on Perception and Survival to find the target. If it drops to 0 HP, a Bonus Action moves the mark to a creature you see in range. Keep the remaining time.") },
    bySlot: [{ from: 3, duration: minutes(480) }, { from: 5, duration: minutes(1440) }],
  },
  "Hypnotic Pattern": {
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
    effect: { duration: minutes(1), ...remind("Heavily Obscured. A creature is tested at most once per turn, also when it moves onto them. At your turn start it moves 10 feet away in a direction you choose. Strong wind ends it.") },
  },
  "Insect Plague": {
    effect: { duration: minutes(10), ...remind("Lightly Obscured, Difficult Terrain; the swarm doesn't move. A creature is tested at most once per turn.") },
  },
  "Invisibility": {
    effect: { duration: minutes(60), ...impose("invisible"), ...remind("Ends for a recipient after it makes an attack roll, deals damage or casts a spell.") },
  },
  "Jallarzi's Storm of Radiance": {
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
    note: "The weapon's own damage doesn't apply. The burst reaches 10 feet around the target.",
  },
  "Locate Creature": {
    effect: { duration: minutes(60), ...remind("Know the direction to the creature within 1,000 feet. Fails through lead or if the creature has changed form.") },
  },
  "Locate Object": {
    effect: { duration: minutes(10), ...remind("Know the direction to the object within 1,000 feet. Fails through lead.") },
  },
  "Longstrider": {
    effect: { duration: minutes(60), ...remind("Speed +10 feet.") },
  },
  "Mage Armor": {
    effect: { duration: minutes(480), ...change({ kind: "base", to: "ac", base: 13, abilities: ["dex"], needs: "noArmor" }), ...remind("Ends if the target dons armor.") },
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
    effect: { duration: manual, afterwards: "The container is destroyed. A soul in it or in a host returns to its own body, and dies if that body is dead or more than 100 feet away.", ...remind("In the container: no movement or Reactions, only projecting up to 100 feet. In a host: use its HP, Hit Dice, Str, Dex, Con, Speed and senses. If the host dies, Charisma save against your own DC: success returns you to a container within 100 feet, else you die.") },
    variants: [
      { name: "Trapped soul", rules: { ...impose("incapacitated"), ...remind("The soul can't move. The host body still acts under the caster.") } },
      { name: "Resisted possession", rules: { duration: minutes(1440), ...remind("Block another attempt against this target.") } },
    ],
  },
  "Magic Mouth": {
    effect: { duration: manual, ...remind("Record message, trigger and whether it resets after playback.") },
  },
  "Magic Weapon": {
    effect: { duration: minutes(60), ...change(...enchanted(growing("slot", [2, 1], [3, 2], [6, 3]))), ...remind("Clear on recast.") },
  },
  "Major Image": {
    effect: { duration: minutes(10), ...remind("A Magic action moves and changes the image. Touch or a Study action with Investigation against the spell DC reveals it. It can't deal damage or cause conditions.") },
    bySlot: [{ from: 4, duration: manual, concentration: false }],
  },
  "Mass Suggestion": {
    effect: { duration: minutes(1440), ...impose("charmed"), ...remind("Record the suggestion. Release a target when it completes the task or takes damage from the caster or the caster's allies.") },
    bySlot: [{ from: 7, duration: minutes(14400) }, { from: 8, duration: minutes(43200) }, { from: 9, duration: minutes(527040) }],
  },
  "Maze": {
    effect: { duration: minutes(10), ...remind("A Study action with a DC 20 Intelligence (Investigation) check escapes and ends the spell."), afterwards: RETURNS },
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
  // The exchange is over with the cast.
  "Message": {},
  "Mind Blank": {
    effect: { duration: minutes(1440), ...defend({ immune: ["psychic"], conditionImmune: ["charmed"] }), ...remind("No magic can read, locate, observe or control the target.") },
  },
  "Mind Sliver": {
    effect: { duration: next("source", "end"), ...change(rollBonus("save", "-1d4", { when: "on the next save" })), ...remind("End after the next save.") },
  },
  "Mind Spike": {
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
    effect: { duration: minutes(60), ...impose("invisible"), ...remind("Invisibility ends after an attack roll, damage dealt or any spell cast; keep the effect for the double. A Magic action moves the double up to twice Speed; you see and hear through it.") },
  },
  "Modify Memory": {
    effect: { duration: minutes(1), conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }], ...remind("Unaware of surroundings but hears the caster. Damage, or another spell targeting it, ends it with no memory changed. The target must understand your language for changes to take root. A finished new memory takes hold when it ends and lasts until Remove Curse or Greater Restoration.") },
  },
  "Moonbeam": {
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
    effect: { duration: minutes(1), ...remind("Attacks within 5 feet of it on casting and by a Bonus Action after moving it 30 feet.") },
  },
  "Move Earth": {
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
        held,
        on(["cast", "trigger"], save(area, "con", halved(dice(10, 6, 1), "cold"))),
        on(["trigger"], always(area, effect("always", "trapped-swimmer"))),
      ],
    },
    effect: { duration: minutes(1), ...remind("A held globe explodes on impact or after 1 minute. Water it freezes stays ice for that long. Record which of the two applies.") },
    variants: [
      { name: "Trapped swimmer", rules: { ...impose("restrained"), ...remind("An action and Athletics against the spell save DC breaks free.") } },
    ],
  },
  "Otiluke's Resilient Sphere": {
    effect: { duration: minutes(1), ...remind("Nothing passes in or out and nothing inside or outside is damaged across it. An action rolls the sphere at half Speed. Disintegrate on it destroys it harmlessly.") },
  },
  "Otto's Irresistible Dance": {
    // The later save takes the target's own action.
    steps: {
      page: 303,
      from: [save(creatures(1), "wis", effect("landed"))],
      to: [save(creatures(1), "wis", effect("landed"), effect("resisted", "initial-success")), on(["trigger"], save(affected, "wis", released))],
    },
    effect: { duration: minutes(1), ...impose("charmed"), ...remind("All movement is spent dancing in place. Disadvantage on Dexterity saves and attacks; attacks against it have Advantage. It can use an action for a Wisdom save to end the spell.") },
    variants: [
      { name: "Initial success", rules: { duration: next("target", "end"), concentration: false, conditions: [], ...remind("Spend movement dancing in place.") } },
    ],
  },
  "Pass without Trace": {
    effect: { duration: minutes(60), ...change(rollBonus("check", 10, { only: { skills: ["stealth"] }, reach: 30 })), ...remind("You and chosen creatures within 30 feet leave no tracks.") },
  },
  "Passwall": {
    effect: { duration: minutes(60), ...remind("When the passage closes, creatures and objects inside are ejected safely to the nearest free space.") },
  },
  "Phantasmal Force": {
    effect: { duration: minutes(1), ...remind("A Study action with Investigation against the spell DC ends it. On your turns a dangerous phantasm can hurt the target if it is in it or within 5 feet.") },
  },
  "Phantasmal Killer": {
    effect: { duration: minutes(1), ...repeat("wis"), ...remind("Disadvantage on ability checks and attack rolls. A failed repeat deals the damage again.") },
  },
  "Phantom Steed": {
    effect: { duration: minutes(60), afterwards: "The steed fades: its rider has 1 minute to dismount.", ...remind("A Riding Horse with Speed 100 feet. Ends early if it takes any damage.") },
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
    effect: { duration: minutes(60), endsWithoutTempHp: true, losesTempHp: true, ...remind("Use the Beast's statistics but keep HP and creature type. No speech, spellcasting or gear.") },
    note: "Temporary HP: the Beast's Hit Points.",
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
    note: "Roll 1d8 for each target: 1 Fire, 2 Acid, 3 Lightning, 4 Poison, 5 Cold. 6 and 7 deal no damage: after a failed save add Indigo or Violet by hand. 8: two rays, rerolling any 8.",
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
    effect: { duration: minutes(1440), ...remind("Ends if the duplicate takes any damage. See and hear through it. A Magic action moves it 60 feet. Touch or a Study action with Investigation against the spell DC reveals it.") },
  },
  "Protection from Energy": {
    effect: { duration: minutes(60) },
    variants: [
      { name: "Acid", rules: defend({ resist: ["acid"] }) },
      { name: "Cold", rules: defend({ resist: ["cold"] }) },
      { name: "Fire", rules: defend({ resist: ["fire"] }) },
      { name: "Lightning", rules: defend({ resist: ["lightning"] }) },
      { name: "Thunder", rules: defend({ resist: ["thunder"] }) },
    ],
  },
  "Protection from Evil and Good": {
    effect: { duration: minutes(10), ...remind("Aberrations, Celestials, Elementals, Fey, Fiends and Undead have Disadvantage attacking it and can't possess, Charm or Frighten it. It has Advantage on new saves against such effects already on it.") },
  },
  "Protection from Poison": {
    effect: { duration: minutes(60), ...defend({ resist: ["poison"] }), ...remind("Clear existing poison. Advantage on saves to avoid or end Poisoned.") },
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
    effect: { duration: minutes(1), ...repeat("con"), ...change(extra("-1d8", undefined, { with: ANY_DAMAGE })), ...remind("Disadvantage on Strength D20 Tests.") },
    variants: [
      { name: "Initial success", rules: { duration: next("source", "start"), saves: [], ...change(), ...remind("Disadvantage on its next attack roll.") } },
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
    note: "Dead for 365 days or more: also add Caster fatigue to yourself.",
  },
  "Reverse Gravity": {
    steps: {
      page: 312,
      from: [save(creatures(1), "dex", effect("landed"))],
      to: [held, save(area, "dex")],
    },
    effect: { duration: minutes(1), afterwards: "Whoever it lifted falls.", ...remind("Creatures fall up unless anchored; a successful save grabs a fixed object. At the top they hover.") },
  },
  "Rope Trick": {
    effect: { duration: minutes(60), ...remind("Up to eight Medium or smaller creatures. No attacks or effects cross the portal; occupants see out."), afterwards: "Whoever is inside drops out." },
  },
  "Sacred Flame": {
    ignoreCover: true,
    note: "Half and Three-Quarters Cover don't help the save.",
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
    // The effect is only for somebody who blocks the sender, so the table adds it.
    steps: {
      page: 314,
      from: [held],
      to: [],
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
    effect: { duration: minutes(60), losesTempHp: true, ...remind("The Temporary HP are granted once. A Magic action changes form without a new grant. Keep HP and your Intelligence, Wisdom and Charisma.") },
    note: "Temporary HP: the first form's Hit Points.",
  },
  "Shatter": {
    note: "Constructs save with Disadvantage.",
  },
  "Shield": {
    effect: { duration: next("source", "start"), ...change(ac(5)), ...remind("The triggering attack counts too. Blocks Magic Missile.") },
  },
  "Shield of Faith": {
    effect: { duration: minutes(10), ...change(ac(2)) },
  },
  "Shillelagh": {
    effect: { duration: minutes(1), ...remind("The held club or quarterstaff may use the spellcasting ability for attack and damage, with a d8 die (d10 at level 5, d12 at 11, 2d6 at 17), dealing Force or its normal type. Ends if recast or released.") },
  },
  "Shining Smite": {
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
    effect: { duration: minutes(10), ...remind("No sound in or through the sphere. Wholly inside: Deafened, immune to Thunder damage and unable to cast with a Verbal component.") },
    variants: [
      { name: "Inside", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("deafened"), ...defend({ immune: ["thunder"] }), ...remind("Can't cast with a Verbal component while wholly inside.") } },
    ],
  },
  "Silent Image": {
    effect: { duration: minutes(10), ...remind("Visual only. A Magic action moves it. Touch, or a Study action with Investigation against the spell DC, reveals it and lets the viewer see through it.") },
  },
  "Simulacrum": {
    effect: { duration: manual, ...remind("A Construct with half HP maximum that obeys and acts on your turn. No rests or levels; repaired only during your Long Rest within 5 feet, 100 GP per HP. Gone at 0 HP or on recast.") },
  },
  "Sleep": {
    effect: { duration: minutes(1), ...impose("incapacitated"), ...repeat("wis", "end", "endRecipient", "manual"), ...remind("After one repeat save switch failures to unconscious for remaining time. Ends on damage or an action to shake within 5 feet. Creatures that don't sleep or are immune to Exhaustion succeed.") },
    variants: [
      { name: "Second failure", rules: { ...impose("unconscious"), saves: [], ...remind("Keep remaining time. Ends on damage or an action to shake within 5 feet.") } },
    ],
  },
  "Sleet Storm": {
    effect: { duration: minutes(1), ...remind("40-foot-tall, 20-foot-radius area: Heavily Obscured, Difficult Terrain, flames doused. A failed save also ends Concentration.") },
    variants: [
      { name: "Knocked prone", rules: { duration: manual, concentration: false, ...impose("prone"), ...remind("Clear when standing.") } },
    ],
  },
  "Slow": {
    effect: { duration: minutes(1), ...repeat("wis"), ...change(ac(-2), rollBonus("save", -2, { only: { abilities: ["dex"] } })), ...remind("Speed halved, no Reactions, an action or a Bonus Action but not both, only one attack when taking the Attack action, 25% chance a Somatic spell fails.") },
  },
  "Sorcerous Burst": {
    note: "Each 8 adds another d8, up to your spellcasting modifier in all.",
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
    effect: { duration: minutes(60), ...remind("Climb Speed equal to Speed, on walls and ceilings with hands free.") },
  },
  "Spike Growth": {
    effect: { duration: minutes(10), ...remind("20-foot radius, Difficult Terrain: the damage counts for every 5 feet moved into or within it. Unseen casting: Search with Perception or Survival against the spell DC to spot it.") },
  },
  "Spirit Guardians": {
    effect: { duration: minutes(10), ...remind("Designated creatures are unaffected. Others within 15 feet have halved Speed and are tested at most once per turn. Necrotic if you are evil.") },
  },
  "Spiritual Weapon": {
    effect: { duration: minutes(1), ...remind("Attacks within 5 feet of it on casting and by a Bonus Action after moving it 20 feet.") },
  },
  "Staggering Smite": {
    effect: { duration: next("source", "end"), ...impose("stunned") },
  },
  "Starry Wisp": {
    effect: { duration: next("source", "end"), ...remind("Sheds Dim Light 10 feet and gains nothing from being Invisible.") },
  },
  "Stinking Cloud": {
    effect: { duration: minutes(1), ...remind("Heavily Obscured, 20-foot radius; strong wind disperses it.") },
    variants: [
      { name: "Poison", rules: { duration: manual, concentration: false, ...impose("poisoned"), ...remind("No action or Bonus Action. Clear at this turn’s end.") } },
    ],
  },
  "Stoneskin": {
    effect: { duration: minutes(60), ...defend({ resist: WEAPON_DAMAGE }) },
  },
  "Storm of Vengeance": {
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
    effect: { duration: minutes(480), ...impose("charmed"), ...remind("Record the suggestion. Ends when the task is completed or the caster or the caster's allies damage the target.") },
  },
  "Summon Aberration": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Beholderkin", rules: { ...remind("Use Beholderkin statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Mind Flayer", rules: { ...remind("Use Mind Flayer statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Slaad", rules: { ...remind("Use Slaad statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Beast": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Air", rules: { ...remind("Use Air statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Land", rules: { ...remind("Use Land statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Water", rules: { ...remind("Use Water statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Celestial": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Avenger", rules: { ...remind("Use Avenger statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Defender", rules: { ...remind("Use Defender statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Construct": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Clay", rules: { ...remind("Use Clay statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Metal", rules: { ...remind("Use Metal statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Stone", rules: { ...remind("Use Stone statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Dragon": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
  },
  "Summon Elemental": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Air", rules: { ...remind("Use Air statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Earth", rules: { ...remind("Use Earth statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Fire", rules: { ...remind("Use Fire statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Water", rules: { ...remind("Use Water statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Fey": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Fuming", rules: { ...remind("Use Fuming statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Mirthful", rules: { ...remind("Use Mirthful statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Tricksy", rules: { ...remind("Use Tricksy statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Fiend": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
    variants: [
      { name: "Demon", rules: { ...remind("Use Demon statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Devil", rules: { ...remind("Use Devil statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
      { name: "Yugoloth", rules: { ...remind("Use Yugoloth statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") } },
    ],
  },
  "Summon Undead": {
    effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Select form and slot statistics. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.") },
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
    effect: { duration: minutes(1), ...remind("A Magic action fires another 60-by-5-foot Line. Sunlight: Bright 30 feet, Dim 30 more.") },
    variants: [
      { name: "Beam", rules: { duration: next("source", "start"), concentration: false, ...impose("blinded"), ...remind("Blinded until the start of the caster's next turn.") } },
    ],
  },
  "Sunburst": {
    effect: { duration: minutes(1), ...impose("blinded"), ...repeat("con") },
  },
  "Swift Quiver": {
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
    effect: { duration: minutes(1), ...repeat("int"), ...change(toHit("-1d6"), rollBonus("check", "-1d6"), rollBonus("save", "-1d6", { only: { purpose: "concentration" } })) },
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
    effect: { duration: minutes(1), ...impose("prone", "incapacitated"), ...repeat("wis"), ...remind("Repeat Wisdom save with advantage on damage. Prevent standing until released.", "damage") },
  },
  "Telekinesis": {
    steps: {
      page: 331,
      from: [held],
      to: [held, on(["cast", "action"], save(creatures(1), "str", effect("landed", "creature")))],
    },
    effect: { duration: minutes(10), ...remind("A Magic action acts on one creature or object; switching releases the last.") },
    variants: [
      { name: "Creature", rules: { duration: next("source", "end"), concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Moved up to 30 feet; Restrained, and suspended if lifted, until the end of your next turn. Huge or smaller only. Falls unless renewed by another failed save. Switching targets releases the previous one at once, even one suspended.") } },
      { name: "Object", rules: { ...remind("Huge or smaller only: an unattended object moves 30 feet; a worn or carried one needs the bearer to fail a Strength save. Switching targets releases the previous one at once, even a suspended creature.") } },
    ],
  },
  "Telepathy": {
    effect: { duration: minutes(1440), ...remind("Words and senses pass between you. Ends at once if you are no longer on the same plane.") },
  },
  "Teleport": {
    note: "The GM rolls 1d100 on the outcome table. Each mishap deals 3d10 Force to every traveler, and the GM rolls again.",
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
  "Toll the Dead": {
    steps: {
      page: 334,
      from: [save(creatures(1), "wis", damage("landed", dice(1, 8, 1), "necrotic"))],
      to: [save(creatures(1), "wis", damage("landed", { dice: { base: 1, sides: 8, perLevel: 1, orSides: 12 } }, "necrotic"))],
    },
    note: "Roll d12s instead of d8s if the target is missing HP.",
  },
  "Tongues": {
    effect: { duration: minutes(60), ...remind("Understands any spoken or signed language. Anyone who knows a language understands its speech or signs.") },
  },
  "Transport via Plants": {
    effect: { duration: minutes(1), ...remind("Any creature can spend 5 feet of movement to step into the plant and out of the destination plant.") },
  },
  "Tree Stride": {
    effect: { duration: minutes(1), ...remind("Once on each of your turns, 5 feet of movement to enter a same-kind tree and 5 to leave one within 500 feet. Must end each turn outside.") },
  },
  "True Polymorph": {
    effect: { duration: minutes(60), losesTempHp: true, ...remind("Ends if the target dies or is destroyed. Held the full hour, switch to Sustained.") },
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
  "True Strike": {
    note: "A weapon attack with your spellcasting modifier for attack and damage, of its own type or Radiant. It adds 1d6 Radiant from level 5, 2d6 from 11 and 3d6 from 17.",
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
    effect: { duration: { kind: "rounds", count: 6, anchor: "source", boundary: "start" }, ...remind("At your turn start the wall and those in it move 50 feet away; Huge or smaller creatures inside or swept into are tested once per round. At the end of that turn of yours it loses 50 feet of height and later rounds lose 1d10 damage, ending at 0 height. Caught creatures need Athletics against the spell DC to move; leaving the wall they fall.") },
  },
  "Unseen Servant": {
    effect: { duration: minutes(60), ...remind("AC 10, 1 HP. A Bonus Action moves it 15 feet to interact; it can't attack. Ends at 0 HP or if a task takes it over 60 feet from you.") },
  },
  "Vampiric Touch": {
    effect: { duration: minutes(1), ...remind("A Magic action each turn repeats the attack, healing you half the damage dealt.") },
    note: "Healing: half of the damage dealt.",
  },
  "Vicious Mockery": {
    effect: { duration: next("target", "end"), ...remind("Spend disadvantage on the next attack.") },
  },
  "Vitriolic Sphere": {
    effect: { duration: next("target", "end"), ...remind("Takes the later Acid damage at the end of this turn.", "end") },
  },
  "Wall of Fire": {
    effect: { duration: minutes(1), ...remind("Opaque. A creature entering the wall first time on a turn or ending a turn inside or within 10 feet of the hot side takes the damage.") },
  },
  "Wall of Force": {
    effect: { duration: minutes(10), ...remind("Invisible. Nothing passes physically or ethereally. Immune to damage and Dispel Magic; Disintegrate destroys it.") },
  },
  "Wall of Ice": {
    effect: { duration: minutes(10), ...remind("AC 12, 30 HP per 10-foot section; immune Cold, Poison and Psychic, vulnerable to Fire. A destroyed section leaves frigid air: a creature crossing it is tested at most once per turn.") },
  },
  "Wall of Stone": {
    // The save is to get out.
    steps: {
      page: 339,
      from: [save(creatures(1), "dex", effect("landed"))],
      to: [held, save(area, "dex")],
    },
    effect: { duration: minutes(10), ...remind("Each panel: AC 15, 30 HP per inch, immune Poison and Psychic. Held the full duration it becomes permanent.") },
    variants: [
      { name: "Permanent", rules: { duration: manual, concentration: false, ...remind("Wall persists until destroyed. It can't be dispelled.") } },
    ],
  },
  "Wall of Thorns": {
    effect: { duration: minutes(10), ...remind("Blocks sight; each foot through it costs 4. The later damage is Slashing, at most once per turn.") },
  },
  "Warding Bond": {
    effect: { duration: minutes(60), ...defend({ resist: allBut() }, ac(1), rollBonus("save", 1)), ...remind("You take the same damage it takes. Ends if you drop to 0 HP, you separate over 60 feet or it is recast on either of you.") },
  },
  "Water Breathing": {
    effect: { duration: minutes(1440), ...remind("Breathes underwater and keeps normal breathing.") },
  },
  "Water Walk": {
    effect: { duration: minutes(60), ...remind("Walks on liquids; a Bonus Action passes into or out of them. A fall goes through the surface. Lava still burns.") },
  },
  "Web": {
    effect: { duration: minutes(60), ...remind("Difficult Terrain, Lightly Obscured. Unless anchored between two solid masses or layered across a floor, wall or ceiling, the webs collapse and the spell ends at your next turn start.") },
    variants: [
      { name: "Trapped", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...impose("restrained"), ...remind("Ends on leaving or losing the webs, or an action with Athletics against the spell save DC.") } },
      { name: "Burning", rules: { duration: manual, concentration: false, ...whileConcentrating(), ...remind("Note when the 5-foot cube caught fire; it burns away 1 round later, so clear it then. A creature starting its turn in the fire takes the Fire damage.") } },
    ],
  },
  "Weird": {
    effect: { duration: minutes(1), ...impose("frightened"), ...repeat("wis"), ...remind("A failed repeat save deals the later Psychic damage.") },
  },
  "Wind Walk": {
    // The caster travels too. Each can turn back with an action of its own.
    steps: {
      page: 341,
      from: [always(creatures(11), effect("always"))],
      to: [held, always(creatures(10), effect("always")), on(["trigger"], always(affected, effect("always", "transformation")))],
    },
    effect: { duration: minutes(480), ...remind("You and up to ten: Fly Speed 300 feet, hover, immune to Prone, Resistance to Bludgeoning, Piercing and Slashing; only Dash or a Magic action to revert. Track transformations per traveler."), afterwards: "Every traveler who still flies as a cloud descends, companions too: add Descent to each." },
    variants: [
      { name: "Transformation", rules: { duration: minutes(1), ...impose("stunned"), ...remind("Reverting from cloud takes this minute Stunned. Returning to cloud also takes a Magic action and a minute, with no stun. The spell's own expiry is unchanged.") } },
      { name: "Descent", rules: { duration: minutes(1), ...remind("It descends 60 feet a round and lands safely; still aloft after 1 minute, it falls.") } },
    ],
  },
  "Wind Wall": {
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
    note: "A copied spell of level 8 or lower: add its results by hand. Any other use: also add this spell's effect to yourself, for the stress.",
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
    effect: { duration: minutes(1), ...remind("A Bonus Action on later turns deals the later Lightning damage, even after a miss. Ends if the target leaves range or has Total Cover.") },
  },
  "Wrathful Smite": {
    effect: { duration: minutes(1), ...impose("frightened"), ...repeat("wis") },
  },
  "Yolande's Regal Presence": {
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

const amountsOf = (steps: UseStep[]) => steps.flatMap(({ results }) => results.flatMap(result =>
  "amount" in result && typeof result.amount === "object" ? [result.amount] : [])).flatMap(({ dice: roll, flat }) => [
  ...(roll ? [`${roll.base}d${roll.sides}`] : []), ...(flat ? [String(flat.base)] : []),
]);

/** An amount that a correction adds must be one the record prints, so a changed number is never covered by an old row. */
function printsAdded({ from, to }: Correction, spell: Record<string, unknown>): boolean {
  const read = new Set(amountsOf(from));
  const printed = new Set(JSON.stringify(spell.entries ?? []).match(/\b\d+(?:d\d+)?\b/g));
  return amountsOf(to).every(amount => read.has(amount) || printed.has(amount));
}

/** Rows by source and printed name, since two books can have a spell of the same name. */
export const RULES_BY_SOURCE: Record<string, Record<string, SpellRule>> = { XPHB: SPELL_RULES, ...OTHER_SPELL_RULES };

function ruleOf(source: string, name: string): SpellRule | undefined {
  const rules = Object.hasOwn(RULES_BY_SOURCE, source) ? RULES_BY_SOURCE[source] : {};
  return Object.hasOwn(rules, name) ? rules[name] : undefined;
}

/** What casting an imported spell does: derived from its record, with what the rules say about it. */
export function spellCastOf(spell: Record<string, unknown>): SpellCast {
  const rule = ruleOf(asString(spell.source) ?? "", asString(spell.name)?.trim() ?? "");
  if (!rule) return deriveSpellCast(spell);
  const derived = deriveSpellCast(spell, effectOf(rule) ?? null);
  const { steps: correction, note } = rule;
  const steps = correction && spell.page === correction.page && isDeepStrictEqual(derived.steps, correction.from) && printsAdded(correction, spell)
    ? correction.to : derived.steps;
  if (rule.ignoreCover) for (const step of steps) if (step.test?.kind === "save") step.test.ignoreCover = true;
  return { ...derived, steps, ...(note !== undefined && { note }) };
}
