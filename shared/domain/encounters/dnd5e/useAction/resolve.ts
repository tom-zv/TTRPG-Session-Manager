import type { EffectPreset, EffectRules } from "../../../../DTO/effects/types.js";
import type { LaterMoment, UseResult, UseRules, UseStep, UseTest } from "../../../dnd5e/useRules.js";
import { LATER_MOMENTS } from "../../../dnd5e/useRules.js";
import type { UseOwner } from "../combat/effectsState.js";
import type { DnD5eEntityState } from "../entity.js";
import { publicIdentityOf, type IdentityProfile } from "../publicIdentity.js";
import type { AddedResult, EffectPick, TargetMark, TypedAmount, UseEffect, UseIntent, UseMember, UseOutcome, UseRow, UseSource } from "./types.js";

/** The rules of a use together with those of the extras chosen for it, whose steps follow its own. */
export interface WholeRules extends UseRules {
  extras?: ExtraPart[];
  /** A choice of creature for an area that asks its first save only later. */
  markStep?: number;
  /** Only on a cast bound to the chosen, held options. Never on a later step. */
  marks?: { mark: TargetMark; name: string; limit: number }[];
  /** The healing that the use itself asks for is what is paid for, so an amount that was left empty is none. */
  paidByContent?: true;
}

export interface ExtraPart {
  name: string;
  /** Its first step among all of them. The next extra begins where it ends. */
  first: number;
  owner: UseOwner;
  effect?: UseRules["effect"];
  /** The part of its effect that was chosen, as in `UseEffect`. */
  variant?: string | null;
}

/** The extra that a step belongs to, by its place, or -1 for the use itself. */
export const extraAt = ({ extras = [] }: WholeRules, step: number) => extras.filter(({ first }) => step >= first).length - 1;
/** The effect that a step leaves. */
export const effectAt = (rules: WholeRules, step: number) => rules.extras?.[extraAt(rules, step)]?.effect ?? rules.effect;
/** How many of the steps are the use's own. */
export const ownSteps = ({ steps, extras }: WholeRules) => extras?.at(0)?.first ?? steps.length;
/** Whether whoever is in this step follows from the marks of the steps before: those under the effect, in an extra. */
export const isDerived = (rules: WholeRules, step: number) => extraAt(rules, step) >= 0 && rules.steps[step]?.targets.who === "affected";

/** An effect as it is left: a variant of the use's own, or without one that effect itself. `extra`: of that extra's. */
export type LeftEffect = { kind: "own"; variant?: string; extra?: number } | Exclude<UseEffect, { kind: "own" }>;

/** What happens to one target in one step, before its defenses. */
export interface ResolvedRow {
  target: UseMember;
  outcome?: UseOutcome;
  attack?: string;
  item?: number;
  damage: TypedAmount[];
  finalDamage?: number;
  heal?: number | "full";
  /** Kept when the target has as many or more, unless the table says to replace them. */
  tempHp?: { amount: number; replace: boolean };
  life?: "stable" | "alive" | "dead";
  extraAction?: true;
  effects: (LeftEffect & { forced?: true })[];
  ends: EffectPick[];
  /** The effect that this later step belongs to ends on the target. */
  endsOwn?: true;
}

/** `step` counts the cast's steps. Added results come after the last of them. */
export interface ResolvedStep {
  step: number;
  test: UseTest | null;
  rows: ResolvedRow[];
}

/** Something the table has not answered. A request to the GM may leave it open, Apply may not. */
export type OpenAnswer = { step: number; row?: number } & (
  { kind: "outcome" } | { kind: "amount" | "damageType"; result: number } | { kind: "variant" });

export type UseResolution =
  | { ok: true; steps: ResolvedStep[]; open: OpenAnswer[] }
  /** The intent does not fit this cast. */
  | { ok: false; message: string };

const MISFIT = { ok: false, message: "The action does not fit this use. Open it again." } as const;
const takesAmount = ({ kind }: UseResult) => kind === "damage" || kind === "heal" || kind === "tempHp";
const unique = (rows: readonly unknown[]) => new Set(rows).size === rows.length;

/** Careful is for other creatures making the initial save. Heightened may first matter later. */
export const canMark = (step: UseStep, mark: TargetMark, self: boolean) =>
  mark === "careful" ? !self && step.test?.kind === "save" : step.targets.who !== "self";

function fitsRow(rules: WholeRules, { actor }: UseIntent, { step: index, target, mark, mode, outcome, results = [], extra = [] }: UseRow) {
  const step = rules.steps.at(index);
  return !!step && (!mark || rules.marks?.some(option => option.mark === mark) && canMark(step, mark, target.instanceId === actor.instanceId)) &&
    (!mode || step.test?.kind === "attack" || step.test?.kind === "save") && (step.targets.who !== "self" || target.instanceId === actor.instanceId) &&
    (outcome === undefined || (step.test !== null && (outcome !== "critical" || step.test.kind === "attack"))) &&
    extra.every(({ result }) => result === undefined || step.results.at(result)?.kind === "damage") &&
    unique(results.map(row => row.result)) && results.every(({ result, amount, damageType, replace, ends }) => {
    const found = step.results.at(result);
    return !!found && (amount === undefined || takesAmount(found)) && (damageType === undefined || found.kind === "damage") &&
      (replace === undefined || found.kind === "tempHp") && (ends === undefined || found.kind === "end" && !found.own && fitsEnds(found, ends));
  });
}

/** Named conditions are ended by name, and anything else as a whole. */
function fitsEnds({ conditions, one }: Extract<UseResult, { kind: "end" }>, ends: readonly EffectPick[]) {
  const named = ends.flatMap(end => end.conditions ?? []);
  return ends.every(end => conditions ? !!end.conditions?.length && unique(end.conditions) && end.conditions.every(name => conditions.includes(name)) : !end.conditions)
    && (!one || new Set(named).size <= 1);
}

/** Whether the use landed on whoever is in a row: it was hit, failed, or had no test to pass, and something of that reached it. */
export function landedOn({ steps }: UseRules, { step, outcome, results = [] }: Pick<UseRow, "step" | "outcome" | "results">) {
  const { test, results: rules } = steps[step];
  // One that takes more than the outcome says nothing about whether it landed.
  return rules.length ? rules.some((rule, index) => rule.on !== "resisted" && ((rule.if === undefined ? results.find(row => row.result === index)?.applies : undefined) ?? reaches(rule, outcome)))
    : !test || landed(outcome);
}

const fitsEffect = ({ effect: left }: UseRules, effect: UseEffect | null) => effect?.kind !== "own" ||
  (!!left && (effect.variant == null || !!left.variants?.some(({ key }) => key === effect.variant)));

/** An extra for those under the effect reaches nobody else. */
const fitsExtra = (rules: WholeRules, rows: readonly UseRow[]) => rows.every(row => !isDerived(rules, row.step) ||
  rows.some(other => other.step < ownSteps(rules) && other.target.instanceId === row.target.instanceId && landedOn(rules, other)));

function fits(rules: WholeRules, intent: UseIntent) {
  const { rows, totals, effect, added, source } = intent;
  const steps = stepsOf(rules, source);
  const marked = new Map<number, TargetMark>();
  for (const { target, mark } of rows) if (mark) {
    if (marked.has(target.instanceId) && marked.get(target.instanceId) !== mark) return false;
    marked.set(target.instanceId, mark);
  }
  return rows.every(({ step }) => steps.includes(step)) && rows.every(row => fitsRow(rules, intent, row)) && unique(totals.map(({ step, result }) => `${step}:${result}`)) &&
    totals.every(({ step, result, damageType }) => {
      const found = rules.steps.at(step)?.results.at(result);
      return !!found && takesAmount(found) && (damageType === undefined || found.kind === "damage");
    }) && fitsExtra(rules, rows) && fitsEffect(rules, effect) && (rules.extras ?? []).every(part => part.variant == null || fitsEffect({ steps: [], effect: part.effect }, { kind: "own", variant: part.variant })) && added.every(entry => entry.kind !== "effect" || fitsEffect(rules, entry.effect));
}

const landed = (outcome?: UseOutcome) => outcome === "landed" || outcome === "critical";
/** Whether this outcome earns the result, half damage aside. */
const reaches = ({ on }: UseResult, outcome?: UseOutcome) => on === "always" || (on === "landed" ? landed(outcome) : outcome === "resisted");

/** A target that resists still takes half of it. */
const halves = (result: UseResult, outcome?: UseOutcome) => result.kind === "damage" && !!result.half && outcome === "resisted";
/** Whether the outcome allows the result. One with a condition still waits for the table's word. */
export const allows = (result: UseResult, outcome?: UseOutcome) => reaches(result, outcome) || halves(result, outcome);
/** Whether a target gets the result. `own` is the table's word: over the outcome's, or for a result with a condition that it is met. */
export const gets = (result: UseResult, outcome?: UseOutcome, own?: boolean, mark?: TargetMark) => {
  if (result.if === undefined && own !== undefined) return own;
  if (mark === "careful" && halves(result, outcome)) return false;
  return (result.if === undefined || own === true) && allows(result, outcome);
};

/** Whether everything in a step takes more than the outcome. Whom it is for then follows from nothing on the board. */
export const isConditional = ({ results }: UseStep) => results.length > 0 && results.every(result => result.if !== undefined);

const restores = ({ results }: UseStep) => results.some(result => result.kind === "heal" || result.kind === "tempHp");
const harms = (step: UseStep) => !restores(step) && (!!step.test || step.results.some(result => result.kind === "damage"));
/** Whether a step can start with those an earlier one names. A heal is not for whoever was just hurt, nor harm for whoever was just helped. */
export const startsWith = (step: UseStep, earlier: UseStep) => !isConditional(step) && (harms(step) ? harms(earlier) : !restores(step) || !harms(earlier));

/** The steps a use fills in: those of the cast, or those of one later moment. */
export const stepsOf = ({ steps }: UseRules, source: UseSource) =>
  steps.flatMap(({ when = ["cast"] }, index) => when.includes(source.kind === "laterStep" ? source.moment : "cast") ? [index] : []);

/** The later moments at which a use does something, in the order of the table. */
export const laterMoments = ({ steps }: UseRules): LaterMoment[] =>
  LATER_MOMENTS.filter(moment => steps.some(({ when }) => when?.includes(moment)));

export interface VariantChoice { variants: { key: string; name: string }[]; asked: boolean; itself: boolean }
/** How long it lasts and what ends it is nothing to tell the table. */
const saysSomething = ({ conditions, changes, extraAction, saves, reminders }: EffectRules) =>
  !!extraAction || [conditions, changes, saves, reminders].some(rows => rows?.length);

/**
 * The variants the table chooses from beside the effect itself. None where the results name their own parts.
 * `asked`: the effect alone says too little to be meant by default. One that imposes a condition is.
 * `itself`: the effect alone says something, so it is one of the choices. Without that, only the variants are.
 * An effect applied by hand has no steps, so there the table names every part itself, and the bare one can be what its caster holds.
 */
export function variantsOf({ steps, effect }: Pick<UseRules, "steps"> & { effect?: EffectRules & Pick<EffectPreset, "variants"> }): VariantChoice | undefined {
  const named = steps.some(({ results }) => results.some(row => row.kind === "effect" && row.variant !== undefined));
  return !effect?.variants || named ? undefined : { variants: effect.variants, asked: !effect.conditions?.length, itself: saysSomething(effect) };
}

/** Whether the table still has to say which part it is. */
export const isUnchosen = (choice: VariantChoice | undefined, variant: string | null | undefined) =>
  !!choice?.asked && (variant === undefined || variant === null && !choice.itself);

/** Whether an added result leaves the use's own effect where that says nothing by itself, so which part of it is missing. */
export const isBareEffect = (rules: WholeRules, effect: UseEffect) =>
  effect.kind === "own" && isUnchosen(variantsOf(partOf(rules, -1)), effect.variant ?? null);

/** The steps and the effect of one extra, or with -1 of the use itself. */
export function partOf(rules: WholeRules, extra: number): UseRules {
  const { extras = [], steps } = rules, first = extras[extra]?.first ?? 0;
  return { steps: steps.slice(first, extras[extra + 1]?.first), ...(extra < 0 ? rules.effect && { effect: rules.effect } : extras[extra].effect && { effect: extras[extra].effect }) };
}

const leftEffect = (effect: UseEffect, part?: string): LeftEffect => {
  if (effect.kind !== "own") return effect;
  const variant = part ?? effect.variant ?? undefined;
  return { kind: effect.kind, ...(variant !== undefined && { variant }) };
};

const blankRow = (target: UseMember): ResolvedRow => ({ target, damage: [], effects: [], ends: [] });

function resolveRow(intent: UseIntent, rules: WholeRules, step: UseStep, row: UseRow, index: number, open: OpenAnswer[]): ResolvedRow {
  const { outcome, attack, item, extra = [], finalDamage } = row;
  const resolved: ResolvedRow = { ...blankRow(row.target), ...(outcome && { outcome }), ...(attack !== undefined && { attack }), ...(item !== undefined && { item }), damage: extra.flatMap(({ damageType, amount, result }) => result === undefined ? [{ damageType, amount }] : []),
    ...(finalDamage !== undefined && { finalDamage }) };
  if (step.test && !outcome) open.push({ kind: "outcome", step: row.step, row: index });
  for (const [result, entry] of step.results.entries()) {
    const own = row.results?.find(found => found.result === result);
    const total = intent.totals.find(found => found.step === row.step && found.result === result);
    if (!gets(entry, outcome, own?.applies, row.mark)) continue;
    const forced = own?.applies === true && entry.if === undefined;
    const halved = halves(entry, outcome) && !forced;
    // A shared amount is divided by the table, so its total belongs to nobody.
    const entered = own?.amount ?? ("shared" in entry && entry.shared ? undefined : total?.amount);
    const minimum = "amount" in entry && typeof entry.amount === "object" && entry.amount.minimumTotal;
    const amount = minimum && entered !== undefined ? Math.max(minimum, entered) : entered;
    const missing = (kind: "amount" | "damageType") => open.push({ kind, step: row.step, row: index, result });
    switch (entry.kind) {
      case "damage": {
        const damageType = own?.damageType ?? total?.damageType ?? (entry.damageTypes.length === 1 ? entry.damageTypes[0] : undefined);
        if (amount === undefined) missing("amount");
        else if (damageType === undefined) missing("damageType");
        else {
          const added = extra.filter(part => part.result === result), joins = (part: TypedAmount) => part.damageType === null || part.damageType === damageType;
          const all = [{ damageType, amount: added.filter(joins).reduce((sum, part) => sum + part.amount, amount) }, ...added.filter(part => !joins(part))];
          resolved.damage.push(...all.map(part => ({ damageType: part.damageType, amount: halved ? Math.floor(part.amount / 2) : part.amount })));
        }
        break;
      }
      case "heal":
        if (rules.paidByContent && !amount && entry.amount !== "full" && row.step < ownSteps(rules)) break;
        if (amount !== undefined || entry.amount === "full") resolved.heal = amount ?? "full";
        else missing("amount");
        break;
      case "tempHp":
        if (amount !== undefined) resolved.tempHp = { amount, replace: !!own?.replace };
        else missing("amount");
        break;
      case "life": resolved.life = entry.becomes; break;
      case "extraAction": resolved.extraAction = true; break;
      case "end":
        if (entry.own) resolved.endsOwn = true;
        else resolved.ends.push(...own?.ends ?? []);
        break;
      case "effect": {
        const extra = extraAt(rules, row.step), part = rules.extras?.[extra];
        const effect: UseEffect | null = part ? { kind: "own", variant: part.variant } : intent.effect;
        if (!effect) break;
        if (effect.kind === "own" && isUnchosen(variantsOf(partOf(rules, extra)), effect.variant)) open.push({ kind: "variant", step: row.step });
        resolved.effects.push({ ...leftEffect(effect, entry.variant), ...(part && { extra }), ...(forced && { forced: true as const }) });
      }
    }
  }
  return resolved;
}

function addedRow(entry: AddedResult): ResolvedRow {
  const row = blankRow(entry.target);
  switch (entry.kind) {
    case "damage": return { ...row, damage: [{ damageType: entry.damageType, amount: entry.amount }],
      ...(entry.finalDamage !== undefined && { finalDamage: entry.finalDamage }) };
    case "heal": return { ...row, heal: entry.amount };
    case "tempHp": return { ...row, tempHp: { amount: entry.amount, replace: false } };
    case "life": return { ...row, life: entry.becomes };
    case "effect": return { ...row, effects: [{ ...leftEffect(entry.effect), forced: true }] };
    case "end": return { ...row, ends: [{ applicationId: entry.applicationId, recipientId: entry.recipientId, revision: entry.revision }] };
  }
}

/** The one reading of a use: what every row gets, step by step. Nothing here knows a spell or a feature by name. */
export function resolveUse(rules: WholeRules, intent: UseIntent): UseResolution {
  if (!fits(rules, intent)) return MISFIT;
  const open: OpenAnswer[] = [];
  const steps = rules.steps.flatMap((step, number): ResolvedStep[] => {
    const rows = intent.rows.flatMap((row, index) => row.step === number ? resolveRow(intent, rules, step, row, index, open) : []);
    return rows.length ? [{ step: number, test: step.test, rows }] : [];
  });
  if (intent.added.some(entry => entry.kind === "effect" && isBareEffect(rules, entry.effect))) open.push({ kind: "variant", step: rules.steps.length });
  if (intent.added.length) steps.push({ step: rules.steps.length, test: null, rows: intent.added.map(addedRow) });
  return { ok: true, steps, open };
}

/** A legacy PC may have the default enemy placement. An explicit choice of side wins. */
export function isFriend(target: DnD5eEntityState, profile: IdentityProfile | undefined): boolean {
  if (!profile || target.hidden || target.inGrave || target.inReserve || publicIdentityOf(target, profile).disguised) return false;
  return target.affiliation === "party" || target.affiliation === "ally" ||
    (profile.role === "pc" && target.affiliationSource !== "explicit" && (target.affiliation === undefined || target.affiliation === "enemy"));
}

/**
 * Whether a player applies this without the GM: every target is a friend, and all it does is heal, give temporary HP or
 * leave the use's effect where the use itself does so without a test or damage. Temporary HP that somebody else has
 * are not replaced this way. An effect ends without the GM only on the user. A use without targets only pays.
 */
export function appliesDirectly({ steps: rules }: UseRules, steps: readonly ResolvedStep[], user: UseMember,
  friend: (target: UseMember) => boolean, own: (target: UseMember) => boolean) {
  return steps.every(({ step, test, rows }) => {
    // An added effect and one against the rules are forced. The GM judges both.
    const harmless = !rules.at(step)?.results.some(({ kind }) => kind === "damage");
    return test === null && rows.every(({ target, damage, finalDamage, tempHp, life, effects, ends, endsOwn }) => friend(target) &&
      !damage.length && finalDamage === undefined && !life && !ends.length && (!endsOwn || target.instanceId === user.instanceId) && (!tempHp?.replace || own(target)) &&
      effects.every(effect => harmless && effect.kind === "own" && !effect.forced));
  });
}

/** A player enters what they rolled. Saves, HP and rulings on them, also for a single result, are the GM's. */
export const playerMaySend = ({ steps }: UseRules, { rows, added }: UseIntent) => added.every(entry => entry.kind !== "damage" || entry.finalDamage === undefined) && rows.every(({ step, outcome, results = [], finalDamage, mode }) => {
  const rule = steps.at(step);
  if (finalDamage !== undefined || mode !== undefined) return false;
  if (!rule?.test) return outcome === undefined;
  return rule.test.kind === "attack" || (outcome === undefined &&
    results.every(({ result, applies }) => applies === undefined || rule.results.at(result)?.on === "always"));
});
