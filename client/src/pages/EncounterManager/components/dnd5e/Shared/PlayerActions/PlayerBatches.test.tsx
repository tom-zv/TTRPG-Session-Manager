import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { turnLabel } from "src/test/turnLabel.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { PlayerEncounter } from "../../../PlayerEncounter.js";
import { useSecondPress } from "./PlayerDraftParts.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const player = testUser({ id: 2, isGm: false });
const campaign = testCampaign();
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "",
  difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const run = "00000000-0000-4000-8000-000000000001";
const seren = { ...boundNeris.entity, name: "Seren", controllerRevision: 0, controllerUserIds: [player.id] };
const hale = { ...seren, templateId: 204, name: "Hale", role: "npc" };
const orin = { ...seren, templateId: 206, name: "Orin", controllerUserIds: [] as number[] };
const outrider = { ...orin, templateId: 202, role: "creature", name: "Outrider" };
const lurker = { ...outrider, templateId: 205, name: "Lurker" };
const SEREN = 3, FIRST = 4, SECOND = 5, HALE = 6, ORIN = 8, LURKER = 9;
/** The board lists Seren, Hale, Orin, the two Outriders, then the Lurker, whose turn it is. */
const order = [SEREN, HALE, ORIN, FIRST, SECOND, LURKER];
const socket = () => fakeSocket("/encounter");

type Template = Omit<typeof seren, "role"> & { role: string };
let templates: Template[];
let snapshot: DnD5eEncounterState;
let defenses: { kind: string; damageType: string; conditionNote?: string }[];
let defensesOf: Record<number, typeof defenses>;
let known: number[];
let held: Promise<void> | undefined;
const holdReads = () => {
  let release!: () => void;
  held = new Promise<void>(resolve => { release = () => { held = undefined; resolve(); }; });
  return release;
};
const patch = (id: number, values: Partial<ReturnType<typeof entity>>) => {
  snapshot = { ...snapshot, entityStates: snapshot.entityStates.map(member => member.instanceId === id ? { ...member, ...values } : member) };
};

beforeEach(() => {
  installLayoutApis();
  held = undefined;
  defenses = [];
  defensesOf = {};
  known = [SEREN];
  templates = [seren, hale, orin, outrider, lurker] as Template[];
  snapshot = state(3, {
    id: encounter.id, version: 41, currentTurn: 5, initiativeOrder: order, nextInstanceId: 10,
    settings: resolveEncounterSettings({ visibility: { monsterHp: "status" } }),
    entityStates: [
      entity({ instanceId: SEREN, templateId: seren.templateId, maxHp: 30, currentHp: 24 }),
      entity({ instanceId: HALE, templateId: hale.templateId, maxHp: 20, currentHp: 20 }),
      entity({ instanceId: ORIN, templateId: orin.templateId, maxHp: 42, currentHp: 32 }),
      ...[FIRST, SECOND].map(instanceId => entity({ instanceId, templateId: outrider.templateId, maxHp: 20, currentHp: 20,
        displayName: "Outrider", displayNameSource: "explicit" })),
      entity({ instanceId: LURKER, templateId: lurker.templateId, maxHp: 50, currentHp: 50 }),
    ],
  });
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: snapshot.phase, runId: run, entries: [], nextCursor: null,
    })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: templates })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [seren] })),
    http.get(`/api/dnd5e/entities/${seren.templateId}/pc-sheet`, () => json(boundNeris)),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/encounters/7/damage-preview", async ({ request }) => {
      await held;
      const query = new URL(request.url).searchParams;
      const source = query.get("sourceId");
      const member = (instanceId: number) => ({
        instanceId, templateId: snapshot.entityStates.find(candidate => candidate.instanceId === instanceId)!.templateId,
      });
      return json({
        encounterId: 7, version: snapshot.version, runId: run, source: source === "none" ? null : member(Number(source)),
        recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => ({
          recipient: member(targetId),
          facts: known.includes(targetId) ? { targetId, status: "known", defenses: defensesOf[targetId] ?? defenses } : { targetId, status: "settled" },
        })),
      });
    }),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
});
afterEach(() => {
  vi.useRealTimers();
  resetFakeSockets();
});

type User = ReturnType<typeof userEvent.setup>;
async function board(phone = false) {
  installMatchMedia(phone ? 390 : 1440, { pointer: phone ? "coarse" : "fine" });
  renderWithProviders(<KeyboardShortcutsProvider><PlayerEncounter /></KeyboardShortcutsProvider>,
    { user: player, campaigns: [campaign], route: "/encounter-manager/1" });
  await screen.findByText(turnLabel(/^(Your|Current) turn$/), undefined, { timeout: 4000 });
  return userEvent.setup();
}
const row = (id: number) => document.querySelector<HTMLElement>(`[data-roster-member="${id}"]`)!;
const boardButton = (name: string | RegExp) => screen.getByRole("button", { name });
const button = (name: string | RegExp) => within(screen.getByRole("form")).getByRole("button", { name });
const bar = () => within(screen.getByRole("group", { name: "Board selection" }));
const chosen = () => order.filter(id => row(id)?.querySelector('[role="checkbox"][aria-checked="true"]'));
const amount = () => screen.getByRole("textbox", { name: /^Amount( agreed at the table)?$/ });
const applyButton = () => button(/^Apply/);
const sent = () => socket().emitsOf("encounter:request").map(([request]) => request as { requestId: string; baseVersion: number; requestedEvents: { type: string; values: Record<string, unknown> }[] });
const last = () => sent().at(-1)?.requestedEvents;
const deliver = (...events: object[]) => {
  snapshot = { ...snapshot, version: snapshot.version + 1 };
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${snapshot.version}`, version: snapshot.version, createdAt: encounter.createdAt, appliedEvents: events,
  }));
};
const hurt = (targetId: number, by = 1) => ({ type: "damage", values: { targetId, amount: by, source: { kind: "unknown" } } });
const hide = (targetId: number, hidden = true) => ({ type: "setHidden", values: { targetId, hidden } });
const nextTurn = { type: "nextTurn", values: {} };
const apply = async (user: User) => {
  const submit = await waitFor(() => {
    const current = applyButton();
    expect(current).toBeEnabled();
    return current;
  });
  await user.click(submit);
};
/** Selects the first with the button in their panel and the rest by pressing their rows. */
async function pick(user: User, ...ids: number[]) {
  await user.click(row(ids[0]));
  await user.click(await screen.findByRole("button", { name: "Select" }));
  for (const id of ids.slice(1)) await user.click(row(id));
}
async function open(user: User, action: "Damage" | "Heal", ...ids: number[]) {
  await pick(user, ...ids);
  await user.click(bar().getByRole("button", { name: action }));
}
/** The nth row of the adjustment. They stand in the order they were chosen. */
const portion = (nth: number, value: string) => within(screen.getAllByRole("group", { name: /^(Share|Healing) for/ })[nth]).getByRole("button", { name: value });
const recipients = () => (last()![0].values.recipients as { recipient: { instanceId: number }; share: string; settledAmount?: number }[])
  .map(({ recipient, share, settledAmount }) => [recipient.instanceId, share, settledAmount]);
/** A send whose answer never comes, on a connection that stays up. */
const loseReply = () => {
  let answer!: (error: Error) => void;
  vi.spyOn(socket(), "timeout").mockReturnValueOnce({
    emit: (event, ...args) => {
      answer = args.pop() as typeof answer;
      return socket().emit(event, ...args);
    },
  });
  return () => act(async () => answer(new Error("operation has timed out")));
};
const phones = [true, false];

test.each(phones)("1558 · Select and row presses choose three, and 12 with Orin on Half and one of two equal Outriders on Zero is one hit by ID (phone %s)", async phone => {
  const user = await board(phone);
  await pick(user, ORIN, FIRST, SECOND);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(chosen()).toEqual([ORIN, FIRST, SECOND]);
  await user.click(bar().getByRole("button", { name: "Damage" }));
  await waitFor(() => expect(amount()).toHaveFocus());
  await user.keyboard("12");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(portion(0, "Half"));
  await user.click(portion(2, "Zero"));
  expect(screen.getByRole("form")).toHaveTextContent(/OrinHP 32 → 26/);
  // The Outriders' HP is not this player's to read, so their rows say only what is dealt.
  expect(screen.getByRole("form")).not.toHaveTextContent(/20 → /);
  await user.click(button("Done"));
  expect(applyButton()).toHaveTextContent("Apply to 2 targets");
  expect(sent()).toHaveLength(0);
  await apply(user);
  expect(sent()).toHaveLength(1);
  expect(last()).toMatchObject([{ type: "reviewDamage", values: { mode: "settled", actionSource: { kind: "unknown" } } }]);
  expect(recipients()).toEqual([[ORIN, "half", 6], [FIRST, "full", 12], [SECOND, "zero", 0]]);
});

test.each(phones)("a held and an open batch keep amount, split and source while a hit, a GM's edit and a turn land, and each is sent once (phone %s)", async phone => {
  const user = await board(phone);
  await open(user, "Damage", SEREN, ORIN, FIRST);
  await user.keyboard("12");
  await user.click(button("Add source"));
  await user.click(screen.getByRole("option", { name: "Hale Companion" }));
  fireEvent.change(await screen.findByLabelText("Table amount for Outrider"), { target: { value: "9" } });
  await user.click(button("Adjust damage by target"));
  // Seren's rules are known, so half of the roll is worked out; Orin's amount is agreed at the table.
  await user.click(portion(0, "Half"));
  await user.click(button("Done"));
  fireEvent.change(screen.getByLabelText("Table amount for Orin"), { target: { value: "6" } });
  await user.keyboard("{Escape}");
  expect(boardButton("Resume Damage · 3 targets")).toBeVisible();

  deliver(hurt(ORIN, 5));
  deliver({ type: "setCurrentHp", values: { targetId: SEREN, hp: 20 } });
  deliver(nextTurn);
  // A turn ends what was only highlighted, never what was being worked on.
  expect(chosen()).toEqual([]);
  expect(screen.queryByRole("group", { name: "Board selection" })).toBeNull();
  await user.click(boardButton("Resume Damage · 3 targets"));
  expect(amount()).toHaveValue("12");
  expect(amount()).toHaveFocus();
  expect(screen.getByText("Turn changed · Seren’s turn")).toBeVisible();
  expect(button("From Hale")).toBeVisible();
  // Another hit while it is open: the defenses are read again before anything can be sent.
  const release = holdReads();
  deliver(hurt(FIRST, 2));
  await screen.findByText("Checking defenses…");
  expect(applyButton()).toBeDisabled();
  await act(async () => release());
  expect(await screen.findByText("Seren · 20 → 14 HP")).toBeVisible();
  expect(applyButton()).toHaveTextContent("Apply to 3 targets · Hale");
  await apply(user);
  expect(last()).toMatchObject([{ values: { expression: "12", actionSource: { kind: "combatant", instanceId: HALE } } }]);
  expect(recipients()).toEqual([[SEREN, "half", undefined], [ORIN, "full", 6], [FIRST, "full", 9]]);
  expect(sent()).toHaveLength(1);
});

test.each(phones)("a held heal is sent once after the board moved, and an exact HP asks for a look first (phone %s)", async phone => {
  const user = await board(phone);
  await open(user, "Heal", SEREN, ORIN);
  await user.keyboard("8");
  await user.keyboard("{Escape}");
  deliver(hurt(ORIN, 5));
  await user.click(boardButton("Resume Heal · 2 targets"));
  // Healing is an amount for the board as it is. Orin's new balance is what it is shown on.
  expect(screen.getByText("Orin · 27 → 35 HP")).toBeVisible();
  await apply(user);
  expect(last()).toEqual([SEREN, ORIN].map(targetId => ({ type: "heal", values: { targetId, amount: 8, source: { kind: "unknown" } } })));
  expect(sent()).toHaveLength(1);

  await user.click(row(SEREN));
  if (!screen.queryByRole("button", { name: "Set HP" })) await user.click(row(SEREN));
  await user.click(await screen.findByRole("button", { name: "Set HP" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Current HP" }), { target: { value: "11" } });
  await user.keyboard("{Escape}");
  deliver(hurt(SEREN, 1));
  await user.click(boardButton("Resume Set current HP · Seren"));
  expect(screen.getByRole("textbox", { name: "Current HP" })).toHaveValue("11");
  expect(applyButton()).toBeDisabled();
  await user.click(button("Use current board"));
  expect(document.body).not.toHaveFocus();
  await apply(user);
  expect(last()).toMatchObject([{ type: "setCurrentHp", values: { targetId: SEREN, hp: 11 } }]);
});

test.each(phones)("a target hidden from a waiting action leaves no name, number or attribute, and a return chooses nobody (phone %s)", async phone => {
  const user = await board(phone);
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await user.click(button("Adjust damage by target"));
  await user.click(portion(0, "Half"));
  await user.click(button("Done"));
  await user.keyboard("{Escape}");
  deliver(hide(ORIN));
  const nothing = () => expect(document.body.outerHTML).not.toMatch(/Orin|data-[a-z-]+="8"|32 → |26 HP/);
  await waitFor(nothing);
  await user.click(boardButton("Resume Damage · 2 targets"));
  expect(amount()).toHaveValue("12");
  nothing();
  expect(applyButton()).toBeDisabled();
  expect(screen.getByText("Unavailable target")).toBeVisible();
  // Shown again: the place stays empty, and only removing it lets the hit go on.
  deliver(hide(ORIN, false));
  expect(screen.getByText("Unavailable target")).toBeVisible();
  expect(applyButton()).toBeDisabled();
  button("Remove unavailable target").focus();
  await user.keyboard("{Enter}");
  expect(screen.queryByText("Unavailable target")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(amount()));
  await apply(user);
  expect(recipients()).toEqual([[FIRST, "full", 12]]);
});

test("Back restores the other shares but a returning target starts without its old amount", async () => {
  const user = await board();
  await open(user, "Damage", ORIN, FIRST, LURKER);
  await user.keyboard("12");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(portion(0, "Half"));
  await user.click(portion(2, "Zero"));
  fireEvent.change(screen.getByLabelText("Amount for Outrider"), { target: { value: "7" } });
  await user.click(button("Done"));
  await user.click(button("Adjust damage by target"));
  await user.click(portion(0, "Full"));
  deliver(hide(FIRST));
  await screen.findByRole("button", { name: "Remove unavailable target" });
  deliver(hide(FIRST, false));
  await user.click(button("Remove unavailable target"));
  await user.click(button("Back"));
  await user.click(row(FIRST));
  await apply(user);
  expect(recipients()).toEqual([[ORIN, "half", 6], [LURKER, "zero", 0], [FIRST, "full", 12]]);
});

test("two of one name leave two places that differ only by order, and who is left is who stayed", async () => {
  const user = await board();
  await open(user, "Heal", FIRST, SECOND, ORIN);
  await user.keyboard("5");
  deliver(hide(FIRST), hide(ORIN));
  const places = await screen.findAllByRole("button", { name: "Remove unavailable target" });
  expect(places).toHaveLength(2);
  expect(places[0].parentElement!.outerHTML).toBe(places[1].parentElement!.outerHTML);
  await user.click(places[0]);
  expect(document.body).not.toHaveFocus();
  expect(applyButton()).toBeDisabled();
  await user.click(button("Remove unavailable target"));
  await apply(user);
  expect(last()).toEqual([{ type: "heal", values: { targetId: SECOND, amount: 5, source: { kind: "unknown" } } }]);
});

test("healing rows say the same for a full and a hurt target, and Skip on one of two equal names leaves out that one", async () => {
  // Both read “Healthy”. That one of them is at full HP is not this player's to learn.
  patch(SECOND, { currentHp: 13 });
  const user = await board(true);
  await open(user, "Heal", FIRST, SECOND);
  await user.keyboard("5");
  expect(screen.getByRole("form")).not.toHaveTextContent(/No change|overhealing|→/);
  await user.click(button("Choose who receives healing"));
  const rows = screen.getAllByRole("group", { name: "Healing for Outrider" }).map(group => group.parentElement!.outerHTML);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toBe(rows[1]);
  expect(rows[0]).toContain("5 healing");
  for (const nth of [0, 1]) {
    await user.click(portion(nth, "Skip"));
    expect(portion(nth, "Skip")).toHaveAttribute("aria-pressed", "true");
  }
  await user.click(button("Done"));
  expect(applyButton()).toBeDisabled();
  await user.click(button("Choose who receives healing"));
  await user.click(portion(1, "Include"));
  await user.click(button("Done"));
  expect(applyButton()).toHaveTextContent("Apply to 1 target");
  await apply(user);
  expect(last()).toEqual([{ type: "heal", values: { targetId: SECOND, amount: 5, source: { kind: "unknown" } } }]);
});

test("a full PC can be skipped like any other, and shows its overhealing", async () => {
  patch(ORIN, { currentHp: 42 });
  const user = await board();
  await open(user, "Heal", ORIN, SEREN);
  await user.keyboard("8");
  await user.click(button("Choose who receives healing"));
  expect(screen.getByRole("form")).toHaveTextContent("OrinHP 42 → 42 · 8 overhealing");
  expect(screen.getByRole("form")).toHaveTextContent("SerenHP 24 → 30 · 2 overhealing");
  await user.click(portion(1, "Skip"));
  await user.click(button("Back"));
  // Back gives up what was changed since the view was opened.
  expect(applyButton()).toHaveTextContent("Apply to 2 targets");
});

test("two characters of one name are each a source of their own", async () => {
  templates[1] = { ...hale, name: "Seren" };
  const user = await board();
  await open(user, "Damage", FIRST);
  await user.keyboard("4");
  await user.click(button("Add source"));
  expect(within(screen.getByRole("listbox")).getAllByRole("option").map(option => option.textContent)).toEqual(["—No source", "Seren PC", "Seren Companion"]);
  await user.click(screen.getByRole("option", { name: "Seren Companion" }));
  await apply(user);
  expect(last()).toMatchObject([{ values: { actionSource: { kind: "combatant", instanceId: HALE } } }]);
});

// The drawer and pane share draft recovery. Exercise each host and each payload once.
test.each([["Damage", true], ["Heal", false]] as const)(
  "a %s for two without an answer reads the board and sends nothing again, also with another action waiting (phone %s)", async (action, phone) => {
    const user = await board(phone);
    await open(user, "Heal", SEREN, ORIN);
    await user.keyboard("3");
    await user.keyboard("{Escape}");
    await user.click(bar().getByRole("button", { name: action }));
    await user.keyboard("7");
    // Orin's amount is agreed at the table.
    if (action === "Damage") fireEvent.change(await screen.findByLabelText("Table amount for Orin"), { target: { value: "7" } });
    const answer = loseReply();
    const joins = socket().emitsOf("encounter:join").length;
    await apply(user);
    await answer();
    await screen.findByRole("button", { name: "Review again" });
    expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
    expect(sent()).toHaveLength(1);
    // Both are still there, and trading places decides nothing.
    await user.click(button("Heal · 2 targetsSwitch drafts"));
    expect(amount()).toHaveValue("3");
    await user.click(button(`${action} · 2 targetsSwitch drafts`));
    expect(amount()).toHaveValue("7");
    expect(applyButton()).toBeDisabled();
    // Without control only the one that may have applied is kept, to be checked.
    templates = templates.map(template => ({ ...template, controllerUserIds: [], controllerRevision: 1 }));
    act(() => {
      for (const { templateId } of [seren, hale]) socket().serverEmit("encounter:templateUpdated", { templateId });
    });
    await waitFor(() => expect(screen.queryByText("Heal · 2 targets")).toBeNull());
    expect(await screen.findByText(/Your unsent action was canceled/)).toBeVisible();
    expect(sent()).toHaveLength(1);
  });

test("a phone keeps the hit that Apply could not send when the missed ping leads to a reconnect", async () => {
  const user = await board(true);
  await open(user, "Damage", FIRST);
  await user.keyboard("5");
  let expired = true;
  Object.assign(socket().io, { engine: { _hasPingExpired: () => expired } });
  await apply(user);
  act(() => socket().serverDisconnect("ping timeout"));
  expired = false;
  act(() => socket().serverConnect());
  expect(await screen.findByText("Not sent. The connection was down. Your draft is kept.")).toBeVisible();
  expect(amount()).toHaveValue("5");
  expect(sent()).toHaveLength(0);
});

test.each(phones)("a dropped connection ends the waiting action too, and the reconnect brings back neither (phone %s)", async phone => {
  const user = await board(phone);
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await user.keyboard("{Escape}");
  expect(boardButton("Resume Damage · 2 targets")).toBeVisible();
  act(() => socket().serverDisconnect());
  expect(await screen.findByText("Reconnecting… Unsent actions canceled.")).toBeVisible();
  act(() => socket().serverConnect());
  await waitFor(() => expect(screen.queryByText(/^Reconnecting/)).toBeNull());
  expect(screen.queryByRole("button", { name: /^Resume/ })).toBeNull();
  expect(chosen()).toEqual([]);
  expect(sent()).toHaveLength(0);
});

test.each(phones)("a held key and a double-click never open and send, trade back or take two places (phone %s)", async phone => {
  const user = await board(phone);
  const twice = (element: HTMLElement) => {
    // The second half of a double-click lands on whatever stands there after the first.
    fireEvent.mouseDown(element, { detail: 1 });
    fireEvent.click(element, { detail: 1 });
    const under = document.querySelector<HTMLElement>(".dialog-overlay") ?? (!element.isConnected ? document.querySelector<HTMLElement>("form button[type=submit]")
      : element.closest("[inert]")?.parentElement) ?? element;
    fireEvent.mouseDown(under, { detail: 2 });
    fireEvent.click(under, { detail: 2 });
  };
  await user.click(row(ORIN));
  twice(await screen.findByRole("button", { name: "Select" }));
  expect(chosen()).toEqual([ORIN]);
  await user.click(row(FIRST));
  await user.click(row(SECOND));
  twice(boardButton("Done selecting, 3 selected"));
  expect(boardButton("Edit selection, 3 selected")).toHaveAttribute("aria-pressed", "false");
  twice(boardButton("Edit selection, 3 selected"));
  expect(boardButton("Done selecting, 3 selected")).toHaveAttribute("aria-pressed", "true");
  twice(bar().getByRole("button", { name: "Heal" }));
  expect(await screen.findByRole("form", { name: "Heal" })).toBeVisible();
  await user.keyboard("4{Escape}");
  // Enter held on the button that opens the form repeats into the amount, where it submits nothing.
  bar().getByRole("button", { name: "Damage" }).focus();
  await user.keyboard("{Enter>3/}");
  expect(screen.getByRole("form", { name: "Damage" })).toBeVisible();
  await user.keyboard("6");
  await waitFor(() => expect(applyButton()).toBeEnabled());
  await user.keyboard("{Escape}");
  // Both have work in them, so this one stays and says why.
  expect(screen.getByRole("alert")).toHaveTextContent("One action is already set aside.");
  twice(button("Heal · 3 targetsSwitch drafts"));
  expect(screen.getByRole("form", { name: "Heal" })).toBeVisible();
  await user.click(button("Cancel"));
  twice(boardButton("Resume Damage · 3 targets"));
  expect(screen.getByRole("form", { name: "Damage" })).toBeVisible();
  expect(sent()).toHaveLength(0);
  deliver(hide(FIRST), hide(SECOND));
  twice((await screen.findAllByRole("button", { name: "Remove unavailable target" }))[0]);
  expect(screen.getAllByRole("button", { name: "Remove unavailable target" })).toHaveLength(1);
  await user.click(button("Remove unavailable target"));
  await waitFor(() => expect(applyButton()).toBeEnabled());
  // A second press on Apply belongs to the first.
  fireEvent.click(applyButton(), { detail: 2 });
  expect(sent()).toHaveLength(0);
  applyButton().focus();
  await user.keyboard("{Enter>3/}");
  expect(sent()).toHaveLength(1);
});

test("Ctrl, Shift and Space choose rows in the order they stand, and Enter opens one", async () => {
  const user = await board();
  row(HALE).focus();
  await user.keyboard(" ");
  expect(chosen()).toEqual([HALE]);
  await user.keyboard("{Shift>}");
  await user.click(row(FIRST));
  await user.keyboard("{/Shift}");
  expect(chosen()).toEqual([HALE, ORIN, FIRST]);
  await user.keyboard("{Control>}");
  await user.click(row(ORIN));
  await user.keyboard("{/Control}");
  expect(chosen()).toEqual([HALE, FIRST]);
  await user.click(boardButton("Clear"));
  expect(chosen()).toEqual([]);
  expect(document.activeElement).not.toBe(document.body);
  row(ORIN).focus();
  await user.keyboard("{Enter}");
  expect(chosen()).toEqual([]);
  expect(await screen.findByRole("group", { name: "Actions for Orin" })).toBeVisible();
});

test("a press on a row edits the open action's targets, and one outside the roster and the pane sets it aside and does nothing else", async () => {
  const user = await board();
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await user.click(row(SECOND));
  expect(screen.getByText("3 targets", { selector: "strong" })).toBeVisible();
  await user.click(screen.getByRole("heading", { name: "Ford" }));
  expect(screen.queryByRole("form", { name: "Damage" })).toBeNull();
  expect(boardButton("Resume Damage · 3 targets")).toHaveFocus();
});

test.each(phones)("prefilled and unedited closes, a changed balance waits, and Cancel discards (phone %s)", async phone => {
  patch(SEREN, { tempHp: 4 });
  const user = await board(phone);
  const openHp = async () => {
    if (!screen.queryByRole("button", { name: "Set HP" })) await user.click(row(SEREN));
    await user.click(await screen.findByRole("button", { name: "Set HP" }));
  };
  await openHp();
  expect(screen.getByRole("textbox", { name: "Current HP" })).toHaveValue("24");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("form")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Resume/ })).toBeNull();
  if (screen.queryByRole("dialog")) await user.keyboard("{Escape}");
  await user.click(within(row(SEREN)).getByRole("button", { name: /Temporary HP/ }));
  expect(screen.getByRole("textbox", { name: "Temporary HP" })).toHaveValue("4");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: /^Resume/ })).toBeNull();
  if (screen.queryByRole("dialog")) await user.keyboard("{Escape}");
  await openHp();
  fireEvent.change(screen.getByRole("textbox", { name: "Current HP" }), { target: { value: "9" } });
  if (phone) await user.click(boardButton("Close"));
  else await user.keyboard("{Escape}");
  await user.click(boardButton("Resume Set current HP · Seren"));
  expect(screen.getByRole("textbox", { name: "Current HP" })).toHaveValue("9");
  await user.click(button("Cancel"));
  expect(screen.queryByRole("button", { name: /^Resume/ })).toBeNull();
  expect(sent()).toHaveLength(0);
});

test("My Sheet on the phone sets the open action aside, and coming back finds it whole without an empty place", async () => {
  const user = await board(true);
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  // The tab is behind the drawer for a finger. A keyboard or an alert can still go there.
  fireEvent.click(screen.getByRole("button", { name: /^My Sheet/i, hidden: true }));
  await waitFor(() => expect(screen.queryByRole("form", { name: "Damage" })).toBeNull());
  deliver(hurt(ORIN, 3));
  await user.click(boardButton(/^Board/));
  await user.click(await screen.findByRole("button", { name: "Resume Damage · 2 targets" }));
  expect(amount()).toHaveValue("12");
  expect(screen.queryByText("Unavailable target")).toBeNull();
  await apply(user);
  expect(recipients()).toEqual([[ORIN, "full", 12], [FIRST, "full", 12]]);
});

test("turning the phone keeps the selection, its mode, the open action and the one set aside", async () => {
  const user = await board(true);
  await pick(user, ORIN, FIRST);
  setViewportWidth(1000);
  expect(chosen()).toEqual([ORIN, FIRST]);
  await user.click(row(SECOND));
  expect(chosen()).toEqual([ORIN, FIRST, SECOND]);
  await user.click(bar().getByRole("button", { name: "Heal" }));
  await user.keyboard("5{Escape}");
  await user.click(bar().getByRole("button", { name: "Damage" }));
  await user.keyboard("12");
  setViewportWidth(390);
  expect(amount()).toHaveValue("12");
  await user.click(button("Heal · 3 targetsSwitch drafts"));
  expect(amount()).toHaveValue("5");
  expect(sent()).toHaveLength(0);
});

test("one type that matters asks how much of the hit it is, and Part keeps the rest as other damage", async () => {
  defenses = [{ kind: "resistance", damageType: "fire" }];
  const user = await board(true);
  await open(user, "Damage", SEREN);
  await user.keyboard("14");
  const question = within(await screen.findByRole("group", { name: "How much is fire?" }));
  expect(screen.queryByLabelText("Remaining type")).toBeNull();
  expect(applyButton()).toBeDisabled();
  await user.click(question.getByRole("button", { name: "All" }));
  expect(await screen.findByText("Seren · 24 → 17 HP")).toBeVisible();
  await user.click(question.getByRole("button", { name: "None" }));
  expect(await screen.findByText("Seren · 24 → 10 HP")).toBeVisible();
  await user.click(question.getByRole("button", { name: "Part" }));
  expect(screen.getByLabelText("Amount of fire")).toHaveFocus();
  await user.keyboard("5");
  expect(await screen.findByText("Seren · 24 → 13 HP")).toBeVisible();
  await apply(user);
  expect(last()).toMatchObject([{ values: { portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: null }] } }]);
});

test("a type only a skipped or finally decided target cares about is not asked", async () => {
  known = [SEREN, HALE];
  defensesOf = { [SEREN]: [{ kind: "resistance", damageType: "fire" }], [HALE]: [{ kind: "resistance", damageType: "cold" }] };
  const user = await board();
  await open(user, "Damage", SEREN, HALE);
  await user.keyboard("14");
  expect(await screen.findByLabelText("Remaining type")).toBeVisible();
  await user.click(button("Adjust damage by target"));
  await user.click(portion(0, "Zero"));
  await user.click(button("Done"));
  expect(screen.getByRole("group", { name: "How much is cold?" })).toBeVisible();
  await user.click(button("Adjust damage by target"));
  await user.click(portion(0, "Full"));
  await user.click(screen.getAllByRole("button", { name: "Set final damage" })[1]);
  fireEvent.change(screen.getByLabelText("Final damage for Hale"), { target: { value: "3" } });
  await user.click(button("Done"));
  expect(screen.getByRole("group", { name: "How much is fire?" })).toBeVisible();
});

test("two types that matter keep the lists", async () => {
  defenses = [{ kind: "resistance", damageType: "fire" }, { kind: "immunity", damageType: "cold" }];
  const user = await board();
  await open(user, "Damage", SEREN);
  await user.keyboard("14");
  expect(await screen.findByLabelText("Remaining type")).toBeVisible();
  expect(screen.queryByRole("group", { name: /^How much/ })).toBeNull();
});

test("1557 · Seren's 6 and the Outrider's 6 start uncredited, a chosen Seren is told she is hit, and a Zero on her takes back only that", async () => {
  const user = await board();
  deliver(nextTurn);
  await screen.findByText(turnLabel("Your turn", "Seren"));
  await open(user, "Damage", SEREN, FIRST);
  await user.keyboard("6");
  expect(button("Add source")).toBeVisible();
  expect(await screen.findByText("Seren · 24 → 18 HP")).toBeVisible();
  await user.click(button("Add source"));
  await user.click(screen.getByRole("option", { name: "Seren PC" }));
  expect(screen.getByText("Seren will also take damage.")).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(portion(0, "Zero"));
  await user.click(button("Done"));
  expect(screen.queryByText("Seren will also take damage.")).toBeNull();
  expect(button("From Seren")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Table amount for Outrider"), { target: { value: "6" } });
  await apply(user);
  expect(last()).toMatchObject([{ values: { actionSource: { kind: "combatant", instanceId: SEREN } } }]);
  expect(recipients()).toEqual([[SEREN, "zero", undefined], [FIRST, "full", 6]]);
});

test("a source that is gone blocks damage, healing and temporary HP until another is chosen, and is never quietly left out", async () => {
  const user = await board();
  const lose = () => {
    templates = templates.map(template => template.name === "Hale" ? { ...template, controllerUserIds: [], controllerRevision: 1 } : template);
    act(() => socket().serverEmit("encounter:templateUpdated", { templateId: hale.templateId }));
  };
  const chooseHale = async () => {
    await user.click(button("Add source"));
    await user.click(screen.getByRole("option", { name: "Hale Companion" }));
  };
  await open(user, "Heal", SEREN);
  await user.keyboard("5");
  await chooseHale();
  await user.keyboard("{Escape}");
  await user.click(bar().getByRole("button", { name: "Heal" }));
  await user.click(button("Temporary HP instead"));
  fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value: "3" } });
  await chooseHale();
  lose();
  expect(await screen.findByText("Source unavailable. Choose a source or No source.")).toBeVisible();
  expect(applyButton()).toBeDisabled();
  await user.click(button("Heal · SerenSwitch drafts"));
  expect(applyButton()).toBeDisabled();
  expect(screen.getByRole("form")).not.toHaveTextContent("From Hale");
  await user.click(button("Choose source"));
  await user.click(screen.getByRole("option", { name: /No source/ }));
  await apply(user);
  expect(last()).toEqual([{ type: "heal", values: { targetId: SEREN, amount: 5, source: { kind: "unknown" } } }]);
});

test("Escape closes the source list, then the adjustment, then sets the action aside", async () => {
  const user = await board();
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await user.click(button("Add source"));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(button("Add source")).toHaveFocus();
  await user.click(button("Adjust damage by target"));
  await user.keyboard("{Escape}");
  expect(amount()).toHaveValue("12");
  await user.keyboard("{Escape}");
  expect(boardButton("Resume Damage · 2 targets")).toHaveFocus();
});

const loseHale = () => {
  templates = templates.map(template => template.name === "Hale" ? { ...template, controllerUserIds: [], controllerRevision: 1 } : template);
  act(() => socket().serverEmit("encounter:templateUpdated", { templateId: hale.templateId }));
};
const from = async (user: User, name: RegExp) => {
  await user.click(button(/^(Add|Choose) source|^From /));
  await user.click(screen.getByRole("option", { name }));
};
/** Adjusts the open hit: the final amount for Seren, or the amount of their own for the Outrider. */
const giveOwn = async (user: User, field: string, value: string) => {
  await user.click(button("Adjust damage by target"));
  if (field.startsWith("Final") && !screen.queryByLabelText(field)) await user.click(button("Set final damage"));
  fireEvent.change(screen.getByLabelText(field), { target: { value } });
  await user.click(button("Done"));
};

test.each([["chosen", false], ["lost", true]])("an amount agreed for one target stays through another source (%s)", async (_, lost) => {
  const user = await board();
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await screen.findByRole("button", { name: "Adjust damage by target" });
  await from(user, /^Hale Companion/);
  await giveOwn(user, "Amount for Outrider", "7");
  expect(screen.getByRole("form")).toHaveTextContent("2 targets · Orin, Outrider (7)");
  if (lost) {
    loseHale();
    await screen.findByText("Source unavailable. Choose a source or No source.");
  }
  await from(user, lost ? /No source/ : /^Seren PC/);
  expect(screen.getByRole("form")).toHaveTextContent("Outrider (7)");
  await apply(user);
  expect(recipients()).toEqual([[ORIN, "full", 12], [FIRST, "full", 7]]);
});

test.each([["chosen", false], ["lost", true]])("a final amount is asked again after another source, and never quietly calculated (%s)", async (_, lost) => {
  const user = await board();
  await open(user, "Damage", SEREN, ORIN);
  await user.keyboard("16");
  await from(user, /^Hale Companion/);
  fireEvent.change(await screen.findByLabelText("Table amount for Orin"), { target: { value: "9" } });
  await giveOwn(user, "Final damage for Seren", "12");
  if (lost) {
    loseHale();
    await screen.findByText("Source unavailable. Choose a source or No source.");
  }
  await from(user, /No source/);
  expect(await screen.findByText(/final amount for Seren could not be kept/)).toBeVisible();
  fireEvent.change(await screen.findByLabelText("Table amount for Orin"), { target: { value: "9" } });
  expect(applyButton()).toBeDisabled();
  // Leaving the adjustment without its changes does not answer the question.
  await user.click(button("Adjust damage by target"));
  if (!screen.queryByLabelText("Final damage for Seren")) await user.click(button("Set final damage"));
  fireEvent.change(screen.getByLabelText("Final damage for Seren"), { target: { value: "11" } });
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  await user.click(button("Back"));
  expect(screen.getByText(/final amount for Seren could not be kept/)).toBeVisible();
  expect(applyButton()).toBeDisabled();
  await giveOwn(user, "Final damage for Seren", "12");
  await apply(user);
  expect(last()![0].values.recipients).toMatchObject([{ recipient: { instanceId: SEREN }, finalAmount: 12 }, { recipient: { instanceId: ORIN }, settledAmount: 9 }]);
});

test("another total asks again for the one with an amount of their own, and the common amount is a choice", async () => {
  const user = await board();
  const retype = async (value: string) => {
    amount().focus();
    await user.keyboard(`{Backspace}{Backspace}${value}`);
  };
  await open(user, "Damage", ORIN, FIRST, LURKER);
  await user.keyboard("12");
  await screen.findByRole("button", { name: "Adjust damage by target" });
  await giveOwn(user, "Amount for Outrider", "7");
  await retype("13");
  expect(screen.getByText(/^Your amount for Outrider could not be kept/)).toBeVisible();
  expect(applyButton()).toBeDisabled();
  // The amount everyone takes may be given on purpose too.
  await giveOwn(user, "Amount for Outrider", "1");
  await giveOwn(user, "Amount for Outrider", "13");
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  await giveOwn(user, "Amount for Outrider", "8");
  await retype("10");
  await user.click(button("Use the common amount"));
  await apply(user);
  expect(recipients()).toEqual([[ORIN, "full", 10], [FIRST, "full", 10], [LURKER, "full", 10]]);
});

describe.each([
  ["hidden and removed", async (user: User) => {
    deliver(hide(ORIN));
    await user.click(await screen.findByRole("button", { name: "Remove unavailable target" }));
  }],
  ["taken off by the player", async (user: User) => user.click(row(ORIN))],
] as const)("the last target of a table hit, the other %s", (_, leave) => {
  const hit = async () => {
    const user = await board();
    await open(user, "Damage", ORIN, FIRST);
    await user.keyboard("12");
    await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
    return user;
  };
  test.each([["half", 6], ["an amount of its own", 5]] as const)("keeps %s", async (given, expected) => {
    const user = await hit();
    if (given === "half") await user.click(portion(1, "Half"));
    else fireEvent.change(screen.getByLabelText("Amount for Outrider"), { target: { value: "5" } });
    await user.click(button("Done"));
    await leave(user);
    expect(amount()).toHaveValue(String(expected));
    await apply(user);
    expect(recipients()).toEqual([[FIRST, "full", expected]]);
  });
  test("takes nothing it was skipped for, and waits for an amount", async () => {
    const user = await hit();
    await user.click(portion(1, "Zero"));
    await user.click(button("Done"));
    await leave(user);
    expect(amount()).toHaveValue("");
    expect(applyButton()).toBeDisabled();
    amount().focus();
    await user.keyboard("4");
    await apply(user);
    expect(recipients()).toEqual([[FIRST, "full", 4]]);
  });
  test("is asked for an amount that another total had put in question", async () => {
    const user = await hit();
    fireEvent.change(screen.getByLabelText("Amount for Outrider"), { target: { value: "5" } });
    await user.click(button("Done"));
    amount().focus();
    await user.keyboard("{Backspace}3");
    await leave(user);
    expect(screen.queryByText(/could not be kept/)).toBeNull();
    expect(amount()).toHaveValue("");
    expect(applyButton()).toBeDisabled();
  });
});

/** Reads that stay behind: a place nobody removed yet, or an answer still on its way. */
const behind = {
  "a place is empty": async (user: User) => {
    deliver(hide(ORIN));
    await screen.findByRole("button", { name: "Remove unavailable target" });
    return () => user.click(button("Remove unavailable target"));
  },
  "the defenses are being read": async () => {
    const release = holdReads();
    deliver(hurt(LURKER));
    await screen.findByText("Checking defenses…");
    return async () => act(async () => release());
  },
};
describe.each(Object.entries(behind))("a final amount outlives no second edit unseen while %s", (_, wait) => {
  const hit = async () => {
    const user = await board();
    await open(user, "Damage", SEREN, HALE, ORIN, FIRST);
    await user.keyboard("16");
    for (const field of await screen.findAllByLabelText(/^Table amount for/)) fireEvent.change(field, { target: { value: "9" } });
    await user.click(await screen.findByRole("button", { name: "None" }));
    await user.click(button("Adjust damage by target"));
    await user.click(screen.getAllByRole("button", { name: "Set final damage" })[0]);
    fireEvent.change(screen.getByLabelText("Final damage for Seren"), { target: { value: "5" } });
    await user.click(button("Done"));
    return { user, settle: await wait(user) };
  };
  const line = () => screen.findByText(/final amount for Seren could not be kept/);
  const checked = () => waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
  beforeEach(() => { known = [SEREN, HALE]; });
  test("the type there and back", async () => {
    defenses = [{ kind: "resistance", damageType: "fire" }];
    const { user, settle } = await hit();
    await user.click(button("All"));
    await user.click(button("None"));
    await settle();
    expect(await line()).toBeVisible();
    await checked();
    expect(applyButton()).toBeDisabled();
    // Their own share is a decision about them.
    await user.click(button("Adjust damage by target"));
    await user.click(portion(0, "Half"));
    await user.click(button("Done"));
    expect(screen.queryByText(/could not be kept/)).toBeNull();
    await apply(user);
    expect(recipients()[0]).toEqual([SEREN, "half", undefined]);
  });
  test("another type and a ruling for the whole group", async () => {
    defenses = [{ kind: "resistance", damageType: "fire", conditionNote: "Wet" }];
    const { user, settle } = await hit();
    await user.click(button("All"));
    await user.selectOptions(await screen.findByLabelText("fire ruling for Seren, Hale"), "resistance");
    await settle();
    expect(await line()).toBeVisible();
    await checked();
    expect(applyButton()).toBeDisabled();
  });
});

test.each([["Half", "6", [[FIRST, "full", 6]]], ["Zero", "", undefined], ["5", "5", [[FIRST, "full", 5]]]] as const)("Back brings %s to the one who was left meanwhile", async (given, expected, result) => {
  const user = await board();
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  if (given === "5") fireEvent.change(screen.getByLabelText("Amount for Outrider"), { target: { value: given } });
  else await user.click(portion(1, given));
  await user.click(button("Done"));
  await user.click(button("Adjust damage by target"));
  await user.click(portion(1, "Full"));
  deliver(hide(ORIN));
  await user.click(await screen.findByRole("button", { name: "Remove unavailable target" }));
  if (screen.queryByRole("button", { name: "Back" })) await user.click(button("Back"));
  expect(amount()).toHaveValue(expected);
  await waitFor(() => expect(applyButton().hasAttribute("disabled")).toBe(!expected));
  await user.click(applyButton());
  expect(last() && recipients()).toEqual(result);
});

test("amounts from the table are asked again when the last target with a roll leaves, and the only one left keeps it", async () => {
  const user = await board();
  await open(user, "Damage", SEREN, ORIN, FIRST);
  await user.keyboard("12");
  fireEvent.change(await screen.findByLabelText("Table amount for Orin"), { target: { value: "9" } });
  fireEvent.change(screen.getByLabelText("Table amount for Outrider"), { target: { value: "5" } });
  await user.click(row(SEREN));
  expect(await screen.findByText(/^Your amount for Orin, Outrider could not be kept/)).toBeVisible();
  amount().focus();
  await user.keyboard("12");
  expect(applyButton()).toBeDisabled();
  await giveOwn(user, "Amount for Outrider", "5");
  expect(screen.getByText(/^Your amount for Orin could not be kept/)).toBeVisible();
  await giveOwn(user, "Amount for Orin", "9");
  await user.click(row(SEREN));
  // Beside a roll their own amounts still stand.
  expect(await screen.findByLabelText("Table amount for Outrider")).toHaveValue("5");
  expect(screen.getByLabelText("Table amount for Orin")).toHaveValue("9");
  await user.click(row(ORIN));
  await user.click(row(SEREN));
  await waitFor(() => expect(amount()).toHaveValue("5"));
  await apply(user);
  expect(recipients()).toEqual([[FIRST, "full", 5]]);
});

/** Orin's row takes them out of the hit and back in. Whoever is left has 5 of their own, which needs no look. */
async function withoutOrin(user: User) {
  await giveOwn(user, "Amount for Outrider", "5");
  await user.click(row(ORIN));
  await waitFor(() => expect(amount()).toHaveValue("5"));
  await waitFor(() => expect(applyButton()).toBeEnabled());
  expect(screen.queryByText(/The question changed/)).toBeNull();
}

test("what is left of a cleared amount is still asked about after its target was taken off and added again", async () => {
  known = [ORIN, FIRST];
  const user = await board();
  await open(user, "Damage", ORIN, FIRST);
  await waitFor(() => expect(screen.queryByText("Checking defenses…")).toBeNull());
  await user.keyboard("1");
  known = [];
  deliver(hurt(LURKER));
  await waitFor(() => expect(amount()).toHaveValue(""));
  amount().focus();
  await user.keyboard("2");
  await user.click(await screen.findByRole("button", { name: "Use updated defenses" }));
  await withoutOrin(user);
  await user.click(row(ORIN));
  expect(await screen.findByRole("button", { name: "Use 2" })).toBeVisible();
  expect(applyButton()).toBeDisabled();
});

test("an amount given for one target after the question came needs no look when that target is the only one left", async () => {
  known = [];
  const user = await board(), release = holdReads();
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await act(async () => release());
  await screen.findByRole("button", { name: "Use 12" });
  await withoutOrin(user);
  await user.click(row(ORIN));
  await user.click(await screen.findByRole("button", { name: "Use 12" }));
  await apply(user);
  expect(recipients()).toEqual([[FIRST, "full", 5], [ORIN, "full", 12]]);
});

test("with the roll gone, an amount for each target is enough and the empty common amount asks for nothing", async () => {
  const user = await board();
  await open(user, "Damage", SEREN, ORIN, FIRST);
  await user.keyboard("12");
  await screen.findByLabelText("Table amount for Orin");
  await user.click(row(SEREN));
  await waitFor(() => expect(amount()).toHaveValue(""));
  await giveOwn(user, "Amount for Orin", "9");
  await giveOwn(user, "Amount for Outrider", "5");
  await apply(user);
  expect(recipients()).toEqual([[ORIN, "full", 9], [FIRST, "full", 5]]);
});

test.each([["Half", " (half)", ["half", 6]], ["Zero", " (skip)", ["zero", 0]], ["5", " (5)", ["full", 5]]] as const)(
  "taking the other target off and on again leaves the hit as it was, with %s", async (given, mark, result) => {
    const user = await board();
    await open(user, "Damage", ORIN, FIRST);
    await user.keyboard("12");
    await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
    if (given === "5") fireEvent.change(screen.getByLabelText("Amount for Outrider"), { target: { value: given } });
    else await user.click(portion(1, given));
    await user.click(button("Done"));
    await user.click(row(ORIN));
    await user.click(row(ORIN));
    expect(amount()).toHaveValue("12");
    expect(screen.getByRole("form")).toHaveTextContent(`Outrider${mark}`);
    await apply(user);
    expect(recipients()).toEqual(expect.arrayContaining([[ORIN, "full", 12], [FIRST, ...result]]));
  });

test.each([["5", "5", [[FIRST, "full", 5]]], ["", "", undefined]] as const)(
  "the total of a roll never passes for the table's amount when the only target with a roll is hidden (given: %s)", async (given, expected, result) => {
    const user = await board();
    await open(user, "Damage", SEREN, FIRST);
    await user.keyboard("16");
    await user.click(within(await screen.findByLabelText("Table amount for Outrider").then(() => screen.getByRole("form"))).getByRole("button", { name: "Adjust damage by target" }));
    await user.click(portion(0, "Half"));
    await user.click(button("Done"));
    fireEvent.change(screen.getByLabelText("Table amount for Outrider"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Table amount for Outrider"), { target: { value: given } });
    deliver(hide(SEREN));
    await user.click(await screen.findByRole("button", { name: "Remove unavailable target" }));
    await screen.findByText("Amount agreed at the table");
    expect(amount()).toHaveValue(expected);
    await waitFor(() => expect(applyButton().hasAttribute("disabled")).toBe(!expected));
    await user.click(applyButton());
    expect(last() && recipients()).toEqual(result);
  });

test("an amount of the table does not come back as a roll once the defenses can be read", async () => {
  const user = await board();
  await open(user, "Damage", ORIN, HALE);
  await user.keyboard("12");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(portion(1, "Zero"));
  await user.click(button("Done"));
  await user.click(row(ORIN));
  expect(amount()).toHaveValue("");
  known = [SEREN, HALE];
  deliver(hurt(LURKER));
  await waitFor(() => expect(screen.queryByText("Amount agreed at the table")).toBeNull());
  await user.click(row(ORIN));
  expect(amount()).toHaveValue("");
  expect(applyButton()).toBeDisabled();
});

test("a field that was emptied asks by itself, without a line about what could not be kept", async () => {
  const user = await board();
  await open(user, "Damage", SEREN, ORIN);
  await user.keyboard("16");
  fireEvent.change(await screen.findByLabelText("Table amount for Orin"), { target: { value: "9" } });
  amount().focus();
  await user.keyboard("{Delete}{Delete}18");
  expect(screen.getByLabelText("Table amount for Orin")).toHaveValue("");
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  expect(applyButton()).toBeDisabled();
  await giveOwn(user, "Final damage for Seren", "5");
  await user.click(button("Adjust damage by target"));
  fireEvent.change(screen.getByLabelText("Final damage for Seren"), { target: { value: "" } });
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  // An adjustment taken back was the player's choice about everyone in it.
  await user.click(button("Back"));
  await user.click(button("Adjust damage by target"));
  fireEvent.change(screen.getByLabelText("Table amount for Orin"), { target: { value: "4" } });
  await user.click(button("Back"));
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  await user.click(screen.getByLabelText("Already resolved"));
  expect(await screen.findByText(/final amount for Seren could not be kept. Choose a share in Adjust damage/)).toBeVisible();
});

test("an amount typed for the one who is left is everyone's again", async () => {
  const user = await board();
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(portion(1, "Zero"));
  await user.click(button("Done"));
  await user.click(row(ORIN));
  amount().focus();
  await user.keyboard("4");
  await user.click(row(ORIN));
  await apply(user);
  expect(recipients()).toEqual(expect.arrayContaining([[ORIN, "full", 4], [FIRST, "full", 4]]));
});

test("an amount from the table stays through another source beside a roll, and is asked about once the defenses can be read", async () => {
  const user = await board();
  await open(user, "Damage", SEREN, HALE);
  await user.keyboard("16");
  fireEvent.change(await screen.findByLabelText("Table amount for Hale"), { target: { value: "9" } });
  await from(user, /^Hale Companion/);
  expect(await screen.findByLabelText("Table amount for Hale")).toHaveValue("9");
  await waitFor(() => expect(applyButton()).toBeEnabled());
  known = [SEREN, HALE];
  deliver(hurt(LURKER));
  expect(await screen.findByText(/amount for Hale could not be kept/)).toBeVisible();
  expect(applyButton()).toBeDisabled();
});

test("a lost hit retries everyone before a missing target refusal allows the remaining half", async () => {
  const user = await board();
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("12");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(portion(1, "Half"));
  await user.click(button("Done"));
  await sendLoseAndReview(user, () => patch(ORIN, { hidden: true }));
  await waitFor(() => expect(amount()).toHaveValue("6"));
  socket().autoAck("encounter:request", () => ({ success: false, error: "A target is no longer available. Review the targets and try again." }));
  await apply(user);
  expect(sent()[1]).toMatchObject({ requestId: sent()[0].requestId, requestedEvents: sent()[0].requestedEvents });
  await user.click(await screen.findByRole("button", { name: "Use current board" }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  await apply(user);
  expect(recipients()).toEqual([[FIRST, "full", 6]]);
  expect(sent()[2].requestId).not.toBe(sent()[0].requestId);
});

test.each([false, true])("removing a target hidden after reviewing an unanswered hit keeps the retry until the amount changes (edited: %s)", async edited => {
  const user = await board(true);
  await open(user, "Damage", ORIN, FIRST);
  await user.keyboard("5");
  await sendLoseAndReview(user, () => {
    patch(ORIN, { currentHp: 0 });
    patch(FIRST, { currentHp: 15 });
    snapshot = { ...snapshot, version: 42 };
  });
  expect(recipients()).toEqual([[ORIN, "full", 5], [FIRST, "full", 5]]);
  deliver(hide(ORIN));
  const remove = await screen.findByRole("button", { name: "Remove unavailable target" });
  expect(applyButton()).toBeDisabled();
  await user.click(remove);
  if (edited) fireEvent.change(amount(), { target: { value: "3" } });
  await apply(user);
  expect(sent()).toHaveLength(2);
  const [original, retry] = sent();
  expect(retry.requestId === original.requestId).toBe(!edited);
  expect(recipients()).toEqual(edited ? [[FIRST, "full", 3]] : [[ORIN, "full", 5], [FIRST, "full", 5]]);
});

test("another amount while a place stands lets nobody into a heal who was skipped", async () => {
  const user = await board();
  await open(user, "Heal", ORIN, FIRST);
  await user.keyboard("5");
  await user.click(button("Choose who receives healing"));
  await user.click(portion(1, "Skip"));
  await user.click(button("Done"));
  deliver(hide(ORIN));
  await screen.findByRole("button", { name: "Remove unavailable target" });
  amount().focus();
  await user.keyboard("{Delete}7");
  await user.click(button("Remove unavailable target"));
  expect(applyButton()).toBeDisabled();
  expect(screen.getByText("Choose at least one recipient.")).toBeVisible();
});

test("a target who is the only one left of a heal and was skipped can be let in again", async () => {
  const user = await board();
  await open(user, "Heal", ORIN, FIRST);
  await user.keyboard("5");
  await user.click(button("Choose who receives healing"));
  await user.click(portion(1, "Skip"));
  await user.click(button("Done"));
  await user.click(row(ORIN));
  expect(applyButton()).toBeDisabled();
  expect(screen.getByText("Choose at least one recipient.")).toBeVisible();
  await user.click(button("Choose who receives healing"));
  await user.click(portion(0, "Include"));
  await user.click(button("Done"));
  await apply(user);
  expect(last()).toMatchObject([{ type: "heal", values: { targetId: FIRST, amount: 5 } }]);
});

test("a press outside is left alone while a sent action waits for its answer", async () => {
  const user = await board();
  await open(user, "Damage", ORIN);
  await user.keyboard("3");
  await screen.findByText("Orin · 32 → 29 HP");
  loseReply();
  await apply(user);
  const press = new MouseEvent("click", { bubbles: true, cancelable: true });
  screen.getByRole("heading", { level: 1 }).dispatchEvent(press);
  expect(press.defaultPrevented).toBe(false);
  expect(screen.getByRole("form")).toBeVisible();
});

test("a new order on the board leaves an open field and its keyboard alone", async () => {
  known = [SEREN, HALE];
  const user = await board();
  await open(user, "Damage", SEREN, FIRST);
  await user.keyboard("16");
  await user.click(await screen.findByRole("button", { name: "Adjust damage by target" }));
  await user.click(button("Set final damage"));
  const field = screen.getByLabelText("Final damage for Seren");
  const release = holdReads();
  await user.keyboard("1");
  // Hale, who can also be named as a source, moves above Seren.
  deliver({ type: "rosterChange", values: { type: "initiative", instanceId: HALE, initiative: 40 } });
  await screen.findByText("Checking defenses…");
  await user.keyboard("2");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("12");
  await act(async () => release());
  expect(field).toHaveFocus();
  // The other target moves above her too. The rows stand as they were chosen.
  deliver({ type: "rosterChange", values: { type: "initiative", instanceId: FIRST, initiative: 50 } });
  await waitFor(() => expect(row(FIRST).compareDocumentPosition(row(SEREN))).toBe(Node.DOCUMENT_POSITION_FOLLOWING));
  expect(screen.getAllByRole("group", { name: /^Share for/ }).map(group => group.getAttribute("aria-label"))).toEqual(["Share for Seren", "Share for Outrider"]);
  expect(field).toHaveFocus();
});

test("healing rows stand as they were chosen, and a new order on the board leaves the keyboard on its row", async () => {
  const user = await board();
  await open(user, "Heal", SEREN, FIRST);
  await user.keyboard("5");
  await user.click(button("Choose who receives healing"));
  const shown = () => screen.getAllByRole("group", { name: /^Healing for/ }).map(group => group.getAttribute("aria-label"));
  portion(0, "Include").focus();
  deliver({ type: "rosterChange", values: { type: "initiative", instanceId: FIRST, initiative: 50 } });
  await waitFor(() => expect(row(FIRST).compareDocumentPosition(row(SEREN))).toBe(Node.DOCUMENT_POSITION_FOLLOWING));
  expect(shown()).toEqual(["Healing for Seren", "Healing for Outrider"]);
  expect(portion(0, "Include")).toHaveFocus();
});

test("the second half of a double-click presses nothing that came under the pointer, and still reaches the button it began on", () => {
  const pressed = vi.fn();
  function Pair() {
    useSecondPress();
    return <>{["one", "two"].map(name => <button key={name} type="button" onClick={() => pressed(name)}>{name}</button>)}</>;
  }
  render(<Pair />);
  const press = (name: string, detail: number) => {
    fireEvent.mouseDown(boardButton(name), { detail });
    fireEvent.click(boardButton(name), { detail });
  };
  press("one", 1);
  press("two", 2);
  expect(pressed.mock.calls).toEqual([["one"]]);
  press("two", 1);
  press("two", 2);
  expect(pressed.mock.calls).toEqual([["one"], ["two"], ["two"]]);
});

test("private defenses kept from the last read go with the control they were read by, before the next one answers", async () => {
  known = [SEREN, HALE];
  defenses = [{ kind: "vulnerability", damageType: "necrotic" }];
  const user = await board();
  await open(user, "Damage", SEREN, HALE);
  await user.keyboard("14");
  await screen.findByRole("group", { name: "How much is necrotic?" });
  const release = holdReads();
  known = [SEREN];
  defenses = [];
  templates = templates.map(template => template.name === "Hale" ? { ...template, controllerUserIds: [], controllerRevision: 1 } : template);
  act(() => socket().serverEmit("encounter:templateUpdated", { templateId: hale.templateId }));
  await waitFor(() => expect(document.body.outerHTML).not.toMatch(/necrotic/i));
  await act(async () => release());
  await screen.findByLabelText("Table amount for Hale");
  expect(document.body.outerHTML).not.toMatch(/necrotic/i);
});

test("a blank initiative reads as a dash for a player, and a rolled 0 as 0", async () => {
  patch(ORIN, { initiative: 0, initiativeEntered: false });
  patch(FIRST, { initiative: 0, initiativeEntered: true });
  const user = await board();
  const score = (id: number) => within(row(id)).getByLabelText("Initiative value").textContent;
  expect([score(ORIN), score(FIRST)]).toEqual(["—", "0"]);
  await user.click(row(ORIN));
  expect(await screen.findByText("Initiative —")).toBeVisible();
  await user.click(row(FIRST));
  expect(await screen.findByText("Initiative 0")).toBeVisible();
});

/** The send gets no answer, the connection drops and comes back, and the player reviews what was kept. */
async function sendLoseAndReview(user: User, meanwhile?: () => void) {
  const answer = loseReply();
  await apply(user);
  await answer();
  await screen.findByRole("button", { name: "Review again" });
  act(() => socket().serverDisconnect());
  meanwhile?.();
  act(() => socket().serverConnect());
  await waitFor(() => expect(screen.queryByText(/^Reconnecting/)).toBeNull());
  await user.click(await screen.findByRole("button", { name: "Review again" }));
  expect(document.body).not.toHaveFocus();
  expect(sent()).toHaveLength(1);
}

test("after a lost answer and a drop, a reviewed heal still leaves out who was skipped", async () => {
  const user = await board(true);
  await open(user, "Heal", ORIN, FIRST, SECOND);
  await user.keyboard("5");
  await user.click(button("Choose who receives healing"));
  await user.click(portion(1, "Skip"));
  await user.click(button("Done"));
  await sendLoseAndReview(user, () => { snapshot = { ...snapshot, version: 42 }; });
  expect(applyButton()).toHaveTextContent("Apply to 2 targets");
  await apply(user);
  expect(sent()).toHaveLength(2);
  expect(sent()[1].requestedEvents).toEqual(sent()[0].requestedEvents);
  expect(last()!.map(({ values }) => values.targetId)).toEqual([ORIN, SECOND]);
  expect(sent().map(request => request.baseVersion)).toEqual([41, 42]);
  expect(sent()[1].requestId).toBe(sent()[0].requestId);
});

test("after a lost answer and a drop, a reviewed hit keeps its shares, types, rulings and table amounts", async () => {
  known = [SEREN, HALE];
  defenses = [{ kind: "resistance", damageType: "fire", conditionNote: "Wet" }];
  const user = await board();
  await open(user, "Damage", SEREN, HALE, ORIN);
  await user.keyboard("14");
  await user.click(within(await screen.findByRole("group", { name: "How much is fire?" })).getByRole("button", { name: "Part" }));
  await user.keyboard("6");
  fireEvent.change(screen.getByLabelText("Table amount for Orin"), { target: { value: "9" } });
  await user.click(button("Adjust damage by target"));
  await user.click(portion(0, "Half"));
  await user.click(portion(1, "Zero"));
  await user.click(button("Done"));
  await user.selectOptions(await screen.findByLabelText("fire ruling for Seren"), "resistance");
  await sendLoseAndReview(user);
  await apply(user);
  expect(sent()).toHaveLength(2);
  expect(sent()[1].requestedEvents).toEqual(sent()[0].requestedEvents);
  expect(sent()[1].requestId).toBe(sent()[0].requestId);
  expect(last()).toMatchObject([{ values: { portions: [{ amount: 6, damageType: "fire" }, { amount: 8, damageType: null }],
    recipients: [{ share: "half", rulings: [{ damageType: "fire", outcome: "resistance" }] }, { share: "zero" }, { share: "full", settledAmount: 9 }] } }]);
});

test("after a drop, a final amount given on defenses nobody kept is asked again, and never quietly calculated", async () => {
  const user = await board();
  await open(user, "Damage", SEREN, ORIN);
  await user.keyboard("16");
  fireEvent.change(await screen.findByLabelText("Table amount for Orin"), { target: { value: "9" } });
  await user.click(button("Adjust damage by target"));
  await user.click(button("Set final damage"));
  await user.keyboard("12");
  await user.click(button("Done"));
  await sendLoseAndReview(user);
  expect(await screen.findByText(/final amount for Seren could not be kept/)).toBeVisible();
  await screen.findByText("Seren · 24 → 8 HP");
  expect(applyButton()).toBeDisabled();
  await user.click(button("Adjust damage by target"));
  await user.click(button("Set final damage"));
  await user.keyboard("12");
  await user.click(button("Done"));
  expect(screen.queryByText(/could not be kept/)).toBeNull();
  await apply(user);
  expect(sent()[1].requestedEvents).toEqual(sent()[0].requestedEvents);
});

test("a character no longer theirs takes their private answer along, and the shares that were entered stay", async () => {
  known = [SEREN, HALE];
  defenses = [{ kind: "resistance", damageType: "necrotic", conditionNote: "Warded" }];
  const user = await board();
  await open(user, "Damage", SEREN, HALE, ORIN);
  await user.keyboard("14");
  await user.click(within(await screen.findByRole("group", { name: "How much is necrotic?" })).getByRole("button", { name: "All" }));
  await user.selectOptions(await screen.findByLabelText("necrotic ruling for Seren, Hale"), "resistance");
  fireEvent.change(screen.getByLabelText("Table amount for Orin"), { target: { value: "9" } });
  await user.click(button("Adjust damage by target"));
  await user.click(portion(1, "Half"));
  await user.click(portion(2, "Zero"));
  await user.click(button("Done"));
  await user.selectOptions(await screen.findByLabelText("necrotic ruling for Seren, Hale"), "resistance");
  await sendLoseAndReview(user, () => {
    known = [SEREN];
    defenses = [];
    templates = templates.map(template => template.name === "Hale" ? { ...template, controllerUserIds: [], controllerRevision: 1 } : template);
  });
  // Nothing of Hale's own defenses is left. The amount for him is the table's now, and Apply waits for it.
  const hales = await screen.findByLabelText("Table amount for Hale");
  expect(hales).toHaveValue("");
  expect(document.body.outerHTML).not.toMatch(/Warded/);
  expect(applyButton()).toBeDisabled();
  fireEvent.change(hales, { target: { value: "7" } });
  await apply(user);
  expect(recipients()).toEqual([[SEREN, "full", undefined], [HALE, "half", 7], [ORIN, "zero", 0]]);
});

test.each([["replacing a higher temporary balance", "5"], ["clearing temporary HP", "0"]])("after a drop, %s is a choice to make again", async (_, value) => {
  patch(SEREN, { tempHp: 9 });
  const user = await board();
  await open(user, "Heal", SEREN);
  await user.click(button("Temporary HP instead"));
  fireEvent.change(screen.getByRole("textbox", { name: "Temporary HP" }), { target: { value } });
  if (value !== "0") await user.click(screen.getByRole("radio", { name: "Replace the balance" }));
  await sendLoseAndReview(user);
  expect(screen.getByRole("textbox", { name: "Temporary HP" })).toHaveValue(value);
  expect(screen.getByText(/could not be kept/)).toBeVisible();
  expect(applyButton()).toBeDisabled();
  await user.click(screen.getByRole("radio", { name: "Replace the balance" }));
  await apply(user);
  expect(sent()[1].requestedEvents).toEqual(sent()[0].requestedEvents);
});
