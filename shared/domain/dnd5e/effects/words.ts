import type { EffectDuration, EffectSave } from "../../../DTO/effects/types.js";

export const ABILITY_NAMES: Record<EffectSave["ability"], string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

function minutesText(count: number) {
  if (count >= 1440 && count % 1440 === 0) return plural(count / 1440, "day");
  if (count >= 60 && count % 60 === 0) return plural(count / 60, "hour");
  return plural(count, "minute");
}

/** "Until ended by hand", "8 hours". `source`: what to call whoever the effect comes from. */
export function durationLength(duration: EffectDuration | undefined, source = "source"): string {
  if (!duration || duration.kind === "manual") return "Until ended by hand";
  if (duration.kind === "rounds") return plural(duration.count, "round");
  if (duration.kind === "minutes") return minutesText(duration.count);
  if (duration.kind !== "nextTurn") return "";
  const { anchor, boundary, current } = duration;
  const whose = typeof anchor === "object" ? `combatant #${anchor.instanceId}` : `the ${anchor === "source" ? source : anchor}`;
  return `Until the ${boundary} of ${whose}’s ${current ? "" : "next "}turn`;
}
