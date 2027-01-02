import { ac, change, manual, minutes, next, remind, repeat, speedLimit } from "../effectRules.js";
import type { ItemUse } from "shared/domain/dnd5e/itemUse.js";
import { affected, always, area, attack, creatures, damage, dice, effect, halved, held, on, only, save, self, tempHp } from "../spellRule.js";
import { action, asSpell, bonusAction, charges, dawn, day, forced, hour, lasts, part, runs, target, use, usesOne, type ItemUses } from "./shared.js";

const prone = { duration: manual, conditions: [{ name: "prone" as const }], ...remind("Clear on standing.") };
/** Once per day, noted in its own words when there are more of them. */
const onHit = "After a hit with this weapon.";
const meleeHit = "After a melee hit with it.";
const stunned = { duration: next("source", "end"), conditions: [{ name: "stunned" as const }] };

const staffOfThunder: ItemUse[] = [
  use("Lightning", { note: `${meleeHit} ${dawn}`, steps: [always(target, damage("always", dice(2, 6), "lightning"))] }),
  use("Thunder", { dc: 17, note: `${meleeHit} ${dawn}`, ...forced(target, "con", stunned) }),
  use("Thunder and Lightning", { ...bonusAction, dc: 17, note: `${meleeHit} ${dawn}`, ...forced(target, "con", stunned, damage("always", dice(2, 6), "lightning")) }),
  use("Lightning Strike", { ...action, dc: 17, note: `A Line 5 feet wide and 120 feet long. ${dawn}`, steps: [save(area, "dex", halved(dice(9, 6), "lightning"))] }),
  use("Thunderclap", { ...action, dc: 17, note: `Everyone within 60 feet. ${dawn}`, ...forced(area, "con", { duration: minutes(1), conditions: [{ name: "deafened" }] }, halved(dice(2, 6), "thunder")) }),
];

/** Extra damage on a hit for one to three charges: a use for each count, so that one Undo takes back damage and charges. */
const charged = (name: string, sides: number, type: string, note: string): ItemUse[] => [1, 2, 3].map(count =>
  use(count === 1 ? name : `${name} with ${count} charges`, { ...charges(count), note, steps: [always(target, damage("always", dice(count, sides), type))] }));
const pestle = charged("Force", 8, "force", "After a melee hit with the pestle as a quarterstaff.");

/** Weapons and staffs, by the family for those that many base weapons can be. */
export const weapons: ItemUses = {
  "named:axe of the dwarvish lords|xdmg": [use("Conjure Earth Elemental", { ...action, note: dawn, ...runs(day, "Acts right after you. Take it off the board when it dies or you dismiss it.") })],
  "named:blackrazor|xdmg": [
    use("Haste", { note: `The sword decides when, at the start of your turn. ${dawn}`,
      steps: [held, on(["ends"], always(affected, effect("always", "lethargy")))], effect: { ...asSpell("Haste", {
        ...remind("Advantage on Dexterity saves and an extra action each turn: one attack only, Dash, Disengage, Hide or Utilize. The sword can end it only at the end of one of your turns.") }),
      variants: [part("Lethargy", { duration: next("target", "end"), extraAction: false, ...change(speedLimit(0)), conditions: [{ name: "incapacitated" }] })] } }),
    use("Devour Soul", { note: "After it brings a creature other than a Construct or an Undead to 0 Hit Points: as many as that creature's Hit Point maximum.", steps: [always(self, tempHp("byHand"))] }),
  ],
  "named:dagger of venom|xdmg": [use("Coat the blade", { ...bonusAction, dc: 15, note: dawn, steps: [held, on(["trigger"], save(target, "con", damage("landed", dice(2, 10), "poison"), effect("landed", "poisoned")))],
    effect: { ...lasts(minutes(1), "Spent on the first hit on a creature."), variants: [part("Poisoned", { duration: minutes(1), conditions: [{ name: "poisoned" }], reminders: [] })] } })],
  "named:javelin of lightning|xdmg": [use("Lightning Bolt", { dc: 13, note: `In place of the attack roll, at a target within 120 feet: a 5-foot-wide Line. ${dawn}`, steps: [save(area, "dex", halved(dice(4, 6), "lightning"))] })],
  "named:mace of disruption|xdmg": [
    use("Destroy", { dc: 15, note: "When a Fiend or an Undead that it hit has 25 Hit Points or fewer after that damage.", steps: [save(only(creatures(1), "fiend", "undead"), "wis", { on: "landed", kind: "life", becomes: "dead" }, effect("resisted"))],
      effect: { duration: next("source", "end"), conditions: [{ name: "frightened" }] } }),
  ],
  "named:mace of terror|xdmg": [use("Terror", { ...action, ...charges(1), dc: 15, note: "Those you choose within 30 feet.", ...forced(area, "wis", {
    ...lasts(minutes(1), "Must move as far from you as it can, with no Opportunity Attacks; only Dash or escaping restraint as its action, or Dodge if it can't move."), conditions: [{ name: "frightened" }], ...repeat("wis") }) })],
  "named:sun blade|xdmg": [use("Blade of Radiance", { ...bonusAction, ...runs(manual, "Sunlight: Bright and Dim Light 15 feet each. A Magic action changes both by 5 feet, within 10 to 30. A Bonus Action dismisses the blade.") })],
  "named:sword of kas|xdmg": [
    use("Bloodthirst", { dc: 15, note: "When it has drawn no blood within 1 minute of leaving its scabbard.", steps: [save(self, "cha", effect("landed"), damage("resisted", dice(3, 6), "psychic"))],
      effect: { ...lasts(manual, "Dominated by the sword until its demand for blood is met."), conditions: [{ name: "charmed" }] } }),
    use("Blade of Defense", { note: "When you take an action to attack with the sword.", steps: [held], effect: { duration: next("source", "start"), ...change(ac({ ask: "what you moved from the attack bonus" })), ...remind("What you moved no longer counts for attack rolls.") } }),
  ],
  "named:thunderous greatclub|xdmg": [
    use("Clap of Thunder", { ...action, dc: 15, note: "A 30-foot Cone.", ...forced(area, "str", prone) }),
    use("Earthquake", { ...action, dc: 20, note: `Those on the ground within 50 feet of the blow. Whoever concentrates also saves DC 20 Constitution or loses it. A fissure can open: DC 20 Dexterity or fall in. ${dawn}`, ...forced(area, "dex", prone) }),
  ],
  "named:quarterstaff of the acrobat|xdmg": [use("Attack Deflection", { timing: "reaction", note: "As an attack hits you, in its quarterstaff form. Once until you finish a Short or Long Rest.",
    steps: [held], effect: { duration: next("source", "start"), ...change(ac(5, { when: "against the attack that set this off" })) } })],
  "named:true-ice shards (rapier)|coa": [use("The Best Defense", { timing: "reaction", note: "As you are attacked.",
    steps: [held], effect: { duration: next("source", "end"), ...change(ac(3)), ...remind("An attack with the rapier has no +3 to its attack and damage rolls.") } })],
  "named:whelm|xdmg": [use("Shock Wave", { ...action, dc: 20, note: `Those you choose on the ground within 60 feet. ${dawn}`, ...forced(area, "con", { duration: minutes(1), conditions: [{ name: "stunned" }], ...repeat("con") }) })],

  "named:baba yaga's mortar and pestle|tce": pestle,
  "named:baba yaga's pestle|tce": pestle,
  "named:blackstaff|wdh": [use("Power Strike", { ...charges(1), note: `${meleeHit} If you spend the last charge, roll a d20: on a 1 only the +2 to attack and damage stays, on a 20 it regains 1d8 + 2.`,
    steps: [always(target, damage("always", dice(1, 6), "force"))] }),
    use("Drain Magic", { ...bonusAction, ...charges(1), steps: [], note: `${meleeHit} Only against somebody with spell slots: it loses its highest one that is left. Take that off its sheet.` })],
  "named:devlin's staff of striking|toa": charged("Force", 6, "force", `${meleeHit} If you spend the last charge, roll a d20: on a 1 the staff is nonmagical.`),
  "named:eldritch staff|wbtw": [
    ...charged("Lightning", 8, "lightning", `${meleeHit} If you spend the last charge, roll a d20: on a 1 the staff is destroyed.`),
    use("Eldritch Escape", { timing: "reaction", ...charges(3), note: "When you take damage: teleport up to 60 feet to a space you see. If you spend the last charge, roll a d20: on a 1 the staff is destroyed.",
      steps: [held], effect: { duration: next("source", "start"), conditions: [{ name: "invisible" }], ...remind("Ends early when you attack, cast a spell or deal damage.") } }),
  ],

  "named:staff of striking|xdmg": charged("Force", 6, "force", meleeHit),
  "named:staff of swarming insects|xdmg": [use("Insect Cloud", { ...action, ...charges(1), ...runs(minutes(10), "30-foot Emanation is Heavily Obscured for others. A strong wind disperses it and ends the effect.") })],
  "named:staff of the adder|xdmg": [use("Snake head", { ...bonusAction, attack: "wis", steps: [held, on(["action"], attack("melee", damage("landed", dice(1, 6), "piercing"), damage("landed", dice(3, 6), "poison")))],
    effect: lasts(minutes(1), "One attack of your Attack action with the head, reach 5 feet. AC 15, HP 20, immune to Poison and Psychic. At 0 HP the staff is destroyed. Reverting by Bonus Action restores its HP.") })],
  "named:staff of the python|xdmg": [use("Python", { ...action, ...runs(manual,
    "Acts after you. Command it within 60 feet while not Incapacitated, otherwise it defends itself. A Bonus Action reverts it in place, restoring its Hit Points; 1 hour before reuse. At 0 Hit Points the staff is destroyed.") })],
  "named:staff of the woodlands|xdmg": [use("Tree Form", { ...action, ...charges(1), ...runs(manual, "Touch the tree and take a Magic action to revert it. Creatures in the tree fall.") })],
  "named:staff of thunder and lightning|xdmg": staffOfThunder,
  "named:staff of withering|xdmg": [use("Wither", { ...charges(1), dc: 15, note: "After a hit with it.", ...forced(target, "con",
    lasts(hour, "Disadvantage on Strength and Constitution checks and saves."), damage("always", dice(2, 10), "necrotic")) })],

  "family:ammunition of slaying|xdmg": [use("Slay", { ...usesOne, dc: 17, note: "After it damages a creature of its type. What is left is plain ammunition.", steps: [save(target, "con", halved(dice(6, 10), "force"))] })],
  "family:berserker axe|xdmg": [use("Berserk", { dc: 15, note: "When another creature damages you while you have the axe.", steps: [save(self, "wis", effect("landed"))],
    effect: lasts(manual, "Each turn move to the nearest creature you see or hear (random on ties) and take the Attack action, or end your turn after using your movement. Ends at turn start with none within 60 feet.") })],
  "family:dancing sword|xdmg": [use("Dance", { ...bonusAction, ...runs(manual, "Count four attacks. End on grasp or beyond 30 feet.") })],
  "family:defender|xdmg": [use("Defend", { note: "On your first attack with it on your turn.", steps: [held], effect: { duration: next("source", "start"), ...change(ac({ ask: "what you moved from the attack bonus" })), ...remind("Only while you hold it. What you moved no longer counts for attack and damage rolls.") } })],
  "family:energy bow|xdmg": [use("Arrow of Restraint", { dc: 15, note: "After a hit, in place of its damage.", ...forced(target, "str", { ...lasts(minutes(1), "Action DC 20 Athletics to escape."), conditions: [{ name: "restrained" }] }) })],
  "family:executioner's axe|xdmg": [use("Execute", { note: "After a hit with this weapon on a Humanoid. Your Temporary Hit Points equal the extra damage.",
    steps: [always(self, tempHp("byHand"))] })],
  "family:flame tongue|xdmg": [use("Ignite", { ...bonusAction, ...runs(manual, "Bright Light 40 feet and Dim 40 more. Ends by command, or if you drop, stow or sheathe it.") })],
  "family:giant slayer|xdmg": [use("Slay a giant", { dc: 15, note: onHit, ...forced(only(creatures(1), "giant"), "str", prone) })],
  "family:hammer of thunderbolts|xdmg": [use("Thunderclap", { ...charges(1), dc: 17, note: "After a hit with the thrown hammer: its target and everyone within 30 feet of it but you. The charge goes with the throw.", ...forced(area, "con", stunned) })],
  "family:moonblade|xdmg": [
    use("Flash", { ...bonusAction, dc: 15, note: "Only with that rune. Others within 30 feet not behind Total Cover. Once until a Short or Long Rest.", ...forced(area, "con", { duration: minutes(1), conditions: [{ name: "blinded" }], ...repeat("con") }) }),
    use("Shadow", { ...action, note: "Only with that rune.", ...runs(manual, "One controlled Neutral Fey Shadow that creates no shadows. Remove at 0 Hit Points or dismiss with a Magic action.") }),
  ],
  "family:nine lives stealer|xdmg": [
    use("Threaten a life", { dc: 15, note: "On a 20 against a creature with fewer than 100 Hit Points. Constructs and Undead succeed automatically. On a failed save, use Steal the life. Does nothing once the sword has no charges left.", steps: [save(target, "con")] }),
    use("Steal the life", { ...charges(1), note: "After that failed save.", steps: [always(target, { on: "always", kind: "life", becomes: "dead" })] }),
  ],
  "family:oathbow|xdmg": [use("Swear an oath", { note: "On a ranged attack with it, with no sworn enemy alive.", steps: [always(target, effect("always"))], effect: {
    ...lasts(manual, "Against this foe: Advantage, no Half or Three-Quarters Cover or long range Disadvantage. Your other weapons have Disadvantage until it dies or the seventh dawn."),
    afterwards: "A new enemy can be sworn after the next dawn." } })],
  "family:sword of vengeance|xdmg": [use("Vengeance", { dc: 15, note: "When another creature damages you in combat while you carry it.", steps: [save(self, "wis", effect("landed"))],
    effect: lasts(manual, "Attack the offender until either drops or melee reach becomes impossible.") })],
  "family:sword of wounding|xdmg": [use("Wound", { dc: 15, note: onHit, ...forced(target, "con", { ...lasts(hour, "Regains no Hit Points."), ...repeat("con") }) })],
  "family:walloping ammunition|xdmg": [use("Wallop", { ...usesOne, dc: 10, note: "After a hit with it.", ...forced(target, "str", prone) })],
};
