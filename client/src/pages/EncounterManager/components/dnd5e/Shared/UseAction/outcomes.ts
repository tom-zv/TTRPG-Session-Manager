import type { CastResult } from "shared/domain/dnd5e/spellCast.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { LIFE_NAMES } from "shared/domain/dnd5e/spellCastText.js";
import { activeConditions, recipientEffect, spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { preventsZero, type DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { damageRulingChoices, resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { effectOf, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { conditionOutcome } from "shared/domain/encounters/dnd5e/useAction/conditionOutcome.js";
import type { ResolvedRow } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { EffectPick, TypedAmount } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { shownEffectName, type Board } from "../Effects/useEffectPicker.js";
import { titleCase } from "../Effects/effectText.js";
import { unique } from "./useDraft.js";

const list = new Intl.ListFormat("en", { type: "conjunction" });

export interface EndOption { pick: EffectPick; name: string }

/** The active effects on a creature that a result can end. */
export function endOptions({ effects, viewer, members, impliedConditions }: Board, target: number, result?: CastResult): EndOption[] {
  const wanted = result?.kind === "end" ? result.conditions : undefined;
  return (effects?.applications ?? []).flatMap(app => app.recipients.filter(row => row.instanceId === target && !row.dormant).flatMap(row => {
    const active = activeConditions(recipientEffect(app, row), impliedConditions);
    return wanted && !wanted.some(name => active.has(name)) ? []
      : [{ pick: { applicationId: app.id, recipientId: row.id, revision: app.revision }, name: shownEffectName(viewer, members, app) }];
  }));
}

/** What ends while nobody chose: everything that fits, unless the caster ends only one of several. */
export const defaultEnds = (board: Board, target: number, result: CastResult): EffectPick[] => {
  const options = endOptions(board, target, result);
  if (result.kind !== "end" || !result.conditions && options.length > 1 || result.one && options.length > 1) return [];
  return options.map(option => option.pick);
};

export interface Outcome {
  text: string;
  /** Apply would be refused, and why. */
  issue?: string;
  /** The defenses need the GM's word: only a final amount settles it. */
  ruling?: true;
}

const sumOf = (parts: readonly TypedAmount[]) => parts.reduce((sum, part) => sum + part.amount, 0);

function damageOutcome(rows: readonly ResolvedRow[], member: DnD5eEntity, preview: DamagePreview | undefined): Outcome {
  const portions = rows.flatMap(row => row.damage);
  const recipient = preview?.recipients.find(row => row.recipient.instanceId === member.instanceId && row.recipient.templateId === member.templateId);
  const facts = recipient?.facts;
  if (facts?.status !== "known") return { text: "", ...(preview && { issue: "Its defenses are not known here. Leave its damage out and use Damage." }) };
  // Merged as the server does, so that halves round once.
  const merged = unique(portions.map(part => part.damageType)).map(damageType => ({ damageType, amount: sumOf(portions.filter(part => part.damageType === damageType)) }));
  const finals = rows.flatMap(row => row.finalDamage ?? []);
  const finalAmount = finals.length ? finals.reduce((sum, amount) => sum + amount, 0) : undefined;
  const input = { mode: "rolled", targetId: member.instanceId, portions: merged, share: "full", defenses: facts.defenses, ...(finalAmount !== undefined && { finalAmount }) } as const;
  const hit = resolveDamage(input);
  if (hit.status === "pending") {
    const types = [...damageRulingChoices(input).keys()];
    return { text: "", ruling: true, issue: `Its ${types.length ? `${list.format(types)} ` : ""}defense needs a ruling. Enter the final damage.` };
  }
  const amount = hit.status === "zero" ? 0 : hit.amount, before = sumOf(merged);
  const offer = recipient?.masteryOffer;
  return {
    text: `${amount} damage${amount !== before ? ` · ${finalAmount === undefined ? `${before} before defenses` : "final"}` : ""}`,
    ...(offer && preventsZero({ ...offer, threshold: member.currentHp + member.tempHp }, amount)
      && { issue: "This player can choose to stay above 0 HP. Leave its damage out and use Damage." }),
  };
}

function healOutcome(heal: number | "full", member: DnD5eEntity, exact: boolean): string {
  if (!exact) return heal === "full" ? "Regains all HP" : `+${heal} HP`;
  const missing = Math.max(0, member.maxHp - member.currentHp);
  const gain = heal === "full" ? missing : Math.min(heal, missing);
  return `+${gain} HP · ${member.currentHp} → ${member.currentHp + gain}${heal !== "full" && gain < heal ? " (full)" : ""}`;
}

/** What one creature gets from a step, in the viewer's words. A player reads no defenses and no hidden HP. */
export function outcomeOf(rows: readonly ResolvedRow[], member: DnD5eEntity, { board, use, preview }: {
  board: Board; use: BoundUse; preview: DamagePreview | undefined;
}): Outcome {
  const { isGm } = board.viewer;
  const exact = board.hpDisplay(member) === "exact";
  const parts: string[] = [];
  let issue: string | undefined, ruling: true | undefined;
  if (rows.some(row => row.damage.length)) {
    if (isGm) {
      const hit = damageOutcome(rows, member, preview);
      parts.push(hit.text);
      ({ issue, ruling } = hit);
    } else parts.push(`${sumOf(rows.flatMap(row => row.damage))} damage`);
  }
  for (const { heal, tempHp, life, effects, ends } of rows) {
    if (heal !== undefined && life !== "alive") {
      parts.push(healOutcome(heal, member, exact));
      if (spellRiders(board.effects, member.instanceId, "chillTouch").length) issue ??= "Cannot regain HP now. Leave the healing out for this target.";
    }
    if (tempHp) parts.push(exact && !tempHp.replace && tempHp.amount <= member.tempHp ? `Keeps ${member.tempHp} temporary HP` : `${tempHp.amount} temporary HP`);
    if (life) parts.push(LIFE_NAMES[life]);
    for (const { forced, ...effect } of effects) {
      const preset = effect.kind === "spell" ? effectOf(use, effect.variant) : undefined;
      const conditions = effect.kind === "conditions" ? effect.conditions : (preset?.conditions ?? []).map(row => row.name);
      const { active } = conditionOutcome(conditions as StandardCondition[], isGm && !forced
        ? (member.conditionImmunities ?? []).map(rule => ({ value: rule.conditionName, note: rule.conditionNote })) : []);
      const label = conditions.length ? list.format(conditions.map(titleCase)) : preset?.name ?? use.name;
      parts.push(conditions.length && !active.length ? `Immune to ${label}` : active.length ? list.format(active.map(titleCase)) : label);
    }
    const names = endOptions(board, member.instanceId).filter(({ pick }) => ends.some(end => end.applicationId === pick.applicationId && end.recipientId === pick.recipientId));
    if (names.length) parts.push(`Ends ${list.format(names.map(({ name }) => name))}`);
  }
  return { text: unique(parts.filter(Boolean)).join(" · "), ...(issue && { issue }), ...(ruling && { ruling }) };
}
