import type { PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import type { PcTiming } from "shared/DTO/pcSheets/types.js";

const CONTAINER_KINDS = new Set<PcCatalogKind>(["class", "subclass", "species", "lineage", "background"]);

const THIRD_PARTY_SUBJECT = /^(?:a|an|any|each|one|that|the|those|another|other|every|all)\s+(?:other\s+|willing\s+|friendly\s+|hostile\s+)?(?:creature|creatures|target|targets|ally|allies|enemy|enemies|beast|familiar|companion|spirit|defender|monster|humanoid|undead|construct|fiend|celestial|fey|elemental|dragon|giant|monstrosity|ooze|plant|aberration|wielder|wearer|recipient|bearer|user|caster)\b|^(?:it|they|he|she)\s+(?:can|may|must)\b/i;

/** Clauses where the action itself only dismisses, ends or exits an ongoing effect early. */
const LEADING_DISMISS_VERB = /^(?:you\s+(?:(?:can|may|must)\s+)?(?:also\s+)?)?(?:dismiss|end|leave|exit|drop|stop|terminate)\b[^,;.]*(?:\bearly\b|\b(?:it|this|them|the\s+(?:form|vessel|effect|bond|spell|aura|emanation))\b)/i;
const TRAILING_DISMISS_VERB = /^\s*(?:also\s+)?(?:dismiss|end|leave|exit|drop|stop|terminate)\b/i;
const TO_DISMISS_EARLY = /^\s*to\s+(?:dismiss|leave|exit|drop|stop|terminate)\b|^\s*to\s+end\b[^,;.]*\bearly\b/i;

const ACTION_PHRASE = "a\\s+bonus\\s+action|a\\s+reaction|an?\\s+(?:(?:magic|utilize|search|study|influence)\\s+)?action";
const POSSESSIVE_ACTION_PHRASE = "a\\s+bonus\\s+action|your\\s+bonus\\s+action|a\\s+reaction|your\\s+reaction|an?\\s+(?:(?:magic|utilize|search|study|influence)\\s+)?action|your\\s+action";

const LEAD_AS_RX = new RegExp(
  `^(?:(?:alternatively|in\\s+addition|also|additionally|furthermore|finally|then|on\\s+your\\s+turn)\\s*,\\s*)?as\\s+(${ACTION_PHRASE})(?:\\s+[^,;:.!?]+)?,\\s*(.+)$`,
  "i",
);
const MID_AS_RX = new RegExp(
  `^(?:(?:alternatively|in\\s+addition|also|and|or)\\s+)?as\\s+(${ACTION_PHRASE})(?:\\s+[^,;:.!?]+)?$`,
  "i",
);
const CLAUSE_AS_RX = new RegExp(
  `^(?:(?:alternatively|in\\s+addition|also|additionally|furthermore|and|or)\\s+)?as\\s+(${ACTION_PHRASE})\\b(.*)$`,
  "i",
);
const AND_AS_RX = new RegExp(`\\band\\s+as\\s+(${ACTION_PHRASE})\\b`, "i");
const TRIGGER_START_RX = /^(?:when|whenever|if|after|before|while|once|until|immediately\s+after|immediately\s+before)\b/i;
const TRIGGER_BEFORE_RX = /\b(?:when|whenever|if|after|before|while|once|until)\s+$/i;
const TRIGGER_BETWEEN_RX = /\b(?:can't|cannot|when|whenever|if|after|before|while|once|until)\b/i;
const TAKE_USE_RX = new RegExp(
  `\\b(?:you\\s+(?:can|may|must)(?:\\s+(?:also|immediately|then))*|unless\\s+you)\\s+(?:take|use)\\s+(${POSSESSIVE_ACTION_PHRASE})\\b`,
  "gi",
);
const TRAILING_AS_RX = new RegExp(`\\byou\\b([^.;]*?)\\bas\\s+(${ACTION_PHRASE})\\b`, "gi");
const USING_RX = new RegExp(
  `\\byou\\s+(?:can|may)\\b([^.;]*?)\\busing\\s+(${POSSESSIVE_ACTION_PHRASE})\\b(?!\\s+instead\\b)`,
  "gi",
);

function timingFromPhrase(phrase: string): Exclude<PcTiming, "other"> {
  const lower = phrase.toLowerCase();
  if (lower.includes("bonus action")) return "bonus action";
  if (lower.includes("reaction")) return "reaction";
  return "action";
}

function extractClauseTimings(clause: string): Exclude<PcTiming, "other">[] {
  const trimmed = clause.trim();
  if (!trimmed) return [];
  const results: Exclude<PcTiming, "other">[] = [];

  const asMatch = CLAUSE_AS_RX.exec(trimmed);
  if (asMatch) {
    const rest = asMatch[2].trim();
    if (!THIRD_PARTY_SUBJECT.test(rest) && !LEADING_DISMISS_VERB.test(rest)) {
      results.push(timingFromPhrase(asMatch[1]));
    }
    return results;
  }

  if (TRIGGER_START_RX.test(trimmed)) {
    // e.g. "When you activate this form and as a Bonus Action on your subsequent turns"
    const andAsMatch = AND_AS_RX.exec(trimmed);
    if (andAsMatch) results.push(timingFromPhrase(andAsMatch[1]));
    return results;
  }

  for (const match of trimmed.matchAll(TAKE_USE_RX)) {
    const before = trimmed.slice(0, match.index);
    if (TRIGGER_BEFORE_RX.test(before)) continue;
    const after = trimmed.slice(match.index + match[0].length);
    if (TO_DISMISS_EARLY.test(after)) continue;
    results.push(timingFromPhrase(match[1]));
  }

  if (results.length === 0) {
    for (const match of trimmed.matchAll(TRAILING_AS_RX)) {
      const before = trimmed.slice(0, match.index);
      if (TRIGGER_BEFORE_RX.test(before)) continue;
      const between = match[1];
      if (!/\b(?:can|may)\b/i.test(between) || TRIGGER_BETWEEN_RX.test(between)) continue;
      const afterCan = between.split(/\b(?:can|may)\b/i).at(-1) ?? "";
      if (TRAILING_DISMISS_VERB.test(afterCan)) continue;
      results.push(timingFromPhrase(match[2]));
    }
  }

  if (results.length === 0) {
    for (const match of trimmed.matchAll(USING_RX)) {
      const before = trimmed.slice(0, match.index);
      if (TRIGGER_BEFORE_RX.test(before)) continue;
      const between = match[1];
      if (TRIGGER_BETWEEN_RX.test(between) || TRAILING_DISMISS_VERB.test(between)) continue;
      results.push(timingFromPhrase(match[2]));
    }
  }

  return results;
}

/**
 * Suggests an action timing for a catalog option from its rules text, or `undefined` when the
 * option is a container, passive, a rider/modifier on another action, or grants actions with
 * conflicting timings.
 *
 * Multi-action rule: if a feature grants several actions that all share one timing (for example
 * three Bonus Actions), that shared timing is suggested; if it grants actions with different
 * timings (for example a Bonus Action and a Reaction), `undefined` is returned so the player can
 * choose.
 */
export function suggestTiming(
  option: Pick<PcCatalogOptionDetail, "kind" | "name" | "sections">,
): PcTiming | undefined {
  if (CONTAINER_KINDS.has(option.kind)) return undefined;
  const found = new Set<Exclude<PcTiming, "other">>();

  for (const section of option.sections) {
    // A tag's source qualifier holds "|" too, so tags go first: what "|" is left is a table row.
    for (const line of stripInlineTags(section.text).split(/\n+/)) {
      if (line.includes("|")) continue;
      const paragraph = line.replace(/^\s*- /, "").replace(/\*\*/g, "");
      const cleaned = paragraph.replace(/\(\s*no action required\s*\)/gi, "");
      const sentences = cleaned.split(/(?<=[.!?])\s+/);
      for (const sentence of sentences) {
        const trimmed = sentence.trim();
        const leadAs = LEAD_AS_RX.exec(trimmed);
        if (leadAs) {
          const rest = leadAs[2].trim();
          if (!THIRD_PARTY_SUBJECT.test(rest) && !LEADING_DISMISS_VERB.test(rest)) {
            found.add(timingFromPhrase(leadAs[1]));
          }
          for (const part of rest.split(/;\s*/).slice(1)) {
            for (const timing of extractClauseTimings(part)) found.add(timing);
          }
          continue;
        }

        const clauses = trimmed.split(/[,;]\s*/);
        for (let index = 0; index < clauses.length; index += 1) {
          const clause = clauses[index];
          const midAs = MID_AS_RX.exec(clause.trim());
          if (midAs && index + 1 < clauses.length) {
            const next = clauses[index + 1].trim();
            if (!THIRD_PARTY_SUBJECT.test(next) && !LEADING_DISMISS_VERB.test(next)) {
              found.add(timingFromPhrase(midAs[1]));
            }
            continue;
          }
          for (const timing of extractClauseTimings(clause)) found.add(timing);
        }
      }
    }
  }

  return found.size === 1 ? [...found][0] : undefined;
}
