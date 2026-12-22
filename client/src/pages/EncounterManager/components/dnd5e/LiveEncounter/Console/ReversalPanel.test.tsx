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

test("the GM can undo one older hit or the turn while leaving a newer heal alone", async () => {
  server.use(http.get(url, () => json(page(heal, turn, hit))));
  const confirm = vi.fn(async () => true);
  const user = userEvent.setup();
  renderWithProviders(<Console {...scope} confirm={confirm} />);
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

test("rewind shows the complete chronological suffix and submits its exact guards once", async () => {
  const rewind = preview("rewind", "hit", "turn", "heal");
  rewind.targets[1].expectedLastReversalId = "redone";
  server.use(
    http.get(url, () => json(page(heal, turn, { ...hit, correction: { ok: false, reason: "dependency", blockerId: "heal" } }))),
    http.get(url + "/hit/rewind-preview", () => json({ ok: true, preview: rewind, actions: [hit, turn, heal] })),
  );
  const user = userEvent.setup();
  const done = Promise.withResolvers<boolean>();
  const confirm = vi.fn(() => done.promise);
  renderWithProviders(<Console {...scope} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Preview rewind from #5/));
  const list = await screen.findAllByRole("listitem");
  expect(list.map(item => item.textContent)).toEqual([
    expect.stringContaining("Wolf"), expect.stringContaining("Turn advanced"), expect.stringContaining("Healing"),
  ]);
  await user.dblClick(await button("Confirm rewind"));
  expect(confirm.mock.calls).toEqual([[rewind]]);
  await act(async () => done.resolve(true));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("another edit invalidates an open preview without silently retargeting it", async () => {
  server.use(
    http.get(url, () => json(page(hit))),
    http.get(url + "/hit/rewind-preview", () => json({ ok: true, preview: preview("rewind", "hit"), actions: [hit] })),
  );
  const user = userEvent.setup();
  const confirm = vi.fn(async () => true);
  const { rerender } = renderWithProviders(<Console {...scope} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Preview rewind/));
  expect(await button("Confirm rewind")).toBeEnabled();
  rerender(<Console {...scope} version={8} confirm={confirm} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed/);
  expect(screen.queryByRole("button", { name: "Confirm rewind" })).toBeNull();
  await user.keyboard("{Enter}");
  expect(confirm).not.toHaveBeenCalled();
});

test.each(["preview", "commit"])("a refused %s refreshes eligibility and keeps focus in the review", async stage => {
  let refused = false;
  const refuse = () => { refused = true; return false; };
  server.use(
    http.get(url, () => json(page(refused ? { ...hit, correction: { ok: false, reason: "handoff" } } : hit))),
    http.get(url + "/hit/rewind-preview", () => json({ ok: refuse(), reason: "unavailable" })),
  );
  const user = userEvent.setup();
  const confirm = vi.fn(async () => refuse());
  renderWithProviders(<Console {...scope} confirm={confirm} />);
  await expand(user);
  await user.click(await button(stage === "preview" ? /Preview rewind/ : /Undo #5/));
  if (stage === "commit") await user.click(await button("Confirm undo"));
  expect(await screen.findByRole("alert")).toHaveTextContent(stage === "preview" ? /unavailable/ : /refused/);
  await waitFor(() => expect(screen.getByRole("button", { name: "Close review" })).toHaveFocus());
  await user.keyboard("{Escape}");
  expect(await screen.findByText(/handoff/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Undo|rewind/i })).toBeNull();
  expect(confirm.mock.calls).toHaveLength(stage === "preview" ? 0 : 1);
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
  const { queryClient } = renderWithProviders(<Console {...scope} confirm={confirm} />);
  await expand(user);
  await user.click(await button(/Redo #6/));
  expect(within(screen.getByRole("dialog")).getAllByRole("listitem")).toHaveLength(2);
  await user.click(await button("Confirm redo"));
  expect(confirm.mock.calls).toEqual([[redo]]);
  ended = true;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(3) }); });
  expect(await screen.findByText(/Wolf/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Undo|Redo|rewind/i })).toBeNull();
});

test("collapsed redo follows the latest undo even when the original hit was older", async () => {
  const older = preview("redo", "hit");
  older.targets[0].expectedLastReversalId = "undo-hit";
  const newer = preview("redo", "turn");
  newer.targets[0].expectedLastReversalId = "undo-turn";
  server.use(http.get(url, () => json(page(
    { ...row("undo-hit", 7, "Undid action"), correction: null, reversal: "undo" },
    { ...row("undo-turn", 6, "Undid action"), correction: null, reversal: "undo" },
    { ...turn, version: 5, isEffective: false, correction: { ok: true, preview: newer } },
    { ...hit, version: 4, isEffective: false, correction: { ok: true, preview: older } },
  ))));
  const user = userEvent.setup();
  const confirm = vi.fn(async () => true);
  renderWithProviders(<Console {...scope} confirm={confirm} />);
  await user.click(await button("Redo"));
  expect(screen.getByRole("dialog")).toHaveTextContent("Wolf");
  await user.click(await button("Confirm redo"));
  expect(confirm.mock.calls).toEqual([[older]]);
});

test("losing write access retires the open review even if the same version reconnects", async () => {
  server.use(http.get(url, () => json(page(hit))));
  const user = userEvent.setup();
  const confirm = vi.fn(async () => true);
  const { rerender } = renderWithProviders(<Console {...scope} confirm={confirm} />);
  await user.click(await button("Undo"));
  expect(await button("Confirm undo")).toBeEnabled();
  rerender(<Console {...scope} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(<Console {...scope} confirm={confirm} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await button("Undo")).toBeEnabled();
  expect(confirm).not.toHaveBeenCalled();
});

test.each([[true, /^No answer\. It may have applied\. Check the board before repeating it\./], [false, /^Correction refused/]] as const)(
  "a correction without an answer (%s) is worded as unknown, a refusal as a refusal", async (unanswered, message) => {
    server.use(http.get(url, () => json(page(hit))));
    const user = userEvent.setup();
    renderWithProviders(<Console {...scope} confirm={async () => false} unanswered={() => unanswered} />);
    await expand(user);
    await user.click(await button(/Undo #5/));
    await user.click(await button("Confirm undo"));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

test("with nothing to undo, the running fight's footer shows Undo disabled", async () => {
  server.use(http.get(url, () => json(page())));
  renderWithProviders(<Console {...scope} confirm={vi.fn(async () => true)} />);
  expect(await button("Undo")).toBeDisabled();
});
