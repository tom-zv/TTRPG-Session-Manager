import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { useCompendiumPcCatalog } from "../../components/pcSheet/host/compendiumBindings.js";
import { nerisVoss, reprojectSheet } from "../../components/pcSheet/testSupport/fixtures.js";
import { SPELL_KEYS } from "./keys.js";
import { PC_CATALOG_KEYS, PC_SHEET_KEYS } from "./pcSheetKeys.js";
import {
  useCreatePcCatalogOption, useDeletePcCatalogOption, usePcCatalogDetail, usePcCatalogEligibility, usePcCatalogList, usePcCatalogUsage, useSetPcCatalogVisibility,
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
  test("only a stale option response supplies a revision to overwrite and refreshes the stored detail", async () => {
    const authoring = { kind: "class" as const, name: "Ward", source: "HB", sections: [{ text: "Shield." }], metadata: {}, choices: [], references: [] };
    const input = { ...authoring, name: "My Ward", expectedRevision: 1 };
    const conflict = { code: "stale-option", revision: 2, authoring };
    const attempts: unknown[] = [];
    server.use(
      http.get("/api/dnd5e/pc-options/1", () => json({ ...parent, revision: attempts.length ? 2 : 1 })),
      http.put("/api/dnd5e/pc-options/1", async ({ request }) => {
        attempts.push(await request.json());
        return json(attempts.length === 1 ? { message: "Changed", ...conflict } : { message: "Other conflict", revision: 3 }, 409);
      }),
    );
    const { result } = renderHookWithProviders(() => ({ catalog: useCompendiumPcCatalog(scope), read: usePcCatalogDetail(gm, 1) }));
    await waitFor(() => expect(result.current.read.data?.revision).toBe(1));
    await act(async () => {
      expect(await result.current.catalog.update(1, input)).toMatchObject({ kind: "failed", conflict });
    });
    expect(attempts).toEqual([input]);
    await waitFor(() => expect(result.current.read.data?.revision).toBe(2));
    await act(async () => {
      expect(await result.current.catalog.update(1, { ...input, expectedRevision: 2 })).toEqual({ kind: "failed", message: "Other conflict" });
    });
  });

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

  test.each([true, false])("deleting an option refreshes the list without rereading the deleted option (editor open: %s)", async open => {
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
    await act(() => result.current.remove.mutateAsync({ scope: { viewer: gm, isCurrent: () => open }, id: 1, cascade: false }));
    rerender();
    await waitFor(() => expect(result.current.list.data?.total).toBe(0));
    expect(result.current.detail.fetchStatus).toBe("idle");
    await waitFor(() => expect(reads.slice(before)).toEqual(["usage of 2"]));
  });

  test("after the editor closes, active readers refresh and inactive lists and sheets wait for the next visit", async () => {
    let created = false;
    server.use(
      http.get("/api/dnd5e/pc-options", () => json({ rows: created ? [parent] : [], total: Number(created) })),
      http.post("/api/dnd5e/pc-options", () => {
        created = true;
        return json(parent);
      }),
    );
    const { result, queryClient } = renderHookWithProviders(() => ({ list: usePcCatalogList(gm), create: useCreatePcCatalogOption() }));
    await waitFor(() => expect(result.current.list.data?.rows).toEqual([]));
    const inactive = PC_CATALOG_KEYS.list(gm, { q: "Ward" });
    const sheet = PC_SHEET_KEYS.detail(gm, nerisVoss.entity.templateId);
    queryClient.setQueryData(inactive, { rows: [], total: 0 });
    queryClient.setQueryData(sheet, nerisVoss);
    await act(() => result.current.create.mutateAsync({ scope: { ...scope, isCurrent: () => false }, input: { kind: "class", name: "Ward" } }));
    expect(queryClient.getQueryState(inactive)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(sheet)?.isInvalidated).toBe(true);
    await waitFor(() => expect(result.current.list.data?.rows).toEqual([parent]));
  });

  test("closing during cancellation of an old catalog read still refreshes the sheet and the list", async () => {
    let open = true;
    let created = false;
    let reading = false;
    server.use(
      http.get("/api/dnd5e/pc-options", async ({ request }) => {
        if (created) return json({ rows: [parent], total: 1 });
        reading = true;
        await new Promise<void>(resolve => request.signal.addEventListener("abort", () => {
          open = false;
          resolve();
        }));
        return json({ rows: [], total: 0 });
      }),
      http.post("/api/dnd5e/pc-options", () => {
        created = true;
        return json(parent);
      }),
    );
    const { result, queryClient } = renderHookWithProviders(() => ({ list: usePcCatalogList(gm), create: useCreatePcCatalogOption() }));
    const sheet = PC_SHEET_KEYS.detail(gm, nerisVoss.entity.templateId);
    queryClient.setQueryData(sheet, nerisVoss);
    await waitFor(() => expect(reading).toBe(true));
    await act(() => result.current.create.mutateAsync({ scope: { viewer: gm, isCurrent: () => open }, input: { kind: "class", name: "Ward" } }));
    expect(open).toBe(false);
    expect(queryClient.getQueryState(sheet)?.isInvalidated).toBe(true);
    await waitFor(() => expect(result.current.list.data?.rows).toEqual([parent]));
  });

  test("two visibility replies in reverse order leave the server's latest option visible", async () => {
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let stored = parent;
    server.use(
      http.get("/api/dnd5e/pc-options/1", () => json(stored)),
      http.put("/api/dnd5e/pc-options/1/visibility", async ({ request }) => {
        const { hidden } = await request.json() as { hidden: boolean };
        const answer = { ...parent, placement: { campaignId: 1, hidden } };
        stored = answer;
        if (hidden) await held;
        return json(answer);
      }),
    );
    const { result } = renderHookWithProviders(() => ({ detail: usePcCatalogDetail(gm, 1), write: useSetPcCatalogVisibility() }));
    await waitFor(() => expect(result.current.detail.data).toEqual(parent));
    const save = (hidden: boolean) => result.current.write.mutateAsync({ scope, id: 1, input: { hidden } });
    let earlier: ReturnType<typeof save> | undefined;
    act(() => { earlier = save(true); });
    await waitFor(() => expect(stored).toMatchObject({ placement: { hidden: true } }));
    await act(() => save(false));
    await waitFor(() => expect(result.current.detail.data).toMatchObject({ placement: { hidden: false } }));
    await act(async () => { release(); await earlier; });
    expect(result.current.detail.data).toMatchObject({ placement: { hidden: false } });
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

test("a late eligibility page cannot replace a new draft, and a denied campaign can retry", async () => {
  let release = () => {};
  const delay = new Promise<void>(resolve => { release = resolve; });
  let started = false;
  let denied = true;
  server.use(http.post("/api/dnd5e/pc-options/eligible", async ({ request }) => {
    const campaign = new URL(request.url).searchParams.get("campaignId");
    const body = await request.json() as { offset: number; classes: { level: number }[] };
    if (body.offset) {
      started = true;
      await delay;
    }
    if (campaign === "2" && denied) return apiError(404, "Campaign not found");
    return json({ rows: [], total: body.classes[0].level, offset: body.offset, limit: 100, unmetIds: [], unmetHidden: false });
  }));
  const id = nerisVoss.build.classes[0].id;
  let level = 2;
  let offset = 100;
  let campaignId = 1;
  const { result, rerender, queryClient } = renderHookWithProviders(() =>
    usePcCatalogEligibility({ ...player, campaignId }, { classes: [{ id, level }], offset, limit: 100 }));
  try {
    await waitFor(() => expect(started).toBe(true));
    level = 5;
    offset = 0;
    rerender();
    await waitFor(() => expect(result.current.data?.total).toBe(5));
  } finally {
    release();
  }
  campaignId = 2;
  rerender();
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  denied = false;
  await act(async () => { await result.current.refetch(); });
  expect(result.current.data?.total).toBe(5);
  expect(queryClient.getQueryData(PC_CATALOG_KEYS.eligible(player, { classes: [{ id, level }], offset, limit: 100 }))).toMatchObject({ total: 5 });
});
