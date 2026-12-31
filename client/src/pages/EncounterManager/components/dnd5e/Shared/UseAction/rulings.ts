import { damageDefenseKey } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { ResolvedStep } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseAnswers } from "shared/DTO/actionProposals.js";
import { parseAmount } from "../amount.js";
import type { ActionDraft, Answers, Ruling } from "./useDraft.js";

/**
 * What each damage was when the GM ruled on it, in the order of the answers. Undefined while its defenses are not known.
 * An attack is a hit of its own. Everything else a step does to one target is one hit, so it has one ruling, on all of it.
 */
export interface RulingBasis { rows: (string | undefined)[]; added: (string | undefined)[] }

/** Whether the ruling was given on just this. One that came with a request was. */
const stands = (ruling: Ruling | undefined, on: string | undefined): ruling is Ruling => !!ruling && (ruling.on === undefined || on === undefined || ruling.on === on);

/** Adds the final amounts to what is sent, for damage that is still what the GM ruled on. `shown` says so of any one of them. */
export function withRulings({ added: groups }: ActionDraft, { answers, rowDrafts, addedFrom }: Answers, steps: readonly ResolvedStep[],
  addedAt: number, preview: DamagePreview | undefined) {
  let problem: string | undefined;
  const basisOf = (target: number, damage: unknown) => {
    const facts = preview?.recipients.find(row => row.recipient.instanceId === target)?.facts;
    return facts?.status === "known" ? JSON.stringify([damage, facts.defenses.map(damageDefenseKey).sort()]) : undefined;
  };
  const final = (ruling: Ruling | undefined, on: string | undefined): { finalDamage?: number } => {
    if (!stands(ruling, on) || !ruling.text.trim()) return {};
    const finalDamage = parseAmount(ruling.text, true);
    if (finalDamage === null) problem ??= "Use whole numbers for the amounts.";
    return finalDamage === null ? {} : { finalDamage };
  };
  const dealt = (step: number, place: number) => steps.find(row => row.step === step)?.rows.at(place)?.damage ?? [];
  const damages = answers.rows.map(({ step }, index) => dealt(step, answers.rows.slice(0, index).filter(row => row.step === step).length));
  const groupOf = (index: number) => {
    const { step, target } = answers.rows[index];
    return steps.find(row => row.step === step)?.test?.kind === "attack" ? [index]
      : answers.rows.flatMap((row, at) => row.step === step && row.target.instanceId === target.instanceId ? [at] : []);
  };
  /** The row that carries the amount for its hit. The others then deal nothing more. */
  const leadOf = (index: number) => groupOf(index).find(at => damages[at].length) ?? index;
  const basis: RulingBasis = {
    rows: answers.rows.map(({ target }, index) => basisOf(target.instanceId, groupOf(index).map(at => damages[at]))),
    added: answers.added.map(({ target }, index) => basisOf(target.instanceId, dealt(addedAt, index))),
  };
  const rulingAt = (index: number) => groups[addedFrom[index].group].rulings?.[addedFrom[index].target];
  const ruled: UseAnswers = { ...answers,
    rows: answers.rows.map((row, index) => {
      if (!damages[index].length) return row;
      const lead = leadOf(index), { finalDamage } = final(rowDrafts[lead].ruling, basis.rows[lead]);
      return finalDamage === undefined ? row : { ...row, finalDamage: index === lead ? finalDamage : 0 };
    }),
    added: answers.added.map((entry, index) => entry.kind === "damage" ? { ...entry, ...final(rulingAt(index), basis.added[index]) } : entry) };
  return { answers: ruled, basis, problem,
    rowRuling: (index: number) => {
      const lead = index < 0 ? index : leadOf(index), ruling = rowDrafts[lead]?.ruling;
      return stands(ruling, basis.rows[lead]) ? ruling.text : "";
    },
    addedRuling: (index: number) => { const ruling = rulingAt(index); return stands(ruling, basis.added[index]) ? ruling.text : ""; } };
}
