import type { PcBuild, PcFeature } from "../../../../DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { useWords } from "./source.js";

/**
 * Features that change or add to a reviewed use, found in their own words. A sheet keeps their text and not their effect,
 * so this errs toward naming one too many: the use then goes to the existing tools rather than to a wrong amount.
 */

/** Mentions and table rows only name spells. The reviewed spell keeps its name. */
const plain = (text: string) => useWords(text.replace(/^\|.*$/gm, " ")
  .replace(/\{@spell ([^|{}]*)[^{}]*\}/gi, (_, name: string) => /^(?:cure wounds|healing word)$/i.test(name.trim()) ? name.trim() : "§")
  .replace(/\bspell slots?\b|\bspell attacks?\b|\bMark of Healing\b/gi, " "));
const sentences = (text: string) => plain(text).split(/(?<=[.!?])\s+/);

const HEALS = /\b(?:restor(?:e|es|ed|ing)|regains?|heals?|healing)\b/i;
const HEALED = /\bhit points\b|\bheals? (?:a|an|you|the|each|one)\b|\bhealing\b/i;

/** The name alone says nothing about healing, so a feature that only grants the spell is not read as changing it. */
const HEALING_WORD = /(?<!\bMass )\bHealing Word\b/gi;

function changesHealingSpell(sentence: string) {
  const rest = sentence.replace(HEALING_WORD, "§");
  return HEALS.test(rest) && HEALED.test(rest) && /\byour?\b/i.test(rest) && /\bspells?\b/i.test(rest)
    || /\bhealing roll\b|\broll\b[^.]*\brestore hit points\b/i.test(rest)
    || /\bcast\b[^.]*\bAbjuration\b/i.test(rest)
    || /\b(?:Cure Wounds|(?<!Mass )Healing Word)\b[^.]*\b(?:rolls?|dice|die|additional|extra)\b/i.test(sentence);
}

/** Rerolling a die leaves a total the same dice can give, which is what the table enters. */
const keepsRange = (sentence: string) => /\breroll\b/i.test(sentence);

const texts = (feature: PcFeature) => [
  ...feature.paragraphs, ...feature.sourceParagraphs ?? [],
  ...feature.choices.flatMap(choice => choice.selections.flatMap(pick => pick.paragraphs ?? [])),
];
const named = (build: PcBuild, test: (sentence: string) => boolean, except?: PcFeature) => [...new Set(build.features
  .filter(feature => feature !== except && texts(feature).some(text => sentences(text).some(test)))
  .map(feature => feature.name))];

/** Features that change what a healing spell restores or does beside it. */
export const healingFeatures = (build: PcBuild) => named(build, sentence => changesHealingSpell(sentence) && !keepsRange(sentence));

/** Features that add something for others or a move when Second Wind heals. Its own healing stays the same. */
export const secondWindFeatures = (build: PcBuild, wind: PcFeature) =>
  named(build, sentence => /\bwhen(?:ever)? you (?:use|activate) your Second Wind\b/i.test(sentence), wind);

const TYPES = /\b(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b/i;
const SCHOOLS = /\b(?:abjuration|conjuration|divination|enchantment|evocation|illusion|necromancy|transmutation)\b/i;
const CHANGES = /\b(?:add|bonus|additional|extra|increases?|maximum damage|treat|ignores?|replace|change)\b/i;

/** Whether it changes what a spell of this damage type and school deals. Naming only other types or schools leaves it alone. */
function changesDamageSpell(sentence: string, type: RegExp, school: RegExp) {
  if (!/\bdamage\b/i.test(sentence) || TYPES.test(sentence) && !type.test(sentence) || SCHOOLS.test(sentence) && !school.test(sentence)) return false;
  if (/\byou\b[^.]*\bspells?\b|\bspells?\b[^.]*\byou\b|\bspell's damage\b/i.test(sentence) && CHANGES.test(sentence)) return true;
  // Alchemical Savant and Poisoner.
  if (/\bdamage roll that deals\b/i.test(sentence) && CHANGES.test(sentence)) return true;
  // Elemental Adept's second half, and Hexblade's Curse, which raises any damage roll.
  return /\btreat any 1\b/i.test(sentence)
    || /\bbonus to (?:your )?damage rolls?\b/i.test(sentence) && !/\b(?:weapons?|attacks?|melee|ranged|strength)\b/i.test(sentence);
}

/** Sculpt Spells and Careful Spell: a chosen creature that saves takes nothing. */
const sparesOnSave = (sentence: string) => /\bspells?\b/i.test(sentence) && /\btakes? no damage\b/i.test(sentence);

/** Genie's Wrath and the like add to any attack that hits, a spell's included and whatever the added type. */
const raisesAnyHit = (sentence: string) => /\byou\b[^.]*\bhits?\b/i.test(sentence) && /\battack\b/i.test(sentence) && /\bdamage\b/i.test(sentence)
  && /\b(?:add|bonus|additional|extra)\b/i.test(sentence.replace(/\bproficiency bonus\b/gi, " "))
  && !/\b(?:weapons?|unarmed|melee|strength|superiority|wild shape)\b/i.test(sentence);

/** Features that change the damage of an area Evocation spell, its type, or what a successful save against it leaves. */
export const evocationFeatures = (build: PcBuild, type: "fire" | "lightning") => named(build, sentence =>
  (sparesOnSave(sentence) || changesDamageSpell(sentence, type === "fire" ? /\bfire\b/i : /\blightning\b/i, /\bevocation\b/i)) && !keepsRange(sentence));

/** Features that change or add to the damage of a Necromancy spell attack that deals poison damage. */
export const poisonAttackFeatures = (build: PcBuild) => named(build, sentence =>
  (raisesAnyHit(sentence) || changesDamageSpell(sentence, /\bpoison\b/i, /\bnecromancy\b/i)) && !keepsRange(sentence));

/** Evasion, Avoidance and the like, in a stat block's words or a sheet's. */
const changesHalf = (sentence: string) => /\bsav(?:e|es|ing throws?)\b/i.test(sentence)
  && /\bhalf(?: the| as much)? damage\b/i.test(sentence) && /\bno damage\b/i.test(sentence) && !/\bspells?\b/i.test(sentence);
const EVASIVE = /^(?:leading )?evasion$|^avoidance$/i;

/**
 * What a target has that changes the damage it takes from a save for half. A pass or a fail alone cannot say the result,
 * so such a target goes to the existing damage tools. For the GM only: a stat block's traits are private.
 */
export function halfDamageTraits({ traits = [] }: Pick<DnD5eEntityDetails, "traits">, build?: PcBuild): string[] {
  const own = traits.filter(({ name, description }) => EVASIVE.test(name.trim()) || sentences(description).some(changesHalf)).map(({ name }) => name);
  return [...new Set([...own, ...build ? [...build.features.filter(({ name }) => EVASIVE.test(name.trim())).map(({ name }) => name), ...named(build, changesHalf)] : []])];
}
