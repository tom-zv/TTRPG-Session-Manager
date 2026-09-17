import { act, waitFor } from "@testing-library/react";
import { http, type JsonBodyType } from "msw";
import { describe, expect, test } from "vitest";
import type { Item } from "shared/domain/dnd5e/item.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { ITEM_KEYS } from "src/pages/Compendium/api/query/itemKeys.js";
import { SPELL_KEYS } from "src/pages/Compendium/api/query/keys.js";
import { useSetItemVisibility } from "src/pages/Compendium/api/query/useItemQueries.js";
import { useSetSpellVisibility } from "src/pages/Compendium/api/query/useSpellQueries.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { useSetEntityVisibility } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";

const viewer = { userId: 1, isGm: true, campaignId: 1 };
const scope = { viewer, isCurrent: () => true };
const hide = { scope: "campaign", hidden: true } as const;
const show = { scope: "campaign", hidden: false } as const;
const ID = 5;

// A record's visibility shows in its name, so the cache says which answer it holds.
const item = (name: string) => ({
  id: ID, kind: "concrete", origin: "imported", name, source: "PHB", rarity: "none",
  requiresAttunement: false, aliases: [], details: {},
}) satisfies Item;
const spell = (name: string) => ({
  id: ID, name, source: "PHB", origin: "imported", level: 1, school: "evocation", ritual: false,
}) as unknown as Spell;
const entity = (name: string): DnD5eEntitySummary => ({ templateId: ID, name }) as unknown as DnD5eEntitySummary;

interface Family<Data> {
  name: string;
  url: string;
  answer: (name: string) => JsonBodyType;
  useWrite: () => { mutateAsync: (variables: never) => Promise<unknown> };
  variables: (change: typeof hide | typeof show) => unknown;
  key: readonly unknown[];
  seed: (name: string) => Data;
  /** The name of the record the cache holds, or undefined when it holds none. */
  held: (data: Data | undefined) => string | undefined;
}

const families = [
  {
    name: "items", url: `/api/dnd5e/items/${ID}/visibility`, answer: name => ({ item: item(name) }),
    useWrite: useSetItemVisibility as Family<Item>["useWrite"],
    variables: change => ({ id: ID, change, scope }),
    key: ITEM_KEYS.detail(viewer, ID), seed: item, held: data => data?.name,
  } satisfies Family<Item>,
  {
    name: "spells", url: `/api/dnd5e/spells/${ID}/visibility`, answer: name => ({ spell: spell(name) }),
    useWrite: useSetSpellVisibility as Family<Spell>["useWrite"],
    variables: change => ({ id: ID, change, scope }),
    key: SPELL_KEYS.detail(viewer, ID), seed: spell, held: data => data?.name,
  } satisfies Family<Spell>,
  {
    name: "entities", url: `/api/dnd5e/entities/${ID}/visibility`, answer: name => ({ entity: entity(name) }),
    useWrite: useSetEntityVisibility as Family<DnD5eEntitySummary[]>["useWrite"],
    variables: change => ({ id: ID, change, viewer }),
    key: ENTITY_KEYS.summaries(viewer), seed: name => [entity(name)], held: data => data?.[0]?.name,
  } satisfies Family<DnD5eEntitySummary[]>,
] as const;

function deferred() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

describe.each(families as readonly Family<unknown>[])("overlapping visibility writes to one record of $name", family => {
  const setup = () => {
    const view = renderHookWithProviders(() => family.useWrite(), { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } });
    view.queryClient.setQueryData(family.key, family.seed("seeded"));
    const held = () => family.held(view.queryClient.getQueryData(family.key) as never);
    return { ...view, held };
  };

  test("the last answer, arriving after a newer write's answer, does not leave the older answer in the cache", async () => {
    const view = setup();
    const lateAnswer = deferred();
    let calls = 0;
    server.use(http.put(family.url, async () => {
      calls += 1;
      if (calls === 1) { await lateAnswer.promise; return json(family.answer("hidden")); }
      return json(family.answer("shown"));
    }));
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => { first = view.result.current.mutateAsync(family.variables(hide) as never); });
    await waitFor(() => expect(calls).toBe(1));
    act(() => { second = view.result.current.mutateAsync(family.variables(show) as never); });
    await act(() => second);
    lateAnswer.release();
    await act(() => first);
    expect(view.held()).not.toBe("hidden");
  });

  test("a write after overlapping writes have settled, one of them failed, is stored", async () => {
    const view = setup();
    const lateFailure = deferred();
    let calls = 0;
    server.use(http.put(family.url, async () => {
      calls += 1;
      if (calls === 1) { await lateFailure.promise; return apiError(500, "Nope"); }
      return json(family.answer("shown"));
    }));
    let first!: Promise<unknown>;
    act(() => { first = view.result.current.mutateAsync(family.variables(hide) as never).catch(() => undefined); });
    await waitFor(() => expect(calls).toBe(1));
    await act(() => view.result.current.mutateAsync(family.variables(show) as never));
    lateFailure.release();
    await act(() => first);
    await act(() => view.result.current.mutateAsync(family.variables(hide) as never));
    expect(view.held()).toBe("shown");
  });

  test("a single write is stored as the server answered it", async () => {
    const view = setup();
    server.use(http.put(family.url, () => json(family.answer("hidden"))));
    await act(() => view.result.current.mutateAsync(family.variables(hide) as never));
    expect(view.held()).toBe("hidden");
  });
});
