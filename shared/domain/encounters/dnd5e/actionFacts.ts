/**
 * The numbers a creature action prints, read from its text: the attack bonus, the damage on a hit
 * with its printed alternatives, and the saves that deal damage. Nothing is stored; callers read the
 * text each time.
 *
 * A wrong or incomplete number is worse than a missing one. A fact is offered only when the clause
 * that holds it is worded as expected on both sides, and nothing else in the action is left that
 * could change its damage. Anything unfamiliar stays text.
 */
import { importedAsWords, inlineTokenText, parseInlineTags } from "../../dnd5e/richText.js";
import { DAMAGE_TYPES } from "./entityValidation.js";
import type { ABILITY_KEYS } from "./playerCharacter.js";

/** Character offsets in the text as given, `end` excluded. */
export interface TextSpan {
  start: number;
  end: number;
}

/** One typed part as printed: `average` alone is a flat amount. */
export interface ActionDamagePart {
  type: (typeof DAMAGE_TYPES)[number];
  average?: number;
  /** Without spaces and with an ASCII minus, `2d6+4`. */
  dice?: string;
}

/** Parts that are all taken together. */
export interface ActionDamage {
  parts: ActionDamagePart[];
  span: TextSpan;
}

/** Printed damage that replaces the hit's own under its condition. Never added to it. */
export interface ActionAlternative extends ActionDamage {
  condition: string;
}

export interface ActionSave {
  ability: (typeof ABILITY_KEYS)[number];
  dc: number;
  /** The `DC 15` words of this save. */
  span: TextSpan;
  /** The immediate damage of failing this save. */
  damage: ActionDamage;
  onSuccess: "half" | "none";
}

export interface ActionFacts {
  attack?: { bonus: number; span: TextSpan };
  hit?: ActionDamage & { alternatives: ActionAlternative[] };
  /** In text order; saves without readable damage are left out. */
  saves: ActionSave[];
}

const ABILITIES = "Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma";

const DICE = String.raw`\d{1,2}d\d{1,3}(?: ?[+−-] ?\d{1,3})?`;
const PART = new RegExp(String.raw`(?:(\d{1,4}) \((${DICE})\)|(${DICE})|(\d{1,3})) (?:magical )?(${DAMAGE_TYPES.join("|")}) damage\b`, "iy");
const JOIN = /,? (?:plus|and) (?=\d)/iy;
const OR = /,? or (?=\d)/iy;
/** The conditions an alternative may print; any other wording withholds the hit. */
const CONDITION = new RegExp(
  ",? (" + [
    String.raw`(?:if|when) (?:used|wielded) with (?:two|both) hands(?: to make a melee attack)?`,
    String.raw`with shillelagh(?: or if wielded with two hands)?`,
    String.raw`while (?:enlarged|raging|under the effect of Enlarge)`,
    String.raw`if the swarm (?:is Bloodied|has half (?:of )?its hit points or fewer)`,
  ].join("|") + ")",
  "iy",
);

/** What may follow a hit's damage. A dash, a bracket, "if" or "after" could change it. */
const HIT_TAIL = /(?:\s*$|[.;]|,? and (?=(?:the|if|it|its|is|has|knocks|pushes|pulls)\b)|, (?=(?:the|it)\b))/iy;
/** What may follow a save's damage, after any words about failing and succeeding. */
const SAVE_TAIL = /(?:\s*$|[.;]|,? and (?=(?:is|be|become|has|have|gains|the|it|its|if|falls|gets|can't|suffer)\b)|, (?=(?:the|it|is|has|and)\b))/iy;

const HALF_SUFFIX = /,? or half as much(?: damage)?(?: on a (?:successful(?: (?:one|save|saving throw))?|success))?(?=[.;,]|\s*$| and\b)/iy;
/** Every wording that gives half, or nothing, on a success. */
const SUCCESS_WORDING = [
  /,? or half as much(?: damage)?(?: on a (?:successful(?: (?:one|save|saving throw))?|success))?(?=[.;,]|\s*$| and\b)/gi,
  /\bOn a (?:success(?:ful (?:save|one|saving throw))?), (?:(?:a|the|each) (?:creature|target)|it) takes (?:only )?half(?: as much| the)? damage(?: only)?(?=[.,;]|\s*$| and\b| but\b)/gi,
  /\b(?:A|The|Each) (?:creature|target) that succeeds(?: on (?:the|this) (?:save|saving throw))? takes (?:only )?half(?: as much| the)? damage(?: only)?(?=[.,;]|\s*$| and\b| but\b)/gi,
  /\bSuccess: Half damage(?: only)?(?=[.,]|\s*$| and\b)/g,
];
const NO_DAMAGE_ON_SUCCESS = /\bOn a success(?:ful (?:save|one|saving throw))?, (?:a|the) (?:creature|target) takes no damage(?=[.,;]|\s*$)/gi;

/** A signed change to Armor Class alone changes neither the attack bonus nor the damage. */
const AC_CHANGE = /[+−-]\d+(?: bonus| penalty)? to (?:its |their |his |her |the target['’]s )?(?:the )?AC\b(?!,? (?:and|or) (?:[a-z]+ ){0,2}(?:attacks?|to hit)\b)/gi;
/** Wording with a risky word or number that leaves what this action deals alone. */
const HARMLESS = [
  /hit points? maximum (?:is reduced|is decreased|decreases) by (?:(?:an amount|a number) equal to )?(?:half )?(?:the )?(?:amount of )?(?:[a-z]+ )?damage (?:taken|dealt|it takes)/gi,
  /(?:regains?|gains?) (?:a number of |\d+ )?(?:temporary )?hit points equal to (?:half )?(?:the )?(?:amount of )?(?:[a-z]+ )?damage (?:taken|dealt|that the [a-z]+ takes)/gi,
  /\bthis damage reduces\b|\b(?:killed|to 0 hit points) by (?:this|the [a-z]+['’]s) damage\b|\bresistance (?:to|against) this damage\b/gi,
  /\bif (?:the|a|an) [a-z' -]{1,30}? takes \d+ damage or more\b/gi,
  /\bif the [a-z]+ damage reduces the target\b/gi,
  /\b(?:if|when|whenever|each time|until) (?:it|(?:the|a|an) [a-z' -]{1,30}?) takes (?:any )?damage\b/gi,
  /\bafter taking damage\b/gi,
  /\binstead of the [a-z]+ condition\b|\bthe [a-z]+ condition instead\b/gi,
  // The die that picks an option from a list.
  /\((?:choose one or )?roll (?:a )?\d*d\d+(?=[;)])/gi,
  // A list of damage types. Each word can be read one way only, so a long run stays fast.
  /\b(?:vulnerability|immunity|resistance) to (?:all |and |(?!all\b|and\b)[a-z]+(?:, | and )){0,12}(?:[a-z]+ )?damage\b/gi,
  // Speed.
  /\bspeeds? (?:is |are |being )?(?:also )?halved\b|\bhalving its speed\b|\bhalf (?:of )?(?:its|their|his|her|the [a-z]+['’]s) (?:[a-z]+ )?speed\b/gi,
  /\bminimum speed of \d+ (?:feet|ft)\b|\bhas its ranged? halved\b/gi,
  // Armor Class.
  AC_CHANGE,
  /\b(?:reduces its AC|reduced to an Armor Class|reduced to an AC) (?:to|of) \d+\b/gi,
  /\b(?:Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) score is (?:reduced|decreased) by \d+\b/gi,
  // Numbers that are never damage: nothing left, a die roll, a margin of failure.
  /\b(?:to|is|becomes) 0\b/gi,
  /\bon a roll of \d+\b|\bfails?(?: the save)? by \d+ or more\b/gi,
  /\broll (?:one|two|three) d\d+s?(?=,? and reroll duplicates\b)/gi,
  // The number that heads a line of a list, "1: Charm Ray." Inside a line it could be an amount.
  /(?<=^|\n)\d{1,2}[.:](?= [A-Z][\w'’ -]{2,40}\.)/g,
  // Half of something that is not damage.
  /\bhalf (?:of )?(?:its|their) hit points or (?:fewer|less)\b|\bregains? half as many hit points\b|\bhalf-(?:dragon|elf|orc|ogre)\b/gi,
  // "Take" an action rather than damage.
  /\bcan['’]t take (?:this action|reactions)\b|\btakes? the Magic action\b|\bcan take its [A-Z][\w' ]+? Bonus Action\b/g,
];
/** A word that could add to, replace or scale a damage number, once everything recognised is gone. */
const RISK = /\bdamages?\b|\bdeal(?:s|t|ing)?\b|\bextra\b|\badditional\b|\binstead\b|\brather than\b|\bin place of\b|\bdoubl|\btwice\b|\btripl|\bcritical\b|\bplus\b|\d+d\d+|\bdice\b|\bdie\b|\breplac|\balternatively\b|\bincreas(?:es|ed|ing)? by \d+\b(?! ?(?:feet|ft))/i;

/** An attack's own bonus, which is not an amount of damage. */
const PRINTED_BONUS = /(?<=\bAttack(?: Roll)?:\s*)[+−-]\d+|[+−-]\d+(?= to hit\b)/gi;
/** A signed or multiplied number: `+2`, `−1`, `x2`, `×2`. */
const MODIFIER = /(?<![\w)§])[+−-][1-9]|(?<![a-z])[x×] ?[1-9]|\b\d+ ?[x×](?![a-z])/i;
/** Ways to change an amount without any of the words above. */
const BARE_CHANGE = [
  MODIFIER,
  /\bhal[fv]/i,
  // A limit on a roll or an amount, unless it is on hit points or a distance.
  /(?<!hit points? )\b(?:max|min)(?:imum)?\b(?! (?:of )?\d+ (?:feet|ft)\b)(?! speed of \d)/i,
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve) d\d/i,
  // A die named without a count ("add a d6"), unless it is rolled to pick something.
  /(?<!\broll a )\bd\d+/i,
  // A number that stands for an amount: it ends a clause or a condition follows it.
  /(?<!\bDC |\bAC |\bHP |[\d+−/-])\b\d+(?!,\d)(?=\s*(?:[.;:,!?)]|$)|\s+(?:against|if|when|vs)\b)/i,
];
/** Whether the words could change a damage number. */
const changesDamage = (words: string) => RISK.test(words) || BARE_CHANGE.some(pattern => pattern.test(words));

/** Damage a later turn deals: not part of what is offered now. */
const LATER_TURN = / at the (?:start|end) of (?:each of )?(?:its|their|his|her|the [a-z' -]{1,30}?['’]s) (?:next )?turns?\b/iy;
/** Words ahead of an unclaimed damage list which show it is the price of failing a save. */
const FAILING = /(?:saving throw,? (?:against (?:this|the) (?:magic|effect) )?(?:or take|taking) |\bor take |\bOn a (?:failed (?:save|saving throw)|failure), [^.]{0,60}?takes |\bFailure: (?:[^.]{0,60}?takes )?)$/i;

const ATTACK_HEADER = /\b(?:Melee or Ranged|Ranged or Melee|Melee|Ranged)(?: Weapon| Spell)? Attack(?: Roll)?:/gi;
/** A plain bonus. A second bonus in brackets, or one worded instead of numbered, is not one. */
const BONUS = /\s*([+−-]\d{1,2})(?: to hit)?(?: \(with advantage[^)]*\))?(?=[,;]? (?:reach|range))/iy;
const BONUS_CHANGE = /\bto hit\b|\bbonus to (?:[a-z']+ )?attack|[+−-]\d+ (?:bonus )?to (?:[a-z']+ )?attack/i;
const HIT = /\bHit(?: or Miss)?:\s*(?:The target takes )?/g;

const CLASSIC_SAVE = new RegExp(String.raw`\bDC (\d{1,2}) (${ABILITIES})( or (?:DC \d+ )?(?:${ABILITIES}))? sav(?:ing throw|e)s?\b`, "gi");
const MODERN_SAVE = new RegExp(String.raw`\b(${ABILITIES}) Saving Throws?: DC (\d{1,2})\b`, "g");

/** The match of a sticky pattern at `at`. */
function at(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

function readPart(match: RegExpExecArray): ActionDamagePart | null {
  const [, average, bracketed, bare, flat, type] = match;
  const dice = (bracketed ?? bare)?.replace(/ /g, "").replace("−", "-");
  if (dice) {
    const [, count, sides] = /^(\d+)d(\d+)/.exec(dice)!;
    if (Number(count) < 1 || Number(sides) < 2) return null;
  }
  const printed = average ?? flat;
  return {
    type: type!.toLowerCase() as ActionDamagePart["type"],
    ...(printed === undefined ? {} : { average: Number(printed) }),
    ...(dice === undefined ? {} : { dice }),
  };
}

/** Damage parts joined by "plus" or "and" from `start`; null when a joined amount cannot be read. */
function readList(text: string, start: number): ActionDamage | null {
  const parts: ActionDamagePart[] = [];
  let next = start;
  for (;;) {
    const match = at(PART, text, next);
    const part = match && readPart(match);
    if (!part) return null;
    parts.push(part);
    next = PART.lastIndex;
    if (!at(JOIN, text, next)) return { parts, span: { start, end: next } };
    next = JOIN.lastIndex;
  }
}

/** Replaces a span with spaces, so later checks do not see it and offsets stay put. */
const blank = (text: string, start: number, end: number) => text.slice(0, start) + " ".repeat(end - start) + text.slice(end);
const blankAll = (text: string, pattern: RegExp) => text.replace(pattern, match => " ".repeat(match.length));

/** The hit's damage, when every word around it is known. */
function readHit(text: string, start: number): ActionFacts["hit"] | null {
  const main = readList(text, start);
  if (!main) return null;
  const alternatives: ActionAlternative[] = [];
  let next = main.span.end;
  while (at(OR, text, next)) {
    const list = readList(text, OR.lastIndex);
    const condition = list && at(CONDITION, text, list.span.end);
    if (!list || !condition) return null;
    next = CONDITION.lastIndex;
    alternatives.push({ ...list, condition: condition[1]! });
  }
  return at(HIT_TAIL, text, next) ? { ...main, alternatives } : null;
}

const sentenceStart = (text: string, index: number) => {
  let start = 0;
  for (const match of text.slice(0, index).matchAll(/[.!?](?=\s+["“(]?[A-Z§])|\n/g)) start = match.index + 1;
  return start;
};

/** Whether the words leading to a save make it conditional or a later one. */
const conditionalLead = (lead: string) =>
  /^\s*(?:While|Until|On a)\b|\b(?:if|unless|provided|only|repeat\w*|again|then|second)\b|\bat the (?:start|end) of each\b|\bevery \d+ (?:minutes|hours|days)\b/i
    .test(lead.replace(/\bif the target is a creature, /gi, ""));

interface SaveHeader {
  start: number;
  end: number;
  /** The span of `DC 15`. */
  dc: TextSpan;
  value: number;
  ability: ActionSave["ability"];
  modern: boolean;
  choice: boolean;
}

function saveHeaders(text: string): SaveHeader[] {
  const ability = (name: string) => name.slice(0, 3).toLowerCase() as ActionSave["ability"];
  const headers: SaveHeader[] = [];
  for (const match of text.matchAll(MODERN_SAVE)) {
    const dcStart = match.index + match[0].lastIndexOf("DC ");
    headers.push({ start: match.index, end: match.index + match[0].length, dc: { start: dcStart, end: match.index + match[0].length }, value: Number(match[2]), ability: ability(match[1]!), modern: true, choice: false });
  }
  for (const match of text.matchAll(CLASSIC_SAVE)) {
    const digits = match[1]!;
    headers.push({ start: match.index, end: match.index + match[0].length, dc: { start: match.index, end: match.index + 3 + digits.length }, value: Number(digits), ability: ability(match[2]!), modern: false, choice: match[3] !== undefined });
  }
  return headers.sort((a, b) => a.start - b.start);
}

/** A tag the sheet shows as written, so whatever it holds is text nobody has read. */
const STRAY_TAG = "{@";

/** Words of an announcement that set no condition: the order of one action's steps, and a limit per turn. */
const ORDINARY_ANNOUNCEMENT = /\bthen(?= (?:uses|each creature [^.]* is subjected to) the following effect)|\bonly once per turn\b/gi;

/**
 * The words that lead to a save: its own sentence up to it. A 2024 save that opens its sentence is
 * led by the one before when that announces it as "the following effect".
 */
function saveLead(text: string, header: SaveHeader): string {
  // One past the start, so the capital that marks this sentence as new is seen.
  const start = sentenceStart(text, header.start + 1);
  const own = text.slice(start, header.start);
  if (!header.modern || /\w/.test(own)) return own;
  const before = text.slice(sentenceStart(text, start), header.start);
  return /\bfollowing effect\b/i.test(before) ? blankAll(before, ORDINARY_ANNOUNCEMENT) : own;
}

/**
 * Blanks every reference the sheet shows as a link, so nothing is read inside or across one.
 * `shown` is what those links read as; it still counts as wording that could change a number.
 */
function maskReferences(source: string): { text: string; shown: string } {
  const shown: string[] = [];
  const text = source.replace(/\{@\w+(?: [^{}]*)?\}/g, tag => {
    const token = parseInlineTags(tag)[0];
    if (!token || token.type === "text") return tag;
    shown.push(inlineTokenText(token));
    return "§".repeat(tag.length);
  });
  return { text, shown: shown.join(". ") };
}

/**
 * Whether the words after a save's damage could still say what success gives: half in a wording not
 * listed, or a sentence that names a save or a success beside "take" or an amount.
 */
function successUnclear(after: string): boolean {
  let rest = after;
  for (const wording of [...SUCCESS_WORDING, NO_DAMAGE_ON_SUCCESS, ...HARMLESS]) rest = blankAll(rest, wording);
  // Numbers that are never damage.
  rest = blankAll(rest, /\bDC \d+|\b0\b|\b\d+[ -](?:minutes?|hours?|days?|rounds?|feet|foot|ft)\b/gi);
  return /\bhal[fv]/i.test(rest)
    || rest.split(/(?<=[.!?])\s+|\n/).some(sentence => /\bsav(?:e[sd]?|ing)\b|\bsucce/i.test(sentence) && /\btakes?\b|\d/i.test(sentence));
}

/** The 2024 layout: `Ability Saving Throw: DC N, who. Failure: damage. Success: Half damage.` */
function readModernSave(text: string, header: SaveHeader, regionEnd: number): Omit<ActionSave, "span" | "dc" | "ability"> | null {
  const region = text.slice(header.end, regionEnd);
  // Anything else straight after the DC could be part of it.
  if (!/^(?:[,.]| \(|\s*Failure)/.test(region)) return null;
  if (/\b(?:First|Second|Third) Failure\b/.test(region)) return null;
  const failure = /(?<!or )Failure: (?:(?:The|Each) (?:target|creature) takes |A creature takes )?/.exec(region);
  if (!failure) return null;
  if (conditionalLead(region.slice(0, failure.index))) return null;
  const damage = readList(text, header.end + failure.index + failure[0].length);
  if (!damage || damage.span.end > regionEnd || !at(SAVE_TAIL, text, damage.span.end)) return null;
  if (successUnclear(text.slice(damage.span.end, regionEnd))) return null;
  const success = /(?<!or )Success: /.exec(region);
  if (!success) return { damage, onSuccess: "none" };
  return /^Success: Half damage(?: only)?(?=[.,]|\s*$| and\b)/.test(region.slice(success.index)) ? { damage, onSuccess: "half" } : null;
}

/** The older prose: the damage follows the save in its own sentence or in the "On a failed save" one. */
function readClassicSave(text: string, header: SaveHeader, regionEnd: number): Omit<ActionSave, "span" | "dc" | "ability"> | null {
  if (header.choice) return null;
  const orTake = at(/(?: against (?:this|the) (?:magic|effect))? or take /iy, text, header.end);
  const lead = orTake
    ?? at(/,? taking (?=[^.;]*? on a (?:failed (?:save|one|saving throw)|failure)\b)/iy, text, header.end)
    ?? at(/(?: against (?:this|the) (?:magic|effect))?\. On a (?:failed (?:save|saving throw)|failure), (?:(?:a|the|each) (?:creature|target)|it) takes /iy, text, header.end)
    ?? at(/(?: against (?:this|the) (?:magic|effect))?\. (?:It|The target|The creature|A creature) takes (?=[^.;]*? on a failed (?:save|one)\b)/iy, text, header.end);
  if (!lead) return null;
  const damage = readList(text, header.end + lead[0].length);
  if (!damage) return null;
  let next = damage.span.end;
  if (at(/ on a (?:failed (?:save|one|saving throw)|failure)\b/iy, text, next)) next += / on a (?:failed (?:save|one|saving throw)|failure)/iy.exec(text.slice(next))![0].length;
  const halfSuffix = at(HALF_SUFFIX, text, next);
  if (halfSuffix) next = HALF_SUFFIX.lastIndex;
  if (!at(SAVE_TAIL, text, next) || successUnclear(text.slice(next, regionEnd))) return null;

  // What the rest of this save's text says about succeeding.
  let half = halfSuffix !== null;
  for (const sentence of text.slice(next, regionEnd).split(/(?<=[.!?])\s+|\n/)) {
    let rest = sentence;
    for (const wording of SUCCESS_WORDING) rest = blankAll(rest, wording);
    if (rest !== sentence) half = true;
    rest = blankAll(rest, NO_DAMAGE_ON_SUCCESS);
    if (/\bsucce(?:ed|ss)/i.test(rest) ? /damage|\bhalf\b|\btakes\b/i.test(rest) : /\bhalf\b[^.]*damage/i.test(rest)) return null;
  }
  return { damage, onSuccess: half ? "half" : "none" };
}

/** Whether anything is left that could change a damage number, once everything recognised is blanked. */
function leftoverRisk(text: string, shown: string, claimed: ActionDamage[]): boolean {
  let rest = text;
  for (const { span } of claimed) rest = blank(rest, span.start, span.end);
  for (const wording of [...SUCCESS_WORDING, NO_DAMAGE_ON_SUCCESS, ...HARMLESS, PRINTED_BONUS]) rest = blankAll(rest, wording);
  // Damage still unclaimed is left alone only as a later turn's or as the price of a failed save.
  for (const match of text.matchAll(/\b(?=\d)/g)) {
    const list = readList(text, match.index);
    if (!list) continue;
    const ahead = text.slice(sentenceStart(text, match.index), match.index);
    const later = at(LATER_TURN, text, list.span.end) !== null && /\b(?:takes?|taking) $/i.test(ahead);
    if (later || (FAILING.test(ahead) && !/^,? (?:if|when|unless)\b/i.test(text.slice(list.span.end)))) rest = blank(rest, match.index, list.span.end);
  }
  return changesDamage(rest) || changesDamage(shown);
}

/** Every save the text prints, in its order, also where no damage can be read from it. */
export function readActionChecks(source: string): Pick<ActionSave, "ability" | "dc" | "span">[] {
  const { words, placed } = asWords(source);
  return saveHeaders(maskReferences(words).text).map(({ ability, value, dc }) => placed({ ability, dc: value, span: dc }));
}

/** The text with every rule, creature or option mention as the words it shows, and the way back to where a span stands in the text as given. */
function asWords(text: string) {
  const mentions: Array<{ end: number; removed: number }> = [];
  let removed = 0;
  const words = importedAsWords(text, { onWords: (at, tagLength, wordsLength) => {
    const end = at - removed + wordsLength;
    removed += tagLength - wordsLength;
    mentions.push({ end, removed });
  } });
  const place = (index: number) => index + (mentions.filter(mention => mention.end <= index).at(-1)?.removed ?? 0);
  const placed = <T extends { span: TextSpan }>(fact: T): T => ({ ...fact, span: { start: place(fact.span.start), end: place(fact.span.end) } });
  return { words, placed };
}

/** The facts, with every span in the text as given. */
export function readActionFacts({ name, text }: { name: string; text: string }): ActionFacts {
  const { words, placed } = asWords(text), facts = readWords({ name, text: words });
  return {
    saves: facts.saves.map(save => ({ ...placed(save), damage: placed(save.damage) })),
    ...(facts.attack ? { attack: placed(facts.attack) } : {}),
    ...(facts.hit ? { hit: { ...placed(facts.hit), alternatives: facts.hit.alternatives.map(placed) } } : {}),
  };
}

function readWords({ name, text: source }: { name: string; text: string }): ActionFacts {
  const facts: ActionFacts = { saves: [] };
  if (/^\s*multiattack/i.test(name)) return facts;
  const { text, shown } = maskReferences(source);
  const stray = text.indexOf(STRAY_TAG);

  // Two attack headers are a choice between attacks, so neither is offered.
  const headers = [...text.matchAll(ATTACK_HEADER)];
  const header = headers.length === 1 && (text.match(/\bAttack(?: Roll)?:/gi)?.length ?? 0) === 1 ? headers[0]! : null;
  let hit: ActionFacts["hit"] | null = null;
  // The hit's damage is claimed even when its wording withholds it, so a save's check still knows it.
  const hitLists: ActionDamage[] = [];
  if (header) {
    const headerEnd = header.index + header[0].length;
    const bonus = at(BONUS, text, headerEnd);
    if (bonus) {
      const start = headerEnd + bonus[0].indexOf(bonus[1]!);
      // Everything but the header's own bonus and the damage dice.
      const others = blankAll(blankAll(blank(text, headerEnd, BONUS.lastIndex), AC_CHANGE), /\d*d\d+(?: ?[+−×-] ?\d+)?/g);
      // A stray tag keeps the bonus only when it comes after the attack's own clause, past "Hit:".
      const hitMarker = text.indexOf("Hit:", headerEnd);
      const strayInClause = stray >= 0 && (hitMarker < 0 || stray < hitMarker);
      if (!strayInClause && ![others, shown].some(words => BONUS_CHANGE.test(words) || MODIFIER.test(words))) {
        facts.attack = { bonus: Number(bonus[1]!.replace("−", "-")), span: { start, end: start + bonus[1]!.length } };
      }
    }
    const hits = [...text.matchAll(HIT)].filter(match => match.index > header.index);
    if (hits[0] && (text.match(/\bHit:/g)?.length ?? 0) <= 1) {
      const start = hits[0].index + hits[0][0].length;
      hit = readHit(text, start);
      if (hit) hitLists.push(hit, ...hit.alternatives);
      else {
        const list = readList(text, start);
        if (list) hitLists.push(list);
      }
    }
  }

  if (stray >= 0) return facts;

  const saves: ActionSave[] = [];
  const saveStarts = saveHeaders(text);
  saveStarts.forEach((save, index) => {
    const regionEnd = saveStarts[index + 1]?.start ?? text.length;
    if (conditionalLead(saveLead(text, save))) return;
    const read = save.modern ? readModernSave(text, save, regionEnd) : readClassicSave(text, save, regionEnd);
    if (read) saves.push({ ability: save.ability, dc: save.value, span: save.dc, ...read });
  });

  const claimed = [...hitLists, ...saves.map(save => save.damage)];
  if (leftoverRisk(text, shown, claimed)) return facts;
  // Half damage worded somewhere no save took it up leaves "nothing on a success" unproven.
  const halves = SUCCESS_WORDING.reduce((count, wording) => count + (text.match(wording)?.length ?? 0), 0);
  facts.saves = halves > saves.filter(save => save.onSuccess === "half").length ? saves.filter(save => save.onSuccess === "half") : saves;
  if (hit) facts.hit = hit;
  return facts;
}
