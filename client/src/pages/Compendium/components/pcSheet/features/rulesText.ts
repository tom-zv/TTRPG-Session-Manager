import type { PcCatalogSpellcasting } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { pcAwaitsAbility } from "shared/domain/encounters/dnd5e/pcPoolRules.js";
import { formatFactor } from "../../options/editor/model/fractions.js";

type Scaling = NonNullable<PcPoolDefinition["scaling"]>;

/** Ranges show the total bonus at a level, so successive increases cannot be mistaken for separate additions. */
export function classBonusText(table: readonly number[]): string {
  const ranges: string[] = [];
  for (let start = 0; start < table.length;) {
    const amount = table[start];
    let end = start + 1;
    while (end < table.length && table[end] === amount) end++;
    const levels = end === table.length ? `level ${start + 1}+` : end === start + 1 ? `level ${end}` : `levels ${start + 1}–${end}`;
    if (amount) ranges.push(`${amount} at class ${levels}`);
    start = end;
  }
  return ranges.length ? `plus ${ranges.join(", ")}` : "";
}

/** What a pool's maximum follows: "Runeguard level × 2", "Proficiency bonus, at least 1". */
export function scalingText(scaling: Scaling, classes: readonly Pick<PcClass, "id" | "origin">[]): string {
  if (pcAwaitsAbility(scaling)) return "Follows an ability not chosen yet";
  const bonus = scaling.bonusByClassLevel && classBonusText(scaling.bonusByClassLevel);
  const suffix = bonus ? `, ${bonus}` : "";
  if (scaling.kind === "fixed") return bonus ? `${scaling.amount}${suffix}` : `Always ${scaling.amount}`;
  const base = {
    classLevel: `${classes.find(entry => entry.id === scaling.classId)?.origin.name ?? "Class"} level`,
    characterLevel: "Character level",
    proficiency: "Proficiency bonus",
  }[scaling.by];
  if (scaling.kind === "table") {
    const limitless = scaling.unlimitedFrom === undefined ? "" : `, unlimited from level ${scaling.unlimitedFrom}`;
    if (!scaling.sharers?.length) return `${base} table${limitless}${suffix}`;
    const names = [scaling.classId, ...scaling.sharers.map(row => row.classId)].map(id => classes.find(entry => entry.id === id)?.origin.name ?? "Class");
    return `${new Intl.ListFormat("en").format(names)} share it, the larger table counts${suffix}`;
  }
  const { factor, plus = 0, ability, abilityTimes, minimum } = scaling;
  return [
    factor === 0 ? "" : factor === 1 ? base : `${base} × ${formatFactor(factor)}`,
    plus === 0 && (factor !== 0 || ability) ? "" : `${plus < 0 ? "−" : factor === 0 ? "" : "+"} ${Math.abs(plus)}`.trim(),
    ability ? `${factor === 0 && plus === 0 ? "" : "+ "}${abilityTimes ? `${abilityTimes} × ` : ""}${ability.toUpperCase()} modifier` : "",
  ].filter(Boolean).join(" ") + (minimum ? `, at least ${minimum}` : "") + suffix;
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
