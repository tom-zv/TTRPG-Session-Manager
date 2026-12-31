import { act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, test } from "vitest";
import { defaultPlacement } from "shared/domain/compendiumScope.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ITEM_KEYS } from "./itemKeys.js";
import { SPELL_KEYS } from "./keys.js";
import { useItemUsage } from "./useItemQueries.js";
import { useCompendiumPcCatalog } from "../../components/pcSheet/host/compendiumBindings.js";
import { PC_SHEET_KEYS } from "./pcSheetKeys.js";
import {
  useAddSpellToList, useChangeSpellList, useCreateSpell, useDeleteSpell, useDuplicateSpell, useResetSpell, useSetSpellCampaigns,
  useSpell, useSpellIndex, useSpellList, useUpdateSpell,
} from "./useSpellQueries.js";

const magicMissile: SpellSummary = {
  id: 7,
  name: "Magic Missile",
  source: "PHB",
  level: 1,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "1 action",
  castingUnit: "action",
  components: { v: true, s: true, m: false },
  classes: ["wizard"],
  damageTypes: ["force"],
  saves: [],
  aliases: [],
};

const viewer = { userId: 1, isGm: true, campaignId: null };
const scope = { viewer, isCurrent: () => true };

describe("useSpellIndex", () => {
  test("loads the spell index and caches it under the index key", async () => {
    server.use(http.get("/api/dnd5e/spells", () => json({ spells: [magicMissile] })));

    const { result, queryClient } = renderHookWithProviders(() => useSpellIndex(), { user: testUser() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([magicMissile]);
    // A GM outside any campaign reads the shared library.
    expect(queryClient.getQueryData(SPELL_KEYS.index({ userId: 1, isGm: true, campaignId: null }))).toEqual([magicMissile]);
  });

  test("a failed response surfaces the server's message", async () => {
    server.use(http.get("/api/dnd5e/spells", () => apiError(500, "Spell table unavailable")));

    const { result } = renderHookWithProviders(() => useSpellIndex(), { user: testUser() });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("Spell table unavailable");
  });
});

describe("useResetSpell", () => {
  const cachedItem = ITEM_KEYS.detail(viewer, 6);
  const reset = async (renamedTotal: number) => {
    server.use(http.post("/api/dnd5e/spells/7/reset", () => json({
      spell: { ...magicMissile, description: "" },
      ...(renamedTotal ? { renamed: { total: renamedTotal } } : {}),
    })));
    const { result, queryClient } = renderHookWithProviders(() => useResetSpell(), { user: testUser() });
    queryClient.setQueryData(cachedItem, { text: "casts Iron Missile" });
    await act(() => result.current.mutateAsync({ id: 7, scope }));
    return queryClient.getQueryState(cachedItem)?.isInvalidated;
  };

  test("08-R1: a reset that restores the official name marks cached records of other families stale", async () => {
    expect(await reset(2)).toBe(true);
  });

  test("a reset that renames nothing leaves them alone", async () => {
    expect(await reset(0)).toBe(false);
  });
});

const spellInput = {
  ...magicMissile, name: "Animate Rope", source: "HB", description: "Target a {@item Rope}.",
  range: "30 feet", duration: "1 minute", materialConsumed: false, conditions: [], cast: { steps: [] },
};

test("an item's open usage includes a new spell that mentions it and a copy of that spell", async () => {
  const spells: SpellSummary[] = [];
  const add = (name: string) => {
    const spell = { ...spellInput, id: spells.length + 1, name };
    spells.push(spell);
    return json({ spell }, 201);
  };
  server.use(
    http.get("/api/dnd5e/items/6/usage", () => json({ spells })),
    http.post("/api/dnd5e/spells", () => add(spellInput.name)),
    http.post("/api/dnd5e/spells/1/duplicate", () => add("Bind Rope")),
  );
  const { result } = renderHookWithProviders(() => ({
    usage: useItemUsage(viewer, 6), create: useCreateSpell(), copy: useDuplicateSpell(),
  }));
  await waitFor(() => expect(result.current.usage.data?.spells).toEqual([]));
  await act(() => result.current.create.mutateAsync({ scope, input: spellInput, placement: defaultPlacement(null) }));
  await waitFor(() => expect(result.current.usage.data?.spells.map(row => row.name)).toEqual(["Animate Rope"]));
  await act(() => result.current.copy.mutateAsync({ scope, id: 1, input: { name: "Bind Rope" } }));
  await waitFor(() => expect(result.current.usage.data?.spells.map(row => row.name)).toEqual(["Animate Rope", "Bind Rope"]));
});

describe("the class list editor and sheet spell picker", () => {
  const gm = { ...viewer, campaignId: 1 };
  const campaign = { viewer: gm, isCurrent: () => true };
  const optionId = 9;
  const ids = [...SPELL_KEYS.viewer(gm), "pc-sheet-list", optionId];
  const copy = { ...magicMissile, id: 8, name: "Arcane Dart", source: "HB" };

  function openLists() {
    const state = { index: [magicMissile], members: [7] };
    server.use(
      http.get("/api/dnd5e/spells", ({ request }) => {
        const params = new URL(request.url).searchParams;
        const listed = params.has("listOptionId");
        return json({ spells: state.index.filter(row => !listed || state.members.includes(row.id)) });
      }),
      // A deleted or unlisted spell reads as missing, as the server answers.
      http.get("/api/dnd5e/spells/7", () => {
        const spell = state.index.find(row => row.id === 7);
        return spell ? json({ spell }) : apiError(404, "Spell not found");
      }),
    );
    const { result, queryClient } = renderHookWithProviders(() => ({
      editor: useSpellList(optionId),
      picker: useCompendiumPcCatalog(campaign).useSpellSearch({ q: "", listOptionId: optionId }),
      detail: useSpell(7),
      duplicate: useDuplicateSpell(), update: useUpdateSpell(), remove: useSetSpellCampaigns(),
      deleteSpell: useDeleteSpell(), change: useChangeSpellList(), add: useAddSpellToList(),
    }), { user: testUser(), campaigns: [testCampaign()] });
    const check = async (expected: SpellSummary[]) => {
      await waitFor(() => {
        expect(result.current.editor.data).toEqual(expected);
        expect(queryClient.getQueryData(ids)).toEqual(expected.map(row => row.id));
        expect(result.current.picker.data?.map(row => row.name)).toEqual(expected.map(row => row.name));
      });
    };
    return { result, queryClient, check, state };
  }

  test("copying, editing, moving and deleting spells refreshes summaries and eligible IDs only for the affected viewers", async () => {
    const { result, queryClient, check, state } = openLists();
    await check([magicMissile]);
    const other = { ...gm, isGm: false };
    const otherIds = [...SPELL_KEYS.viewer(other), "pc-sheet-list", optionId];
    const otherList = [...SPELL_KEYS.viewer({ ...gm, userId: 2 }), "list", optionId];
    queryClient.setQueryData(otherIds, [7]);
    queryClient.setQueryData(otherList, [magicMissile]);
    const edited = { ...copy, name: "Star Dart" };
    server.use(
      http.post("/api/dnd5e/spells/7/duplicate", () => {
        state.index.unshift(copy);
        state.members.push(8);
        return json({ spell: copy }, 201);
      }),
      http.put("/api/dnd5e/spells/8", () => {
        state.index = [magicMissile, edited];
        return json({ spell: edited });
      }),
      http.put("/api/dnd5e/spells/8/campaigns", () => {
        state.index = [magicMissile];
        return json({ spell: null });
      }),
      http.delete("/api/dnd5e/spells/7", () => {
        state.index = [];
        return new Response(null, { status: 204 });
      }),
    );
    await act(() => result.current.duplicate.mutateAsync({ scope: campaign, id: 7, input: { name: copy.name } }));
    await check([copy, magicMissile]);
    await act(() => result.current.update.mutateAsync({ scope: campaign, id: 8, input: { ...spellInput, ...edited } }));
    await check([magicMissile, edited]);
    await act(() => result.current.remove.mutateAsync({ scope: campaign, id: 8, campaignIds: [2] }));
    await check([magicMissile]);
    expect(queryClient.getQueryData(SPELL_KEYS.detail(gm, 8))).toBeUndefined();
    await act(() => result.current.deleteSpell.mutateAsync({ scope: campaign, id: 7, shared: true }));
    await check([]);
    // The reread of the deleted spell reads as missing (a 404), which the detail query holds as null.
    await waitFor(() => expect(queryClient.getQueryData(SPELL_KEYS.detail(gm, 7))).toBeNull());
    expect(queryClient.getQueryState(otherIds)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(otherList)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryData(otherIds)).toEqual([7]);
    expect(queryClient.getQueryData(otherList)).toEqual([magicMissile]);
  });

  test.each(["before reply", "during cancellation"])("closing %s rereads the spell, index and lists and marks the sheet stale", async timing => {
    const { result, queryClient, check, state } = openLists();
    await check([magicMissile]);
    const sheet = PC_SHEET_KEYS.detail(gm, 11);
    queryClient.setQueryData(sheet, {});
    const latest = { ...magicMissile, name: "Latest" };
    let reading = false;
    let open = true;
    server.use(
      http.get("/api/dnd5e/spells/7", async ({ request }) => {
        const spell = state.index[0];
        if (spell !== latest) {
          reading = true;
          await new Promise<void>(resolve => request.signal.addEventListener("abort", () => { open = false; resolve(); }));
        }
        return json({ spell });
      }),
      http.put("/api/dnd5e/spells/7", () => {
        state.index = [latest];
        state.members = [];
        if (timing === "before reply") open = false;
        return json({ spell: { ...magicMissile, name: "Superseded" } });
      }),
    );
    act(() => { void result.current.detail.refetch(); });
    await waitFor(() => expect(reading).toBe(true));
    await act(() => result.current.update.mutateAsync({ id: 7, input: spellInput, scope: { viewer: gm, isCurrent: () => open } }));
    expect(open).toBe(false);
    await check([]);
    await waitFor(() => expect(result.current.detail.data?.name).toBe(latest.name));
    expect(queryClient.getQueryData(SPELL_KEYS.index(gm))).toEqual([latest]);
    expect(queryClient.getQueryState(sheet)?.isInvalidated).toBe(true);
  });

  test("a shared edit after a campaign switch refreshes the new campaign and leaves old lists stale without restoring the detail", async () => {
    const { result, queryClient, check, state } = openLists();
    await check([magicMissile]);
    const previous = { ...gm, campaignId: 2 };
    const oldLists = ["list", "pc-sheet-list"].map(kind => [...SPELL_KEYS.viewer(previous), kind, optionId]);
    for (const key of oldLists) queryClient.setQueryData(key, []);
    const updated = { ...magicMissile, name: "Spark" };
    server.use(http.put("/api/dnd5e/spells/7", () => {
      state.index = [updated];
      return json({ spell: { ...updated, gm: { hidden: true, campaignIds: [1, 2] } } });
    }));
    await act(() => result.current.update.mutateAsync({
      id: 7, input: { ...spellInput, ...updated }, scope: { ...campaign, viewer: previous, isCampaignCurrent: () => false },
    }));
    await check([updated]);
    expect(queryClient.getQueryState(SPELL_KEYS.detail(previous, 7))).toBeUndefined();
    for (const key of oldLists) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  test("a delayed edit cannot restore a spell removed by an overlapping campaign change", async () => {
    const { result, queryClient, check, state } = openLists();
    await check([magicMissile]);
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    server.use(
      http.put("/api/dnd5e/spells/7", async () => {
        const spell = { ...magicMissile, name: "Earlier" };
        state.index = [spell];
        await held;
        return json({ spell });
      }),
      http.put("/api/dnd5e/spells/7/campaigns", () => {
        state.index = [];
        return json({ spell: null });
      }),
      http.get("/api/dnd5e/spells/7", () => apiError(404, "Unavailable")),
    );
    act(() => result.current.update.mutate({ scope: campaign, id: 7, input: spellInput }));
    try {
      await waitFor(() => expect(state.index[0].name).toBe("Earlier"));
      await act(() => result.current.remove.mutateAsync({ scope: campaign, id: 7, campaignIds: [2] }));
      await check([]);
    } finally {
      release();
    }
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(result.current.detail.data).toBeNull());
    await check([]);
    expect(queryClient.getQueryData(SPELL_KEYS.index(gm))).toEqual([]);
  });

  test("explicit list changes still update both projections without removing the spell from the index", async () => {
    const { result, queryClient, check, state } = openLists();
    await check([magicMissile]);
    server.use(
      http.patch("/api/dnd5e/spells/7/lists", () => {
        state.members = [];
        return json({ optionIds: [] });
      }),
    );
    await act(() => result.current.change.mutateAsync({ spell: magicMissile, optionId, scope: campaign, change: "remove" }));
    await check([]);
    expect(queryClient.getQueryData(SPELL_KEYS.index(gm))).toEqual([magicMissile]);
  });

  test("a class list first opened while a change is being saved shows that change, not the list from before it", async () => {
    const { result, check, state } = openLists();
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    server.use(
      http.get("/api/dnd5e/spells", async ({ request }) => {
        const listed = new URL(request.url).searchParams.has("listOptionId");
        const spells = state.index.filter(row => !listed || state.members.includes(row.id));
        if (listed && (reads += 1) <= 2) await held;
        return json({ spells });
      }),
      http.patch("/api/dnd5e/spells/7/lists", () => {
        state.members = [];
        return json({ optionIds: [] });
      }),
    );
    await waitFor(() => expect(reads).toBe(2));
    await act(() => result.current.change.mutateAsync({ spell: magicMissile, optionId, scope: campaign, change: "remove" }));
    release();
    await check([]);
  });

  test.each(["editor", "spell page"])("a list change from the %s whose answer is lost still shows what was saved", async from => {
    const { result, queryClient, check, state } = openLists();
    await check([magicMissile]);
    const others = [PC_SHEET_KEYS.detail(gm, 11), SPELL_KEYS.usage(gm, 7, "campaign")];
    for (const key of others) queryClient.setQueryData(key, {});
    const added = { ...copy, name: "Added Elsewhere" };
    server.use(http.patch("/api/dnd5e/spells/7/lists", () => {
      state.index = [magicMissile, added];
      state.members = [7, 8];
      return HttpResponse.error();
    }));
    await act(() => expect(from === "editor"
      ? result.current.change.mutateAsync({ spell: magicMissile, optionId, scope: campaign, change: "add" })
      : result.current.add.mutateAsync({ id: 7, optionId, scope: campaign })).rejects.toThrow());
    await check([magicMissile, added]);
    for (const key of others) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
