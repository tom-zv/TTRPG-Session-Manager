import type { CastResult, CastStep, CastTest, SpellCast } from "../../../dnd5e/spellCast.js";
import type { DnD5eEntityState } from "../entity.js";
import { publicIdentityOf, type IdentityProfile } from "../publicIdentity.js";
import type { AddedResult, EffectPick, TypedAmount, UseEffect, UseIntent, UseMember, UseOutcome, UseRow } from "./types.js";

/** What happens to one target in one step, before its defenses. */
export interface ResolvedRow {
  target: UseMember;
  outcome?: UseOutcome;
  damage: TypedAmount[];
  finalDamage?: number;
  heal?: number | "full";
  /** Kept when the target has as many or more, unless the table says to replace them. */
  tempHp?: { amount: number; replace: boolean };
  life?: "stable" | "alive" | "dead";
  effects: (UseEffect & { forced?: true })[];
  ends: EffectPick[];
}

/** `step` counts the cast's steps. Added results come after the last of them. */
export interface ResolvedStep {
  step: number;
  test: CastTest | null;
  rows: ResolvedRow[];
}

/** Something the table has not answered. A request to the GM may leave it open, Apply may not. */
export type OpenAnswer = { step: number; row?: number } & (
  { kind: "outcome" } | { kind: "amount" | "damageType"; result: number } | { kind: "variant" });

export type UseResolution =
  | { ok: true; steps: ResolvedStep[]; open: OpenAnswer[] }
  /** The intent does not fit this cast. */
  | { ok: false; message: string };

const MISFIT = { ok: false, message: "The spell or action does not fit this use. Open it again." } as const;
const takesAmount = ({ kind }: CastResult) => kind === "damage" || kind === "heal" || kind === "tempHp";
const unique = (rows: readonly unknown[]) => new Set(rows).size === rows.length;

function fitsRow(cast: SpellCast, { actor }: UseIntent, { step: index, target, outcome, results = [] }: UseRow) {
  const step = cast.steps.at(index);
  return !!step && (step.targets.who !== "self" || target.instanceId === actor.instanceId) &&
    (outcome === undefined || (step.test !== null && (outcome !== "critical" || step.test.kind === "attack"))) &&
    unique(results.map(row => row.result)) && results.every(({ result, amount, damageType, replace, ends }) => {
    const found = step.results.at(result);
    return !!found && (amount === undefined || takesAmount(found)) && (damageType === undefined || found.kind === "damage") &&
      (replace === undefined || found.kind === "tempHp") && (ends === undefined || found.kind === "end");
  });
}

const fitsEffect = ({ effect: left }: SpellCast, effect: UseEffect | null) => effect?.kind !== "spell" ||
  (!!left && (effect.variant === undefined || !!left.variants?.some(({ key }) => key === effect.variant)));

function fits(cast: SpellCast, intent: UseIntent) {
  const { rows, totals, effect, added } = intent;
  return rows.every(row => fitsRow(cast, intent, row)) && unique(totals.map(({ step, result }) => `${step}:${result}`)) &&
    totals.every(({ step, result, damageType }) => {
      const found = cast.steps.at(step)?.results.at(result);
      return !!found && takesAmount(found) && (damageType === undefined || found.kind === "damage");
    }) && fitsEffect(cast, effect) && added.every(entry => entry.kind !== "effect" || fitsEffect(cast, entry.effect));
}

const landed = (outcome?: UseOutcome) => outcome === "landed" || outcome === "critical";
/** Whether this outcome earns the result, half damage aside. */
export const reaches = ({ on }: CastResult, outcome?: UseOutcome) => on === "always" || (on === "landed" ? landed(outcome) : outcome === "resisted");

/** Whether the cast says which results leave which part. Then a result without one leaves the effect itself. */
export const namesParts = ({ steps }: SpellCast) => steps.some(({ results }) => results.some(row => row.kind === "effect" && row.variant !== undefined));

const blankRow = (target: UseMember): ResolvedRow => ({ target, damage: [], effects: [], ends: [] });

function resolveRow(intent: UseIntent, cast: SpellCast, step: CastStep, row: UseRow, index: number, open: OpenAnswer[]): ResolvedRow {
  const { outcome, extra = [], finalDamage } = row;
  const resolved: ResolvedRow = { ...blankRow(row.target), ...(outcome && { outcome }), damage: [...extra],
    ...(finalDamage !== undefined && { finalDamage }) };
  if (step.test && !outcome) open.push({ kind: "outcome", step: row.step, row: index });
  for (const [result, entry] of step.results.entries()) {
    const own = row.results?.find(found => found.result === result);
    const total = intent.totals.find(found => found.step === row.step && found.result === result);
    const halved = entry.kind === "damage" && !!entry.half && outcome === "resisted" && own?.applies === undefined;
    if (!(own?.applies ?? (halved || reaches(entry, outcome)))) continue;
    // A shared amount is divided by the table, so its total belongs to nobody.
    const amount = own?.amount ?? ("shared" in entry && entry.shared ? undefined : total?.amount);
    const missing = (kind: "amount" | "damageType") => open.push({ kind, step: row.step, row: index, result });
    switch (entry.kind) {
      case "damage": {
        const damageType = own?.damageType ?? total?.damageType ?? (entry.damageTypes.length === 1 ? entry.damageTypes[0] : undefined);
        if (amount === undefined) missing("amount");
        else if (damageType === undefined) missing("damageType");
        else resolved.damage.push({ damageType, amount: halved ? Math.floor(amount / 2) : amount });
        break;
      }
      case "heal":
        if (amount !== undefined || entry.amount === "full") resolved.heal = amount ?? "full";
        else missing("amount");
        break;
      case "tempHp":
        if (amount !== undefined) resolved.tempHp = { amount, replace: !!own?.replace };
        else missing("amount");
        break;
      case "life": resolved.life = entry.becomes; break;
      case "end": resolved.ends.push(...own?.ends ?? []); break;
      case "effect": {
        const { effect } = intent;
        if (!effect) break;
        const variant = effect.kind === "spell" ? entry.variant ?? effect.variant : undefined;
        if (effect.kind === "spell" && variant === undefined && cast.effect?.variants && !namesParts(cast)) open.push({ kind: "variant", step: row.step });
        resolved.effects.push({ ...effect, ...(variant !== undefined && { variant }), ...(own?.applies && { forced: true as const }) });
      }
    }
  }
  return resolved;
}

function addedRow(entry: AddedResult): ResolvedRow {
  const row = blankRow(entry.target);
  switch (entry.kind) {
    case "damage": return { ...row, damage: [{ damageType: entry.damageType, amount: entry.amount }] };
    case "heal": return { ...row, heal: entry.amount };
    case "tempHp": return { ...row, tempHp: { amount: entry.amount, replace: false } };
    case "life": return { ...row, life: entry.becomes };
    case "effect": return { ...row, effects: [{ ...entry.effect, forced: true }] };
    case "end": return { ...row, ends: [{ applicationId: entry.applicationId, recipientId: entry.recipientId, revision: entry.revision }] };
  }
}

/** The one reading of a use: what every row gets, step by step. Nothing here knows a spell by name. */
export function resolveUse(cast: SpellCast, intent: UseIntent): UseResolution {
  if (!fits(cast, intent)) return MISFIT;
  const open: OpenAnswer[] = [];
  const steps = cast.steps.flatMap((step, number): ResolvedStep[] => {
    const rows = intent.rows.flatMap((row, index) => row.step === number ? resolveRow(intent, cast, step, row, index, open) : []);
    return rows.length ? [{ step: number, test: step.test, rows }] : [];
  });
  if (intent.added.length) steps.push({ step: cast.steps.length, test: null, rows: intent.added.map(addedRow) });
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
 * leave the spell's effect where the spell itself does so without a test or damage. Temporary HP that somebody else has
 * are not replaced this way. A use without targets only pays.
 */
export function appliesDirectly({ steps: rules }: SpellCast, steps: readonly ResolvedStep[],
  friend: (target: UseMember) => boolean, own: (target: UseMember) => boolean) {
  return steps.every(({ step, test, rows }) => {
    // An added effect and one against the rules are forced. The GM judges both.
    const harmless = !rules.at(step)?.results.some(({ kind }) => kind === "damage");
    return test === null && rows.every(({ target, damage, finalDamage, tempHp, life, effects, ends }) => friend(target) &&
      !damage.length && finalDamage === undefined && !life && !ends.length && (!tempHp?.replace || own(target)) &&
      effects.every(effect => harmless && effect.kind === "spell" && !effect.forced));
  });
}

/** A player enters what they rolled. Saves, HP and rulings on them, also for a single result, are the GM's. */
export const playerMaySend = ({ steps }: SpellCast, { rows }: UseIntent) => rows.every(({ step, outcome, results = [], finalDamage }) => {
  const rule = steps.at(step);
  if (finalDamage !== undefined) return false;
  if (!rule?.test) return outcome === undefined;
  return rule.test.kind === "attack" || (outcome === undefined &&
    results.every(({ result, applies }) => applies === undefined || rule.results.at(result)?.on === "always"));
});
