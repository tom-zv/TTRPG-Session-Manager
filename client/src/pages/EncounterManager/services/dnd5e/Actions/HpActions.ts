import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DraftKey } from "../../EncounterActions.js";

/** Only errors from the reviewed hit itself prove the request missed the engine cache.
 * Access, connection and rate-limit errors leave the first attempt unresolved. */
const rejectedHit = (error: string) => [
  "A target is no longer available. Review the targets and try again.",
  "The source is no longer available. Choose it again.",
  "The hit changed. Review it and try again.",
  "Combat changed. Review the hit and try again.",
  "This damage is no longer due as shown. Review it and try again.",
].includes(error);

/** Resolves true once the server applied the event, false when it was rejected (already reported). */
type SendEvent = (event: DnD5eEncounterEvent) => Promise<boolean>;

type HpBatch = { actionSource: CombatEventSource } & (
  | { type: "damage"; amount: number; guardedDamageTargetId: number | undefined }
  | { type: "heal"; amount: number }
  | { type: "setTempHp"; tempHp: number; expectedVersion: number }
  /** Puts a mistaken balance right. It credits nobody and is no grant. */
  | { type: "correctTempHp"; tempHp: number; expectedVersion: number }
  | { type: "setCurrentHp"; hp: number; expectedVersion: number }
);

export class DnD5eHpActions {
  constructor(
    private sendEvent: SendEvent,
    private sendBatch: (events: DnD5eEncounterEvent[], expectedVersion?: number, draftKey?: DraftKey) => Promise<boolean>,
  ) {}

  reviewDamage(values: DamageRequest, version: number, draftKey?: symbol): Promise<boolean> {
    return this.sendBatch([{ type: "reviewDamage", values }], version,
      draftKey && { retryOriginal: draftKey, rejected: rejectedHit });
  }

  /** Resolve credit per recipient. Only automatic GM damage to the acting member loses credit. */
  async applyBatch(targetIds: readonly number[], command: HpBatch, draftKey?: symbol): Promise<boolean> {
    if (!targetIds.length || targetIds.length > 500 || new Set(targetIds).size !== targetIds.length) return false;
    const events = targetIds.map((targetId): DnD5eEncounterEvent => {
      if (command.type === "setTempHp") {
        return { type: command.type, values: { targetId, tempHp: command.tempHp, source: command.actionSource } };
      }
      if (command.type === "correctTempHp") {
        return { type: "setTempHp", values: { targetId, tempHp: command.tempHp, correction: true } };
      }
      if (command.type === "setCurrentHp") return { type: command.type, values: { targetId, hp: command.hp } };
      const source: CombatEventSource = command.type === "damage" && targetId === command.guardedDamageTargetId
        ? { kind: "unknown" } : command.actionSource;
      return { type: command.type, values: { targetId, amount: command.amount, source } };
    });
    return this.sendBatch(events, "expectedVersion" in command ? command.expectedVersion : undefined, draftKey);
  }

  /** Exact current HP. `maxHp`: an own maximum that makes room for it first. */
  correctHp(rows: readonly { id: number; hp: number; maxHp: number | undefined }[], expectedVersion: number | undefined, draftKey?: symbol): Promise<boolean> {
    return this.sendBatch(rows.flatMap(({ id: targetId, hp, maxHp }): DnD5eEncounterEvent[] => [
      ...(maxHp !== undefined ? [{ type: "setMaxHp" as const, values: { targetId, hp: maxHp } }] : []), { type: "setCurrentHp", values: { targetId, hp } },
    ]), expectedVersion, draftKey);
  }

  private emitEvent(event: DnD5eEncounterEvent): void {
    void this.sendEvent(event);
  }

  setHp(entityId: number, hp: number): void {
    this.emitEvent({
      type: "setHp",
      values: { targetId: entityId, hp },
    });
  }

  setCurrentHp(entityId: number, hp: number): void {
    this.emitEvent({
      type: "setCurrentHp",
      values: { targetId: entityId, hp },
    });
  }

  /** Initial temporary HP while preparing. It names no source, and setup records no combat event. */
  setPrepTempHp(entityId: number, tempHp: number): void {
    this.emitEvent({ type: "setTempHp", values: { targetId: entityId, tempHp } });
  }
}
