import { manual, minutes } from "../../encounterEffects/spellVariants.js";
import { affected, always, apart, concentrate, dependent, ends, gain, hit, hurt, landed, later, left, onlyIf, resisted, retry, save, self, shot, sourceEnd, sourceStart, stable, targetEnd, targetStart, those, until, use, type CreatureUses } from "./shared.js";

export const monstersHtoP: CreatureUses = {
  "harpy|xmm": {
    "action/Luring Song": concentrate(use([self(always("Song")), save("wis", landed("Lured"), resisted("Success immunity"))], {
      Song: left(manual, "Track on harpy while singing. Remove linked charms at concentration loss."),
      Lured: apart(retry(until(dependent(left(manual, "Moves straight to within 5 feet, ignoring Opportunity Attacks. Repeats the save before damaging terrain and on damage from others. Ignores other harpies’ songs. Clear with song and track immunity on success.", "charmed", "incapacitated")), "sourceConcentrationEnds"), "wis")),
      "Success immunity": apart(left(minutes(1440), "Immune to this ability of this creature.")),
    })),
  },
  "haunting revenant|xmm": {
    "action/Invitation": use([save("cha", landed())], left(manual, "Track cover inside revenant. Require planar magic to exit while revenant has HP.")),
    "trait/Undead Restoration": use([self(always())], left(minutes(1440), "Revives in 24 hours with all HP in another Gargantuan object or structure on the plane, unless Dispel Evil and Good is cast on its remains. Restore the monster when it returns.")),
  },
  "hezrou|xmm": {
    "trait/Stench": use([save("con", landed())], left(targetStart, undefined, "poisoned")),
  },
  "hill giant|xmm": {
    "action/Trash Lob": use([shot(landed())], left(targetEnd, undefined, "poisoned")),
    "action/Tree Club": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "hobgoblin warlord|xmm": {
    "action/Javelin": use([shot(landed())], left(sourceStart, "Reduce speed by ten feet.")),
  },
  "homunculus|xmm": {
    "action/Bite": use([save("con", landed())], {
      Poisoned: left(sourceEnd, undefined, "poisoned"),
      "Failure by five": dependent(left(minutes(1), "Remove only unconsciousness on damage. Keep poison.", "poisoned", "unconscious")),
    }),
  },
  "horned devil|xmm": {
    "action/Hurl Flame": use([shot(...onlyIf("it is a flammable object nobody wears or carries", landed()))], left(manual, "It burns until extinguished.")),
    "action/Infernal Tail": use([save("dex", hurt({ dice: { base: 1, sides: 8 }, flat: { base: 6 } }, "necrotic"), ...onlyIf("it has no infernal wound yet", landed()))], left(minutes(1), "Lose 10 (3d6) HP at the start of each of its turns. A spell that restores HP, or a DC 17 Wisdom (Medicine) action by it or a creature within 5 feet, closes it.")),
  },
  "hydra|xmm": {
    "trait/Multiple Heads": use([self(always())], {
      "Lost heads": left(manual, "Starts with five heads. One dies each turn it takes 25+ damage; it dies with none left. At the end of its turn it grows two per head lost since its last turn and regains 20 HP, unless it took Fire damage since then."),
      Burned: left(sourceEnd, "Fire damage since its last turn: no new heads at the end of this turn."),
    }),
  },
  "ice devil|xmm": {
    "action/Ice Spear": use([shot(landed())], left(targetEnd, "Lose ten feet of speed. Move or act. No bonus action or reaction.")),
  },
  "imp|xmm": {
    "action/Shape-Shift": use([self(always())], left(manual, "Rat (Speed 20), raven (Speed 20, Fly 60) or spider (Speed 20, Climb 20). Only Speed changes. Equipment is not transformed.")),
  },
  "incubus|xmm": {
    "action/Restless Touch": use([hit(landed())], until(left(minutes(1440), "No benefit from finishing Short Rests."), "sourceDead")),
    "bonus action/Nightmare (Recharge 6)": use([save("wis", ...onlyIf("it has 20 Hit Points or fewer", landed()), ...onlyIf("it has more than 20 Hit Points", hurt({ dice: { base: 4, sides: 8 } }, "psychic")))], left(minutes(60), "Clear on damage or waking action.", "unconscious")),
    "trait/Succubus Form": use([self(always())], left(manual, "After a long rest switch to the named stat block until changing back. Keep equipment separate.")),
  },
  "intellect devourer|xmm": {
    "action/Devour Intellect": use([save("int", landed())], left(sourceEnd, undefined, "stunned")),
    "action/Steal Body": use([save("int", landed("Host")), later(["trigger"], affected(ends("own"), always("Vacated")))], {
      Host: left(manual, "Total Cover from outside the host. Uses the host’s statistics and knowledge but keeps its own Intelligence, Wisdom, Charisma, Deep Speech, telepathy and Detect Intelligence. Forced out if the host body dies or Wish restores the brain. Leaves by spending 5 feet, to the nearest space within 5 feet."),
      Vacated: left(sourceEnd, "After departure restore brain by expiry or body dies."),
    }),
  },
  "invisible stalker|xmm": {
    "action/Vortex": use([save("con", landed())], left(manual, "Escape DC 13. No Verbal spells. 7 (2d6) Thunder at the start of each stalker turn.", "grappled")),
  },
  "jackalwere|xmm": {
    "action/Sleep Gaze (Recharge 5-6)": use([save("wis", landed("Unconscious"), resisted("Success immunity"))], {
      Unconscious: left(minutes(10), "Wake on damage or waking action.", "unconscious"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }, "Constructs and Undead succeed automatically."),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium human or jackal hybrid; its true form is a Small jackal. Only size changes. Equipment is not transformed.")),
  },
  "juvenile shadow dragon|xmm": {
    "action/Shadow Breath (Recharge 5-6)": use([save("dex"), those(always())], left(manual, "On lethal hit against Humanoid track controlled Shadow after dragon until destroyed.")),
  },
  "kraken|xmm": {
    "action/Fling": use([save("dex", landed())], left(manual, "Clear on standing.", "prone")),
    "action/Swallow": use([save("dex", ...onlyIf("it is Large or smaller", ends(["grappled"], "landed"), landed("Swallowed"))), later(["ends"], affected(always("Knockdown")))], {
      Swallowed: left(manual, "End grapple. Total cover from outside. Up to four swallowed. 24 acid at each victim’s turn start. If one creature inside deals 50+ damage in one turn, at turn end the Kraken rolls CON DC 25. On failure expel all swallowed creatures prone within 10 feet. On Kraken death remove Restrained only; the rest stays until the victim escapes. Spend 15 feet to exit prone.", "restrained"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
    "action/Tentacle": use([hit(landed())], dependent(left(manual, "Escape DC 20. Clear on release.", "grappled", "restrained"))),
    "legendary/Toxic Ink": use([save("con", landed("Ink")), self(always("Reuse"))], {
      Ink: left(sourceEnd, undefined, "blinded", "poisoned"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "kuo-toa monitor|xmm": {
    "action/Bone Whip": use([hit(landed())], left(sourceStart, "Block opportunity attacks.")),
  },
  "kuo-toa whip|xmm": {
    "action/Pincer Staff": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 12. The kuo-toa cannot make Pincer Staff attacks until the grapple ends.", "grappled")),
  },
  "kuo-toa|xmm": {
    "action/Sticky Net (1/Day)": use([save("dex", landed())], left(manual, "The target or a creature within 5 feet destroys the net with a DC 10 Strength (Athletics) action. Attacks destroy it too (AC 10, HP 5; immune to Bludgeoning, Poison and Psychic). Clear then.", "restrained")),
    "reaction/Sticky Shield": use([save("str", landed("Weapon stuck"), ...onlyIf("it does not let go of the weapon", landed("Holding on")))], {
      "Weapon stuck": left(manual, "The weapon can't be used while stuck. Its wielder, even after letting go, can free it with a DC 11 Strength (Athletics) action."),
      "Holding on": until(left(manual, "Escape DC 11 or free weapon with DC 11 Athletics action.", "grappled")),
    }),
  },
  "lacedon ghoul|xmm": {
    "action/Claw": use([save("con", ...onlyIf("it is not an Undead or an elf", landed()))], left(targetEnd, undefined, "paralyzed")),
    "action/Icy Bite": use([hit(landed())], left(sourceStart, "Reduce speed by five feet.")),
  },
  "lamia|xmm": {
    "action/Corrupting Touch": use([save("wis", landed())], left(minutes(60), "Remove both with curse.", "charmed", "poisoned")),
  },
  "lemure|xmm": {
    "trait/Hellish Restoration": use([self(always())], left(manual, "Only if it dies in the Nine Hells: revives with all HP in 1d10 days unless its killer was under Bless or its remains get Holy Water. Restore the monster when it returns.")),
  },
  "lich|xmm": {
    "action/Paralyzing Touch": use([hit(landed())], left(sourceStart, undefined, "paralyzed")),
    "legendary/Disrupt Life": use([save("con"), self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "trait/Spirit Jar": use([self(always())], left(manual, "With a spirit jar: reforms in 1d10 days with all HP in a free space in its lair. Restore the monster when it returns.")),
  },
  "lion|xmm": {
    "action/Roar": use([save("wis", landed())], left(sourceStart, undefined, "frightened")),
  },
  "lizardfolk geomancer|xmm": {
    "action/Hail of Stone (Recharge 5-6)": use([save("con", landed())], left(manual, "Clear on standing.", "prone")),
  },
  "lizardfolk sovereign|xmm": {
    "action/Bite": use([hit(), self(...onlyIf("it bit a creature that is no Construct or Undead", gain("byHand")))], undefined, "The temporary HP equal the damage dealt."),
    "action/Earthen Maul": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "magmin|xmm": {
    "action/Touch": use([hit(landed())], left(manual, "Apply burning damage until extinguished. Check eligible objects separately.")),
    "bonus action/Ignited Illumination": use([self(always())], left(manual, "Bright Light 10 feet and Dim Light 10 more until extinguished.")),
  },
  "mammoth|xmm": {
    "action/Gore": use([hit(...onlyIf("it is Huge or smaller, after a charge of 20 feet", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "manes vaporspawn|xmm": {
    "trait/Sickening Vapors": use([save("con", landed("Vapors"), resisted("Success immunity"))], {
      Vapors: left(targetEnd, undefined, "incapacitated"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "marid|xmm": {
    "action/Water Jet": use([save("dex", ...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "trait/Elemental Restoration": use([self(always())], left(manual, "Only if it dies outside the Plane of Water: new body there in 1d4 days with all HP. Restore the monster when it returns.")),
  },
  "marilith|xmm": {
    "action/Constrict": use([save("str", landed())], dependent(left(manual, "Escape DC 14. Clear on release.", "grappled", "restrained"))),
  },
  "mastiff|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "medusa|xmm": {
    "bonus action/Petrifying Gaze (Recharge 5-6)": use([
      save("con", landed("First failure")),
      later(["trigger"], affected(ends("own"), always("Second failure"))),
    ], {
      "First failure": retry(left(manual, "Include reflected gaze when applicable. Repeat if still restrained. Switch to stone on failure.", "restrained"), "con", "manual"),
      "Second failure": left(manual, "Replace restraint until petrification is removed.", "petrified"),
    }),
  },
  "merfolk skirmisher|xmm": {
    "action/Ocean Spear": use([shot(landed())], left(targetEnd, "Reduce speed by ten feet.")),
  },
  "merfolk wavebender|xmm": {
    "action/Aquatic Burst": use([shot(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "merrow|xmm": {
    "action/Bite": use([hit(landed())], left(sourceEnd, undefined, "poisoned")),
  },
  "mezzoloth|xmm": {
    "action/Claws": use([hit(...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 14. Clear on release.", "grappled", "restrained"))),
  },
  "mimic|xmm": {
    "action/Pseudopod": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 13. Clear on release. Disadvantage on escape.", "grappled")),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "A Medium or Small object. Statistics do not change. Equipment is not transformed.")),
    "trait/Adhesive (Object Form Only)": use([those(1, always())], left(manual, "Escape DC 13 with disadvantage. Clear on release.", "grappled")),
  },
  "mind flayer arcanist|xmm": {
    "action/Mind Burst (Recharge 5-6)": use([save("int", landed())], left(sourceEnd, undefined, "stunned")),
  },
  "mind flayer|xmm": {
    "action/Mind Blast (Recharge 5-6)": use([save("int", landed())], left(sourceEnd, undefined, "stunned")),
    "action/Tentacles": use([hit(...onlyIf("it is Medium or smaller", landed()))], dependent(left(manual, "Escape DC 14. Clear on release.", "grappled", "stunned"))),
  },
  "minotaur of baphomet|xmm": {
    "action/Gore (Recharge 5-6)": use([hit(hurt({ dice: { base: 4, sides: 6 }, flat: { base: 4 } }, "piercing"), ...onlyIf("it is Large or smaller, after a charge of 10 feet", hurt({ dice: { base: 3, sides: 6 } }, "piercing"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "minotaur skeleton|xmm": {
    "action/Gore": use([hit(hurt({ dice: { base: 2, sides: 6 }, flat: { base: 4 } }, "piercing"), ...onlyIf("it is Large or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 8 } }, "piercing"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "modron pentadrone|xmm": {
    "action/Paralysis Gas (Recharge 5-6)": use([save("con", landed())], retry(left(minutes(1), undefined, "paralyzed"), "con")),
  },
  "mud mephit|xmm": {
    "action/Mud Breath (Recharge 6)": use([save("dex", landed())], left(sourceEnd, undefined, "restrained")),
    "trait/Death Burst": use([save("dex", landed())], left(targetEnd, undefined, "restrained")),
  },
  "mummy lord|xmm": {
    "action/Dreadful Glare": use([save("wis", landed())], left(sourceEnd, undefined, "paralyzed")),
    "action/Rotting Fist": use([hit(hurt({ dice: { base: 2, sides: 10 }, flat: { base: 4 } }, "bludgeoning"), hurt({ dice: { base: 3, sides: 6 } }, "necrotic"), landed())], left(manual, "No HP regain and no benefit from a Long Rest. Maximum HP falls 10 (3d6) every 24 hours. Dies and turns to dust if this attack reduces it to 0 HP.")),
    "legendary/Glare": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "reaction/Whirlwind of Sand": use([those(always())], left(sourceEnd, undefined, "blinded")),
    "trait/Undead Restoration": use([self(always())], left(minutes(1440), "If its heart is intact (AC 17, HP 10, only Fire harms it): new body in 24 hours with all HP in its lair. Restore the monster when it returns.")),
  },
  "mummy|xmm": {
    "action/Dreadful Glare": use([save("wis", landed("Frightened"), resisted("Success immunity"))], {
      Frightened: left(sourceEnd, undefined, "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
    "action/Rotting Fist": use([hit(hurt({ dice: { base: 1, sides: 10 }, flat: { base: 3 } }, "bludgeoning"), hurt({ dice: { base: 3, sides: 6 } }, "necrotic"), landed())], left(manual, "No HP regain, and a Long Rest does not restore maximum HP. Maximum HP falls 10 (3d6) every 24 hours. Dies and turns to dust if this attack reduces it to 0 HP.")),
  },
  "myconid adult|xmm": {
    "action/Pacifying Spores (1/Day)": use([save("con", landed())], retry(left(minutes(1), undefined, "stunned"), "con")),
    "action/Rapport Spores": use([those(always())], left(minutes(60), "Creatures with INT 2 or higher, not Constructs, Elementals or Undead, gain 30-foot telepathy.")),
    "trait/Sun Sickness": use([self(always())], left(minutes(60), "Disadvantage on D20 Tests in sunlight. Dies after more than 1 hour in it.")),
  },
  "myconid sovereign|xmm": {
    "action/Animating Spores (3/Day)": use([those(1, always("Incubation")), later(["ends"], affected(always("Servant")))], {
      Incubation: left(minutes(1440), "Medium or Small corpse, not a Construct or Undead. It rises as a Spore Servant at expiry and cannot be animated this way again."),
      Servant: left(manual, "Roll 1d4 + 1 weeks after rising. End on destruction. The corpse cannot be animated this way again."),
    }),
    "action/Pacifying Spores": use([save("con", landed())], retry(left(minutes(1), undefined, "stunned"), "con")),
    "action/Rapport Spores": use([those(always())], left(minutes(60), "Creatures with INT 2 or higher, not Constructs, Elementals or Undead, gain 30-foot telepathy.")),
    "trait/Sun Sickness": use([self(always())], left(minutes(60), "Disadvantage on D20 Tests in sunlight. Dies after more than 1 hour in it.")),
  },
  "myconid sprout|xmm": {
    "action/Rapport Spores": use([those(always())], left(minutes(60), "Creatures with INT 2 or higher, not Constructs, Elementals or Undead, gain 30-foot telepathy.")),
    "trait/Sun Sickness": use([self(always())], left(minutes(60), "Disadvantage on D20 Tests in sunlight. Dies after more than 1 hour in it.")),
  },
  "nalfeshnee|xmm": {
    "bonus action/Horror Nimbus (Recharge 5-6)": use([save("wis", hurt({ dice: { base: 8, sides: 6 } }, "psychic"), landed("Horror"), resisted("Success immunity"))], {
      Horror: left(minutes(1), "End on damage or if source out of sight at turn end.", "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "night hag|xmm": {
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Small or Medium Humanoid. Only size changes. Equipment is not transformed.")),
  },
  "nightmare|xmm": {
    "action/Ethereal Stride": use([those(always())], left(manual, "Track rider and other travelers on the Ethereal Plane until return.")),
    "trait/Confer Fire Resistance": use([those(1, always())], left(manual, "Grant fire resistance until dismount.")),
  },
  "noble prodigy|xmm": {
    "action/Beguiling Strike": use([shot(landed())], left(sourceStart, undefined, "charmed")),
  },
  "nycaloth|xmm": {
    "bonus action/Shadowy Teleport": use([self(always())], left(minutes(1), "End after dealing damage.", "invisible")),
  },
  "octopus|xmm": {
    "reaction/Ink Cloud (1/Day)": use([self(always())], left(minutes(1), "Heavily obscured 5-foot Cube until dispersed.")),
  },
  "oni|xmm": {
    "action/Nightmare Ray": use([shot(landed())], left(sourceStart, undefined, "frightened")),
    "action/Shape-Shift": use([self(always())], left(manual, "Small or Medium Humanoid, or Large Giant. Only size changes. Equipment is not transformed.")),
  },
  "otyugh|xmm": {
    "action/Bite": use([hit(hurt({ dice: { base: 2, sides: 8 }, flat: { base: 3 } }, "piercing"), landed())], left(manual, "Poisoned on the hit with no save. CON DC 15 after each Long Rest: a success ends it, each failure lowers maximum HP by 5 (1d10) until Poisoned ends.", "poisoned")),
    "action/Tentacle": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 13. Clear on release.", "grappled")),
    "action/Tentacle Slam": use([save("con", landed())], left(sourceStart, undefined, "stunned")),
  },
  "performer legend|xmm": {
    "action/Majestic Song": use([save("wis", landed())], {
      Charmed: left(sourceEnd, undefined, "charmed"),
      Frightened: left(sourceEnd, undefined, "frightened"),
    }),
    "reaction/Warding Charm": use([save("wis", landed())], left(sourceEnd, undefined, "charmed")),
  },
  "performer maestro|xmm": {
    "action/Beguiling Song": use([save("wis", landed())], left(sourceEnd, undefined, "charmed")),
  },
  "phase spider|xmm": {
    "action/Bite": use([hit(...onlyIf("the damage leaves it at 0 Hit Points", stable, landed()))], dependent(left(minutes(60), "Remove paralysis with poison.", "poisoned", "paralyzed"))),
    "bonus action/Ethereal Jaunt": use([self(always())], left(manual, "Mark plane until return.")),
  },
  "pirate admiral|xmm": {
    "action/Scimitar": use([hit(landed())], {
      Charmed: left(sourceStart, undefined, "charmed"),
      Poisoned: left(sourceStart, undefined, "poisoned"),
    }),
    "bonus action/Rally (1/Day)": use([those(3, always())], left(sourceStart, "Up to three other creatures it sees within 30 feet have Advantage on attack rolls and saving throws.")),
    "reaction/Defensive Stance": use([self(always())], left(sourceStart, "Add four AC against melee attacks.")),
  },
  "pirate captain|xmm": {
    "action/Rapier": use([hit(), self(...onlyIf("the attack hit", always()))], left(manual, "Advantage on next attack this turn. Clear on attack or turn end.")),
    "bonus action/Captain's Charm": use([save("wis", landed())], left(sourceStart, undefined, "charmed")),
  },
  "pirate|xmm": {
    "action/Enthralling Panache": use([save("wis", landed())], left(sourceStart, undefined, "charmed")),
  },
  "pit fiend|xmm": {
    "action/Bite": use([save("con", landed())], retry(left(minutes(1), "No HP regain. 21 (6d6) Poison at the start of each of its turns.", "poisoned"), "con")),
    "trait/Fear Aura": use([save("wis", landed("Fear"), resisted("Success immunity"))], {
      Fear: left(targetStart, undefined, "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "pixie wonderbringer|xmm": {
    "action/Faerie Dust": use([shot(landed())], {
      Charmed: left(sourceStart, undefined, "charmed"),
      Poisoned: left(sourceStart, undefined, "poisoned"),
    }),
  },
  "pixie|xmm": {
    "action/Faerie Dust": use([shot(landed())], {
      Charmed: left(sourceStart, undefined, "charmed"),
      Poisoned: left(sourceStart, undefined, "poisoned"),
    }),
  },
  "poltergeist|xmm": {
    "bonus action/Vanish": use([self(always())], left(manual, "Clear when toggled off.", "invisible")),
  },
  "primeval owlbear|xmm": {
    "action/Ravage": use([hit(hurt({ dice: { base: 2, sides: 8 }, flat: { base: 6 } }, "slashing"), ...onlyIf("it is Huge or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 8 } }, "slashing"), landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Screech (Recharge 5-6)": use([save("con", landed())], left(targetEnd, undefined, "incapacitated")),
  },
  "pseudodragon|xmm": {
    "action/Sting": use([save("con", landed())], dependent(left(minutes(60), "Wake on damage or waking action. Keep poison for remaining duration.", "poisoned", "unconscious"))),
  },
  "psychic gray ooze|xmm": {
    "action/Pseudopod": use([hit(landed())], left(sourceEnd, "Disadvantage on Intelligence saves.")),
  },
  "purple worm|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 19. Clear on release.", "grappled", "restrained"))),
    "bonus action/Swallow": use([save("str", ends(["grappled"], "landed"), landed("Swallowed")), later(["ends"], affected(always("Knockdown")))], {
      Swallowed: left(manual, "End grapple. Total cover from outside. Up to three swallowed. 17 acid at each worm turn start. If one creature inside deals 30+ damage in one turn, at turn end the Purple Worm rolls CON DC 21. On failure expel all swallowed creatures prone within 5 feet. On Purple Worm death remove Restrained only; Blinded stays until the victim escapes. Spend 20 feet to exit prone.", "blinded", "restrained"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
  },
};
