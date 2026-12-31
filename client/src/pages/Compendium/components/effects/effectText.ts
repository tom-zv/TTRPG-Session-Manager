import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectDuration, EffectEnding, EffectRules, EffectSave, EffectTiming, EffectValue } from "shared/DTO/effects/types.js";
import { durationLength } from "shared/domain/dnd5e/effects/words.js";

/** Who made an effect, in a list row. */
export const makerText = ({ maker }: Pick<LibraryEffect, "maker">, userId: number) =>
  maker && (maker.id === userId ? "Yours" : `by ${maker.name}`);

const listNames = new Intl.ListFormat("en", { type: "conjunction" });

/** Where an effect comes from, and for a GM who has it here. `nameOf` names a character of the party. */
export function originNote({ maker, sharing }: LibraryEffect, viewer: { id: number; isGm: boolean }, nameOf: (id: number) => string): string {
  const mine = maker?.id === viewer.id;
  const from = mine ? "Made by you."
    : maker?.isGm && !viewer.isGm ? "Shared by the GM."
    : maker ? `Made by ${maker.name}.` : "Made in the app.";
  if (!sharing) return mine && !viewer.isGm ? `${from} The GM can see it too.` : from;
  const given = sharing.characterIds.length > 0 && `Given to ${listNames.format(sharing.characterIds.map(nameOf))}.`;
  const shared = sharing.campaign ? "Everyone in this campaign can use it." : sharing.campaign === false && !given ? "Not shared in this campaign." : "";
  return [from, shared, given].filter(Boolean).join(" ");
}

const whose = ({ anchor }: EffectTiming) => typeof anchor === "string" ? `the ${anchor}’s` : `combatant #${anchor.instanceId}’s`;
export const timingText = (timing: EffectTiming) => `at the ${timing.boundary} of ${whose(timing)} turn`;

/** The length, and when it runs out. */
export function durationText(duration?: EffectDuration): { length: string; clock?: string } {
  const length = durationLength(duration);
  return duration && "count" in duration ? { length, clock: `Counts ${timingText(duration)}` } : { length };
}

export function dcText(dc: EffectValue): string {
  if (dc.kind === "fixed") return `DC ${dc.value}`;
  if (dc.kind === "manual") return "DC set when applied";
  const from = dc.kind === "feature" ? dc.key : dc.kind === "sourceDC" ? "the source’s save DC" : "the source’s proficiency";
  return `DC from ${from}${dc.fallback ? `, or ${dc.fallback}` : ""}`;
}

export const SAVE_SUCCESS: Record<EffectSave["onSuccess"], string> = {
  endRecipient: "ends it for that target", endApplication: "ends it for everyone", manual: "is resolved by hand",
};
export const SAVE_FAILURE: Record<EffectSave["onFailure"], string> = { continue: "lets it continue", manual: "is resolved by hand" };

export const ENDINGS: Record<EffectEnding, string> = {
  sourceDead: "dies", sourceIncapacitated: "is incapacitated", sourceConcentrationEnds: "loses concentration",
};

export const REMINDER_TIMES: Record<NonNullable<EffectRules["reminders"]>[number]["context"], string> = {
  active: "While active", apply: "When applied", start: "Start of turn", end: "End of turn", damage: "On damage",
};
