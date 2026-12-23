import type { PcCatalogSpellcasting } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { pcAwaitsAbility } from "shared/domain/encounters/dnd5e/pcPoolRules.js";
import { formatFactor } from "../../options/editor/model/fractions.js";

type Scaling = NonNullable<PcPoolDefinition["scaling"]>;

/** What a pool's maximum follows: "Runeguard level × 2", "Proficiency bonus, at least 1". */
export function scalingText(scaling: Scaling, classes: readonly Pick<PcClass, "id" | "origin">[]): string {
  if (pcAwaitsAbility(scaling)) return "Follows an ability not chosen yet";
  if (scaling.kind === "fixed") return `Always ${scaling.amount}`;
  const base = {
    classLevel: `${classes.find(entry => entry.id === scaling.classId)?.origin.name ?? "Class"} level`,
    characterLevel: "Character level",
    proficiency: "Proficiency bonus",
  }[scaling.by];
  if (scaling.kind === "table") {
    const limitless = scaling.unlimitedFrom === undefined ? "" : `, unlimited from level ${scaling.unlimitedFrom}`;
    if (!scaling.sharers?.length) return `${base} table${limitless}`;
    const names = [scaling.classId, ...scaling.sharers.map(row => row.classId)].map(id => classes.find(entry => entry.id === id)?.origin.name ?? "Class");
    return `${new Intl.ListFormat("en").format(names)} share it, the larger table counts`;
  }
  const { factor, plus = 0, ability, abilityTimes, minimum } = scaling;
  return [
    factor === 0 ? "" : factor === 1 ? base : `${base} × ${formatFactor(factor)}`,
    plus === 0 && (factor !== 0 || ability) ? "" : `${plus < 0 ? "−" : factor === 0 ? "" : "+"} ${Math.abs(plus)}`.trim(),
    ability ? `${factor === 0 && plus === 0 ? "" : "+ "}${abilityTimes ? `${abilityTimes} × ` : ""}${ability.toUpperCase()} modifier` : "",
  ].filter(Boolean).join(" ") + (minimum ? `, at least ${minimum}` : "");
}

const PROGRESSIONS: Record<PcCatalogSpellcasting["progression"], string> = {
  full: "Full caster", half: "Half caster", third: "Third caster", pact: "Pact Magic", custom: "Own slot table", none: "Casts without slots",
};

/** "Half caster · WIS · prepares spells", or that the rules have no spellcasting. */
export function castingText(casting: PcCatalogSpellcasting | undefined): string {
  if (!casting) return "No spellcasting";
  return [
    PROGRESSIONS[casting.progression], casting.ability?.toUpperCase(),
    casting.preparation === "none" ? undefined : casting.preparation === "known" ? "knows spells" : "prepares spells",
  ].filter(Boolean).join(" · ");
}
