import { QueryClient } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { DnD5eEntityList } from "./DnD5eEntityList.js";
import { EffectBoard, type Board } from "./Effects/useEffectPicker.js";
import { BadgesWithView } from "src/test/causeView.js";
import { StatusBadges } from "./Effects/StatusBadges.js";
import { GraveMove } from "./graveMove.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state as fightState } from "shared/domain/encounters/dnd5e/testSupport.js";

const member = (instanceId: number, extra: Partial<DnD5eEntity> = {}, templateId = 1): DnD5eEntity => ({
  ...entity({ instanceId, templateId, displayName: `Guard ${instanceId}`, initiative: 20 - instanceId }),
  name: "Guard", role: "creature", affiliation: "enemy", createdAt: "", ac: 12, hp: 10, copyNumber: instanceId,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral", controllerUserIds: [],
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  source: "homebrew", imported: false, locallyEdited: false, ...extra,
});

function list(entities: DnD5eEntity[], extra: Partial<React.ComponentProps<typeof DnD5eEntityList>> = {}, groupIds: number[] = []) {
  installLayoutApis();
  const transmit = vi.fn(async () => {});
  const select = vi.fn();
  const bury = vi.fn();
  const view = render(<GraveMove value={bury}><DnD5eEntityList entities={entities} initiativeOrder={entities.map(e => e.instanceId)} rosterVersion={1}
    groups={groupIds.length ? [{ id: 1, name: "Watch", memberIds: groupIds, rollerId: groupIds[0], initiative: 20, initiativeEntered: true }] : []}
    mode="live" actions={DnD5eEncounterActions.create(new QueryClient(), 1, transmit)} actionSource={{ kind: "unknown" }}
    onSelectEntity={select} {...extra} /></GraveMove>);
  return { user: userEvent.setup(), transmit, select, bury, ...view };
}

const guards = (n: number) => Array.from({ length: n }, (_, i) => member(i + 1));

test("one-template groups show rows through four members and tiles from five, and a mixed group stays rows", () => {
  const four = list(guards(4), {}, [1, 2, 3, 4]);
  expect(screen.getAllByRole("button", { name: /^Deal damage to / })).toHaveLength(4);
  expect(screen.queryByLabelText(/^Copy /)).toBeNull();
  four.unmount();
  const five = list(guards(5), {}, [1, 2, 3, 4, 5]);
  expect(screen.getAllByLabelText(/^Copy \d+ · /)).toHaveLength(5);
  five.unmount();
  list([...guards(4), member(5, {}, 2)], {}, [1, 2, 3, 4, 5]);
  expect(screen.getAllByRole("button", { name: /^Deal damage to / })).toHaveLength(5);
});

test("a range across a folded group skips the hidden members and folding keeps the selected count", async () => {
  const toggle = vi.fn();
  const targets = { ids: [3, 4], allows: () => true, toggle, selected: [3, 4], members: [], draft: undefined, replace: vi.fn(), scope: "s" } as unknown as CombatTargets;
  const entities = [member(1, {}, 9), ...guards(6).slice(1).map(e => ({ ...e, instanceId: e.instanceId + 1 })), member(20, {}, 9)];
  const ids = entities.map(e => e.instanceId);
  const { user } = list(entities, { targets, initiativeOrder: ids, canMutate: true }, ids.slice(1, -1));
  await user.click(screen.getByRole("button", { name: /^Collapse/ }));
  expect(screen.getByRole("button", { name: "Expand · 2 selected" })).toBeInTheDocument();
  await user.keyboard("{Shift>}");
  await user.click(screen.getByRole("button", { name: "Guard 20" }));
  await user.keyboard("{/Shift}");
  const visible = toggle.mock.calls.at(-1)?.[3] as number[];
  expect(visible).toEqual([1, 20]);
});

test("the current turn, inspection and selection show together on one row", () => {
  list(guards(3), { currentTurn: 0, selectedEntityId: 1, targets: { ids: [1], allows: () => true, toggle: vi.fn(), selected: [1], members: [], draft: undefined } as unknown as CombatTargets });
  const row = document.querySelector("[data-roster-member='1']")!;
  expect(row.className).toMatch(/active/);
  expect(row.className).toMatch(/selected/);
  expect(row).toHaveAttribute("data-checked", "true");
  expect(row).toHaveAttribute("aria-pressed", "true");
});

test("Stable replaces the save pips until the GM resumes saves, even with both counts cleared", async () => {
  const { user, transmit } = list([member(1, { role: "pc", currentHp: 0, stable: true })]);
  expect(screen.getByText("Stable")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Set successes/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: /Resume death saves for Guard 1/ }));
  expect(transmit).toHaveBeenCalledWith({ type: "setDeathSaves", values: { targetId: 1, successes: 0, failures: 0 } });
});

test("players see legacy stability only on exact rows, and death takes precedence", () => {
  const down = { role: "pc", currentHp: 0, deathSaveSuccesses: 3 } as const;
  list([member(1, down), member(2, { ...down, exhaustion: 6 }), member(3, down),
    member(4, { ...down, conditions: [{ name: "Dead", duration: null, startedOnRound: null }] })],
  { gmView: false, canMutate: false, hpDisplayFor: row => row.instanceId === 3 ? "status" : "exact" });
  expect(screen.getAllByText("Stable")).toHaveLength(1);
  expect(screen.getAllByTitle(/Dead.*awaiting/)).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /Resume death saves/ })).toBeNull();
});

test("Down and Dead offer the Grave in its reserved space, Dying keeps its saves and the damage press stays put", async () => {
  const dying = member(3, { role: "pc", currentHp: 0, settings: { combat: { deathSaves: true } } } as Partial<DnD5eEntity>);
  const begin = vi.fn();
  const targets = { ids: [], selected: [], members: [], allows: () => true, toggle: vi.fn(), begin, draft: undefined } as unknown as CombatTargets;
  const { user, bury } = list([member(1), member(2, { currentHp: 0 }), dying], { targets });
  expect(document.querySelectorAll("[data-grave-slot]")).toHaveLength(3);
  expect(screen.getAllByRole("button", { name: /to the grave$/ })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Move Guard 2 to the grave" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: /set successes to/i }).length).toBeGreaterThan(0);
  const damage = screen.getAllByRole("button", { name: /^Deal damage to/ });
  const label = damage[0].getAttribute("aria-label");
  await user.click(damage[0]);
  expect(screen.getAllByRole("button", { name: /^Deal damage to/ })[0].getAttribute("aria-label")).toBe(label);
  expect(begin).toHaveBeenCalledWith("damage", expect.any(Number), "", undefined);
  await user.click(screen.getByRole("button", { name: "Move Guard 2 to the grave" }));
  expect(bury.mock.calls).toEqual([[2]]);
});

test("a click on empty row space or the name inspects and never opens Conditions", async () => {
  const open = vi.fn();
  const e = guards(2);
  const board = { viewer: { isGm: true, userId: 1, campaignId: 1 }, effects: undefined, members: e, open, targets: undefined } as unknown as Board;
  installLayoutApis();
  const select = vi.fn();
  const user = userEvent.setup();
  render(<EffectBoard.Provider value={board}><DnD5eEntityList entities={e} initiativeOrder={[1, 2]} mode="live"
    actions={DnD5eEncounterActions.create(new QueryClient(), 1, vi.fn(async () => {}))} actionSource={{ kind: "unknown" }} onSelectEntity={select} /></EffectBoard.Provider>);
  await user.click(document.querySelector("[data-roster-member='1']")!);
  await user.click(screen.getByText("Guard 2"));
  expect(select.mock.calls).toEqual([[1], [2]]);
  expect(open).not.toHaveBeenCalled();
});

test("a disguised copy on a player row carries the same mark as any other", () => {
  const plain = member(1);
  const disguised = member(2, { identity: { name: "Merchant", disguised: true, art: { kind: "token" } } } as unknown as Partial<DnD5eEntity>);
  list([plain, disguised], { gmView: false, canMutate: false, readOnly: true });
  const marks = document.querySelectorAll("[data-roster-member] svg");
  expect(marks).toHaveLength(2);
  expect(marks[0].outerHTML).toBe(marks[1].outerHTML);
  for (const row of document.querySelectorAll("[data-roster-member]")) {
    expect(row.querySelector("[data-tone]")).toBeNull();
  }
});

function tileBoard(extra: Record<string, unknown> = {}) {
  const begin = vi.fn();
  const mark = vi.fn(async () => true);
  const reread = vi.fn();
  const targets = { ids: [], allows: () => true, selected: [], members: [], draft: undefined, toggle: vi.fn(), replace: vi.fn(), begin, mark, reread,
    version: 4, seen: { version: 4, play: 4 }, scope: "s", ...extra } as unknown as CombatTargets;
  const entities = guards(5);
  const view = list(entities, { targets, canMutate: true }, [1, 2, 3, 4, 5]);
  return { ...view, begin, mark, reread, entities };
}

test("a tile's reaction is locked while another mark is in flight and offers the same recovery after a lost reply", async () => {
  const marking = { id: 3, pending: false, reading: true, failed: true, since: 0 };
  const { user, reread, mark } = tileBoard({ reaction: marking });
  const buttons = screen.getAllByRole("button", { name: /^Reaction ready/ });
  expect(buttons.filter(b => b.closest("[data-tile]")).every(b => b.hasAttribute("disabled"))).toBe(true);
  await user.click(screen.getByRole("button", { name: "Read the board again" }));
  expect(reread).toHaveBeenCalledTimes(1);
  expect(mark).not.toHaveBeenCalled();
});

// Real applications: Adhesive and Snare both make Seren (instance 0) Grappled, then three more conditions overflow four slots.
function seren(gm: boolean, hideSecond = false) {
  const snapshot = normalizeDnD5eEncounterState(fightState(8, { id: 7, version: 3 }));
  for (const [source, name] of [[1, "Adhesive"], [2, "Snare"]] as const) {
    projectBoard(snapshot, changeEffects(snapshot.effects!, snapshot, {
      type: "apply", source, preset: { name, conditions: [{ name: "grappled" }] }, targets: [{ instanceId: 0 }],
    })!);
  }
  if (hideSecond) snapshot.entityStates.find(m => m.instanceId === 2)!.hidden = true;
  const members = snapshot.entityStates.filter(m => gm || !m.hidden)
    .map(m => ({ ...m, name: m.instanceId === 0 ? "Seren" : m.instanceId === 2 ? "Mimic" : "Guard", displayName: undefined,
      ...(m.instanceId === 0 ? { conditions: [{ name: "Grappled" }, { name: "Poisoned" }, { name: "Prone" }, { name: "Blinded" }, { name: "Stunned" }] } : {}) })) as unknown as DnD5eEntity[];
  const board = { viewer: { isGm: gm, userId: 2, campaignId: 1 }, effects: snapshot.effects, members, selected: undefined,
    open: vi.fn(), targets: undefined } as unknown as Board;
  return { board, member: members.find(m => m.instanceId === 0)! };
}

test("two real causes of one condition show a count on the icon, name both everywhere, and stay apart from +N", async () => {
  const { board, member } = seren(true);
  const user = userEvent.setup();
  render(<BadgesWithView board={board} member={member} slots={4} />);
  const trigger = screen.getByRole("button", { name: /^Inspect Seren/ });
  // Five conditions in four slots: three icons and +2. The hand carries its own 2.
  expect(trigger).toHaveTextContent("+2");
  expect(within(trigger).getAllByText("2").some(node => node.getAttribute("aria-hidden") === "true")).toBe(true);
  expect(trigger.getAttribute("aria-label")).toMatch(/Grappled ×2 from Adhesive \(Guard\), Snare \(Mimic\)/);
  expect(trigger.getAttribute("title")).toMatch(/Grappled · From Adhesive \(Guard\), Snare \(Mimic\)/);
  // The two effects are the hand's causes, not unrelated entries.
  expect(trigger.getAttribute("title")?.split("\n")).toHaveLength(5);
  // Keyboard focus shows the same lines, and the trigger takes focus back after the details close.
  await user.tab();
  expect(trigger).toHaveFocus();
  expect(document.querySelector('[aria-hidden="true"][class*="hint"]')?.textContent).toMatch(/Grappled · From Adhesive \(Guard\), Snare \(Mimic\)/);
  await user.keyboard("{Enter}");
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
});

test("a player is told the causes by the names they may know", () => {
  const { board, member } = seren(false, true);
  render(<EffectBoard.Provider value={board}><StatusBadges member={member} slots={4} /></EffectBoard.Provider>);
  const label = screen.getByRole("button", { name: /^Inspect Seren/ }).getAttribute("aria-label") ?? "";
  expect(label).toMatch(/Grappled ×2 from .*\(Guard\), Snare \(Unavailable combatant\)/);
  expect(label).not.toMatch(/Mimic/);
});

test("a disguised source is named by its public name, never its creature or private label", () => {
  const { board, member } = seren(false);
  Object.assign(board.members.find(m => m.instanceId === 2)!, { displayName: "Chest", privateLabel: "West alcove", identity: { name: "Chest", disguised: true, art: { kind: "token" } } });
  render(<EffectBoard.Provider value={board}><StatusBadges member={member} slots={4} /></EffectBoard.Provider>);
  const trigger = screen.getByRole("button", { name: /^Inspect Seren/ });
  expect(trigger.getAttribute("aria-label")).toMatch(/Snare \(Chest\)/);
  expect(trigger.getAttribute("aria-label")! + trigger.getAttribute("title")).not.toMatch(/Mimic|West alcove/);
});

function drive(entities: DnD5eEntity[], extra: Record<string, unknown> = {}, groupIds = [1, 2, 3, 4, 5], props: Partial<React.ComponentProps<typeof DnD5eEntityList>> = {}) {
  const begin = vi.fn();
  const mark = vi.fn(async () => true);
  const reread = vi.fn();
  const targets = { ids: [], allows: () => true, selected: [], members: [], draft: undefined, toggle: vi.fn(), replace: vi.fn(), begin, mark, reread,
    version: 4, seen: { version: 4, play: 4 }, scope: "s", ...extra } as unknown as CombatTargets;
  const transmit = vi.fn(async () => {});
  const bury = vi.fn();
  installLayoutApis();
  const ui = (list: DnD5eEntity[], more: Partial<React.ComponentProps<typeof DnD5eEntityList>> = {}) => <GraveMove value={bury}><DnD5eEntityList entities={list}
    initiativeOrder={list.map(e => e.instanceId)} rosterVersion={1} targets={targets} canMutate mode="live"
    groups={[{ id: 1, name: "Watch", memberIds: groupIds, rollerId: groupIds[0], initiative: 20, initiativeEntered: true }]}
    actions={DnD5eEncounterActions.create(new QueryClient(), 1, transmit)} actionSource={{ kind: "unknown" }}
    onSelectEntity={vi.fn()} {...props} {...more} /></GraveMove>;
  const view = render(ui(entities));
  return { user: userEvent.setup(), targets, begin, mark, reread, transmit, bury, ui, ...view };
}

test("a tile's HP is the Damage action; the touch Heal keeps its place and address through zero, a Dead member and healing", async () => {
  const entities = guards(5);
  const { user, begin, ui, rerender } = drive(entities);
  const damage = () => screen.getByRole("button", { name: /^Damage copy 2 · Guard 2/ });
  const place = () => screen.getByRole("button", { name: "Heal copy 2 · Guard 2" }).parentElement?.outerHTML;
  const before = place();
  expect(damage()).toHaveAccessibleName("Damage copy 2 · Guard 2 · 10 of 10 HP");
  await user.click(damage());
  expect(begin).toHaveBeenCalledWith("damage", 2, "", { version: 4, play: 4 });
  const at = (hp: number, extra: Partial<DnD5eEntity> = {}) => entities.map(e => e.instanceId === 2 ? { ...e, currentHp: hp, ...extra } : e);
  rerender(ui(at(0)));
  expect(screen.getByRole("button", { name: "Move Guard 2 to the grave" })).toBeInTheDocument();
  expect(place()).toBe(before);
  await user.click(damage());
  expect(begin).toHaveBeenLastCalledWith("damage", 2, "", { version: 4, play: 4 });
  rerender(ui(at(0, { role: "pc", deathSaveFailures: 3, settings: { combat: { deathSaves: true } } } as Partial<DnD5eEntity>)));
  expect(screen.getByRole("button", { name: "Move Guard 2 to the grave" })).toBeInTheDocument();
  expect(place()).toBe(before);
  rerender(ui(at(0, { role: "pc", deathSaveFailures: 1, settings: { combat: { deathSaves: true } } } as Partial<DnD5eEntity>)));
  expect(screen.queryByRole("button", { name: "Move Guard 2 to the grave" })).toBeNull();
  rerender(ui(at(10)));
  expect(screen.queryByRole("button", { name: /to the grave$/ })).toBeNull();
  expect(place()).toBe(before);
  await user.click(screen.getByRole("button", { name: "Heal copy 2 · Guard 2" }));
  expect(begin).toHaveBeenLastCalledWith("heal", 2, "", { version: 4, play: 4 });
});

test("an open draft makes a tile's own controls inert; ending it gives the same tile back, for exactly that copy", async () => {
  const entities = guards(5).map(e => e.instanceId === 3 ? { ...e, currentHp: 0 } : e);
  const { user, transmit, bury, ui, rerender, targets } = drive(entities, { draft: { action: "damage", ids: [4], pending: false } });
  const grave = () => screen.getByRole("button", { name: "Move Guard 3 to the grave", hidden: true });
  const own = () => [grave(), screen.getByRole("button", { name: "Heal copy 3 · Guard 3", hidden: true })];
  for (const control of own()) expect(control.closest("[inert]")).not.toBeNull();
  // Choosing the tile as a target still works.
  await user.click(screen.getByRole("button", { name: "Copy 3 · Guard 3" }));
  expect(targets.toggle).toHaveBeenCalledWith(3);
  // So does the HP button: with an editor open it chooses the target and opens nothing twice.
  const hp = screen.getByRole("button", { name: /^Target copy 3 · Guard 3/ });
  expect(hp).toHaveAttribute("aria-pressed", "false");
  await user.click(hp);
  expect(targets.toggle).toHaveBeenCalledTimes(2);
  expect(transmit).not.toHaveBeenCalled();
  rerender(ui(entities, { targets: { ...targets, draft: undefined } as unknown as CombatTargets }));
  for (const control of own()) expect(control.closest("[inert]")).toBeNull();
  await user.click(grave());
  expect(bury.mock.calls).toEqual([[3]]);
});

test("a mixed group opens in named rows and can still switch to tiles that name each creature", () => {
  const five = guards(5);
  const { ui, rerender } = drive(five);
  expect(screen.getByRole("button", { name: "Tiles" })).toHaveAttribute("aria-pressed", "true");
  const mixed = [...five.slice(0, 4), member(5, {}, 2)];
  rerender(ui(mixed));
  expect(screen.getByRole("button", { name: "Rows" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByLabelText(/^Copy \d+ · /)).toBeNull();
  expect(screen.getAllByRole("button", { name: /^Deal damage to / })).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Tiles" }));
  expect(screen.getAllByLabelText(/^Copy \d+ · /)).toHaveLength(5);
  expect(screen.getByText("Guard 5")).toBeInTheDocument();
  rerender(ui(five));
  expect(screen.getAllByLabelText(/^Copy \d+ · /)).toHaveLength(5);
});

test("the inspected tile number is the one marked, a selected tile is filled whole and the fallback detail is not inspected", () => {
  const { ui, rerender } = drive(guards(5), { ids: [4], selected: [4] }, [1, 2, 3, 4, 5], { selectedEntityId: 2 });
  const tile = (id: number) => document.querySelector(`[data-tile='${id}']`)!;
  expect(tile(2)).toHaveAttribute("data-inspected");
  expect(tile(1)).not.toHaveAttribute("data-inspected");
  expect(tile(4)).toHaveAttribute("data-checked", "true");
  expect(screen.getByRole("button", { name: "Copy 2 · Guard 2" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Copy 1 · Guard 1" })).toHaveAttribute("aria-pressed", "false");
  // Another combatant outside the group is inspected: no tile is, though a member is still shown in detail.
  rerender(ui(guards(5), { selectedEntityId: 9 }));
  expect(document.querySelector("[data-inspected]")).toBeNull();
  expect(document.querySelectorAll("[aria-pressed='true'][data-entity-instance-id]").length).toBe(0);
});
