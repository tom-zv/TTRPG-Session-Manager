import { isDeepStrictEqual } from "node:util";
import { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";
import type { EffectDuration, EffectSave } from "shared/DTO/effects/types.js";
import { isStandardCondition, type StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { SpellCast, SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import { MOMENTS, type Amount, type Moment, type UseAbility, type UseResult, type UseStep, type UseTargets, type UseTest } from "shared/domain/dnd5e/useRules.js";
import { asArray, asString, isRecord, unique } from "./primitives.js";

/**
 * Derives what casting a spell does (shared/domain/dnd5e/spellCast.ts) from the tags and the regular wording of the
 * rules text. It reads sentence by sentence: a sentence asks for a test, says what follows from it, or names a later
 * moment. What it cannot read it leaves out, and spellRules.ts holds the few revised spells it reads wrong.
 */

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const NUMBER = `(?:${NUMBER_WORDS.slice(1).join("|")}|twenty|\\d+)`;
const toNumber = (text: string) => {
  const word = text.toLowerCase();
  return word === "twenty" ? 20 : NUMBER_WORDS.includes(word) ? NUMBER_WORDS.indexOf(word) : Number(word);
};

const DAMAGE = `(?:${BUILT_IN_VOCABULARY.damageType.join("|")})`;
const DAMAGE_LIST = `${DAMAGE}(?:(?:, or |, | or )${DAMAGE})*`;
const TYPES = "aberration|beast|celestial|construct|dragon|elemental|fey|fiend|giant|humanoid|monstrosity|ooze|plant|undead";
const MODIFIER = "(?: (?:plus|\\+) your spellcasting (?:ability )?modifier)";
/** `[2d8 + 3]` is a dice tag and `<prone>` a condition tag, after `plainText`. */
const DICE = "\\[(\\d+)d(\\d+)(?: ?\\+ ?(\\d+))?\\]";
const CONDITIONS = "<\\w+>(?:(?:, and |, or |, | and | or )(?:the )?<\\w+>)*";

const words = (pattern: string, text: string) => unique(Array.from(text.matchAll(new RegExp(pattern, "gi")), match => match[0].toLowerCase()));

// ─── Text ─────────────────────────────────────────────────────────────────────

/** Rules text as words, with only dice and conditions still marked. */
function plainText(text: string): string {
  let result = text;
  for (let previous = ""; previous !== result;) {
    previous = result;
    result = result.replace(/\{@(\w+) ([^{}]*)\}/g, (_, tag: string, body: string) => {
      const parts = body.split("|");
      if (tag === "damage" || tag === "dice") return `[${parts[0]}]`;
      if (tag === "scaledamage" || tag === "scaledice") return `[scale ${body.replaceAll("|", "/")}]`;
      if (tag === "condition") return `<${parts[0].toLowerCase()}>`;
      return tag !== "filter" && parts[2] ? parts[2] : parts[0];
    });
  }
  return result;
}

/** The sentences of the main text. A named option, a list and a table hold alternatives, which one cast never has all of. */
function sentences(value: unknown, options = false): string[] {
  return asArray(value).flatMap((entry): string[] => {
    if (typeof entry === "string") return plainText(entry).replace(/ \([^()]*\)/g, "").split(/(?<=[.!?])\s+/);
    if (!isRecord(entry) || entry.type === "table" || entry.type === "statblock") return [];
    const nested = entry.type === "list" || entry.name !== undefined;
    return nested && !options ? [] : sentences(entry.entries ?? entry.items ?? entry.entry, options);
  });
}

// ─── Amounts ──────────────────────────────────────────────────────────────────

function amountOf(count: string, sides: string, flat?: string, modifier?: string): Amount {
  return {
    dice: { base: Number(count), sides: Number(sides) },
    ...(flat ? { flat: { base: Number(flat) } } : {}),
    ...(modifier ? { modifier: true as const } : {}),
  };
}

type Found<T> = T & { index: number; end: number };

/** Every damage roll in a text, in order. `types` stands in where the text says "the chosen type". */
function damageIn(text: string, types: string[]): Found<{ damageTypes: string[]; amount: Amount }>[] {
  const found = [
    // "8d6 Fire damage", "2d8 damage of the chosen type", "4d12 plus your spellcasting ability modifier Force damage"
    ...Array.from(text.matchAll(new RegExp(`${DICE}(${MODIFIER})?(?: extra)?(?: (${DAMAGE_LIST}))? damage\\b`, "gi")), match => ({
      index: match.index, end: match.index + match[0].length, named: match[5],
      amount: amountOf(match[1], match[2], match[3], match[4]),
    })),
    // "Force damage equal to 4d12 plus your spellcasting ability modifier"
    ...Array.from(text.matchAll(new RegExp(`(${DAMAGE_LIST}) damage(?: to \\w+ \\w+)? equal to ${DICE}(${MODIFIER})?`, "gi")), match => ({
      index: match.index, end: match.index + match[0].length, named: match[1],
      amount: amountOf(match[2], match[3], match[4], match[5]),
    })),
    // "20 Radiant damage"
    ...Array.from(text.matchAll(new RegExp(`(?<![\\d+] ?)\\b(\\d+) (${DAMAGE_LIST}) damage`, "gi")), match => ({
      index: match.index, end: match.index + match[0].length, named: match[2], amount: { flat: { base: Number(match[1]) } } as Amount,
    })),
  ].sort((a, b) => a.index - b.index);

  const result: Found<{ damageTypes: string[]; amount: Amount }>[] = [];
  for (const { named, ...roll } of found) {
    const damageTypes = named ? words(DAMAGE, named) : types;
    if (damageTypes.length === 0) continue;
    const last = result.at(-1);
    // "3d8 Radiant damage or 3d8 Necrotic damage" is one roll with a choice of type.
    if (last && /\bor\b/.test(text.slice(last.end, roll.index)) && JSON.stringify(last.amount) === JSON.stringify(roll.amount)) {
      last.damageTypes = unique([...last.damageTypes, ...damageTypes]);
      last.end = roll.end;
    } else result.push({ ...roll, damageTypes });
  }
  return result;
}

function recoveryIn(text: string): (UseResult & { on: "always" })[] {
  const shared = /divide[ds]?\b/.test(text) ? { shared: true as const } : {};
  const results: (UseResult & { on: "always" })[] = [];
  const temporary = new RegExp(`(?:${DICE}|(\\d+)) Temporary Hit Points`, "i").exec(text);
  if (temporary) {
    const amount = temporary[4] ? { flat: { base: Number(temporary[4]) } } : amountOf(temporary[1], temporary[2], temporary[3]);
    results.push({ on: "always", kind: "tempHp", amount, ...shared });
  } else if (/gains? a number of Temporary Hit Points equal to/i.test(text)) {
    results.push({ on: "always", kind: "tempHp", amount: "byHand" });
  }
  const healed = new RegExp(`(?:regains?|restor(?:e|es|ing)) (?:up to )?(?:(?:a number of )?Hit Points equal to )?(?:${DICE}(${MODIFIER})?|(\\d+))(?: Hit Points?|(?<=modifier)|(?<=\\])(?=[.,]))`, "i").exec(text);
  const revived = /(?:revives?|returns? to life) with (?:(\d+)|all its) Hit Points?/i.exec(text) ?? /revived with (?:(\d+)|all its) Hit Points/i.exec(text);
  if (revived) {
    results.push({ on: "always", kind: "life", becomes: "alive" },
      { on: "always", kind: "heal", amount: revived[1] ? { flat: { base: Number(revived[1]) } } : "full" });
  } else if (/regains? all (?:its |their )?Hit Points/i.test(text)) results.push({ on: "always", kind: "heal", amount: "full" });
  else if (healed) {
    const amount = healed[5] ? { flat: { base: Number(healed[5]) } } : amountOf(healed[1], healed[2], healed[3], healed[4]);
    results.push({ on: "always", kind: "heal", amount, ...shared });
  }
  else if (/\bregains? (?:a number of )?Hit Points equal to\b/i.test(text)) results.push({ on: "always", kind: "heal", amount: "byHand" });
  if (/becomes? Stable/i.test(text)) results.push({ on: "always", kind: "life", becomes: "stable" });
  return results;
}

// ─── Conditions ───────────────────────────────────────────────────────────────

const conditionNames = (text: string) => unique(Array.from(text.matchAll(/<(\w+)>/g), match => match[1])).filter(isStandardCondition);

/**
 * Conditions a sentence gives, not the ones it mentions, cures or protects from. `tested`: they follow from a test,
 * where older books say that a target "becomes", "is" or "is knocked" so.
 */
function conditionsGiven(text: string, tested: boolean): StandardCondition[] {
  const given = new RegExp(`(?:\\b(?:have|has|you gain|falls?${tested ? "|becomes?|is|knocked" : ""})(?: also)?(?: the)? )(${CONDITIONS})(?! (?:creature|target)s?\\b)`, "gi");
  return unique(Array.from(text.matchAll(given)).filter(match =>
    !/\b(?:if|while|when|that|who|which|already|immun\w*|avoid|ends?|can't|nor)\b[^,.]*$/i.test(text.slice(0, match.index + match[0].indexOf("<"))))
    .flatMap(match => conditionNames(match[1])));
}

/** "End the Poisoned condition on it", "one condition: Blinded, Deafened or Poisoned". */
function conditionsEnded(text: string): (UseResult & { kind: "end" }) | undefined {
  if (/saving throw|\bsaves?\b/i.test(text)) return undefined;
  const conditions = conditionNames(text);
  if (/\bends? (?:one|the)\b|\bends <|conditions? removed|\bcondition ends\b|\bcures?\b|remove one/i.test(text) && conditions.length > 0) {
    return { on: "always", kind: "end", conditions, ...(/\bone\b/.test(text) && conditions.length > 1 ? { one: true as const } : {}) };
  }
  return /\bcurses? affecting\b|\bspell of level \d or lower on the target ends\b/i.test(text) ? { on: "always", kind: "end" } : undefined;
}

// ─── Tests, moments and targets ───────────────────────────────────────────────

const ABILITY: Record<string, UseAbility> = { strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha" };
const SAVE = new RegExp(`(?:makes?|making|succeeds? on|fails) (?:an? |another )?(?:DC )?(?:\\d+ )?(${Object.keys(ABILITY).join("|")}) saving throw(?!s)`, "i");
const ATTACK = /makes? (?:a|one) (ranged|melee) spell attack/i;
const HP_LIMIT = /(?:target|creature|it) has (\d+) Hit Points or fewer/i;

function testIn(text: string): { test: UseTest; index: number; end: number } | undefined {
  const found = ATTACK.exec(text) ?? SAVE.exec(text) ?? HP_LIMIT.exec(text);
  if (!found) return undefined;
  const word = found[1].toLowerCase();
  const test: UseTest = word === "ranged" || word === "melee" ? { kind: "attack", reach: word }
    : word in ABILITY ? { kind: "save", ability: ABILITY[word] } : { kind: "hp", atMost: Number(word) };
  return { test, index: found.index, end: found.index + found[0].length };
}

/** How long something stays, which is no later moment of its own. */
const UNTIL = /\b(?:until|before) (?:the )?(?:end|start) of [^,.;]*/gi;

const PHRASES: [Moment, RegExp][] = [
  ["enters", /\benters?\b|\bmoves? (?:in)?to (?:or within |a space within|its space|a creature's space|the )|into (?:a creature's|the) space|first time on a turn/i],
  ["targetTurnStart", /\bstarts? (?:its|their) turn\b|\bstart of (?:each of )?(?:its|the target's) (?:next )?turns?/i],
  ["targetTurnEnd", /\bends? (?:its|their) turn\b|\bend of (?:each of )?(?:its|the target's) (?:next )?turns?/i],
  ["casterTurnStart", /\bstart of (?:each of )?your turns?/i],
  ["casterTurnEnd", /\bend of (?:each of )?your turns?/i],
  ["bonusAction", /\b(?:as|can (?:take|use)) (?:a|your) Bonus Action\b/i],
  ["reaction", /\bcan take a Reaction to\b/i],
  ["action", /\b(?:as|can (?:take|use)) (?:an?|your) (?:Magic )?action\b/i],
  ["trigger", /\bwhen(?:ever)? [^.]*\bhits (?:you|an affected)\b|\bif [^.]*\bhits you\b|\bwhen the spell ends\b|\bany creature who targets\b/i],
];

const momentsIn = (text: string) => PHRASES.filter(([, pattern]) => pattern.test(text)).map(([time]) => time);

function laterTimes(sentence: string): Moment[] {
  const text = sentence.replace(UNTIL, "");
  const found = testIn(text);
  // After a test only "when it ends its turn there" names the moment. Anything else is what the target then suffers.
  const words = found ? text.slice(0, found.index) + (/\b(?:when|whenever|if)\b.*/i.exec(text.slice(found.end))?.[0] ?? "") : text;
  const times = momentsIn(words);
  return times.length === 0 && /^On each of your turns\b/.test(words) ? ["trigger"] : times;
}

/** A sentence that asks for the cast's own test or damage again. */
const SAME_SAVE = /\b(?:that|this|the|the same) sav(?:e|ing throw)\b(?! DC)|\battack again\b|\brepeat the attack\b|\bmake the attack\b|\bway again\b|\btarget another creature\b/i;
const SAME_DAMAGE = /\b(?:this|the same) damage\b|\bdamage again\b/i;
/** The save an affected target repeats, which is the effect's unless it hurts. */
const REPEATED = /\brepeats? the sav|\banother \w+ saving throw|^(?:At the (?:end|start) of each of its turns|For the duration), [^.]*\bsaving throw|\bsaving throw at the (?:end|start) of each of its turns/i;
/** Later news about an effect that is already there. */
const AFTERWARDS = /\bthree\b[^.]*\b(?:sav|fail|success)|\bsecond save\b|\bkilled by\b|\bto 0 Hit Points\b|^When the spell ends|\b(?:was|were) \w+ing\b/i;
/** More damage on somebody's own hits belongs to the effect. */
const RIDER = /\bwhen(?:ever)? (?:it|you|the target) hits?\b|\bwhen you hit an?\b|\bwhen hitting with\b|\battacks? [^.]*\bdeals? (?:an )?extra|\bweapon [^.]*\bdeals? (?:an )?extra|\byou deal an extra|\bwith (?:its|your) \w+ (?:weapons|attacks)\b/i;
/** Words for those the spell is on, not for whoever comes along. */
const RECIPIENT = /\b(?:the|each|an?) (?:\w+ )?target\b|\baffected creature\b|\bof its next turn\b/i;
/** What only happens if something else goes wrong. */
const CONDITIONAL = /^(?:(?:In addition|However), )?(?:if|each time|whenever|when)\b/i;
const AT_CAST = /\bwhen you cast (?:the|this) spell\b|\bappears\b|\bif the wall cuts\b/i;

const CREATURE = `(?:creatures?|targets?|${TYPES.replace("|plant", "")}s?)`;

/** `asked`: the sentence with the test, where "each creature" counts before any other and "the target" was named before. */
function targetsIn(text: string, asked = false): Extract<UseTargets, { who: "creatures" }> | undefined {
  const adjectives = "(?:(?:willing|falling|other|dead|Tiny|Small|Large|Huge|nearby) )*";
  const patterns: [string, (match: RegExpExecArray) => number | null][] = [
    [`\\b(?:each|every|any|all) (?:other )?${CREATURE.replace("targets?|", "")}\\b|\\bany number of (?:willing )?${CREATURE}\\b|through a creature's space|(?<!\\w )\\b(?:creatures of your choice|creatures in|creatures (?:standing |fully )?(?:in|within) (?:the|it|that))\\b`, () => null],
    [`\\b(you and )?(?:up to|as many as) (${NUMBER}) ${adjectives}${CREATURE}\\b`, match => toNumber(match[2]) + (match[1] ? 1 : 0)],
    [`\\b(${NUMBER}) or fewer ${CREATURE}\\b`, match => toNumber(match[1])],
    [`\\b(?:an?|one|another${asked ? "" : "|the"}) ${adjectives}${CREATURE}\\b(?!'s)`, () => 1],
  ];
  const found = patterns.flatMap(([pattern, count], rank) => {
    const match = new RegExp(pattern, "i").exec(text);
    return match ? [{ index: asked && rank === 0 ? -1 : match.index, text: match[0], count: count(match) }] : [];
  }).sort((a, b) => a.index - b.index)[0];
  if (!found) return undefined;
  const creatureTypes = words(`\\b(?:${TYPES})`, found.text);
  return { who: "creatures", count: found.count === null ? null : { base: found.count }, ...(creatureTypes.length > 0 ? { creatureTypes } : {}) };
}

// ─── Reading ──────────────────────────────────────────────────────────────────

/** `conditions`: what the text says the effect imposes there. They tell which part of the effect it is. */
type ReadResult = UseResult & { conditions?: StandardCondition[] };
type ReadStep = Omit<UseStep, "results" | "when"> & { results: ReadResult[] };
/** `follows`: it comes from what the cast left on its targets. `named`: its words are about the target, whom an effect may be on. */
type ReadLater = ReadStep & { when: Moment[]; follows?: true; named?: true };

interface Draft {
  step: ReadStep;
  /** Absent for what happens at the cast. */
  when?: Moment[];
  /** The words its targets are named in, from the last to the first place to look. */
  text: string;
  /** The outcome the text is talking about. */
  on: UseResult["on"];
  /** A repeat save of the effect, kept only if it also hurts or heals. */
  repeated?: true;
}

const LANDED = /\bon a hit\b|\bon a failed save\b|\bif (?:it|the \w+) fails\b|\bif the save fails\b/i;
const RESISTED = /\bon a miss\b|\bon a successful (?:save|one)\b|\botherwise\b|\bif it succeeds\b/i;
const HALF = /\bhalf (?:as much|the (?:initial )?damage|of the)\b/i;
/** Words for something that stays, in a clause about what a target suffers. */
const STAYS = /\bfor the duration\b|\buntil\b|\bfor \d+ (?:minute|hour|day|round)s?\b|\bcan't\b|\bnext (?:attack roll|saving throw|turn)\b|\baffected by\b|\bmaximum is reduced\b/i;
const HARMLESS = /\b(?:unaffected|isn't affected|no effect|you can't|(?<!until the )spell ends|immune to this spell)\b|half as much|half the/i;

function addEffect(step: ReadStep, on: UseResult["on"], conditions: StandardCondition[] = []) {
  const same = step.results.find(result => result.kind === "effect" && result.on === on);
  if (!same) step.results.push({ on, kind: "effect", ...(conditions.length > 0 ? { conditions } : {}) });
  else if (conditions.length > 0) same.conditions = unique([...same.conditions ?? [], ...conditions]);
}

/** What one clause says happens to a target on that outcome. */
function readClause(draft: Draft, clause: string, on: UseResult["on"], types: string[]): ReadLater[] {
  const { step } = draft;
  const delayed: ReadLater[] = [];
  for (const { damageTypes, amount, index, end } of damageIn(clause, types)) {
    // The price a caster pays is not what the spell does to its target.
    if (step.test === null && /\byou take\b[^,.]*$/i.test(clause.slice(0, index))) continue;
    // "and 2d4 Acid damage at the end of its next turn" comes later, for the same targets.
    const moment = /^ at the (?:end|start) of [\w ]*/.exec(clause.slice(end));
    if (moment && !draft.when) {
      const times = laterTimes(moment[0]);
      delayed.push({ when: times.length > 0 ? times : ["trigger"], follows: true, targets: { who: "creatures", count: null }, test: null, results: [{ on: "always", kind: "damage", damageTypes, amount }] });
    }
    // Damage of its own for those who resist is named with them. After "half as much" a later roll is about something else.
    else if (on !== "resisted" || RESISTED.test(clause)) step.results.push({ on, kind: "damage", damageTypes, amount });
  }
  for (const result of recoveryIn(clause)) step.results.push({ ...result, on });
  if (step.test?.kind === "hp" && /\bdies\b/i.test(clause)) step.results.push({ on, kind: "life", becomes: "dead" });
  return delayed;
}

function readSentence(draft: Draft, sentence: string, types: string[]): ReadLater[] {
  const { step } = draft;
  const found = testIn(sentence);
  const delayed: ReadLater[] = [];
  let rest = sentence;
  if (found) {
    if (step.test === null) {
      delayed.push(...readClause(draft, sentence.slice(0, found.index), "always", types));
      step.test = found.test;
    }
    draft.on = "landed";
    rest = sentence.slice(found.end);
  }
  const marked = LANDED.test(rest) || RESISTED.test(rest);
  // "On a hit", "or half as much on a successful one", "Otherwise": each part of the sentence has its outcome.
  for (const clause of rest.split(/(?<=[,;] |damage )(?=and |or half|on a |or on a )/i)) {
    if (step.test && RESISTED.test(clause) && !LANDED.test(clause)) draft.on = "resisted";
    else if (step.test && LANDED.test(clause)) draft.on = "landed";
    delayed.push(...readClause(draft, clause, step.test ? draft.on : "always", types));
  }
  if (step.test && step.test.kind !== "hp" && HALF.test(rest)) {
    for (const result of step.results) if (result.kind === "damage" && result.on === "landed") result.half = true;
  }
  if (step.test === null) {
    const ended = conditionsEnded(sentence);
    if (ended) { step.results.push(ended); return delayed; }
  }
  if (AFTERWARDS.test(sentence) || RIDER.test(sentence)) return delayed;
  // A sentence names one outcome for what stays: the first it speaks of after the test.
  const outcome = !step.test ? "always" : LANDED.test(rest) ? "landed" : RESISTED.test(rest) && !/\botherwise\b/i.test(rest) ? "resisted" : found ? "landed" : draft.on;
  const [first, other] = rest.split(/\bOtherwise\b/i);
  const conditions = conditionsGiven(first, step.test !== null);
  if (conditions.length > 0) addEffect(step, outcome, conditions);
  else if (step.test && (found || marked) && other === undefined && STAYS.test(rest) && !HARMLESS.test(rest.replace(/,? or half as much[^,.]*|\bhalf as much damage\b/gi, ""))) addEffect(step, outcome);
  if (other !== undefined && step.test && STAYS.test(other)) addEffect(step, "resisted", conditionsGiven(other, true));
  return delayed;
}

// ─── Higher slots ─────────────────────────────────────────────────────────────

type Roll = { amount: Amount };

/** The rolls the text names, or every one with that die where it names none. */
function growDice(rolls: Roll[], count: number, sides: number, bases: string[] = []) {
  const dice = rolls.flatMap(({ amount }) => amount.dice?.sides === sides ? [amount.dice] : []);
  const printed = dice.filter(die => bases.includes(`${die.base}d${sides}`));
  for (const die of printed.length > 0 ? printed : dice) die.perLevel = count;
}

function growFlat(rolls: Roll[], count: number) {
  for (const { amount } of rolls) if (amount.flat) amount.flat.perLevel = count;
}

/** Adds what each slot level or cantrip tier gives to the amounts. */
function scaleAmounts(steps: ReadStep[], later: ReadStep[], higher: string) {
  const rollsOf = (some: ReadStep[]) => some.flatMap(step => step.results).flatMap(result =>
    "amount" in result && typeof result.amount === "object" ? [{ result, amount: result.amount }] : []);
  for (const sentence of higher.split(/(?<=\.)\s+/)) {
    const tags = Array.from(sentence.matchAll(/\[scale ([^/\]]*)\/([^/\]]*)\/(\d+)(?:d(\d+))?\]/g));
    const named = words(DAMAGE, sentence);
    const recovers = /healing|\bheal\b|Hit Points/i.test(sentence);
    const rolls = rollsOf(/\binitial (?:\w+ )?damage\b/i.test(sentence) ? steps : [...steps, ...later]);
    const fits = rolls.filter(({ result }) => result.kind === "damage"
      ? named.length > 0 ? result.damageTypes.some(type => named.includes(type)) : !recovers || /damage/i.test(sentence)
      : recovers);
    for (const [, printed, levels, added, die] of tags) {
      // "every two slot levels" has no place in the format, so such a spell keeps its base amount.
      if (levels.includes(",")) continue;
      if (!die) { growFlat(fits, Number(added)); continue; }
      const bases = printed.split(";").map(base => base.trim());
      growDice(fits, Number(added), Number(die), bases);
    }
    if (tags.length > 0) continue;
    const [count, sides] = /increases? by \[(\d+)d(\d+)\]/.exec(sentence)?.slice(1).map(Number) ?? [];
    if (count) growDice(fits, count, sides);
    else if (/increases? by one die/i.test(sentence)) for (const { amount } of fits) if (amount.dice) amount.dice.perLevel = 1;
    const flat = /increases? by (\d+) for each|gain (\d+) additional Temporary/i.exec(sentence)?.slice(1).find(Boolean);
    if (flat) growFlat(fits, Number(flat));
  }
}

const UNITS = "(?:dart|ray|beam|bolt|mote|meteor|missile|shard|blast)s?";

function scaleTargets(steps: ReadStep[], text: string, higher: string) {
  const targets = steps.map(step => step.targets).find(entry => entry.who === "creatures");
  if (targets?.who !== "creatures") return;
  // The 2014 cantrip prints its further beams in the text itself, which speaks of one before.
  if (new RegExp(`\\btwo ${UNITS} at 5th level`, "i").test(text)) {
    targets.count = { base: 1, perLevel: 1 };
    targets.repeat = true;
    return;
  }
  const units = new RegExp(`\\b(an|${NUMBER}) (?:more|additional) ${UNITS}(?: of \\w+|, and [^.]*)? for each|\\btwo ${UNITS} at level 5`, "i").exec(higher);
  if (units) {
    const several = new RegExp(`\\b(${NUMBER}) (?:\\w+ ){0,2}${UNITS}\\b`, "i").exec(text);
    targets.count = { base: several ? toNumber(several[1]) : 1, perLevel: units[1] && units[1].toLowerCase() !== "an" ? toNumber(units[1]) : 1 };
    targets.repeat = true;
    return;
  }
  const more = new RegExp(`\\b(${NUMBER}) (?:additional |more |willing )*${CREATURE}\\b[^.]*for each`, "i").exec(higher);
  if (more && targets.count) targets.count.perLevel = toNumber(more[1]);
}

/** What the caster heals while hurting somebody else is a step on the caster. */
function drained<Step extends ReadStep>(step: Step, about: string): Step[] {
  const own = /\byou regain\b/i.test(about);
  const heals = (result: ReadResult) => result.kind === "heal" && (own || result.amount === "byHand");
  if (!step.results.some(result => result.kind === "damage") || !step.results.some(heals)) return [step];
  return [
    { ...step, results: step.results.filter(result => !heals(result)) },
    { ...step, targets: { who: "self" }, test: null, results: step.results.filter(heals).map(result => ({ ...result, on: "always" })) },
  ];
}

// ─── The whole spell ──────────────────────────────────────────────────────────

/** Creatures a lasting spell is put on without a test. */
function chosenIn(text: string[], onHit: boolean) {
  if (onHit) return { who: "creatures" as const, count: { base: 1 } };
  const picked = new RegExp(`\\byou touch (?:a|one|another) ${CREATURE}|\\b${CREATURE} (?:that )?you touch\\b|\\bwilling ${CREATURE}|\\b(?<!\\bor a )${CREATURE} (?:of your choice|(?:that |who )?you can see within|within range)`, "i");
  const sentence = text.find(part => picked.test(part) && !/^(?:When you cast|If)\b|\bresembles\b|\bunoccupied space\b/.test(part));
  return sentence && targetsIn(sentence);
}

// ─── What it leaves ───────────────────────────────────────────────────────────

const MINUTES: Record<string, number> = { minute: 1, hour: 60, day: 1440 };
/** Conditions somebody ends alone, whatever happens to the spell. */
const SHAKEN_OFF: StandardCondition[] = ["prone"];

/** How long the effect stays: the spell's own duration, or what the text says for an instantaneous one. */
function durationIn(spell: Record<string, unknown>, text: string): EffectDuration {
  const timed = asArray(spell.duration).filter(isRecord).find(entry => entry.type === "timed")?.duration;
  if (isRecord(timed) && typeof timed.amount === "number") {
    const unit = asString(timed.type) ?? "";
    const clock = { anchor: "source", boundary: "start" } as const;
    if (unit === "round") return { kind: "rounds", count: timed.amount, ...clock };
    if (Object.hasOwn(MINUTES, unit)) return { kind: "minutes", count: timed.amount * MINUTES[unit], ...clock };
  }
  const next = /\buntil the (start|end) of (your|its|the target's) next turn\b/i.exec(text);
  return next ? { kind: "nextTurn", anchor: next[2].toLowerCase() === "your" ? "source" : "target", boundary: next[1].toLowerCase() === "start" ? "start" : "end" }
    : { kind: "manual" };
}

const effectsOf = (step: ReadStep) => step.results.filter(result => result.kind === "effect");
const onSelf = (step: ReadStep) => step.targets.who === "self";

/** The effect of a spell nobody wrote one for. A condition from an area the caster keeps up is a part of its own. */
function readEffect(spell: Record<string, unknown>, text: string, steps: ReadStep[], saves: EffectSave[]): SpellEffect | undefined {
  if (!steps.some(step => effectsOf(step).length > 0)) return undefined;
  const held = steps.some(step => onSelf(step) && effectsOf(step).length > 0);
  const given = steps.filter(step => !held || !onSelf(step)).flatMap(step => effectsOf(step).filter(result => result.on !== "resisted").flatMap(result => result.conditions ? [result.conditions] : []));
  const imposed = (names: StandardCondition[]) => ({ conditions: names.map(name => ({ name })) });
  const parts = held ? given.filter((names, index) => given.findIndex(other => isDeepStrictEqual(other, names)) === index) : [];
  return {
    duration: durationIn(spell, text),
    ...(!held && given.length > 0 ? imposed(given[0]) : {}),
    ...(!held && saves.length > 0 ? { saves } : {}),
    ...(parts.length > 0 ? { variants: parts.map(names => ({
      key: names.join("-"), name: names.map(name => name[0].toUpperCase() + name.slice(1)).join(", "),
      rules: { duration: { kind: "manual" as const }, concentration: false as const, ...imposed(names),
        ...(names.every(name => SHAKEN_OFF.includes(name)) ? {} : { endsWhen: ["sourceConcentrationEnds" as const] }) },
    })) } : {}),
  };
}

/** Points each result at the part of the effect it leaves, and drops the ones that say nothing new. */
function nameParts(steps: ReadStep[], effect: SpellEffect | undefined) {
  const variants = effect?.variants ?? [];
  const imposes = (rules: { conditions?: { name: StandardCondition }[] } | undefined, names: StandardCondition[]) =>
    names.every(name => rules?.conditions?.some(condition => condition.name === name));
  for (const step of steps) step.results = step.results.flatMap((result): ReadResult[] => {
    if (result.kind !== "effect") return [result];
    if (!effect) return [];
    const { on, conditions = [] } = result;
    const parts = imposes(effect, conditions) ? [] : variants.filter(({ rules }) => imposes(rules, conditions));
    return on === "resisted" && parts.length === 0 ? [] : [{ on, kind: "effect", ...(parts.length === 1 ? { variant: parts[0].key } : {}) }];
  });
  // One effect on the caster and on a target is the same effect twice, unless there are parts to choose from.
  const whole = (step: ReadStep) => effectsOf(step).some(result => result.kind === "effect" && result.variant === undefined);
  const held = steps.find(step => onSelf(step) && whole(step));
  const landed = steps.filter(step => !onSelf(step) && whole(step));
  if (!held || landed.length === 0 || variants.length > 0) return;
  const chosen = landed.some(step => !("when" in step) && step.targets.who === "creatures" && step.targets.count !== null);
  for (const step of chosen ? [held] : landed) step.results = step.results.filter(result => result.kind !== "effect");
}

/** One step for the same thing at several moments. */
function folded(steps: ReadStep[], later: ReadLater[]): UseStep[] {
  const result: UseStep[] = [];
  const add = ({ targets, test, results }: ReadStep, when: Moment[]) => {
    if (test === null && results.length === 0) return;
    const same = result.find(step => isDeepStrictEqual([step.targets, step.test, step.results], [targets, test, results]));
    if (!same) result.push({ ...(when[0] === "cast" ? {} : { when }), targets, test, results });
    else if (when[0] !== "cast") same.when = MOMENTS.filter(moment => when.includes(moment) || (same.when ?? ["cast"]).includes(moment));
  };
  for (const step of steps) add(step, ["cast"]);
  for (const step of later) add(step, step.when);
  return result;
}

/**
 * What casting this 5etools spell does. Never throws: a spell it cannot read has no steps.
 * `known` is its effect where somebody wrote it, and null for a spell that leaves none.
 */
export function deriveSpellCast(spell: Record<string, unknown>, known?: SpellEffect | null): SpellCast {
  const types = asArray(spell.damageInflict).flatMap(type => asString(type)?.toLowerCase() ?? []);
  const text = sentences(spell.entries);
  // Older cantrips say in the text itself how they grow.
  const higher = [...sentences(spell.entriesHigherLevel, true), ...(spell.level === 0 ? text : [])].join(" ");
  const lasting = asArray(spell.duration).filter(isRecord).some(duration => duration.type !== "instant");
  const range = isRecord(spell.range) ? spell.range : {};
  const fromCaster = range.type === "point" ? isRecord(range.distance) && range.distance.type === "self" : range.type !== "special";
  const onHit = asArray(spell.time).filter(isRecord).some(time => /\bhit(?:s|ting)?\b/i.test(asString(time.condition) ?? "")) && spell.level !== 0
    && asArray(spell.time).filter(isRecord).every(time => time.unit === "bonus");

  const drafts: Draft[] = [];
  const delayed: ReadLater[] = [];
  /** Repeat saves that only end the effect. */
  const saves: EffectSave[] = [];
  const open = (when?: Moment[], step?: Partial<ReadStep>) => {
    const draft: Draft = { step: { targets: { who: "creatures", count: null }, test: null, results: [], ...step }, text: "", on: "always", ...(when ? { when } : {}) };
    drafts.push(draft);
    return draft;
  };
  const read = (draft: Draft, sentence: string) => {
    draft.text += ` ${sentence}`;
    delayed.push(...readSentence(draft, sentence, types));
  };

  let current: Draft | undefined;
  /** A moment the sentence before named without saying what happens then. */
  let pending: Moment[] = [];
  let lead = "";
  for (const sentence of text) {
    const test = testIn(sentence)?.test;
    const hurts = damageIn(sentence, types).length > 0 || recoveryIn(sentence).length > 0;
    const last = drafts.filter(draft => !draft.repeated && (draft.step.test !== null || draft.step.results.length > 0)).at(-1);
    const times = last && REPEATED.test(sentence) ? momentsIn(sentence) : laterTimes(sentence);
    const moment = times.length > 0 ? times : AT_CAST.test(sentence) ? [] : pending;
    pending = [];

    if (last && REPEATED.test(sentence)) {
      current = open(times.length > 0 ? times : ["trigger"], { test: test ?? last.step.test });
      Object.assign(current, { repeated: true, on: "landed" });
      const again = current.step.test;
      if (again?.kind === "save" && saves.length === 0 && times.some(time => time.startsWith("targetTurn")) && /\bend(?:s|ing) (?:the|this) [^.]*\bon a success|\bon a success[^.]*\bends?\b/i.test(sentence)) {
        saves.push({ ability: again.ability, anchor: "target", boundary: times.includes("targetTurnStart") ? "start" : "end",
          dc: { kind: "sourceDC" }, onSuccess: "endRecipient", onFailure: "continue" });
      }
      continue;
    }
    if (current?.repeated && last && HALF.test(sentence) && RESISTED.test(sentence)) current = last;
    if (current?.repeated && last && SAME_DAMAGE.test(sentence)) {
      current.step.results.push(...last.step.results.filter(result => result.kind === "damage").map(({ half: _, ...result }) => result));
      continue;
    }
    if (last && times.length > 0 && !test && !hurts && (SAME_SAVE.test(sentence) || SAME_DAMAGE.test(sentence))) {
      const { targets, test: asked, results } = structuredClone(last.step);
      const copy = SAME_SAVE.test(sentence) ? { test: asked, results }
        : { results: results.flatMap(result => result.kind === "damage" ? [{ on: "always" as const, kind: result.kind, damageTypes: result.damageTypes, amount: result.amount }] : []) };
      const picks = asked?.kind === "attack" || /target another/i.test(sentence);
      open(times, { ...copy, targets: picks ? targets : { who: "creatures", count: null } }).text = sentence;
      continue;
    }
    if (RIDER.test(sentence)) continue;
    if (moment.length > 0 && (test || hurts) && !(times.length > 0 && AT_CAST.test(sentence))
      && !(hurts && !test && damageIn(sentence, types).some(roll => /^ at the (?:end|start)/.test(sentence.slice(roll.end))) && current)) {
      current = open(moment);
      read(current, sentence);
      continue;
    }
    if (moment.length > 0 && !test && !hurts && !current?.when) {
      pending = times;
      if (conditionsGiven(sentence, false).length === 0 || times.some(time => time !== "action" && time !== "bonusAction")) continue;
    }
    const conditional = CONDITIONAL.test(sentence) && !AT_CAST.test(sentence);
    if (conditional && (test ? test.kind !== "hp" && last?.step.test : hurts && !current?.when)) continue;
    if (!current || test && current.step.test !== null) {
      current = open();
      if (drafts.length === 1) current.text = lead;
    }
    read(current, sentence);
    // "When you cast this spell and at the end of each of your turns": now, and again then.
    if (times.length > 0 && test && AT_CAST.test(sentence)) open(times, current.step);
    lead += ` ${sentence}`;
  }

  // Whom each step is about: "each creature" in the sentence with the test, else the first words that name somebody.
  for (const { step, text: about, when } of drafts) {
    if (step.targets.who === "creatures" && step.targets.count !== null) continue;
    const asked = about.split(/(?<=[.:!?])\s+/).find(part => testIn(part));
    const named = asked ? targetsIn(asked, true) : undefined;
    const anyone = when && !(step.test?.kind === "attack" || /\btarget another\b/i.test(about) || when.every(time => time === "casterTurnStart"));
    if (step.test === null ? !step.results.some(result => result.kind === "damage") && /\byou (?:gain|regain) (?:[^.]*Hit Points|the <)|\bto heal yourself\b/i.test(about) : /\bon a failed save, you (?:take|have)\b/i.test(about)) step.targets = { who: "self" };
    else if (anyone) step.targets = { who: "creatures", count: null };
    else step.targets = named ?? targetsIn(about) ?? { who: "creatures", count: { base: 1 } };
  }

  // The tag has every type where the sentence names one, or says it differently ("if it isn't Humanoid", "undead aren't affected").
  const affected = asArray(spell.affectsCreatureType).flatMap(type => asString(type)?.toLowerCase() ?? []);
  const typed = /\bif it isn't (?:an? )?humanoid|\bmust be either an?\b|\bundead (?:aren't affected|is immune to this effect)\b|\bcan't heal constructs or undead\b/i.test(text.join(" "));
  for (const { step: { targets } } of drafts) {
    if (targets.who === "creatures" && (targets.creatureTypes ? targets.creatureTypes.every(type => affected.includes(type)) : typed) && affected.length > 0) targets.creatureTypes = affected;
  }

  const matters = ({ test, results }: ReadStep) => test !== null || results.length > 0;
  const steps = drafts.filter(draft => !draft.when).filter(({ step }) => matters(step)).flatMap(({ step, text: about }) => drained(step, about));
  const later = [...drafts.flatMap(({ step, when, repeated, text: about }): ReadLater[] => {
    const hurts = step.results.some(result => result.kind === "damage" || result.kind === "heal");
    return when && matters(step) && (repeated ? hurts : step.results.length > 0 || steps.some(first => isDeepStrictEqual(first.test, step.test) && first.results.length === 0))
      ? drained({ when, ...(repeated ? { follows: true as const } : RECIPIENT.test(about) ? { named: true as const } : {}), ...structuredClone(step) }, about) : [];
  }), ...delayed];

  if (lasting) {
    const effects = steps.flatMap(step => step.results.filter(result => result.kind === "effect"));
    const tested = steps.filter(step => step.test !== null).at(-1);
    const area = steps.some(step => step.test === null && step.targets.who === "creatures" && step.targets.count === null && step.results.some(result => result.kind === "effect"));
    const returns = area || later.some(({ when }) => when.some(time => !time.startsWith("target"))) || later.some(step => step.targets.who === "creatures" && step.targets.count === null
      && /\bin (?:the|that) (?:area|\w+)\b|\bthere\b|\bwithin \d+ feet of the\b/.test(drafts.find(draft => isDeepStrictEqual(draft.step.results, step.results))?.text ?? ""));
    const chosen = !fromCaster || onHit ? !tested && chosenIn(text, onHit) : undefined;
    if (chosen) {
      const step = steps.find(entry => entry.targets.who === "creatures");
      if (step) {
        step.targets = chosen;
        if (effects.length === 0) addEffect(step, "always");
      } else steps.push({ targets: chosen, test: null, results: [{ on: "always", kind: "effect" }] });
    } else if (returns || effects.length === 0) {
      // The caster keeps the spell going. Beside damage, a target gets an effect of its own only with a condition.
      const landsWhole = !returns && tested && !tested.results.some(result => result.kind === "damage");
      if (landsWhole) addEffect(tested, "landed");
      else {
        for (const step of [...steps, ...later]) step.results = step.results.filter(result => result.kind !== "effect" || result.conditions || step.targets.who === "self"
          || step.test !== null && !step.results.some(other => other.kind === "damage"));
        const own = steps.find(step => onSelf(step) && step.test === null && !step.results.some(result => result.kind === "heal"));
        if (own) addEffect(own, "always");
        else steps.unshift({ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] });
      }
    }
  }
  scaleTargets(steps, text.join(" "), higher);
  scaleAmounts(steps, later, higher);

  const effect = known === undefined ? readEffect(spell, text.join(" "), [...steps, ...later], saves) : known ?? undefined;
  nameParts([...steps, ...later], effect);
  // Somebody has the main part: the caster, when the targets only get parts of it.
  const left = steps.flatMap(effectsOf);
  if (effect && (steps.length + later.length === 0 || lasting && left.length > 0 && left.every(result => result.kind === "effect" && result.variant))) {
    steps.unshift({ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] });
  }
  const onTarget = steps.some(step => !onSelf(step) && effectsOf(step).length > 0) && !steps.some(step => onSelf(step) && effectsOf(step).length > 0);
  if (effect) for (const step of later) if (step.targets.who === "creatures" && (step.follows || onTarget && step.named)) step.targets = { who: "affected" };
  return { steps: folded(steps, later), ...(effect ? { effect } : {}) };
}
