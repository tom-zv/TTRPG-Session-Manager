import { dice, option, pick, type MonkKit } from "./kit.js";

/** TCE pp48–49. Only those optional features deliberately acquired, at their own levels. */
export function addOptionalActions({ add, weapons, die, proficiency }: MonkKit) {
  add("fueled", "Turn", "Ki-Fueled Attack", "Bonus action after spending Focus during your action", [
    option("attack", "Make one attack", "Spend at least 1 Focus as part of your action on this turn. No further cost.", {
      pick: pick("Attack with", [...new Set(["Unarmed Strike", ...weapons.map(row => row.name)])]),
      use: use => use.effect("fueled", "Ki-Fueled Attack · " + use.choices[0], "turn"),
    }),
  ]);
  add("quickened", "Recovery", "Quickened Healing", "Action", [
    option("heal", "Heal myself", "Regain HP equal to one Martial Arts die plus your Proficiency Bonus.", {
      focus: 2, roll: dice(die, 1, proficiency, "Healing"), use: use => use.heal(use.roll),
    }),
  ]);
  add("aim", "Turn", "Focused Aim", "After an attack roll misses", [1, 2, 3].map(focus =>
    option(String(focus), `Add +${focus * 2}`, `Increase that roll by ${focus * 2}, possibly changing it to a hit.`, { focus })));
}
