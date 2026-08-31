import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { nerisVoss, reprojectSheet } from "../../components/pcSheet/testSupport/fixtures.js";
import { SPELL_KEYS } from "./keys.js";
import { PC_CATALOG_KEYS } from "./pcSheetKeys.js";
import {
  useCreatePcCatalogOption, useDeletePcCatalogOption, usePcCatalogDetail, usePcCatalogList, usePcCatalogUsage, useSetPcCatalogVisibility,
} from "./usePcCatalog.js";
import { useSpellIndex } from "./useSpellQueries.js";
import { usePcSheet } from "./usePcSheet.js";

const gm = { userId: 1, isGm: true, campaignId: 1 };
const player = { userId: 2, isGm: false, campaignId: 1 };
const scope = { viewer: gm, isCurrent: () => true };
const parent: PcCatalogOptionDetail = {
  id: 1, name: "Ward", kind: "class", source: "HB", origin: "homebrew",
  metadata: {}, choices: [], sections: [], references: [],
};
const child: PcCatalogOptionDetail = {
  ...parent, id: 2, name: "Fine Aim", kind: "classFeature", parent,
};

describe("PC catalog scoped data", () => {
  test("hiding a parent refreshes displayed descendants and list totals in the campaign", async () => {
    let hidden = false;
    let releaseRefetch = () => {};
    const heldRefetch = new Promise<void>(resolve => { releaseRefetch = resolve; });
    const build = structuredClone(nerisVoss.build);
    build.features[0].source.catalogId = 2;
    const assigned = reprojectSheet(nerisVoss, { build });
    const redactedBuild = structuredClone(build);
    delete redactedBuild.features[0].source.catalogId;
    const redacted = reprojectSheet(nerisVoss, { build: redactedBuild });
    server.use(
      http.get("/api/dnd5e/pc-options", async ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get("campaignId")).toBe("1");
        expect(url.searchParams.get("q")).toBe("Fine");
        expect(url.searchParams.get("offset")).toBe("25");
        if (hidden) await heldRefetch;
        return json({ rows: hidden ? [] : [child], total: hidden ? 0 : 1, offset: 25, limit: 25 });
      }),
      http.get("/api/dnd5e/pc-options/:id", () => hidden ? apiError(404, "Not found") : json(child)),
      http.get("/api/dnd5e/entities/:id/pc-sheet", async () => {
        if (hidden) await heldRefetch;
        return json(hidden ? redacted : assigned);
      }),
      http.put("/api/dnd5e/pc-options/:id/visibility", async ({ request }) => {
        expect(await request.json()).toEqual({ hidden: true });
        hidden = true;
        return json({ ...parent, placement: { campaignId: 1, hidden: true } });
      }),
    );
    const { result, queryClient } = renderHookWithProviders(() => ({
      list: usePcCatalogList(player, { q: "Fine", offset: 25, limit: 25 }),
      detail: usePcCatalogDetail(player, 2),
      sheet: usePcSheet(player, nerisVoss.entity.templateId),
      hide: useSetPcCatalogVisibility(),
    }));
    await waitFor(() => expect(result.current.detail.data?.name).toBe("Fine Aim"));
    await waitFor(() => expect(result.current.list.data?.total).toBe(1));
    await waitFor(() => expect(result.current.sheet.data?.build.features[0].source.catalogId).toBe(2));
    const hide = () => result.current.hide.mutateAsync({ scope, id: 1, input: { hidden: true } });
    let mutation: ReturnType<typeof hide> | undefined;
    act(() => { mutation = hide(); });
    try {
      await waitFor(() => {
        expect(hidden).toBe(true);
        expect(result.current.list.isFetching).toBe(true);
        expect(result.current.sheet.isFetching).toBe(true);
      });
      expect(result.current.list.data?.rows).toEqual([child]);
      expect(result.current.sheet.data?.build.features[0].source.catalogId).toBe(2);
    } finally {
      await act(async () => {
        releaseRefetch();
        await mutation;
      });
    }
    await waitFor(() => expect(result.current.detail.data).toBeNull());
    expect(result.current.list.data?.rows).toEqual([]);
    expect(result.current.list.data?.total).toBe(0);
    await waitFor(() => {
      expect(result.current.sheet.data?.build.features[0].name).toBe(assigned.build.features[0].name);
      expect(result.current.sheet.data?.build.features[0].source.catalogId).toBeUndefined();
    });
    expect(queryClient.getQueryData(PC_CATALOG_KEYS.detail(gm, 2))).toBeUndefined();
  });

  test.each([
    { status: 401, message: "Session expired" },
    { status: 403, message: "GM access required" },
    { status: 404, message: "Campaign unavailable" },
    { status: 400, message: "Name required" },
    { status: 400, message: "Invalid option", issues: [{ path: "name", message: "Name required" }] },
    { status: 503, message: "Try again later" },
  ])("catalog writes expose HTTP $status for $message", async ({ status, message, issues }) => {
    server.use(http.post("/api/dnd5e/pc-options", () =>
      json({ message, ...(issues && { details: issues }) }, status)));
    const { result } = renderHookWithProviders(() => useCreatePcCatalogOption());
    await act(async () => {
      await expect(result.current.mutateAsync({ scope, input: { kind: "class", name: "Ward" } }))
        .rejects.toMatchObject({ status, message, ...(issues && { issues }) });
    });
  });

  test("deleting an open option refreshes the list without reading the deleted option again", async () => {
    let deleted = false;
    const reads: string[] = [];
    server.use(
      http.get("/api/dnd5e/pc-options", () => json({ rows: deleted ? [] : [parent], total: deleted ? 0 : 1, offset: 0, limit: 25 })),
      http.get("/api/dnd5e/pc-options/:id", ({ params }) => {
        reads.push(String(params.id));
        return deleted ? apiError(404, "Not found") : json(parent);
      }),
      http.get("/api/dnd5e/pc-options/:id/usage", ({ params }) => {
        reads.push(`usage of ${String(params.id)}`);
        return json({ entities: [], items: [], spells: [], options: [], characters: [] });
      }),
      http.delete("/api/dnd5e/pc-options/:id", () => {
        deleted = true;
        return new Response(null, { status: 204 });
      }),
    );
    const { result, rerender } = renderHookWithProviders(() => ({
      list: usePcCatalogList(gm), detail: usePcCatalogDetail(gm, 1), remove: useDeletePcCatalogOption(),
      usage: usePcCatalogUsage(gm, 1), otherUsage: usePcCatalogUsage(gm, 2),
    }));
    await waitFor(() => expect(result.current.detail.data?.name).toBe("Ward"));
    await waitFor(() => expect(result.current.usage.isSuccess && result.current.otherUsage.isSuccess).toBe(true));
    const before = reads.length;
    await act(() => result.current.remove.mutateAsync({ scope, id: 1, cascade: false }));
    rerender();
    await waitFor(() => expect(result.current.list.data?.total).toBe(0));
    expect(result.current.detail.fetchStatus).toBe("idle");
    await waitFor(() => expect(reads.slice(before)).toEqual(["usage of 2"]));
  });

  test("a write answered after its section closed leaves the list stale for the next visit", async () => {
    let names = ["Old"];
    server.use(
      http.get("/api/dnd5e/pc-options", () => json({ rows: names.map(name => ({ ...parent, name })), total: names.length, offset: 0, limit: 25 })),
      http.post("/api/dnd5e/pc-options", () => {
        names = ["New"];
        return json(parent);
      }),
    );
    const { result, queryClient } = renderHookWithProviders(() => ({ list: usePcCatalogList(gm), create: useCreatePcCatalogOption() }));
    await waitFor(() => expect(result.current.list.data?.rows[0].name).toBe("Old"));
    await act(() => result.current.create.mutateAsync({ scope: { ...scope, isCurrent: () => false }, input: { kind: "class", name: "Ward" } }));
    expect(result.current.list.data?.rows[0].name).toBe("Old");
    expect(queryClient.getQueryState(PC_CATALOG_KEYS.list(gm, {}))?.isInvalidated).toBe(true);
  });

  test("a player without a campaign cannot query private catalog options", async () => {
    let requests = 0;
    server.use(http.get("/api/dnd5e/pc-options", () => {
      requests += 1;
      return json({ rows: [], total: 0, offset: 0, limit: 25 });
    }));
    const { result } = renderHookWithProviders(() => usePcCatalogList({ ...player, campaignId: null }));
    expect(result.current.fetchStatus).toBe("idle");
    expect(requests).toBe(0);
  });

  test("the sheet and Compendium spell pickers share the existing spell index", async () => {
    let requests = 0;
    server.use(http.get("/api/dnd5e/spells", () => {
      requests += 1;
      return json({ spells: [{ id: 7, name: "Magic Missile", source: "PHB", level: 1 }] });
    }));
    const { result, queryClient } = renderHookWithProviders(() => ({
      compendium: useSpellIndex(),
      sheet: useSpellIndex(),
    }), { user: testUser() });
    await waitFor(() => expect(result.current.sheet.data?.[0]?.name).toBe("Magic Missile"));
    expect(result.current.sheet.data).toEqual(result.current.compendium.data);
    expect(queryClient.getQueryData(SPELL_KEYS.index({ userId: 1, isGm: true, campaignId: null }))).toEqual(result.current.sheet.data);
    expect(requests).toBe(1);
  });
});
