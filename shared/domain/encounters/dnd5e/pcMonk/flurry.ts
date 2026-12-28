import { dice, option, type MonkKit, type MonkUse } from "./kit.js";

export function addFlurryOptions(kit: MonkKit) {
  const { has, effect, add, dc } = kit;
  const blows = has("heightened") ? 3 : 2;
  const free = has("cloak") && effect("cloak") && !kit.incapacitated;
  const focus = free ? 0 : 1;
  const perform = (count: number, enhanced = false) => (use: MonkUse) => {
    use.end("flurryHeal");
    use.effect("flurry", `Flurry · ${count} strikes`, "turn", { amount: count, ...(enhanced ? { choice: "enhanced" } : {}) });
    if (has("drunkenTechnique")) use.effect("drunken", "Disengage · +10 ft walking", "turn", {}, "drunkenTechnique");
  };
  const extra = has("drunkenTechnique") ? " Also Disengage and gain 10 ft walking speed." : "";
  const flurries = [option("strike", `${blows} Unarmed Strikes`, `Make ${blows} Unarmed Strikes.${extra}${free ? " Cloak of Shadows pays for this Flurry." : ""}`,
    { focus, use: perform(blows, has("oldHealingFlurry")) })];
  if (has("healingFlurry")) flurries.push(option("mercy", "Flurry of Healing and Harm",
    `Replace up to ${blows} strikes with heals. One damaging strike can add Hand of Harm for free.`,
    { focus, counter: "flurry-of-healing-and-harm", use: perform(blows, true) }));
  if (has("oldFrenzy")) flurries.push(option("frenzy", "Up to 5 different targets",
    "Make up to 5 strikes, each against a different creature." + extra, { focus, use: perform(5) }));
  add("flurry", "Turn", "Flurry of Blows", "Bonus action", flurries);

  const flurry = effect("flurry");
  if (!flurry?.amount) return;
  const technique = has("oldTechnique") ? "oldTechnique" : "technique";
  add(technique, "Turn", "Open Hand Technique", "After a Flurry hit", [
    option("addle", technique === "oldTechnique" ? "No reactions" : "Addle",
      technique === "oldTechnique" ? "No reactions until the end of your next turn." : "No Opportunity Attacks until the start of its next turn.", { use: takeStrike }),
    option("push", "Push", `Strength DC ${dc} or push up to 15 ft away.`, { use: takeStrike }),
    option("topple", "Topple", `Dexterity DC ${dc} or fall Prone.`, { use: takeStrike }),
  ]);

  if (!has("healing") && !has("oldHealing")) return;
  const enhanced = flurry.choice === "enhanced";
  if (enhanced || !effect("flurryHeal")) {
    add(has("healing") ? "healing" : "oldHealing", "Turn", "Replace a Flurry strike", `${flurry.amount} remaining`,
      mercyHeals(kit, true), "flurryHeal");
  }
  if (enhanced && !effect("harmUsed")) add(has("harm") ? "harm" : "oldHarm", "Turn", "Free Hand of Harm",
    "After a damaging Flurry strike", [mercyHarm(kit, true)], "flurryHarm");
}

function takeStrike(use: MonkUse) {
  const current = use.state.effects.find(row => row.key === "flurry");
  const left = (current?.amount ?? 0) - 1;
  if (left < 1) use.end("flurry");
  else use.effect("flurry", `Flurry · ${left} remaining`, "turn", { amount: left, choice: current?.choice }, "flurry");
}

function mercyHeals(kit: MonkKit, flurry: boolean) {
  const physician = kit.has("physician") || kit.has("oldPhysician");
  const cures = ["Blinded", "Deafened", "Paralyzed", "Poisoned", "Stunned"];
  const roll = dice(kit.die, 1, kit.wis, "Healing");
  const focus = flurry ? 0 : 1;
  const taken = (use: MonkUse) => {
    if (!flurry) return;
    takeStrike(use);
    use.once("flurryHeal", "Flurry heal used");
  };
  const own = kit.conditions.filter(condition => cures.some(name => name.toLowerCase() === condition.name.trim().toLowerCase()));
  return [
    option("other", "Heal another", "Touch the creature to restore HP.", {
      focus, roll, target: "optional", otherHealing: true, ...(physician ? { pick: { label: "Also end", values: ["None", ...cures].map(key => ({ key, label: key })) } } : {}), use: taken,
    }),
    option("self", "Heal myself", "Restore your HP.", { focus, roll, use: use => { taken(use); use.heal(use.roll); } }),
    ...physician ? own.map(condition => option("cure-" + condition.id, "Heal myself and end " + condition.name,
      "Restore your HP and remove the condition.", {
        focus, roll, use: use => { taken(use); use.heal(use.roll); use.clearCondition(condition.id); },
      })) : [],
  ];
}

function mercyHarm(kit: MonkKit, flurry: boolean) {
  const physician = kit.has("physician") || kit.has("oldPhysician");
  return option("harm", "Extra Necrotic damage", "After hitting and damaging a creature with an Unarmed Strike.", {
    focus: flurry ? 0 : 1, roll: dice(kit.die, 1, kit.wis), target: "optional",
    ...(physician ? { pick: { label: "Physician’s Touch", values: [
      { key: "none", label: "Damage only" }, { key: "poison", label: "Also Poisoned through your next turn" },
    ] } } : {}),
    blocked: kit.effect("harmUsed") ? "Hand of Harm is already used this turn." : undefined,
    use: use => {
      if (flurry) takeStrike(use);
      use.once("harmUsed", "Hand of Harm used");
      if (use.choices[0] === "poison") use.effect("poison", `Poisoned · ${use.target ?? "target"}`, "next", { target: use.target });
    },
  });
}

export function addMercy(kit: MonkKit) {
  const { has, add } = kit;
  const action = has("healing") ? "Magic action" : "Action";
  add(has("healing") ? "healing" : "oldHealing", "Subclass", "Hand of Healing", action, mercyHeals(kit, false));
  add(has("harm") ? "harm" : "oldHarm", "Subclass", "Hand of Harm", "On a hit · once per turn", [mercyHarm(kit, false)]);
  add(has("revive") ? "revive" : "oldRevive", "Subclass", "Hand of Ultimate Mercy", action + " · once per long rest", [
    option("revive", "Revive", "Touch a creature dead no more than 24 hours. Also remove Blinded, Deafened, Paralyzed, Poisoned and Stunned.", {
      focus: 5, counter: "hand-of-ultimate-mercy", roll: dice(10, 4, kit.wis, "Restored HP"), target: "optional", otherHealing: true,
    }),
  ]);
}
