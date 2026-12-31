import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { newDraft, type ActionDraft } from "../components/dnd5e/Shared/UseAction/useDraft.js";
import { useCombatTargets } from "./useCombatTargets.js";

const members = [{ ...entity({ instanceId: 0, templateId: 1 }) }] as never;

function setup() {
  const heading = { current: null };
  return renderHook(() => useCombatTargets({
    scope: "board", phase: "running", members, seen: { version: 5, play: 5 }, actionSource: { kind: "unknown" }, heading,
  }));
}

test("a sender that throws leaves the draft to review, like one that answers false", async () => {
  const { result } = setup();
  act(() => result.current.begin("damage", 0, "3"));
  await act(async () => { await result.current.submit(async () => { throw new Error("socket gone"); }); });
  expect(result.current.draft).toMatchObject({ failed: true, ids: [0], input: "3" });
  expect(result.current.draft?.unconfirmed).toBeFalsy();
});

test("a synchronous throw is handled the same way", async () => {
  const { result } = setup();
  act(() => result.current.begin("damage", 0, "3"));
  await act(async () => { await result.current.submit(() => { throw new Error("boom"); }); });
  expect(result.current.draft?.failed).toBe(true);
});

test("a draft holds through private versions and is sent for the newest, and any other change leaves it on its own", async () => {
  const heading = { current: null };
  const { result, rerender } = renderHook(({ seen }) => useCombatTargets({
    scope: "board", phase: "running", members, seen, actionSource: { kind: "unknown" }, heading,
  }), { initialProps: { seen: { version: 5, play: 5 } } });
  const sent: number[] = [];
  const send = async (_: number[], version: number) => { sent.push(version); return false; };
  act(() => result.current.begin("setTempHp", 0, "3"));
  rerender({ seen: { version: 7, play: 5 } });
  expect(result.current.outdated).toBe(false);
  await act(() => result.current.submit(send));
  act(() => result.current.review());
  rerender({ seen: { version: 9, play: 6 } });
  expect(result.current.outdated).toBe(true);
  await act(() => result.current.submit(send));
  expect(sent).toEqual([7, 7]);
});

test("a second draft waits unchanged while the board is read again after a lost reply, slowly or without success", async () => {
  const heading = { current: null };
  const gm = { options: [{ key: "unknown", label: "Unattributed", source: { kind: "unknown" } }], runId: "run", turnName: "Seren" } as never;
  let finish!: () => void;
  const recheck = () => new Promise<void>(resolve => { finish = resolve; });
  const { result, rerender } = renderHook(props => useCombatTargets({
    gm, scope: "board", phase: "running", members, seen: { version: 5, play: 5 }, actionSource: { kind: "unknown" }, heading,
    lastSendUnconfirmed: () => true, recheck, ...props,
  }), { initialProps: { syncs: 1, readFailed: false } });
  act(() => result.current.begin("damage", 0, "16"));
  act(() => result.current.dismiss());
  act(() => result.current.begin("setTempHp", 0));
  act(() => result.current.enter("5"));
  act(() => result.current.decide([0], { use: true }));
  let sends = 0;
  await act(() => result.current.submit(async () => { sends++; return false; }));
  const waiting = { action: "damage", input: "16", ids: [0] };
  const unknown = { input: "5", failed: true, unconfirmed: true, choices: { 0: { use: true } } };
  expect(result.current.draft).toMatchObject(unknown);
  expect(result.current.held).toMatchObject(waiting);
  // Reading: nothing may be decided yet, and an exchange loses neither side.
  expect(result.current.checked).toBe(false);
  act(() => result.current.review());
  act(() => result.current.swap());
  expect(result.current.draft).toMatchObject(waiting);
  expect(result.current.held).toMatchObject(unknown);
  act(() => result.current.swap());
  await act(async () => finish());
  rerender({ syncs: 1, readFailed: true });
  act(() => result.current.review());
  expect(result.current.draft).toMatchObject(unknown);
  expect(result.current.held).toMatchObject(waiting);
  // A read that worked releases the review. Sending is still another decision.
  rerender({ syncs: 2, readFailed: false });
  expect(result.current.checked).toBe(true);
  act(() => result.current.review());
  expect(result.current.draft).toMatchObject({ input: "5", failed: false, unconfirmed: false });
  expect(result.current.held).toMatchObject(waiting);
  expect(sends).toBe(1);
});

test.each(["phase", "scope"])("a new %s ends both drafts, also when it moves the balance a choice was made on", part => {
  const heading = { current: null };
  const gm = { options: [], runId: "run", turnName: "Seren" } as never;
  const at = (tempHp: number) => [{ ...entity({ instanceId: 0, templateId: 1 }), tempHp }] as never;
  const { result, rerender } = renderHook(props => useCombatTargets({
    gm, seen: { version: 5, play: 5 }, actionSource: { kind: "unknown" }, heading, ...props,
  }), { initialProps: { scope: "board", phase: "running" as "running" | "setup", members: at(6) } });
  for (const amount of ["5", "4"]) {
    act(() => result.current.begin("setTempHp", 0));
    act(() => result.current.enter(amount));
    act(() => result.current.decide([0], { use: true }));
    if (amount === "5") act(() => result.current.dismiss());
  }
  expect([result.current.held?.input, result.current.draft?.input]).toEqual(["5", "4"]);
  rerender({ scope: part === "scope" ? "other" : "board", phase: part === "phase" ? "setup" : "running", members: at(0) });
  expect([result.current.held, result.current.draft]).toEqual([undefined, undefined]);
});

/** Three members, any of whom can be off the board, which a GM or a player reads. */
function trio(gm = true, graves = false) {
  const all = [0, 1, 2].map(instanceId => entity({ instanceId, templateId: 1, maxHp: 10, currentHp: 5 }));
  const view = renderHook(({ away }: { away: number[] }) => useCombatTargets({
    ...(gm ? { gm: { campaignId: 1, encounterId: 1, runId: "r", options: [], sidePanelElement: null, turnName: "", advancing: false, partyRevision: 0, retryRun: () => {}, graves: [], linked: () => undefined, nameOf: String,
      buried: all.filter(member => graves && away.includes(member.instanceId)) as never } }
      : { player: { turnName: "" } }),
    scope: "board", phase: "running", members: all.filter(member => !away.includes(member.instanceId)) as never,
    seen: { version: 5 + away.length, play: 5 }, actionSource: { kind: "unknown" }, heading: { current: null },
  }), { initialProps: { away: [] as number[] } });
  return { ...view, target: () => view.result.current };
}
const pick = (target: () => ReturnType<typeof useCombatTargets>, ids: number[], action: "damage" | "heal" = "heal") => {
  act(() => target().begin(action, ids[0], "3"));
  act(() => target().replace(ids));
};

test.each(["before opening", "while editing"])("whoever left %s takes along what was entered for them, and nobody else does", when => {
  const { target, rerender } = trio();
  if (when === "before opening") rerender({ away: [1] });
  act(() => { target().beginUse({ ids: [1, 2], use: { rows: [{ step: 0, target: 1, outcome: "landed" }, { step: 0, target: 2, outcome: "resisted" }],
    totals: { "0:0": { text: "12" } } } }); });
  if (when === "while editing") rerender({ away: [1] });
  expect(target().missing).toEqual([1]);
  act(() => target().review());
  expect(target().draft).toMatchObject({ ids: [2], use: { rows: [{ target: 2, outcome: "resisted" }], totals: { "0:0": { text: "12" } } } });
});

test("a use put back after a reload still waits for the look at the board that whoever left asked for", async () => {
  const { target } = trio();
  const use = { ...newDraft(), pick: { kind: "feature", featureId: "f" as never, use: "a" } as const, rows: [{ step: 0, target: 2 }] };
  act(() => target().restoreUses([{ use, ids: [2], left: [1], dirty: true }, { use: { ...use, useId: "other" }, ids: [0], dirty: true, held: true }]));
  expect(target()).toMatchObject({ ids: [2], missing: [1], held: { ids: [0], dirty: true } });
  let sent = 0;
  const send = async () => { sent++; return true; };
  await act(() => target().submit(send));
  expect(sent).toBe(0);
  act(() => target().review());
  await act(() => target().submit(send));
  expect(sent).toBe(1);
});

test("who was buried while a draft waited stays out after a return, until the GM reviews it", async () => {
  const { target, rerender } = trio();
  pick(target, [0, 1]);
  act(() => target().decide([1], { use: false }));
  act(() => target().dismiss(undefined, true));
  expect(target().held?.ids).toEqual([0, 1]);
  rerender({ away: [1] });
  rerender({ away: [] });
  expect(target().held).toMatchObject({ ids: [0], left: [1] });
  act(() => target().resume());
  expect(target()).toMatchObject({ ids: [0], missing: [1] });
  expect(target().departed.map(member => member.instanceId)).toEqual([1]);
  let sent = 0;
  const send = async () => { sent++; return true; };
  await act(() => target().submit(send));
  expect(sent).toBe(0);
  // Another edit is no review.
  act(() => target().edit({ input: "4" }));
  await act(() => target().submit(send));
  expect(sent).toBe(0);
  act(() => target().review());
  expect(target()).toMatchObject({ ids: [0], missing: [] });
  // Chosen again it comes back without what was decided for it before.
  act(() => target().toggle(1));
  expect(target().draft?.choices?.[1]).toBeUndefined();
  await act(() => target().submit(send));
  expect(sent).toBe(1);
});

test("a swap carries the mark of each draft, and an open one is marked like a held one", () => {
  const { target, rerender } = trio();
  pick(target, [0, 1]);
  act(() => target().dismiss(undefined, true));
  pick(target, [1, 2], "damage");
  rerender({ away: [1] });
  rerender({ away: [] });
  expect(target()).toMatchObject({ ids: [2], missing: [1] });
  act(() => target().swap());
  expect(target()).toMatchObject({ ids: [0], missing: [1] });
  act(() => target().review());
  act(() => target().swap());
  expect(target()).toMatchObject({ ids: [2], missing: [1] });
});

test.each(["open", "set aside"])("a player's draft that is %s forgets at once who left, and a return is not chosen while their place stands", how => {
  const { target, rerender } = trio(false);
  pick(target, [0, 1]);
  act(() => target().decide([1], { use: false }));
  const value = () => how === "open" ? target().draft! : target().held!;
  if (how === "set aside") act(() => { target().dismiss(undefined, true); });
  rerender({ away: [1] });
  expect(value()).toMatchObject({ ids: [0], left: [1], choices: {} });
  for (const entries of [value().people, value().hp, value().typed]) expect([...entries!.keys()]).not.toContain(1);
  expect(target().departed).toEqual([]);
  rerender({ away: [] });
  if (how === "set aside") act(() => target().resume());
  act(() => target().toggle(1));
  expect(target()).toMatchObject({ ids: [0], missing: [1] });
  act(() => target().removeLost(0));
  act(() => target().toggle(1));
  expect(target()).toMatchObject({ ids: [0, 1], missing: [] });
});

test("the hit of an effect keeps its turn when the board is taken away in doubt, and never pushes out a draft with changes", async () => {
  const heading = { current: null };
  const turn = (dueId: number) => ({ applicationId: 1, dueId, name: "Burn", origin: { instanceId: 0, trigger: document.body } });
  const app = { id: 1, source: 0, snapshot: { name: "Burn" }, recipients: [] };
  const gm = { options: [{ key: "0", label: "Seren", source: { kind: "combatant", instanceId: 0 } }], graves: [], runId: "run", turnName: "Seren",
    nameOf: () => "Seren", linked: () => ({ now: { app, due: null, open: [{ id: 2, instanceId: 0 }], settled: [] }, settled: [] }) } as never;
  const { result } = renderHook(() => useCombatTargets({
    gm, scope: "board", phase: "running", members, seen: { version: 5, play: 5 }, actionSource: { kind: "unknown" }, heading, lastSendUnconfirmed: () => true,
  }));
  act(() => { result.current.beginLinked(turn(1)); });
  act(() => result.current.enter("6"));
  act(() => { result.current.beginLinked(turn(2)); });
  act(() => result.current.enter("7"));
  let begun = true;
  act(() => { begun = result.current.beginLinked(turn(3)); });
  expect(begun).toBe(false);
  expect(result.current.draft).toMatchObject({ input: "7", link: { dueId: 2 } });
  expect(result.current.held).toMatchObject({ input: "6", link: { dueId: 1 } });
  await act(() => result.current.submit(async () => false));
  act(() => result.current.retire());
  expect(result.current.draft).toMatchObject({ input: "7", unconfirmed: true, link: { dueId: 2 }, sentTo: [0] });
});

test("a use without an answer is never dropped, only set aside, until the server was asked about it", async () => {
  const heading = { current: null };
  const { result } = renderHook(() => useCombatTargets({ scope: "board", phase: "running", members, seen: { version: 5, play: 5 }, actionSource: { kind: "unknown" }, heading,
    lastSendUnconfirmed: () => true }));
  const target = () => result.current;
  act(() => { target().beginUse({ ids: [0], use: { pick: { kind: "feature", featureId: "f" as never, use: "a" } } }); });
  const { useId } = target().draft!.use!;
  await act(() => target().submit(async () => false, { runId: "r", useId }));
  act(() => target().cancel());
  expect(target()).toMatchObject({ draft: undefined, held: { unconfirmed: true, use: { useId } } });
  // With the other place taken it stays where it is.
  act(() => { target().beginUse({ ids: [0], use: { pick: { kind: "feature", featureId: "g" as never, use: "a" } } }); });
  act(() => target().editUse(target().draft!.use!));
  act(() => target().swap());
  act(() => target().cancel());
  expect(target().draft!.use!.useId).toBe(useId);
  act(() => target().noteReceipt(useId, "absent"));
  act(() => target().cancel());
  expect(target().draft).toBeUndefined();
});

test.each(["request", "reload"])("somebody in the Grave stays where a %s brings them back, and leaves every other place", from => {
  const { target, rerender } = trio(true, true);
  rerender({ away: [1] });
  const use: ActionDraft = { ...newDraft(), pick: { kind: "feature", featureId: "f" as never, use: "a" }, rows: [{ step: 0, target: 1 }, { step: 1, target: 1 }],
    added: [{ kind: "life", becomes: "alive", text: "", targets: [1] }, { kind: "damage", text: "3", targets: [1, 2] }] };
  if (from === "request") {
    act(() => { target().beginUse({ ids: [], use }); });
    // Which steps bring back is known once the form has read the action. Nobody is let go of before that.
    act(() => target().pinUse(target().draft!.use!, { ...target().draft!.use!, active: 0, raising: [0] }));
  } else act(() => target().restoreUses([{ use: { ...use, active: 0, raising: [0] }, ids: [1], dirty: true }]));
  expect(target()).toMatchObject({ ids: [1], missing: [1], draft: { use: { rows: [{ step: 0, target: 1 }], added: [{ targets: [1] }, { targets: [2] }] } } });
  act(() => target().review());
  expect(target()).toMatchObject({ ids: [1], missing: [], draft: { use: { rows: [{ step: 0, target: 1 }] } } });
});
