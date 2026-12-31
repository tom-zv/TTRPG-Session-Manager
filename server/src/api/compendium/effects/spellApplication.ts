import type { AppliedFrom } from "shared/DTO/effects/library.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import type { UseRules } from "shared/domain/dnd5e/useRules.js";
import type { SpellRider, UseOwner } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { spellKey } from "shared/domain/dnd5e/spell.js";
import { effectOf, effectSource, spellUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";

/** What the effect engine itself works out for a spell, while nobody has edited that spell. */
const RIDERS: ReadonlyMap<string, SpellRider> = new Map([
  ["Blade Ward", "bladeWard"], ["Chill Touch", "chillTouch"], ["Vicious Mockery", "viciousMockery"], ["Guiding Bolt", "guidingBolt"],
  ["Shocking Grasp", "shockingGrasp"], ["Arms of Hadar", "armsOfHadar"], ["Hex", "hex"], ["Death Ward", "deathWard"],
].map(([name, rider]) => [spellKey(name, "XPHB"), rider as SpellRider]));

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
  const rider = owner.kind === "spell" && owner.origin === "imported" ? RIDERS.get(spellKey(owner.name, owner.source)) : undefined;
  const part = effect?.variants?.find(({ key }) => key === variant);
  return preset && {
    preset, origin: originOf(owner),
    ...(part && { part: { key: part.key, name: part.name } }),
    ...(rider && { cast: { name: rider, printing: "revised" } }),
  };
}

/** The same for a spell applied by hand. */
export function spellApplication(spell: Spell, { castLevel, variant, byCreature }: { castLevel?: number; variant?: string; byCreature?: true }) {
  const { owner, rules } = spellUse(spell, castLevel);
  return ownApplication({ owner, effect: effectSource({ owner, rules, byCreature }).effect }, variant);
}
