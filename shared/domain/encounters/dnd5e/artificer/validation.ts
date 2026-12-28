import type { WriteIssue } from "shared/domain/writeValidation.js";
import { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";
import { CANNON_MODES, ELIXIRS, MODIFICATIONS, ROLL_BENEFITS, ROLL_EFFECTS, type ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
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
  const cast = object({ focus: label, conduit: optional(yes) });
  const tempHp = optional(choices("keep", "replace"));
  return taggedVariant("type", {
    sharpener: action("sharpener", { rowId, failedConcentration: yes }),
    repel: action("repel", { rowId, hit: yes, target: label, distance: integer(1, 15) }),
    dazzle: action("dazzle", { rowId, hit: yes, target: label, save: optional(integer(-100, 1000)) }),
    dazzlingLight: action("dazzlingLight", { rowId, lit: choices(true, false) }),
    windingPath: action("windingPath", { rowId, occupiedThisTurn: yes, distance: integer(1, 15) }),
    shapeTool: action("shapeTool", { rowId, form: choices(...ARTISAN_TOOLS) }),
    borrowCantrip: action("borrowCantrip", { rowId, spellId: catalogId }),
    toolTime: action("toolTime", { rowId, hours: integer(1, 8) }),
    tinker: action("tinker", { item: choices(...TINKER_ITEMS), tools: yes }),
    replicate: action("replicate", { plan: label, itemId: catalogId, tools: yes, attune: optional(yes), prerequisiteMet: optional(yes) }),
    transmute: action("transmute", { rowId, plan: label, itemId: catalogId }),
    charge: action("charge", { rowId, slot }),
    drain: action("drain", { rowId }),
    refuel: action("refuel", { rowId, slot }),
    cheatDeath: action("cheatDeath", { rows: list(rowId, 7, 1), notKilled: yes }),
    death: action("death", { expiry: list(object({ rowId, days: integer(1, 4) }), 7) }),
    day: action("day"),
    bonus: action("bonus", { benefit: choices(...ROLL_BENEFITS), roll: integer(-100, 1000), dice: optional(integer(1, 16)),
      effect: optional(choices(...ROLL_EFFECTS)), ownTurn: optional(yes), within120: optional(yes) }),
    flash: action("flash", { roll: integer(-100, 1000), target: label, teleport: optional(label) }),
    store: action("store", { rowId, spellId: catalogId }),
    useStored: action("useStored"),
    nextTurn: action("nextTurn"),
    prepare: action("prepare", { changes: list(object({ from: id, spellId: catalogId }), 15, 1) }),
    swapCantrip: action("swapCantrip", { from: id, spellId: catalogId }),
    elixir: action("elixir", { tools: yes, effect: choices(...ELIXIRS), slot: optional(slot), roll: optional(integer(1, 6)) }),
    drink: action("drink", { rowId, self: optional(yes), healing: optional(integer(1, 32)) }),
    armor: action("armor", { rowId, tools: yes }),
    firearm: action("firearm", { rowId, tools: yes }),
    defensiveField: action("defensiveField", { tempHp }),
    armorPower: action("armorPower", { model: choices("Dreadnaught", "Infiltrator"), size: optional(choices("Large", "Huge", "unchanged")) }),
    armorAbility: action("armorAbility", { ability: choices("best", "usual", "int") }),
    demolish: action("demolish", { target: label, size: choices(...BUILT_IN_VOCABULARY.creatureSize),
      direction: choices("push", "pull"), distance: integer(1, 10) }),
    guardianPull: action("guardianPull", { target: label, inRange: yes, save: optional(integer(-100, 1000)),
      distance: optional(integer(0, 25)), within5: optional(yes) }),
    armorHit: action("armorHit", { model: choices("Guardian", "Infiltrator"), target: label }),
    endEffect: action("endEffect", { effect: choices(...ELIXIRS, "Giant Stature", "Perfected Flight") }),
    maps: action("maps", { holders: list(label, 11, 2), tools: yes }),
    haven: action("haven", { holder: label, notKilled: yes }),
    portal: action("portal", { holder: optional(label) }),
    createCompanion: action("createCompanion", {
      kind: choices("defender", "companion", "cannon"), tools: yes, slot: optional(slot),
      modifications: optional(list(choices(...MODIFICATIONS), 3)), size: optional(choices("Small", "Tiny")),
      carried: optional(choices(true, false)), twin: optional(yes), secondSlot: optional(slot),
      secondSize: optional(choices("Small", "Tiny")), secondCarried: optional(choices(true, false)),
    }),
    mendCannon: action("mendCannon", { index: integer(0, 3), roll: integer(2, 12), cast }),
    gaunt: action("gaunt", { target: label, startsWithin10: yes, save: integer(-100, 1000) }),
    moist: action("moist", { target: label, hitWithin10: yes }),
    companion: action("companion", {
      index: integer(0, 3), operation: choices("damage", "heal", "lightning", "repair", "repairOther", "repairServant", "dismiss", "detonate", "transfer", "revive", "hitDie", "attack", "rend", "deflect", "channel"),
      amount: optional(integer(1)), slot: optional(slot), withinHour: optional(yes),
    }),
    activate: action("activate", { modes: list(choices(...CANNON_MODES), 2, 1), second: optional(yes),
      protector: optional(list(object({ roll: integer(1, 16), tempHp }), 2, 1)),
      self: optional(object({ cannon: choices(1, 2), tempHp })) }),
    jolt: action("jolt", {
      mode: choices("damage", "healing"), amount: optional(integer(2, 24)),
      target: (value, path) => typeof value === "string" ? label(value, path) : object({ ally: choices("defender", "homunculus") })(value, path),
    }),
    newTurn: action("newTurn", { own: optional(yes) }),
    joltToLife: action("joltToLife", { target: label, cast }),
    craft: action("craft", { itemId: optional(catalogId), scroll: optional(id), assistants: integer(0, 20), tools: yes, materials: yes,
      useBase: optional(rowId), tool: label }),
    work: action("work", { hours: integer(1, 10000), materials: yes }),
    abandon: action("abandon"),
  });
}
