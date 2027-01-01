import { manual, minutes, next, remind, change, speedLimit } from "../effectRules.js";
import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import { affected, always, area, creatures, damage, dice, effect, halved, held, heal, on, only, save, self } from "../spellRule.js";
import { action, bonusAction, charges, dawn, forced, hour, lasts, part, plus, runs, target, use, usesOne, type ItemUses } from "./shared.js";

const thrown = (note: string, ...results: UseResult[]) => use("Throw", { ...usesOne, dc: "dex", note, steps: [save(target, "dex", ...results)] });
const REPLACES = "Replaces one attack of the Attack action, at a target within 20 feet.";
const burst = (name: string, dc: number, count: number, type: string, note?: string) =>
  use(name, { ...action, ...usesOne, dc, ...note && { note }, steps: [save(area, "dex", halved(dice(count, 6), type))] });
/** Burns down once it is lit. */
const light = (text: string, rest = {}) => [use("Light it", { ...rest, ...runs(hour, text) })];
/** Rope and Chain. */
const bound = (escape: string, note: string) => [use("Bind a creature", { ...action, note, steps: [always(target, effect("always"))],
  effect: { ...lasts(manual, `Only the limbs you bound. ${escape}`), variants: [part("Legs bound", { ...lasts(manual, escape), conditions: [{ name: "restrained" }] })] } })];

/** Adventuring gear and explosives. */
export const gear: ItemUses = {
  "named:acid|xphb": [thrown(REPLACES, damage("landed", dice(2, 6), "acid"))],
  "named:alchemist's fire|xphb": [use("Throw", { ...usesOne, dc: "dex", note: REPLACES, steps: [
    save(target, "dex", damage("landed", dice(1, 4), "fire"), effect("landed")), on(["targetTurnStart"], always(affected, damage("always", dice(1, 4), "fire"))),
  ], effect: lasts(manual, "Burns until the fire is put out.") })],
  "named:holy water|xphb": [use("Throw", { ...usesOne, dc: "dex", note: REPLACES, steps: [save(only(creatures(1), "fiend", "undead"), "dex", damage("landed", dice(2, 8), "radiant"))] })],
  "named:antitoxin|xphb": [use("Drink", { ...bonusAction, ...usesOne, ...runs(hour, "Advantage on saves to avoid or end the Poisoned condition.") })],
  "named:ball bearings|xphb": [use("Spill", { ...action, dc: 10, steps: [held, on(["enters"], save(area, "dex", effect("landed", "fallen")))],
    effect: { ...lasts(manual, "A 10-foot square. Saves on entering it for the first time on a turn. Picking them up takes 10 minutes."),
      variants: [part("Fallen", { ...lasts(manual, "Clear on standing."), conditions: [{ name: "prone" }] })] } })],
  "named:caltrops|xphb": [use("Spread", { ...action, dc: 15, steps: [held,
    on(["enters"], save(area, "dex", damage("landed", { flat: { base: 1 } }, "piercing"), effect("landed", "stopped")))],
  effect: { ...lasts(manual, "A 5-foot square. Saves on entering it for the first time on a turn. Picking them up takes 10 minutes."),
    variants: [part("Stopped", { duration: next("target", "start"), ...change(speedLimit(0)) })] } })],
  "named:basic poison|xphb": [use("Coat a weapon", { ...bonusAction, ...usesOne, steps: [held, on(["trigger"], always(target, damage("always", dice(1, 4), "poison")))],
    effect: lasts(minutes(1), "One weapon or up to three pieces of ammunition. Deals its poison once, with Piercing or Slashing damage, and is spent.") })],
  "named:candle|xphb": light("Bright Light 5 feet and Dim Light 5 more.", usesOne),
  "named:torch|xphb": light("Bright Light 20 feet and Dim Light 20 more.", usesOne),
  "named:hooded lantern|xphb": [use("Hood", { ...bonusAction, steps: [held], effect: { ...lasts(manual, "Hood raised: Bright Light 30 feet and Dim Light 30 more."),
    variants: [part("Hood lowered", lasts(manual, "Dim Light 5 feet."))] } })],
  "named:chain|xphb": bound("Escape: action, DC 18 Dexterity (Acrobatics). Burst: action, DC 20 Strength (Athletics).",
    "DC 13 Strength (Athletics), on a creature within 5 feet that is Grappled, Incapacitated or Restrained. Bound legs restrain it."),
  "named:rope|xphb": bound("Escape: action, DC 15 Dexterity (Acrobatics). Burst: DC 20 Strength (Athletics).",
    "DC 10 Dexterity (Sleight of Hand), on a creature that is Grappled, Incapacitated or Restrained. Bound legs restrain it."),
  "named:manacles|xphb": [use("Bind a creature", { ...action, steps: [always(target, effect("always"))],
    note: "DC 13 Dexterity (Sleight of Hand), on a Small or Medium creature within 5 feet that is Grappled, Incapacitated or Restrained.",
    effect: { ...lasts(manual, "Disadvantage on attacks. Escape: action DC 20 Sleight of Hand, or burst DC 25 Athletics. The key unlocks them; Thieves' Tools DC 15 Sleight of Hand picks them."),
      variants: [part("Fixed in place", { conditions: [{ name: "restrained" }] })] } })],
  "named:climber's kit|xphb": [use("Anchor yourself", { ...action, ...runs(manual, "Can't fall or move more than 25 feet from the anchor. A Bonus Action undoes it.") })],
  "named:healer's kit|xphb": [use("Stabilize", { ...action, ...charges(1), note: "On an Unconscious creature at 0 Hit Points.", steps: [always(target, { on: "always", kind: "life", becomes: "stable" })] })],
  "named:hunting trap|xphb": [use("Set the trap", { ...action, dc: 13, steps: [held,
    on(["trigger"], save(target, "dex", damage("landed", dice(1, 4), "piercing"), effect("landed", "stopped"), effect("landed", "tether")))],
  effect: { ...lasts(manual, "Armed until a creature steps on it."), variants: [
    part("Stopped", { duration: next("target", "start"), ...change(speedLimit(0)) }),
    part("Tether", lasts(manual, "Movement limited by the chain, typically 3 feet. Action DC 13 Strength (Athletics) by the victim or a creature in reach; each failure deals 1 Piercing.")),
  ] } })],
  "named:net|xphb": [use("Throw", { dc: "dex", note: "Replaces one attack of the Attack action, at a creature within 15 feet. Huge or larger succeeds automatically.",
    ...forced(target, "dex", { ...lasts(manual, "Action by the target or a creature within 5 feet: DC 10 Strength (Athletics). Destroying the Net (AC 10, 5 HP) also frees it."), conditions: [{ name: "restrained" }] }) })],
  "named:oil|xphb": [
    use("Douse a creature", { ...usesOne, dc: "dex", note: REPLACES, steps: [save(target, "dex", effect("landed")),
      on(["trigger"], always(affected, damage("always", { flat: { base: 5 } }, "fire"), { on: "always", kind: "end" }))], effect: lasts(minutes(1), "Takes 5 extra Fire damage the first time it takes Fire damage before the oil dries.") }),
    use("Pour it out", { ...action, ...usesOne, steps: [held, on(["enters", "targetTurnEnd"], always(area, damage("always", { flat: { base: 5 } }, "fire")))],
      effect: { ...lasts(manual, "A 5-foot square of oil. When it is lit, use Burning in its place."),
        variants: [part("Burning", lasts({ kind: "rounds", count: 2, anchor: "source", boundary: "end" }, "Burns whoever enters it or ends a turn there, once per turn."))] } }),
  ],
  "named:perfume|xphb": [use("Apply", { ...usesOne, ...runs(hour, "Advantage only on Persuasion checks to influence an Indifferent Humanoid within 5 feet of you.") })],

  "named:bomb|xdmg": [burst("Throw", 12, 3, "fire", "A 5-foot-radius Sphere within 60 feet.")],
  "named:dynamite stick|xdmg": [burst("Throw", 12, 3, "force", "A 5-foot-radius Sphere within 60 feet. Each stick bound to it adds 1d6 and 5 feet, up to 10d6 and 20 feet.")],
  "named:fragmentation grenade|xdmg": [burst("Throw", 15, 5, "piercing", "A 20-foot-radius Sphere within 60 feet, or 1,000 feet with a launcher.")],
  "named:smoke grenade|xdmg": [use("Throw", { ...action, ...usesOne, ...runs(minutes(1), "20-foot-radius Sphere is Heavily Obscured. A strong wind disperses it.") })],
  "named:gunpowder (keg)|xdmg": [use("Explode", { ...usesOne, dc: 12, note: "Set on fire. A 10-foot-radius Sphere.", steps: [save(area, "dex", halved(dice(7, 6), "fire"))] })],
  "named:gunpowder (powder horn)|xdmg": [use("Explode", { ...usesOne, dc: 12, note: "Set on fire. A 10-foot-radius Sphere.", steps: [save(area, "dex", halved(dice(3, 6), "fire"))] })],

  "named:keoghtom's ointment|xdmg": [use("Apply a dose", { ...action, ...charges(1), note: "On yourself or a creature within 5 feet.",
    steps: [always(target, heal(plus(2, 8, 2)), { on: "always", kind: "end", conditions: ["poisoned"] })] })],
  "named:periapt of health|xdmg": [use("Heal", { ...action, note: dawn, steps: [always(self, heal(plus(2, 4, 2)))] })],
  "named:bead of force|xdmg": [use("Throw", { ...action, ...usesOne, dc: 15, note: "A 10-foot-radius Sphere within 60 feet. Below, choose whoever failed and is wholly inside: they are trapped, and everyone else is pushed out.",
    steps: [save(area, "dex", damage("landed", dice(5, 4), "force")), always(area, effect("always"))], effect: lasts(minutes(1), "Trapped. Nothing but air passes the wall. A Utilize action rolls the sphere at half Speed.") })],
  "named:bag of beans|xdmg": [
    use("Dump the beans", { ...charges(1), dc: 15, note: "A 10-foot-radius Sphere, you included. Take each further bean dumped with it off by hand.", steps: [save(area, "dex", halved(dice(5, 4), "force"))] }),
    use("Plant a bean", { ...charges(1), note: "In dirt or sand, then watered.", ...runs(minutes(1), "Roll the table when this ends.") }),
    use("Eat a bad toadstool", { dc: 15, note: "On an odd roll.", ...forced(target, "con", { duration: hour, conditions: [{ name: "poisoned" }] }, damage("landed", dice(5, 6), "poison")) }),
    use("Eat a good toadstool", { note: "On an even roll.", steps: [always(target, { on: "always", kind: "tempHp", amount: dice(5, 6) }, effect("always"))], effect: { duration: hour, losesTempHp: true, ...remind("Its Temporary Hit Points go when this ends.") } }),
  ],
  "named:dust of disappearance|xdmg": [use("Throw", { ...action, ...usesOne, note: "You and all within 10 feet. Roll 2d4 once for the minutes it lasts.", steps: [always(area, effect("always"))],
    effect: { ...lasts(manual, "Ends for a creature after it makes an attack roll, deals damage or casts a spell."), conditions: [{ name: "invisible" }] } })],
  "named:dust of dryness|xdmg": [use("Sprinkle on an Elemental", { ...action, ...charges(1), dc: 13, note: "On one within 5 feet that is mostly water.",
    steps: [save(only(creatures(1), "elemental"), "con", halved(dice(10, 6), "necrotic"))] })],
  "named:dust of sneezing and choking|xdmg": [use("Throw", { ...action, ...usesOne, dc: 15, note: "You and all within 30 feet. Constructs, Elementals, Oozes, Plants and Undead succeed automatically.",
    ...forced(area, "con", { ...lasts(manual, "Suffocating. Lesser Restoration also ends this."), conditions: [{ name: "incapacitated" }],
      saves: [{ ability: "con", anchor: "target", boundary: "end", dc: { kind: "sourceDC" }, onSuccess: "endRecipient", onFailure: "continue" }] }) })],
};
