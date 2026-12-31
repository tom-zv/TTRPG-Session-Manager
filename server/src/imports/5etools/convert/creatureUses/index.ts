import type { ActionUse } from "shared/domain/dnd5e/actionUse.js";
import { TRAIT_SECTION } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { DnD5eEntityWriteDB } from "../../../../api/compendium/entities/dnd5e/types.js";
import { monstersAtoC } from "./monstersAtoC.js";
import { monstersDtoG } from "./monstersDtoG.js";
import { monstersHtoP } from "./monstersHtoP.js";
import { monstersQtoZ } from "./monstersQtoZ.js";
import { summoned } from "./summoned.js";
import type { CreatureUses } from "./shared.js";

/**
 * What the actions and traits of the books' creatures leave, reviewed row by row, in the format every use has. A row that
 * is not here leaves nothing. The texts are our own short words for what the steps cannot say.
 */
export const CREATURE_USES: CreatureUses = { ...summoned, ...monstersAtoC, ...monstersDtoG, ...monstersHtoP, ...monstersQtoZ };

const usesOf = (name: string, source: string | undefined): Readonly<Record<string, ActionUse>> => {
  const key = `${name}|${source}`.toLowerCase();
  return Object.hasOwn(CREATURE_USES, key) ? CREATURE_USES[key] : {};
};

/** The creature with what each of its rows leaves. */
export function withCreatureUses<T extends Pick<DnD5eEntityWriteDB, "name" | "traits" | "actions">>(entity: T, source: string | undefined): T {
  const uses = usesOf(entity.name, source);
  const given = <T extends { name: string }>(row: T, section: string): T => {
    const key = `${section}/${row.name}`;
    return Object.hasOwn(uses, key) ? { ...row, use_rules: structuredClone(uses[key]) } : row;
  };
  return { ...entity, traits: entity.traits?.map(row => given(row, TRAIT_SECTION)), actions: entity.actions?.map(row => given(row, row.action_type)) };
}
