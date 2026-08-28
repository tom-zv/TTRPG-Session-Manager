import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import type { VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { builtInTermRows, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import { termOptions } from "./libraryVocabulary.js";
import type { Dnd5eSource } from "shared/DTO/dnd5eLibrary/types.js";
import { useUpdateDnD5eEntity } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { useDeleteItem } from "./useItemQueries.js";
import { useCreateTerm, useDeleteTerm, useSources, useVocabulary } from "./useLibrary.js";

describe("the shared vocabulary", () => {
  test("a term added through the mutation is offered at once, and gone again once deleted", async () => {
    const terms: VocabularyTerm[] = builtInTermRows();
    server.use(
      http.get("/api/dnd5e/vocabulary", () => json({ terms })),
      http.post("/api/dnd5e/vocabulary/:kind/:code", async ({ params, request }) => {
        const body = (await request.json()) as { label: string };
        return json({ term: { kind: params.kind, code: params.code, label: body.label, builtIn: false, position: 1000 } }, 201);
      }),
      http.delete("/api/dnd5e/vocabulary/:kind/:code", () => new Response(null, { status: 204 })),
    );
    const { result } = renderHookWithProviders(() => ({
      vocabulary: useVocabulary(), create: useCreateTerm(), remove: useDeleteTerm(),
    }));
    await waitFor(() => expect(result.current.vocabulary.isSuccess).toBe(true));
    // Before the term exists, the damage types are the thirteen built-in ones, in seeded order.
    expect(termOptions("damageType").map(option => option.value).slice(0, 2)).toEqual(["acid", "bludgeoning"]);
    expect(termOptions("damageType")).toHaveLength(13);

    await act(() => result.current.create.mutateAsync({ kind: "damageType", code: "sonic", input: { label: "Sonic" } }));
    expect(termOptions("damageType").at(-1)).toEqual({ value: "sonic", label: "Sonic" });
    expect(termOptions("condition")).toHaveLength(16);

    await act(() => result.current.remove.mutateAsync({ kind: "damageType", code: "sonic" }));
    expect(termOptions("damageType")).toHaveLength(13);
  });
});

describe("the source list", () => {
  test("deleting a record reads the sources again, so the record counts stay right", async () => {
    let recordCount = 1;
    const source = (): Dnd5eSource => ({ code: "MYBOOK", name: "My Book", kind: "homebrew", edition: null, createdAt: "", recordCount });
    server.use(
      http.get("/api/dnd5e/sources", () => json({ sources: [source()] })),
      http.delete("/api/dnd5e/items/:id", () => { recordCount = 0; return new Response(null, { status: 204 }); }),
    );
    const { result } = renderHookWithProviders(() => ({ sources: useSources(), remove: useDeleteItem() }));
    await waitFor(() => expect(result.current.sources.data?.[0]?.recordCount).toBe(1));

    const scope = { viewer: { userId: 1, isGm: true, campaignId: 1 }, isCurrent: () => true };
    await act(() => result.current.remove.mutateAsync({ id: 7, scope, shared: false }));
    await waitFor(() => expect(result.current.sources.data?.[0]?.recordCount).toBe(0));
  });

  test("saving a record under another source reads the sources again, with no editor open to do it", async () => {
    let recordCount = 0;
    const source = (): Dnd5eSource => ({ code: "MYBOOK", name: "My Book", kind: "homebrew", edition: null, createdAt: "", recordCount });
    server.use(
      http.get("/api/dnd5e/sources", () => json({ sources: [source()] })),
      http.put("/api/dnd5e/entities/:id", () => { recordCount = 1; return json({ entity: { templateId: 7, name: "Moth Wraith", source: "MYBOOK" } }); }),
    );
    const { result } = renderHookWithProviders(() => ({ sources: useSources(), update: useUpdateDnD5eEntity() }));
    await waitFor(() => expect(result.current.sources.data?.[0]?.recordCount).toBe(0));

    await act(() => result.current.update.mutateAsync({ id: 7, data: { source: "MYBOOK" }, campaignId: null }));
    await waitFor(() => expect(result.current.sources.data?.[0]?.recordCount).toBe(1));
  });
});
