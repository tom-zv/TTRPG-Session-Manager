import type { PcBuild } from "../../../../DTO/pcSheets/types.js";
import { importedAsWords } from "../../../dnd5e/richText.js";
import { diceOf, targetLimit } from "./amounts.js";
import type { BoundUse } from "./bind.js";
import type { ResolvedStep } from "./resolve.js";
import type { UseIntent } from "./types.js";

/** Something the table should see before it applies. It never stops a use. */
export interface UseNote {
  step?: number;
  instanceId?: number;
  text: string;
}

export interface NotedMember {
  instanceId: number;
  name: string;
  /** Only where the viewer may read the stat block. */
  creatureType?: string;
  /** The active effects this viewer is shown on it. */
  effects: string[];
}

/** A list of possible types still needs a look. */
function isOfType(creatureType: string, wanted: string[]): boolean {
  const type = creatureType.toLowerCase();
  return wanted.some(name => new RegExp(`\\b${name}s?\\b`).test(type));
}

/** The character's features that speak of casting, and of what this cast does. Read as a prompt, never as a rule. */
export function castingFeatures({ features }: Pick<PcBuild, "features">, { name, cast, spell }: Pick<BoundUse, "name" | "cast" | "spell">): string[] {
  const results = cast.steps.flatMap(step => step.results);
  const deals = results.some(({ kind }) => kind === "damage"), heals = results.some(({ kind }) => kind === "heal" || kind === "tempHp");
  const subject = [deals && "damage", heals && "hit points", cast.steps.some(({ test }) => test?.kind === "save") && "saving throw", spell?.school]
    .filter(word => typeof word === "string").join("|");
  return features.filter(feature => (feature.paragraphs ?? []).flatMap(text => importedAsWords(text).toLowerCase().split(/(?<=[.!?])\s/)).some(sentence =>
    sentence.includes(name.toLowerCase()) || (!!subject && /\b(?:spells?|cantrips?)\b/.test(sentence) && new RegExp(subject).test(sentence)))).map(row => row.name);
}

function amountNotes(use: BoundUse, intent: UseIntent): UseNote[] {
  const check = (step: number, result: number, amount: number, critical: boolean, instanceId?: number): UseNote[] => {
    const found = use.cast.steps[step].results[result];
    if (!("amount" in found) || typeof found.amount === "string") return [];
    const { text, min, max } = diceOf(found.amount, use, critical);
    return amount >= min && amount <= max ? [] : [{ step, ...(instanceId !== undefined && { instanceId }), text: `${amount} is outside ${text}.` }];
  };
  return [
    ...intent.totals.flatMap(({ step, result, amount }) => check(step, result, amount, intent.rows.some(row => row.step === step && row.outcome === "critical"))),
    ...intent.rows.flatMap(({ step, target, outcome, results = [] }) => results.flatMap(({ result, amount }) => {
      const found = use.cast.steps[step].results[result];
      // Shares are judged together.
      return amount === undefined || ("shared" in found && found.shared) ? [] : check(step, result, amount, outcome === "critical", target.instanceId);
    })),
    ...use.cast.steps.flatMap(({ results }, step) => results.flatMap((found, result) => {
      if (!("shared" in found) || !found.shared) return [];
      const shares = intent.rows.filter(row => row.step === step).map(row => row.results?.find(own => own.result === result)?.amount ?? 0);
      const sum = shares.reduce((total, share) => total + share, 0);
      const most = intent.totals.find(total => total.step === step && total.result === result)?.amount
        ?? (typeof found.amount === "string" ? sum : diceOf(found.amount, use).max);
      return sum > most ? [{ step, text: `${sum} is shared out, of ${most}.` }] : [];
    })),
  ];
}

/** For an intent that fits its cast. */
export function useNotes(use: BoundUse, intent: UseIntent, steps: readonly ResolvedStep[], members: readonly NotedMember[], features: readonly string[] = []): UseNote[] {
  const memberOf = new Map(members.map(member => [member.instanceId, member]));
  const active = (id: number, step?: number): UseNote[] => {
    const { name = "", effects = [] } = memberOf.get(id) ?? {};
    return effects.length ? [{ ...(step !== undefined && { step }), instanceId: id, text: `${name}: ${effects.join(", ")}. Count what changes this roll or damage.` }] : [];
  };
  const contested = steps.filter(({ test, rows }) => test || rows.some(row => row.damage.length));
  return [
    ...(features.length ? [{ text: `May change this: ${features.join(", ")}.` }] : []),
    ...(contested.length ? active(intent.actor.instanceId) : []),
    ...steps.flatMap(({ step, rows }): UseNote[] => {
      const rule = use.cast.steps.at(step);
      const limit = rule ? targetLimit(rule, use) : null;
      const types = rule?.targets.who === "creatures" ? rule.targets.creatureTypes : undefined;
      const targets = [...new Set(rows.map(row => row.target.instanceId))];
      return [
        ...(limit !== null && rows.length > limit ? [{ step, text: `${rows.length} of ${limit} targets.` }] : []),
        ...(types ? targets.flatMap((id): UseNote[] => {
          const member = memberOf.get(id);
          return member?.creatureType && !isOfType(member.creatureType, types)
            ? [{ step, instanceId: id, text: `${member.name} is ${member.creatureType}, and this is for ${types.join(" or ")}.` }] : [];
        }) : []),
        ...(contested.some(row => row.step === step) ? targets.filter(id => id !== intent.actor.instanceId).flatMap(id => active(id, step)) : []),
      ];
    }),
    ...amountNotes(use, intent),
  ];
}
