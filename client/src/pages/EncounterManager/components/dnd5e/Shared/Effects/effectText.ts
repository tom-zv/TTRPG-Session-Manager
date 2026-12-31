import { grantTexts } from "shared/domain/dnd5e/effects/spec.js";
import type { EffectSuggestion } from "shared/DTO/effects/library.js";
import type { DamageSettlement } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DamageTiming, EffectDuration, EffectPreset, EffectSave, EffectTiming } from "shared/DTO/effects/types.js";

export const titleCase = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** Whose turn a timing counts on, as this viewer is told. */
export type TurnOwners = {
  /** The source, when it is one combatant. */
  source?: string;
  /** The one target. Several each have their own turn. */
  target?: string;
  /** Undefined for whoever this viewer cannot know. */
  name: (instanceId: number) => string | undefined;
};
const turnOf = ({ anchor }: EffectTiming, { source, target, name }: TurnOwners) =>
  `${anchor === "source" ? source ?? "the source" : anchor === "target" ? target ?? "each target" : name(anchor.instanceId) ?? "another combatant"}’s`;
const edge = ({ boundary }: EffectTiming) => boundary === "start" ? "Start" : "End";
const nextTurn = ({ current }: { current?: true }) => current ? "turn" : "next turn";
const units = [["day", 14400], ["hour", 600], ["minute", 10]] as const;
const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

/** Rounds while a table counts them, below ten minutes. Longer spans read in their two largest units, rounded down. */
export function spanText(rounds: number) {
  if (rounds < 100) return plural(rounds, "round");
  const parts: string[] = [];
  let left = rounds;
  for (const [unit, size] of units) {
    if (left >= size) parts.push(plural(Math.floor(left / size), unit));
    else if (parts.length) break;
    left %= size;
  }
  return parts.slice(0, 2).join(" ");
}
/** A chosen duration loses nothing: 109 rounds are not 10 minutes. */
const counted = (count: number, unit: "rounds" | "minutes") => {
  if (unit === "rounds") return count % 10 ? plural(count, "round") : spanText(count);
  return count < 10 ? plural(count, "minute") : spanText(count * 10);
};

/** When a duration ends: "End of Seren’s next turn". */
export function durationText(duration: EffectDuration, owners: TurnOwners) {
  if (duration.kind === "manual") return "Until removed";
  return duration.kind === "nextTurn" ? `${edge(duration)} of ${turnOf(duration, owners)} ${nextTurn(duration)}` : counted(duration.count, duration.kind);
}

/** What choosing a duration does, in one line. */
export function expiryText(duration: EffectDuration, owners: TurnOwners) {
  if (duration.kind === "manual") return "No automatic expiry";
  if (duration.kind === "nextTurn") return duration.anchor === "target" && !owners.target ? `${edge(duration)} of each target’s ${nextTurn(duration)}, separately`
    : `${durationText(duration, owners)}${owners.target || duration.anchor === "target" ? "" : " · together"}`;
  return `Expires after ${counted(duration.count, duration.kind)}, at the ${duration.boundary} of ${turnOf(duration, owners)} turn`;
}

/** "WIS 15 at the end of Seren’s turn" */
export const saveText = ({ ability, dc, ...timing }: EffectSave<number | null>, owners: TurnOwners) =>
  `${ability.toUpperCase()} ${dc ?? "save"} at the ${timing.boundary} of ${turnOf(timing, owners)} turn`;

/** "Start of Seren’s turn". The source is named, each target has a turn of its own. */
export const damageTimingText = ({ anchor, boundary }: DamageTiming, source?: string) =>
  `${edge({ anchor, boundary })} of ${anchor === "source" ? `${source ?? "the source"}’s` : "each target’s"} turn`;

/** What a hit of an effect did to one target. */
export const outcomeText = ({ outcome }: DamageSettlement) => outcome.kind === "hit" ? `${outcome.amount} damage` : "No damage";

/** A saved effect in one line of the list: "Frightened · WIS 15 at turn end". */
export function effectDetail(preset: EffectPreset, suggestion?: EffectSuggestion) {
  const { choice, snapshot } = suggestion ?? {};
  const rules = snapshot ?? { ...preset, ...preset.variants?.find(({ key }) => key === choice?.variantKey)?.rules, ...choice?.overrides };
  const { conditions = [], concentration, duration, saves: [save] = [] } = rules;
  const dc = typeof save?.dc === "number" ? save.dc : save?.dc?.kind === "fixed" ? save.dc.value : "save";
  return [
    ...conditions.map(({ name }) => titleCase(name)),
    ...grantTexts(rules),
    save && `${save.ability.toUpperCase()} ${dc} at ${save.anchor === "source" ? "source’s " : ""}turn ${save.boundary}`,
    concentration && "Concentration",
    duration && duration.kind !== "manual" && (duration.kind !== "nextTurn" ? counted(duration.count, duration.kind)
      : `${edge(duration)} of ${duration.anchor === "source" ? "source’s" : duration.anchor === "target" ? "target’s" : "a"} ${nextTurn(duration)}`),
  ].filter(Boolean).join(" · ") || "Until removed";
}
