import { describe, expect, test } from "vitest";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { pcCastingFixture } from "../pcCastingFixtures.testSupport.js";
import { WIZARD_MARK } from "../pcWizard/features.js";
import { arcanaPrice, kirinArcana } from "./arcana.js";
import { WARCRAFT_MARK, warcraftSetting } from "./identity.js";
import { renown } from "./renown.js";
import { trainingChoices } from "./training.js";

describe("Azeroth setting and training", () => {
  test("the language table must be a real Warcraft choice. A spell, title or unlinked name cannot activate the setting", () => {
    const { build, play } = pcCastingFixture("mastery");
    build.classes[0].origin = { name: "Mage" };
    const active = (table?: string) => warcraftSetting(Object.assign(structuredClone(build), { originLanguages: { table } }));
    expect([warcraftSetting(build), active(), active("standard"), active("other")]).toEqual([false, false, false, false]);
    expect([active("unaffiliated"), active("alliance"), active("horde")]).toEqual([true, true, true]);
    expect(renown(build, { ...play, warcraftRenown: { optedIn: true } }, "kirin").score).toBe(0);
    build.classes[0].origin.applied = [WIZARD_MARK + "wizard", WARCRAFT_MARK + "azerothClass"];
    const both: PcPlayState = { ...play, warcraftRenown: { optedIn: true as const, dalaran: true as const, kirin: -4 } };
    expect(renown(build, both, "kirin")).toMatchObject({ score: 0, base: 4, tier: 0 });
    delete both.warcraftRenown!.dalaran;
    expect(renown(build, both, "kirin")).toMatchObject({ score: 0, base: 3, remaining: 0 });
  });

  test("training respects the printed equivalents and offers only one tool per perk", () => {
    const { build } = pcCastingFixture("mastery");
    build.training.languages = ["Primordial", "Deep Speech", "Druidic"];
    const options = trainingChoices("kirin", build, { courses: [{ faction: "kirin", name: "Cittern", subject: "tool", days: 30 }] });
    const names = options.map(row => row.name);
    for (const key of ["Kalimag", "Shath'Yar", "Druidic", "Cittern", "Smith's Tools"]) expect(names).not.toContain(key);
    expect(names).toEqual(expect.arrayContaining(["Taur-ahe", "Pandaren", "Titan", "Orcish", "Hara'ni"]));
    expect(trainingChoices("cenarion", build, {}).map(row => row.name)).toEqual(["Nature"]);
  });

  test("the Arcana tier includes lower rarities, excludes Armaments, and prices scrolls and other consumables separately", () => {
    const all = kirinArcana(4);
    expect(new Set(all).size).toBe(all.length);
    expect(all).not.toContain("Holy Avenger");
    expect(kirinArcana(3)).toContain("Hat of Wizardry");
    expect(kirinArcana(3)).not.toContain("Spell Scroll (Level 9)");
    expect(arcanaPrice("Spell Scroll (Cantrip)")?.gp).toBe(30);
    expect(arcanaPrice("Spell Scroll (Level 9)")?.gp).toBe(100_000);
    expect(arcanaPrice("Potion of Cloud Giant Strength")?.gp).toBe(20_000);
    expect(arcanaPrice("Staff of the Magi")?.gp).toBe(200_000);
  });
});
