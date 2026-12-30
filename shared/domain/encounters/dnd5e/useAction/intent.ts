import type { PcFeatureId, PcPoolId, PcSpellId, PcSpellSourceId } from "../../../../DTO/pcSheets/types.js";
import type { WriteIssue, WriteValidation } from "../../../writeValidation.js";
import type { HeldConcentration } from "../combat/applications.js";
import type { SlotId } from "../combat/rosterTypes.js";
import { isPlainObject } from "../../settings.js";
import type { UseDefinitionKey, UseIntent, UseMember, UsePayment, UseRolls, UseSource, UseStrike } from "./types.js";

const MAX_TARGETS = 200;
const MAX_TEXT = 256;
const MAX_PARTS = 8;
const MAX_ATTACKS = 10; // Scorching Ray from a level 9 slot.
const MAX_HELD = 100;

/**
 * Read a use from a request. Only its shape is judged here: whether the grant, payment, targets and totals are allowed is
 * for `reviewUse`. An unknown field is refused, so a client cannot send a result of its own and believe it counted.
 */
export function parseUseIntent(value: unknown): WriteValidation<UseIntent> {
  const issues: WriteIssue[] = [];
  const fail = (path: string, message: string) => {
    issues.push({ path, message });
  };
  const object = (raw: unknown, path: string, keys: readonly string[]): Record<string, unknown> => {
    if (!isPlainObject(raw)) {
      fail(path, "Must be an object.");
      return {};
    }
    for (const key of Object.keys(raw)) if (!keys.includes(key)) fail(path ? `${path}.${key}` : key, "Unknown field.");
    return raw;
  };
  const text = (raw: unknown, path: string): string => {
    if (typeof raw === "string" && raw.length > 0 && raw.length <= MAX_TEXT) return raw;
    fail(path, "Must be text.");
    return "";
  };
  const whole = (raw: unknown, path: string): number => {
    if (Number.isSafeInteger(raw) && (raw as number) >= 0) return raw as number;
    fail(path, "Must be a whole number of 0 or more.");
    return 0;
  };
  const attackNote = (attackTotal: unknown, bladeWard: unknown, path: string) => {
    if (attackTotal !== undefined && !Number.isSafeInteger(attackTotal)) fail(`${path}.attackTotal`, "Must be a whole number.");
    return {
      ...(typeof attackTotal === "number" && { attackTotal }),
      ...(bladeWard !== undefined && { bladeWard: whole(bladeWard, `${path}.bladeWard`) }),
    };
  };
  const oneOf = <T extends string>(raw: unknown, path: string, options: readonly T[]): T => {
    const found = options.find(option => option === raw);
    if (!found) fail(path, `Must be one of ${options.join(", ")}.`);
    return found ?? options[0];
  };
  const list = <T>(raw: unknown, path: string, max: number, read: (entry: unknown, path: string) => T): T[] => {
    if (!Array.isArray(raw) || raw.length > max) {
      fail(path, `Must be a list of at most ${max}.`);
      return [];
    }
    return raw.map((entry, index) => read(entry, `${path}.${index}`));
  };
  const member = (raw: unknown, path: string): UseMember => {
    const { instanceId, templateId } = object(raw, path, ["instanceId", "templateId"]);
    return { instanceId: whole(instanceId, `${path}.instanceId`), templateId: whole(templateId, `${path}.templateId`) };
  };

  const readSource = (raw: unknown): UseSource => {
    const kind = oneOf(isPlainObject(raw) ? raw.kind : undefined, "source.kind", ["pcSpell", "pcFeature", "creatureAction"]);
    switch (kind) {
      case "pcSpell": {
        const { sourceId, spellId } = object(raw, "source", ["kind", "sourceId", "spellId"]);
        return { kind, sourceId: text(sourceId, "source.sourceId") as PcSpellSourceId, spellId: text(spellId, "source.spellId") as PcSpellId };
      }
      case "pcFeature":
        return { kind, featureId: text(object(raw, "source", ["kind", "featureId"]).featureId, "source.featureId") as PcFeatureId };
      case "creatureAction": {
        const { section, name } = object(raw, "source", ["kind", "section", "name"]);
        return { kind, section: text(section, "source.section"), name: text(name, "source.name") };
      }
    }
  };
  const readPayment = (raw: unknown): UsePayment => {
    const kind = oneOf(isPlainObject(raw) ? raw.kind : undefined, "payment.kind", ["none", "slot", "pool"]);
    if (kind === "none") {
      object(raw, "payment", ["kind"]);
      return { kind };
    }
    const { poolId, marked } = object(raw, "payment", ["kind", "poolId", "marked"]);
    if (typeof marked !== "boolean") fail("payment.marked", "Must be true or false.");
    return { kind, poolId: text(poolId, "payment.poolId") as PcPoolId, marked: marked === true };
  };
  const optionalFlag = (value: unknown, field: string) => {
    if (value !== undefined && typeof value !== "boolean") fail(`rolls.${field}`, "Must be true or false.");
    return typeof value === "boolean" ? value : undefined;
  };
  const readStrike = (entry: unknown, path: string): UseStrike => {
    const { instanceId, attackTotal, bladeWard, grade, damage, agonizing, hex } = object(entry, path, ["instanceId", "attackTotal", "bladeWard", "grade", "damage", "agonizing", "hex"]);
    if (agonizing !== undefined && typeof agonizing !== "boolean") fail(`${path}.agonizing`, "Must be true or false.");
    return {
      ...(instanceId !== undefined && { instanceId: whole(instanceId, `${path}.instanceId`) }),
      ...attackNote(attackTotal, bladeWard, path),
      ...(typeof agonizing === "boolean" && { agonizing }),
      ...(grade !== undefined && { grade: oneOf(grade, `${path}.grade`, ["hit", "miss", "critical"] as const) }),
      ...(damage !== undefined && { damage: whole(damage, `${path}.damage`) }),
      ...(hex !== undefined && { hex: whole(hex, `${path}.hex`) }),
    };
  };
  const readMarks = (raw: unknown) => list(raw, "rolls.marks", MAX_TARGETS, (entry, path) => {
    const { instanceId, mark } = object(entry, path, ["instanceId", "mark"]);
    return { instanceId: whole(instanceId, `${path}.instanceId`), mark: oneOf(mark, `${path}.mark`, ["pass", "fail"]) };
  });
  const readRolls = (raw: unknown): UseRolls => {
    const kind = oneOf(isPlainObject(raw) ? raw.kind : undefined, "rolls.kind", ["tempHp", "heal", "attack", "attacks", "save", "attackSave", "threshold", "buff", "stabilize", "restore"]);
    switch (kind) {
      case "tempHp": {
        const { total, expected, choice } = object(raw, "rolls", ["kind", "expected", "total", "choice"]);
        return { kind, expected: whole(expected, "rolls.expected"),
          ...(total !== undefined && { total: whole(total, "rolls.total") }),
          ...(choice !== undefined && { choice: oneOf(choice, "rolls.choice", ["keep", "replace"] as const) }) };
      }
      case "heal": {
        const { total, dice, amounts } = object(raw, "rolls", ["kind", "total", "dice", "amounts"]);
        return { kind, ...(total !== undefined && { total: whole(total, "rolls.total") }),
          ...(dice !== undefined && { dice: list(dice, "rolls.dice", MAX_PARTS, (entry, path) => {
            const { poolId, count } = object(entry, path, ["poolId", "count"]);
            return { poolId: text(poolId, `${path}.poolId`) as PcPoolId, count: whole(count, `${path}.count`) };
          }) }),
          ...(amounts !== undefined && { amounts: list(amounts, "rolls.amounts", MAX_TARGETS, (entry, path) => {
            const { instanceId, amount } = object(entry, path, ["instanceId", "amount"]);
            return { instanceId: whole(instanceId, `${path}.instanceId`), amount: whole(amount, `${path}.amount`) };
          }) }) };
      }
      case "attacks": {
        const { attacks } = object(raw, "rolls", ["kind", "attacks"]);
        return { kind, attacks: list(attacks, "rolls.attacks", MAX_ATTACKS, readStrike) };
      }
      case "attack": {
        const { grade, damage, agonizing, attackTotal, bladeWard, hex } = object(raw, "rolls", ["kind", "grade", "damage", "agonizing", "attackTotal", "bladeWard", "hex"]);
        const graded = {
          ...attackNote(attackTotal, bladeWard, "rolls"),
          ...(grade !== undefined && { grade: oneOf(grade, "rolls.grade", ["hit", "miss", "critical"] as const) }),
          ...(agonizing !== undefined && { agonizing: optionalFlag(agonizing, "agonizing") }),
          ...(hex !== undefined && { hex: whole(hex, "rolls.hex") }),
        };
        if (damage === undefined) return { kind, ...graded };
        const by = oneOf(isPlainObject(damage) ? damage.by : undefined, "rolls.damage.by", ["rolled", "average"]);
        const { totals } = object(damage, "rolls.damage", by === "rolled" ? ["by", "totals"] : ["by"]);
        return { kind, ...graded, damage: by === "average" ? { by }
          : { by, totals: list(totals, "rolls.damage.totals", MAX_PARTS, (entry, path) => entry === null ? null : whole(entry, path)) } };
      }
      case "save": {
        const { damage, others, marks, agonizing, wounded } = object(raw, "rolls", ["kind", "damage", "others", "marks", "agonizing", "wounded"]);
        return { kind, ...(damage !== undefined && { damage: whole(damage, "rolls.damage") }),
          ...(others !== undefined && { others: list(others, "rolls.others", MAX_PARTS, (entry, path) => entry === null ? null : whole(entry, path)) }),
          ...(agonizing !== undefined && { agonizing: optionalFlag(agonizing, "agonizing") }),
          ...(wounded !== undefined && { wounded: optionalFlag(wounded, "wounded") }),
          marks: readMarks(marks) };
      }
      case "attackSave": {
        const { strike, damage, marks } = object(raw, "rolls", ["kind", "strike", "damage", "marks"]);
        return { kind, strike: readStrike(strike, "rolls.strike"), ...(damage !== undefined && { damage: whole(damage, "rolls.damage") }), marks: readMarks(marks) };
      }
      case "threshold": {
        const { branch, damage } = object(raw, "rolls", ["kind", "branch", "damage"]);
        return { kind, ...(branch !== undefined && { branch: oneOf(branch, "rolls.branch", ["atMost", "above"] as const) }),
          ...(damage !== undefined && { damage: whole(damage, "rolls.damage") }) };
      }
      case "restore": {
        const { cause } = object(raw, "rolls", ["kind", "cause"]);
        if (cause === undefined) return { kind };
        const row = object(cause, "rolls.cause", ["applicationId", "recipientId", "revision", "condition"]);
        return { kind, cause: {
          applicationId: whole(row.applicationId, "rolls.cause.applicationId"), recipientId: whole(row.recipientId, "rolls.cause.recipientId"),
          revision: whole(row.revision, "rolls.cause.revision"), condition: oneOf(row.condition, "rolls.cause.condition", ["blinded", "deafened", "poisoned"]),
        } };
      }
      case "stabilize":
      case "buff":
        object(raw, "rolls", ["kind"]);
        return { kind };
    }
  };
  const readHeld = (raw: unknown): HeldConcentration => {
    const { source, manual, applications } = object(raw, "replaces", ["source", "manual", "applications"]);
    if (typeof manual !== "boolean") fail("replaces.manual", "Must be true or false.");
    return {
      source: whole(source, "replaces.source"), manual: manual === true,
      applications: list(applications, "replaces.applications", MAX_HELD, (entry, path) => {
        const { id, recipients } = object(entry, path, ["id", "recipients"]);
        return { id: whole(id, `${path}.id`), recipients: list(recipients, `${path}.recipients`, MAX_TARGETS, whole) };
      }),
    };
  };

  const input = object(value, "", ["version", "definition", "source", "fingerprint", "actor", "payment", "turn", "targets", "rolls", "replaces", "impairment", "damageType", "choice"]);
  if (input.version !== 1) fail("version", "Must be 1.");
  const definition = object(input.definition, "definition", ["key", "revision"]);
  const turn = object(input.turn, "turn", ["runId", "turnGeneration", "slotId"]);
  const intent: UseIntent = {
    version: 1,
    // An unknown key matches no bound use, so `reviewUse` answers it like any other changed rule.
    definition: { key: text(definition.key, "definition.key") as UseDefinitionKey, revision: whole(definition.revision, "definition.revision") },
    source: readSource(input.source),
    fingerprint: text(input.fingerprint, "fingerprint"),
    actor: member(input.actor, "actor"),
    payment: readPayment(input.payment),
    turn: { runId: text(turn.runId, "turn.runId"), turnGeneration: whole(turn.turnGeneration, "turn.turnGeneration"), slotId: text(turn.slotId, "turn.slotId") as SlotId },
    targets: list(input.targets, "targets", MAX_TARGETS, member),
    rolls: readRolls(input.rolls),
    ...(input.impairment !== undefined && { impairment: oneOf(input.impairment, "impairment", ["blinded", "deafened"] as const) }),
    ...(input.damageType !== undefined && { damageType: oneOf(input.damageType, "damageType", ["radiant", "necrotic"] as const) }),
    ...(input.choice !== undefined && { choice: text(input.choice, "choice") }),
    ...(input.replaces !== undefined && { replaces: readHeld(input.replaces) }),
  };
  return issues.length ? { ok: false, issues } : { ok: true, value: intent };
}
