import { manual, minutes } from "../../encounterEffects/spellVariants.js";
import { affected, always, concentrate, dependent, ends, gain, hit, hurt, landed, later, left, onlyIf, resisted, retried, retry, save, self, shot, sourceEnd, sourceStart, stable, targetEnd, targetStart, those, until, use, type CreatureUses, halved } from "./shared.js";

export const monstersQtoZ: CreatureUses = {
  "quasit|xmm": {
    "action/Rend": use([hit(landed())], left(sourceStart, undefined, "poisoned")),
    "action/Scare (1/Day)": use([save("wis", landed())], retry(left(minutes(1), undefined, "frightened"), "wis")),
    "action/Shape-Shift": use([self(always())], left(manual, "Bat (Speed 10, Fly 40), centipede (Speed 40, Climb 40) or toad (Speed 40, Swim 40). Only Speed changes. Equipment is not transformed.")),
  },
  "rakshasa|xmm": {
    "action/Baleful Command (Recharge 5-6)": use([save("wis", landed())], left(sourceStart, undefined, "frightened", "incapacitated")),
    "action/Cursed Touch": use([hit(landed())], left(manual, "Deny rest benefits until lifted.")),
  },
  "red slaad|xmm": {
    "action/Injecting Claw": use([hit(hurt({ dice: { base: 2, sides: 6 }, flat: { base: 3 } }, "piercing")), save("con", ...onlyIf("it is a Humanoid no slaad has cursed yet", landed("Egg"))), later(["trigger"], affected(ends("own"), always("Final day")))], {
      Egg: left(manual, "It is unaware. Roll 2d4 × 10 days of gestation; removing the curse destroys the egg. Switch in the final day."),
      "Final day": left(minutes(1440), "Half speed and disadvantage on D20 tests. Resolve lethal hatching unless cured."),
    }),
  },
  "remorhaz|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 17. Clear on release.", "grappled", "restrained"))),
    "bonus action/Swallow": use([save("str", ends(["grappled"], "landed"), landed("Swallowed")), later(["ends"], affected(always("Knockdown")))], {
      Swallowed: left(manual, "End grapple. Total cover from outside. Up to two swallowed. 10 acid and 10 fire at each Remorhaz turn start. If one creature inside deals 30+ damage in one turn, at turn end the Remorhaz rolls CON DC 15. On failure expel all swallowed creatures prone within 5 feet. On Remorhaz death remove Restrained only; Blinded stays until the victim escapes. Spend 15 feet to exit prone.", "blinded", "restrained"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
  },
  "revenant|xmm": {
    "action/Vengeful Glare": use([save("wis", landed())], {
      Frightened: retry(left(minutes(1), undefined, "frightened"), "wis"),
      "Under vow": retry(dependent(left(minutes(1), "Only for victim of this revenant’s vow.", "frightened", "paralyzed")), "wis"),
    }),
    "bonus action/Vow of Revenge (1/Day)": use([those(1, always())], left(manual, "Track location across planes until retargeted or curse lifted.")),
    "trait/Regeneration": use([self(always())], left(sourceStart, "After Fire or Radiant damage it does not regenerate at the start of its next turn. It dies only if it starts a turn at 0 HP without regenerating.")),
    "trait/Undead Restoration": use([self(always())], left(minutes(1440), "Revives in 24 hours with all HP in another Humanoid corpse on the plane, unless Dispel Evil and Good is cast on its corpse. Restore the monster when it returns.")),
  },
  "rhinoceros|xmm": {
    "action/Gore": use([hit(hurt({ dice: { base: 2, sides: 8 }, flat: { base: 5 } }, "piercing"), ...onlyIf("it is Large or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 8 } }, "piercing"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "roc|xmm": {
    "action/Talons": use([hit(...onlyIf("it is Huge or smaller", landed()))], dependent(left(manual, "Escape DC 19. Clear on release.", "grappled", "restrained"))),
  },
  "roper|xmm": {
    "action/Tentacle": use([hit(landed("Grapple")), later(["trigger"], self(always("Regrowth")))], {
      Grapple: dependent(left(manual, "Escape DC 14, any size. Or destroy that tentacle, one of six (AC 20, HP 10, immune to Poison and Psychic).", "grappled", "poisoned")),
      Regrowth: left(sourceStart, "Release victim when tentacle destroyed. Restore tentacle on source turn."),
    }),
  },
  "rust monster|xmm": {
    "action/Antennae": use([save("dex", landed())], left(manual, "Nonmagical metal armor takes -1 AC (destroyed at AC 10) or a weapon -1 attack rolls (destroyed at -5). Each failure adds up; Mending removes the penalty.")),
  },
  "sahuagin baron|xmm": {
    "reaction/Fiendish Blood": use([save("con", hurt({ dice: { base: 3, sides: 6 } }, "acid"), landed())], left(manual, "Until a short or long rest: no benefit from Invisible, Speed -10 feet, and Fiends within 120 feet sense its location through obstacles.")),
    "trait/Limited Amphibiousness": use([self(always())], left(minutes(240), "Submerge before expiry or check suffocation.")),
  },
  "sahuagin priest|xmm": {
    "trait/Limited Amphibiousness": use([self(always())], left(minutes(240), "Submerge before expiry or check suffocation.")),
  },
  "sahuagin warrior|xmm": {
    "trait/Limited Amphibiousness": use([self(always())], left(minutes(240), "Submerge before expiry or check suffocation.")),
  },
  "salamander inferno master|xmm": {
    "action/Inferno Blast (Recharge 5-6)": use([save("dex", halved({ dice: { base: 10, sides: 6 } }, "fire"), landed())], left(manual, "Burning: 5 (1d10) Fire at the start of each of its turns instead of normal burning damage, and 1 Exhaustion level each time. Until extinguished.")),
  },
  "salamander|xmm": {
    "action/Constrict": use([save("str", landed())], dependent(left(manual, "Escape DC 14. Clear on release.", "grappled", "restrained"))),
  },
  "satyr revelmaster|xmm": {
    "action/Fey Melody (Recharge 4-6)": use([save("wis", landed(), ...onlyIf("the song frightens", hurt({ dice: { base: 2, sides: 6 }, flat: { base: 3 } }, "psychic")))], {
      Dance: dependent(left(minutes(1), "Dance in place. End on damage.", "charmed", "incapacitated")),
      Frightened: left(minutes(1), "End when out of sight at turn end.", "frightened"),
    }),
    "action/Prance": use([hit(landed())], left(sourceStart, undefined, "charmed")),
  },
  "scarecrow|xmm": {
    "action/Fearsome Claw": use([hit(landed())], left(sourceEnd, undefined, "frightened")),
    "action/Terrifying Glare": use([save("wis", landed())], dependent(left(sourceEnd, "End paralysis with fear.", "frightened", "paralyzed"))),
  },
  "scout captain|xmm": {
    "bonus action/Aim": use([self(always())], left(manual, "Advantage on next attack this turn. Clear on attack or turn end.")),
  },
  "sea hag|xmm": {
    "trait/Vile Appearance": use([save("wis", landed("Fear"), resisted("Success immunity"))], {
      Fear: left(targetStart, undefined, "frightened"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "shadow dragon|xmm": {
    "action/Shadow Breath (Recharge 5-6)": use([save("dex"), those(always())], left(manual, "On lethal hit against Humanoid track controlled Shadow after dragon until destroyed.")),
    "legendary/Veil of Shadow": use([self(always())], left(sourceStart, "It cannot take this action again before then.")),
  },
  "shadow|xmm": {
    "action/Draining Swipe": use([hit(hurt({ dice: { base: 1, sides: 6 }, flat: { base: 2 } }, "necrotic"), landed())], left(manual, "Track lost Strength until restored. Check death at zero and delayed Shadow after 1d4 hours for slain Humanoids.")),
  },
  "shambling mound|xmm": {
    "action/Engulf": use([save("str", landed())], dependent(left(manual, "Escape DC 14. 10 (3d6) Lightning at the start of each of its turns. Moves with the mound at no extra cost. One creature at a time.", "grappled", "blinded", "restrained"))),
  },
  "shield guardian|xmm": {
    "reaction/Protection": use([those(1, always())], left(sourceStart, "Grant amulet wearer five AC including the triggering attack.")),
    "trait/Spell Storing": use([self(always())], left(manual, "Note the original casting parameters. Replace on storage or expend on cast. Use that spell separately.")),
  },
  "shrieker fungus|xmm": {
    "reaction/Shriek": use([self(always())], until(left(minutes(1), "Audible out to 300 feet."), "sourceDead")),
  },
  "silver dragon wyrmling|xmm": {
    "action/Paralyzing Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": retry(left(minutes(1), "Repeat Constitution each turn end.", "paralyzed"), "con"),
    }),
  },
  "smoke mephit|xmm": {
    "action/Cinder Breath (Recharge 6)": use([save("dex", landed())], left(sourceEnd, undefined, "blinded")),
    "trait/Death Burst": use([save("con", landed())], left(targetEnd, undefined, "poisoned")),
  },
  "solar|xmm": {
    "action/Flying Sword": use([shot(), self(...onlyIf("the sword stays hovering", always()))], left(manual, "Mark sword position until retrieved.")),
    "legendary/Blinding Gaze": use([save("con", landed("Glare")), self(always("Reuse"))], {
      Glare: left(minutes(1), undefined, "blinded"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "spectator|xmm": {
    "action/Eye Rays": use([save("wis", landed("Confusion")), save("con", landed("Paralyzed")), save("wis", landed("Frightened"))], {
      Confusion: left(targetEnd, "No reactions. Next turn immobilize and resolve random attack."),
      Paralyzed: retry(left(minutes(1), undefined, "paralyzed"), "con"),
      Frightened: left(targetEnd, undefined, "frightened"),
    }, "Do not use a ray twice in one turn: roll again."),
  },
  "specter|xmm": {
    "action/Life Drain": use([hit(landed())], left(manual, "Reduce maximum HP by the Necrotic damage taken. Clear when restored.")),
  },
  "sphinx of lore|xmm": {
    "action/Mind-Rending Roar (Recharge 5-6)": use([save("wis", landed())], left(sourceStart, undefined, "incapacitated")),
    "legendary/Weight of Years": use([save("con", landed("Aging")), self(always("Reuse"))], {
      Aging: left(manual, "Add exhaustion and track apparent aging until all exhaustion clears."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "sphinx of secrets|xmm": {
    "action/Curse of the Riddle": use([save("int", landed())], left(manual, "Disadvantage on checks and attacks. DC 15 Intelligence save to use Magic. End by DC 15 Study or retargeting.")),
  },
  "sphinx of valor|xmm": {
    "action/Roar (3/Day)": use([save("wis", landed("Frightened")), save("wis", landed("Paralyzed")), save("con", landed("Knockdown"))], {
      Frightened: left(minutes(1), undefined, "frightened"),
      Paralyzed: retry(left(minutes(1), undefined, "paralyzed"), "wis"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
    "legendary/Weight of Years": use([save("con", landed("Aging")), self(always("Reuse"))], {
      Aging: left(manual, "Add exhaustion and track apparent aging until all exhaustion clears."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "spirit naga|xmm": {
    "trait/Fiendish Restoration": use([self(always())], left(manual, "Roll 1d6 days. Returns with all HP; only Wish prevents it. Restore the monster when it returns.")),
  },
  "sprite|xmm": {
    "action/Enchanting Bow": use([shot(landed())], left(sourceStart, undefined, "charmed")),
  },
  "spy master|xmm": {
    "action/Smoke Bomb (1/Day)": use([save("con", landed())], left(sourceEnd, undefined, "blinded")),
  },
  "steam mephit|xmm": {
    "action/Steam Breath (Recharge 6)": use([save("con", halved({ dice: { base: 2, sides: 4 } }, "fire"), landed())], left(sourceEnd, "Reduce speed by ten feet.")),
  },
  "stirge|xmm": {
    "action/Proboscis": use([hit(landed())], left(manual, "5 (2d4) Necrotic at each stirge turn start; the stirge makes no Proboscis attacks. Ends when it spends 5 feet, or the target or a creature within 5 feet uses an action.")),
  },
  "stone giant|xmm": {
    "action/Boulder": use([shot(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "storm giant|xmm": {
    "action/Thunderbolt": use([shot(landed())], left(sourceStart, "Apply both on hit.", "blinded", "deafened")),
  },
  "succubus|xmm": {
    "action/Draining Kiss": use([save("con", always())], left(manual, "Reduce maximum HP by the Psychic damage taken. Clear when restored.")),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium or Small Humanoid with no Fly Speed. Other statistics do not change. Equipment is not transformed.")),
    "trait/Incubus Form": use([self(always())], left(manual, "After a long rest switch to the named stat block until changing back. Keep equipment separate.")),
  },
  "swarm of crawling claws|xmm": {
    "action/Swarm of Grasping Hands": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "swarm of dretches|xmm": {
    "trait/Fetid Aura": use([save("con", landed())], left(targetStart, "Choose action or bonus action. No reactions.", "poisoned")),
  },
  "swarm of lemures|xmm": {
    "trait/Hellish Restoration": use([self(always())], left(manual, "Only if it dies in the Nine Hells: revives with all HP in 1d10 days unless its killer was under Bless or its remains get Holy Water. Restore the monster when it returns.")),
  },
  "swarm of ravens|xmm": {
    "action/Cacophony (Recharge 6)": use([save("wis", landed())], left(sourceStart, "Disadvantage on ability checks and attacks while deafened.", "deafened")),
  },
  "swarm of stirges|xmm": {
    "action/Swarm of Proboscises": use([hit(...onlyIf("it is Medium or smaller, in the swarm’s space", landed()))], left(manual, "Escape DC 13. 7 (2d6) Necrotic at the end of each of its turns.", "grappled")),
  },
  "tarrasque|xmm": {
    "action/Bite": use([hit(landed())], dependent(left(manual, "Escape DC 20. Clear on release. Block teleport.", "grappled", "restrained"))),
    "action/Tail": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Thunderous Bellow (Recharge 5-6)": use([save("con", landed())], left(targetEnd, undefined, "deafened", "frightened")),
    "bonus action/Swallow": use([save("str", ends(["grappled"], "landed"), landed("Swallowed")), later(["ends"], affected(always("Knockdown")))], {
      Swallowed: left(manual, "End grapple. Total cover from outside. Up to six swallowed. No teleport. 56 acid at each Tarrasque turn start. If one creature inside deals 60+ damage in one turn, at turn end the Tarrasque rolls CON DC 20. On failure expel all swallowed creatures prone within 10 feet. On Tarrasque death remove Restrained only; Blinded stays until the victim escapes. Spend 20 feet to exit prone.", "blinded", "restrained"),
      Knockdown: left(manual, "Clear on standing.", "prone"),
    }),
    "legendary/World-Shaking Movement": use([those(...onlyIf("it is Medium or smaller", always("Knockdown"))), self(always("Reuse"))], {
      Knockdown: left(manual, "Clear on standing.", "prone"),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }, "Every creature in the 60-foot area loses Concentration."),
  },
  "tiger|xmm": {
    "action/Rend": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "treant|xmm": {
    "action/Animate Trees (1/Day)": use([self(always())], until(left(minutes(1440), "Up to two trees use the Treant stat block with INT and CHA 1, no speech and no Animate Trees. They obey and act right after the treant. Each ends early when it dies or is over 120 feet away."), "sourceDead")),
  },
  "tree blight|xmm": {
    "action/Grasping Root": use([save("str", landed())], left(manual, "Escape DC 16, one of six roots. 13 (2d6 + 6) Bludgeoning at the start of each of its turns.", "grappled")),
  },
  "triceratops|xmm": {
    "action/Gore": use([hit(hurt({ dice: { base: 2, sides: 12 }, flat: { base: 6 } }, "piercing"), ...onlyIf("it is Huge or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 8 } }, "piercing"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "troglodyte|xmm": {
    "trait/Stench": use([save("con", landed("Stench"), resisted("Success immunity"))], {
      Stench: left(targetStart, undefined, "poisoned"),
      "Success immunity": left(minutes(60), "Immune to all troglodyte stench."),
    }, "Troglodytes are exempt."),
  },
  "troll limb|xmm": {
    "trait/Regeneration": use([self(always())], left(sourceStart, "After Acid or Fire damage it does not regenerate at the start of its next turn. It dies only if it starts a turn at 0 HP without regenerating.")),
    "trait/Troll Spawn": use([self(always())], left(minutes(1440), "If not destroyed, roll 1d12 after 24 hours: on 12 it becomes a Troll, otherwise it withers.")),
  },
  "troll|xmm": {
    "trait/Loathsome Limbs (4/Day)": use([self(always())], left(manual, "Track exhaustion per lost limb until healing. Run the severed limb separately.")),
    "trait/Regeneration": use([self(always())], left(sourceStart, "After Acid or Fire damage it does not regenerate at the start of its next turn. It dies only if it starts a turn at 0 HP without regenerating.")),
  },
  "tyrannosaurus rex|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 17. While grappled it cannot be targeted by the Tail.", "grappled", "restrained"))),
    "action/Tail": use([hit(...onlyIf("it is Huge or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "ultroloth|xmm": {
    "action/Hypnotic Gaze": use([save("wis", hurt({ dice: { base: 3, sides: 6 } }, "psychic"), landed("Stunned"), resisted("Success immunity"))], {
      Stunned: left(sourceStart, undefined, "stunned"),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
  },
  "umber hulk|xmm": {
    "bonus action/Confusing Gaze (Recharge 5-6)": use([save("wis", landed("Reactions"), ...onlyIf("its d8 shows 1–4", landed("1–4")), ...onlyIf("its d8 shows 5–6", landed("5–6")), ...onlyIf("its d8 shows 7–8", landed("7–8")))], {
      Reactions: left(sourceStart, "Block reactions."),
      "1–4": left(targetEnd, "Do nothing. Resolve on next turn."),
      "5–6": left(targetEnd, "No action or bonus action. Uses all movement in a random direction. Resolve on next turn."),
      "7–8": left(targetEnd, "Melee attack against a random creature in reach; does nothing only if it cannot. Resolve on next turn."),
    }, "Each target that fails rolls 1d8 for its next turn."),
  },
  "unicorn|xmm": {
    "legendary/Shimmering Shield": use([those(1, gain({ dice: { base: 3, sides: 6 } }), always("Shield")), self(always("Reuse"))], {
      Shield: left(sourceEnd, "Grant two AC separately from temporary HP."),
      Reuse: left(sourceStart, "It cannot take this action again before then."),
    }),
  },
  "vampire familiar|xmm": {
    "action/Umbral Dagger": use([shot(...onlyIf("the damage leaves it at 0 Hit Points", stable, landed()))], dependent(left(minutes(60), "Remove paralysis with poison.", "poisoned", "paralyzed"))),
  },
  "vampire nightbringer|xmm": {
    "action/Bite": use([hit(landed())], left(manual, "Reduce maximum HP by the Necrotic damage taken. The vampire regains that many HP. Clear when restored.")),
  },
  "vampire spawn|xmm": {
    "action/Bite": use([save("con", landed())], left(manual, "Reduce maximum HP by the Necrotic damage taken. The vampire regains that many HP. Clear when restored.")),
    "action/Claw": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Escape DC 13. Clear on release.", "grappled")),
  },
  "vampire umbral lord|xmm": {
    "action/Sickening Ray": use([shot(landed())], left(sourceStart, undefined, "poisoned")),
    "bonus action/Sanguine Drain": use([save("con", landed())], left(manual, "Reduce maximum HP by the Necrotic damage taken. The vampire regains that many HP. Clear when restored.")),
    "trait/Shadow Escape": use([self(always())], left(minutes(60), "Restore one HP after the hour.", "paralyzed")),
    "trait/Vampire Weakness": use([self(...onlyIf("a stake is in its heart, driven in while it was Incapacitated at rest", always()))], left(manual, "Clear on removal.", "paralyzed")),
  },
  "vampire|xmm": {
    "action/Bite (Bat or Vampire Form Only)": use([save("con", landed("Maximum HP")), those(always("Spawn"))], {
      "Maximum HP": left(manual, "Reduce maximum HP by the Necrotic damage taken. The vampire regains that many HP. Clear when restored."),
      Spawn: left(manual, "Track buried Humanoid killed by bite until next sunset then raise controlled spawn."),
    }),
    "action/Grave Strike (Vampire Form Only)": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 14. Clear on release.", "grappled")),
    "bonus action/Shape-Shift": use([self(always())], {
      "Alternate form": left(manual, "Not in sunlight or running water. Tiny bat: Speed 5, Fly 30, cannot speak, worn items transform. Other statistics do not change."),
      Mist: left(manual, "Not in sunlight or running water. Medium cloud, worn items transform. Speed 5, Fly 20 (hover), weightless, no actions, speech or handling objects. Enters enemy spaces and air gaps, not liquid. Resistance to all damage except sunlight."),
    }),
    "trait/Misty Escape": use([self(always("Mist flight")), later(["trigger"], self(ends("own"), always("Recovery")))], {
      "Mist flight": left(minutes(120), "Reach resting place in mist before destruction. Switch to recovery there."),
      Recovery: left(minutes(60), "At expiry it regains 1 HP. Paralysis ends as soon as it regains any HP.", "paralyzed"),
    }),
    "trait/Vampire Weakness": use([self(...onlyIf("a stake is in its heart, driven in while it was Incapacitated at rest", always()))], left(manual, "Clear on removal.", "paralyzed")),
  },
  "vine blight|xmm": {
    "action/Constricting Vine": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Escape DC 12. 4 (1d8) Bludgeoning at the start of each of its turns. No Constricting Vine attacks until the grapple ends.", "grappled")),
  },
  "violet fungus necrohulk|xmm": {
    "action/Spore Bomb (Recharge 5-6)": use([save("con", landed())], left(sourceStart, "Block healing.", "poisoned")),
    "bonus action/Absorb Body": use([save("str", landed())], left(manual, "Moves with source. Disadvantage on Constitution saves. It or a creature within 5 feet of the necrohulk frees it with a DC 15 Athletics action. If it dies, its body is destroyed and the necrohulk regains 10 HP. One graft at a time.", "restrained")),
  },
  "vrock|xmm": {
    "action/Spores (Recharge 6)": use([save("con", landed())], retry(left(manual, "5 (1d10) Poison at the start of each of its turns. Holy Water emptied on it ends this early.", "poisoned"), "con")),
    "action/Stunning Screech (1/Day)": use([save("con", landed())], left(sourceEnd, "Demons succeed automatically.", "stunned")),
  },
  "warhorse skeleton|xmm": {
    "action/Hooves": use([hit(...onlyIf("it is Large or smaller, after a charge of 20 feet", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "warhorse|xmm": {
    "action/Hooves": use([hit(hurt({ dice: { base: 2, sides: 4 }, flat: { base: 4 } }, "bludgeoning"), ...onlyIf("it is Large or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 4 } }, "bludgeoning"), landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "warrior commander|xmm": {
    "action/Greatsword": use([hit(...onlyIf("it uses Sap, not Maneuver", landed()))], left(sourceStart, "Disadvantage on next attack. Clear on use.")),
    "action/Longbow": use([shot(landed())], left(targetEnd, "Reduce speed by ten feet.")),
  },
  "water elemental|xmm": {
    "action/Slam": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
    "action/Whelm (Recharge 4-6)": use([save("str", ...onlyIf("it is Large or smaller", landed()))], dependent(left(manual, "Escape DC 14, or a creature within 5 feet pulls it out with a DC 14 Athletics action. 9 (2d8) Bludgeoning at each elemental turn start. Suffocating unless it breathes water. One Large or two Medium or smaller.", "grappled", "restrained"))),
    "trait/Freeze": use([self(always())], left(targetEnd, "After cold damage reduce elemental speed by twenty feet.")),
  },
  "water weird|xmm": {
    "action/Surge": use([hit(...onlyIf("it is Medium or smaller", landed()))], dependent(left(manual, "Escape DC 13. Clear on release.", "grappled", "restrained"))),
    "trait/Invisible in Water": use([self(always())], left(manual, "Remove on leaving the water.", "invisible")),
  },
  "werebear|xmm": {
    "action/Bite (Bear or Hybrid Form Only)": use([hit(hurt({ dice: { base: 2, sides: 12 }, flat: { base: 4 } }, "piercing")), save("con", ...onlyIf("it is a Humanoid", landed("Curse")), ...onlyIf("it is a Humanoid", resisted("Success immunity")))], {
      Curse: left(manual, "On dropping to zero it transforms into source species at ten HP under GM control, unless cured."),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Large bear or hybrid. Only size changes; actions marked for a form need that form. Equipment is not transformed.")),
  },
  "wereboar|xmm": {
    "action/Gore (Boar or Hybrid Form Only)": use([hit(hurt({ dice: { base: 2, sides: 8 }, flat: { base: 3 } }, "piercing")), save("con", ...onlyIf("it is a Humanoid", landed("Curse")), ...onlyIf("it is a Humanoid", resisted("Success immunity")))], {
      Curse: left(manual, "On dropping to zero it transforms into source species at ten HP under GM control, unless cured."),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
    "action/Tusk (Boar or Hybrid Form Only)": use([hit(hurt({ dice: { base: 2, sides: 6 }, flat: { base: 3 } }, "piercing"), ...onlyIf("it is Medium or smaller, after a charge of 20 feet", hurt({ dice: { base: 2, sides: 6 } }, "piercing"), landed()))], left(manual, "Clear on standing.", "prone")),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium hybrid or Small boar. Only size changes; actions marked for a form need that form. Equipment is not transformed.")),
  },
  "wererat|xmm": {
    "action/Bite (Rat or Hybrid Form Only)": use([hit(hurt({ dice: { base: 2, sides: 4 }, flat: { base: 3 } }, "piercing")), save("con", ...onlyIf("it is a Humanoid", landed("Curse")), ...onlyIf("it is a Humanoid", resisted("Success immunity")))], {
      Curse: left(manual, "On dropping to zero it transforms into source species at ten HP under GM control, unless cured."),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium hybrid or Small rat. Only size changes; actions marked for a form need that form. Equipment is not transformed.")),
  },
  "weretiger|xmm": {
    "action/Bite (Tiger or Hybrid Form Only)": use([hit(hurt({ dice: { base: 2, sides: 8 }, flat: { base: 3 } }, "piercing")), save("con", ...onlyIf("it is a Humanoid", landed("Curse")), ...onlyIf("it is a Humanoid", resisted("Success immunity")))], {
      Curse: left(manual, "On dropping to zero it transforms into source species at ten HP under GM control, unless cured."),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Large tiger or hybrid. Only size changes; actions marked for a form need that form. Equipment is not transformed.")),
  },
  "werewolf|xmm": {
    "action/Bite (Wolf or Hybrid Form Only)": use([hit(hurt({ dice: { base: 2, sides: 8 }, flat: { base: 3 } }, "piercing")), save("con", ...onlyIf("it is a Humanoid", landed("Curse")), ...onlyIf("it is a Humanoid", resisted("Success immunity")))], {
      Curse: left(manual, "On dropping to zero it transforms into source species at ten HP under GM control, unless cured."),
      "Success immunity": left(minutes(1440), "Immune to this ability of this creature."),
    }),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Large hybrid or Medium wolf. Only size changes; actions marked for a form need that form. Equipment is not transformed.")),
  },
  "wight|xmm": {
    "action/Life Drain": use([save("con", landed("Maximum HP")), those(always("Zombie"))], {
      "Maximum HP": left(manual, "Reduce maximum HP by the Necrotic damage taken. Clear when restored."),
      Zombie: left(minutes(1440), "On Humanoid death check resurrection, corpse destruction and control limit before raising."),
    }),
  },
  "will-o'-wisp|xmm": {
    "bonus action/Vanish": concentrate(use([self(always())], left(manual, "Include light. End on attack or Consume Life.", "invisible"))),
  },
  "winter wolf|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Large or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "wolf|xmm": {
    "action/Bite": use([hit(...onlyIf("it is Medium or smaller", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "worg|xmm": {
    "action/Bite": use([hit(landed())], left(sourceStart, "Advantage on next attack against victim. Clear on use.")),
  },
  "wraith|xmm": {
    "action/Create Specter": use([self(always())], left(manual, "Track control of raised specter until destroyed or released. Limit seven.")),
    "action/Life Drain": use([hit(landed())], left(manual, "Reduce maximum HP by the Necrotic damage taken. Clear when restored.")),
  },
  "wyvern|xmm": {
    "action/Sting": use([hit(landed())], left(sourceStart, undefined, "poisoned")),
  },
  "yeti|xmm": {
    "action/Chilling Gaze": use([save("con", hurt({ dice: { base: 2, sides: 4 } }, "cold"), ...onlyIf("it is not immune to Cold", landed("Paralyzed")), resisted("Success immunity"))], {
      Paralyzed: left(sourceStart, undefined, "paralyzed"),
      "Success immunity": left(minutes(60), "Immune to ordinary yetis only."),
    }),
    "trait/Fear of Fire": use([self(always())], left(targetEnd, "On fire damage give the monster disadvantage on attacks and checks.")),
  },
  "yochlol|xmm": {
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium Humanoid or Medium spider. Statistics do not change. Equipment is not transformed.")),
    "reaction/Toxic Escape": use([save("con", landed())], dependent(left(targetEnd, "Remove incapacitation with poison.", "poisoned", "incapacitated"))),
  },
  "young brass dragon|xmm": {
    "action/Sleep Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": left(minutes(1), "Wake on damage or waking action.", "unconscious"),
    }),
  },
  "young bronze dragon|xmm": {
    "action/Repulsion Breath": use([save("str", landed())], left(manual, "Clear on standing.", "prone")),
  },
  "young copper dragon|xmm": {
    "action/Slowing Breath": use([save("con", landed())], left(targetEnd, "Half speed. No reactions. Choose action or bonus action.")),
  },
  "young gold dragon|xmm": {
    "action/Weakening Breath": use([save("str", landed())], retry(left(minutes(1), "Skip creatures already affected by this breath. Disadvantage on Strength tests. Subtract 1d6 from damage."), "str")),
  },
  "young silver dragon|xmm": {
    "action/Paralyzing Breath": use([save("con", landed("First failure")), later(["ends"], retried("con", landed("Second failure")))], {
      "First failure": left(targetEnd, "Repeat Constitution at expiry. Switch on failure.", "incapacitated"),
      "Second failure": retry(left(minutes(1), "Repeat Constitution each turn end.", "paralyzed"), "con"),
    }),
  },
  "yuan-ti abomination|xmm": {
    "action/Constrict": use([save("str", landed())], dependent(left(manual, "Escape DC 14. Clear on release.", "grappled", "restrained"))),
    "action/Poison Spray (Recharge 5-6)": use([save("con", landed())], dependent(left(sourceEnd, "Remove blindness with poison.", "poisoned", "blinded"))),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Large snake, kept even in death. Statistics change only where noted. Equipment is not transformed.")),
  },
  "yuan-ti malison (type 1)|xmm": {
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium snake, kept even in death. Actions marked for another form are unavailable. Equipment is not transformed.")),
  },
  "yuan-ti malison (type 2)|xmm": {
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium snake, kept even in death. Actions marked for another form are unavailable. Equipment is not transformed.")),
  },
  "yuan-ti malison (type 3)|xmm": {
    "action/Constrict": use([save("str", landed())], dependent(left(manual, "Escape DC 13. Clear on release.", "grappled", "restrained"))),
    "bonus action/Shape-Shift": use([self(always())], left(manual, "Medium snake, kept even in death. Actions marked for another form are unavailable. Equipment is not transformed.")),
  },
};
