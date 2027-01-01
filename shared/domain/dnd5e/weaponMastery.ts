import type { ItemUse } from "./itemUse.js";
import type { LastingEffect, UseResult, UseTest } from "./useRules.js";

const afterHit = (name: string, note: string, effect: LastingEffect, test: UseTest | null = null): ItemUse => ({
  key: `mastery-${name.toLowerCase()}`, name, note, effect,
  steps: [{ targets: { who: "creatures", count: { base: 1 } }, test, results: [{ on: test ? "landed" : "always", kind: "effect" } satisfies UseResult] }],
});
const remind = (text: string): LastingEffect["reminders"] => [{ context: "active", text }];

/**
 * The mastery properties that leave something on a creature, by the name a weapon prints. Any weapon with one offers it to
 * whoever has the mastery of that kind of weapon (`itemUses`), which is also where the DC of Topple comes from.
 */
export const MASTERY_USES: ReadonlyMap<string, ItemUse> = new Map([
  afterHit("Sap", "After a hit with this weapon.",
    { duration: { kind: "nextTurn", anchor: "source", boundary: "start" }, reminders: remind("Disadvantage on its next attack roll. Remove once that roll is made.") }),
  afterHit("Slow", "After a hit with this weapon that deals damage.",
    { duration: { kind: "nextTurn", anchor: "source", boundary: "start" }, changes: [{ kind: "add", to: "speed", amount: -10 }] }),
  afterHit("Topple", "After a hit with this weapon.",
    { duration: { kind: "manual" }, conditions: [{ name: "prone" }], reminders: remind("Clear on standing.") }, { kind: "save", ability: "con" }),
  afterHit("Vex", "After a hit with this weapon that deals damage.",
    { duration: { kind: "nextTurn", anchor: "source", boundary: "end" }, reminders: remind("The attacker has Advantage on their next attack roll against this creature. Remove once that roll is made.") }),
].map(use => [use.name, use]));

/** Masteries that share their printed name with a different effect. */
export const MASTERY_IDENTITIES: ReadonlyMap<string, string> = new Map([["mastery-slow", "mastery:slow"]]);
