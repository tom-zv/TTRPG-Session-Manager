import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectDuration, EffectEnding, EffectRules, EffectSave, EffectSource, EffectTiming, EffectValue } from "shared/DTO/effects/types.js";

/** Who made a homebrew effect, in a list row. */
export const makerText = ({ maker }: Pick<LibraryEffect, "maker">, userId: number) =>
  maker && (maker.id === userId ? "Yours" : `by ${maker.name}`);

const listNames = new Intl.ListFormat("en", { type: "conjunction" });

/** Where an effect comes from, and for a GM who has it here. `nameOf` names a character of the party. */
export function originNote({ origin, maker, sharing }: LibraryEffect, viewer: { id: number; isGm: boolean }, nameOf: (id: number) => string): string {
  const mine = maker?.id === viewer.id;
  const from = origin === "imported" ? "From the published rules."
    : origin === "edited" ? "Changed from the official version."
    : mine ? "Made by you."
    : maker?.isGm && !viewer.isGm ? "Shared by the GM."
    : maker ? `Made by ${maker.name}.` : "Made in the app.";
  if (!sharing) return mine && !viewer.isGm ? `${from} The GM can see it too.` : from;
  const given = sharing.characterIds.length > 0 && `Given to ${listNames.format(sharing.characterIds.map(nameOf))}.`;
  const shared = sharing.campaign ? "Everyone in this campaign can use it." : sharing.campaign === false && !given ? "Not shared in this campaign." : "";
  return [from, shared, given].filter(Boolean).join(" ");
}

/** "Pixie — Spellcasting — Fly" is Fly, from the Pixie's Spellcasting. */
export function splitEffectName(name: string): { owner: string; title: string } {
  const at = name.lastIndexOf(" — ");
  return at < 0 ? { owner: "", title: name } : { owner: name.slice(0, at), title: name.slice(at + 3) };
}

const whose = ({ anchor }: EffectTiming) => typeof anchor === "string" ? `the ${anchor}’s` : `combatant #${anchor.instanceId}’s`;
export const timingText = (timing: EffectTiming) => `at the ${timing.boundary} of ${whose(timing)} turn`;

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

function minutesText(count: number) {
  if (count >= 1440 && count % 1440 === 0) return plural(count / 1440, "day");
  if (count >= 60 && count % 60 === 0) return plural(count / 60, "hour");
  return plural(count, "minute");
}

/** The length, and when it runs out. */
export function durationText(duration?: EffectDuration): { length: string; clock?: string } {
  if (!duration || duration.kind === "manual") return { length: "Until ended by hand" };
  if (duration.kind === "nextTurn") return { length: `Until the ${duration.boundary} of ${whose(duration)} next turn` };
  return {
    length: duration.kind === "rounds" ? plural(duration.count, "round") : minutesText(duration.count),
    clock: `Counts ${timingText(duration)}`,
  };
}

export function dcText(dc: EffectValue): string {
  if (dc.kind === "fixed") return `DC ${dc.value}`;
  if (dc.kind === "manual") return "DC set when applied";
  const from = dc.kind === "feature" ? dc.key : dc.kind === "sourceDC" ? "the source’s save DC" : "the source’s proficiency";
  return `DC from ${from}${dc.fallback ? `, or ${dc.fallback}` : ""}`;
}

export const ABILITY_NAMES: Record<EffectSave["ability"], string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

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

const SMALL_WORDS = new Set(["a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);
const titleCase = (text: string) => text.split(" ").map((word, index) =>
  index > 0 && SMALL_WORDS.has(word) ? word : word.replace(/^(\(?)([a-z])/, (_, open: string, letter: string) => open + letter.toUpperCase())).join(" ");

function decode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * A readable name for an imported source. Its identity spells out the edition, book, record type and
 * record, then the part of the record ("2024|xphb|spell|hold%20person/entries/…"). Local links have none.
 */
export function describeSource({ candidateId }: Pick<EffectSource, "candidateId">): { name: string; detail: string } | undefined {
  const [, book, type, ...record] = candidateId.split("|");
  const last = record.pop();
  if (!book || !last) return undefined;
  const [name, part, base] = last.split("/");
  // A magic variant's specific item carries its base item's whole identity.
  const specific = part === "specific" && base ? decode(decode(base).split("|").at(-1)!) : "";
  const owner = type.endsWith("classfeature") ? decode(record[0] ?? "") : "";
  return {
    name: titleCase(decode(name)),
    detail: [titleCase(specific || owner), book.toUpperCase()].filter(Boolean).join(" · "),
  };
}
