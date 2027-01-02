import type { AppliedFrom } from "shared/DTO/effects/library.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import type { UseRules } from "shared/domain/dnd5e/useRules.js";
import type { EffectApplication, SpellRider, UseOwner } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { effectOf, effectSource, spellUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";

/** What the effect engine itself works out for a spell, while nobody has edited that spell. */
const RIDERS: ReadonlyMap<string, SpellRider> = new Map([
  ["Blade Ward", "bladeWard"], ["Chill Touch", "chillTouch"], ["Vicious Mockery", "viciousMockery"], ["Guiding Bolt", "guidingBolt"],
  ["Shocking Grasp", "shockingGrasp"], ["Arms of Hadar", "armsOfHadar"], ["Death Ward", "deathWard"],
].map(([name, rider]) => [spellKey(name, "XPHB"), rider as SpellRider]));

/** The spells that can move, in both printings. Hunter's Mark gets its own from the sheet's Cast. */
const MOVING: ReadonlyMap<string, EffectApplication["cast"]> = new Map([[spellKey("Hex", "XPHB"), { name: "hex", printing: "revised" }], [spellKey("Hex", "PHB"), { name: "hex", printing: "older" }]]);

export type Application = Pick<Extract<EffectChange, { type: "apply" }>, "preset" | "origin" | "cast" | "part" | "variantKey">;

export const originOf = (owner: UseOwner): AppliedFrom => {
  switch (owner.kind) {
    case "spell": return { kind: owner.kind, id: owner.id, revision: owner.revision };
    case "feature": case "item": return { kind: owner.kind, id: owner.id, revision: owner.revision, key: owner.key };
    case "creature": return { kind: owner.kind, id: owner.id, key: owner.key };
  }
};

/** What a use of this owner puts on the board. Nothing when it leaves no effect or has no such variant. */
export function ownApplication({ owner, effect }: { owner: UseOwner; effect?: UseRules["effect"] }, variant?: string): Application | undefined {
  const preset = effectOf({ owner, rules: { steps: [], effect } }, variant);
  const printed = owner.kind === "spell" && owner.origin === "imported" ? spellKey(owner.name, owner.source) : "";
  const rider = RIDERS.get(printed), cast = rider ? { name: rider, printing: "revised" as const } : MOVING.get(printed);
  const part = effect?.variants?.find(({ key }) => key === variant);
  return preset && {
    preset, origin: originOf(owner),
    ...(part && { part: { key: part.key, name: part.name } }),
    ...(cast && { cast }),
  };
}

/** The same for a spell applied by hand. */
export function spellApplication(spell: Spell, { castLevel, variant, byCreature }: { castLevel?: number; variant?: string; byCreature?: true }) {
  const { owner, rules } = spellUse(spell, castLevel);
  return ownApplication({ owner, effect: effectSource({ owner, rules, byCreature }).effect }, variant);
}
