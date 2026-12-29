import { fireEvent, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import type { PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import { beastMaster, companion, rangerFixture } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PlayTab } from "../play/PlayTab.js";
import { RestDialog } from "../rest/RestDialog.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(320);
  installLayoutApis();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const amount = () => screen.getByRole("spinbutton", { name: "Amount" });

function ranger({ level = 7, form = "beast-of-the-land", beast, bound = false, currentHp, spent = {} }: {
  level?: number; form?: string; beast?: Partial<PrimalBeast>; bound?: boolean; currentHp?: number; spent?: Record<string, number>;
} = {}) {
  const base = beastMaster(rangerFixture(level), form);
  const [{ id: classId }] = base.build.classes;
  return reprojectSheet(base, {
    ...(bound && { context: boundNeris.context }), ...(currentHp !== undefined && { currentHp }),
    play: { ...base.play, spent, ...(beast && { primalBeast: { classId, featureId: companion, form: "land", damage: "slashing", hp: 40, stamp: 5, ...beast } }) },
  });
}
async function open(sheet: ReturnType<typeof ranger>, onTabChange?: () => void) {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" variant={sheet.context.authority.kind === "live" ? "quick" : "full"} onTabChange={onTabChange} />, { sheet });
  await user.click(button(/^Primal Companion/));
  return { user, recorder };
}

test("summoning asks only the Strike damage of the saved form, then shows the living beast", async () => {
  const { user, recorder } = await open(ranger());
  expect(button("Summon")).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: "Strike damage" }), "piercing");
  await user.click(button("Summon"));
  expect(recorder.runs).toMatchObject([{ kind: "primalBeast", action: { type: "summon", damage: "piercing" } }]);
  expect(await screen.findByText("AC 16 · 40/40 HP")).toBeVisible();
  expect(screen.getByText(/1d8 \+5 Piercing or Force/)).toBeVisible();
  expect(screen.getByText(/takes only the Dodge action unless you command it/)).toBeVisible();
  expect(screen.queryByText(/Bestial Fury/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Summon" })).toBeNull();
});

test("the Sky form has one damage type and asks nothing", async () => {
  const { user, recorder } = await open(ranger({ form: "beast-of-the-sky" }));
  expect(screen.queryByRole("combobox")).toBeNull();
  await user.click(button("Summon"));
  expect(recorder.runs).toMatchObject([{ action: { type: "summon", damage: "slashing" } }]);
});

test("a missing form leads to its choice in Build", async () => {
  const onTabChange = vi.fn();
  const { user } = await open(ranger({ form: "" }), onTabChange);
  expect(screen.queryByRole("button", { name: "Summon" })).toBeNull();
  await user.click(button("Open the form choice"));
  expect(onTabChange).toHaveBeenCalledWith("features", { featureId: companion });
});

test("damage, healing and temporary HP name the present body", async () => {
  const { user, recorder } = await open(ranger({ level: 15, beast: {} }));
  expect(screen.getByText(/Bestial Fury/)).toBeVisible();
  expect(screen.getByText(/Share Spells/)).toBeVisible();
  for (const [name, value] of [["Damage", "12"], ["Heal", "5"], ["Set temporary HP", "3"]]) {
    expect(button(name)).toBeDisabled();
    await user.type(amount(), value);
    await user.click(button(name));
  }
  expect(recorder.runs).toMatchObject([
    { action: { type: "damage", stamp: 5, amount: 12 } }, { action: { type: "heal", stamp: 5, amount: 5 } }, { action: { type: "tempHp", stamp: 5, amount: 3 } },
  ]);
  expect(await screen.findByText("AC 16 · 33/80 HP + 3 temp")).toBeVisible();
});

test("a fallen beast asks for touch, the hour and a slot, and returns only after the minute", async () => {
  const { user, recorder } = await open(ranger({ beast: { hp: 0 } }));
  expect(screen.queryByRole("button", { name: "Damage" })).toBeNull();
  await user.selectOptions(screen.getByRole("combobox", { name: "Spend a spell slot" }), "slot:2");
  expect(button("Spend the slot")).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: /within the last hour/ }));
  await user.click(button("Spend the slot"));
  expect(await screen.findByText(/The slot is spent/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Spend the slot" })).toBeNull();
  await user.click(button("1 minute has passed"));
  expect(recorder.runs).toMatchObject([
    { action: { type: "revive", stamp: 5, poolId: "slot:2", withinHour: true } }, { action: { type: "return", stamp: 5, minutePassed: true } },
  ]);
  expect(await screen.findByText("AC 16 · 40/40 HP")).toBeVisible();
});

test("a downed Ranger keeps the beast until the player confirms the death", async () => {
  const { user, recorder } = await open(ranger({ beast: {}, currentHp: 0 }));
  await user.click(button("My Ranger died"));
  expect(recorder.runs).toEqual([]);
  await user.click(button("The beast vanishes"));
  expect(recorder.runs).toMatchObject([{ action: { type: "ownerDied", stamp: 5 } }]);
});

test("during an encounter HP stay editable while summoning and revival wait", async () => {
  const { user, recorder } = await open(ranger({ beast: { hp: 1 }, bound: true }));
  await user.type(amount(), "1");
  await user.click(button("Damage"));
  expect(recorder.runs).toHaveLength(1);
  expect(await screen.findByText(/Revive it on your sheet after this encounter/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Spend the slot" })).toBeNull();
});

test("a free summon waits for the encounter to end", async () => {
  const { user } = await open(ranger({ bound: true }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Strike damage" }), "slashing");
  expect(screen.getByText("Summon it on your sheet after this encounter.")).toBeVisible();
  expect(button("Summon")).toBeDisabled();
});

test("the present beast stays when the saved form changes", async () => {
  await open(ranger({ form: "beast-of-the-sea", beast: {} }));
  expect(screen.getByRole("heading", { name: "Beast of the Land" })).toBeVisible();
  expect(screen.getByText(/saved form is now Beast of the Sea/)).toBeVisible();
});

test("a Ranger without the feature has no control", () => {
  renderSheet(<PlayTab layout="compact" />, { sheet: rangerFixture(7) });
  expect(screen.queryByRole("button", { name: /^Primal Companion/ })).toBeNull();
});

test("the Short Rest spends the beast's Hit Dice beside the Ranger's", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<RestDialog kind="short" onClose={() => {}} />, { sheet: ranger({ beast: { hp: 10 } }) });
  const group = within(screen.getByRole("group", { name: /Beast of the Land/ }));
  await user.type(group.getByRole("spinbutton"), "6");
  await user.click(group.getByRole("button", { name: "Add the beast’s result" }));
  const changes = screen.getByRole("region", { name: "Changes" });
  expect(changes).toHaveTextContent(/Beast of the Land HP.*10.*18/);
  await user.click(button("Finish short rest"));
  expect(recorder.runs).toMatchObject([{ kind: "rest", rest: { kind: "short", beast: { stamp: 5, hitDice: [6] } } }]);
});

test("the Long Rest replaces the beast only when asked, and waits for the damage type", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<RestDialog kind="long" onClose={() => {}} />, { sheet: ranger({ form: "beast-of-the-sea", beast: { hp: 0 } }) });
  await user.click(screen.getByRole("checkbox", { name: /Summon a new Beast of the Sea/ }));
  expect(button("Finish long rest")).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: "Strike damage" }), "bludgeoning");
  expect(screen.getByRole("region", { name: "Changes" })).toHaveTextContent(/Beast of the Sea arrives/);
  await user.click(button("Finish long rest"));
  expect(recorder.runs).toMatchObject([{ rest: { kind: "long", beast: { stamp: 5, replace: "bludgeoning" } } }]);
});

/** The open window after the sheet's watch brought another body under it. */
function refreshedRest(kind: "short" | "long", next: Partial<PrimalBeast> | undefined) {
  const rendered = renderSheet(adapter => <><RestDialog kind={kind} onClose={() => {}} /><button onClick={() => void adapter.refresh()}>Watch</button></>, {
    sheet: ranger({ beast: { hp: 10, hitDiceSpent: 1 } }),
    refresh: current => ({ ...ranger({ beast: next }), revisions: { ...current.revisions, play: current.revisions.play + 2 } }),
  });
  return { ...rendered, refresh: () => fireEvent.click(screen.getByText("Watch")) };
}

test.each([[{ hp: 7, stamp: 9, hitDiceSpent: 2 }], [undefined]])("a replacement chosen for another body stops the Long Rest until it is reviewed (now %j)", async next => {
  const user = userEvent.setup();
  const { recorder, refresh } = refreshedRest("long", next);
  await user.click(screen.getByRole("checkbox", { name: /Summon a new Beast/ }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Strike damage" }), "piercing");
  expect(button("Finish long rest")).toBeEnabled();
  refresh();
  expect(await screen.findByText(/Your beast has changed/)).toBeVisible();
  expect(button("Finish long rest")).toBeDisabled();
  expect(recorder.runs).toEqual([]);
  await user.click(button("Clear my earlier choice"));
  await user.click(button("Finish long rest"));
  expect(recorder.runs).toHaveLength(1);
  expect(recorder.runs[0]).not.toHaveProperty("rest.beast");
});

test("a replacement still waiting for its damage type also stops at another body", async () => {
  const user = userEvent.setup();
  const { refresh } = refreshedRest("long", { hp: 7, stamp: 9 });
  await user.click(screen.getByRole("checkbox", { name: /Summon a new Beast/ }));
  refresh();
  expect(await screen.findByText(/Your beast has changed/)).toBeVisible();
  expect(button("Finish long rest")).toBeDisabled();
});

test("Hit Dice rolled for another body stop the Short Rest until they are reviewed", async () => {
  const user = userEvent.setup();
  const { recorder, refresh } = refreshedRest("short", { hp: 12, stamp: 9 });
  await user.type(screen.getByRole("spinbutton", { name: /^Beast/ }), "6");
  await user.click(button("Add the beast’s result"));
  refresh();
  expect(await screen.findByText(/Your beast has changed/)).toBeVisible();
  expect(button("Finish short rest")).toBeDisabled();
  await user.click(button("Clear my earlier choice"));
  await user.type(screen.getByRole("spinbutton", { name: /^Beast/ }), "3");
  await user.click(button("Add the beast’s result"));
  await user.click(button("Finish short rest"));
  expect(recorder.runs).toMatchObject([{ rest: { kind: "short", beast: { stamp: 9, hitDice: [3] } } }]);
});

test("another body arriving with nothing chosen leaves an ordinary rest ready", async () => {
  const user = userEvent.setup();
  const { recorder, refresh } = refreshedRest("long", { hp: 7, stamp: 9 });
  refresh();
  await screen.findByText(/Beast of the Land HP/);
  await user.click(button("Finish long rest"));
  expect(recorder.runs).toHaveLength(1);
});
