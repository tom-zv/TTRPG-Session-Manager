import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { ITEM_KEYS } from "./itemKeys.js";
import { SPELL_KEYS } from "./keys.js";
import { useResetSpell, useSpellIndex } from "./useSpellQueries.js";

const magicMissile: SpellSummary = {
  id: 7,
  name: "Magic Missile",
  source: "PHB",
  level: 1,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "1 action",
  castingUnit: "action",
  components: { v: true, s: true, m: false },
  classes: ["wizard"],
  damageTypes: ["force"],
  saves: [],
  aliases: [],
};

describe("useSpellIndex", () => {
  test("loads the spell index and caches it under the index key", async () => {
    server.use(http.get("/api/dnd5e/spells", () => json({ spells: [magicMissile] })));

    const { result, queryClient } = renderHookWithProviders(() => useSpellIndex(), { user: testUser() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([magicMissile]);
    // A GM outside any campaign reads the shared library.
    expect(queryClient.getQueryData(SPELL_KEYS.index({ userId: 1, isGm: true, campaignId: null }))).toEqual([magicMissile]);
  });

  test("a failed response surfaces the server's message", async () => {
    server.use(http.get("/api/dnd5e/spells", () => apiError(500, "Spell table unavailable")));

    const { result } = renderHookWithProviders(() => useSpellIndex(), { user: testUser() });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("Spell table unavailable");
  });
});

describe("useResetSpell", () => {
  const scope = { viewer: { userId: 1, isGm: true, campaignId: null }, isCurrent: () => true };
  const cachedItem = [...ITEM_KEYS.all, "cached by the test"];
  const reset = async (renamedTotal: number) => {
    server.use(http.post("/api/dnd5e/spells/7/reset", () => json({
      spell: { ...magicMissile, description: "" },
      ...(renamedTotal ? { renamed: { total: renamedTotal } } : {}),
    })));
    const { result, queryClient } = renderHookWithProviders(() => useResetSpell(), { user: testUser() });
    queryClient.setQueryData(cachedItem, { text: "casts Iron Missile" });
    await act(() => result.current.mutateAsync({ id: 7, scope }));
    return queryClient.getQueryState(cachedItem)?.isInvalidated;
  };

  test("08-R1: a reset that restores the official name marks cached records of other families stale", async () => {
    expect(await reset(2)).toBe(true);
  });

  test("a reset that renames nothing leaves them alone", async () => {
    expect(await reset(0)).toBe(false);
  });
});
