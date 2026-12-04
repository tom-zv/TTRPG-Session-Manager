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
import { usePcCatalogDetail, usePcCatalogList, useSetPcCatalogVisibility } from "./usePcCatalog.js";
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
    const build = structuredClone(nerisVoss.build);
    build.features[0].source.catalogId = 2;
    const assigned = reprojectSheet(nerisVoss, { build });
    const redactedBuild = structuredClone(build);
    delete redactedBuild.features[0].source.catalogId;
    const redacted = reprojectSheet(nerisVoss, { build: redactedBuild });
    server.use(
      http.get("/api/dnd5e/pc-options", ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get("campaignId")).toBe("1");
        expect(url.searchParams.get("q")).toBe("Fine");
        expect(url.searchParams.get("offset")).toBe("25");
        return json({ rows: hidden ? [] : [child], total: hidden ? 0 : 1, offset: 25, limit: 25 });
      }),
      http.get("/api/dnd5e/pc-options/:id", () => hidden ? apiError(404, "Not found") : json(child)),
      http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(hidden ? redacted : assigned)),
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
    await act(async () => { await result.current.hide.mutateAsync({ scope, id: 1, input: { hidden: true } }); });
    await waitFor(() => expect(result.current.detail.data).toBeNull());
    expect(result.current.list.data?.rows).toEqual([]);
    expect(result.current.list.data?.total).toBe(0);
    await waitFor(() => {
      expect(result.current.sheet.data?.build.features[0].name).toBe(assigned.build.features[0].name);
      expect(result.current.sheet.data?.build.features[0].source.catalogId).toBeUndefined();
    });
    expect(queryClient.getQueryData(PC_CATALOG_KEYS.detail(gm, 2))).toBeUndefined();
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
