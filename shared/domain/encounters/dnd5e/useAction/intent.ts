import { TRANSMUTABLE } from "../../../../DTO/pcSheets/types.js";
import { STANDARD_CONDITIONS } from "../../../dnd5e/effects/conditionRules.js";
import { STAT_CHANGE_LIMITS } from "../../../dnd5e/statChange.js";
import { LATER_MOMENTS } from "../../../dnd5e/useRules.js";
import { isRecord, list, nullable, object, oneOf, optional, variants, when, whole, type Check } from "../../../shapeChecks.js";
import { knownDefenseFacts } from "../combat/damageRequest.js";
import { TURN_KINDS } from "../combat/turnSpends.js";
import type { ProposalCommand, UseAnswers } from "../../../../DTO/actionProposals.js";
import { GIVEN_RANGES, type UseActionRequest, type UseIntent } from "./types.js";

/** A crowded area, or a spell with many darts. */
const MAX_USE_ROWS = 200;
const ID = Number.MAX_SAFE_INTEGER;
const id = whole(0, ID);
const amount = whole(0);
const text = (max: number): Check => (value, path) => when(typeof value === "string" && value.trim() !== "" && value.length <= max, path, "Expected text.");
const uuid: Check = (value, path) => when(typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value), path, "Expected an ID.");
const flag = optional(oneOf(true));
const damageType = text(64);

const member = object({ instanceId: id, templateId: whole(1, ID) });
const pick = { applicationId: id, recipientId: id, revision: id };
const typed = { damageType: nullable(damageType), amount };

const record = object({ id: whole(1, ID), revision: whole(1, ID) });
export const castOptionPicks = list(object({ featureId: text(200), use: text(64), option: record, poolId: optional(text(200)),
  swap: optional(object({ from: oneOf(...TRANSMUTABLE), to: oneOf(...TRANSMUTABLE) })) }), 1, 20);
const itemRecord = object({ id: whole(1, ID), revision: whole(1, ID), family: optional(record) });
const source = variants("kind", {
  spell: object({ kind: oneOf("spell"), sourceId: text(200), entryId: text(200), with: optional(castOptionPicks), spell: nullable(record) }),
  feature: object({ kind: oneOf("feature"), featureId: text(200), use: text(64), option: record, spell: optional(record), with: optional(list(object({ featureId: text(200), use: text(64), option: record, variant: optional(nullable(text(64))) }), 1, 20)) }),
  item: object({ kind: oneOf("item"), rowId: text(200), use: text(64), item: nullable(itemRecord) }),
  itemSpell: object({ kind: oneOf("itemSpell"), rowId: text(200), name: text(255), level: optional(whole(1, 9)), item: itemRecord, spell: nullable(record),
    payment: variants("kind", {
      charges: object({ kind: oneOf("charges"), amount: whole(1) }), perRest: object({ kind: oneOf("perRest"), poolId: text(200) }), atWill: object({ kind: oneOf("atWill") }),
    }) }),
  creatureAction: object({ kind: oneOf("creatureAction"), section: text(64), name: text(255), state: id }),
  creatureSpell: object({ kind: oneOf("creatureSpell"), block: text(80), list: text(64), name: text(64), castLevel: whole(0, 9), spell: nullable(object({ id: whole(1, ID), revision: whole(1, ID) })) }),
  laterStep: object({ kind: oneOf("laterStep"), applicationId: id, moment: oneOf(...LATER_MOMENTS), noticeId: optional(id) }),
});

const pooled = (kind: string) => object({ kind: oneOf(kind), poolId: text(200) });
const free = (kind: string) => object({ kind: oneOf(kind) });
const casting = variants("kind", {
  slot: pooled("slot"), freeUse: pooled("freeUse"), resource: pooled("resource"), atWill: free("atWill"), ritual: free("ritual"),
});
const payment = variants("kind", {
  cast: object({ kind: oneOf("cast"), casting, hitDice: optional(list(object({ poolId: text(200), count: whole(1, 20) }), 1)), artificer: optional(object({ focus: text(300) })), marked: flag }),
  pool: object({ kind: oneOf("pool"), poolId: text(200), marked: flag }),
  item: object({ kind: oneOf("item"), marked: flag }),
  none: free("none"),
});

const step = whole(0, 20);
const row = object({
  mark: optional(oneOf("heightened", "careful")), mode: optional(oneOf("higher", "lower")),
  step, target: member, outcome: optional(oneOf("landed", "critical", "resisted")), attack: optional(text(200)), item: optional(whole(1, ID)),
  results: optional(list(object({
    result: step, amount: optional(amount), damageType: optional(damageType), applies: optional(oneOf(true, false)), replace: flag, ends: optional(list(object({ ...pick, conditions: optional(list(oneOf(...STANDARD_CONDITIONS), 1)) }), 0)),
  }), 0)),
  extra: optional(list(object({ ...typed, from: optional(text(400)), result: optional(step) }), 0)), finalDamage: optional(amount),
});

const effect = variants("kind", {
  own: object({ kind: oneOf("own"), variant: optional(nullable(text(64))) }),
  conditions: object({ kind: oneOf("conditions"), conditions: list(oneOf(...STANDARD_CONDITIONS.filter(name => name !== "exhaustion")), 1) }),
});

const added = (fields: Record<string, Check>) => object({ kind: () => [], target: member, ...fields });
const addedResult = variants("kind", {
  damage: added({ ...typed, finalDamage: optional(amount) }),
  heal: added({ amount: (value, path) => value === "full" ? [] : amount(value, path) }),
  tempHp: added({ amount }),
  life: added({ becomes: oneOf("stable", "alive", "dead") }),
  effect: added({ effect }),
  end: added(pick),
});

const seen = object({ start: id, count: id });
const spends = object({ kind: oneOf(...TURN_KINDS), seen, allowance: id });

const held = object({
  source: id, manual: oneOf(true, false),
  applications: list(object({ id, recipients: list(id, 0, MAX_USE_ROWS) }), 0, 100),
});

/** The answers to what an effect asks for, by the words it asks with. */
export const isTypedNumbers = (value: unknown) => isRecord(value) && Object.entries(value).length <= 20 && Object.entries(value).every(([ask, number]) =>
  ask.length <= STAT_CHANGE_LIMITS.text && Number.isInteger(number) && Math.abs(number as number) <= STAT_CHANGE_LIMITS.amount);
const typedNumbers: Check = (value, path) => when(isTypedNumbers(value), path, "Expected whole numbers.");
const answers = {
  rows: list(row, 0, MAX_USE_ROWS), totals: list(object({ step, result: step, amount, damageType: optional(damageType) }), 0, 100),
  effect: nullable(effect), added: list(addedResult, 0, MAX_USE_ROWS), typed: optional(typedNumbers),
};
const given = object(Object.fromEntries(Object.entries(GIVEN_RANGES).map(([key, range]) => [key, optional(whole(...range))])));
const intent = object({ runId: uuid, actor: member, source, payment, given: optional(given), spends: optional(spends), limit: optional(seen), replaces: optional(held), ...answers });

const defense: Check = object({ step, facts: (value, path) => when(isRecord(value) && typeof value.targetId === "number" && knownDefenseFacts(value, value.targetId), path, "Expected known defenses.") });
const request = object({
  useId: uuid, controllerRevision: id, intent, saveDc: optional(whole(0, 100)), defenses: optional(list(defense, 1, MAX_USE_ROWS)),
  proposalRevision: optional(whole(1, ID)),
});

/** Sizes and shapes alone. Whether an intent fits its use is for `resolveUse`. */
export const isUseIntent = (value: unknown): value is UseIntent => !intent(value, "").length;
export const isUseAnswers = (value: unknown): value is UseAnswers => !object(answers)(value, "").length;
const sentTurn = nullable(object({ id, start: id }));
export const isSentTurn = (value: unknown): value is Extract<ProposalCommand, { kind: "send" }>["turn"] => !sentTurn(value, "").length;
export const isUseActionRequest = (value: unknown): value is UseActionRequest => !request(value, "").length;
