import type { EffectRef } from "shared/DTO/effects/library.js";
import type { CastSpell, SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { spellEffectPreset } from "shared/domain/dnd5e/spellEffect.js";

/** What the effect engine itself works out for a spell, while nobody has edited that spell. */
const RIDERS: ReadonlyMap<string, SpellRider> = new Map([
  ["Blade Ward", "bladeWard"], ["Chill Touch", "chillTouch"], ["Vicious Mockery", "viciousMockery"], ["Guiding Bolt", "guidingBolt"],
  ["Shocking Grasp", "shockingGrasp"], ["Arms of Hadar", "armsOfHadar"], ["Hex", "hex"], ["Death Ward", "deathWard"],
].map(([name, rider]) => [spellKey(name, "XPHB"), rider as SpellRider]));

export type Application = Pick<Extract<EffectChange, { type: "apply" }>, "preset" | "origin" | "cast" | "part" | "variantKey">;

/** What a spell puts on the board, by a use or by hand alike. Nothing when it leaves no effect or has no such variant. */
export function spellApplication(spell: CastSpell, cast: { castLevel?: number; variant?: string }): Application & { origin: EffectRef } | undefined {
  const preset = spellEffectPreset(spell, cast);
  const rider = spell.origin === "imported" ? RIDERS.get(spellKey(spell.name, spell.source)) : undefined;
  const part = spell.cast.effect?.variants?.find(({ key }) => key === cast.variant);
  return preset && {
    preset, origin: { kind: "spell", id: spell.id, revision: spell.revision },
    ...(part && { part: { key: part.key, name: part.name } }),
    ...(rider && { cast: { name: rider, printing: "revised" } }),
  };
}
