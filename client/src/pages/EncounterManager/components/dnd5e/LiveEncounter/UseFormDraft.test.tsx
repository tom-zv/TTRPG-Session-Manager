import { act, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { blocks, board, choose, copy, formOf, GOBLIN, mark, open, ORC, PC, pc, socket, spending, table, trained, type, used, useSpell, type User } from "./useFormHarness.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

// What a filled-in form keeps when the board, the sheet or the page changes under it, and what it no longer sends.

const slot = (level: number) => ({ kind: "cast", casting: { kind: "slot", poolId: `slot:${level}` } });

test("a reload brings back both drafts, and the one without an answer is still checked before it goes again", async () => {
  const first = open("phone");
  const cure = await useSpell(first.user, "Cure Wounds");
  await choose(first.user, cure, "Neris");
  await type(first.user, cure.getByRole("textbox", { name: "Healing" }), "11");
  socket().autoAck("encounter:request", () => undefined);
  await first.user.click(cure.getByRole("button", { name: "Apply" }));
  await screen.findByRole("button", { name: "Check saved action" });
  // It cannot be dropped before it was checked. The drawer's own way out sets it aside.
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  await first.user.click(screen.getByRole("button", { name: /^Close/ }));
  await first.user.click(await screen.findByRole("button", { name: "My Sheet" }));
  const armor = await useSpell(first.user, "Oddity");
  await first.user.click(armor.getByRole("button", { name: "Add result" }));
  await type(first.user, armor.getByRole("textbox"), "9");
  first.view.unmount();

  const { user } = open("phone", false);
  expect((await formOf("Oddity")).getByRole("textbox")).toHaveDisplayValue("9");
  await user.click(screen.getByRole("button", { name: /Switch drafts/ }));
  expect(await screen.findByRole("button", { name: "Check saved action" })).toBeVisible();
  // The edited one is still work, so it went aside and was not dropped.
  await user.click(screen.getByRole("button", { name: /Switch drafts/ }));
  expect((await formOf("Oddity")).getByRole("textbox")).toHaveDisplayValue("9");
});

test("another slot leaves every step its own targets, and a removed result hands the choice back to the one that stays", async () => {
  const { user } = open("gm");
  const form = await useSpell(user, "Frost", "gm");
  const [attack, area] = ["Ranged attack", "Dexterity save"].map(name => within(form.getByRole("region", { name })));
  await user.click(attack.getByRole("button", { name: "Choose" }));
  attack.getByRole("checkbox", { name: "Goblin" }).focus();
  await user.keyboard("{Enter}");
  expect(attack.getByRole("button", { name: "Choose" })).toHaveFocus();
  await user.click(mark(form, "Goblin", "Hit"));
  await user.click(area.getByRole("button", { name: "Choose" }));
  await user.click(area.getByRole("checkbox", { name: "Orc" }));
  await user.selectOptions(form.getByRole("combobox", { name: "Pay with" }), form.getByRole("option", { name: /Level 2 slot/ }));
  expect(within(attack.getByRole("group", { name: "Goblin" })).getByRole("button", { name: "Hit" })).toHaveAttribute("aria-pressed", "true");
  expect(attack.queryByRole("group", { name: "Orc" })).toBeNull();
  expect(area.getByRole("group", { name: "Orc" })).toBeVisible();

  await user.click(form.getByRole("button", { name: "Add result" }));
  const added = within(form.getByRole("region", { name: "Added result" }));
  await user.click(added.getByRole("button", { name: "Choose" }));
  await user.click(added.getByRole("checkbox", { name: "Neris Voss" }));
  await user.click(form.getByRole("button", { name: "Remove added result" }));
  expect(attack.getAllByRole("group", { name: /^(Goblin|Orc|Neris Voss)$/ })).toHaveLength(1);
  expect(attack.getByRole("group", { name: "Goblin" })).toBeVisible();
});

test("a spell that changed since is started again, never filled in with the old answers", async () => {
  const first = open("phone");
  const form = await useSpell(first.user, "Cure Wounds");
  await choose(first.user, form, "Neris");
  await type(first.user, form.getByRole("textbox", { name: "Healing" }), "11");
  first.view.unmount();
  table.revision = 2;
  const { user } = open("phone", false);
  expect(await screen.findByText("This spell changed since this was filled in.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Start again" }));
  const again = await formOf("Cure Wounds");
  await waitFor(() => expect(again.getByRole("textbox", { name: "Healing" })).toHaveDisplayValue(""));
});

test("a slot spent elsewhere is said where it is paid, and no other one takes its place", async () => {
  const first = open("phone");
  const form = await useSpell(first.user, "Cure Wounds");
  await choose(first.user, form, "Neris");
  await type(first.user, form.getByRole("textbox", { name: "Healing" }), "11");
  first.view.unmount();
  table.sheet = spending({ "slot:1": 4 });
  const { user } = open("phone", false);
  const again = await formOf("Cure Wounds");
  expect(again.getByRole("combobox", { name: "Pay with" })).toHaveDisplayValue(/^Level 1 slot · 0 left/);
  expect(again.getAllByRole("alert").length).toBeGreaterThan(0);
  expect(again.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.selectOptions(again.getByRole("combobox", { name: "Pay with" }), again.getByRole("option", { name: /Level 2 slot/ }));
  await user.click(again.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { payment: slot(2), totals: [{ amount: 11 }] } }]));
});

test("a later step whose spell ended is not taken by a new cast of the same spell", async () => {
  board("Moonfire", 0, { turn: ORC });
  const first = open("phone", false);
  await first.user.click(await screen.findByRole("button", { name: "Start of its turn" }));
  await type(first.user, (await formOf("Moonfire")).getByRole("textbox", { name: "Radiant damage" }), "12");
  first.view.unmount();
  board("Moonfire", 0, { turn: ORC, nextId: 5 });
  open("phone", false);
  expect(await screen.findByText("This is no longer active.")).toBeVisible();
  for (const send of screen.queryAllByRole("button", { name: "Send to GM" })) expect(send).toBeDisabled();
});

test("a use sent here from a sheet keeps its slot without a keystroke", async () => {
  const first = open("gm", true, "Cure Wounds");
  const before = await formOf("Cure Wounds");
  expect(before.getByRole("combobox", { name: "Pay with" })).toHaveDisplayValue(/^Level 1 slot/);
  first.view.unmount();
  table.sheet = spending({ "slot:1": 4 });
  open("gm");
  const form = await formOf("Cure Wounds");
  expect(form.getByRole("combobox", { name: "Pay with" })).toHaveDisplayValue(/^Level 1 slot · 0 left/);
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("each ray against a conditional defense takes its own final amount", async () => {
  table.ruled = [GOBLIN];
  const { user } = open("gm");
  const form = await useSpell(user, "Scorching Ray", "gm");
  await choose(user, form, "Goblin");
  await user.click(mark(form, "Goblin 1", "Miss"));
  for (const ray of ["Goblin 2", "Goblin 3"]) {
    await user.click(mark(form, ray, "Hit"));
    await type(user, form.getByRole("textbox", { name: `Fire damage for ${ray}` }), "8");
  }
  await type(user, await form.findByRole("textbox", { name: "Final damage for Goblin 2" }), "4");
  await type(user, await form.findByRole("textbox", { name: "Final damage for Goblin 3" }), "8");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { rows: [{ outcome: "resisted" }, { finalDamage: 4 }, { finalDamage: 8 }] } }]));
});

test("a revival that becomes something else lets go of the Grave, also while another result is open", async () => {
  board(undefined, 0, { buried: [ORC] });
  const { user } = open("gm");
  const form = await useSpell(user, "Oddity", "gm");
  await user.click(form.getByRole("button", { name: "Add result" }));
  await user.selectOptions(form.getByRole("combobox", { name: "Kind of added result" }), "life");
  await user.selectOptions(form.getByRole("combobox", { name: "What becomes of them" }), "alive");
  await choose(user, form, "Orc", "Goblin");
  await user.click(form.getByRole("button", { name: "Add result" }));
  const [first] = form.getAllByRole("region", { name: /^Added result/ });
  await user.selectOptions(within(first).getByRole("combobox", { name: "Kind of added result 1" }), "damage");
  expect(within(first).queryByText("Orc")).toBeNull();
  expect(within(first).getByText("Goblin")).toBeVisible();
  expect(screen.queryByText("A target left play.")).toBeNull();
});

test("an effect that was to end and changed is asked about again, and the caster ends only one of several", async () => {
  board(undefined, 0, { conditions: ["poisoned"] });
  const first = open("phone");
  await choose(first.user, await useSpell(first.user, "Mending"), "Neris");
  first.view.unmount();
  // That one is over. What is there now came later.
  board(undefined, 0, { conditions: ["blinded", "poisoned"], nextId: 5 });
  const { user } = open("phone", false);
  const form = await formOf("Mending");
  expect(await form.findByText(/What this was to end has changed/)).toBeVisible();
  expect(form.getByRole("button", { name: /^(Apply|Send to GM)$/ })).toBeDisabled();
  await user.click(form.getByRole("button", { name: "Choose again" }));
  expect(form.getByText("Nothing is chosen to end.")).toBeVisible();
  await user.click(form.getByRole("radio", { name: "End Blinded" }));
  await user.click(form.getByRole("radio", { name: "End Poisoned" }));
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send", intent: { rows: [{ results: [{ ends: [{}] }] }] } }]));
});

test("what a miss takes away is neither read nor sent, and is there again after a hit", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Frost");
  // A player's first list is open from the start.
  await user.click(form.getByRole("checkbox", { name: "Goblin" }));
  await user.click(mark(form, "Goblin", "Hit"));
  await type(user, form.getByRole("textbox", { name: "Piercing damage for Goblin" }), "2d");
  expect(form.getByText("Use whole numbers for the amounts.")).toBeVisible();
  await user.click(mark(form, "Goblin", "Miss"));
  expect(form.queryByText("Use whole numbers for the amounts.")).toBeNull();
  await user.click(mark(form, "Goblin", "Hit"));
  expect(form.getByRole("textbox", { name: "Piercing damage for Goblin" })).toHaveDisplayValue("2d");
  await user.click(mark(form, "Goblin", "Miss"));
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send" }]));
  expect(table.commands[0]).toHaveProperty("intent.rows", [{ step: 0, target: copy(GOBLIN), outcome: "resisted" }]);
});

test("added damage against a conditional defense takes a final amount, and a new amount asks for a new ruling", async () => {
  table.ruled = [GOBLIN];
  const { user } = open("gm");
  const form = await useSpell(user, "Oddity", "gm");
  await user.click(form.getByRole("button", { name: "Add result" }));
  await choose(user, form, "Goblin");
  await user.selectOptions(form.getByRole("combobox", { name: "Added damage type" }), "Fire");
  const amount = form.getByRole("textbox", { name: "Added damage" });
  await type(user, amount, "12");
  const final = () => form.findByRole("textbox", { name: "Final added damage for Goblin" });
  await type(user, await final(), "6");
  expect(form.getByText("6 damage · final")).toBeVisible();
  await type(user, amount, "0");
  expect(await final()).toHaveDisplayValue("");
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await type(user, await final(), "60");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { added: [{ amount: 120, finalDamage: 60 }] } }]));
});

test("a condition of the spell itself is there by default, and its later part is a choice", async () => {
  const { user } = open("gm");
  const form = await useSpell(user, "Slumber", "gm");
  await choose(user, form, "Goblin");
  await user.click(mark(form, "Goblin", "Failed"));
  expect(form.getByRole("combobox", { name: "Effect" })).toHaveDisplayValue("Slumber");
  expect(form.getByRole("group", { name: "Goblin" })).toHaveTextContent("Incapacitated");
  await user.selectOptions(form.getByRole("combobox", { name: "Effect" }), "Asleep");
  expect(form.getByRole("group", { name: "Goblin" })).toHaveTextContent("Unconscious");
  await user.selectOptions(form.getByRole("combobox", { name: "Effect" }), "Slumber");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { effect: { kind: "own", variant: null } } }]));
});

test("darts that are answered differently have lines of their own", async () => {
  const { user } = open("gm");
  const form = await useSpell(user, "Darts", "gm");
  await choose(user, form, "Goblin");
  expect(form.getByText("Goblin × 3")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Adjust Goblin" }));
  await user.click(form.getByRole("checkbox", { name: "Force damage applies" }));
  // One more of the same is like the others, and one that a higher slot adds is not.
  await user.click(form.getByRole("button", { name: "One more on Goblin" }));
  await user.click(form.getByRole("button", { name: "One fewer on Goblin" }));
  await user.selectOptions(form.getByRole("combobox", { name: "Pay with" }), form.getByRole("option", { name: /Level 3 slot/ }));
  const line = (name: string) => within(form.getByRole("group", { name }));
  expect(line("Goblin 1").getByText("Goblin 1 × 3")).toBeVisible();
  expect(line("Goblin 2").getByText("Goblin 2 × 2")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Adjust Goblin 2" }));
  expect(line("Goblin 1").getByRole("checkbox", { name: "Force damage applies" })).not.toBeChecked();
  expect(line("Goblin 2").getByRole("checkbox", { name: "Force damage applies" })).toBeChecked();
});

test("the GM brings back somebody from the Grave, who is offered for nothing else", async () => {
  board(undefined, 0, { buried: [ORC] });
  const { user } = open("gm");
  const form = await useSpell(user, "Recall", "gm");
  await choose(user, form, "Goblin");
  expect(form.getByText("Goblin is not dead.")).toBeVisible();
  await user.click(form.getByRole("button", { name: "Choose" }));
  await user.click(form.getByRole("checkbox", { name: "Goblin" }));
  await user.click(form.getByRole("checkbox", { name: "Orc · Grave" }));
  await user.click(form.getByRole("button", { name: "Add result" }));
  await user.click(form.getAllByRole("button", { name: "Choose" }).at(-1)!);
  expect(form.queryByRole("checkbox", { name: /Orc/ })).toBeNull();
  await user.click(form.getByRole("button", { name: "Remove added result" }));
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { actor: copy(PC), rows: [{ target: copy(ORC) }], added: [] } }]));
});

test("a lost connection gives an unsent use back as it was, and sends nothing", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await choose(user, form, "Neris");
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11");
  act(() => socket().serverDisconnect());
  expect(await screen.findByText(/Your unsent action comes back/)).toBeInTheDocument();
  act(() => socket().serverConnect());
  const again = await formOf("Cure Wounds");
  expect(again.getByRole("textbox", { name: "Healing" })).toHaveDisplayValue("11");
  expect(screen.queryByText(/Your unsent action comes back/)).toBeNull();
  expect(used()).toEqual([]);
  await user.click(again.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { rows: [{ target: copy(PC) }], totals: [{ amount: 11 }] } }]));
});

test("a lost connection gives back a use that was set aside, and names the other action it canceled", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11");
  await user.click(screen.getByRole("button", { name: /^Close/ }));
  await user.click(await screen.findByRole("checkbox", { name: "Select Orc" }));
  await user.click(await screen.findByRole("button", { name: /^Heal/ }));
  act(() => socket().serverDisconnect());
  expect(await screen.findByText(/Your unsent action comes back/)).toBeInTheDocument();
  act(() => socket().serverConnect());
  expect(await screen.findByText("Your other unsent action was canceled when the connection was lost.")).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: /^Resume Use/ }));
  expect((await formOf("Cure Wounds")).getByRole("textbox", { name: "Healing" })).toHaveDisplayValue("11");
  expect(used()).toEqual([]);
});

test("a lost connection gives nothing back to a player who no longer controls the caster", async () => {
  const { user } = open("phone");
  const form = await useSpell(user, "Cure Wounds");
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11");
  act(() => socket().serverDisconnect());
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...pc, controllerRevision: 3, controllerUserIds: [] }, ...blocks.slice(1)] })));
  act(() => { socket().serverConnect(); socket().serverEmit("encounter:templateUpdated", { templateId: pc.templateId }); });
  expect(await screen.findByText("You no longer control a combatant here. Your unsent action was canceled.")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Cure Wounds" })).toBeNull();
  expect(used()).toEqual([]);
});

test("two damage results with the same types ask for one type", async () => {
  const { user } = open("gm");
  const form = await useSpell(user, "Chaos", "gm");
  await choose(user, form, "Goblin");
  await user.click(mark(form, "Goblin", "Hit"));
  await user.selectOptions(form.getByRole("combobox", { name: /Damage type/ }), "cold");
  const [first, second] = form.getAllByRole("textbox", { name: /damage/i });
  await type(user, first, "9");
  await type(user, second, "4");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { rows: [{ results: [{ amount: 9, damageType: "cold" }, { amount: 4, damageType: "cold" }] }] } }]));
});

async function useOnRow(user: User, name: string) {
  await user.click((await screen.findAllByRole("button", { name: new RegExp(name) })).find(row => row.hasAttribute("aria-pressed"))!);
  await user.click(within(await screen.findByRole("group", { name: `Actions for ${name}` })).getByRole("button", { name: "Use" }));
  await user.click(await screen.findByRole("button", { name: /^Cure Wounds/ }));
  return formOf("Cure Wounds");
}

test("Use on the caster's own row starts with nobody, and the caster can still be chosen", async () => {
  const { user } = open("phone", false);
  const form = await useOnRow(user, "Neris Voss");
  expect(form.getByText("0 of 1")).toBeVisible();
  await choose(user, form, "Neris");
  await type(user, form.getByRole("textbox", { name: "Healing" }), "11");
  await user.click(form.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(used()).toMatchObject([{ intent: { rows: [{ target: copy(PC) }] } }]));
});

test("with two characters, Use on the row of one starts with that one, also on the other's turn", async () => {
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: blocks.map(row => row.templateId === copy(GOBLIN).templateId ? { ...row, role: "pc", controllerUserIds: pc.controllerUserIds } : row) })));
  board(undefined, 0, { turn: GOBLIN });
  const { user } = open("phone", false);
  const form = await useOnRow(user, "Neris Voss");
  expect(form.getByText("Neris Voss · Level 1")).toBeVisible();
});

test("Use on another creature's row starts with that creature", async () => {
  const { user } = open("phone", false);
  const form = await useOnRow(user, "Goblin");
  expect(form.getByText("1 of 1")).toBeVisible();
  expect(form.getByText("Goblin")).toBeVisible();
});

test("an extra that is gone or changed takes only answers from itself on, and the draft says so", async () => {
  const wards = (names: string[]) => names.map((name): FeatureUse => ({ key: name.toLowerCase(), name, with: "stand", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: "byHand" }] }] }));
  const stand: FeatureUse = { key: "stand", name: "Stand", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }] }] };
  // The use and each extra are of a feature and an option of their own, as in the books.
  const held = (names: string[], revision = 1) => {
    const base = trained([stand]), [feature] = base.build.features;
    return { ...base, build: { ...base.build, features: [feature, ...names.map(name => ({ ...feature, id: name as never, name, source: { name, catalogId: name.length + 100 } }))] },
      featureCatalog: { ...base.featureCatalog, ...Object.fromEntries(names.map(name => [name.length + 100, { kind: "classFeature", origin: "homebrew", revision, uses: wards([name]) }])) } } as typeof base;
  };
  table.sheet = held(["Oak", "Birch"]);
  const first = open("phone"), form = await useSpell(first.user, "Stand");
  await type(first.user, form.getByRole("textbox", { name: "Healing" }), "3");
  for (const [name, amount] of [["Oak", "5"], ["Birch", "8"]]) {
    await first.user.click(form.getByRole("checkbox", { name: `With ${name}` }));
    await type(first.user, within(form.getByRole("region", { name })).getByRole("textbox"), amount);
  }
  first.view.unmount();
  table.sheet = held(["Birch"]);
  const second = open("phone", false), less = await formOf("Stand");
  expect(less.getByText("What goes with this changed since it was filled in. Check it again.")).toBeVisible();
  expect(less.getAllByRole("textbox").map(field => (field as HTMLInputElement).value)).toEqual(["3", ""]);
  await type(second.user, within(less.getByRole("region", { name: "Birch" })).getByRole("textbox"), "8");
  expect(less.queryByText(/changed since/)).toBeNull();
  second.view.unmount();
  table.sheet = held(["Birch"], 2);
  open("phone", false);
  const again = await formOf("Stand");
  expect(again.getByText(/changed since/)).toBeVisible();
  expect(again.getByRole("checkbox", { name: "With Birch" })).toBeChecked();
  expect(again.getAllByRole("textbox").map(field => (field as HTMLInputElement).value)).toEqual(["3", ""]);
});

test("an untouched form with something ticked by itself still notices that its feature changed", async () => {
  const lies = { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } } satisfies Partial<FeatureUse>;
  const held = trained([{ key: "rage", name: "Fury", ...lies }, { key: "mindless", name: "Mindless", with: "rage", always: true, ...lies }]);
  table.sheet = held;
  const { user } = open("phone");
  const form = await useSpell(user, "Fury");
  expect(form.getByRole("checkbox", { name: "With Mindless" })).toBeChecked();
  table.sheet = { ...held, featureCatalog: { 90: { ...held.featureCatalog![90], revision: 4 } } } as typeof held;
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  expect(await screen.findByText("This feature changed since this was filled in.")).toBeVisible();
});
