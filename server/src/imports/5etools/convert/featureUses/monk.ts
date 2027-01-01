import { ac, allBut, change, defend, enchanted, impose, manual, minutes, next, remind, repeat, grantSpeed, scaleSpeed, pace } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { UseResult, UseStep, UseTargets } from "shared/domain/dnd5e/useRules.js";
import { one, type ClassUses } from "./shared.js";

type Effect = NonNullable<FeatureUse["effect"]>;

const focus = (amount: number) => ({ cost: { pool: "focus-points", amount } });
/** An older Monk's price, which a 2024 Monk pays with Focus. */
const ki = (amount: number) => ({ cost: { pool: "ki-points", amount } });

const area: UseTargets = { who: "creatures", count: null };
const printed = { printed: true } as const;
const leaves: UseResult = { on: "always", kind: "effect" };
const onSelf: UseStep = { targets: { who: "self" }, test: null, results: [leaves] };
const always = (targets: UseTargets, ...results: UseResult[]): UseStep => ({ targets, test: null, results });
const save = (targets: UseTargets, ability: "str" | "dex" | "con" | "wis", ...results: UseResult[]): UseStep => ({ targets, test: { kind: "save", ability }, results });
const falls: UseResult = { on: "landed", kind: "effect" };

const whileAble: Pick<Effect, "endsWhen"> = { endsWhen: ["sourceIncapacitated"] };
const prone: Effect = { duration: manual, ...impose("prone"), ...remind("Clear when standing.") };
const ELEMENTS = ["acid", "cold", "fire", "lightning", "thunder"];
const BREATHS = ["acid", "cold", "fire", "lightning", "poison"];
const resistOne = (types: readonly string[], more: NonNullable<Effect["changes"]> = []) => types.map(type => ({ key: type, name: type.charAt(0).toUpperCase() + type.slice(1), rules: defend({ resist: [type] }, ...more) }));

// ─── The class ────────────────────────────────────────────────────────────────

/** `advanced`: what Focused Strike leaves for either outcome, on an effect of its own that no immunity to Stunned keeps off. */
const stunningStrike = (key: string, more: Pick<FeatureUse, "replaces"> = {}, advanced?: string): FeatureUse => ({
  key, name: "Stunning Strike", ...focus(1), limit: "turn", ...more, note: "After a hit with a Monk weapon or an Unarmed Strike.",
  steps: [save(one, "con", ...advanced ? [leaves] : [], { on: "landed", kind: "effect", variant: "stunned" }, { on: "resisted", kind: "effect", variant: "slowed" })],
  effect: { duration: next("source", "start"), ...(advanced && remind(advanced)), variants: [
    { key: "stunned", name: "Stunned", rules: { ...impose("stunned"), ...(advanced && { reminders: [] }) } },
    { key: "slowed", name: "Slowed", rules: { ...change(scaleSpeed(0.5)), ...remind("The next attack roll against it has Advantage.") } }] },
});

const dodging: Effect = { duration: next("source", "start"), ...whileAble,
  ...remind("Dodge: attack rolls against you have Disadvantage if you see the attacker, and your Dexterity saves have Advantage. Lost at Speed 0.") };

const shedOne = (key: string, name: string, conditions: StandardCondition[], more: Pick<FeatureUse, "timing" | "limit" | "note">): FeatureUse =>
  ({ key, name, ...more, steps: [always({ who: "self" }, { on: "always", kind: "end", conditions, one: true })] });

// ─── Elements ─────────────────────────────────────────────────────────────────

const STRIKES = "Unarmed Strikes reach 10 feet farther and can deal Acid, Cold, Fire, Lightning or Thunder damage. Such a hit can ask for a Strength save: failed, you move the target up to 10 feet toward you or away.";
const attunement = (key: string, extra = "", more: Pick<FeatureUse, "replaces"> = {}): FeatureUse => ({
  key, name: "Elemental Attunement", ...focus(1), ...more, note: "At the start of your turn.", steps: [onSelf],
  effect: { duration: minutes(10), ...whileAble, ...remind(STRIKES + extra),
    ...(more.replaces && change(grantSpeed("fly", "walk"), grantSpeed("swim", "walk"),
      ...key === "attune-17" ? [{ ...pace(20), when: "with Step of the Wind" }] : [])) },
});
const epitome = attunement("attune-17", ` Once on each of your turns a hit with one deals one more Martial Arts die.`, { replaces: "attune-11" });

// ─── Mercy ────────────────────────────────────────────────────────────────────

const HEALED: StandardCondition[] = ["blinded", "deafened", "paralyzed", "poisoned", "stunned"];
const heals: UseResult = { on: "always", kind: "heal", amount: printed };
const withers: UseResult = { on: "always", kind: "damage", damageTypes: ["necrotic"], amount: printed };
const curesOne: UseResult = { on: "always", kind: "end", conditions: HEALED, one: true };
const poison: Effect = { duration: next("source", "end"), ...impose("poisoned") };

/** What Physician's Touch can add to either hand. */
const touches = (healing: string, harm: string, cure?: string): FeatureUse[] => [
  { key: `${healing}-cure`, name: "Physician's Touch", with: healing, ...(cure && { note: cure }), steps: [always({ who: "affected" }, curesOne)] },
  { key: `${harm}-poison`, name: "Physician's Touch", with: harm, steps: [always({ who: "affected" }, leaves)], effect: poison },
];

/** Both printings have the same hands. They differ in their price and in what else they cure. */
const mercy = (book: string, source: string, price: typeof focus, more: { harm: string; cure?: string }): ClassUses => {
  const key = (level: number, name: string) => `subclassFeature:${name}|monk|${book}|mercy|${source}|${level}|${source}`;
  return {
    [key(3, "hand of harm")]: [{ key: "harm", name: "Hand of Harm", ...price(1), limit: "turn", note: more.harm, steps: [always(one, withers)] }],
    [key(3, "hand of healing")]: [{ key: "healing", name: "Hand of Healing", timing: "action", ...price(1),
      note: "In place of a strike of the Flurry of Blows it costs nothing: choose Already marked.", steps: [always(one, heals)] }],
    [key(6, "physician's touch")]: touches("healing", "harm", more.cure),
    [key(17, "hand of ultimate mercy")]: [{ key: "revive", name: "Hand of Ultimate Mercy", timing: "action", ...price(5),
      note: "A body dead for at most 24 hours. It also takes the feature's own use: mark that on the sheet.",
      steps: [always(one, { on: "always", kind: "life", becomes: "alive" }, heals, { on: "always", kind: "end", conditions: HEALED })] }],
  };
};

// ─── Open Hand ────────────────────────────────────────────────────────────────

const FLURRY = "After a hit of the Flurry of Blows. One effect for each hit.";
const topple: FeatureUse = { key: "topple", name: "Topple", note: FLURRY, steps: [save(one, "dex", falls)], effect: prone };
/** They are set off later, from the effect. */
const quiveringPalm = (price: ReturnType<typeof focus>, setOff: UseResult, note: string): FeatureUse => ({
  key: "palm", name: "Quivering Palm", ...price, note,
  steps: [always(one, leaves), { ...save({ who: "affected" }, "con", setOff), when: ["action"] }],
  effect: { duration: manual, ...remind("Vibrations for as many days as the Monk has levels, on one creature at a time and set off from the same plane. End this once they were set off, or without harm at any time.") },
});

// ─── Older paths ──────────────────────────────────────────────────────────────

const breath = (key: string, name: string, cost: FeatureUse["cost"]): FeatureUse => ({
  key, name, cost, note: "In place of one attack: a 20-foot cone or a 30-foot line.",
  steps: [save(area, "dex", { on: "landed", kind: "damage", damageTypes: BREATHS, amount: printed, half: true })],
});
/** The two disciplines that are no spell. */
const discipline = (key: string, name: string, ability: "str" | "dex", note: string): FeatureUse => ({
  key, name, timing: "action", ...ki(2), note: `A creature within 30 feet. ${note} Each further ki deals 1d10 more: roll it too and mark that ki on the sheet.`,
  steps: [save(one, ability, { on: "landed", kind: "damage", damageTypes: ["bludgeoning"], amount: { dice: { base: 3, sides: 10 } }, half: true }, falls)], effect: prone,
});
const wyrm = { timing: "bonus action", cost: { pool: "aspect-of-the-wyrm", amount: 1 } } as const;
const AGAIN = "Once it is used, 3 ki make it again: mark them on the sheet and choose Already marked.";
const fury = (key: string, main: string): FeatureUse => ({ key, name: "Explosive Fury", with: main, note: "Those you choose in the aura.",
  steps: [save(area, "dex", { on: "landed", kind: "damage", damageTypes: BREATHS, amount: { dice: { base: 3, sides: 10 } } })] });

const astral = { duration: minutes(10), endsWhen: ["sourceIncapacitated", "sourceDead"] } satisfies Effect;
const ARMS = "Strength checks and saves can use Wisdom. Unarmed Strikes with the arms can use Wisdom, deal Force damage and reach 5 feet farther on your turn.";
const VISAGE = "You see in any darkness to 120 feet. Advantage on Insight and Intimidation. Your words reach one creature within 60 feet alone, or everyone within 600 feet.";

/** Without a price: the sheet has the pint's counter only while one is brewed, and most are drunk before the fight. */
const pint = { note: "After you drank the pint, which takes 1 minute. Mark it on the sheet." } as const;
const HOURS = "Lasts 1 hour, or 8 if the drink was enhanced. Another magical drink ends it.";
const SPIRITS = ["cold", "necrotic", "psychic", "radiant"];

export const monk: ClassUses = {
  "classFeature:patient defense|monk|xphb|2|xphb": [{ key: "patient", name: "Patient Defense", timing: "bonus action", ...focus(1),
    note: "Disengage and Dodge. Without Focus it is Disengage alone.", steps: [onSelf], effect: dodging }],
  "classFeature:heightened focus|monk|xphb|10|xphb": [{ key: "patient-10", name: "Patient Defense", timing: "bonus action", ...focus(1), replaces: "patient",
    note: "Disengage and Dodge. Without Focus it is Disengage alone.",
    steps: [always({ who: "self" }, leaves, { on: "always", kind: "tempHp", amount: printed })], effect: dodging }],
  "classFeature:patient defense|monk|phb|2|phb": [{ key: "patient", name: "Patient Defense", timing: "bonus action", ...ki(1), steps: [onSelf], effect: dodging }],
  // The Reaction itself is on the sheet. This is what follows once nothing of the damage is left.
  "classFeature:deflect attacks|monk|xphb|3|xphb": [{ key: "redirect", name: "Redirect the Attack", ...focus(1),
    note: "After Deflect Attacks left no damage. Within 5 feet for a melee attack, else within 60 feet and not behind Total Cover. The type is the attack's.",
    steps: [save(one, "dex", { on: "landed", kind: "damage", damageTypes: allBut(), amount: printed })] }],
  "classFeature:quickened healing|monk|phb|4|tce": [{ key: "quickened", name: "Quickened Healing", timing: "action", ...ki(2), steps: [always({ who: "self" }, heals)] }],
  "classFeature:stunning strike|monk|xphb|5|xphb": [stunningStrike("stun")],
  // The older one does nothing on a success and lasts through the Monk's next turn.
  "classFeature:stunning strike|monk|phb|5|phb": [{ key: "stun", name: "Stunning Strike", ...ki(1), note: "After a hit with a melee weapon attack.",
    steps: [save(one, "con", falls)], effect: { duration: next("source", "end"), ...impose("stunned") } }],
  "classFeature:stillness of mind|monk|phb|7|phb": [{ key: "stillness", name: "Stillness of Mind", timing: "action",
    note: "One effect that charms or frightens you.", steps: [always({ who: "self" }, { on: "always", kind: "end" })] }],
  "classFeature:self-restoration|monk|xphb|10|xphb": [shedOne("restore", "Self-Restoration", ["charmed", "frightened", "poisoned"], { limit: "turn", note: "At the end of your turn." })],
  "classFeature:superior defense|monk|xphb|18|xphb": [{ key: "superior", name: "Superior Defense", ...focus(3), note: "At the start of your turn.",
    steps: [onSelf], effect: { duration: minutes(1), ...whileAble, ...defend({ resist: allBut("force") }) } }],
  "classFeature:empty body|monk|phb|18|phb": [{ key: "empty", name: "Empty Body", timing: "action", ...ki(4),
    steps: [onSelf], effect: { duration: minutes(1), ...impose("invisible"), ...defend({ resist: allBut("force") }) } }],

  "subclassFeature:cloak of shadows|monk|xphb|shadow|xphb|17|xphb": [{ key: "cloak", name: "Cloak of Shadows", timing: "action", ...focus(3),
    note: "Only entirely within Dim Light or Darkness.", steps: [onSelf],
    effect: { duration: minutes(1), ...whileAble, ...impose("invisible"), reminders: [
      { context: "active", text: "Flurry of Blows costs no Focus. You pass through occupied spaces as Difficult Terrain. A turn that ends in one puts you back in the last free space." },
      { context: "end", text: "Ends now in Bright Light." }] } }],
  "subclassFeature:cloak of shadows|monk|phb|shadow|phb|11|phb": [{ key: "cloak", name: "Cloak of Shadows", timing: "action",
    note: "Only in dim light or darkness.", steps: [onSelf],
    effect: { duration: manual, ...impose("invisible"), ...remind("Ends when you attack, cast a spell or are in bright light.") } }],

  "subclassFeature:elemental attunement|monk|xphb|elements|xphb|3|xphb": [attunement("attune")],
  "subclassFeature:stride of the elements|monk|xphb|elements|xphb|11|xphb": [attunement("attune-11", "", { replaces: "attune" })],
  "subclassFeature:elemental epitome|monk|xphb|elements|xphb|17|xphb": [{ ...epitome,
    note: "At the start of your turn. Later, Step of the Wind gives 20 feet more Speed that turn. Whom you choose takes the damage as you come within 5 feet, once a turn.",
    steps: [onSelf, { ...always(area, { on: "always", kind: "damage", damageTypes: ELEMENTS, amount: printed }), when: ["trigger"] }],
    effect: { ...epitome.effect!, reminders: [...epitome.effect!.reminders!, { context: "start", text: "You can resist another of the five types from now on." }], variants: resistOne(ELEMENTS, epitome.effect?.changes) } }],
  "subclassFeature:elemental burst|monk|xphb|elements|xphb|6|xphb": [{ key: "burst", name: "Elemental Burst", timing: "action", ...focus(2),
    note: "Everyone within 20 feet of a point up to 120 feet away.",
    steps: [save(area, "dex", { on: "landed", kind: "damage", damageTypes: ELEMENTS, amount: printed, half: true })] }],

  ...mercy("xphb", "xphb", focus, { harm: "After an Unarmed Strike that dealt damage." }),
  ...mercy("phb", "tce", ki, { harm: "After a hit with an Unarmed Strike.", cure: "Or one disease, which the table ends." }),
  // Paid by its own counter in place of Focus. The names are those of the ordinary hands, since the mark of the turn goes by the name.
  "subclassFeature:flurry of healing and harm|monk|xphb|mercy|xphb|11|xphb": [
    { key: "flurry-healing", name: "Hand of Healing", cost: { pool: "flurry-of-healing-and-harm", amount: 1 }, note: "In place of a strike of the Flurry of Blows.",
      steps: [always(one, heals)] },
    { key: "flurry-harm", name: "Hand of Harm", cost: { pool: "flurry-of-healing-and-harm", amount: 1 }, limit: "turn",
      note: "After a strike of the Flurry of Blows that dealt damage.", steps: [always(one, withers)] },
    ...touches("flurry-healing", "flurry-harm"),
  ],

  "subclassFeature:open hand technique|monk|xphb|open hand|xphb|3|xphb": [
    { key: "addle", name: "Addle", note: FLURRY, steps: [always(one, leaves)], effect: { duration: next("target", "start"), ...remind("No Opportunity Attacks.") } }, topple],
  "subclassFeature:open hand technique|monk|phb|open hand|phb|3|phb": [
    { key: "addle", name: "Stop Reactions", note: FLURRY, steps: [always(one, leaves)], effect: { duration: next("source", "end"), ...remind("No reactions.") } }, topple],
  "subclassFeature:wholeness of body|monk|xphb|open hand|xphb|6|xphb": [{ key: "whole", name: "Wholeness of Body", timing: "bonus action",
    cost: { pool: "wholeness-of-body", amount: 1 }, note: "At least 1.", steps: [always({ who: "self" }, heals)] }],
  "subclassFeature:wholeness of body|monk|phb|open hand|phb|6|phb": [{ key: "whole", name: "Wholeness of Body", timing: "action",
    cost: { pool: "wholeness-of-body", amount: 1 }, steps: [always({ who: "self" }, { on: "always", kind: "heal", amount: { plus: [{ of: "classLevel", times: 3 }] } })] }],
  "subclassFeature:quivering palm|monk|xphb|open hand|xphb|17|xphb": [quiveringPalm(focus(4),
    { on: "landed", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 10, sides: 12 } }, half: true },
    "After a hit with an Unarmed Strike. Later an action, or one attack of the Attack action, sets it off.")],
  "subclassFeature:quivering palm|monk|phb|open hand|phb|17|phb": [quiveringPalm(ki(3),
    { on: "resisted", kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 10, sides: 10 } } },
    "After a hit with an unarmed strike. Later an action sets it off. A failed save then leaves the target at 0 HP: the GM sets that.")],

  "subclassFeature:touch of death|monk|phb|long death|scag|3|scag": [{ key: "touch", name: "Touch of Death",
    note: "When you take a creature within 5 feet to 0 HP.", steps: [always({ who: "self" }, { on: "always", kind: "tempHp", amount: { plus: [{ of: "wis" }, { of: "classLevel" }], atLeast: 1 } })] }],
  "subclassFeature:hour of reaping|monk|phb|long death|scag|6|scag": [{ key: "reaping", name: "Hour of Reaping", timing: "action",
    note: "Everyone within 30 feet who sees you, friends too.", steps: [save(area, "wis", falls)], effect: { duration: next("source", "end"), ...impose("frightened") } }],
  "subclassFeature:touch of the long death|monk|phb|long death|scag|17|scag": [{ key: "long-death", name: "Touch of the Long Death", timing: "action", ...ki(1),
    note: "Up to 10 ki, for 2d10 each. Roll them together and mark those beyond the first on the sheet.",
    steps: [save(one, "con", { on: "landed", kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 2, sides: 10 } }, half: true })] }],

  "subclassFeature:arms of the astral self|monk|phb|astral self|tce|3|tce": [{ key: "arms", name: "Arms of the Astral Self", timing: "bonus action", ...ki(1),
    note: "Whom you choose and see within 10 feet makes the save.", steps: [onSelf, save(area, "dex", { on: "landed", kind: "damage", damageTypes: ["force"], amount: printed })],
    effect: { ...astral, ...remind(ARMS) } }],
  "subclassFeature:visage of the astral self|monk|phb|astral self|tce|6|tce": [{ key: "visage", name: "Visage of the Astral Self", timing: "bonus action", ...ki(1),
    note: "Together with the arms it takes no Bonus Action of its own.", steps: [onSelf], effect: { ...astral, ...remind(VISAGE) } }],
  "subclassFeature:awakened astral self|monk|phb|astral self|tce|17|tce": [{ key: "awakened", name: "Awakened Astral Self", timing: "bonus action", ...ki(5),
    steps: [onSelf], effect: { ...astral, ...change(ac(2)), reminders: [
      { context: "active", text: "Three attacks in place of the two of Extra Attack, if all are with the arms. The body is there too." },
      { context: "active", text: ARMS }, { context: "active", text: VISAGE }] } }],

  "subclassFeature:agile parry|monk|phb|kensei|xge|3|xge": [{ key: "parry", name: "Agile Parry",
    note: "After an unarmed strike of the Attack action, with a melee Kensei weapon in hand.", steps: [onSelf],
    effect: { duration: next("source", "start"), ...whileAble, ...change(ac(2)), ...remind("Only while you hold the Kensei weapon.") } }],
  // As many ki as the bonus.
  "subclassFeature:sharpen the blade|monk|phb|kensei|xge|11|xge": [1, 2, 3].map((bonus): FeatureUse => ({
    key: `sharpen-${bonus}`, name: `Sharpen the Blade +${bonus}`, timing: "bonus action", ...ki(bonus), note: "Not for a magic weapon that already has a bonus.",
    steps: [onSelf], effect: { duration: minutes(1), ...change(...enchanted(bonus)), ...remind("Using this again ends it.") } })),

  "subclassFeature:searing sunburst|monk|phb|sun soul|xge|11|xge": [{ key: "sunburst", name: "Searing Sunburst", timing: "action",
    note: "Within 20 feet of a point up to 150 feet away. Up to 3 ki, marked on the sheet, add 2d6 each. No save is needed behind opaque total cover.",
    steps: [save(area, "con", { on: "landed", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 6 } } })] }],

  "subclassFeature:sun shield|monk|phb|sun soul|xge|17|xge": [{ key: "sun-shield", name: "Sun Shield", timing: "reaction",
    note: "When a creature hits you with a melee attack while your light shines.",
    steps: [always(one, { on: "always", kind: "damage", damageTypes: ["radiant"], amount: { flat: { base: 5 }, plus: [{ of: "wis" }] } })] }],

  "optionalFeature:unbroken air|phb": [discipline("air", "Unbroken Air", "str", "On a failed save you can also push it up to 20 feet away.")],
  "optionalFeature:water whip|phb": [discipline("whip", "Water Whip", "dex", "You see it. On a failed save you can pull it up to 25 feet closer instead of knocking it Prone: then end the effect.")],

  "subclassFeature:breath of the dragon|monk|phb|ascendant dragon|ftd|3|ftd": [
    breath("breath", "Breath of the Dragon", { pool: "breath-of-the-dragon", amount: 1 }),
    // Only once the others are used up.
    { ...breath("breath-ki", "Breath of the Dragon for 2 ki", ki(2).cost), note: "Only with no other use left. In place of one attack: a 20-foot cone or a 30-foot line." },
  ],
  "subclassFeature:aspect of the wyrm|monk|phb|ascendant dragon|ftd|11|ftd": [
    { key: "wyrm-fear", name: "Aspect of the Wyrm: Fear", ...wyrm, note: `One creature within 10 feet. ${AGAIN}`,
      steps: [onSelf, { ...save(one, "wis", { on: "landed", kind: "effect", variant: "frightened" }), when: ["cast", "bonusAction"] }],
      effect: { duration: minutes(1), ...remind("On later turns a Bonus Action frightens one more creature within 10 feet."), variants: [
        { key: "frightened", name: "Frightened", rules: { ...impose("frightened"), ...repeat("wis"), reminders: [] } }] } },
    { key: "wyrm-ward", name: "Aspect of the Wyrm: Resistance", ...wyrm, note: `You, and allies within 10 feet. ${AGAIN}`,
      steps: [onSelf, always(area, leaves)],
      effect: { duration: minutes(1), ...remind("Only within 10 feet of the Monk. End it on an ally who leaves."), variants: resistOne(BREATHS) } },
  ],
  "subclassFeature:ascendant aspect|monk|phb|ascendant dragon|ftd|17|ftd": [fury("fury-fear", "wyrm-fear"), fury("fury-ward", "wyrm-ward")],

  "subclassFeature:focused strike|monk|xphb|mystic arts|au|11|au": [stunningStrike("stun-11", { replaces: "stun" }, "Disadvantage on saves against the Monk's spells.")],

  // The third drink only adds dice to the holder's own healing.
  "subclassFeature:mystic brew|monk|xphb|mystic brews|wow|6|wow": [
    { key: "cinnamon", name: "Cinnamon Dragon", ...pint,
      steps: [onSelf, { ...save(area, "dex", { on: "landed", kind: "damage", damageTypes: ["fire"], amount: printed, half: true }, { on: "landed", kind: "effect", variant: "poisoned" }), when: ["action"] }],
      effect: { duration: manual, ...remind(`An action breathes fire in a 30-foot cone. ${HOURS}`), variants: [
        { key: "poisoned", name: "Poisoned", rules: { duration: next("target", "end"), ...impose("poisoned"), reminders: [] } }] } },
    { key: "heavenly", name: "Heavenly Spirit", ...pint, steps: [onSelf],
      effect: { duration: manual, ...remind(HOURS), variants: SPIRITS.flatMap((first, index) => SPIRITS.slice(index + 1).map(second => (
        { key: `${first}-${second}`, name: `${first.charAt(0).toUpperCase()}${first.slice(1)} and ${second}`, rules: defend({ resist: [first, second] }) }))) } },
  ],
  "subclassFeature:intoxicated frenzy|monk|xphb|mystic brews|wow|17|wow": [{ key: "frenzy", name: "Intoxicated Frenzy",
    note: "After a hit with a strike of this feature.", steps: [save(one, "dex", falls)], effect: prone }],
};
