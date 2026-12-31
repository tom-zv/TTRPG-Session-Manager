import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { id, run, src, summonerFixture } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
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
  await user.selectOptions(screen.getByLabelText("Form"), "1");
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
  expect(screen.getByText("The spirit is gone.")).toBeVisible();
});

test("a summoned Beast’s Tough saves use half the slot level", async () => {
  const user = userEvent.setup();
  const ready = summonerFixture();
  const sheet = run(ready, { kind: "cast", sourceId: src, spellId: id("dinosaur"),
    druidChoice: 2, payment: { kind: "slot", poolId: "slot:7" } });
  renderSheet(<DruidActions />, { sheet, rollDie: () => 3 });
  await user.click(button("Summon Dinosaur · 70 HP"));
  await user.click(screen.getByText("Abilities, saves and senses"));
  await user.click(button("STR save 1d20+8"));
  expect(screen.getByText("3+8 = 11")).toBeVisible();
  await user.click(button("Dismiss spirit"));
  expect(screen.getByText("The spirit is gone.")).toBeVisible();
});
