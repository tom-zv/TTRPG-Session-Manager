import { defenseText, normalizeDamageDefenses, type DamageDefense, type DefenseKind } from "./damageDefenses.js";

export interface DamagePortion {
  amount: number;
  /** Omitted or blank means unknown. Null means the confirmed unaffected remainder (Other). */
  damageType?: string | null;
}

export interface DamageRuling {
  damageType: string;
  /** The single applicable outcome after adjudicating all rules for this type. */
  outcome: DefenseKind | "none";
}

export type DamageInput = { targetId: number } & (
  | { mode: "resolved"; amount: number }
  | {
    mode: "rolled";
    portions: readonly DamagePortion[];
    share: "full" | "half" | "zero";
    defenses: readonly DamageDefense[];
    rulings?: readonly DamageRuling[];
    finalAmount?: number;
  }
);

export type DamageQuestion =
  | { kind: "type"; portionIndex: number; damageTypes: string[] }
  | { kind: "ruling"; damageType: string; rules: DamageDefense[] };

export type DamageResolution = { targetId: number } & (
  | { status: "pending"; questions: DamageQuestion[] }
  | { status: "zero" }
  | { status: "damage"; amount: number }
);

function result(targetId: number, amount: number): DamageResolution {
  return amount > 0 ? { targetId, status: "damage", amount } : { targetId, status: "zero" };
}

function groupDefenses(defenses: readonly DamageDefense[]) {
  const groups = new Map<string, DamageDefense[]>();
  for (const rule of normalizeDamageDefenses(defenses)) {
    const rules = groups.get(rule.damageType);
    if (rules) rules.push(rule);
    else groups.set(rule.damageType, [rule]);
  }
  for (const [type, rules] of groups) {
    // Certain immunity leaves nothing to decide, and a certain rule makes the same one with a condition moot.
    const certain = rules.filter(rule => !rule.conditionNote);
    const immune = certain.find(rule => rule.kind === "immunity");
    groups.set(type, immune ? [immune] : rules.filter(rule => certain.includes(rule) || !certain.some(({ kind }) => kind === rule.kind)));
  }
  return groups;
}

type RolledDamage = Extract<DamageInput, { mode: "rolled" }>;

export function portionShare(amount: number, share: RolledDamage["share"]): number {
  if (share === "zero") return 0;
  return share === "half" ? Math.floor(amount / 2) : amount;
}

function needsRuling(rules: DamageDefense[]): boolean {
  return rules.length > 1 || Boolean(rules[0].conditionNote);
}

/** Only typed, surviving portions can ask for a ruling. Ignore proposed answers
 * until the caller has checked each against these fresh choices. */
export function damageRulingChoices(input: RolledDamage) {
  const choices = new Map<string, Set<DamageRuling["outcome"]>>();
  if (input.finalAmount !== undefined || input.share === "zero") return choices;
  const groups = groupDefenses(input.defenses);
  for (const portion of input.portions) {
    const type = defenseText(portion.damageType);
    const rules = groups.get(type);
    if (!rules || choices.has(type) || !portionShare(portion.amount, input.share) || !needsRuling(rules)) continue;
    choices.set(type, new Set<DamageRuling["outcome"]>(["none", ...rules.map(rule => rule.kind)]));
  }
  return choices;
}

function applyDefense(amount: number, outcome: DamageRuling["outcome"]) {
  switch (outcome) {
    case "immunity": return 0;
    case "resistance": return Math.floor(amount / 2);
    case "vulnerability": return amount * 2;
    case "none": return amount;
  }
}

/** Takes validated whole amounts and current recipient rulings. Only damage emits an HP event downstream. */
export function resolveDamage(input: DamageInput): DamageResolution {
  const { targetId } = input;
  if (input.mode === "resolved") return result(targetId, input.amount);
  if (input.finalAmount !== undefined) return result(targetId, input.finalAmount);
  if (input.share === "zero") return { targetId, status: "zero" };

  const groups = groupDefenses(input.defenses);
  const outcomes = new Map<string, DamageRuling["outcome"]>();
  for (const [key, rules] of groups) {
    const outcome = needsRuling(rules)
      ? input.rulings?.find(ruling => defenseText(ruling.damageType) === key)?.outcome
      : rules[0].kind;
    if (outcome === "none") groups.delete(key);
    else if (outcome) outcomes.set(key, outcome);
  }

  const questions: DamageQuestion[] = [];
  const asked = new Set<string>();
  let total = 0;
  for (const [portionIndex, portion] of input.portions.entries()) {
    const amount = portionShare(portion.amount, input.share);
    if (!amount) continue;

    const key = defenseText(portion.damageType);
    if (portion.damageType !== null && !key && groups.size) {
      questions.push({ kind: "type", portionIndex, damageTypes: [...groups.keys()] });
      continue;
    }
    // Confirmed Other has a blank key, which no defense can have.
    const rules = groups.get(key);
    if (!rules) {
      total += amount;
      continue;
    }

    const outcome = outcomes.get(key);
    if (outcome === undefined) {
      if (!asked.has(key)) questions.push({ kind: "ruling", damageType: key, rules });
      asked.add(key);
      continue;
    }
    total += applyDefense(amount, outcome);
  }
  return questions.length ? { targetId, status: "pending", questions } : result(targetId, total);
}
