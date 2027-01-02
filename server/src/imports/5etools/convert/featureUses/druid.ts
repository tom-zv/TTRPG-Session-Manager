import { change, defend, extra, minutes, remind, WEAPON_DAMAGE, grantSpeed } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import { anySlot, LEVEL, one, spend, type ClassUses } from "./shared.js";

type DruidEffect = NonNullable<FeatureUse["effect"]>;
const wildShape = (amount: number) => ({ cost: { pool: "wild-shape", amount } });
const onSelf: UseStep = { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] };

// ── Circle of the Sea ──
/** The spray strikes one creature. Its first strike belongs to the use itself. */
const spray = (later: "bonusAction" | "trigger"): UseStep => ({ when: ["cast", later], targets: one, test: { kind: "save", ability: "con" },
  results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { printed: true } }] });
const PUSH = "One creature you see in the spray saves at once, if you like. Large or smaller, it is also pushed up to 15 feet on a failure. End an earlier spray.";
const STORMBORN = defend({ resist: ["cold", "lightning", "thunder"] }, grantSpeed("fly", "walk"));
const seaEffect = (text: string, more: Pick<DruidEffect, "changes"> = {}): DruidEffect =>
  ({ duration: minutes(10), ...more, endsWhen: ["sourceIncapacitated"], ...remind(text) });
const GIFT = "10-foot spray. On later turns the bearer's Bonus Action strikes a creature it sees in its spray.";

// ── Circle of the Stars ──
type Sign = "archer" | "chalice" | "dragon";
const LIGHT = "Bright Light for 10 feet and Dim Light for 10 more.";
const SIGNS: Record<Sign, { name: string; text: string; step?: (first: boolean) => UseStep }> = {
  archer: { name: "Archer", text: `${LIGHT} On later turns a Bonus Action shoots again, within 60 feet.`,
    step: first => ({ when: first ? ["cast", "bonusAction"] : ["bonusAction"], targets: one, test: { kind: "attack", reach: "ranged" },
      results: [{ on: "landed", kind: "damage", damageTypes: ["radiant"], amount: { printed: true } }] }) },
  chalice: { name: "Chalice", text: `${LIGHT} Whenever your spell cast with a slot restores Hit Points, you or another creature within 30 feet can regain more.`,
    step: () => ({ when: ["trigger"], targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }) },
  dragon: { name: "Dragon", text: `${LIGHT} Intelligence and Wisdom checks and Constitution saves for Concentration: a 9 or lower on the d20 counts as a 10.` },
};
/** The three forms and the change between them, before Full of Stars or with it. Only the older form names death as its end. */
const endOfStars = (older: boolean): Pick<DruidEffect, "endsWhen"> => ({ endsWhen: older ? ["sourceIncapacitated", "sourceDead"] : ["sourceIncapacitated"] });
const starForms = (older: boolean, full: boolean): FeatureUse[] => (Object.keys(SIGNS) as Sign[]).map(sign => {
  const { name, text, step } = SIGNS[sign];
  return {
    key: `star-${sign}${full ? "-14" : ""}`, name: `Starry Form: ${name}`, timing: "bonus action", ...wildShape(1), ...(full && { replaces: `star-${sign}` }), single: "starry-form",
    ...(sign === "archer" && { note: "The first arrow flies at once, at one creature within 60 feet." }),
    steps: [onSelf, ...step ? [step(true)] : []],
    effect: { duration: minutes(10), ...endOfStars(older), ...remind(text),
      ...(sign === "dragon" ? defend(full ? { resist: WEAPON_DAMAGE } : {}, { ...grantSpeed("fly", 20, true), ...(!full && { when: "Druid level 10+" }) })
        : full && defend({ resist: WEAPON_DAMAGE })) },
  };
});
const twinkling = (older: boolean, full: boolean): FeatureUse => ({
  key: full ? "twinkle-14" : "twinkle", name: "Twinkling Constellations", ...(full && { replaces: "twinkle" }), single: "starry-form",
  note: "At the start of your turn in Starry Form. This one takes the place of the running form. Its 10 minutes go on, so this may end sooner than it says.",
  steps: [onSelf, SIGNS.archer.step!(false), SIGNS.chalice.step!(false)],
  // All of it stands in the forms, so one of them has to be chosen.
  effect: { duration: minutes(10), ...endOfStars(older),
    variants: (Object.keys(SIGNS) as Sign[]).map(sign => ({ key: sign, name: SIGNS[sign].name, rules: { ...remind(SIGNS[sign].text),
      ...((full || sign === "dragon") && defend(full ? { resist: WEAPON_DAMAGE } : {}, ...sign === "dragon" ? [grantSpeed("fly", 20, true)] : [])) } })) },
});

// ── Circle of the Shepherd ──
const totem = (key: string, name: string, text: string, steps: UseStep[], note = "The spirit appears at a point you see within 60 feet."): FeatureUse => ({
  key: `totem-${key}`, name: `Spirit Totem: ${name}`, timing: "bonus action", cost: { pool: "spirit-totem", amount: 1 }, note, steps: [onSelf, ...steps],
  effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"], ...remind(`${text} A Bonus Action moves the spirit up to 60 feet.`) },
});

export const druid: ClassUses = {
  "subclassFeature:combat wild shape|druid|phb|moon|phb|2|phb": [{
    key: "mend", name: "Combat Wild Shape: heal", timing: "bonus action", ...anySlot(), note: "While in Wild Shape.",
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 1, sides: 8, perLevel: 1 } } }] }],
  }],
  "subclassFeature:moonlight step|druid|xphb|moon|xphb|10|xphb": [
    spend("moonlight-step", "Moonlight Step", "moonlight-step", "bonus action", "Teleport up to 30 feet to an empty space you see. Gain Advantage on your next attack roll this turn."),
  ],
  "subclassFeature:fungal infestation|druid|phb|spores|tce|6|tce": [
    spend("fungal-infestation", "Fungal Infestation", "fungal-infestation", "reaction", "Animate a Small or Medium Beast or Humanoid that dies within 10 feet as a zombie with 1 HP."),
  ],
  "subclassFeature:cosmic omen|druid|phb|stars|tce|6|tce": [
    spend("cosmic-omen", "Cosmic Omen", "cosmic-omen", "reaction", "Before a check, save or attack you see within 30 feet, add 1d6 for Weal or subtract 1d6 for Woe."),
  ],
  "subclassFeature:cosmic omen|druid|xphb|stars|xphb|6|xphb": [
    spend("cosmic-omen", "Cosmic Omen", "cosmic-omen", "reaction", "Before a check, save or attack you see within 30 feet, add 1d6 for Weal or subtract 1d6 for Woe."),
  ],

  "subclassFeature:land's aid|druid|xphb|land|xphb|3|xphb": [{
    key: "lands-aid", name: "Land's Aid", timing: "action", ...wildShape(1), note: "A 10-foot sphere within 60 feet. Those you choose in it save, and one creature in it is healed.",
    steps: [
      { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "damage", damageTypes: ["necrotic"], amount: { printed: true }, half: true }] },
      { targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] },
    ],
  }],
  // Its Resistance holds only inside the cube, so it stays a reminder.
  "subclassFeature:nature's sanctuary|druid|xphb|land|xphb|14|xphb": [{
    key: "sanctuary", name: "Nature's Sanctuary", timing: "action", ...wildShape(1), note: "A 15-foot cube on the ground within 120 feet.", steps: [onSelf],
    effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated", "sourceDead"],
      ...remind("In the cube you and your allies have Half Cover, and allies have the Resistance of your land: Arid Fire, Polar Cold, Temperate Lightning, Tropical Poison. A Bonus Action moves it up to 60 feet, within 120 feet of you.") },
  }],
  "subclassFeature:wrath of the sea|druid|xphb|sea|xphb|3|xphb": [{
    key: "sea", name: "Wrath of the Sea", timing: "bonus action", ...wildShape(1), note: PUSH, steps: [onSelf, spray("bonusAction")],
    effect: seaEffect("5-foot spray around you, 10 feet from Druid level 6. On later turns a Bonus Action strikes a creature you see in it."),
  }],
  "subclassFeature:stormborn|druid|xphb|sea|xphb|10|xphb": [{
    key: "sea-10", name: "Wrath of the Sea", timing: "bonus action", ...wildShape(1), replaces: "sea", note: PUSH, steps: [onSelf, spray("bonusAction")],
    effect: seaEffect("10-foot spray around you. On later turns a Bonus Action strikes a creature you see in it.", STORMBORN),
  }],
  // The other bearer strikes with its own Bonus Action, so that step takes nothing from the Druid's turn.
  "subclassFeature:oceanic gift|druid|xphb|sea|xphb|14|xphb": [
    { key: "gift", name: "Oceanic Gift", timing: "bonus action", ...wildShape(1), note: `A willing creature within 60 feet bears the spray instead of you. ${PUSH}`,
      steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }, spray("trigger")], effect: seaEffect(GIFT, STORMBORN) },
    { key: "gift-both", name: "Oceanic Gift: both of you", timing: "bonus action", ...wildShape(2), note: `You and a willing creature within 60 feet each bear a spray. ${PUSH}`,
      steps: [onSelf, { targets: one, test: null, results: [{ on: "always", kind: "effect" }] }, spray("bonusAction"), spray("trigger")], effect: seaEffect(GIFT, STORMBORN) },
  ],

  "subclassFeature:archer|druid|xphb|stars|xphb|3|xphb": [starForms(false, false)[0]],
  "subclassFeature:chalice|druid|xphb|stars|xphb|3|xphb": [starForms(false, false)[1]],
  "subclassFeature:dragon|druid|xphb|stars|xphb|3|xphb": [starForms(false, false)[2]],
  "subclassFeature:twinkling constellations|druid|xphb|stars|xphb|10|xphb": [twinkling(false, false)],
  "subclassFeature:full of stars|druid|xphb|stars|xphb|14|xphb": [...starForms(false, true), twinkling(false, true)],
  "subclassFeature:archer|druid|phb|stars|tce|2|tce": [starForms(true, false)[0]],
  "subclassFeature:chalice|druid|phb|stars|tce|2|tce": [starForms(true, false)[1]],
  "subclassFeature:dragon|druid|phb|stars|tce|2|tce": [starForms(true, false)[2]],
  "subclassFeature:twinkling constellations|druid|phb|stars|tce|10|tce": [twinkling(true, false)],
  "subclassFeature:full of stars|druid|phb|stars|tce|14|tce": [...starForms(true, true), twinkling(true, true)],

  "subclassFeature:halo of spores|druid|phb|spores|tce|2|tce": [{
    key: "halo", name: "Halo of Spores", timing: "reaction", note: "A creature you see that moves to within 10 feet of you or starts its turn there. With Symbiotic Entity roll the die twice.",
    steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "damage", damageTypes: ["necrotic"], amount: { printed: true } }] }],
  }],
  "subclassFeature:symbiotic entity|druid|phb|spores|tce|2|tce": [{
    key: "symbiosis", name: "Symbiotic Entity", timing: "action", ...wildShape(1),
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: { plus: [{ of: "classLevel", times: 4 }] } }, { on: "always", kind: "effect" }] }],
    effect: { duration: minutes(10), endsWithoutTempHp: true, ...change(extra("1d6", "necrotic", { with: ["meleeWeapon"], reach: "melee" })), ...remind("Halo of Spores rolls its die twice. Ends when you use Wild Shape again.") },
  }],
  "subclassFeature:spreading spores|druid|phb|spores|tce|10|tce": [{
    key: "cube", name: "Spreading Spores", timing: "bonus action", single: "spreading-spores", note: "Only while Symbiotic Entity is active, whose second die is counted in. A 10-foot cube up to 30 feet away.",
    steps: [onSelf, { when: ["enters", "targetTurnStart"], targets: { who: "creatures", count: null }, test: { kind: "save", ability: "con" },
      results: [{ on: "landed", kind: "damage", damageTypes: ["necrotic"], amount: { printed: true } }] }],
    effect: { duration: minutes(1), ...remind("Damages each creature once a turn at most. No Halo of Spores Reaction meanwhile. Ends with Symbiotic Entity.") },
  }],

  // A 2024 Druid's sheet calls the spirit too, with its Hit Points, and takes the same price.
  "subclassFeature:summon wildfire spirit|druid|phb|wildfire|tce|2|tce": [{
    key: "wildfire", name: "Wildfire Spirit: arrival", timing: "action", ...wildShape(1), note: "It appears within 30 feet. Everybody but you within 10 feet of it saves. If you also summon it on the sheet, that takes a second Wild Shape: give one back there.",
    steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 2, sides: 6 } } }] }],
  }],
  "subclassFeature:cauterizing flames|druid|phb|wildfire|tce|10|tce": [
    { key: "flames-heal", name: "Cauterizing Flames: heal", timing: "reaction", cost: { pool: "cauterizing-flames", amount: 1 }, note: "A creature you see that enters the space of a spectral flame.",
      steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }] },
    { key: "flames-burn", name: "Cauterizing Flames: burn", timing: "reaction", cost: { pool: "cauterizing-flames", amount: 1 }, note: "A creature you see that enters the space of a spectral flame.",
      steps: [{ targets: one, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["fire"], amount: { printed: true } }] }] },
  ],
  // The Druid does fall to 0 first, so this heals.
  "subclassFeature:blazing revival|druid|phb|wildfire|tce|14|tce": [{
    key: "revival", name: "Blazing Revival", cost: { pool: "blazing-revival", amount: 1 }, note: "When you fall Unconscious at 0 Hit Points with the spirit within 120 feet. Heal half your Hit Point maximum. The spirit drops to 0: set that on the sheet.",
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions: ["prone"] }] }],
  }],

  "subclassFeature:spirit totem|druid|phb|shepherd|xge|2|xge": [
    totem("bear", "Bear", "Within 30 feet of the spirit you and your allies have Advantage on Strength checks and Strength saves.",
      [{ targets: { who: "creatures", count: null }, test: null, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 5 }, ...LEVEL } }] }],
      "The spirit appears at a point you see within 60 feet. Those you choose within 30 feet of it are strengthened."),
    totem("hawk", "Hawk", "Your Reaction gives Advantage to an attack roll against a target within 30 feet of the spirit. There you and your allies have Advantage on Perception checks.", []),
    totem("unicorn", "Unicorn", "You and your allies have Advantage on checks to detect creatures within 30 feet of the spirit. When your spell cast with a slot heals anybody, those you choose there are healed too.",
      [{ when: ["trigger"], targets: { who: "creatures", count: null }, test: null, results: [{ on: "always", kind: "heal", amount: LEVEL }] }]),
  ],
};
