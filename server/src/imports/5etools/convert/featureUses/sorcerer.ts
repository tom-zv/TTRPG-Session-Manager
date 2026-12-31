import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { LastingRules } from "shared/domain/dnd5e/useRules.js";
import { allBut, defend, impose, manual, minutes, next, remind } from "../effectRules.js";
import { effect, gives, self, some } from "./martial.js";
import { bond, one, type ClassUses } from "./shared.js";

const innate = (key: string, name: string, cost: FeatureUse["cost"], text: string, note?: string): FeatureUse => ({
  key, name, timing: "bonus action", cost, ...(note && { note }), steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...remind(`The save DC of Sorcerer spells is 1 higher, and their attack rolls have Advantage.${text}`) },
});
const adaptation = (key: string, name: string, text: string) => ({ key, name, rules: remind(text) });
/** What a row of the table leaves on somebody. A row that only does something at once, or casts a spell, stands on the card. */
const surge = (key: string, name: string, rules: LastingRules) => ({ key, name: `${key.slice(0, 5)} ${name}`, rules });

/** The older one also ends with its Sorcerer's senses. */
const telepathy = (more: Partial<NonNullable<FeatureUse["effect"]>> = {}): FeatureUse[] => [bond("telepathy", "Telepathic Speech", "Sorcerer", more)];

export const sorcerer: ClassUses = {
  "subclassFeature:telepathic speech|sorcerer|xphb|aberrant|xphb|3|xphb": telepathy(),
  "subclassFeature:telepathic speech|sorcerer|phb|aberrant mind|tce|1|tce": telepathy({ endsWhen: ["sourceIncapacitated", "sourceDead"] }),
  "classFeature:innate sorcery|sorcerer|xphb|1|xphb": [innate("innate", "Innate Sorcery", { pool: "innate-sorcery", amount: 1 }, "")],
  "classFeature:sorcery incarnate|sorcerer|xphb|7|xphb": [innate("innate-points", "Innate Sorcery for Sorcery Points", { pool: "sorcery-points", amount: 2 },
    " Up to two Metamagic options on each spell.", "Only with no use of Innate Sorcery left.")],
  "subclassFeature:revelation in flesh|sorcerer|xphb|aberrant|xphb|14|xphb": [{
    key: "revelation", name: "Revelation in Flesh", timing: "bonus action", cost: { pool: "sorcery-points", amount: 1 },
    note: "One change for each Sorcery Point. Take this again for another in the same Bonus Action. They end together.",
    steps: [gives(self, effect)],
    effect: { duration: minutes(10), variants: [
      adaptation("aquatic", "Aquatic Adaptation", "Breathes underwater. Swim Speed of twice the Speed."),
      adaptation("flight", "Glistening Flight", "Fly Speed equal to the Speed, and can hover."),
      adaptation("sight", "See the Invisible", "Sees Invisible creatures within 60 feet that have no Total Cover."),
      adaptation("worm", "Wormlike Movement", "Fits through gaps 1 inch wide. 5 feet of movement end a grapple or a nonmagical restraint."),
    ] },
  }],
  "subclassFeature:bastion of law|sorcerer|xphb|clockwork|xphb|6|xphb": [{
    key: "bastion", name: "Bastion of Law", timing: "action", note: "You or somebody you see within 30 feet. Take 1 to 5 Sorcery Points off by hand: one d8 for each. An earlier ward ends.",
    steps: [gives(one, effect)],
    effect: { duration: manual, ...remind("As it takes damage it can roll any of the ward's d8s and lower the damage by the total. Ends without dice or after the Sorcerer's Long Rest.") },
  }],
  "subclassFeature:trance of order|sorcerer|xphb|clockwork|xphb|14|xphb": [{
    key: "trance", name: "Trance of Order", timing: "bonus action", cost: { pool: "trance-of-order", amount: 1 }, note: "5 Sorcery Points give the use back.",
    steps: [gives(self, effect)],
    effect: { duration: minutes(1), ...remind("Attack rolls against the Sorcerer never have Advantage. A 9 or lower on the d20 of a D20 Test can count as a 10.") },
  }],
  "subclassFeature:dragon wings|sorcerer|xphb|draconic|xphb|14|xphb": [{
    key: "wings", name: "Dragon Wings", timing: "bonus action", cost: { pool: "dragon-wings", amount: 1 }, note: "3 Sorcery Points give the use back.",
    steps: [gives(self, effect)], effect: { duration: minutes(60), ...remind("Fly Speed 60 feet, until dismissed.") },
  }],
  "subclassFeature:wild magic surge|sorcerer|xphb|wild magic|xphb|3|xphb": [
    { key: "surge", name: "Wild Magic Surge", note: "What the row you rolled leaves, on you unless it says otherwise. Rows that are not here are done at once or by hand. 57 to 60: the spell takes no concentration, so put its effect on by hand: Effect, \"No source\", \"Apply without concentration\".",
      steps: [gives(some, effect)],
      effect: { duration: minutes(1), variants: [
        surge("01-04", "More surges", { reminders: [{ context: "start", text: "Roll on the table again. 01 to 04 does nothing then." }] }),
        surge("05-08", "Visitor", remind("A friendly creature within 60 feet, run by the GM. By 1d4: Modron Duodrone, Flumph, Modron Monodrone or Unicorn. It is gone when this ends.")),
        surge("09-12", "Healing", { reminders: [{ context: "start", text: "Regains 5 Hit Points." }] }),
        surge("13-16", "Weak saves", remind("Disadvantage on saves against the next spell the Sorcerer casts that asks for one. Ends with it.")),
        surge("17-20", "Oddity", { duration: manual, ...remind("For 1 minute unless it says otherwise. By 1d8: 1 faint music within 5 feet, 2 one size larger, 3 a beard of feathers until the next sneeze, 4 can only shout, 5 illusory butterflies within 10 feet, 6 an eye on the forehead that gives Advantage on Wisdom (Perception) checks, 7 pink bubbles with every word, 8 blue skin for 24 hours or until Remove Curse.") }),
        surge("21-24", "Quick casting", remind("Spells that take an action take a Bonus Action.")),
        surge("25-28", "Astral Plane", { duration: next("source", "end"), ...remind("Away on the Astral Plane. Comes back to its space, or the nearest free one.") }),
        surge("29-32", "Highest damage", remind("The next spell that deals damage deals the most its dice can. Ends with it.")),
        surge("33-36", "Resistance", defend({ resist: allBut() })),
        surge("37-40", "Potted plant", { duration: next("source", "start"), ...impose("incapacitated"), ...defend({ vulnerable: allBut() }), ...remind("Ends at 0 Hit Points.") }),
        surge("41-44", "Teleport", remind("Can teleport up to 20 feet as a Bonus Action.")),
        surge("45-48", "Invisibility", { ...impose("invisible"), ...remind("The Sorcerer and up to three others within 30 feet. Ends on each once it attacks, deals damage or casts.") }),
        surge("49-52", "Shield", remind("Armor Class 2 higher. Magic Missile does nothing.")),
        surge("61-64", "Fiery touch", remind("A flammable nonmagical object it touches takes 1d4 Fire damage and burns, unless somebody else wears or carries it.")),
        surge("65-68", "Second life", { duration: minutes(60), ...remind("If the Sorcerer dies, it revives at once as if by Reincarnate.") }),
        surge("69-72", "Fear", { duration: next("source", "end"), ...impose("frightened"), ...remind("The GM says of what.") }),
        surge("77-80", "Poison", { duration: manual, ...impose("poisoned"), ...remind("A random creature within 60 feet, for 1d4 hours.") }),
        surge("81-84", "Light", remind("Bright Light for 30 feet. Whoever ends its turn within 5 feet is Blinded.")),
        surge("81-84-blinded", "Blinded by it", { duration: next("target", "end"), ...impose("blinded") }),
        surge("93-96", "Piercing", { ...defend({ vulnerable: ["piercing"] }), ...remind("The same for every creature within 30 feet.") }),
      ] } },
    { key: "surge-action", name: "Wild Magic Surge: 53-56", note: "One more action on this turn.", steps: [gives(self, { kind: "extraAction" })] },
  ],
};
