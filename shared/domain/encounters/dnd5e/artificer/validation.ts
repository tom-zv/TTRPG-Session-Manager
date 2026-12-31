import type { WriteIssue } from "shared/domain/writeValidation.js";
import { ELIXIRS, MODIFICATIONS, type ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import { ARTISAN_TOOLS } from "../pcTools.js";
import { TINKER_ITEMS } from "./rules.js";

type Check = (value: unknown, path: string) => WriteIssue | undefined;

/** Use the sheet's closed command grammar. Prices, grants, rarity and hit point maxima never come from the request. */
export function artificerActionCheck({
  object, choices, optional, integer, list, taggedVariant, rowId, id, slotPoolId: slot, catalogId, label, confirmed: yes,
}: {
  object: (shape: Record<string, Check>) => Check;
  choices: (...values: (string | number | boolean | null)[]) => Check;
  optional: (check: Check) => Check;
  integer: (min?: number, max?: number) => Check;
  list: (check: Check, max?: number, min?: number) => Check;
  taggedVariant: (key: string, variants: Record<ArtificerAction["type"], Check>) => Check;
  rowId: Check; id: Check; slotPoolId: Check; catalogId: Check; label: Check; confirmed: Check;
}): Check {
  const action = (type: ArtificerAction["type"], shape: Record<string, Check> = {}) => object({ type: choices(type), ...shape });
  return taggedVariant("type", {
    sharpener: action("sharpener", { rowId }),
    repel: action("repel", { rowId }),
    dazzle: action("dazzle", { rowId }),
    guardianPull: action("guardianPull"),
    shapeTool: action("shapeTool", { rowId, form: choices(...ARTISAN_TOOLS) }),
    borrowCantrip: action("borrowCantrip", { rowId, spellId: catalogId }),
    tinker: action("tinker", { item: choices(...TINKER_ITEMS), tools: yes }),
    replicate: action("replicate", { plan: label, itemId: catalogId, tools: yes, attune: optional(yes), prerequisiteMet: optional(yes) }),
    transmute: action("transmute", { rowId, plan: label, itemId: catalogId }),
    charge: action("charge", { rowId, slot }),
    drain: action("drain", { rowId }),
    refuel: action("refuel", { rowId, slot }),
    cheatDeath: action("cheatDeath", { rows: list(rowId, 7, 1), notKilled: yes }),
    death: action("death", { expiry: list(object({ rowId, days: integer(1, 4) }), 7) }),
    day: action("day"),
    store: action("store", { rowId, spellId: catalogId }),
    useStored: action("useStored"),
    prepare: action("prepare", { changes: list(object({ from: id, spellId: catalogId }), 15, 1) }),
    swapCantrip: action("swapCantrip", { from: id, spellId: catalogId }),
    elixir: action("elixir", { tools: yes, effect: choices(...ELIXIRS), slot: optional(slot), roll: optional(integer(1, 6)) }),
    drink: action("drink", { rowId, self: optional(yes), healing: optional(integer(1, 32)) }),
    armor: action("armor", { rowId, tools: yes }),
    firearm: action("firearm", { rowId, tools: yes }),
    armorAbility: action("armorAbility", { ability: choices("best", "usual", "int") }),
    maps: action("maps", { holders: list(label, 11, 2), tools: yes }),
    createCompanion: action("createCompanion", {
      kind: choices("defender", "companion", "cannon"), tools: yes, slot: optional(slot),
      modifications: optional(list(choices(...MODIFICATIONS), 3)), size: optional(choices("Small", "Tiny")),
      carried: optional(choices(true, false)), twin: optional(yes), secondSlot: optional(slot),
      secondSize: optional(choices("Small", "Tiny")), secondCarried: optional(choices(true, false)),
    }),
    companion: action("companion", {
      index: integer(0, 3), operation: choices("damage", "heal", "lightning", "repair", "repairOther", "repairServant", "dismiss", "detonate", "transfer", "revive", "hitDie"),
      amount: optional(integer(1)), slot: optional(slot), withinHour: optional(yes),
    }),
    craft: action("craft", { itemId: optional(catalogId), scroll: optional(id), assistants: integer(0, 20), tools: yes, materials: yes,
      useBase: optional(rowId), tool: label }),
    work: action("work", { hours: integer(1, 10000), materials: yes }),
    abandon: action("abandon"),
  });
}
