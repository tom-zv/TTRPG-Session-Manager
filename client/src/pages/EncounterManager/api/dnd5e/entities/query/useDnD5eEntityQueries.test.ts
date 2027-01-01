import { createElement } from "react";
import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { useArchiveCampaign } from "src/api/query/useCampaignQueries.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import { useCreatureResolver } from "src/pages/Compendium/hooks/useCreatureResolver.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, renderWithProviders, testUser } from "src/test/render.js";
import { useEncounterEntityTemplates } from "../../encounters/query/useDnD5eEncounterQueries.js";
import { useDeleteDnD5eEncounter } from "../../encounters/query/useDnD5eEncounterMutations.js";
import {
  refreshAllEntityTemplates,
  refreshDnD5eEncounterTemplates,
  refreshReleasedPcTemplates,
} from "src/pages/EncounterManager/services/dnd5e/entityTemplateCache.js";
import { ENTITY_KEYS } from "./keys.js";
import {
  useCreateDnD5eEntity, useDeleteDnD5eEntity, useDnD5eEntity, useDnD5eEntitySummaries, useSetEntityCampaigns, useSetEntityVisibility, useUpdateDnD5eEntity,
} from "./useDnD5eEntityQueries.js";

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

  test("a save answered after another account signed in leaves that account's copy alone", async () => {
    let answer!: () => void;
    const held = new Promise<void>(resolve => { answer = resolve; });
    server.use(http.put("/api/dnd5e/entities/:id", async () => {
      await held;
      return json({ entity: { ...bram, ac: 17 } });
    }));
    const { result, queryClient } = renderHookWithProviders(() => useUpdateDnD5eEntity(), { sessionToken: "gm-token" });

    const saving = act(() => result.current.mutateAsync({ id: bram.templateId, data: { ac: 17 }, campaignId: CAMPAIGN_ID }));
    localStorage.setItem("sessionToken", "player-token");
    queryClient.setQueryData(ENTITY_KEYS.template(bram.templateId), bram);
    answer();
    await saving;

    expect(queryClient.getQueryData(ENTITY_KEYS.template(bram.templateId))).toEqual(bram);
  });

  test("deleting a template marks My Characters and the campaign parties for a refresh", async () => {
    server.use(http.delete("/api/dnd5e/entities/:id", () => json({ success: true })));
    const { result, queryClient } = renderHookWithProviders(() => useDeleteDnD5eEntity());
    seedAssignedPcs(queryClient);

    await act(() => result.current.mutateAsync({ id: bram.templateId, campaignId: CAMPAIGN_ID }));

    await waitFor(() => expect(isMarkedForRefresh(queryClient)).toEqual([true, true, true]));
  });
});

describe("creature links in a text the GM reads", () => {
  const gm = testUser({ id: 1, isGm: true });
  const vex = { ...bram, name: "Vex", role: "creature" as const };
  const summary: DnD5eEntitySummary = {
    templateId: vex.templateId, name: "Vex", role: "creature", hp: 33, size: "medium", featuredNpc: false, source: "homebrew", imported: false, locallyEdited: false,
  };
  const refs = [{ name: "Vex" }];
  const viewer = { userId: 1, isGm: true, campaignId: null };

  test("read again after the GM creates, renames, hides, lists or deletes a creature", async () => {
    let entity: object | null = null;
    server.use(
      http.post("/api/dnd5e/entities/resolve", () => json({ results: [{ ref: refs[0]!, entity }] })),
      http.post("/api/dnd5e/entities", () => json({ insertId: vex.templateId, entity: vex, summary }, 201)),
      http.put("/api/dnd5e/entities/:id", () => json({ entity: { ...vex, name: "Vexa" } })),
      http.put("/api/dnd5e/entities/:id/visibility", () => json({ entity: summary })),
      http.put("/api/dnd5e/entities/:id/campaigns", () => json({ entity: summary })),
      http.delete("/api/dnd5e/entities/:id", () => json({ success: true })),
    );
    const { result } = renderHookWithProviders(() => ({
      find: useCreatureResolver(refs), create: useCreateDnD5eEntity(), update: useUpdateDnD5eEntity(),
      hide: useSetEntityVisibility(), list: useSetEntityCampaigns(), remove: useDeleteDnD5eEntity(),
    }), { user: gm });
    const found = () => result.current.find(refs[0]!);
    await waitFor(() => expect(found()).toBeNull());

    const id = vex.templateId;
    const identity = { templateId: id, name: "Vex", role: "creature", size: "medium", source: "homebrew" };
    const writes: Array<[object | null, () => Promise<unknown>]> = [
      [identity, () => result.current.create.mutateAsync({ entity: vex, placement: { campaignIds: null, hidden: false }, viewer })],
      [{ ...identity, hidden: true }, () => result.current.hide.mutateAsync({ id, viewer, change: { scope: "library", hidden: true } })],
      [null, () => result.current.update.mutateAsync({ id, data: { name: "Vexa" }, campaignId: null })],
      [identity, () => result.current.list.mutateAsync({ id, viewer, campaignIds: null })],
      [null, () => result.current.remove.mutateAsync({ id, campaignId: null })],
    ];
    for (const [next, write] of writes) {
      entity = next;
      await act(write);
      await waitFor(() => expect(found()).toEqual(next));
    }
  });
});

describe("writes that release a selected board's PCs", () => {
  const gm = testUser({ id: 1, isGm: true });
  // A board map other than the released one: this client cannot know which PCs the write released.
  const OTHER_BOARD = 302;
  let storedHp: number;
  // Summary reads per campaign ("library" without one).
  let summaryReads: Record<string, number>;
  let archived: boolean;

  beforeEach(() => {
    storedHp = 30;
    summaryReads = {};
    archived = false;
    // The release commits the 40 max HP the board carried before answering.
    const released = () => { storedHp = 40; };
    server.use(
      http.get("/api/dnd5e/entities/summary", ({ request }) => {
        const campaign = new URL(request.url).searchParams.get("campaignId") ?? "library";
        summaryReads[campaign] = (summaryReads[campaign] ?? 0) + 1;
        // An archived campaign's Compendium answers 404, also to its GM.
        if (archived && campaign === String(CAMPAIGN_ID)) return apiError(404, "Campaign not found");
        return json({ entities: [{
          templateId: bram.templateId, name: bram.name, role: bram.role, hp: storedHp, size: bram.size,
          featuredNpc: false, source: bram.source, imported: false, locallyEdited: false,
        }] });
      }),
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...bram, hp: storedHp }] })),
      http.delete("/api/dnd5e/encounters/:id", () => {
        released();
        return json({ success: true });
      }),
      http.post("/api/campaigns/:id/archive", () => {
        released();
        archived = true;
        return json({ campaign: { id: CAMPAIGN_ID, name: "Ashes", description: "", driveUrl: null, archived: true } });
      }),
      // The campaigns read after an archive is held: the Party card keeps its list read enabled until it answers.
      http.get("/api/campaigns", () => new Promise<never>(() => {})),
    );
  });

  /** Bram's list entry (in `listedIn`), detail and place on a board, as the screens read them, beside the write. */
  async function renderViews<T>(useRelease: () => T, listedIn: number | null = CAMPAIGN_ID) {
    const rendered = renderHookWithProviders(() => ({
      release: useRelease(),
      summaries: useDnD5eEntitySummaries(listedIn),
      // The archived campaign's Party card, still shown until the campaigns read answers.
      partyCard: useDnD5eEntitySummaries(CAMPAIGN_ID),
      detail: useDnD5eEntity(bram.templateId),
      map: useEncounterEntityTemplates(OTHER_BOARD, [bram.templateId]),
    }), { user: gm, sessionToken: "gm-token" });
    const views = () => [rendered.result.current.summaries.data?.[0]?.hp, rendered.result.current.detail.data?.hp,
      rendered.result.current.map.data?.[bram.templateId]?.hp];
    await waitFor(() => expect(views()).toEqual([30, 30, 30]));
    await waitFor(() => expect(rendered.result.current.partyCard.data).toBeDefined());
    return { ...rendered, views };
  }

  test("deleting the selected encounter brings Bram's list entry, detail and board map to the HP the board carried", async () => {
    const { result, views } = await renderViews(useDeleteDnD5eEncounter);
    await act(() => result.current.release.mutateAsync({ id: 301, campaignId: CAMPAIGN_ID, review: "accepted" }));
    await waitFor(() => expect(views()).toEqual([40, 40, 40]));
  });

  test("archiving the campaign brings Bram's library entry, detail and board map to the HP the board carried, and leaves the archived campaign's list unread", async () => {
    const { result, views, queryClient } = await renderViews(() => useArchiveCampaign(CAMPAIGN_ID), null);
    const campaignReads = summaryReads[CAMPAIGN_ID];
    await act(() => result.current.release.mutateAsync());
    await waitFor(() => expect(views()).toEqual([40, 40, 40]));

    // Marked stale for its next showing, but never read for a campaign that now refuses it.
    const archivedList = ENTITY_KEYS.summaries({ userId: gm.id, isGm: true, campaignId: CAMPAIGN_ID });
    expect(queryClient.getQueryState(archivedList)?.isInvalidated).toBe(true);
    expect(summaryReads[CAMPAIGN_ID]).toBe(campaignReads);
    expect(result.current.partyCard.isError).toBe(false);
  });
});

describe("summary lists across template refreshes", () => {
  const gm = testUser({ id: 1, isGm: true });
  const goblin: DnD5eEntityDetails = { ...bram, templateId: 12, name: "Goblin", role: "creature", hp: 7 };
  const summaryOf = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
    templateId: entity.templateId, name: entity.name, role: entity.role, hp: entity.hp, size: entity.size,
    featuredNpc: false, source: entity.source, imported: false, locallyEdited: false,
  });
  let stored: Record<number, DnD5eEntityDetails>;
  let summaryReads: number;
  let hold: Promise<void> | null;
  let batchFailures: number;

  beforeEach(() => {
    stored = { [bram.templateId]: { ...bram, hp: 30 }, [goblin.templateId]: goblin };
    summaryReads = 0;
    hold = null;
    batchFailures = 0;
    server.use(
      http.get("/api/dnd5e/entities/summary", async () => {
        summaryReads += 1;
        // What the server holds when the read starts.
        const entities = Object.values(stored).map(summaryOf);
        if (hold) await hold;
        return json({ entities });
      }),
      http.post("/api/dnd5e/entities/batch", async ({ request }) => {
        if (batchFailures > 0) {
          batchFailures -= 1;
          return apiError(503, "The server is restarting.");
        }
        const { entityIds } = await request.json() as { entityIds: number[] };
        return json({ entities: entityIds.map(id => stored[id]) });
      }),
    );
  });

  const listedHp = (list: DnD5eEntitySummary[] | undefined, id = bram.templateId) => list?.find(item => item.templateId === id)?.hp;
  const pickerKey = ENTITY_KEYS.summaries({ userId: gm.id, isGm: true, campaignId: CAMPAIGN_ID });

  test("a picker closed while a release marked it stale reopens with the released HP after a refresh of another template", async () => {
    // The GM's entity picker, which closes and opens again.
    let shown: DnD5eEntitySummary[] | undefined;
    const Picker = () => {
      shown = useDnD5eEntitySummaries(CAMPAIGN_ID).data;
      return null;
    };
    const Host = ({ open }: { open: boolean }) => (open ? createElement(Picker) : null);
    const { queryClient, rerender } = renderWithProviders(createElement(Host, { open: true }), { user: gm, sessionToken: "gm-token" });
    await waitFor(() => expect(listedHp(shown)).toBe(30));
    rerender(createElement(Host, { open: false }));
    shown = undefined;

    // A Start elsewhere released Bram at 40.
    stored[bram.templateId] = { ...bram, hp: 40 };
    await act(() => refreshAllEntityTemplates(queryClient));
    expect(queryClient.getQueryState(pickerKey)?.isInvalidated).toBe(true);

    // A board with only the goblin joins: its refresh patches the goblin's entry in the same list.
    stored[goblin.templateId] = { ...goblin, hp: 9 };
    await act(() => refreshDnD5eEncounterTemplates(queryClient, state(1, {
      entityStates: [entity({ instanceId: 0, templateId: goblin.templateId, maxHp: 9, currentHp: 9 })],
    })));
    expect(listedHp(queryClient.getQueryData(pickerKey), goblin.templateId)).toBe(9);
    expect(queryClient.getQueryState(pickerKey)?.isInvalidated).toBe(true);

    // Reopened, the picker reads the list again.
    rerender(createElement(Host, { open: true }));
    await waitFor(() => expect(listedHp(shown)).toBe(40));
  });

  test("a shown list's read in flight when another template refreshes is read again", async () => {
    const shown = renderHookWithProviders(() => useDnD5eEntitySummaries(CAMPAIGN_ID), { user: gm, sessionToken: "gm-token" });
    const { queryClient } = shown;
    await waitFor(() => expect(listedHp(shown.result.current.data)).toBe(30));

    // A read started before Bram's release lands after it, unless it is started again.
    let release = () => {};
    hold = new Promise<void>(resolve => { release = resolve; });
    void queryClient.invalidateQueries({ queryKey: pickerKey });
    await waitFor(() => expect(summaryReads).toBe(2));
    stored[bram.templateId] = { ...bram, hp: 40 };
    hold = null;
    stored[goblin.templateId] = { ...goblin, hp: 9 };
    await act(() => refreshDnD5eEncounterTemplates(queryClient, state(1, {
      entityStates: [entity({ instanceId: 0, templateId: goblin.templateId, maxHp: 9, currentHp: 9 })],
    }), goblin.templateId));
    release();

    await waitFor(() => expect(summaryReads).toBe(3));
    await waitFor(() => expect([listedHp(shown.result.current.data), listedHp(shown.result.current.data, goblin.templateId)]).toEqual([40, 9]));
  });

  test("a failed release read leaves Bram's list entry, detail and board map to read again, and they recover without a template signal", async () => {
    const views = renderHookWithProviders(() => ({
      summaries: useDnD5eEntitySummaries(CAMPAIGN_ID),
      detail: useDnD5eEntity(bram.templateId),
      map: useEncounterEntityTemplates(301, [bram.templateId]),
    }), { user: gm, sessionToken: "gm-token" });
    const { result, queryClient } = views;
    const hp = () => [listedHp(result.current.summaries.data), result.current.detail.data?.hp, result.current.map.data?.[bram.templateId]?.hp];
    await waitFor(() => expect(hp()).toEqual([30, 30, 30]));

    // The End committed 40, but the read that follows it fails once.
    stored[bram.templateId] = { ...bram, hp: 40 };
    batchFailures = 1;
    const running = state(1, { id: 301, phase: "running", entityStates: [entity({ instanceId: 0, templateId: bram.templateId, maxHp: 40, currentHp: 40, pcCarryRevision: 1 })] });
    let failure: unknown;
    await act(async () => {
      await refreshReleasedPcTemplates(queryClient, running, { ...running, phase: "ended" })?.catch((error: unknown) => { failure = error; });
    });
    expect(failure).toBeInstanceOf(Error);

    await waitFor(() => expect(hp()).toEqual([40, 40, 40]));
  });
});
