import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";

/**
 * Where one player action starts. Damage that reaches a character the player runs is incoming or
 * mixed: it starts uncredited, so a hit received is never counted as dealt. Everything else keeps the
 * controller's default, which is the one acting character, or the only one the player runs. The
 * choice belongs to that action alone and is never recomputed while it is open.
 */
export function startingSource(action: "damage" | "heal", recipients: readonly Pick<DnD5eEntity, "instanceId">[],
  controls: (id: number) => boolean, automatic: CombatEventSource): CombatEventSource {
  return action === "damage" && recipients.some(recipient => controls(recipient.instanceId))
    ? { kind: "unknown" } : automatic;
}

/** Only a character the player runs in play can be named, so a lost one is never replaced by another. */
export function usableSource(source: CombatEventSource | undefined, actors: readonly Pick<DnD5eEntity, "instanceId">[]) {
  if (!source || source.kind !== "combatant") return source;
  return actors.some(actor => actor.instanceId === source.instanceId) ? source : undefined;
}
