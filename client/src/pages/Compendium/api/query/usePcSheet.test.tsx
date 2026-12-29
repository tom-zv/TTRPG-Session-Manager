import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { rangerFixture } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { knight } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { guardianWolf, withHide } from "shared/domain/encounters/dnd5e/pcDruid/guardian.testSupport.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { boundNeris, nerisVoss, NERIS_IDS, reprojectSheet } from "../../components/pcSheet/testSupport/fixtures.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { useUpdateDnD5eEntity } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, renderWithProviders } from "src/test/render.js";
import { INVENTORY_KEYS } from "./inventoryKeys.js";
import { reconcileItemWrite } from "./itemCache.js";
import { MY_CHARACTER_KEYS } from "./myCharacterKeys.js";
import { PC_SHEET_KEYS } from "./pcSheetKeys.js";
import { reconcileSpellWrite } from "./spellCache.js";
import { usePcCatalogUsage } from "./usePcCatalog.js";
import { useItemUsage } from "./useItemQueries.js";
import { useSaveInventory } from "./useInventoryQueries.js";
import { invalidatePcSheetsForEntity, refreshPcSheet, usePcSheet } from "./usePcSheet.js";

const viewer = { userId: 2, isGm: false, campaignId: 1 };
const entityId = nerisVoss.entity.templateId;
const poolId = NERIS_IDS.initiatePool;
const key = PC_SHEET_KEYS.detail(viewer, entityId);
const command: PcSheetCommand = {
  kind: "spendPool", poolId, amount: 1, expected: { build: 3, play: 12 },
};

function deferred() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function spent(sheet: PcSheet) {
  return sheet.calculated.pools.find(pool => pool.id === poolId)?.current;
}

function serverSheet(initial = nerisVoss) {
  let sheet = structuredClone(initial);
  let revoked = false;
  let reads = 0;
  let writes = 0;
  const pendingReads: Promise<void>[] = [];
  const pendingWrites: Promise<void>[] = [];
  server.use(
    http.get("/api/dnd5e/entities/:id/pc-sheet", async () => {
      reads += 1;
      const answer = structuredClone(sheet);
      const denied = revoked;
      await pendingReads.shift();
      return denied ? apiError(404, "Character not found") : json(answer);
    }),
    http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      writes += 1;
      const submitted = await request.json() as PcSheetCommand;
      const conflict = "play" in submitted.expected && submitted.expected.play !== sheet.revisions.play;
      if (!conflict) {
        sheet = reprojectSheet(sheet, {
          play: { ...sheet.play, spent: { ...sheet.play.spent, [poolId]: 1 } },
          revisions: { ...sheet.revisions, play: sheet.revisions.play + 1 },
        });
      }
      const answer = structuredClone(sheet);
      await pendingWrites.shift();
      return conflict
        ? json({ message: "Already spent elsewhere.", reason: "stale", domain: "play", sheet: answer }, 409)
        : json(answer);
    }),
  );
  return {
    get reads() { return reads; },
    get writes() { return writes; },
    holdRead: (promise: Promise<void>) => pendingReads.push(promise),
    holdWrite: (promise: Promise<void>) => pendingWrites.push(promise),
    revoke: () => { revoked = true; },
    replace: (value: PcSheet) => { sheet = structuredClone(value); },
  };
}

describe("PC sheet scoped data", () => {
  test("a second Summon Fey cast sees the same award after the first command answer", async () => {
    const sheet = rangerFixture(15);
    const spell = sheet.build.spellSources[0].spells[0];
    spell.name = "Summon Fey";
    spell.level = 3;
    let current = reprojectSheet(sheet);
    // Model the server's per-copy projection on both GET and command responses.
    const answer = () => {
      current.calculated.spells[0].rangerGrant = "reinforcements";
      return json(current);
    };
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", answer),
      http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
        const result = applyPcSheetCommand(current, await request.json() as PcSheetCommand);
        if (!result.ok) return apiError(400, JSON.stringify(result.issue));
        current = reprojectSheet(current, { play: result.change.play, revisions: result.revisions });
        return answer();
      }),
    );
    const { result } = renderHookWithProviders(() => usePcSheet(viewer, sheet.entity.templateId));
    await waitFor(() => expect(result.current.data?.calculated.spells[0].rangerGrant).toBe("reinforcements"));
    for (const spent of [1, 2]) {
      const cached = result.current.latest()!;
      const copy = cached.calculated.spells[0];
      await act(async () => {
        const reply = await result.current.run({ kind: "cast", expected: cached.revisions,
          sourceId: copy.sourceId, spellId: copy.id, payment: { kind: "slot", poolId: "slot:3" } });
        expect(reply.kind).toBe("ok");
      });
      const after = result.current.latest()!.calculated;
      expect(after.pools.find(row => row.id === "slot:3")?.spent).toBe(spent);
      expect(after.spells[0].rangerGrant).toBe("reinforcements");
    }
  });

  test("a Wizard keeps received Innervate and then a Guardian form when newer gear overtakes the cast reply", async () => {
    const sheet = withHide(3, reprojectSheet(nerisVoss, {
      context: { ...nerisVoss.context, capabilities: { ...nerisVoss.context.capabilities, commands: ["druid"] } },
    }));
    const started = deferred();
    const held = deferred();
    let current: PcSheet = sheet;
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(current)),
      http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
        const command = await request.json() as PcSheetCommand;
        const result = applyPcSheetCommand(current, command, { druidBeasts: new Map([[8, guardianWolf]]) });
        if (!result.ok) {
          started.release();
          return apiError(400, JSON.stringify(result.issue));
        }
        current = reprojectSheet(current, { play: result.change.play, revisions: result.revisions });
        if (current.calculated.druidForm) {
          started.release();
          await held.promise;
        }
        return json(current);
      }),
    );
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.revisions).toEqual(sheet.revisions));
    await act(async () => {
      const answer = await result.current.run({ kind: "druid", expected: sheet.revisions,
        action: { kind: "receiveInnervate", confirmed: true } });
      expect(answer.kind).toBe("ok");
    });
    const gifted = result.current.latest()!;
    expect(gifted.calculated.pools).toContainEqual(expect.objectContaining({ id: "slot:innervate", current: 1 }));
    const inventory = { revision: gifted.revisions.inventory + 1,
      items: [...gifted.inventory.items, { rowId: "rope", name: "Rope", quantity: 1 }] };
    await act(async () => {
      const pending = result.current.run({ kind: "druid", expected: gifted.revisions,
        action: { kind: "guardian", rowId: "hide", inventoryRevision: gifted.revisions.inventory, beastId: 8 } });
      await started.promise;
      queryClient.setQueryData(INVENTORY_KEYS.projection(viewer, entityId), inventory);
      held.release();
      expect(await pending).toMatchObject({ kind: "ok", sheet: { inventory } });
    });
    const cached = result.current.latest()!;
    expect(cached.calculated).toMatchObject({ druidForm: { name: "Guardian Wolf" }, ac: { total: 17 }, speeds: { walk: 60 } });
    expect(cached.calculated.pools).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "slot:innervate", current: 1 }),
      expect.objectContaining({ label: "Feral Guardian · Polymorph", current: 0 }),
    ]));
    expect(cached.revisions).toMatchObject({ inventory: inventory.revision, play: gifted.revisions.play + 1 });
    expect(cached.vitals.tempHp).toBe(66);
  });

  test("a Paladin keeps Divine Shield as newer gear and zero HP change different parts of a reply", async () => {
    const base = knight(15);
    const pc = reprojectSheet(base, { entity: { ...base.entity, templateId: entityId } });
    const api = serverSheet(pc);
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.revisions).toEqual(pc.revisions));
    const play = { ...pc.play, paladin: { owner: pc.build.classes[0].id, effects: { smiteProtection: { rounds: 1 } },
      spells: [{ name: "Divine Shield", rounds: 1, revision: 10, detail: "Immune" }] } };
    const next = reprojectSheet(pc, { play, revisions: { ...pc.revisions, play: 10 } });
    api.replace(next);
    const inventory = { revision: pc.revisions.inventory + 1, items: [{ rowId: "rope", name: "Rope", quantity: 1 }] };
    queryClient.setQueryData(INVENTORY_KEYS.projection(viewer, entityId), inventory);
    await act(async () => { await refreshPcSheet(queryClient, viewer, entityId); });
    const shield = result.current.latest()!;
    expect(shield.inventory).toEqual(inventory);
    expect(shield.calculated.defenses.immune).toHaveLength(13);
    expect(shield.calculated.ac.total).toBe(pc.calculated.ac.total + 2);
    api.replace(reprojectSheet(next, { currentHp: 0, revisions: { ...next.revisions, play: 11 } }));
    await act(async () => { await refreshPcSheet(queryClient, viewer, entityId); });
    const down = result.current.latest()!;
    expect(down.inventory).toEqual(inventory);
    expect(down.calculated.ac.total).toBe(pc.calculated.ac.total);
    expect(down.calculated.saves.dex.derived).toBe(pc.calculated.saves.dex.derived - 3);
    expect(down.calculated.defenses.immune).toHaveLength(13);
  });

  test("Vampiric Blood keeps its working ceiling through cast, healing, late replies and release", async () => {
    const base = knight(15, "ebon");
    const pc = reprojectSheet(base, { entity: { ...base.entity, templateId: entityId }, currentHp: 60 });
    const api = serverSheet(pc);
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.revisions).toEqual(pc.revisions));
    const update = async (play: number, above?: number) => {
      const spells = above === undefined ? [] : [{ name: "Vampiric Blood", revision: 10, rounds: 10, detail: "Healing",
        focus: true as const, blood: { rank: 1, above } }];
      api.replace(reprojectSheet(pc, { currentHp: 60, revisions: { ...pc.revisions, play },
        play: { ...pc.play, paladin: { owner: pc.build.classes[0].id, spells } } }));
      await act(async () => { await refreshPcSheet(queryClient, viewer, entityId); });
      return result.current.latest()!.vitals;
    };
    expect(await update(10, 0)).toMatchObject({ maxHp: 70, currentHp: 60 });
    expect(await update(11, 7)).toMatchObject({ maxHp: 70, currentHp: 67 });
    expect(await update(10, 0)).toMatchObject({ maxHp: 70, currentHp: 67 });
    expect(await update(12)).toMatchObject({ maxHp: 60, currentHp: 60 });
    expect(await update(11, 7)).toMatchObject({ maxHp: 60, currentHp: 60 });
  });

  test("a refresh or newer inventory keeps active elixirs exactly once", async () => {
    const owner = nerisVoss.build.classes[0];
    const classId = owner.id;
    const base = reprojectSheet(nerisVoss, {
      inventory: [],
      build: {
        ...nerisVoss.build,
        classes: [{ ...owner, origin: { name: "Artificer", book: "EFA", catalogId: 31, choices: [] },
          subclass: { name: "Alchemist", book: "EFA", catalogId: 32, choices: [] }, level: 5 }],
        features: [{ ...nerisVoss.build.features[0], name: "Experimental Elixir",
          source: { name: "Experimental Elixir", book: "EFA", catalogId: 33 }, classId, category: "subclass" }],
      },
    });
    const api = serverSheet(base);
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.revisions).toEqual(base.revisions));
    api.replace(reprojectSheet(base, {
      play: { ...base.play, artificer: { classId, effects: ["Resilience", "Swiftness", "Flight"] } },
      revisions: { ...base.revisions, play: base.revisions.play + 1 },
    }));
    const bonuses = {
      ac: { total: base.calculated.ac.total + 1 },
      speeds: { walk: (base.calculated.speeds.walk ?? 0) + 10, fly: 10 },
    };
    await act(async () => { await refreshPcSheet(queryClient, viewer, entityId); });
    await waitFor(() => expect(result.current.data?.calculated).toMatchObject(bonuses));
    const inventory = { revision: base.revisions.inventory + 1, items: [{ rowId: "rope", name: "Rope", quantity: 1 }] };
    queryClient.setQueryData(INVENTORY_KEYS.projection(viewer, entityId), inventory);
    await act(async () => { await refreshPcSheet(queryClient, viewer, entityId); });
    await waitFor(() => expect(result.current.data?.inventory).toEqual(inventory));
    expect(result.current.data?.calculated).toMatchObject(bonuses);
  });

  test("two tabs spending the last use receive a conflict with the current amount", async () => {
    const api = serverSheet();
    const first = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    const second = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(spent(first.result.current.data!)).toBe(1));
    await waitFor(() => expect(spent(second.result.current.data!)).toBe(1));

    let firstOutcome;
    await act(async () => { firstOutcome = await first.result.current.run(command); });
    expect(firstOutcome).toMatchObject({ kind: "ok" });
    await waitFor(() => expect(spent(first.result.current.data!)).toBe(0));
    let secondOutcome;
    await act(async () => { secondOutcome = await second.result.current.run(command); });
    expect(secondOutcome).toMatchObject({ kind: "conflict", reason: "Already spent elsewhere." });
    await waitFor(() => expect(spent(second.result.current.data!)).toBe(0));
    expect(api.writes).toBe(2);
  });

  test("a slow read cannot restore a use after a successful command", async () => {
    const api = serverSheet();
    const { result } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(spent(result.current.data!)).toBe(1));
    const held = deferred();
    api.holdRead(held.promise);
    act(() => { void result.current.refetch(); });
    await waitFor(() => expect(api.reads).toBe(2));
    await act(async () => { await result.current.run(command); });
    held.release();
    await waitFor(() => expect(spent(result.current.data!)).toBe(0));
    expect(result.current.data?.build.story).toEqual(nerisVoss.build.story);
  });

  test("a revoked sheet loses its private projection and inventory on refresh", async () => {
    const api = serverSheet();
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    expect(queryClient.getQueryData(INVENTORY_KEYS.projection(viewer, entityId))).toBeDefined();
    api.revoke();
    await act(async () => { await refreshPcSheet(queryClient, viewer, entityId); });
    await waitFor(() => expect(result.current.data).toBeNull());
    expect(queryClient.getQueryData(INVENTORY_KEYS.projection(viewer, entityId))).toBeUndefined();
  });

  test("an answer after a campaign switch cannot repopulate the previous private scope", async () => {
    const api = serverSheet();
    const { result, queryClient, rerender } = renderHookWithProviders(
      ({ campaignId }: { campaignId: number | null }) => usePcSheet({ ...viewer, campaignId }, entityId),
      { initialProps: { campaignId: 1 as number | null } },
    );
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    const held = deferred();
    api.holdWrite(held.promise);
    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    act(() => { void result.current.run(command).then(value => { outcome = value; }); });
    await waitFor(() => expect(api.writes).toBe(1));
    rerender({ campaignId: null });
    held.release();
    await waitFor(() => expect(outcome).toEqual({ kind: "unavailable", stored: true }));
    expect(queryClient.getQueryData(key)).toBeUndefined();
    expect(queryClient.getQueryData(INVENTORY_KEYS.projection(viewer, entityId))).toBeUndefined();
  });

  test("a write stored after its sheet closed still marks the lists that show the character stale", async () => {
    const api = serverSheet();
    const { result, queryClient, unmount } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    const lists = [MY_CHARACTER_KEYS.list(viewer.userId, viewer.campaignId), ENTITY_KEYS.summaryLists()];
    for (const list of lists) queryClient.setQueryData(list, []);
    const held = deferred();
    api.holdWrite(held.promise);
    const outcome = result.current.run(command);
    await waitFor(() => expect(api.writes).toBe(1));
    unmount();
    held.release();
    expect(await outcome).toEqual({ kind: "unavailable", stored: true });
    expect(lists.map(list => queryClient.getQueryState(list)?.isInvalidated)).toEqual([true, true]);
    expect(queryClient.getQueryData(key)).toBeUndefined();
  });

  test("a write stored after its sheet closed is known as stored while another reader's refresh stalls", async () => {
    const api = serverSheet();
    const first = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(first.result.current.data?.entity.name).toBe("Neris Voss"));
    const { queryClient } = first;
    const second = renderHook(() => usePcSheet(viewer, entityId), {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(second.result.current.data?.entity.name).toBe("Neris Voss"));
    const write = deferred();
    const read = deferred();
    api.holdWrite(write.promise);
    let outcome: unknown;
    void first.result.current.run(command).then(value => { outcome = value; });
    await waitFor(() => expect(api.writes).toBe(1));
    first.unmount();
    const reads = api.reads;
    api.holdRead(read.promise);
    write.release();
    await waitFor(() => expect(api.reads).toBe(reads + 1));
    expect(outcome).toBeUndefined();
    await waitFor(() => expect(outcome).toEqual({ kind: "unavailable", stored: true }), { timeout: 4000 });
    read.release();
    await waitFor(() => expect(spent(second.result.current.data!)).toBe(0));
  });

  test("an item write in another section refreshes an open GM sheet", async () => {
    const api = serverSheet();
    const gm = { userId: 1, isGm: true, campaignId: 1 };
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(gm, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    const renamed = structuredClone(nerisVoss);
    renamed.entity.name = "Neris Renamed";
    api.replace(renamed);
    // The carried item is renamed, hidden or deleted from Items while the sheet stays mounted.
    await act(async () => {
      await reconcileItemWrite(queryClient, { viewer: gm, isCurrent: () => true }, { id: 900, item: null, shared: false });
    });
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Renamed"));
    expect(api.reads).toBe(2);
  });

  test("X27: a spell write in another section refreshes an open GM sheet", async () => {
    const api = serverSheet();
    const gm = { userId: 1, isGm: true, campaignId: 1 };
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(gm, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    const updated = structuredClone(nerisVoss);
    updated.entity.name = "Neris Spell Refreshed";
    api.replace(updated);
    await act(async () => {
      await reconcileSpellWrite(queryClient, { viewer: gm, isCurrent: () => true }, { id: 42, spell: null, shared: false });
    });
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Spell Refreshed"));
    expect(api.reads).toBe(2);
  });

  test("an ineligible reader makes no private request", async () => {
    const api = serverSheet();
    const { result } = renderHookWithProviders(() => usePcSheet(viewer, entityId, { enabled: false }));
    expect(result.current.fetchStatus).toBe("idle");
    expect(api.reads).toBe(0);
  });

  test("closing one sheet does not remove another observer of the same scoped sheet", async () => {
    const api = serverSheet();
    const Probe = ({ label }: { label: string }) => {
      const sheet = usePcSheet(viewer, entityId);
      return <div>{label}: {sheet.data?.entity.name ?? "loading"}</div>;
    };
    const rendered = renderWithProviders(<><Probe key="first" label="first" /><Probe key="second" label="second" /></>);
    await screen.findByText("first: Neris Voss");
    await screen.findByText("second: Neris Voss");
    rendered.rerender(<><Probe key="second" label="second" /></>);
    await act(async () => { await refreshPcSheet(rendered.queryClient, viewer, entityId); });
    expect(screen.getByText("second: Neris Voss")).toBeInTheDocument();
    expect(api.reads).toBe(2);
  });

  test("a refresh with an older virtual build keeps the saved build and its armor precedence together", async () => {
    const api = serverSheet();
    const { result } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.hasStoredBuild).toBe(true));
    api.replace(reprojectSheet(nerisVoss, { build: null, revisions: { ...nerisVoss.revisions, build: 2 } }));
    await act(async () => { await result.current.refetch(); });
    expect(result.current.data?.build).toEqual(nerisVoss.build);
    expect(result.current.data?.hasStoredBuild).toBe(true);
  });

  test("a later live binding and independent build and inventory changes win over a late command", async () => {
    const api = serverSheet();
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    const held = deferred();
    api.holdWrite(held.promise);
    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    act(() => { void result.current.run(command).then(value => { outcome = value; }); });
    await waitFor(() => expect(api.writes).toBe(1));
    const updated = reprojectSheet(boundNeris, {
      build: { ...boundNeris.build, story: { ...boundNeris.build.story, notes: "New story" } },
      play: { ...boundNeris.play, spent: { ...boundNeris.play.spent, [poolId]: 1 } },
      inventory: [{ rowId: "rope", name: "Rope", quantity: 1 }],
      revisions: { build: 4, play: 13, inventory: 3 },
    });
    api.replace(updated);
    await act(async () => { await refreshPcSheet(queryClient, viewer, entityId); });
    held.release();
    await waitFor(() => expect(outcome?.kind).toBe("ok"));
    await waitFor(() => expect(result.current.data?.context.authority.kind).toBe("live"));
    expect(result.current.data?.context.capabilities.commands).not.toContain("rest");
    expect(result.current.data?.build.story.notes).toBe("New story");
    expect(result.current.data?.inventory.items.map(item => item.name)).toEqual(["Rope"]);
    expect(spent(result.current.data!)).toBe(0);
    expect(queryClient.getQueryData(INVENTORY_KEYS.projection(viewer, entityId))).toEqual(updated.inventory);
  });

  test("an ambiguous failed write is not automatically sent again during refresh", async () => {
    serverSheet();
    let writes = 0;
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", () => {
      writes += 1;
      return apiError(503, "Connection lost");
    }));
    const { result } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    let outcome;
    await act(async () => { outcome = await result.current.run(command); });
    expect(outcome).toMatchObject({ kind: "failed", retryable: true });
    await act(async () => { await result.current.refresh(); });
    expect(writes).toBe(1);
    expect(spent(result.current.data!)).toBe(1);
  });

  test("a write during a reconnect refresh waits until live authority has been reread, then is sent once", async () => {
    const api = serverSheet(boundNeris);
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.context.authority.kind).toBe("live"));
    const held = deferred();
    api.holdRead(held.promise);
    let refresh: Promise<void> = Promise.resolve();
    act(() => { refresh = refreshPcSheet(queryClient, viewer, entityId); });
    await waitFor(() => expect(api.reads).toBe(2));
    let write: Promise<unknown> = Promise.resolve();
    act(() => { write = result.current.run(command); });
    expect(api.writes).toBe(0);
    held.release();
    await act(async () => {
      await refresh;
      expect(await write).toMatchObject({ kind: "ok" });
    });
    expect(api.writes).toBe(1);
  });

  test("a write during the reread after an inventory save waits for it instead of failing", async () => {
    const api = serverSheet();
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    const held = deferred();
    api.holdRead(held.promise);
    act(() => invalidatePcSheetsForEntity(queryClient, entityId));
    await waitFor(() => expect(api.reads).toBe(2));
    let write: Promise<unknown> = Promise.resolve();
    act(() => { write = result.current.run(command); });
    expect(api.writes).toBe(0);
    held.release();
    await act(async () => { expect(await write).toMatchObject({ kind: "ok" }); });
    expect(api.writes).toBe(1);
  });

  test("an inventory save that overtakes its own change signal leaves the refresh successful and writes open", async () => {
    const api = serverSheet();
    const gm = { userId: 1, isGm: true, campaignId: 1 };
    const saved = reprojectSheet(nerisVoss, {
      inventory: [{ rowId: "rope", name: "Rope", quantity: 2 }],
      revisions: { ...nerisVoss.revisions, inventory: nerisVoss.revisions.inventory + 1 },
    });
    const answer = deferred();
    let saves = 0;
    server.use(http.put("/api/dnd5e/entities/:id/inventory", async () => {
      saves += 1;
      api.replace(saved);
      await answer.promise;
      return json(saved.inventory);
    }));
    const { result, queryClient } = renderHookWithProviders(() => ({
      sheet: usePcSheet(gm, entityId), inventory: useSaveInventory(entityId),
    }));
    await waitFor(() => expect(result.current.sheet.data?.revisions).toEqual(nerisVoss.revisions));

    let save: Promise<unknown> = Promise.resolve();
    act(() => {
      save = result.current.inventory.mutateAsync({
        scope: { viewer: gm, isCurrent: () => true },
        replacement: { expectedRevision: nerisVoss.revisions.inventory, items: saved.inventory.items },
      });
    });
    await waitFor(() => expect(saves).toBe(1));
    // The signal's read and the save's own read are both open when the save cancels the first one.
    const signalRead = deferred();
    const saveRead = deferred();
    api.holdRead(signalRead.promise);
    api.holdRead(saveRead.promise);
    let refreshed: Promise<unknown> = Promise.resolve();
    act(() => { refreshed = refreshPcSheet(queryClient, gm, entityId).then(() => "refreshed", (error: unknown) => error); });
    await waitFor(() => expect(api.reads).toBe(2));
    answer.release();
    await act(async () => { await save; });
    await waitFor(() => expect(api.reads).toBe(3));
    saveRead.release();
    await act(async () => { expect(await refreshed).toBe("refreshed"); });
    signalRead.release();

    // The refresh settles only once the saved sheet is in the cache.
    expect(queryClient.getQueryData<PcSheet>(PC_SHEET_KEYS.detail(gm, entityId))?.inventory).toEqual(saved.inventory);
    expect(api.reads).toBe(3);
    await act(async () => { expect(await result.current.sheet.run(command)).toMatchObject({ kind: "ok" }); });
  });

  test("a refresh while the browser is offline fails at once instead of hanging or reporting success", async () => {
    serverSheet();
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.entity.name).toBe("Neris Voss"));
    try {
      onlineManager.setOnline(false);
      await act(async () => { await expect(refreshPcSheet(queryClient, viewer, entityId)).rejects.toThrow(/offline/i); });
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  test("a failed reconnect keeps writes blocked until a successful refresh", async () => {
    let fail = false;
    let writes = 0;
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", () => fail ? apiError(503, "Offline") : json(boundNeris)),
      http.post("/api/dnd5e/entities/:id/pc-sheet/commands", () => {
        writes += 1;
        return json(boundNeris);
      }),
    );
    const { result } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.context.authority.kind).toBe("live"));
    fail = true;
    await act(async () => { await expect(result.current.refresh()).rejects.toThrow("Offline"); });
    let blocked;
    await act(async () => { blocked = await result.current.run(command); });
    expect(blocked).toMatchObject({ kind: "failed", retryable: true });
    expect(writes).toBe(0);
    fail = false;
    await act(async () => { await result.current.refresh(); });
    await act(async () => { await result.current.run(command); });
    expect(writes).toBe(1);
  });

  test.each([
    { write: "inventory save", path: "/api/dnd5e/entities/:id/inventory", revisions: { build: 3, play: 12, inventory: 3 } },
    { write: "GM editor save", path: "/api/dnd5e/entities/:id", revisions: { build: 4, play: 13, inventory: 2 } },
  ])("$write refreshes the edited character's open sheet only", async ({ write, path, revisions }) => {
    const isInventory = write === "inventory save";
    const scopedViewer = { ...viewer, isGm: true };
    const otherId = entityId + 1;
    const other = reprojectSheet(nerisVoss, { entity: { ...nerisVoss.entity, templateId: otherId } });
    const edited = isInventory
      ? reprojectSheet(nerisVoss, { revisions, inventory: [{ rowId: "rope", name: "Rope", quantity: 1 }] })
      : reprojectSheet(nerisVoss, {
        revisions, entity: { ...nerisVoss.entity, hp: 42 }, currentHp: 30,
      });
    let saved = false;
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", ({ params }) => {
        if (Number(params.id) === otherId) {
          return json(saved ? { ...other, revisions: { ...other.revisions, build: 5 } } : other);
        }
        return json(saved ? edited : nerisVoss);
      }),
      http.put(path, async ({ params, request }) => {
        expect(Number(params.id)).toBe(entityId);
        expect(new URL(request.url).searchParams.get("campaignId")).toBe(String(viewer.campaignId));
        expect(await request.json()).toMatchObject(isInventory ? { expectedRevision: 2 } : { data: { hp: 42 } });
        saved = true;
        return json(isInventory ? edited.inventory : { entity: edited.entity });
      }),
    );
    const { result } = renderHookWithProviders(() => ({
      sheet: usePcSheet(scopedViewer, entityId),
      other: usePcSheet(scopedViewer, otherId),
      inventorySave: useSaveInventory(entityId),
      gmSave: useUpdateDnD5eEntity(),
    }));
    await waitFor(() => expect(result.current.sheet.data?.revisions).toEqual(nerisVoss.revisions));
    await waitFor(() => expect(result.current.other.data?.revisions).toEqual(other.revisions));
    await act(async () => {
      if (isInventory) {
        await result.current.inventorySave.mutateAsync({
          scope: { viewer: scopedViewer, isCurrent: () => true },
          replacement: { expectedRevision: 2, items: edited.inventory.items },
        });
      } else {
        await result.current.gmSave.mutateAsync({ id: entityId, campaignId: viewer.campaignId, data: { hp: 42 } });
      }
    });
    await waitFor(() => expect(result.current.sheet.data?.revisions).toEqual(revisions));
    expect(result.current.sheet.data?.vitals).toEqual(edited.vitals);
    expect(result.current.sheet.data?.inventory).toEqual(edited.inventory);
    expect(result.current.other.data?.revisions).toEqual(other.revisions);
    expect(result.current.other.isFetching).toBe(false);
  });

  test("a 409 without a sheet asks the caller to refresh without resending the write", async () => {
    const api = serverSheet();
    let writes = 0;
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", () => {
      writes += 1;
      return apiError(409, "Revision limit reached");
    }));
    const { result } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.revisions).toEqual(nerisVoss.revisions));

    await act(async () => {
      await expect(result.current.run(command)).resolves.toMatchObject({ kind: "failed", retryable: true });
    });
    await act(async () => { await result.current.refresh(); });
    expect(api.reads).toBe(2);
    expect(writes).toBe(1);
    expect(result.current.data?.revisions).toEqual(nerisVoss.revisions);
  });

  test("reopening a sheet clears the old failed refresh barrier", async () => {
    const api = serverSheet();
    let offline = false;
    server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", () =>
      offline ? apiError(503, "Offline") : json(nerisVoss)));
    const { result, rerender, queryClient } = renderHookWithProviders(
      ({ open }) => usePcSheet(viewer, open ? entityId : null),
      { initialProps: { open: true } },
    );
    await waitFor(() => expect(result.current.data?.revisions).toEqual(nerisVoss.revisions));
    offline = true;
    await act(async () => { await expect(result.current.refresh()).rejects.toThrow("Offline"); });
    rerender({ open: false });
    await waitFor(() => expect(queryClient.getQueryData(key)).toBeUndefined());
    offline = false;
    rerender({ open: true });
    await waitFor(() => expect(result.current.data?.revisions).toEqual(nerisVoss.revisions));
    await act(async () => {
      await expect(result.current.run(command)).resolves.toMatchObject({ kind: "ok" });
    });
    expect(api.writes).toBe(1);
    await waitFor(() => expect(result.current.data?.revisions.play).toBe(nerisVoss.revisions.play + 1));
    rerender({ open: false });
    await waitFor(() => expect(queryClient.getQueryData(key)).toBeUndefined());
    await expect(refreshPcSheet(queryClient, viewer, entityId)).resolves.toBeUndefined();
  });

  test("saving a class link refreshes its open usage, while a rejected build leaves the saved references alone", async () => {
    const gm = { ...viewer, isGm: true };
    const build = structuredClone(nerisVoss.build);
    build.classes[0].origin.catalogId = 42;
    const linked = reprojectSheet(nerisVoss, { build, revisions: { ...nerisVoss.revisions, build: 4 } });
    let stored = nerisVoss;
    const character = { id: entityId, name: stored.entity.name };
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(stored)),
      http.get("/api/dnd5e/pc-options/42/usage", () => json({
        characters: stored.build.classes[0].origin.catalogId === 42 ? [character] : [],
      })),
      http.put("/api/dnd5e/entities/:id/pc-sheet/build", () => {
        if (stored === linked) return apiError(400, "Invalid class");
        stored = linked;
        return json(linked);
      }),
    );
    const { result } = renderHookWithProviders(() => ({ sheet: usePcSheet(gm, entityId), usage: usePcCatalogUsage(gm, 42) }));
    await waitFor(() => expect(result.current.sheet.data?.entity.name).toBe(character.name));
    await waitFor(() => expect(result.current.usage.data?.characters).toEqual([]));
    await act(async () => { expect(await result.current.sheet.saveBuild({ build, expectedRevision: 3 })).toMatchObject({ kind: "ok" }); });
    await waitFor(() => expect(result.current.usage.data?.characters).toEqual([character]));
    await act(async () => {
      expect(await result.current.sheet.saveBuild({ build: nerisVoss.build, expectedRevision: 4 })).toMatchObject({ kind: "invalid" });
    });
    expect(result.current.usage.data?.characters).toEqual([character]);
  });

  test("consuming the last linked item removes the character from its open usage", async () => {
    const gm = { ...viewer, isGm: true };
    const initial = reprojectSheet(nerisVoss, { inventory: [{ rowId: "rope", name: "Rope", quantity: 1, itemId: 6 }] });
    let stored = initial;
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(stored)),
      http.get("/api/dnd5e/items/6/usage", () => json({
        characters: stored.inventory.items.map(() => ({ id: entityId, name: stored.entity.name })),
      })),
      http.post("/api/dnd5e/entities/:id/pc-sheet/commands", () => {
        stored = reprojectSheet(initial, { inventory: [], revisions: { ...initial.revisions, inventory: 3 } });
        return json(stored);
      }),
    );
    const { result } = renderHookWithProviders(() => ({ sheet: usePcSheet(gm, entityId), usage: useItemUsage(gm, 6) }));
    await waitFor(() => expect(result.current.sheet.data?.inventory.items).toHaveLength(1));
    await waitFor(() => expect(result.current.usage.data?.characters).toHaveLength(1));
    await act(async () => {
      await result.current.sheet.run({ kind: "consumeItem", amount: 1, rowId: "rope", expected: { inventory: 2 } });
    });
    await waitFor(() => expect(result.current.usage.data?.characters).toEqual([]));
  });

  test("consuming an item updates the shared inventory without dropping other rows", async () => {
    const initial = reprojectSheet(nerisVoss, {
      inventory: [{ rowId: "coins", name: "Gold pouch", quantity: 5 }, { rowId: "rope", name: "Rope", quantity: 1 }],
    });
    const changed = reprojectSheet(initial, {
      inventory: [{ rowId: "coins", name: "Gold pouch", quantity: 3 }, { rowId: "rope", name: "Rope", quantity: 1 }],
      revisions: { ...initial.revisions, inventory: 3 },
    });
    server.use(
      http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(initial)),
      http.post("/api/dnd5e/entities/:id/pc-sheet/commands", () => json(changed)),
    );
    const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, entityId));
    await waitFor(() => expect(result.current.data?.inventory.items).toHaveLength(2));
    await act(async () => {
      await result.current.run({ kind: "consumeItem", amount: 2, rowId: "coins", expected: { inventory: 2 } });
    });
    await waitFor(() => expect(result.current.data?.revisions.inventory).toBe(3));
    expect(result.current.data?.inventory.items.map(item => [item.name, item.quantity])).toEqual([["Gold pouch", 3], ["Rope", 1]]);
    expect(queryClient.getQueryData(INVENTORY_KEYS.projection(viewer, entityId))).toEqual(changed.inventory);
    expect(result.current.data?.build.story).toEqual(initial.build.story);
  });
});
