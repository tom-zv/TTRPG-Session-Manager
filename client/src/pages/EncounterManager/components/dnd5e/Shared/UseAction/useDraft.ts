import type { PcCastOption } from "shared/DTO/pcSheets/types.js";
import type { ActionProposal, UseAnswers } from "shared/DTO/actionProposals.js";
import type { UseResult, UseRules, UseStep } from "shared/domain/dnd5e/useRules.js";
import { creatureSource, type HeldUse, type UseCreature, type UseRecords } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { diceOf, targetLimit, type UseScale } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import type { ItemRecord } from "shared/domain/encounters/dnd5e/inventory.js";
import type { ItemCast } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import type { AddedResult, EffectPick, ExtraAmount, GivenNumbers, UseEffect, UseExtra, UseMember, UseOutcome, UsePayment, UseRow, UseSource, UseTotal } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { canMark, gets, isBareEffect, isDerived, landedOn, ownSteps, type WholeRules } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { lowers, type DealtResult, type UseCount } from "shared/domain/encounters/dnd5e/useAction/hits.js";
import { sameJson } from "shared/domain/sameJson.js";
import { parseAmount } from "../amount.js";
import { newUseId } from "./useIds.js";

/** `spell`: the one chosen for a use that casts one, which the form waits for. */
export type FeaturePick = Omit<Extract<UseSource, { kind: "feature" }>, "option" | "with" | "spell"> & { spell?: number };

/** What is used. The spell or option behind it is read when the form opens. */
export type UsePick = Omit<Extract<UseSource, { kind: "spell" }>, "spell" | "with"> | FeaturePick
  | Omit<Extract<UseSource, { kind: "item" }>, "item"> | ItemCast | Omit<Extract<UseSource, { kind: "creatureSpell" }>, "spell" | "castLevel">
  | Omit<Extract<UseSource, { kind: "creatureAction" }>, "state"> | Extract<UseSource, { kind: "laterStep" }>;

/** What was read for the form: the records a use is bound to, and that of the carried item as the sheet has it. */
export type ReadRecords = UseRecords & { item?: ItemRecord | null };

/** Amounts stay as typed until they are sent. */
export interface AmountDraft { text: string; damageType?: string }

/** What it was an answer to: the damage result that it adds to, and the types that were on offer. Both stay when that result or the reason is gone. */
export interface ReadyDraft extends AmountDraft { result?: number; types?: string[] }

/** The GM's word on the damage, and the damage and defenses it was given on. On anything else it says nothing. */
export interface Ruling { text: string; on?: string }

export interface RowDraft {
  mark?: UseRow["mark"];
  mode?: UseRow["mode"];
  /** Mode when the attack was answered by hand. A player's answer starts at Normal. */
  outcomeMode?: UseRow["mode"];
  step: number;
  target: number;
  outcome?: UseOutcome;
  /** By index in the step's results. */
  results?: Record<number, Partial<AmountDraft> & { applies?: boolean; replace?: true; ends?: EffectPick[] }>;
  extra?: AmountDraft[];
  /** What was rolled for the extras that the reasons name, by their key. */
  ready?: Record<string, ReadyDraft>;
  /** The reasons that count this time although only the table can say so, by their key. What was rolled for one says it as well (`tickedOf`), so this is for the open form alone. */
  ticked?: string[];
  /** The attack of the target that an effect on a weapon means. */
  attack?: string;
  item?: number;
  ruling?: Ruling;
  /** What the board answered by itself when this was filled in, from its HP or as nobody rolls. */
  known?: UseOutcome;
  /** The die this mark or attack was rolled with here. */
  rolled?: { text: string; total: number; keep?: UseRow["mode"] };
}

/** One added result for several targets. */
export interface AddedDraft extends AmountDraft {
  kind: AddedResult["kind"];
  targets: number[];
  full?: boolean;
  becomes?: Extract<AddedResult, { kind: "life" }>["becomes"];
  effect?: UseEffect;
  ends?: (EffectPick & { target: number })[];
  /** By target. */
  rulings?: Record<number, Ruling>;
}

/** What the answers were given on, beside the actor and the payment. Whatever changed since is asked about again, never exchanged. */
export interface Pins {
  /** The spell, catalog option or stat block row behind it. Null for what has none, as a sheet's copy of a spell can. */
  record: ReturnType<typeof recordOf>;
  /** Of the payment. Absent while a newly chosen one still follows the board. */
  castLevel?: number;
  /** The concentration it ends, or null for none. */
  replaces?: HeldConcentration | null;
}

/** A use as it is being filled in. The targets chosen on the board belong to the `active` place. */
export interface ActionDraft {
  /** Kept until the use is saved, so that a second attempt can never count twice. */
  useId: string;
  actor?: UseMember & { controllerRevision: number };
  pick?: UsePick;
  payment?: UsePayment;
  /** The numbers a stat block leaves out, as typed. */
  given?: Partial<Record<keyof GivenNumbers, string>>;
  /** What was typed for the numbers that its effects ask for. */
  typed?: Record<string, string>;
  /** The extras ticked, in the order of their steps, each as it was read. Absent: those that always come with the use. */
  with?: UseExtra[];
  options?: PcCastOption[];
  /** One of them is gone or changed, and what was filled in for it went too. Said until the next edit. */
  lost?: true;
  /** What it takes of the turn, null for nothing. Absent while that follows what is printed. */
  spends?: TurnKind | null;
  /** Absent until the form has read the action. */
  pins?: Pins;
  /** The steps that bring back to life. Absent until the form has read the action. */
  raising?: number[];
  rows: RowDraft[];
  /** The limit each step of repeated targets was last filled up to, or BY_HAND, also for a step after a hit whose targets somebody chose. */
  filled: Record<number, number>;
  totals: Record<string, AmountDraft>;
  /** Null is the effect itself, chosen over its variants. */
  variant?: string | null;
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
  /** What the server said of it when asked. Until then nothing may drop this draft. */
  receipt?: "saved" | "undone" | "absent";
  /** An earlier attempt may still arrive. */
  retried?: true;
}

/** Nobody fills these up or in: they were given out before. */
const BY_HAND = -1;
export const newDraft = (): ActionDraft => ({ useId: newUseId(), rows: [], filled: {}, totals: {}, added: [] });

export const addedSlot = (index: number) => -1 - index;
export const totalKey = (step: number, result: number) => `${step}:${result}`;
export const unique = <T,>(values: readonly T[]) => [...new Set(values)];

const isBlank = ({ mark, mode, outcome, results, extra, ready, ticked, attack, ruling }: RowDraft) => !mark && !mode && !outcome && !results && !extra && !ready && !ticked && !attack && !ruling;

/** One extra that a reason names. `text`: what was rolled, or its plain number until somebody says otherwise. */
export interface ReadyExtra extends ReadyDraft { key: string; source: string; dice?: { count: number; sides: number };
  /** The type of the damage that it adds to, where it has none of its own. */
  like?: string;
  /** The row does not get the damage that it was added to, so it is neither counted nor sent. */
  off?: true }

const GONE = "No longer in use";

/** The lines of a row that count: those ticked, and those with an answer. */
export const tickedOf = ({ ticked = [], ready = {} }: Pick<RowDraft, "ticked" | "ready">): ReadonlySet<string> =>
  new Set([...ticked, ...Object.entries(ready).flatMap(([key, { text }]) => text.trim() ? [key] : [])]);

/**
 * `fresh`: nobody else filled this in, so a plain number counts without an answer. `named`: every line that the reasons have for
 * this row, with its source, whether or not it counts now. An answer that none of them names had a reason once. It is still
 * shown and sent. An answer stays with the damage it was given for, so without that damage it waits.
 */
export function readyExtras({ ready = {}, outcome }: Pick<RowDraft, "ready" | "outcome">, { counts, deals, named, fresh }: {
  counts: readonly UseCount[]; deals: readonly DealtResult[]; named: ReadonlyMap<string, string>; fresh: boolean;
}): ReadyExtra[] {
  const isOff = (result: number | undefined): { off?: true } => result !== undefined && !deals.some(deal => deal.result === result) ? { off: true } : {};
  const now = counts.filter(count => !lowers(count)).map(({ key, source, amount, type, types, dealt }): ReadyExtra => {
    const { text = typeof amount === "number" && fresh ? String(amount) : "", damageType: chosen, result: given, types: offered } = ready[key] ?? {};
    // Until somebody has chosen among several types, it goes with what there is now.
    const permitted = types ?? (!type && chosen ? offered : undefined), known = type ?? (chosen && (permitted ? permitted.includes(chosen) : resultOf(deals, chosen) !== undefined) ? chosen : undefined);
    const result = resultOf(deals, known) ?? (chosen || !offered ? given : undefined) ?? dealt?.result;
    const off = isOff(result), damageType = known ?? (off.off && chosen);
    return { key, source, text, ...(damageType && { damageType }), ...(permitted && { types: permitted }), ...(result !== undefined && { result }), ...off, ...(!off.off && !type && !types && dealt?.type && { like: dealt.type }),
      ...(typeof amount !== "number" && { dice: { count: amount.count * (outcome === "critical" ? 2 : 1), sides: amount.sides } }) };
  });
  return [...now, ...Object.entries(ready).flatMap(([key, entry]): ReadyExtra[] => {
    const source = named.get(key), result = resultOf(deals, entry.damageType) ?? entry.result, off = isOff(result);
    return !entry.text || now.some(part => part.key === key) || source !== undefined && !off.off ? [] : [{ key, source: source ?? GONE, ...entry, result, ...off }];
  })];
}

/** The damage of a type that a row gets. */
export const resultOf = (deals: readonly DealtResult[], damageType: string | undefined) => damageType === undefined ? undefined : deals.find(({ type }) => type === damageType)?.result;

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

const overruled = ({ results = {} }: RowDraft) => Object.entries(results).flatMap(([result, { applies }]) => applies === undefined ? [] : [{ result: Number(result), applies }]);

export const sameExtra = (a: UseExtra, b: UseExtra) => a.featureId === b.featureId && a.use === b.use && sameJson(a.option, b.option);

/** The draft without what was filled in from this step on. Added results have places of their own. */
const withoutSteps = (use: ActionDraft, first: number) => ({
  rows: use.rows.filter(row => row.step < first), active: use.active !== undefined && use.active >= first ? undefined : use.active,
  filled: Object.fromEntries(Object.entries(use.filled).filter(([step]) => Number(step) < first)),
  totals: Object.fromEntries(Object.entries(use.totals).filter(([key]) => Number(key.split(":")[0]) < first)),
});

/** Where the steps of the extra after these begin. */
const stepsBefore = (main: HeldUse, extras: readonly (HeldUse | undefined)[]) => extras.reduce((sum, held) => sum + (held?.use.steps.length ?? 0), main.use.steps.length);
const heldAs = ({ featureId, use }: UseExtra, offered: readonly HeldUse[]) => offered.find(held => held.feature.id === featureId && held.use.key === use);

/** Takes one off again. Those behind it lose their answers too, as in `settleExtras`. */
export const withoutExtra = (use: ActionDraft, at: number, main: HeldUse, offered: readonly HeldUse[]) => ({
  ...withoutSteps(use, stepsBefore(main, (use.with ?? []).slice(0, at).map(row => heldAs(row, offered)))), with: use.with?.toSpliced(at, 1) });

/**
 * The answers of an extra stand behind those of the use and of the extras ticked before it. Once one is gone from the sheet
 * or was changed, its own go, and those behind it, whose place nobody can tell any more. A changed one stays ticked.
 * Until somebody chose, those are ticked that always come with the use.
 */
export function settleExtras(use: ActionDraft, main: HeldUse, offered: readonly HeldUse[]): ActionDraft {
  if (!use.with) {
    const always = offered.filter(held => held.use.always);
    return always.length ? { ...use, with: always.map(({ feature, use: { key }, option }) => ({ featureId: feature.id, use: key, option })) } : use;
  }
  const chosen = use.with;
  const now = chosen.map(row => heldAs(row, offered));
  const lost = chosen.findIndex((row, index) => !now[index] || !sameJson(row.option, now[index].option));
  if (lost < 0) return use;
  return { ...use, ...withoutSteps(use, stepsBefore(main, now.slice(0, lost))), lost: true, with: chosen.flatMap((row, index) => {
    const held = now[index];
    return !held ? [] : sameJson(row.option, held.option) ? [row] : [{ featureId: row.featureId, use: row.use, option: held.option }];
  }) };
}

/** The draft with the board's present choice in it. `steps` are those this use shows. */
export function settleDraft(use: ActionDraft, ids: number[], { rules, scale, steps, actorId, outcomeOf }: {
  rules: WholeRules; scale: UseScale; steps: number[]; actorId: number;
  /** What counts for a row, for the extras of those that the use landed on. */
  outcomeOf: (row: RowDraft) => UseOutcome | undefined;
}): ActionDraft {
  const chosen = steps.filter(step => rules.steps[step].targets.who !== "self" && !isDerived(rules, step));
  const places = [...chosen, ...use.added.map((_, index) => addedSlot(index))];
  const kept = use.active !== undefined && places.includes(use.active), active = kept ? use.active : places.at(0);
  // The board's choice was made for a known place. One that is first by default keeps whom it has.
  const own = kept || active === undefined ? [] : targetsOf(use, active), here = own.length ? own : ids;
  const raising = rules.steps.flatMap(({ results }, step) => results.some(result => result.kind === "life" && result.becomes === "alive") ? [step] : []);
  const filled = { ...use.filled };
  const rows: RowDraft[] = [];
  for (const step of steps) rows.push(...rowsOf(step));
  function rowsOf(step: number): RowDraft[] {
    const { targets } = rules.steps[step];
    const own = use.rows.filter(row => row.step === step);
    if (isDerived(rules, step)) {
      const reached = rows.filter(row => row.step < ownSteps(rules) && landedOn(rules, { step: row.step, outcome: outcomeOf(row), results: overruled(row) }));
      return unique(reached.map(row => row.target)).map(target => own.find(row => row.target === target) ?? { step, target });
    }
    if (targets.who === "self") return own.length ? own : [{ step, target: actorId }];
    // A save after a hit is first of all for whoever was hit, until somebody chooses otherwise.
    const follows = rules.steps[step].test?.kind === "save" && !(targets.who === "creatures" && targets.repeat) && steps.some(other => other < step && rules.steps[other].test?.kind === "attack");
    // The board's choice moves only with a press, so it tells that from looking at the list.
    if (follows && step === active && !sameJson(ids.toSorted(), targetsOf(use, step).toSorted())) filled[step] = BY_HAND;
    if (follows && filled[step] !== BY_HAND) {
      const hit = rows.filter(row => rules.steps[row.step].test?.kind === "attack" && ["landed", "critical"].includes(outcomeOf(row) ?? ""));
      return unique(hit.map(row => row.target)).map(target => own.find(row => row.target === target) ?? { step, target });
    }
    if (step !== active) return own;
    const limit = targets.who === "creatures" && targets.repeat ? targetLimit(rules.steps[step], scale) : null;
    const next = rowsFor(step, own, here, limit === null ? undefined : { limit, filled: use.filled[step] });
    if (limit !== null && here.length) filled[step] = limit;
    return next;
  }
  // A hit can add its saving throw after the creature was marked on the attack.
  if (rules.marks) {
    const marks = new Map(rows.filter(row => row.mark).map(row => [row.target, row.mark]));
    rows.forEach((row, index) => {
      const mark = row.step === rules.markStep ? "heightened" : marks.get(row.target);
      if (mark && !row.mark && canMark(rules.steps[row.step], mark, row.target === actorId)) rows[index] = { ...row, mark };
    });
  }
  return { ...use, active, raising, rows, filled, added: use.added.map((group, index) => addedSlot(index) === active ? { ...group, targets: here } : group) };
}

export const targetsOf = ({ rows, added }: Pick<ActionDraft, "rows" | "added">, place: number) =>
  place < 0 ? added[-1 - place]?.targets ?? [] : unique(rows.filter(row => row.step === place).map(row => row.target));

/** Whether a place reaches somebody in the Grave: only where they are brought back. A step says so once its action was read. */
export const raisesAt = ({ raising, added }: Pick<ActionDraft, "raising" | "added">, place: number) =>
  place < 0 ? added[-1 - place]?.becomes === "alive" : raising?.includes(place) ?? true;

/** Everybody the draft names, each at the place that names them. */
export const namedIn = ({ rows, added }: ActionDraft) =>
  [...rows.map(({ step, target }) => ({ place: step, target })), ...added.flatMap(({ targets }, index) => targets.map(target => ({ place: addedSlot(index), target })))];

/** Whoever a place cannot have any more takes along what was entered for them there. */
export const withoutTargets = (use: ActionDraft, gone: (place: number, id: number) => boolean): ActionDraft => ({ ...use,
  rows: use.rows.filter(row => !gone(row.step, row.target)),
  added: use.added.map((group, index) => {
    const stays = (id: number) => !gone(addedSlot(index), id);
    return { ...group, targets: group.targets.filter(stays), ends: group.ends?.filter(end => stays(end.target)) };
  }) });

/** Undefined while empty, null when it is no whole amount. */
const read = (text = "") => text.trim() ? parseAmount(text, true) : undefined;
export const hasAmount = (result: UseResult) => result.kind === "damage" || result.kind === "heal" || result.kind === "tempHp";
/** The dice of a result, or undefined when the table or the target's own HP sets it. */
export const rolls = (result: UseResult, scale: UseScale, critical?: boolean) =>
  "amount" in result && typeof result.amount === "object" ? diceOf(result.amount, scale, critical) : undefined;

/** Damage from something else comes with a hit, and with whatever a step without attacks does. */
export const takesExtra = ({ test }: UseStep, outcome?: UseOutcome) => test?.kind !== "attack" || outcome === "landed" || outcome === "critical";

/** Whether a step asks for one amount for everybody. Once all are marked, a roll that nobody takes is not asked for. */
export const asksTotal = ({ test, results }: UseStep, at: number, rows: readonly RowDraft[], outcomeOf: (row: RowDraft) => UseOutcome | undefined) =>
  test?.kind !== "attack" && (results[at].if === undefined || rows.some(row => row.results?.[at]?.applies)) && !(test && rows.length && rows.every(row => { const outcome = outcomeOf(row); return outcome && !gets(results[at], outcome, row.results?.[at]?.applies, row.mark); }));

export type Answers = {
  answers: UseAnswers;
  /** The drafts that `answers.rows` and `answers.added` come from, in the same order. */
  rowDrafts: RowDraft[];
  addedFrom: { group: number; target: number }[];
  problem?: string;
};

/**
 * Only what the form shows now: a field that its outcome took away is neither read nor sent, and comes back with it.
 * `problem`: something typed that cannot be read, or an added result without its answer.
 */
export function answersOf(use: ActionDraft, { rules, scale, steps, effect, memberOf, endsFor, outcomeOf, extrasFor = () => [], asksWeapon = () => false }: {
  rules: UseRules; scale: UseScale; steps: number[]; effect: UseEffect | null;
  memberOf: (id: number) => UseMember | undefined;
  endsFor: (target: number, result: UseResult) => EffectPick[];
  /** What counts while nobody marked it, such as the HP the GM can read. */
  outcomeOf: (row: RowDraft) => UseOutcome | undefined;
  extrasFor?: (row: RowDraft) => ReadyExtra[];
  asksWeapon?: (row: RowDraft) => boolean;
}): Answers {
  let problem: string | undefined;
  const amount = (text?: string) => {
    const value = read(text);
    if (value === null) problem ??= "Use whole numbers for the amounts.";
    return value ?? undefined;
  };
  const totals = steps.flatMap(step => rules.steps[step].results.flatMap((found, result): UseTotal[] => {
    if (!hasAmount(found)) return [];
    const { text, damageType } = use.totals[totalKey(step, result)] ?? {};
    const dice = rolls(found, scale);
    const value = (asksTotal(rules.steps[step], result, use.rows.filter(row => row.step === step), outcomeOf) ? amount(text) : undefined) ?? (dice && !dice.count ? dice.max : undefined);
    return value === undefined ? [] : [{ step, result, amount: value, ...(damageType && { damageType }) }];
  }));
  const rowDrafts = use.rows.filter(row => memberOf(row.target));
  const rows = rowDrafts.map((row): UseRow => {
    const { results: found, test } = rules.steps[row.step];
    const outcome = test ? outcomeOf(row) : undefined;
    const results = found.flatMap((entry, result) => {
      const { text, applies, replace, damageType: own, ends } = row.results?.[result] ?? {};
      const taken = gets(entry, outcome, applies, row.mark);
      const value = taken ? amount(text) : undefined;
      // Without a total the chosen type has no other place to travel in.
      const damageType = !taken && (!test || outcome) ? undefined : own ?? (totals.some(total => total.step === row.step && total.result === result) ? undefined : use.totals[totalKey(row.step, result)]?.damageType);
      const picks = taken && entry.kind === "end" && !entry.own ? ends ?? endsFor(row.target, entry) : undefined;
      const answer = { ...(value !== undefined && { amount: value }), ...(damageType && { damageType }), ...(applies !== undefined && { applies }), ...(taken && replace && { replace }), ...(picks && { ends: picks }) };
      return Object.keys(answer).length ? [{ result, ...answer }] : [];
    });
    const extra = takesExtra(rules.steps[row.step], outcome) ? [...extrasFor(row), ...row.extra ?? []].flatMap((part: AmountDraft & Partial<ReadyExtra>) => {
      if (part.off) return [];
      const value = amount(part.text);
      if (value && part.types && !part.damageType) problem ??= part.source === GONE ? "Choose the damage type of the line that is no longer in use." : `Choose the damage type of ${part.source}.`;
      return value === undefined ? [] : [{ damageType: part.damageType ?? null, amount: value, ...(part.key !== undefined && { from: part.key }), ...(part.result !== undefined && { result: part.result }) }];
    }) : undefined;
    return { step: row.step, target: memberOf(row.target)!, ...(row.mark && { mark: row.mark }), ...(row.mode && { mode: row.mode }), ...(outcome && { outcome }), ...(row.attack && asksWeapon(row) && { attack: row.attack, ...(row.item !== undefined && { item: row.item }) }), ...(results.length && { results }), ...(extra?.length && { extra }) };
  });
  const addedFrom: Answers["addedFrom"] = [];
  const added = use.added.flatMap((group, index): AddedResult[] => {
    const one = ((): AddedAnswer | undefined => {
      switch (group.kind) {
        case "damage": { const value = amount(group.text); return value === undefined ? undefined : { kind: group.kind, amount: value, damageType: group.damageType ?? null }; }
        case "heal": { const value = group.full ? "full" : amount(group.text); return value === undefined ? undefined : { kind: group.kind, amount: value }; }
        case "tempHp": { const value = amount(group.text); return value === undefined ? undefined : { kind: group.kind, amount: value }; }
        case "life": return group.becomes && { kind: group.kind, becomes: group.becomes };
        case "effect": return group.effect && !isBareEffect(rules, group.effect) ? { kind: group.kind, effect: group.effect } : undefined;
        case "end": return undefined;
      }
    })();
    const all = group.kind === "end"
      ? (group.ends ?? []).filter(end => group.targets.includes(end.target)).flatMap(({ target: id, ...pick }): AddedResult[] => { const target = memberOf(id); return target ? [{ kind: "end", target, ...pick }] : []; })
      : one ? group.targets.flatMap((id): AddedResult[] => { const target = memberOf(id); return target ? [{ ...one, target } as AddedResult] : []; }) : [];
    if (!all.length) problem ??= group.targets.length ? "Fill in the added result, or remove it." : "Choose a target for the added result.";
    addedFrom.push(...all.map(entry => ({ group: index, target: entry.target.instanceId })));
    return all;
  });
  return { answers: { rows, totals, effect, added }, rowDrafts, addedFrom, problem };
}

type WithoutTarget<T> = T extends unknown ? Omit<T, "target"> : never;
type AddedAnswer = WithoutTarget<AddedResult>;

const typed = (value: number | undefined) => value === undefined ? {} : { text: String(value) };

/**
 * What the use is recorded with: the pick, and the spell, option, item or row it was read from. The first option is that of
 * the use itself. `actor`: the creature whose stat block says it all.
 */
export function sourceOf(pick: UsePick, { spell, options: [option] = [], item }: ReadRecords, castLevel = 0, actor: Pick<UseCreature, "actions" | "traits"> = {}): UseSource {
  const known = (record: { id: number; revision: number } | undefined) => ({ id: record?.id ?? 0, revision: record?.revision ?? 0 });
  switch (pick.kind) {
    case "spell": return { ...pick, spell: spell ? known(spell) : null };
    case "itemSpell": return { ...pick, item: item ?? known(undefined), spell: spell ? known(spell) : null };
    case "creatureSpell": return { ...pick, castLevel, spell: spell ? known(spell) : null };
    case "creatureAction": return creatureSource(actor, pick);
    case "feature": { const { spell: chosen, ...use } = pick; return { ...use, option: known(option), ...(chosen !== undefined && { spell: known(spell ?? undefined) }) }; }
    case "item": return { ...pick, item: item ?? null };
    default: return pick;
  }
}

/** What a source was read from. For the spell of an item or a feature that is both. A row of a stat block has no number of its own beside its state. */
export const recordOf = (source: UseSource): ItemRecord & { item?: ItemRecord } | null => source.kind === "spell" || source.kind === "creatureSpell" ? source.spell
  : source.kind === "itemSpell" ? { ...source.spell ?? { id: 0, revision: 0 }, item: source.item }
  : source.kind === "feature" ? source.spell ? { ...source.spell, item: source.option } : source.option : source.kind === "item" ? source.item : source.kind === "creatureAction" ? { id: 0, revision: source.state } : null;

/** The same choice without the record it was read from. */
function pickOf(source: UseSource): UsePick {
  switch (source.kind) {
    case "spell": return { kind: source.kind, sourceId: source.sourceId, entryId: source.entryId };
    case "itemSpell": return { kind: source.kind, rowId: source.rowId, name: source.name, ...(source.level !== undefined && { level: source.level }), payment: source.payment };
    case "feature": return { kind: source.kind, featureId: source.featureId, use: source.use, ...(source.spell && { spell: source.spell.id }) };
    case "item": return { kind: source.kind, rowId: source.rowId, use: source.use };
    case "creatureAction": return { kind: source.kind, section: source.section, name: source.name };
    default: return source;
  }
}

/** Those that a reason named go back to it. */
function extrasOf(extra: readonly ExtraAmount[] = []): Pick<RowDraft, "extra" | "ready"> {
  const [byHand, named] = [extra.filter(part => part.from === undefined), extra.filter(part => part.from !== undefined)];
  const draft = ({ amount, damageType, result }: ExtraAmount) => ({ text: String(amount), damageType: damageType ?? undefined, ...(result !== undefined && { result }) });
  return { ...(byHand.length && { extra: byHand.map(draft) }),
    ...(named.length && { ready: Object.fromEntries(named.map(part => [part.from!, draft(part)])) }) };
}

/** A request opened again: by its player as they sent it, by the GM with the answers they had given. */
export function openProposal(proposal: ActionProposal, gm: boolean, controllerRevision = proposal.controllerRevision) {
  const { intent, useId } = proposal;
  const { rows, totals, effect, added, typed: numbers } = gm && proposal.review || intent;
  const { source } = intent;
  const use: ActionDraft = {
    ...newDraft(), useId, proposal, actor: { ...intent.actor, controllerRevision },
    pick: pickOf(source),
    ...(source.kind === "spell" && source.with && { options: source.with }),
    ...(source.kind === "feature" && { with: source.with ?? [] }),
    ...(numbers && { typed: Object.fromEntries(Object.entries(numbers).map(([ask, number]) => [ask, String(number)])) }),
    payment: intent.payment, spends: intent.spends?.kind ?? null, pins: { record: recordOf(source), castLevel: proposal.castLevel, replaces: intent.replaces ?? null },
    totals: Object.fromEntries(totals.map(({ step, result, amount, damageType }) => [totalKey(step, result), { text: String(amount), damageType }])),
    ...(effect?.kind === "own" && { variant: effect.variant }),
    rows: rows.map(({ step, target, mark, mode, outcome, attack, item, results, extra, finalDamage }) => ({ step, target: target.instanceId, outcome, ...(mark && { mark }), ...(mode && { mode, outcomeMode: mode }), ...(attack && { attack }), ...(item !== undefined && { item }),
      ...(results && { results: Object.fromEntries(results.map(({ result, amount, damageType, applies, replace, ends }) => [result, { ...typed(amount), damageType, applies, replace, ends }])) }),
      ...extrasOf(extra),
      ...(finalDamage !== undefined && { ruling: { text: String(finalDamage) } }) })),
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
      ...(entry.kind === "damage" && { damageType: entry.damageType ?? undefined, ...(entry.finalDamage !== undefined && { rulings: { [target]: { text: String(entry.finalDamage) } } }) }), ...(entry.kind === "life" && { becomes: entry.becomes }),
      ...(entry.kind === "effect" && { effect: entry.effect }),
      ...(entry.kind === "end" && { ends: [{ target, applicationId: entry.applicationId, recipientId: entry.recipientId, revision: entry.revision }] }) };
    // The same result twice on one creature stays two results.
    const alone = (other: AddedDraft) => ({ ...other, targets: [], rulings: undefined });
    const same = use.added.find(other => other.kind === group.kind && (group.kind === "end" || !other.targets.includes(target) && sameJson(alone(other), alone(group))));
    if (same) Object.assign(same, { targets: unique([...same.targets, target]), ...(group.rulings && { rulings: { ...same.rulings, ...group.rulings } }),
      ...(same.ends && { ends: [...same.ends, ...group.ends ?? []] }) });
    else use.added.push(group);
  }
  use.filled = Object.fromEntries(use.rows.map(row => [row.step, BY_HAND]));
  // Which place comes first is known with the cast, so `settleDraft` chooses it.
  return { use, ids: [], source: { kind: "combatant", instanceId: intent.actor.instanceId } as const };
}
