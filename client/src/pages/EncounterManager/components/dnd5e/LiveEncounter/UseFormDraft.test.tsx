import { screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { board, choose, copy, formOf, GOBLIN, mark, open, ORC, PC, socket, spending, table, type, used, useSpell } from "./useFormHarness.js";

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

test("a lost earlier cast is followed by another one only when that one is named and confirmed", async () => {
  board("Moonfire");
  const first = open("phone");
  const before = await useSpell(first.user, "Moonfire");
  // Nothing is typed. What is shown counts from here on.
  await first.user.selectOptions(before.getByRole("combobox", { name: "Pay with" }), "Continue an earlier cast");
  first.view.unmount();
  board("Moonfire", 0, { nextId: 5 });
  const { user } = open("phone", false);
  const form = await formOf("Moonfire");
  await choose(user, form, "Orc");
  await type(user, form.getByRole("textbox", { name: "Radiant damage" }), "12");
  expect(form.getByRole("button", { name: "Send to GM" })).toBeDisabled();
  await user.click(form.getByRole("button", { name: "Go on with Moonfire on Orc" }));
  await user.click(form.getByRole("button", { name: "Send to GM" }));
  await waitFor(() => expect(table.commands).toMatchObject([{ kind: "send", intent: { payment: { kind: "continues", applicationId: 5 } } }]));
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
  await user.click(form.getByRole("radio", { name: "End blinded" }));
  await user.click(form.getByRole("radio", { name: "End poisoned" }));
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
  await waitFor(() => expect(used()).toMatchObject([{ intent: { effect: { kind: "spell", variant: null } } }]));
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
