import { DAMAGE_TYPES } from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { PcCatalogSpellFilter, PcCatalogSpellGrant, PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import type { SpellPaymentRule, SpellPayment } from "./spellPayments.js";
import { isRecord } from "./primitives.js";

type Daily = NonNullable<PcCatalogSpellGrant["daily"]>;
interface SpellEntry {
  value: string | Record<string, unknown>;
  path: string;
  daily?: Daily;
  payment?: SpellPayment;
}

function dailyAllowance(key: string): Daily | undefined {
  const match = /^([1-9]\d{0,2})(e?)$/.exec(key);
  if (!match || Number(match[1]) > PC_CATALOG_LIMITS.entries) return undefined;
  return { uses: Number(match[1]), per: match[2] ? "spell" : "group", recovery: "long" };
}

/** Keep the original path for answer keys, and the allowance on every leaf of its bucket. */
export function* spellEntries(
  value: unknown, unsupported: (message: string) => void, rule?: SpellPaymentRule, path = "", daily?: Daily,
): Generator<SpellEntry> {
  if (rule && !rule.bucket) {
    for (const [index, spell] of rule.spells.entries()) yield { value: spell, path: `-${index + 1}`, payment: rule };
  } else if (typeof value === "string" || (isRecord(value) && ("choose" in value || "all" in value))) {
    yield { value, path, daily };
  } else if (Array.isArray(value)) {
    for (const [index, child] of value.entries()) yield* spellEntries(child, unsupported, undefined, `${path}-${index + 1}`, daily);
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (rule && key === rule.bucket) {
        if (!rule.mergePrepared) {
          const prefix = `-${key}${rule.quantity ? `-${rule.quantity}` : ""}`;
          for (const [index, spell] of rule.spells.entries()) {
            yield { value: spell, path: `${prefix}-${index + 1}`, payment: rule };
          }
        }
        continue;
      }
      if (key === "rest" || key === "resource" || key === "ritual") {
        unsupported(`Unsupported spell payment: ${key}.`);
        continue;
      }
      if (key !== "daily") {
        yield* spellEntries(child, unsupported, undefined, `${path}-${key}`, daily);
        continue;
      }
      if (daily || !isRecord(child)) {
        unsupported("Invalid daily spell allowance.");
        continue;
      }
      for (const [quantity, spells] of Object.entries(child)) {
        const allowance = dailyAllowance(quantity);
        if (!allowance) {
          unsupported("Unsupported daily spell allowance.");
          continue;
        }
        yield* spellEntries(spells, unsupported, undefined, `${path}-daily-${quantity}`, allowance);
      }
    }
  }
}

const INITIATE_LISTS = new Map([
  ["feat:magic initiate; cleric|xphb", "cleric"],
  ["feat:magic initiate; druid|xphb", "druid"],
  ["feat:magic initiate; wizard|xphb", "wizard"],
]);

/** The reviewed permission belongs only to the variant's level-one pick. */
export function initiateWithSlot(
  key: string, mode: PcCatalogSuggestion["mode"], filter: PcCatalogSpellFilter, count: number, daily: Daily,
): boolean {
  return mode === "innate" && count === 1 && daily.uses === 1 && daily.per === "group"
    && filter.levels?.length === 1 && filter.levels[0] === 1
    && filter.classes?.length === 1 && filter.classes[0].toLowerCase() === INITIATE_LISTS.get(key);
}

export const SCHOOL_CODES = new Map<string, NonNullable<PcCatalogSpellFilter["schools"]>[number]>([
  ["A", "abjuration"], ["C", "conjuration"], ["D", "divination"], ["E", "enchantment"],
  ["V", "evocation"], ["I", "illusion"], ["N", "necromancy"], ["T", "transmutation"],
]);

/** Only these two reviewed prompts leave one condition for the player to verify. */
export function invocationCondition(key: string, expression: string): string | undefined {
  if (key === "optionalFeature:eldritch spear|xphb"
    && expression === `level=0|class=Warlock|damage type=${DAMAGE_TYPES.join(";")}|range=point`) return "range of 10+ feet";
  if (key === "optionalFeature:repelling blast|xphb"
    && expression === "level=0|class=Warlock|spell attack=m;r;o") return "requires an attack roll";
}
