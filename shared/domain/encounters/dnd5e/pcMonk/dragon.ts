import { dice, draconicTypes, halfDamage, option, pick, usedThisTurn, type MonkKit, type MonkOption } from "./kit.js";

const element = pick("Damage type", draconicTypes);

/** FTD pp13–14. A missing allowance is not the same as an exhausted one. */
function price(kit: MonkKit, key: string, focus: number): Pick<MonkOption, "counter" | "focus"> {
  const pool = kit.pool(key);
  return pool && pool.current === 0 && !pool.unlimited ? { focus } : { counter: key };
}

export function addDragon(kit: MonkKit) {
  const { add, has, sheet, die, dc, effect } = kit;
  if (!has("disciple") && !has("breath")) return;
  const allowance = "draconic-presence";
  if (effect("presence")) {
    add("disciple", "Defense", "Draconic Presence result", "Resolve the reroll", [
      option("success", "Now a success", "Spend the use until your next long rest.", { counter: allowance, use: use => use.end("presence") }),
      option("failure", "Still a failure", "Keep the use.", { use: use => use.end("presence") }),
    ], "resolvePresence");
  } else {
    add("disciple", "Defense", "Draconic Presence", "Reaction to a failed Charisma check",
      (["intimidation", "persuasion"] as const).map(skill => {
        const check = sheet.calculated.skills[skill];
        const bonus = typeof check.total === "number" ? check.total : check.derived;
        return option(skill, skill === "intimidation" ? "Intimidation" : "Persuasion", "Reroll the check, then record whether it succeeded.", {
          roll: dice(20, 1, bonus, "Check"),
          blocked: !kit.pool(allowance)?.current ? "No Draconic Presence use available." : undefined,
          use: use => {
            use.effect("presence", `Draconic Presence · ${use.roll} · record the result`, "untilLong", { locked: true });
            use.say("Choose Draconic Presence result under Defense.");
          },
        });
      }));
  }
  const high = has("ascendant");
  const normal = kit.level >= 11 ? 3 : 2;
  const payment = price(kit, "breath-of-the-dragon", 2);
  const breath = (augmented: boolean) => (["Cone", "Line"] as const).map(shape => {
    const size = shape === "Cone" ? (augmented ? "60 ft" : "20 ft") : (augmented ? "90 × 5 ft" : "30 × 5 ft");
    const hits = augmented ? 4 : normal;
    return option((augmented ? "augment" : "normal") + shape, `${size} ${shape} · ${hits}d${die}`,
      `Replace one attack. Dexterity DC ${dc}, half on success.`, {
        ...payment, focus: (payment.focus ?? 0) + Number(augmented), pick: element, roll: dice(die, hits), use: halfDamage,
      });
  });
  add("breath", "Subclass", "Breath of the Dragon", "Attack action on your turn", [
    ...breath(false), ...(high ? breath(true) : []),
  ]);
  add("wings", "Turn", "Wings Unfurled", "When you use Step of the Wind", [
    option("fly", "Unfurl wings", "Fly at your walking speed for the rest of this turn.", {
      counter: "wings-unfurled", blocked: !effect("dash") ? "Use Step of the Wind first." : effect("wings") ? "Already flying." : undefined,
      use: use => use.effect("wings", "Draconic flight", "turn"),
    }),
  ]);
  if (!has("wyrm")) return;
  const aura = price(kit, "aspect-of-the-wyrm", 3);
  const fear = `Choose a creature within 10 ft. Wisdom DC ${dc} or Frightened for 1 minute. Repeat at the end of each of its turns to end the effect.`;
  const start = (type: string) => option(type, type === "Fear" ? "Frightful Presence" : "Resist " + type,
    (type === "Fear" ? fear : `You and allies within 10 ft resist ${type} for 1 minute.`) + (high ? " Resolve Explosive Fury on activation." : ""), {
      ...aura, target: type === "Fear" ? "optional" : undefined,
      use: use => {
        use.effect("wyrm", `Wyrm aura · 10 ft · ${type === "Fear" ? "Frightful Presence" : "resist " + type}`, "minute", { choice: type });
        if (type === "Fear") use.effect("fearUsed", "Frightful Presence used", "start", { locked: true });
        if (high) use.effect("explosion", "Explosive Fury available", "turn", {}, "ascendant");
      },
    });
  add("wyrm", "Subclass", "Aspect of the Wyrm", "Bonus action", ["Fear", ...draconicTypes].map(start));
  if (effect("wyrm")?.choice === "Fear") add("wyrm", "Subclass", "Frightful Presence", "Bonus action on a subsequent turn", [
    option("fear", "Frighten", fear, {
      target: "optional", blocked: effect("fearUsed") ? usedThisTurn : undefined,
      use: use => use.effect("fearUsed", "Frightful Presence used", "start", { locked: true }),
    }),
  ], "wyrmFear");
  if (effect("explosion")) add("ascendant", "Subclass", "Explosive Fury", "When your aura activates", [
    option("damage", "Choose creatures", `Choose any number of visible creatures within 10 ft. Dexterity DC ${dc} negates.`,
      { pick: element, roll: dice(10, 3), use: use => use.end("explosion") }),
  ]);
}
