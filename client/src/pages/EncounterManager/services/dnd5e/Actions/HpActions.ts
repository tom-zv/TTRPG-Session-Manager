import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";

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
    private sendBatch: (events: DnD5eEncounterEvent[], expectedVersion?: number) => Promise<boolean>,
  ) {}

  reviewDamage(values: DamageRequest, version: number): Promise<boolean> {
    return this.sendBatch([{ type: "reviewDamage", values }], version);
  }

  /** Resolve credit per recipient. Only automatic GM damage to the acting member loses credit. */
  async applyBatch(targetIds: readonly number[], command: HpBatch): Promise<boolean> {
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
    return this.sendBatch(events, "expectedVersion" in command ? command.expectedVersion : undefined);
  }

  private emitEvent(event: DnD5eEncounterEvent): void {
    void this.sendEvent(event);
  }

  /** Resolves whether the damage applied, for feedback that does not depend on seeing the HP. */
  damage(source: CombatEventSource, entityId: number, amount: number): Promise<boolean> {
    return this.sendEvent({
      type: "damage",
      values: { targetId: entityId, amount, source }
    });
  }

  heal(source: CombatEventSource, entityId: number, amount: number): Promise<boolean> {
    return this.sendEvent({
      type: "heal",
      values: { targetId: entityId, amount, source },
    });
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
