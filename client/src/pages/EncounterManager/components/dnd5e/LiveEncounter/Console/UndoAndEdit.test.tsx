import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CombatEventRecord } from "shared/DTO/combatStats.js";
import type { EncounterHistory, HistoryAction, HistoryEntry, HistoryPreview, RecordedInput } from "shared/DTO/encounterHistory.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { linkedDamage, settleDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { finishBoundary, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { replayTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { notesRead } from "src/test/msw/prepReads.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { fightId, previewHandler } from "../../Shared/damagePreviewFixture.js";
import { GmLiveEncounter } from "../GmLiveEncounter.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const NAMES = ["Vex", "Seren", "Orin", "Guard 4", "Guard 5"];
const [VEX, SEREN, ORIN, GUARD, OTHER] = [0, 1, 2, 3, 4];
const url = "/api/dnd5e/encounters/7/history";
const socket = () => fakeSocket("/encounter");
const member = (instanceId: number) => ({ instanceId, templateId: instanceId ? 100 : 101 });
const by = (instanceId: number) => ({ kind: "combatant" as const, instanceId });

/** Vex acts. The hit on record has been applied to this board. */
function fight(change: (board: DnD5eEncounterState) => void = () => {}) {
  const board = normalizeDnD5eEncounterState(state(5, { id: 7, version: 5 }));
  board.entityStates.forEach((entity, index) => Object.assign(entity, { templateId: member(index).templateId, displayName: NAMES[index], maxHp: 30, currentHp: 30,
    initiative: [22, 17, 12, 8, 6][index], initiativeEntered: true }));
  change(board);
  const live = rosterState(board);
  live.currentTurn = 0;
  live.roster.schedule = { ...live.roster.schedule, occurrence: { id: 1, position: "actor:0", reached: 22 }, remaining: ["actor:1", "actor:2", "actor:3", "actor:4"] };
  live.turnGeneration = 1;
  return live as DnD5eEncounterState;
}
const hp = (id: number, values: object) => (board: DnD5eEncounterState) => { Object.assign(board.entityStates[id], values); };

type Fact = Extract<RecipientDefenses, { status: "known" }>["defenses"][number];
const known = (id: number, ...defenses: Fact[]) => ({ recipient: member(id), facts: { targetId: id, status: "known" as const, defenses } });
const table = (id: number, settledAmount: number) => ({ recipient: member(id), facts: { targetId: id, status: "settled" as const }, share: "full" as const, settledAmount });
const fire: Fact = { damageType: "fire", kind: "resistance" };
const base = { encounterId: 7, runId: fightId, source: member(ORIN), actionSource: by(ORIN) } as const;
const roll = { ...base, mode: "rolled", expression: "9+5", portions: [{ amount: 9, damageType: "slashing" }, { amount: 5, damageType: "fire" }] } as const;
const hit = (request: DamageRequest): RecordedInput => ({ type: "damage", request });
const simple = hit({ ...base, mode: "rolled", expression: "8", portions: [{ amount: 8 }], recipients: [{ ...known(GUARD), share: "full" }] });
const event = (more: Partial<CombatEventRecord> = {}) => ({ id: 1, eventType: "damage", rawAmount: 8, effectiveAmount: 8, tempHpAbsorbed: 0, sourceKind: "combatant", sourceInstanceId: ORIN,
  sourceName: "Orin", sourceGroup: null, targetInstanceId: GUARD, correctedFrom: null, actor: null, isVoided: false, ...more } as CombatEventRecord);

/** What the server holds: one action that was applied, what it was entered with, and the board without it. */
type World = {
  board: DnD5eEncounterState; before: DnD5eEncounterState; input: RecordedInput | null; events: CombatEventRecord[]; review: boolean;
  effective: boolean; lastReversalId: string | null; defenses: Record<number, Fact[]>; inputs?: () => Response | undefined; blocked?: boolean;
};
let world: World;
beforeEach(() => {
  world = { board: fight(hp(GUARD, { currentHp: 22 })), before: fight(), input: simple, events: [event()], review: false, effective: true, lastReversalId: null, defenses: {} };
});
const preview = (): HistoryPreview => ({ encounterId: 7, runId: fightId, version: world.board.version, kind: world.effective ? "undo" : "redo", anchorOperationId: "hit",
  targets: [{ operationId: "hit", expectedLastReversalId: world.lastReversalId }] });
const entry = (): HistoryEntry => ({ operationId: "hit", version: 5, round: 1, createdAt: "2026-11-01", actorUserId: 1, source: "gm", summary: "Damage 8", affected: [],
  results: world.events.map(item => ({ instanceId: item.targetInstanceId, name: NAMES[item.targetInstanceId], event: item })), isEffective: world.effective, reversal: null,
  correction: world.blocked ? { ok: false, reason: "dependency" } : { ok: true, preview: preview(), review: world.review, outcomes: [{ kind: "hp", instanceId: GUARD, name: "Guard 4", before: 22, after: 30 }] } });
const others = (): HistoryEntry[] => [{ ...entry(), operationId: "old", version: 4, summary: "Older", results: [], isEffective: false, correction: null }];

type Request = { baseVersion: number; requestedEvents: { type: string; values: Record<string, unknown> }[] };
const requests = () => socket().emitsOf("encounter:request").map(args => args[0] as Request);
const events = () => requests().at(-1)!.requestedEvents;

async function open() {
  installLayoutApis();
  installMatchMedia(1440);
  const template = (templateId: number, name: string) => ({ templateId, name, role: "creature", controllerUserIds: [] as number[], controllerRevision: 3,
    createdAt: "2026-01-01", source: "MM", hp: 30, ac: 15, speeds: { walk: 30 }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 12, cha: 10 } });
  server.use(
    previewHandler(() => world.board.version, targetId => ({ targetId, status: "known", defenses: world.defenses[targetId] ?? [] })), notesRead,
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active", description: "", location: "", difficulty: "", createdAt: "2026-11-01" }] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [template(100, "Guard"), template(101, "Vex")] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get(url, ({ request }) => json({ encounterId: 7, version: world.board.version, phase: "running", runId: fightId, nextCursor: null,
      entries: [entry(), ...others()].filter(({ isEffective }) => isEffective || request.url.includes("undone=show")),
      undone: { count: world.effective ? 1 : 2, last: world.effective ? null : entry() } } satisfies EncounterHistory)),
    http.get(`${url}/hit`, () => world.inputs?.() ?? json({ encounterId: 7, runId: fightId, version: world.board.version, entry: entry(), lastReversalId: world.lastReversalId, input: world.input } satisfies HistoryAction)),
  );
  const { queryClient } = (() => {
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(world.board) }));
    socket().autoAck("encounter:leave", () => ({ success: true }));
    return renderWithProviders(<KeyboardShortcutsProvider><GmLiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /></KeyboardShortcutsProvider>,
      { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) });
  })();
  const user = userEvent.setup();
  /** The board the server broadcasts. */
  const show = (next: DnD5eEncounterState) => act(async () => {
    world.board = next;
    queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: structuredClone(next) });
    void queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(7) });
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  /** The next board, with the action undone or restored on it. */
  const reversed = (effective = false) => {
    world.effective = effective;
    world.lastReversalId = `r${world.board.version}`;
    return { ...structuredClone(effective ? world.board : world.before), version: world.board.version + 1 };
  };
  socket().autoAck("encounter:request", () => ({ success: true }));
  await waitFor(() => expect(button(/Next Turn/)).toBeEnabled(), { timeout: 4000 });
  /** Expands the action in Activity, where its input is read. */
  const look = async () => {
    if (!screen.queryByRole("region", { name: "Activity" })) await user.click(button(/^Activity/));
    await user.click(await tray().findByRole("button", { name: new RegExp(world.events.length ? "hit |Damage ·|healed|gave" : "^Damage 8") }));
    return screen.findByRole("button", { name: "Undo and edit" });
  };
  const edit = async () => {
    const control = await look();
    await waitFor(() => expect(control).toBeEnabled());
    await user.click(control);
    await waitFor(() => expect(requests()).toHaveLength(1));
    await show(reversed());
  };
  return { user, show, reversed, look, edit };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const form = () => within(screen.getByRole("form", { name: "Action targets" }));
const amount = () => screen.getByLabelText("Target amount");
const submit = () => form().getAllByRole("button").find(element => element.getAttribute("type") === "submit")!;
const tray = () => within(screen.getByRole("region", { name: "Activity" }));

type Sent = { type: string; values: unknown }[];
const review = (request: DamageRequest): Sent => [{ type: "reviewDamage", values: request }];
const mixed: DamageRequest = { ...roll, recipients: [{ ...known(SEREN, fire), share: "half" }, { ...known(GUARD), share: "zero" }, { ...known(OTHER, fire), share: "full", finalAmount: 3 }] };
const guarded: DamageRequest = { ...roll, source: member(VEX), actionSource: by(VEX), guardedDamageTargetId: VEX, recipients: [{ ...known(VEX), share: "full" }, { ...known(GUARD), share: "full" }] };
const ruled: DamageRequest = { ...roll, recipients: [{ ...known(GUARD, { ...fire, conditionNote: "While raging" }), share: "full", rulings: [{ damageType: "fire", outcome: "resistance" }] }] };
const resolved: DamageRequest = { ...base, mode: "resolved", expression: "14", amount: 14, recipients: [{ ...known(GUARD), share: "half" }, { ...known(OTHER), share: "full" }] };
const values = (type: Exclude<RecordedInput, { request: unknown }>["type"], value: number, ids: number[], source: number | null): RecordedInput =>
  ({ type, amount: value, targets: ids.map(id => ({ recipient: member(id), source: source === null ? null : by(source) })) });
test.each<[string, RecordedInput, Sent, ((board: DnD5eEncounterState) => void)?]>([
  ["portions, shares and a final amount", hit(mixed), review(mixed)],
  ["the guard on whoever acts", hit(guarded), review(guarded)],
  ["a ruling", hit(ruled), review(ruled)],
  ["an amount resolved before", hit(resolved), review(resolved)],
  ["a player's one amount for all", hit({ ...base, mode: "settled", recipients: [table(GUARD, 6), table(OTHER, 6)] }),
    review({ ...base, mode: "resolved", expression: "6", amount: 6, recipients: [{ ...known(GUARD), share: "full" }, { ...known(OTHER, fire), share: "full" }] })],
  ["a player's roll with an amount from the table", hit({ ...roll, recipients: [{ ...known(GUARD), share: "full" }, table(OTHER, 3)] }),
    review({ ...roll, recipients: [{ ...known(GUARD), share: "full" }, { ...known(OTHER, fire), share: "full", finalAmount: 3 }] })],
  ["healing", values("heal", 7, [SEREN, GUARD], ORIN), [SEREN, GUARD].map(targetId => ({ type: "heal", values: { targetId, amount: 7, source: by(ORIN) } })), hp(SEREN, { currentHp: 9 })],
  ["temporary HP that replaced a higher amount", values("setTempHp", 5, [SEREN, GUARD], ORIN), [SEREN, GUARD].map(targetId => ({ type: "setTempHp", values: { targetId, tempHp: 5, source: by(ORIN) } })), hp(SEREN, { tempHp: 9 })],
  ["temporary HP cleared for two", values("setTempHp", 0, [SEREN, GUARD], ORIN), [SEREN, GUARD].map(targetId => ({ type: "setTempHp", values: { targetId, tempHp: 0, source: by(ORIN) } })),
    board => { hp(SEREN, { tempHp: 9 })(board); hp(GUARD, { tempHp: 4 })(board); }],
  ["a temporary HP correction", values("correctTempHp", 4, [GUARD], null), [{ type: "setTempHp", values: { targetId: GUARD, tempHp: 4, correction: true } }], hp(GUARD, { tempHp: 9 })],
  ["an exact HP that fells", values("setCurrentHp", 0, [GUARD], null), [{ type: "setCurrentHp", values: { targetId: GUARD, hp: 0 } }]],
])("untouched, Undo and edit sends the same request again · %s", async (_what, input, expected, change) => {
  world.before = fight(change);
  world.input = input;
  // The GM reads what the recorded facts were, and a resistance for the one whose amount came from the table.
  if ("request" in input) for (const { recipient, facts } of input.request.recipients) world.defenses[recipient.instanceId] = facts.status === "known" ? [...facts.defenses] : recipient.instanceId === OTHER ? [fire] : [];
  const { user, edit } = await open();
  await edit();
  expect(screen.queryByRole("region", { name: "Activity" })).toBeNull();
  await waitFor(() => expect(submit()).toBeEnabled());
  // A change that needs a look is looked at again.
  if (/^Review/.test(submit().textContent!)) await user.click(submit());
  await user.click(submit());
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(events()).toEqual(expected);
}, 15000);

/** Without a click, which the resizer of the panels takes for its own where nothing has a size. */
async function enter(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.clear(amount());
  amount().focus();
  await user.keyboard(value);
}
const press = async (user: ReturnType<typeof userEvent.setup>, control: HTMLElement) => {
  control.focus();
  await user.keyboard("{Enter}");
};
/** An entered hit on somebody, which is a draft with work in it. */
async function begin(user: ReturnType<typeof userEvent.setup>, name: string, value: string) {
  await user.click(button(`Deal damage to ${name}`));
  await enter(user, value);
}

test("the draft opens on the board after the Undo, keeps the queued source, and says what it replaces", async () => {
  const { user, look, show, reversed } = await open();
  const row = document.querySelector(`[data-roster-member="${OTHER}"]`)!;
  fireEvent.click(row, { altKey: true });
  expect(button(/^Next source · Guard 5/)).toBeVisible();
  await user.click(await look());
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(events()).toMatchObject([{ type: "history", values: { kind: "undo", targets: [{ operationId: "hit" }] } }]);
  // The server has answered and the board has not come yet. Its place is kept, so no other draft can take it.
  expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull();
  await user.click(button("Heal Seren"));
  expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull();
  await show(reversed());
  expect(form().getByRole("heading")).toHaveTextContent("Damage Guard 4");
  expect(form().getByText("Original hit undone")).toBeVisible();
  expect(form().getByText("Cancel leaves the hit undone. Redo remains available in Activity.")).toBeVisible();
  expect(form().getByRole("button", { name: "Source · Orin" })).toBeVisible();
  expect(amount()).toHaveFocus();
  expect(amount()).toHaveValue("8");
  expect(button(/^Next source · Guard 5/)).toBeVisible();
  // Nothing in it is changed yet, and it is still work that a press outside only sets aside.
  await user.keyboard("{Escape}");
  await user.click(button(/^Resume Damage · Guard 4/));
  expect(form().getByText("Original hit undone")).toBeVisible();
  await enter(user, "5");
  await waitFor(() => expect(submit()).toBeEnabled());
  await user.click(submit());
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(events()).toMatchObject([{ values: { expression: "5", actionSource: by(ORIN) } }]);
  expect(button(/^Next source · Guard 5/)).toBeVisible();
});

test("a held Enter and a double-click undo once, open once and apply nothing", async () => {
  const { user, look, show, reversed } = await open();
  await user.dblClick(await look());
  await show(reversed());
  expect(requests()).toHaveLength(1);
  expect(fireEvent.keyDown(amount(), { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(submit(), { detail: 2 });
  expect(requests()).toHaveLength(1);
});

test("Cancel leaves it undone: Activity as it was, with the keyboard on the Redo of that very action", async () => {
  const { user, look, show, reversed } = await open();
  await user.click(button(/^Activity/));
  await user.click(await screen.findByRole("button", { name: "Show undone (1)" }));
  await user.click(await look());
  await waitFor(() => expect(requests()).toHaveLength(1));
  await show(reversed());
  await press(user, form().getByRole("button", { name: "Cancel" }));
  expect(await tray().findByText("Orin hit Guard 4 · Left undone")).toBeVisible();
  expect(await tray().findByRole("button", { name: "Hide undone (2)" })).toBeVisible();
  await waitFor(() => expect(tray().getByRole("button", { name: "Redo" })).toHaveFocus());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(events()).toMatchObject([{ type: "history", values: { kind: "redo", targets: [{ operationId: "hit", expectedLastReversalId: "r5" }] } }]);
  await show(reversed(true));
  expect(await tray().findByText("Restored · Orin hit Guard 4")).toBeVisible();
});

test("one draft with work is set aside for it, and with two there is no Undo and edit but still an Undo", async () => {
  const { user, look, show, reversed } = await open();
  await begin(user, "Seren", "3");
  await user.click(button("Set aside"));
  await begin(user, "Guard 5", "4");
  const control = await look();
  await waitFor(() => expect(control).toHaveAccessibleDescription(/Two drafts have changes/));
  expect(control).toBeDisabled();
  expect(tray().getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(requests()).toHaveLength(0);
  await user.keyboard("{Escape}");
  await user.click(form().getByRole("button", { name: "Cancel" }));
  await user.click(button(/^Resume Damage · Seren/));
  await user.click(await look());
  await waitFor(() => expect(requests()).toHaveLength(1));
  await show(reversed());
  expect(amount()).toHaveValue("8");
  expect(screen.getByText("Set aside").parentElement).toHaveTextContent("Damage · Seren");
  // It stays what it is through an exchange with the other one.
  await user.click(button("Switch drafts"));
  expect(form().queryByText("Original hit undone")).toBeNull();
  await user.click(button("Switch drafts"));
  expect(form().getByText("Original hit undone")).toBeVisible();
});

test("an advance, its Undo and its Redo all clear the selection and the next source, and keep the pin and both drafts with what they replace", async () => {
  const { user, show, edit } = await open();
  await edit();
  await enter(user, "5");
  await user.keyboard("{Escape}");
  await user.click(button("Guard 4"));
  await user.click(screen.getAllByRole("button", { name: /^Pin entity/ })[0]);
  /** Vex and Seren take turns. Every one of them is a new generation, also the ones that come back. */
  const turn = (generation: number, acting: number) => {
    const next = structuredClone(world.board);
    next.version++;
    next.turnGeneration = generation;
    next.currentTurn = acting;
    next.roster!.schedule = { ...next.roster!.schedule, occurrence: { id: acting + 1, position: `actor:${acting}`, reached: [22, 17][acting] },
      remaining: ([1, 2, 3, 4] as const).filter(id => id > acting).map(id => `actor:${id}` as const) };
    return show(next);
  };
  for (const [generation, acting] of [[2, SEREN], [3, VEX], [4, SEREN]]) {
    const row = document.querySelector(`[data-roster-member="${OTHER}"]`)!;
    fireEvent.click(row, { ctrlKey: true });
    fireEvent.click(row, { altKey: true });
    expect(screen.getByText("1 selected")).toBeVisible();
    expect(button(/^Next source · Guard 5/)).toBeVisible();
    await turn(generation, acting);
    await screen.findByText(`Current turn: ${NAMES[acting]}`);
    expect(screen.queryByText("1 selected")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Next source · Guard 5/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Unpin entity/ })[0]).toBeVisible();
    expect(button(/^Resume Damage · Guard 4/)).toBeVisible();
  }
  // With a second one the board is out of reach, and a turn leaves both.
  await begin(user, "Seren", "3");
  await turn(5, VEX);
  expect(amount()).toHaveValue("3");
  await user.click(button("Switch drafts"));
  expect(form().getByText("Original hit undone")).toBeVisible();
  expect(form().getByText("Cancel leaves the hit undone. Redo remains available in Activity.")).toBeVisible();
  expect(amount()).toHaveValue("5");
  expect(form().getByRole("button", { name: "Source · Orin" })).toBeVisible();
});

test("a place that was filled while the Undo was on its way leaves it undone, and says so with its Redo", async () => {
  const { user, look, show, reversed } = await open();
  await begin(user, "Seren", "3");
  await user.click(button("Set aside"));
  // Opened and still empty, so it would make way. It is filled before the board comes.
  await user.click(button("Deal damage to Guard 5"));
  const control = await look();
  await waitFor(() => expect(control).toBeEnabled());
  await user.click(control);
  await waitFor(() => expect(requests()).toHaveLength(1));
  fireEvent.change(amount(), { target: { value: "4" } });
  await show(reversed());
  expect(await tray().findByText(/^Undone · Orin hit Guard 4 · Not opened to edit\. Two drafts have changes/)).toBeVisible();
  await waitFor(() => expect(tray().getByRole("button", { name: "Redo" })).toBeEnabled());
  expect(form().queryByText("Original hit undone")).toBeNull();
});

test("without an answer no draft opens, nothing is sent again, and the line tells once a read shows it", async () => {
  const { user, look, show, reversed } = await open();
  const control = await look();
  let release = () => {};
  const reading = new Promise<void>(done => { release = done; });
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  server.use(http.get(`${url}/hit`, async () => {
    await reading;
    return json({ encounterId: 7, runId: fightId, version: world.board.version, entry: entry(), lastReversalId: world.lastReversalId, input: world.input });
  }));
  await user.click(control);
  expect(await tray().findByText(/^No answer · Orin hit Guard 4\. Checking whether it was undone/)).toBeVisible();
  await show(reversed());
  expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull();
  await act(async () => release());
  expect(await tray().findByText(/^Undone · Orin hit Guard 4 · Not opened to edit, because no answer came/)).toBeVisible();
  expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull();
  expect(requests()).toHaveLength(1);
  // The place is free again.
  await user.keyboard("{Escape}");
  await user.click(button("Heal Seren"));
  expect(form().getByRole("heading")).toHaveTextContent("Heal");
});

test("while a lost answer is still looked into, other drafts open", async () => {
  const { user, look } = await open();
  const control = await look();
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  server.use(http.get(`${url}/hit`, () => new Promise<never>(() => {})));
  await user.click(control);
  expect(await tray().findByText(/^No answer · /)).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(button("Heal Seren"));
  expect(form().getByRole("heading")).toHaveTextContent("Heal");
});

test("a fight that starts again while the Undo is on its way gets no draft, and its places are free", async () => {
  const { user, look, show } = await open();
  await user.click(await look());
  await waitFor(() => expect(requests()).toHaveLength(1));
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ encounters: [] })));
  await show({ ...structuredClone(world.before), version: 6, phase: "setup" });
  server.use(http.get(url, () => json({ encounterId: 7, version: 8, phase: "running", runId: "00000000-0000-4000-8000-00000000000f", nextCursor: null, entries: [], undone: { count: 0, last: null } })));
  await show({ ...fight(), version: 8 });
  // The log of the new run has been read.
  await screen.findByRole("button", { name: /^Activity.*No activity yet/ });
  const heal = await screen.findByRole("button", { name: "Heal Seren" });
  await waitFor(() => expect(heal).toBeEnabled());
  expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull();
  await user.click(heal);
  expect(form().getByRole("heading")).toHaveTextContent("Heal");
});

test("a refusal opens nothing and keeps no place", async () => {
  const { user, look } = await open();
  const control = await look();
  socket().autoAck("encounter:request", () => ({ success: false, error: "Board changed" }));
  await user.click(control);
  expect(await tray().findByText("Not undone · Orin hit Guard 4. The board changed first. Press again.")).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(button("Heal Seren"));
  expect(form().getByRole("heading")).toHaveTextContent("Heal");
});

test("what needs a look is reviewed first, then opens", async () => {
  world.review = true;
  const { user, look, show, reversed } = await open();
  await user.click(await look());
  expect(requests()).toHaveLength(0);
  expect(tray().getByText("Guard 4 · HP")).toBeVisible();
  await user.click(tray().getByRole("button", { name: "Undo and edit" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  await show(reversed());
  expect(amount()).toHaveValue("8");
});

test("an action without inputs a form can hold has no Undo and edit, and one that could not be read says so", async () => {
  world.input = null;
  world.inputs = () => apiError(500, "No");
  const { user } = await open();
  await user.click(button(/^Activity/));
  await user.click(await screen.findByRole("button", { name: /Orin hit Guard 4/ }));
  expect(await tray().findByText(/^What was entered could not be read/)).toBeVisible();
  world.inputs = undefined;
  await user.click(tray().getByRole("button", { name: "Read again" }));
  await waitFor(() => expect(tray().queryByText(/could not be read/)).toBeNull());
  expect(tray().getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Undo and edit" })).toBeNull();
});

const credited = (name: string, instanceId: number, more: Partial<CombatEventRecord> = {}) => event({ sourceName: name, sourceInstanceId: instanceId, ...(instanceId !== ORIN && { correctedFrom: { kind: "combatant", name: "Orin" } as never }), ...more });
test("a corrected credit is offered in one press and never taken by itself, and an excluded hit counts anew", async () => {
  world.events = [credited("Seren", SEREN, { isVoided: true })];
  const { user, edit } = await open();
  await edit();
  expect(form().getByText("The original was excluded. This replacement will count in statistics.")).toBeVisible();
  expect(form().getByText(/^Credit was changed to/)).toHaveTextContent("Credit was changed to Seren. This replacement will credit Orin.");
  expect(form().getByRole("button", { name: "Source · Orin" })).toBeVisible();
  await user.click(form().getByRole("button", { name: "Use Seren" }));
  expect(form().getByRole("button", { name: "Source · Seren" })).toBeVisible();
  expect(form().queryByText(/^Credit was changed to/)).toBeNull();
  await waitFor(() => expect(submit()).toBeEnabled());
  await user.click(submit());
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(events()).toMatchObject([{ values: { actionSource: by(SEREN), expression: "8" } }]);
});

test.each<[string, CombatEventRecord[], string | undefined, string | undefined]>([
  ["both corrected to one", [credited("Seren", SEREN), credited("Seren", SEREN, { id: 2, targetInstanceId: OTHER })], "Both hits were credited to Seren. This replacement will credit Vex for every target.", "Use Seren"],
  ["only one of two corrected", [credited("Seren", SEREN), credited("Vex", VEX, { id: 2, targetInstanceId: OTHER, correctedFrom: null })], "The previous credits differ. This replacement will credit Vex for every target.", undefined],
  ["corrected to two of one name", [credited("Guard", GUARD), credited("Guard", OTHER, { id: 2, targetInstanceId: OTHER })], "The previous credits differ. This replacement will credit Vex for every target.", undefined],
  ["corrected to somebody who left", [credited("Troll", 77)], "Credit was changed to Troll. This replacement will credit Vex. Troll cannot be chosen now.", undefined],
  // Vex takes no credit for hitting themselves, which says nothing about the others.
  ["the guarded hit left out", [credited("Seren", SEREN), credited("", 0, { id: 2, targetInstanceId: VEX, sourceKind: "unknown", sourceInstanceId: null, correctedFrom: null })], "Credit was changed to Seren. This replacement will credit Vex.", "Use Seren"],
  ["nobody corrected", [credited("Vex", VEX, { correctedFrom: null })], undefined, undefined],
])("the credit of every result decides what is offered · %s", async (_what, results, said, offered) => {
  world.events = results;
  world.input = hit({ ...guarded, recipients: [{ ...known(VEX), share: "full" }, { ...known(GUARD), share: "full" }, { ...known(OTHER), share: "full" }] });
  const { user, edit } = await open();
  await edit();
  const note = form().queryByText(/credited to|credits differ|Credit was changed/);
  expect(note?.textContent).toBe(said);
  expect(form().queryByRole("button", { name: /^Use / })?.textContent).toBe(offered);
  if (!offered) return;
  // Whoever acts is no longer spared the credit, because somebody else is named.
  await user.click(form().getByRole("button", { name: offered }));
  await waitFor(() => expect(submit()).toBeEnabled());
  await user.click(submit());
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(events()[0].values).toMatchObject({ actionSource: by(SEREN) });
  expect(events()[0].values).not.toHaveProperty("guardedDamageTargetId");
});

test("who left and defenses that changed are asked about, and a source that is gone leaves Source open", async () => {
  world.input = hit({ ...roll, source: { instanceId: 77, templateId: 100 }, actionSource: by(77), recipients: [{ ...known(GUARD), share: "full" }, { ...known(66), share: "full" }] });
  const { user, edit } = await open();
  await edit();
  expect(form().getByText(/^No longer eligible: Unavailable combatant/)).toBeVisible();
  expect(submit()).toBeDisabled();
  await user.click(form().getByRole("button", { name: "Remove unavailable" }));
  expect(form().getByText(/Source unavailable\. Choose another source/)).toBeVisible();
  world.defenses[GUARD] = [fire];
  await user.click(form().getByRole("button", { name: "Source · Unavailable" }));
  await user.click(form().getByRole("button", { name: "Orin" }));
  expect(await form().findByText(/^Defenses changed · Guard 4/)).toBeVisible();
  expect(submit()).toBeDisabled();
  await user.click(form().getByRole("button", { name: "Use updated defenses" }));
  await waitFor(() => expect(submit()).toBeEnabled());
});

test("the draft goes on through a hit by a player, and says when its original was restored from another tab", async () => {
  const { user, edit, show, reversed } = await open();
  await edit();
  await enter(user, "5");
  const next = structuredClone(world.board);
  next.version++;
  next.entityStates[GUARD].currentHp = 26;
  await show(next);
  expect(await form().findByText("Guard 4 · 30/30 HP → 26/30 HP · After hit 21 HP")).toBeVisible();
  expect(amount()).toHaveValue("5");
  expect(form().getByText(/^Cancel leaves the hit undone/)).toBeVisible();
  world.blocked = true;
  await show({ ...world.board, version: world.board.version + 1 });
  expect(await form().findByText("Cancel leaves the hit undone. Later changes keep it from being restored for now.")).toBeVisible();
  world.blocked = false;
  await show(reversed(true));
  expect(await form().findByText("The original was restored. Applying this adds a second hit.")).toBeVisible();
  await press(user, form().getByRole("button", { name: "Cancel" }));
  // It is not undone any more, so nothing says that it was left so.
  await waitFor(() => expect(tray().queryByText(/Left undone/)).toBeNull());
  await waitFor(() => expect(tray().getByRole("button", { name: /Orin hit Guard 4/ })).toHaveFocus());
  expect(requests()).toHaveLength(1);
});

/** Burn by Vex on Seren and Guard 4, whose damage came due at the end of Vex's turn. */
function burning() {
  const live = rosterState(fight());
  projectBoard(live, changeEffects(live.effects!, live, { type: "apply", source: VEX, targets: [SEREN, GUARD].map(instanceId => ({ instanceId })), preset: { name: "Burn", damageTiming: { anchor: "source", boundary: "end" } } })!);
  const [end, start] = scheduledBoundaries(live, { type: "advance" });
  const finished = finishBoundary(live.effects!, end, [], [], false)!;
  const due = { ...replayTurn(live)!.state, version: 4 } as DnD5eEncounterState;
  projectBoard(due, triggerBoundary(finished.state, start, start.board));
  const link = { applicationId: due.effects!.applications[0].id, dueId: due.effects!.dueDamage!.at(-1)!.id };
  const board = structuredClone(due);
  board.version = 5;
  const { app } = linkedDamage(board.effects, board, link)!;
  projectBoard(board, settleDamage(board.effects!, link, 1, app.recipients.map(recipient => ({ recipient, outcome: { kind: "hit" as const, amount: 8, source: by(VEX) } }))));
  const request: DamageRequest = { ...base, source: member(VEX), actionSource: by(VEX), mode: "rolled", expression: "8", portions: [{ amount: 8 }], link,
    recipients: [{ ...known(SEREN), share: "full" }, { ...known(GUARD), share: "half" }] };
  Object.assign(world, { board, before: due, input: hit(request), review: true });
  return { link, request };
}

test("a hit of an effect opens as that hit, for whom the turn is due again, and Cancel leads to Activity", async () => {
  burning();
  const { user, look, show, reversed } = await open();
  await user.click(await look());
  await user.click(tray().getByRole("button", { name: "Undo and edit" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  await show(reversed());
  expect(form().getByText("Burn · Round 1 · End of Vex’s turn")).toBeVisible();
  await waitFor(() => expect(submit()).toBeEnabled());
  await user.click(form().getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await tray().findByText(/ · Left undone$/)).toBeVisible();
  await user.click(await tray().findByRole("button", { name: /redo$/i }));
  expect(tray().getByRole("heading", { name: "Review redo" })).toBeVisible();
});

test("an untouched hit of an effect is sent again with its link", async () => {
  const { request } = burning();
  const { user, look, show, reversed } = await open();
  await user.click(await look());
  await user.click(tray().getByRole("button", { name: "Undo and edit" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  await show(reversed());
  await waitFor(() => expect(submit()).toBeEnabled());
  await user.click(submit());
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(events()).toEqual(review(request));
});

test("when the turn of an effect is gone after the Undo no draft opens, and the line says why", async () => {
  burning();
  const { user, look, show, reversed } = await open();
  await user.click(await look());
  await user.click(tray().getByRole("button", { name: "Undo and edit" }));
  await waitFor(() => expect(requests()).toHaveLength(1));
  world.before = { ...world.before, effects: { ...world.before.effects!, dueDamage: [] } };
  await show(reversed());
  expect(await tray().findByText(/Not opened to edit\. The effect or its turn asks for no damage any more\.$/)).toBeVisible();
  expect(screen.queryByRole("form", { name: "Action targets" })).toBeNull();
  await waitFor(() => expect(tray().getByRole("button", { name: /redo$/i })).toBeEnabled());
});
