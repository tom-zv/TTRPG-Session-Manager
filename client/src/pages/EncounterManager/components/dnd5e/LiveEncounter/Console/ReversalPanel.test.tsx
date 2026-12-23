import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import type { EncounterHistory, HistoryEntry, HistoryPreview } from "shared/DTO/encounterHistory.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { Console } from "./Console.js";

const url = "/api/dnd5e/encounters/3/history";
const scope = { userId: 1, campaignId: 2, encounterId: 3, version: 7 };
const preview = (kind: HistoryPreview["kind"], ...ids: string[]): HistoryPreview => ({
  encounterId: 3, runId: "fight", version: 7, kind, anchorOperationId: ids[0],
  targets: ids.map(operationId => ({ operationId, expectedLastReversalId: kind === "redo" ? "previous" : null })),
});
const row = (operationId: string, version: number, summary: string): HistoryEntry => ({
  operationId, version, summary, source: "player", actorUserId: 1, round: 2, createdAt: "", isEffective: true,
  affected: [], results: [], reversal: null, correction: { ok: true, preview: preview("undo", operationId) },
});
const hit = { ...row("hit", 5, "Damage 8"), affected: [{ instanceId: 1, name: "Wolf" }] };
const turn = row("turn", 6, "Turn advanced");
const heal = row("heal", 7, "Healing 4");
const page = (...entries: HistoryEntry[]): EncounterHistory => ({
  encounterId: 3, phase: "running", version: 7, runId: "fight", entries, nextCursor: null,
});
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const expand = async (user: ReturnType<typeof userEvent.setup>) => user.click(await button(/^Activity/));

test("a player can undo one older hit or their turn while leaving a newer heal alone", async () => {
  server.use(http.get(url, () => json(page(heal, turn, hit))));
  const confirm = vi.fn(async () => true);
  const user = userEvent.setup();
  renderWithProviders(<Console {...scope} isGm={false} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Undo #6/));
  await user.click(await button("Confirm undo"));
  await user.click(await button(/Undo #5/));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Damage 8 · Wolf");
  expect(dialog).not.toHaveTextContent("Healing");
  await user.click(await button("Confirm undo"));
  expect(confirm.mock.calls).toEqual([[preview("undo", "turn")], [preview("undo", "hit")]]);
});

test("another edit invalidates an open preview without silently retargeting it", async () => {
  server.use(http.get(url, () => json(page(hit))));
  const user = userEvent.setup();
  const confirm = vi.fn(async () => true);
  const { rerender } = renderWithProviders(<Console {...scope} isGm={false} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Undo #5/));
  expect(await button("Confirm undo")).toBeEnabled();
  rerender(<Console {...scope} isGm={false} version={8} confirm={confirm} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed/);
  expect(screen.queryByRole("button", { name: "Confirm undo" })).toBeNull();
  await user.keyboard("{Enter}");
  expect(confirm).not.toHaveBeenCalled();
});

test("a refused commit refreshes eligibility and keeps focus in the review", async () => {
  let refused = false;
  server.use(http.get(url, () => json(page(refused ? { ...hit, correction: { ok: false, reason: "handoff" } } : hit))));
  const user = userEvent.setup();
  const confirm = vi.fn(async () => { refused = true; return false; });
  renderWithProviders(<Console {...scope} isGm={false} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Undo #5/));
  await user.click(await button("Confirm undo"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/refused/);
  await waitFor(() => expect(screen.getByRole("button", { name: "Close review" })).toHaveFocus());
  await user.keyboard("{Escape}");
  expect(await screen.findByText(/handoff/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Undo/i })).toBeNull();
  expect(confirm).toHaveBeenCalledOnce();
});

test("player options follow the filtered entries and disappear on loss of control without revealing a blocker", async () => {
  let controlled = true;
  const own = { ...hit, isEffective: false, correction: { ok: true, preview: preview("redo", "hit") } } as const;
  server.use(http.get(url, () => json(page({ ...heal, actorUserId: 2, correction: null },
    controlled ? own : { ...own, correction: { ok: false, reason: "unavailable" } }))));
  const user = userEvent.setup();
  const confirm = vi.fn(async () => true);
  const { queryClient } = renderWithProviders(<Console {...scope} isGm={false} confirm={confirm} />);
  await expand(user);
  const redo = await button(/Redo #5/);
  expect(screen.queryByRole("button", { name: /^Undo|rewind/i })).toBeNull();
  await user.click(redo);
  controlled = false;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(3) }); });
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed/);
  await user.click(await button("Close review"));
  expect(await screen.findByText(/unavailable/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Redo/ })).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

test("Activity redo lists all original targets and ended activity has no corrections", async () => {
  const redo = preview("redo", "turn", "hit");
  const undone = (entry: HistoryEntry): HistoryEntry => ({
    ...entry, isEffective: false, correction: { ok: true, preview: redo },
  });
  let ended = false;
  server.use(http.get(url, () => json({ ...page(undone(turn), undone(hit)), phase: ended ? "ended" : "running" })));
  const user = userEvent.setup();
  const confirm = vi.fn(async () => true);
  const { queryClient } = renderWithProviders(<Console {...scope} isGm={false} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Redo #6/));
  expect(within(screen.getByRole("dialog")).getAllByRole("listitem")).toHaveLength(2);
  await user.click(await button("Confirm redo"));
  expect(confirm.mock.calls).toEqual([[redo]]);
  ended = true;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(3) }); });
  expect(await screen.findByText(/Wolf/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Undo|Redo/i })).toBeNull();
});

test("losing write access retires the open review even if the same version reconnects", async () => {
  server.use(http.get(url, () => json(page(hit))));
  const user = userEvent.setup();
  const confirm = vi.fn(async () => true);
  const { rerender } = renderWithProviders(<Console {...scope} isGm={false} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Undo #5/));
  expect(await button("Confirm undo")).toBeEnabled();
  rerender(<Console {...scope} isGm={false} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(<Console {...scope} isGm={false} confirm={confirm} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await button(/Undo #5/)).toBeEnabled();
  expect(confirm).not.toHaveBeenCalled();
});

test.each([[true, /^No answer\. It may have applied\. Check the board before repeating it\./], [false, /^Correction refused/]] as const)(
  "a correction without an answer (%s) is worded as unknown, a refusal as a refusal", async (unanswered, message) => {
    server.use(http.get(url, () => json(page(hit))));
    const user = userEvent.setup();
    renderWithProviders(<Console {...scope} isGm={false} confirm={async () => false} unanswered={() => unanswered} />);
    await expand(user);
    await user.click(await button(/Undo #5/));
    await user.click(await button("Confirm undo"));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });
