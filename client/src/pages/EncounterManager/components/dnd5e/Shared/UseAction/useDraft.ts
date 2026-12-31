import type { ActionProposal, UseAnswers } from "shared/DTO/actionProposals.js";
import type { CastResult, SpellCast } from "shared/domain/dnd5e/spellCast.js";
import { diceOf, targetLimit, type CastScale } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import type { AddedResult, EffectPick, UseEffect, UseMember, UseOutcome, UsePayment, UseRow, UseSource, UseTotal } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { parseAmount } from "../amount.js";
import { newUseId } from "./useIds.js";

/** What is used. The Compendium spell behind it is read when the form opens. */
export type UsePick = Omit<Extract<UseSource, { kind: "spell" }>, "spell"> | Exclude<UseSource, { kind: "spell" }>;

/** Amounts stay as typed until they are sent. */
export interface AmountDraft { text: string; damageType?: string }

export interface RowDraft {
  step: number;
  target: number;
  outcome?: UseOutcome;
  /** By index in the step's results. */
  results?: Record<number, Partial<AmountDraft> & { applies?: boolean; replace?: true; ends?: EffectPick[] }>;
  extra?: AmountDraft[];
  finalDamage?: string;
  /** The die this mark or attack was rolled with here. */
  rolled?: string;
}

/** One added result for several targets. */
export interface AddedDraft extends AmountDraft {
  kind: AddedResult["kind"];
  targets: number[];
  full?: boolean;
  becomes?: Extract<AddedResult, { kind: "life" }>["becomes"];
  effect?: UseEffect;
  ends?: (EffectPick & { target: number })[];
}

/** A use as it is being filled in. The targets chosen on the board belong to the `active` place. */
export interface ActionDraft {
  /** Kept until the use is saved, so that a second attempt can never count twice. */
  useId: string;
  actor?: UseMember & { controllerRevision: number };
  pick?: UsePick;
  payment?: UsePayment;
  rows: RowDraft[];
  /** The limit each step of repeated targets was last filled up to, or BY_HAND. */
  filled: Record<number, number>;
  totals: Record<string, AmountDraft>;
  variant?: string;
  added: AddedDraft[];
  /** A step, or `addedSlot` of an added result. */
  active?: number;
  /** The list of targets is open. */
  picking?: boolean;
  /** The request this draft answers: the GM's review of it, or the player's correction once it came back. */
  proposal?: ActionProposal;
  /** The GM writes the note that goes back with a returned request. */
  returning?: boolean;
  note?: string;
  /** Why the server refused the last attempt. Nothing was saved. */
  refused?: string;
  /** Sent without an answer so far. */
  submitted?: { runId: string; useId: string };
  /** An earlier attempt may still arrive. */
  retried?: true;
}

/** Nobody fills these up: they were given out before. */
const BY_HAND = -1;
export const newDraft = (): ActionDraft => ({ useId: newUseId(), rows: [], filled: {}, totals: {}, added: [] });

export const addedSlot = (index: number) => -1 - index;
export const totalKey = (step: number, result: number) => `${step}:${result}`;
export const unique = <T,>(values: readonly T[]) => [...new Set(values)];

const isBlank = ({ outcome, results, extra, finalDamage }: RowDraft) => !outcome && !results && !extra && finalDamage === undefined;

/** The rows of one step for those chosen. Whoever stays keeps their answers, and spare darts or rays go around. */
function rowsFor(step: number, rows: RowDraft[], ids: number[], repeats: { limit: number; filled?: number } | undefined): RowDraft[] {
  const next = rows.filter(row => ids.includes(row.target));
  const has = (id: number) => next.some(row => row.target === id);
  if (next.length === rows.length && ids.every(has) && (!repeats || repeats.filled === repeats.limit || repeats.filled === BY_HAND)) return rows;
  const count = (id: number) => next.filter(row => row.target === id).length;
  const giveUp = (many: number) => {
    const most = Math.max(...ids.map(count));
    const spare = next.findLastIndex(row => isBlank(row) && count(row.target) === most && most > many);
    if (spare >= 0) next.splice(spare, 1);
    return spare >= 0;
  };
  for (const id of ids.filter(chosen => !has(chosen))) {
    if (repeats && next.length >= repeats.limit) giveUp(1);
    next.push({ step, target: id });
  }
  if (repeats && ids.length) {
    while (next.length > repeats.limit && giveUp(1));
    while (next.length < repeats.limit) next.push({ step, target: ids.toSorted((a, b) => count(a) - count(b))[0] });
  }
  return ids.flatMap(id => next.filter(row => row.target === id));
}

/** The draft with the board's present choice in it. `steps` are those this use shows. */
export function settleDraft(use: ActionDraft, ids: number[], { cast, scale, steps, actorId }: {
  cast: SpellCast; scale: CastScale; steps: number[]; actorId: number;
}): ActionDraft {
  const chosen = steps.filter(step => cast.steps[step].targets.who !== "self");
  const places = [...chosen, ...use.added.map((_, index) => addedSlot(index))];
  const active = use.active !== undefined && places.includes(use.active) ? use.active : places.at(0);
  const filled = { ...use.filled };
  const rows = steps.flatMap(step => {
    const { targets } = cast.steps[step];
    const own = use.rows.filter(row => row.step === step);
    if (targets.who === "self") return own.length ? own : [{ step, target: actorId }];
    if (step !== active) return own;
    const limit = targets.who === "creatures" && targets.repeat ? targetLimit(cast.steps[step], scale) : null;
    const next = rowsFor(step, own, ids, limit === null ? undefined : { limit, filled: use.filled[step] });
    if (limit !== null && ids.length) filled[step] = limit;
    return next;
  });
  return { ...use, active, rows, filled, added: use.added.map((group, index) => addedSlot(index) === active ? { ...group, targets: ids } : group) };
}

export const targetsOf = ({ rows, added }: Pick<ActionDraft, "rows" | "added">, place: number) =>
  place < 0 ? added[-1 - place]?.targets ?? [] : unique(rows.filter(row => row.step === place).map(row => row.target));

/** Whoever left the board takes along what was entered for them. */
export const withoutTargets = (use: ActionDraft, gone: number[]): ActionDraft => ({ ...use,
  rows: use.rows.filter(row => !gone.includes(row.target)),
  added: use.added.map(group => ({ ...group, targets: group.targets.filter(id => !gone.includes(id)), ends: group.ends?.filter(end => !gone.includes(end.target)) })) });

/** Undefined while empty, null when it is no whole amount. */
const read = (text = "") => text.trim() ? parseAmount(text, true) : undefined;
export const hasAmount = (result: CastResult) => result.kind === "damage" || result.kind === "heal" || result.kind === "tempHp";
/** The dice of a result, or undefined when the table or the target's own HP sets it. */
export const rolls = (result: CastResult, scale: CastScale, critical?: boolean) =>
  "amount" in result && typeof result.amount === "object" ? diceOf(result.amount, scale, critical) : undefined;

/** `problem`: something typed that cannot be read, or an added result without its answer. */
export function answersOf(use: ActionDraft, { cast, scale, steps, effect, memberOf, endsFor, outcomeOf }: {
  cast: SpellCast; scale: CastScale; steps: number[]; effect: UseEffect | null;
  memberOf: (id: number) => UseMember | undefined;
  endsFor: (target: number, result: CastResult) => EffectPick[];
  /** What counts while nobody marked it, such as the HP the GM can read. */
  outcomeOf: (row: RowDraft) => UseOutcome | undefined;
}): { answers: UseAnswers; problem?: string } {
  let problem: string | undefined;
  const amount = (text?: string) => {
    const value = read(text);
    if (value === null) problem ??= "Use whole numbers for the amounts.";
    return value ?? undefined;
  };
  const totals = steps.flatMap(step => cast.steps[step].results.flatMap((found, result): UseTotal[] => {
    if (!hasAmount(found)) return [];
    const { text, damageType } = use.totals[totalKey(step, result)] ?? {};
    const dice = rolls(found, scale);
    const value = amount(text) ?? (dice && !dice.count ? dice.max : undefined);
    return value === undefined ? [] : [{ step, result, amount: value, ...(damageType && { damageType }) }];
  }));
  const rows = use.rows.flatMap((row): UseRow[] => {
    const target = memberOf(row.target);
    if (!target) return [];
    const { results: found, test } = cast.steps[row.step];
    const results = found.flatMap((entry, result) => {
      const { text, applies, replace, damageType: own, ends } = row.results?.[result] ?? {};
      const value = amount(text);
      // Without a total the chosen type has no other place to travel in.
      const damageType = own ?? (totals.some(total => total.step === row.step && total.result === result) ? undefined : use.totals[totalKey(row.step, result)]?.damageType);
      const picks = entry.kind === "end" ? ends ?? endsFor(row.target, entry) : undefined;
      const answer = { ...(value !== undefined && { amount: value }), ...(damageType && { damageType }), ...(applies !== undefined && { applies }), ...(replace && { replace }), ...(picks && { ends: picks }) };
      return Object.keys(answer).length ? [{ result, ...answer }] : [];
    });
    const extra = row.extra?.flatMap(part => {
      const value = amount(part.text);
      return value === undefined ? [] : [{ damageType: part.damageType ?? null, amount: value }];
    });
    const finalDamage = amount(row.finalDamage);
    const outcome = test ? row.outcome ?? outcomeOf(row) : undefined;
    return [{ step: row.step, target, ...(outcome && { outcome }), ...(results.length && { results }), ...(extra?.length && { extra }), ...(finalDamage !== undefined && { finalDamage }) }];
  });
  const added = use.added.flatMap((group): AddedResult[] => {
    const one = ((): AddedAnswer | undefined => {
      switch (group.kind) {
        case "damage": { const value = amount(group.text); return value === undefined ? undefined : { kind: group.kind, amount: value, damageType: group.damageType ?? null }; }
        case "heal": { const value = group.full ? "full" : amount(group.text); return value === undefined ? undefined : { kind: group.kind, amount: value }; }
        case "tempHp": { const value = amount(group.text); return value === undefined ? undefined : { kind: group.kind, amount: value }; }
        case "life": return group.becomes && { kind: group.kind, becomes: group.becomes };
        case "effect": return group.effect && { kind: group.kind, effect: group.effect };
        case "end": return undefined;
      }
    })();
    const all = group.kind === "end"
      ? (group.ends ?? []).filter(end => group.targets.includes(end.target)).flatMap(({ target: id, ...pick }): AddedResult[] => { const target = memberOf(id); return target ? [{ kind: "end", target, ...pick }] : []; })
      : one ? group.targets.flatMap((id): AddedResult[] => { const target = memberOf(id); return target ? [{ ...one, target } as AddedResult] : []; }) : [];
    if (!all.length) problem ??= group.targets.length ? "Fill in the added result, or remove it." : "Choose a target for the added result.";
    return all;
  });
  return { answers: { rows, totals, effect, added }, problem };
}

type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
type AddedAnswer = WithoutTarget<AddedResult>;

const typed = (value: number | undefined) => value === undefined ? {} : { text: String(value) };

/** A request opened again: by its player as they sent it, by the GM with the answers they had given. */
export function openProposal(proposal: ActionProposal, gm: boolean, controllerRevision = proposal.controllerRevision) {
  const { intent, useId } = proposal;
  const { rows, totals, effect, added } = gm && proposal.review || intent;
  const { source } = intent;
  const use: ActionDraft = {
    ...newDraft(), useId, proposal, actor: { ...intent.actor, controllerRevision },
    pick: source.kind === "spell" ? { kind: source.kind, sourceId: source.sourceId, entryId: source.entryId } : source,
    payment: intent.payment,
    totals: Object.fromEntries(totals.map(({ step, result, amount, damageType }) => [totalKey(step, result), { text: String(amount), damageType }])),
    ...(effect?.kind === "spell" && { variant: effect.variant }),
    rows: rows.map(({ step, target, outcome, results, extra, finalDamage }) => ({ step, target: target.instanceId, outcome,
      ...(results && { results: Object.fromEntries(results.map(({ result, amount, damageType, applies, replace, ends }) => [result, { ...typed(amount), damageType, applies, replace, ends }])) }),
      ...(extra && { extra: extra.map(part => ({ text: String(part.amount), damageType: part.damageType ?? undefined })) }),
      ...(finalDamage !== undefined && { finalDamage: String(finalDamage) }) })),
    added: [],
  };
  // The type of a rolled attack is chosen once for all of them.
  for (const row of use.rows) for (const [result, own] of Object.entries(row.results ?? {})) {
    if (!own.damageType) continue;
    use.totals[`${row.step}:${result}`] ??= { text: "", damageType: own.damageType };
    if (use.totals[`${row.step}:${result}`].damageType === own.damageType) delete own.damageType;
  }
  for (const { target: { instanceId: target }, ...entry } of added) {
    const group: AddedDraft = { kind: entry.kind, targets: [target], text: "amount" in entry && entry.amount !== "full" ? String(entry.amount) : "",
      ...("amount" in entry && entry.amount === "full" && { full: true }),
      ...(entry.kind === "damage" && { damageType: entry.damageType ?? undefined }), ...(entry.kind === "life" && { becomes: entry.becomes }),
      ...(entry.kind === "effect" && { effect: entry.effect }),
      ...(entry.kind === "end" && { ends: [{ target, applicationId: entry.applicationId, recipientId: entry.recipientId, revision: entry.revision }] }) };
    const same = use.added.find(other => other.kind === group.kind && (group.kind === "end" || sameJson({ ...other, targets: [] }, { ...group, targets: [] })));
    if (same) Object.assign(same, { targets: unique([...same.targets, target]), ...(same.ends && { ends: [...same.ends, ...group.ends ?? []] }) });
    else use.added.push(group);
  }
  use.active = (use.rows.find(row => row.target !== intent.actor.instanceId) ?? use.rows.at(0))?.step ?? (use.added.length ? addedSlot(0) : undefined);
  use.filled = Object.fromEntries(use.rows.map(row => [row.step, BY_HAND]));
  return { use, ids: use.active === undefined ? [] : targetsOf(use, use.active), source: { kind: "combatant", instanceId: intent.actor.instanceId } as const };
}
