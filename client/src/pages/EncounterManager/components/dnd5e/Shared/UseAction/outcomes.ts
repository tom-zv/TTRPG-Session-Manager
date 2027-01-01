import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import { LIFE_NAMES } from "shared/domain/dnd5e/useRulesText.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { activeConditions, endings, keptOff, recipientEffect, spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { defenseSources } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { ownConditions } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { currentHpAfter, fullHpNow } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import { damageRulingChoices, resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { isHitPointChange } from "shared/domain/dnd5e/statChange.js";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { isIncapacitatingCondition } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { effectOf, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { ResolvedRow } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { EffectPick, TypedAmount } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { shownEffectName, type Board } from "../Effects/useEffectPicker.js";
import { titleCase } from "../Effects/effectText.js";
import { unique } from "./useDraft.js";

const list = new Intl.ListFormat("en", { type: "conjunction" });

export interface EndOption { pick: EffectPick; name: string }

/** What every active effect on a creature is called, and the conditions it imposes by itself. Then those it has without an effect. */
const effectsOn = ({ effects, viewer, members }: Board, target: number) => (effects?.applications ?? []).flatMap(app =>
  app.recipients.filter(row => row.instanceId === target && !row.dormant).map(row => ({ pick: { applicationId: app.id, recipientId: row.id, revision: app.revision },
    name: shownEffectName(viewer, members, app), conditions: [...activeConditions(recipientEffect(app, row), false)], own: false })))
  .concat(effects ? ownConditions(effects, target).map(({ pick, condition, onSheet }) => ({ pick, name: onSheet ? "kept on the sheet" : condition, conditions: [condition], own: true })) : []);

/** The active effects on a creature, each to be ended as a whole. */
export const endOptions = (board: Board, target: number): EndOption[] => effectsOn(board, target).filter(({ own }) => !own).map(({ pick, name, conditions }) => {
  // The name alone often does not say which condition goes with it.
  const more = conditions.filter(condition => !name.toLowerCase().includes(condition));
  return { pick, name: more.length ? `${name} (${more.join(", ")})` : name };
});

export interface ConditionOption { condition: StandardCondition; from: string[] }

/** The conditions on a creature that a result can end, and the effects that impose them. */
export const conditionOptions = (board: Board, target: number, wanted: readonly StandardCondition[]): ConditionOption[] => {
  const on = effectsOn(board, target);
  return wanted.flatMap(condition => {
    const from = unique(on.filter(({ conditions }) => conditions.includes(condition)).map(({ name }) => name));
    return from.length ? [{ condition, from }] : [];
  });
};

/** A condition ends in every effect that imposes it. */
export const conditionPicks = (board: Board, target: number, chosen: readonly StandardCondition[]): EffectPick[] => effectsOn(board, target).flatMap(({ pick, conditions }) => {
  const ended = chosen.filter(condition => conditions.includes(condition));
  return ended.length ? [{ ...pick, conditions: ended }] : [];
});

/** Something that was to end is gone from the creature or not what it was. */
export const changedEnds = (board: Board, target: number, ends: readonly EffectPick[]) => {
  const now = effectsOn(board, target);
  return ends.some(end => !now.some(({ pick }) => pick.applicationId === end.applicationId && pick.recipientId === end.recipientId && pick.revision === end.revision));
};

/** What ends while nobody chose: everything that fits, unless the caster ends only one of several. */
export const defaultEnds = (board: Board, target: number, result: UseResult): EffectPick[] => {
  if (result.kind !== "end" || result.own) return [];
  if (!result.conditions) { const options = endOptions(board, target); return options.length > 1 ? [] : options.map(option => option.pick); }
  const options = conditionOptions(board, target, result.conditions).map(({ condition }) => condition);
  return result.one && options.length > 1 ? [] : conditionPicks(board, target, options);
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
  const before = sumOf(portions), from = defenseSources(facts.defenses, portions.map(part => part.damageType));
  return {
    text: `${amount} damage${amount !== before ? ` · ${finals.length ? "final" : `${before} before defenses${from.length ? ` (${from.join(", ")})` : ""}`}` : ""}`,
  };
}

/** `exact`: the viewer reads its HP, and nothing before this changes them. */
function healOutcome(heal: number | "full", member: DnD5eEntity, exact: boolean): string {
  if (!exact) return heal === "full" ? "Regains all HP" : `+${heal} HP`;
  const missing = Math.max(0, fullHpOf(member) - member.currentHp);
  const gain = heal === "full" ? missing : Math.min(heal, missing);
  return `+${gain} HP · ${member.currentHp} → ${member.currentHp + gain}${heal !== "full" && gain < heal ? " (full)" : ""}`;
}

/** What an effect does to the maximum and to current Hit Points, by the rules the board itself goes by. */
function maximumOutcome({ name, category, changes: all }: EffectPreset, member: DnD5eEntity, { effects, dryRun }: Board): string | undefined {
  const rows = all?.filter(isHitPointChange);
  if (!rows?.length || !effects) return;
  const next = dryRun({ type: "apply", source: "manual", preset: { name, category, changes: rows }, targets: [{ instanceId: member.instanceId }] });
  if (!next) return;
  const was = `${member.currentHp}/${fullHpNow(member, effects)}`, is = `${currentHpAfter(member, effects, next, true)}/${fullHpNow(member, next)}`;
  return is === was ? `HP stay ${was}` : `${was} → ${is} HP`;
}

const changes = ({ damage, heal, tempHp, life, effects, ends, endsOwn }: ResolvedRow) => !!endsOwn || damage.length > 0 || heal !== undefined || !!tempHp || !!life || effects.length > 0 || ends.length > 0;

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
  for (const { heal, tempHp, life, effects, ends, endsOwn } of rows) {
    if (heal !== undefined && life !== "alive") {
      parts.push(healOutcome(heal, member, exact));
      if (spellRiders(board.effects, member.instanceId, "chillTouch").length) issue ??= "Cannot regain HP now. Leave the healing out for this target.";
    }
    if (tempHp) parts.push(exact && !tempHp.replace && tempHp.amount <= member.tempHp ? `Keeps ${member.tempHp} temporary HP` : `${tempHp.amount} temporary HP`);
    if (life) parts.push(LIFE_NAMES[life]);
    for (const { forced, ...effect } of effects) {
      const preset = effect.kind === "own" ? effectOf(use, effect.variant, effect.extra) : undefined;
      const conditions = effect.kind === "conditions" ? effect.conditions.map(name => ({ name })) : preset?.conditions ?? [];
      const { suppress, immune } = keptOff(conditions, isGm && !forced
        ? (member.conditionImmunities ?? []).map(rule => ({ name: rule.conditionName, note: rule.conditionNote })) : [], preset);
      const left = conditions.map(row => row.name).filter(name => immune || !suppress.includes(name));
      parts.push(`${immune ? "Immune to " : ""}${left.length ? list.format(left.map(titleCase)) : preset?.name ?? use.name}`);
      const maximum = exact && !immune && preset && maximumOutcome(preset, member, board);
      if (maximum) parts.push(maximum);
      if (isGm && !immune && left.some(name => isIncapacitatingCondition({ name }))) {
        const stopped = board.effects?.applications.filter(app => app.source === member.instanceId
          && app.recipients.some(row => endings(app, row).includes("sourceIncapacitated")));
        if (stopped?.length) parts.push(`Ends ${list.format(unique(stopped.map(app => shownEffectName(board.viewer, board.members, app))))}`);
      }
    }
    const names = [...unique(ends.flatMap(end => end.conditions ?? [])).map(titleCase),
      ...endOptions(board, member.instanceId).filter(({ pick }) => ends.some(end => !end.conditions && end.applicationId === pick.applicationId && end.recipientId === pick.recipientId)).map(({ name }) => name)];
    if (endsOwn) parts.unshift("Ends this effect");
    if (names.length) parts.push(`Ends ${list.format(names)}`);
  }
  const told = unique(parts.filter(Boolean));
  if (depends && told.length) told.push("depends on what comes first");
  return { text: told.join(" · "), ...(issue && { issue }), ...(ruling && { ruling }) };
}
