import type { PcBuild } from "../../../../DTO/pcSheets/types.js";
import type { EffectRules } from "../../../../DTO/effects/types.js";
import { isArmorChange, isHitChange, isHitPointChange, isRollChange } from "../../../dnd5e/statChange.js";
import { importedAsWords } from "../../../dnd5e/richText.js";
import { stepName } from "../../../dnd5e/useRulesText.js";
import { diceOf } from "./amounts.js";
import type { BoundUse } from "./bind.js";
import { isDerived, stepsOf, type ResolvedStep } from "./resolve.js";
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
  /** The active effects this viewer is shown on it, without those that this use ends. */
  effects: string[];
  /** As far as this viewer can tell. At 0 HP one that makes death saves is `dying`, and any other `down`. */
  vitals?: "dead" | "down" | "dying" | "up";
  incapacitated?: boolean;
  /** The steps of the same effect that already reached it in this turn. */
  met?: number[];
}

/** An effect whose every word is in a total that the table sees: it only changes numbers, and nobody has to judge when. */
export const isCountedAlready = ({ changes = [], conditions, reminders, saves, extraAction }: Pick<EffectRules, "changes" | "conditions" | "reminders" | "extraAction"> & { saves?: readonly unknown[] }) =>
  changes.length > 0 && !conditions?.length && !reminders?.length && !saves?.length && !extraAction
  && changes.every(row => (isArmorChange(row) || isHitChange(row) || isRollChange(row) || isHitPointChange(row)) && !("when" in row)
    && !(row.kind === "add" && typeof row.amount === "object" && !("count" in row.amount)));

const unique = <T,>(values: readonly T[]) => [...new Set(values)];

/** A list of possible types still needs a look. */
function isOfType(creatureType: string, wanted: string[]): boolean {
  const type = creatureType.toLowerCase();
  return wanted.some(name => new RegExp(`\\b${name}s?\\b`).test(type));
}

/** "an Elemental", "Humanoids": as the books write a creature type. */
const typeName = (type: string) => type.charAt(0).toUpperCase() + type.slice(1);
const aType = (type: string) => `${/^[aeiou]/i.test(type) ? "an" : "a"} ${typeName(type)}`;
const typesName = (type: string) => /^(?:undead|fey)$/i.test(type) ? typeName(type) : typeName(type).replace(/y$/, "ie") + "s";

/** The character's other features that speak of this use by name, or of casting and what this cast does. Read as a prompt, never as a rule. */
export function castingFeatures({ features }: Pick<PcBuild, "features">, { name, rules, owner }: Pick<BoundUse, "name" | "rules" | "owner">): string[] {
  const results = rules.steps.flatMap(step => step.results);
  const deals = results.some(({ kind }) => kind === "damage"), heals = results.some(({ kind }) => kind === "heal" || kind === "tempHp");
  const cast = !owner || owner.kind === "spell";
  const subject = [deals && "damage", heals && "hit points", rules.steps.some(({ test }) => test?.kind === "save") && "saving throw", owner?.kind === "spell" && owner.school]
    .filter(word => typeof word === "string").join("|");
  return features.filter(feature => (owner?.kind !== "feature" || feature.source.catalogId !== owner.id) && (feature.paragraphs ?? []).flatMap(text => importedAsWords(text).toLowerCase().split(/(?<=[.!?])\s/)).some(sentence =>
    sentence.includes(name.toLowerCase()) || (cast && !!subject && /\b(?:spells?|cantrips?)\b/.test(sentence) && new RegExp(subject).test(sentence)))).map(row => row.name);
}

function amountNotes(use: BoundUse, intent: UseIntent, features: readonly string[]): UseNote[] {
  const check = (step: number, result: number, amount: number, critical: boolean, instanceId?: number): UseNote[] => {
    const found = use.rules.steps[step].results[result];
    if (!("amount" in found) || typeof found.amount === "string") return [];
    const { text, min, max } = diceOf(found.amount, use, critical);
    if (found.kind === "heal" && amount > max && features.some(name => /^(Disciple of Life|Supreme Healing)$/i.test(name))) return [];
    return amount >= min && amount <= max ? [] : [{ step, ...(instanceId !== undefined && { instanceId }), text: `${amount} is outside ${text}.` }];
  };
  return [
    ...intent.totals.flatMap(({ step, result, amount }) => check(step, result, amount, intent.rows.some(row => row.step === step && row.outcome === "critical"))),
    ...intent.rows.flatMap(({ step, target, outcome, results = [] }) => results.flatMap(({ result, amount }) => {
      const found = use.rules.steps[step].results[result];
      // Shares are judged together.
      return amount === undefined || ("shared" in found && found.shared) ? [] : check(step, result, amount, outcome === "critical", target.instanceId);
    })),
    ...use.rules.steps.flatMap(({ results }, step) => results.flatMap((found, result) => {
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
export function useNotes(use: BoundUse, intent: UseIntent, steps: readonly ResolvedStep[], members: readonly NotedMember[], features: readonly string[] = [], slotUsed?: string): UseNote[] {
  const memberOf = new Map(members.map(member => [member.instanceId, member]));
  const told = new Set<number>();
  /** Once for each creature, however often it is attacked. */
  const active = (id: number, step?: number): UseNote[] => {
    const { name = "", effects = [] } = memberOf.get(id) ?? {};
    if (told.has(id)) return [];
    told.add(id);
    return effects.length ? [{ ...(step !== undefined && { step }), instanceId: id, text: `May change this: ${effects.join(", ")} on ${name}.` }] : [];
  };
  const contested = steps.filter(({ test, rows }) => test || rows.some(row => row.damage.length));
  // What the caster has on counts for their own attack. A save is rolled by its target.
  const attacks = contested.some(({ test }) => test?.kind === "attack");
  const open = stepsOf(use.rules, intent.source).filter(step => step !== use.rules.markStep && use.rules.steps[step].targets.who !== "self" && !isDerived(use.rules, step));
  const missing = open.filter(step => !intent.rows.some(row => row.step === step));
  const untargeted = missing.length === open.length
    // A form asks for the counted targets of a cast that has none yet.
    ? missing.filter(step => { const { targets } = use.rules.steps[step]; return targets.who !== "creatures" || !targets.count; })
    // Of several later steps, one at a time comes back.
    : intent.source.kind === "laterStep" ? [] : missing;
  const { source } = intent, actor = memberOf.get(intent.actor.instanceId);
  // What a use does at a turn or on its own end asks nothing of whoever made it.
  const acts = source.kind !== "laterStep" || ["action", "bonusAction", "reaction"].includes(source.moment);
  return [
    ...(!actor || !acts ? [] : actor.vitals && actor.vitals !== "up" ? [{ text: `${actor.name} is at 0 HP and cannot act.` }]
      : actor.incapacitated ? [{ text: `${actor.name} is Incapacitated and cannot act.` }] : []),
    ...(use.turnSlot && slotUsed ? [{ text: `${slotUsed}.` }] : []),
    ...(use.rules.marks ?? []).flatMap(({ mark, name, limit }) => {
      const count = unique(intent.rows.filter(row => row.mark === mark).map(row => row.target.instanceId)).length;
      if (!count) return [{ text: `${name}: no targets marked.` }];
      return count > limit ? [{ text: `${name}: ${count} chosen, normally up to ${limit}.` }] : [];
    }),
    ...(features.length ? [{ text: `May change this: ${features.join(", ")}.` }] : []),
    ...(attacks ? active(intent.actor.instanceId) : []),
    ...untargeted.map((step): UseNote => ({ step, text: `No targets for the ${stepName(use.rules.steps[step])}.` })),
    ...steps.flatMap(({ step, test, rows }): UseNote[] => {
      const rule = use.rules.steps.at(step);
      const types = rule?.targets.who === "creatures" ? rule.targets.creatureTypes : undefined;
      const targets = unique(rows.map(row => row.target.instanceId));
      return [
        ...targets.flatMap((id): UseNote[] => memberOf.get(id)?.met?.includes(step) && rule ? [{ step, instanceId: id, text: `${memberOf.get(id)!.name} already met this in this turn.` }] : []),
        ...(types ? targets.flatMap((id): UseNote[] => {
          const member = memberOf.get(id);
          return member?.creatureType && !isOfType(member.creatureType, types)
            ? [{ step, instanceId: id, text: `${member.name} is ${aType(member.creatureType)}, and this is for ${types.map(typesName).join(" or ")}.` }] : [];
        }) : []),
        ...unique(rows.filter(row => row.life === "alive").map(row => row.target.instanceId)).flatMap((id): UseNote[] => {
          const member = memberOf.get(id);
          return member?.vitals === "up" || member?.vitals === "dying" ? [{ step, instanceId: id, text: `${member.name} is not dead.` }] : [];
        }),
        ...unique(rows.filter(row => {
          const vitals = memberOf.get(row.target.instanceId)?.vitals, harms = !!test || row.damage.length > 0;
          const helps = row.heal !== undefined || !!row.tempHp || row.life === "stable";
          return vitals === "dead" ? row.life !== "alive" && (harms || helps) : (vitals === "down" || vitals === "dying") && harms;
        }).map(row => row.target.instanceId)).map((id): UseNote => {
          const { name, vitals } = memberOf.get(id)!;
          return { step, instanceId: id, text: vitals === "dead" ? `${name} is dead.` : `${name} is already at 0 HP.` };
        }),
        ...(contested.some(row => row.step === step) ? targets.flatMap(id => active(id, step)) : []),
      ];
    }),
    ...amountNotes(use, intent, features),
  ];
}
