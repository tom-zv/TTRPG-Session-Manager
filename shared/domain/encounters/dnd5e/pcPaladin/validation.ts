import type { WriteIssue } from "../../../writeValidation.js";
import { EBON_RUNES, PALADIN_ELEMENTS, STEED_TYPES, type PaladinAction } from "shared/DTO/pcSheets/paladin.js";

type Check = (value: unknown, path: string) => WriteIssue | undefined;
interface Checks {
  object: (shape: Record<string, Check>) => Check;
  taggedVariant: (key: string, variants: Record<string, Check>) => Check;
  choices: (...allowed: (string | number | boolean | null)[]) => Check;
  integer: (min?: number, max?: number) => Check;
  list: (check: Check, max?: number, min?: number) => Check;
  label: Check;
  id: Check;
  payment: Check;
  artificer: Check;
}

/** Use the sheet's strict tagged objects, bounded integers and labels at the existing command boundary. */
export function paladinActionCheck({ object, taggedVariant, choices, integer, list, label, id, payment, artificer }: Checks): Check {
  const action = (kind: PaladinAction["kind"], fields: Record<string, Check> = {}) => object({ kind: choices(kind), ...fields });
  const cast = object({ sourceId: id, spellId: id, payment, artificer });
  return taggedVariant("kind", {
    prepare: action("prepare", { outgoing: id, spellId: integer(1) }),
    blessed: action("blessed", { outgoing: id, spellId: integer(1) }),
    arcane: action("arcane", { outgoing: id, spellId: integer(1) }),
    mastery: action("mastery", { weapons: list(label, 2, 2) }),
    inscribe: action("inscribe", { rune: choices(...EBON_RUNES), weapon: label }),
    element: action("element", { element: choices(...PALADIN_ELEMENTS) }),
    summon: action("summon", { cast, form: label, type: choices(...STEED_TYPES) }),
    steedHp: action("steedHp", { amount: integer(1), change: choices("damage", "heal", "die") }),
    steedCounter: action("steedCounter", { counter: choices("hitDie", "ability"), change: choices("spend", "restore") }),
    riderDied: action("riderDied"),
  } satisfies Record<PaladinAction["kind"], Check>);
}
