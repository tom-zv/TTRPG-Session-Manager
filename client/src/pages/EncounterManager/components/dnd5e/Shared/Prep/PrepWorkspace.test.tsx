import { renderHook, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { PrepWorkspace } from "./PrepWorkspace.js";
import { usePartyAdditions } from "./usePartyAdditions.js";

type Row = { templateId: number; name: string; role: "pc" | "creature"; affiliation: string; hidden?: boolean; reserve?: boolean; copy?: number; score?: number };

const details = { controllerUserIds: [], controllerRevision: 1, createdAt: "", source: "homebrew", imported: false, locallyEdited: false,
  ac: 15, hp: 10, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } } as const;

function board(rows: Row[], overrides: Partial<DnD5eEncounter> = {}): DnD5eEncounter {
  const base = state(rows.length);
  return {
    ...base, phase: "setup", campaignId: 1, id: 9, name: "Ford", description: "", status: "planned", location: "",
    difficulty: "medium", createdAt: "", initiativeOrder: rows.map((_, i) => i),
    entities: rows.map((row, instanceId) => ({
      ...entity({ instanceId, templateId: row.templateId, hidden: row.hidden ?? false, inReserve: row.reserve ?? false,
        initiative: row.score ?? 0, initiativeEntered: row.score !== undefined }),
      ...details, name: row.name, role: row.role, affiliation: row.affiliation as never, copyNumber: row.copy ?? 1,
    })),
    ...overrides,
  } as DnD5eEncounter;
}

const actions = () => ({
  roster: { apply: vi.fn(async () => true) }, prep: { rollMissing: vi.fn(async () => true), reroll: vi.fn(async () => true) },
  global: { removeEntity: vi.fn(), start: vi.fn(async () => true), startWithOpeningHp: vi.fn(async () => true) },
  hp: { setHp: vi.fn(), setCurrentHp: vi.fn() },
}) as unknown as DnD5eEncounterActions & { global: { removeEntity: ReturnType<typeof vi.fn> } };

const noAdditions: Parameters<typeof PrepWorkspace>[0]["additions"] = { attribution: undefined, review: [] };

function render(encounter: DnD5eEncounter, extra: Partial<Parameters<typeof PrepWorkspace>[0]> = {}) {
  return renderWithProviders(<PrepWorkspace encounter={encounter} name="Ford" actions={actions()} userId={1} campaignId={1}
    editable addingParty={false} additions={noAdditions} playersSee={null} unanswered={() => false}
    addCombatants={() => undefined} onRenamed={() => undefined} {...extra} />, { user: testUser({ id: 1, isGm: true }) });
}

const templates = (rows: object[]) => server.use(
  http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 1, templates: rows })),
  http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 1, text: "Ambush from the east wall. ".repeat(10) })),
);

test("opening combatants group by side with the party first, reserves stay out, and setup shows no combat controls or pins", async () => {
  templates([{ templateId: 1, role: "pc", pcLevel: 4 }, { templateId: 2, role: "creature", cr: "1/4" }]);
  render(board([
    { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy", hidden: true, copy: 2 },
    { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy", copy: 1 },
    { templateId: 3, name: "Gate guard", role: "creature", affiliation: "neutral" },
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" },
    { templateId: 4, name: "Hound", role: "creature", affiliation: "enemy", reserve: true },
  ]));
  const sides = screen.getAllByRole("region").filter(region => ["Party", "Enemies", "Neutral"].includes(region.getAttribute("aria-label") ?? ""));
  expect(sides.map(side => side.getAttribute("aria-label"))).toEqual(["Party", "Enemies", "Neutral"]);
  expect(within(sides[1]).getAllByText("Scout")).toHaveLength(2);
  expect(within(sides[1]).getByText("Copy 2")).toBeInTheDocument();
  expect(within(sides[1]).getByText("Hidden")).toBeInTheDocument();
  expect(await screen.findByText("Level 4")).toBeInTheDocument();
  expect(screen.queryByText("Hound")).toBeNull();
  expect(screen.getByRole("button", { name: /Reserves · 1/ })).toBeInTheDocument();
  for (const control of [/pin/i, /damage/i, /heal/i, /next turn/i, /Initiative · \d+ missing/]) {
    expect(screen.queryByRole("button", { name: control })).toBeNull();
  }
  expect(screen.queryByRole("textbox", { name: /Initiative for/ })).toBeNull();
});

test("an empty board has one starting point, and Reserves stays reachable at zero", async () => {
  templates([]);
  const addCombatants = vi.fn();
  const user = userEvent.setup();
  render(board([]), { addCombatants });
  expect(screen.getAllByRole("button", { name: "Add combatants" })).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Add combatants" }));
  expect(addCombatants).toHaveBeenCalled();
  expect(screen.queryByText(/Opening estimate/)).toBeNull();
  await user.click(screen.getByRole("button", { name: /Reserves · 0/ }));
  expect(screen.getByText("No reserves waiting.")).toBeInTheDocument();
});

test("the estimate groups unknown XP and missing levels once, counts hidden enemies and drops a subset when Details closes", async () => {
  const user = userEvent.setup();
  templates([
    { templateId: 1, role: "pc", pcLevel: 4 }, { templateId: 5, role: "pc", pcLevel: null },
    { templateId: 2, role: "creature", cr: "1/4" }, { templateId: 6, role: "creature", cr: null },
  ]);
  render(board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" },
    { templateId: 5, name: "Orin", role: "pc", affiliation: "party" },
    { templateId: 2, name: "Scout", role: "creature", affiliation: "enemy", hidden: true },
    ...Array.from({ length: 9 }, () => ({ templateId: 6, name: "Wraith", role: "creature" as const, affiliation: "enemy" })),
  ]));
  const estimate = await screen.findByRole("region", { name: "Opening estimate" });
  await waitFor(() => expect(estimate).toHaveTextContent(/Unknown XP: Wraith ×9/));
  expect(estimate).toHaveTextContent(/Missing level: Orin/);
  expect(estimate).toHaveTextContent(/50 XP known · Unrated/);
  expect(estimate.textContent?.match(/Wraith/g)).toHaveLength(1);
  await user.click(within(estimate).getByRole("button", { name: "Details" }));
  const dialog = within(screen.getByRole("dialog"));
  await user.click(dialog.getByLabelText(/Scout/));
  expect(dialog.getByText("Selected").parentElement).toHaveTextContent(/No enemies|0 XP/);
  await user.keyboard("{Escape}");
  await user.click(within(screen.getByRole("region", { name: "Opening estimate" })).getByRole("button", { name: "Details" }));
  expect(within(screen.getByRole("dialog")).getByLabelText(/Scout/)).toBeChecked();
});

test("a failed estimate read shows at the estimate with a retry, and the roster stays usable", async () => {
  const user = userEvent.setup();
  server.use(http.get("/api/dnd5e/encounters/prep", () => apiError(500, "Down")),
    http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 0, text: "" })));
  render(board([{ templateId: 1, name: "Mira", role: "pc", affiliation: "party" }]));
  const estimate = await screen.findByRole("region", { name: "Opening estimate" });
  expect(await within(estimate).findByRole("alert")).toHaveTextContent("Budget unavailable.");
  expect(screen.getByRole("button", { name: "Mira" })).toBeEnabled();
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 1, templates: [{ templateId: 1, role: "pc", pcLevel: 3 }] })));
  await user.click(within(estimate).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(within(estimate).queryByRole("alert")).toBeNull());
});

test("inspect and return keep the roster, notes show an excerpt and a rename saves once", async () => {
  const user = userEvent.setup();
  templates([{ templateId: 1, role: "pc", pcLevel: 4 }]);
  let renamed: unknown;
  server.use(http.put("/api/dnd5e/encounters/9", async ({ request }) => { renamed = await request.json(); return json({}); }));
  const onRenamed = vi.fn();
  render(board([{ templateId: 1, name: "Mira", role: "pc", affiliation: "party" }]), { onRenamed });
  expect(await screen.findByText(/Ambush from the east wall\./)).toHaveTextContent(/…$/);
  await user.click(screen.getByRole("button", { name: "Mira" }));
  expect(screen.getByRole("button", { name: "← Overview" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: "← Overview" })).toBeNull();
  expect(screen.getByRole("button", { name: "Mira" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Rename" }));
  const input = screen.getByLabelText("Encounter name");
  await user.clear(input);
  await user.type(input, "  Ford at dawn {Enter}");
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Ford at dawn"));
  expect(renamed).toEqual({ data: { name: "Ford at dawn" } });
});

test("Remove added PCs without a record leaves every PC to the GM's own choice", async () => {
  const user = userEvent.setup();
  templates([]);
  const spy = actions();
  const encounter = board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" }, { templateId: 2, name: "Orin", role: "pc", affiliation: "party" },
  ]);
  render(encounter, { actions: spy, additions: { attribution: "unknown", review: [
    { instanceId: 0, name: "Mira", edited: [], dependents: [] }, { instanceId: 1, name: "Orin", edited: [], dependents: [] }] } });
  await user.click(screen.getByRole("button", { name: "Remove PCs…" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getAllByRole("checkbox").every(box => !(box as HTMLInputElement).checked)).toBe(true);
  expect(dialog.getByRole("button", { name: /Remove\s+selected/ })).toBeDisabled();
  await user.click(dialog.getByRole("checkbox", { name: /Orin/ }));
  await user.click(dialog.getByRole("button", { name: /Remove 1 selected/ }));
  expect(spy.global.removeEntity).toHaveBeenCalledTimes(1);
  expect(spy.global.removeEntity).toHaveBeenCalledWith(1);
});

test("the review follows the receipt of its own board, and without one every PC is an explicit choice", () => {
  const withPcs = board([{ templateId: 1, name: "Mira", role: "pc", affiliation: "party" }, { templateId: 2, name: "Orin", role: "pc", affiliation: "party" }]);
  const receipt = { encounterId: withPcs.id, ids: [1], added: new Map() };
  const exact = renderHook(() => usePartyAdditions(withPcs, { attribution: "exact", receipt }));
  expect(exact.result.current.attribution).toBe("exact");
  expect(exact.result.current.review.map(pc => pc.name)).toEqual(["Orin"]);
  const unknown = renderHook(() => usePartyAdditions(withPcs, { attribution: "unknown", encounterId: withPcs.id }));
  expect(unknown.result.current.review.map(pc => pc.name)).toEqual(["Mira", "Orin"]);
  // A record from another board is not this board's addition.
  expect(renderHook(() => usePartyAdditions(withPcs, { attribution: "unknown", encounterId: 99 })).result.current.attribution).toBeUndefined();
  expect(renderHook(() => usePartyAdditions(withPcs, undefined)).result.current.review).toEqual([]);
});

test("removing one of two shared additions names the other as a dependency until it leaves too", async () => {
  const user = userEvent.setup();
  templates([]);
  const spy = actions();
  const encounter = board([
    { templateId: 1, name: "Mira", role: "pc", affiliation: "party" }, { templateId: 2, name: "Orin", role: "pc", affiliation: "party" },
  ]);
  render(encounter, { actions: spy, additions: { attribution: "exact", review: [
    { instanceId: 0, name: "Mira", edited: [], dependents: [{ instanceId: 1, name: "Orin" }] },
    { instanceId: 1, name: "Orin", edited: [], dependents: [{ instanceId: 0, name: "Mira" }] }] } });
  await user.click(screen.getByRole("button", { name: "Remove added PCs" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByText(/Shares a turn with/)).toBeNull();
  await user.click(dialog.getByRole("checkbox", { name: /Orin/ }));
  expect(dialog.getByText(/Shares a turn with Orin/)).toBeInTheDocument();
});

test("a shared turn in prep keeps renaming its group and choosing its roller", async () => {
  templates([{ templateId: 2, role: "creature", cr: "1/4" }]);
  const user = userEvent.setup();
  installLayoutApis();
  const sent = actions();
  const roster = { version: 1 as const, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
    groups: [{ id: 1, name: "Pack", memberIds: [0, 1], rollerId: 0, initiative: 0, initiativeEntered: false }] };
  render(board([
    { templateId: 2, name: "Wolf", role: "creature", affiliation: "enemy", copy: 1 },
    { templateId: 2, name: "Wolf", role: "creature", affiliation: "enemy", copy: 2 },
  ], { roster }), { actions: sent });
  await user.click(screen.getByRole("button", { name: "Group settings for Pack" }));
  const dialog = screen.getByRole("dialog", { name: "Group settings for Pack" });
  await user.clear(within(dialog).getByLabelText("Name"));
  await user.type(within(dialog).getByLabelText("Name"), "Vanguard");
  await user.selectOptions(within(dialog).getByLabelText("Roller"), "1");
  await user.click(within(dialog).getByRole("button", { name: "Save group" }));
  expect(sent.roster.apply).toHaveBeenCalledWith(expect.any(Number), { type: "editGroup", groupId: 1, name: "Vanguard", rollerId: 1 });
});
