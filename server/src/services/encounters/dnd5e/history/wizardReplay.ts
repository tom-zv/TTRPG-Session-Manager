import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import type { ReactionCast } from "src/api/pcSheets/pcReactionCast.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";
import type { WizardForms, WizardStand } from "./wizardHistory.js";

/** Stage just the forms and rolls that survive the range, each with what it cost. */
export function planWizardChanges(
  stands: ReadonlyMap<number, WizardStand> | undefined, ordered: readonly ActionRecord[], replay: FieldReplay,
) {
  const forms: { entityId: number; classId: PcClassId; field: ReplayField; at: number | undefined }[] = [];
  /** Only the form a range ends on needs its body, not the ones it passes. */
  const bodies = new Map<ReplayField, boolean>();
  const casts: ((out: Map<number, ReactionCast[]>) => void)[] = [];
  const stale = new Set<number>();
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
      const mage = cast.mage && replay.field(entityId, "wizard/mage");
      if (mage && cast.mage) {
        mage.check(valid);
        mage.walk(stand.mage, cast.mage.before, cast.mage.after);
        if (payment) mage.pair(payment);
      }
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
      casts.push(out => {
        const row: ReactionCast = { build: cast.build };
        if (mage && !mage.kept) row.mage = cast.mage;
        if (recall && !recall.kept) row.recall = cast.recall;
        if (row.mage || row.recall) out.set(entityId, [...out.get(entityId) ?? [], row]);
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
      const payment = change.use || change.pools.length ? use(entityId) : undefined;
      if (cast && !visitCast(entityId, cast, payment)) return "resource";
      for (const { classId, before, after } of decisions) {
        if (before.form?.at === after.form?.at) continue;
        const at = (replay.redo ? after : before).form?.at;
        const field = replay.field(entityId, "wizard/" + classId + "/form");
        field.check(!stale.has(entityId));
        bodies.set(field, at === undefined || stand.kept.get(classId) === at);
        field.walk(stand.worn.get(classId), before.form?.at, after.form?.at);
        if (payment) field.pair(payment);
        forms.push({ entityId, classId, field, at });
      }
    }
    if (!replay.redo && !visitUse()) return "resource";
  }
  for (const [field, available] of bodies) field.check(available);
  return () => {
    const wizards = new Map<number, WizardForms>();
    const rows = new Map<number, ReactionCast[]>();
    for (const apply of casts) apply(rows);
    for (const { entityId, classId, field, at } of forms) {
      if (field.kept) continue;
      const next: WizardForms = wizards.get(entityId) ?? new Map<PcClassId, number | undefined>();
      wizards.set(entityId, next.set(classId, at));
    }
    return { wizards, casts: rows };
  };
}
