import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { CombatEventGroup, CombatEventRecord, EncounterCombatStats, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import { aggregateCombatEvents, computeAttributionSummary, sumBySide } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { EncounterStatsModal } from "./EncounterStatsModal.js";

type Side = NonNullable<CombatEventRecord["targetSide"]> | null;
type Actor = { id: number; name: string; role: "pc" | "npc" | "creature" | null; side: Side; group?: CombatEventGroup };
const actor = (id: number, name: string, role: Actor["role"], side: Side, group?: CombatEventGroup): Actor => ({ id, name, role, side, group });
const goblins: CombatEventGroup = { id: 9, name: "Goblins", publicName: "Goblin", templateId: 20, memberIds: [21], pooled: true };
const mira = actor(1, "Mira", "pc", "party"), orin = actor(2, "Orin", "pc", "party"), seren = actor(3, "Seren", "pc", "party");
const hale = actor(4, "Hale", "npc", "ally"), turned = actor(4, "Hale", "npc", "enemy"), courier = actor(5, "Courier", "npc", null);
const chest = actor(6, "Chest", null, "enemy"), goblin = actor(21, "Goblin 1", "creature", "enemy", goblins);
const twin = actor(31, "Guard", "creature", "enemy"), other = actor(32, "Guard", "creature", "enemy");

let lastId = 0;
function record(round: number, eventType: CombatEventRecord["eventType"], from: Actor | CombatEventGroup | "unknown" | "environment",
  target: Actor, hp = 0, extra: Partial<CombatEventRecord> = {}): CombatEventRecord {
  const named = typeof from === "object" && "side" in from ? from : undefined;
  const group = typeof from === "object" && "memberIds" in from ? from : named?.group ?? null;
  const absorbed = extra.tempHpAbsorbed ?? 0, over = extra.overkillAmount ?? 0;
  return {
    id: ++lastId, encounterId: 20, campaignId: 8, operationVersion: lastId, roundNum: round, turnIndex: 0, eventType,
    targetInstanceId: target.id, targetEntityId: target.id, targetName: target.name, targetRole: target.role, targetSide: target.side,
    targetGroup: target.group ?? null,
    sourceKind: typeof from === "string" ? from : group ? "group" : "combatant", sourceInstanceId: named?.id ?? null,
    sourceEntityId: named?.id ?? group?.templateId ?? null, sourceName: named?.name ?? group?.name ?? null,
    sourceRole: named?.role ?? (group ? "creature" : null), sourceSide: named?.side ?? (group ? "enemy" : null), sourceGroup: group,
    actor: null, correctedFrom: null, recordedByUserId: 1, rawAmount: hp + absorbed + over, effectiveAmount: hp,
    tempHpAbsorbed: 0, overkillAmount: 0, causedDown: false, causedKill: false, deathSaveOutcome: null, isVoided: false,
    createdAt: "2026-12-21T19:00:00Z", ...extra,
  };
}

/** Case 1571, with a pooled group that has an unnamed share and two combatants of one name. */
const fight = (): CombatEventRecord[] => [
  record(1, "damage", mira, chest, 8), record(1, "damage", mira, goblin, 7), record(1, "damage", orin, chest, 7),
  record(1, "heal", seren, orin, 7, { overkillAmount: 2 }), record(1, "revived", seren, orin), record(1, "temp_hp", seren, mira, 5),
  record(2, "damage", mira, twin, 10, { tempHpAbsorbed: 2, overkillAmount: 2, causedKill: true }),
  record(2, "damage", orin, other, 0, { tempHpAbsorbed: 4 }),
  record(2, "damage", hale, courier, 3), record(2, "damage", turned, mira, 2), record(2, "damage", "unknown", mira, 3),
  record(2, "damage", goblin, orin, 6, { causedDown: true }), record(2, "damage", goblins, mira, 5),
  record(2, "death_save", "unknown", orin, 0, { deathSaveOutcome: "success" }),
  record(3, "death_save", "unknown", orin, 0, { deathSaveOutcome: "failure" }), record(3, "downed", "unknown", orin),
  record(3, "killed", "unknown", orin), record(3, "damage", orin, chest, 6, { isVoided: true }),
  record(3, "damage", other, seren, 1), record(3, "damage", twin, seren, 4), record(3, "damage", mira, twin, 10),
];

let events: CombatEventRecord[];
let runId: string;
let reads: number;
let failure: 404 | 500 | null;
let patches: UpdateCombatEventRequest[];
const url = "/api/dnd5e/encounters/20/stats";

function stats(): EncounterCombatStats {
  const combatants = aggregateCombatEvents(events, "encounter");
  return {
    runId, encounterId: 20, campaignId: 8, encounterName: "Greywatch Pass", phase: "ended", totalRounds: 3,
    combatants, sideTotals: sumBySide(combatants), attribution: computeAttributionSummary(events), events,
  };
}

beforeEach(() => {
  installLayoutApis();
  events = fight();
  runId = "fight";
  reads = 0;
  failure = null;
  patches = [];
  server.use(
    http.get(url, () => {
      reads++;
      return failure ? apiError(failure, "Failed to load encounter statistics.") : json(stats());
    }),
    http.patch("/api/dnd5e/encounters/20/combat-events/:id", async ({ request, params }) => {
      const patch = await request.json() as UpdateCombatEventRequest;
      patches.push(patch);
      events = events.map(event => event.id === Number(params.id) ? { ...event, isVoided: patch.isVoided ?? event.isVoided } : event);
      return json(events.find(event => event.id === Number(params.id)));
    }),
  );
});

async function open({ isGm = true, expectedRun }: { isGm?: boolean; expectedRun?: string } = {}) {
  const user = userEvent.setup();
  const view = renderWithProviders(<EncounterStatsModal system="dnd5e" campaignId={8} encounterId={20} isGm={isGm}
    expectedRun={expectedRun} combatants={[]} onClose={() => {}} />, { user: testUser({ isGm }) });
  const dialog = within(await screen.findByRole("dialog", { name: "Encounter Statistics" }));
  // The query client notifies on a timer, so wait one turn of it inside the act.
  const refresh = () => act(async () => {
    await view.queryClient.refetchQueries();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  return { user, dialog, refresh };
}

const openSides = () => {
  for (const band of screen.queryAllByRole("button", { name: /^(Allies|Neutral|Enemies|Side unknown)/, expanded: false })) fireEvent.click(band);
};
const tableRows = () => within(screen.getByRole("table", { name: "Combatant statistics" })).getAllByRole("rowheader")
  .filter(cell => cell.getAttribute("scope") === "row").map(cell => cell.textContent);
const entries = () => screen.queryAllByRole("list", { name: /^Combat events/ }).flatMap(list => [...list.querySelectorAll(":scope > li")]);
const shownEvents = () => entries().map(item => {
  const id = Number(/event (\d+)$/.exec(item.querySelector("button[aria-label*=' event ']")!.getAttribute("aria-label")!)![1]);
  return events.find(event => event.id === id)!;
});

/** What a figure means, told apart from the code under test. */
const sum = (field: "effectiveAmount" | "overkillAmount" | "tempHpAbsorbed", type?: CombatEventRecord["eventType"]) =>
  (list: CombatEventRecord[]) => list.filter(event => !type || event.eventType === type).reduce((total, event) => total + event[field], 0);
const MEANING: Record<string, (list: CombatEventRecord[]) => number> = {
  "Damage dealt": sum("effectiveAmount", "damage"),
  // Only the tied biggest, so every entry is of that size.
  "Biggest hit": list => list.every(event => event.effectiveAmount === list[0]!.effectiveAmount) ? list[0]!.effectiveAmount : -1,
  "Hits landed": list => list.length,
  "Overkill": sum("overkillAmount", "damage"),
  "Finishing blows": list => list.filter(event => event.causedKill).length,
  "Damage taken": sum("effectiveAmount", "damage"),
  "Hits taken": list => list.length,
  "Temp HP absorbed": sum("tempHpAbsorbed"),
  "Times downed": list => list.filter(event => event.causedDown || event.eventType === "downed").length,
  "Deaths": list => list.filter(event => event.causedKill || event.eventType === "killed").length,
  "Death saves passed": list => list.length,
  "Death saves failed": list => list.length,
  "Healing done": sum("effectiveAmount", "heal"),
  "Overhealing": sum("overkillAmount", "heal"),
  "Healing received": sum("effectiveAmount", "heal"),
  "Temp HP granted": sum("effectiveAmount", "temp_hp"),
  "Revives given": list => list.length,
};

test("1571 · every figure of every combatant, group, member and unnamed share opens exactly the entries that add up to it", async () => {
  const { dialog } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  openSides();
  const names = tableRows().length;
  const checked = new Set<string>();
  let figures = 0;
  for (let at = 0; at < names; at++) {
    const toggle = () => within(screen.getByRole("table", { name: "Combatant statistics" })).getAllByRole("rowheader")
      .filter(cell => cell.getAttribute("scope") === "row")[at]!;
    // A member of an open group has no button of its own.
    if (!toggle().querySelector("button")) continue;
    fireEvent.click(toggle().querySelector("button")!);
    const count = dialog.queryAllByRole("button", { name: /^View (?!all ).* in log$/ }).length;
    for (let i = 0; i < count; i++) {
      const figure = dialog.getAllByRole("button", { name: /^View (?!all ).* in log$/ })[i]!;
      const [, name, label] = /^View (.*) · (.*) in log$/.exec(figure.getAttribute("aria-label")!)!;
      const value = Number(figure.textContent);
      fireEvent.click(figure);
      expect(dialog.getByText(`${name} · ${label} · ${value}`, { ignore: "[hidden] *" })).toBeVisible();
      expect([label, name, MEANING[label!]!(shownEvents())]).toEqual([label, name, value]);
      expect(shownEvents().every(event => !event.isVoided)).toBe(true);
      checked.add(label!);
      figures++;
      fireEvent.click(dialog.getByRole("button", { name: "Summary" }));
    }
    fireEvent.click(toggle().querySelector("button")!);
  }
  expect([...checked].sort()).toEqual(Object.keys(MEANING).sort());
  expect(figures).toBeGreaterThan(40);
}, 30_000);

test("1571 · sides stay as recorded, a zero healer stays, the pool counts its members once and the arithmetic is separate", async () => {
  const { user, dialog } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  // PCs are open, everyone else is a band with a count.
  expect(tableRows()).toEqual(["Mira PC", "Orin PC", "Seren PC"]);
  openSides();
  expect(tableRows()).toEqual(["Mira PC", "Orin PC", "Seren PC", "Hale NPC", "Goblins Group",
    "Guard Creature", "Hale NPC", "Guard Creature", "Chest —", "Courier NPC"]);
  const seren = dialog.getByRole("row", { name: /^Seren PC/ });
  expect(within(seren).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["0", "5", "7"]);
  await user.click(dialog.getByRole("button", { name: /Goblins Group/ }));
  expect(dialog.getByRole("row", { name: /^Member unknown/ })).toHaveTextContent("Member unknown5—0");
  expect(dialog.getByRole("button", { name: "View Goblins · Damage dealt in log" })).toHaveTextContent("11");

  // Every sort keeps the sides in their order.
  await user.click(dialog.getByRole("button", { name: "Combatant" }));
  expect(tableRows().slice(0, 3)).toEqual(["Mira PC", "Orin PC", "Seren PC"]);

  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  const kill = entries()[6]!;
  expect(kill.querySelector("summary")).toHaveTextContent("Turn 1MiraGuard−10 HP · Killed");
  expect(within(kill as HTMLElement).getByText("14 damage applied to Guard")).toBeInTheDocument();
  expect([...kill.querySelectorAll("ul li")].map(item => item.textContent)).toEqual(["10 HP lost", "2 temp HP absorbed", "2 overkill"]);
  expect(entries()[7]!.querySelector("summary")).toHaveTextContent("Absorbed");
  expect(within(entries()[3] as HTMLElement).getByText("2 overhealing")).toBeInTheDocument();
  expect(screen.getByText("Voided")).toBeInTheDocument();
});

test("two combatants of one name keep their own entries", async () => {
  const { user, dialog } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  openSides();
  for (const [at, dealt] of [[0, 4], [1, 1]] as const) {
    const guard = () => dialog.getAllByRole("button", { name: /Guard Creature/ })[at]!;
    await user.click(guard());
    await user.click(dialog.getByRole("button", { name: "View all Guard · Damage dealt in log" }));
    expect(shownEvents().map(event => event.effectiveAmount)).toEqual([dealt]);
    await user.click(dialog.getByRole("button", { name: "Summary" }));
    await user.click(guard());
  }
});

test("a player is told who is a PC and nothing that sets a disguised creature apart, and gets no controls", async () => {
  events = fight().filter(event => !event.isVoided);
  const { user, dialog } = await open({ isGm: false });
  await dialog.findByRole("table", { name: "Combatant statistics" });
  openSides();
  expect(tableRows()).toEqual(["Mira PC", "Orin PC", "Seren PC", "Hale ", "Goblins Group", "Guard ", "Hale ", "Guard ", "Chest ", "Courier "]);
  const icon = (name: RegExp) => dialog.getAllByRole("button", { name })[0]!.querySelectorAll("svg")[1]!.innerHTML;
  expect(icon(/^Chest/)).toBe(icon(/^Guard/));
  expect(dialog.queryByRole("button", { name: /unattributed/ })).toBeNull();
  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  expect(screen.queryByText(/^Turn \d/)).toBeNull();
  expect(screen.queryByRole("combobox", { name: /Source for/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^(Void|Restore)/ })).toBeNull();
});

test("a failed refresh keeps the results, sort, open rows, open entry and focus, says so and offers Retry", async () => {
  const { user, dialog, refresh } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  await user.click(dialog.getByRole("button", { name: "Combatant" }));
  await user.click(dialog.getByRole("button", { name: "Combatant" }));
  await user.click(dialog.getByRole("button", { name: /Mira PC/ }));
  const order = tableRows();
  failure = 500;
  await refresh();
  expect(dialog.getByRole("alert")).toHaveTextContent("Couldn’t refresh. These are the last results.");
  expect(tableRows()).toEqual(order);
  expect(order[0]).toBe("Seren PC");
  expect(dialog.getByRole("button", { name: /Mira PC/ })).toHaveAttribute("aria-expanded", "true");
  expect(dialog.getByRole("button", { name: /Mira PC/ })).toHaveFocus();

  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  const first = () => entries()[0]!.querySelector("details")!;
  await user.click(first().querySelector("summary")!);
  failure = null;
  await user.click(dialog.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
  expect(first().open).toBe(true);
  // The pressed button is gone with the notice.
  expect(document.activeElement).not.toBe(document.body);
  await user.click(dialog.getByRole("button", { name: "Summary" }));
  expect(tableRows()).toEqual(order);
  expect(dialog.getByRole("button", { name: /Mira PC/ })).toHaveAttribute("aria-expanded", "true");
});

test("an open combatant that is gone after a refresh takes its detail with it, and focus stays in the dialog", async () => {
  const { user, dialog, refresh } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  await user.click(dialog.getByRole("button", { name: /Seren PC/ }));
  act(() => dialog.getByRole("button", { name: "View Seren · Healing done in log" }).focus());
  // Every entry of Seren's is gone.
  events = events.filter(event => event.sourceName !== "Seren" && event.targetName !== "Seren");
  await refresh();
  expect(tableRows()).toEqual(["Mira PC", "Orin PC"]);
  expect(dialog.queryByRole("button", { name: /View Seren/ })).toBeNull();
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
});

test("another run, or a fight the reader lost, retires what was shown and never comes back under it", async () => {
  const { dialog, refresh } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  runId = "next";
  await refresh();
  expect(dialog.getByRole("alert")).toHaveTextContent("This fight is no longer available.");
  expect(dialog.queryByRole("table")).toBeNull();
  expect(dialog.queryByRole("heading", { name: "Greywatch Pass" })).toBeNull();
  // Not even when the same run is read again.
  runId = "fight";
  await refresh();
  expect(dialog.queryByRole("table")).toBeNull();
});

test("a fight that is gone on a refresh drops its results instead of offering Retry", async () => {
  const { dialog, refresh } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  failure = 404;
  await refresh();
  expect(dialog.getByRole("alert")).toHaveTextContent("This fight is no longer available.");
  expect(dialog.queryByRole("table")).toBeNull();
  expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("the board's run refuses another run's statistics from the first read", async () => {
  const { dialog } = await open({ expectedRun: "board" });
  expect(await dialog.findByRole("alert")).toHaveTextContent("This fight is no longer available.");
  expect(dialog.queryByRole("table")).toBeNull();
});

test("an empty fight, a failed first read and a filter without matches are told apart", async () => {
  failure = 500;
  events = [];
  const { user, dialog, refresh } = await open();
  expect(await dialog.findByRole("alert")).toHaveTextContent("Failed to load encounter statistics.");
  failure = null;
  await user.click(dialog.getByRole("button", { name: "Retry" }));
  expect(await dialog.findByRole("heading", { name: "No statistics recorded" })).toBeInTheDocument();
  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  expect(dialog.getByRole("heading", { name: "No combat events recorded." })).toBeInTheDocument();

  events = [record(1, "damage", "unknown", mira, 3)];
  await refresh();
  await user.click(dialog.getByRole("tab", { name: "Summary" }));
  await user.click(dialog.getByRole("button", { name: /unattributed hit/ }));
  await user.click(dialog.getByRole("button", { name: /^Void event/ }));
  expect(await dialog.findByRole("heading", { name: "No unattributed damage." })).toBeInTheDocument();
});

test("the second click of a double click and a held Enter do not undo a correction", async () => {
  const { user, dialog } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  await user.click(entries()[0]!.querySelector("summary")!);
  const button = () => within(entries()[0] as HTMLElement).getByRole("button", { name: /^(Void|Restore) event/ });
  await user.click(button());
  await waitFor(() => expect(button()).toHaveTextContent("Restore"));
  await waitFor(() => expect(button()).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(button(), { detail: 2 });
  expect(fireEvent.keyDown(button(), { key: "Enter", repeat: true })).toBe(false);
  expect(patches).toEqual([{ isVoided: true }]);
});

test("a correction whose reply is lost reads the fight again and sends nothing twice", async () => {
  server.use(http.patch("/api/dnd5e/encounters/20/combat-events/:id", async ({ request }) => {
    patches.push(await request.json() as UpdateCombatEventRequest);
    events = events.map((event, at) => at ? event : { ...event, isVoided: true });
    return Response.error();
  }));
  const { user, dialog } = await open();
  await dialog.findByRole("table", { name: "Combatant statistics" });
  await user.click(dialog.getByRole("tab", { name: "Combat Log" }));
  await user.click(entries()[0]!.querySelector("summary")!);
  await user.click(within(entries()[0] as HTMLElement).getByRole("button", { name: /^Void event/ }));
  expect(await within(entries()[0] as HTMLElement).findByRole("button", { name: /^Restore event/ })).toBeInTheDocument();
  expect(dialog.getByRole("alert")).toBeInTheDocument();
  expect([reads, patches.length]).toEqual([2, 1]);
});
