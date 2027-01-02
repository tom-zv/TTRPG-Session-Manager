import { act, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import type { PcClassId, PcFeature, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_DRUID_MARK } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { BoardChange } from "shared/domain/encounters/dnd5e/combat/changesNow.js";
import { counterKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { pcFeatureValueMark } from "shared/domain/encounters/dnd5e/pcFeatureValueMarks.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { reprojectSheet } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { RUN, PC, pc, GOBLIN, ORC, blocks, board, buttons, choose, copy, fireball, formOf, idOf, mark, open, requests, review, sheet, socket, spending, table, trained, type, used, useSpell } from "./useFormHarness.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

test("Cure Wounds is target, slot, healing and Apply, and an ally's healing needs no GM", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await choose(user, form, "Neris");
  expect(form.getByText("1 of 1")).toBeVisible();
  expect(form.getByText("2d8+4")).toBeVisible();
  expect(form.getAllByRole("textbox")).toHaveLength(1);
  expect(buttons(form)).toEqual(["Cancel", "Choose", expect.stringMatching(/^Roll Healing/), "Add result", "Apply"]);
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11{Enter}");
  expect(form.getByRole("button", { name: "Apply" })).toHaveFocus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0]).toMatchObject({ controllerRevision: 2, intent: {
    payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:1" } }, rows: [{ step: 0, target: copy(PC) }], totals: [{ step: 0, result: 0, amount: 11 }] } });
  expect(table.commands).toEqual([]);
});

test("a feature stands among the spells, rolls what its card shows and is paid from its own counter", async () => {
  table.sheet = trained([
    { key: "mend", name: "Second Wind", timing: "bonus action", cost: { pool: "breath", amount: 1 }, note: "Only once.",
      steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }] },
    { key: "roar", name: "Roar", cost: { pool: "breath", amount: 2 }, steps: [] },
  ], 1);
  const { user } = open("desktop");
  const roar = await useSpell(user, "Roar", "desktop");
  expect(roar.getAllByText("Roar takes 2 of Breath, and Neris Voss has 1.")[0]).toBeVisible();
  expect(roar.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.click(roar.getByRole("button", { name: "Back" }));
  await user.click(await screen.findByRole("button", { name: /^Second Wind.*Bonus action · Training/ }));
  const form = await formOf("Second Wind");
  expect([form.getByText("1d10+7"), form.getByText("Only once.")]).toHaveLength(2);
  await type(user, form.getByRole("textbox", { name: "Healing" }), "12");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).toMatchObject({ source: { kind: "feature", featureId: "training", use: "mend", option: { id: 90, revision: 3 } },
    payment: { kind: "pool", poolId: "breath" }, rows: [{ step: 0, target: copy(PC) }], totals: [{ step: 0, result: 0, amount: 12 }] });
});

test("a use that takes a spell slot starts at the lowest, and its dice follow the slot chosen", async () => {
  table.sheet = trained([{ key: "smite", name: "Smite", slot: { kind: "slot", level: 1 }, limit: "turn", effect: { duration: { kind: "manual" }, conditions: [{ name: "prone" }] },
    steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null, results: [
      { on: "always", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 2, sides: 8, perLevel: 1 } } },
      { on: "always", kind: "effect", if: "it is Huge or smaller" }] }] }]);
  const { user } = open("phone");
  const form = await useSpell(user, "Smite");
  const payers = form.getByRole("combobox", { name: "Pay with" });
  expect(within(payers).getAllByRole("option").map(row => row.textContent)).toEqual(["Level 1 slot · 4 left", "Level 2 slot · 3 left", "Level 3 slot · 3 left", "Level 4 slot · 1 left"]);
  expect(form.getByText(/2d8/)).toBeVisible();
  await user.selectOptions(payers, form.getByRole("option", { name: /Level 3 slot/ }));
  expect(form.getByText(/4d8/)).toBeVisible();
  await choose(user, form, "Goblin");
  await type(user, form.getByRole("textbox", { name: "Force damage" }), "18");
  await user.click(form.getByRole("button", { name: /Apply|Send to GM/ }));
  await waitFor(() => expect(table.commands.length + used().length).toBe(1));
  const [sent] = table.commands as Extract<(typeof table.commands)[number], { kind: "send" }>[];
  expect(sent?.intent ?? used()[0].intent).toMatchObject({ source: { kind: "feature", use: "smite" }, payment: { kind: "pool", poolId: "slot:3" }, totals: [{ amount: 18 }] });
});

test.each(["Smite", "Fireball"])("slots of one level are told apart by their kind: %s", async name => {
  const base = trained([{ key: "smite", name: "Smite", slot: { kind: "slot", level: 3 }, steps: [] }]), { build } = base;
  const multi = reprojectSheet(base, { play: { ...base.play, spent: { "slot:3": 1 } }, build: { ...build, classes: [...build.classes,
    { ...build.classes[0], id: "lock" as PcClassId, origin: { name: "Warlock", choices: [] }, level: 5, spellcasting: "pact" }] } });
  table.sheet = { ...multi, featureCatalog: base.featureCatalog };
  const { user } = open("phone");
  const payers = (await useSpell(user, name)).getByRole("combobox", { name: "Pay with" });
  expect(within(payers).getAllByRole("option").map(row => row.textContent)).toEqual(expect.arrayContaining(["Level 3 slot · 2 left", "Pact Magic (level 3) · 2 left"]));
});

test("a request paid with a slot can go again from the free use that came back, the only way to pay by now", async () => {
  table.sheet = trained([{ key: "blast", name: "Blast", cost: { pool: "breath", amount: 1 }, slot: { kind: "slot", level: 3, either: true }, steps: [] }]);
  table.proposals = [fireball({ status: "returned", controllerRevision: 1, name: "Blast", dc: undefined }, { rows: [], totals: [], payment: { kind: "pool", poolId: "slot:3" as never },
    source: { kind: "feature", featureId: "training" as never, use: "blast", option: { id: 90, revision: 3 } } })];
  const { user } = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Blast" }));
  const form = await formOf("Blast"), again = form.getByRole("button", { name: "Send again" });
  await waitFor(() => expect(again).toBeDisabled());
  await user.selectOptions(form.getByRole("combobox", { name: "Pay with" }), form.getByRole("option", { name: /^Breath/ }));
  await user.click(again);
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send", intent: { payment: { kind: "pool", poolId: "breath" } } }]));
});

test("a rolled die for Armor Class is one field, which may stay empty", async () => {
  table.sheet = trained([{ key: "step", name: "Footwork", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, changes: [{ kind: "add", to: "ac", amount: { ask: "the d6" } }] } }]);
  const { user } = open("phone");
  const form = await useSpell(user, "Footwork");
  expect(form.getByRole("button", { name: "Apply" })).toBeEnabled();
  await type(user, form.getByRole("textbox", { name: "The d6" }), "4");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).toMatchObject({ typed: { "the d6": 4 }, effect: { kind: "own" } });
});

test("Unsettling Words asks for the die and shows what it takes away", async () => {
  table.sheet = trained([{ key: "unsettle", name: "Unsettling Words", steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, changes: [{ kind: "add", to: "save", amount: { ask: "the Bardic Inspiration roll", subtract: true }, when: "on the next save" }] } }]);
  const { user } = open("gm");
  const form = await useSpell(user, "Unsettling Words", "gm");
  await choose(user, form, "Orc");
  await type(user, form.getByRole("textbox", { name: "The Bardic Inspiration roll" }), "4");
  expect(form.getByText(/−4.*on the next save/)).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.typed).toEqual({ "the Bardic Inspiration roll": 4 });
});

test("Misty Step is a slot and Apply, and a higher slot is one choice", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Misty Step");
  expect(form.getByText("Only to a free space.")).toBeVisible();
  expect(form.queryByRole("textbox")).toBeNull();
  expect(buttons(form)).toEqual(["Cancel", "Add result", "Apply"]);
  await user.selectOptions(form.getByRole("combobox", { name: "Pay with" }), form.getByRole("option", { name: /Level 3 slot/ }));
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).toMatchObject({ payment: { casting: { poolId: "slot:3" } }, rows: [], totals: [], effect: null });
});

test("the note of a cast stands over its steps for the player, and in the GM's review", async () => {
  const player = open("phone");
  const fireballForm = await useSpell(player.user, "Fireball");
  const note = fireballForm.getByText("Plants save with Disadvantage.");
  expect(note.compareDocumentPosition(fireballForm.getByRole("heading", { name: /^Target/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(note).not.toHaveAttribute("role");
  player.view.unmount();

  table.proposals = [fireball()];
  const gm = open("gm");
  expect((await review(gm.user)).getByText("Plants save with Disadvantage.")).toBeVisible();
});

test("a player sends Fireball without the saves, spends nothing while it waits and can withdraw it", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Fireball");
  await choose(user, form, "Goblin", "Orc");
  expect(form.queryByRole("button", { name: /^(Failed|Saved|All failed)$/ })).toBeNull();
  await type(user, form.getByRole("textbox", { name: "Fire damage" }), "29");
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await screen.findByRole("group", { name: "Fireball request" });
  expect(table.commands).toMatchObject([{ kind: "send", revision: 0, controllerRevision: 2,
    intent: { rows: [{ target: copy(GOBLIN) }, { target: copy(ORC) }], totals: [{ amount: 29 }] } }]);
  await user.click(screen.getByRole("button", { name: "View Fireball" }));
  await user.click(await screen.findByRole("button", { name: "Withdraw" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Fireball request" })).toBeNull());
  expect(table.commands[1]).toEqual({ kind: "withdraw", useId: table.commands[0].useId, revision: 1 });
  expect(requests()).toEqual([]);
});

test("the GM adds a target, marks all at once, corrects one and reads 29, 14 and 7 before applying the request once", async () => {
  table.proposals = [fireball({ dc: 8 })];
  table.resistant = [ORC];
  const { user } = open("gm");
  const form = await review(user);
  expect(form.getByText(/DC \d+ now, 8 when sent/)).toBeVisible();
  // The slot belongs to the player.
  expect(form.queryByRole("combobox", { name: "Pay with" })).toBeNull();
  await choose(user, form, "Orc", "Neris");
  await user.click(form.getByRole("button", { name: "All saved" }));
  await user.click(mark(form, "Goblin", "Failed"));
  const told = (name: string) => form.getByRole("group", { name });
  await waitFor(() => expect(told("Goblin")).toHaveTextContent(/29/));
  expect(told("Neris Voss")).toHaveTextContent(/14/);
  expect(told("Orc")).toHaveTextContent("7 damage · 14 before defenses");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0]).toMatchObject({ useId: table.proposals[0].useId, proposalRevision: 1, controllerRevision: 2, saveDc: sheet.calculated.spells.find(row => row.name === "Fireball")!.dc });
  expect(Object.fromEntries(used()[0].intent.rows.map(row => [row.target.instanceId, row.outcome]))).toEqual({ [GOBLIN]: "landed", [ORC]: "resisted", [PC]: "resisted" });
  expect(used()[0].defenses!.map(({ facts }) => facts.targetId).toSorted()).toEqual([PC, GOBLIN, ORC]);
  expect(table.commands).toEqual([]);
});

test("beside an attack the GM reads each target's Armor Class and the one it was sent against, and a player neither", async () => {
  const player = open("phone");
  const own = await useSpell(player.user, "Scorching Ray");
  await choose(player.user, own, "Goblin");
  expect(own.queryByText(/^AC/)).toBeNull();
  player.view.unmount();

  const ray = { step: 0, target: copy(GOBLIN), outcome: "landed" as const }, other = { step: 0, target: copy(ORC) };
  const source = { kind: "spell", sourceId: "book" as never, entryId: "Scorching Ray" as never, spell: { id: idOf("Scorching Ray"), revision: 1 } } as const;
  table.proposals = [fireball({ name: "Scorching Ray", dc: undefined, castLevel: 2, seenAc: { [GOBLIN]: pc.ac, [ORC]: pc.ac + 5 } }, { source, rows: [ray, other], totals: [],
    payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:2" as never } } })];
  const gm = open("gm");
  const form = await review(gm.user, "Scorching Ray");
  expect(form.getByRole("group", { name: /^Goblin/ })).toHaveTextContent(`AC Armor Class ${pc.ac}`);
  expect(form.getByRole("group", { name: /^Goblin/ })).not.toHaveTextContent("when sent");
  expect(form.getByRole("group", { name: /^Orc/ })).toHaveTextContent(`${pc.ac} now, ${pc.ac + 5} when sent`);
  const goblin = within(form.getByRole("group", { name: /^Goblin/ }));
  await gm.user.selectOptions(goblin.getByRole("combobox"), "lower");
  expect(goblin.getByText(/Roll mode changed/)).toBeVisible();
  expect(goblin.getByRole("button", { name: "Hit" })).toHaveAttribute("aria-pressed", "true");
  await gm.user.click(goblin.getByRole("button", { name: /Roll d20/ }));
  expect(goblin.queryByText(/Roll mode changed/)).toBeNull();
  await gm.user.click(goblin.getByRole("button", { name: "Hit" }));
  expect(goblin.queryByText(/Roll mode changed/)).toBeNull();
  await gm.user.selectOptions(goblin.getByRole("combobox"), "higher");
  expect(goblin.getByText(/Roll mode changed/)).toBeVisible();
  await gm.user.click(goblin.getByRole("button", { name: "Miss" }));
  expect(goblin.queryByText(/Roll mode changed/)).toBeNull();
  await gm.user.selectOptions(goblin.getByRole("combobox"), "");
  expect(goblin.getByText(/Roll mode changed/)).toBeVisible();
  await gm.user.selectOptions(goblin.getByRole("combobox"), "higher");
  expect(goblin.queryByText(/Roll mode changed/)).toBeNull();
});

test("the GM returns a request with a note, and the marks stay in the private review", async () => {
  table.proposals = [fireball()];
  const { user } = open("gm");
  const form = await review(user);
  await user.click(mark(form, "Goblin", "Saved"));
  await user.click(form.getByRole("button", { name: "Send back" }));
  const back = await formOf("Return Fireball");
  await type(user, back.getByRole("textbox"), "Check the blast");
  await user.click(back.getByRole("button", { name: "Return to player" }));
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "return", revision: 1, note: "Check the blast",
    review: { rows: [{ target: copy(GOBLIN), outcome: "resisted" }], totals: [{ amount: 29 }] } }]));
  await waitFor(() => expect(screen.queryByRole("region", { name: /Fireball/ })).toBeNull());
  expect(requests()).toEqual([]);
});

test("a returned request opens as it was sent and goes again under the same use", async () => {
  table.proposals = [fireball({ status: "returned", revision: 2, controllerRevision: 1, note: "Check the blast" })];
  const { user } = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Fireball" }));
  const form = await formOf("Fireball");
  expect(form.getByText(/Check the blast/)).toBeVisible();
  const total = form.getByRole("textbox", { name: "Fire damage" });
  expect(total).toHaveDisplayValue("29");
  await user.clear(total);
  await type(user, total, "31");
  await user.click(form.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send", useId: table.proposals[0].useId, revision: 2, controllerRevision: 2,
    intent: { rows: [{ target: copy(GOBLIN) }], totals: [{ amount: 31 }] } }]));
});

test("rays go around the targets, move from one to another, and each hit takes its own damage", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Scorching Ray");
  await choose(user, form, "Goblin");
  expect(form.getByText("3 of 3")).toBeVisible();
  await user.click(form.getByRole("button", { name: "One fewer on Goblin" }));
  await choose(user, form, "Orc");
  expect(form.getAllByRole("group", { name: /^(Goblin|Orc)( \d)?$/ }).map(row => row.getAttribute("aria-label"))).toEqual(["Goblin 1", "Goblin 2", "Orc"]);
  await user.click(mark(form, "Goblin 1", "Hit"));
  await user.click(mark(form, "Goblin 2", "Miss"));
  await user.click(mark(form, "Orc", "Crit"));
  expect(form.queryByRole("textbox", { name: "Fire damage for Goblin 2" })).toBeNull();
  await type(user, form.getByRole("textbox", { name: "Fire damage for Goblin 1" }), "7{Enter}");
  expect(form.getByRole("textbox", { name: "Fire damage for Orc" })).toHaveFocus();
  expect(form.getByText("4d6")).toBeVisible();
  await user.keyboard("15");
  await user.click(form.getByRole("button", { name: /^(Apply|Send to GM)$/ }));
  await waitFor(() => expect(table.commands.length + requests().length).toBe(1));
  const intent = table.commands[0]?.kind === "send" ? table.commands[0].intent : used()[0].intent;
  expect(intent.rows).toEqual([
    { step: 0, target: copy(GOBLIN), outcome: "landed", results: [{ result: 0, amount: 7 }] },
    { step: 0, target: copy(GOBLIN), outcome: "resisted" },
    { step: 0, target: copy(ORC), outcome: "critical", results: [{ result: 0, amount: 15 }] }]);
});

test("Bless says which concentration it ends, and a higher slot makes room for one more", async () => {
  board("Bless");
  const { user } = open("phone");
  const form = await useSpell(user, "Bless");
  await choose(user, form, "Neris");
  expect(form.getByText(/^Concentration · ends .*Bless/)).toBeVisible();
  expect(form.getByText("1 of 3")).toBeVisible();
  await user.selectOptions(form.getByRole("combobox", { name: "Pay with" }), form.getByRole("option", { name: /Level 2 slot/ }));
  expect(form.getByText("1 of 4")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).toMatchObject({ effect: { kind: "own" }, replaces: { source: PC, applications: [{}] }, rows: [{ target: copy(PC) }] });
});

test("a spell that raises the maximum says what becomes of both numbers, by its slot", async () => {
  board(undefined, 0, { raging: ORC });
  const { user } = open("phone");
  const form = await useSpell(user, "Aid");
  await choose(user, form, "Neris");
  expect(form.getByText(/33\/40 → 38\/45 HP/)).toBeVisible();
});

test("fewer temporary HP keep what is there, unless the player replaces their own", async () => {
  board(undefined, 9);
  const { user } = open("phone");
  const form = await useSpell(user, "Armor");
  await choose(user, form, "Neris");
  expect(form.getByText("Keeps 9 temporary HP")).toBeVisible();
  await user.click(form.getByRole("checkbox", { name: "Replace the 9 they have" }));
  expect(form.getByText("5 temporary HP")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { rows: [{ target: copy(PC), results: [{ result: 0, replace: true }] }] } }]));
});

test("several later steps take one line above an open phone sheet until it is pressed", async () => {
  board("Moonfire", 0, { turn: ORC, twice: true });
  const { user } = open("phone");
  const line = await screen.findByRole("button", { name: /^Later steps/ });
  expect([line.textContent, line.getAttribute("aria-expanded"), screen.queryByRole("group", { name: "Later steps of Moonfire" })]).toEqual(["Later steps Moonfire • Moonfire", "false", null]);
  await user.click(line);
  expect(screen.getAllByRole("group", { name: "Later steps of Moonfire" })).toHaveLength(2);
});

test("the turn of a target offers the spell's later step, which opens on them at the level it was cast and pays nothing", async () => {
  board("Moonfire", 0, { turn: ORC });
  // The level 4 slot is gone since. Nothing is read from the sheet.
  table.sheet = spending({ "slot:4": 1 });
  const { user } = open("phone", false);
  const steps = within(await screen.findByRole("group", { name: "Later steps of Moonfire" }));
  await user.click(steps.getByRole("button", { name: "Start of its turn" }));
  const form = await formOf("Moonfire");
  expect(form.getByText(/4d10/)).toBeVisible();
  expect(form.getByText("Shapechangers save with Disadvantage.")).toBeVisible();
  expect(form.queryByRole("combobox", { name: "Pay with" })).toBeNull();
  expect(form.queryByText(/^Concentration/)).toBeNull();
  expect(used()).toEqual([]);
  await type(user, form.getByRole("textbox", { name: "Radiant damage" }), "12");
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send", intent: { payment: { kind: "none" },
    source: { kind: "laterStep", applicationId: expect.any(Number), moment: "targetTurnStart" },
    effect: null, rows: [{ step: 1, target: copy(ORC) }], totals: [{ step: 1, result: 0, amount: 12 }] } }]));
  expect(table.commands[0]).not.toHaveProperty("intent.replaces");
});

test.each([
  ["follows the end of a spell", "Apply Tired", true, "Leave out whoever is not on the notice."],
  ["ends a spell", "When triggered", false, "Leave out whoever is not under this effect."],
])("what %s is offered for whoever is on it, and for nobody else", async (_, step, ended, refusal) => {
  board("Rush", 0, { ended });
  const { user } = open("gm");
  if (!ended) await user.click(await screen.findByRole("button", { name: "Inspect Orc · Rush" }));
  await user.click(await screen.findByRole("button", { name: step }));
  const form = await formOf("Rush");
  await user.click(form.getByRole("button", { name: "Choose" }));
  expect(form.getAllByRole("checkbox").map(box => box.textContent)).toEqual(["Orc"]);
  // The board itself still takes a press on anybody.
  await user.click(screen.getByRole("checkbox", { name: /Goblin/ }));
  expect(form.getByText(refusal)).toBeVisible();
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("a spell without data asks nothing, and Add result records what it did", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Oddity");
  expect(form.queryByRole("textbox")).toBeNull();
  await user.click(form.getByRole("button", { name: "Add result" }));
  expect(form.getByRole("combobox", { name: "Kind of added result" })).toHaveDisplayValue("Damage");
  await choose(user, form, "Goblin");
  await type(user, form.getByRole("textbox", { name: /damage/i }), "9");
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send", intent: { rows: [], added: [{ kind: "damage", target: copy(GOBLIN), amount: 9 }] } }]));
});

test("targets picked on the board first are those of the creature's action", async () => {
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Goblin" }));
  await user.click(await screen.findByRole("button", { name: "Use Longsword" }));
  const form = await formOf("Longsword");
  expect(form.getByText("Goblin")).toBeVisible();
  await choose(user, form, "Orc");
  await user.click(mark(form, "Orc", "Hit"));
  await type(user, form.getByRole("textbox", { name: "Slashing damage for Orc" }), "7");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { actor: copy(GOBLIN), payment: { kind: "none" }, rows: [{ target: copy(ORC), outcome: "landed" }] } }]));
});

test("a linked effect in Use opens the effect review with the creature as source", async () => {
  const effect = { kind: "library", id: 42, revision: 3, preset: { name: "Mill Rot" } };
  server.use(
    http.get("/api/dnd5e/effects", () => json([effect])),
    http.get("/api/dnd5e/effects/suggestions/203", () => json([{ effect, matchedSources: [], snapshot: { saves: [] } }])),
  );
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  await user.click(await screen.findByRole("button", { name: "Use Spellcasting" }));
  await user.click(await screen.findByRole("button", { name: /Mill Rot.*Effect/ }));
  expect(await screen.findByRole("heading", { name: "Mill Rot" })).toBeVisible();
  expect(screen.getByLabelText("Effect source")).toHaveDisplayValue("Orc");
});

test("the creature whose stat block is open casts, off its turn, from the list of its spells", async () => {
  const { source } = fireball().intent;
  if (source.kind !== "spell" || !source.spell) throw new Error("Missing spell");
  const spell = { id: source.spell.id, name: "Fireball", aliases: [], source: "TEST" };
  server.use(http.get("/api/dnd5e/spells", () => json({ spells: [spell] })));
  board(undefined, 0, { drained: [counterKind("Spellcasting · Level 3 slot"), counterKind("Spellcasting · Level 3 slot")] });
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  expect((await screen.findAllByRole("button", { name: "Fireball" })).length).toBeGreaterThan(0);
  await user.click(await screen.findByRole("button", { name: "Use Spellcasting" }));
  await user.click(await screen.findByRole("button", { name: /^Fireball.*Spellcasting · Level 3 · 0 left/ }));
  const form = await formOf("Fireball");
  expect(form.getByText("Orc · Level 3")).toBeVisible();
  // A shorter form can uncover the stat block under a stationary pointer.
  expect(screen.queryByRole("button", { name: "Fireball" })).toBeNull();
  // Nothing is left of it, which is said and stops nobody.
  expect(form.getByText("Level 3 slot · 0 left")).toBeVisible();
  expect(form.getByText("Level 3 slot: none left")).toBeVisible();
  await choose(user, form, "Goblin");
  await user.click(mark(form, "Goblin", "Failed"));
  await type(user, form.getByRole("textbox", { name: /Fire damage/i }), "29");
  await user.click(form.getByRole("button", { name: "Use anyway" }));
  await waitFor(() => expect(used()).toMatchObject([{ saveDc: 13, intent: { actor: copy(ORC), source: { kind: "creatureSpell", block: "Spellcasting", list: "level:3", name: "Fireball", spell: { revision: 1 } },
    payment: { kind: "cast", casting: { kind: "slot", poolId: counterKind("Spellcasting · Level 3 slot") } }, spends: { kind: "action" } } }]));
});

test("a stat block without a save DC asks the GM for it, and its note gives the level", async () => {
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  await user.click(await screen.findByRole("button", { name: "Use Fireball" }));
  const form = await formOf("Fireball");
  expect(form.getByText("Orc · Level 5")).toBeVisible();
  expect(form.getByText("Stat block: level 5 version")).toBeVisible();
  await choose(user, form, "Goblin");
  await user.click(mark(form, "Goblin", "Failed"));
  await type(user, form.getByRole("textbox", { name: /Fire damage/i }), "29");
  expect(form.getByText("Enter the save DC. The stat block has none.")).toBeVisible();
  await type(user, form.getByRole("textbox", { name: "Save DC" }), "15");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ saveDc: 15, intent: { given: { dc: 15 } } }]));
});

test("nothing is rolled before the save DC is there, and another DC judges the rolled saves again", async () => {
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  await user.click(await screen.findByRole("button", { name: "Use Fireball" }));
  const form = await formOf("Fireball"), dc = form.getByRole("textbox", { name: "Save DC" });
  await choose(user, form, "Goblin");
  expect(form.queryByRole("button", { name: /^Roll/ })).toBeNull();
  await type(user, dc, "0");
  expect(form.getByRole("button", { name: /^Roll Fire damage/ })).toBeVisible();
  await user.click(form.getByRole("button", { name: "Roll d20 for Goblin" }));
  expect(mark(form, "Goblin", "Saved")).toHaveAttribute("aria-pressed", "true");
  await user.clear(dc);
  expect(mark(form, "Goblin", "Saved")).toHaveAttribute("aria-pressed", "false");
  await type(user, dc, "60");
  expect(mark(form, "Goblin", "Failed")).toHaveAttribute("aria-pressed", "true");
});

test.each(["Roll d20 for Orc", /^Roll .* for the rest$/])("the GM rolls signed dice and a chosen line for one save only with %s", async button => {
  board("Omen", 0, { changes: [
    { kind: "add", to: "save", amount: { count: 1, sides: 4 } },
    { kind: "add", to: "save", rule: "omen-next", amount: { count: -1, sides: 6 }, when: "on the next save" },
  ] });
  const { user } = open("gm");
  const form = await useSpell(user, "Fireball", "gm");
  await choose(user, form, "Orc", "Goblin");
  await user.click(form.getByRole("checkbox", { name: /on the next save/ }));
  await user.click(form.getByRole("button", { name: button }));
  expect(form.getByText(/^\d+ [−+]\d+ \+ [1-4] − [1-6] = /)).toBeVisible();
});

test("each save is judged by the DC of its own step, rolled alone or with the rest", async () => {
  const save = (ability: string, dc: number) => ({ targets: { who: "creatures", count: null }, test: { kind: "save", ability }, dc, results: [{ on: "landed", kind: "effect" }] });
  const glare = { name: "Fell Glare", description: "Text.", actionType: "action", use: { steps: [save("wis", 1), save("con", 60)], effect: { duration: { kind: "manual" }, conditions: [{ name: "prone" }] } } };
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: blocks.map(block => block.name === "Goblin" ? { ...block, actions: [glare] } : block) })));
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Goblin" }));
  await user.click(await screen.findByRole("button", { name: "Use Fell Glare" }));
  const form = await formOf("Fell Glare");
  // The second step starts with the targets of the first.
  for (const [name, label, ...picked] of [["Wisdom save", "Saved", "Orc", "Goblin"], ["Constitution save", "Failed"]]) {
    const step = within(form.getByRole("region", { name }));
    await choose(user, step, ...picked);
    await user.click(step.getByRole("button", { name: "Roll d20 for Orc" }));
    await user.click(step.getByRole("button", { name: /^Roll .* for the rest$/ }));
    for (const target of ["Orc", "Goblin"]) expect(mark(step, target, label)).toHaveAttribute("aria-pressed", "true");
  }
});

test("one tap gives back what the creature used, and the board's Use starts from the open stat block", async () => {
  board(undefined, 0, { drained: [counterKind("Old Staff · 1/day")] });
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  await user.click(await screen.findByRole("button", { name: "Give back Old Staff · 1/day, 1 of 1 used" }));
  await waitFor(() => expect(requests().flatMap(row => row.requestedEvents)).toMatchObject([{ type: "setSpend", values: { targetId: ORC, kind: counterKind("Old Staff · 1/day"), used: false, seen: { start: 0, count: 1 } } }]));
  // Neris is on turn, and the Orc is read.
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("button", { name: "Goblin" }));
  await user.keyboard("{/Control}");
  await user.click(within(await screen.findByRole("group", { name: "Board selection" })).getByRole("button", { name: /^Use/ }));
  expect(await screen.findByRole("button", { name: /^Bless/ })).toBeVisible();
});

test("a draft outlives a reload, and one sent without a reply is checked before it can go again", async () => {
  const first = open("phone");
  const form = await useSpell(first.user, "Cure Wounds");
  await choose(first.user, form, "Neris");
  await type(first.user, form.getByRole("textbox", { name: "Healing" }), "11");
  first.view.unmount();

  // The sheet left the address when the form opened.
  const { user } = open("phone", false);
  const again = await formOf("Cure Wounds");
  expect(again.getByRole("textbox", { name: "Healing" })).toHaveDisplayValue("11");
  socket().autoAck("encounter:request", () => undefined);
  await user.click(again.getByRole("button", { name: "Apply" }));
  await user.click(await screen.findByRole("button", { name: "Check saved action" }));
  await user.click(await screen.findByRole("button", { name: "Review action" }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click((await formOf("Cure Wounds")).getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(2));
  expect(used()[1].useId).toBe(used()[0].useId);
  expect(requests()[1].requestId).toBe(requests()[0].requestId);
});

test("a refusal comes back to the form with everything still filled in", async () => {
  socket().autoAck("encounter:request", () => ({ success: false, error: "Neris Voss cannot regain HP." }));
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await choose(user, form, "Neris");
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11");
  await user.click(form.getByRole("button", { name: "Apply" }));
  const row = within(await screen.findByRole("group", { name: "Neris Voss" }));
  expect(await row.findByRole("alert")).toHaveTextContent("Neris Voss cannot regain HP.");
  expect((await formOf("Cure Wounds")).getByRole("textbox", { name: "Healing" })).toHaveDisplayValue("11");
});

test("a request withdrawn during the GM's review can no longer be applied", async () => {
  table.proposals = [fireball()];
  const { user } = open("gm");
  await review(user);
  table.proposals = [];
  act(() => socket().serverEmit(EncounterSocketEvents.PROPOSALS_CHANGED, {}));
  expect(await screen.findByText("This request is no longer open.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

test.each(["conflict", "lost reply"])("Apply wins a race with Withdraw (%s) and the player sees the result", async failure => {
  table.proposals = [fireball()];
  const { useId } = table.proposals[0];
  server.use(
    http.post("/api/dnd5e/encounters/7/history/:runId/proposals", () => {
      table.proposals = [];
      return failure === "conflict" ? new Response(null, { status: 409 }) : Response.error();
    }),
    http.get(`/api/dnd5e/encounters/7/history/${RUN}/uses/${useId}`, () => json({ saved: true, operationId: "fireball", version: 42, isEffective: true, amountsChanged: true })),
  );
  const { user } = open("desktop");
  await user.click(await screen.findByRole("button", { name: "View Fireball" }));
  await user.click(await screen.findByRole("button", { name: "Withdraw" }));
  expect(await screen.findByText(/· Applied · GM adjusted amounts/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
});

test("the form marks what the spell takes, says what it was spent on already, and still lets it through", async () => {
  board(undefined, 0, { spent: { bonus: "Lay on Hands" } });
  const { user } = open("phone");
  const form = await useSpell(user, "Healing Word");
  const takes = form.getByRole("combobox", { name: "Takes" });
  expect(takes).toHaveDisplayValue("Bonus action");
  expect(form.getByText("Bonus action already used: Lay on Hands")).toBeVisible();
  expect(form.getByRole("button", { name: "Use anyway" })).toBeEnabled();
  // Another kind, or none, is the sender's word.
  await user.selectOptions(takes, "Action");
  expect(form.queryByText(/already used/)).toBeNull();
  expect(form.getByRole("button", { name: "Apply" })).toBeEnabled();
  await user.selectOptions(takes, "Bonus action");
  await user.click(form.getByRole("button", { name: "Use anyway" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.spends).toEqual({ kind: "bonus", seen: { start: 0, count: 1 }, allowance: 1 });
});

test("a cast that takes nothing says nothing of the turn", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Healing Word");
  await user.selectOptions(form.getByRole("combobox", { name: "Takes" }), "Nothing");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).not.toHaveProperty("spends");
});

test("the GM reads that a request is from a turn that is over, and applies it to the present one", async () => {
  table.proposals = [fireball({ turn: { id: 900, memberIds: [ORC], start: 0 } }, { spends: { kind: "bonus", seen: { start: 0, count: 0 }, allowance: 1 } })];
  board(undefined, 0, { spent: { bonus: "Lay on Hands" } });
  const { user } = open("gm");
  const form = await review(user);
  expect(form.getByText("Sent on Orc’s turn, which is over.")).toBeVisible();
  // What the player chose, and not what is printed.
  expect(form.getByRole("combobox", { name: "Takes" })).toHaveDisplayValue("Bonus action");
  await user.click(mark(form, "Goblin", "Saved"));
  await waitFor(() => expect(form.getByRole("button", { name: "Use anyway" })).toBeEnabled());
  await user.click(form.getByRole("button", { name: "Use anyway" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.spends).toEqual({ kind: "bonus", seen: { start: 0, count: 1 }, allowance: 1 });
});

/** `trained`, with the DC that its saves are rolled against. */
function withDc(...args: Parameters<typeof trained>) {
  const made = trained(...args), dc = pcFeatureValueMark({ kind: "dc", abilities: ["int"] });
  return { ...made, build: { ...made.build, features: made.build.features.map(feature => ({ ...feature, source: { ...feature.source, applied: [...feature.source.applied ?? [], dc] } })) } };
}

const one = { who: "creatures", count: { base: 1 } } as const;
const touch = (key: string, conditions: ("poisoned" | "blinded")[]): FeatureUse => ({ key, name: "Touch", timing: "bonus action", cost: { pool: "breath", per: { hp: 1, condition: 1 } },
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions }] }] });

test.each([["phone", "Blessing", "Ends your earlier Blessing"], ["gm", "Blessing", "Ends your earlier Blessing on Orc"], ["phone", "Ward", undefined]] as const)(
  "one at a time: the form says that the earlier one ends, and only the GM's names whom it leaves (%s, %s)", async (seat, name, line) => {
    const blessing = (key: string, name: string, single: string): FeatureUse => ({ key, name, single, steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } });
    table.sheet = trained([blessing("blessing", "Blessing", "blessing"), blessing("ward", "Ward", "ward")]);
    board("Blessing", 0, { single: "blessing" });
    const { user } = open(seat);
    const form = await useSpell(user, name, seat);
    await form.findByRole("button", { name: "Apply" });
    expect(form.queryByText(/Ends your earlier/)?.textContent).toBe(line);
  });

test("a price follows from what is entered, stands in the form, and is not sent above what the counter holds", async () => {
  table.sheet = trained([touch("touch", ["poisoned"]), { ...touch("touch-2", ["poisoned", "blinded"]), replaces: "touch" }]);
  board(undefined, 0, { conditions: ["poisoned", "blinded"] });
  const { user } = open("phone");
  // The better version stands in place of the earlier one.
  const form = await useSpell(user, "Touch");
  await choose(user, form, "Neris");
  expect(form.getByText("Enter the Hit Points or a condition to end.")).toBeVisible();
  // What costs something is never chosen by itself.
  const poisoned = form.getByRole("checkbox", { name: "End Poisoned" }), blinded = form.getByRole("checkbox", { name: "End Blinded" });
  expect([poisoned, blinded].map(box => (box as HTMLInputElement).checked)).toEqual([false, false]);
  await user.click(poisoned);
  await type(user, form.getByRole("textbox", { name: "Healing" }), "1");
  expect(form.getByText("1 HP and Poisoned: 2 points")).toBeVisible();
  await user.click(blinded);
  expect(form.getAllByText("Touch takes 3 of Breath, and Neris Voss has 2.")[0]).toBeVisible();
  expect(form.getByRole("button", { name: /^(Apply|Send to GM)$/ })).toBeDisabled();
  await user.click(blinded);
  await user.click(form.getByRole("button", { name: /^(Apply|Send to GM)$/ }));
  await waitFor(() => expect([...used(), ...table.commands]).toMatchObject([{ intent: { source: { use: "touch-2" }, rows: [{ results: [{ ends: [{ conditions: ["poisoned"] }] }] }], totals: [{ amount: 1 }] } }]));
});

test("what always comes with a use starts ticked, goes along unasked and can be left out", async () => {
  const lies = { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } } satisfies Partial<FeatureUse>;
  table.sheet = trained([
    { key: "rage", name: "Fury", cost: { pool: "breath", amount: 1 }, ...lies },
    { key: "frenzy", name: "Frenzy", with: "rage", ...lies },
    { key: "mindless", name: "Mindless", with: "rage", always: true, ...lies },
  ]);
  const { user } = open("phone");
  const form = await useSpell(user, "Fury");
  const box = (name: string) => form.getByRole("checkbox", { name: `With ${name}` });
  expect([box("Mindless"), box("Frenzy")].map(row => (row as HTMLInputElement).checked)).toEqual([true, false]);
  await user.click(box("Mindless"));
  expect(box("Mindless")).not.toBeChecked();
  await user.click(box("Mindless"));
  await user.click(form.getByRole("button", { name: /^(Apply|Send to GM)$/ }));
  await waitFor(() => expect(table.commands.length + used().length).toBe(1));
  const [sent] = table.commands as Extract<(typeof table.commands)[number], { kind: "send" }>[];
  expect((sent?.intent ?? used()[0].intent).source).toMatchObject({ use: "rage", with: [{ featureId: "training", use: "mindless", option: { id: 90, revision: 3 } }] });
});

test("an extra is ticked in the form of its use, reaches whom that landed on, and goes in the same request", async () => {
  table.sheet = withDc([
    { key: "turn", name: "Turn", cost: { pool: "breath", amount: 1 }, steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }],
      effect: { duration: { kind: "manual" }, conditions: [{ name: "frightened" }] } },
    { key: "sear", name: "Sear", with: "turn", steps: [{ targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["radiant"], amount: { printed: true } }] }] }], 1);
  const { user } = open("gm");
  const form = await useSpell(user, "Turn", "gm");
  await choose(user, form, "Goblin", "Orc");
  // It is free, so what was said of the payment stays.
  await user.click(form.getByRole("checkbox", { name: "Already marked" }));
  await user.click(form.getByRole("checkbox", { name: "With Sear" }));
  expect(form.getByRole("checkbox", { name: "Already marked" })).toBeChecked();
  await user.click(mark(form, "Goblin", "Failed"));
  await user.click(mark(form, "Orc", "Saved"));
  const sear = within(form.getByRole("region", { name: "Sear" }));
  expect(sear.queryByRole("button", { name: "Choose" })).toBeNull();
  expect([sear.queryByRole("group", { name: "Orc" }), sear.getByRole("group", { name: "Goblin" })]).toEqual([null, expect.anything()]);
  await type(user, sear.getByRole("textbox", { name: "Radiant damage" }), "9");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { source: { use: "turn", with: [{ use: "sear" }] }, payment: { marked: true }, totals: [{ step: 1, amount: 9 }],
    rows: [{ step: 0, target: copy(GOBLIN) }, { step: 0, target: copy(ORC) }, { step: 1, target: copy(GOBLIN) }] } }]));
});

test.each([["itself", "Quick Strike", {}], ["another use of the same feature", "Swift Kick", { limitName: "Quick Strike" }]])("what a turn allows once is warned of after %s on whoever's turn it is, and still goes", async (_, name, shared) => {
  table.sheet = trained([{ key: "strike", name, limit: "turn", ...shared, steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: "byHand" }] }] }]);
  board(undefined, 0, { turn: GOBLIN, spent: { "Quick Strike": "Quick Strike" }, thisTurn: true });
  const { user } = open("phone");
  const form = await useSpell(user, name);
  await type(user, form.getByRole("textbox", { name: "Temporary HP" }), "3");
  expect(form.getByText("Quick Strike already used this turn")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Use anyway" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { limit: { count: 1 } } }]));
});

test("a second slot in the turn being played is a note under the 2024 rules, and the cast stays an ordinary one", async () => {
  table.sheet.build.classes[0].origin.book = "XPHB";
  board(undefined, 0, { turn: GOBLIN, spent: { slot: "Bless" }, thisTurn: true });
  const { user } = open("phone");
  const form = await useSpell(user, "Healing Word");
  expect(form.getByText("Spell slot of this turn already used: Bless.")).toBeVisible();
  expect(form.queryByRole("button", { name: "Use anyway" })).toBeNull();
});

test("a condition kept on the sheet is offered and priced like one from an effect", async () => {
  table.sheet = trained([touch("touch", ["poisoned"])]);
  board(undefined, 0, { onSheet: "Poisoned" });
  const { user } = open("gm");
  const form = await useSpell(user, "Touch", "gm");
  await choose(user, form, "Neris");
  await user.click(form.getByRole("checkbox", { name: "End Poisoned (kept on the sheet)" }));
  expect(form.getByText("Poisoned: 1 point")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { rows: [{ results: [{ ends: [{ conditions: ["poisoned"] }] }] }] } }]));
});

test("the picker says what a use without a time costs, and the form gives the number of the class level without asking", async () => {
  table.sheet = trained([
    { key: "bloom", name: "Bloom", cost: { pool: "breath", amount: 1 }, steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { plus: [{ of: "classLevel", times: 0.5 }] } }] }] },
    { key: "hum", name: "Training", steps: [] },
  ]);
  const { build, featureCatalog } = table.sheet;
  table.sheet = { ...reprojectSheet(table.sheet, { build: { ...build, pools: build.pools.map(pool => ({ ...pool, label: "Breath Dice" })) } }), featureCatalog };
  const { user } = open("phone");
  await user.click(await within(await screen.findByRole("region", { name: "My Sheet" })).findByRole("button", { name: "Use" }));
  expect(await screen.findByRole("button", { name: /^Bloom/ })).toHaveTextContent("Bloom1 Breath Die · Training");
  // It is free and named as its feature, so there is nothing more to say.
  expect(screen.getByRole("button", { name: /^Training/ })).toHaveTextContent(/^Training$/);
  await user.click(screen.getByRole("button", { name: /^Bloom/ }));
  const form = await formOf("Bloom"), healed = Math.floor(table.sheet.build.classes[0].level / 2);
  expect(form.queryByRole("textbox")).toBeNull();
  expect(form.getByText(new RegExp(`^\\+${healed} HP`))).toBeVisible();
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { totals: [{ step: 0, result: 0, amount: healed }] } }]));
});

test("an effect that is only a choice offers its variants and never itself", async () => {
  table.sheet = trained([{ key: "stars", name: "Stars", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, variants: ["Archer", "Dragon"].map(name => ({ key: name.toLowerCase(), name, rules: { reminders: [{ context: "active", text: `${name} shines.` }] } })) } }]);
  const { user } = open("phone");
  const form = await useSpell(user, "Stars");
  const effect = form.getByRole("combobox", { name: "Effect" });
  expect(within(effect).getAllByRole("option").map(option => option.textContent)).toEqual(["Choose…", "Archer", "Dragon"]);
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.click(form.getByRole("button", { name: "Add result" }));
  await user.selectOptions(form.getByRole("combobox", { name: "Kind of added result" }), "Effect or condition");
  expect(within(form.getByRole("combobox", { name: "Effect or condition" })).queryByRole("option", { name: "Stars" })).toBeNull();
  await user.click(form.getByRole("button", { name: "Remove added result" }));
  await user.selectOptions(effect, "Dragon");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { effect: { kind: "own", variant: "dragon" } } }]));
});

test("a returned request asks again for an added effect that is only a choice by now", async () => {
  table.sheet = trained([{ key: "stars", name: "Stars", steps: [], effect: { duration: { kind: "manual" },
    variants: ["Archer", "Dragon"].map(name => ({ key: name.toLowerCase(), name, rules: { reminders: [{ context: "active", text: `${name} shines.` }] } })) } }]);
  table.proposals = [fireball({ status: "returned", controllerRevision: 1, name: "Stars", castLevel: 0, dc: undefined }, { rows: [], totals: [], payment: { kind: "none" },
    source: { kind: "feature", featureId: "training" as never, use: "stars", option: { id: 90, revision: 3 } }, added: [{ kind: "effect", target: copy(PC), effect: { kind: "own" } }] })];
  const { user } = open("desktop");
  await user.click(await screen.findByRole("button", { name: "Fix Stars" }));
  const form = await formOf("Stars"), effect = form.getByRole("combobox", { name: "Effect or condition" }), again = form.getByRole("button", { name: "Send again" });
  await waitFor(() => expect(form.getAllByText("Fill in the added result, or remove it.")[0]).toBeVisible());
  expect(effect).toHaveDisplayValue("Choose…");
  expect(again).toBeDisabled();
  await user.selectOptions(effect, "Dragon");
  await user.click(again);
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send", intent: { added: [{ kind: "effect", effect: { kind: "own", variant: "dragon" } }] } }]));
});

const TICK = "somebody failed this save";
/** A save whose parts last differently, somebody else who gains from a failure, and a second stage of one part. */
const gaze: FeatureUse = { key: "gaze", name: "Gaze", steps: [
  { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect", variant: "stiff" }, { on: "resisted", kind: "effect", variant: "immune" }] },
  { targets: one, test: null, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 10 } }, if: TICK }] },
  { when: ["trigger"], part: "stiff", targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }] },
], effect: { duration: { kind: "manual" }, variants: [
  { key: "stiff", name: "Stiff", rules: { duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" } } },
  { key: "immune", name: "Immune", rules: { duration: { kind: "minutes", count: 60, anchor: "source", boundary: "start" } } }] } };

test("the form says how long each part lasts that is really left, and whoever gains by a condition is chosen anew", async () => {
  table.sheet = withDc([gaze]);
  const { user } = open("gm");
  const form = await useSpell(user, "Gaze", "gm");
  expect(form.queryByText(/Until ended by hand/)).toBeNull();
  await choose(user, within(form.getByRole("region", { name: "Wisdom save" })), "Goblin", "Orc");
  await user.click(mark(form, "Goblin", "Failed"));
  expect(form.getByText("Gaze: Stiff", { selector: "strong" }).parentElement).toHaveTextContent("1 minute");
  expect(form.queryByText("Gaze: Immune")).toBeNull();
  await user.click(mark(form, "Orc", "Saved"));
  expect(form.getByText("Gaze: Immune", { selector: "strong" }).parentElement).toHaveTextContent("1 hour");

  const grant = within(form.getByRole("region", { name: "Target" }));
  await user.click(grant.getByRole("button", { name: "Choose" }));
  expect(grant.getAllByRole("checkbox").map(box => box.getAttribute("aria-checked"))).toEqual(["false", "false", "false"]);
});

const hurt: FeatureUse["steps"][number] = { targets: one, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 1, sides: 6 } } }] };
const mend: typeof hurt = { targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 1, sides: 6 } } }] };
const bear: typeof hurt = { targets: one, test: null, results: [{ on: "always", kind: "effect" }] };

test.each([
  ["a heal after harm", hurt, mend, 1, false], ["harm after a heal", mend, hurt, 0, false],
  ["harm after an effect given to somebody", bear, hurt, 0, false], ["an effect after harm", hurt, bear, 1, true],
] as const)("%s: the second list starts with the first one's target only where it can be meant again", async (_case, first, second, plain, carried) => {
  table.sheet = withDc([{ key: "sway", name: "Sway", steps: [first, second], effect: { duration: { kind: "manual" } } }]);
  const { user } = open("gm");
  const form = await useSpell(user, "Sway", "gm");
  const lists = ["Target", "Constitution save"].map(name => within(form.getByRole("region", { name })));
  const [from, to] = plain ? [lists[1], lists[0]] : lists;
  await choose(user, from, "Goblin");
  await user.click(to.getByRole("button", { name: "Choose" }));
  expect(to.getAllByRole("checkbox").filter(box => box.getAttribute("aria-checked") === "true")).toHaveLength(carried ? 1 : 0);
});

const claw = { name: "Claw", description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (2d6) Slashing damage. Constitution Saving Throw: DC 10.", actionType: "action", use: { steps: [
  { targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "melee" }, results: [] },
  { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect", if: "it isn't an Undead" }] },
], effect: { duration: { kind: "manual" }, conditions: [{ name: "paralyzed" }] } } };
const block = (name: string, changes: object) => server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: blocks.map(row => row.name === name ? { ...row, ...changes } : row) })));

test("the save after a hit starts with whoever was hit, and what nobody ticked is said beside Apply and not among what it leaves", async () => {
  block("Goblin", { actions: [claw, { name: "Multiattack", description: "It makes two Claw attacks.", actionType: "action" }] });
  board(undefined, 0, { turn: GOBLIN, raging: ORC });
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Goblin" }));
  await user.click(await screen.findByRole("button", { name: "Use Claw" }));
  const form = await formOf("Claw"), save = within(form.getByRole("region", { name: "Constitution save" }));
  await choose(user, within(form.getByRole("region", { name: /attack/i })), "Orc");
  expect(save.queryByRole("group", { name: "Orc" })).toBeNull();
  await user.click(mark(form, "Orc", "Hit"));
  await user.click(mark(save, "Orc", "Failed"));
  expect(form.getByText("Without Paralyzed for Orc: if it isn't an Undead")).toBeVisible();
  expect(form.queryByText("Claw", { selector: "strong" })).toBeNull();
  await user.click(save.getByRole("checkbox", { name: /Paralyzed, if/ }));
  expect(form.queryByText(/^Without/)).toBeNull();
  expect(form.getByText("Claw", { selector: "strong" }).parentElement).toHaveTextContent("Paralyzed");
  expect(save.getByText(/Paralyzed · Ends Rage/)).toBeVisible();
  // The GM can name somebody else, and that stays.
  await choose(user, save, "Orc", pc.name);
  expect(save.queryByRole("group", { name: "Orc" })).toBeNull();
  await user.click(mark(form, "Orc", "Crit"));
  expect(save.queryByRole("group", { name: "Orc" })).toBeNull();
  expect(save.getByRole("group", { name: pc.name })).toBeVisible();
});

test.each<[string, string, (string | [string, string])[], string]>([
  ["an attack it names, after one it names", "two Claw attacks", [["action", "Claw"]], "Apply"],
  ["what it names without an attack roll", "one Bite attack and uses Claw and Tail", [["action", "Bite"], ["action", "Tail (Recharge 5-6)"]], "Apply"],
  ["an attack it does not name", "two Bite attacks", [["action", "Bite"]], "Use anyway"],
  ["an action spent on something else", "two Claw attacks", [["action", "Claw"], ["action", "Fireball"]], "Use anyway"],
  ["a mark by hand", "two Claw attacks", ["action"], "Use anyway"],
])("a Multiattack and %s", async (_, makes, drained, button) => {
  block("Orc", { actions: [{ ...claw, use: { ...claw.use, steps: claw.use.steps.slice(makes.includes("uses") ? 1 : 0) } }, { name: "Multiattack", description: `It makes ${makes}.`, actionType: "action" }] });
  board(undefined, 0, { drained });
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  await user.click(await screen.findByRole("button", { name: "Use Claw" }));
  expect((await formOf("Claw")).getByRole("button", { name: button })).toBeVisible();
});

test("looking at the targets of a save after a hit is no choice, so a hit corrected to a miss leaves nobody in it", async () => {
  block("Goblin", { actions: [claw] });
  board(undefined, 0, { turn: GOBLIN });
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Goblin" }));
  await user.click(await screen.findByRole("button", { name: "Use Claw" }));
  const form = await formOf("Claw"), [strike, save] = [/attack/i, "Constitution save"].map(name => within(form.getByRole("region", { name })));
  await choose(user, strike, "Orc");
  await user.click(mark(strike, "Orc", "Hit"));
  await user.click(mark(save, "Orc", "Failed"));
  await user.click(save.getByRole("checkbox", { name: /Paralyzed, if/ }));
  await user.click(save.getByRole("button", { name: "Choose" }));
  await user.click(save.getByRole("button", { name: "Done" }));
  await user.click(mark(strike, "Orc", "Miss"));
  expect(save.queryByRole("group", { name: "Orc" })).toBeNull();
  await user.click(mark(strike, "Orc", "Hit"));
  expect(save.getByRole("group", { name: "Orc" })).toBeVisible();
});

test("what does not land names whoever misses the tick, also once another has it", async () => {
  block("Goblin", { actions: [{ ...claw, use: { ...claw.use, steps: claw.use.steps.slice(1) } }] });
  board(undefined, 0, { turn: GOBLIN });
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Goblin" }));
  await user.click(await screen.findByRole("button", { name: "Use Claw" }));
  const form = await formOf("Claw"), save = within(form.getByRole("region", { name: /Constitution save|Targets/ }));
  await choose(user, save, "Orc", pc.name);
  await user.click(form.getByRole("button", { name: "All failed" }));
  expect(form.getByText(`Without Paralyzed for Orc and ${pc.name}: if it isn't an Undead`)).toBeVisible();
  await user.click(within(save.getByRole("group", { name: "Orc" })).getByRole("checkbox", { name: /Paralyzed, if/ }));
  expect(form.getByText(`Without Paralyzed for ${pc.name}: if it isn't an Undead`)).toBeVisible();
});

test("a save that nobody rolls is marked already and can be changed, and Evasion is a hint for a stat block and a sheet alike", async () => {
  block("Goblin", { traits: [{ name: "Evasion", description: "Text." }] });
  const feature = { id: "evasion" as never, name: "Evasion", category: "class", choices: [], source: { name: "Rogue" } } as unknown as PcSheet["build"]["features"][number];
  table.sheet = { ...sheet, build: { ...sheet.build, features: [feature] } };
  board(undefined, 0, { conditions: ["paralyzed"] });
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  await user.click(await screen.findByRole("button", { name: "Use Fireball" }));
  const form = await formOf("Fireball");
  await choose(user, form, "Goblin", pc.name);
  expect(mark(form, pc.name, "Failed")).toHaveAttribute("aria-pressed", "true");
  expect(form.getAllByText(/^Evasion/)).toHaveLength(1);
  await user.click(mark(form, pc.name, "Saved"));
  expect(mark(form, pc.name, "Saved")).toHaveAttribute("aria-pressed", "true");
});

test("Evasion of a character comes from the sheet", async () => {
  table.sheet = { ...sheet, build: { ...sheet.build, features: [{ id: "evasion", name: "Evasion", category: "class", choices: [], source: { name: "Rogue" } } as unknown as PcSheet["build"]["features"][number]] } };
  const { user } = open("gm");
  await user.click(await screen.findByRole("button", { name: "Orc" }));
  await user.click(await screen.findByRole("button", { name: "Use Fireball" }));
  const form = await formOf("Fireball");
  await choose(user, form, "Goblin", pc.name);
  expect(await within(form.getByRole("group", { name: pc.name })).findByText("Evasion · no damage on a success, half on a failure")).toBeVisible();
  expect(form.getAllByText(/^Evasion/)).toHaveLength(1);
});

/** The sheet while the board changes attacks. */
const changed = (...changes: BoardChange[]): PcSheet => {
  const { context } = sheet;
  if (context.authority.kind !== "live") throw new Error("not live");
  return reprojectSheet(sheet, { context: { ...context, authority: { ...context.authority, combat: { ...context.authority.combat, changes } } } });
};
const hex: BoardChange = { source: "Hex", id: "effect:hex", rows: [{ kind: "add", to: "damage", amount: { count: 1, sides: 6 }, type: "necrotic", of: "caster" }], on: { id: ORC, name: "Orc" } };

test("an extra against one creature stands ready on that one alone, doubles on a critical hit and can stay empty", async () => {
  table.sheet = changed(hex);
  const { user } = open("phone");
  const form = await useSpell(user, "Scorching Ray");
  await choose(user, form, "Goblin", "Orc");
  await user.click(form.getByRole("button", { name: "One fewer on Goblin" }));
  await user.click(mark(form, "Goblin", "Hit"));
  await user.click(mark(form, "Orc", "Crit"));
  expect(form.queryByRole("textbox", { name: /Hex.*Goblin/ })).toBeNull();
  const field = form.getByRole("textbox", { name: /Hex.*Orc/ });
  expect(form.getByText("2d6", { exact: true })).toBeVisible();
  await type(user, form.getByRole("textbox", { name: "Fire damage for Goblin" }), "7");
  await type(user, form.getByRole("textbox", { name: "Fire damage for Orc" }), "15");
  await type(user, field, "8");
  await user.click(form.getByRole("button", { name: /^(Apply|Send to GM)$/ }));
  await waitFor(() => expect(table.commands.length + requests().length).toBe(1));
  const intent = table.commands[0]?.kind === "send" ? table.commands[0].intent : used()[0].intent;
  expect(intent.rows[0]).not.toHaveProperty("extra");
  expect(intent.rows.at(-1)).toMatchObject({ target: copy(ORC), outcome: "critical", extra: [{ amount: 8, damageType: "necrotic" }] });
});

test("a line that only the table can judge counts once it is ticked, and dice on the attack stand beside its number", async () => {
  table.sheet = changed({ source: "Bless", id: "effect:bless", rows: [{ kind: "add", to: "attack", amount: { count: 1, sides: 4 } }] },
    { source: "Brand", id: "effect:brand", rows: [{ kind: "add", to: "damage", amount: { count: 2, sides: 6 }, type: "fire", when: "while ablaze" }] });
  const { user } = open("phone");
  const form = await useSpell(user, "Chaos");
  await choose(user, form, "Orc");
  expect(form.getByText(/1d4/)).toBeVisible();
  await user.click(mark(form, "Orc", "Hit"));
  expect(form.queryByRole("textbox", { name: /Brand/ })).toBeNull();
  await user.click(form.getByRole("checkbox", { name: /Brand/ }));
  expect(form.getByRole("textbox", { name: /Brand.*Orc/ })).toBeVisible();
  expect(form.getByText(/^2d6.*Fire/)).toBeVisible();
  await user.click(mark(form, "Orc", "Crit"));
  expect(form.getByText(/^4d6.*Fire/)).toBeVisible();
});

const affinity: BoardChange = { source: "Elemental Affinity", id: "affinity", rows: [{ kind: "add", to: "damage", amount: 4, only: { with: ["spell"] }, when: "on one damage roll of the chosen type" }] };
const brand: BoardChange = { source: "Brand", id: "effect:brand", rows: [{ kind: "add", to: "damage", amount: { count: 2, sides: 6 }, type: "necrotic", only: { with: ["spell"] }, when: "while ablaze" }] };
const sentIntent = async () => {
  await waitFor(() => expect(table.commands.length + requests().length).toBe(1));
  return table.commands[0]?.kind === "send" ? table.commands[0].intent : used()[0].intent;
};
const send = (user: ReturnType<typeof open>["user"], form: Awaited<ReturnType<typeof formOf>>) => user.click(form.getByRole("button", { name: /^(Apply|Send to GM)$/ }));

test("taking a tick back takes its answer along, and no tick outlives the open form", async () => {
  table.sheet = changed(brand);
  const { user } = open("phone");
  const form = await useSpell(user, "Scorching Ray");
  await choose(user, form, "Orc");
  for (const label of ["One fewer on Orc", "One fewer on Orc"]) await user.click(form.getByRole("button", { name: label }));
  await user.click(mark(form, "Orc", "Hit"));
  await type(user, form.getByRole("textbox", { name: "Fire damage for Orc" }), "7");
  const line = form.getByRole("checkbox", { name: /Brand/ });
  const stored = () => Object.values({ ...sessionStorage }).join();
  await user.click(line);
  expect(form.getByRole("textbox", { name: /Brand/ })).toBeVisible();
  await waitFor(() => expect(stored()).toContain("Scorching Ray"));
  expect(stored()).not.toMatch(/ticked|brand/i);
  await type(user, form.getByRole("textbox", { name: /Brand/ }), "8");
  await user.clear(form.getByRole("textbox", { name: /Brand/ }));
  await type(user, form.getByRole("textbox", { name: /Brand/ }), "9");
  await user.click(line);
  expect(line).not.toBeChecked();
  expect(form.queryByText("No longer in use")).toBeNull();
  await send(user, form);
  const [row] = (await sentIntent()).rows;
  expect(row).toMatchObject({ results: [{ result: 0, amount: 7 }] });
  expect(row).not.toHaveProperty("extra");
});

test("a request opens with the lines that were answered, and an answer whose reason has gone since is still there", async () => {
  table.sheet = changed(brand);
  const key = "effect:brand#0.0", gone = "effect:hex#0.0";
  table.proposals = [fireball({}, { rows: [{ step: 0, target: copy(GOBLIN), extra: [{ damageType: "necrotic", amount: 8, from: key, result: 0 }, { damageType: "necrotic", amount: 3, from: gone, result: 0 }] }] })];
  const { user } = open("gm");
  const form = await review(user);
  await user.click(mark(form, "Goblin", "Failed"));
  expect(await form.findByRole("checkbox", { name: /Brand/ })).toBeChecked();
  expect(form.getByRole("textbox", { name: "Brand for Goblin" })).toHaveDisplayValue("8");
  expect(form.getByRole("textbox", { name: "No longer in use for Goblin" })).toHaveDisplayValue("3");
  expect(form.getByRole("group", { name: "Goblin" })).toHaveTextContent(/40 damage/);
});

test("what a sheet adds to a spell is halved with it by a save, and then by the defenses", async () => {
  table.sheet = changed(affinity);
  table.resistant = [ORC];
  const player = open("phone");
  const own = await useSpell(player.user, "Fireball");
  await choose(player.user, own, "Orc");
  await type(player.user, own.getByRole("textbox", { name: "Fire damage" }), "29");
  await player.user.click(own.getByRole("checkbox", { name: /Elemental Affinity/ }));
  await send(player.user, own);
  const intent = await sentIntent();
  expect(intent.rows[0].extra).toEqual([{ damageType: null, amount: 4, from: "affinity#0.0", result: 0 }]);
  player.view.unmount();

  table.proposals = [fireball({}, intent)];
  const { user } = open("gm");
  const form = await review(user);
  await user.click(mark(form, "Orc", "Saved"));
  await waitFor(() => expect(form.getByRole("group", { name: "Orc" })).toHaveTextContent("8 damage · 16 before defenses"));
});

test("an addition goes with the damage that somebody says it is, and one with a choice of types needs it once it has an amount", async () => {
  table.sheet = changed(affinity, { source: "Minor Elementals", id: "effect:minor", rows: [{ kind: "add", to: "damage", amount: { count: 2, sides: 8 }, types: ["cold", "fire"], only: { with: ["spell"] } }] });
  const { user } = open("phone");
  const form = await useSpell(user, "Hailstorm");
  await choose(user, form, "Orc");
  await type(user, form.getByRole("textbox", { name: "Bludgeoning damage" }), "10");
  await type(user, form.getByRole("textbox", { name: "Cold damage" }), "12");
  const submit = form.getByRole("button", { name: /^(Apply|Send to GM)$/ });
  // Empty, it is left out, so nothing is asked.
  expect(submit).toBeEnabled();
  await type(user, form.getByRole("textbox", { name: "Minor Elementals for Orc" }), "8");
  expect(submit).toBeDisabled();
  expect(form.getByText("Choose the damage type of Minor Elementals.")).toBeVisible();
  await user.selectOptions(form.getByRole("combobox", { name: "Minor Elementals type for Orc" }), "fire");
  await user.click(form.getByRole("checkbox", { name: /Elemental Affinity/ }));
  expect(form.getByText("Choose the damage type of Elemental Affinity.")).toBeVisible();
  const which = form.getByRole("combobox", { name: "Elemental Affinity type for Orc" });
  expect(within(which).getAllByRole("option").map(option => option.textContent)).toEqual(["Type…", "Bludgeoning", "Cold"]);
  await user.selectOptions(which, "cold");
  await send(user, form);
  expect((await sentIntent()).rows[0].extra).toEqual([
    { damageType: "cold", amount: 4, from: "affinity#0.0", result: 1 }, { damageType: "fire", amount: 8, from: "effect:minor#0.0", result: 0 }]);
});

test("a Druid's Potent Spellcasting is on the cantrip alone, as on the sheet", async () => {
  const { build } = sheet, [druid] = build.classes, name = "Potent Spellcasting";
  table.sheet = reprojectSheet(sheet, {
    entity: { ...sheet.entity, abilityScores: { ...sheet.entity.abilityScores, wis: 18 } },
    build: { ...build, classes: [{ ...druid, level: 8, origin: { name: "Druid", catalogId: 1, choices: [], book: "XPHB", applied: [`${PC_DRUID_MARK}XPHB`] } }],
      spellSources: build.spellSources.map(source => ({ ...source, ability: "wis" as const })),
      features: [{ id: "fury" as PcFeature["id"], name, classId: druid.id, choices: [], paragraphs: [], category: "class", from: { ref: `class:${druid.id}`, choice: "fury" },
        source: { name, book: "XPHB", applied: [PC_DRUID_MARK + name] } }] },
  });
  const { user } = open("phone");
  const form = await useSpell(user, "Starry Wisp");
  await choose(user, form, "Orc");
  await user.click(mark(form, "Orc", "Hit"));
  await type(user, form.getByRole("textbox", { name: "Radiant damage for Orc" }), "7");
  expect(form.getByRole("textbox", { name: "Potent Spellcasting for Orc" })).toHaveDisplayValue("4");
  await send(user, form);
  expect((await sentIntent()).rows[0]).toMatchObject({ results: [{ result: 0, amount: 7 }], extra: [{ damageType: null, amount: 4, result: 0 }] });
});

test("a later attack counts what changes attacks now, whatever its caster had at the cast, and goes on without the sheet", async () => {
  // Written down with 8, of which an item gave 1 that is gone since.
  board("Giant Hand");
  table.sheet = changed({ source: "Bless", id: "effect:bless", rows: [{ kind: "add", to: "attack", amount: { count: 1, sides: 4 } }] },
    { source: "Wand", id: "effect:wand", rows: [{ kind: "add", to: "attack", amount: 3, only: { with: ["spell"] } }, { kind: "add", to: "damage", amount: { count: 1, sides: 6 }, only: { with: ["spell"] } }] });
  const later = async (user: ReturnType<typeof open>["user"]) => {
    await user.click(within(await screen.findByRole("group", { name: "Later steps of Giant Hand" })).getByRole("button"));
    const form = await formOf("Giant Hand");
    await choose(user, form, "Orc");
    return within(form.getByRole("group", { name: "Orc" }));
  };
  const first = open("phone", false);
  const row = await later(first.user);
  expect(row.getByText(/^\+10 \+1d4$/)).toBeVisible();
  await first.user.click(row.getByRole("button", { name: "Hit" }));
  expect(row.getByRole("textbox", { name: "Wand for Orc" })).toBeVisible();
  first.view.unmount();
  sessionStorage.clear();

  server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () => new Response(null, { status: 500 })));
  const second = open("phone", false), bare = await later(second.user);
  expect(bare.queryByText(/1d4/)).toBeNull();
  await second.user.click(bare.getByRole("button", { name: "Hit" }));
  expect(bare.queryByRole("textbox", { name: "Wand for Orc" })).toBeNull();
});

test("an effect on a weapon is sent with the attack and the item that it is now", async () => {
  const sworn = trained([{ key: "edge", name: "Keen Edge", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, changes: [{ kind: "add", to: "damage", amount: 2, only: { with: ["this"] } }] } }]);
  table.sheet = { ...reprojectSheet(sworn, {
    inventory: [{ rowId: "blade", name: "Longsword", quantity: 1, equipped: true, itemId: 77, rules: { category: "melee weapon", weapon: { name: "Longsword", damage: { dice: "1d8", type: "slashing" } } } }],
    build: { ...sworn.build, attacks: [{ id: "item:blade" as never, name: "Longsword", timing: "action", roll: { kind: "attack", ability: "str", proficient: true }, damage: [{ type: "slashing", dice: { count: 1, sides: 8 }, ability: "str" }], followsItem: 77 }] },
  }), featureCatalog: sworn.featureCatalog };
  const { user } = open("phone");
  const form = await useSpell(user, "Keen Edge");
  await user.selectOptions(await form.findByRole("combobox", { name: "Weapon of Neris Voss" }), "Longsword");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.rows).toMatchObject([{ target: copy(PC), attack: "item:blade", item: 77 }]);
});

const answered = (from: string, more: object) => ({ damageType: null, amount: 4, from, ...more });
test("an answered addition waits while the damage that it was added to is taken off, and comes back with it, for its player and in a request", async () => {
  table.sheet = changed(affinity);
  const player = open("phone");
  const own = await useSpell(player.user, "Hailstorm");
  await choose(player.user, own, "Orc");
  await type(player.user, own.getByRole("textbox", { name: "Bludgeoning damage" }), "10");
  await type(player.user, own.getByRole("textbox", { name: "Cold damage" }), "12");
  await player.user.click(own.getByRole("checkbox", { name: /Elemental Affinity/ }));
  await player.user.selectOptions(own.getByRole("combobox", { name: "Elemental Affinity type for Orc" }), "cold");
  await send(player.user, own);
  const intent = await sentIntent();
  expect(intent.rows[0].extra).toEqual([answered("affinity#0.0", { damageType: "cold", result: 1 })]);
  player.view.unmount();

  table.proposals = [fireball({ name: "Hailstorm", castLevel: 4 }, intent)];
  const { user } = open("gm");
  const form = await review(user, "Hailstorm");
  await user.click(mark(form, "Orc", "Failed"));
  const orc = form.getByRole("group", { name: "Orc" });
  await waitFor(() => expect(orc).toHaveTextContent(/26 damage/));
  await user.click(form.getByRole("button", { name: "Adjust Orc" }));
  const cold = form.getByRole("checkbox", { name: "Cold damage applies" });
  await user.click(cold);
  await waitFor(() => expect(orc).toHaveTextContent(/10 damage/));
  expect(orc).toHaveTextContent(/Cold · not counted/);
  // What is typed while it waits is still for the cold.
  const line = form.getByRole("textbox", { name: "Elemental Affinity for Orc" });
  await user.clear(line);
  await type(user, line, "5");
  await waitFor(() => expect(orc).toHaveTextContent(/10 damage/));
  await user.click(cold);
  await waitFor(() => expect(orc).toHaveTextContent(/27 damage/));
  await user.click(cold);
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.rows[0]).not.toHaveProperty("extra");
});

test("an answer without its type is still asked for it once its reason has gone", async () => {
  table.sheet = changed({ source: "Minor Elementals", id: "effect:minor", rows: [{ kind: "add", to: "damage", amount: { count: 2, sides: 8 }, types: ["cold", "fire"], only: { with: ["spell"] } }] });
  const { user } = open("phone");
  const form = await useSpell(user, "Starry Wisp");
  await choose(user, form, "Orc");
  await user.click(mark(form, "Orc", "Hit"));
  await type(user, form.getByRole("textbox", { name: "Radiant damage for Orc" }), "7");
  await type(user, form.getByRole("textbox", { name: "Minor Elementals for Orc" }), "8");
  table.sheet = sheet;
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  const which = await form.findByRole("combobox", { name: "No longer in use type for Orc" });
  expect(form.getByRole("button", { name: /^(Apply|Send to GM)$/ })).toBeDisabled();
  expect(within(which).getAllByRole("option").map(option => option.textContent)).toEqual(["Type…", "Cold", "Fire"]);
  await user.selectOptions(which, "cold");
  await send(user, form);
  expect((await sentIntent()).rows[0].extra).toEqual([{ damageType: "cold", amount: 8, from: "effect:minor#0.0", result: 0 }]);
});

test("a spell that deals no damage is offered none by a reason", async () => {
  table.sheet = changed({ source: "Radiant Soul", id: "radiantSoul", rows: [{ kind: "add", to: "damage", amount: 3, type: "radiant", only: { with: ["spell"] }, when: "once on each of your turns" }] });
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await choose(user, form, "Neris");
  expect(form.getByRole("textbox", { name: "Healing" })).toBeVisible();
  expect(form.queryByText(/Radiant Soul/)).toBeNull();
});

test("a later attack shows the number that it rolls, and keeps what helps the spells of its class alone", async () => {
  const bless: BoardChange = { source: "Bless", id: "effect:bless", rows: [{ kind: "add", to: "attack", amount: { count: 1, sides: 4 } }] };
  const wand = (amount: number): BoardChange => ({ source: "Wand", id: "effect:wand", rows: [{ kind: "add", to: "attack", amount, only: { with: ["spell"] } }] });
  const grimoire = { rowId: "book" as never, name: "+1 Arcane Grimoire", quantity: 1, equipped: true, itemId: 12, copy: { attuned: true as const },
    rules: { category: "wondrous item" as const, requiresAttunement: true as const, castingItem: "grimoire" as const, effects: [{ kind: "add" as const, to: "attack" as const, amount: 1, only: { with: ["spell" as const] } }] } };
  const { build } = sheet, [source] = build.spellSources;
  const [wizard] = build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, name: "Wizard", book: "XPHB", catalogId: 1, choices: [] } }));
  // The same spell again, of a source that the book does nothing for.
  const twice = (changes: BoardChange[]) => reprojectSheet(changed(...changes), { inventory: [grimoire], build: { ...build, classes: [wizard], spellSources: [source, { ...source, id: "gift" as never, classId: undefined }] } });
  const facts = async (shown: PcSheet, cast: Parameters<typeof board>[2] = {}) => {
    board("Giant Hand", 0, cast);
    table.sheet = shown;
    const { user, view } = open("phone", false);
    await user.click(within(await screen.findByRole("group", { name: "Later steps of Giant Hand" })).getByRole("button"));
    const form = await formOf("Giant Hand");
    await choose(user, form, "Orc");
    const head = form.getByText(/^melee.*attack/i).textContent, row = form.getByRole("group", { name: "Orc" }).textContent;
    await user.click(form.getByRole("button", { name: "Roll d20 for Orc" }));
    const rolled = form.getByRole("group", { name: "Orc" }).textContent;
    view.unmount();
    sessionStorage.clear();
    return [head, row, rolled].map(text => text!.match(/[+-]\d+(?!d|\d)/)?.[0]);
  };
  const [book, gift] = twice([bless]).calculated.spells.filter(row => row.name === "Giant Hand");
  expect(book.attack).toBe(gift.attack! + 1);
  expect(await facts(twice([bless]), { cast: { attackOf: "spell:book:Giant Hand" } })).toEqual(["+8", "+8", "+8"]);
  expect(await facts(twice([bless]), { cast: { attackAdds: 0, attackOf: "spell:gift:Giant Hand" } })).toEqual(["+8", "+8", "+8"]);
  // A +1 of the cast is a +3 now.
  expect(await facts(changed(wand(3)), {})).toEqual(["+10", undefined, "+10"]);
});

test("an attack bonus against one target alone stands on its line, and for the step while all have it", async () => {
  table.sheet = changed({ source: "Mark", id: "effect:mark", rows: [{ kind: "add", to: "attack", amount: 2, of: "caster" }], on: { id: ORC, name: "Orc" } });
  const { attack } = sheet.calculated.spells.find(row => row.name === "Scorching Ray")!, [own, more] = [`+${attack}`, `+${attack! + 2}`];
  const { user } = open("phone");
  const form = await useSpell(user, "Scorching Ray");
  const head = () => form.getByText(/^ranged.*attack/i);
  await choose(user, form, "Orc");
  expect(head()).toHaveTextContent(more);
  await choose(user, form, "Goblin");
  expect(head()).not.toHaveTextContent(/[+]/);
  expect(form.getByRole("group", { name: "Orc 1" })).toHaveTextContent(more);
  expect(form.getByRole("group", { name: "Goblin" })).toHaveTextContent(own);
});

test("a use that casts any spell of a list offers what fits it, hands the chosen one to the form, and the GM reviews it the same way", async () => {
  const made = trained([{ key: "plea", name: "Plea", timing: "action", cost: { pool: "breath", amount: 1 }, steps: [],
    casts: { upTo: 3, noReaction: true, also: ["Giant Hand"], terms: { noMaterials: true } } }]);
  const classes = made.build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, catalogId: 50, choices: [] } }));
  table.sheet = { ...reprojectSheet(made, { build: { ...made.build, classes, spellSources: [] } }), featureCatalog: made.featureCatalog };
  const row = (name: string, more: object = {}) => ({ id: idOf(name), name, source: "XPHB", level: 1, school: "evocation", ritual: false, concentration: false, castingTime: "1 action", castingUnit: "action",
    components: { v: true, s: true, m: false }, classes: [], damageTypes: [], saves: [], aliases: [], origin: "imported", ...more });
  const fire = row("Fireball", { level: 3 }), others = [row("Misty Step", { level: 2, castingTime: "1 bonus action" }), row("Giant Hand", { level: 5 })];
  const listed = [fire, row("Cure Wounds", { castingTime: "1 reaction", castingUnit: "reaction" }), row("Starry Wisp", { level: 4 })];
  server.use(http.get("/api/dnd5e/spells", ({ request }) => json({ spells: new URL(request.url).searchParams.has("listOptionId") ? listed : [...listed, ...others] })));

  const player = open("desktop");
  await player.user.click(await within(await screen.findByRole("dialog", { name: pc.name })).findByRole("button", { name: "Use" }));
  await player.user.click(await screen.findByRole("button", { name: /^Plea/ }));
  await player.user.type(await screen.findByRole("searchbox", { name: "Search spells" }), "a");
  expect(screen.getAllByRole("button", { name: /Level \d/ }).map(button => button.textContent)).toEqual(["FireballLevel 3", "Giant HandLevel 5"]);
  await player.user.click(screen.getByRole("button", { name: /^Fireball/ }));
  let form = await formOf("Fireball");
  expect(form.getByText(/Takes an action\. Needs no Material components\./)).toBeVisible();
  // Back is the list, not the whole picker.
  await player.user.click(form.getByRole("button", { name: "Back" }));
  await player.user.click(await screen.findByRole("button", { name: /^Fireball/ }));
  form = await formOf("Fireball");
  await choose(player.user, form, "Goblin");
  await type(player.user, form.getByRole("textbox", { name: "Fire damage" }), "29");
  await player.user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toHaveLength(1));
  const sent = table.commands[0] as Extract<(typeof table.commands)[number], { kind: "send" }>;
  expect(sent.intent).toMatchObject({ source: { kind: "feature", featureId: "training", use: "plea", option: { id: 90, revision: 3 }, spell: { id: idOf("Fireball"), revision: 1 } },
    payment: { kind: "pool", poolId: "breath" }, spends: { kind: "action" } });
  player.view.unmount();

  table.proposals = [fireball({}, { source: sent.intent.source, payment: sent.intent.payment })];
  const gm = open("gm"), request = await review(gm.user);
  await gm.user.click(mark(request, "Goblin", "Failed"));
  await gm.user.click(request.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.source).toEqual(sent.intent.source);
});

test("a spell that a class counter pays for names that counter, in the form and in the GM's review", async () => {
  const made = trained([]), { build } = made, [training] = build.features;
  const spell = { id: "gift" as never, name: "Fireball", spellId: idOf("Fireball"), level: 3, source: "XPHB", availability: "alwaysPrepared" as const, withSlot: false,
    castTerms: { brief: true as const }, binding: { kind: "resource" as const, resourceKey: "channel-divinity" as const, amount: 1, classId: training.classId! } };
  table.sheet = { ...reprojectSheet(made, { build: { ...build, classes: build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, catalogId: 50, choices: [] } })),
    pools: build.pools.map(pool => ({ ...pool, label: "Channel Divinity", resourceKey: "channel-divinity", source: { name: "Wizard", catalogId: 50 }, capacity: 0, scaling: { kind: "table", by: "classLevel", classId: training.classId!, table: [2] } })),
    features: [{ ...training, source: { ...training.source, applied: [...training.source.applied!, pcSpellMark(spell.id, "line", 1, "classLevel")] } }],
    spellSources: [{ id: "gifts" as never, origin: { name: "Training", catalogId: 90 }, classId: training.classId, ability: "int", spells: [spell] }] } }), featureCatalog: made.featureCatalog };
  const player = open("phone");
  const form = await useSpell(player.user, "Fireball");
  expect(form.getByText("Channel Divinity · 2 left")).toBeVisible();
  expect(form.queryByText(/Free use/)).toBeNull();
  await choose(player.user, form, "Goblin");
  await type(player.user, form.getByRole("textbox", { name: "Fire damage" }), "29");
  await player.user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toHaveLength(1));
  const { intent } = table.commands[0] as Extract<(typeof table.commands)[number], { kind: "send" }>;
  player.view.unmount();

  table.proposals = [fireball({}, { source: intent.source, payment: intent.payment })];
  expect((await review(open("gm").user)).getByText("Channel Divinity · 2 left")).toBeVisible();
});

test("ticking Quickened on a phone sends its payer, Bonus Action and turn mark with the cast", async () => {
  table.sheet = trained([
    { key: "quick", name: "Quickened Spell", onCast: { group: "metamagic", takes: "bonus action" }, limit: "turn", cost: { pool: "breath", amount: 2 }, steps: [] },
    { key: "subtle", name: "Subtle Spell", onCast: { group: "metamagic" }, cost: { pool: "breath", amount: 1 }, steps: [] },
  ]);
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await user.click(form.getByRole("checkbox", { name: /Quickened Spell/ }));
  expect(form.getByRole("combobox", { name: "Takes" })).toHaveValue("bonus");
  expect(form.getByRole("checkbox", { name: /Subtle Spell/ })).toBeDisabled();
  expect(form.getByText("Level 1 slot · 2 Breath · Bonus Action")).toBeVisible();
  await choose(user, form, "Neris");
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent).toMatchObject({ source: { kind: "spell", with: [{ use: "quick", poolId: "breath", option: { id: 90, revision: 3 } }] },
    payment: { kind: "cast", casting: { poolId: "slot:1" } }, spends: { kind: "bonus" }, limit: { count: 0 } });
});

test("a player's transmuted Fireball reaches review with its new type and without a save outcome", async () => {
  table.sheet = trained([{ key: "swap", name: "Transmuted Spell", onCast: { group: "metamagic", change: "transmute" },
    cost: { pool: "breath", amount: 1 }, steps: [] }]);
  const player = open("phone"), form = await useSpell(player.user, "Fireball");
  await player.user.click(form.getByRole("checkbox", { name: /Transmuted Spell/ }));
  await player.user.selectOptions(form.getByRole("combobox", { name: "With" }), "cold");
  await choose(player.user, form, "Goblin");
  await type(player.user, form.getByRole("textbox", { name: "Cold damage" }), "29");
  await player.user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toHaveLength(1));
  const { intent } = table.commands[0] as Extract<(typeof table.commands)[number], { kind: "send" }>;
  expect(intent.source).toMatchObject({ with: [{ swap: { from: "fire", to: "cold" } }] });
  expect(intent.rows[0].outcome).toBeUndefined();
  player.view.unmount();
  table.proposals = [fireball({}, intent)];
  const gm = await review(open("gm").user);
  expect(gm.getByRole("textbox", { name: "Cold damage" })).toHaveValue("29");
  expect(gm.getByRole("combobox", { name: "With" })).toBeDisabled();
});

const targeting = (): PcSheet => trained([
  { key: "careful", name: "Careful Spell", onCast: { group: "metamagic", change: "careful" }, cost: { pool: "breath", amount: 1 }, steps: [] },
  { key: "heightened", name: "Heightened Spell", onCast: { group: "metamagic", change: "heightened" }, cost: { pool: "breath", amount: 2 }, steps: [] },
]);

test("Careful travels without a save, then spares the chosen target even when the GM rolls for the rest", async () => {
  table.sheet = targeting();
  const player = open("phone"), form = await useSpell(player.user, "Fireball");
  await player.user.click(form.getByRole("checkbox", { name: /Careful Spell/ }));
  await choose(player.user, form, "Goblin", "Orc");
  await player.user.click(form.getByRole("checkbox", { name: "Careful Spell for Goblin" }));
  expect(form.queryByText(/Saved/)).toBeNull();
  expect(form.queryByRole("combobox", { name: /Roll mode/ })).toBeNull();
  await type(player.user, form.getByRole("textbox", { name: "Fire damage" }), "29");
  await send(player.user, form);
  const intent = await sentIntent();
  expect(intent.rows).toEqual([{ step: 0, target: copy(GOBLIN), mark: "careful" }, { step: 0, target: copy(ORC) }]);
  player.view.unmount();
  table.proposals = [fireball({}, intent)];
  const { user } = open("gm"), gm = await review(user);
  expect(mark(gm, "Goblin", "Saved")).toHaveAttribute("aria-pressed", "true");
  await user.click(gm.getByRole("button", { name: /for the rest$/ }));
  expect(gm.getByRole("group", { name: "Goblin" })).not.toHaveTextContent(/ = |14 fire/i);
  await user.click(gm.getByRole("button", { name: "All failed" }));
  expect(mark(gm, "Goblin", "Saved")).toHaveAttribute("aria-pressed", "true");
  expect(mark(gm, "Orc", "Failed")).toHaveAttribute("aria-pressed", "true");
  await user.click(mark(gm, "Goblin", "Failed"));
  expect(mark(gm, "Goblin", "Failed")).toHaveAttribute("aria-pressed", "true");
  await user.click(mark(gm, "Goblin", "Saved"));
  await send(user, gm);
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].defenses?.map(row => row.facts.targetId)).toEqual([ORC]);
});

test("Heightened rolls two dice until the GM adds Advantage, keeping the old roll until the next press", async () => {
  table.sheet = targeting();
  const { user } = open("gm"), form = await useSpell(user, "Fireball", "gm");
  await user.click(form.getByRole("checkbox", { name: /Heightened Spell/ }));
  await choose(user, form, "Goblin", "Neris");
  await user.click(form.getByRole("checkbox", { name: "Heightened Spell for Goblin" }));
  await user.click(form.getByRole("checkbox", { name: "Heightened Spell for Neris Voss" }));
  expect(form.getByText(/2 chosen, normally up to 1/)).toBeVisible();
  expect(form.getByText(/Player rolls · Disadvantage/)).toBeVisible();
  const target = within(form.getByRole("group", { name: "Goblin" }));
  const roll = target.getByRole("button", { name: "Roll d20 for Goblin" });
  await user.click(roll);
  const previous = target.getByText(/^\d+, \d+ →/).textContent!;
  await user.selectOptions(target.getByRole("combobox"), "higher");
  expect(target.getByText(previous)).toBeVisible();
  expect(target.getByText(/Roll mode changed/)).toBeVisible();
  expect(target.getByText(/Normal \(cancel\)/)).toBeVisible();
  await user.click(roll);
  expect(target.getByText(/^\d+ [−+]\d+ =/)).toBeVisible();
  expect(target.queryByText(/Roll mode changed/)).toBeNull();
});

test("the GM can roll an attack with Disadvantage and change the mode without rerolling", async () => {
  const { user } = open("gm"), form = await useSpell(user, "Starry Wisp", "gm");
  await choose(user, form, "Goblin");
  const mode = form.getByRole("combobox", { name: "Roll mode for Goblin" });
  await user.selectOptions(mode, "lower");
  await user.click(form.getByRole("button", { name: "Roll d20 for Goblin" }));
  const previous = form.getByText(/^\d+, \d+ →/).textContent!;
  await user.selectOptions(mode, "higher");
  expect(form.getByText(previous)).toBeVisible();
  expect(form.getByText(/Roll mode changed/)).toBeVisible();
});

test("a later area save remembers only the original Heightened creature", async () => {
  board("Moonfire", 0, { turn: ORC, cast: { heightened: [ORC], rules: { steps: [
    { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["targetTurnStart"], targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [] },
  ], effect: { duration: { kind: "manual" } } } } });
  const { user } = open("gm", false);
  const steps = within(await screen.findByRole("group", { name: "Later steps of Moonfire" }));
  await user.click(steps.getByRole("button", { name: "Start of its turn" }));
  const form = await formOf("Moonfire");
  await choose(user, form, "Goblin");
  expect(form.getByRole("group", { name: "Orc" })).toHaveTextContent("Disadvantage · Heightened");
  expect(form.getByRole("group", { name: "Goblin" })).not.toHaveTextContent("Heightened");
});

test("Careful on Web leaves protection to the table when the save comes", async () => {
  table.sheet = targeting();
  const { user } = open("phone"), form = await useSpell(user, "Web");
  await user.click(form.getByRole("checkbox", { name: /Careful Spell/ }));
  expect(form.getByText(/table decides who is protected/i)).toHaveTextContent(/GM marks.*Saved.*Adjust/);
  expect(form.queryByText(/no targets marked/i)).toBeNull();
  await send(user, form);
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.source).toMatchObject({ with: [{ use: "careful" }] });
  expect(used()[0].intent.rows).toEqual([{ step: 0, target: copy(PC) }]);
});

test("on a later save for half the GM can spare a protected ally under Adjust", async () => {
  board("Moonfire", 0, { turn: ORC, cast: { rules: { steps: [
    { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["targetTurnStart"], targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" },
      results: [{ on: "landed", kind: "damage", half: true, damageTypes: ["fire"], amount: { dice: { base: 8, sides: 6 } } }] },
  ], effect: { duration: { kind: "manual" } } } } });
  const { user } = open("gm", false);
  const steps = within(await screen.findByRole("group", { name: "Later steps of Moonfire" }));
  await user.click(steps.getByRole("button", { name: "Start of its turn" }));
  const form = await formOf("Moonfire");
  await type(user, form.getByRole("textbox", { name: "Fire damage" }), "28");
  await user.click(mark(form, "Orc", "Saved"));
  await waitFor(() => expect(form.getByRole("group", { name: "Orc" })).toHaveTextContent(/14 damage/));
  await user.click(form.getByRole("button", { name: "Adjust Orc" }));
  await user.click(form.getByRole("checkbox", { name: "Fire damage applies" }));
  await send(user, form);
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].intent.rows).toEqual([{ step: 1, target: copy(ORC), outcome: "resisted", results: [{ result: 0, applies: false }] }]);
});

test("choosing a Heightened target for Web sets the mark and unticking it removes the target", async () => {
  table.sheet = targeting();
  const { user } = open("phone"), form = await useSpell(user, "Web");
  await user.click(form.getByRole("checkbox", { name: /Heightened Spell/ }));
  expect(form.getByRole("region", { name: "Heightened target" })).toBeVisible();
  await choose(user, form, "Orc");
  const check = form.getByRole("checkbox", { name: "Heightened Spell for Orc" });
  expect(check).toBeChecked();
  await user.click(check);
  expect(form.queryByRole("group", { name: "Orc" })).toBeNull();
  expect(form.getByText(/Heightened Spell: no targets marked/)).toBeVisible();
  await choose(user, form, "Goblin");
  await send(user, form);
  expect((await sentIntent()).rows).toEqual([{ step: 0, target: copy(PC) }, { step: 2, target: copy(GOBLIN), mark: "heightened" }]);
});

test("ticking Careful after a failed save clears the roll and protects the target", async () => {
  table.sheet = targeting();
  const { user } = open("gm"), form = await useSpell(user, "Fireball", "gm");
  await user.click(form.getByRole("checkbox", { name: /Careful Spell/ }));
  await choose(user, form, "Goblin");
  await user.click(form.getByRole("button", { name: "Roll d20 for Goblin" }));
  const row = form.getByRole("group", { name: "Goblin" });
  expect(row).toHaveTextContent(/ = /);
  const tick = form.getByRole("checkbox", { name: "Careful Spell for Goblin" });
  await user.click(tick);
  expect(row).not.toHaveTextContent(/ = /);
  await user.click(tick);
  await user.click(mark(form, "Goblin", "Failed"));
  await user.click(tick);
  expect(mark(form, "Goblin", "Saved")).toHaveAttribute("aria-pressed", "true");
});

test("a spell without rules keeps the option and warns that nobody is marked", async () => {
  table.sheet = targeting();
  const { user } = open("phone"), form = await useSpell(user, "Oddity");
  await user.click(form.getByRole("checkbox", { name: /Heightened Spell/ }));
  expect(form.getByText("Heightened Spell: no targets marked.")).toBeVisible();
});

test("Sculpt Spells protects two targets on Fireball with no half damage and works on an Evocation cantrip with a save", async () => {
  table.sheet = trained([
    { key: "sculpt", name: "Sculpt Spells", onCast: { school: "evocation", change: "sculpt" }, steps: [] },
  ]);
  const player = open("phone"), form = await useSpell(player.user, "Fireball");
  await player.user.click(form.getByRole("checkbox", { name: /Sculpt Spells/ }));
  await choose(player.user, form, "Goblin", "Orc");
  await player.user.click(form.getByRole("checkbox", { name: "Sculpt Spells for Goblin" }));
  await player.user.click(form.getByRole("checkbox", { name: "Sculpt Spells for Orc" }));
  expect(form.queryByText(/Saved/)).toBeNull();
  await type(player.user, form.getByRole("textbox", { name: "Fire damage" }), "29");
  await send(player.user, form);
  const intent = await sentIntent();
  expect(intent.rows).toEqual([{ step: 0, target: copy(GOBLIN), mark: "careful" }, { step: 0, target: copy(ORC), mark: "careful" }]);
  player.view.unmount();
  table.proposals = [fireball({}, intent)];
  const { user } = open("gm"), gm = await review(user);
  expect(gm.getByRole("group", { name: "Goblin" })).toHaveTextContent("Sculpted · Saved");
  expect(gm.getByRole("group", { name: "Orc" })).toHaveTextContent("Sculpted · Saved");
  await user.click(gm.getByRole("button", { name: "All failed" }));
  expect(mark(gm, "Goblin", "Saved")).toHaveAttribute("aria-pressed", "true");
  expect(mark(gm, "Orc", "Saved")).toHaveAttribute("aria-pressed", "true");
  await send(user, gm);
  await waitFor(() => expect(used()).toHaveLength(1));
  expect(used()[0].defenses).toBeUndefined();

  // Cantrip with a save protects 1 + 0 = 1 creature.
  const cantrip = open("gm"), cForm = await useSpell(cantrip.user, "Acid Splash", "gm");
  await cantrip.user.click(cForm.getByRole("checkbox", { name: /Sculpt Spells/ }));
  await choose(cantrip.user, cForm, "Goblin", "Orc");
  await cantrip.user.click(cForm.getByRole("checkbox", { name: "Sculpt Spells for Goblin" }));
  await cantrip.user.click(cForm.getByRole("checkbox", { name: "Sculpt Spells for Orc" }));
  expect(cForm.getByText("Sculpt Spells: 2 chosen, normally up to 1.")).toBeVisible();
});

test("Careful and Sculpt together show one protection toggle per row and keep the mark until both are unticked", async () => {
  table.sheet = trained([
    { key: "careful", name: "Careful Spell", onCast: { group: "metamagic", change: "careful" }, cost: { pool: "breath", amount: 1 }, steps: [] },
    { key: "sculpt", name: "Sculpt Spells", onCast: { school: "evocation", change: "sculpt" }, steps: [] },
  ]);
  const { user } = open("gm"), form = await useSpell(user, "Fireball", "gm");
  const ticks = within(form.getByRole("group", { name: "Cast options" }));
  await user.click(ticks.getByRole("checkbox", { name: /Careful Spell/ }));
  await user.click(ticks.getByRole("checkbox", { name: /Sculpt Spells/ }));
  await choose(user, form, "Goblin");
  const row = within(form.getByRole("group", { name: "Goblin" }));
  expect(row.getAllByRole("checkbox")).toHaveLength(1);
  await user.click(row.getByRole("checkbox", { name: "Protected for Goblin" }));
  expect(row.getByText("Protected · Saved")).toBeVisible();
  // Unticking Careful leaves Sculpt Spells active and keeps the mark on the row.
  await user.click(ticks.getByRole("checkbox", { name: /Careful Spell/ }));
  expect(row.getByRole("checkbox", { name: "Sculpt Spells for Goblin" })).toBeChecked();
  expect(row.getByText("Sculpted · Saved")).toBeVisible();
  // Unticking Sculpt clears the mark.
  await user.click(ticks.getByRole("checkbox", { name: /Sculpt Spells/ }));
  expect(row.queryByRole("checkbox")).toBeNull();
});

test("Split Enchantment raises Hold Person at level 2 to two targets on a level 2 slot and hides on a ritual", async () => {
  const splitUse: FeatureUse = { key: "split", name: "Split Enchantment", onCast: { school: "enchantment", slot: true, change: "twin" }, cost: { pool: "breath", amount: 1 }, steps: [] };
  const base = trained([splitUse]);
  const withRitual = reprojectSheet(base, {
    build: { ...base.build, spellSources: [{ ...base.build.spellSources[0], ritualFromSpellbook: true, spells: base.build.spellSources[0].spells.map(row =>
      row.name === "Hold Person" ? { ...row, ritual: true } : row) }] },
  });
  table.sheet = { ...withRitual, featureCatalog: base.featureCatalog };
  const { user } = open("phone"), form = await useSpell(user, "Hold Person");
  expect(form.getByText("0 of 1")).toBeVisible();
  await user.click(form.getByRole("checkbox", { name: /Split Enchantment/ }));
  expect(form.getByText("0 of 2")).toBeVisible();
  expect(form.getByText("Level 2 slot · 1 Breath · Action")).toBeVisible();
  // Switching to ritual removes Split Enchantment from the offered ticks.
  await user.click(form.getByRole("checkbox", { name: /Split Enchantment/ }));
  await user.selectOptions(form.getByRole("combobox", { name: "Pay with" }), form.getByRole("option", { name: /Ritual/ }));
  expect(form.queryByRole("checkbox", { name: /Split Enchantment/ })).toBeNull();
});

test("Split Enchantment is disabled when its counter is at zero", async () => {
  table.sheet = trained([{ key: "split", name: "Split Enchantment", onCast: { school: "enchantment", slot: true, change: "twin" }, cost: { pool: "breath", amount: 1 }, steps: [] }], 2);
  const { user } = open("phone"), form = await useSpell(user, "Hold Person");
  expect(form.getByRole("checkbox", { name: /Split Enchantment/ })).toBeDisabled();
  expect(form.getByText("Needs 1 · 0 left")).toBeVisible();
});

test.each(["Careful", "Heightened"])("an unassigned %s Spell warns but still sends", async option => {
  table.sheet = targeting();
  const { user } = open("phone"), form = await useSpell(user, "Fireball");
  await user.click(form.getByRole("checkbox", { name: new RegExp(option) }));
  await choose(user, form, "Goblin");
  await type(user, form.getByRole("textbox", { name: "Fire damage" }), "20");
  expect(form.getByText(`${option} Spell: no targets marked.`)).toBeVisible();
  await send(user, form);
  expect((await sentIntent()).rows).toEqual([{ step: 0, target: copy(GOBLIN) }]);
});

const ST_W3_MM: FeatureUse[] = [
  { key: "subtle", name: "Subtle Spell", onCast: { group: "metamagic" }, cost: { pool: "breath", amount: 0 }, steps: [] },
  { key: "distant", name: "Distant Spell", onCast: { group: "metamagic" }, cost: { pool: "breath", amount: 0 }, steps: [] },
  { key: "extended", name: "Extended Spell", onCast: { group: "metamagic" }, cost: { pool: "breath", amount: 0 }, steps: [] },
];

test("two Metamagic options hide the one-option note while Innate Sorcery runs with Sorcery Incarnate, and three still warn", async () => {
  board(undefined, 0, { selfEffect: "Innate Sorcery" });
  table.sheet = trained([...ST_W3_MM, { key: "innate-points", name: "Innate Sorcery", steps: [] }]);
  const { user } = open("phone"), form = await useSpell(user, "Fireball");
  await user.click(form.getByRole("checkbox", { name: /Subtle Spell/ }));
  await user.click(form.getByRole("checkbox", { name: /Distant Spell/ }));
  expect(form.queryByText(/Metamagic option/i)).toBeNull();
  await user.click(form.getByRole("checkbox", { name: /Extended Spell/ }));
  expect(form.getByText(/up to two Metamagic options/i)).toBeVisible();
});

test.each([
  ["without Innate Sorcery running", true, false],
  ["without Sorcery Incarnate", false, true],
])("two Metamagic options still show the one-option note %s", async (_label, hasIncarnate, innateRunning) => {
  if (innateRunning) board(undefined, 0, { selfEffect: "Innate Sorcery" });
  table.sheet = trained(hasIncarnate ? [...ST_W3_MM, { key: "innate-points", name: "Innate Sorcery", steps: [] }] : ST_W3_MM);
  const { user } = open("phone"), form = await useSpell(user, "Fireball");
  await user.click(form.getByRole("checkbox", { name: /Subtle Spell/ }));
  await user.click(form.getByRole("checkbox", { name: /Distant Spell/ }));
  expect(form.getByText(/Normally one Metamagic option/)).toBeVisible();
});
