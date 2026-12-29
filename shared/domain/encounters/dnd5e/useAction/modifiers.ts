import type { PcBuild, PcFeature } from "../../../../DTO/pcSheets/types.js";
import { useWords } from "./source.js";

/**
 * Features that change or add to a reviewed use, found in their own words. A sheet keeps their text and not their effect,
 * so this errs toward naming one too many: the use then goes to the existing tools rather than to a wrong amount.
 */

/** Mentions and table rows only name spells. The reviewed spell keeps its name. */
const plain = (text: string) => useWords(text.replace(/^\|.*$/gm, " ")
  .replace(/\{@spell ([^|{}]*)[^{}]*\}/gi, (_, name: string) => /^cure wounds$/i.test(name.trim()) ? "Cure Wounds" : "§")
  .replace(/\bspell slots?\b|\bspell attacks?\b|\bMark of Healing\b/gi, " "));
const sentences = (text: string) => plain(text).split(/(?<=[.!?])\s+/);

const HEALS = /\b(?:restor(?:e|es|ed|ing)|regains?|heals?|healing)\b/i;
const HEALED = /\bhit points\b|\bheals? (?:a|an|you|the|each|one)\b|\bhealing\b/i;

const changesHealingSpell = (sentence: string) => HEALS.test(sentence) && HEALED.test(sentence)
    && /\byour?\b/i.test(sentence) && /\bspells?\b/i.test(sentence)
  || /\bhealing roll\b|\broll\b[^.]*\brestore hit points\b/i.test(sentence)
  || /\bcast\b[^.]*\bAbjuration\b/i.test(sentence)
  || /\bCure Wounds\b[^.]*\b(?:rolls?|dice|die|additional|extra)\b/i.test(sentence);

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
