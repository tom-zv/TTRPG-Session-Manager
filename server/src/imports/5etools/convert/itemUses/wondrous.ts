import { rollBonus, ac, change, defend, grappleEndings, manual, minutes, next, remind, repeat, WEAPON_DAMAGE, whileConcentrating, scaleSpeed, grantSpeed } from "../effectRules.js";
import type { ItemUse } from "shared/domain/dnd5e/itemUse.js";
import { affected, always, area, attack, creatures, damage, dice, effect, halved, heal, held, on, only, save, self } from "../spellRule.js";
import { action, asSpell, bonusAction, charges, dawn, day, forced, hour, lasts, part, plus, runs, target, use, usesOne, type ItemUses } from "./shared.js";

const xray = lasts(minutes(1), "See through solid objects within 30 feet: up to 1 foot of stone, 1 inch of common metal or 3 feet of wood or dirt. Thicker material or a thin sheet of lead blocks it.");
const frightened = { duration: minutes(1), conditions: [{ name: "frightened" as const }], ...repeat("wis") };
const blinded = { duration: minutes(1), conditions: [{ name: "blinded" as const }], ...repeat("con") };
const immune = part("Immune", lasts(day, "The same effect can't touch it again."));

const compulsion = [use("Elemental Compulsion", { ...action, dc: 18, note: "An Elemental within 60 feet.", ...forced(only(creatures(1), "elemental"), "wis",
  { ...lasts(next("source", "start"), "You choose its movement and its action on its next turn."), conditions: [{ name: "charmed" }] }) })];
const carpet = (speed: number, load: number) => [use("Fly", { ...action, ...runs(manual, `Fly Speed ${speed} feet up to ${load} pounds, halved up to ${load * 2} pounds. Obeys directions while you are within 30 feet.`) })];
const protection = ["aberrations", "beasts", "celestials", "constructs", "dragons", "elementals", "fey", "fiends", "giants", "humanoids", "monstrosities", "oozes", "plants", "undead"];
const token = (name: string, minutesLong: number, text: string) => [use(name, { ...action, ...usesOne, ...runs(minutes(minutesLong), text) })];
/** Both have the same shape, for those a talisman burns and those its fissure takes. */
const talisman = (dc: number, type: string, foes: readonly string[] | undefined, note: string): ItemUse[] => {
  const touched = foes ? only(creatures(1), ...foes) : target, burn = always(touched, damage("always", dice(8, 6), type));
  return [
    use("Fissure", { ...action, ...charges(1), dc, note, steps: [save(target, "dex", { on: "landed", kind: "life", becomes: "dead" }, damage("resisted", dice(4, 6), "psychic"))] }),
    use("Searing touch", { note: `${foes ? "" : "Not for a Fiend or an Undead. "}Choose it again below when it keeps hold of the talisman.`, steps: [burn, always(touched, effect("always")), on(["targetTurnEnd"], always(affected, damage("always", dice(8, 6), type)))], effect: lasts(manual, "Burns again at the end of each of its turns while it holds or carries the talisman.") }),
  ];
};

const rings: ItemUses = {
  "named:ring of elemental command (air)|xdmg": compulsion, "named:ring of elemental command (earth)|xdmg": compulsion,
  "named:ring of elemental command (fire)|xdmg": compulsion, "named:ring of elemental command (water)|xdmg": compulsion,
  "named:ring of invisibility|xdmg": [use("Turn invisible", { ...action, steps: [held], effect: { ...lasts(manual, "Ends when the ring comes off or by a Bonus Action."), conditions: [{ name: "invisible" }] } })],
  "named:ring of shooting stars|xdmg": [
    use("Shooting Stars", { ...action, ...charges(1), dc: 15, note: "A 15-foot Cube within 60 feet. Up to 3 charges, each for its own mote.", steps: [save(area, "dex", halved(dice(5, 4), "radiant"))] }),
    use("Lightning Spheres", { ...action, ...charges(2), concentration: true, dc: 15, steps: [held, on(["trigger"], { targets: target, test: { kind: "save", ability: "dex" }, results: [] })],
      effect: lasts(minutes(1), "A sphere discharges at the first creature other than you within 5 feet without Total Cover: Lightning damage, half on a success. 1 to 4 spheres created: 4d12, 5d4, 2d6 or 2d4.") }),
  ],
  "named:ring of the ram|xdmg": [1, 2, 3].map(count => use(count === 1 ? "Ram" : `Ram with ${count} charges`, { ...action, ...charges(count), attack: 7,
    note: `Within 60 feet, and pushes ${5 * count} feet.`, steps: [attack("ranged", damage("landed", dice(2 * count, 10), "force"))] })),
  "named:ring of x-ray vision|xdmg": [use("X-ray vision", { ...action, note: "Again before a Long Rest: DC 15 Constitution save or 1 Exhaustion level.", steps: [held], effect: xray })],
};

/** Armor Class for a moment, from something worn or sounded. */
const guards: ItemUses = {
  "named:medal of the horizonback|crcotn": [use("Turn aside", { timing: "reaction", note: "As an attack is about to hit you, if you wear the medal and see the attacker. The medal is nonmagical afterwards.",
    steps: [held], effect: { duration: next("source", "start"), ...change(ac(5)), ...remind("The triggering attack counts too.") } })],
  "named:war horn of valor|bgg": [use("Invoke the rune", { ...bonusAction, note: `You and those you choose within 30 feet. Blowing the horn also ends Frightened on you. ${dawn}`,
    steps: [always(self, { on: "always", kind: "end", conditions: ["frightened"] }, effect("always")), always(area, effect("always", "others"))],
    effect: { ...lasts(next("source", "start"), "Advantage on saves against Frightened."), ...change(ac(1)), variants: [part("Others", { reminders: [] })] } })],
};

const rodsAndWands: ItemUses = {
  "named:rod of alertness|xdmg": [use("Protective Aura", { ...action, note: `You and your allies in its light. ${dawn}`, steps: [always(self, effect("always"))],
    effect: { ...lasts(minutes(10), "In its 60-foot Bright Light, you and allies sense Invisible creatures. Ends if a Magic action pulls the rod out."), ...change(ac(1, { reach: 60 }), rollBonus("save", 1, { reach: 60 })) } })],
  "named:rod of lordly might|xdmg": [
    use("Press a button", { ...bonusAction, ...runs(manual, "Record the form until the button or another is pushed. The pole reverts above 4,000 pounds or without solid anchoring.") }),
    use("Drain Life", { dc: 17, note: `After a melee hit with it. On a failed save, choose yourself below to regain half the damage. ${dawn}`, steps: [save(target, "con", damage("landed", dice(4, 6), "necrotic")), always(target, heal("byHand"))] }),
    use("Paralyze", { dc: 17, note: `After a melee hit with it. ${dawn}`, ...forced(target, "con", { duration: minutes(1), conditions: [{ name: "paralyzed" }], ...repeat("con") }) }),
    use("Terrify", { ...action, dc: 17, note: `Each creature you see within 30 feet. ${dawn}`, ...forced(area, "wis", frightened) }),
  ],
  "named:rod of rulership|xdmg": [use("Rule", { ...action, dc: 15, note: `Those you choose within 120 feet. ${dawn}`, ...forced(area, "wis", {
    ...lasts(minutes(480), "Regards you as its trusted leader. Ends for a target harmed by you or your allies or ordered against its nature."), conditions: [{ name: "charmed" }] }) })],
  "named:rod of security|xdmg": [use("Take refuge", { ...action, note: "You and up to 199 willing creatures. Once in 10 days.", steps: [always(area, effect("always"))],
    effect: lasts(manual, "In a demiplane, up to 200 days divided by the creatures present, rounded down. A Magic action returns everyone early. Each hour heals like 1 Hit Point Die.") })],
  "named:tentacle rod|xdmg": [use("Tentacles", { ...action, attack: 9, dc: 15, note: "The save is only for a target that all three hit.", steps: [
    { targets: { ...creatures(3), repeat: true }, test: { kind: "attack", reach: "melee" }, results: [damage("landed", dice(1, 6), "psychic")] },
    save(target, "dex", effect("landed")),
    on(["targetTurnStart"], always(affected, damage("always", dice(3, 6), "psychic"))),
  ], effect: { ...lasts(manual, "End on release, wielder incapacitation or beyond 15 feet."), conditions: [{ name: "restrained" }], ...repeat("dex"), endsWhen: grappleEndings } })],
  "named:wand of enemy detection|xdmg": [use("Detect enemies", { ...action, ...charges(1), ...runs(minutes(1),
    "Direction, not distance, of the nearest Hostile creature within 60 feet, even Invisible, ethereal, disguised or hidden. Ends if you stop holding the wand.") })],
  "named:wand of paralysis|xdmg": [use("Paralyze", { ...action, ...charges(1), dc: 15, note: "One creature you see within 60 feet.", ...forced(target, "con", { duration: minutes(1), conditions: [{ name: "paralyzed" }], ...repeat("con") }) })],
  "named:wand of wonder|xdmg": [
    use("On you", { ...action, ...charges(1), note: "By the table. On 31-35 you take 1d6 Psychic damage and nothing more.", steps: [held], effect: { ...asSpell("Enlarge/Reduce", {}, "reduce"),
      variants: [part("Stunned", { ...lasts(next("source", "start"), "21-25."), conditions: [{ name: "stunned" }], changes: [] })] } }),
    use("At the point", { ...action, ...charges(1), note: "By the table.", steps: [held], effect: { ...lasts(minutes(1), "36-40: rain, Lightly Obscured."), variants: [
      part("Butterflies", lasts(minutes(10), "41-45: Heavily Obscured.")),
      part("Creature", lasts(hour, "Not under your control. d4: 1 Rhinoceros, 2 Elephant, 3-4 Rat. Remove at 0 Hit Points.")),
      part("Grass", lasts(minutes(1), "61-64: the grass is overgrown.")),
    ] } }),
    use("On the nearest creature", { ...action, ...charges(1), note: "By the table. Whoever is nearest to the point.", steps: [always(target, effect("always"))], effect: {
      ...asSpell("Enlarge/Reduce", {}, "enlarge"), variants: [part("Leaves", { ...lasts(day, "Leaves grow from it. End if picked."), changes: [] })] } }),
    use("Blinding flash", { ...action, ...charges(1), dc: 15, note: "78-82: each creature within 30 feet of you.", ...forced(area, "con", blinded) }),
    use("Turn to stone", { ...action, ...charges(1), dc: 15, note: "98-00: the creature nearest to the point.", steps: [save(target, "con", effect("landed")),
      on(["targetTurnEnd"], save(affected, "con", { on: "landed", kind: "end" }, effect("landed", "petrified"), { on: "resisted", kind: "end" }))], effect: {
      ...lasts(manual, "Saves at the end of its next turn."), conditions: [{ name: "restrained" }],
      variants: [part("Petrified", { conditions: [{ name: "petrified" }], ...remind("Petrified until Greater Restoration or similar magic frees it.") })] } }),
  ],
};

const worn: ItemUses = {
  "named:animated shield|xdmg": [use("Animate", { ...bonusAction, steps: [held], effect: { ...lasts(minutes(1), "Shield hovers and protects you with your hands free. A Bonus Action ends it."), endsWhen: grappleEndings } })],
  "named:armor of invulnerability|xdmg": [use("Metal Shell", { ...action, note: dawn, steps: [held], effect: { ...lasts(minutes(10), "Ends when you take the armor off."), ...defend({ immune: WEAPON_DAMAGE }) } })],
  "named:boots of speed|xdmg": [use("Click the heels", { ...bonusAction, steps: [held], effect: { ...change(scaleSpeed(2)), ...lasts(manual, "Opportunity Attacks against you have Disadvantage. Click your heels again to end it. Deduct the time used from ten minutes per Long Rest.") } })],
  "named:cap of water breathing|xdmg": [use("Air bubble", { ...action, ...runs(manual, "Breathe underwater. End when removed or out of water.") })],
  "named:cloak of invisibility|xdmg": [use("Raise the hood", { ...action, ...charges(1), steps: [held], effect: { ...lasts(hour, "End on lowering hood or removing cloak."), conditions: [{ name: "invisible" }] } })],
  "named:cloak of the bat|xdmg": [use("Fly", { steps: [held], effect: { ...lasts(manual, "Grip the edges in Dim Light or Darkness."), ...change(grantSpeed("fly", 40)) } })],
  "named:helm of brilliance|xdmg": [use("Fire Opal Flames", { ...action, note: "While the helm has a fire opal.", ...runs(manual,
    "The blazing weapon sheds Bright Light 10 feet and Dim Light 10 feet more. End with a Bonus Action or by dropping or stowing it.") })],
  "named:robe of eyes|xdmg": [
    use("Light on the robe", { dc: 11, note: "When Light is cast on it.", steps: [always(self, effect("always"))], effect: blinded }),
    use("Daylight near the robe", { dc: 15, note: "When Daylight is cast within 5 feet.", steps: [always(self, effect("always"))], effect: blinded }),
  ],
  "named:robe of scintillating colors|xdmg": [use("Dazzle", { ...action, ...charges(1), dc: 15, note: "Those in the Bright Light, 30 feet, that see you save.", steps: [held, save(area, "wis", effect("landed", "stunned"))],
    effect: { ...lasts(next("source", "end"), "Creatures that can see you attack you with Disadvantage."), variants: [part("Stunned", { conditions: [{ name: "stunned" }], ...remind("Ends with the robe's display.") })] } })],
  "named:robe of stars|xdmg": [use("Astral travel", { ...action, ...runs(manual, "On the Astral Plane. A Magic action returns you to the space you left, or the nearest free one.") })],
  "named:shield of the cavalier|xdmg": [
    use("Forceful Bash", { attack: "str", note: "One attack of the Attack action. Add your Strength modifier to the damage. Pushes 10 feet. One of your size or smaller can also be knocked down: choose it again below.",
      steps: [attack("melee", damage("landed", plus(2, 6, 2), "force")), always(target, effect("always"))], effect: { ...lasts(manual, "Clear on standing."), conditions: [{ name: "prone" }] } }),
    use("Protective Field", { timing: "reaction", concentration: true, note: `When you or an ally within 5 feet is attacked or saves against an area. ${dawn}`, ...runs(minutes(1),
      "Immobile 5-foot Emanation: the triggering attack or effect does nothing inside. Nothing passes in or out, and no damage crosses either way.") }),
  ],
  "named:winged boots|xdmg": [use("Fly", { ...action, ...charges(1), steps: [held], effect: { duration: hour, ...change(grantSpeed("fly", 30)), afterwards: "Whoever is in the air descends 30 feet each round until they land." } })],
  "named:wings of flying|xdmg": [use("Fly", { ...action, steps: [held], effect: { ...lasts(hour, "A Magic action ends it."), ...change(grantSpeed("fly", 60)), afterwards: "You fall if you are aloft. Roll 1d12 for the hours before the wings can be used again." } })],
};

const artifacts: ItemUses = {
  "named:book of exalted deeds|xdmg": [use("Halo", { ...bonusAction, note: "After its 80 hours of study.", ...runs(manual,
    "Bright Light 10 feet and Dim Light 10 feet more. Advantage on Persuasion. Fiends and Undead in the Bright Light attack you with Disadvantage. A Bonus Action dismisses or restores it.") })],
  "named:book of vile darkness|xdmg": [use("Vile Speech", { ...action, note: "Everyone within 15 feet but Fiends and Undead.", steps: [always(self, damage("always", dice(1, 12), "psychic")), always(area, damage("always", dice(3, 6), "psychic"))] })],
  "named:demonomicon of iggwilv|xdmg": [use("Containment", { ...action, dc: 20, note: `A Fiend you see inside a Magic Circle, with Disadvantage. ${dawn}`,
    ...forced(only(creatures(1), "fiend"), "cha", lasts(manual, "Trapped in the book. After a Long Rest on the same plane, one trapped Fiend may try to possess you: DC 20 Charisma. Success bars that Fiend for seven days.")) })],
  "named:eye of vecna|xdmg": [use("X-ray vision", { ...action, steps: [held], effect: xray })],
  "named:hand of vecna|xdmg": [use("Hand compulsion", { dc: 18, note: "Each time you cast a spell from the hand.", steps: [save(self, "wis", effect("landed"))],
    effect: { ...lasts(minutes(480), "Suggestion without Concentration, demanding an evil act. Ends on completion, or if the source's side harms you."), conditions: [{ name: "charmed" }] } })],
  "named:orb of dragonkind|xdmg": [
    use("Peer into the orb", { ...action, dc: 15, steps: [save(self, "cha", effect("landed"), effect("resisted", "in-control"))], effect: {
      ...lasts(manual, "You cannot voluntarily end attunement. End the charm when attunement ends."), conditions: [{ name: "charmed" }],
      variants: [part("In control", { ...lasts(manual, "You control the orb until your attunement ends, allowing its spells and Call Dragons."), conditions: [] })] } }),
    use("The orb's Suggestion", { dc: 18, note: "While you are Charmed by it.", steps: [save(self, "wis", effect("landed"))], effect: {
      ...lasts(minutes(480), "End on completion, harm from the orb or its allies, or loss of the orb's concentration."), conditions: [{ name: "charmed" }] } }),
    use("Call Dragons", { ...action, note: "Once in an hour.", ...runs(manual, "Nondeity chromatic dragons within 40 miles must come by the most direct route.") }),
  ],
  "named:talisman of pure good|xdmg": talisman(20, "radiant", ["fiend", "undead"], "One on the ground you see within 120 feet. A Fiend or an Undead has Disadvantage."),
  "named:talisman of ultimate evil|xdmg": talisman(20, "necrotic", undefined, "One on the ground you see within 120 feet. A Celestial has Disadvantage."),
};

const others: ItemUses = {
  "named:apparatus of kwalish|xdmg": [
    use("Claws, strike", { ...action, attack: 8, note: "Lever 5 up, both claws extended.", steps: [{ targets: { ...creatures(2), repeat: true }, test: { kind: "attack", reach: "melee" }, results: [damage("landed", dice(2, 6), "bludgeoning")] }] }),
    use("Claws, seize", { ...action, attack: 8, note: "Lever 5 down, both claws extended.", steps: [{ targets: creatures(2), test: { kind: "attack", reach: "melee" }, results: [effect("landed")] }],
      effect: { ...lasts(manual, "Grappled until released. Escape DC 15."), conditions: [{ name: "grappled" }] } }),
  ],
  "named:broom of flying|xdmg": [use("Hover", { ...action, steps: [held], effect: { ...lasts(manual, "Ends when you land or dismount."), ...change({ ...grantSpeed("fly", 50), when: "carrying up to 200 lb" }, { ...grantSpeed("fly", 30), when: "over 200 lb and up to 400 lb" }) } })],
  "named:candle of invocation|xdmg": [use("Light it", { ...action, ...runs(manual, "Dim Light 30 feet. In it you have Advantage on D20 Tests, and a Cleric or Druid casts prepared level 1 spells without slots. Deduct lit minutes from four hours.") }),
    use("Gate", { ...action, ...usesOne, concentration: true, note: "Casts Gate when it is first lit, and destroys the candle. The GM chooses or rolls the Outer Plane.", steps: [held], effect: asSpell("Gate", {}) })],
  "named:carpet of flying, 3 ft. × 5 ft.|xdmg": carpet(80, 200), "named:carpet of flying, 4 ft. × 6 ft.|xdmg": carpet(60, 400),
  "named:carpet of flying, 5 ft. × 7 ft.|xdmg": carpet(40, 600), "named:carpet of flying, 6 ft. × 9 ft.|xdmg": carpet(30, 800),
  "named:crystal ball of true seeing|xdmg": [use("See through the sensor", { note: "With a running Scrying.", steps: [held], effect: { ...lasts(minutes(10), "Truesight 120 feet centred on the sensor. Ends with Scrying."), ...whileConcentrating() } })],
  "named:daern's instant fortress|xdmg": [use("Raise the tower", { ...action, note: "Pushes everyone out of its 20-foot square.", ...runs(manual, "Tower until the command word is repeated while it is empty. Damage stays on the statuette.") })],
  "named:decanter of endless water|xdmg": [use("Geyser", { ...action, dc: 13, note: "One creature in a Line 30 feet long and 1 foot wide. The water pours until the start of your next turn.",
    ...forced(target, "str", { ...lasts(manual, "Clear on standing."), conditions: [{ name: "prone" }] }, damage("landed", dice(1, 4), "bludgeoning")) })],
  "named:deck of illusions|xdmg": [use("Throw a card", { ...action, ...charges(1), note: "Within 30 feet, by the table.", ...runs(manual, "End when card moves or illusion is dispelled. A Magic action moves the illusion within 30 feet of its card.") })],
  "named:deck of many things|xdmg": [use("Draw a card", { note: "For a card that stays on whoever drew it. The others are done at once.", steps: [always(target, effect("always"))], effect: {
    ...lasts(manual, "Comet: choose a foe at your next combat. If you reduce it to 0 Hit Points in that combat, even without killing it, gain one year of Advantage on Death Saving Throws."), variants: [
      part("Donjon", lasts(manual, "Out of play, entombed until rescued.")),
      part("Euryale", lasts(manual, "Subtract two from saves until divine or Fates intervention.")),
      part("Fates", lasts(manual, "One unused reversal until spent or death.")),
      part("Flames", { ...lasts(manual, "Enmity with a devil until you or it dies."), endsWhen: ["sourceDead"] }),
      part("Fool", lasts(minutes(4320), "Disadvantage on D20 Tests.")),
      part("Jester", lasts(minutes(4320), "Advantage on D20 Tests, unless you draw two more cards.")),
      part("Knight", lasts(manual, "A loyal companion until death.")),
      part("Rogue", lasts(manual, "A hidden enemy, until a Wish or divine intervention.")),
      part("Skull", lasts(manual, "The avatar attacks only you. An ally damaging it summons one for that ally, once per creature. Each attacks only its own duelist and leaves at 0 Hit Points or that duelist's death.")),
      part("Void", lasts(manual, "Body inert and draws no more cards. Wish only reveals where the soul is held.")),
    ] } })],
  "named:dimensional shackles|xdmg": [use("Shackle", { ...action, note: "An Incapacitated creature, Small to Large.", steps: [always(target, effect("always"))],
    effect: lasts(manual, "No teleporting or other extradimensional movement; portals still work. Removed by you or your designees, or a DC 30 Strength (Athletics) check once every 30 days.") })],
  "named:driftglobe|xdmg": [use("Hover", { ...action, ...runs(manual, "Follows to stay within 60 feet of you until grasped. If it can't move, it sinks to the ground and goes dark.") })],
  "named:eversmoking bottle|xdmg": [use("Open or close", { ...action, steps: [held], effect: { ...lasts(manual, "Open: Heavily Obscured 60-foot Emanation, growing 10 feet each minute open to 120 feet."),
    variants: [part("Closed", lasts(minutes(10), "The cloud stays in place until it disperses, or for 1 minute in a strong wind."))] } })],
  "named:gem of brightness|xdmg": [
    use("Light", { ...action, ...runs(manual, "Bright Light 30 feet and Dim Light 30 more. Ends by a Bonus Action or another function.") }),
    use("Beam", { ...action, ...charges(1), dc: 15, note: "One creature you see within 60 feet.", ...forced(target, "con", blinded) }),
    use("Flare", { ...action, ...charges(5), dc: 15, note: "A 30-foot Cone.", ...forced(area, "con", blinded) }),
  ],
  "named:gem of seeing|xdmg": [use("Peer through", { ...action, ...charges(1), ...runs(minutes(10), "Truesight 120 feet only while you peer through the gem.") })],
  "named:hat of many spells|xdmg": [use("Mishap", { note: "By the table, after a failed check.", steps: [held], effect: { ...lasts(minutes(1), "A swarm of butterflies. Track its location."), variants: [
    part("Stunned", { ...lasts(next("source", "end"), "Your cast failed."), conditions: [{ name: "stunned" }] }),
    part("Sickness", { ...lasts(hour, "For 1 hour, even without the hat."), conditions: [{ name: "poisoned" }] }),
    part("Stone", { ...lasts(next("source", "end"), "Your cast failed."), conditions: [{ name: "petrified" }] }),
    part("Creature", lasts(hour, "Not under your control; it acts as it normally would. Remove at 0 Hit Points.")),
    part("Portal", lasts(next("source", "end"), "Record destination and location.")),
    part("Item", lasts(hour, "Remove if consumed or destroyed.")),
  ] } })],
  "named:horn of blasting|xdmg": [use("Blow", { ...action, dc: 15, note: "A 30-foot Cone. 20 percent: the horn explodes and deals 10d6 Force damage to you.",
    ...forced(area, "con", { duration: minutes(1), conditions: [{ name: "deafened" }] }, halved(dice(5, 8), "thunder")) })],
  "named:instrument of scribing|xdmg": [use("Write a message", { ...action, ...charges(1), steps: [],
    note: "While you play it, on a nonmagical surface you see within 30 feet: up to six words, or 13 that can glow for a Bard. Gone after 24 hours or by Dispel Magic." })],
  "named:iron bands of bilarro|xdmg": [use("Throw", { ...action, attack: "dex", note: `A Huge or smaller creature within 60 feet. ${dawn}`, steps: [attack("ranged", effect("landed"))],
    effect: { ...lasts(manual, "Restrained until you release it or an action with DC 20 Strength (Athletics) breaks the bands. Whoever fails can't try again for 24 hours."), conditions: [{ name: "restrained" }] } })],
  "named:iron flask|xdmg": [
    use("Trap", { ...action, dc: 17, note: "One from another plane within 60 feet, with Advantage if this flask held it before.", ...forced(target, "wis", lasts(manual, "In the flask until released.")) }),
    use("Release", { ...action, steps: [always(target, effect("always"))], effect: lasts(hour, "Obeys you for 1 hour. Without orders, or ordered into likely death or imprisonment, it only defends itself.") }),
  ],
  "named:lantern of revealing|xdmg": [use("Light it", { ...runs(minutes(360), "Bright Light 30 feet reveals Invisible creatures and objects. Lowering the hood leaves Dim Light 5 feet, which reveals nothing.") })],
  "named:mirror of life trapping|xdmg": [use("Activate", { ...action, dc: 15, steps: [held, on(["trigger"], save(area, "cha", effect("landed", "trapped")))], effect: {
    ...lasts(manual, "Until the command word is repeated, a creature other than you seeing its reflection within 30 feet saves (Advantage if it knows the mirror; Constructs succeed)."),
    variants: [part("Trapped", lasts(manual, "Held in a cell until freed, the mirror shatters or planar travel escapes it. A thirteenth capture frees one at random."))] } })],
  "named:pipes of haunting|xdmg": [use("Play", { ...action, ...charges(1), dc: 15, note: "Those you choose within 30 feet.", steps: [save(area, "wis", effect("landed"), effect("resisted", "immune"))],
    effect: { ...frightened, variants: [{ ...immune, rules: { ...immune.rules, conditions: [], saves: [] } }] } })],
  "named:quaal's feather token, anchor|xdmg": token("Moor a vessel", 1440, "The vessel can't be moved. Touching the token to it again ends the effect and the token disappears."),
  "named:quaal's feather token, fan|xdmg": token("Toss", 480, "One ship gains 5 miles per hour until expiry or Magic action dismissal."),
  "named:quaal's feather token, swan boat|xdmg": token("Launch", 1440, "A swan boat until dismissed by a Magic action."),
  "named:quaal's feather token, whip|xdmg": [use("Throw", { ...action, ...usesOne, attack: 9, steps: [held, on(["bonusAction"], attack("melee", damage("landed", plus(1, 6, 5), "force")))],
    effect: { ...lasts(hour, "A Bonus Action moves it 20 feet and attacks within 10 feet of it. A Magic action dismisses it."), endsWhen: grappleEndings } })],
  "named:rival coin|xdmg": [
    use("Heads", { ...action, ...charges(1), dc: 13, note: "One creature you see within 60 feet.", ...forced(target, "wis", lasts(next("target", "end"), "Disadvantage on its next attack. Remove when spent."), halved(dice(2, 4), "psychic")) }),
    use("Tails", { ...action, ...charges(1), steps: [always(self, damage("always", dice(1, 4), "psychic"))] }),
  ],
  "named:rope of entanglement|xdmg": [use("Entangle", { ...action, dc: 15, note: "One creature you see within 20 feet.", ...forced(target, "dex", {
    ...lasts(manual, "Escape: action, DC 15 Strength (Athletics) or Dexterity (Acrobatics). Release by letting go or with a Bonus Action."), conditions: [{ name: "restrained" }] }) })],
  ...Object.fromEntries(protection.map(kind => [`named:scroll of protection (${kind})|xdmg`, [use("Read", { ...action, ...usesOne, ...runs(minutes(5),
    `${kind.charAt(0).toUpperCase() + kind.slice(1)} can't enter or affect anything inside the 5-foot Emanation. Ends if your movement would put one inside. A creature within 5 feet can use a Magic action: a DC 15 Charisma save ignores the ward.`) })]])),
  "named:sphere of annihilation|xdmg": [use("Control", { ...action, dc: 19, note: "DC 25 Intelligence (Arcana), within 60 feet. On a failure the sphere moves 10 feet toward you.", steps: [held,
    on(["bonusAction", "enters"], save(area, "dex", damage("landed", dice(8, 10), "force")))], effect: lasts(next("source", "start"), "A Bonus Action moves it 5 feet for each point of Intelligence modifier. Whoever drops to 0 is obliterated.") })],
};

/** What an item adds to a hit or to damage for a price, each time. */
const extras: ItemUses = {
  "named:blood amulet|au": [use("Blood Price", { ...charges(1), dc: 15, note: "When you deal damage to a creature. On a failed save it gains 1 Exhaustion level: set that on the board.",
    steps: [save(target, "con", damage("always", dice(2, 10), "necrotic"))] })],
  "named:blood fury tattoo|tce": [
    use("Bloodthirsty Strike", { ...charges(1), note: "After a weapon hit. You regain as many Hit Points as the necrotic damage dealt: enter that as your healing.",
      steps: [always(target, damage("always", dice(4, 6), "necrotic")), always(self, heal("byHand"))] }),
    use("Retaliate", { timing: "reaction", ...charges(1), note: "When a creature you see damages you: make a melee attack against it, with Advantage.", steps: [] }),
  ],
  // The die is the character's own, and an item's price cannot take it: a use for each size.
  "named:crown of the wrath bringer|bgg": [6, 8, 10, 12].map(sides => use(`Wrath with a d${sides}`,
    { note: "After you hit with an attack roll. Spend that Hit Die on your sheet.", steps: [always(target, damage("always", dice(1, sides), "psychic"))] })),
  "named:fulminating treatise|tce": [
    use("Fulminate", { timing: "reaction", ...charges(1), note: "When one creature you see takes damage from your Evocation spell.",
      steps: [always(target, damage("always", dice(2, 6), "force"), { on: "always", kind: "effect", if: "it is Large or smaller" })],
      effect: { ...lasts(manual, "Clear on standing."), conditions: [{ name: "prone" }] } }),
    use("Swap a prepared spell", { ...charges(1), steps: [], note: "After 1 minute of study: replace a prepared Wizard spell with an Evocation spell from the book." }),
  ],
  "named:gauntlets of rage|coa": [
    use("Fury", { note: "It starts by itself after a melee weapon attack. Once until a Short or Long Rest.",
      steps: [held, on(["trigger"], always(self, heal(dice(2, 8))))],
      effect: { ...lasts(minutes(1), "Can't cast spells or speak. Each time you deal damage, regain Hit Points; you may then also remove a condition from yourself or end this fury."),
        ...defend({ conditionImmune: ["charmed", "frightened"] }) } }),
    // No item's price takes a spell slot, and no item's dice grow with one.
    use("Fury Strike", { note: "While furious, spend a spell slot on your sheet before a melee attack. On a hit it deals 1d6 for each level of the slot: enter the total.",
      steps: [always(target, damage("always", dice(1, 6), "necrotic"))] }),
  ],
  "named:hunter's coat|egw": [use("Hunter's Bite", { ...charges(1), note: "After you hit a creature that doesn't have all its Hit Points.", steps: [always(target, damage("always", dice(1, 10), "necrotic"))] })],
  // One more die of whatever weapon is used, so there is no amount to name here.
  "named:obviator's lenses|ai": [use("Focus the lenses", { steps: [],
    note: `From rank 4: Advantage on one weapon attack roll. If it hits, roll one more weapon damage die and add it to that attack's damage. ${dawn}` })],
  "named:rogue card|bmt": [use("Rogue's Strike", { note: `After a weapon hit, while you hold the card. ${dawn}`, steps: [always(target, damage("always", dice(6, 6), "force"))] })],
};

/** Everything that is not a potion, a poison, gear or a weapon. */
export const wondrous: ItemUses = { ...rings, ...guards, ...rodsAndWands, ...worn, ...artifacts, ...others, ...extras };
