import { undo } from "@codemirror/commands";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { PastEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { CombatEventRecord, EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { NoteTreeDTO } from "shared/DTO/notes/types.js";
import { aggregateCombatEvents, computeAttributionSummary, sumBySide } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { recapBlock } from "shared/domain/notes/recapBlock.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { editorOf, noteText, selectNoteText, setNoteText } from "src/test/noteText.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { Notes } from "../Notes.js";

const path = "Session 3.md";
const tree: NoteTreeDTO = { configured: true, vaultId: "fixture-vault", truncated: false, notes: [{ path }], assets: [], pdfs: [] };
const fight = (id: number, name: string, runId: string | null): PastEncounterDTO => ({
  id, name, runId, endedAt: runId && new Date(2026, 11, 20 + id, 22).toISOString(), system: "dnd5e", campaignId: 1,
  description: "", location: "", difficulty: "", status: "completed", createdAt: "2026-12-01T00:00:00.000Z",
});
/** Mira hits the Spy, whom the players never saw. */
const hit = (effectiveAmount: number): CombatEventRecord => ({
  id: effectiveAmount, encounterId: 5, campaignId: 1, operationVersion: 1, roundNum: 1, turnIndex: 0, eventType: "damage",
  targetInstanceId: 1, targetEntityId: 21, targetName: "Spy", targetRole: "creature", targetSide: "enemy", targetGroup: null,
  sourceKind: "combatant", sourceInstanceId: 0, sourceEntityId: 20, sourceName: "Mira", sourceRole: "pc", sourceSide: "party", sourceGroup: null,
  actor: null, correctedFrom: null, recordedByUserId: null, rawAmount: effectiveAmount, effectiveAmount, tempHpAbsorbed: 0, overkillAmount: 0,
  causedDown: false, causedKill: true, deathSaveOutcome: null, isVoided: false, createdAt: "2026-12-25T20:00:00.000Z",
});
const target = { encounterId: 5, runId: "run-5" };

let events: CombatEventRecord[];
let statsAnswer: (() => Response) | null;
beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  localStorage.setItem("ttrpg:notes:autosave", "off");
  events = [hit(7)];
  statsAnswer = null;
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/campaigns/:id/encounter-history", () => json({ encounters: [fight(5, "Ambush", "run-5"), fight(4, "Old raid", "run-4"), fight(3, "Lost fight", null)] })),
    http.get("/api/campaigns/:id/stats", () => apiError(503, "Down")),
    http.get("/api/dnd5e/encounters/:id/stats", ({ params }) => {
      if (statsAnswer) return statsAnswer();
      const combatants = aggregateCombatEvents(events, "encounter");
      return json({
        runId: `run-${String(params.id)}`, encounterId: Number(params.id), campaignId: 1, encounterName: "Ambush", phase: "ended", totalRounds: 2,
        sideTotals: sumBySide(combatants), combatants, attribution: computeAttributionSummary(events), events, hiddenAtEnd: [1],
      } satisfies EncounterCombatStats);
    }),
  );
});

async function edit(content: string, at: number) {
  const user = userEvent.setup();
  server.use(http.get("/api/notes/note", () => json({ path, content, hash: "hash-0" })));
  renderWithProviders(<Notes />, { route: "/notes?note=Session+3.md", user: testUser(), campaigns: [testCampaign()] });
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  selectNoteText(text, at);
  return { user, text };
}
async function openRecap(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Insert" }));
  await user.click(screen.getByRole("button", { name: "Recap of a fight…" }));
  return screen.findByRole("dialog", { name: "Recap of a fight" });
}
const isClosed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

test("The recap is shown as it will be written, tells who was hidden, and goes in below the line as one undo step", async () => {
  const { user, text } = await edit("One\nTwo\n", 3);
  const dialog = await openRecap(user);
  expect(await within(dialog).findByText(/^Hidden from players: Spy\./)).toBeVisible();
  const markdown = within(dialog).getByRole("region", { name: "Markdown" });
  expect(within(markdown).getAllByText("hidden from players")).not.toHaveLength(0);
  expect(within(dialog).getByRole("region", { name: "In the note" })).toHaveTextContent("Spy, round 1, by Mira");
  expect(within(dialog).getByRole("button", { name: /Lost fight/ })).toBeDisabled();
  expect(within(dialog).getByRole("button", { name: /Lost fight/ })).toHaveTextContent("Nothing was recorded");

  await user.click(within(dialog).getByRole("button", { name: "Insert" }));
  await isClosed();
  const written = noteText(text);
  expect(written).toMatch(/^One\n\n%%ttrpg-recap 5 run-5 [\da-f]{8}%%\n\n### Ambush\n\n2026-12-25, 2 rounds\n/);
  expect(written).toMatch(/\n\n%%\/ttrpg-recap%%\n\nTwo\n$/);
  expect(written).not.toContain("hidden");
  await waitFor(() => expect(text).toHaveFocus());
  act(() => { undo(editorOf(text)); });
  expect(noteText(text)).toBe("One\nTwo\n");
});

test("Done again it is up to date, follows a correction where it stands, and once edited is replaced only on request", async () => {
  const { user, text } = await edit("One\n\nTwo\n", 4);
  await user.click(within(await openRecap(user)).getByRole("button", { name: /^Ambush/ }));
  await user.click(await screen.findByRole("button", { name: "Insert" }));
  await isClosed();

  let dialog = await openRecap(user);
  expect(await within(dialog).findByText("Already up to date")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

  events = [hit(9)];
  selectNoteText(text, 0);
  dialog = await openRecap(user);
  await user.click(await within(dialog).findByRole("button", { name: "Update the recap" }));
  await isClosed();
  expect(noteText(text)).toMatch(/^One\n\n%%ttrpg-recap[^]*\*\*Biggest hit:\*\* 9 to Spy[^]*%%\/ttrpg-recap%%\n\nTwo\n$/);

  const mine = noteText(text).replace("**Went down:** no one", "Mira laughed.");
  setNoteText(text, mine);
  dialog = await openRecap(user);
  await user.click(await within(dialog).findByRole("button", { name: "Keep mine" }));
  await isClosed();
  expect(noteText(text)).toBe(mine);

  dialog = await openRecap(user);
  await user.click(await within(dialog).findByRole("button", { name: "Replace" }));
  await isClosed();
  expect(noteText(text)).toBe(mine.replace("Mira laughed.", "**Went down:** no one"));
});

test.each([
  ["a table", "| A |\n| --- |\n| b |\n", 17, "Cannot insert inside a table"],
  ["a quote", "> Said\n", 4, "Cannot insert inside a quote"],
  ["code", "```\ncode\n```\n", 6, "Cannot insert inside code"],
])("In %s the menu says why nothing can go in", async (_name, content, at, reason) => {
  const { user } = await edit(content, at);
  await user.click(screen.getByRole("button", { name: "Insert" }));
  const item = screen.getByRole("button", { name: "Recap of a fight…" });
  expect(item).toHaveAttribute("aria-disabled", "true");
  expect(item).toHaveTextContent(reason);
});

test("A recap whose end is gone is left alone, and the box says so", async () => {
  const { user, text } = await edit(recapBlock(target, "Old").replace("%%/ttrpg-recap%%", "More"), 0);
  const before = noteText(text);
  const dialog = await openRecap(user);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("its end is missing");
  expect(within(dialog).getByRole("button", { name: "Insert" })).toBeDisabled();
  expect(noteText(text)).toBe(before);
});

test("Results that cannot be read can be asked for again, and a fight that was started again is not written", async () => {
  statsAnswer = () => apiError(503, "Down");
  const { user } = await edit("One\n", 3);
  const dialog = await openRecap(user);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("could not be loaded");
  statsAnswer = null;
  await user.click(within(dialog).getByRole("button", { name: "Try again" }));
  await within(dialog).findByRole("button", { name: "Insert" });

  statsAnswer = () => json({ runId: "another", encounterId: 4, campaignId: 1, encounterName: "Old raid", phase: "running", totalRounds: 1, sideTotals: sumBySide([]), combatants: [], attribution: computeAttributionSummary([]), events: [] } satisfies EncounterCombatStats);
  await user.click(within(dialog).getByRole("button", { name: /^Old raid/ }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("reset or started again");
  expect(within(dialog).queryByRole("button", { name: "Insert" })).toBeNull();
});
