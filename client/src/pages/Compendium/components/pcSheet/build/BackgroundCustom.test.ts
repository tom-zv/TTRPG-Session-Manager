import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { heldBesides, partOfChoice, toolChips } from "./BackgroundCustom.js";

const background = (id: number, name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail => ({
  id, kind: "background", name, source: "IRONVALE", origin: "homebrew", sections: [], references: [], metadata: {}, choices: [], ...patch,
});
/** Instruments as the import lists them: each value names its Compendium item. */
const busker = background(82, "Busker", { choices: [{ kind: "proficiency", key: "instrument", label: "Musical instrument", count: 1, values: [
  { value: "lute", label: "Lute", item: { name: "Lute", source: "XPHB" } }, { value: "drum", label: "Drum", item: { name: "Drum", source: "XPHB" } },
] }] });
const sage = background(40, "Sage", { metadata: { proficiencies: [{ kind: "tool", value: "calligrapher", label: "Calligrapher's Supplies" }] } });
const labels = (chips: ReturnType<typeof toolChips>) => chips.map(chip => chip.pick.label);

describe("the tools a custom tool part offers (owner's eye)", () => {
  test("the background's own Compendium tools, with their items, in place of the rules' English list", () => {
    const chips = toolChips(busker, []);
    expect(labels(chips)).toEqual(["Lute", "Drum"]);
    expect(chips[0].item).toEqual({ name: "Lute", source: "XPHB" });
  });

  test("another loaded option's Compendium tools are offered after the background's own", () => {
    expect(labels(toolChips(sage, [], [sage, busker]))).toEqual(["Calligrapher's Supplies", "Lute", "Drum"]);
  });

  test("a substitute for a fixed grant is not one of the background's own tools, and goes with the proficiencies part (C14-6)", () => {
    const instead = (category: "skill" | "tool", value: string) => ({ kind: "proficiency" as const, key: `${category}-instead`, label: "Instead", count: 1, substituteFor: category,
      values: [{ category, value: `${category}:${value.toLowerCase()}`, label: value }] });
    const criminal = background(91, "Criminal", { choices: [instead("skill", "Arcana"), instead("tool", "Lute")] });
    expect(labels(toolChips(criminal, [], [], [{ name: "Drum", source: "PHB" }]))).toEqual(["Drum"]);
    expect(criminal.choices.map(choice => partOfChoice(choice))).toEqual(["proficiencies", "proficiencies"]);
    // A tool on the substitute's list, held from elsewhere, is the character's own. One taken as the substitute is the background's.
    const held = (choices: PcFeatureChoice[]) => heldBesides({ background: { name: "Criminal", catalogId: 91, choices }, skills: { arcana: { rank: "proficient" } },
      training: { tools: ["Lute"] } } as unknown as PcBuild, criminal);
    expect(held([])).toMatchObject({ skills: ["arcana"], tools: ["Lute"] });
    expect(held([{ key: "tool-instead", selections: [{ key: "tool:lute", label: "Lute" }] }, { key: "skill-instead", selections: [{ key: "skill:arcana", label: "Arcana" }] }]))
      .toMatchObject({ skills: [], tools: [] });
  });

  test("with no Compendium tools loaded, the rules' list is the fallback; a typed pick stays", () => {
    const chips = labels(toolChips(undefined, ["Lamp oil kit"]));
    expect(chips).toEqual(expect.arrayContaining(["Smith's Tools", "Thieves' Tools", "Lamp oil kit"]));
    expect(chips.at(-1)).toBe("Lamp oil kit");
  });
});

describe("the tools held besides a house's own (14b-R5)", () => {
  const tool = (value: string, house: string) => ({ kind: "tool" as const, value, label: value, branch: { groupId: "house", alternativeId: house } });
  const agent = background(90, "House Agent", { metadata: {
    groups: [{ id: "house", label: "Your house", alternatives: [{ id: "cannith", label: "Cannith" }, { id: "phiarlan", label: "Phiarlan" }] }],
    proficiencies: [tool("Tinker's Tools", "cannith"), tool("Disguise Kit", "phiarlan")],
  } });
  const build = (house: string) => ({
    background: { name: "House Agent", catalogId: 90, choices: [{ key: "branch.house", selections: [{ key: house, label: house }] }] },
    skills: {}, training: { tools: ["Tinker's Tools", "Disguise Kit"] },
  }) as unknown as PcBuild;

  test("only the selected house's tools are the background's: another house's held tool is the character's own", () => {
    expect(heldBesides(build("cannith"), agent).tools).toEqual(["Disguise Kit"]);
    expect(heldBesides(build("phiarlan"), agent).tools).toEqual(["Tinker's Tools"]);
  });
});
