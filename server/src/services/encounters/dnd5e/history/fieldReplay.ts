import { sameJson } from "shared/domain/sameJson.js";
import type { ActionReversal } from "./actionRecord.js";

/** A key is local to one character. Save queues include their casting identity,
 * independent clocks their effect. This list is private to the action store. */
export interface KeptField {
  entityId: number;
  key: string;
}

/** One value across the whole range. Call walk in replay order and wait for resolve()
 * before applying any changes. Even an older mismatch discards every tentative step. */
export class ReplayField {
  private cursor?: { value: unknown };
  readonly dependents = new Set<ReplayField>();
  moved = false;
  strict = false;
  kept = false;

  constructor(readonly redo: boolean) {}

  walk(current: unknown, before: unknown, after: unknown) {
    const [from, to] = this.redo ? [before, after] : [after, before];
    this.check(sameJson(this.cursor ? this.cursor.value : current, from));
    this.cursor = { value: to };
  }

  check(matches: boolean) {
    if (!matches) this.moved = true;
  }

  /** Keep this value when its owner is kept. An answered save cannot retain the
   * spell that created it, even when Redo inherits the save's earlier skip. */
  dependsOn(owner: ReplayField) {
    if (owner !== this) owner.dependents.add(this);
  }

  /** A cost and the choices or effects it bought must move in both directions together. */
  pair(other: ReplayField) {
    this.dependsOn(other);
    other.dependsOn(this);
  }
}

export class FieldReplay {
  private readonly values = new Map<string, ReplayField>();
  private readonly privateFields = new Map<ReplayField, KeptField>();
  readonly redo: boolean;
  private unmet = false;

  constructor(readonly kind: ActionReversal["kind"], readonly previous?: ActionReversal) {
    this.redo = kind === "redo";
  }

  /** Named fields with an existing storage convention, e.g. pool IDs or armor owners. */
  track(entityId: number, key: string) {
    const id = `${entityId}/${key}`;
    let field = this.values.get(id);
    if (!field) {
      field = new ReplayField(this.redo);
      this.values.set(id, field);
    }
    return field;
  }

  /** A single command on a character can consume more than one pool, or no pool at all.
   * Different recipients of one hit have independent decisions. */
  payment(entityId: number, operationId: string) {
    const field = this.track(entityId, "payment/" + operationId);
    field.strict = true;
    return field;
  }

  /** New class journals register a stable field and pair it with its payment, if any. */
  field(entityId: number, key: string) {
    const field = this.track(entityId, "private/" + key);
    if (!this.privateFields.has(field)) {
      this.privateFields.set(field, { entityId, key });
      if (this.previous?.keptFields?.some(row => row.entityId === entityId && row.key === key)) field.kept = true;
    }
    return field;
  }

  /** Something the action needs besides what it pays. A field kept earlier skips its own check, never this one. */
  require(met: boolean) {
    if (!met) this.unmet = true;
  }

  /** Settle recorded skips first. A new mismatch outside that set still has to
   * pass the strict payment check, independent of registration order. */
  resolve() {
    const propagate = (fields: ReplayField[]) => {
      for (const field of fields) field.kept = true;
      for (const field of fields) for (const dependent of field.dependents) {
        if (dependent.kept) continue;
        dependent.kept = true;
        fields.push(dependent);
      }
    };
    const fields = [...this.values.values()];
    propagate(fields.filter(field => field.kept));
    const moved = fields.filter(field => !field.kept && field.moved);
    propagate(moved);
    return !this.unmet && (this.kind === "rewind" || !moved.some(field => field.strict));
  }

  keptFields() {
    return [...this.privateFields].flatMap(([field, key]) => field.kept ? [key] : []);
  }
}
