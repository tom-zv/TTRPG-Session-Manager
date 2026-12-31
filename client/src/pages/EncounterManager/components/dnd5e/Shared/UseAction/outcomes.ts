import type { CastResult } from "shared/domain/dnd5e/spellCast.js";
import { LIFE_NAMES } from "shared/domain/dnd5e/spellCastText.js";
import { activeConditions, keptOff, recipientEffect, spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { preventsZero, type DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { damageRulingChoices, resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { effectOf, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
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
    const effect = recipientEffect(app, row), active = activeConditions(effect, impliedConditions);
    if (wanted && !wanted.some(condition => active.has(condition))) return [];
    // The name alone often does not say which condition goes with it.
    const name = shownEffectName(viewer, members, app);
    const conditions = [...wanted ? wanted.filter(condition => active.has(condition)) : activeConditions(effect, false)].filter(condition => !name.toLowerCase().includes(condition));
    return [{ pick: { applicationId: app.id, recipientId: row.id, revision: app.revision }, name: conditions.length ? `${name} (${conditions.join(", ")})` : name }];
  }));
}

/** Something that was to end is gone from the creature or not what it was. */
export const changedEnds = (board: Board, target: number, ends: readonly EffectPick[]) => {
  const now = endOptions(board, target);
  return ends.some(end => !now.some(({ pick }) => pick.applicationId === end.applicationId && pick.recipientId === end.recipientId && pick.revision === end.revision));
};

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
  // Merged as the server does, so that halves round once. What has a ruling is a hit of its own.
  const finals = rows.flatMap(row => row.finalDamage ?? []);
  const others = rows.filter(row => row.finalDamage === undefined).flatMap(row => row.damage);
  let amount = finals.reduce((sum, final) => sum + final, 0);
  if (others.length) {
    const input = { mode: "rolled", targetId: member.instanceId, share: "full", defenses: facts.defenses,
      portions: unique(others.map(part => part.damageType)).map(damageType => ({ damageType, amount: sumOf(others.filter(part => part.damageType === damageType)) })) } as const;
    const hit = resolveDamage(input);
    if (hit.status === "pending") {
      const types = [...damageRulingChoices(input).keys()];
      return { text: "", ruling: true, issue: `Its ${types.length ? `${list.format(types)} ` : ""}defense needs a ruling. Enter the final damage.` };
    }
    amount += hit.status === "zero" ? 0 : hit.amount;
  }
  const before = sumOf(portions);
  const offer = recipient?.masteryOffer;
  return {
    text: `${amount} damage${amount !== before ? ` · ${finals.length ? "final" : `${before} before defenses`}` : ""}`,
    ...(offer && preventsZero({ ...offer, threshold: member.currentHp + member.tempHp }, amount)
      && { issue: "This player can choose to stay above 0 HP. Leave its damage out and use Damage." }),
  };
}

/** `exact`: the viewer reads its HP, and nothing before this changes them. */
function healOutcome(heal: number | "full", member: DnD5eEntity, exact: boolean): string {
  if (!exact) return heal === "full" ? "Regains all HP" : `+${heal} HP`;
  const missing = Math.max(0, member.maxHp - member.currentHp);
  const gain = heal === "full" ? missing : Math.min(heal, missing);
  return `+${gain} HP · ${member.currentHp} → ${member.currentHp + gain}${heal !== "full" && gain < heal ? " (full)" : ""}`;
}

const changes = ({ damage, heal, tempHp, life, effects, ends }: ResolvedRow) => damage.length > 0 || heal !== undefined || !!tempHp || !!life || effects.length > 0 || ends.length > 0;

/**
 * What one creature gets from a step, in the viewer's words. A player reads no defenses and no hidden HP. `earlier`: what it
 * gets from the steps before, after which nothing is certain. `hits`: the same with the attacks before this one.
 */
export function outcomeOf(rows: readonly ResolvedRow[], member: DnD5eEntity, { board, use, preview, earlier, hits }: {
  board: Board; use: BoundUse; preview: DamagePreview | undefined; earlier: readonly ResolvedRow[]; hits: readonly ResolvedRow[];
}): Outcome {
  const { isGm } = board.viewer;
  const readable = board.hpDisplay(member) === "exact";
  const depends = earlier.some(changes) || readable && hits.length > 0 && sumOf(hits.flatMap(row => row.damage)) >= member.currentHp + member.tempHp;
  const exact = readable && !depends && !rows.some(row => row.damage.length);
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
      const conditions = effect.kind === "conditions" ? effect.conditions.map(name => ({ name })) : preset?.conditions ?? [];
      const { suppress, immune } = keptOff(conditions, isGm && !forced
        ? (member.conditionImmunities ?? []).map(rule => ({ name: rule.conditionName, note: rule.conditionNote })) : []);
      const left = conditions.map(row => row.name).filter(name => immune || !suppress.includes(name));
      parts.push(`${immune ? "Immune to " : ""}${left.length ? list.format(left.map(titleCase)) : preset?.name ?? use.name}`);
    }
    const names = endOptions(board, member.instanceId).filter(({ pick }) => ends.some(end => end.applicationId === pick.applicationId && end.recipientId === pick.recipientId));
    if (names.length) parts.push(`Ends ${list.format(names.map(({ name }) => name))}`);
  }
  const told = unique(parts.filter(Boolean));
  if (depends && told.length) told.push("depends on what comes first");
  return { text: told.join(" · "), ...(issue && { issue }), ...(ruling && { ruling }) };
}
