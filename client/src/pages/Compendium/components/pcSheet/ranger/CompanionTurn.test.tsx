import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { BeastTurn, BondedBeast, DrakeTurn, PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { companion, drakewarden, olderMaster, rangerFixture } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetAdapterContext, type PcSheetAdapter } from "../adapter.js";
import { PlayTab } from "../play/PlayTab.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(320);
  installLayoutApis();
});

const wolf: BondedBeast["beast"] = {
  name: "Wolf", source: "MM", size: "medium", cr: 0.25, ac: 13, hp: 11, hpFormula: "2d8 + 2", speeds: { walk: 40 },
  abilityScores: { str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6 }, actions: [
    { name: "Bite", description: "Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 7 (2d4 + 2) piercing damage.", actionType: "action" },
    { name: "Multiattack", description: "The wolf bites twice.", actionType: "action" }],
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const missing = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).toBeNull();
const options = (name: string) => [...screen.getByRole<HTMLSelectElement>("combobox", { name }).options].map(row => row.text).filter(text => text !== "Choose one");
const pick = (user: ReturnType<typeof userEvent.setup>, name: string, value: string) => user.selectOptions(screen.getByRole("combobox", { name }), value);

const older = (kind: "phb" | "tce", level: number, turn: BeastTurn = {}, hp = 20): PcSheet => {
  const base = olderMaster(rangerFixture(level), kind);
  const body = { classId: base.build.classes[0].id, featureId: companion, hp, stamp: 5, turn };
  return reprojectSheet(base, { context: boundNeris.context, play: { ...base.play,
    ...(kind === "phb" ? { bondedBeast: { ...body, beast: wolf } } : { primalBeast: { ...body, form: "land" as const, printing: "tce" as const } }) } });
};
const drake = (level: number, turn: Omit<DrakeTurn, "classId" | "featureId"> = {}, present = true): PcSheet => {
  const base = drakewarden(level);
  const { classId, featureId } = base.ranger!.drake!;
  return reprojectSheet(base, { context: boundNeris.context, play: { ...base.play, drakeTurn: { classId, featureId, ...turn },
    ...(present && { drake: { classId, featureId, essence: "fire" as const, hp: 12, stamp: 5 } }) } });
};
const down = (sheet: PcSheet) => reprojectSheet(sheet, { context: { ...boundNeris.context,
  authority: { ...boundNeris.context.authority, vitals: { ...sheet.vitals, currentHp: 0 } } as PcSheet["context"]["authority"] } });

/** My Sheet of a running fight. The board answers every command and leaves the sheet as it was. */
async function open(sheet: PcSheet, name: RegExp, beastBoard: PcSheetAdapter["beastBoard"] = { own: true, round: 1, locked: false }) {
  const user = userEvent.setup();
  const { recorder } = renderSheet(adapter => <PcSheetAdapterContext.Provider value={{ ...adapter, beastBoard }}><PlayTab layout="compact" variant="quick" /></PcSheetAdapterContext.Provider>,
    { sheet, run: () => ({ kind: "ok", sheet }) });
  await user.click(button(name));
  return { user, sent: () => recorder.runs.map(row => (row as { action: PrimalBeastAction }).action) };
}
const BOND = /^Ranger’s Companion/, BEAST = /^Primal Companion/, DRAKE = /^Drake Companion/;

test("the 2014 beast takes an order for the action, and from level 7 only Dash, Disengage or Help for a Bonus Action", async () => {
  const { user, sent } = await open(older("phb", 7), BOND);
  expect(options("Beast action")).toEqual(["Attack", "Dash", "Disengage", "Help"]);
  expect(button("Command · Bonus Action")).toBeDisabled();
  await user.click(button("Command · Action"));
  await pick(user, "Beast action", "Help");
  await user.click(button("Command · Bonus Action"));
  await user.click(button("Dodge for free"));
  missing(/Trade one attack/);
  expect(sent()).toEqual([
    { type: "order", order: "strike", cost: "action", stamp: 5 }, { type: "order", order: "help", cost: "bonus", stamp: 5 }, { type: "order", order: "dodge", cost: "free", stamp: 5 },
  ]);
});

test("the 2014 beast has no Bonus Action order before level 7, and its own Multiattack from level 11", async () => {
  await open(older("phb", 5), BOND);
  missing("Command · Bonus Action");
  expect(options("Beast action")).not.toContain("Multiattack");
});

test("Bestial Fury offers the creature's Multiattack, which still costs the action", async () => {
  const { user, sent } = await open(older("phb", 11), BOND);
  await pick(user, "Beast action", "Multiattack");
  expect(button("Command · Bonus Action")).toBeDisabled();
  await user.click(button("Command · Action"));
  expect(sent()).toEqual([{ type: "order", order: "multiattack", cost: "action", stamp: 5 }]);
});

test("a Ranger who is away leaves the beast to itself, and a downed one is not asked", async () => {
  const { user, sent } = await open(older("phb", 7), BOND);
  await user.click(screen.getByRole("checkbox", { name: /away from the beast/ }));
  expect(options("Beast action")).toContain("Dodge");
  await user.click(button("Act independently"));
  expect(sent()).toEqual([{ type: "order", order: "strike", cost: "free", stamp: 5, absent: true }]);
});

test("a downed Ranger's beast chooses without an order or an attack of its Ranger", async () => {
  const { user, sent } = await open(down(older("phb", 7)), BOND);
  expect(screen.queryByRole("checkbox", { name: /away from the beast/ })).toBeNull();
  missing("Use one Ranger attack");
  await user.click(button("Act independently"));
  expect(sent()).toEqual([{ type: "order", order: "strike", cost: "free", stamp: 5 }]);
});

test("on another turn the 2014 beast can only react", async () => {
  const { user, sent } = await open(older("phb", 7), BOND, { own: false, round: 1, locked: false });
  missing(/^Command/);
  missing("Use one Ranger attack");
  await user.click(button("Use beast reaction"));
  expect(sent()).toEqual([{ type: "reaction", stamp: 5 }]);
});

test("TCE's beast attacks for a traded attack, without the revised maneuver", async () => {
  const { user, sent } = await open(older("tce", 7), BEAST);
  expect(screen.queryByRole("combobox", { name: /Extra maneuver/ })).toBeNull();
  await user.click(button("Trade one attack for its attack"));
  await pick(user, "Beast action", "Dash");
  await user.click(button("Command · Bonus Action"));
  expect(sent()).toEqual([{ type: "order", order: "strike", cost: "attack", stamp: 5 }, { type: "order", order: "dash", cost: "bonus", stamp: 5 }]);
});

test.each([[14, false], [15, true]])("Share Spells for the 2014 beasts at level %i: %s", async (level, offered) => {
  const { user, sent } = await open(older("phb", level, { action: "spell", spell: { at: 3, name: "Bless" } }), BOND);
  if (!offered) return missing("Confirm and share");
  await user.click(button("Confirm and share"));
  expect(sent()).toEqual([{ type: "share", stamp: 5, castAt: 3, selfWithin30: true }]);
});

test("the drake is ordered for a Bonus Action and breathes from the end the player picks", async () => {
  const { user, sent } = await open(drake(11), DRAKE);
  missing(/^Drake acts/);
  missing(/Trade one attack|Command · Action/);
  await pick(user, "Order for the drake", "Dash");
  await user.click(button("Command · Bonus Action"));
  for (const origin of [false, true]) {
    if (origin) await user.click(screen.getByRole("checkbox", { name: "The cone starts at the drake" }));
    await pick(user, "Breath damage", "Cold");
    await user.click(button("Use Breath · free"));
  }
  expect(sent()).toEqual([{ type: "order", order: "dash", cost: "bonus", stamp: 5 }, { type: "breath", damage: "cold" }, { type: "breath", damage: "cold", stamp: 5 }]);
});

test.each<[string, Omit<DrakeTurn, "classId" | "featureId">, boolean, string]>([
  ["its order", { due: { order: "strike" } }, false, "strike"], ["Dodge without one", { due: {} }, false, "dodge"], ["its own choice while the Ranger is down", { due: {} }, true, "dash"],
])("right after its Ranger the drake takes %s", async (_, turn, fallen, order) => {
  const sheet = drake(11, turn);
  const { user, sent } = await open(fallen ? down(sheet) : sheet, DRAKE, { own: false, round: 1, locked: false });
  if (fallen) await pick(user, "Drake action", "Dash");
  else expect(screen.queryByRole("combobox", { name: "Drake action" })).toBeNull();
  missing("Command · Bonus Action");
  await user.click(button(/^Drake acts ·/));
  await user.click(button("Use drake reaction"));
  expect(sent()).toEqual([{ type: "act", stamp: 5, order }, { type: "reaction", stamp: 5 }]);
});

test("Breath waits for the Ranger's own turn and its action, and stays without a drake", async () => {
  const { user } = await open(drake(11, { action: "magic" }, false), DRAKE);
  await pick(user, "Breath damage", "Cold");
  expect(button("Use Breath · free")).toBeDisabled();
  expect(screen.getByText("It takes your action on your turn.")).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /cone starts/ })).toBeNull();
  missing(/drake reaction|Command/);
});
