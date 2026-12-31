import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcClassId, PcFeatureId, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { druidFixture, use as useDruid } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { armed, auraKnight, healer, inscribed, knight, restorer, step, warcraft, wearingAmulet } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetAdapterContext } from "../../adapter.js";
import { boundNeris, readOnlyContext, reprojectSheet } from "../../testSupport/fixtures.js";
import { renderSheet } from "../../testSupport/renderSheet.js";
import { PlayTab } from "../PlayTab.js";
import { PaladinActions } from "./PaladinActions.js";

beforeEach(() => {
  installMatchMedia(390);
  installLayoutApis();
});

describe("A tracked turn beside a companion", () => {
  test("counts the Bonus Action and the attack the companion took", async () => {
    const user = userEvent.setup();
    const base = step(armed(knight(6), "Longsword"), { kind: "turn", step: "start" });
    const sheet = reprojectSheet(base, { play: { ...base.play, primalBeast: { classId: "hunter" as PcClassId, featureId: "pet" as PcFeatureId,
      form: "land", hp: 20, stamp: 1, turn: { bonus: true, attacks: 1 } } } });
    renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Turn" }));
    expect(await screen.findByText("bonus action · Used with your companion")).toBeVisible();
    expect(screen.getByText("action · Used with your companion")).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Attack" }));
    expect(await screen.findByText("1 of 2 attacks left")).toBeVisible();
  });
});

describe("Paladin Play", () => {
  test("when only a level replacement is available, offer just the other two runes on this weapon", async () => {
    const sheet = inscribed("Frost");
    sheet.play.paladin!.forging!.replaceAt = 20;
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Frost" }));
    const panel = within(screen.getByRole("dialog"));
    const options = within(panel.getByLabelText("Rune")).getAllByRole("option");
    expect(options.map(option => option.textContent)).toEqual(["Blood", "Unholy"]);
    expect(panel.queryByLabelText("Melee weapon")).not.toBeInTheDocument();
    await user.click(panel.getByLabelText("I am holding this melee weapon"));
    await user.click(panel.getByRole("button", { name: "Replace with Blood" }));
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "inscribe", rune: "Blood", weapon: "weapon:maul" } });
  });

  test("a Death Knight picks a rune spell, checks sight and range, and pays the selected slot", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: inscribed("Frost") });
    await user.click(screen.getByRole("button", { name: "Ebon Blade spells" }));
    const panel = within(screen.getByRole("dialog"));
    await user.selectOptions(panel.getByLabelText("Ebon Blade spell"), "Chains of Ice");
    const payment = panel.getByLabelText("Pay for Chains of Ice");
    await user.selectOptions(payment, within(payment).getByRole("option", { name: /Level 2/ }));
    await user.type(panel.getByLabelText("Creature"), "Frost giant");
    await user.type(panel.getByLabelText("2d10 cold damage"), "17");
    const button = panel.getByRole("button", { name: "Cast Chains of Ice · Action" });
    expect(button).toBeDisabled();
    await user.click(panel.getByLabelText("I can see the target"));
    await user.click(panel.getByLabelText("Saved"));
    await user.click(button);
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "ebonSpell", cast: { payment: { poolId: "slot:2" } },
      visible: true, roll: 17, targets: [{ name: "Frost giant", feet: 5, saved: true }] } });
  });

  test("Restoration selects one condition instance and a paid dose from Gear", async () => {
    const user = userEvent.setup();
    const sheet = restorer();
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Healing spells" }));
    const panel = within(screen.getByRole("dialog"));
    const select = async (label: string, name: RegExp) => {
      const picker = panel.getByLabelText(label);
      await user.selectOptions(picker, within(picker).getByRole("option", { name }));
    };
    await select("One effect to end", /Poisoned · #2/);
    await user.click(panel.getByRole("button", { name: "Cast Lesser Restoration · Bonus action" }));
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "restore", conditionId: "c-1", effect: "Poisoned" } });
    await select("Healing spell", /Greater Restoration/);
    await select("One effect to end", /Exhaustion/);
    await select("Diamond dust · 100+ GP", /5 × 25 GP in Gear/);
    const button = panel.getByRole("button", { name: "Cast Greater Restoration · Action" });
    expect(button).toBeDisabled();
    await user.click(panel.getByLabelText("Consume 4 from Gear · 100 GP"));
    await user.click(button);
    expect(recorder.runs[1]).toMatchObject({ action: { effect: "Exhaustion", dust: {
      kind: "carried", rowId: "dust", revision: sheet.inventory.revision,
    }, cast: { payment: { poolId: "slot:5" } } } });
  });

  test("the aura panel checks turn-start healing and requires approval to restart concentration", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: auraKnight(15) });
    await user.click(screen.getByRole("button", { name: "Aura · 10 ft." }));
    const panel = within(screen.getByRole("dialog"));
    await user.click(panel.getByText("Cast a spell aura"));
    await user.selectOptions(panel.getByLabelText("Spell"), "Aura of Life");
    await user.click(panel.getByRole("button", { name: "Cast Aura of Life · Action" }));
    expect(await panel.findByLabelText("Restart this spell")).toBeVisible();
    expect(panel.getByRole("button", { name: "Cast Aura of Life · Action" })).toBeDisabled();
    await user.selectOptions(panel.getByLabelText("Recipient"), "ally");
    const distance = panel.getByLabelText("Distance (ft.)");
    await user.clear(distance);
    await user.type(distance, "30");
    await user.click(panel.getByLabelText("Turn starts here at 0 HP"));
    expect(panel.getByText("Ally regains 1 HP at turn start")).toBeVisible();
    await user.click(panel.getByLabelText("Total cover"));
    expect(panel.queryByText("Ally regains 1 HP at turn start")).not.toBeInTheDocument();
    await user.selectOptions(panel.getByLabelText("Spell"), "Aura of Purity");
    const cast = panel.getByRole("button", { name: "Cast Aura of Purity · Action" });
    expect(cast).toBeDisabled();
    expect(recorder.runs).toHaveLength(1);
    await user.click(panel.getByLabelText("End Concentration on Aura of Life"));
    await user.click(cast);
    expect(recorder.runs).toMatchObject(["Aura of Life", "Aura of Purity"].map(spellId => ({
      action: { kind: "spellAura", cast: { spellId, payment: { poolId: "slot:4" } } },
    })));
  });

  test("Swift Spells opens the actual consecration effect with bonus timing", async () => {
    const user = userEvent.setup();
    const sheet = step(warcraft("ancients"), { kind: "capstone", rule: "elder", mode: "activate" });
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Oath" }));
    const panel = within(screen.getByRole("dialog"));
    await user.selectOptions(panel.getByLabelText("Swift Spells"), "Consecration");
    await user.click(panel.getByRole("button", { name: "Cast Consecration · Bonus action" }));
    expect(await panel.findByLabelText("Chosen creature")).toBeVisible();
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "consecrate", swift: true } });
  });

  test("a Warcraft spell uses the existing named spell payment on the live quick sheet", async () => {
    const user = userEvent.setup();
    const sheet = warcraft();
    sheet.context.authority = boundNeris.context.authority;
    sheet.context.capabilities.liveActions = true;
    const use = vi.fn(async () => ({ kind: "ok", sheet } as const));
    const { recorder } = renderSheet(adapter => <PcSheetAdapterContext.Provider
      value={{ ...adapter, reactions: { use, name: "Carys", spent: false, seen: { start: 3, count: 0 }, locked: false } }}>
      <PaladinActions />
    </PcSheetAdapterContext.Provider>, { sheet });
    await user.click(screen.getByRole("button", { name: "Warcraft spells" }));
    const panel = within(screen.getByRole("dialog"));
    await user.selectOptions(panel.getByLabelText("Warcraft spell"), "Divine Shield");
    await user.click(panel.getByRole("button", { name: "Cast Divine Shield · Reaction" }));
    await user.click(await screen.findByRole("button", { name: /Level 4 slot/ }));
    expect(use).toHaveBeenCalledExactlyOnceWith("Divine Shield", expect.objectContaining({
      key: "spell:charisma:Divine Shield", payment: { kind: "slot", poolId: "slot:4" },
    }));
    expect(recorder.runs).toHaveLength(0);
  });

  test("a Bloodied caster resolves Guided Prayer, and Consecration checks Total Cover without paying twice", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: warcraft() });
    await user.click(screen.getByRole("button", { name: "Warcraft spells" }));
    const panel = within(screen.getByRole("dialog"));
    await user.selectOptions(panel.getByLabelText("Warcraft spell"), "Guided Prayer");
    await user.type(panel.getByLabelText("Healing · 8d4"), "16");
    await user.type(panel.getByLabelText("Lightbringer · d6"), "2");
    const prayer = panel.getByRole("button", { name: "Cast Guided Prayer · Reaction" });
    expect(prayer).toBeDisabled();
    await user.click(panel.getByLabelText(/I just became Bloodied/));
    await user.click(prayer);
    expect(await panel.findByText(/You · \+21 HP/)).toBeVisible();
    await user.selectOptions(panel.getByLabelText("Warcraft spell"), "Consecration");
    await user.click(panel.getByRole("button", { name: "Cast Consecration · Action" }));
    await user.type(await panel.findByLabelText("Chosen creature"), "Dog");
    await user.type(panel.getByLabelText("Radiant damage · d8"), "3");
    await user.click(panel.getByLabelText("Its turn starts here"));
    const covered = panel.getByLabelText("Behind Total Cover");
    await user.click(covered);
    const apply = panel.getByRole("button", { name: "Record damage" });
    expect(apply).toBeDisabled();
    await user.click(covered);
    await user.click(apply);
    expect(await panel.findByText("Dog · 3 radiant damage")).toBeVisible();
    expect(recorder.runs.map(row => row.kind === "paladin" && row.action.kind)).toEqual(["guidedPrayer", "consecrate", "consecration"]);
    expect(recorder.runs[2]).not.toHaveProperty("action.cast");
  });

  test("the Turn button calls out concentration and resolves one save at a time", async () => {
    const user = userEvent.setup();
    const sheet = healer();
    sheet.play.paladin = { owner: sheet.build.classes[0].id, spells: [
      { name: "Aura of Vitality", detail: "30 ft.", rounds: 5, focus: true, saves: [12, 14] },
    ] };
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Turn · Save DC 12" }));
    const panel = within(screen.getByRole("dialog"));
    const save = () => panel.getByRole("button", { name: "Resolve save" });
    expect(save()).toBeDisabled();
    await user.type(panel.getByLabelText("Concentration save total"), "12");
    await user.click(save());
    expect(await panel.findByText(/DC 14 · Constitution/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
    await user.type(panel.getByLabelText("Concentration save total"), "13");
    await user.click(save());
    expect(await panel.findByText(/Concentration lost/)).toBeVisible();
    expect(panel.queryByText("End Aura of Vitality")).toBeNull();
    expect(recorder.runs).toHaveLength(2);
  });

  test("the healing picker explains a blocked copy in Wild Shape without implying that slots ran out", async () => {
    const pc = knight(5);
    const wolf = useDruid(druidFixture(3), { kind: "shape", form: 0 });
    pc.build.classes.push(...wolf.build.classes);
    pc.play.druid = wolf.play.druid;
    pc.build.spellSources[0].spells.push({ name: "Cure Wounds", source: "XPHB", id: "cure" as PcSpellId, spellId: 41,
      level: 1, availability: "alwaysPrepared" });
    const user = userEvent.setup();
    renderSheet(<PaladinActions />, { sheet: reprojectSheet(pc) });
    await user.click(screen.getByRole("button", { name: "Healing spells" }));
    const panel = within(screen.getByRole("dialog"));
    expect(panel.getByText(/current form prevents casting this copy of Cure Wounds/)).toBeVisible();
    expect(panel.queryByText(/No eligible slot/)).not.toBeInTheDocument();
    expect(panel.queryByRole("button", { name: /Cast Cure Wounds/ })).not.toBeInTheDocument();
  });

  test("Prayer shows the same maximum before offering healing or Hit Dice after Vampiric Blood", async () => {
    const pc = inscribed("Blood", 5);
    const blood = pc.calculated.spells.find(spell => spell.name === "Vampiric Blood")!;
    const active = step(pc, { kind: "ebonSpell", targets: [], placed: true,
      cast: { sourceId: blood.sourceId, spellId: blood.id, payment: { kind: "slot", poolId: "slot:1" } } });
    active.build.spellSources[0].spells.push({ name: "Prayer of Healing", source: "XPHB", id: "prayer" as PcSpellId, spellId: 42,
      level: 2, availability: "alwaysPrepared" });
    const sheet = reprojectSheet(active, { currentHp: 60 });
    expect(sheet.vitals).toMatchObject({ currentHp: 60, maxHp: 70 });
    const user = userEvent.setup();
    renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Healing spells" }));
    const panel = within(screen.getByRole("dialog"));
    expect(panel.getByText(/Vampiric Blood ends before healing/)).toBeVisible();
    expect(panel.getByRole("option", { name: "Myself · 60/60 HP" })).toBeInTheDocument();
    await user.type(panel.getByLabelText("Healing · 2d8"), "2");
    expect(panel.getByText("Restore 0 HP")).toBeVisible();
    await user.click(panel.getByText(/Short Rest choices/));
    expect(panel.getByText(/At maximum HP/)).toBeVisible();
    expect(panel.getByRole("button", { name: /Add Death Knight d10 result/ })).toBeDisabled();
  });

  test("Life Bond lets the player pick an Artificer focus and sends that gear revision with the healing", async () => {
    const user = userEvent.setup();
    const paladin = knight(5);
    const steed = paladin.calculated.spells.find(row => row.name === "Find Steed")!;
    const mixed = step(paladin, { kind: "summon", type: "Fey", form: "Elk", feet: 5, unoccupied: true,
      cast: { spellId: steed.id, sourceId: steed.sourceId, payment: { kind: "freeUse", poolId: steed.rights!.poolId! } } });
    const classId = "artisan" as PcClassId;
    const origin = { name: "Artificer", book: "EFA", catalogId: 210, choices: [] };
    mixed.build.classes.push({ id: classId, origin, level: 1, hitDie: 8,
      rules: { spellcasting: { ability: "int", progression: "half", roundUp: true, preparation: "prepared" } } });
    mixed.build.spellSources.push({ id: "tools" as PcSpellSourceId, classId, origin, ability: "int",
      spells: [{ name: "Cure Wounds", source: "XPHB", id: "cure" as PcSpellId, spellId: 22, level: 1, availability: "alwaysPrepared" }] });
    const sheet = reprojectSheet(mixed, { currentHp: 12, revisions: { ...mixed.revisions, inventory: 8 } });
    expect(sheet.calculated.spells.find(row => row.id === "cure")).toMatchObject({ prepared: true, eligible: true });
    expect(sheet.play.paladin?.steed?.form).toBe("Elk");
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Healing spells" }));
    const popup = within(screen.getByRole("dialog"));
    const focus = popup.getByRole("combobox", { name: "Spellcasting focus in hand" });
    await user.selectOptions(focus, "held:thieves' tools");
    await user.type(popup.getByLabelText("Healing · 2d8"), "8");
    await user.click(popup.getByRole("button", { name: /Cast Cure Wounds/ }));
    expect(recorder.runs[0]).toMatchObject({ action: {
      kind: "spellHeal", cast: { sourceId: "tools", spellId: "cure", artificer: { focus: "held:thieves' tools", revision: 8 } },
    } });
  });

  test("healing checks the target, actual upcast and extra aura die. Prayer offers Hit Dice and blocks a second benefit", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: healer(true) });
    await user.click(screen.getByRole("button", { name: "Healing spells" }));
    const popup = within(screen.getByRole("dialog"));
    const cost = popup.getByLabelText("Pay for Cure Wounds");
    await user.selectOptions(cost, within(cost).getByRole("option", { name: /Level 2/ }));
    await user.selectOptions(popup.getByLabelText("Heal"), "other");
    await user.type(popup.getByLabelText("Creature"), "Lark");
    await user.type(popup.getByLabelText("From you (ft.)"), "5");
    await user.type(popup.getByLabelText("Healing · 4d8"), "18");
    await user.click(popup.getByLabelText("Bloodied"));
    expect(popup.getByRole("button", { name: /Cast Cure Wounds/ })).toBeDisabled();
    await user.type(popup.getByLabelText("Lightbringer · d6"), "3");
    await user.click(popup.getByRole("button", { name: /Cast Cure Wounds/ }));
    expect(await popup.findByText(/Lark · \+24 HP/)).toBeInTheDocument();
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "spellHeal", cast: { payment: { poolId: "slot:2" } } } });
    await user.selectOptions(popup.getByLabelText("Healing spell"), "Prayer of Healing");
    await user.type(popup.getByLabelText("Healing · 2d8"), "10");
    await user.type(popup.getByLabelText("Lightbringer · d6"), "4");
    await user.click(popup.getByLabelText(/All remained in range/));
    await user.click(popup.getByText(/Short Rest choices/));
    expect(popup.getByText("Spend Hit Dice")).toBeVisible();
    await user.click(popup.getByRole("button", { name: /Cast Prayer of Healing/ }));
    expect(await popup.findByText(/You already benefited/)).toBeInTheDocument();
    expect(recorder.runs[1]).toMatchObject({ action: { prayer: { kind: "short", completed: true } } });
  });

  test("End turn keeps the reaction available between turns. Next turn restores both actions", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: knight(3) });
    await user.click(screen.getByRole("button", { name: "Turn" }));
    const popup = within(screen.getByRole("dialog"));
    await user.click(popup.getByRole("button", { name: "Start turn" }));
    await user.click(await popup.findByRole("button", { name: "End turn" }));
    expect(await popup.findByText("Between turns")).toBeInTheDocument();
    expect(popup.getByText("reaction · Ready")).toBeInTheDocument();
    expect(popup.queryByText("action · Ready")).toBeNull();
    await user.click(popup.getByRole("button", { name: "Next turn" }));
    expect(await popup.findByText("action · Ready")).toBeInTheDocument();
    expect(popup.getByText("bonus action · Ready")).toBeInTheDocument();
    expect(recorder.runs).toMatchObject([{ action: { step: "start" } }, { action: { step: "end" } }, { action: { step: "start" } }]);
  });

  test("a two-handed longbow defaults to a ranged attack and warns at long range", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: armed(knight(2), "Longbow", "Dagger") });
    await user.click(screen.getByRole("button", { name: "Attack" }));
    const popup = within(screen.getByRole("dialog"));
    await user.selectOptions(popup.getByLabelText("Weapon"), "weapon:longbow");
    await user.type(popup.getByLabelText("Target"), "Wyrm");
    await user.clear(popup.getByLabelText("Distance (ft.)"));
    await user.type(popup.getByLabelText("Distance (ft.)"), "155");
    expect(popup.getByText(/Disadvantage · Heavy · DEX below 13, Long range/)).toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: "Miss" }));
    await user.click(popup.getByRole("button", { name: "Record attack" }));
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "attack", result: "miss", grip: "shoot", target: { feet: 155 } } });
  });

  test("a critical weapon hit carries into a paid Smite without repeating the Radiant Strikes dice", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: armed(knight(11), "Longsword", "Javelin") });
    await user.click(screen.getByRole("button", { name: "Attack" }));
    const popup = within(screen.getByRole("dialog"));
    await user.selectOptions(popup.getByLabelText("Weapon"), "weapon:longsword");
    await user.type(popup.getByLabelText("Target"), "Ogre");
    await user.click(popup.getByRole("button", { name: "Two hands" }));
    await user.click(popup.getByRole("button", { name: "Critical hit" }));
    await user.type(popup.getByLabelText("Die 1"), "9");
    await user.type(popup.getByLabelText("Die 2"), "10");
    await user.type(popup.getByLabelText("Radiant Strikes"), "7");
    await user.click(popup.getByLabelText("Apply Sap"));
    await user.click(popup.getByRole("button", { name: "Record attack" }));
    expect(await popup.findByText("Ogre · Critical hit · 22 slashing damage")).toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: "Smite" }));
    expect(popup.getByText(/recorded hit against Ogre/)).toBeInTheDocument();
    expect(popup.getByText("Divine Smite · 4d8 radiant")).toBeInTheDocument();
    expect(popup.queryByText("Radiant Strikes · 2d8 radiant")).not.toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: /Cast Divine Smite/ }));
    expect(recorder.runs[1]).toMatchObject({ action: { kind: "strike", hit: "melee", target: "Ogre", fromAttack: true, critical: true } });
  });

  test("Interception asks for the hit, a held weapon or shield, sight and the actual d10", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: knight(2, "devotion", [], ["intercept"]) });
    await user.click(screen.getByRole("button", { name: "Powers & reactions" }));
    const popup = within(screen.getByRole("dialog"));
    await user.type(popup.getByLabelText("Creature"), "Beren");
    await user.type(popup.getByLabelText("Damage"), "23");
    await user.type(popup.getByLabelText(/Reduction · 1d10/), "5");
    await user.click(popup.getByLabelText(/see the attacker/));
    await user.click(popup.getByLabelText(/attacker hit/));
    const confirm = popup.getByRole("button", { name: "Interception · Reaction" });
    expect(confirm).toBeDisabled();
    await user.click(popup.getByLabelText(/holding a Shield/));
    expect(popup.getByText(/16 damage after Interception/)).toBeInTheDocument();
    await user.click(confirm);
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "reaction", reaction: { rule: "intercept", damage: 23, roll: 5 } } });
  });

  test("an attuned Amulet is a separate Channel payment and the class charge stays available", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: wearingAmulet(knight(3)) });
    await user.click(screen.getByRole("button", { name: "Channel" }));
    const popup = within(screen.getByRole("dialog"));
    const select = popup.getByRole("combobox", { name: "Pay for Channel Divinity" });
    await user.selectOptions(select, "item:worn:Devout");
    await user.click(popup.getByRole("button", { name: "Divine Sense · Bonus action" }));
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "sense", devout: "item:worn:Devout" } });
    expect(await popup.findByRole("option", { name: /Spent until dawn/ })).toBeDisabled();
    expect(popup.getByText("2 / 2 uses")).toBeInTheDocument();
    expect(select).toHaveValue("");
  });

  test("the live quick panel previews the reaction but only the board pays for it", async () => {
    const user = userEvent.setup();
    const sheet = knight(3, "redemption");
    sheet.context.authority = boundNeris.context.authority;
    sheet.context.capabilities.liveActions = true;
    const use = vi.fn(async () => ({ kind: "ok", sheet } as const));
    const { recorder } = renderSheet(adapter => <PcSheetAdapterContext.Provider
      value={{ ...adapter, reactions: { use, name: "Carys", spent: false, seen: { start: 3, count: 0 }, locked: false } }}>
      <PlayTab layout="compact" variant="quick" />
    </PcSheetAdapterContext.Provider>, { sheet });
    await user.click(screen.getByRole("button", { name: "Oath" }));
    const popup = within(screen.getByRole("dialog"));
    await user.type(popup.getByLabelText("Attacker"), "Marilith");
    await user.type(popup.getByLabelText("Damage"), "19");
    await user.selectOptions(popup.getByLabelText(/Attacker’s Wisdom save/), "saved");
    expect(popup.getByText(/Marilith · Wisdom DC 13 · 9 radiant/)).toBeInTheDocument();
    await user.click(popup.getByLabelText(/just damaged a creature/));
    await user.click(popup.getByRole("button", { name: /Use Rebuke the Violent/ }));
    expect(use).toHaveBeenCalledExactlyOnceWith("Rebuke the Violent", expect.objectContaining({
      key: "violent", payment: { kind: "pool", poolId: "channel" },
    }));
    expect(recorder.runs).toHaveLength(0);
  });

  test("a level 5 slot can recover the oath use without restarting it or giving back a bonus action", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: knight(20, "vengeance") });
    await user.click(screen.getByRole("button", { name: "Turn" }));
    const popup = within(screen.getByRole("dialog"));
    await user.click(popup.getByRole("button", { name: "Start turn" }));
    await user.click(popup.getByRole("button", { name: "Oath" }));
    await user.click(popup.getByRole("button", { name: /Activate · bonus action/ }));
    expect(await popup.findByText("100 rounds left")).toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: /Regain use · No action/ }));
    expect(await popup.findByRole("button", { name: /Restart · bonus action/ })).toBeDisabled();
    expect(recorder.runs.at(-1)).toMatchObject({ action: { kind: "capstone", rule: "angel", mode: "restore", slotId: "slot:5" } });
    await user.click(popup.getByRole("button", { name: "End Avenging Angel" }));
    expect(await popup.findByRole("button", { name: /Activate · bonus action/ })).toBeDisabled();
  });

  test("Abjure Foes checks visibility, range and level and resolves the save in the same panel", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: knight(9, "ancients") });
    await user.click(screen.getByRole("button", { name: "Channel" }));
    const popup = within(screen.getByRole("dialog"));
    await user.selectOptions(popup.getByLabelText("Channel option"), "abjure");
    const use = popup.getByRole("button", { name: "Abjure Foes · Magic action" });
    await user.type(popup.getByLabelText("creature 1"), "Ogre");
    const distance = popup.getByLabelText("Distance (ft.)");
    await user.clear(distance);
    await user.type(distance, "61");
    await user.click(popup.getByLabelText(/present a Holy Symbol/));
    expect(use).toBeDisabled();
    await user.clear(distance);
    await user.type(distance, "60");
    expect(use).toBeDisabled();
    await user.click(popup.getByLabelText(/present a Holy Symbol/));
    await user.click(use);
    expect(await popup.findByText("Ogre · Save pending")).toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: "Failed" }));
    expect(await popup.findByText("Ogre · Active")).toBeInTheDocument();
    expect(popup.getByText("1 / 2 uses")).toBeInTheDocument();
    expect(recorder.runs).toHaveLength(2);
  });

  test("a critical unarmed hit spends one Smite and one Channel together and previews the separate damage dice", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: knight(11, "glory") });
    await user.click(screen.getByRole("button", { name: "Smite" }));
    const popup = within(screen.getByRole("dialog"));
    expect(popup.getByRole("button", { name: /Cast Divine Smite/ })).toBeDisabled();
    await user.selectOptions(popup.getByLabelText("I just hit with"), "unarmed");
    await user.selectOptions(popup.getByLabelText("Target type"), "fiend");
    await user.click(popup.getByLabelText("Critical hit"));
    expect(popup.getByText("Divine Smite · 6d8 radiant")).toBeInTheDocument();
    expect(popup.getByText("Radiant Strikes · 2d8 radiant")).toBeInTheDocument();
    await user.selectOptions(popup.getByLabelText(/After Divine Smite/), "inspiring");
    const cast = popup.getByRole("button", { name: /Bonus action \+ 1 Channel/ });
    expect(cast).toBeDisabled();
    await user.type(popup.getByLabelText("Inspiring Smite · 2d8"), "12");
    await user.click(cast);
    expect(await popup.findByText("You · 23 temporary HP")).toBeInTheDocument();
    expect(recorder.runs).toHaveLength(1);
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "strike", rider: { kind: "inspiring", rolled: 12 }, cast: { payment: { kind: "freeUse" } } } });
  });

  test("Glory can take a smaller grant and spend an Amulet charge with no Channel left", async () => {
    const user = userEvent.setup();
    const sheet = knight(3, "glory");
    sheet.play.tempHp = 17;
    const empty = wearingAmulet(step(step(sheet, { kind: "sense" }), { kind: "sense" }));
    const { recorder } = renderSheet(<PaladinActions />, { sheet: empty });
    await user.click(screen.getByRole("button", { name: "Smite" }));
    const panel = within(screen.getByRole("dialog"));
    await user.selectOptions(panel.getByLabelText("I just hit with"), "melee");
    await user.selectOptions(panel.getByLabelText(/After Divine Smite/), "inspiring");
    await user.type(panel.getByLabelText("Inspiring Smite · 2d8"), "7");
    await user.selectOptions(panel.getByLabelText("Pay for Channel Divinity"), "item:worn:Devout");
    const commit = panel.getByRole("button", { name: /Cast Divine Smite/ });
    expect(commit).toBeDisabled();
    expect(panel.getByText("Keep my current 17")).toBeInTheDocument();
    await user.selectOptions(panel.getByLabelText("My existing temporary HP"), "replace");
    await user.click(commit);
    expect(await panel.findByText("You · 10 temporary HP")).toBeInTheDocument();
    expect(recorder.runs[0]).toMatchObject({ action: { rider: { shares: [{ temporary: "replace" }] }, devout: "item:worn:Devout" } });
  });

  test("casts Find Steed once with its free use and keeps a replacement an explicit choice", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: knight(13) });
    await user.click(screen.getByRole("button", { name: "Steed" }));
    const popup = within(screen.getByRole("dialog"));
    const summon = popup.getByRole("button", { name: /Summon steed/ });
    expect(summon).toBeDisabled();
    await user.selectOptions(popup.getByLabelText("Steed type"), "Fey");
    await user.click(popup.getByLabelText("The space is unoccupied"));
    await user.click(summon);
    expect(await popup.findByText("Warhorse · Fey")).toBeInTheDocument();
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "summon", type: "Fey", cast: { payment: { kind: "freeUse" } } } });
    await user.click(popup.getByText("Cast Find Steed again"));
    const select = popup.getByLabelText("Pay for Find Steed");
    await user.selectOptions(select, within(select).getByRole("option", { name: /Level 4/ }));
    expect(popup.getByText(/AC 14 · 45 HP · Speed 60 ft. · Fly 60 ft./)).toBeInTheDocument();
    expect(popup.getByRole("button", { name: /Replace steed/ })).toBeDisabled();
    expect(recorder.runs).toHaveLength(1);
  });

  test("mounting after selecting Slam changes both the displayed action and the submitted action to Dash", async () => {
    const user = userEvent.setup();
    const sheet = knight(5);
    sheet.play.paladin = { owner: sheet.build.classes[0].id, steed: {
      form: "Elk", type: "Celestial", rank: 2, hp: 25, used: false, riding: false, diceSpent: 0,
    } };
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Steed" }));
    const popup = within(screen.getByRole("dialog"));
    const action = popup.getByLabelText("Steed action");
    await user.selectOptions(action, "Slam");
    expect(popup.getByRole("button", { name: "Use Slam" })).toBeEnabled();
    await user.click(popup.getByRole("button", { name: "Mount within 5 ft." }));
    expect(await popup.findByRole("button", { name: "Dismount" })).toBeEnabled();
    expect(action).toHaveValue("Dash");
    expect(popup.queryByText("Use Slam")).not.toBeInTheDocument();
    expect(popup.queryByLabelText("Reach (ft.)")).not.toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: "Use Dash" }));
    expect(recorder.runs.at(-1)).toMatchObject({ action: { kind: "steedAction", action: "Dash" } });
    await user.click(popup.getByText("Falling off · DC 10 Dexterity"));
    await user.type(popup.getByLabelText("Dexterity save total"), "9");
    await user.click(popup.getByRole("button", { name: "Fall from steed" }));
    expect(await popup.findByRole("button", { name: "Mount within 5 ft." })).toBeEnabled();
    expect(recorder.runs.at(-1)).toMatchObject({ action: { kind: "steedFall", total: 9 } });
  });

  test("Healing Touch can target the tracked mount. Correcting both counts leaves its HP intact", async () => {
    const user = userEvent.setup();
    const sheet = knight(5);
    sheet.play.paladin = { owner: sheet.build.classes[0].id, steed: {
      form: "Elk", type: "Celestial", rank: 2, hp: 18, used: false, riding: false, diceSpent: 1,
    } };
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Steed" }));
    const popup = within(screen.getByRole("dialog"));
    const choices = popup.getByLabelText("Healing Touch recipient");
    await user.selectOptions(choices, "other");
    expect(popup.getByLabelText("Target")).toBeInTheDocument();
    await user.selectOptions(choices, "steed");
    expect(popup.queryByLabelText("Target")).not.toBeInTheDocument();
    expect(popup.queryByLabelText("From steed (ft.)")).not.toBeInTheDocument();
    await user.type(popup.getByLabelText("Healing · 2d8 before +2"), "11");
    await user.click(popup.getByRole("button", { name: "Use Healing Touch" }));
    expect(await popup.findByText("Healing Touch · Spent until Long Rest")).toBeInTheDocument();
    expect(recorder.runs.at(-1)).toMatchObject({ action: { kind: "touch", target: { kind: "steed", feet: 0 } } });
    await user.click(popup.getByText("Correct steed counters"));
    await user.click(popup.getByRole("button", { name: "Restore one d10" }));
    expect(await popup.findByText(/Level 2 · 2d10 left/)).toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: "Restore · Healing Touch" }));
    expect(await popup.findByLabelText("Healing Touch recipient")).toBeInTheDocument();
    expect(popup.getByText("25 / 25 HP")).toBeInTheDocument();
  });

  test("one bonus action shows its price and heals and cleanses without changing unrelated conditions", async () => {
    const user = userEvent.setup();
    const sheet = knight(14, "devotion", ["Poisoned", "Blinded", "Restrained"]);
    const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet });
    const panel = within(screen.getByRole("group", { name: "Paladin actions" }));
    await user.click(panel.getByRole("button", { name: "Lay on Hands" }));
    const popup = within(screen.getByRole("dialog"));
    await user.type(popup.getByLabelText("HP to restore"), "6");
    await user.click(popup.getByLabelText("Poisoned"));
    await user.click(popup.getByLabelText("Blinded"));
    expect(popup.queryByLabelText("Restrained")).not.toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: "Bonus action · Spend 16 points" }));
    expect(recorder.runs).toHaveLength(1);
    expect(recorder.runs[0]).toMatchObject({ kind: "paladin", action: { kind: "hands", hp: 6, remove: ["Poisoned", "Blinded"] } });
    expect(await popup.findByText("54 / 70 points")).toBeInTheDocument();
    expect(popup.getByRole("button", { name: "Myself · 30/60 HP" })).toBeInTheDocument();
    expect(popup.queryByLabelText("Poisoned")).not.toBeInTheDocument();
    expect(popup.getByRole("button", { name: /Spend 0 points/ })).toBeDisabled();
  });

  test("the quick sheet checks distance and can switch an elemental resistance without opening Build", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: knight(18, "genies") });
    await user.click(screen.getByRole("button", { name: "Aura · 30 ft." }));
    const popup = within(screen.getByRole("dialog"));
    await user.selectOptions(popup.getByLabelText("Recipient"), "ally");
    const feet = popup.getByLabelText("Distance (ft.)");
    await user.clear(feet);
    await user.type(feet, "31");
    expect(popup.getByText("Outside your aura.")).toBeInTheDocument();
    await user.clear(feet);
    await user.type(feet, "30");
    await user.selectOptions(popup.getByLabelText(/Elemental Shielding/), "thunder");
    await user.click(popup.getByRole("button", { name: /Switch at turn start/ }));
    expect(await popup.findByText("Resist thunder")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "element", element: "thunder" } });
  });

  test("a sheet without the command capability has no spending controls", () => {
    renderSheet(<PaladinActions />, { sheet: { ...knight(), context: readOnlyContext() } });
    expect(screen.queryByRole("group", { name: "Paladin actions" })).not.toBeInTheDocument();
  });
});
