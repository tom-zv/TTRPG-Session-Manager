import { dice, option, type MonkKit, type MonkUse } from "./kit.js";
import { monkDawn } from "./state.js";

export function addMonkGear(kit: MonkKit) {
  const { gear, state, die, add, focus } = kit;
  const daily = gear.active.filter(({ gear }) => gear.kind === "belt" || gear.kind === "tattoo");
  for (const { gear, row } of daily) {
    const spent = state.untilDawn?.includes(row.rowId);
    const mark = (use: MonkUse) => { use.state.untilDawn = [...use.state.untilDawn ?? [], row.rowId]; };
    const blocked = spent ? "Used until the next dawn." : undefined;
    if (gear.kind === "belt") add("focus", "Equipment", row.name, "Action · once per dawn", [
      option("recover", "Recover Focus", `Save DC +${gear.bonus} while worn and attuned. Regain up to one Martial Arts die.`, {
        blocked: blocked ?? (!focus?.spent ? "No expended Focus." : undefined), roll: dice(die, 1, 0, "Focus"),
        use: use => { mark(use); use.regain(use.roll); },
      }),
    ], "belt-" + row.rowId);
    if (gear.kind === "tattoo") add("martialArts", "Equipment", row.name, "Bonus action · once per dawn", [
      option("maul", "Eldritch Maul", "For 1 minute, reach 15 ft with melee weapon and unarmed attacks. Melee hits deal 1d6 extra Force.", {
        blocked, use: use => { mark(use); use.effect("maul", "Eldritch Maul · 15 ft and +1d6 Force", "minute", { rowId: row.rowId }); },
      }),
    ], "maul-" + row.rowId);
  }
  if (daily.some(({ gear, row }) => gear.kind === "tattoo" && row.rowId === kit.effect("maul")?.rowId)) {
    const roll = dice(6, 1, 0, "Force");
    const options = [option("extra", "Add Force damage", "Roll once per melee hit. Skip if included with the attack.", { roll })];
    if (kit.has("fists")) options.push(option("clean", "Clean Hits", "Only on an Unarmed Strike or a melee hit with a Light weapon.", {
      roll: { ...roll, twos: true },
    }));
    add("martialArts", "Equipment", "Eldritch Maul damage", "On a melee hit", options, "maulDamage");
  }
  if (state.untilDawn?.length || kit.effect("palm")) add("martialArts", "Effects", "Dawn", "At the next dawn", [
    option("reset", "Advance one day", "Refresh dawn uses and count down Quivering Palm. Skip this if you included dawn in a rest.",
      { use: use => monkDawn(use.state) }),
  ], "dawn");
}
