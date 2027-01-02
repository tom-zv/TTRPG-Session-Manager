import { fireEvent, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { drakewarden, printed } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { PlayTab } from "../play/PlayTab.js";
import { RestDialog } from "../rest/RestDialog.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(320);
  installLayoutApis();
});

function present(level = 15, stamp = 4) {
  const sheet = drakewarden(level);
  const { classId, featureId, summon } = sheet.ranger!.drake!;
  return reprojectSheet(sheet, { revisions: { ...sheet.revisions, play: stamp },
    play: { ...sheet.play, spent: { [summon!]: 1 }, drake: { classId, featureId, stamp, essence: "fire", hp: 12 } } });
}
const button = (name: RegExp | string) => screen.getByRole("button", { name });
const pick = (name: RegExp) => screen.getByRole("combobox", { name });
async function open(sheet: PcSheet) {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" variant={sheet.context.authority.kind === "live" ? "quick" : "full"} />, { sheet });
  await user.click(button(/^Drake Companion ·/));
  return { user, recorder };
}

test("the player cancels a summon, then summons and breathes different elements and pays only for repeats", async () => {
  const { user, recorder } = await open(drakewarden());
  expect(button("Summon drake · free")).toBeDisabled();
  await user.selectOptions(pick(/Draconic Essence/), "poison");
  await user.keyboard("{Escape}");
  expect(recorder.runs).toEqual([]);
  await user.click(button(/^Drake Companion ·/));
  expect(pick(/Draconic Essence/)).toHaveValue("");
  await user.selectOptions(pick(/Draconic Essence/), "cold");
  await user.click(button("Summon drake · free"));
  expect(await screen.findByText(/Fly 40 ft. even while mounted/)).toBeVisible();
  expect(screen.getByText(/1d6 \+ 5 piercing \+ 2d6 cold/)).toBeVisible();
  expect(screen.getByText(/from you or the drake · 10d6 · Dex save DC 16/)).toBeVisible();
  expect(pick(/Breath damage/)).toHaveValue("");
  await user.selectOptions(pick(/Breath damage/), "fire");
  await user.click(button("Use Breath · free"));
  expect(within(pick(/Breath slot/)).queryByRole("option", { name: /Level [12]/ })).toBeNull();
  await user.selectOptions(pick(/Breath damage/), "acid");
  await user.selectOptions(pick(/Breath slot/), "slot:3");
  await user.click(button("Use Breath · spend slot"));
  await user.selectOptions(pick(/Draconic Essence/), "lightning");
  await user.selectOptions(pick(/Summon slot/), "slot:1");
  await user.click(button("Replace drake · spend slot"));
  expect(await screen.findByText(/Immune to lightning/)).toBeVisible();
  expect(button("Use Breath · spend slot")).toBeDisabled();
  expect(recorder.runs.map(row => row.kind === "primalBeast" && row.action)).toEqual([
    { type: "summonDrake", essence: "cold" }, { type: "breath", damage: "fire" },
    { type: "breath", damage: "acid", poolId: "slot:3" }, { type: "summonDrake", essence: "lightning", stamp: 1, poolId: "slot:1" },
  ]);
});

test("the level 11 drake can fly unmounted, then vanishes at zero while its Ranger keeps Breath", async () => {
  const { user, recorder } = await open(present(11));
  expect(screen.getByText(/Fly 40 ft. only while unmounted/)).toBeVisible();
  expect(screen.getByText(/1d6 \+ 4 piercing \+ 1d6 fire/)).toBeVisible();
  expect(screen.getByText(/Infused Strikes/)).toHaveTextContent("1d6 fire");
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "12");
  await user.click(button("Damage"));
  expect(await screen.findByText(/cone from you · 8d6/)).toBeVisible();
  expect(screen.queryByText(/Fly 40|Infused Strikes|revive/i)).toBeNull();
  await user.selectOptions(pick(/Breath damage/), "poison");
  await user.click(button("Use Breath · free"));
  expect(recorder.runs).toMatchObject([{ action: { type: "damage", stamp: 4, amount: 12 } }, { action: { type: "breath", damage: "poison" } }]);
});

test.each([false, true])("bound Breath opens the awarded cone without a second sheet spend (free used %s)", async spent => {
  const base = drakewarden(11);
  const sheet = reprojectSheet(base, { context: boundNeris.context, play: { ...base.play, spent: spent ? { [base.ranger!.drake!.breath!]: 1 } : {} } });
  const user = userEvent.setup(), picks: unknown[] = [];
  const { recorder } = renderSheet(adapter => <PcSheetAdapterContext value={{ ...adapter, useInEncounter: pick => picks.push(pick) }}>
    <PlayTab layout="compact" variant="quick" />
  </PcSheetAdapterContext>, { sheet: { ...sheet, featureCatalog: { [printed.breath]: {
    kind: "subclassFeature", revision: 1, origin: "imported", uses: [{ name: "Drake's Breath", key: "drake-breath", steps: [] }],
  } } } });
  await user.click(button(/^Drake Companion ·/));
  const dialog = within(screen.getByRole("dialog"));
  expect(!!dialog.queryByText(/Already marked.*mark your action.*Undo/i)).toBe(spent);
  expect(!!dialog.queryByRole("combobox", { name: "Breath damage" })).toBe(spent);
  expect(dialog.queryByRole("button", { name: /Pay.*slot/ })?.hasAttribute("disabled")).toBe(spent ? true : undefined);
  await user.click(dialog.getByRole("button", { name: spent ? /Apply paid Breath/ : /Use Breath in encounter/ }));
  expect(picks).toEqual([{ kind: "feature", featureId: "Drake's Breath", use: "drake-breath" }]);
  expect(recorder.runs).toEqual([]);
});

test.each([
  ["the free use", {}, /Use Breath in encounter/, true], ["the last level 3 slot, with level 4 untouched", { "drake-s-breath": 1, "slot:3": 2 }, /Use Breath in encounter · spend slot/, true],
  ["nothing that is left", { "drake-s-breath": 1, "slot:3": 3, "slot:4": 1 }, /Use Breath in encounter/, false],
] as const)("a Breath with a slot price is paid in the encounter alone, by %s", async (_, spent, name, able) => {
  const base = drakewarden(13), user = userEvent.setup(), picks: unknown[] = [];
  const sheet = reprojectSheet(base, { context: boundNeris.context, play: { ...base.play, spent } });
  const { recorder } = renderSheet(adapter => <PcSheetAdapterContext value={{ ...adapter, useInEncounter: pick => picks.push(pick) }}>
    <PlayTab layout="compact" variant="quick" />
  </PcSheetAdapterContext>, { sheet: { ...sheet, featureCatalog: { [printed.breath]: { kind: "subclassFeature", revision: 1, origin: "imported",
    uses: [{ name: "Drake's Breath", key: "drake-breath", cost: { pool: "drake-s-breath", amount: 1 }, slot: { kind: "slot", level: 3, either: true }, steps: [] }] } } } });
  await user.click(button(/^Drake Companion ·/));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByRole("combobox", { name: /Breath/ })).toBeNull();
  expect(dialog.queryByText(/Already marked|Pay on the sheet/)).toBeNull();
  const use = dialog.getByRole("button", { name });
  expect(use.hasAttribute("disabled")).toBe(!able);
  await user.click(use);
  expect(picks).toHaveLength(able ? 1 : 0);
  expect(recorder.runs).toEqual([]);
});

test("a bound drake uses its own health and existing resistance counter, without a replacement action", async () => {
  const { user, recorder } = await open(reprojectSheet(present(), { context: boundNeris.context }));
  expect(screen.getByText(/Summon a drake after/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /Replace drake/ })).toBeNull();
  const dialog = within(screen.getByRole("dialog"));
  await user.click(dialog.getByRole("button", { name: /Spend one Reflexive Resistance use \(pip 1/ }));
  expect(recorder.runs).toMatchObject([{ kind: "spendPool", poolId: "reflexive-resistance", amount: 1 }]);
  await user.type(dialog.getByRole("spinbutton", { name: "Amount" }), "5");
  await user.click(button("Heal"));
  expect(await screen.findByText(/AC 19 · 17\/80 HP/)).toBeVisible();
});

test("an unbound duplicate cannot change drake HP or use its Breath", async () => {
  const context = boundNeris.context;
  const { user } = await open(reprojectSheet(present(), { context: { ...context, capabilities: { ...context.capabilities, commands: ["spendPool"] } } }));
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "4");
  expect(button("Damage")).toBeDisabled();
  expect(button(/Use Breath/)).toBeDisabled();
  expect(screen.getByText(/This copy doesn’t hold/)).toBeVisible();
});

test("Short Rest shows drake healing and a watched replacement retires its rolls", async () => {
  const user = userEvent.setup();
  renderSheet(adapter => <><RestDialog kind="short" onClose={() => {}} /><button onClick={() => void adapter.refresh()}>Watch</button></>,
    { sheet: present(3), refresh: () => present(3, 6) });
  const group = within(screen.getByRole("group", { name: /Drake · Hit Dice/ }));
  await user.type(group.getByRole("spinbutton"), "3");
  await user.click(group.getByRole("button", { name: /Add the beast/ }));
  expect(screen.getByRole("region", { name: "Changes" })).toHaveTextContent(/Drake HP.*12.*17/);
  fireEvent.click(screen.getByText("Watch"));
  expect(await screen.findByText(/Your beast has changed/)).toBeVisible();
  expect(button("Finish short rest")).toBeDisabled();
});

test("a round of Stunned prevents Breath on the bound sheet while the drake can still take damage", async () => {
  const context = structuredClone(boundNeris.context);
  if (context.authority.kind !== "live") throw new Error("Expected a bound sheet");
  context.authority.combat.conditions = [{ name: "Stunned", startedOnRound: 1, duration: 1 }];
  const { user } = await open(reprojectSheet(present(11), { context }));
  expect(screen.queryByRole("combobox", { name: "Breath damage" })).toBeNull();
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "5");
  expect(button("Damage")).toBeEnabled();
});
