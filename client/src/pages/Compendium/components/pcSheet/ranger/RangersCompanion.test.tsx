import { fireEvent, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { BondedBeast, CompanionBeastChoice, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { companion, olderMaster, rangerFixture } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PlayTab } from "../play/PlayTab.js";
import { RestDialog } from "../rest/RestDialog.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(320);
  installLayoutApis();
});

const wolf: BondedBeast["beast"] = {
  name: "Wolf", source: "MM", size: "medium", cr: 0.25, ac: 13, hp: 11, hpFormula: "2d8 + 2", speeds: { walk: 40 },
  abilityScores: { str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6 }, skills: { stealth: "+4" }, passivePerception: 13,
  actions: [{ name: "Bite", description: "Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 7 (2d4 + 2) piercing damage.", actionType: "action" }],
};
const companionBeasts: CompanionBeastChoice[] = [
  { id: 50, name: "Wolf", source: "MM", size: "medium", cr: 0.25, ac: 13, hp: 11, speeds: { walk: 40 } },
  { id: 51, name: "Rat", source: "MM", size: "tiny", cr: 0, ac: 10, hp: 1, speeds: { walk: 20 } },
];
const button = (name: string | RegExp) => screen.getByRole("button", { name });

type Options = { level?: number; beast?: Partial<BondedBeast>; bound?: boolean; commands?: PcSheet["context"]["capabilities"]["commands"] };
function ranger({ level = 7, beast, bound = false, commands }: Options = {}): PcSheet {
  const base = olderMaster(rangerFixture(level), "phb");
  const [{ id: classId }] = base.build.classes;
  const context = bound ? boundNeris.context : base.context;
  const sheet = reprojectSheet(base, {
    context: commands ? { ...context, capabilities: { ...context.capabilities, commands } } : context,
    play: { ...base.play, ...(beast && { bondedBeast: { classId, featureId: companion, beast: wolf, hp: 28, stamp: 5, ...beast } }) },
  });
  return { ...sheet, companionBeasts };
}
async function open(sheet: PcSheet, name = /^Ranger’s Companion/) {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" variant={sheet.context.authority.kind === "live" ? "quick" : "full"} />, { sheet,
    // Only the server reads the chosen creature.
    run: () => ({ kind: "ok", sheet: { ...sheet, companionBeasts } }) });
  await user.click(button(name));
  return { user, recorder };
}

test("the first bond names a listed beast, and nothing is chosen for the player", async () => {
  const { user, recorder } = await open(ranger());
  expect(button("Bond")).toBeDisabled();
  expect(screen.queryByRole("checkbox", { name: /8 hours/ })).toBeNull();
  await user.selectOptions(screen.getByRole("combobox", { name: "Beast" }), "50");
  await user.click(button("Bond"));
  expect(recorder.runs).toMatchObject([{ kind: "primalBeast", action: { type: "bond", beastId: 50 } }]);
  expect(recorder.runs[0]).not.toHaveProperty("action.stamp");
  expect(screen.queryByRole("button", { name: /^Primal Companion/ })).toBeNull();
});

test("a living beast shows its numbers with the Proficiency Bonus and has no replacement", async () => {
  const { user, recorder } = await open(ranger({ beast: { hp: 20 } }));
  expect(screen.getByText("AC 16 · 20/28 HP")).toBeVisible();
  expect(screen.getByText(/\+7 to hit · 2d4 \+5 piercing on a hit/)).toBeVisible();
  expect(screen.getByText(/Without a command it takes the Dodge action/)).toBeVisible();
  expect(screen.getByText(/Its attacks count as magical/)).toBeVisible();
  expect(screen.queryByText(/Bestial Fury|Share Spells/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Bond" })).toBeNull();
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "3");
  await user.click(button("Damage"));
  expect(recorder.runs).toMatchObject([{ action: { type: "damage", stamp: 5, amount: 3 } }]);
});

test("an attack that can't be read keeps its printed text and says what to add", async () => {
  const actions = [{ name: "Gore", description: "Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: ask your GM.", actionType: "action" as const },
    { name: "Howl", description: "The beast howls.", actionType: "action" as const }];
  await open(ranger({ beast: { beast: { ...wolf, actions } } }));
  expect(screen.getByText(/ask your GM/)).toBeVisible();
  expect(screen.getAllByText("Add your +3 to this attack’s roll and damage.")).toHaveLength(1);
});

test("at 0 HP the table can still heal it, and another bond asks for the death and the 8 hours", async () => {
  const { user, recorder } = await open(ranger({ level: 15, beast: { hp: 0 } }));
  expect(screen.getByText(/Share Spells/)).toBeVisible();
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "3");
  expect(button("Damage")).toBeDisabled();
  expect(button("Heal")).toBeEnabled();
  await user.selectOptions(screen.getByRole("combobox", { name: "Beast" }), "51");
  expect(button("Bond")).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: /spent 8 hours/ }));
  await user.click(button("Bond"));
  expect(recorder.runs).toMatchObject([{ action: { type: "bond", beastId: 51, stamp: 5, hoursSpent: true } }]);
  expect(screen.queryByText(/spell slot/)).toBeNull();
});

test("an encounter holds back the bond", async () => {
  const { user } = await open(ranger({ bound: true }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Beast" }), "50");
  expect(button("Bond")).toBeDisabled();
  expect(screen.getByText("Bond with it on your sheet after this encounter.")).toBeVisible();
});

test("a copy that doesn’t hold the sheet gives no order", async () => {
  const { user } = await open(ranger({ bound: true, beast: { hp: 20 }, commands: ["rest"] }));
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "3");
  expect(button("Damage")).toBeDisabled();
  expect(screen.getByText(/This copy doesn’t hold the character’s sheet/)).toBeVisible();
});

test("the Short Rest spends the creature's own Hit Dice, and dice for an earlier body stop it", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(adapter => <><RestDialog kind="short" onClose={() => {}} /><button onClick={() => void adapter.refresh()}>Watch</button></>, {
    sheet: ranger({ beast: { hp: 10 } }),
    refresh: current => ({ ...ranger({ beast: { hp: 12, stamp: 9 } }), revisions: { ...current.revisions, play: current.revisions.play + 2 } }),
  });
  const group = () => within(screen.getByRole("group", { name: /Wolf/ }));
  const add = async () => {
    await user.type(group().getByRole("spinbutton"), "6");
    await user.click(group().getByRole("button", { name: "Add the beast’s result" }));
  };
  expect(group().getByText(/2 of 2 d8 left/)).toBeVisible();
  await add();
  expect(screen.getByRole("region", { name: "Changes" })).toHaveTextContent(/Wolf HP.*10.*17/);
  fireEvent.click(screen.getByText("Watch"));
  expect(await screen.findByText(/Your beast has changed/)).toBeVisible();
  expect(button("Finish short rest")).toBeDisabled();
  await user.click(button("Clear my earlier choice"));
  await add();
  await user.click(button("Finish short rest"));
  expect(recorder.runs).toMatchObject([{ kind: "rest", rest: { kind: "short", beast: { stamp: 9, hitDice: [6] } } }]);
});

test("the Long Rest offers no replacement for the bonded beast", () => {
  renderSheet(<RestDialog kind="long" onClose={() => {}} />, { sheet: ranger({ beast: { hp: 10 } }) });
  expect(screen.queryByRole("checkbox", { name: /Summon a new/ })).toBeNull();
  expect(screen.getByRole("region", { name: "Changes" })).toHaveTextContent(/Wolf HP.*10.*28/);
});

function replacement(form: string, beast?: Partial<PrimalBeast>, level = 7) {
  const base = olderMaster(rangerFixture(level), "tce", form);
  const [{ id: classId }] = base.build.classes;
  return reprojectSheet(base, { play: { ...base.play, ...(beast && { primalBeast: { classId, featureId: companion, form: "land", printing: "tce", hp: 40, stamp: 5, ...beast } }) } });
}

test("TCE's beast is summoned without a damage question", async () => {
  const { user, recorder } = await open(replacement("beast-of-the-sea"), /^Primal Companion/);
  expect(screen.queryByRole("combobox")).toBeNull();
  await user.click(button("Summon"));
  expect(recorder.runs).toMatchObject([{ action: { type: "summon" } }]);
  expect(recorder.runs[0]).not.toHaveProperty("action.damage");
});

test.each([
  ["land", /1d8 \+5 slashing/, /DC 14 Strength save or be knocked Prone/],
  ["sea", /1d6 \+5 piercing or bludgeoning/, /can’t use this attack on another target/],
  ["sky", /1d4 \+6 slashing/, /Flyby/],
] as const)("TCE's Beast of the %s shows its printed strike", async (form, strike, special) => {
  await open(replacement(`beast-of-the-${form}`, { form, hp: 9 }), /^Primal Companion/);
  expect(screen.getByText(strike)).toBeVisible();
  expect(screen.getByText(special)).toBeVisible();
  expect(screen.getByText(/Its attacks count as magical/)).toBeVisible();
  expect(screen.queryByText(/or Force/)).toBeNull();
});

test("TCE's Long Rest replacement needs no damage type", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<RestDialog kind="long" onClose={() => {}} />, { sheet: replacement("beast-of-the-sea", { hp: 0 }) });
  await user.click(screen.getByRole("checkbox", { name: /Summon a new Beast of the Sea/ }));
  await user.click(button("Finish long rest"));
  expect(recorder.runs).toMatchObject([{ rest: { kind: "long", beast: { stamp: 5, replace: true } } }]);
});
