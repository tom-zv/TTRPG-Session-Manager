import type { PcAbility, PcBuild, PcCalculatedSheet, PcClass, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import { rollNumber, type RollReason } from "shared/domain/dnd5e/rollNumbers.js";
import { castingItemReaches } from "./pcCastingItems.js";
import { classCasting } from "./pcClassRules.js";

export type DcNumbers = Pick<PcCalculatedSheet, "abilities" | "proficiency" | "itemModifiers"> & Partial<Pick<PcCalculatedSheet, "rolls">>;
interface DcSource {
  ability?: PcAbility;
  caster?: PcClass;
  override?: number;
  adjustment?: number;
  spell?: boolean;
  monk?: boolean;
}

/** Which item rows speak to this caster is separate from eligibility to wear the item. */
export function pcDc({ abilities, proficiency, itemModifiers, rolls = [] }: DcNumbers, { ability, caster, override, adjustment = 0, spell, monk }: DcSource) {
  const items: RollReason[] = itemModifiers.flatMap(({ effect, castingItem, item, itemId, featureId }) =>
    effect.kind === "add" && effect.to === "dc" && castingItemReaches(castingItem, caster)
      ? [{ source: item, id: featureId ? `feature:${featureId}` : itemId ? `item:#${itemId}` : `item:${item.trim().toLowerCase()}`, rows: [effect] }] : []);
  const purpose = spell ? caster?.origin.name === "Druid" ? "druid" : "spell" : undefined;
  const base = override ?? 8 + proficiency + (ability ? abilities[ability].modifier : 0) + adjustment;
  return rollNumber(base, { to: "dc", ability, purpose, monk, typed: override !== undefined },
    [...items, ...rolls], of => of === "proficiency" ? proficiency : of === "classLevel" ? caster?.level ?? 0 : abilities[of].modifier);
}

/** A spell override belongs to that spell alone. A list or companion never borrows its first spell's number. */
export function sourceDc(build: PcBuild, numbers: DcNumbers, source: PcSpellSource, fallback?: PcAbility) {
  const caster = build.classes.find(entry => entry.id === source.classId);
  const ability = source.ability ?? (caster && classCasting(caster).ability) ?? fallback;
  if (!ability && source.dcOverride === undefined) return;
  return pcDc(numbers, { ability, caster, override: source.dcOverride, spell: true });
}

export function classDc(build: PcBuild, numbers: DcNumbers, caster: PcClass | undefined, ability: PcAbility) {
  const own = caster && build.spellSources.find(source => source.classId === caster.id && !source.featureId);
  return pcDc(numbers, { ability: own?.ability ?? ability, caster, override: own?.dcOverride, spell: true }).total;
}
