import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import type { DnD5eInventory, DnD5eInventoryAppend, DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { useEncounterEntityTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import { INVENTORY_KEYS } from "./inventoryKeys.js";
import { MY_CHARACTER_KEYS } from "./myCharacterKeys.js";
import { useAppendInventoryItem, useInventory, useSaveInventory } from "./useInventoryQueries.js";

// 13-F013: answers for one inventory arrive out of order. The cache keeps the highest revision it
// has seen, and at an equal revision the later answer (with its fresher catalog view).

const ENTITY = 11;
const viewer = { userId: 1, isGm: true, campaignId: null };
const scope = { viewer, isCurrent: () => true };
const key = INVENTORY_KEYS.detail(viewer, ENTITY);

const deferred = () => {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
};

type Hold = { before?: Promise<void>; after?: Promise<void> };

/**
 * The inventory endpoints over one stored list. Each request may take a hold: `before` delays it
 * before it reads or writes (a request waiting on the entity lock), `after` delays its answer.
 */
function serveInventory(initial: DnD5eInventory) {
  const state = { ...initial };
  const fake = { gets: [] as Hold[], posts: [] as Hold[], puts: [] as Hold[], requests: 0 };
  const lantern = { name: "Whispering Lantern", source: "HB" };
  server.use(
    http.get("/api/dnd5e/entities/:id/inventory", async () => {
      fake.requests += 1;
      const hold = fake.gets.shift() ?? {};
      await hold.before;
      const answer = structuredClone(state);
      await hold.after;
      return json(answer);
    }),
    http.post("/api/dnd5e/entities/:id/inventory/items", async ({ request }) => {
      fake.requests += 1;
      const hold = fake.posts.shift() ?? {};
      const { itemId, quantity } = (await request.json()) as DnD5eInventoryAppend;
      await hold.before;
      state.items = [...state.items, { name: lantern.name, quantity, itemId, item: lantern }];
      state.revision += 1;
      const answer = structuredClone(state);
      await hold.after;
      return json(answer, 201);
    }),
    http.put("/api/dnd5e/entities/:id/inventory", async ({ request }) => {
      fake.requests += 1;
      const hold = fake.puts.shift() ?? {};
      const { items, expectedRevision } = (await request.json()) as DnD5eInventoryReplacement;
      await hold.before;
      if (expectedRevision !== undefined && expectedRevision !== state.revision) {
        const conflict = { message: "The inventory changed since it was loaded.", ...structuredClone(state) };
        await hold.after;
        return json(conflict, 409);
      }
      state.items = items;
      state.revision += 1;
      const answer = structuredClone(state);
      await hold.after;
      return json(answer);
    })
  );
  return { fake, state };
}

const renderInventoryHooks = () => renderHookWithProviders(() => ({
  inventory: useInventory(viewer, ENTITY),
  save: useSaveInventory(ENTITY),
  give: useAppendInventoryItem(),
}));

const give = { entityId: ENTITY, scope, append: { itemId: 6, quantity: 1 } };

describe("inventory answers out of order (13-F013)", () => {
  test("a read that started during a give and answers after it does not roll the cache back", async () => {
    const { fake } = serveInventory({ items: [], revision: 0 });
    const { result, queryClient } = renderInventoryHooks();
    await waitFor(() => expect(result.current.inventory.data).toEqual({ items: [], revision: 0 }));

    // The give waits on the lock; a read meanwhile sees revision 0 and is slow to answer.
    const commit = deferred();
    const readAnswer = deferred();
    fake.posts.push({ before: commit.promise });
    fake.gets.push({ after: readAnswer.promise });
    act(() => result.current.give.mutate(give));
    await waitFor(() => expect(fake.requests).toBe(2));
    act(() => void result.current.inventory.refetch());
    await waitFor(() => expect(fake.requests).toBe(3));

    commit.release();
    await waitFor(() => expect(queryClient.getQueryData<DnD5eInventory>(key)?.revision).toBe(1));
    readAnswer.release();
    await waitFor(() => expect(result.current.inventory.isFetching).toBe(false));

    expect(result.current.inventory.data).toEqual({
      items: [{ name: "Whispering Lantern", quantity: 1, itemId: 6, item: { name: "Whispering Lantern", source: "HB" } }],
      revision: 1,
    });
  });

  test("an earlier write that answers last does not replace a later one", async () => {
    const { fake } = serveInventory({ items: [], revision: 0 });
    const { result, queryClient } = renderInventoryHooks();
    await waitFor(() => expect(result.current.inventory.isSuccess).toBe(true));

    const firstAnswer = deferred();
    fake.posts.push({ after: firstAnswer.promise });
    act(() => result.current.give.mutate(give));
    await waitFor(() => expect(fake.requests).toBe(2));
    act(() => result.current.give.mutate({ ...give, append: { itemId: 6, quantity: 2 } }));
    await waitFor(() => expect(queryClient.getQueryData<DnD5eInventory>(key)?.revision).toBe(2));

    firstAnswer.release();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(queryClient.getQueryData<DnD5eInventory>(key)?.items.map(row => row.quantity)).toEqual([1, 2]);
    expect(queryClient.getQueryData<DnD5eInventory>(key)?.revision).toBe(2);
  });

  test("a stale save's conflict that answers after a newer give keeps the newer list", async () => {
    const { fake } = serveInventory({ items: [{ name: "Rope", quantity: 1 }], revision: 1 });
    const { result, queryClient } = renderInventoryHooks();
    await waitFor(() => expect(result.current.inventory.isSuccess).toBe(true));

    const conflictAnswer = deferred();
    fake.puts.push({ after: conflictAnswer.promise });
    act(() => result.current.save.mutate({ replacement: { items: [], expectedRevision: 0 }, scope }));
    await waitFor(() => expect(fake.requests).toBe(2));
    act(() => result.current.give.mutate(give));
    await waitFor(() => expect(queryClient.getQueryData<DnD5eInventory>(key)?.revision).toBe(2));

    conflictAnswer.release();
    await waitFor(() => expect(result.current.save.isError).toBe(true));
    expect(queryClient.getQueryData<DnD5eInventory>(key)?.items.map(row => row.name)).toEqual(["Rope", "Whispering Lantern"]);
  });

  test("a fresh read at the same revision replaces the catalog view, as after a hide or rename", async () => {
    const { state } = serveInventory({
      items: [{ name: "Lamp", quantity: 1, itemId: 6, item: { name: "Whispering Lantern", source: "HB" } }],
      revision: 3,
    });
    const { result, queryClient } = renderInventoryHooks();
    await waitFor(() => expect(result.current.inventory.data?.items[0].item?.name).toBe("Whispering Lantern"));

    state.items = [{ name: "Lamp", quantity: 1, itemId: 6, item: { name: "Lantern of Echoes", source: "HB", hidden: true } }];
    await act(() => queryClient.invalidateQueries({ queryKey: key }));

    await waitFor(() => expect(result.current.inventory.data?.items[0].item).toEqual({ name: "Lantern of Echoes", source: "HB", hidden: true }));
    expect(result.current.inventory.data?.revision).toBe(3);
  });
});

describe("the stat block after an inventory write", () => {
  const character = (ac: number): DnD5eEntityDetails => ({
    templateId: ENTITY, name: "Bram", createdAt: "", source: "homebrew", imported: false, locallyEdited: false, role: "pc",
    ac, hp: 33, speeds: { walk: 30 }, size: "medium", alignment: "", abilityScores: { str: 10, dex: 14, con: 12, int: 8, wis: 10, cha: 10 },
  });

  /** An open board, and a server where each carried item adds 1 to AC 15. */
  function openBoard(items: DnD5eInventory["items"]) {
    const { fake, state } = serveInventory({ items, revision: 1 });
    const templates = { requests: 0, holds: [] as Promise<void>[] };
    server.use(http.post("/api/dnd5e/entities/batch", async () => {
      templates.requests += 1;
      const answer = { entities: [character(15 + state.items.length)] };
      await templates.holds.shift();
      return json(answer);
    }));
    const { result, queryClient } = renderHookWithProviders(() => ({
      board: useEncounterEntityTemplates(5, [ENTITY]), save: useSaveInventory(ENTITY), give: useAppendInventoryItem(),
    }));
    const shownAc = () => [
      result.current.board.data?.[ENTITY]?.ac,
      // What the stat-block editor opens with and sends back.
      queryClient.getQueryData<DnD5eEntityDetails>(ENTITY_KEYS.template(ENTITY))?.ac,
    ];
    return { fake, templates, result, queryClient, shownAc };
  }
  const remove = { replacement: { items: [], expectedRevision: 1 }, scope };

  test("removing or giving an item updates the AC on the open board and in the cached template", async () => {
    const { result, queryClient, shownAc } = openBoard([{ name: "Cloak of Protection", quantity: 1 }]);
    await waitFor(() => expect(shownAc()).toEqual([16, 16]));
    const myCharacter = MY_CHARACTER_KEYS.detail(2, 7, ENTITY);
    queryClient.setQueryData(myCharacter, character(16));

    await act(() => result.current.save.mutateAsync(remove));
    await waitFor(() => expect(shownAc()).toEqual([15, 15]));
    expect(queryClient.getQueryState(myCharacter)?.isInvalidated).toBe(true);

    await act(() => result.current.give.mutateAsync(give));
    await waitFor(() => expect(shownAc()).toEqual([16, 16]));
  });

  test("the AC updates when the browser that saved has closed before the answer", async () => {
    const { result, shownAc } = openBoard([{ name: "Cloak of Protection", quantity: 1 }]);
    await waitFor(() => expect(shownAc()).toEqual([16, 16]));

    await act(() => result.current.save.mutateAsync({ ...remove, scope: { viewer, isCurrent: () => false } }));
    await waitFor(() => expect(shownAc()).toEqual([15, 15]));
  });

  test("a template read that started before the save does not bring the old AC back", async () => {
    const oldAnswer = deferred();
    const { result, templates, shownAc } = openBoard([{ name: "Cloak of Protection", quantity: 1 }]);
    templates.holds.push(oldAnswer.promise);
    await waitFor(() => expect(templates.requests).toBe(1));

    await act(() => result.current.save.mutateAsync(remove));
    oldAnswer.release();
    await waitFor(() => expect(shownAc()).toEqual([15, 15]));
  });
});
