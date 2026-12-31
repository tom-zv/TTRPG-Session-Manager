import type { PcDruidAction } from "shared/DTO/pcSheets/druid.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { INNERVATE_SLOT } from "./rules.js";

type Check = (value: unknown, path: string) => WriteIssue | undefined;
type Shape = Record<string, Check>;

/** Use the sheet's closed objects, bounded IDs and revision checks for every Druid action. */
export function druidActionCheck(check: {
  choices: (...values: (string | number)[]) => Check;
  object: (shape: Shape) => Check;
  taggedVariant: (key: string, variants: Shape) => Check;
  list: (member: Check, max?: number, min?: number) => Check;
  optional: (member: Check) => Check;
  integer: (min: number, max: number) => Check;
  id: Check; slotPoolId: Check; rowId: Check; revision: Check; positive: Check; flag: Check; confirmed: Check; amount: Check;
}): Check {
  const { choices, object, taggedVariant, list, optional, integer, id, slotPoolId: slot, rowId, positive, flag, confirmed, amount } = check;
  const keepTemp = optional(confirmed);
  const castingSlot: Check = (value, path) => value === INNERVATE_SLOT ? undefined : slot(value, path);
  const variants = {
    receiveInnervate: { confirmed },
    releaseInnervate: { at: check.revision, confirmed },
    guardian: { rowId, inventoryRevision: check.revision, beastId: positive, keepTemp },
    fluidForm: { beastId: positive, drop: optional(list(rowId)), keepTemp },
    shifting: { beasthide: optional(integer(1, 6)), keepTemp },
    learn: { beastId: positive, replace: optional(integer(0, 7)), dmApproved: optional(confirmed) },
    shape: {
      form: choices(0, 1, 2, 3, 4, 5, 6, 7, "cat", "bear"), worn: optional(list(rowId)), drop: optional(list(rowId)),
      keepTemp, spell: optional(object({ spellId: id, slot: castingSlot })),
    },
    leave: {}, recoverGear: {}, calledHp: { hp: amount }, endCalled: {},
    beastUse: { actor: choices("form", "familiar", 0, 1, 2, 3), part: choices("action", "trait"),
      index: integer(0, 255), recharge: optional(confirmed) },
    companion: { beastId: positive, slot: optional(slot) },
    dismiss: {}, recall: {}, release: {}, companionHp: { hp: amount }, spiritHp: { hp: amount },
    resurgence: { slot }, restoreStep: { slot },
    createSlot: {}, natureMagician: { uses: integer(1, 4) },
    starMap: { form: integer(1, 6), held: flag },
    wildfire: {}, endWildfire: {},
    endSummons: {}, summons: { beasts: list(positive, 4, 4) },
    summonHp: { index: integer(0, 3), hp: amount },
    innervate: { spellId: id, slot, self: optional(confirmed) },
  } satisfies Record<PcDruidAction["kind"], Shape>;
  return taggedVariant("kind", Object.fromEntries(Object.entries(variants).map(([kind, shape]) =>
    [kind, object({ kind: choices(kind), ...shape })])));
}
