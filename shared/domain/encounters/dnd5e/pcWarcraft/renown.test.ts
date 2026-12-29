import { describe, expect, test } from "vitest";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { pcCastingFixture } from "../pcCastingFixtures.testSupport.js";
import { druidFixture, plan, use } from "../pcDruid/fixture.testSupport.js";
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

  test("the Shaman printing contributes once and only the current Earthen Ring tier sets the discount", () => {
    const { build, play } = pcCastingFixture("guardian");
    build.classes[0].origin = { name: "Shaman", applied: ["effect.barbarian=XPHB", WARCRAFT_MARK + "azerothClass"] };
    expect(renown(build, play, "earthen").enabled).toBe(false);
    build.classes[0].origin = { name: "Renamed", applied: ["effect.barbarian=WoW", WARCRAFT_MARK + "azerothClass"] };
    for (const [score, tier, discount] of [[2, 0, 0], [3, 1, 0], [9, 1, 0], [10, 2, 10], [24, 2, 10], [25, 3, 15], [49, 3, 15], [50, 4, 25]]) {
      expect(renown(build, { ...play, warcraftRenown: { earthen: score - 3 } }, "earthen")).toMatchObject({ score, tier, discount, base: 3 });
    }
  });

  test("a Druid in Beast form must leave it before casting from the Earthen Ring Charm", () => {
    const ready = druidFixture(8, "moon", { play: { warcraftRenown: { optedIn: true, earthen: 10, earthenCharm: 1 } } });
    ready.context.capabilities.commands.push("warcraft");
    const beast = use(ready, { kind: "shape", form: 0 });
    const cast = { kind: "warcraft", action: { kind: "summonElemental" } } as const;
    expect(plan(beast, cast).ok).toBe(false);
    expect(plan(use(beast, { kind: "leave" }), cast).ok).toBe(true);
  });

  test("training respects the printed equivalents and offers only one tool per perk", () => {
    const { build } = pcCastingFixture("mastery");
    expect(trainingChoices("earthen", build, {})).toEqual([{ faction: "earthen", name: "Kalimag", subject: "language" }]);
    build.training.languages = ["Primordial", "Deep Speech", "Druidic"];
    expect(trainingChoices("earthen", build, {})).toEqual([]);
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
