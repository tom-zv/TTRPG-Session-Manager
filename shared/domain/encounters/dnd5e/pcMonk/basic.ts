import { isPcUnarmedStrike } from "../pcUnarmedRules.js";
import { damageTypes, dice, draconicTypes, option, pick, signed, usedThisTurn, type MonkKit, type MonkOption, type MonkUse } from "./kit.js";
import { mysticSlotBalance, mysticSlotLabel, mysticSlots, recoverMysticSlot } from "./mysticFocus.js";
import { addFlurryOptions } from "./flurry.js";
import { monkSaveRoll } from "./checks.js";

const noMartial = "Remove armor, shields and non-Monk weapons to use Martial Arts.";

function strikes(kit: MonkKit) {
  const { sheet, add, has, gear, effect, martial, grapple, dc } = kit;
  const unarmed = sheet.calculated.attacks.filter(row => isPcUnarmedStrike(row.id) && row.damage.length);
  if (!unarmed.length) return;
  const clean = has("fists");
  const shadow = effect("advantage"), immediate = effect("stepStrike");
  const save = martial && has("dexterous") ? pick("Save DC", [
    { stat: "Dexterity", value: kit.dex }, { stat: "Strength", value: kit.str },
  ].sort((a, b) => b.value - a.value).map(row => `${row.stat} · DC ${8 + kit.proficiency + row.value}`)) : undefined;
  const attacks = unarmed.map(strike => {
    const damage = strike.damage[0];
    const bonus = (damage.flat ?? 0) + (damage.ability ? sheet.calculated.abilities[damage.ability].modifier : 0);
    const kinds = [damage.type || "bludgeoning", ...(has("empowered") || gear.wraps ? ["Force"] : []),
      ...(effect("attune") ? damageTypes : has("disciple") ? draconicTypes : [])];
    const roll = damage.dice && { ...dice(damage.dice.sides, damage.dice.count, bonus), twos: clean };
    const plain = strike.id === "unarmed:strike";
    const amount = roll ? "" : Math.max(0, bonus) + " ";
    const text = [`Attack ${signed(Number(strike.rollValue))}${shadow ? " with Advantage from Shadow Step" : ""}.`,
      strike.range && `Reach ${strike.range}.`,
      (!roll || kinds.length === 1) && `${amount}${kinds.length === 1 ? kinds[0] + " " : ""}damage.`,
      strike.damage[1] && "Add 1d6 Force from Eldritch Maul.", clean && "Name the target for Combo Strikes."];
    return option(plain ? "damage" : strike.id, plain ? "Damage" : strike.name, text.filter(Boolean).join(" "), {
      ...(clean ? { combo: true, target: "optional" } : {}),
      ...(roll ? { roll } : {}), ...(kinds.length > 1 ? { pick: pick("Damage type", kinds) } : {}),
      use: use => {
        if (effect("attune") && damageTypes.includes(use.choices[0])) {
          use.say(`Strength DC ${dc}. On failure, move the target up to 10 ft toward you or away.`);
        }
      },
    });
  });
  const basic: MonkOption[] = [
    ...attacks,
    ...(["Grapple", "Shove"] as const).map(label => option(label.toLowerCase(), label,
      `Target chooses Strength or Dexterity${save ? "" : ", DC " + grapple}. At most one size larger. ${label === "Grapple"
        ? "Needs a free hand. On failure, target is Grappled." : "On failure, push 5 ft or knock Prone."}`,
      { pick: save })),
  ];
  add("martialArts", "Turn", "Unarmed Strike", "Attack", basic);
  add("unarmed", "Turn", "Bonus Unarmed Strike", "Bonus action", basic.map(row => ({ ...row, blocked: martial ? undefined : noMartial })));
  const step = shadow ?? immediate;
  if (step) {
    add(step.grant, "Turn", "Shadow Step attack", immediate ? "Attack · immediately after teleporting" : "Attack · next melee attack this turn", [
      ...basic,
      option("miss", "Miss", "Count a missed melee attack."),
      option("external", "Melee attack rolled at the table", "Mark the attack without rolling damage here."),
    ], "shadowAttack");
  }
  const weapons = [...unarmed.map(row => row.name), ...kit.weapons.map(row => row.name)];
  if (sheet.calculated.attacks.some(row => row.id === "unarmed:vampiricBite")) weapons.push("Vampiric Bite");
  const focused = has("focused") ? " The target also has Disadvantage on saves against your spells until your next turn, even on a success." : "";
  add("stun", "Turn", "Stunning Strike", "On a hit · once per turn", [
    option("attempt", "Attempt stun", `Constitution DC ${dc}. Failure stuns until your turn. Success halves Speed and gives Advantage on the next attack against it until then.${focused}`, {
      focus: 1, pick: pick("Hit with", [...new Set(weapons)]), target: "optional",
      blocked: effect("stunUsed") ? usedThisTurn : undefined,
      use: ({ once, effect, target, choices, end }) => {
        if (unarmed.some(row => row.name === choices[0])) end("advantage", "stepStrike");
        once("stunUsed", "Stunning Strike used");
        effect("stun-" + (target?.toLowerCase() ?? ""), `Stunning Strike${target ? " · " + target : ""}${focused ? " · spell saves at Disadvantage" : ""}`, "start", { target });
      },
    }),
  ]);
  return basic;
}

function movement(kit: MonkKit) {
  const { add, has, die, dc, unarmored } = kit;
  const tall = has("heightened");
  const frenzy = has("frenzy") ? ` Move up to your Speed. Strike each creature once as you come within 5 ft. On a hit, Dexterity DC ${dc} or Prone.` : "";
  const patient = (paid: boolean) => (use: MonkUse) => {
    use.effect("disengage", "Disengage", "turn");
    if (paid) {
      use.effect("dodge", "Dodge", "start");
      if (tall) use.temporary(use.roll);
      if (has("brewTechnique")) use.effect("brewSpeed", "Drunken Technique · +10 ft and one strike", "turn", {}, "brewTechnique");
    }
    if (has("frenzy")) use.effect("frenzy", `Frenzy · one strike per creature · Dexterity DC ${dc}`, "turn", {}, "frenzy");
  };
  const stumble = kit.effect("drink")?.flavors?.includes("Stumbling Monk");
  add("patient", "Turn", "Patient Defense", stumble ? "Bonus action or immediately after another bonus action" : "Bonus action", [
    option("free", "Disengage", `Disengage.${frenzy}`, { use: patient(false) }),
    option("dodge", "Disengage + Dodge", `Dodge until your next turn.${has("brewTechnique") ? " +10 ft and one immediate Unarmed Strike." : ""}${frenzy}`, {
      focus: 1, ...(tall ? { roll: dice(die, 2, 0, "Temporary HP"), temporaryHp: "roll" as const } : {}), use: patient(true),
    }),
  ]);
  const stride = has("epitome") && kit.effect("attune");
  const extra = stride ? ` +20 ft. Deal 1d${die} elemental damage to each chosen creature you pass within 5 ft, once each.` : "";
  const step = (paid: boolean) => (use: MonkUse) => {
    use.effect("dash", paid ? "Dash · Disengage · double jump" : "Dash", "turn");
    if (paid) use.effect("disengage", "Disengage", "turn");
    if (stride) use.effect("stride", "Destructive Stride · +20 ft", "turn", {}, "epitome");
  };
  add("step", "Turn", "Step of the Wind", has("fleet") ? "Bonus action or immediately after another bonus action" : "Bonus action", [
    option("free", "Dash", `Dash.${extra}`, { use: step(false) }),
    option("jump", "Dash + Disengage", `Double jump distance.${tall ? " Bring a willing Large or smaller creature within 5 ft without provoking Opportunity Attacks." : ""}${extra}`,
      { focus: 1, use: step(true) }),
  ]);
  add("acrobatic", "Turn", "Acrobatic Movement", "On your turn", [
    option("move", "Move across liquid or walls", "You can cross liquids or travel on vertical surfaces during your move.",
      { blocked: !unarmored ? "Remove your armor and shield." : undefined, use: use => use.effect("acrobatic", "Run on walls and water", "turn") }),
  ]);
}

function defense(kit: MonkKit) {
  const { add, has, level, dex, die, dc, sheet, effect } = kit;
  const eligible = has("energy") ? "Any damage type." : "The hit must include Bludgeoning, Piercing or Slashing damage.";
  add("deflect", "Defense", has("energy") ? "Deflect Energy" : "Deflect Attacks", "Reaction to an attack hit", ["Melee", "Ranged"].map(type =>
    option(type.toLowerCase(), type + " hit", `${eligible} Reduce the entire hit. Redirect only if damage falls to 0.`, {
      roll: dice(10, 1, dex + level, "Reduction"), incoming: true,
      use: use => {
        use.end("redirect");
        const left = Math.max(0, use.incoming - use.roll);
        use.say(`${left} damage remains.`);
        if (left === 0 && use.incoming > 0) {
          use.effect("redirect", `${type} redirect available`, "turn", { choice: type });
          use.say("You can redirect for 1 Focus.");
        }
      },
    })));
  const redirect = effect("redirect");
  if (redirect) add("deflect", "Defense", "Redirect damage", "Part of Deflect", [
    option("redirect", "Redirect", `Choose a visible creature ${redirect.choice === "Melee" ? "within 5 ft" : "within 60 ft and without Total Cover"}. Dexterity DC ${dc} or take the attack’s damage type.`, {
      focus: 1, roll: dice(die, 2, dex), target: "optional", use: use => use.end("redirect"),
    }),
  ], "redirectDamage");
  add("fall", "Defense", "Slow Fall", "Reaction when falling", [
    option("reduce", "Reduce fall damage", `Reduce by ${5 * level}.`, { incoming: true, use: use => use.say(`${Math.max(0, use.incoming - level * 5)} damage remains.`) }),
  ]);
  add("evasion", "Defense", "Evasion", "Dexterity save for half", [
    option("success", "Succeeded", "Take no damage.", { blocked: kit.incapacitated ? "Unavailable while Incapacitated." : undefined }),
    option("failure", "Failed", "Take half damage.", { incoming: true, blocked: kit.incapacitated ? "Unavailable while Incapacitated." : undefined,
      use: use => use.say(`${Math.floor(use.incoming / 2)} damage remains.`) }),
  ]);
  add("disciplined", "Defense", "Disciplined Survivor", "After a failed save", Object.entries(sheet.calculated.saves).map(([key, save]) =>
    option(key, key.toUpperCase() + " save", "Use the new result.", {
      focus: 1, roll: monkSaveRoll(kit, key, save),
    })));
  add("superior", "Defense", "Superior Defense", "Start of your turn", [
    option("resist", "Resist all except Force", "Lasts 1 minute or until Incapacitated.", {
      focus: 3, blocked: kit.incapacitated || effect("superior") ? "Incapacitated or already active." : undefined, use: use => use.effect("superior", "Resistance except Force", "minute"),
    }),
  ]);
  const removal = kit.conditions.filter(row => /^(charmed|frightened|poisoned)$/i.test(row.name.trim()));
  add("restoration", "Recovery", "Self-Restoration", "End of your turn", removal.length ? removal.map(condition =>
    option(condition.id, "End " + condition.name, "Remove one eligible condition.", {
      blocked: effect("restored") ? usedThisTurn : undefined,
      use: use => { use.clearCondition(condition.id); use.once("restored", "Self-Restoration used"); },
    })) : [option("none", "End a condition", "End Charmed, Frightened or Poisoned.", { blocked: "No eligible condition." })]);
}

function recovery(kit: MonkKit) {
  const { add, level, die, focus, sheet, persistent, has } = kit;
  if (!persistent || !focus) return; // Live initiative uses the encounter's one-shot recovery offer.
  const choices: MonkOption[] = [];
  if (has("perfect") && focus.current < 4) {
    choices.push(option("perfect", "Perfect Focus", "Skip Metabolism and refill to 4.", {
      use: use => use.regain(4 - focus.current),
    }));
  }
  if (has("metabolism")) {
    const slots = mysticSlots(sheet, { ...sheet.play.spent, [focus.id]: 0 });
    const heal = (use: MonkUse) => { use.regain(focus.spent); use.heal(use.roll); };
    const base = { counter: "uncanny-metabolism", roll: dice(die, 1, level, "Healing") };
    choices.push(option("metabolism", "Uncanny Metabolism", "Refill Focus and regain HP.", { ...base, use: heal }));
    for (const pick of slots) {
      const { slot, points } = pick;
      choices.push(option(slot.id, mysticSlotLabel(slot, points), "Uncanny Metabolism, then Mystic Focus. " + mysticSlotBalance(pick), {
        ...base, use: use => { heal(use); recoverMysticSlot(sheet, use.play.spent, slot.id, focus.id); },
      }));
    }
  }
  add("focus", "Recovery", "I rolled initiative", "Once per initiative roll", choices, "initiative");
}

export function addBasicActions(kit: MonkKit) {
  addFlurryOptions(kit, strikes(kit));
  movement(kit);
  defense(kit);
  recovery(kit);
}
