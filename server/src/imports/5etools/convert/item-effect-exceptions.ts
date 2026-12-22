import type { ItemEffect } from "shared/domain/dnd5e/item.js";

// Key specifics by their originating family, so a base weapon's name or a reprint cannot opt in.
type Passive = Exclude<ItemEffect, { kind: "spell" }>;
type Review = (effect: Passive) => Passive | undefined;
const omit = (...kinds: Passive["kind"][]): Review => effect => kinds.includes(effect.kind) ? undefined : effect;
const omitDefense = (mode: Extract<Passive, { kind: "defense" }>["mode"]): Review =>
  effect => effect.kind === "defense" && effect.mode === mode ? undefined : effect;

// Storm Avatar's immunities last one minute. The higher tiers replace dormant Strength.
const stormgirdle = (strength: number): Review => effect =>
  effect.kind === "abilityScore" && effect.ability === "str" ? { ...effect, value: strength } : omitDefense("immune")(effect);

export const reviewedPassives = new Map<string, Review>([
  ["named:stormgirdle (dormant)|egw", stormgirdle(21)],
  ["named:stormgirdle (awakened)|egw", stormgirdle(23)],
  ["named:stormgirdle (exalted)|egw", stormgirdle(25)],
  ["named:netherese ring of protection|pabtso", effect =>
    effect.kind === "saves" ? { ...effect, bonus: 1 } : effect], // +4 only against dropping or disarm
  ["named:staff of the spirit aegis|aud", effect =>
    effect.kind === "defense" && effect.mode === "resist" && effect.value !== "necrotic" ? undefined : effect], // Unholy Protection
  ["named:leather golem armor|llk", omit("saves")], // magic only
  ["named:statuette of saint markovia|cos", omit("saves")], // good carriers
  ["named:rod of alertness|xdmg", omit("saves")], // inside activated aura
  ["named:armor of invulnerability|xdmg", omitDefense("immune")], // Metal Shell action
  ["named:baba yaga's mortar and pestle|tce", omit("attack")], // extended pestle only
  ["named:banner of the krig rune|skt", omit("attack", "defense")], // transferred ward or activated aura
  ["named:blood spear|cos", omit("attack")], // Kavan's chosen wielder
  ["named:bloodrage greataxe|bmt", omit("attack")], // half HP or less
  ["named:book of exalted deeds|xdmg", omit("abilityScore")], // permanent after study
  ["named:deck of many more things|bmt", omit("defense")], // drawn card
  ["named:deck of wonder|bmt", omit("attack", "saves", "defense")], // drawn card
  ["named:donjon's sundering sphere|bmt", omit("attack")], // fused weapon
  ["named:elemental essence shard (earth)|tce", omit("defense")], // choose one after Metamagic
  ["named:gauntlets of rage|coa", omit("defense")], // furious
  ["named:ghost step tattoo|tce", omit("defense")], // incorporeal
  ["named:glowrune pigment|bgg", omit("defense")], // painted target
  ["named:hammer of runic focus|bmt", omit("attack")], // inside activated rune
  ["named:maddgoth's helm|wdmm", omit("defense")], // castle grounds
  ["named:moon card|bmt", omit("defense")], // one-minute transformation
  ["named:muroosa balm|egw", omit("defense")], // one hour per application
  ["named:nightbringer|mcv2dc", omit("defense")], // evil alignment and one chosen damage type
  ["named:niko's mace|uthftlh", omit("attack")], // summoned celestial's spell attacks
  ["named:nimbus coronet|bgg", omit("defense")], // cloud form
  ["named:platinum scarf|ftd", omit("armorClass", "defense")], // temporary shield's wielder
  ["named:ring of red fury|crcotn", omit("defense")], // Ruidium Rage
  ["named:shield of the uven rune|wdmm", omit("attack")], // transferred weapon
  ["named:teeth of dahlver-nar|tce", omit("armorClass", "defense")], // particular implanted tooth
  ["named:the infernal machine of lum the mad|imr", omit("attack", "defense")], // individual rolls
  ["named:warrior's passkey|bmt", omit("attack")], // transformed longsword
  ["named:wyrmreaver gauntlets|bgg", omit("defense")], // choose one after resting
  ["family:glimmering moonbow|bmt", omit("defense")], // semi-incorporeal
  ["family:hammer of thunderbolts|xdmg", omit("abilityScore")], // increases another item's bestowed score
]);

for (const tier of ["dormant", "awakened", "exalted"]) {
  // Transformed melee attacks and dagger form only (the dormant key has no dagger form).
  reviewedPassives.set(`named:hide of the feral guardian (${tier})|egw`, omit("attack"));
  reviewedPassives.set(`named:infiltrator's key (${tier})|egw`, omit("attack"));
}
