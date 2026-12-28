import { dice, option, type MonkKit, type MonkOption, type MonkUse } from "./kit.js";

export function addFlurryOptions(kit: MonkKit, strikes: readonly MonkOption[] = []) {
  const { has, effect, add, dc } = kit;
  const blows = has("heightened") ? 3 : 2;
  const free = has("cloak") && effect("cloak") && !kit.incapacitated;
  const focus = free ? 0 : 1;
  const perform = (count: number, choice?: "enhanced" | "frenzy") => (use: MonkUse) => {
    use.end("flurryHeal", "flurryHit");
    use.effect("flurry", `Flurry · ${count} strikes`, "turn", { amount: count, choice });
    if (has("drunkenTechnique")) use.effect("drunken", "Disengage · +10 ft walking", "turn", {}, "drunkenTechnique");
  };
  const extra = has("drunkenTechnique") ? " Also Disengage and gain 10 ft walking speed." : "";
  const flurries = [option("strike", `${blows} Unarmed Strikes`, `Make ${blows} Unarmed Strikes.${extra}${free ? " Cloak of Shadows pays for this Flurry." : ""}`,
    { focus, use: perform(blows, has("oldHealingFlurry") ? "enhanced" : undefined) })];
  if (has("healingFlurry")) flurries.push(option("mercy", "Flurry of Healing and Harm",
    `Replace up to ${blows} strikes with heals. One damaging strike can add Hand of Harm for free.`,
    { focus, counter: "flurry-of-healing-and-harm", use: perform(blows, "enhanced") }));
  if (has("oldFrenzy")) flurries.push(option("frenzy", "Up to 5 different targets",
    "Make up to 5 strikes, each against a different creature." + extra, { focus, use: perform(5, "frenzy") }));
  add("flurry", "Turn", "Flurry of Blows", "Bonus action", flurries);

  const flurry = effect("flurry");
  const hit = effect("flurryHit");
  if (!flurry?.amount && !hit) return;
  const technique = has("oldTechnique") ? "oldTechnique" : "technique";
  const enhanced = (flurry ?? hit)?.choice === "enhanced";
  const harm = enhanced && (has("harm") || has("oldHarm")) && !effect("harmUsed");
  if (flurry?.amount) {
    const frenzy = flurry.choice === "frenzy";
    const key = (target: string) => "flurryTarget-" + target.toLowerCase();
    const actions = [...strikes, option("miss", "Miss", "Count a missed attack.")];
    add("flurry", "Turn", "Flurry strike", `Attack · ${flurry.amount} remaining`, actions.map(strike => ({
      ...strike, target: frenzy ? "required" : "optional",
      checkTarget: target => frenzy && effect(key(target)) ? "Already targeted in this Frenzy." : undefined,
      use: use => {
        takeStrike(use);
        strike.use?.(use);
        if (frenzy) use.once(key(use.target!), "Frenzy · " + use.target);
        if ((has(technique) || harm) && !["miss", "shove", "grapple"].includes(strike.id)) {
          use.effect("flurryHit", `Flurry hit${use.target ? " · " + use.target : ""}`, "turn",
            { choice: flurry.choice, target: use.target, locked: true });
        }
      },
    })), "flurryStrike");
  }
  const timing = hit ? "Use the last Flurry hit" + (hit.target ? " · " + hit.target : "") : "Count a Flurry hit rolled at the table";
  add(technique, "Turn", "Open Hand Technique", timing, [
    option("addle", technique === "oldTechnique" ? "No reactions" : "Addle",
      technique === "oldTechnique" ? "No reactions until the end of your next turn." : "No Opportunity Attacks until the start of its next turn.", {
        target: hit?.target ? undefined : "optional", use: use => {
          const target = hit?.target ?? use.target;
          const old = technique === "oldTechnique";
          takeHit(use);
          use.effect("addle-" + (target?.toLowerCase() ?? ""), (old ? "No reactions" : "No Opportunity Attacks") + (target ? " · " + target : ""),
            old ? "next" : "targetStart", { target });
        },
      }),
    option("push", "Push", `Strength DC ${dc} or push up to 15 ft away.`, { use: takeHit }),
    option("topple", "Topple", `Dexterity DC ${dc} or fall Prone.`, { use: takeHit }),
  ]);

  if (!has("healing") && !has("oldHealing")) return;
  if (flurry?.amount && (enhanced || !effect("flurryHeal"))) {
    add(has("healing") ? "healing" : "oldHealing", "Turn", "Replace a Flurry strike", `${flurry.amount} remaining`,
      mercyHeals(kit, true), "flurryHeal");
  }
  if (harm) add(has("harm") ? "harm" : "oldHarm", "Turn", "Free Hand of Harm", timing, [mercyHarm(kit, true)], "flurryHarm");
}

/** An on-sheet damage roll already consumed the attack. A hit rolled elsewhere still owes it. */
function takeHit(use: MonkUse) {
  const hit = use.state.effects.find(row => row.key === "flurryHit");
  if (!hit) return takeStrike(use);
  if (hit.target) use.say(hit.target);
  use.end("flurryHit");
}

function takeStrike(use: MonkUse) {
  use.end("flurryHit");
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
  const victim = flurry ? kit.effect("flurryHit")?.target : undefined;
  return option("harm", "Extra Necrotic damage", "After hitting and damaging a creature with an Unarmed Strike.", {
    focus: flurry ? 0 : 1, roll: dice(kit.die, 1, kit.wis), target: victim ? undefined : "optional",
    ...(physician ? { pick: { label: "Physician’s Touch", values: [
      { key: "none", label: "Damage only" }, { key: "poison", label: "Also Poisoned through your next turn" },
    ] } } : {}),
    blocked: kit.effect("harmUsed") ? "Hand of Harm is already used this turn." : undefined,
    use: use => {
      if (flurry) takeHit(use);
      use.once("harmUsed", "Hand of Harm used");
      const target = victim ?? use.target;
      if (use.choices[0] === "poison") use.effect("poison", `Poisoned · ${target ?? "target"}`, "next", { target });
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
