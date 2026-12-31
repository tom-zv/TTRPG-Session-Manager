import { manual, minutes } from "../../encounterEffects/spellVariants.js";
import { affected, always, dependent, ends, gain, hit, hurt, landed, later, left, onlyIf, resisted, retried, retry, save, self, shot, sourceEnd, sourceStart, targetEnd, those, under, until, use, type CreatureUses } from "./shared.js";

export const monstersAtoC: CreatureUses = {
  "aberrant cultist|xmm": {
    "action/Mind Rot": use([save("wis", landed())], left(sourceStart, undefined, "poisoned")),
    "action/Tentacle Lash": use([hit(...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 14. Clear on release.", "grappled", "restrained"))),
  },
  "aboleth|xmm": {
    "action/Dominate Mind (2/Day)": use([save("wis", landed())], until(left(manual, "Ally that obeys within 60 feet, telepathy at any distance. Ends on planar separation. Repeat Wisdom DC 16 on damage or after each 24 hours at least a mile away.", "charmed"), "sourceDead")),
    "action/Tentacle": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 14. Clear on release.", "grappled")),
    "trait/Eldritch Restoration": use([self(always())], left(manual, "New body in 5d10 days with all HP, in the Far Realm or a place the DM chooses. Restore the monster when it returns.")),
    "trait/Mucus Cloud": use([save("con", landed())], left(manual, "Breathes air and water; regains HP only underwater. Out of water take 6 (1d12) Acid every 10 minutes unless moisture is applied first. Ends only with the curse.")),
  },
  "abominable yeti|xmm": {
    "action/Chilling Gaze": use([save("con", hurt({ dice: { base: 6, sides: 6 } }, "cold"), ...onlyIf("it is not immune to Cold", landed("Paralyzed")), resisted("Success immunity"))], {
      Paralyzed: left(sourceStart, undefined, "paralyzed"),
      "Success immunity": left(minutes(60), "Immune to this ability of this creature."),
    }),
    "trait/Fear of Fire": use([self(always())], left(targetEnd, "On fire damage give the monster disadvantage on attacks and checks.")),
  },
  "adult black dragon|xmm": {
    "legendary/Cloud of Insects": use([save("dex", landed("Insects")), self(always("Reuse"))], {
      Insects: left(targetEnd, "Disadvantage on concentration saves."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "legendary/Frightful Presence": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "adult blue dragon|xmm": {
    "legendary/Cloaked Flight": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Sonic Boom": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "adult brass dragon|xmm": {
    "action/Sleep Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": left(minutes(10), "Wake on damage or waking action.", "unconscious"),
    }),
    "legendary/Scorching Sands": use([save("dex", landed("Sands")), self(always("Reuse"))], {
      Sands: left(targetEnd, "Halve speed."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "adult bronze dragon|xmm": {
    "action/Repulsion Breath": use([save("str", landed())], left(manual, "Clear on standing.", "prone")),
    "legendary/Thunderclap": use([save("con", landed())], left(targetEnd, undefined, "deafened")),
  },
  "adult copper dragon|xmm": {
    "action/Slowing Breath": use([save("con", landed())], left(targetEnd, "Half speed. No reactions. Choose action or bonus action.")),
    "legendary/Giggling Magic": use([save("cha", hurt({ dice: { base: 7, sides: 6 } }, "psychic"), landed("Giggles")), self(always("Reuse"))], {
      Giggles: left(targetEnd, "Subtract 1d6 from attacks and checks."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "legendary/Mind Jolt": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "adult gold dragon|xmm": {
    "action/Weakening Breath": use([save("str", landed())], retry(left(minutes(1), "Skip creatures already affected by this breath. Disadvantage on Strength tests. Subtract 1d6 from damage."), "str")),
    "legendary/Banish": use([save("cha", landed("Exile")), self(always("Reuse"))], {
      Exile: left(sourceStart, "Remove from play. Return to an unoccupied space of the dragon’s choice within 120 feet of the dragon.", "incapacitated"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "adult green dragon|xmm": {
    "legendary/Noxious Miasma": use([save("con", landed("Miasma")), self(always("Reuse"))], {
      Miasma: left(targetEnd, "Reduce AC by two."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "adult red dragon|xmm": {
    "legendary/Commanding Presence": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Fiery Rays": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "adult silver dragon|xmm": {
    "action/Paralyzing Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": retry(left(minutes(1), "Repeat Constitution each turn end.", "paralyzed"), "con"),
    }),
    "legendary/Chill": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Cold Gale": use([save("dex"), self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "adult white dragon|xmm": {
    "legendary/Freezing Burst": use([save("con", landed("Frozen")), self(always("Reuse"))], {
      Frozen: left(targetEnd, "Set speed to zero."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "air elemental|xmm": {
    "action/Whirlwind (Recharge 4-6)": use([save("str", landed())], left(manual, "Clear on standing.", "prone")),
  },
  "allosaurus|xmm": {
    "action/Claws": use([hit(...onlyIf("it is Large or smaller, after a charge of 30 feet", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "ancient black dragon|xmm": {
    "legendary/Cloud of Insects": use([save("dex", landed("Insects")), self(always("Reuse"))], {
      Insects: left(targetEnd, "Disadvantage on concentration saves."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "legendary/Frightful Presence": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "ancient blue dragon|xmm": {
    "legendary/Cloaked Flight": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Sonic Boom": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "ancient brass dragon|xmm": {
    "action/Sleep Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": left(minutes(10), "Wake on damage or waking action.", "unconscious"),
    }),
    "legendary/Scorching Sands": use([save("dex", landed("Sands")), self(always("Reuse"))], {
      Sands: left(targetEnd, "Halve speed."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "ancient bronze dragon|xmm": {
    "action/Repulsion Breath": use([save("str", landed())], left(manual, "Clear on standing.", "prone")),
    "legendary/Thunderclap": use([save("con", landed())], left(targetEnd, undefined, "deafened")),
  },
  "ancient copper dragon|xmm": {
    "action/Slowing Breath": use([save("con", landed())], left(targetEnd, "Half speed. No reactions. Choose action or bonus action.")),
    "legendary/Giggling Magic": use([save("cha", hurt({ dice: { base: 9, sides: 6 } }, "psychic"), landed("Giggles")), self(always("Reuse"))], {
      Giggles: left(targetEnd, "Subtract 1d8 from attacks and checks."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
    "legendary/Mind Jolt": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "ancient gold dragon|xmm": {
    "action/Weakening Breath": use([save("str", landed())], retry(left(minutes(1), "Skip creatures already affected by this breath. Disadvantage on Strength tests. Subtract 1d10 from damage."), "str")),
    "legendary/Banish": use([save("cha", landed("Exile")), self(always("Reuse"))], {
      Exile: left(sourceStart, "Remove from play. Return to an unoccupied space of the dragon’s choice within 120 feet of the dragon.", "incapacitated"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "ancient green dragon|xmm": {
    "legendary/Noxious Miasma": use([save("con", landed("Miasma")), self(always("Reuse"))], {
      Miasma: left(targetEnd, "Reduce AC by two."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "ancient red dragon|xmm": {
    "legendary/Commanding Presence": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Fiery Rays": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "ancient silver dragon|xmm": {
    "action/Paralyzing Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": retry(left(minutes(1), "Repeat Constitution each turn end.", "paralyzed"), "con"),
    }),
    "legendary/Chill": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Cold Gale": use([save("dex"), self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "ancient white dragon|xmm": {
    "legendary/Freezing Burst": use([save("con", landed("Frozen")), self(always("Reuse"))], {
      Frozen: left(targetEnd, "Set speed to zero."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "animal lord|xmm": {
    "action/Animal Spirit": use([save("dex", ...onlyIf("the lord is a Hunter", always("Prey")), ...onlyIf("the lord is a Sage", always("Swarm"))), self(...onlyIf("the lord is a Forager", gain({ flat: { base: 20 } })))], {
      Prey: left(sourceStart, "Source attacks this victim with advantage."),
      Swarm: left(targetEnd, "Disadvantage on attacks and ability checks."),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "A Huge or smaller form of its animal, or a Medium or Small Humanoid. Only size changes. Equipment is not transformed.")),
    "trait/Lordly Presence": use([save("wis", landed(), ...onlyIf("the lord is a Sage", hurt({ dice: { base: 3, sides: 6 } }, "psychic")))], {
      Captivated: dependent(left(targetEnd, "While charmed, incapacitate.", "charmed", "incapacitated")),
      Fear: left(targetEnd, undefined, "frightened"),
      Mired: left(targetEnd, "Subtract 1d4 from saves."),
    }),
  },
  "animated rug of smothering|xmm": {
    "action/Smother": use([hit(...onlyIf("it is not Grappled instead", hurt({ dice: { base: 2, sides: 6 }, flat: { base: 3 } }, "bludgeoning")), ...onlyIf("it is Medium or smaller and takes no damage", landed()))], dependent(left(manual, "Escape DC 13. Suffocating, 10 (2d6 + 3) Bludgeoning at the start of each of its turns. The rug and it each take half the rug’s damage. No Smother until release.", "grappled", "blinded", "restrained"))),
  },
  "ankheg|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 13. The ankheg has Advantage on Bite against this target.", "grappled")),
  },
  "ankylosaurus|xmm": {
    "action/Tail": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "arcanaloth|xmm": {
    "action/Banishing Claw (Requires Soul Tome)": use([save("cha", landed("Trapped")), later(["trigger"], affected(ends("own"), always("Bound")))], {
      Trapped: retry(left(manual, "Record the space it left; on escape it returns there or to the nearest free space. After three further failed saves switch to Bound.", "incapacitated"), "cha", "manual"),
      Bound: left(manual, "No more saves. Release only when the tome drops to 0 HP.", "incapacitated"),
    }),
  },
  "arch-hag|xmm": {
    "action/Crackling Wave": use([save("dex", always())], left(sourceEnd, "Even on success, prevent reactions.")),
    "action/Spectral Claw": use([shot(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "legendary/Malicious Magic": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "trait/Spiteful Escape": use([self(always("Exile")), those(always("Curse"))], {
      Exile: left(manual, "After escape roll 2d6 days before hag can return."),
      Curse: left(manual, "Mark nearby victims until cured. Hag tracks them and they have disadvantage on checks and saves."),
    }),
  },
  "archpriest|xmm": {
    "action/Holy Word (Recharge 4-6)": use([save("wis", landed())], left(sourceEnd, undefined, "stunned")),
  },
  "assassin|xmm": {
    "action/Shortsword": use([hit(landed())], left(sourceStart, undefined, "poisoned")),
  },
  "balor|xmm": {
    "action/Flame Whip": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Lightning Blade": use([hit(landed())], left(sourceStart, "Block reactions.")),
  },
  "bandit crime lord|xmm": {
    "bonus action/Deadly Aim": use([self(always())], left(manual, "Advantage on next attack this turn; if it hits add 28 (8d6) Poison. Clear on attack or turn end.")),
  },
  "bandit deceiver|xmm": {
    "action/Blinding Flash (Recharge 4-6)": use([save("con", landed())], left(sourceStart, undefined, "blinded")),
  },
  "banshee|xmm": {
    "action/Horrify": use([save("wis", landed("Frightened"), resisted("Success immunity"))], {
      Frightened: left(sourceStart, undefined, "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "barbed devil|xmm": {
    "action/Claws": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 13. Clear on release.", "grappled")),
    "action/Hurl Flame": use([shot(...onlyIf("it is a flammable object nobody wears or carries", landed()))], left(manual, "It burns until extinguished.")),
  },
  "barlgura|xmm": {
    "action/Thrash": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "basilisk|xmm": {
    "bonus action/Petrifying Gaze (Recharge 4-6)": use([
      save("con", landed("First failure")),
      later(["trigger"], affected(ends("own"), always("Second failure"))),
    ], {
      "First failure": retry(left(manual, "Include reflected gaze when applicable. Repeat if still restrained. Switch to stone on failure.", "restrained"), "con", "manual"),
      "Second failure": left(manual, "Replace restraint until petrification is removed.", "petrified"),
    }),
  },
  "bearded devil|xmm": {
    "action/Beard": use([hit(landed())], left(sourceStart, "Block healing while poisoned.", "poisoned")),
    "action/Infernal Glaive": use([hit(hurt({ dice: { base: 1, sides: 10 }, flat: { base: 3 } }, "slashing")), save("con", ...onlyIf("it has no infernal wound yet", landed()))], left(minutes(1), "Lose 5 (1d10) HP at the start of each of its turns. A spell that restores HP, or a DC 12 Wisdom (Medicine) action by it or a creature within 5 feet, closes it.")),
  },
  "behir|xmm": {
    "action/Constrict": use([save("str", landed())], dependent(left(manual, "Escape DC 16. Clear on release.", "grappled", "restrained"))),
    "bonus action/Swallow": use([save("dex", ends(["grappled"], "landed"), landed("Swallowed")), later(["ends"], affected(always("Knockdown")))], {
      Swallowed: left(manual, "End grapple. Total cover from outside. One swallowed at a time. 21 acid at each Behir turn start. If one creature inside deals 30+ damage in one turn, at turn end the Behir rolls CON DC 14. On failure expel the one victim prone within 10 feet. On Behir death remove Restrained only; Blinded stays until the victim escapes. Spend 15 feet to exit prone.", "blinded", "restrained"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
  },
  "beholder zombie|xmm": {
    "action/Eye Rays": use([save("con", landed("Paralyzed")), save("wis", landed("Frightened")), save("con", landed("Poisoned"))], {
      Paralyzed: retry(left(minutes(1), undefined, "paralyzed"), "con"),
      Frightened: left(targetEnd, undefined, "frightened"),
      Poisoned: left(targetEnd, "Block healing while poisoned.", "poisoned"),
    }, "Do not use a ray twice in one turn: roll again."),
  },
  "beholder|xmm": {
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
    "bonus action/Antimagic Cone": use([self(always())], left(sourceStart, "Mark cone and suppress magic inside, including eye rays.")),
  },
  "berserker commander|xmm": {
    "action/Javelin": use([shot(landed())], left(sourceStart, "Reduce speed by five feet.")),
  },
  "black pudding|xmm": {
    "action/Dissolving Pseudopod": use([hit(landed())], left(manual, "Worn nonmagical armor takes -1 AC and is destroyed at AC 10. Mending removes the penalty.")),
    "trait/Corrosive Form": use([those(1, always())], left(manual, "Nonmagical weapon takes a cumulative -1 to attack rolls and is destroyed at -5; Mending removes it. Nonmagical ammunition is destroyed after dealing damage.")),
  },
  "blob of annihilation|xmm": {
    "action/Engulf": use([save("str", landed("Engulfed")), those(always("Object")), those(always("Magical object"))], {
      Engulfed: retry(left(manual, "Total Cover from outside, moves with the blob and suffocates. 21 (6d6) Force at the start of each of its turns. At 0 HP it dissolves into ash, ejected into the Astral Sea.", "restrained"), "str"),
      Object: left(minutes(1), "Total Cover and moves with the blob. Destroy the engulfed nonmagical object at expiry."),
      "Magical object": left(manual, "Total Cover and moves with the blob. A magical object is not destroyed. Clear when ejected."),
    }),
    "action/Restraining Glob": use([save("dex", landed())], left(targetEnd, undefined, "restrained")),
    "legendary/Decay": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "legendary/Grasping Glob": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
    "trait/Astral Implosion": use([self(always())], left(manual, "Reconstitutes in 1d20 years on a random Material Plane world. Restore the monster when it returns.")),
  },
  "blue slaad|xmm": {
    "action/Mutating Claw": use([hit(hurt({ dice: { base: 2, sides: 6 }, flat: { base: 5 } }, "slashing"), hurt({ dice: { base: 1, sides: 6 } }, "poison")), save("con", ...onlyIf("it is a Humanoid no slaad has cursed yet", landed("Mutation"))), later(["trigger"], affected(ends("own"), always("Transformed")))], {
      Mutation: left(manual, "No HP regain. Maximum HP falls 10 (3d6) every 24 hours and a Long Rest does not restore it. At 0 maximum the curse ends and the target transforms instead of dying."),
      Transformed: left(manual, "Became a Red Slaad, or a Green Slaad if it can cast level 3 or higher spells. Only Wish reverses it."),
    }),
  },
  "boar|xmm": {
    "action/Gore": use([hit(hurt({ dice: { base: 1, sides: 6 }, flat: { base: 1 } }, "piercing"), ...onlyIf("it is Medium or smaller, after a charge of 20 feet", hurt({ dice: { base: 1, sides: 6 } }, "piercing"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "bone devil|xmm": {
    "action/Infernal Sting": use([hit(landed())], left(sourceStart, "Block healing while poisoned.", "poisoned")),
  },
  "bone naga|xmm": {
    "action/Serpentine Gaze": use([save("wis", landed())], left(sourceStart, undefined, "charmed")),
  },
  "brass dragon wyrmling|xmm": {
    "action/Sleep Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": left(minutes(1), "Wake on damage or waking action.", "unconscious"),
    }),
  },
  "brazen gorgon|xmm": {
    "action/Smelting Charge (Recharge 5-6)": use([save("dex", hurt({ dice: { base: 2, sides: 8 }, flat: { base: 4 } }, "piercing"), hurt({ dice: { base: 3, sides: 8 } }, "fire"), ...onlyIf("the gorgon has nobody Grappled yet", landed("Grapple")), ...onlyIf("the gorgon already has a creature Grappled", landed("Knockdown")))], {
      Grapple: dependent(left(manual, "Pulled into the gorgon’s space; escape DC 14. Moves with the gorgon at no extra cost.", "grappled", "restrained")),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
  },
  "bronze dragon wyrmling|xmm": {
    "action/Repulsion Breath": use([save("str", landed())], left(manual, "Clear on standing.", "prone")),
  },
  "brown bear|xmm": {
    "action/Claw": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "bugbear stalker|xmm": {
    "bonus action/Quick Grapple": use([save("dex", landed())], left(manual, "Release on escape DC 13 or broken grapple.", "grappled")),
  },
  "bugbear warrior|xmm": {
    "action/Grab": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 12. Clear on release.", "grappled")),
  },
  "bulette|xmm": {
    "action/Deadly Leap": use([save("dex", landed())], left(manual, "Clear on standing.", "prone")),
  },
  "carrion crawler|xmm": {
    "action/Paralyzing Tentacles": use([save("con", landed())], retry(dependent(left(minutes(1), "Paralysis depends on poison.", "poisoned", "paralyzed")), "con")),
  },
  "centaur trooper|xmm": {
    "bonus action/Trampling Charge (Recharge 5-6)": use([save("str", landed())], left(manual, "Clear on standing.", "prone")),
  },
  "centaur warden|xmm": {
    "action/Sun Ray": use([shot(landed())], left(sourceStart, undefined, "blinded")),
    "bonus action/Entangling Trail (Recharge 5-6)": use([save("str", landed())], left(targetEnd, "Apply to each failed Strength save.", "restrained")),
  },
  "chain devil|xmm": {
    "action/Chain": use([hit(...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 14. Clear on release.", "grappled", "restrained"))),
    "action/Conjure Infernal Chain": use([save("dex", hurt({ dice: { base: 2, sides: 4 }, flat: { base: 4 } }, "fire"), landed())], left(sourceEnd, undefined, "restrained")),
    "reaction/Unnerving Gaze": use([save("wis", landed("Gaze"), resisted("Success immunity"))], {
      Gaze: left(manual, "Clear at the end of the triggering creature’s current turn.", "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "chasme|xmm": {
    "action/Proboscis": use([hit(landed())], left(manual, "Reduce maximum HP by the Necrotic damage taken. Clear when restored.")),
    "bonus action/Drone": use([save("con", landed("Drone"), resisted("Success immunity"))], {
      Drone: retry(left(minutes(10), "Ends on damage or when a creature within 5 feet spends an action emptying Holy Water on it. Track immunity after success.", "unconscious"), "con"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }, "Demons succeed automatically."),
  },
  "chimera|xmm": {
    "action/Ram": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "chuul|xmm": {
    "action/Paralyzing Tentacles": use([save("con", landed())], retry(dependent(left(minutes(1), "Paralysis depends on poison.", "poisoned", "paralyzed")), "con")),
    "action/Pincer": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 14. Clear on release.", "grappled")),
  },
  "clay golem|xmm": {
    "action/Slam": use([hit(landed())], left(manual, "Reduce maximum HP by the Acid damage taken. Clear when restored.")),
    "bonus action/Hasten (Recharge 5-6)": use([self(always())], left(manual, "Allow third Slam on Multiattack this turn. Clear at turn end.")),
    "trait/Berserk": use([self(always())], until(left(manual, "Attacks the nearest visible creature, or an object only if no creature is near enough to move to and attack. Ends when destroyed or no longer Bloodied."), "sourceDead")),
  },
  "cloaker|xmm": {
    "action/Attach": use([hit(hurt({ dice: { base: 3, sides: 6 }, flat: { base: 3 } }, "piercing"), ...onlyIf("it is Large or smaller", landed()))], left(manual, "The cloaker halves damage it takes and the target takes the same. No Attach attacks on others. Ends when the cloaker spends 5 feet, or the target or a creature within 5 feet makes a DC 14 Athletics action.", "blinded")),
    "bonus action/Moan": use([save("wis", landed("Moan"), resisted("Success immunity"))], {
      Moan: left(sourceEnd, undefined, "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "cloud giant|xmm": {
    "action/Thundercloud": use([shot(landed())], left(targetEnd, undefined, "incapacitated")),
  },
  "cockatrice regent|xmm": {
    "action/Petrifying Bite": use([
      save("con", landed("First failure")),
      later(["trigger"], affected(ends("own"), always("Second failure"))),
    ], {
      "First failure": retry(left(manual, "If still restrained repeat at next turn end. Switch to stone on failure.", "restrained"), "con", "manual"),
      "Second failure": left(manual, "Replace restraint until petrification ends.", "petrified"),
    }),
  },
  "cockatrice|xmm": {
    "action/Petrifying Bite": use([
      save("con", landed("First failure")),
      later(["trigger"], affected(ends("own"), always("Second failure"))),
    ], {
      "First failure": retry(left(manual, "If still restrained repeat at next turn end. Switch to stone on failure.", "restrained"), "con", "manual"),
      "Second failure": left(minutes(1440), "Replace restraint until petrification ends.", "petrified"),
    }),
  },
  "colossus|xmm": {
    "action/Radiant Ray": use([shot(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "constrictor snake|xmm": {
    "action/Constrict": use([save("str", landed())], left(manual, "Escape DC 12. Clear on release.", "grappled")),
  },
  "copper dragon wyrmling|xmm": {
    "action/Slowing Breath": use([save("con", landed())], left(targetEnd, "Half speed. No reactions. Choose action or bonus action.")),
  },
  "couatl|xmm": {
    "action/Bite": use([hit(landed())], left(sourceEnd, undefined, "poisoned")),
    "action/Constrict": use([save("str", landed())], dependent(left(manual, "Escape DC 13. Clear on release.", "grappled", "restrained"))),
  },
  "crocodile|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Medium or smaller", landed()))], dependent(left(manual, "Escape DC 12. Clear on release.", "grappled", "restrained"))),
  },
  "cyclops oracle|xmm": {
    "action/Flash of Light": use([shot(landed())], left(sourceEnd, "Disadvantage on attacks.")),
  },
  "cyclops sentry|xmm": {
    "action/Stone Club": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "reaction/Limited Foresight (Recharge 6)": use([self(always())], left(sourceEnd, "Cyclops gains advantage attacking this attacker.")),
  },
};
