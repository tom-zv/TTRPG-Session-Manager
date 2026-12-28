import { dice, option, pick, usedThisTurn, type MonkKit, type MonkUse } from "./kit.js";

export function addAstral(kit: MonkKit) {
  const { has, add, effect, dc, die, wis, sheet } = kit;
  if (!has("arms")) return;
  const awakened = effect("awakened");
  const arms = awakened || effect("arms");
  const visage = awakened || effect("visage");
  const body = awakened || (arms && visage && effect("body"));
  const force = dice(die, 2, 0, "Force");
  const summon = `Chosen visible creatures within 10 ft make a Dexterity save, DC ${dc}, or take Force damage. Lasts 10 minutes or until Incapacitated.`;
  const face = "See through magical and ordinary darkness to 120 ft. Advantage on Insight and Intimidation.";
  const mask = (use: MonkUse) => use.effect("visage", "Visage · 120 ft sight in darkness", "tenMinutes", {}, "visage");
  const summonArms = (use: MonkUse) => use.effect("arms", "Astral Arms · Wisdom option · +5 ft on your turn", "tenMinutes");
  if (!awakened) {
    const options = [option("arms", "Summon arms", summon, { focus: 1, roll: force, use: summonArms })];
    if (has("visage")) options.push(option("both", "Summon arms and visage", summon + " " + face, {
      focus: 2, roll: force, use: use => { summonArms(use); mask(use); },
    }));
    add("arms", "Subclass", "Arms of the Astral Self", "Bonus action", options);
    add("visage", "Subclass", "Visage of the Astral Self", "Bonus action", [
      option("visage", "Summon visage", face + " Lasts 10 minutes or until Incapacitated.", { focus: 1, use: mask }),
    ]);
    add("body", "Subclass", "Body of the Astral Self", "No action", [
      option("body", "Manifest body", "While arms and visage are present, unlock Deflect Energy and Empowered Arms.", {
        blocked: !arms || !visage ? "Summon your arms and visage first." : body ? "Already active." : undefined,
        use: use => use.effect("body", "Astral body · Deflect Energy and Empowered Arms", "special"),
      }),
    ], "activateBody");
    add("awakened", "Subclass", "Awakened Astral Self", "Bonus action", [
      option("awaken", "Summon and awaken all three", summon + " AC +2. Make three attacks with your astral arms instead of two with Extra Attack.", {
        focus: 5, roll: force,
        use: use => {
          use.end("arms", "visage", "body");
          use.effect("awakened", "Awakened · arms, visage and body · AC +2 · three arm attacks", "tenMinutes");
        },
      }),
    ]);
  }
  if (arms) {
    const { saves, skills, abilities } = sheet.calculated;
    const check = (id: string, label: string, bonus: number) => option(id, label, "Use Wisdom in place of Strength.", {
      roll: dice(20, 1, bonus + wis, label),
    });
    const withoutAbility = (score: typeof saves.str) =>
      (typeof score.total === "number" ? score.total : score.derived) - abilities.str.modifier;
    add("arms", "Turn", "Astral Strength", "Strength check or save", [
      check("strength", "Strength check", 0), check("athletics", "Athletics", withoutAbility(skills.athletics)),
      check("save", "Strength save", withoutAbility(saves.str)),
    ], "astralStrength");
    const options = (["wis", "dex", "str"] as const).map(ability => {
      const modifier = abilities[ability].modifier + kit.gear.strike;
      const bonus = kit.proficiency + modifier;
      return option(ability, "Use " + ability.toUpperCase(), `Attack ${bonus >= 0 ? "+" : ""}${bonus}. Reach +5 ft on your turn. Force damage.`, {
        ...(has("fists") ? { combo: true, target: "optional" as const } : {}),
        ...(kit.martial ? { roll: { ...dice(die, 1, modifier, "Force"), twos: has("fists") } }
          : { use: (use: MonkUse) => use.say(`${Math.max(0, 1 + modifier)} Force.`) }),
      });
    });
    add("arms", "Turn", "Astral strike", "Attack", options, "astralStrike");
    if (awakened && has("extra")) add("awakened", "Turn", "Astral Barrage", "Attack action", [
      option("three", "Make three attacks", "All three must use your astral arms.", {
        use: use => use.effect("barrage", "Astral Barrage · three arm attacks", "turn"),
      }),
    ], "barrage");
  }
  if (visage) {
    const skills = sheet.calculated.skills;
    add("visage", "Turn", "Wisdom of the Spirit", "With your visage active",
      (["insight", "intimidation"] as const).map(key => {
        const skill = skills[key];
        const label = key === "insight" ? "Insight" : "Intimidation";
        return option(key, label, "Roll with Advantage, keeping the higher d20.", {
          roll: { ...dice(20, 2, typeof skill.total === "number" ? skill.total : skill.derived, label), advantage: true },
        });
      }), "spirit");
    add("visage", "Subclass", "Word of the Spirit", "When speaking", [
      option("private", "Private message", "Only one creature you see within 60 ft can hear you.", { target: "optional" }),
      option("amplify", "Amplify", "All creatures within 600 ft can hear you."),
    ], "voice");
  }
  if (!body) return;
  add("body", "Defense", "Astral Deflect Energy", "Reaction to damage", [
    option("reduce", "Deflect", "Reduce this damage by at least 1.", {
      incoming: true, pick: pick("Damage type", ["Acid", "Cold", "Fire", "Force", "Lightning", "Thunder"]),
      roll: { ...dice(10, 1, wis, "Reduction"), minimum: 1 },
      use: use => use.say(`${Math.max(0, use.incoming - use.roll)} damage remains.`),
    }),
  ]);
  add("body", "Turn", "Empowered Arms", "On a hit with an astral arm · once on your turn", [
    option("extra", "Add Force damage", "Add one Martial Arts die to this hit.", {
      roll: dice(die, 1, 0, "Force"), blocked: effect("empoweredArms") ? usedThisTurn : undefined,
      use: use => use.effect("empoweredArms", "Empowered Arms used", "start", { locked: true }),
    }),
  ], "empoweredArms");
}
