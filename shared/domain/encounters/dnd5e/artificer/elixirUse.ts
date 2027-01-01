import type { Elixir } from "../../../../DTO/pcSheets/artificer.js";
import type { PcInventoryRow, PcSheet } from "../../../../DTO/pcSheets/types.js";
import type { StatChange } from "../../../dnd5e/statChange.js";
import type { ItemUse } from "../../../dnd5e/itemUse.js";
import type { LastingEffect, UseResult } from "../../../dnd5e/useRules.js";
import { artificerOf, elixirDice } from "./rules.js";

function doneBy(effect: Elixir, level: number, int: number): { result: UseResult; left?: LastingEffect } {
  const tier = elixirDice(level) - 2;
  const leaves = (minutes: number, does: string | StatChange[]) => ({ result: { on: "always", kind: "effect" } as const,
    left: { duration: { kind: "minutes", count: minutes, anchor: "source", boundary: "start" },
      ...(typeof does === "string" ? { reminders: [{ context: "active", text: does }] } : { changes: does }) } satisfies LastingEffect });
  switch (effect) {
    case "Healing": return { result: { on: "always", kind: "heal", amount: { dice: { base: tier + 2, sides: 8 }, ...(int > 0 && { flat: { base: int } }) } } };
    case "Swiftness": return leaves(60, [{ kind: "add", to: "speed", amount: 10 + 5 * tier }]);
    case "Resilience": return leaves([10, 60, 480][tier], [{ kind: "add", to: "ac", amount: 1 }]);
    case "Boldness": return leaves([1, 10, 60][tier], [
      { kind: "add", to: "attack", amount: { count: 1, sides: 4 } }, { kind: "add", to: "save", amount: { count: 1, sides: 4 } },
    ]);
    case "Flight": return leaves(10, [{ kind: "gives", to: "speed", mode: "fly", amount: 10 + 10 * tier }]);
  }
}

/** An Experimental Elixir is used as a potion is. No record says what it does, as its strength is that of whoever made it. */
export function elixirUse({ copy }: Pick<PcInventoryRow, "copy">, { build, calculated }: Pick<PcSheet, "build" | "calculated">): ItemUse | undefined {
  const owner = artificerOf(build), vial = copy?.artificer;
  if (!owner?.has("Experimental Elixir") || vial?.kind !== "elixir") return undefined;
  const { result, left } = doneBy(vial.effect, owner.level, calculated.abilities.int.modifier);
  return { key: "drink", name: "Drink", timing: "bonus action", cost: { one: true }, steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null, results: [result] }], ...(left && { effect: left }) };
}
