import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { druidFixture } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { emptyCaster, persistentContext, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { DruidActions } from "./DruidActions.js";

beforeEach(() => {
  installMatchMedia(390);
  installLayoutApis();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });

test("a Wizard records a separate casting on their own Spells tab and can correct the last unspent gift", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(emptyCaster, { context: persistentContext({ commands: ["druid", "cast"] }) });
  const { recorder } = renderSheet(<SpellsTab layout="compact" />, { sheet });
  await user.click(button("Receive Innervate"));
  expect(screen.getByText(/Tamsin Reed/)).toBeInTheDocument();
  await user.click(button("Cancel"));
  expect(recorder.runs).toHaveLength(0);
  await user.click(button("Receive Innervate"));
  await user.click(button("Record slot"));
  expect(recorder.runs[0]).toMatchObject({ kind: "druid", action: { kind: "receiveInnervate", confirmed: true } });
  expect(screen.getByText(/Innervate · 1 level 4 slot left/)).toBeInTheDocument();
  await user.click(button("Receive Innervate"));
  await user.click(button("Confirm separate casting"));
  expect(screen.getByText(/Innervate · 2 level 4 slots left/)).toBeInTheDocument();
  await user.click(button("Remove received slot"));
  await user.click(button("Remove slot"));
  expect(recorder.runs[2]).toMatchObject({ action: { kind: "releaseInnervate", at: sheet.revisions.play + 2, confirmed: true } });
  expect(screen.getByText(/Innervate · 1 level 4 slot left/)).toBeInTheDocument();
});

test("the receipt is absent on a read-only sheet", () => {
  renderSheet(<SpellsTab layout="compact" />, { sheet: reprojectSheet(emptyCaster, { context: readOnlyContext() }) });
  expect(screen.queryByText("Receive Innervate")).toBeNull();
});

test("giving Innervate to someone else never also credits the caster", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<DruidActions />, { sheet: druidFixture(10, "land", { warcraft: true }) });
  await user.click(button("Fury & slots"));
  await user.click(screen.getByRole("checkbox", { name: "Give the slot to me" }));
  expect(screen.getByText(/recipient to choose Receive Innervate/)).toBeInTheDocument();
  await user.click(button("Give another creature a level 4 slot"));
  expect(recorder.runs[0]).toMatchObject({ action: { kind: "innervate", slot: "slot:5" } });
  expect(recorder.runs[0]).not.toHaveProperty("action.self");
  expect(screen.queryByText(/Innervate · 1 level 4 slot left/)).toBeNull();
});
