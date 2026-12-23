import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import type { ItemInput } from "shared/domain/dnd5e/item.js";
import { defaultPlacement } from "shared/domain/compendiumScope.js";
import { ITEM_LISTS, apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testCampaign, testUser } from "src/test/render.js";
import { INVENTORY_KEYS } from "./inventoryKeys.js";
import { ITEM_KEYS } from "./itemKeys.js";
import { PC_SHEET_KEYS } from "./pcSheetKeys.js";
import { useCreateItem, useDuplicateItem, useItem, useItemIndex, useItemUsage, useUpdateItem } from "./useItemQueries.js";
import { useSpellUsage } from "./useSpellQueries.js";

const viewer = { userId: 1, isGm: true, campaignId: 1 };
const scope = { viewer, isCurrent: () => true };
const input: ItemInput = {
  name: "Climbing Kit", source: "HB", rarity: "none", requiresAttunement: false, aliases: [],
  details: { description: "Includes {@item Rope}", spells: [{ name: "Fly", source: "PHB" }] },
};

test("creating and copying a kit refreshes mounted item and spell usage, and a rejected copy adds nothing", async () => {
  const items: { id: number; name: string; source: string }[] = [];
  const add = (name: string) => {
    const item = { ...input, id: items.length + 1, name };
    items.push({ id: item.id, name, source: item.source });
    return json({ item }, 201);
  };
  server.use(
    http.get("/api/dnd5e/items/6/usage", () => json({ items })),
    http.get("/api/dnd5e/spells/7/usage", () => json({ items })),
    http.post("/api/dnd5e/items", () => add(input.name)),
    http.post("/api/dnd5e/items/1/duplicate", () => items.length === 1 ? add("Spare Kit") : apiError(409, "Already exists")),
  );
  const { result } = renderHookWithProviders(() => ({
    item: useItemUsage(viewer, 6), spell: useSpellUsage(7), create: useCreateItem(), copy: useDuplicateItem(),
  }), { user: testUser(), campaigns: [testCampaign()] });
  const referring = () => [result.current.item.data?.items, result.current.spell.data?.items];
  await waitFor(() => expect(referring()).toEqual([[], []]));
  await act(() => result.current.create.mutateAsync({ input, placement: defaultPlacement(1), scope }));
  await waitFor(() => expect(referring()).toEqual([items, items]));
  const copy = () => result.current.copy.mutateAsync({ id: 1, input: { name: "Spare Kit" }, scope });
  await act(copy);
  await waitFor(() => expect(referring()).toEqual([items, items]));
  await act(async () => { await expect(copy()).rejects.toThrow("Already exists"); });
  expect(referring()).toEqual([items, items]);
});

test.each(["before reply", "during cancellation"])("closing %s leaves another item reader current and inactive copies stale", async timing => {
  let open = true;
  let saved = false;
  let reading = false;
  const latest = { ...input, id: 1, name: "Updated Kit" };
  server.use(
    http.get("/api/dnd5e/items/1", () => json({ item: saved ? latest : { ...input, id: 1 } })),
    http.get(ITEM_LISTS, async ({ request }) => {
      if (!saved) {
        reading = true;
        await new Promise<void>(resolve => request.signal.addEventListener("abort", () => { open = false; resolve(); }));
        return json({ items: [], total: 0 });
      }
      return json({ items: [latest], total: 1 });
    }),
    http.put("/api/dnd5e/items/1", () => {
      saved = true;
      if (timing === "before reply") open = false;
      return json({ item: { ...input, id: 1, gm: { campaignIds: [1] } } });
    }),
  );
  const { result, queryClient } = renderHookWithProviders(() => ({
    detail: useItem(viewer, 1), list: useItemIndex(viewer, {}), save: useUpdateItem(),
  }));
  const affected = [
    ITEM_KEYS.preview(viewer, 0, 1), ITEM_KEYS.picker(viewer, {}), PC_SHEET_KEYS.detail(viewer, 11), INVENTORY_KEYS.projection(viewer, 11),
  ];
  const other = ITEM_KEYS.detail({ ...viewer, campaignId: 2 }, 1);
  for (const key of [...affected, other]) queryClient.setQueryData(key, {});
  await waitFor(() => expect(reading).toBe(true));
  await waitFor(() => expect(result.current.detail.data?.name).toBe(input.name));
  await act(() => result.current.save.mutateAsync({ scope: { viewer, isCurrent: () => open }, input, id: 1 }));
  expect(open).toBe(false);
  await waitFor(() => expect(result.current.detail.data?.name).toBe(latest.name));
  await waitFor(() => expect(result.current.list.data?.items[0]?.name).toBe(latest.name));
  for (const key of affected) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
});

test("a late GM save after sign-out neither fetches as the old viewer nor restores cleared item keys", async () => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let saving = false;
  const reads: string[] = [];
  server.use(
    http.get("/api/dnd5e/items/1", ({ request }) => {
      reads.push(request.url);
      return json({ item: { ...input, id: 1 } });
    }),
    http.put("/api/dnd5e/items/1", async () => {
      saving = true;
      await held;
      return json({ item: { ...input, id: 1 } });
    }),
  );
  const { result, queryClient, unmount } = renderHookWithProviders(() => ({
    detail: useItem(viewer, 1), save: useUpdateItem(),
  }), { sessionToken: "active" });
  await waitFor(() => expect(result.current.detail.data?.name).toBe(input.name));
  let write: Promise<unknown> | undefined;
  act(() => {
    write = result.current.save.mutateAsync({ scope: { viewer, isCurrent: () => !!localStorage.getItem("sessionToken") }, input, id: 1 });
  });
  await waitFor(() => expect(saving).toBe(true));
  unmount();
  localStorage.removeItem("sessionToken");
  queryClient.removeQueries({ queryKey: ITEM_KEYS.viewer(viewer) });
  release();
  await write;
  expect(queryClient.getQueryState(ITEM_KEYS.detail(viewer, 1))).toBeUndefined();
  expect(reads).toHaveLength(1);
});
