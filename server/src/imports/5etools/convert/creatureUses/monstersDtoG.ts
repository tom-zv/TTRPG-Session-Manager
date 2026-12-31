import { manual, minutes } from "../../encounterEffects/spellVariants.js";
import { affected, always, apart, concentrate, dependent, ends, gain, hit, hurt, landed, later, left, onlyIf, resisted, retry, save, self, shot, sourceEnd, sourceStart, targetEnd, targetStart, those, under, until, use, type CreatureUses, halved } from "./shared.js";

export const monstersDtoG: CreatureUses = {
  "dao|xmm": {
    "action/Earthen Maul": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "trait/Elemental Restoration": use([self(always())], left(manual, "Only if it dies outside the Plane of Earth: new body there in 1d4 days with all HP. Restore the monster when it returns.")),
  },
  "darkmantle|xmm": {
    "action/Crush": use([hit(landed())], {
      Attached: left(manual, "It moves with the target at Speed 0 with no bonuses and attacks only it, with Advantage. Ends on a DC 13 Athletics action by the target or when it spends 5 feet on its turn."),
      Covered: left(manual, "For a Medium or smaller target hit with Advantage. Also suffocating. It moves with the target at Speed 0 with no bonuses and attacks only it, with Advantage. Ends on a DC 13 Athletics action by the target or when it spends 5 feet on its turn.", "blinded"),
    }),
    "action/Darkness Aura (1/Day)": concentrate(use([self(always())], left(minutes(10), "15-foot Emanation of magical Darkness that moves with the darkmantle. Darkvision and light fail inside."))),
  },
  "death cultist|xmm": {
    "action/Dread Scythe": use([hit(landed())], left(targetEnd, "Block healing.")),
    "bonus action/Spirit Wail (Recharge 5-6)": use([save("wis", landed())], left(targetEnd, undefined, "frightened")),
  },
  "death dog|xmm": {
    "action/Bite": use([hit(hurt({ dice: { base: 1, sides: 4 }, flat: { base: 2 } }, "piercing")), save("con", landed())], left(manual, "Maximum HP does not return on a Long Rest. Repeat DC 12 Constitution every 24 hours: success ends it, each further failure lowers maximum HP by 5 (1d10).", "poisoned")),
  },
  "death knight|xmm": {
    "legendary/Dread Authority": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Fell Word": use([save("con", landed("Maximum HP")), self(always("Reuse"))], {
      "Maximum HP": left(manual, "Reduce maximum HP by the Necrotic damage taken. Clear when restored."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "trait/Undead Restoration": use([self(always())], left(manual, "Destroyed before atoning: new body in 1d10 days with all HP at a place significant to it. Restore the monster when it returns.")),
  },
  "death slaad|xmm": {
    "action/Chaos Blade": use([hit(hurt({ dice: { base: 1, sides: 12 }, flat: { base: 5 } }, "slashing"), hurt({ dice: { base: 3, sides: 6 } }, "necrotic"), landed())], {
      "1 charmed": left(sourceStart, undefined, "charmed"),
      "2 frightened": left(sourceStart, undefined, "frightened"),
      "3 poisoned": left(sourceStart, undefined, "poisoned"),
      "4 incapacitated": left(sourceStart, undefined, "incapacitated"),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Small or Medium Humanoid. Only size changes. Equipment is not transformed.")),
  },
  "death tyrant|xmm": {
    "action/Eye Rays": use([
      save("wis", landed("Charmed")),
      save("con", landed("Paralyzed")),
      save("wis", landed("Frightened")),
      save("con", landed("Slow")),
      save("con", landed("Poisoned")),
      save("str", landed("Restrained")),
      save("wis", landed("Unconscious")),
      save("con", landed("First failure")),
      under("First failure", later(["trigger"], affected(ends("own"), always("Second failure")))),
    ], {
      Charmed: left(minutes(60), "End on damage.", "charmed"),
      Paralyzed: retry(left(minutes(1), undefined, "paralyzed"), "con"),
      Frightened: left(targetEnd, undefined, "frightened"),
      Slow: left(targetEnd, "Half speed. No reactions. Choose action or bonus action."),
      Poisoned: left(targetEnd, "Block healing while poisoned.", "poisoned"),
      Restrained: until(left(sourceStart, "End if caster incapacitated.", "restrained"), "sourceDead", "sourceIncapacitated"),
      Unconscious: left(minutes(1), "Damage or waking action ends sleep.", "unconscious"),
      "First failure": retry(left(manual, "If still restrained repeat at next turn end. Switch to stone on failure.", "restrained"), "con", "manual"),
      "Second failure": left(manual, "Replace restraint until petrification ends.", "petrified"),
    }, "Do not use a ray twice in one turn: roll again. Gargantuan targets succeed against the Telekinetic Ray, Constructs and Undead against the Sleep Ray. The Telekinetic Ray also moves objects."),
    "bonus action/Negative Energy Cone": use([those(always("Negative energy")), those(always("Raised zombie"))], {
      "Negative energy": left(sourceStart, "Mark every creature caught in the cone. None can regain HP until the start of the tyrant’s next turn, even after leaving it."),
      "Raised zombie": left(manual, "Track each raised corpse under tyrant control immediately after its turn until destroyed."),
    }),
  },
  "demilich|xmm": {
    "action/Howl (Recharge 5-6)": use([save("con", always())], left(sourceStart, "Applies even on success.", "frightened")),
    "legendary/Energy Drain": use([save("con", landed("Maximum HP")), self(always("Reuse"))], {
      "Maximum HP": left(manual, "Reduce maximum HP by 14 (4d6). Clear when restored."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "legendary/Grave-Dust Flight": use([save("con", landed("Dust")), self(always("Reuse"))], {
      Dust: left(sourceEnd, undefined, "blinded"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "trait/Undead Restoration": use([self(always())], left(manual, "Reforms with all HP in 1d10 days unless Wish is cast on its remains. Restore the monster when it returns.")),
  },
  "dire wolf|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "dire worg|xmm": {
    "action/Bite": use([hit(landed())], left(sourceStart, "Block healing while poisoned.", "poisoned")),
    "action/Dreadful Howl (Recharge 5-6)": use([save("wis", landed())], left(sourceStart, undefined, "frightened")),
  },
  "displacer beast|xmm": {
    "action/Rend": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "djinni|xmm": {
    "action/Create Whirlwind": concentrate(use([self(always("Whirlwind")), later(["enters"], save("str", landed("Caught")))], {
      Whirlwind: left(manual, "Track on djinni. Move up to 20 feet at its turn start. A creature saves once per turn on entry; the djinni is unaffected."),
      Caught: apart(retry(until(left(manual, "Moves with the whirlwind. 21 (6d6) Thunder at the start of each of its turns. Release when area ends or escaped.", "restrained"), "sourceConcentrationEnds"), "str")),
    })),
    "action/Storm Bolt": use([shot(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "trait/Elemental Restoration": use([self(always())], left(manual, "Only if it dies outside the Plane of Air: new body there in 1d4 days with all HP. Restore the monster when it returns.")),
  },
  "doppelganger|xmm": {
    "action/Unsettling Visage (Recharge 6)": use([save("wis", landed())], retry(left(minutes(1), undefined, "frightened"), "wis")),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium or Small Humanoid. Only size changes. Equipment is not transformed.")),
  },
  "dracolich|xmm": {
    "legendary/Sickening Ray": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Terrifying Presence": use([save("wis", landed("Fear")), self(always("Reuse"))], {
      Fear: left(targetEnd, undefined, "frightened"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "trait/Soul Gem": use([self(always())], left(manual, "With its gem on the same plane: new body in 1d20 days with all HP within 5 feet of the gem. Restore the monster when it returns.")),
  },
  "dragon turtle|xmm": {
    "action/Tail": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "dretch|xmm": {
    "action/Fetid Cloud (1/Day)": use([save("con", landed())], left(targetEnd, "Choose action or bonus action. No reactions.", "poisoned")),
  },
  "dust mephit|xmm": {
    "action/Blinding Breath (Recharge 6)": use([save("dex", landed())], left(sourceEnd, undefined, "blinded")),
  },
  "earth elemental|xmm": {
    "action/Rock Launch": use([shot(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "efreeti|xmm": {
    "trait/Elemental Restoration": use([self(always())], left(manual, "Only if it dies outside the Plane of Fire: new body there in 1d4 days with all HP. Restore the monster when it returns.")),
  },
  "elemental cataclysm|xmm": {
    "action/Cataclysmic Event (Recharge 4-6)": use([
      save("dex", always("Burning")),
      save("str", landed("Knockdown"), always("Frozen")),
      those(1, always("Storm")),
      under("Storm", later(["enters", "targetTurnStart"], save("dex"))),
      under("Storm", later(["enters"], those(always("Inside cloud")))),
      save("str", landed("Knockdown"), landed("Buried")),
    ], {
      Burning: left(manual, "Apply burning damage until extinguished."),
      Knockdown: left(manual, "Clear on standing.", "prone"),
      Frozen: left(targetEnd, "Speed 0."),
      Storm: left(minutes(1), "60-foot cloud until this ability is reused. A creature entering it first on a turn or starting there: DEX DC 23, 18 (4d8) Lightning plus 18 (4d8) Thunder, half on success."),
      "Inside cloud": left(manual, "Block verbal spells while fully inside. Remove on leaving or cloud expiry.", "blinded", "deafened"),
      Buried: left(manual, "Total Cover and suffocating. The creature or one within 5 feet can free it with a DC 18 Athletics action. Track prone separately.", "restrained"),
    }),
    "legendary/Rumbling Movement": use([save("con", landed("Knockdown")), self(always("Reuse"))], {
      Knockdown: left(manual, "Clear on standing.", "prone"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "elemental cultist|xmm": {
    "reaction/Elemental Absorption (1/Day)": use([self(gain({ flat: { base: 10 } }))]),
  },
  "elephant|xmm": {
    "action/Gore": use([hit(...onlyIf("it is Huge or smaller, after a charge of 20 feet", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "elk|xmm": {
    "action/Ram": use([hit(hurt({ dice: { base: 1, sides: 6 }, flat: { base: 3 } }, "bludgeoning"), ...onlyIf("it is Large or smaller, after a charge of 20 feet", hurt({ dice: { base: 1, sides: 6 } }, "bludgeoning"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "empyrean|xmm": {
    "action/Sacred Weapon": use([hit(hurt({ dice: { base: 6, sides: 6 }, flat: { base: 10 } }, "force"), ...onlyIf("it does not choose 21 more Force damage instead", landed()))], left(sourceStart, undefined, "stunned")),
    "legendary/Bolster": use([self(gain({ flat: { base: 10 } }), always("Reuse")), those(always("Bolster"))], {
      Bolster: left(sourceEnd, "The Empyrean and allies within 30 feet gain advantage on D20 tests."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "legendary/Shockwave of Glory": use([save("con", landed("Knockdown")), self(always("Reuse"))], {
      Knockdown: left(manual, "Clear on standing.", "prone"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "erinyes|xmm": {
    "action/Entangling Rope (Requires Magic Rope)": use([save("str", landed())], until(left(manual, "End on release, reuse or destruction of the rope (AC 20, HP 90). It turns to dust at 0 HP, after 1 hour 5 or more feet from the Erinyes, or when the Erinyes dies.", "restrained"), "sourceDead")),
  },
  "ettercap|xmm": {
    "action/Bite": use([hit(landed())], left(sourceStart, undefined, "poisoned")),
    "action/Web Strand (Recharge 5-6)": use([save("dex", landed())], left(manual, "Clear when the web is destroyed (AC 10, HP 5; vulnerable to Fire; immune to Bludgeoning, Poison and Psychic).", "restrained")),
  },
  "ettin|xmm": {
    "action/Battleaxe": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Morningstar": use([hit(landed())], left(targetEnd, "Disadvantage on next attack. Clear on use.")),
  },
  "faerie dragon adult|xmm": {
    "action/Euphoria Breath (Recharge 5-6)": use([save("wis", landed())], retry(left(minutes(1), "Uses all its movement in a random direction on each of its turns.", "incapacitated"), "wis")),
  },
  "faerie dragon youth|xmm": {
    "action/Euphoria Breath (Recharge 5-6)": use([save("wis", landed())], left(targetEnd, "Uses all its movement in a random direction on its turn.", "incapacitated")),
  },
  "fire elemental|xmm": {
    "action/Burn": use([hit(landed())], left(manual, "Apply burning damage until extinguished. Check eligible objects separately.")),
    "trait/Fire Aura": use([those(always())], left(manual, "Apply burning damage until extinguished. Check eligible objects separately.")),
  },
  "fire giant|xmm": {
    "action/Hammer Throw": use([shot(landed())], left(targetEnd, "Disadvantage on next attack. Clear on use.")),
  },
  "flameskull|xmm": {
    "trait/Undead Restoration": use([self(always())], left(minutes(60), "Regains all HP in 1 hour unless Holy Water or Dispel Evil and Good is used on its remains. Restore the monster when it returns.")),
  },
  "flesh golem|xmm": {
    "trait/Aversion to Fire": use([self(always())], left(targetEnd, "On fire damage give the monster disadvantage on attacks and checks.")),
    "trait/Berserk": use([self(always("Berserk")), later(["trigger"], self(always("Calmed")))], {
      Berserk: until(left(manual, "Attacks the nearest visible creature, or an object only if no creature is near enough to move to and attack. Ends when destroyed or no longer Bloodied."), "sourceDead"),
      Calmed: left(sourceStart, "Creator within 60 feet and audible spends an action on DC 15 Persuasion. Not berserk until its next turn starts, then roll again if Bloodied."),
    }),
  },
  "flumph|xmm": {
    "action/Stench Spray (1/Day)": use([save("dex", landed("Poisoned")), later(["enters"], those(always("Nearby")))], {
      Poisoned: left(manual, "Coated victim. Roll 1d4 hours or bathe during rest.", "poisoned"),
      Nearby: left(manual, "Only while within five feet of coated victim during stench.", "poisoned"),
    }),
    "trait/Prone Deficiency": use([self(always())], retry(left(manual, "On odd roll after falling prone, repeat Dexterity at turn end.", "incapacitated"), "dex", "continue", 10)),
  },
  "fomorian|xmm": {
    "action/Warping Hex (Recharge 4-6)": use([save("wis", landed())], left(manual, "Record one exhaustion level until recovered.")),
  },
  "frost giant|xmm": {
    "action/Great Bow": use([shot(landed())], left(targetEnd, "Reduce speed by ten feet.")),
    "bonus action/War Cry (Recharge 5-6)": use([those(1, gain({ dice: { base: 2, sides: 10 }, flat: { base: 5 } }), always())], left(sourceStart, "Grant the chosen recipient advantage on attacks.")),
  },
  "galeb duhr|xmm": {
    "action/Animate Boulders (1/Day)": use([self(always())], until(left(minutes(1), "One or two boulders use the Galeb Duhr stat block with INT and CHA 1 and no Animate Boulders. They obey and act right after it. Each ends early when it dies."), "sourceDead")),
    "action/Avalanche Slam": use([hit(hurt({ dice: { base: 2, sides: 6 }, flat: { base: 5 } }, "bludgeoning"), ...onlyIf("it is Large or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 6 } }, "bludgeoning"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "gas spore fungus|xmm": {
    "action/Tendril": use([hit(landed())], left(targetEnd, undefined, "poisoned")),
    "trait/Death Burst": use([save("con", hurt({ dice: { base: 3, sides: 6 } }, "poison"), landed())], left(manual, "Roll 1d12 hours. Unless Poisoned is removed first, the target then dies and sprouts 2d4 Tiny fungi with 1 HP each, which become Large with 13 HP after 2d6 days.", "poisoned")),
  },
  "gelatinous cube|xmm": {
    "action/Engulf": use([save("dex", halved({ dice: { base: 3, sides: 6 } }, "acid"), landed())], left(manual, "Total Cover inside the cube and moves with it. Suffocating, no Verbal spells, 10 (3d6) Acid at each cube turn start. Escape with a DC 12 Athletics action, or a creature within 5 feet pulls it out the same way and takes 10 (3d6) Acid. A creature entering the space saves with Disadvantage. Holds one Large or four Medium or smaller. A success with no free space beside the cube counts as a failure.", "restrained")),
  },
  "ghast gravecaller|xmm": {
    "action/Claw": use([hit(...onlyIf("it is not an Undead", landed()))], left(targetEnd, undefined, "paralyzed")),
    "action/Horrific Necrosis": use([shot(landed())], left(targetEnd, undefined, "frightened")),
    "trait/Stench": use([save("con", landed("Stench"), resisted("Success immunity"))], {
      Stench: left(targetStart, undefined, "poisoned"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "ghast|xmm": {
    "action/Claw": use([save("con", ...onlyIf("it is not an Undead", landed()))], left(targetEnd, undefined, "paralyzed")),
    "trait/Stench": use([save("con", landed("Stench"), resisted("Success immunity"))], {
      Stench: left(targetStart, undefined, "poisoned"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "ghost|xmm": {
    "action/Horrific Visage": use([save("wis", hurt({ dice: { base: 2, sides: 6 }, flat: { base: 3 } }, "psychic"), landed("Frightened"), resisted("Success immunity"))], {
      Frightened: left(sourceStart, undefined, "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
    "action/Possession (Recharge 6)": use([save("cha", landed("Host"), resisted("Success immunity"))], {
      Host: left(manual, "The ghost vanishes into the host and only effects that specifically target Undead reach it. It uses the host’s Speed, Strength, Dexterity and Constitution modifiers. Ends at 0 host HP or when the ghost leaves as a Bonus Action; it reappears within 5 feet and the target is immune for 24 hours.", "incapacitated"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "ghoul|xmm": {
    "action/Claw": use([save("con", ...onlyIf("it is not an Undead or an elf", landed()))], left(targetEnd, undefined, "paralyzed")),
  },
  "giant ape|xmm": {
    "action/Boulder Toss (Recharge 6)": use([save("dex", ...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "giant axe beak|xmm": {
    "action/Talons": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "giant boar|xmm": {
    "action/Gore": use([hit(hurt({ dice: { base: 2, sides: 6 }, flat: { base: 3 } }, "piercing"), ...onlyIf("it is Large or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 6 } }, "piercing"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "giant centipede|xmm": {
    "action/Bite": use([hit(landed())], left(sourceStart, undefined, "poisoned")),
  },
  "giant constrictor snake|xmm": {
    "action/Constrict": use([save("str", landed())], left(manual, "Escape DC 14. Clear on release.", "grappled")),
  },
  "giant crab|xmm": {
    "action/Claw": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 11. Clear on release.", "grappled")),
  },
  "giant crocodile|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 15. While grappled it cannot be targeted by the Tail.", "grappled", "restrained"))),
    "action/Tail": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "giant elk|xmm": {
    "action/Ram": use([hit(hurt({ dice: { base: 2, sides: 6 }, flat: { base: 4 } }, "bludgeoning"), hurt({ dice: { base: 2, sides: 4 } }, "radiant"), ...onlyIf("it is Huge or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 4 } }, "bludgeoning"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "giant frog|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 11. Clear on release.", "grappled")),
    "action/Swallow": use([those(1, ends(["grappled"]), always("Swallowed")), later(["ends"], affected(always("Knockdown")))], {
      Swallowed: left(sourceEnd, "End grapple. Total cover from outside. Block Bite while occupied. At expiry deal 5 acid and disgorge the survivor prone. On Giant Frog death remove Restrained only; Blinded stays until the victim escapes. Cancel the next-turn expiry then, since the survivor stays inside the corpse. Spend 5 feet to exit prone.", "blinded", "restrained"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
  },
  "giant goat|xmm": {
    "action/Ram": use([hit(hurt({ dice: { base: 1, sides: 6 }, flat: { base: 3 } }, "bludgeoning"), ...onlyIf("it is Large or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 4 } }, "bludgeoning"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "giant octopus|xmm": {
    "action/Tentacles": use([hit(...onlyIf("it is Medium or smaller", landed()))], dependent(left(manual, "Escape DC 13. Clear on release.", "grappled", "restrained"))),
    "reaction/Ink Cloud (1/Day)": use([self(always())], left(minutes(1), "Heavily obscured 10-foot Cube until dispersed.")),
  },
  "giant scorpion|xmm": {
    "action/Claw": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 13. Clear on release.", "grappled")),
  },
  "giant spider|xmm": {
    "action/Web (Recharge 5-6)": use([save("dex", landed())], left(manual, "Clear when the web is destroyed (AC 10, HP 5; vulnerable to Fire; immune to Poison and Psychic).", "restrained")),
  },
  "giant squid|xmm": {
    "action/Tentacle": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Escape DC 16. Clear on release.", "grappled")),
    "reaction/Ink Cloud (1/Day)": use([self(always())], left(minutes(1), "Heavily obscured 15-foot Cube until dispersed.")),
  },
  "giant toad|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 12. Clear on release.", "grappled")),
    "action/Swallow": use([those(1, ends(["grappled"]), always("Swallowed")), later(["ends"], affected(always("Knockdown")))], {
      Swallowed: left(manual, "End grapple. Total cover from outside. Deal 10 acid at the end of each toad turn. One swallowed creature at a time and no Bite while occupied. On Giant Toad death remove Restrained only; Blinded stays until the victim escapes. Spend 5 feet to exit prone.", "blinded", "restrained"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
  },
  "giant vulture|xmm": {
    "action/Gouge": use([hit(landed())], left(targetEnd, undefined, "poisoned")),
  },
  "gibbering mouther|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Blinding Spittle (Recharge 5-6)": use([save("dex", landed())], left(sourceEnd, undefined, "blinded")),
    "trait/Gibbering": use([save("wis", landed())], {
      "1–4": left(manual, "Do nothing. Clear after this turn."),
      "5–6": left(manual, "No action or bonus action. Uses all movement in a random direction. Clear after this turn."),
      "7–8": left(manual, "Melee attack against a random creature in reach; does nothing only if it cannot. Clear after this turn."),
    }),
  },
  "githyanki dracomancer|xmm": {
    "action/Draconic Strike": use([shot(landed())], left(sourceStart, undefined, "frightened")),
  },
  "githzerai psion|xmm": {
    "action/Psychic Warp": use([shot(landed())], {
      Knockdown: left(manual, "Large or smaller only. Clear on standing.", "prone"),
      Charmed: left(sourceStart, undefined, "charmed"),
    }),
  },
  "glabrezu|xmm": {
    "action/Pincer": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 15. Clear on release.", "grappled")),
  },
  "gladiator|xmm": {
    "action/Shield Bash": use([save("str", ...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "gnoll demoniac|xmm": {
    "action/Hunger of Yeenoghu (Recharge 5-6)": concentrate(use([
      self(always()),
      later(["enters", "targetTurnStart"], save("dex")),
      later(["enters", "targetTurnStart"], those(1, ...onlyIf("a creature just failed this save", gain({ flat: { base: 10 } })))),
    ], left(minutes(1), "Mark the 30-foot Cube of magical Darkness as difficult terrain. Save on turn start inside or first entry each turn. The gnoll or a creature of its choice it can see gains 10 temporary HP on each failure."))),
  },
  "gnoll fang of yeenoghu|xmm": {
    "action/Bite": use([hit(landed())], left(sourceStart, undefined, "poisoned")),
  },
  "gold dragon wyrmling|xmm": {
    "action/Weakening Breath": use([save("str", landed())], retry(left(minutes(1), "Skip creatures already affected by this breath. Disadvantage on Strength tests. Subtract 1d4 from damage."), "str")),
  },
  "gorgon|xmm": {
    "action/Gore": use([hit(...onlyIf("it is Large or smaller, after a charge of 20 feet", landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Petrifying Breath (Recharge 5-6)": use([
      save("con", landed("First failure")),
      later(["trigger"], affected(ends("own"), always("Second failure"))),
    ], {
      "First failure": retry(left(manual, "If still restrained repeat at next turn end. Switch to stone on failure.", "restrained"), "con", "manual"),
      "Second failure": left(manual, "Replace restraint until petrification ends.", "petrified"),
    }),
  },
  "goristro|xmm": {
    "action/Brutal Gore": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "graveyard revenant|xmm": {
    "action/Haunting Glare (Recharge 5-6)": use([save("wis", landed())], retry(left(minutes(1), undefined, "paralyzed"), "wis")),
    "action/Suffocate": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 15. Suffocating until release. The revenant holds up to two targets this way.", "grappled")),
    "trait/Undead Restoration": use([self(always())], left(minutes(1440), "Revives in 24 hours with all HP, animating other corpses elsewhere on the plane, unless Dispel Evil and Good is cast on its remains. Restore the monster when it returns.")),
  },
  "gray ooze|xmm": {
    "action/Pseudopod": use([hit(landed())], left(manual, "Worn nonmagical armor takes -1 AC and is destroyed at AC 10. Mending removes the penalty.")),
    "trait/Corrosive Form": use([those(1, always())], left(manual, "Nonmagical weapon takes a cumulative -1 to attack rolls and is destroyed at -5; Mending removes it. Nonmagical ammunition is destroyed after dealing damage.")),
  },
  "gray slaad|xmm": {
    "action/Chaos Claw": use([hit(hurt({ dice: { base: 1, sides: 10 }, flat: { base: 4 } }, "slashing"), hurt({ dice: { base: 2, sides: 10 } }, "necrotic"), landed())], {
      "1 charmed": left(sourceStart, undefined, "charmed"),
      "2 frightened": left(sourceStart, undefined, "frightened"),
      "3 poisoned": left(sourceStart, undefined, "poisoned"),
      "4 incapacitated": left(sourceStart, undefined, "incapacitated"),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Small or Medium Humanoid. Only size changes. Equipment is not transformed.")),
  },
  "green slaad|xmm": {
    "action/Chaos Staff": use([shot(hurt({ dice: { base: 1, sides: 8 }, flat: { base: 4 } }, "force"), landed())], {
      "1 charmed": left(sourceStart, undefined, "charmed"),
      "2 frightened": left(sourceStart, undefined, "frightened"),
      "3 poisoned": left(sourceStart, undefined, "poisoned"),
      "4 incapacitated": left(sourceStart, undefined, "incapacitated"),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Small or Medium Humanoid. Only size changes. Equipment is not transformed.")),
  },
  "grell|xmm": {
    "action/Paralyzing Tentacles": use([hit(...onlyIf("it is Medium or smaller", landed("Grapple"))), save("con", landed("Venom"))], {
      Grapple: left(manual, "Escape DC 12, two of ten tentacles.", "grappled"),
      Venom: retry(dependent(left(minutes(1), "Paralysis depends on poison.", "poisoned", "paralyzed")), "con"),
    }),
  },
  "grick ancient|xmm": {
    "action/Slam": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Tentacles": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 14. Clear on release.", "grappled")),
  },
  "grick|xmm": {
    "action/Tentacles": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 12. Clear on release.", "grappled")),
  },
  "griffon|xmm": {
    "action/Rend": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 14. Clear on release.", "grappled")),
  },
  "guardian naga|xmm": {
    "action/Poisonous Spittle": use([save("con", landed())], left(sourceStart, undefined, "blinded")),
    "trait/Celestial Restoration": use([self(always())], left(manual, "Roll 1d6 days. Returns with all HP unless Dispel Evil and Good is cast on its remains. Restore the monster when it returns.")),
  },
  "gulthias blight|xmm": {
    "action/Life-Draining Root": use([save("con", landed("Grapple"), landed("Maximum HP"))], {
      Grapple: dependent(left(manual, "Escape DC 17, one of six roots. 14 (4d6) Necrotic at the start of each of its turns; maximum HP falls by that damage and the blight regains as much.", "grappled", "restrained")),
      "Maximum HP": left(manual, "Reduce maximum HP by the Necrotic damage taken. The blight regains that many HP. Clear when restored."),
    }),
    "trait/Blight Seeds": use([self(always())], left(minutes(1440), "Each surviving seed becomes a creature under the blight’s control at expiry. Roll 1d8 for each.")),
  },
};
