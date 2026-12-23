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

// PHB p. 51: at 18 the bard takes two more spells from any class, of a level they can cast, or cantrips. Upstream
// leaves that filter empty where levels 10 and 14 name theirs.
const MAGICAL_SECRETS_18 = JSON.stringify([{ choose: "" }, { choose: "" }]);

// PHB p. 170: one cantrip that requires an attack roll, from the chosen class's list. Read from the pinned spell
// files at level 0 with `spellAttack`, on that class's lists (spell source lookup). A name is left out when any
// printing of it asks for a save instead (Poison Spray), since a name filter cannot tell printings apart. The Cleric
// list has no such cantrip, so that package stays a typed answer.
const SPELL_SNIPER_CANTRIPS: Record<string, string[]> = {
  Bard: ["Starry Wisp"],
  Druid: ["Magic Stone", "Primal Savagery", "Produce Flame", "Starry Wisp", "Thorn Whip", "Wrath"],
  Sorcerer: ["Booming Blade", "Chill Touch", "Fire Bolt", "Green-Flame Blade", "Ray of Frost", "Shocking Grasp", "Sorcerous Burst"],
  Warlock: ["Booming Blade", "Chill Touch", "Eldritch Blast", "Green-Flame Blade", "Magic Stone"],
  Wizard: ["Booming Blade", "Chill Touch", "Fire Bolt", "Green-Flame Blade", "Ray of Frost", "Shocking Grasp"],
};

/** Filters for reviewed spell prompts whose upstream expression cannot say what the book prints. */
export function reviewedSpellFilter(
  key: string, mode: PcCatalogSuggestion["mode"], atLevel: string, expression: unknown, unlock: unknown,
): PcCatalogSpellFilter | undefined {
  if (mode !== "known" || typeof expression !== "string") return undefined;
  if (key === "class:bard|phb" && atLevel === "18" && expression === "" && JSON.stringify(unlock) === MAGICAL_SECRETS_18) {
    return { levels: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] };
  }
  if (key === "feat:spell sniper|phb" && atLevel === "_") {
    const list = /^level=0\|class=([A-Za-z]+)\|spell attack=m;r;o$/.exec(expression)?.[1];
    const names = list && SPELL_SNIPER_CANTRIPS[list];
    if (names) return { levels: [0], names };
  }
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
