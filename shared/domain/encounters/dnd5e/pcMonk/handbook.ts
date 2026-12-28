import { damageTypes, dice, halfDamage, option, pick, type MonkKit, type MonkOption, type MonkUse } from "./kit.js";
import { palmLabel } from "./state.js";
import { beginMonkSpell, shadowEffect, shadowSight } from "./concentration.js";

const already = "Already used this turn.";
const element = pick("Damage type", damageTypes);
const resistance = pick("Resistance", damageTypes);

export function addElements(kit: MonkKit) {
  const { add, has, effect, die, dc, incapacitated } = kit;
  if (!has("attune") && !has("burst")) return;
  const active = effect("attune");
  const epitome = has("epitome");
  const movement = has("stride") ? " You also gain flying and swimming speeds equal to your Speed." : "";
  add("attune", "Subclass", "Elemental Attunement", "Start of your turn", [
    option("activate", "Attune", `Unarmed reach +10 ft. Pick an element on a hit for a Strength save and a 10 ft push or pull. Lasts 10 minutes or until Incapacitated.${movement}`, {
      focus: 1, pick: epitome ? resistance : undefined, blocked: active ? "Already attuned." : incapacitated ? "You are Incapacitated." : undefined,
      use: use => {
        const type = use.choices[0];
        use.effect("attune", `Elemental Attunement · +10 ft reach${type ? " · resist " + type : ""}`, "tenMinutes", { choice: type });
      },
    }),
  ]);
  add("burst", "Subclass", "Elemental Burst", "Magic action", [
    option("burst", "Burst", `20 ft radius within 120 ft. Dexterity DC ${dc}, half on success.`, {
      focus: 2, pick: element, roll: dice(die, 3), use: halfDamage,
    }),
  ]);
  if (!active || !epitome) return;
  add("epitome", "Subclass", "Change resistance", "Start of your turn", [
    option("change", "Choose resistance", "Keep the remaining duration of Elemental Attunement.", {
      pick: pick("Resistance", damageTypes.filter(type => type !== active.choice)),
      use: use => {
        const choice = use.choices[0];
        use.state.effects = use.state.effects.map(row => row.key === "attune"
          ? { ...row, choice, label: `Elemental Attunement · +10 ft reach · resist ${choice}` } : row);
      },
    }),
  ], "resistance");
  add("epitome", "Turn", "Elemental Epitome", "On an unarmed hit · once on your turn", [
    option("extra", "Add damage", "Use the damage type of the strike.", {
      roll: dice(die), blocked: effect("epitomeUsed") ? already : undefined,
      use: use => use.effect("epitomeUsed", "Epitome damage used", "start", { locked: true }),
    }),
  ]);
  if (!effect("stride")) return;
  const key = (target: string) => "stride-" + target.toLowerCase();
  add("epitome", "Turn", "Destructive Stride", "When moving within 5 ft", [
    option("hit", "Deal damage", "Once per creature this turn.", {
      target: "required", pick: element, roll: dice(die),
      checkTarget: target => effect(key(target)) && "This creature already took Destructive Stride damage.",
      use: use => use.once(key(use.target!), `Stride · ${use.target}`),
    }),
  ], "stride");
}

export function addOpenHand(kit: MonkKit) {
  const { add, has, effect, level, die, dc, wis } = kit;
  const old = has("oldWhole");
  const amount = level * 3;
  const counter = "wholeness-of-body";
  add(old ? "oldWhole" : "whole", "Subclass", "Wholeness of Body", old ? "Action" : "Bonus action", [
    old ? option("heal", "Heal myself", `Regain ${amount} HP, once per long rest.`, { counter, use: use => use.heal(amount) })
      : option("heal", "Heal myself", "Regain at least 1 HP.", {
        counter, roll: { ...dice(die, 1, wis, "Healing"), minimum: 1 }, use: use => use.heal(use.roll),
      }),
  ]);
  const sanctuary = effect("tranquility");
  if (sanctuary) add("tranquility", "Defense", "Tranquility", "When targeted", [
    option("ward", "Sanctuary", `Wisdom DC ${8 + kit.proficiency + wis}. On a failure, the attacker must choose a new target or lose the attack.`),
    option("end", "End Sanctuary", "End the ward when you attack, harm a creature or cast a spell affecting an enemy.",
      { use: use => use.end("tranquility") }),
  ]);
  const earlier = has("oldPalm");
  const grant = earlier ? "oldPalm" : "palm";
  const current = effect("palm");
  if (!current) {
    add(grant, "Subclass", "Quivering Palm", "After an unarmed hit", [
      option("mark", "Start vibrations", `Lasts ${level} days. One creature at a time. Use Dawn or include dawn in a rest to count days.`, {
        focus: earlier ? 3 : 4, target: "required", use: use => use.effect("palm", palmLabel(use.target, level), "special", {
          amount: level, target: use.target, locked: true,
        }),
      }),
    ]);
    return;
  }
  const timing = earlier ? "Action" : "Action or replace an attack on your turn";
  const subject = current.target ?? "The target";
  const end = (use: MonkUse) => use.end("palm");
  const save = `${subject} must be on your plane. Constitution DC ${dc}.`;
  const release = earlier ? [
    option("failure", "Failed save", save + " Drop to 0 HP.", { use: end }),
    option("success", "Successful save", save + " Deal Necrotic damage.", { roll: dice(10, 10), use: end }),
  ] : [option("release", "Release vibrations", save + " Force damage, half on success.",
    { roll: dice(12, 10), use: use => { end(use); halfDamage(use); } })];
  add(grant, "Subclass", "Release Quivering Palm", timing, release, "releasePalm");
  add(grant, "Subclass", "Dismiss Quivering Palm", "No action", [
    option("clear", "End harmlessly", `End vibrations in ${subject} without harm.`, { use: end }),
  ], "clearPalm");
}

export function addShadow(kit: MonkKit) {
  const { has, add, effect } = kit;
  const dark = effect("darkness");
  if (dark) {
    add("darkness", "Subclass", "Move Darkness", "Start of your turn", [
      option("move", "Reposition", "Move its area to a space within 60 ft of you.", {
        target: "optional", blocked: effect("darknessMoved") ? already : undefined,
        use: use => use.effect("darknessMoved", `Moved Darkness${use.target ? " · " + use.target : ""}`, "start", { locked: true }),
      }),
    ], "moveDarkness");
  }
  add("darkness", "Subclass", "Darkness", "Magic action", [
    option("cast", "Cast Darkness", "No components. You can see inside and move the area on later turns. Concentrate up to 10 minutes.", {
      focus: 1, castsSpell: true,
      use: use => beginMonkSpell(use.state, shadowEffect(kit, "Darkness", true)!, kit.sheet),
    }),
  ]);
  if (has("shadowArts")) add("shadowArts", "Subclass", "Shadow Arts", "Action",
    ["Darkness", "Darkvision", "Pass without Trace", "Silence"].map(name => {
      const source = kit.sheet.calculated.spells.find(row => row.name.toLowerCase() === name.toLowerCase()
        && row.binding?.kind === "resource" && row.binding.classId === kit.entry.id && row.binding.resourceKey === "ki-points")?.source;
      const vision = name === "Darkvision";
      const text = vision ? `Grant ${shadowSight(source)} ft of Darkvision for 8 hours by touch.`
        : shadowEffect(kit, name, false, source)!.label + (name === "Pass without Trace" ? ". Up to 1 hour." : ". Up to 10 minutes.");
      return option(name, "Cast " + name, text + " No material components.", {
        focus: 2, castsSpell: true, ...(vision && { target: "defaultSelf" }),
        use: use => beginMonkSpell(use.state, shadowEffect(kit, name, false, source, use.target)!, kit.sheet),
      });
    }));
  const advantage = (use: MonkUse) => {
    use.end("stepStrike");
    use.effect("advantage", "Advantage on your next melee attack", "turn");
  };
  const target = "Teleport to a visible, unoccupied space up to 60 ft away. Gain Advantage on the next melee attack this turn.";
  const light = has("oldShadowStep") ? "Start and end in Dim Light or Darkness." : "Start entirely within Dim Light or Darkness and end in either.";
  const step: MonkOption[] = [option("dim", "Between shadows", light + " " + target,
    { target: "optional", use: advantage })];
  if (has("improvedStep")) step.push(option("improved", "Ignore light and strike", target + " You can make one immediate Unarmed Strike.", {
    focus: 1, target: "optional", use: use => {
      advantage(use);
      use.effect("stepStrike", "Improved Shadow Step · one immediate strike", "turn", {}, "improvedStep");
    },
  }));
  add(has("oldShadowStep") ? "oldShadowStep" : "shadowStep", "Subclass", "Shadow Step", "Bonus action", step);
  add("cloak", "Subclass", "Cloak of Shadows", "Magic action in Dim Light or Darkness", [
    option("shroud", "Shroud myself", "Become Invisible. Move through occupied spaces as Difficult Terrain but don’t end there. Flurry costs no Focus. Ends if Incapacitated or you end a turn in Bright Light.", {
      focus: 3, blocked: effect("cloak") ? "Already shrouded." : undefined,
      use: use => use.effect("cloak", "Invisible · pass through creatures · free Flurry", "minute"),
    }),
  ]);
  add("oldCloak", "Subclass", "Cloak of Shadows", "Action in Dim Light or Darkness", [
    option("hide", "Become Invisible", "End this when you attack, cast a spell or enter bright light.", {
      use: use => use.effect("oldCloak", "Invisible in shadow", "untilRest"),
    }),
  ]);
  add("opportunist", "Defense", "Opportunist", "Reaction when another attacker hits", [
    option("attack", "Make a melee attack", "Attack the creature hit within 5 ft of you.", { target: "optional" }),
  ]);
}
