import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { druidFixture, id, run, src, summonerFixture, use } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { DruidActions } from "./DruidActions.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });

test("the cast records the chosen insect and paid slot together, and Play uses that creature until it drops", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<><SpellsTab layout="compact" /><DruidActions /></>, { sheet: summonerFixture(), rollDie: () => 2 });
  await user.click(button("Cast Giant Insect"));
  await user.selectOptions(screen.getByLabelText("Choose form"), "1");
  await user.click(button(/^Level 5 slot/));
  expect(recorder.runs).toMatchObject([{ kind: "cast", sourceId: src, spellId: id("insect"), druidChoice: 1,
    payment: { kind: "slot", poolId: "slot:5" } }]);
  await user.click(button("Giant Insect · 40 HP"));
  await user.click(button("Web Bolt attack 1d20+10"));
  expect(screen.getByText("2+10 = 12")).toBeVisible();
  await user.click(button("Critical Bludgeoning"));
  expect(screen.getByText("Critical · 2 + 2+8 = 12")).toBeVisible();
  await user.type(screen.getByLabelText("Giant Spider HP · 40 / 40"), "7");
  await user.click(button("Set HP"));
  await user.type(screen.getByLabelText("Giant Spider HP · 7 / 40"), "0");
  await user.click(button("Reduce to 0 HP"));
  expect(screen.getByText("The spell has ended.")).toBeVisible();
});

test("Guardian Spirit heals a summoned Beast, whose Tough saves use half the slot level", async () => {
  const user = userEvent.setup();
  const ready = summonerFixture();
  const hawk = use(ready, { kind: "totem", spirit: "hawk" });
  const rex = run({ ...hawk, druidCalls: ready.druidCalls }, { kind: "cast", sourceId: src, spellId: id("dinosaur"),
    druidChoice: 2, payment: { kind: "slot", poolId: "slot:7" } });
  const sheet = use(rex, { kind: "callHp", hp: 49 });
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => 3 });
  await user.click(button("Summon Dinosaur · 49 HP"));
  await user.click(button("Heal 9 at turn end in aura"));
  expect(recorder.runs[0]).toMatchObject({ action: { kind: "callHp", hp: 58 } });
  await user.click(screen.getByText("Abilities, saves and senses"));
  await user.click(button("STR save 1d20+8"));
  expect(screen.getByText("3+8 = 11")).toBeVisible();
  await user.click(button("End concentration"));
  expect(screen.getByText("The spell has ended.")).toBeVisible();
});

test("the Ritual warning distinguishes Speak with Animals with and without a slot", async () => {
  const user = userEvent.setup();
  const ready = summonerFixture();
  const sheet = run(ready, { kind: "cast", sourceId: src, spellId: id("beast"), druidChoice: 1,
    payment: { kind: "slot", poolId: "slot:2" } });
  renderSheet(<><SpellsTab layout="compact" /><DruidActions /></>, { sheet });
  await user.click(button("Cast Speak with Animals"));
  expect(screen.getByText("Casting as a Ritual ends Summon Beast.")).toBeVisible();
  await user.click(button(/^Level 1 slot/));
  expect(button("Summon Beast · 30 HP")).toBeEnabled();
  await user.click(button("Cast Speak with Animals"));
  await user.click(button("Ritual, no slot"));
  expect(screen.queryByRole("button", { name: /Summon Beast ·/ })).not.toBeInTheDocument();
});
test("the player resolves each hit in order and can end the spell when a save fails", async () => {
  const user = userEvent.setup();
  const ready = summonerFixture();
  const cast = run(ready, { kind: "cast", sourceId: src, spellId: id("beast"), druidChoice: 1,
    payment: { kind: "slot", poolId: "slot:2" } });
  const sheet = run(run(cast, { kind: "damage", amount: 25 }), { kind: "damage", amount: 4 });
  const { recorder } = renderSheet(<DruidActions />, { sheet, rollDie: () => 10 });
  await user.click(button("Summon Beast · CON save DC 12"));
  expect(screen.getByText(/2 hits to resolve/)).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Roll"), "high");
  await user.click(button("CON save 1d20+2 with Advantage"));
  expect(screen.getByText("10, 10 → 10+2 = 12")).toBeVisible();
  await user.click(button("Save passed"));
  expect(screen.getByText("Concentration · CON save DC 10")).toBeVisible();
  expect(screen.queryByText("10, 10 → 10+2 = 12")).not.toBeInTheDocument();
  await user.click(button("End concentration"));
  expect(recorder.runs).toMatchObject([{ action: { kind: "maintain" } }, { action: { kind: "endCall" } }]);
});
test("a player chooses self for Regrowth, rolls on consecutive turns and resolves the full final roll", async () => {
  const user = userEvent.setup();
  const sheet = summonerFixture(druidFixture(17, "moon", { warcraft: true, hp: 2 }));
  const { recorder } = renderSheet(<><SpellsTab layout="compact" /><DruidActions /></>, { sheet, rollDie: () => 7 });
  await user.click(button("Cast Regrowth"));
  await user.selectOptions(screen.getByLabelText("Choose target"), "1");
  await user.click(button(/^Level 3 slot/));
  await user.click(button("Regrowth · level 3"));
  await user.click(button("Initial healing 3d8"));
  await user.click(button("Heal 21 HP"));
  expect(screen.getByText(/Yourself · 21 HP restored/)).toBeVisible();
  await user.click(button("Start next turn"));
  await user.click(button("Start of turn 1d8"));
  await user.click(button("Heal 7 HP and end Regrowth"));
  expect(screen.getByText("The spell has ended.")).toBeVisible();
  expect(recorder.runs).toMatchObject([
    { kind: "cast", druidChoice: 1 }, { action: { kind: "regrowth", healing: 21 } },
    { action: { kind: "newTurn" } }, { action: { kind: "regrowth", healing: 7 } },
  ]);
});

test("Tranquility can include the origin and the Bonus Action uses the paid rank", async () => {
  const user = userEvent.setup();
  const sheet = summonerFixture(druidFixture(17, "moon", { warcraft: true }));
  renderSheet(<><SpellsTab layout="compact" /><DruidActions /></>, { sheet, rollDie: () => 3 });
  await user.click(button("Cast Tranquility"));
  await user.selectOptions(screen.getByLabelText("Choose who gains Resistance"), "1");
  await user.click(button(/^Level 8 slot/));
  await user.click(button("Tranquility · level 8"));
  expect(screen.getByText(/including you/)).toBeVisible();
  await user.click(button("Heal each ally 4d8+4"));
  expect(screen.getByText("Restore 16 HP to each ally.")).toBeVisible();
  await user.click(button("Mark Bonus Action used"));
  expect(screen.queryByRole("button", { name: /Heal each ally/ })).toBeNull();
  await user.click(button("Start next turn"));
  expect(button("Heal each ally 4d8+4")).toBeEnabled();
});
test("a Warcraft Druid casts Wrath at level 1 without needing or offering Wild Shape", async () => {
  const user = userEvent.setup();
  const sheet = summonerFixture(druidFixture(1, "moon", { warcraft: true }));
  renderSheet(<><SpellsTab layout="compact" /><DruidActions /></>, { sheet, rollDie: () => 5 });
  await user.click(button("Cast Wrath"));
  expect(screen.getByText(/open Spell rolls on Play/)).toBeVisible();
  await user.click(button(/^At will/));
  await user.click(button("Spell rolls"));
  expect(screen.queryByRole("button", { name: /Wild Shape/ })).toBeNull();
  await user.click(button("Ranged spell attack 1d20+6"));
  await user.click(button("Critical Lightning"));
  expect(screen.getByText("Critical · 5 + 5 = 10")).toBeVisible();
  await user.click(button("Resolve Wrath"));
  expect(screen.getByText("All spell rolls resolved.")).toBeVisible();
});

test("Moonfire offers the paid damage, rounded half and delayed damage separately", async () => {
  const user = userEvent.setup();
  const sheet = summonerFixture(druidFixture(11, "moon", { warcraft: true }));
  renderSheet(<><SpellsTab layout="compact" /><DruidActions /></>, { sheet, rollDie: () => 3 });
  await user.click(button("Cast Moonfire"));
  await user.click(button(/^Level 4 slot/));
  await user.click(button("Spell rolls"));
  await user.click(button("Radiant 5d8"));
  expect(screen.getByText("Failed 15 · saved 7")).toBeVisible();
  await user.click(button("Extra Radiant on failure 4d8"));
  expect(screen.getByText("3 + 3 + 3 + 3 = 12")).toBeVisible();
  await user.click(button("Resolve Moonfire"));
  expect(screen.getByText("All spell rolls resolved.")).toBeVisible();
});
