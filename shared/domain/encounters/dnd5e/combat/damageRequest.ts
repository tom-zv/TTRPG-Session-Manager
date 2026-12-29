import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { parseAmount } from "./amount.js";
import { defenseText, type RecipientDefenses } from "./damageDefenses.js";
import { MAX_DAMAGE_RECIPIENTS, type DamagePreview, type DeathPrevention } from "./damagePreview.js";
import type { DamagePortion, DamageRuling } from "./damageResolution.js";
import type { DamageHit } from "./damageReview.js";
import type { DamageLink } from "./linkedDamage.js";

type Member = DamageHit["recipient"];
type Share = Extract<DamageHit, { mode: "rolled" }>["share"];
type Known = { recipient: Member; share: Share; facts: Extract<RecipientDefenses, { status: "known" }>; mastery?: DeathPrevention };
type Adjudicated = Known & (
  | { rulings?: readonly DamageRuling[]; finalAmount?: never }
  | { finalAmount: number; rulings?: never }
);
type Table = {
  recipient: Member;
  facts: Exclude<RecipientDefenses, { status: "known" }>;
  /** Keep the choice for editing. The table amount already accounts for it. */
  share: Share;
  settledAmount: number;
  expression?: string;
};

type Source =
  | { source: null; actionSource: Exclude<CombatEventSource, { kind: "combatant" }>; guardedDamageTargetId?: never }
  | { source: Member; actionSource: Extract<CombatEventSource, { kind: "combatant" }>; guardedDamageTargetId?: number };

/** Private input to a single action. A table-only hit needs no invented roll. */
export type DamageRequest = Pick<DamagePreview, "encounterId" | "runId"> & Source & {
  /** GM only. The hit settles this for every recipient it reaches, or is refused whole. */
  link?: DamageLink;
} & (
  | { mode: "rolled"; expression: string; portions: readonly DamagePortion[]; recipients: readonly (Adjudicated | Table)[] }
  | { mode: "resolved"; expression: string; amount: number; recipients: readonly (Known | Table)[] }
  | { mode: "settled"; recipients: readonly Table[] }
);

type Fields = Record<string, unknown>;

function fields(value: unknown, required: string[], optional: string[] = []): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

const id = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const amount = (value: unknown): value is number => id(value) && value <= 2_147_483_647;
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const kind = (value: unknown) => value === "immunity" || value === "resistance" || value === "vulnerability";
const list = (value: unknown): value is unknown[] => Array.isArray(value) && value.length <= 500;

function member(value: unknown): value is Member {
  return fields(value, ["instanceId", "templateId"]) && id(value.instanceId) && id(value.templateId) && value.templateId > 0;
}

function validSource({ source, actionSource, guardedDamageTargetId }: Fields): boolean {
  if (source === null) {
    if (guardedDamageTargetId !== undefined) return false;
    if (fields(actionSource, ["kind", "groupId"])) return actionSource.kind === "group" && id(actionSource.groupId);
    return fields(actionSource, ["kind"]) && (actionSource.kind === "unknown" || actionSource.kind === "environment");
  }
  return member(source) && fields(actionSource, ["kind", "instanceId"]) && actionSource.kind === "combatant"
    && actionSource.instanceId === source.instanceId
    && (guardedDamageTargetId === undefined || guardedDamageTargetId === source.instanceId);
}

function validDefenses(value: unknown): boolean {
  if (!list(value)) return false;
  for (const rule of value) {
    if (!fields(rule, ["damageType", "kind"], ["conditionNote"]) || !text(rule.damageType) || !kind(rule.kind)
      || ("conditionNote" in rule && typeof rule.conditionNote !== "string")) return false;
  }
  return true;
}

export function knownDefenseFacts(facts: unknown, targetId: number): boolean {
  return fields(facts, ["targetId", "status", "defenses"], ["criticalProtection"]) && facts.status === "known"
    && (!("criticalProtection" in facts) || facts.criticalProtection === "fungalBody")
    && facts.targetId === targetId && validDefenses(facts.defenses);
}

function validRulings(value: unknown): boolean {
  if (!list(value)) return false;
  const types = new Set<string>();
  for (const ruling of value) {
    if (!fields(ruling, ["damageType", "outcome"]) || !text(ruling.damageType)
      || (ruling.outcome !== "none" && !kind(ruling.outcome))) return false;
    const type = defenseText(ruling.damageType);
    if (types.has(type)) return false;
    types.add(type);
  }
  return true;
}

function validChoice(value: Fields, mode: DamageRequest["mode"], targetId: number): boolean {
  const { facts, share } = value;
  if (share !== "full" && share !== "half" && share !== "zero") return false;
  const required = ["recipient", "facts", "share"];
  if (fields(facts, ["targetId", "status"]) && (facts.status === "settled" || facts.status === "unknown")) {
    return facts.targetId === targetId
      && fields(value, [...required, "settledAmount"], ["expression"]) && amount(value.settledAmount)
      && (share !== "zero" || value.settledAmount === 0)
      && (!("expression" in value) || (text(value.expression) && parseAmount(value.expression, true) === value.settledAmount));
  }
  if (mode === "settled" || !knownDefenseFacts(facts, targetId)) return false;
  if ("mastery" in value) {
    const choice = value.mastery;
    if (!fields(choice, ["build", "play", "inventory", "threshold"], ["sentinel"]) || !id(choice.build) || !id(choice.play) ||
      !id(choice.inventory) || !id(choice.threshold) || !choice.threshold || share === "zero") return false;
    if ("sentinel" in choice) {
      const benefit = choice.sentinel;
      if (!fields(benefit, ["maxHp", "regain"]) || !id(benefit.maxHp) || !benefit.maxHp || !id(benefit.regain)) return false;
    }
    required.push("mastery");
  }
  if (mode === "resolved") return fields(value, required);
  if ("finalAmount" in value) return fields(value, [...required, "finalAmount"]) && amount(value.finalAmount);
  return fields(value, required, ["rulings"]) && (!("rulings" in value) || validRulings(value.rulings));
}

function validRoll(portions: unknown, expression: string): boolean {
  if (!list(portions) || !portions.length) return false;
  let total = 0;
  for (const part of portions) {
    if (!fields(part, ["amount"], ["damageType"]) || !amount(part.amount)
      || ("damageType" in part && part.damageType !== null && !text(part.damageType))) return false;
    total += part.amount;
  }
  return total === parseAmount(expression, true);
}

const validLink = (value: unknown) => fields(value, ["applicationId", "dueId"]) && id(value.applicationId) &&
  (value.dueId === null || id(value.dueId));

/** Validate the wire shape only. Apply must still review every answer against fresh facts. */
export function isDamageRequest(value: unknown): value is DamageRequest {
  const required = ["encounterId", "runId", "source", "actionSource", "mode", "recipients"];
  if (!fields(value, required, ["guardedDamageTargetId", "expression", "portions", "amount", "link"])
    || ("link" in value && !validLink(value.link))
    || !id(value.encounterId) || value.encounterId === 0 || !validSource(value)
    || (value.runId !== null && (typeof value.runId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.runId)))) {
    return false;
  }
  const { mode, expression, recipients } = value;
  if (mode === "rolled") {
    if ("amount" in value || !text(expression) || !validRoll(value.portions, expression)) return false;
  } else if (mode === "resolved") {
    if ("portions" in value || !text(expression) || !amount(value.amount) || parseAmount(expression, true) !== value.amount) return false;
  } else if (mode !== "settled" || "amount" in value || "portions" in value || "expression" in value) return false;

  if (!Array.isArray(recipients) || !recipients.length || recipients.length > MAX_DAMAGE_RECIPIENTS) return false;
  const seen = new Set<number>();
  for (const entry of recipients as unknown[]) {
    if (!fields(entry, ["recipient", "facts", "share"], ["rulings", "finalAmount", "settledAmount", "expression", "mastery"])
      || !member(entry.recipient)) return false;
    const { instanceId, templateId } = entry.recipient;
    if (seen.has(instanceId) || !validChoice(entry, mode, instanceId)) return false;
    if (member(value.source) && instanceId === value.source.instanceId && templateId !== value.source.templateId) return false;
    seen.add(instanceId);
  }
  return true;
}
