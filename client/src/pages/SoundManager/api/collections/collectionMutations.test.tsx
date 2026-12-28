import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, test, vi } from "vitest";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import type { AudioFileDTO } from "shared/DTO/audio/files.js";
import type { AudioCollection, AudioFile, AudioMacro } from "../../types/AudioItem.js";
import type { AudioCollectionDTO, AudioMacroDTO, MacroWrite } from "shared/DTO/audio/collections.js";
import { collectionKeys, useCollectionQuery } from "./useCollectionQueries.js";
import { usePacks } from "../packs/usePacks.js";
import { useDeckCollections } from "../../components/Deck/useDeckCollections.js";
import { endGmAudioSession } from "../../services/AudioService/session.js";
import { useDeleteCollections, useUpdateCollection } from "./mutations/useCollectionBaseMutations.js";
import {
  useAddToCollection,
  useRemoveFromCollection,
  useUpdateCollectionFile,
} from "./mutations/useCollectionItemMutations.js";
import { useUpdateItemPositions } from "./mutations/useCollectionPositionMutations.js";
import { useSaveMacro, useUpdateMacroVolume } from "./useSfxMutations.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fileDto(id: number, overrides: Partial<AudioFileDTO> = {}): AudioFileDTO {
  return {
    id,
    type: "audio",
    name: `Sound ${id}`,
    audioType: "sfx",
    duration: 5,
    volume: 1,
    delay: 0,
    path: `audio/sfx/sound-${id}.mp3`,
    folderId: 3,
    position: 0,
    addedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function macroDto(id: number, items: AudioFileDTO[], overrides: Partial<AudioMacroDTO> = {}): AudioMacroDTO {
  return {
    id,
    type: "macro",
    audioType: "sfx",
    createdAt: "2026-01-01T00:00:00.000Z",
    name: `Macro ${id}`,
    volume: 1,
    itemCount: items.length,
    position: 0,
    duration: 5,
    items,
    ...overrides,
  };
}

function collectionDto(
  id: number,
  items: (AudioFileDTO | AudioMacroDTO)[],
  overrides: Partial<AudioCollectionDTO> = {}
): AudioCollectionDTO {
  return {
    id,
    type: "collection",
    audioType: "sfx",
    createdAt: "2026-01-01T00:00:00.000Z",
    name: `Collection ${id}`,
    itemCount: items.length,
    position: 0,
    items,
    ...overrides,
  };
}

function audioFileItem(id: number, overrides: Partial<AudioFile> = {}): AudioFile {
  return {
    type: "file",
    id,
    name: `Sound ${id}`,
    audioType: "sfx",
    duration: 5,
    volume: 1,
    delay: 0,
    path: `audio/sfx/sound-${id}.mp3`,
    folderId: 3,
    position: 0,
    ...overrides,
  };
}

describe("A1 · macro mutations refresh macro library and embedded SFX decks", () => {
  function setupSharedMacroServer() {
    let macroMembers: AudioFileDTO[] = [fileDto(101, { name: "Boom", delay: 0, volume: 0.8 })];
    let macroDeleted = false;
    const deckFetchCounts: Record<number, number> = { 10: 0, 20: 0, 30: 0 };

    const currentMacro = () => macroDto(7, macroMembers, { name: "Fireball" });
    const deckWithMacro = (id: number) =>
      collectionDto(id, macroDeleted ? [] : [currentMacro()], { name: `Deck ${id}` });
    const unrelatedDeck = () => collectionDto(30, [fileDto(201, { name: "Wind" })], { name: "Unrelated" });

    server.use(
      http.get("/api/audio/macro", () => json(macroDeleted ? [] : [currentMacro()])),
      http.get("/api/audio/macro/:id", ({ params }) => {
        if (Number(params.id) === 7 && !macroDeleted) return json(currentMacro());
        return apiError(404, "Macro not found");
      }),
      http.get("/api/audio/collections/sfx", () =>
        json([deckWithMacro(10), deckWithMacro(20), unrelatedDeck()])
      ),
      http.get("/api/audio/collections/sfx/:id", ({ params }) => {
        const id = Number(params.id);
        deckFetchCounts[id] = (deckFetchCounts[id] ?? 0) + 1;
        if (id === 10 || id === 20) return json(deckWithMacro(id));
        if (id === 30) return json(unrelatedDeck());
        return apiError(404, "Deck not found");
      }),
      http.post("/api/audio/macro/:id/files", async ({ request }) => {
        const body = (await request.json()) as { fileId: number };
        macroMembers = [...macroMembers, fileDto(body.fileId, { name: "Crackle", delay: 250, volume: 0.6 })];
        return json({ success: true });
      }),
      http.put("/api/audio/macro/:id", async ({ request }) => {
        const body = (await request.json()) as MacroWrite;
        macroMembers = body.items!.map(({ fileId, delay, volume }) => fileDto(fileId, { delay, volume }));
        return json(currentMacro());
      }),
      http.delete("/api/audio/macro/:id/files/:fileId", ({ params }) => {
        const fileId = Number(params.fileId);
        macroMembers = macroMembers.filter((member) => member.id !== fileId);
        return json({ success: true });
      }),
      http.put("/api/audio/macro/:id/files/:fileId", async ({ params, request }) => {
        const fileId = Number(params.fileId);
        const body = (await request.json()) as { delay?: number; volume?: number };
        macroMembers = macroMembers.map((member) =>
          member.id === fileId
            ? {
                ...member,
                delay: body.delay ?? member.delay,
                volume: body.volume ?? member.volume,
              }
            : member
        );
        return json({ success: true });
      }),
      http.delete("/api/audio/macro/:id", () => {
        macroDeleted = true;
        return json({ success: true });
      })
    );

    return { deckFetchCounts };
  }

  function renderSharedMacroObservers() {
    return renderHookWithProviders(() => ({
      macroList: useCollectionQuery("macro", -1),
      macroDetail: useCollectionQuery("macro", 7),
      deckA: useCollectionQuery("sfx", 10),
      deckB: useCollectionQuery("sfx", 20),
      unrelatedDeck: useCollectionQuery("sfx", 30),
      sfxDeckList: useDeckCollections("sfx"),
      addMacroFile: useAddToCollection("macro"),
      removeMacroFile: useRemoveFromCollection("macro"),
      updateMacroFileNested: useUpdateCollectionFile("macro"),
      deleteMacros: useDeleteCollections("macro"),
      saveMacro: useSaveMacro(),
    }));
  }

  const findMacroInDeckList = (collections: readonly AudioCollection[], deckId: number) =>
    collections.find((deck) => deck.id === deckId)?.items?.[0] as AudioMacro | undefined;

  test("an earlier volume save cannot replace a newer macro level while it is saving", async () => {
    const first = deferred();
    const second = deferred();
    let saved = 1;
    const macro = () => macroDto(7, [], { volume: saved });
    server.use(
      http.get("/api/audio/macro", () => json([macro()])),
      http.get("/api/audio/macro/7", () => json(macro())),
      http.put("/api/audio/macro/7", async ({ request }) => {
        const { volume } = await request.json() as { volume: number };
        await (volume === 0.4 ? first : second).promise;
        saved = volume;
        return json(macro());
      })
    );
    const { result, queryClient } = renderHookWithProviders(() => ({
      detail: useCollectionQuery("macro", 7),
      list: useCollectionQuery("macro", -1),
      save: useUpdateMacroVolume(),
    }));
    const expectLevel = (volume: number) => {
      expect(result.current.detail.data).toMatchObject({ volume });
      expect(result.current.list.data?.items?.[0]).toMatchObject({ volume });
    };
    await waitFor(() => expectLevel(1));

    act(() => result.current.save.mutate({ macroId: 7, volume: 0.4 }));
    await waitFor(() => expectLevel(0.4));
    act(() => result.current.save.mutate({ macroId: 7, volume: 0.8 }));
    await waitFor(() => expectLevel(0.8));
    first.resolve();
    try {
      await waitFor(() => {
        expect(queryClient.isMutating()).toBe(1);
        expect(queryClient.isFetching()).toBe(0);
      });
      expectLevel(0.8);
    } finally {
      second.resolve();
    }
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(saved).toBe(0.8);
    expectLevel(0.8);
  });

  test("saving a macro's sounds as a whole refreshes the library, the detail and the decks holding it", async () => {
    const { deckFetchCounts } = setupSharedMacroServer();
    const { result } = renderSharedMacroObservers();
    await waitFor(() => {
      expect(result.current.deckA.data?.items).toHaveLength(1);
      expect(result.current.deckB.data?.items).toHaveLength(1);
      expect(result.current.unrelatedDeck.data?.items).toHaveLength(1);
      expect(result.current.macroDetail.data?.items).toHaveLength(1);
      expect(result.current.sfxDeckList.collections).toHaveLength(3);
    });
    const unrelatedFetchesBefore = deckFetchCounts[30];

    await act(async () => {
      await result.current.saveMacro.mutateAsync({
        id: 7,
        write: { items: [{ fileId: 102, delay: 250, volume: 0.6 }] },
      });
    });

    await waitFor(() => {
      for (const macro of [
        result.current.macroList.data?.items?.[0],
        result.current.deckA.data?.items?.[0],
        result.current.deckB.data?.items?.[0],
        findMacroInDeckList(result.current.sfxDeckList.collections, 10),
      ]) {
        expect((macro as AudioMacro).items).toMatchObject([{ id: 102, delay: 250, volume: 0.6 }]);
      }
      expect(result.current.macroDetail.data?.items).toMatchObject([{ id: 102, delay: 250 }]);
    });
    expect(deckFetchCounts[30]).toBe(unrelatedFetchesBefore);
  });

  test("adding and removing macro files refreshes macro library, detail, and both SFX decks containing the macro", async () => {
    const { deckFetchCounts } = setupSharedMacroServer();
    const { result } = renderSharedMacroObservers();

    await waitFor(() => {
      expect(result.current.macroList.data?.items).toHaveLength(1);
      expect(result.current.deckA.data?.items).toHaveLength(1);
      expect(result.current.deckB.data?.items).toHaveLength(1);
      expect(result.current.unrelatedDeck.data?.items).toHaveLength(1);
    });
    const unrelatedFetchesBefore = deckFetchCounts[30];

    await act(async () => {
      await result.current.addMacroFile.mutateAsync({
        collectionId: 7,
        items: [audioFileItem(102, { name: "Crackle" })],
        parentInfo: { type: "macro", id: -1 },
      });
    });

    await waitFor(() => {
      const deckAMacro = result.current.deckA.data?.items?.[0] as AudioMacro;
      const deckBMacro = result.current.deckB.data?.items?.[0] as AudioMacro;
      const listMacro = result.current.macroList.data?.items?.[0] as AudioMacro;
      const listDeckAMacro = findMacroInDeckList(result.current.sfxDeckList.collections, 10);
      const listDeckBMacro = findMacroInDeckList(result.current.sfxDeckList.collections, 20);
      expect(result.current.macroDetail.data?.items?.map((i) => i.id)).toEqual([101, 102]);
      expect(listMacro.items?.map((i) => i.id)).toEqual([101, 102]);
      expect(deckAMacro.items?.map((i) => i.id)).toEqual([101, 102]);
      expect(deckBMacro.items?.map((i) => i.id)).toEqual([101, 102]);
      expect(listDeckAMacro?.items?.map((i) => i.id)).toEqual([101, 102]);
      expect(listDeckBMacro?.items?.map((i) => i.id)).toEqual([101, 102]);
    });
    expect(deckFetchCounts[30]).toBe(unrelatedFetchesBefore);

    await act(async () => {
      await result.current.removeMacroFile.mutateAsync({
        collectionId: 7,
        items: [audioFileItem(102, { name: "Crackle" })],
      });
    });

    await waitFor(() => {
      const deckAMacro = result.current.deckA.data?.items?.[0] as AudioMacro;
      const deckBMacro = result.current.deckB.data?.items?.[0] as AudioMacro;
      const listMacro = result.current.macroList.data?.items?.[0] as AudioMacro;
      const listDeckAMacro = findMacroInDeckList(result.current.sfxDeckList.collections, 10);
      const listDeckBMacro = findMacroInDeckList(result.current.sfxDeckList.collections, 20);
      expect(result.current.macroDetail.data?.items?.map((i) => i.id)).toEqual([101]);
      expect(listMacro.items?.map((i) => i.id)).toEqual([101]);
      expect(deckAMacro.items?.map((i) => i.id)).toEqual([101]);
      expect(deckBMacro.items?.map((i) => i.id)).toEqual([101]);
      expect(listDeckAMacro?.items?.map((i) => i.id)).toEqual([101]);
      expect(listDeckBMacro?.items?.map((i) => i.id)).toEqual([101]);
    });
    expect(deckFetchCounts[30]).toBe(unrelatedFetchesBefore);
  });

  test("inline and nested macro file edits refresh macro copies and both SFX decks even with virtual or missing parentInfo", async () => {
    const { deckFetchCounts } = setupSharedMacroServer();
    const { result } = renderSharedMacroObservers();

    await waitFor(() => {
      expect(result.current.deckA.data?.items).toHaveLength(1);
      expect(result.current.deckB.data?.items).toHaveLength(1);
      expect(result.current.macroList.data?.items).toHaveLength(1);
    });
    const unrelatedFetchesBefore = deckFetchCounts[30];

    // A member edit through useUpdateCollectionFile("macro")
    await act(async () => {
      await result.current.updateMacroFileNested.mutateAsync({
        collectionId: 7,
        id: 101,
        delay: 900,
      });
    });

    await waitFor(() => {
      const deckAFile = (result.current.deckA.data?.items?.[0] as AudioMacro | undefined)?.items?.[0] as AudioFile | undefined;
      const deckBFile = (result.current.deckB.data?.items?.[0] as AudioMacro | undefined)?.items?.[0] as AudioFile | undefined;
      const listFile = (result.current.macroList.data?.items?.[0] as AudioMacro | undefined)?.items?.[0] as AudioFile | undefined;
      const listDeckAFile = findMacroInDeckList(result.current.sfxDeckList.collections, 10)?.items?.[0] as AudioFile | undefined;
      expect(deckAFile?.delay).toBe(900);
      expect(deckBFile?.delay).toBe(900);
      expect(listFile?.delay).toBe(900);
      expect(listDeckAFile?.delay).toBe(900);
    });

    expect(deckFetchCounts[30]).toBe(unrelatedFetchesBefore);
  });

  test("deleting a macro removes it from the macro library and refreshes both SFX decks that embedded it", async () => {
    const { deckFetchCounts } = setupSharedMacroServer();
    const { result } = renderSharedMacroObservers();

    await waitFor(() => {
      expect(result.current.macroList.data?.items).toHaveLength(1);
      expect(result.current.deckA.data?.items).toHaveLength(1);
      expect(result.current.deckB.data?.items).toHaveLength(1);
    });
    const unrelatedFetchesBefore = deckFetchCounts[30];

    await act(async () => {
      await result.current.deleteMacros.mutateAsync({ ids: [7] });
    });

    await waitFor(() => {
      expect(result.current.macroList.data?.items).toEqual([]);
      expect(result.current.deckA.data?.items).toEqual([]);
      expect(result.current.deckB.data?.items).toEqual([]);
      expect(result.current.sfxDeckList.collections.find((d) => d.id === 10)?.items).toEqual([]);
      expect(result.current.sfxDeckList.collections.find((d) => d.id === 20)?.items).toEqual([]);
    });
    expect(deckFetchCounts[30]).toBe(unrelatedFetchesBefore);
  });

  test("cancels pending first SFX list and detail reads during macro save while keeping unrelated decks narrow and inactive copies stale", async () => {
    let delay = 0;
    let sfxListFetches = 0;
    let deck10Fetches = 0;
    let deck20Fetches = 0;
    let deck30Fetches = 0;
    const holdFirstSfxList = deferred<void>();
    const holdFirstDeck10 = deferred<void>();

    const currentMacro = (d: number) =>
      macroDto(7, [fileDto(101, { name: "Boom", delay: d, volume: 0.8 })], { name: "Fireball" });
    const deck10 = (d: number) => collectionDto(10, [currentMacro(d)], { name: "Deck 10" });
    const deck30 = () => collectionDto(30, [fileDto(201, { name: "Wind" })], { name: "Unrelated" });

    server.use(
      http.get("/api/audio/macro", () => json([currentMacro(delay)])),
      http.get("/api/audio/collections/sfx", async () => {
        sfxListFetches += 1;
        const snapshotDelay = delay;
        if (sfxListFetches === 1) await holdFirstSfxList.promise;
        return json([deck10(snapshotDelay), deck30()]);
      }),
      http.get("/api/audio/collections/sfx/:id", async ({ params }) => {
        const id = Number(params.id);
        if (id === 10) {
          deck10Fetches += 1;
          const snapshotDelay = delay;
          if (deck10Fetches === 1) await holdFirstDeck10.promise;
          return json(deck10(snapshotDelay));
        }
        if (id === 20) {
          deck20Fetches += 1;
          return json(collectionDto(20, [currentMacro(delay)], { name: "Inactive Deck" }));
        }
        if (id === 30) {
          deck30Fetches += 1;
          return json(deck30());
        }
        return apiError(404, "Deck not found");
      }),
      http.put("/api/audio/macro/7/files/101", async ({ request }) => {
        const body = (await request.json()) as { delay?: number };
        delay = body.delay ?? delay;
        return json({ success: true });
      })
    );

    const { result, queryClient } = renderHookWithProviders(() => ({
      macroList: useCollectionQuery("macro", -1),
      sfxDeckList: useDeckCollections("sfx"),
      deckA: useCollectionQuery("sfx", 10),
      unrelatedDeck: useCollectionQuery("sfx", 30),
      updateMacroFile: useUpdateCollectionFile("macro"),
    }));

    // Seed an inactive cached SFX deck that contains macro 7 (no mounted observer)
    queryClient.setQueryData(collectionKeys.collection("sfx", 20), {
      id: 20,
      type: "collection",
      audioType: "sfx",
      name: "Inactive Deck",
      items: [
        {
          id: 7,
          type: "macro",
          audioType: "sfx",
          name: "Fireball",
          volume: 1,
          items: [audioFileItem(101, { name: "Boom", delay: 0 })],
        },
      ],
    });

    // Wait for macro library and unrelated deck to load while SFX list and deck 10 first reads are still pending
    await waitFor(() => {
      expect(result.current.macroList.data?.items).toHaveLength(1);
      expect(result.current.unrelatedDeck.data?.items).toHaveLength(1);
      expect(sfxListFetches).toBe(1);
      expect(deck10Fetches).toBe(1);
    });
    expect(result.current.sfxDeckList.collections).toEqual([]);
    expect(result.current.deckA.data).toBeUndefined();

    // Save macro edit while first SFX list and detail GETs are still in flight
    await act(async () => {
      await result.current.updateMacroFile.mutateAsync({ collectionId: 7, id: 101, delay: 450, volume: 0.8 });
    });

    // Release the obsolete pre-edit initial replies after the save
    holdFirstSfxList.resolve();
    holdFirstDeck10.resolve();

    await waitFor(() => {
      const listDeckFile = findMacroInDeckList(result.current.sfxDeckList.collections, 10)?.items?.[0] as AudioFile | undefined;
      const detailDeckFile = (result.current.deckA.data?.items?.[0] as AudioMacro | undefined)?.items?.[0] as AudioFile | undefined;
      expect(listDeckFile?.delay).toBe(450);
      expect(detailDeckFile?.delay).toBe(450);
    });

    expect(sfxListFetches).toBe(2);
    expect(deck10Fetches).toBe(2);
    // Known unrelated deck stayed narrow (not refetched)
    expect(deck30Fetches).toBe(1);
    // Inactive deck containing macro 7 was marked stale without refetching
    expect(deck20Fetches).toBe(0);
    expect(queryClient.getQueryState(collectionKeys.collection("sfx", 20))?.isInvalidated).toBe(true);
  });
});

describe("A2 · useUpdateCollectionFile keeps local edits narrow and reconciles partial failures", () => {
  test("changing only local volume refreshes the current collection type without reloading other types or notifying the tree", async () => {
    let playlistVolume = 0.8;
    let ambienceFetches = 0;
    const onGlobalFileUpdated = vi.fn();

    server.use(
      http.get("/api/audio/collections/playlist/1", () =>
        json(collectionDto(1, [fileDto(101, { name: "Rain", volume: playlistVolume })], { name: "Travel" }))
      ),
      http.get("/api/audio/collections/ambience/2", () => {
        ambienceFetches += 1;
        return json(collectionDto(2, [fileDto(101, { name: "Rain", volume: 0.9 })], { name: "Storm" }));
      }),
      http.put("/api/audio/collections/playlist/1/files/101", async ({ request }) => {
        const body = (await request.json()) as { volume?: number };
        playlistVolume = body.volume ?? playlistVolume;
        return json({ success: true });
      })
    );

    const { result } = renderHookWithProviders(() => ({
      playlist: useCollectionQuery("playlist", 1),
      ambience: useCollectionQuery("ambience", 2),
      updateFile: useUpdateCollectionFile("playlist", { onGlobalFileUpdated }),
    }));

    await waitFor(() => {
      expect(result.current.playlist.data?.items).toHaveLength(1);
      expect(result.current.ambience.data?.items).toHaveLength(1);
    });
    expect(ambienceFetches).toBe(1);

    await act(async () => {
      await result.current.updateFile.mutateAsync({
        collectionId: 1,
        id: 101,
        volume: 0.35,
      });
    });

    await waitFor(() => {
      const file = result.current.playlist.data?.items?.[0] as AudioFile | undefined;
      expect(file?.volume).toBe(0.35);
    });
    expect(ambienceFetches).toBe(1);
    expect(onGlobalFileUpdated).not.toHaveBeenCalled();
  });

  test("when membership commits and global metadata fails, the error is preserved and the committed membership is reconciled", async () => {
    let playlistVolume = 0.8;
    let ambienceFetches = 0;
    const onGlobalFileUpdated = vi.fn();

    server.use(
      http.get("/api/audio/collections/playlist/1", () =>
        json(collectionDto(1, [fileDto(101, { name: "Rain", volume: playlistVolume })], { name: "Travel" }))
      ),
      http.get("/api/audio/collections/ambience/2", () => {
        ambienceFetches += 1;
        return json(collectionDto(2, [fileDto(101, { name: "Rain", volume: 0.9 })], { name: "Storm" }));
      }),
      http.put("/api/audio/collections/playlist/1/files/101", async ({ request }) => {
        const body = (await request.json()) as { volume?: number };
        playlistVolume = body.volume ?? playlistVolume;
        return json({ success: true });
      }),
      http.put("/api/audio/files/101", () => apiError(400, "A file with that name already exists"))
    );

    const { result } = renderHookWithProviders(() => ({
      playlist: useCollectionQuery("playlist", 1),
      ambience: useCollectionQuery("ambience", 2),
      updateFile: useUpdateCollectionFile("playlist", { onGlobalFileUpdated }),
    }));

    await waitFor(() => {
      expect(result.current.playlist.data?.items).toHaveLength(1);
      expect(result.current.ambience.data?.items).toHaveLength(1);
    });

    let caughtError: unknown;
    await act(async () => {
      try {
        await result.current.updateFile.mutateAsync({
          collectionId: 1,
          id: 101,
          volume: 0.25,
          name: "Taken",
        });
      } catch (err) {
        caughtError = err;
      }
    });

    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toBe("A file with that name already exists");

    await waitFor(() => {
      const file = result.current.playlist.data?.items?.[0] as AudioFile | undefined;
      expect(file?.volume).toBe(0.25);
    });
    expect(ambienceFetches).toBe(1);
    expect(onGlobalFileUpdated).not.toHaveBeenCalled();
  });

  test("global file rename cancels a pending first ambience read so stale pre-edit data does not stick", async () => {
    let currentName = "Rain";
    let ambienceFetches = 0;
    const holdFirstAmbience = deferred<void>();

    server.use(
      http.get("/api/audio/collections/playlist/1", () =>
        json(collectionDto(1, [fileDto(101, { name: currentName })], { name: "Travel" }))
      ),
      http.get("/api/audio/collections/ambience/2", async () => {
        ambienceFetches += 1;
        const snapshotName = currentName;
        if (ambienceFetches === 1) await holdFirstAmbience.promise;
        return json(collectionDto(2, [fileDto(101, { name: snapshotName })], { name: "Storm" }));
      }),
      http.put("/api/audio/files/101", async ({ request }) => {
        const body = (await request.json()) as { name?: string };
        currentName = body.name ?? currentName;
        return json({
          id: 101,
          name: currentName,
          audio_type: "ambience",
          rel_path: `audio/ambience/${currentName}.mp3`,
          url: null,
          folder_id: 2,
          duration: 90,
        });
      })
    );

    const { result } = renderHookWithProviders(() => ({
      playlist: useCollectionQuery("playlist", 1),
      ambience: useCollectionQuery("ambience", 2),
      updateFile: useUpdateCollectionFile("playlist"),
    }));

    await waitFor(() => {
      expect(result.current.playlist.data?.items).toHaveLength(1);
      expect(ambienceFetches).toBe(1);
    });
    expect(result.current.ambience.data).toBeUndefined();

    await act(async () => {
      await result.current.updateFile.mutateAsync({
        collectionId: 1,
        id: 101,
        name: "Downpour",
      });
    });

    // Release the obsolete pre-edit ambience GET after the rename commits
    holdFirstAmbience.resolve();

    await waitFor(() => {
      expect(result.current.ambience.data?.items?.[0]?.name).toBe("Downpour");
    });
    expect(ambienceFetches).toBe(2);
  });
});

describe("A3 · failed reorders restore original order and numeric positions without corrupting the snapshot", () => {
  const initialTracks = [
    fileDto(10, { name: "Track A", audioType: "music", position: 0 }),
    fileDto(20, { name: "Track B", audioType: "music", position: 1 }),
    fileDto(30, { name: "Track C", audioType: "music", position: 2 }),
    fileDto(40, { name: "Track D", audioType: "music", position: 3 }),
  ];

  test("rejecting a single-item move restores original order and positions before settlement refetch completes", async () => {
    let getCount = 0;
    const heldRefetch = deferred<void>();

    server.use(
      http.get("/api/audio/collections/playlist/1", async () => {
        getCount += 1;
        if (getCount > 1) await heldRefetch.promise;
        return json(collectionDto(1, initialTracks, { name: "Combat" }));
      }),
      http.put("/api/audio/collections/playlist/1/files/order", () =>
        apiError(500, "Reorder failed")
      )
    );

    const { result } = renderHookWithProviders(() => ({
      playlist: useCollectionQuery("playlist", 1),
      move: useUpdateItemPositions("playlist"),
    }));

    await waitFor(() => expect(result.current.playlist.data?.items).toHaveLength(4));
    const snapshotBefore = result.current.playlist.data!.items!;

    await act(async () => {
      await expect(
        result.current.move.mutateAsync({
          collectionId: 1,
          fileIds: [10],
          beforeFileId: 40,
        })
      ).rejects.toThrow("Reorder failed");
    });

    // While the settlement refetch is still held, the rolled-back cache and snapshot must be untouched
    expect(result.current.playlist.data?.items?.map((i) => ({ id: i.id, position: i.position }))).toEqual([
      { id: 10, position: 0 },
      { id: 20, position: 1 },
      { id: 30, position: 2 },
      { id: 40, position: 3 },
    ]);
    expect(snapshotBefore.map((i) => ({ id: i.id, position: i.position }))).toEqual([
      { id: 10, position: 0 },
      { id: 20, position: 1 },
      { id: 30, position: 2 },
      { id: 40, position: 3 },
    ]);

    heldRefetch.resolve();
    await waitFor(() => expect(getCount).toBe(2));
  });

  test("a gapped move previews the server order, rolls back on 409 and refetches missing members", async () => {
    const tracks = [...initialTracks, fileDto(50, { audioType: "music", position: 4 })];
    const heldPut = deferred<void>();
    const heldRefetch = deferred<void>();
    let body: unknown;
    server.use(
      http.get("/api/audio/collections/playlist/1", async () => {
        if (!body) return json(collectionDto(1, tracks));
        await heldRefetch.promise;
        return json(collectionDto(1, tracks.filter(track => track.id !== 40)));
      }),
      http.put("/api/audio/collections/playlist/1/files/order", async ({ request }) => {
        body = await request.json();
        await heldPut.promise;
        return apiError(409, "Membership changed");
      })
    );

    const { result, queryClient } = renderHookWithProviders(() => ({
      playlist: useCollectionQuery("playlist", 1),
      move: useUpdateItemPositions("playlist"),
    }));
    const order = () => queryClient.getQueryData<AudioCollection>(
      collectionKeys.collection("playlist", 1)
    )?.items?.map(item => [item.id, item.position]);
    await waitFor(() => expect(result.current.playlist.data?.items).toHaveLength(5));

    const move = { fileIds: [20, 40], beforeFileId: null };
    const pending = result.current.move.mutateAsync({ collectionId: 1, ...move });
    await waitFor(() => expect(body).toEqual(move));
    expect(order()).toEqual([[10, 0], [30, 1], [50, 2], [20, 3], [40, 4]]);

    heldPut.resolve();
    await act(async () => {
      await expect(pending).rejects.toThrow("Membership changed");
    });
    expect(order()).toEqual([[10, 0], [20, 1], [30, 2], [40, 3], [50, 4]]);
    heldRefetch.resolve();
    await waitFor(() => expect(order()?.map(([id]) => id)).toEqual([10, 20, 30, 50]));
  });
});

describe("A4 · useUpdateCollection avoids fabricating absent detail and guards rollback", () => {
  test("rejecting a rename without cached detail preserves the original error, fabricates no detail, and settles the list", async () => {
    let listFetches = 0;

    server.use(
      http.get("/api/audio/collections/playlist", () => {
        listFetches += 1;
        return json([collectionDto(1, [fileDto(10, { name: "Track A" })], { name: "Tavern" })]);
      }),
      http.put("/api/audio/collections/playlist/1", () => apiError(500, "Rename failed"))
    );

    const { result, queryClient } = renderHookWithProviders(() => ({
      list: useCollectionQuery("playlist", -1),
      updatePlaylist: useUpdateCollection("playlist"),
    }));

    await waitFor(() => expect(result.current.list.data?.items).toHaveLength(1));
    expect(queryClient.getQueryData(collectionKeys.collection("playlist", 1))).toBeUndefined();

    let caughtError: unknown;
    await act(async () => {
      try {
        await result.current.updatePlaylist.mutateAsync({ id: 1, name: "Broken Name" });
      } catch (err) {
        caughtError = err;
      }
    });

    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toContain("500");
    expect(queryClient.getQueryData(collectionKeys.collection("playlist", 1))).toBeUndefined();
    await waitFor(() => expect(listFetches).toBe(2));
  });

  test("rejecting a rename with cached detail restores the previous detail and settles", async () => {
    let detailFetches = 0;
    const heldRefetch = deferred<void>();

    server.use(
      http.get("/api/audio/collections/playlist/1", async () => {
        detailFetches += 1;
        if (detailFetches > 1) await heldRefetch.promise;
        return json(
          collectionDto(1, [fileDto(10, { name: "Track A" })], {
            name: "Tavern",
            description: "Cozy lute music",
          })
        );
      }),
      http.put("/api/audio/collections/playlist/1", () => apiError(500, "Rename failed"))
    );

    const { result } = renderHookWithProviders(() => ({
      detail: useCollectionQuery("playlist", 1),
      updatePlaylist: useUpdateCollection("playlist"),
    }));

    await waitFor(() => expect(result.current.detail.data?.name).toBe("Tavern"));

    await act(async () => {
      await expect(
        result.current.updatePlaylist.mutateAsync({ id: 1, name: "Failed Rename" })
      ).rejects.toThrow("500");
    });

    // While settlement refetch is held, detail is rolled back with name, description, and items intact
    expect(result.current.detail.data?.name).toBe("Tavern");
    expect(result.current.detail.data?.description).toBe("Cozy lute music");
    expect(result.current.detail.data?.items?.map((i) => i.id)).toEqual([10]);

    heldRefetch.resolve();
    await waitFor(() => expect(detailFetches).toBe(2));
  });
});

describe("04-R3 · rollback never recreates teardown-cleared keys or overwrites newer entries", () => {
  const initialTracks = [
    fileDto(10, { name: "Track A", audioType: "music", position: 0 }),
    fileDto(20, { name: "Track B", audioType: "music", position: 1 }),
    fileDto(30, { name: "Track C", audioType: "music", position: 2 }),
  ];

  test("GM session teardown during a pending rename rejection leaves the collection key absent", async () => {
    const holdPut = deferred<void>();

    server.use(
      http.get("/api/audio/collections/playlist/1", () =>
        json(collectionDto(1, initialTracks, { name: "Tavern" }))
      ),
      http.put("/api/audio/collections/playlist/1", async () => {
        await holdPut.promise;
        return apiError(500, "Rename failed");
      })
    );

    const { result, queryClient } = renderHookWithProviders(() => ({
      detail: useCollectionQuery("playlist", 1),
      updatePlaylist: useUpdateCollection("playlist"),
    }));

    await waitFor(() => expect(result.current.detail.data?.name).toBe("Tavern"));

    const renamePromise = result.current.updatePlaylist.mutateAsync({
      id: 1,
      name: "Optimistic Name",
    });

    await waitFor(() =>
      expect(
        queryClient.getQueryData<AudioCollection>(collectionKeys.collection("playlist", 1))?.name
      ).toBe("Optimistic Name")
    );

    // Tear down GM audio session while rename is in flight, then reject the write
    act(() => {
      endGmAudioSession(queryClient);
    });
    expect(queryClient.getQueryState(collectionKeys.collection("playlist", 1))).toBeUndefined();

    holdPut.resolve();
    await act(async () => {
      await expect(renamePromise).rejects.toThrow("500");
    });

    expect(queryClient.getQueryData(collectionKeys.collection("playlist", 1))).toBeUndefined();
    expect(queryClient.getQueryState(collectionKeys.collection("playlist", 1))).toBeUndefined();
  });

  test("GM session teardown during a pending reorder rejection leaves the collection key absent", async () => {
    const holdPut = deferred<void>();

    server.use(
      http.get("/api/audio/collections/playlist/1", () =>
        json(collectionDto(1, initialTracks, { name: "Combat" }))
      ),
      http.put("/api/audio/collections/playlist/1/files/order", async () => {
        await holdPut.promise;
        return apiError(500, "Reorder failed");
      })
    );

    const { result, queryClient } = renderHookWithProviders(() => ({
      detail: useCollectionQuery("playlist", 1),
      move: useUpdateItemPositions("playlist"),
    }));

    await waitFor(() => expect(result.current.detail.data?.items).toHaveLength(3));

    const movePromise = result.current.move.mutateAsync({
      collectionId: 1,
      fileIds: [10],
      beforeFileId: null,
    });

    await waitFor(() =>
      expect(
        queryClient
          .getQueryData<AudioCollection>(collectionKeys.collection("playlist", 1))
          ?.items?.map((i) => i.id)
      ).toEqual([20, 30, 10])
    );

    act(() => {
      endGmAudioSession(queryClient);
    });
    expect(queryClient.getQueryState(collectionKeys.collection("playlist", 1))).toBeUndefined();

    holdPut.resolve();
    await act(async () => {
      await expect(movePromise).rejects.toThrow("Reorder failed");
    });

    expect(queryClient.getQueryData(collectionKeys.collection("playlist", 1))).toBeUndefined();
    expect(queryClient.getQueryState(collectionKeys.collection("playlist", 1))).toBeUndefined();
  });

  test("rollback of a rejected write does not overwrite a newer cache entry", async () => {
    let getCount = 0;
    const holdPut = deferred<void>();
    const holdSettlementRefetch = deferred<void>();

    server.use(
      http.get("/api/audio/collections/playlist/1", async () => {
        getCount += 1;
        if (getCount > 1) await holdSettlementRefetch.promise;
        return json(collectionDto(1, initialTracks, { name: "Tavern" }));
      }),
      http.put("/api/audio/collections/playlist/1", async () => {
        await holdPut.promise;
        return apiError(500, "Stale rename failed");
      })
    );

    const { result, queryClient } = renderHookWithProviders(() => ({
      detail: useCollectionQuery("playlist", 1),
      updatePlaylist: useUpdateCollection("playlist"),
    }));

    await waitFor(() => expect(result.current.detail.data?.name).toBe("Tavern"));

    const renamePromise = result.current.updatePlaylist.mutateAsync({
      id: 1,
      name: "Stale Optimistic",
    });

    await waitFor(() =>
      expect(
        queryClient.getQueryData<AudioCollection>(collectionKeys.collection("playlist", 1))?.name
      ).toBe("Stale Optimistic")
    );

    // A newer authoritative value lands in cache before the older mutation rejects
    const newerEntry: AudioCollection = {
      ...queryClient.getQueryData<AudioCollection>(collectionKeys.collection("playlist", 1))!,
      name: "Newer Saved Name",
    };
    act(() => {
      queryClient.setQueryData(collectionKeys.collection("playlist", 1), newerEntry);
    });

    holdPut.resolve();
    await act(async () => {
      await expect(renamePromise).rejects.toThrow("500");
    });

    // While settlement refetch is held, the newer entry must remain intact (not reverted to "Tavern")
    expect(
      queryClient.getQueryData<AudioCollection>(collectionKeys.collection("playlist", 1))?.name
    ).toBe("Newer Saved Name");

    holdSettlementRefetch.resolve();
    await waitFor(() => expect(getCount).toBe(2));
  });
});

describe("useAddToCollection on a stale cached soundboard", () => {
  test("sends the add request from a stale cached board and replaces the stale copy with the refetched server order", async () => {
    let getCount = 0;
    let sentBody: unknown;
    const serverAfterAdd = [
      fileDto(104, { name: "Thunder", position: 0 }),
      fileDto(101, { name: "Door", position: 1 }),
      fileDto(102, { name: "Bell", position: 2 }),
      fileDto(103, { name: "Growl", position: 3 }),
    ];

    server.use(
      http.get("/api/audio/collections/sfx/10", () => {
        getCount += 1;
        // First read seeds a stale tab that has not seen files 102 and 103 added elsewhere.
        const items = getCount === 1
          ? [fileDto(101, { name: "Door", position: 0 })]
          : serverAfterAdd;
        return json(collectionDto(10, items, { name: "Board" }));
      }),
      http.post("/api/audio/collections/sfx/10/files/batch", async ({ request }) => {
        sentBody = await request.json();
        return json({ message: "Added 1 files to sfx collection" }, 201);
      })
    );

    const { result } = renderHookWithProviders(() => ({
      board: useCollectionQuery("sfx", 10),
      addFiles: useAddToCollection("sfx"),
    }));

    await waitFor(() => expect(result.current.board.data?.items?.map((i) => i.id)).toEqual([101]));

    await act(async () => {
      await result.current.addFiles.mutateAsync({
        collectionId: 10,
        items: [audioFileItem(102, { name: "Bell" }), audioFileItem(104, { name: "Thunder" })],
        position: 0,
      });
    });

    expect(sentBody).toEqual({ fileIds: [102, 104], startPosition: 0 });
    await waitFor(() =>
      expect(
        result.current.board.data?.items?.map((item) => ({ id: item.id, position: item.position }))
      ).toEqual([
        { id: 104, position: 0 },
        { id: 101, position: 1 },
        { id: 102, position: 2 },
        { id: 103, position: 3 },
      ])
    );
  });
});

test("a renamed and then deleted scene updates the open pack list, including its saved name", async () => {
  let scene: { available: true; id: number; name: string } | { available: false; savedName: string } =
    { available: true, id: 3, name: "Forest" };
  server.use(
    http.get("/api/audio/packs", () => json([{ id: 7, name: "Docks", slots: { ambience: scene } }])),
    http.put("/api/audio/collections/ambience/3", () => {
      scene = { available: true, id: 3, name: "Waves" };
      return json({});
    }),
    http.delete("/api/audio/collections/ambience/3", () => {
      scene = { available: false, savedName: "Forest" };
      return json({});
    }),
  );
  const { result } = renderHookWithProviders(() => ({
    packs: usePacks(),
    rename: useUpdateCollection("ambience"),
    remove: useDeleteCollections("ambience"),
  }));
  const slot = () => result.current.packs.list.data?.[0].slots.ambience;
  await waitFor(() => expect(slot()).toEqual(scene));
  await act(() => result.current.rename.mutateAsync({ id: 3, name: "Waves" }));
  await waitFor(() => expect(slot()).toEqual({ available: true, id: 3, name: "Waves" }));
  await act(() => result.current.remove.mutateAsync({ ids: [3] }));
  await waitFor(() => expect(slot()).toEqual({ available: false, savedName: "Forest" }));
});
