import type { EffectDuration, EffectSave, EffectTiming } from "shared/DTO/effects/types.js";

const NEW_TIMING: EffectTiming = { anchor: "target", boundary: "end" };

export const NEW_SAVE: EffectSave = {
  ...NEW_TIMING, ability: "wis", dc: { kind: "manual" }, onSuccess: "endRecipient", onFailure: "continue",
};

/** Another kind of duration, keeping whose turn it counts on. */
export function changeDuration(current: EffectDuration | undefined, kind: EffectDuration["kind"] | ""): EffectDuration | undefined {
  if (!kind) return undefined;
  if (kind === "manual") return { kind };
  const clock = current && current.kind !== "manual" ? { anchor: current.anchor, boundary: current.boundary } : NEW_TIMING;
  return kind === "nextTurn" ? { kind, ...clock } : { kind, ...clock, count: 1 };
}
