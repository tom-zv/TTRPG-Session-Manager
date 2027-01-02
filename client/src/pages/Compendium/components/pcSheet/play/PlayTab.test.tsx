import { weaponBonus } from "shared/domain/dnd5e/statChange.js";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pcCastingFixture } from "shared/domain/encounters/dnd5e/pcCastingFixtures.testSupport.js";
import { pcFeatSpellSlotMark } from "shared/domain/encounters/dnd5e/pcFeatSpellSlot.js";
import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { type PcCommandOutcome } from "../adapter.js";
import { boundNeris, emptyCaster, NERIS_IDS, nerisVoss, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { applyLocally, deferred, renderSheet } from "../testSupport/renderSheet.js";
import { http } from "msw";
import type { PcArmorId, PcAttackId, PcClassId, PcFeature, PcFeatureId, PcManualPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { testCampaign, testUser } from "src/test/render.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { PlayTab } from "./PlayTab.js";
import { CatalogSpellPreviews } from "./SpellActionPreview.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

afterEach(() => {
  vi.useRealTimers();
});

const region = (name: string | RegExp) => screen.getByRole("region", { name });
/** The ways to cast, in order, offered by an open cast popup. */
const castChoices = (popup: HTMLElement) => within(within(popup).getByRole("group")).getAllByRole("button");

describe("Play on a wide sheet", () => {
  test("untrained armor marks the affected checks, saves, initiative and attacks without changing the totals", () => {
    const build = structuredClone(nerisVoss.build);
    for (const { origin } of build.classes) Object.assign(origin, { book: "XPHB", catalogRevision: 1 });
    build.training.armor = ["Light"];
    const sheet = reprojectSheet(nerisVoss, { build, inventory: [
      { rowId: "r-suit", name: "Plate Armor", equipped: true, quantity: 1, rules: { category: "heavy armor" } },
    ] });
    renderSheet(<PlayTab layout="wide" />, { sheet });
    expect(screen.getByText(/lack training with heavy armor/)).toBeVisible();
    const skills = within(region("Skills"));
    expect(skills.getByRole("button", { name: /Acrobatics, Disadvantage/ })).toBeVisible();
    expect(skills.getByRole("button", { name: /Athletics, Disadvantage/ })).toBeVisible();
    expect(skills.queryByRole("button", { name: /Arcana, Disadvantage/ })).toBeNull();
    expect(screen.getByText("Initiative").nextElementSibling).toHaveTextContent("Disadvantage");
    expect(screen.getAllByTitle("Disadvantage from untrained armor").filter(row => row.closest("td"))).toHaveLength(4);
    expect(screen.getAllByText(/Disadvantage · armor/).length).toBeGreaterThan(0);
  });

  test("shows all 18 skills with Arcana +10 marked Expertise", () => {
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const skillsRegion = region("Skills");
    const skills = within(within(skillsRegion).getByRole("list")).getAllByRole("button");
    expect(skills).toHaveLength(18);
    const arcana = within(skillsRegion).getByRole("button", { name: /arcana/i });
    expect(arcana).toHaveTextContent("+10");
    expect(arcana).toHaveTextContent("INT");
    expect(arcana).toHaveTextContent("Expertise");
  });

  test("Features suggests class, subclass, feat and custom entries and leaves species, background and timed entries out", () => {
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const features = within(region("Features"));
    for (const name of ["Arcane Recovery", "Potent Cantrip", "Eldritch Invocations", "Magic Initiate (Wizard)", "Skill Expert", "Ink-Stained Familiar"]) {
      expect(features.getByRole("button", { name })).toBeInTheDocument();
    }
    for (const name of ["Fey Ancestry", "Elven Lineage", "Magical Cunning"]) {
      expect(features.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(within(region("Actions")).getByRole("button", { name: "Magical Cunning" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("choosing Play features saves only the choices that differ from the suggestion", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    await user.click(screen.getByRole("button", { name: "Choose features for Play" }));
    const chooser = within(screen.getByRole("dialog", { name: "Choose features for Play" }));
    expect(chooser.queryByRole("checkbox", { name: /Fey Ancestry/ })).not.toBeInTheDocument();
    expect(chooser.getByRole("checkbox", { name: /Potent Cantrip/ })).toBeChecked();
    expect(chooser.getByRole("checkbox", { name: /Magical Cunning/ })).not.toBeChecked();

    await user.click(chooser.getByRole("checkbox", { name: /Potent Cantrip/ }));
    await user.click(chooser.getByRole("checkbox", { name: /Magical Cunning/ }));
    await user.click(chooser.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Choose features for Play" })).not.toBeInTheDocument());
    expect(recorder.saves).toHaveLength(1);
    const pinned = recorder.saves[0].build.features.filter(feature => feature.pinned !== undefined)
      .map(feature => [feature.name, feature.pinned]);
    expect(pinned).toEqual([["Potent Cantrip", false], ["Magical Cunning", true]]);
    const features = within(region("Features"));
    expect(features.queryByRole("button", { name: "Potent Cantrip" })).not.toBeInTheDocument();
    expect(features.getByRole("button", { name: "Magical Cunning" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose features for Play" })).toHaveFocus();
  });

  test("without permission to edit the build, Play offers no feature chooser", () => {
    renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(nerisVoss, { context: readOnlyContext() }) });
    expect(region("Features")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choose features for Play" })).not.toBeInTheDocument();
  });

  test("hovering a name opens its full text after the preview delay", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    await user.hover(within(region("Features")).getByRole("button", { name: "Potent Cantrip" }));
    await act(async () => vi.advanceTimersByTime(300));
    expect(screen.getByRole("dialog", { name: "Potent Cantrip" }))
      .toHaveTextContent("Damaging cantrips deal half damage on a miss or a successful save.");
  });

  test("a rule or condition an import marked in a feature's text is words on the sheet", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, features: nerisVoss.build.features.map(feature =>
      feature.name === "Potent Cantrip" ? { ...feature, paragraphs: ["Take the {@rule Dodge|XPHB|action} action while {@condition prone|XPHB|Prone}."] } : feature) } });
    renderSheet(<PlayTab layout="wide" />, { sheet });
    await user.click(within(region("Features")).getByRole("button", { name: "Potent Cantrip" }));
    const preview = screen.getByRole("dialog", { name: "Potent Cantrip" });
    expect(preview).toHaveTextContent("Take the Dodge action while Prone.");
    expect(within(preview).queryByRole("button", { name: /Dodge|Prone/ })).not.toBeInTheDocument();
  });

  test("from the keyboard, Enter pins a feature preview and Escape closes it and returns focus to the name", async () => {
    // jsdom's :focus-visible heuristic depends on earlier tests' events, so the focus peek itself is
    // not asserted; Enter pins whether or not a peek opened.
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const name = within(region("Features")).getByRole("button", { name: "Eldritch Invocations" });
    act(() => name.focus());
    await user.keyboard("{Enter}");
    const preview = screen.getByRole("dialog", { name: "Eldritch Invocations" });
    expect(preview).toHaveTextContent("You gain eldritch invocations of your choice.");
    expect(screen.getByRole("button", { name: "Close Eldritch Invocations" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Eldritch Invocations" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();
  });

  // Sneak Attack's text prints only the first die: the preview gives the current one, as Features does.
  test("a feature preview shows the current dice", async () => {
    const user = userEvent.setup();
    const sneak: PcCatalogOptionDetail = {
      id: 1961, kind: "classFeature", name: "Sneak Attack", source: "XPHB", origin: "imported", level: 1, sections: [{ text: "Extra 1d6 damage." }],
      metadata: { featureDice: Array.from({ length: 20 }, (_, index) => ({ count: Math.ceil((index + 1) / 2), faces: 6 as const })) }, choices: [], references: [],
    };
    const classId = "class-rogue" as PcClassId;
    const featureId = "feature-sneak" as PcFeatureId;
    const held = {
      ...emptyCaster.build, startingClassId: classId, levels: [],
      classes: [{ id: classId, origin: { name: "Rogue", choices: [] }, level: 5, hitDie: 8 as const }],
      features: [{ id: featureId, name: sneak.name, category: "class" as const, classId, level: 1, source: { name: sneak.name, catalogId: sneak.id }, choices: [], paragraphs: ["Extra 1d6 damage."] }],
    };
    const build = acquireAsServer(held, emptyCaster.entity, [{ optionId: sneak.id, classId, featureId, keys: [`${sneak.id}:featureDice:dice`] }], new Map([[sneak.id, sneak]]));
    renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(emptyCaster, { build }) });
    await user.click(within(region("Features")).getByRole("button", { name: "Sneak Attack" }));
    expect(screen.getByRole("dialog", { name: "Sneak Attack" })).toHaveTextContent("3d6");
  });

  test("Open in Features switches to the feature in Features", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    renderSheet(<PlayTab layout="wide" onTabChange={onTabChange} />, { sheet: nerisVoss });
    await user.click(within(region("Features")).getByRole("button", { name: "Magic Initiate (Wizard)" }));
    const preview = screen.getByRole("dialog", { name: "Magic Initiate (Wizard)" });
    expect(preview).toHaveTextContent("Granted by Sage");
    await user.click(within(preview).getByRole("button", { name: "Open in Features" }));
    expect(onTabChange).toHaveBeenCalledWith("features", { featureId: NERIS_IDS.magicInitiate });
    expect(screen.queryByRole("dialog", { name: "Magic Initiate (Wizard)" })).not.toBeInTheDocument();
  });

  test("lists senses with Passive Perception and Training on desktop, and shows spell slot chips with Spells link", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    renderSheet(<PlayTab layout="wide" onTabChange={onTabChange} />, { sheet: nerisVoss });
    const senses = within(region("Senses & training"));
    expect(senses.getByText(`Passive Perception ${nerisVoss.calculated.passivePerception.total}`)).toBeInTheDocument();
    for (const language of ["Common", "Elvish", "Draconic"]) {
      expect(senses.getByText(language)).toBeInTheDocument();
    }
    const limited = within(region("Limited uses"));
    expect(limited.getByLabelText("Level 1 spell slots: 3 of 4 remaining")).toBeInTheDocument();
    await user.click(limited.getByRole("button", { name: "Spells →" }));
    expect(onTabChange).toHaveBeenCalledWith("spells");
  });

  test("By ability groups each skill under the ability it uses, with that ability's modifier", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const skillsRegion = region("Skills");
    await user.click(within(skillsRegion).getByRole("button", { name: "By ability" }));
    const intelligence = within(skillsRegion).getByRole("region", { name: "Intelligence skills" });
    expect(within(intelligence).getByRole("heading")).toHaveTextContent(`Intelligence${nerisVoss.calculated.abilities.int.modifier >= 0 ? "+" : "−"}`);
    expect(within(intelligence).getByRole("button", { name: /arcana/i })).toHaveTextContent("+10");
    expect(within(intelligence).queryByRole("button", { name: /athletics/i })).not.toBeInTheDocument();
    expect(within(within(skillsRegion).getByRole("region", { name: "Strength skills" })).getByRole("button", { name: /athletics/i }))
      .toBeInTheDocument();
    expect(within(skillsRegion).queryByRole("region", { name: "Constitution skills" })).not.toBeInTheDocument();
    const grouped = within(skillsRegion).getAllByRole("region").flatMap(group => within(group).getAllByRole("button"));
    expect(grouped).toHaveLength(18);
    expect(within(skillsRegion).getAllByRole("region").map(group => group.getAttribute("aria-label")))
      .toEqual(["Strength skills", "Dexterity skills", "Wisdom skills", "Intelligence skills", "Charisma skills"]);
  });

  test("the AC crest previews where the number comes from", async () => {
    const user = userEvent.setup();
    const { calculated } = nerisVoss, [mageArmor] = calculated.ac.options;
    const ac = { ...calculated.ac, options: [{ ...mageArmor, id: "plate" as PcArmorId, label: "Borrowed plate", condition: "At court", total: 18 }, mageArmor] };
    renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} layout="wide" />, { sheet: { ...nerisVoss, calculated: { ...calculated, ac } } });
    await user.click(within(region("Combat vitals")).getByRole("button", { name: new RegExp(`Armor Class ${ac.total}\\b`) }));
    const preview = screen.getByRole("dialog", { name: new RegExp(`^Armor Class ${ac.total}\\b`) });
    // Neris wears Mage Armor (fixtures).
    expect(within(preview).getByRole("list", { name: "Counts" })).toHaveTextContent("Mage Armor");
    const saved = within(within(preview).getByRole("list", { name: "Saved armor" })).getAllByRole("listitem");
    expect(saved.map(row => row.textContent.includes("(in use)"))).toEqual([false, true]);
    expect(saved[0]).toHaveTextContent("Borrowed plateAt court18");
    expect(saved[1]).toHaveTextContent(mageArmor.label);
  });

  test("filters skills with the All / Proficient toggle and opens skill derivation preview", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const skillsRegion = region("Skills");
    const skillButtons = () => within(within(skillsRegion).getByRole("list")).getAllByRole("button");
    const allToggle = within(skillsRegion).getByRole("button", { name: "All" });
    const proficientToggle = within(skillsRegion).getByRole("button", { name: "Proficient" });
    expect(allToggle).toHaveAttribute("aria-pressed", "true");
    expect(proficientToggle).toHaveAttribute("aria-pressed", "false");

    await user.click(proficientToggle);
    expect(proficientToggle).toHaveAttribute("aria-pressed", "true");
    expect(skillButtons()).toHaveLength(5);
    expect(within(skillsRegion).queryByRole("button", { name: /athletics/i })).not.toBeInTheDocument();

    await user.click(within(skillsRegion).getByRole("button", { name: /arcana/i }));
    const preview = screen.getByRole("dialog", { name: /arcana/i });
    expect(preview).toHaveTextContent("Intelligence modifier");
    expect(preview).toHaveTextContent("Expertise");
    await user.keyboard("{Escape}");

    await user.click(allToggle);
    expect(skillButtons()).toHaveLength(18);
  });

  test("08-R2: the speed and other speeds are the calculated ones: an item, an accepted flight and the stat block's base", () => {
    const owlin = { ...nerisVoss.build, species: { name: "Owlin", catalogId: 9001, choices: [], applied: ["effect.walking=fly"] } };
    const flying = reprojectSheet(nerisVoss, { build: owlin });
    const { unmount } = renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} layout="wide" />, { sheet: flying });
    expect(within(region("Combat vitals")).getByText("Speed").nextElementSibling).toHaveTextContent("30 ft");
    expect(screen.getByText("fly 30 ft")).toBeInTheDocument();
    unmount();
    const sheet = reprojectSheet(nerisVoss, {
      build: owlin,
      inventory: [{ rowId: "r-boots", name: "Boots of Striding", quantity: 1, equipped: true, rules: { effects: [{ kind: "gives", to: "speed", mode: "walk", amount: 50 }] } }],
    });
    expect([sheet.entity.speeds, sheet.calculated.speeds]).toEqual([{ walk: 30 }, { walk: 50, fly: 50 }]);
    renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} layout="wide" />, { sheet });
    expect(within(region("Combat vitals")).getByText("Speed").nextElementSibling).toHaveTextContent("50 ft");
    expect(screen.getByText("fly 50 ft")).toBeInTheDocument();
  });

  test("the AC crest names the worn armor that makes the total, and No armor only without one", () => {
    const build = { ...nerisVoss.build, armor: { options: [], manual: null } };
    const mail = {
      rowId: "r-mail", name: "Chain Mail", quantity: 1, equipped: true,
      rules: { category: "heavy armor", effects: [{ kind: "base" as const, to: "ac" as const, base: 16, abilities: [] }] },
    };
    const shield = {
      rowId: "r-shield", name: "Shield", quantity: 1, equipped: true,
      rules: { category: "shield", effects: [{ kind: "add" as const, to: "ac" as const, amount: 2 }] },
    };
    const vitals = () => within(region("Combat vitals"));
    const { unmount } = renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(nerisVoss, { build, inventory: [mail, shield] }) });
    expect(vitals().getByRole("button", { name: "Armor Class 18" })).toBeVisible();
    expect(vitals().getByText("Chain Mail")).toBeVisible();
    expect(vitals().queryByText("No armor")).toBeNull();
    unmount();
    renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(nerisVoss, { build, inventory: [{ ...mail, equipped: false }, shield] }) });
    expect(vitals().getByText("No armor")).toBeVisible();
  });

  test.each([
    ["puts away", true, 18, "16 without", 16], ["takes up", false, 16, "18 with shield", 18],
  ])("the AC card %s the shield on a tap", async (_, equipped, before, press, after) => {
    const user = userEvent.setup();
    const build = { ...nerisVoss.build, armor: { options: [], manual: null } };
    const inventory = [
      { rowId: "r-mail", name: "Chain Mail", quantity: 1, equipped: true,
        rules: { category: "heavy armor", effects: [{ kind: "base" as const, to: "ac" as const, base: 16, abilities: [] }] } },
      { rowId: "r-shield", name: "Shield", quantity: 1, equipped,
        rules: { category: "shield", effects: [{ kind: "add" as const, to: "ac" as const, amount: 2 }] } },
    ];
    renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(nerisVoss, { build, inventory }), editsInventory: true });
    const vitals = within(region("Combat vitals"));
    await user.click(vitals.getByRole("button", { name: `Armor Class ${before}` }));
    await user.click(screen.getByRole("button", { name: press }));
    expect(await vitals.findByRole("button", { name: `Armor Class ${after}` })).toBeVisible();
  });

  test("the AC crest names a robe that beats the chosen formula, and says which item does not count beside armor", async () => {
    const user = userEvent.setup();
    const build = {
      ...nerisVoss.build, species: { name: "Training", applied: ["effect.armor=formula:barbarian"] },
      armor: { options: [], manual: null, selectedId: PC_ARMOR_FORMULAS.barbarian.id },
    };
    const robe = {
      rowId: "r-robe", name: "Robe of the Archmagi", quantity: 1, equipped: true,
      rules: { effects: [{ kind: "base" as const, to: "ac" as const, base: 15, abilities: ["dex" as const], needs: "noArmor" as const }] },
    };
    const mail = {
      rowId: "r-mail", name: "Chain Mail", quantity: 1, equipped: true,
      rules: { category: "heavy armor", effects: [{ kind: "base" as const, to: "ac" as const, base: 16, abilities: [] }] },
    };
    const vitals = () => within(region("Combat vitals"));
    const { unmount } = renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(nerisVoss, { build, inventory: [robe] }) });
    expect(vitals().getByText("Robe of the Archmagi")).toBeVisible();
    unmount();
    renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(nerisVoss, { build, inventory: [robe, mail] }) });
    expect(vitals().getByText("Chain Mail")).toBeVisible();
    await user.click(vitals().getByRole("button", { name: /^Armor Class 16/ }));
    expect(screen.getByRole("list", { name: "Does not count" })).toHaveTextContent("Robe of the Archmagi");
  });

  test("lists the defenses of worn items with the typed ones, each once, and drops them with the item", () => {
    const resisting = (name: string, value: string, equipped = true) => ({
      rowId: `r-${name}`, name, quantity: 1, equipped,
      rules: { effects: [{ kind: "defense" as const, mode: "resist" as const, value }, { kind: "defense" as const, mode: "conditionImmune" as const, value: "frightened" }] },
    });
    const entity = {
      ...nerisVoss.entity, resistances: [{ damageType: "Cold" }, { damageType: "fire", conditionNote: "while raging" }],
      immunities: [{ damageType: "poison" }],
    };
    const chips = (label: string) => {
      const term = screen.queryByText(label);
      return term && within(term.nextElementSibling as HTMLElement).getAllByText(/./).map(chip => chip.textContent);
    };
    const { unmount } = renderSheet(<PlayTab layout="wide" />, {
      sheet: reprojectSheet(nerisVoss, { entity, inventory: [resisting("Chain Mail of Cold Resistance", "cold"), resisting("Ring of Acid Resistance", "acid")] }),
    });
    expect(chips("Resistances")).toEqual(["Cold", "fire (while raging)", "acid"]);
    expect(chips("Immunities")).toEqual(["poison"]);
    expect(chips("Condition immunities")).toEqual(["frightened"]);
    unmount();
    renderSheet(<PlayTab layout="wide" />, {
      sheet: reprojectSheet(nerisVoss, { entity, inventory: [resisting("Ring of Acid Resistance", "acid", false)] }),
    });
    expect(chips("Resistances")).toEqual(["Cold", "fire (while raging)"]);
    expect(screen.queryByText("Condition immunities")).toBeNull();
  });

  test("item bonuses carry their item's name in the Armor Class and skill previews", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(nerisVoss, {
      inventory: [{
        rowId: "r-cloak", name: "Cloak of Protection", quantity: 1, copy: { attuned: true },
        rules: { requiresAttunement: true, effects: [{ kind: "add", to: "ac", amount: 1 }, { kind: "add", to: "check", amount: 1 }] },
      }],
    });
    renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} layout="wide" />, { sheet });
    const { ac } = sheet.calculated;
    expect(ac.total).toBe(nerisVoss.calculated.ac.total + 1);
    await user.click(within(region("Combat vitals")).getByRole("button", { name: new RegExp(`Armor Class ${ac.total}\\b`) }));
    const armor = screen.getByRole("dialog", { name: new RegExp(`^Armor Class ${ac.total}\\b`) });
    expect(within(armor).getByRole("list", { name: "Counts" })).toHaveTextContent("Cloak of Protection+1");
    await user.keyboard("{Escape}");

    await user.click(within(region("Skills")).getByRole("button", { name: /arcana/i }));
    expect(screen.getByRole("dialog", { name: /arcana/i })).toHaveTextContent("Cloak of Protection+1");
  });
});

describe("Play on a compact sheet", () => {
  test("puts actions and limited uses before abilities, with skills and features one disclosure away", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="compact" />, { sheet: nerisVoss });
    const order = ["Actions", "Limited uses", /^Abilities & saves/].map(name => region(name));
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const skills = screen.getByRole("button", { name: "All skills 18" });
    const features = screen.getByRole("button", { name: "Features 6" });
    expect(skills).toHaveAttribute("aria-expanded", "false");
    expect(features).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^.*Athletics/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Arcana \+10, History \+7, Insight \+4, Investigation \+7, Stealth \+5/)).toBeVisible();
    expect(screen.queryByRole("region", { name: "Senses & training" })).not.toBeInTheDocument();

    await user.click(skills);
    expect(skills).toHaveAttribute("aria-expanded", "true");
    expect(within(region("All skills 18")).getAllByRole("button", { name: /[+−]\d/ })).toHaveLength(18);
  });

  test("the quick variant omits Training", () => {
    renderSheet(<PlayTab layout="wide" variant="quick" />, { sheet: nerisVoss });
    expect(region("Actions")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Senses & training" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All skills 18" })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("Counters", () => {
  const pactId = `pact:${NERIS_IDS.warlock}` as const;
  const pact = () => screen.getByRole("status", { name: "Pact Magic (level 1) remaining" });
  const spendPip = () => screen.getByRole<HTMLButtonElement>("button", { name: "Spend one Pact Magic (level 1) use (pip 1)" });
  const restorePip = (index = 2) => screen.getByRole("button", { name: `Restore one Pact Magic (level 1) use (pip ${index})` });

  test("a pending spend shows at once; a conflict puts the returned state and a note back", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: nerisVoss, run: () => pending.promise });
    expect(pact()).toHaveTextContent("1 / 2");

    await user.click(spendPip());
    expect(pact()).toHaveTextContent("0 / 2");
    expect(restorePip(1)).toBeEnabled();
    expect(restorePip(2)).toBeEnabled();

    const restedElsewhere = reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [pactId]: 0 } },
      revisions: { ...nerisVoss.revisions, play: 13 },
    });
    await act(async () => pending.resolve({ kind: "conflict", sheet: restedElsewhere, reason: "The character has changed." }));
    expect(pact()).toHaveTextContent("2 / 2");
    expect(screen.getByText(
      "Changed elsewhere, so this was not applied. The character has changed. Pact Magic (level 1): 2 of 2 left.",
    )).toBeInTheDocument();
    expect(recorder.runs).toEqual([{ kind: "spendPool", poolId: pactId, amount: 1, expected: { build: 3, play: 12 } }]);
    expect(spendPip()).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Restore one Pact Magic \(level 1\) use/ })).not.toBeInTheDocument();
  });

  test("a pressed pip keeps focus while its write is pending and after it settles", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: nerisVoss, run: () => pending.promise });

    await user.click(spendPip());
    expect(restorePip(1)).toHaveFocus();
    const spent = reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [pactId]: 2 } },
      revisions: { ...nerisVoss.revisions, play: 13 },
    });
    await act(async () => pending.resolve({ kind: "ok", sheet: spent }));
    expect(pact()).toHaveTextContent("0 / 2");
    expect(restorePip(1)).toHaveFocus();
  });

  test("after a failed transport, Retry refreshes before another spend is allowed", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const refresh = vi.fn(async () => {});
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, {
      sheet: nerisVoss,
      refresh,
      run: (_command, current) => {
        attempt += 1;
        if (attempt === 1) return { kind: "failed", message: "Network error.", retryable: true };
        return { kind: "ok", sheet: reprojectSheet(current, { play: { ...current.play, spent: { ...current.play.spent, [pactId]: 2 } } }) };
      },
    });

    await user.click(spendPip());
    await screen.findByText("Network error.");
    // The shown spend is taken back: the write may or may not have happened.
    expect(pact()).toHaveTextContent("1 / 2");
    expect(spendPip()).toBeDisabled();
    expect(refresh).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(spendPip()).toBeEnabled());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(recorder.runs).toHaveLength(1);

    await user.click(spendPip());
    await waitFor(() => expect(pact()).toHaveTextContent("0 / 2"));
    expect(recorder.runs).toHaveLength(2);
  });
});

describe("Quick cast choice", () => {
  test("paying with Pact Magic sends one cast with the Pact pool and keeps the Wizard source and DC", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: nerisVoss });
    await user.click(screen.getByRole("button", { name: "Cast Burning Hands" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Burning Hands" });
    expect(dialog).toHaveTextContent("Wizard · Save DC 15");
    const choices = castChoices(dialog).map(choice => choice.textContent?.trim());
    expect(choices).toEqual([
      "Level 1 slot 3 of 4 left",
      "Level 2 slot 1 of 3 left",
      "Pact Magic (level 1) 1 of 2 left",
    ]);

    await user.click(within(dialog).getByRole("button", { name: /Pact Magic/ }));
    expect(dialog).toHaveTextContent("Wizard · Save DC 15");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Burning Hands" })).not.toBeInTheDocument());
    expect(recorder.runs).toEqual([{
      kind: "cast", sourceId: NERIS_IDS.wizardSource, spellId: NERIS_IDS.burningHands,
      payment: { kind: "slot", poolId: `pact:${NERIS_IDS.warlock}` }, expected: { build: 3, play: 12 },
    }]);
    expect(screen.getByRole("status", { name: "Pact Magic (level 1) remaining" })).toHaveTextContent("0 / 2");
  });
});

describe("Spell rules inside the cast popup", () => {
  test("reading the rules and pressing Escape keeps the popup open; a second Escape closes it without casting", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const castButton = screen.getByRole("button", { name: "Cast Burning Hands" });
    await user.click(castButton);
    const popup = screen.getByRole("dialog", { name: "Cast Burning Hands" });
    expect(castChoices(popup)[0]).toHaveFocus();

    await user.click(within(popup).getByRole("button", { name: "Burning Hands" }));
    await user.click(screen.getByRole("dialog", { name: "Burning Hands" }));
    expect(popup).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Burning Hands" })).not.toBeInTheDocument();
    expect(popup).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(popup).not.toBeInTheDocument();
    expect(castButton).toHaveFocus();
    expect(recorder.runs).toEqual([]);
  });
});

describe("Spell actions (06-R2, 06-R3, 06-R4)", () => {
  const actionRow = (castName: string) => screen.getByRole("button", { name: castName }).closest("li") as HTMLElement;

  test("a rejected cast does not claim the spell was cast", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, {
      sheet: nerisVoss,
      run: (_command, current) => ({ kind: "conflict", sheet: current, reason: "The pool has too few uses remaining." }),
    });
    await user.click(screen.getByRole("button", { name: "Cast Burning Hands" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Burning Hands" });
    await user.click(within(dialog).getByRole("button", { name: /Pact Magic/ }));
    const note = await within(dialog).findByText(/changed elsewhere/i);
    expect(note).toHaveTextContent("not applied");
    expect(note).toHaveTextContent("The pool has too few uses remaining.");
    expect(note).toHaveTextContent("Pact Magic (level 1): 1 of 2 left.");
    expect(note).not.toHaveTextContent(/cast burning hands/i);
  });

  test("a leveled spell action shows every eligible pool's state inline without choosing one", () => {
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const slots = within(actionRow("Cast Burning Hands")).getByRole("list", { name: "Burning Hands slots" });
    expect(within(slots).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "Level 1 spell slots 3 / 4",
      "Level 2 spell slots 1 / 3",
      "Pact Magic (level 1) 1 / 2",
    ]);
    expect(recorder.runs).toEqual([]);
  });

  test("a spell action name previews the sheet's own spell text from the keyboard and returns focus", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const actions = region("Actions");
    const name = within(actions).getByRole("button", { name: "Fire Bolt" });
    await user.click(name);
    const preview = screen.getByRole("dialog", { name: "Fire Bolt" });
    expect(preview).toHaveTextContent("Cantrip · Wizard");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Fire Bolt" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();
  });

  test("inside CatalogSpellPreviews a catalog spell action previews the catalog spell", async () => {
    const fireBolt: SpellSummary = {
      id: 31, name: "Fire Bolt", source: "XPHB", level: 0, school: "evocation", ritual: false, concentration: false,
      castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: false },
      classes: ["wizard"], damageTypes: ["fire"], saves: [], aliases: [],
    };
    server.use(
      http.get("/api/dnd5e/spells", () => json({ spells: [fireBolt] })),
      http.get("/api/dnd5e/spells/:id", () => json({ spell: {
        ...fireBolt, range: "120 feet", materialConsumed: false, cast: { steps: [] }, duration: "Instantaneous", conditions: [], locallyEdited: false,
        description: "You hurl a mote of fire at a creature or an object within range.",
      } })),
    );
    const user = userEvent.setup();
    renderSheet(<CatalogSpellPreviews><PlayTab layout="wide" /></CatalogSpellPreviews>, {
      sheet: nerisVoss,
      providers: { user: testUser(), campaigns: [testCampaign()] },
    });
    await user.click(await within(region("Actions")).findByRole("button", { name: "Fire Bolt" }));
    const preview = screen.getByRole("dialog", { name: "Fire Bolt" });
    expect(await within(preview).findByText(/You hurl a mote of fire/)).toBeInTheDocument();
    expect(within(preview).getByRole("link", { name: "Open in Compendium" })).toHaveAttribute("href", "/compendium?spell=31");
  });
});


test("damage spanning temporary and current HP uses one command and the returned values", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(nerisVoss, {
    context: {
      ...nerisVoss.context,
      capabilities: { ...nerisVoss.context.capabilities, commands: [...nerisVoss.context.capabilities.commands, "damage"] },
    },
  });
  const { recorder } = renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} />, { sheet });
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "6");
  await user.click(screen.getByRole("button", { name: "Damage" }));
  expect(recorder.runs).toEqual([{ kind: "damage", amount: 6, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }]);
  expect(await screen.findByRole("button", { name: "Hit points 27 / 40. Edit vitals" })).toBeVisible();
});

describe("Damage and Heal", () => {
  const withDamage = reprojectSheet(nerisVoss, {
    context: {
      ...nerisVoss.context,
      capabilities: { ...nerisVoss.context.capabilities, commands: [...nerisVoss.context.capabilities.commands, "damage"] },
    },
  });
  // The HP numbers are a button while the sheet can be edited, and plain text once it is locked.
  const hp = (current: number) => screen.findByLabelText(new RegExp(`^Hit points ${current} / 40`));

  test("Damage shows the new HP at once and clears the amount; a failed write brings both back", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} />, { sheet: withDamage, run: () => pending.promise });
    await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "6");
    await user.click(screen.getByRole("button", { name: "Damage" }));
    expect(await hp(27)).toBeVisible();
    expect(screen.getByRole("spinbutton", { name: "Amount" })).toHaveValue(null);
    expect(screen.getByRole("button", { name: "Damage" })).toBeEnabled();

    await act(async () => pending.resolve({ kind: "failed", message: "Network error.", retryable: true }));
    // Back to the stored 29 HP with its 4 temporary HP, and the typed amount.
    expect(await screen.findByLabelText(/^Hit points 29 \/ 40 \+4 temp/)).toBeVisible();
    expect(screen.getByRole("spinbutton", { name: "Amount" })).toHaveValue(6);
  });

  test("two quick hits add up on screen and are sent in order, the second from the sheet the first left", async () => {
    const user = userEvent.setup();
    const first = deferred<void>();
    let sent = 0;
    const { recorder } = renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} />, {
      sheet: withDamage,
      run: async (command, current) => {
        if (++sent === 1) await first.promise;
        return applyLocally(current, command);
      },
    });
    const amount = screen.getByRole("spinbutton", { name: "Amount" });
    await user.type(amount, "6");
    await user.click(screen.getByRole("button", { name: "Damage" }));
    await user.type(amount, "4");
    await user.click(screen.getByRole("button", { name: "Damage" }));
    expect(await hp(23)).toBeVisible();
    expect(recorder.runs).toHaveLength(1);

    await act(async () => first.resolve());
    expect(await hp(23)).toBeVisible();
    expect(recorder.runs).toEqual([
      { kind: "damage", amount: 6, expected: { build: 3, play: 12 } },
      { kind: "damage", amount: 4, expected: { build: 3, play: 13 } },
    ]);
  });
});

describe("Choosing what Actions and Limited uses show", () => {
  const timed = (castingTime: string) => ({ castingTime, range: "Self", duration: "Instantaneous", components: "V", paragraphs: [] });
  /** Shield (reaction) and Misty Step (bonus action) are prepared; Detect Magic (action) is too. */
  const caster = reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    spellSources: nerisVoss.build.spellSources.map(source => ({
      ...source,
      spells: source.spells.map(spell => {
        const castingTime = { Shield: "1 reaction", "Misty Step": "1 bonus action", "Detect Magic": "1 action" }[spell.name];
        return castingTime ? { ...spell, details: timed(castingTime) } : spell;
      }),
    })),
  } });
  const chooser = async (user: ReturnType<typeof userEvent.setup>, noun: string) => {
    await user.click(screen.getByRole("button", { name: `Choose ${noun} for Play` }));
    return within(screen.getByRole("dialog", { name: `Choose ${noun} for Play` }));
  };
  const actions = () => within(region("Actions"));

  test("prepared bonus-action and reaction spells join Actions; other spells wait to be picked", () => {
    const unprepared = reprojectSheet(caster, { play: { ...caster.play, preparedSpellIds: [NERIS_IDS.shield, NERIS_IDS.detectMagic] } });
    renderSheet(<PlayTab layout="wide" />, { sheet: unprepared });
    expect(actions().getByRole("button", { name: "Cast Shield" })).toBeEnabled();
    expect(actions().queryByRole("button", { name: "Cast Misty Step" })).not.toBeInTheDocument();
    expect(actions().queryByRole("button", { name: "Cast Detect Magic" })).not.toBeInTheDocument();
  });

  test("a spell with a free cast left says so beside Cast, and stops once it is used", async () => {
    const user = userEvent.setup();
    const picked = reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      spellSources: nerisVoss.build.spellSources.map(source => ({
        ...source,
        spells: source.spells.map(spell => spell.id === NERIS_IDS.findFamiliar ? { ...spell, details: timed("1 bonus action") } : spell),
      })),
    } });
    renderSheet(<PlayTab layout="wide" />, { sheet: picked });
    const row = within(actions().getByRole("button", { name: "Cast Find Familiar" }).closest("li") as HTMLElement);
    expect(row.getByText("1 free")).toBeInTheDocument();
    await user.click(row.getByRole("button", { name: "Cast Find Familiar" }));
    const dialog = within(screen.getByRole("dialog", { name: "Cast Find Familiar" }));
    await user.click(dialog.getByRole("button", { name: /Magic Initiate free cast/ }));
    await waitFor(() => expect(row.queryByText(/free/)).not.toBeInTheDocument());
  });

  test("the actions chooser adds a spell, hides an action, and gives the hidden action's counter back to Limited uses", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: caster });
    const counter = "Restore one Magical Cunning use (pip 1)";
    expect(within(region("Limited uses")).queryByRole("button", { name: counter })).not.toBeInTheDocument();

    const open = await chooser(user, "actions");
    await user.click(open.getByRole("checkbox", { name: /Detect Magic/ }));
    await user.click(open.getByRole("checkbox", { name: /Magical Cunning/ }));
    await user.click(open.getByRole("button", { name: "Save" }));

    expect(await actions().findByRole("button", { name: "Cast Detect Magic" })).toBeInTheDocument();
    expect(actions().queryByRole("button", { name: "Magical Cunning" })).not.toBeInTheDocument();
    expect(within(region("Limited uses")).getByRole("button", { name: counter })).toBeInTheDocument();
    expect(recorder.saves[0].build.playChoices).toEqual({
      actions: { [`spell:${NERIS_IDS.wizardSource}:${NERIS_IDS.detectMagic}`]: true, [NERIS_IDS.magicalCunning]: false },
    });

    const again = await chooser(user, "actions");
    await user.click(again.getByRole("button", { name: "Use suggestions" }));
    await user.click(again.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].build).not.toHaveProperty("playChoices");
  });

  test("where the build cannot be edited, hidden limited uses stay one press away", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(nerisVoss, {
      build: { ...nerisVoss.build, playChoices: { limitedUses: { [NERIS_IDS.initiatePool]: false } } },
      context: { ...nerisVoss.context, capabilities: { ...nerisVoss.context.capabilities, editBuild: false } },
    });
    renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet });
    const spend = { name: "Spend one Magic Initiate free cast use (pip 1)" };
    expect(screen.queryByRole("button", spend)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show 1 more limited uses" }));
    expect(screen.getByRole("button", spend)).toBeEnabled();
  });

  test("a new attack is added in place with its derived roll and damage", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    await user.click(screen.getByRole("button", { name: "Add an action" }));
    await user.click(screen.getByRole("menuitem", { name: "New attack" }));
    const form = within(screen.getByRole("form", { name: "New attack" }));
    await user.type(form.getByLabelText("Name"), "Rapier");
    await user.selectOptions(form.getByLabelText("Ability"), "dex");
    await user.type(form.getByLabelText("Damage"), "1d8 + 1");
    await user.type(form.getByLabelText("Damage type"), "piercing");
    await user.click(form.getByRole("button", { name: "Add attack" }));

    const row = (await actions().findByRole("button", { name: "Rapier" })).closest("li");
    const dex = nerisVoss.calculated.abilities.dex.modifier;
    expect(row).toHaveTextContent(`+${dex + nerisVoss.calculated.proficiency}`);
    expect(row).toHaveTextContent(`1d8+${dex + 1} piercing`);
    expect(recorder.saves).toHaveLength(1);
  });

  test("editing an attack keeps the fields the form does not show", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    await user.click(actions().getByRole("button", { name: "Dagger" }));
    await user.click(screen.getByRole("button", { name: "Edit attack" }));
    const name = within(screen.getByRole("form", { name: "Edit Dagger" })).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Silver Dagger");
    await user.click(screen.getByRole("button", { name: "Save attack" }));
    expect(await actions().findByRole("button", { name: "Silver Dagger" })).toBeInTheDocument();
    const before = nerisVoss.build.attacks.find(attack => attack.name === "Dagger");
    expect(recorder.saves[0].build.attacks.find(attack => attack.id === before?.id)).toEqual({ ...before, name: "Silver Dagger" });
  });

  describe("an added weapon whose bonuses the sheet adds", () => {
    const blade = { rowId: "r-blade", name: "Rune Blade", quantity: 1, equipped: true, itemId: 40, rules: { category: "melee weapon",
      weapon: { damage: { dice: "1d8", type: "slashing" }, weaponCategory: "martial" }, effects: weaponBonus(1) } };
    const armed = () => {
      const sheet = reprojectSheet(nerisVoss, { inventory: [blade] });
      return reprojectSheet(sheet, { build: { ...sheet.build, attacks: [sheet.calculated.suggestedAttacks[0].stored] } });
    };
    const total = (sheet: PcSheet) => [sheet.calculated.attacks[0].rollValue, sheet.calculated.attacks[0].damageValues[0].expression];
    const edit = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(actions().getByRole("button", { name: "Rune Blade" }));
      await user.click(screen.getByRole("button", { name: "Edit attack" }));
      return within(screen.getByRole("form", { name: "Edit Rune Blade" }));
    };

    test("saving the form unchanged leaves the attack and its total as they were, and the form says what the sheet adds", async () => {
      const user = userEvent.setup();
      const sheet = armed();
      const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet });
      const form = await edit(user);
      expect(form.getByLabelText("Extra bonus")).toHaveValue(0);
      expect(form.getByLabelText("Damage")).toHaveValue("1d8");
      expect(form.getByText(/The sheet adds \+ 1 to hit and \+ 1 damage/)).toBeVisible();
      await user.click(form.getByRole("button", { name: "Save attack" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      expect(JSON.parse(JSON.stringify(recorder.saves[0].build.attacks))).toEqual(JSON.parse(JSON.stringify(sheet.build.attacks)));
      expect(total(reprojectSheet(sheet, { build: recorder.saves[0].build }))).toEqual(total(sheet));
    });

    test("the row says what only the table can judge, and a tap on a number opens its reasons", async () => {
      const user = userEvent.setup();
      const tongue = { ...blade, rules: { ...blade.rules, effects: [...weaponBonus(1),
        { kind: "add" as const, to: "damage" as const, amount: { count: 2, sides: 6 }, type: "fire", only: { with: ["this" as const] }, when: "while it is ablaze" }] } };
      const sheet = reprojectSheet(armed(), { inventory: [tongue] });
      renderSheet(<PlayTab layout="wide" />, { sheet });
      const row = actions().getByRole("button", { name: "Rune Blade" }).closest("li")!;
      expect(row).toHaveTextContent("Rune Blade · +2d6 fire · while it is ablaze");
      await user.click(within(row).getByRole("button", { name: /^To hit/ }));
      const card = await screen.findByRole("dialog", { name: "Rune Blade, to hit" });
      expect(within(card).getByRole("list", { name: "Counts" })).toHaveTextContent("The attack itself−1Rune Blade+1");
    });

    test("the player's own bonus is stored alone and counts on top", async () => {
      const user = userEvent.setup();
      const sheet = armed();
      const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet });
      const form = await edit(user);
      await user.clear(form.getByLabelText("Extra bonus"));
      await user.type(form.getByLabelText("Extra bonus"), "2");
      await user.click(form.getByRole("button", { name: "Save attack" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      const { build } = recorder.saves[0];
      expect(build.attacks[0]).toMatchObject({ followsItem: sheet.build.attacks[0].followsItem, roll: { adjustment: 2 } });
      expect(reprojectSheet(sheet, { build }).calculated.attacks[0].rollValue).toBe(Number(sheet.calculated.attacks[0].rollValue) + 2);
    });

    test.each(["a refresh", "a conflict"])("a form opened before Update attack ran elsewhere cannot undo it after %s", async after => {
      const user = userEvent.setup();
      const sheet = armed();
      const adopted = reprojectSheet(sheet, {
        inventory: [{ ...blade, itemId: 41 }], build: { ...sheet.build, attacks: [{ ...sheet.build.attacks[0], followsItem: 41 }] },
      });
      // The sheet watch reads by itself. A press outside would close the form.
      let watch = async () => {};
      const { recorder } = renderSheet(({ refresh }) => { watch = refresh; return <PlayTab layout="wide" />; }, {
        sheet, refresh: () => adopted,
        saveBuild: () => ({ kind: "conflict", sheet: adopted, reason: "Changed elsewhere." }),
      });
      const form = await edit(user);
      const sent = after === "a refresh" ? 0 : 1;
      if (sent) await user.click(form.getByRole("button", { name: "Save attack" }));
      else await act(() => watch());
      expect(recorder.saves.length + recorder.refreshes).toBe(1);
      expect(screen.getByRole("form", { name: "Edit Rune Blade" })).toBeInTheDocument();
      await user.click(form.getByRole("button", { name: "Save attack" }));
      expect(form.getByRole("alert")).toHaveTextContent("open it again");
      expect(recorder.saves).toHaveLength(sent);
    });
  });

  test("a natural attack of a held feature is a line to read, without an editor, that the player can hide", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, species: { name: "Lizardfolk", applied: ["effect.unarmed=bite6Slashing"] } } });
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet });
    const { abilities: { str }, proficiency } = sheet.calculated;
    const bite = actions().getByRole("button", { name: "Bite" });
    expect(bite.closest("li")).toHaveTextContent(`+${str.modifier + proficiency}`);
    expect(bite.closest("li")).toHaveTextContent(/1d6\S* slashing/);
    await user.click(bite);
    expect(screen.getByRole("button", { name: "Close Bite" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit attack" })).not.toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
  });

  test("an attack linked to its feature is one action with the feature's uses and text", async () => {
    const user = userEvent.setup();
    const feature = nerisVoss.build.features.find(entry => entry.id === NERIS_IDS.magicalCunning);
    const linked = (timing: "action" | "reaction") => reprojectSheet(nerisVoss, { build: {
      ...nerisVoss.build,
      features: nerisVoss.build.features.map(entry => entry.id === feature?.id ? { ...entry, timing: "reaction" as const } : entry),
      attacks: [...nerisVoss.build.attacks, {
        id: "attack-linked" as PcAttackId, name: "Cunning Riposte", timing, roll: { kind: "manual", text: "+9" }, damage: [], featureId: feature?.id,
      }],
    } });
    const view = renderSheet(<PlayTab layout="wide" />, { sheet: linked("reaction") });
    expect(actions().queryByRole("button", { name: "Magical Cunning" })).not.toBeInTheDocument();
    const row = within(actions().getByRole("button", { name: "Cunning Riposte" }).closest("li") as HTMLElement);
    expect(row.getByRole("button", { name: "Restore one Magical Cunning use (pip 1)" })).toBeInTheDocument();
    expect(within(region("Limited uses")).queryByText("Magical Cunning")).not.toBeInTheDocument();
    await user.click(row.getByRole("button", { name: "Cunning Riposte" }));
    expect(within(screen.getByRole("dialog", { name: "Cunning Riposte" })).getByText(feature?.paragraphs[0] ?? "missing")).toBeInTheDocument();
    view.unmount();

    // A feature used at another time is a second thing to do, so it keeps its row.
    renderSheet(<PlayTab layout="wide" />, { sheet: linked("action") });
    expect(actions().getByRole("button", { name: "Magical Cunning" })).toBeInTheDocument();
  });

  test("a new attack named after a feature joins it unless the player picks None", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const add = async (feature?: string) => {
      await user.click(screen.getByRole("button", { name: "Add an action" }));
      await user.click(screen.getByRole("menuitem", { name: "New attack" }));
      const form = within(screen.getByRole("form", { name: "New attack" }));
      await user.type(form.getByLabelText("Name"), "magical cunning");
      if (feature) await user.selectOptions(form.getByLabelText("Part of feature"), feature);
      await user.click(form.getByRole("button", { name: "Add attack" }));
      await waitFor(() => expect(screen.queryByRole("form", { name: "New attack" })).not.toBeInTheDocument());
    };
    await add();
    await add("None");
    expect(recorder.saves.map(save => save.build.attacks.at(-1)?.featureId)).toEqual([NERIS_IDS.magicalCunning, undefined]);
  });

  test("a narrow sheet suggests the same limited uses as a wide one, so a choice saved there means the same", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="compact" />, { sheet: nerisVoss });
    const open = await chooser(user, "limited uses");
    expect(open.getByRole("checkbox", { name: /Magical Cunning/ })).not.toBeChecked();
  });
});

describe("a granted spell's payment flags reach the cast popup (12, step 10)", () => {
  const timed = { castingTime: "1 bonus action", range: "Self", duration: "Instantaneous", components: "V", paragraphs: [] };
  /** Neris's Find Familiar with the flags a catalog grant stored on it. */
  const granted = (flags: { withSlot: boolean; ritual: boolean }) => reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    spellSources: nerisVoss.build.spellSources.map(source => ({
      ...source,
      spells: source.spells.map(spell => spell.id === NERIS_IDS.findFamiliar ? { ...spell, ...flags, details: timed } : spell),
    })),
  } });
  const cast = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(region("Actions")).getByRole("button", { name: "Cast Find Familiar" }));
    return screen.getByRole("dialog", { name: "Cast Find Familiar" });
  };

  test("slot permission and a free use are both offered, and the free one is spent without touching a slot", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: granted({ withSlot: true, ritual: false }) });
    const popup = await cast(user);
    const labels = (element: HTMLElement) => castChoices(element).map(button => button.textContent ?? "");
    expect(labels(popup)[0]).toMatch(/^Magic Initiate free cast/);
    expect(labels(popup).some(label => /^Level 1 slot/.test(label))).toBe(true);
    await user.click(castChoices(popup)[0]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Find Familiar" })).not.toBeInTheDocument());
    const again = labels(await cast(user));
    expect(again.some(label => /^Magic Initiate free cast/.test(label))).toBe(false);
    expect(again.some(label => /^Level 1 slot/.test(label))).toBe(true);
  });

  test("a feat's own slot is offered to the spells it covers, at its level, and paid from its counter", async () => {
    const user = userEvent.setup();
    const base = granted({ withSlot: true, ritual: false });
    const sheet = reprojectSheet(base, { build: {
      ...base.build,
      features: [...base.build.features, {
        id: "potent" as PcFeatureId, name: "Potent Dragonmark", category: "feat", choices: [], paragraphs: [],
        source: { name: "Potent Dragonmark", catalogId: 99,
          applied: [pcFeatSpellSlotMark("dragonmark-slot", []), pcSpellMark(NERIS_IDS.findFamiliar, "familiar")] },
      }],
      pools: [...base.build.pools, {
        id: "potent-slot" as PcManualPoolId, label: "Potent Dragonmark slot", resourceKey: "dragonmark-slot",
        source: { name: "Potent Dragonmark", catalogId: 99 }, capacity: 0, scaling: { kind: "fixed", amount: 1 },
        recovery: [{ on: "short", kind: "all" }],
      }],
    } });
    const level = sheet.calculated.pools.find(pool => pool.id === "potent-slot")!.slotLevel;
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet });
    await user.click(castChoices(await cast(user)).find(button => button.textContent?.startsWith(`Potent Dragonmark slot (level ${level})`))!);
    await waitFor(() => expect(recorder.runs).toMatchObject([{ kind: "cast", payment: { kind: "slot", poolId: "potent-slot" } }]));
  });

  test("a grant without slot permission offers its free use alone, and nothing once it is spent", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: granted({ withSlot: false, ritual: false }) });
    const popup = await cast(user);
    expect(castChoices(popup).map(button => button.textContent)).toEqual([expect.stringMatching(/^Magic Initiate free cast/)]);
    await user.click(castChoices(popup)[0]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Find Familiar" })).not.toBeInTheDocument());
    // Nothing else can pay for it: the action says so instead of offering a slot.
    const spent = within(region("Actions")).queryByRole("button", { name: "Cast Find Familiar" });
    expect(spent === null || spent.hasAttribute("disabled") || spent.getAttribute("aria-disabled") === "true").toBe(true);
    if (spent) await user.click(spent);
    expect(screen.queryByRole("button", { name: /Level \d slot/ })).not.toBeInTheDocument();
  });
});

test("Play notes are written in place and kept apart from the Story notes", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
  await user.click(screen.getByRole("button", { name: "Edit Notes" }));
  await user.type(screen.getByRole("textbox", { name: "Notes" }), "Owe Brenn 20 gp");
  await user.click(within(region("Notes")).getByRole("button", { name: "Save" }));
  expect(await within(region("Notes")).findByText("Owe Brenn 20 gp")).toBeInTheDocument();
  expect(recorder.saves[0].build.story).toEqual({ ...nerisVoss.build.story, playNotes: "Owe Brenn 20 gp" });
});

test("pressing Damage without an amount moves to the amount and sends nothing", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(nerisVoss, { context: {
    ...nerisVoss.context, capabilities: { ...nerisVoss.context.capabilities, commands: [...nerisVoss.context.capabilities.commands, "damage"] },
  } }) });
  await user.click(screen.getByRole("button", { name: "Damage" }));
  expect(screen.getByLabelText("Amount")).toHaveFocus();
  expect(recorder.runs).toEqual([]);
});

/** A level 17 Soulknife with seven of twelve dice spent and Rend Mind used. */
function rendMind(tce: boolean) {
  const rogue = "rogue" as PcClassId;
  const dice = "dice" as PcManualPoolId;
  const rend = "rend" as PcManualPoolId;
  const mark = (rule: string) => ["effect.fighterUse=" + rule + (tce ? "Tce" : "")];
  const power = { name: "Psionic Power", catalogId: 41, applied: mark("soulknifeDice") };
  const mind = { name: "Rend Mind", catalogId: 42, applied: mark("soulknifeUse") };
  const sheet = reprojectSheet(emptyCaster, {
    build: { ...emptyCaster.build, startingClassId: rogue,
      classes: [{ id: rogue, origin: { name: "Rogue" }, level: 17, hitDie: 8, subclass: { name: "Soulknife", applied: mark("soulknife") } }],
      features: [
        { id: "power" as PcFeatureId, name: power.name, source: power, category: "subclass", classId: rogue, poolIds: [dice], choices: [], paragraphs: [] },
        { id: "mind" as PcFeatureId, name: mind.name, source: mind, category: "subclass", classId: rogue, poolIds: [rend], choices: [], paragraphs: [] },
      ],
      pools: [
        { id: dice, label: "Psionic Energy Dice", source: power, resourceKey: "psionic-energy-dice", capacity: 0, recovery: [],
          scaling: { kind: "fixed", amount: 12, classId: rogue } },
        { id: rend, label: "Rend Mind", source: mind, resourceKey: "rend-mind", capacity: 0, recovery: [],
          scaling: { kind: "fixed", amount: 1, classId: rogue } },
      ],
    },
    context: { ...emptyCaster.context, capabilities: { ...emptyCaster.context.capabilities, commands: ["exchangePool", "spendPool"] } },
    play: { ...emptyCaster.play, spent: { [dice]: 7, [rend]: 1 } },
  });
  return { sheet, rend, dice };
}

test.each([false, true])("Rend Mind shows its three-die price and submits only the pool IDs and revisions (TCE %s)", async tce => {
  const user = userEvent.setup();
  const { sheet, rend, dice } = rendMind(tce);
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet });
  const pay = screen.getByRole("button", { name: (tce ? "Use" : "Restore") + " for 3 Psionic Energy Dice" });
  await user.click(pay);
  const { build, play } = sheet.revisions;
  expect(recorder.runs).toEqual([{ kind: "exchangePool", poolId: rend, payerId: dice, expected: { build, play } }]);
  await screen.findByRole("button", { name: /^Psionic Energy Dice remaining: 2 of 12/ });
  expect(pay).toBeDisabled();
  expect(screen.getByRole("status", { name: "Rend Mind remaining" })).toHaveTextContent(tce ? "0 / 1" : "1 / 1");
});

test("a spent Totem can be restored for one Rage, and the free correction stays beside it", async () => {
  const user = userEvent.setup();
  const shaman = "shaman" as PcClassId;
  const rages = "rages" as PcManualPoolId;
  const totem = "totem" as PcManualPoolId;
  const origin = { name: "Shaman", catalogId: 41, choices: [], applied: ["effect.fighterUse=shaman"] };
  const totems = { name: "Totems", catalogId: 42, applied: ["effect.fighterUse=totem"] };
  const at = (spent: Record<string, number>) => reprojectSheet(emptyCaster, {
    build: { ...emptyCaster.build, startingClassId: shaman,
      classes: [{ id: shaman, origin, level: 3, hitDie: 12 }],
      features: [{ id: "totems" as PcFeatureId, name: totems.name, source: totems, category: "class", classId: shaman, poolIds: [totem], choices: [], paragraphs: [] }],
      pools: [
        { id: rages, label: "Rages", source: origin, resourceKey: "rages", capacity: 0, recovery: [], scaling: { kind: "fixed", amount: 3, classId: shaman } },
        { id: totem, label: "Primal Knowledge Totem", source: totems, resourceKey: "primal-knowledge-totem", capacity: 0, recovery: [],
          scaling: { kind: "fixed", amount: 1, classId: shaman } },
      ],
    },
    context: { ...emptyCaster.context, capabilities: { ...emptyCaster.context.capabilities, commands: ["exchangePool", "spendPool", "restorePool"] } },
    play: { ...emptyCaster.play, spent },
  });
  const empty = renderSheet(<PlayTab layout="compact" />, { sheet: at({ [totem]: 1, [rages]: 3 }) });
  expect(screen.getByRole("button", { name: "Restore for 1 Rage" })).toBeDisabled();
  empty.unmount();

  const sheet = at({ [totem]: 1 });
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet });
  expect(screen.getByRole("button", { name: /^Restore one Primal Knowledge Totem use/ })).toBeEnabled();
  const pay = screen.getByRole("button", { name: "Restore for 1 Rage" });
  await user.click(pay);
  const { build, play } = sheet.revisions;
  expect(recorder.runs).toEqual([{ kind: "exchangePool", poolId: totem, payerId: rages, expected: { build, play } }]);
  await waitFor(() => expect(screen.getByRole("status", { name: "Rages remaining" })).toHaveTextContent("2 / 3"));
  expect(screen.getByRole("status", { name: "Primal Knowledge Totem remaining" })).toHaveTextContent("1 / 1");
  expect(pay).toBeDisabled();
});

test("a slot gives a use back: the lowest that fits first, another by choice, and nothing to press without a spent use or a slot", async () => {
  const user = userEvent.setup();
  const bard = "bard" as PcClassId, pact = "pact" as PcClassId, songs = "songs" as PcManualPoolId;
  const source = { name: "Font of Songs", applied: ["effect.useRestore=songs:slot2+"] };
  const at = (spent: Record<string, number>, applied = source.applied) => reprojectSheet(emptyCaster, {
    build: { ...emptyCaster.build, startingClassId: bard,
      classes: [{ id: bard, origin: { name: "Bard" }, level: 5, hitDie: 8, spellcasting: "full" }, { id: pact, origin: { name: "Warlock" }, level: 1, hitDie: 8, spellcasting: "pact" }],
      features: [{ id: "font" as PcFeatureId, name: source.name, source: { ...source, applied }, category: "class", classId: bard, choices: [], paragraphs: [] }],
      pools: [{ id: songs, label: "Songs", source, resourceKey: "songs", capacity: 0, recovery: [], scaling: { kind: "fixed", amount: 3, classId: bard } }],
    },
    context: { ...emptyCaster.context, capabilities: { ...emptyCaster.context.capabilities, commands: ["exchangePool", "spendPool", "restorePool"] } },
    play: { ...emptyCaster.play, spent },
  });
  const button = (name: RegExp) => screen.getByRole("button", { name });
  const select = () => screen.queryByRole("combobox", { name: "Songs pay with" });
  for (const spent of [{}, { [songs]: 1, "slot:2": 3, "slot:3": 2 }] as Record<string, number>[]) {
    const view = renderSheet(<PlayTab layout="compact" />, { sheet: at(spent) });
    expect(button(/^Restore for a level 2 slot$/)).toBeDisabled();
    expect(select()).toBeNull();
    view.unmount();
  }
  const only = renderSheet(<PlayTab layout="compact" />, { sheet: at({ [songs]: 1 }, ["effect.useRestore=songs:pact:again"]) });
  expect(button(/^Use for a Pact Magic slot$/)).toBeEnabled();
  expect(select()).toBeNull();
  expect(screen.queryByText(/^Only during/)).toBeNull();
  only.unmount();
  const running = renderSheet(<PlayTab layout="compact" />, { sheet: at({ [songs]: 1 }, ["effect.useRestore=songs:slot2:during"]) });
  expect(screen.getByText("Only during Font of Songs")).toBeVisible();
  running.unmount();

  const sheet = at({ [songs]: 3, "slot:2": 2 });
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet });
  expect(within(select()!).getAllByRole("option").map(option => option.textContent)).toEqual(["Level 2, 1 left", "Level 3, 2 left"]);
  await user.click(button(/^Restore for a level 2 slot$/));
  await waitFor(() => expect(screen.getByRole("status", { name: "Songs remaining" })).toHaveTextContent("1 / 3"));
  // Level 2 is spent now, so the next one that fits is offered.
  await user.click(button(/^Restore for a level 3 slot$/));
  await waitFor(() => expect(screen.getByRole("status", { name: "Songs remaining" })).toHaveTextContent("2 / 3"));
  expect(recorder.runs).toMatchObject([{ kind: "exchangePool", poolId: songs, payerId: "slot:2" }, { kind: "exchangePool", poolId: songs, payerId: "slot:3" }]);
});

test("the slot the player picks pays, not the lowest", async () => {
  const user = userEvent.setup();
  const bard = "bard" as PcClassId, songs = "songs" as PcManualPoolId, source = { name: "Font of Songs", applied: ["effect.useRestore=songs:slot1+"] };
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet: reprojectSheet(emptyCaster, {
    build: { ...emptyCaster.build, startingClassId: bard, classes: [{ id: bard, origin: { name: "Bard" }, level: 5, hitDie: 8, spellcasting: "full" }],
      features: [{ id: "font" as PcFeatureId, name: source.name, source, category: "class", classId: bard, choices: [], paragraphs: [] }],
      pools: [{ id: songs, label: "Songs", source, resourceKey: "songs", capacity: 0, recovery: [], scaling: { kind: "fixed", amount: 3, classId: bard } }] },
    context: { ...emptyCaster.context, capabilities: { ...emptyCaster.context.capabilities, commands: ["exchangePool"] } },
    play: { ...emptyCaster.play, spent: { [songs]: 1 } },
  }) });
  await user.selectOptions(screen.getByRole("combobox", { name: "Songs pay with" }), "slot:3");
  await user.click(screen.getByRole("button", { name: "Restore for a level 3 slot" }));
  expect(recorder.runs).toMatchObject([{ kind: "exchangePool", payerId: "slot:3" }]);
});

// catalog-resource-costs 04 (design §4.1, §4.5): Ambush, a held maneuver the player timed as a reaction, pays one die from
// Combat Superiority's pool by its ID. One counter per pool, and a refused press is never sent again.
describe("A maneuver paying Superiority Dice", () => {
  const fighter = "fighter" as PcClassId;
  const dice = "pool-dice" as PcManualPoolId;
  const own = "pool-own" as PcManualPoolId;
  const provider: PcFeature = {
    id: "combat" as PcFeatureId, name: "Combat Superiority", category: "subclass", classId: fighter, level: 3, poolIds: [dice],
    source: { name: "Combat Superiority", catalogId: 4001 }, paragraphs: ["You learn maneuvers."], choices: [],
  };
  const maneuver = (id: string, name: string, patch: Partial<PcFeature> = {}): PcFeature => ({
    id: id as PcFeatureId, name, category: "class", classId: fighter, level: 3, poolIds: [dice], choices: [], paragraphs: [`${name} rules.`],
    source: { name, catalogId: id === "ambush" ? 4002 : 4003, applied: ["consumes.superiority-dice"] }, ...patch,
  });
  const ambush = maneuver("ambush", "Ambush", { timing: "reaction" });
  const breath: PcFeature = { id: "breath" as PcFeatureId, name: "Second Breath", category: "other", poolIds: [own], choices: [], paragraphs: ["Breathe."], source: { name: "Custom" } };
  const brakka = reprojectSheet(emptyCaster, { build: {
    ...emptyCaster.build, startingClassId: fighter, features: [provider, ambush, maneuver("trip", "Trip Attack"), breath],
    classes: [{ id: fighter, origin: { name: "Fighter", catalogId: 4000, choices: [] }, level: 3, hitDie: 10 }],
    levels: Array.from({ length: 3 }, (_, index) => ({ level: index + 1, classId: fighter, spells: [] })),
    pools: [
      { id: dice, label: "Superiority Dice", resourceKey: "superiority-dice", capacity: 0, source: provider.source,
        scaling: { kind: "fixed", amount: 4, classId: fighter }, recovery: [{ on: "short", kind: "all" }] },
      { id: own, label: "Second Breath", capacity: 1, source: { name: "Custom" }, recovery: [{ on: "short", kind: "all" }] },
    ],
  } });
  const actions = () => within(region("Actions"));
  const limited = () => within(region("Limited uses"));
  const ambushRow = () => within(actions().getByRole("button", { name: "Ambush" }).closest("li") as HTMLElement);
  const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });

  test("Relentless rolls a d8 beside Ambush with no dice left and sends no spend", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(brakka, {
      build: { ...brakka.build,
        classes: [{ ...brakka.build.classes[0], level: 15, subclass: { name: "Battle Master", applied: ["effect.fighterUse=master"] } }],
        features: [{ ...provider, source: { ...provider.source, applied: ["effect.fighterUse=superiority"] } }, ambush,
          maneuver("relentless", "Relentless", { poolIds: [], source: { name: "Relentless", applied: ["effect.fighterUse=relentless"] } })],
      },
      context: { ...brakka.context, capabilities: { ...brakka.context.capabilities, commands: ["exchangePool", "spendPool"] } },
      play: { ...brakka.play, spent: { [dice]: 4 } },
    });
    const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet, rollDie: sides => sides });
    await user.click(ambushRow().getByRole("button", { name: /Roll d8 free/ }));
    expect(ambushRow().getByRole("status", { name: "Relentless roll" })).toHaveTextContent("8");
    expect(ambushRow().getByText("Once per turn")).toBeVisible();
    expect(recorder.runs).toEqual([]);
  });

  test("one pip press on Ambush is one spend of the pool's ID; Limited uses lists the shared pool whether or not Ambush is hidden", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: brakka });
    expect(limited().getByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("4 / 4");
    expect(limited().getByText("Second Breath")).toBeInTheDocument();
    await user.click(ambushRow().getByRole("button", { name: "Spend one Superiority Dice use (pip 1)" }));
    expect(recorder.runs).toEqual([{ kind: "spendPool", poolId: dice, amount: 1, expected: expected(brakka) }]);
    await waitFor(() => expect(ambushRow().getByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("3 / 4"));

    // The preview's counter reads the same pool.
    await user.click(ambushRow().getByRole("button", { name: "Ambush" }));
    expect(within(screen.getByRole("dialog", { name: "Ambush" })).getByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("3 / 4");
    await user.keyboard("{Escape}");

    // Hidden from Actions, the counter stays in Limited uses at the same count.
    await user.click(screen.getByRole("button", { name: "Choose actions for Play" }));
    const chooser = within(screen.getByRole("dialog", { name: "Choose actions for Play" }));
    await user.click(chooser.getByRole("checkbox", { name: /Ambush/ }));
    await user.click(chooser.getByRole("button", { name: /^(Save|Done|Apply)/ }));
    await waitFor(() => expect(limited().getByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("3 / 4"));
    expect(recorder.runs).toHaveLength(1);
  });

  test("a press refused because Ambush was unlinked elsewhere is not sent again, and at zero no spend is offered", async () => {
    const user = userEvent.setup();
    const empty = reprojectSheet(brakka, { play: { ...brakka.play, spent: { [dice]: 3 } } });
    const unlinked = reprojectSheet(empty, {
      build: { ...empty.build, features: empty.build.features.map(feature => feature.id === ambush.id ? { ...feature, poolIds: [] } : feature) },
      revisions: { ...empty.revisions, build: empty.revisions.build + 1 },
    });
    const view = renderSheet(<PlayTab layout="wide" />, {
      sheet: empty, run: () => ({ kind: "conflict", sheet: unlinked, reason: "The character has changed." }),
    });
    const { recorder } = view;
    await user.click(ambushRow().getByRole("button", { name: "Spend one Superiority Dice use (pip 1)" }));
    expect(recorder.runs).toEqual([{ kind: "spendPool", poolId: dice, amount: 1, expected: expected(empty) }]);
    // The reply's sheet replaces the prediction: Ambush no longer pays, the pool is counted in Limited uses at one, nothing was resent.
    await waitFor(() => expect(limited().getByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("1 / 4"));
    expect(ambushRow().queryByRole("group", { name: "Superiority Dice" })).not.toBeInTheDocument();
    expect(recorder.runs).toHaveLength(1);
    view.unmount();

    renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(brakka, { play: { ...brakka.play, spent: { [dice]: 4 } } }) });
    expect(ambushRow().getByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("0 / 4");
    expect(ambushRow().queryByRole("button", { name: /^Spend one Superiority Dice use/ })).not.toBeInTheDocument();
    expect(ambushRow().getAllByRole("button", { name: /^Restore one Superiority Dice use/ })).toHaveLength(4);
  });

  // 04-R1: a second press queued behind one that a build change refuses is not moved to the changed sheet, where the
  // surviving provider would still pay it. It is refused like the first, and nothing more is sent.
  test.each([
    { where: "the Actions pip", spend: () => ambushRow().getByRole("button", { name: "Spend one Superiority Dice use (pip 1)" }) },
    { where: "the preview", spend: () => within(screen.getByRole("dialog", { name: "Ambush" })).getByRole("button", { name: "Spend one Superiority Dice use" }), preview: true },
  ])("a press queued on $where behind one refused by an unlink elsewhere is not sent against the changed build", async ({ spend, preview }) => {
    const user = userEvent.setup();
    const unlinked = reprojectSheet(brakka, {
      build: { ...brakka.build, features: brakka.build.features.map(feature => feature.id === ambush.id ? { ...feature, poolIds: [] } : feature) },
      revisions: { ...brakka.revisions, build: brakka.revisions.build + 1 },
    });
    const first = deferred<PcCommandOutcome>();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, {
      sheet: brakka, run: (command, current) => (recorder.runs.length === 1 ? first.promise : applyLocally(current, command)),
    });
    if (preview) await user.click(ambushRow().getByRole("button", { name: "Ambush" }));
    await user.click(spend());
    await user.click(spend());
    expect(recorder.runs).toEqual([{ kind: "spendPool", poolId: dice, amount: 1, expected: expected(brakka) }]);
    await act(async () => first.resolve({ kind: "conflict", sheet: unlinked, reason: "The character has changed." }));
    if (preview) await user.keyboard("{Escape}");
    await waitFor(() => expect(limited().getByRole("status", { name: "Superiority Dice remaining" })).toHaveTextContent("4 / 4"));
    expect(recorder.runs).toHaveLength(1);
  });
});

test("Archfey spends the last free use once, then leaves Pact Magic for an explicit choice", async () => {
  const user = userEvent.setup();
  const base = pcCastingFixture("archfey");
  const poolId = base.calculated.spells[0].rights!.poolId!;
  base.build.spellSources[0].spells[0].details = {
    castingTime: "1 bonus action", range: "Self", duration: "Instantaneous", components: "V", paragraphs: [],
  };
  const sheet = reprojectSheet(base, { play: { ...base.play, spent: { [poolId]: 2 } } });
  const response = deferred<PcCommandOutcome>();
  const { recorder } = renderSheet(<PlayTab layout="wide" />, {
    sheet, run: (command, current) => recorder.runs.length === 1 ? response.promise : applyLocally(current, command),
  });
  const trigger = screen.getByRole("button", { name: "Cast Misty Step" });
  const tap = (target: HTMLElement) => user.pointer({ keys: "[TouchA]", target });
  await tap(trigger);
  const popup = () => screen.getByRole("dialog", { name: "Cast Misty Step" });
  const [free, pact] = castChoices(popup());
  expect(free).toHaveTextContent(/Free use.*1 of 3 left.*long rest/);
  expect(pact).toHaveTextContent(/Pact Magic/);
  await tap(free);
  await tap(free);
  await user.keyboard("{Escape}");
  await tap(trigger);
  const reopened = popup();
  await act(async () => response.resolve(applyLocally(sheet, recorder.runs[0])));
  expect(reopened).toBeInTheDocument();
  expect(castChoices(reopened)).toHaveLength(1);
  expect(castChoices(reopened)[0]).toHaveTextContent(/Pact Magic/);
  expect(recorder.runs).toEqual([expect.objectContaining({ payment: { kind: "freeUse", poolId } })]);
  await tap(castChoices(reopened)[0]);
  expect(recorder.runs[1]).toMatchObject({ payment: { kind: "slot", poolId: "pact:caster" } });
});

describe("Combat recovery", () => {
  const allowanceId = "metabolism" as PcManualPoolId;
  const poolId = "focus" as PcManualPoolId;
  const classId = NERIS_IDS.wizard;
  const source = { name: "Uncanny Metabolism", applied: ["effect.dice=1d6"] };
  const sheet = reprojectSheet(boundNeris, {
    context: { ...boundNeris.context, capabilities: { editBuild: false, liveActions: false, commands: ["answerRecovery"] } },
    build: {
      ...boundNeris.build,
      features: [...boundNeris.build.features, {
        id: "metabolism" as PcFeatureId, name: source.name, source, classId, category: "class",
        choices: [], paragraphs: [], poolIds: [allowanceId],
      }],
      pools: [...boundNeris.build.pools,
        { id: poolId, source, label: "Focus Points", capacity: 4, scaling: { kind: "fixed", amount: 4, classId },
          recovery: [{ on: "initiative", kind: "optional", allowance: "use", healsLevelPlusDie: true }] },
        { id: allowanceId, source, label: source.name, capacity: 1, resourceKey: "use",
          scaling: { kind: "fixed", amount: 1, classId }, recovery: [{ on: "long", kind: "all" }] },
      ],
    },
    play: { ...boundNeris.play, spent: { [poolId]: 3 }, offers: [{ poolId, allowanceId, restores: 2 }] },
  });

  test.each(["Use", "Skip"])("%s answers only the displayed offer once on the quick sheet", async action => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet, run: () => pending.promise });
    const banner = region(source.name);
    expect(banner).toHaveTextContent("2 Focus Points");
    expect(banner).toHaveTextContent(/1d6 \+ 4 Hit Points.*Heal on the combat board/);
    await user.click(within(banner).getByRole("button", { name: action }));
    expect(within(banner).getByRole("button", { name: "Use" })).toBeDisabled();
    expect(within(banner).getByRole("button", { name: "Skip" })).toBeDisabled();
    expect(recorder.runs).toEqual([{ kind: "answerRecovery", allowanceId, accept: action === "Use", expected: { build: 3, play: 12 } }]);
    await act(async () => pending.resolve(applyLocally(sheet, recorder.runs[0])));
    expect(banner).not.toBeInTheDocument();
  });

  test("healing alone gives board instructions without inventing a missing die", () => {
    renderSheet(<PlayTab layout="medium" />, { sheet: reprojectSheet(sheet, {
      build: { ...sheet.build, features: boundNeris.build.features },
      play: { ...sheet.play, spent: {}, offers: [{ poolId, allowanceId, restores: 0 }] },
    }) });
    const banner = region(source.name);
    expect(banner).toHaveTextContent(/Martial Arts die \+ 4.*Heal on the combat board/);
    expect(banner).not.toHaveTextContent(/0 Focus Points|1d\d/);
  });

  test("a stale answer displays the conflict even after the current sheet removes the offer", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, {
      sheet, run: () => ({ kind: "conflict", sheet: boundNeris, reason: "Offer expired." }),
    });
    await user.click(within(region(source.name)).getByRole("button", { name: "Use" }));
    expect(screen.queryByRole("region", { name: source.name })).not.toBeInTheDocument();
    expect(screen.getByText(/Changed elsewhere.*Offer expired/)).toBeInTheDocument();
    expect(recorder.runs).toHaveLength(1);
  });

  test("a viewer without permission sees no banner", () => {
    renderSheet(<PlayTab layout="medium" />, { sheet: reprojectSheet(sheet, {
      context: { ...sheet.context, capabilities: readOnlyContext().capabilities },
    }) });
    expect(screen.queryByRole("region", { name: source.name })).not.toBeInTheDocument();
  });
});

describe("Attacks per action and the pact weapon", () => {
  const marked = (id: string, name: string, mark: string): PcFeature =>
    ({ id: id as PcFeatureId, name, category: "class", classId: nerisVoss.build.classes[0].id, source: { name, applied: [mark] }, choices: [], paragraphs: [] });
  const extra = marked("extra-attack", "Extra Attack", "effect.attacks=2");
  const thirsting = marked("thirsting-blade", "Thirsting Blade", "effect.pactAttacks=3");
  const club = { ...nerisVoss.build.attacks.find(attack => attack.name === "Dagger")!, id: "attack-club" as PcAttackId, name: "Club" };
  const holding = (...features: PcFeature[]) => reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, features: [...nerisVoss.build.features, ...features], attacks: [...nerisVoss.build.attacks, club] } });
  const heading = () => within(region("Actions")).getByRole("heading", { name: /^Action\b/ });
  const rowOf = (name: string) => within(region("Actions")).getByRole("button", { name }).closest("li")!;
  const toggle = () => screen.queryByRole("checkbox", { name: "Pact weapon" });

  test.each(["full", "quick"] as const)("the Action heading of the %s sheet says 2 attacks, and nothing at one", variant => {
    const { unmount } = renderSheet(<PlayTab layout="compact" variant={variant} />, { sheet: holding(extra) });
    expect(heading()).toHaveTextContent(/^Action 2 attacks$/);
    unmount();
    renderSheet(<PlayTab layout="compact" variant={variant} />, { sheet: holding() });
    expect(heading()).toHaveTextContent(/^Action$/);
  });

  test("marking a weapon shows its own number, marking another moves it, and clearing the mark leaves no trace", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: holding(extra, thirsting) });
    const press = async (name: string) => {
      await user.click(within(region("Actions")).getByRole("button", { name }));
      await user.click(toggle()!);
      await user.keyboard("{Escape}");
    };
    await press("Dagger");
    await waitFor(() => expect(rowOf("Dagger")).toHaveTextContent("3 attacks"));
    expect(heading()).toHaveTextContent("2 attacks");
    await press("Club");
    await waitFor(() => expect(rowOf("Club")).toHaveTextContent("3 attacks"));
    expect(rowOf("Dagger")).not.toHaveTextContent("3 attacks");
    await press("Club");
    await waitFor(() => expect(rowOf("Club")).not.toHaveTextContent("3 attacks"));
    expect(recorder.saves.map(({ build }) => build.pactWeaponId)).toEqual(["attack-dagger", "attack-club", undefined]);
    expect(recorder.saves[2].build).toEqual(holding(extra, thirsting).build);
  });

  test("the toggle needs the invocation, permission to edit the build and an attack that is no spell", async () => {
    const user = userEvent.setup();
    const open = async (sheet: PcSheet, name: string) => {
      const { unmount } = renderSheet(<PlayTab layout="wide" />, { sheet });
      await user.click(within(region("Actions")).getByRole("button", { name }));
      const shown = toggle() !== null;
      unmount();
      return shown;
    };
    expect(await open(holding(extra, thirsting), "Dagger")).toBe(true);
    expect(await open(holding(extra), "Dagger")).toBe(false);
    expect(await open(holding(extra, thirsting), "Eldritch Blast")).toBe(false);
    const sheet = holding(extra, thirsting);
    expect(await open({ ...sheet, context: readOnlyContext() }, "Dagger")).toBe(false);
  });

  test.each([["put away, not marked", false, false, false], ["put away, marked", false, true, true], ["equipped", true, false, true]])(
    "an item's attack, %s: whether the toggle is offered", async (_when, equipped, isMarked, offered) => {
      const user = userEvent.setup();
      const id = "item:row-club" as PcAttackId;
      const { build } = holding(extra, thirsting);
      const base = reprojectSheet(nerisVoss, { build: { ...build, attacks: [{ ...club, id }], ...(isMarked ? { pactWeaponId: id } : {}) } });
      renderSheet(<PlayTab layout="wide" />, { sheet: { ...base, inventory: { ...base.inventory, items: [{ rowId: "row-club", name: "Club", quantity: 1, equipped }] } } });
      await user.click(within(region("Actions")).getByRole("button", { name: "Club" }));
      expect(toggle() !== null).toBe(offered);
    });
});

describe("Converting spell slots and points", () => {
  const poolId = "sorcery" as PcManualPoolId;
  const classId = NERIS_IDS.wizard;
  const source = { name: "Font of Magic", applied: ["effect.slotConversion=sorcery-points:create:2,3@4,5@5"] };
  // Four levels of the class, level 1 slots 3 of 4 and level 2 slots 1 of 3 left, and 1 of 4 points spent.
  const sheet = reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build,
      features: [...nerisVoss.build.features, { id: "font" as PcFeatureId, name: source.name, source, classId, category: "class", choices: [], paragraphs: [] }],
      pools: [...nerisVoss.build.pools, { id: poolId, source, label: "Sorcery Points", capacity: 4, resourceKey: "sorcery-points",
        scaling: { kind: "fixed", amount: 4, classId }, recovery: [{ on: "long", kind: "all" }] }] },
    play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [poolId]: 1 } },
  });
  const trigger = () => screen.getByRole("button", { name: "Convert Sorcery Points and spell slots" });
  const popup = () => screen.getByRole("dialog", { name: "Convert Sorcery Points" });

  test.each(["full", "quick"] as const)("the %s sheet offers what each conversion gives and costs, and sends one command", async variant => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant={variant} />, { sheet });
    await user.click(trigger());
    const points = within(popup()).getByRole("group", { name: "Spell slot to points" });
    const slots = within(popup()).getByRole("group", { name: "Points to spell slot" });
    // One point is missing, so every slot gives one, and a level 1 slot gives it without waste.
    expect(within(points).getAllByRole("button").map(button => button.textContent)).toEqual([
      expect.stringMatching(/^Pact Magic slot, .*\+1 point$/), expect.stringMatching(/^Level 1 slot, .*\+1 point$/), expect.stringMatching(/^Level 2 slot, .*\+1 point \(maximum\)$/),
    ]);
    expect(within(slots).getAllByRole("button").map(button => button.textContent)).toEqual(["Extra level 1 slot −2 points", "Extra level 2 slot −3 points"]);
    expect(popup()).toHaveTextContent("An extra slot ends on a Long Rest.");
    await user.click(within(slots).getByRole("button", { name: /Extra level 1 slot/ }));
    expect(recorder.runs).toEqual([{ kind: "convertSlot", poolId, slotPoolId: "slot:1", gain: "slot", expected: { build: 3, play: 12 } }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger()).toHaveFocus();
    // Too few points are left for another slot; 3 are missing now.
    await user.click(trigger());
    expect(within(popup()).queryByRole("group", { name: "Points to spell slot" })).not.toBeInTheDocument();
    expect(within(popup()).getByRole("button", { name: /Level 2 slot/ })).toHaveTextContent("+2 points");
  });

  test("full points say why no slot is offered for them", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: reprojectSheet(sheet, { play: { ...sheet.play, spent: { ...sheet.play.spent, [poolId]: 0 } } }) });
    await user.click(trigger());
    expect(popup()).toHaveTextContent("Already full, so a slot would give no points.");
    expect(within(popup()).queryByRole("group", { name: "Spell slot to points" })).not.toBeInTheDocument();
  });

  test("a refused conversion stays open and says the current counts", async () => {
    const user = userEvent.setup();
    const elsewhere = reprojectSheet(sheet, { play: { ...sheet.play, spent: { ...sheet.play.spent, [poolId]: 4 } }, revisions: { ...sheet.revisions, play: 13 } });
    renderSheet(<PlayTab layout="wide" />, { sheet, run: () => ({ kind: "conflict", sheet: elsewhere, reason: "The character has changed." }) });
    await user.click(trigger());
    await user.click(within(popup()).getByRole("button", { name: /Extra level 1 slot/ }));
    expect(await within(popup()).findByText(/changed elsewhere/i)).toHaveTextContent(/Sorcery Points/);
  });

  test.each<[string, PcSheet]>([
    ["the feature", reprojectSheet(sheet, { build: { ...sheet.build, features: nerisVoss.build.features } })],
    ["the right to spend", reprojectSheet(sheet, { context: readOnlyContext() })],
  ])("without %s there is no such button", (_, without) => {
    renderSheet(<PlayTab layout="wide" />, { sheet: without });
    expect(screen.getAllByText("Sorcery Points").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Convert/ })).not.toBeInTheDocument();
  });
});

test("Cast prices a held option at the chosen slot level and sends it with that slot", async () => {
  const user = userEvent.setup();
  const pool = "points" as PcManualPoolId;
  const build = structuredClone(nerisVoss.build);
  build.features.push({ id: "twin" as PcFeatureId, name: "Twin", category: "class", source: { name: "Twin", catalogId: 88 }, choices: [], paragraphs: [] });
  build.pools.push({ id: pool, label: "Sorcery Points", resourceKey: "sorcery-points", capacity: 2, source: { name: "Sorcery" }, recovery: [] });
  const sheet = reprojectSheet(nerisVoss, { build });
  sheet.featureCatalog = { 88: { kind: "optionalFeature", origin: "imported", revision: 2, uses: [
    { key: "twin", name: "Twinned Spell", onCast: { group: "metamagic" }, cost: { pool: "sorcery-points", per: { level: 1 } }, steps: [] },
  ] } };
  const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet });
  await user.click(screen.getByRole("button", { name: "Cast Burning Hands" }));
  const popup = within(screen.getByRole("dialog", { name: "Cast Burning Hands" }));
  await user.selectOptions(popup.getByRole("combobox", { name: "Pay with" }), "slot:slot:2");
  await user.click(popup.getByRole("checkbox", { name: /Twinned Spell.*2 · 2 left/ }));
  await user.click(popup.getByRole("button", { name: /Level 2 slot.*2 Sorcery Points/ }));
  await waitFor(() => expect(recorder.runs).toMatchObject([{ kind: "cast", payment: { poolId: "slot:2" }, options: [{ use: "twin", poolId: pool }] }]));
});

test("Magical Cunning is one button that restores half Pact Magic slots rounded up, all with Eldritch Master, and stays disabled when full or hidden in a fight", async () => {
  const user = userEvent.setup();
  const warlock = "warlock" as PcClassId;
  const cunning = "pool-cunning" as PcManualPoolId;
  const source = { name: "Magical Cunning", applied: ["effect.pactRecovery=half"] };
  const make = (level: number, spent: Record<string, number>, { master = false, commands = ["recoverPactSlots", "spendPool", "restorePool"] as PcSheet["context"]["capabilities"]["commands"] } = {}) => reprojectSheet(emptyCaster, {
    build: {
      ...emptyCaster.build, startingClassId: warlock,
      classes: [{ id: warlock, origin: { name: "Warlock" }, level, hitDie: 8, rules: { spellcasting: { ability: "cha", progression: "pact", preparation: "prepared" } } }],
      features: [
        { id: "cunning" as PcFeatureId, name: "Magical Cunning", category: "class", classId: warlock, poolIds: [cunning], source, choices: [], paragraphs: [] },
        ...(master ? [{ id: "master" as PcFeatureId, name: "Eldritch Master", category: "class" as const, classId: warlock, source: { name: "Eldritch Master", applied: ["effect.pactRecovery=all"] }, choices: [], paragraphs: [] }] : []),
      ],
      pools: [{ id: cunning, label: "Magical Cunning", resourceKey: "magical-cunning", capacity: 0, scaling: { kind: "fixed", amount: 1, classId: warlock }, source, recovery: [{ on: "long", kind: "all" }] }],
    },
    context: { ...emptyCaster.context, capabilities: { ...emptyCaster.context.capabilities, commands } },
    play: { ...emptyCaster.play, spent },
  });

  // Full Pact Magic slots: nothing to press (disabled).
  const full = renderSheet(<PlayTab layout="wide" />, { sheet: make(11, {}) });
  expect(screen.getByRole("button", { name: "Restore 2 Pact Magic slots" })).toBeDisabled();
  full.unmount();

  // In a fight (recoverPactSlots capability absent): no Magical Cunning restore button.
  const fighting = renderSheet(<PlayTab layout="wide" />, { sheet: make(11, { [`pact:${warlock}`]: 3 }, { commands: ["spendPool", "restorePool"] }) });
  expect(screen.queryByRole("button", { name: /Restore .* Pact Magic/ })).toBeNull();
  fighting.unmount();

  // Warlock 11 with 3 of 3 Pact Magic slots spent -> restores 2 slots and spends Magical Cunning.
  const sheet = make(11, { [`pact:${warlock}`]: 3 });
  let current = sheet;
  const { recorder, unmount } = renderSheet(adapter => {
    current = adapter.sheet;
    return <PlayTab layout="wide" />;
  }, { sheet });
  const button = screen.getByRole("button", { name: "Restore 2 Pact Magic slots" });
  expect(button).toBeEnabled();
  await user.click(button);
  expect(recorder.runs).toEqual([{ kind: "recoverPactSlots", poolId: cunning, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }]);
  await waitFor(() => expect(screen.getByRole("status", { name: "Magical Cunning remaining" })).toHaveTextContent("0 / 1"));
  expect(current.calculated.pools.find(pool => pool.id === `pact:${warlock}`)).toMatchObject({ current: 2, capacity: 3 });
  expect(button).toBeDisabled();
  unmount();

  // Warlock 20 with Eldritch Master and 4 of 4 Pact Magic slots spent -> restores all 4.
  const masterSheet = make(20, { [`pact:${warlock}`]: 4 }, { master: true });
  let masterCurrent = masterSheet;
  renderSheet(adapter => {
    masterCurrent = adapter.sheet;
    return <PlayTab layout="wide" />;
  }, { sheet: masterSheet });
  const allBtn = screen.getByRole("button", { name: "Restore 4 Pact Magic slots" });
  await user.click(allBtn);
  await waitFor(() => expect(screen.getByRole("status", { name: "Magical Cunning remaining" })).toHaveTextContent("0 / 1"));
  expect(masterCurrent.calculated.pools.find(pool => pool.id === `pact:${warlock}`)).toMatchObject({ current: 4, capacity: 4 });
});
