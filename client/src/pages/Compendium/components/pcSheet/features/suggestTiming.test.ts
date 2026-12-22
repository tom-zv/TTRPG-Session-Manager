import { describe, expect, test } from "vitest";
import type { PcCatalogKind, PcCatalogSection } from "shared/DTO/pcCatalog/types.js";
import type { PcTiming } from "shared/DTO/pcSheets/types.js";
import { suggestTiming } from "./suggestTiming.js";

type Case = {
  label: string;
  kind?: PcCatalogKind;
  name: string;
  sections: PcCatalogSection[];
  expected: PcTiming | undefined;
};

const CASES: Case[] = [
  // Positive 2024 & 2014 phrasings
  {
    label: "Rage: enter as a Bonus Action, extend with a Bonus Action",
    name: "Rage",
    sections: [
      { text: "You can enter it as a Bonus Action if you aren't wearing Heavy armor." },
      { text: "Take a Bonus Action to extend your Rage." },
    ],
    expected: "bonus action",
  },
  {
    label: "Bardic Inspiration: leading 'As a Bonus Action, you can'",
    name: "Bardic Inspiration",
    sections: [{ text: "As a Bonus Action, you can inspire another creature within 60 feet of yourself who can see or hear you." }],
    expected: "bonus action",
  },
  {
    label: "Cunning Action: take named actions as a Bonus Action",
    name: "Cunning Action",
    sections: [{ text: "On your turn, you can take one of the following actions as a Bonus Action: Dash, Disengage, or Hide." }],
    expected: "bonus action",
  },
  {
    label: "Fast Hands: Bonus Action listing Utilize or Magic action options",
    kind: "subclassFeature",
    name: "Fast Hands",
    sections: [{ text: "As a Bonus Action, you can do one of the following.\nUse an Object. Take the Utilize action, or take the Magic action to use a magic item that requires that action." }],
    expected: "bonus action",
  },
  {
    label: "Divine Spark: 2024 'As a Magic action'",
    name: "Divine Spark",
    sections: [{ text: "As a Magic action, you point your Holy Symbol at another creature you can see within 30 feet of yourself and focus divine energy at it." }],
    expected: "action",
  },
  {
    label: "Healer: 'as a Utilize action'",
    kind: "feat",
    name: "Healer",
    sections: [{ title: "Battle Medic", text: "If you have a Healer's Kit, you can expend one use of it and tend to a creature within 5 feet of yourself as a Utilize action." }],
    expected: "action",
  },
  {
    label: "2014 phrasing: 'As an action, you can'",
    kind: "subclassFeature",
    name: "Eyes of Night",
    sections: [{ text: "As an action, you can magically share the darkvision of this feature with willing creatures." }],
    expected: "action",
  },
  {
    label: "2014 phrasing: 'you can use your bonus action to'",
    kind: "subclassFeature",
    name: "Second Wind (2014)",
    sections: [{ text: "On your turn, you can use your bonus action to regain hit points equal to 1d10 + your fighter level." }],
    expected: "bonus action",
  },
  {
    label: "2024 phrasing: 'you can take a Reaction to'",
    name: "Deflect Attacks",
    sections: [{ text: "When an attack roll hits you and its damage includes Bludgeoning, Piercing, or Slashing damage, you can take a Reaction to reduce the attack's total damage against you." }],
    expected: "reaction",
  },
  {
    label: "2014 phrasing: 'you can use your reaction to'",
    kind: "subclassFeature",
    name: "Halo of Spores",
    sections: [{ text: "When a creature you can see moves into a space within 10 feet of you, you can use your reaction to deal 1d4 necrotic damage to that creature." }],
    expected: "reaction",
  },
  {
    label: "Multiple actions sharing one timing (Monk's Focus combined)",
    name: "Monk's Focus",
    sections: [
      { title: "Flurry of Blows", text: "You can expend 1 Focus Point to make two Unarmed Strikes as a Bonus Action." },
      { title: "Patient Defense", text: "You can take the Disengage action as a Bonus Action." },
      { title: "Step of the Wind", text: "You can take the Dash action as a Bonus Action." },
    ],
    expected: "bonus action",
  },
  {
    label: "Dismissing early with another timing does not conflict with activation",
    kind: "subclassFeature",
    name: "Bottled Respite",
    sections: [{ text: "As an action, you can magically vanish and enter your vessel. You exit the vessel early if you use a bonus action to leave." }],
    expected: "action",
  },
  {
    label: "Ending condition 'until you end them (no action required)' does not suppress Bonus Action",
    kind: "subclassFeature",
    name: "Avenging Angel",
    sections: [{ text: "As a Bonus Action, you gain the benefits below for 10 minutes or until you end them (no action required)." }],
    expected: "bonus action",
  },

  // Traps that must return undefined
  {
    label: "Container kind: class",
    kind: "class",
    name: "Barbarian",
    sections: [{ text: "As a Bonus Action, you can enter a Rage." }],
    expected: undefined,
  },
  {
    label: "Container kind: subclass, species, lineage, background",
    kind: "species",
    name: "Elf",
    sections: [{ text: "As a Bonus Action, you can step through mist." }],
    expected: undefined,
  },
  {
    label: "Someone else's Reaction and Opportunity Attacks",
    kind: "optionalFeature",
    name: "Maneuvering Attack",
    sections: [{ text: "That creature can use its Reaction to move up to half its Speed without provoking an Opportunity Attack from the target of your attack." }],
    expected: undefined,
  },
  {
    label: "Someone else's action after leading 'As an action'",
    kind: "subclassFeature",
    name: "Experimental Elixir",
    sections: [{ text: "As an action, a creature can drink the elixir or administer it to an incapacitated creature." }],
    expected: undefined,
  },
  {
    label: "Target restriction: can't take Reactions",
    kind: "classFeature",
    name: "Daze",
    sections: [{ text: "The target can't take Reactions and on its next turn can do only one of the following: move or take an action or a Bonus Action." }],
    expected: undefined,
  },
  {
    label: "Timing that only modifies another feature's Bonus Action",
    name: "Tactical Shift",
    sections: [{ text: "Whenever you activate your Second Wind with a Bonus Action, you can move up to half your Speed without provoking Opportunity Attacks." }],
    expected: undefined,
  },
  {
    label: "Timing that only modifies a spell's casting time",
    kind: "optionalFeature",
    name: "Quickened Spell",
    sections: [{ text: "When you cast a spell that has a casting time of an action, you can spend 2 Sorcery Points to change the casting time to a Bonus Action for this casting." }],
    expected: undefined,
  },
  {
    label: "Timing that only ends or dismisses an effect early",
    kind: "subclassFeature",
    name: "Dismissal Note",
    sections: [{ text: "You can dismiss it early as an action." }],
    expected: undefined,
  },
  {
    label: "Wrapper listing options with different timings",
    kind: "feat",
    name: "Polearm Master",
    sections: [
      { title: "Pole Strike", text: "Immediately after you take the Attack action, you can use a Bonus Action to make a melee attack with the opposite end." },
      { title: "Reactive Strike", text: "You can take a Reaction to make one melee attack against a creature that enters your reach." },
    ],
    expected: undefined,
  },
  {
    label: "Wrapper referring to separate options (Channel Divinity)",
    name: "Channel Divinity",
    sections: [{ text: "You start with two such effects: Divine Spark and Turn Undead, each of which is described below." }],
    expected: undefined,
  },
  {
    label: "Attack rider with no action of its own (Extra Attack / Sneak Attack / Reckless Attack)",
    name: "Extra Attack",
    sections: [{ text: "You can attack twice instead of once whenever you take the Attack action on your turn." }],
    expected: undefined,
  },
  {
    label: "Passive feature with Opportunity Attack mention",
    kind: "feat",
    name: "Sentinel",
    sections: [{ text: "Immediately after a creature within 5 feet of you takes the Disengage action, you can make an Opportunity Attack against that creature." }],
    expected: undefined,
  },
  {
    label: "Longer activity (1 minute rite / Short Rest)",
    name: "Magical Cunning",
    sections: [{ text: "You can perform an esoteric rite for 1 minute. At the end of it, you regain expended Pact Magic spell slots. Also works during a Short Rest." }],
    expected: undefined,
  },
  {
    label: "Random table rows mentioning Bonus Action are ignored",
    kind: "subclassFeature",
    name: "Wild Magic Surge",
    sections: [{ text: "Once per turn, roll 1d20 after casting a Sorcerer spell.\n41–44 | For the next minute, you can teleport up to 20 feet as a Bonus Action on each of your turns." }],
    expected: undefined,
  },
  {
    label: "A sourced link does not make its line a table row",
    name: "Tinker's Magic",
    sections: [{ text: "As a Magic action while holding {@item Tinker's Tools|XPHB}, you can create one item." }],
    expected: "action",
  },
  {
    label: "A list item's marker and lead-in do not hide its action",
    name: "Listed",
    sections: [{ text: "- **Sting.** As a Bonus Action, you sting a creature.\n\n| d4 | Effect |\n| 1 | As a Reaction, you flee. |" }],
    expected: "bonus action",
  },
  {
    label: "No action required conversion",
    name: "Wild Resurgence",
    sections: [{ text: "You can expend one use of Wild Shape (no action required) to give yourself a level 1 spell slot." }],
    expected: undefined,
  },
];

describe("suggestTiming", () => {
  test.each(CASES)("$label", ({ kind = "classFeature", name, sections, expected }) => {
    expect(suggestTiming({ kind, name, sections })).toBe(expected);
  });

  test.each(["class", "subclass", "species", "lineage", "background"] as const)(
    "never suggests a timing for container kind %s",
    kind => {
      expect(suggestTiming({ kind, name: "Container", sections: [{ text: "As a Bonus Action, you can activate this." }] })).toBeUndefined();
    },
  );
});
