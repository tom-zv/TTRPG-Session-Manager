import { pace, grantSpeed, speedLimit, scaleSpeed, cover, rollBonus, ac, allBut, ANY_DAMAGE, change, defend, extra, growing, impose, manual, maximum, MELEE, minutes, next, remind, repeat, WEAPON, WEAPON_DAMAGE, whileConcentrating } from "./effectRules.js";
import {
  affected, always, area, attack, creatures, damage, dice, effect, halved, heal, held, humanoids, on, only, OUTSIDERS, released, save, self, SKILLS, SUMMON_GONE, tempHp,
  type SpellRule,
} from "./spellRule.js";

const ELEMENTS = ["acid", "cold", "fire", "lightning", "thunder"];
/** The type of a chaos bolt is one of these, by a d8. */
const CHAOS = ["acid", "cold", "fire", "force", "lightning", "poison", "psychic", "thunder"];
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
/** A choice made at the cast: one part for each, whose reminder says everything. */
const choices = (names: readonly string[], text: (name: string) => string, more: (name: string) => ReturnType<typeof change> = () => ({})): NonNullable<SpellRule["variants"]> =>
  names.map(name => ({ name: capital(name), rules: { ...remind(text(capital(name))), ...more(name) } }));
/** A part that a target gets, on its own clock while the caster concentrates. */
const own = { concentration: false } as const;
const whileHeld = { duration: manual, ...own, ...whileConcentrating() } as const;
const prone = { name: "Knocked prone", rules: { duration: manual, ...own, ...impose("prone"), ...remind("Clear when standing.") } };
/** Everything but Constructs and Undead. */
const LIVING = ["aberration", "beast", "celestial", "dragon", "elemental", "fey", "fiend", "giant", "humanoid", "monstrosity", "ooze", "plant"];
const summoned = (form: string) =>
  `Use ${form} statistics for the slot. Takes its turn after yours and obeys spoken commands (no action); without one it Dodges and avoids danger. Gone at 0 HP.`;

/** What the caster chooses at the cast. A variant replaces the reminder, so each one says everything. */
const hexed = (ability: string) => remind(`It has Disadvantage on checks with ${ability}. If the target drops to 0 HP, even while making death saves, you may transfer the curse to a new creature as a Bonus Action on a later turn. Keep concentration and remaining time.`);
const HEX_DAMAGE = change(extra("1d6", "necrotic", { of: "caster" }));
/** Both printings of Hex. Only what a higher slot gives differs. */
export const HEX: SpellRule = {
  effect: { duration: minutes(60), ...HEX_DAMAGE, ...hexed("the chosen ability") },
  variants: ["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"].map(name => ({ name, rules: { ...HEX_DAMAGE, ...hexed(name) } })),
};

/** The spells of every other book, by source. A spell without a row leaves only what its text says. */
export const OTHER_SPELL_RULES: Record<string, Record<string, SpellRule>> = {
  PHB: {
    "Hex": {
      ...HEX,
      bySlot: [{ from: 3, duration: minutes(480) }, { from: 5, duration: minutes(1440) }],
    },
  },
  XGE: {
    "Abi-Dalzim's Horrid Wilting": {
      note: "Plants and water elementals save with Disadvantage.",
    },
    "Absorb Elements": {
      effect: { duration: next("source", "end"), ...remind("Resistance to the triggering type until your next turn starts; the first melee hit on that turn adds damage of it.") },
      variants: choices(ELEMENTS, type => `Resistance to ${type} until your next turn starts. The first melee hit on that turn ends the spell.`,
        type => change(extra(growing("slot", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((slot): [number, string] => [slot, `${slot}d6`])), type, { with: MELEE, reach: "melee", when: "on the first melee hit of your next turn" }))),
    },
    "Beast Bond": {
      effect: { duration: minutes(10), ...remind("While you see each other: a telepathic link, and Advantage on its attacks against anybody you see within 5 feet of you.") },
      note: "Fails on Intelligence 4 or higher.",
    },
    "Bones of the Earth": {
      // A pillar lifts whoever fails. Only somebody whom it presses against a ceiling is hurt and held.
      steps: {
        page: 150,
        from: [save(creatures(1), "dex")],
        to: [save(creatures(6, 2), "dex"), always(area, damage("always", dice(6, 6), "bludgeoning"), effect("always"))],
      },
      effect: { duration: manual, ...impose("restrained"), ...remind("An action with a Strength or Dexterity check against the spell DC breaks free. A pillar has AC 5 and 30 HP.") },
      note: "A pillar can rise only under Medium or smaller creatures. Second step: only for those pressed against a ceiling or another obstacle.",
    },
    "Catapult": {
      steps: {
        page: 150,
        from: [save(creatures(1), "dex")],
        to: [save(creatures(1), "dex", damage("landed", dice(3, 8, 1), "bludgeoning"))],
      },
    },
    "Ceremony": {
      // Each rite is a step, and the table takes the one that is performed.
      steps: {
        page: 151,
        from: [held],
        to: [
          always(humanoids(1), effect("always", "coming-of-age")),
          always(humanoids(1), effect("always", "dedication")),
          always(creatures(1), effect("always", "funeral-rite")),
          always(humanoids(null), effect("always", "wedding")),
        ],
      },
      effect: { duration: minutes(1440) },
      variants: [
        { name: "Coming of Age", rules: { ...change(rollBonus("check", "1d4")), ...remind("Works once in a lifetime.") } },
        { name: "Dedication", rules: { ...change(rollBonus("save", "1d4")), ...remind("Works once in a lifetime.") } },
        { name: "Funeral Rite", rules: { duration: minutes(10080), ...remind("The corpse can't become Undead except by Wish.") } },
        { name: "Wedding", rules: { duration: minutes(10080), ...change(ac(2, { when: "within 30 feet of the other" })), ...remind("Again only after being widowed.") } },
      ],
      note: "Fill in only the rite you perform. Atonement and Bless Water leave nothing.",
    },
    "Chaos Bolt": {
      // One of the d8s picks the type. A double leaps to another target, with an attack of its own.
      steps: {
        page: 151,
        from: [attack("ranged")],
        to: [attack("ranged", damage("landed", dice(2, 8), ...CHAOS), damage("landed", dice(1, 6, 1), ...CHAOS))],
      },
      note: "One damage type for all of it, from either d8. Equal d8s: a new attack on another creature within 30 feet, never the same one twice.",
    },
    "Control Flames": {
      effect: { duration: minutes(60), ...remind("At most three lasting changes at once; an action dismisses one.") },
      variants: [
        { name: "Light", rules: { ...remind("Record the doubled or halved light or the new color. At most three lasting changes at once; an action dismisses one.") } },
        { name: "Shapes", rules: { ...remind("Record the shapes in the flames. At most three lasting changes at once; an action dismisses one.") } },
      ],
    },
    "Control Winds": {
      // The downdraft.
      steps: {
        page: 152,
        from: [held],
        to: [held, on(["enters", "targetTurnStart"], save(area, "str"))],
      },
      effect: { duration: minutes(60) },
      variants: [
        { name: "Downdraft", rules: { ...remind("Ranged weapon attacks into or through the cube have Disadvantage. A flyer is tested on first entering on a turn or starting there; failure knocks it Prone. An action switches, halts or restarts the effect.") } },
        { name: "Gusts", rules: { ...remind("Moderate or strong wind: Disadvantage on ranged weapon attacks into or through the cube. Strong: moving against it costs 1 extra foot per foot. An action switches, halts or restarts the effect.") } },
        { name: "Updraft", rules: { ...remind("Half damage from falls that end in the cube, and vertical jumps go up to 10 feet higher. An action switches, halts or restarts the effect.") } },
      ],
    },
    "Create Bonfire": {
      effect: { duration: minutes(1), ...remind("Fills a 5-foot cube and ignites flammables that nobody wears or carries.") },
    },
    "Create Homunculus": {
      // The caster's own blood.
      steps: {
        page: 152,
        from: [always(creatures(1), damage("always", dice(2, 4), "piercing"))],
        to: [always(self, damage("always", dice(2, 4), "piercing"), effect("always"))],
      },
      effect: { duration: manual, endsWhen: ["sourceDead"], ...remind("It dies with you. After a Long Rest on its plane you may roll up to half your Hit Dice, each plus your Constitution modifier: the total goes from your maximum, never below 1 HP, to its maximum and HP. Undone by your next Long Rest or its death.") },
      note: "The damage can't be reduced.",
    },
    "Crown of Stars": {
      effect: { duration: minutes(60), ...remind("Seven motes, plus two per slot level above 7. A Bonus Action spends one, hit or miss, within 120 feet; the last one ends the spell. Bright Light 30 feet and Dim 30 more with four or more left, otherwise Dim 30.") },
    },
    "Danse Macabre": {
      effect: { duration: minutes(60), afterwards: "The undead are lifeless again. Take them off the board.", ...remind("Up to five Small or Medium corpses, plus two per slot level above 5, as Zombies or Skeletons that add your spellcasting modifier to attack and damage. A Bonus Action commands those within 60 feet. Without orders they only defend themselves.") },
    },
    "Dawn": {
      effect: { duration: minutes(1), ...remind("Sunlight in a 30-foot radius. From within 60 feet of it, a Bonus Action moves it up to 60 feet.") },
    },
    "Druid Grove": {
      effect: { duration: minutes(1440), ...remind("Friends and speakers of the password are exempt. Fog: Heavily Obscured, 3 feet of movement per foot. Undergrowth: as Entangle. Up to four Awakened Trees fight intruders. One extra: gust of wind or Wind Wall in two places, or Spike Growth in one. Dispel Magic ends one effect at a time. Daily castings for a year make it last until dispelled.") },
    },
    "Dust Devil": {
      effect: { duration: minutes(1), ...remind("Tests whoever ends a turn within 5 feet; failure also pushes 10 feet. A Bonus Action moves it 30 feet. Over loose ground it raises a Heavily Obscured 10-foot cloud until your next turn starts.") },
    },
    "Earth Tremor": {
      effect: { duration: manual, ...impose("prone"), ...remind("Clear when standing. Loose earth or stone in the area is Difficult Terrain until cleared.") },
    },
    "Earthbind": {
      effect: { duration: minutes(1), ...change({ kind: "atMost", to: "speed", amount: 0, only: { modes: ["fly"] } }), ...remind("If airborne, it descends safely 60 feet a round.") },
    },
    "Elemental Bane": {
      // The extra damage comes with the first hit of that type each turn.
      steps: {
        page: 155,
        from: [save(creatures(1, 1), "con", effect("landed"), damage("landed", dice(2, 6), ...ELEMENTS))],
        to: [save(creatures(1, 1), "con", effect("landed")), on(["trigger"], always(affected, damage("always", dice(2, 6), ...ELEMENTS)))],
      },
      effect: { duration: minutes(1), ...remind("Loses Resistance to the chosen type. The first damage of that type each turn also deals the extra damage.") },
      variants: choices(ELEMENTS, type => `Loses Resistance to ${type}. The first ${type} damage each turn also deals the extra damage.`),
    },
    "Enemies Abound": {
      // Each time it takes damage.
      steps: {
        page: 155,
        from: [save(creatures(1), "int", effect("landed"))],
        to: [save(creatures(1), "int", effect("landed")), on(["trigger"], save(affected, "int", released))],
      },
      effect: { duration: minutes(1), ...remind("Sees everyone as an enemy, picks each target at random among those it can see in range, and must make Opportunity Attacks. Repeats the save whenever it takes damage.") },
      note: "A creature immune to Frightened succeeds at once.",
    },
    "Erupting Earth": {
      // The ground stays difficult.
      steps: {
        page: 155,
        from: [save(area, "dex", halved(dice(3, 12, 1), "bludgeoning"))],
        to: [held, save(area, "dex", halved(dice(3, 12, 1), "bludgeoning"))],
      },
      effect: { duration: manual, ...remind("Mark Difficult Terrain until cleared, 1 minute for each 5-foot square.") },
    },
    "Far Step": {
      effect: { duration: minutes(1), ...remind("A Bonus Action on each of your turns teleports you up to 60 feet to a free space you can see.") },
    },
    "Find Greater Steed": {
      effect: { duration: manual, ...remind("Record form and type. You control it; telepathy within 1 mile, and while mounted a spell that targets only you can also target it. Gone at 0 HP or by an action, until recast brings it back whole. An action releases it for good. Only one bonded mount.") },
    },
    "Flame Arrows": {
      effect: { duration: minutes(60), ...change(extra("1d6", "fire", { with: ["rangedWeapon"], when: "with a piece from the quiver" })), ...remind("Twelve pieces, plus two per slot level above 3. Hit or miss, one is spent. Ends when all are drawn.") },
    },
    "Frostbite": {
      effect: { duration: next("target", "end"), ...remind("Spend Disadvantage on its next weapon attack.") },
    },
    "Guardian of Nature": {
      effect: { duration: minutes(1) },
      variants: [
        { name: "Primal Beast", rules: { ...change(pace(10, "walk"), extra("1d6", "force", { with: ["meleeWeapon"], reach: "melee" })), ...remind("Darkvision 120 feet and Advantage on Strength attack rolls.") } },
        { name: "Great Tree", rules: { ...remind("Add 10 Temporary HP at the cast. Advantage on Constitution saves and on Dexterity and Wisdom attack rolls. While you stand on the ground, 15 feet around you is Difficult Terrain for enemies.") } },
      ],
    },
    "Gust": {
      // The push. The other two uses touch nobody.
      steps: {
        page: 157,
        from: [],
        to: [save(creatures(1), "str")],
      },
    },
    "Healing Spirit": {
      effect: { duration: minutes(1), ...remind("Heals 1 + your spellcasting modifier times, at least twice, then vanishes. A Bonus Action moves it 30 feet.") },
    },
    "Holy Weapon": {
      // The weapon holds the spell until the burst ends it.
      steps: {
        page: 157,
        from: [
          always(area, effect("always")),
          on(["bonusAction"], save(area, "con", halved(dice(4, 8), "radiant"), effect("landed", "blinded"))),
        ],
        to: [held, on(["bonusAction"], save(area, "con", halved(dice(4, 8), "radiant"), effect("landed", "blinded")))],
      },
      effect: { duration: minutes(60), ...change(extra("2d8", "radiant", { with: ["this"] })), ...remind("The weapon counts as magical. Bright Light 30 feet, Dim 30 more. A Bonus Action ends the spell in a burst against chosen creatures within 30 feet of it.") },
      variants: [
        { name: "Blinded", rules: { duration: minutes(1), ...own, ...change(), ...impose("blinded"), ...repeat("con"), ...remind("Lasts beyond the spell.") } },
      ],
    },
    "Immolation": {
      steps: {
        page: 158,
        from: [
          held,
          save(creatures(1), "dex", halved(dice(8, 6), "fire")),
          on(["targetTurnEnd"], save(affected, "dex", damage("landed", dice(4, 6), "fire"))),
        ],
        to: [
          save(creatures(1), "dex", halved(dice(8, 6), "fire"), effect("landed")),
          on(["targetTurnEnd"], save(affected, "dex", damage("landed", dice(4, 6), "fire"))),
        ],
      },
      effect: { duration: minutes(1), ...repeat("dex"), ...remind("Burns: Bright Light 30 feet, Dim 30 more; only magic puts it out. A failed repeat save deals the later damage.") },
    },
    "Infernal Calling": {
      effect: { duration: minutes(60), afterwards: "The devil disappears. One immune to your commands stays 3d6 minutes if Concentration ended early.", ...remind("A Devil of CR 6 or lower, +1 per slot level above 5, run by the GM with its own Initiative. A command that doesn't suit it needs your Deception, Intimidation or Persuasion against its Insight (Advantage with its true name); one failure makes it immune to commands, and then it stays 3d6 minutes if Concentration ends early. With its talisman it obeys.") },
    },
    "Investiture of Flame": {
      steps: {
        page: 159,
        from: [held],
        to: [
          held,
          on(["enters", "targetTurnEnd"], always(area, damage("always", dice(1, 10), "fire"))),
          on(["action"], save(area, "dex", halved(dice(4, 8), "fire"))),
        ],
      },
      effect: { duration: minutes(10), ...defend({ immune: ["fire"], resist: ["cold"] }), ...remind("Bright Light 30 feet and Dim 30 more. Burns whoever first comes within 5 feet on a turn or ends one there. An action sends a 15-foot line.") },
    },
    "Investiture of Ice": {
      steps: {
        page: 159,
        from: [held],
        to: [held, on(["action"], save(area, "con", halved(dice(4, 6), "cold"), effect("landed", "slowed")))],
      },
      effect: { duration: minutes(10), ...defend({ immune: ["cold"], resist: ["fire"] }), ...remind("Icy ground within 10 feet is Difficult Terrain for others. An action sends a 15-foot cone.") },
      variants: [
        { name: "Slowed", rules: { duration: next("source", "start"), ...own, ...change(scaleSpeed(0.5)) } },
      ],
    },
    "Investiture of Stone": {
      steps: {
        page: 159,
        from: [held],
        to: [
          held,
          on(["action"], save(area, "dex", effect("landed", "knocked-prone"))),
          on(["trigger"], always(self, effect("always", "ejected"))),
        ],
      },
      effect: { duration: minutes(10), ...remind("Resistance to nonmagical attacks' Bludgeoning, Piercing and Slashing. An action shakes the ground within 15 feet. You move through earth and stone; ending a move inside ejects and stuns you and ends the spell.") },
      variants: [
        prone,
        { name: "Ejected", rules: { duration: next("source", "end"), ...own, ...impose("stunned"), ...remind("The spell has ended.") } },
      ],
    },
    "Investiture of Wind": {
      steps: {
        page: 160,
        from: [held],
        to: [held, on(["action"], save(area, "con", halved(dice(2, 10), "bludgeoning")))],
      },
      effect: { duration: minutes(10), afterwards: "The caster falls if still aloft.", ...change(grantSpeed("fly", 60)), ...remind("Ranged weapon attacks against you have Disadvantage. An action whirls a 15-foot cube within 60 feet; failure also pushes a Large or smaller creature 10 feet.") },
    },
    "Life Transference": {
      // Twice the damage the caster takes.
      steps: {
        page: 160,
        from: [always(creatures(1), heal("byHand"))],
        to: [always(self, damage("always", dice(4, 8, 1), "necrotic")), always(creatures(1), heal("byHand"))],
      },
      note: "Your damage can't be reduced. Heal twice what you took.",
    },
    "Maddening Darkness": {
      effect: { duration: minutes(10), ...remind("60-foot radius. Darkvision can't see through it, nor can nonmagical light or light from spells of level 8 or lower fill it.") },
    },
    "Maelstrom": {
      effect: { duration: minutes(1), ...remind("30-foot radius, Difficult Terrain. Failure also pulls 10 feet toward the center.") },
    },
    "Magic Stone": {
      // Thrown later, by anybody.
      steps: {
        page: 160,
        from: [held, attack("ranged", damage("landed", { ...dice(1, 6), modifier: true }, "bludgeoning"))],
        to: [held, on(["action"], attack("ranged", damage("landed", { ...dice(1, 6), modifier: true }, "bludgeoning")))],
      },
      effect: { duration: minutes(1), ...remind("Up to three pebbles, 60 feet or by sling, spent hit or miss. Others who throw one attack with your spellcasting modifier. Ends on old pebbles if recast.") },
    },
    "Mass Polymorph": {
      effect: { duration: minutes(60), endsWithoutTempHp: true, losesTempHp: true, ...remind("Beast statistics, but its own HP, alignment and personality. No others replace its Temporary HP. No speech, spells or gear.") },
      note: "Temporary HP: the Beast's Hit Points. Only the unwilling save, and unwilling shapechangers succeed.",
    },
    "Maximilian's Earthen Grasp": {
      // The hand reaches again, or crushes the one it holds.
      steps: {
        page: 161,
        from: [
          held,
          save(creatures(1), "str", damage("landed", dice(2, 6), "bludgeoning"), effect("landed", "held")),
          on(["action"], save(area, "str", halved(dice(2, 6), "bludgeoning"))),
        ],
        to: [
          held,
          on(["cast", "action"], save(creatures(1), "str", damage("landed", dice(2, 6), "bludgeoning"), effect("landed", "held"))),
          on(["action"], save(affected, "str", halved(dice(2, 6), "bludgeoning"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("An action crushes the creature it holds, reaches for another within 5 feet of the hand, or moves the hand; the last two release the held one.") },
      variants: [
        { name: "Held", rules: { ...whileHeld, ...impose("restrained"), ...remind("An action with a Strength check against the spell DC escapes. Released when the hand moves or reaches for another.") } },
      ],
    },
    "Melf's Minute Meteors": {
      steps: {
        page: 161,
        from: [held, save(area, "dex", halved(dice(2, 6), "fire"))],
        to: [held, on(["cast", "bonusAction"], save(area, "dex", halved(dice(2, 6), "fire")))],
      },
      effect: { duration: minutes(10), ...remind("Six meteors, plus two per slot level above 3. At the cast and by a Bonus Action spend one or two within 120 feet. Each is a blast of its own with a 5-foot radius.") },
    },
    "Mental Prison": {
      // Leaving the cell, or reaching out of it.
      steps: {
        page: 161,
        from: [held, save(creatures(1), "int", damage("resisted", dice(5, 10), "psychic"), damage("landed", dice(5, 10), "psychic"))],
        to: [
          save(creatures(1), "int", damage("always", dice(5, 10), "psychic"), effect("landed")),
          on(["trigger"], always(affected, damage("always", dice(10, 10), "psychic"))),
        ],
      },
      effect: { duration: minutes(1), ...impose("restrained"), ...remind("Can't see or hear past the illusion. Being moved out, attacking in melee through it or reaching through it deals the later damage and ends the spell.") },
      note: "A creature immune to Charmed succeeds at once.",
    },
    "Mighty Fortress": {
      effect: { duration: minutes(10080), ...remind("Stone sections: AC 15, 30 HP per inch, immune to Poison and Psychic. A hundred Unseen Servants obey you and those you named. Ends if cast elsewhere; casting it here every 7 days for a year makes it permanent.") },
    },
    "Mold Earth": {
      effect: { duration: minutes(60), ...remind("At most two lasting changes at once; an action dismisses one.") },
      variants: [
        { name: "Shapes", rules: { ...remind("Record the shapes or colors. At most two lasting changes at once; an action dismisses one.") } },
        { name: "Terrain", rules: { ...remind("The ground became Difficult Terrain, or ordinary ground. At most two lasting changes at once; an action dismisses one.") } },
      ],
    },
    "Primordial Ward": {
      effect: { duration: minutes(1), ...defend({ resist: ELEMENTS }), ...remind("A Reaction to damage of these types gives up all five for Immunity to that type, this damage included. The spell then ends with your next turn.") },
    },
    "Psychic Scream": {
      effect: { duration: manual, ...impose("stunned"), ...repeat("int") },
      note: "Intelligence 2 or lower is unaffected.",
    },
    "Pyrotechnics": {
      // The fireworks. Smoke tests nobody, so the table adds it.
      steps: {
        page: 163,
        from: [held],
        to: [save(area, "con", effect("landed", "fireworks"))],
      },
      effect: { duration: next("source", "end") },
      variants: [
        { name: "Fireworks", rules: { ...impose("blinded") } },
        { name: "Smoke", rules: { duration: minutes(1), ...remind("20-foot radius, Heavily Obscured. Strong wind disperses it.") } },
      ],
      note: "Smoke asks for no save: choose nobody and add it by hand.",
    },
    "Shadow Blade": {
      // It hits with the caster's own weapon attack.
      steps: {
        page: 164,
        from: [held, always(creatures(1), damage("always", dice(2, 8), "psychic"))],
        to: [held],
      },
      effect: { duration: minutes(1), ...remind("Simple melee weapon you are proficient with: 2d8 Psychic (slot 3-4: 3d8; 5-6: 4d8; 7+: 5d8), finesse, light, thrown 20/60. Advantage against a target in Dim Light or Darkness. Dropped or thrown it vanishes at the turn's end; a Bonus Action brings it back.") },
    },
    "Shadow of Moil": {
      effect: { duration: minutes(1), ...defend({ resist: ["radiant"] }), ...remind("Heavily Obscured to others, and light within 10 feet drops a step. An attacker within 10 feet that hits you takes the damage.") },
    },
    "Shape Water": {
      effect: { duration: minutes(60), ...remind("At most two lasting changes at once; an action dismisses one.") },
      variants: [
        { name: "Animated shapes", rules: { ...remind("Record the shapes. At most two lasting changes at once; an action dismisses one.") } },
        { name: "Color or opacity", rules: { ...remind("Record the look. At most two lasting changes at once; an action dismisses one.") } },
        { name: "Frozen", rules: { ...remind("Ice for the hour, where no creature was in the water. At most two lasting changes at once; an action dismisses one.") } },
      ],
    },
    "Sickening Radiance": {
      steps: {
        page: 164,
        from: [held, on(["enters", "targetTurnStart"], save(area, "con", damage("landed", dice(4, 10), "radiant")))],
        to: [
          held,
          on(["enters", "targetTurnStart"], save(area, "con", damage("landed", dice(4, 10), "radiant"), effect("landed", "irradiated"))),
        ],
      },
      effect: { duration: minutes(10), afterwards: "Take back the Exhaustion levels it gave.", ...remind("30-foot radius of Dim Light. Each failure also adds 1 Exhaustion level.") },
      variants: [
        { name: "Irradiated", rules: { ...whileHeld, ...remind("Add 1 Exhaustion level per failure. Sheds Dim Light 5 feet and gains nothing from being Invisible.") } },
      ],
    },
    "Skill Empowerment": {
      effect: { duration: minutes(60), ...remind("Double the Proficiency Bonus on checks with the chosen skill.") },
      variants: SKILLS.map(name => ({ name, rules: {
        ...change(rollBonus("check", { of: "proficiency" }, { only: { skills: [name.toLowerCase() as Lowercase<typeof name>], proficient: true } })),
        ...remind("Needs proficiency that nothing else doubles."),
      } })),
    },
    "Skywrite": {
      effect: { duration: minutes(60), ...remind("Up to ten words in the sky. Strong wind can end it.") },
    },
    "Snare": {
      // The trap waits for somebody to step in.
      steps: {
        page: 165,
        from: [held, save(creatures(1), "dex", effect("landed", "hoisted"))],
        to: [held, on(["trigger"], save(creatures(1), "dex", effect("landed", "hoisted")))],
      },
      effect: { duration: minutes(480), ...remind("Investigation against the spell DC spots the trap. Springs when a Small to Large creature moves into the 5-foot circle. Once sprung, the spell ends when it holds nobody.") },
      variants: [
        { name: "Hoisted", rules: { duration: manual, ...impose("restrained"), ...repeat("dex"), ...remind("Hangs 3 feet up. An action with Arcana against the spell DC, its own or a helper's in reach, frees it. Also free when the trap's 8 hours are over.") } },
      ],
    },
    "Soul Cage": {
      steps: {
        page: 165,
        from: [held],
        to: [held, on(["bonusAction"], always(self, heal(dice(2, 8))))],
      },
      effect: { duration: minutes(480), ...remind("Six uses of the soul: heal (Bonus Action), ask it one question (no action), Advantage on your next attack roll, check or save before your next turn starts (Bonus Action), or watch a place it knew for up to 10 minutes with Concentration (action). The dead creature can't be revived meanwhile.") },
    },
    "Storm Sphere": {
      effect: { duration: minutes(1), ...remind("20-foot radius, Difficult Terrain. Within 30 feet Disadvantage on Perception by hearing. The bolt starts at the center, reaches 60 feet and has Advantage against a target inside.") },
    },
    "Summon Greater Demon": {
      // The demon shakes off control, at the end of its own turns.
      steps: {
        page: 166,
        from: [save(area, "cha", effect("landed"))],
        to: [held, on(["targetTurnEnd"], save(only(creatures(1), "fiend"), "cha"))],
      },
      effect: { duration: minutes(60), afterwards: "The demon disappears. Out of control it stays 1d6 rounds if you dropped Concentration.", ...remind("A Demon of CR 5 or lower, +1 per slot level above 4, with its own Initiative; you command it without an action. It saves after each of its turns, at Disadvantage if you speak its true name. A success ends your control and it hunts the nearest non-demons; then it stays 1d6 rounds if you drop Concentration. It can't cross a blood circle or target anyone inside.") },
    },
    "Summon Lesser Demons": {
      effect: { duration: minutes(60), afterwards: "The demons disappear. Take them off the board.", ...remind("Roll 1d6: 1-2 two of at most CR 1, 3-4 four of at most CR 1/2, 5-6 eight of at most CR 1/4 (doubled at slot 6-7, tripled at 8-9). One Initiative for all; hostile to everybody, they attack the nearest non-demon. They can't cross a blood circle or target anyone inside.") },
    },
    "Temple of the Gods": {
      steps: {
        page: 167,
        from: [held, on(["enters"], save(area, "cha", effect("landed")))],
        to: [held, on(["enters"], save(only(area, ...OUTSIDERS), "cha", effect("landed", "barred")))],
      },
      effect: { duration: minutes(1440), ...remind("Chosen creature types are tested on trying to enter, and inside subtract 1d4 from attack rolls, checks and saves. No Divination sensors or targeting inside. Healing by a leveled spell there adds your Wisdom modifier, at least 1. Immune to Dispel Magic; Disintegrate destroys it.") },
      variants: [
        { name: "Barred", rules: { duration: minutes(1440), ...remind("Can't enter the temple.") } },
      ],
    },
    "Tenser's Transformation": {
      // The save after the spell has a DC of its own, so it stays words.
      steps: {
        page: 168,
        from: [save(creatures(1), "con", effect("landed"))],
        to: [always(self, tempHp({ flat: { base: 50 } }), effect("always"))],
      },
      effect: { duration: minutes(10), losesTempHp: true, afterwards: "The caster makes a Constitution save against DC 15, not the spell save DC. A failure gives 1 Exhaustion level.", ...change(extra("2d12", "force", { with: WEAPON })), ...remind("No spellcasting. Advantage with simple and martial weapons. Attack twice with the Attack action on your turn, unless a feature already gives more than one attack. Proficiency with armor, shields, those weapons, and Strength and Constitution saves.") },
    },
    "Tiny Servant": {
      effect: { duration: minutes(480), afterwards: "The servants are plain objects again. Take them off the board.", ...remind("One object, plus two per slot level above 3. A Bonus Action commands those within 120 feet; without orders they only defend themselves. At 0 HP it is an object again and takes the excess damage.") },
    },
    "Transmute Rock": {
      // Whoever stands in new mud, whom mud from a ceiling hits, and whom hardening mud catches.
      steps: {
        page: 169,
        from: [held, on(["cast", "enters", "targetTurnEnd"], save(area, "str")), save(area, "dex", halved(dice(4, 8), "bludgeoning"))],
        to: [
          held,
          on(["cast", "enters", "targetTurnEnd"], save(area, "str", effect("landed", "sunk-in-mud"))),
          save(area, "dex", halved(dice(4, 8), "bludgeoning")),
          save(area, "dex", effect("landed", "held-by-rock")),
        ],
      },
      effect: { duration: manual, ...remind("Rock to mud: 4 feet of movement per foot, and the save again on first entering on a turn and on ending one there.") },
      variants: [
        { name: "Sunk in mud", rules: { ...impose("restrained"), ...remind("An action pulls it free.") } },
        { name: "Held by rock", rules: { ...impose("restrained"), ...remind("An action with a DC 20 Strength check, its own or a helper's in reach, breaks the rock. So does damage: AC 15, 25 HP, immune to Poison and Psychic.") } },
      ],
      note: "Rock to mud: the first save, or the second for mud that falls from a ceiling. Mud to rock: only the last save, once, and a success puts the creature on the surface.",
    },
    "Wall of Light": {
      steps: {
        page: 170,
        from: [
          held,
          save(area, "con", halved(dice(4, 8, 1), "radiant"), effect("landed", "blinded")),
          on(["targetTurnEnd"], attack("ranged", damage("always", dice(4, 8, 1), "radiant"), damage("landed", dice(4, 8, 1), "radiant"))),
        ],
        to: [
          held,
          save(area, "con", halved(dice(4, 8, 1), "radiant"), effect("landed", "blinded")),
          on(["targetTurnEnd"], always(area, damage("always", dice(4, 8, 1), "radiant"))),
          on(["action"], attack("ranged", damage("landed", dice(4, 8, 1), "radiant"))),
        ],
      },
      effect: { duration: minutes(10), ...remind("Blocks sight but not movement. Bright Light 120 feet, Dim 120 more. An action fires a beam at a creature within 60 feet of the wall and shortens it by 10 feet, hit or miss; at 0 feet the spell ends.") },
      variants: [
        { name: "Blinded", rules: { reminders: [], duration: minutes(1), ...own, ...impose("blinded"), ...repeat("con") } },
      ],
    },
    "Wall of Sand": {
      steps: {
        page: 170,
        from: [held],
        to: [held, on(["cast", "enters"], always(area, effect("always", "inside")))],
      },
      effect: { duration: minutes(10), ...remind("Blocks sight but not movement; inside, Blinded and 3 feet of movement per foot.") },
      variants: [
        { name: "Inside", rules: { ...whileHeld, ...impose("blinded"), ...remind("Clear on leaving the sand.") } },
      ],
    },
    "Wall of Water": {
      effect: { duration: minutes(10), ...remind("Difficult Terrain. Ranged weapon attacks through it have Disadvantage and Fire damage is halved. Cold spells freeze a 5-foot section: AC 5, 15 HP; destroyed, it stays open.") },
    },
    "Warding Wind": {
      // Everybody in the wind is deafened, the caster too.
      steps: {
        page: 170,
        from: [held],
        to: [held, on(["cast", "enters"], always(area, effect("always", "inside")))],
      },
      effect: { duration: minutes(10), ...impose("deafened"), ...remind("10 feet around you: Difficult Terrain for others, small flames go out, gas and fog stay outside, and ranged weapon attacks in or out have Disadvantage.") },
      variants: [
        { name: "Inside", rules: { ...whileHeld, ...remind("Clear on leaving the wind.") } },
      ],
    },
    "Watery Sphere": {
      // For whoever is in it at the cast, comes into it or is rammed.
      steps: {
        page: 170,
        from: [held, save(area, "str", effect("landed", "engulfed"))],
        to: [held, on(["cast", "enters", "action"], save(area, "str", effect("landed", "engulfed")))],
      },
      effect: { duration: minutes(1), ...remind("Holds one Large creature or four smaller ones; beyond that a random one falls out Prone. An action moves it 30 feet."), afterwards: "Those inside fall Prone. Normal flames within 30 feet go out." },
      variants: [
        { name: "Engulfed", rules: { ...whileHeld, ...impose("restrained"), ...repeat("str"), ...remind("Moves with the sphere.") } },
      ],
      note: "A success puts the creature outside. Huge or larger succeeds at once.",
    },
    "Whirlwind": {
      // Whoever fails and is Large or smaller also makes the second save.
      steps: {
        page: 171,
        from: [
          held,
          save(creatures(1), "dex", halved(dice(10, 6), "bludgeoning")),
          save(creatures(1), "str", effect("landed", "caught")),
        ],
        to: [
          held,
          on(["cast", "enters"], save(area, "dex", halved(dice(10, 6), "bludgeoning"))),
          on(["cast", "enters"], save(area, "str", effect("landed", "caught"))),
        ],
      },
      effect: { duration: minutes(1), afterwards: "Whoever it caught falls.", ...remind("An action moves it 30 feet. Meeting the whirlwind tests a creature, once per turn.") },
      variants: [
        { name: "Caught", rules: { ...whileHeld, ...impose("restrained"), ...remind("Rises 5 feet at the start of each of its turns and moves with the whirlwind. An action with a Strength or Dexterity check against the spell DC escapes, hurled 3d6 × 10 feet away.") } },
      ],
      note: "Only a Large or smaller creature that failed the first save makes the second.",
    },
    "Wrath of Nature": {
      steps: {
        page: 171,
        from: [held],
        to: [
          held,
          on(["casterTurnStart"], save(area, "dex", damage("landed", dice(4, 6), "slashing"))),
          on(["casterTurnEnd"], save(creatures(1), "str", effect("landed", "rooted"))),
          on(["bonusAction"], attack("ranged", damage("landed", dice(3, 8), "bludgeoning"))),
          on(["bonusAction"], save(creatures(1), "str", effect("landed", "knocked-prone"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("In the cube: undergrowth is Difficult Terrain for enemies, trees lash enemies within 10 feet at your turn start, vines grab one creature on the ground at your turn end, and a Bonus Action hurls a rock, whose hit also asks for the Strength save.") },
      variants: [
        { name: "Rooted", rules: { ...whileHeld, ...impose("restrained"), ...remind("An action with Athletics against the spell DC breaks free.") } },
        prone,
      ],
    },
    "Zephyr Strike": {
      effect: { duration: minutes(1), ...change({ ...pace(30, "walk"), when: "on the turn of the chosen attack" }, extra("1d8", "force", { with: WEAPON, when: "on that one attack" })), ...remind("Your movement provokes no Opportunity Attacks. Once, on your turn: Advantage on one weapon attack.") },
    },
  },

  TCE: {
    "Booming Blade": {
      // The weapon attack is the caster's own. Moving away sets off the rest.
      steps: {
        page: 106,
        from: [held],
        to: [always(creatures(1), effect("always")), on(["trigger"], always(affected, damage("always", dice(1, 8, 1), "thunder")))],
      },
      effect: { duration: next("source", "start"), ...remind("Willingly moving 5 feet or more deals the later damage and ends the spell.") },
      note: "A weapon attack, and only a hit leaves the effect. From level 5 the hit adds 1d8 Thunder (2d8 at 11, 3d8 at 17).",
    },
    "Dream of the Blue Veil": {
      // The caster dreams too.
      steps: {
        page: 106,
        from: [always(creatures(9), effect("always"))],
        to: [always(self, effect("always")), always(creatures(8), effect("always"))],
      },
      effect: { duration: minutes(360), ...impose("unconscious"), ...remind("Any damage ends it for that creature, which stays behind; damage to the caster ends it for all. After the full time everyone is in the other world.") },
    },
    "Green-Flame Blade": {
      note: "A weapon attack. On a hit a second creature within 5 feet of the target takes your spellcasting modifier in Fire. From level 5 both also take 1d8 Fire (2d8 at 11, 3d8 at 17).",
    },
    "Intellect Fortress": {
      effect: { duration: minutes(60), ...defend({ resist: ["psychic"] }), ...remind("Advantage on Intelligence, Wisdom and Charisma saves.") },
    },
    "Lightning Lure": {
      note: "A failure pulls up to 10 feet toward you. Damage only if the target is then within 5 feet of you.",
    },
    "Spirit Shroud": {
      effect: { duration: minutes(1), ...remind("Choose the type.") },
      variants: choices(["radiant", "necrotic", "cold"], () => "A target that takes the extra damage can't regain HP until your next turn starts. Chosen creatures that start a turn within 10 feet lose 10 feet of Speed until then.",
        type => change(extra(growing("slot", [3, "1d8"], [5, "2d8"], [7, "3d8"], [9, "4d8"]), type, { when: "against a creature within 10 feet" }))),
    },
    "Summon Shadowspawn": {
      effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Choose the emotion of the spirit.") },
      variants: choices(["Fury", "Despair", "Fear"], form => summoned(`Shadow Spirit (${form})`)),
    },
    "Tasha's Caustic Brew": {
      steps: {
        page: 115,
        from: [held, save(area, "dex"), on(["targetTurnStart"], always(area, damage("always", dice(2, 4, 2), "acid")))],
        to: [save(area, "dex", effect("landed")), on(["targetTurnStart"], always(affected, damage("always", dice(2, 4, 2), "acid")))],
      },
      effect: { duration: minutes(1), ...remind("Covered in acid. An action, its own or somebody else's, scrapes it off.") },
    },
    "Tasha's Mind Whip": {
      effect: { duration: next("target", "end"), ...remind("No Reactions. On its next turn it moves, takes an action or takes a Bonus Action: one of the three.") },
    },
    "Tasha's Otherworldly Guise": {
      effect: { duration: minutes(1) },
      variants: [
        { name: "Lower Planes", rules: { ...defend({ immune: ["fire", "poison"], conditionImmune: ["poisoned"] }, ac(2), grantSpeed("fly", 40)), ...remind("Weapon attacks are magical and can use the spellcasting modifier. Attack twice with the Attack action on your turn, unless a feature already gives more than one attack.") } },
        { name: "Upper Planes", rules: { ...defend({ immune: ["necrotic", "radiant"], conditionImmune: ["charmed"] }, ac(2), grantSpeed("fly", 40)), ...remind("Weapon attacks are magical and can use the spellcasting modifier. Attack twice with the Attack action on your turn, unless a feature already gives more than one attack.") } },
      ],
    },
  },

  EGW: {
    "Dark Star": {
      steps: {
        page: 186,
        from: [held, on(["enters", "targetTurnStart"], save(area, "con", halved(dice(8, 10), "force")))],
        to: [
          held,
          on(["cast", "enters"], always(area, effect("always", "fully-inside"))),
          on(["enters", "targetTurnStart"], save(area, "con", halved(dice(8, 10), "force"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("Difficult Terrain in magical darkness that Darkvision and nonmagical light can't pierce. No sound inside or through it. Fully inside: Deafened, immune to Thunder, no Verbal components. At 0 HP from it a creature is disintegrated.") },
      variants: [
        { name: "Fully inside", rules: { ...whileHeld, ...impose("deafened"), ...defend({ immune: ["thunder"] }), ...remind("Can't cast with a Verbal component. Clear on leaving.") } },
      ],
    },
    "Fortune's Favor": {
      effect: { duration: minutes(60), ...remind("Once, for its own attack roll, check or save, or an attack roll against it: roll another d20 and choose which counts. That ends the spell on it.") },
    },
    "Gift of Alacrity": {
      effect: { duration: minutes(480), ...change(rollBonus("initiative", "1d8")) },
    },
    // The pull is over at once.
    "Gravity Fissure": {
      note: "First save: in the line. Second: outside it within 10 feet, no damage on a success and pulled in on a failure.",
    },
    "Immovable Object": {
      effect: { duration: minutes(60), ...remind("Holds 4,000 pounds in the air. An action with a Strength check against the spell DC moves it 10 feet. Slot 4-5: DC +5, 8,000 pounds; slot 6+: DC +10, 20,000 pounds. You and designated creatures move it freely; the password within 5 feet suppresses it for 1 minute.") },
      bySlot: [{ from: 4, duration: minutes(1440) }, { from: 6, duration: manual }],
    },
    "Magnify Gravity": {
      effect: { duration: next("target", "end"), ...change(scaleSpeed(0.5)), ...remind("Until the caster's next turn starts, lifting or moving a loose object in the sphere takes a Strength check against the spell DC.") },
    },
    "Ravenous Void": {
      // The pull is felt within 100 feet, the damage only inside.
      steps: {
        page: 188,
        from: [held, on(["enters", "targetTurnStart"], always(area, damage("always", dice(5, 10), "force")))],
        to: [
          held,
          on(["targetTurnStart"], save(area, "str")),
          on(["enters", "targetTurnStart"], always(area, damage("always", dice(5, 10), "force"), effect("always", "caught"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("Difficult Terrain in the sphere and 100 feet around it. Starting a turn within 100 feet asks for the save or pulls to the center. Entering the sphere or starting there deals the damage and catches. Loose objects are pulled at your turn start. At 0 HP from it a creature is gone.") },
      variants: [
        { name: "Caught", rules: { ...whileHeld, ...impose("restrained"), ...remind("Until out of the sphere, or an action with a Strength check against the spell DC, its own or a helper's in reach.") } },
      ],
    },
    "Reality Break": {
      // The d10 picks one of the four.
      steps: {
        page: 189,
        from: [save(creatures(1), "wis", effect("landed"))],
        to: [
          save(creatures(1), "wis", effect("landed")),
          on(["trigger"], always(creatures(1), damage("always", dice(6, 12), "psychic"), effect("always", "vision"))),
          on(["trigger"], save(creatures(1), "dex", halved(dice(8, 12), "force"))),
          on(["trigger"], always(creatures(1), damage("always", dice(10, 12), "force"), effect("always", "knocked-prone"))),
          on(["trigger"], always(creatures(1), damage("always", dice(10, 12), "cold"), effect("always", "dark-void"))),
        ],
      },
      effect: { duration: minutes(1), ...repeat("wis"), reminders: [
        { context: "active", text: "No Reactions." },
        { context: "start", text: "Roll 1d10 and use that step alone: 1-2 Psychic damage and Stunned; 3-5 the Dexterity save; 6-8 teleported up to 30 feet, Force damage and Prone; 9-10 Cold damage and Blinded." },
      ] },
      variants: [
        { name: "Vision", rules: { duration: manual, ...own, saves: [], ...impose("stunned"), ...remind("Clear at this turn's end.") } },
        { name: prone.name, rules: { ...prone.rules, saves: [] } },
        { name: "Dark void", rules: { duration: manual, ...own, saves: [], ...impose("blinded"), ...remind("Clear at this turn's end.") } },
      ],
    },
    "Temporal Shunt": {
      effect: { duration: next("target", "start"), ...remind("Out of time: its attack misses or its spell is wasted. Returns to its space or the nearest free one as its next turn starts, remembering nothing of it.") },
    },
    "Tether Essence": {
      // Both have to fail.
      steps: {
        page: 189,
        from: [save(creatures(1), "con", effect("landed"))],
        to: [save(creatures(2), "con", effect("landed"))],
      },
      effect: { duration: minutes(60), afterwards: "It ends for both: end it on the other creature too.", ...remind("Damage and healing of one also go to the other. Ends for both when either drops to 0 HP or loses it.") },
      note: "Disadvantage within 30 feet of each other. Only if both fail is either affected.",
    },
    "Time Ravage": {
      steps: {
        page: 189,
        from: [save(creatures(1), "con", halved(dice(10, 12), "necrotic"))],
        to: [save(creatures(1), "con", halved(dice(10, 12), "necrotic"), effect("landed"))],
      },
      effect: { duration: manual, ...change(scaleSpeed(0.5, "walk")), ...remind("Aged, with 30 days to live: Disadvantage on attack rolls, checks and saves. Only Wish or a level 9 Greater Restoration undoes it.") },
    },
    "Wristpocket": {
      effect: { duration: minutes(60), ...remind("One object of up to 5 pounds. An action brings it back to your hand or stores it again. It lands at your feet at the end.") },
    },
  },

  AI: {
    "Distort Value": {
      effect: { duration: minutes(480), ...remind("The object seems worth twice or half its value. Investigation against the spell DC sees the truth.") },
    },
    "Fast Friends": {
      // A task that harms it or goes against its nature.
      steps: {
        page: 75,
        from: [save(only(creatures(1, 1), "humanoid"), "wis", effect("landed"))],
        to: [save(only(creatures(1, 1), "humanoid"), "wis", effect("landed")), on(["trigger"], save(affected, "wis", released))],
      },
      effect: { duration: minutes(60), ...impose("charmed"), ...remind("Does what you ask as a friend. A task that could harm it or that it would never do allows another save, with Advantage while you or your companions fight it. A deadly task ends the spell. Afterward it knows it was Charmed.") },
    },
    "Incite Greed": {
      effect: { duration: minutes(1), ...impose("charmed"), ...repeat("wis"), ...remind("Can only move toward you by a safe way, and stands staring at the gem within 5 feet. Ends if you or your companions harm it.") },
    },
    "Jim's Glowing Coin": {
      effect: { duration: minutes(1), ...remind("Disadvantage on Perception checks and Initiative.") },
    },
    "Jim's Magic Missile": {
      // A critical hit rolls 5d4, and a 1 on the d20 turns every dart on the caster.
      steps: {
        page: 76,
        from: [{ ...attack("ranged", damage("landed", dice(2, 4), "force")), targets: { ...creatures(1, 1), repeat: true } }],
        to: [{ ...attack("ranged", damage("landed", dice(2, 4), "force")), targets: { ...creatures(3, 1), repeat: true } }],
      },
      note: "A Critical Hit deals 5d4. A 1 on any dart makes all of them miss, and each deals 1 Force to you.",
    },
    "Motivational Speech": {
      effect: { duration: minutes(60), endsWithoutTempHp: true, ...remind("Advantage on Wisdom saves. When an attack hits it, Advantage on its next attack roll.") },
    },
  },

  FTD: {
    "Ashardalon's Stride": {
      // Each creature or object the caster passes.
      steps: {
        page: 19,
        from: [held],
        to: [held, on(["trigger"], always(area, damage("always", dice(1, 6, 1), "fire")))],
      },
      effect: { duration: minutes(1), ...change(pace(growing("slot", [3, 20], [4, 25], [5, 30], [6, 35], [7, 40], [8, 45], [9, 50]))), ...remind("No Opportunity Attacks. Passing within 5 feet burns a creature or loose object, at most once per turn.") },
    },
    "Draconic Transformation": {
      steps: {
        page: 19,
        from: [held],
        to: [held, on(["cast", "bonusAction"], save(area, "dex", halved(dice(6, 8), "force")))],
      },
      effect: { duration: minutes(1), ...change(grantSpeed("fly", 60)), ...remind("Blindsight 30 feet. The 60-foot cone comes at the cast and by a Bonus Action later.") },
    },
    "Fizban's Platinum Shield": {
      effect: { duration: minutes(1), ...defend({ resist: ["acid", "cold", "fire", "lightning", "poison"] }, ...cover(2)), ...remind("Half Cover; on Dexterity saves for half damage, none on a success and half on a failure. A Bonus Action passes the field to somebody else, at most 60 feet from it.") },
    },
    "Nathair's Mischief": {
      // The d4 picks one of the three, or the ground.
      steps: {
        page: 20,
        from: [held],
        to: [
          held,
          on(["cast", "casterTurnStart"], save(area, "wis", effect("landed", "charmed"))),
          on(["cast", "casterTurnStart"], save(area, "dex", effect("landed", "blinded"))),
          on(["cast", "casterTurnStart"], save(area, "wis", effect("landed", "giggling"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("At each of your turn starts move the cube up to 10 feet and roll again.") },
      variants: [
        { name: "Charmed", rules: { reminders: [], duration: next("source", "start"), ...own, ...impose("charmed") } },
        { name: "Blinded", rules: { reminders: [], duration: next("source", "start"), ...own, ...impose("blinded") } },
        { name: "Giggling", rules: { duration: next("source", "start"), ...own, ...impose("incapacitated"), ...remind("Spends all its movement in a random direction.") } },
      ],
      note: "Roll 1d4 and fill in that one: 1 Wisdom save or Charmed, 2 Dexterity save or Blinded, 3 Wisdom save or giggling, 4 Difficult Terrain without a save.",
    },
    "Rime's Binding Ice": {
      effect: { duration: minutes(1), ...change(speedLimit(0)), ...remind("An action, its own or somebody's in reach, breaks the ice.") },
    },
  },

  SCC: {
    "Borrowed Knowledge": {
      effect: { duration: minutes(60), ...remind("Proficiency in the chosen skill. Ends if recast.") },
      variants: choices(SKILLS, skill => `Proficiency in ${skill}. Ends if recast.`),
    },
    "Kinetic Jaunt": {
      // Only for a turn that ends in somebody's space.
      steps: {
        page: 37,
        from: [held],
        to: [held, on(["casterTurnEnd"], always(self, damage("always", dice(1, 8), "force")))],
      },
      effect: { duration: minutes(1), ...change(pace(10, "walk")), ...remind("No Opportunity Attacks, and you move through creatures' spaces freely. Ending a turn in one puts you back in your last free space and deals the damage.") },
    },
    "Silvery Barbs": {
      // The one who is encouraged, not the one who rerolls.
      steps: {
        page: 38,
        from: [held],
        to: [always(creatures(1), effect("always"))],
      },
      effect: { duration: minutes(1), ...remind("Spend Advantage on its next attack roll, check or save. Never from two castings at once.") },
      note: "The triggering creature rerolls and takes the lower die. Choose another one for the Advantage.",
    },
  },

  LLK: {
    "Flock of Familiars": {
      effect: { duration: minutes(60), ...remind("Three familiars of one creature type, plus one per slot level above 2, one fewer if you already have one. Telepathy and shared senses within 1 mile. One of them can deliver a touch spell each turn.") },
    },
    "Galder's Speedy Courier": {
      effect: { duration: minutes(10), ...remind("Closing the lid sends the chest to the named creature, which alone can open it. What is left returns to your feet at the end. Another plane needs a level 8 slot.") },
    },
    "Galder's Tower": {
      effect: { duration: minutes(1440), ...remind("Two floors, plus one per slot level above 3. Recast to keep it another 24 hours; daily castings here for a year make it permanent. At the end everybody inside is safely outside.") },
    },
  },

  BMT: {
    "Antagonize": {
      // The effect is only for somebody who can't make the forced attack, so no step leaves it and the table adds it.
      effect: { duration: next("source", "start"), ...remind("Disadvantage on its next attack roll.") },
      note: "After a failed save the target attacks with its Reaction. Only if it can't, add the effect to it.",
    },
    "Spirit of Death": {
      effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind(summoned("Reaper Spirit")) },
    },
  },

  IDRotF: {
    "Create Magen": {
      effect: { duration: manual, ...remind("Your Hit Point maximum is lower by the magen's CR, at least 1, until a Wish undoes it. The magen obeys you.") },
    },
  },

  SatO: {
    "Gate Seal": {
      effect: { duration: minutes(1440), ...remind("In the 30-foot cube portals close and stay closed, and planar travel in or out fails.") },
      bySlot: [{ from: 6, duration: manual }],
    },
    "Warp Sense": {
      effect: { duration: minutes(1), ...remind("Senses portals within 30 feet. An action studies one with a DC 15 spellcasting ability check: success shows destination and key and ends the spell, failure bars that portal for this casting.") },
    },
  },

  AAG: {
    "Air Bubble": {
      steps: {
        page: 22,
        from: [always(creatures(1), effect("always"))],
        to: [always(creatures(1, 2), effect("always"))],
      },
      effect: { duration: minutes(1440), ...remind("Fresh air around one head.") },
    },
  },

  "AitFR-AVT": {
    "Linked Glyphs": {
      effect: { duration: manual, ...remind("Record trigger, exceptions and where both glyphs are. Triggering ends the spell; moving the first glyph over 10 feet breaks it.") },
      variants: [
        { name: "Alarm Glyph", rules: { ...remind("Record trigger and exceptions. Both glyphs stay within 100 miles of each other. Triggered, it pings you within 1 mile of the second glyph, wakes you, and ends. Moving the first glyph over 10 feet breaks it.") } },
        { name: "Spell Glyph", rules: { ...remind("Record trigger, exceptions and the stored spell of level 4 or lower, or up to the slot from slot 5. The glyphs are within 100 feet of each other. Triggered, the spell is cast at the intruder, or its area centers on the second glyph; one with Concentration lasts its full time. Moving the first glyph over 10 feet breaks it.") } },
      ],
    },
  },

  GGR: {
    "Encode Thoughts": {
      effect: { duration: minutes(480), ...remind("Record the memory in the thought strand. Casting this while holding one reads it. Ends if recast.") },
    },
  },

  EFA: {
    "Homunculus Servant": {
      effect: { duration: manual, ...remind("Use Homunculus Servant statistics for the slot. Shares your Initiative, acts right after you and obeys (no action); without orders it Dodges and avoids danger. A new one replaces it.") },
    },
  },

  FRHoF: {
    "Alustriel's Mooncloak": {
      steps: {
        page: 142,
        from: [held],
        to: [held, on(["action"], always(creatures(1), heal({ ...dice(4, 10), modifier: true })))],
      },
      effect: { duration: minutes(1), ...defend({ resist: ["cold", "lightning", "radiant"] }, ...cover(2, 20)), ...remind("Dim Light within 20 feet; there allies too have Half Cover and resist Cold, Lightning and Radiant. Either ends the spell: a Reaction to succeed on a failed save against Frightened, Grappled or Restrained, or the healing as a Magic action for one in the area.") },
    },
    "Backlash": {
      note: "You take 4d6 + your spellcasting modifier less, plus 1d6 per slot level above 4. The save is only for a creature in range that dealt the damage.",
    },
    "Blade of Disaster": {
      // Two attacks each time.
      steps: {
        page: 143,
        from: [held, always(creatures(1), damage("always", dice(10, 6), "force"))],
        to: [
          held,
          on(["cast", "bonusAction"], { ...attack("melee", damage("landed", dice(10, 6), "force")), targets: { ...creatures(2), repeat: true } }),
        ],
      },
      effect: { duration: minutes(1), ...remind("Attacks within 5 feet of the rift; a roll of 18 or higher is a Critical Hit. A Bonus Action on later turns moves it up to 60 feet, through any barrier, and attacks twice again.") },
    },
    "Cacophonic Shield": {
      effect: { duration: minutes(10), ...defend({ resist: ["thunder"] }), ...remind("10 feet around you; designated creatures are unaffected and others are tested at most once per turn, also when it moves onto them. Ranged attack rolls against you have Disadvantage.") },
      variants: [
        { name: "Deafened", rules: { reminders: [], duration: next("source", "start"), ...own, ...defend(), ...impose("deafened") } },
      ],
    },
    "Conjure Constructs": {
      // One of the two each time.
      steps: {
        page: 143,
        from: [held],
        to: [
          held,
          on(["cast", "action"], save(creatures(1), "dex", halved(dice(3, 6, 1), "force"))),
          on(["cast", "action"], always(creatures(1), tempHp({ ...dice(1, 6, 1), modifier: true }))),
        ],
      },
      effect: { duration: minutes(10), ...remind("A Magic action does the same again. Moving on your turn also moves them up to 30 feet.") },
      note: "One target within 5 feet of the spirits: damage or Temporary HP.",
    },
    "Death Armor": {
      // Whoever hits the target.
      steps: {
        page: 143,
        from: [always(creatures(1), damage("always", dice(2, 4), "necrotic"), effect("always"))],
        to: [always(creatures(1), effect("always")), on(["trigger"], always(creatures(1), damage("always", dice(2, 4), "necrotic")))],
      },
      effect: { duration: minutes(60), ...remind("Advantage on death saves. Once per turn, an attacker within 5 feet that hits it with a melee attack roll takes the damage.") },
    },
    "Deryan's Helpful Homunculi": {
      effect: { duration: minutes(480), ...remind("They count as one assistant for crafting, proficient in Arcana and with the tools used, and halve the time.") },
    },
    "Dirge": {
      steps: {
        page: 144,
        from: [
          held,
          on(["enters", "targetTurnEnd"], save(area, "con", halved(dice(3, 10), "necrotic"), effect("landed", "knocked-prone"))),
        ],
        to: [held, on(["enters", "targetTurnEnd"], save(area, "con", halved(dice(3, 10), "necrotic"), effect("landed", "knocked-prone"), effect("resisted", "slowed")))],
      },
      effect: { duration: minutes(1), ...remind("60 feet around you; designated creatures are unaffected. Others can't regain HP there and are tested at most once per turn, also when it moves onto them. As a Circle spell it lasts 10 minutes and a failure adds 1 Exhaustion level.") },
      variants: [
        prone,
        { name: "Slowed", rules: { ...whileHeld, ...change(scaleSpeed(0.5)), ...remind("The spell names no end, so the table says when it clears.") } },
      ],
    },
    "Doomtide": {
      steps: {
        page: 144,
        from: [held, on(["cast", "enters", "targetTurnEnd"], save(area, "wis", halved(dice(5, 6), "psychic")))],
        to: [held, on(["cast", "enters", "targetTurnEnd"], save(area, "wis", halved(dice(5, 6), "psychic"), effect("landed", "shaken")))],
      },
      effect: { duration: minutes(1), ...remind("20-foot radius of magical Darkness. At your turn start it moves 10 feet away from you. A creature is tested at most once per turn, also when it moves onto them. Strong wind ends it. As a Circle spell it lasts until dispelled, without Concentration.") },
      variants: [
        { name: "Shaken", rules: { reminders: [], duration: next("target", "end"), ...own, ...change(rollBonus("save", "-1d6")) } },
      ],
    },
    "Elminster's Effulgent Spheres": {
      steps: {
        page: 144,
        from: [held],
        to: [held, on(["bonusAction"], attack("ranged", damage("landed", dice(3, 6), ...ELEMENTS)))],
      },
      effect: { duration: minutes(60), ...remind("Six spheres, plus one per slot level above 6; the last one spent ends the spell. A Bonus Action throws one within 120 feet, hit or miss. A Reaction to Acid, Cold, Fire, Lightning or Thunder damage spends one for Resistance to it until your next turn starts.") },
    },
    "Elminster's Elusion": {
      effect: { duration: minutes(10), ...remind("Advantage on saves against spells and magical effects, and no damage on a successful save that would halve it.") },
    },
    "Holy Star of Mystra": {
      steps: {
        page: 145,
        from: [held, on(["bonusAction"], attack("ranged", damage("landed", { ...dice(4, 10), modifier: true }, "force", "radiant")))],
        to: [held, on(["cast", "bonusAction"], attack("ranged", damage("landed", { ...dice(4, 10), modifier: true }, "force", "radiant")))],
      },
      effect: { duration: minutes(1), ...change(...cover(5)), ...remind("Three-Quarters Cover, Bright Light 5 feet and Dim 5 more. The bolt reaches 120 feet. If you save against a spell of at most level 7 without an area and aimed at you alone, a Reaction makes its caster save against it, by their own DC.") },
    },
    "Simbul's Synostodweomer": {
      steps: {
        page: 145,
        from: [always(creatures(1), effect("always"))],
        to: [always(creatures(1), effect("always")), on(["trigger"], always(affected, heal("byHand")))],
      },
      effect: { duration: minutes(60), ...remind("After casting with a slot, it can spend exactly as many Hit Point Dice as the slot's level and regain the roll plus your spellcasting modifier.") },
    },
    "Songal's Elemental Suffusion": {
      steps: {
        page: 145,
        from: [held],
        to: [held, on(["cast", "casterTurnStart"], save(area, "dex", halved(dice(2, 6), ...ELEMENTS), effect("landed", "knocked-prone")))],
      },
      effect: { duration: minutes(1), ...change(grantSpeed("fly", 30, true)), ...remind("Use the part with your Resistance in its place: Acid, Cold, Fire, Lightning or Thunder. The burst reaches 15 feet and its type is chosen each time. As a Circle spell it lasts 10 minutes, for more creatures.") },
      // The burst names its own part, so the cast does not ask for one of these. They are picked by hand.
      variants: [...choices(ELEMENTS, () => "The burst reaches 15 feet and its type is chosen each time. As a Circle spell it lasts 10 minutes, for more creatures.",
        type => defend({ resist: [type] }, grantSpeed("fly", 30, true))), { ...prone, rules: { ...prone.rules, ...change() } }],
    },
    "Spellfire Storm": {
      // Whoever casts a spell inside may lose it.
      steps: {
        page: 146,
        from: [held, on(["cast", "enters", "targetTurnEnd"], save(area, "con", halved(dice(4, 10, 1), "radiant")))],
        to: [
          held,
          on(["cast", "enters", "targetTurnEnd"], save(area, "con", halved(dice(4, 10, 1), "radiant"))),
          on(["trigger"], save(creatures(1), "con")),
        ],
      },
      effect: { duration: minutes(1), ...remind("20-foot radius; designated creatures are unaffected and others are damaged at most once per turn. Casting inside asks for a Constitution save: failure wastes the spell, but not the slot. As a Circle spell no Concentration: 1 hour and 40 feet, 8 hours and 60 feet with 4 secondary casters, 24 hours and 100 feet with 7. A caster's next such circle ends it.") },
    },
    "Syluné's Viper": {
      steps: {
        page: 147,
        from: [always(self, tempHp({ flat: { base: 15 } }), effect("always"))],
        to: [
          always(self, tempHp({ flat: { base: 15, perLevel: 5 } }), effect("always")),
          on(["action"], attack("ranged", damage("landed", dice(1, 6, 1), "force"), effect("landed", "venom"))),
        ],
      },
      effect: { duration: minutes(60), endsWithoutTempHp: true, ...change(grantSpeed("climb", "walk")), ...remind("A Magic action bites within 50 feet.") },
      variants: [
        { name: "Venom", rules: { ...change(), duration: next("source", "start"), conditions: [{ name: "poisoned" }, { name: "incapacitated", dependsOn: "poisoned" }], ...remind("Incapacitated while Poisoned.") } },
      ],
    },
    "Wardaway": {
      effect: { duration: next("source", "start"), ...change(scaleSpeed(0.5)), ...remind("On its next turn only one of action and Bonus Action.") },
      note: "Constructs and Undead succeed at once.",
    },
  },

  AU: {
    "Aura of Evasion": {
      // The saves are those the aura helps with.
      steps: {
        page: 35,
        from: [save(creatures(1), "dex", effect("landed"))],
        to: [held],
      },
      effect: { duration: minutes(1), ...remind("You and allies within 30 feet have Advantage on Dexterity saves; where one is for half damage, none on a success and half on a failure. Not while Incapacitated.") },
    },
    "Battle Familiar": {
      effect: { duration: minutes(60), endsWhen: ["sourceDead"], afterwards: "The battle familiar disappears. Your own familiar only loses the form and what is left of its Temporary HP.", ...remind("Choose the form of the familiar.") },
      variants: choices(["Brute", "Flyer", "Stalker"], form => `Use Battle Familiar statistics for the slot, ${form} form. Rolls its own Initiative. Gone at 0 HP or when you die; recasting replaces it. Cast on your Find Familiar familiar, it keeps its own HP and gains Temporary HP equal to the new form's; the spell ends when they are gone.`),
    },
    "Catnap": {
      effect: { duration: minutes(10), ...impose("unconscious"), ...remind("Ends on damage or when somebody uses an action to shake it awake. The full time gives a Short Rest, and then Catnap can't affect it until a Long Rest.") },
    },
    "Detonate": {
      note: "The burst spares the first target. The others save with Disadvantage if it fell to 0 HP.",
    },
    "Disruptive Tune": {
      effect: { duration: minutes(1), ...remind("Disadvantage on Constitution saves to keep Concentration.") },
      note: "A failure also ends the target's Concentration at once.",
    },
    "Distorted Distance": {
      // One of the two for each creature.
      steps: {
        page: 38,
        from: [held],
        to: [
          held,
          on(["cast", "enters", "targetTurnEnd"], save(area, "int", damage("landed", dice(2, 10), "psychic"), effect("landed", "dizzying-elongation"))),
          on(["cast", "enters", "targetTurnEnd"], always(area, effect("always", "shortened-space"))),
        ],
      },
      effect: { duration: minutes(10), ...remind("60-foot radius. Again when a creature enters or ends a turn there, at most once per turn.") },
      variants: [
        { name: "Dizzying Elongation", rules: { duration: manual, ...own, ...remind("The sphere is Difficult Terrain for it. Clear at the end of its turn.") } },
        { name: "Shortened Space", rules: { duration: next("target", "end"), ...own, ...change(pace(20)) } },
      ],
      note: "For each creature choose the save or the extra Speed.",
    },
    "Dueling Ground": {
      steps: {
        page: 38,
        from: [always(creatures(1, 1), effect("always"))],
        to: [always(creatures(2, 1), effect("always"))],
      },
      effect: { duration: minutes(60), ...remind("At 0 HP there, or instead of an instant death without damage, it is at 0 HP, Stable and teleported outside. Ends if anybody but a duelist enters. The last one left is crowned with runes.") },
    },
    "Enervation": {
      steps: {
        page: 38,
        from: [
          held,
          save(creatures(1), "dex", damage("landed", dice(6, 8, 1), "necrotic")),
          on(["bonusAction"], always(area, damage("always", dice(2, 8), "necrotic"))),
          on(["bonusAction"], always(self, heal("byHand"))),
        ],
        to: [
          save(creatures(1), "dex", halved(dice(6, 8, 1), "necrotic"), effect("landed")),
          on(["bonusAction"], always(affected, damage("always", dice(2, 8), "necrotic"))),
          on(["cast", "bonusAction"], always(self, heal("byHand"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("A Bonus Action on later turns deals the later damage. Ends if the target is out of range or has Total Cover from you.") },
      note: "You regain half the damage dealt.",
    },
    "Entrancing Mirrors": {
      effect: { duration: minutes(1), ...impose("stunned"), ...repeat("int"), ...change({ kind: "times", to: "speed", by: 0.5, while: "stunned" }) },
    },
    "Fractured Awareness": {
      effect: { duration: minutes(1), ...repeat("int"), ...remind("Disadvantage on D20 Tests.") },
    },
    "Grave Ground": {
      steps: {
        page: 40,
        from: [
          held,
          save(creatures(1), "str", damage("landed", dice(6, 6, 1), "necrotic")),
          on(["enters", "targetTurnEnd"], save(area, "str", damage("landed", dice(6, 6, 1), "necrotic"))),
        ],
        to: [
          held,
          on(["cast", "enters", "targetTurnEnd"], save(area, "str", damage("landed", dice(6, 6, 1), "necrotic"), effect("landed", "weakened"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("Four 10-foot squares, Difficult Terrain for enemies. Only enemies are tested, at most once per turn.") },
      variants: [
        { name: "Weakened", rules: { duration: next("target", "end"), ...own, ...change(extra("-1d6", undefined, { with: ANY_DAMAGE })) } },
      ],
    },
    "Hindsight": {
      effect: { duration: minutes(60), ...remind("You see the last 10 years within range, about a day per second, at the pace you like.") },
    },
    "Illusory Dragon": {
      // The caster keeps the dragon, whoever fears it. The save to shake that off needs the dragon out of sight.
      steps: {
        page: 40,
        from: [
          held,
          save(creatures(1), "wis", effect("landed", "frightened")),
          save(area, "int", halved(dice(6, 6), "acid", "cold", "fire", "lightning", "necrotic", "poison")),
        ],
        to: [
          held,
          save(area, "wis", effect("landed", "frightened")),
          on(["targetTurnEnd"], save(affected, "wis", released)),
          on(["bonusAction"], save(area, "int", halved(dice(6, 6), "acid", "cold", "fire", "lightning", "necrotic", "poison"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("Record the damage type chosen at the cast. The dragon is immune to damage and conditions. A Bonus Action moves it 60 feet with a 60-foot cone on the way. A Study action with Investigation against the spell DC sees through it: Advantage on both saves.") },
      variants: [
        { name: "Frightened", rules: { ...whileHeld, ...impose("frightened"), ...remind("Drops what it holds. Repeats the save only when it ends a turn without line of sight to the dragon.") } },
      ],
    },
    "Inflict Doubt": {
      effect: { duration: minutes(1), ...repeat("wis"), ...remind("Disadvantage on D20 Tests.") },
    },
    "Invulnerability": {
      effect: { duration: minutes(10), ...defend({ immune: allBut() }) },
    },
    "Iron Body": {
      steps: {
        page: 41,
        from: [always(creatures(1), effect("always"))],
        to: [always(creatures(1), { on: "always", kind: "end", conditions: ["paralyzed", "petrified", "poisoned"] }, effect("always"))],
      },
      effect: { duration: minutes(60), ...defend({ resist: [...WEAPON_DAMAGE, "fire"], immune: ["poison"], conditionImmune: ["paralyzed", "petrified", "poisoned"] }), ...remind("Exhaustion can't rise.") },
    },
    "Lightning Ring": {
      // The line comes later, by an action.
      steps: {
        page: 41,
        from: [
          held,
          save(area, "dex", halved(dice(6, 6), "lightning")),
          on(["enters", "targetTurnEnd"], save(area, "con", halved(dice(3, 6), "lightning"), halved(dice(3, 6), "thunder"), effect("landed", "deafened"))),
        ],
        to: [
          held,
          on(["enters", "targetTurnEnd"], save(area, "con", halved(dice(3, 6), "lightning"), halved(dice(3, 6), "thunder"), effect("landed", "deafened"))),
          on(["action"], save(area, "dex", halved(dice(6, 6), "lightning"))),
        ],
      },
      effect: { duration: minutes(10), ...remind("10 feet around you; you choose who is tested, also when it moves onto them. A Magic action sends a 60-foot line.") },
      variants: [
        { name: "Deafened", rules: { reminders: [], duration: minutes(1), ...own, ...impose("deafened") } },
      ],
    },
    "Negative Energy Flood": {
      // Undead gain instead. A Humanoid it kills rises, and the table adds that, on the caster.
      steps: {
        page: 42,
        from: [save(creatures(1), "con", halved({ ...dice(3, 10, 1), flat: { base: 25 } }, "necrotic"))],
        to: [
          save(only(creatures(1), ...LIVING, "construct"), "con", halved({ ...dice(3, 10, 1), flat: { base: 25 } }, "necrotic")),
          always(only(creatures(1), "undead"), tempHp(dice(3, 10))),
        ],
      },
      effect: { duration: next("source", "start"), ...remind("Only after this killed a Humanoid: a Zombie at your next turn start, under your spoken command for 24 hours.") },
      note: "One target in all: a creature that saves, or an Undead that gains Temporary HP. If a Humanoid dies of it, add the effect to yourself.",
    },
    "Power Word Pain": {
      effect: { duration: minutes(1), ...impose("charmed"), ...repeat("con"), ...change(speedLimit(10)), ...remind("Disadvantage on D20 Tests other than Constitution saves. Casting a spell needs a Constitution save, or the action is wasted, but not the slot.") },
    },
    "Reweave Fate": {
      note: "If the new roll succeeds, add 6d10 Temporary HP.",
    },
    "Spirit Lantern": {
      steps: {
        page: 43,
        from: [held],
        to: [
          held,
          on(["bonusAction"], save(creatures(1), "con", halved({ ...dice(4, 8), modifier: true }, "necrotic"))),
          on(["bonusAction"], always(only(creatures(1), "undead"), heal({ ...dice(4, 8), modifier: true }))),
          on(["bonusAction"], always(creatures(1), effect("always", "warded"))),
        ],
      },
      effect: { duration: minutes(10), afterwards: "The soul fragments that are left are lost.", ...remind("Dim Light 60 feet. An enemy that dies in it leaves a soul fragment; hold as many as your spellcasting modifier. A Bonus Action spends one within 60 feet: drain a creature, repair an Undead or ward an ally.") },
      variants: [
        { name: "Warded", rules: { duration: next("source", "start"), ...remind("Others have Disadvantage on attack rolls against it.") } },
      ],
    },
    "Summon Dinosaur": {
      effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Choose the kind of dinosaur.") },
      variants: choices(["Ankylosaur", "Triceratops", "Tyrannosaur"], form => summoned(`Dinosaur Spirit (${form})`)),
    },
    "Summon Plant": {
      effect: { duration: minutes(60), afterwards: SUMMON_GONE, ...remind("Choose the kind of plant.") },
      variants: choices(["Fungus", "Tree", "Vine"], form => summoned(`Plant Spirit (${form})`)),
    },
    "Transfix": {
      steps: {
        page: 44,
        from: [
          held,
          save(creatures(1), "cha", effect("landed", "transfixed")),
          on(["targetTurnEnd"], always(area, damage("always", dice(4, 8, 1), "psychic"))),
          on(["action"], always(creatures(1), damage("always", dice(4, 8, 1), "psychic"))),
        ],
        to: [
          held,
          on(["cast", "action"], save(creatures(1), "cha", effect("landed", "transfixed"))),
          on(["targetTurnEnd"], always(affected, damage("always", dice(4, 8, 1), "psychic"))),
          on(["trigger"], save(affected, "cha", released)),
        ],
      },
      effect: { duration: minutes(1), ...remind("A Magic action on later turns targets another creature within 60 feet, never one that already saved against this casting.") },
      variants: [
        { name: "Transfixed", rules: { ...whileHeld, conditions: [{ name: "charmed" }, { name: "incapacitated", dependsOn: "charmed" }], ...remind("Moves straight toward you on its turns, without avoiding Opportunity Attacks, until within 5 feet; ending a turn there deals the damage. Before it steps into damaging terrain it repeats the save.") } },
      ],
    },
    "Uncertain Footing": {
      effect: { duration: minutes(1), ...repeat("int"), ...change(scaleSpeed(0.5)), ...remind("No Dash.") },
    },
    "Vision of Elapsing Eons": {
      effect: { duration: minutes(1), ...impose("paralyzed"), ...repeat("int", "end", "endRecipient", "manual"), ...remind("Each failed repeat adds 1 Exhaustion level. Somebody within 5 feet can shake it free with an action.") },
    },
    "Wail of the Banshee": {
      // The save is only for those over the limit.
      steps: {
        page: 45,
        from: [save(creatures(10), "con", halved(dice(12, 10), "psychic"), effect("landed"))],
        to: [
          { targets: creatures(10), test: { kind: "hp", atMost: 50 }, results: [{ on: "landed", kind: "life", becomes: "dead" }] },
          save(creatures(10), "con", halved(dice(12, 10), "psychic"), effect("landed")),
        ],
      },
      effect: { duration: minutes(60), ...impose("deafened") },
      note: "Ten in all, and only those who can hear you. Only those above 50 HP make the save.",
    },
    "Waves of Exhaustion": {
      steps: {
        page: 45,
        from: [held],
        to: [held, on(["action"], save(area, "con", effect("landed", "exhausted")))],
      },
      effect: { duration: minutes(1), afterwards: "Take back the Exhaustion levels it gave.", ...remind("A Magic action sends a 60-foot cone; failure adds 1 Exhaustion level, never above 4.") },
      variants: [
        { name: "Exhausted", rules: { ...whileHeld, ...remind("Add 1 Exhaustion level per failure, never above 4.") } },
      ],
    },
    "Wither and Bloom": {
      // Its own Hit Dice plus the caster's modifier.
      steps: {
        page: 45,
        from: [save(area, "con", halved(dice(3, 6, 1), "necrotic")), always(self, heal("byHand"))],
        to: [save(area, "con", halved(dice(3, 6, 1), "necrotic")), always(creatures(1), heal("byHand"))],
      },
      note: "One creature in the area can spend a Hit Point Die, plus one per slot level above 2, and heals the roll plus your spellcasting modifier.",
    },
    "Zone of Amicability": {
      effect: { duration: minutes(10), ...remind("On your checks to influence a creature within 60 feet, a d20 of 9 or lower counts as 10.") },
    },
  },

  WoW: {
    "Apotheosis": {
      effect: { duration: minutes(1), ...defend({ resist: [...WEAPON_DAMAGE, "radiant"] }, grantSpeed("fly", 90)), ...remind("Slot spells that heal or deal Radiant damage work 2 slot levels higher, at most 9.") },
    },
    "Arcane Pulse": {
      effect: { duration: next("source", "end"), ...change(pace(-10)) },
    },
    "Azure Strike": {
      effect: { duration: next("target", "end"), ...change(pace(-10)) },
    },
    "Azure Sweep": {
      effect: { duration: minutes(1), ...change(pace(-20)) },
    },
    "Blistering Scales": {
      steps: {
        page: 31,
        from: [always(creatures(1), effect("always"))],
        to: [always(creatures(1), effect("always")), on(["trigger"], always(creatures(1), damage("always", dice(1, 8), "fire")))],
      },
      effect: { duration: minutes(1), ...change(ac(1)), ...remind("Five scales, plus one per slot level above 3: each melee attack roll that hits spends one and burns the attacker. Ends when none are left.") },
    },
    "Breath of Eons": {
      // First the curse, and then the damage it adds.
      steps: {
        page: 31,
        from: [held],
        to: [
          held,
          on(["trigger"], always(area, effect("always", "cursed"))),
          on(["trigger"], always(affected, damage("always", dice(1, 10), "force"))),
        ],
      },
      effect: { duration: minutes(1), ...change(grantSpeed("fly", 60, true)), ...remind("No Opportunity Attacks. Moving within 5 feet of a creature can curse it, at most once per turn. The next damage a cursed creature takes adds the Force damage and ends the curse.") },
      variants: [
        { name: "Cursed", rules: { ...change(), duration: next("source", "start"), ...own, ...remind("The next damage it takes adds the Force damage. Then clear it.") } },
      ],
    },
    "Chains of Ice": {
      effect: { duration: next("target", "end"), ...change(scaleSpeed(0.5)) },
    },
    "Combustion": {
      effect: { duration: minutes(1), ...defend({ immune: ["fire"] }), ...remind("Advantage on spell attack rolls, Bright Light 20 feet and Dim 10 more. Your turn end burns chosen creatures within 5 feet.") },
    },
    "Consecration": {
      effect: { duration: minutes(1), ...remind("15 feet around you; Difficult Terrain for Fiends and Undead. You choose who is hurt.") },
    },
    "Consume Soul": {
      note: "After a failed save add Temporary HP to yourself: half the damage dealt.",
    },
    "Curse of Agony": {
      // The first repeat already rolls the next die.
      steps: {
        page: 64,
        from: [held, save(creatures(1), "con", damage("landed", dice(1, 4), "psychic"))],
        to: [
          save(creatures(1), "con", damage("always", dice(1, 4), "psychic"), effect("landed")),
          on(["targetTurnEnd"], save(affected, "con", damage("always", dice(1, 6), "psychic"))),
        ],
      },
      effect: { duration: minutes(1), ...repeat("con"), ...remind("Takes the damage at each repeat save, also when it succeeds. Each failure raises the die for the next: 1d6, 1d8, 1d10, at most 1d12.", "end") },
    },
    "Death and Decay": {
      effect: { duration: next("source", "end"), ...change(extra("1d6", "necrotic", { of: "caster" })) },
    },
    "Demon Spikes": {
      effect: { duration: minutes(1), ...change(ac(2)), ...remind("A creature within 5 feet that hits you with a melee attack roll takes the damage.") },
    },
    "Divine Shield": {
      effect: { duration: next("source", "start"), ...defend({ immune: allBut() }), ...remind("The triggering damage counts too. Speed can't be reduced, reductions are suspended, and nothing moves you against your will.") },
    },
    "Dream Flight": {
      // Whomever the caster passes.
      steps: {
        page: 31,
        from: [held],
        to: [held, on(["trigger"], always(area, heal(dice(5, 4))))],
      },
      effect: { duration: minutes(1), ...change(grantSpeed("fly", 60, true)), ...remind("No Opportunity Attacks. Moving within 5 feet of a creature can heal it, at most once per turn.") },
    },
    "Ebon Might": {
      steps: {
        page: 32,
        from: [held],
        to: [always(area, effect("always"))],
      },
      effect: { duration: next("source", "end"), ...change(extra("1d4", "force")) },
    },
    "Emberstorm": {
      // Everybody in the area burns, whatever the save.
      steps: {
        page: 32,
        from: [
          save(area, "con", halved(dice(6, 8, 1), "fire")),
          on(["trigger"], always(affected, damage("always", dice(1, 8, 1), "fire"))),
        ],
        to: [
          save(area, "con", halved(dice(6, 8, 1), "fire"), effect("always")),
          on(["targetTurnStart"], always(affected, damage("always", dice(1, 8, 1), "fire"))),
        ],
      },
      effect: { duration: manual, ...remind("Burning, with this spell's damage instead of the usual; as read here it also grows by 1d8 per slot level. Clear when the fire is put out.") },
    },
    "Emerald Blossom": {
      // A higher slot adds to the bulb's total, not to each healing.
      steps: {
        page: 32,
        from: [held, on(["casterTurnEnd"], always(area, heal({ flat: { base: 5, perLevel: 5 } })))],
        to: [held, on(["casterTurnEnd"], always(area, heal({ flat: { base: 5 } })))],
      },
      effect: { duration: minutes(1), ...remind("Heals chosen allies within 10 feet of the bulb. It vanishes after 20 HP in total, plus 5 per slot level above 3.") },
    },
    "Entropic Embrace": {
      effect: { duration: minutes(1), ...remind("Constitution saves to keep Concentration succeed. Your space is Lightly Obscured. Once on each of your turns add 1d4 Necrotic to damage you deal or 1d4 to HP you restore, for one creature, plus 1d4 per slot level above 1.") },
    },
    "Eruption": {
      // The ground stays difficult.
      steps: {
        page: 32,
        from: [save(area, "dex", halved(dice(3, 8, 1), "fire"))],
        to: [held, save(area, "dex", halved(dice(3, 8, 1), "fire"))],
      },
      effect: { duration: next("source", "end"), ...remind("Mark Difficult Terrain.") },
    },
    "Explosive Trap": {
      steps: {
        page: 37,
        from: [held, save(area, "dex", damage("landed", dice(8, 6), "fire"))],
        to: [held, on(["trigger"], save(area, "dex", damage("landed", dice(8, 6), "fire")))],
      },
      effect: { duration: minutes(1), ...remind("Goes off when a creature first comes within 5 feet, in a 20-foot radius, and ends the spell. Failure also pushes a Huge or smaller creature 20 feet.") },
    },
    "Eye Beam": {
      // Printed as growing above level 1, though the spell and its class table are of level 2. 3d6 is its damage at level 2.
      steps: {
        page: 20,
        from: [held, on(["action"], save(area, "dex", halved(dice(3, 6, 1), "force")))],
        to: [held, on(["cast", "action"], save(area, "dex", halved(dice(3, 6, 1), "force")))],
      },
      effect: { duration: minutes(1), ...remind("A Magic action on later turns fires the 15-foot cone again.") },
    },
    "Fel Rush": {
      // Each creature or object the caster passes.
      steps: {
        page: 20,
        from: [save(creatures(1), "dex", halved(dice(2, 6, 1), "fire"))],
        to: [held, on(["trigger"], save(area, "dex", halved(dice(2, 6, 1), "fire")))],
      },
      effect: { duration: manual, ...change(pace(30)), ...remind("No Opportunity Attacks. Passing within 5 feet tests a creature or loose object, once per turn. Clear at this turn's end.") },
    },
    "Feral Prowl": {
      steps: {
        page: 26,
        from: [always(creatures(1), effect("always"))],
        to: [held],
      },
      effect: { duration: minutes(1), ...impose("invisible"), ...remind("In a Wild Shape form without spending a use. An attack roll, damage, a spell or turning back ends it at once.") },
    },
    "Fiery Brand": {
      steps: {
        page: 20,
        from: [held, save(creatures(1), "wis", halved(dice(3, 10), "fire"))],
        to: [save(creatures(1), "wis", halved(dice(3, 10), "fire"), effect("landed"))],
      },
      effect: { duration: minutes(1), ...repeat("wis"), ...remind("The caster has Resistance to all damage it deals.") },
    },
    "Flurry": {
      // Only a critical hit restrains, so the table adds the effect.
      steps: {
        page: 41,
        from: [
          { ...attack("ranged", damage("landed", dice(3, 6), "cold"), effect("landed")), targets: { ...creatures(3, 1), repeat: true } },
        ],
        to: [{ ...attack("ranged", damage("landed", dice(3, 6), "cold")), targets: { ...creatures(3, 1), repeat: true } }],
      },
      effect: { duration: next("source", "end"), ...impose("restrained") },
      note: "A Critical Hit also restrains: add the effect to that target.",
    },
    "Freezing Trap": {
      steps: {
        page: 37,
        from: [held, save(creatures(1), "con", effect("landed", "frozen"))],
        to: [held, on(["trigger"], save(creatures(1), "con", effect("landed", "frozen")))],
      },
      effect: { duration: minutes(1), ...remind("Goes off when a creature first comes within 5 feet, and ends the spell.") },
      variants: [
        { name: "Frozen", rules: { duration: minutes(1), ...own, ...impose("restrained"), ...remind("Ends if it takes any damage.") } },
      ],
    },
    "Frostscythe": {
      effect: { duration: minutes(1), ...change(pace(-10)) },
    },
    "Guided Prayer": {
      steps: {
        page: 49,
        from: [always(self, heal({ ...dice(8, 4), modifier: true }))],
        to: [always(self, heal({ ...dice(8, 4), modifier: true }), effect("always"))],
      },
      effect: { duration: next("source", "end"), ...remind("Spend Advantage on your next attack roll.") },
    },
    "Hand of Gul'dan": {
      effect: { duration: minutes(1), ...remind("20-foot radius. A creature is affected at most once per turn.") },
    },
    "Holy Nova": {
      // Those chosen are hurt, everybody else in the area is healed.
      steps: {
        page: 54,
        from: [save(area, "con", halved(dice(5, 6, 1), "radiant"), { on: "resisted", kind: "heal", amount: dice(3, 6, 1) })],
        to: [save(area, "con", halved(dice(5, 6, 1), "radiant")), always(area, heal(dice(3, 6, 1)))],
      },
      note: "Everybody in the area whom you didn't choose to harm is healed.",
    },
    "Infernal Strike": {
      effect: { duration: next("source", "start"), ...remind("Disadvantage on attack rolls against anybody but the caster.") },
    },
    "Innervate": {
      steps: {
        page: 26,
        from: [held],
        to: [always(creatures(1), effect("always"))],
      },
      effect: { duration: manual, ...remind("One extra level 4 slot, for any prepared spell. Clear when used or after a Long Rest. The caster regains one use of Wild Shape.") },
    },
    "Leeching Strike": {
      steps: {
        page: 15,
        from: [always(creatures(1), damage("always", dice(3, 8, 1), "necrotic")), always(self, heal(dice(3, 4)))],
        to: [always(creatures(1), damage("always", dice(3, 8, 1), "necrotic")), always(self, heal(dice(3, 4, 1)))],
      },
    },
    "Living Flame": {
      // Fire or healing, for each target. One more target at slots 3, 5, 7 and 9.
      steps: {
        page: 32,
        from: [],
        to: [attack("ranged", damage("landed", dice(2, 8), "fire")), always(creatures(1), heal(dice(2, 6)))],
      },
      note: "Fire or healing for each target. One target in all, plus one at slots 3, 5, 7 and 9.",
    },
    "Mass Polymorph": {
      steps: {
        page: 41,
        from: [save(area, "wis", effect("landed"), { on: "landed", kind: "tempHp", amount: "byHand" })],
        to: [
          save(only(area, "beast", "giant", "humanoid", "monstrosity"), "wis", effect("landed"), { on: "landed", kind: "tempHp", amount: "byHand" }),
        ],
      },
      effect: { duration: minutes(60), endsWithoutTempHp: true, ...remind("A Beast of CR 0, the same for all. Keeps HP, Hit Point Dice, creature type, alignment and personality; no speech, spells or gear.") },
      note: "Temporary HP: the Beast's Hit Points.",
    },
    "Metamorphosis": {
      effect: { duration: minutes(1) },
      variants: [
        { name: "Devourer", rules: { ...remind("On Force damage rolls, dice that show 1 or 2 count as 3.") } },
        { name: "Havoc", rules: change(extra("1d6", "fire", { with: ["meleeWeapon"] })) },
        { name: "Vengeance", rules: change(ac(2), maximum(5)) },
      ],
    },
    "Moonfire": {
      // A success halves the first damage and takes nothing else.
      steps: {
        page: 26,
        from: [
          save(creatures(1), "dex", damage("landed", dice(2, 8, 1), "radiant"), effect("landed")),
          on(["targetTurnEnd"], always(affected, damage("always", dice(1, 8, 1), "radiant"))),
        ],
        to: [
          save(creatures(1), "dex", halved(dice(2, 8, 1), "radiant"), effect("landed")),
          on(["targetTurnEnd"], always(affected, damage("always", dice(1, 8, 1), "radiant"))),
        ],
      },
      effect: { duration: next("target", "end"), ...remind("Sheds Dim Light 10 feet and gains nothing from being Invisible. Takes the later damage at the end of its turn.") },
    },
    "Prayer of Mending": {
      // The ward heals later, when its bearer is hurt.
      steps: {
        page: 54,
        from: [always(creatures(1), heal({ ...dice(1, 8), modifier: true }), effect("always"))],
        to: [always(creatures(1), effect("always")), on(["trigger"], always(affected, heal({ ...dice(1, 8), modifier: true })))],
      },
      effect: { duration: minutes(1), ...remind("The next damage heals the bearer. Then the ward jumps to an ally within 30 feet, so move this effect there. Ends when nobody is in range or after five healings, plus one per slot level above 3.") },
    },
    "Psychic Horror": {
      steps: {
        page: 55,
        from: [save(creatures(1), "wis", halved(dice(2, 10, 1), "psychic"), effect("landed"))],
        to: [save(creatures(1), "wis", halved(dice(2, 10, 1), "psychic"), effect("landed"), effect("landed", "stunned"))],
      },
      effect: { duration: minutes(1), ...impose("frightened"), ...repeat("wis"), ...remind("A success also ends Stunned.") },
      variants: [
        { name: "Stunned", rules: { duration: next("source", "end"), ...impose("stunned"), saves: [], ...remind("Clear it at once when the fear ends.") } },
      ],
    },
    "Rain of Fire": {
      effect: { duration: minutes(1), ...change(extra("1d6", "necrotic", { with: ["meleeSpell", "rangedSpell"], when: "against a creature in the rain" })), ...remind("20-foot radius. Your spell attack rolls against creatures inside have Advantage. A Magic action moves it 60 feet. A creature is tested at most once per turn, also when it moves onto them.") },
    },
    "Regrowth": {
      effect: { duration: minutes(1), ...remind("Heals at each of the caster's turn starts. Ends once the spell has restored 24 HP.") },
    },
    "Remorseless Winter": {
      // The frost clings whatever the save.
      steps: {
        page: 15,
        from: [save(area, "con", halved(dice(6, 6, 1), "cold"))],
        to: [save(area, "con", halved(dice(6, 6, 1), "cold"), effect("always"))],
      },
      effect: { duration: next("target", "end"), ...change(speedLimit(10)) },
    },
    "Roar of Ursoc": {
      effect: { duration: next("source", "start"), ...remind("In a Wild Shape form without spending a use. Whoever starts a turn within 5 feet attacks anybody but you with Disadvantage.") },
    },
    "Rune Strike": {
      // One die more against a Celestial.
      steps: {
        page: 15,
        from: [always(creatures(1), damage("always", dice(2, 8, 1), "necrotic"))],
        to: [
          always(creatures(1), damage("always", dice(2, 8, 1), "necrotic")),
          always(only(creatures(1), "celestial"), damage("always", dice(1, 8), "necrotic")),
        ],
      },
    },
    "Serpent Sting": {
      effect: { duration: minutes(1), ...impose("poisoned"), ...repeat("con"), ...remind("A failed repeat save deals the later damage.") },
    },
    "Shattering Star": {
      effect: { duration: next("source", "start"), ...change(ac(-2)) },
    },
    "Sigil of Chains": {
      steps: {
        page: 20,
        from: [held, save(area, "dex", halved(dice(5, 6), "force"), effect("landed", "restrained"))],
        to: [save(area, "dex", halved(dice(5, 6), "force"), effect("landed", "restrained"), effect("resisted", "slowed"))],
      },
      effect: { duration: next("source", "end") },
      variants: [
        { name: "Restrained", rules: { ...impose("restrained") } },
        { name: "Slowed", rules: { ...change(pace(-10)) } },
      ],
      note: "A failure also pulls up to 10 feet toward the sigil.",
    },
    "Sigil of Flame": {
      // The heat stays on the target and reaches those around it.
      steps: {
        page: 21,
        from: [
          save(creatures(1), "con", halved(dice(2, 8, 1), "fire")),
          on(["targetTurnStart"], save(area, "con", damage("landed", dice(1, 8, 1), "fire"))),
        ],
        to: [
          save(creatures(1), "con", halved(dice(2, 8, 1), "fire"), effect("always")),
          on(["targetTurnStart"], save(area, "con", damage("landed", dice(1, 8, 1), "fire"))),
        ],
      },
      effect: { duration: next("target", "end"), ...remind("At the start of its turn, it and everybody within 10 feet make the later save.", "start") },
    },
    "Soul Reap": {
      note: "Half and Three-Quarters Cover don't help. Each 6 adds another d6, up to your spellcasting modifier in all.",
    },
    "Starfall": {
      effect: { duration: next("source", "start"), ...remind("Entering the area first on a turn or ending one there deals Radiant damage equal to your Druid level, at most once per turn.") },
    },
    "Throw Glaive": {
      // After a hit it goes on to somebody new, once per slot level.
      steps: {
        page: 21,
        from: [attack("ranged", damage("landed", dice(1, 8), "slashing"), damage("landed", dice(1, 8, 1), "fire"))],
        to: [
          { ...attack("ranged", damage("landed", dice(1, 8), "slashing"), damage("landed", dice(1, 8, 1), "fire")), targets: creatures(2, 1) },
        ],
      },
      note: "Each further attack needs a hit before it and a new target within 30 feet of the last.",
    },
    "Time Dilation": {
      // The lost Hit Points have no damage type, so the table takes them off.
      steps: {
        page: 33,
        from: [held],
        to: [always(creatures(1), effect("always"))],
      },
      effect: { duration: manual, ...remind("Roll 4d8: it loses that many HP in all, 1d8 at the end of each of its turns, and then clear this.") },
      note: "The target takes 4d8 less of the damage.",
    },
    "Tranquility": {
      steps: {
        page: 27,
        from: [held, on(["bonusAction"], always(area, heal({ ...dice(2, 8), modifier: true })))],
        to: [held, on(["bonusAction"], always(area, heal({ ...dice(2, 8, 1), modifier: true })))],
      },
      effect: { duration: minutes(1), ...remind("Creatures you choose within 60 feet have Resistance to Bludgeoning, Piercing and Slashing. A Bonus Action heals every ally within 60 feet, chosen or not.") },
    },
    "Tree of Life": {
      steps: {
        page: 27,
        from: [held],
        to: [always(self, tempHp({ flat: { base: 10 } }), effect("always"))],
      },
      effect: { duration: minutes(1), ...defend({ conditionImmune: ["paralyzed", "restrained"] }, ac(2), rollBonus("dc", 1, { only: { purpose: "druid" } }), speedLimit(10)), ...remind("Large, Speed that nothing reduces and Difficult Terrain doesn't slow. A slot spell that heals adds 1d8 per creature on the turn it is cast. Druid spell attacks have Advantage.") },
    },
    "Upheaval": {
      // The ground stays difficult.
      steps: {
        page: 33,
        from: [save(area, "dex", halved(dice(1, 12, 1), "bludgeoning"), halved(dice(3, 8), "fire"))],
        to: [held, save(area, "dex", halved(dice(1, 12, 1), "bludgeoning"), halved(dice(3, 8), "fire"))],
      },
      effect: { duration: next("source", "end"), ...remind("Mark Difficult Terrain.") },
      note: "A failure also lifts the creature 10 feet, to the top of the area, and it falls.",
    },
    "Vampiric Blood": {
      effect: { duration: minutes(1), ...change(maximum(10, false)), ...remind("Whenever you regain HP, regain 1d6 more, plus 1d6 per slot level above 1.") },
    },
    "Void Eruption": {
      steps: {
        page: 55,
        from: [held, save(area, "con", halved(dice(5, 6), "necrotic"))],
        to: [
          held,
          save(area, "con", halved(dice(5, 6), "necrotic")),
          on(["bonusAction"], attack("ranged", damage("landed", { ...dice(2, 6), modifier: true }, "necrotic"))),
        ],
      },
      effect: { duration: minutes(1), ...remind("Invisible while in Dim Light or Darkness. A Bonus Action hurls a bolt within 60 feet.") },
    },
    "Wrath": {
      effect: { duration: next("source", "end"), ...change(pace(-10)) },
    },
  },
};
