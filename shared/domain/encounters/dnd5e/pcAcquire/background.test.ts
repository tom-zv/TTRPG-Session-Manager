import { describe, expect, test } from "vitest";
import type { PcBuild, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { pcAcquireChoices } from "./choices.js";
import { resolveAcquirePlan } from "./plan.js";
import { refreshPcOrigin } from "./refresh.js";
import { applyPcBackgroundCustom, pcOtherGrants, withoutPcBackgroundCustom } from "./background.js";
import { entity, option, ID, classOf, withClass } from "./fixtures.testSupport.js";

describe("a background's custom parts (O6, O7)", () => {
  const initiate = option(41, "feat", "Magic Initiate (Wizard)", { families: ["O"] });
  const sage = option(40, "background", "Sage", {
    metadata: { proficiencies: [
      { kind: "skill", value: "arcana", label: "Arcana" }, { kind: "skill", value: "history", label: "History" }, { kind: "tool", value: "calligraphers", label: "Calligrapher's Supplies" },
    ] },
    choices: [{ kind: "weightedAbility", key: "abilities", label: "Ability Scores", distributions: [[2, 1], [1, 1, 1]],
      values: [{ value: "con", label: "Constitution" }, { value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }] }],
    references: [{ relation: "grant", option: initiate }],
  });
  const BASE = entity.abilityScores;
  const held = (patch: Partial<PcBuild["background"] & object> = {}): PcBuild =>
    withClass(classOf(), { background: { name: "Sage", catalogId: 40, catalogRevision: 1, ...patch, choices: [] } });
  const feat: PcFeature = { id: "feature-alert" as PcFeatureId, name: "Alert", source: { name: "Alert", catalogId: 50 }, category: "feat", choices: [], paragraphs: [] };

  test("each custom part leaves the standard part it replaces out of the plan and out of the choices", () => {
    const build = held({ custom: { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }], feat: feat.id, skills: ["stealth", "athletics"], tools: ["Thieves' Tools"] } });
    const input = { build: { ...build, features: [feat] }, entity, characterLevel: 3 };
    const kinds = resolveAcquirePlan(sage, input).lines.map(line => `${line.kind}:${line.label}`);
    expect(kinds.some(kind => kind.startsWith("abilityIncrease"))).toBe(false);
    expect(kinds.some(kind => kind.startsWith("skill"))).toBe(false);
    expect(kinds.some(kind => kind.includes("Calligrapher"))).toBe(false);
    expect(kinds.some(kind => kind.includes("Magic Initiate"))).toBe(false);
    expect(pcAcquireChoices(sage, input).map(choice => choice.key)).not.toContain("abilities");
    // Without custom parts the same plan has them all.
    const standard = resolveAcquirePlan(sage, { build: held(), entity, characterLevel: 3 }).lines.map(line => line.kind);
    expect(standard).toEqual(expect.arrayContaining(["skill", "training", "feature"]));
    expect(pcAcquireChoices(sage, { build: held(), characterLevel: 3 }).map(choice => choice.key)).toContain("abilities");
  });

  test("a Compendium update keeps the background's custom parts, so the plan still leaves the replaced parts out (p4e-R1)", () => {
    const custom = { abilities: [{ ability: "str" as const, amount: 2 as const }, { ability: "dex" as const, amount: 1 as const }], feat: feat.id, skills: ["stealth" as const, "athletics" as const], tools: ["Thieves' Tools"] };
    const build: PcBuild = { ...held({ custom }), features: [feat] };
    const refreshed = refreshPcOrigin(build, "background", { ...sage, revision: 2 })!;
    expect(refreshed.background).toEqual({ name: "Sage", book: sage.source, catalogId: 40, catalogRevision: 2, custom, choices: [] });
    const input = { build: refreshed, entity, characterLevel: 3 };
    const kinds = resolveAcquirePlan(sage, input).lines.map(line => line.kind);
    expect(kinds).not.toEqual(expect.arrayContaining(["abilityIncrease"]));
    expect(kinds).not.toEqual(expect.arrayContaining(["skill"]));
    expect(resolveAcquirePlan(sage, input).lines.some(line => line.label.includes("Magic Initiate"))).toBe(false);
    expect(pcAcquireChoices(sage, input).map(choice => choice.key)).not.toContain("abilities");
  });

  test("Any ability on a held background takes its standard increases and their marks off, and adds the custom ones once", () => {
    const stored = held({ applied: ["choice.abilities.int", "choice.abilities.wis"] });
    const scores = { ...BASE, int: BASE.int + 2, wis: BASE.wis + 1 };
    const next = held({ applied: stored.background?.applied, custom: { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }] } });
    const result = applyPcBackgroundCustom(stored, next, { ...entity, abilityScores: scores }, sage);
    expect(result.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 2, dex: BASE.dex + 1 });
    expect(result.build.background?.applied).toBeUndefined();

    // An unrelated save of the same build counts nothing again.
    const again = applyPcBackgroundCustom(result.build, result.build, result.entity, sage);
    expect(again.entity.abilityScores).toEqual(result.entity.abilityScores);
    // Moving the increases counts only the difference; removing them takes exactly them off.
    const moved = applyPcBackgroundCustom(result.build, held({ custom: { abilities: [{ ability: "str", amount: 1 }, { ability: "con", amount: 1 }, { ability: "cha", amount: 1 }] } }), result.entity, sage);
    expect(moved.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 1, con: BASE.con + 1, cha: BASE.cha + 1 });
    const reset = applyPcBackgroundCustom(moved.build, held(), moved.entity, sage);
    expect(reset.entity.abilityScores).toEqual(BASE);
  });

  test("Any ability takes off the whole increase of an answer an update kept in part", () => {
    const applied = ["choice.abilities.int"];
    const choices = [{ key: "abilities", label: "Ability Scores", distribution: [2], selections: [{ key: "int", label: "Intelligence", weight: 2 }] }];
    const of = (patch: object): PcBuild => withClass(classOf(), { background: { name: "Sage", catalogId: 40, catalogRevision: 1, applied, choices, ...patch } });
    const result = applyPcBackgroundCustom(of({}), of({ custom: { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }] } }),
      { ...entity, abilityScores: { ...BASE, int: BASE.int + 2 } }, sage);
    expect(result.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 2, dex: BASE.dex + 1 });
    expect(result.build.background?.applied).toBeUndefined();
  });

  test("Any ability takes off only the points a standard increase gave under its maximum, and its record", () => {
    const stern = option(43, "background", "Stern", { metadata: { abilityIncreases: [{ ability: "str", amount: 2, ceiling: 20 }] } });
    const of = (patch: object): PcBuild => ({ ...withClass(), background: { name: "Stern", catalogId: 43, choices: [], ...patch } });
    const applied = ["fixed.str", "capped.str=1"];
    const result = applyPcBackgroundCustom(of({ applied }), of({ applied, custom: { abilities: [{ ability: "dex", amount: 2 }] } }),
      { ...entity, abilityScores: { ...BASE, str: 20 } }, stern);
    expect(result.entity.abilityScores).toEqual({ ...BASE, str: 19, dex: BASE.dex + 2 });
    expect(result.build.background?.applied).toBeUndefined();
  });

  test("Other proficiencies on a held background swaps its skills and tool for the custom ones", () => {
    const stored: PcBuild = { ...held(), skills: { arcana: { rank: "proficient" }, history: { rank: "proficient" } }, training: { ...held().training, tools: ["Calligrapher's Supplies"] } };
    const next: PcBuild = { ...stored, background: { ...stored.background!, custom: { skills: ["stealth", "athletics"], tools: ["Thieves' Tools"] } } };
    const { build } = applyPcBackgroundCustom(stored, next, entity, sage);
    const proficient = Object.entries(build.skills).filter(([, value]) => value?.rank === "proficient").map(([skill]) => skill).sort();
    expect(proficient).toEqual(["athletics", "stealth"]);
    expect(build.training.tools).toEqual(["Thieves' Tools"]);
  });

  test("Another feat on a held background takes the copy of its granted feat away; a replaced custom feat goes", () => {
    const copy: PcFeature = { id: "feature-initiate" as PcFeatureId, name: "Magic Initiate (Wizard)", source: { name: "Magic Initiate (Wizard)", catalogId: 41 }, category: "feat", choices: [], paragraphs: [] };
    const stored: PcBuild = { ...held(), features: [copy] };
    const next: PcBuild = { ...held({ custom: { feat: feat.id } }), features: [copy, feat] };
    const { build } = applyPcBackgroundCustom(stored, next, entity, sage);
    expect(build.features.map(entry => entry.name)).toEqual(["Alert"]);
    const other: PcFeature = { ...feat, id: "feature-lucky" as PcFeatureId, name: "Lucky" };
    const swapped = applyPcBackgroundCustom(build, { ...held({ custom: { feat: other.id } }), features: [...build.features, other] }, entity, sage);
    expect(swapped.build.features.map(entry => entry.name)).toEqual(["Lucky"]);
  });

  test("p4e-R3: a part that goes leaves what another held source gives: a class's fixed tool, a feat's pick, a class choice that needs it", () => {
    const thieves = { kind: "tool" as const, value: "thieves", label: "Thieves' Tools" };
    const rogue = option(10, "class", "Rogue", {
      metadata: { startingProficiencies: [thieves] },
      choices: [{ kind: "skill", key: "skills", label: "Skills", count: 2, values: [{ value: "stealth", label: "Stealth" }, { value: "acrobatics", label: "Acrobatics" }, { value: "deception", label: "Deception" }] }],
    });
    const criminal = option(42, "background", "Criminal", { metadata: { proficiencies: [{ kind: "skill", value: "stealth", label: "Stealth" }, { kind: "skill", value: "perception", label: "Perception" }, thieves] } });
    const skilled = option(51, "feat", "Skilled", { choices: [{ kind: "skill", key: "pick", label: "Skill", count: 1, values: [] }] });
    const pick: PcFeature = { ...feat, id: "feature-skilled" as PcFeatureId, name: "Skilled", source: { name: "Skilled", catalogId: 51 }, choices: [{ key: "pick", selections: [{ key: "history", label: "History" }] }] };
    // Rogue's two picks were Stealth and Acrobatics; Criminal gave Perception (and Stealth again); the feat gave History.
    const stored: PcBuild = {
      ...withClass(classOf({ level: 1 }), { startingClassId: ID, background: { name: "Criminal", catalogId: 42, choices: [] } }), features: [pick],
      skills: { stealth: { rank: "proficient" }, acrobatics: { rank: "proficient" }, perception: { rank: "proficient" }, history: { rank: "proficient" } },
      training: { ...withClass().training, tools: ["Thieves' Tools"] },
    };
    const others = pcOtherGrants(stored, new Map([[10, rogue], [51, skilled]]));
    const next: PcBuild = { ...stored, background: { ...stored.background!, custom: { skills: ["athletics", "history"], tools: ["Navigator's Tools"] } } };
    const { build } = applyPcBackgroundCustom(stored, next, entity, criminal, others);
    const proficient = Object.entries(build.skills).filter(([, value]) => value?.rank === "proficient").map(([skill]) => skill).sort();
    // Stealth stays for the Rogue's choice (only Acrobatics is left of its list); Perception goes; History stays for the feat.
    expect(proficient).toEqual(["acrobatics", "athletics", "history", "stealth"]);
    expect(build.training.tools).toEqual(["Thieves' Tools", "Navigator's Tools"]);
    // Taking the custom part away again leaves History, which the feat gives.
    const reset = applyPcBackgroundCustom(build, { ...build, background: { name: "Criminal", catalogId: 42, choices: [] } }, entity, criminal, pcOtherGrants(build, new Map([[10, rogue], [51, skilled]])));
    expect(reset.build.skills.history?.rank).toBe("proficient");
    expect(reset.build.skills.athletics?.rank).toBe("none");
    expect(reset.build.training.tools).toEqual(["Thieves' Tools"]);
  });

  test("C14-6-R9: a class's stored pick stays with the rest of its list held, and only the slots left open count by list", () => {
    const values = ["stealth", "acrobatics", "deception"].map(value => ({ value, label: value }));
    const tools = ["lute", "drum", "flute"].map(value => ({ value: `tool:${value}`, label: value }));
    const bard = option(10, "class", "Bard", { choices: [{ kind: "skill", key: "skills", label: "Skills", count: 2, values },
      { kind: "proficiency", key: "tools", label: "Tools", count: 2, values: tools }] });
    const criminal = option(42, "background", "Criminal", { metadata: { proficiencies: [{ kind: "skill", value: "stealth", label: "Stealth" }, { kind: "tool", value: "lute", label: "lute" }] } });
    const custom = (skills: string[], picked: string[]) => {
      const answers = [{ key: "skills", selections: skills.map(key => ({ key, label: key })) }, { key: "tools", selections: picked.map(key => ({ key: `tool:${key}`, label: key })) }];
      const base = withClass(classOf({ level: 1 }), { startingClassId: ID, background: { name: "Criminal", catalogId: 42, choices: [] } });
      const stored: PcBuild = { ...base, classes: [{ ...base.classes[0], origin: { ...base.classes[0].origin, choices: answers } }],
        skills: { stealth: { rank: "proficient" }, acrobatics: { rank: "proficient" }, deception: { rank: "proficient" } }, training: { ...base.training, tools: ["lute", "drum", "flute"] } };
      const { build } = applyPcBackgroundCustom(stored, { ...stored, background: { ...stored.background!, custom: { skills: ["history"], tools: ["Dice Set"] } } }, entity, criminal, pcOtherGrants(stored, new Map([[10, bard]])));
      return [build.skills.stealth?.rank, build.training.tools.includes("lute")];
    };
    expect(custom(["stealth", "acrobatics"], ["lute", "drum"])).toEqual(["proficient", true]);
    expect(custom(["acrobatics", "deception"], ["drum", "flute"])).toEqual(["none", false]);
    // One slot unanswered: another held value of the list can be it.
    expect(custom(["acrobatics"], ["drum"])).toEqual(["none", false]);
    expect(custom([], [])).toEqual(["none", false]);
  });

  test("a skill an edit added to the background since it was taken stays when custom skills replace the standard ones", () => {
    const edited = { ...option(43, "background", "Scout", { metadata: { proficiencies: [{ kind: "skill", value: "stealth", label: "Stealth" }, { kind: "skill", value: "perception", label: "Perception" }] } }), revision: 2 };
    // Perception was typed before the edit: only Stealth is marked as the background's.
    const stored: PcBuild = { ...withClass(), background: { name: "Scout", catalogId: 43, catalogRevision: 1, choices: [], applied: ["own.skill:stealth"] },
      skills: { stealth: { rank: "proficient" }, perception: { rank: "proficient" } } };
    const { build } = applyPcBackgroundCustom(stored, { ...stored, background: { ...stored.background!, custom: { skills: ["athletics", "history"] } } }, entity, edited);
    expect([build.skills.stealth?.rank, build.skills.perception?.rank]).toEqual(["none", "proficient"]);
  });

  test("p4e-R4: a later save of the same custom parts does not bring back a skill or tool the player took away", () => {
    const stored: PcBuild = { ...held({ custom: { skills: ["stealth", "athletics"], tools: ["Thieves' Tools"] } }), skills: { athletics: { rank: "proficient" } } };
    const { build } = applyPcBackgroundCustom(stored, stored, entity, sage);
    expect(build.skills.stealth?.rank ?? "none").toBe("none");
    expect(build.training.tools).toEqual([]);
  });

  test("a typed background's parts go when they are taken away, and the scores lose exactly its increases", () => {
    const typed: PcBuild = {
      ...withClass(classOf(), { background: { name: "Lamplighter", custom: { abilities: [{ ability: "str", amount: 1 }, { ability: "con", amount: 1 }, { ability: "cha", amount: 1 }], skills: ["history"], tools: ["Lamp oil kit"] } } }),
      skills: { history: { rank: "proficient" } },
    };
    const added = applyPcBackgroundCustom(null, typed, entity);
    expect(added.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 1, con: BASE.con + 1, cha: BASE.cha + 1 });
    expect(added.build.training.tools).toContain("Lamp oil kit");
    const gone = withoutPcBackgroundCustom(added.build, added.entity);
    expect(gone.entity.abilityScores).toEqual(BASE);
    expect(gone.build.skills.history?.rank ?? "none").toBe("none");
    expect(gone.build.training.tools).not.toContain("Lamp oil kit");
  });
});
