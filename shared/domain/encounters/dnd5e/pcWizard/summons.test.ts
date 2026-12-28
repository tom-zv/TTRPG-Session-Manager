import { describe, expect, test } from "vitest";
import type { PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { codexPower, conjuredCreature } from "./summons.js";

const spell = (source: string, name: string, level = 3): PcSpell => ({
  id: "off-list" as PcSpellId, source, name, level, availability: "alwaysPrepared",
  magic: { school: "conjuration", castingUnit: "action", damage: [] },
});

describe("Planecaller's Codex across printings and spell sources", () => {
  test.each([
    ["XPHB", "Giant Insect"], ["PHB", "Find Steed"], ["XPHB", "Find Steed"], ["XPHB", "Planar Ally"],
    ["EFA", "Homunculus Servant"], ["AU", "Battle Familiar"], ["XGE", "Find Greater Steed"],
    ["XGE", "Summon Greater Demon"], ["XGE", "Infernal Calling"],
  ])("%s %s gives a creature, but no spirit stat block for Splintered Summons", (source, name) => {
    const page = spell(source, name);
    expect(conjuredCreature(page)).toBe("single");
    expect(codexPower(page)?.effect).toMatch(/Advantage/);
  });

  test.each([
    ["XPHB", "Summon Dragon"], ["FTD", "Summon Draconic Spirit"], ["TCE", "Summon Shadowspawn"],
    ["TCE", "Summon Beast"], ["XPHB", "Summon Beast"], ["AU", "Summon Plant"], ["AU", "Summon Dinosaur"],
  ])("%s %s has the spirit's stat block", (source, name) => {
    expect(conjuredCreature(spell(source, name))).toBe("spirit");
  });

  test.each([
    ["XPHB", "Summon Draconic Spirit"], ["TCE", "Summon Dragon"], ["XGE", "Summon Lesser Demons"],
    ["FRHoF", "Conjure Constructs"], ["FRHoF", "Deryan's Helpful Homunculi"], ["FRHoF", "Syluné's Viper"],
    ["XPHB", "Mordenkainen's Faithful Hound"], ["XPHB", "Guardian of Faith"], ["XPHB", "Web"],
  ])("%s %s is a different printing, multiple creatures or a spell effect", (source, name) => {
    expect(codexPower(spell(source, name))).toBeUndefined();
  });

  test.each(["Conjure Animals", "Conjure Minor Elementals", "Conjure Woodland Beings"])("%s can call one only on an earlier printing at a low enough rank", name => {
    const level = name === "Conjure Animals" ? 3 : 4;
    expect(codexPower(spell("XPHB", name, level))).toBeUndefined();
    const legacy = spell("PHB", name, level);
    expect(codexPower(legacy, level + 1)?.confirm).toMatch(/one creature/);
    expect(codexPower(legacy, level + 2)).toBeUndefined();
  });

  test.each(["Conjure Fey", "Conjure Elemental", "Conjure Celestial"])("%s made a creature before revision", name => {
    expect(codexPower(spell("XPHB", name))).toBeUndefined();
    expect(codexPower(spell("PHB", name))?.effect).toMatch(/Advantage/);
  });

  test("choice-dependent casts and imported identity", () => {
    for (const name of ["Find Familiar", "Gate", "Wish"]) {
      for (const source of ["XPHB", "PHB"]) expect(codexPower(spell(source, name))?.confirm).toBeTruthy();
    }
    const beast = spell("XPHB", "Summon Beast");
    expect(codexPower({ ...beast, magic: undefined })).toBeUndefined();
    expect(codexPower({ ...beast, magic: { ...beast.magic!, school: "illusion" } })).toBeUndefined();
  });
});
