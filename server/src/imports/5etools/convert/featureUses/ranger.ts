import { grantSpeed, speedLimit, cover, ac, allBut, change, defend, extra, impose, manual, minutes, next, remind, repeat, WEAPON, whileConcentrating } from "../effectRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { LastingRules } from "shared/domain/dnd5e/useRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { anySlot, one, spend, type ClassUses } from "./shared.js";

// The Ranger's, which the Warcraft Hunter shares. The companions' bodies are the sheet's: here they only take their turn.

type Effect = NonNullable<FeatureUse["effect"]>;

const printed = { printed: true } as const;

const tireless: FeatureUse = {
  key: "tireless", name: "Tireless", timing: "action", cost: { pool: "tireless", amount: 1 },
  steps: [gives(self, { kind: "tempHp", amount: { dice: { base: 1, sides: 8 }, plus: [{ of: "wis" }], minimumTotal: 1 } })],
};
const veil = (boundary: "start" | "end"): FeatureUse => ({
  key: "veil", name: "Nature's Veil", timing: "bonus action", cost: { pool: "nature-s-veil", amount: 1 },
  steps: [gives(self, effect)], effect: { duration: next("source", boundary), ...impose("invisible") },
});

/** An order to a companion. It takes what it takes of the turn and changes nothing by itself. */
const command = (key: string, name: string, timing: "action" | "bonus action", note: string): FeatureUse => ({ key, name, timing, note, steps: [] });

const beguiling: FeatureUse = {
  key: "twist", name: "Beguiling Twist", timing: "reaction", note: "After you or somebody you see within 120 feet saved against being Charmed or Frightened. On another creature within 120 feet.",
  steps: [saves("wis", one, effect)],
  effect: { duration: minutes(1), ...repeat("wis"), variants: [
    { key: "charmed", name: "Charmed", rules: impose("charmed") }, { key: "frightened", name: "Frightened", rules: impose("frightened") }] },
};

/** A Reaction on damage that the table has not dealt yet. */
const braced = (key: string, name: string, note: string, rules: LastingRules & Pick<Effect, "variants">, more: Pick<FeatureUse, "cost"> = {}): FeatureUse =>
  ({ key, name, timing: "reaction", note, ...more, steps: [gives(self, effect)], effect: { duration: manual, ...rules } });

const swarm: FeatureUse = {
  key: "swarm-push", name: "Gathered Swarm", limit: "turn", limitName: "Gathered Swarm", note: "Right after your hit. On a failure it is moved up to 15 feet horizontally, as you choose.",
  steps: [saves("str", one)],
};

const UNNERVED: Effect = { duration: next("source", "start"), ...impose("frightened") };
/** One effect for the form, and the part of it that lies on those who fail the save against its aura. `armor`: Ancient Armor, by the Ranger's level. */
const wrath = (key: string, armor: number, frightened: LastingRules, more: Pick<FeatureUse, "replaces"> = {}, extra: string[] = []): FeatureUse => ({
  key, name: "Wrath of the Wild", timing: "bonus action", cost: { pool: "favored-enemy", amount: 1 }, ...more,
  note: "The aura: creatures of your choice within 10 feet, as you transform and at the start of each of your turns.",
  steps: [gives(self, effect), { ...saves("wis", some, { kind: "effect", variant: "frightened" }), when: ["cast", "casterTurnStart"] }],
  effect: {
    duration: minutes(1), endsWhen: ["sourceIncapacitated", "sourceDead"], ...change(ac(armor)),
    reminders: [
      { context: "active", text: "Prowling Retribution: when a creature within 5 feet damages you or an ally, you can make an Opportunity Attack against it." },
      ...extra.map(text => ({ context: "active" as const, text })),
    ],
    variants: [{ key: "frightened", name: "Frightened", rules: { ...change(), ...frightened, duration: next("source", "start"), endsWhen: [] } }],
  },
});

export const ranger: ClassUses = {
  "classFeature:primeval awareness|ranger|phb|3|phb": [{
    key: "awareness", name: "Primeval Awareness", timing: "action", ...anySlot(), steps: [],
    note: "For 1 minute per slot level you sense whether aberrations, celestials, dragons, elementals, fey, fiends or undead are within 1 mile, or 6 miles in favored terrain. Not where or how many.",
  }],
  "subclassFeature:ethereal step|ranger|phb|horizon walker|xge|7|xge": [
    spend("ethereal-step", "Ethereal Step", "ethereal-step", "bonus action", "Cast Etherealness until this turn ends. Track your return manually."),
  ],

  "classFeature:deft explorer improvement|ranger|phb|10|tce": [tireless],
  "classFeature:tireless|ranger|xphb|10|xphb": [tireless],
  "classFeature:nature's veil|ranger|phb|10|tce": [veil("start")],
  "classFeature:nature's veil|ranger|xphb|14|xphb": [veil("end")],
  "classFeature:favored foe|ranger|phb|1|tce": [{
    key: "favored-foe", name: "Favored Foe", cost: { pool: "favored-foe", amount: 1 }, concentration: true, note: "When your attack hits it.",
    steps: [gives(one, effect)],
    effect: { duration: minutes(1), shows: "printed", ...change(extra({ printed: true }, undefined, { of: "caster", when: "on the first hit on each of your turns" })) },
  }],

  // Beast Master
  "subclassFeature:ranger's companion|ranger|phb|beast master|phb|3|phb": [
    command("companion-command", "Command Companion", "action", "The beast takes the Attack, Dash, Disengage or Help action on your turn.")],
  "subclassFeature:exceptional training|ranger|phb|beast master|phb|7|phb": [
    command("companion-guard", "Command: Dash, Disengage or Help", "bonus action", "Only on a turn where your beast does not attack.")],
  "subclassFeature:primal companion|ranger|phb|beast master|phb|3|tce": [
    command("primal-command", "Command the Beast", "bonus action", "The beast takes an action of its stat block, or another, on your turn.")],
  "subclassFeature:primal companion|ranger|xphb|beast master|xphb|3|xphb": [
    command("primal-command", "Command the Beast", "bonus action", "The beast takes an action of its stat block, or another, on your turn.")],

  // Drakewarden
  "subclassFeature:drake companion|ranger|phb|drakewarden|ftd|3|ftd": [
    command("drake-command", "Command the Drake", "bonus action", "The drake takes an action of its stat block, or another, on its turn.")],
  "subclassFeature:drake's breath|ranger|phb|drakewarden|ftd|11|ftd": [{
    key: "drake-breath", name: "Drake's Breath", timing: "action", cost: { pool: "drake-s-breath", amount: 1 }, slot: { kind: "slot", level: 3, either: true },
    note: "A 30-foot cone from you or the drake. A slot pays once the free use is gone.",
    steps: [saves("dex", some, { kind: "damage", damageTypes: ["acid", "cold", "fire", "lightning", "poison"], amount: printed, half: true })],
  }],

  // Fey Wanderer
  "subclassFeature:beguiling twist|ranger|phb|fey wanderer|tce|7|tce": [beguiling],
  "subclassFeature:beguiling twist|ranger|xphb|fey wanderer|xphb|7|xphb": [beguiling],

  // Gloom Stalker
  "subclassFeature:dread ambusher|ranger|xphb|gloom stalker|xphb|3|xphb": [{
    key: "dreadful-strike", name: "Dreadful Strike", cost: { pool: "dreadful-strike", amount: 1 }, limit: "turn", note: "When your weapon hits.",
    steps: [gives(one, { kind: "damage", damageTypes: ["psychic"], amount: printed })],
  }],
  "subclassFeature:stalker's flurry|ranger|xphb|gloom stalker|xphb|11|xphb": [{
    key: "mass-fear", name: "Mass Fear", with: "dreadful-strike", note: "The target and every creature within 10 feet of it.",
    steps: [saves("wis", some, effect)], effect: { duration: next("source", "start"), ...impose("frightened") },
  }],

  // Horizon Walker
  "subclassFeature:spectral defense|ranger|phb|horizon walker|xge|15|xge": [
    braced("spectral-defense", "Spectral Defense", "Resist only the triggering attack on this turn. End the effect after applying its damage.",
      { ...defend({ resist: allBut() }), ...remind("End immediately after the triggering attack's damage.") })],

  // Hunter
  "subclassFeature:multiattack defense|ranger|phb|hunter|phb|7|phb": [{
    key: "multiattack-guard", name: "Multiattack Defense", note: "As a creature hits you with an attack.",
    steps: [gives(self, effect)], effect: { duration: manual, ...change(ac(4, { when: "against the later attacks of the creature that hit" })), ...remind("Ends with this turn.") },
  }],
  "subclassFeature:defensive tactics|ranger|xphb|hunter|xphb|7|xphb": [{
    key: "multiattack-defense", name: "Multiattack Defense", note: "The creature that hit you.",
    branch: { groupId: "defensive-tactics", alternativeId: "multiattack-defense" },
    steps: [gives(one, effect)], effect: { duration: manual, ...remind("Disadvantage on its other attack rolls against the Ranger. Ends with this turn.") },
  }],
  "subclassFeature:superior hunter's prey|ranger|xphb|hunter|xphb|11|xphb": [{
    key: "second-prey", name: "Superior Hunter's Prey", limit: "turn", note: "A creature you see within 30 feet of the marked one that you just damaged.",
    steps: [gives(one, { kind: "damage", damageTypes: ["force"], amount: printed })],
  }],
  "subclassFeature:superior hunter's defense|ranger|xphb|hunter|xphb|15|xphb": [
    braced("hunters-defense", "Superior Hunter's Defense", "As you take damage. Choose its type.", {
      // Nothing of its own, so that a type has to be chosen.
      variants: allBut().map(type => ({ key: type, name: type.charAt(0).toUpperCase() + type.slice(1), rules: { ...defend({ resist: [type] }), ...remind("Ends with this turn.") } })),
    })],

  // Monster Slayer
  "subclassFeature:slayer's prey|ranger|phb|monster slayer|xge|3|xge": [{
    key: "slayers-prey", name: "Slayer's Prey", timing: "bonus action", note: "A creature you see within 60 feet. End the one on an earlier target.",
    steps: [gives(one, effect)],
    effect: { duration: manual, ...change(extra("1d6", undefined, { of: "caster", with: WEAPON, when: "on the first hit each turn" })), ...remind("Until the Ranger's next rest.") },
  }],
  "subclassFeature:magic-user's nemesis|ranger|phb|monster slayer|xge|11|xge": [{
    key: "nemesis", name: "Magic-User's Nemesis", timing: "reaction", cost: { pool: "magic-user-s-nemesis", amount: 1 },
    note: "As a creature within 60 feet casts a spell or teleports. On a failure that is lost.", steps: [saves("wis", one)],
  }],

  // Swarmkeeper
  "subclassFeature:gathered swarm|ranger|phb|swarmkeeper|tce|3|tce": [swarm],
  "subclassFeature:writhing tide|ranger|phb|swarmkeeper|tce|7|tce": [{
    key: "writhing-tide", name: "Writhing Tide", timing: "bonus action", cost: { pool: "writhing-tide", amount: 1 },
    steps: [gives(self, effect)], effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"], ...change(grantSpeed("fly", 10, true)) },
  }],
  "subclassFeature:mighty swarm|ranger|phb|swarmkeeper|tce|11|tce": [
    { ...swarm, key: "swarm-topple", replaces: "swarm-push", steps: [saves("str", one, effect)], effect: { duration: manual, ...impose("prone") } },
    { key: "swarm-cover", name: "Gathered Swarm: cover", limit: "turn", limitName: "Gathered Swarm", note: "Right after your hit, in place of the other two: the swarm moves you 5 feet horizontally.",
      steps: [gives(self, effect)], effect: { duration: next("source", "start"), ...change(...cover(2)) } }],
  "subclassFeature:swarming dispersal|ranger|phb|swarmkeeper|tce|15|tce": [
    braced("dispersal", "Swarming Dispersal", "As you take damage. You then teleport up to 30 feet.",
      { ...defend({ resist: allBut() }), ...remind("Only against the damage that set this off. End it then.") }, { cost: { pool: "swarming-dispersal", amount: 1 } })],

  // Winter Walker
  "subclassFeature:fortifying soul|ranger|xphb|winter walker|frhof|7|frhof": [{
    key: "fortifying-soul", name: "Fortifying Soul", timing: "action", cost: { pool: "fortifying-soul", amount: 1 },
    note: "As many creatures you see as your Wisdom modifier, at least one.",
    steps: [gives(some, { kind: "heal", amount: { dice: { base: 1, sides: 10 }, plus: [{ of: "classLevel" }] } }, effect)],
    effect: { duration: minutes(60), ...remind("Advantage on saves to avoid or end Frightened.") },
  }],
  "subclassFeature:chilling retribution|ranger|xphb|winter walker|frhof|11|frhof": [{
    key: "retribution", name: "Chilling Retribution", timing: "reaction", cost: { pool: "chilling-retribution", amount: 1 }, note: "A creature that hit you.",
    steps: [saves("wis", one, effect)], effect: { duration: next("source", "end"), ...impose("stunned"), ...change(speedLimit(0, "stunned")) },
  }],
  "subclassFeature:frozen haunt|ranger|xphb|winter walker|frhof|15|frhof": [{
    key: "frozen-haunt", name: "Frozen Haunt", onCast: "huntersMark", cost: { pool: "frozen-haunt", amount: 1 },
    note: "Choose creatures within 15 feet. Use the trigger once on adopting the form and the turn start on each later turn. The cast already paid for the form.",
    steps: [gives(self, effect), { when: ["trigger", "casterTurnStart"], ...gives(some, { kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 2, sides: 4 } } }) }],
    effect: {
      duration: manual, ...whileConcentrating(), ...defend({ immune: ["cold"], conditionImmune: ["grappled", "prone", "restrained"] }),
      ...remind("Moves through creatures and objects as Difficult Terrain. Ending a turn inside one deals 1d10 Force damage."),
    },
  }],

  // Hollow Warden
  "subclassFeature:wrath of the wild|ranger|xphb|hollow warden|rhw|3|rhw": [wrath("wrath", 1, { ...UNNERVED, reminders: [] })],
  "subclassFeature:hungering might|ranger|xphb|hollow warden|rhw|7|rhw": [{
    key: "hungering-might", name: "Hungering Might", limit: "turn", note: "While transformed, when you hit while Bloodied.",
    steps: [gives(self, { kind: "heal", amount: { dice: { base: 1, sides: 10 }, plus: [{ of: "wis" }] } })],
  }],
  "subclassFeature:rot and violence|ranger|xphb|hollow warden|rhw|11|rhw": [
    wrath("wrath-rot", 2, { ...UNNERVED, reminders: [{ context: "active", text: "Can't regain HP or take Reactions." }] }, { replaces: "wrath" },
      ["Strangling Roots: a weapon hit can also use Sap or Slow, beside another mastery property."])],
};
