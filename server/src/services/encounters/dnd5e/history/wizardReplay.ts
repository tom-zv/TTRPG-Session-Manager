import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { castDecisions, type ReactionCast } from "src/api/pcSheets/pcReactionCast.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";
import { deflectionKeys, statusKeys, type Changes, type Status, type WizardStand } from "./wizardHistory.js";

interface Edit {
  entityId: number;
  field: ReplayField;
  apply(state: Status): void;
  classId: PcClassId;
}

function body(form: Status["form"]) {
  return form && { at: form.at, temporary: form.temporary };
}

function replace<T extends object, K extends keyof T>(row: T, key: K, to: T) {
  if (to[key] === undefined) delete row[key];
  else row[key] = to[key];
}

/** One reaction can spend nothing. Check its exact cast decisions even then.
 * Stage just the changes that survive the range, using the decision at that point. */
export function planWizardChanges(
  stands: ReadonlyMap<number, WizardStand> | undefined, ordered: readonly ActionRecord[], replay: FieldReplay,
) {
  const edits: Edit[] = [];
  const casts: ((out: Map<number, ReactionCast[]>) => void)[] = [];
  const stale = new Set<number>();
  const cursors = new Map<number, Map<PcClassId, ReturnType<typeof castDecisions>>>();
  const rolls = new Map<number, { value: WizardStand["recall"]; field: ReplayField }>();
  for (const action of ordered) {
    if (action.sheetUse?.cast && stands?.get(action.sheetUse.entityId)?.build !== action.sheetUse.cast.build) stale.add(action.sheetUse.entityId);
    for (const { entityId, build } of action.wizard ?? []) {
      if (stands?.get(entityId)?.build !== build) stale.add(entityId);
    }
  }
  const [from, to] = replay.redo ? ["before", "after"] as const : ["after", "before"] as const;
  for (const action of ordered) {
    const changes = action.wizard ?? [];
    const visitCast = (entityId: number, cast: ReactionCast, payment?: ReplayField) => {
      const stand = stands?.get(entityId);
      if (!stand) return false;
      const valid = !stale.has(entityId);
      payment?.check(valid);
      const fieldOf = (key: string, value: unknown, before: unknown, after: unknown) => {
        const field = replay.field(entityId, "wizard/" + key);
        field.check(valid);
        field.walk(value, before, after);
        if (payment) field.pair(payment);
        return field;
      };
      const mage = cast.mage && fieldOf("mage", stand.mage, cast.mage.before, cast.mage.after);
      // Each roll belongs to one cast. Its payment follows that exact result.
      // A kept result also remains visible in place of older rolls. This
      // one-way dependency must not hold unrelated older slots or effects.
      let recall: ReplayField | undefined;
      if (cast.recall) {
        const previous = rolls.get(entityId);
        const revision = cast.recall.after.revision;
        const receipt = replay.field(entityId, "wizard/receipt/" + revision);
        receipt.check(valid);
        if (payment) receipt.pair(payment);
        recall = replay.field(entityId, "wizard/recall/" + revision);
        recall.dependsOn(receipt);
        if (!replay.redo || !recall.kept) {
          receipt.check(sameJson(previous ? previous.value : stand.recall, cast.recall[from]));
          if (previous) recall.dependsOn(previous.field);
          rolls.set(entityId, { value: cast.recall[to], field: recall });
        }
      }
      const wizards = cast.wizards.map(change => {
        const { before, after } = change;
        const { classId } = before;
        const owner = cursors.get(entityId) ?? new Map<PcClassId, ReturnType<typeof castDecisions>>();
        const current = owner.get(classId) ?? { ...(stand.snapshot.get(classId)?.decisions ?? castDecisions({ classId })) };
        owner.set(classId, current);
        cursors.set(entityId, owner);
        const keys = Object.keys(current) as (keyof typeof current)[];
        const entries = keys.flatMap(key => {
          if (key === "classId" || sameJson(before[key], after[key])) return [];
          const field = key === "lastVolume" ? undefined
            : fieldOf(classId + "/" + key, current[key], before[key], after[key]);
          return [{ key, field }];
        });
        return { change, current, entries };
      });
      casts.push(out => {
        const row: ReactionCast = { build: cast.build, wizards: [] };
        if (mage && !mage.kept) row.mage = cast.mage;
        if (recall && !recall.kept) row.recall = cast.recall;
        for (const { current, change, entries } of wizards) {
          const prior = { ...current };
          for (const { key, field } of entries) {
            if (!valid || field?.kept || payment?.kept || (!field && !sameJson(current[key], change[from][key]))) continue;
            replace(current, key, change[to]);
          }
          if (!sameJson(prior, current)) row.wizards.push(replay.redo
            ? { before: prior, after: { ...current } } : { before: { ...current }, after: prior });
        }
        if (row.mage || row.recall || row.wizards.length) {
          const rows = out.get(entityId) ?? [];
          rows.push(row);
          out.set(entityId, rows);
        }
      });
      return true;
    };
    const use = (entityId: number) => {
      const field = replay.field(entityId, "wizard/use/" + action.operationId);
      field.pair(replay.payment(entityId, action.operationId));
      field.check(!stale.has(entityId));
      return field;
    };
    const reaction = action.sheetUse;
    // The cast came before anything its own hits did to the caster, so an Undo reaches it last.
    const visitUse = () => !reaction?.cast || visitCast(reaction.entityId, reaction.cast, use(reaction.entityId));
    if (replay.redo && !visitUse()) return "resource";
    for (const change of replay.redo ? changes : [...changes].reverse()) {
      const { entityId, decisions, cast } = change;
      const stand = stands?.get(entityId);
      if (!stand) return "resource";
      const valid = !stale.has(entityId);
      const payment = change.use || change.pools.length ? use(entityId) : undefined;
      payment?.check(valid);
      if (cast && !visitCast(entityId, cast, payment)) return "resource";
      for (const decision of decisions) {
        const { classId, before, after } = decision;
        const target = decision[to];
        const held = stand.snapshot.get(classId);
        const visit = (key: string, read: (row: Status) => unknown, apply: Edit["apply"], owner?: ReplayField) => {
          const a = read(before), b = read(after);
          if (sameJson(a, b)) return;
          const field = replay.field(entityId, "wizard/" + classId + "/" + key);
          field.check(valid);
          field.walk(read(held?.status ?? {}), a, b);
          if (owner) {
            field.dependsOn(owner);
            if (payment) field.dependsOn(payment);
          } else if (payment) field.pair(payment);
          edits.push({ entityId, classId, field, apply });
          return field;
        };
        for (const key of statusKeys) {
          if (key === "form" || deflectionKeys.some(part => key === part)) continue;
          visit(key, row => row[key], row => replace(row, key, target));
        }
        // XGE p59. A subsequent use can choose the same benefit. Its due turn and any
        // crossed turns belong to that use alone, including on an automatic Undo.
        visit("deflection", row => deflectionKeys.map(key => row[key]), row => {
          for (const key of deflectionKeys) replace(row, key, target);
        });
        const form = visit("form", row => body(row.form), row => {
          if (!target.form) delete row.form;
          else row.form = { ...(row.form?.at === target.form.at ? row.form : undefined), ...body(target.form)! };
        });
        if (target.form) form?.check(!!held?.beasts.has(target.form.at));
        for (const at of new Set([before.form?.at, after.form?.at])) {
          if (at === undefined) continue;
          const owner = replay.track(entityId, "wizard/cast/" + classId + "/" + at);
          if (form && before.form?.at !== after.form?.at) owner.dependsOn(form);
          for (const key of ["board", "saves"] as const) {
            visit(key + "/" + at, row => row.form?.at === at ? row.form[key] : undefined, row => {
              if (row.form?.at === at && target.form?.at === at) row.form = { ...row.form, [key]: target.form[key] };
            }, owner);
          }
        }
      }
    }
    if (!replay.redo && !visitUse()) return "resource";
  }
  return () => {
    const wizards = new Map<number, Changes>();
    const decisions = new Map<number, ReactionCast[]>();
    for (const apply of casts) apply(decisions);
    for (const { classId, entityId, field, apply } of edits) {
      if (field.kept) continue;
      const states = wizards.get(entityId) ?? new Map<PcClassId, Status>();
      const state = states.get(classId) ?? { ...stands!.get(entityId)!.snapshot.get(classId)?.status };
      apply(state);
      states.set(classId, state);
      wizards.set(entityId, states);
    }
    return { wizards, casts: decisions };
  };
}
