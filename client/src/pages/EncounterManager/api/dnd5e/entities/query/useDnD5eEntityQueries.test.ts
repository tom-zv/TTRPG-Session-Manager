import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { useArchiveCampaign } from "src/api/query/useCampaignQueries.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { useEncounterEntityTemplates } from "../../encounters/query/useDnD5eEncounterQueries.js";
import { useDeleteDnD5eEncounter } from "../../encounters/query/useDnD5eEncounterMutations.js";
import { ENTITY_KEYS } from "./keys.js";
import { useDeleteDnD5eEntity, useDnD5eEntity, useDnD5eEntitySummaries, useUpdateDnD5eEntity } from "./useDnD5eEntityQueries.js";

const bram: DnD5eEntityDetails = {
  templateId: 11,
  name: "Bram",
  createdAt: "2026-01-01T00:00:00.000Z",
  source: "homebrew",
  imported: false,
  locallyEdited: false,
  role: "pc",
  ac: 16,
  hp: 33,
  speeds: { walk: 30 },
  size: "medium",
  alignment: "neutral",
  abilityScores: { str: 10, dex: 14, con: 12, int: 8, wis: 10, cha: 10 },
};

const PLAYER_ID = 2;
const CAMPAIGN_ID = 7;

// A player's list and sheet, as if this client had shown My characters before, and a GM's party
// (a rename or a role change alters it).
function seedAssignedPcs(queryClient: QueryClient) {
  queryClient.setQueryData(CAMPAIGN_KEYS.party(1, CAMPAIGN_ID), [{ entityId: bram.templateId, name: bram.name, controllers: [] }]);
  queryClient.setQueryData(MY_CHARACTER_KEYS.list(PLAYER_ID, CAMPAIGN_ID), [{ templateId: bram.templateId, name: bram.name }]);
  queryClient.setQueryData(MY_CHARACTER_KEYS.detail(PLAYER_ID, CAMPAIGN_ID, bram.templateId), bram);
}

const isMarkedForRefresh = (queryClient: QueryClient) => [
  queryClient.getQueryState(MY_CHARACTER_KEYS.list(PLAYER_ID, CAMPAIGN_ID))?.isInvalidated,
  queryClient.getQueryState(MY_CHARACTER_KEYS.detail(PLAYER_ID, CAMPAIGN_ID, bram.templateId))?.isInvalidated,
  queryClient.getQueryState(CAMPAIGN_KEYS.party(1, CAMPAIGN_ID))?.isInvalidated,
];

describe("entity mutations and assigned-PC caches", () => {
  test("saving a template marks My Characters and the campaign parties for a refresh", async () => {
    const saved = { ...bram, ac: 17 };
    server.use(http.put("/api/dnd5e/entities/:id", () => json({ entity: saved })));
    const { result, queryClient } = renderHookWithProviders(() => useUpdateDnD5eEntity());
    seedAssignedPcs(queryClient);

    await act(() => result.current.mutateAsync({ id: bram.templateId, data: saved, campaignId: CAMPAIGN_ID }));

    await waitFor(() => expect(isMarkedForRefresh(queryClient)).toEqual([true, true, true]));
    expect(queryClient.getQueryData(ENTITY_KEYS.template(bram.templateId))).toEqual(saved);
  });

  test("deleting a template marks My Characters and the campaign parties for a refresh", async () => {
    server.use(http.delete("/api/dnd5e/entities/:id", () => json({ success: true })));
    const { result, queryClient } = renderHookWithProviders(() => useDeleteDnD5eEntity());
    seedAssignedPcs(queryClient);

    await act(() => result.current.mutateAsync({ id: bram.templateId, campaignId: CAMPAIGN_ID }));

    await waitFor(() => expect(isMarkedForRefresh(queryClient)).toEqual([true, true, true]));
  });
});

describe("writes that release a selected board's PCs", () => {
  const gm = testUser({ id: 1, isGm: true });
  // A board map other than the released one: this client cannot know which PCs the write released.
  const OTHER_BOARD = 302;
  let storedHp: number;

  beforeEach(() => {
    storedHp = 30;
    // The release commits the 40 max HP the board carried before answering.
    const released = () => { storedHp = 40; };
    server.use(
      http.get("/api/dnd5e/entities/summary", () => json({ entities: [{
        templateId: bram.templateId, name: bram.name, role: bram.role, hp: storedHp, size: bram.size,
        featuredNpc: false, source: bram.source, imported: false, locallyEdited: false,
      }] })),
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...bram, hp: storedHp }] })),
      http.delete("/api/dnd5e/encounters/:id", () => {
        released();
        return json({ success: true });
      }),
      http.post("/api/campaigns/:id/archive", () => {
        released();
        return json({ campaign: { id: CAMPAIGN_ID, name: "Ashes", description: "", driveUrl: null, archived: true } });
      }),
      http.get("/api/campaigns", () => json({ campaigns: [] })),
    );
  });

  /** Bram's list entry, detail and place on a board, as the screens read them, beside the write. */
  async function renderViews<T>(useRelease: () => T) {
    const rendered = renderHookWithProviders(() => ({
      release: useRelease(),
      summaries: useDnD5eEntitySummaries(CAMPAIGN_ID),
      detail: useDnD5eEntity(bram.templateId),
      map: useEncounterEntityTemplates(OTHER_BOARD, [bram.templateId]),
    }), { user: gm, sessionToken: "gm-token" });
    const views = () => [rendered.result.current.summaries.data?.[0]?.hp, rendered.result.current.detail.data?.hp,
      rendered.result.current.map.data?.[bram.templateId]?.hp];
    await waitFor(() => expect(views()).toEqual([30, 30, 30]));
    return { result: rendered.result, views };
  }

  test("deleting the selected encounter brings Bram's list entry, detail and board map to the HP the board carried", async () => {
    const { result, views } = await renderViews(useDeleteDnD5eEncounter);
    await act(() => result.current.release.mutateAsync({ id: 301, campaignId: CAMPAIGN_ID }));
    await waitFor(() => expect(views()).toEqual([40, 40, 40]));
  });

  test("archiving the campaign brings Bram's list entry, detail and board map to the HP the board carried", async () => {
    const { result, views } = await renderViews(() => useArchiveCampaign(CAMPAIGN_ID));
    await act(() => result.current.release.mutateAsync());
    await waitFor(() => expect(views()).toEqual([40, 40, 40]));
  });
});
