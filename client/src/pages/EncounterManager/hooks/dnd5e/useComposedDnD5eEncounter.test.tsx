import { notifyManager } from "@tanstack/react-query";
import { useMemo } from "react";
import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { hpDisplayFor, getHpStatus } from "shared/domain/encounters/dnd5e/view.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { saveRows } from "../../components/dnd5e/LiveEncounter/Console/saveRows.js";
import { shownEffectName } from "../../components/dnd5e/Shared/Effects/useEffectPicker.js";
import { ENTITY_KEYS } from "../../api/dnd5e/entities/query/keys.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { useComposedDnD5eEncounter } from "./useComposedDnD5eEncounter.js";

const mimic: DnD5eEntityDetails = {
  iconKey: "GiMimicChest", catalog: { revision: 1, roles: { kind: "manual", value: [{ role: "Controller", evidence: "Glue" }] } },
  templateId: 7, name: "Mimic", role: "creature", createdAt: "2026-01-01", ac: 12, hp: 58, speeds: { walk: 15 },
  size: "Medium", alignment: "Neutral", source: "XMM", imported: true, locallyEdited: false, creatureType: "monstrosity",
  imageUrl: "/images/mimic.png", abilityScores: { str: 17, dex: 12, con: 15, int: 5, wis: 13, cha: 8 },
  traits: [{ name: "Adhesive", description: "The Mimic adheres" }],
};
const details = { id: 12, system: "dnd5e", campaignId: 1, name: "Vault", createdAt: "2026-01-01" };

async function compose(isGm: boolean, change: Partial<DnD5eEncounterState> = {}, ...templates: DnD5eEntityDetails[]) {
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: templates.length ? templates : [mimic] })));
  const { result, queryClient } = renderHookWithProviders(
    () => useComposedDnD5eEncounter(12, 1, isGm, details as Parameters<typeof useComposedDnD5eEncounter>[3]),
    { user: testUser({ id: 2, isGm }) },
  );
  const encounterState = state(3, { entityStates: [
    entity({ instanceId: 0, templateId: 7, displayName: "Chest", displayNameSource: "explicit", privateLabel: "Mimic by the door" }),
    entity({ instanceId: 1, templateId: 7, displayName: "Mimic 2", displayNameSource: "automatic", hidden: true }),
    entity({ instanceId: 2, templateId: 7, displayName: "Mimic 3", displayNameSource: "automatic" }),
  ], ...change });
  queryClient.setQueryData(ENCOUNTER_KEYS.state(12), { encounterState });
  await waitFor(() => expect(result.current.encounter).not.toBeNull());
  return result.current.encounter!;
}

test("a player's board holds nothing of a disguised creature or the GM's own label, and numbers only copies in sight", async () => {
  const [chest, , known] = (await compose(false)).entities;
  expect(JSON.stringify(chest)).not.toMatch(/mimic|adhesive|monstrosity|XMM/i);
  expect(chest).toMatchObject({ name: "Chest", displayName: "Chest", ac: 12, templateId: 7, identity: { disguised: true, art: { kind: "token" } } });
  expect(known).toMatchObject({ name: "Mimic", displayName: "Mimic", traits: mimic.traits, identity: { disguised: false } });
  expect(known.iconKey).toBe("GiMimicChest");
  expect(known.catalog).toBeUndefined();
  expect(chest.catalog).toBeUndefined();
});

test("the GM's board keeps the creature, the label and the saved copy numbers", async () => {
  const [chest, , known] = (await compose(true)).entities;
  expect(chest).toMatchObject({ name: "Mimic", displayName: "Chest", privateLabel: "Mimic by the door", traits: mimic.traits });
  expect(chest.identity).toBeUndefined();
  expect(known.displayName).toBe("Mimic 3");
});

test("a past board keeps the identities and roles recorded at End after the template is renamed and made a PC", async () => {
  const token = { kind: "token" as const };
  const finalIdentities = { 0: { name: "Chest", disguised: true, art: token, role: "creature" as const },
    2: { name: "Mimic", disguised: false, art: { kind: "template" as const }, role: "creature" as const } };
  const later: DnD5eEntityDetails = { ...mimic, name: "Greater Mimic", role: "pc" };
  const [chest, , known] = (await compose(false, { phase: "ended", finalIdentities }, later)).entities;
  expect(chest).toMatchObject({ name: "Chest", role: "creature", identity: { disguised: true, art: token } });
  expect(JSON.stringify(chest)).not.toMatch(/mimic|adhesive/i);
  expect(known).toMatchObject({ displayName: "Mimic", role: "creature" });
});

test("a player adjudicates a disguised creature's save without a made-up modifier, and the GM sees the real one", async () => {
  const pending = [{ id: 1, occurrenceId: 1, revision: 1, applicationId: 0, recipientId: null, instanceId: 0, status: "due" as const,
    reason: "concentration" as const, save: { ability: "str" as const, dc: 10 } }] as unknown as EffectsState["pending"];
  const modifiers = async (isGm: boolean) => {
    const { entities } = await compose(isGm);
    const effects = { applications: [], pending } as unknown as EffectsState;
    return saveRows(effects, [], entities, isGm, () => true).map(row => row.modifier);
  };
  expect(await modifiers(false)).toEqual([undefined]);
  expect(await modifiers(true)).toEqual(["+3"]);
});

test("the numbers of a character follow the bound instance through refresh without writing to either template cache", async () => {
  const pc = { ...mimic, role: "pc" as const, ac: 17 };
  let active = true;
  server.use(
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/encounters/12/numbers", () => json({ members: [{ instanceId: 0, ac: active ? 18 : 17 }] })),
  );
  const { result, queryClient } = renderHookWithProviders(
    () => useComposedDnD5eEncounter(12, 1, false, details as Parameters<typeof useComposedDnD5eEncounter>[3]),
    { user: testUser({ id: 2 }), sessionToken: "player-token" },
  );
  const board = state(2, { id: 12, phase: "running", version: 4,
    entityStates: [0, 1].map(instanceId => entity({ instanceId, templateId: 7 })) });
  queryClient.setQueryData(ENCOUNTER_KEYS.state(12), { encounterState: board });
  const ac = () => result.current.encounter?.entities.map(member => member.ac);
  await waitFor(() => expect(ac()).toEqual([18, 17]));
  expect(queryClient.getQueryData(ENTITY_KEYS.template(7))).toMatchObject({ ac: 17 });
  active = false;
  await act(() => queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.numbers() }));
  await waitFor(() => expect(ac()).toEqual([17, 17]));
});

test("effect text on a player's board stops naming a disguised source, and the GM's keeps it", async () => {
  const board = normalizeDnD5eEncounterState(state(3, { entityStates: [0, 1, 2].map(instanceId => entity({ instanceId, templateId: 7 })) }));
  const effects = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 2 }], preset: {
    name: "Glue", reminders: [{ context: "active", text: "The Mimic drags the target." }] } })!;
  const text = async (isGm: boolean) => (await compose(isGm, { effects })).effects!.applications[0].snapshot.reminders![0].text;
  expect(await text(false)).toBe("The creature drags the target.");
  expect(await text(true)).toBe("The Mimic drags the target.");
});

test("the card of a creature that a player runs names no disguised or hidden source, and the GM's does", async () => {
  const wolf: DnD5eEntityDetails = { ...mimic, templateId: 8, name: "Wolf", controllerUserIds: [2] };
  const card = async (isGm: boolean, source: Parameters<typeof entity>[0], left = false) => {
    const entityStates = [entity({ instanceId: 0, templateId: 7, ...source }), entity({ instanceId: 1, templateId: 8 })];
    const board = normalizeDnD5eEncounterState(state(2, { entityStates }));
    const effects = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 1 }], preset: {
      name: "Mimic's gloom", changes: [{ kind: "add", to: "ac", amount: { ask: "the Mimic's die" }, when: "against the Mimic" }] } })!;
    const [{ id: applicationId, revision }] = effects.applications;
    const { entities } = await compose(isGm, left ? { entityStates: entityStates.slice(1), phase: "running", formerNames: { 0: "Mimic" },
      effects: changeEffects(effects, board, { type: "edit", applicationId, revision, source: "manual" })! } : { entityStates, effects, phase: "running" }, mimic, wolf);
    return entities.at(-1)!.armorCard!.calls;
  };
  for (const source of [{ hidden: true }, { displayName: "Chest", displayNameSource: "explicit" as const }]) {
    expect(await card(false, source)).toEqual([{ source: "Something", when: "plus the creature's die, against the creature" }]);
    expect(await card(true, source)).toEqual([{ source: "Mimic's gloom", when: "plus the Mimic's die, against the Mimic" }]);
  }
  // Gone from the board, with its effect kept by hand.
  expect(await card(false, {}, true)).toEqual([{ source: "Something", when: "plus the creature's die, against the creature" }]);
  expect(await card(true, {}, true)).toEqual([{ source: "Mimic's gloom", when: "plus the Mimic's die, against the Mimic" }]);
});

test("the maximum in use comes beside the own one, and a hidden source gives its number without its name", async () => {
  const wolf: DnD5eEntityDetails = { ...mimic, templateId: 8, name: "Wolf", controllerUserIds: [2] };
  const entityStates = [entity({ instanceId: 0, templateId: 7, hidden: true }), entity({ instanceId: 1, templateId: 8, currentHp: 12, maxHp: 75 })];
  const board = normalizeDnD5eEncounterState(state(2, { entityStates, phase: "running" }));
  const effects = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Mimic's gift", changes: [{ kind: "add", to: "hpMax", amount: 5, current: true }] } })!;
  const member = async (isGm: boolean) => (await compose(isGm, { entityStates, effects, phase: "running" }, mimic, wolf)).entities.at(-1)!;
  expect(await member(true)).toMatchObject({ maxHp: 75, fullHp: 80, hpCard: { total: 80, counts: [{ source: "Mimic's gift", amount: 5 }] } });
  expect(await member(false)).toMatchObject({ maxHp: 75, fullHp: 80, hpCard: { counts: [{ source: "Something", amount: 5 }] } });
});

test.each(["exact", "status"] as const)("a disguised recipient keeps its maximum in use as a combat number, without a reason (%s)", async monsterHp => {
  const entityStates = [entity({ instanceId: 0, templateId: 7, displayName: "Chest", displayNameSource: "explicit", currentHp: 34, maxHp: 75 })];
  const board = normalizeDnD5eEncounterState(state(1, { entityStates, phase: "running" }));
  const settings = { ...board.settings, visibility: { ...board.settings.visibility, monsterHp } };
  const effects = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 0 }],
    preset: { name: "Mimic's gift", changes: [{ kind: "add", to: "hpMax", amount: 5 }] } })!;
  Object.assign(entityStates[0], { currentHp: 39 });
  const read = async (isGm: boolean) => (await compose(isGm, { entityStates, effects, settings, phase: "running" })).entities[0];
  const seen = await read(false);
  expect(seen).toMatchObject({ name: "Chest", currentHp: 39, fullHp: 80, hp: 0, identity: { disguised: true } });
  expect(getHpStatus(seen)).toBe("bloodied");
  expect(hpDisplayFor({ userId: 2, isGm: false }, seen, settings)).toBe(monsterHp);
  expect(seen).not.toHaveProperty("hpCard");
  expect(await read(true)).toMatchObject({ fullHp: 80, hpCard: { counts: [{ source: "Mimic's gift", amount: 5 }] } });
});

test("an effect switched to manual tracking keeps the name and text a player saw, and the GM keeps the full ones", async () => {
  const board = normalizeDnD5eEncounterState(state(3, { entityStates: [0, 1, 2].map(instanceId => entity({ instanceId, templateId: 7 })) }));
  const applied = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 2 }], preset: {
    name: "Mimic \u2014 Adhesive", reminders: [{ context: "active", text: "The Mimic drags the target." }] } })!;
  const [{ id: applicationId, revision }] = applied.applications;
  const edited = changeEffects(applied, board, { type: "edit", applicationId, revision, source: "manual" })!;
  expect(edited.applications[0].source).toBe("manual");
  const read = async (isGm: boolean, effects: EffectsState) => {
    const encounter = await compose(isGm, { effects });
    const [app] = encounter.effects!.applications;
    return [shownEffectName({ userId: 2, isGm }, encounter.entities, app), app.snapshot.reminders![0].text];
  };
  for (const effects of [applied, edited]) {
    expect(await read(false, effects)).toEqual(["Adhesive", "The creature drags the target."]);
    expect(await read(true, effects)).toEqual(["Mimic \u2014 Adhesive", "The Mimic drags the target."]);
  }
});

test("an older past board shows a nicknamed PC once the fight's records say so, and protects them when nothing does", async () => {
  const tess: DnD5eEntityDetails = { ...mimic, name: "Tess", role: "pc" };
  const reads = async (answer: () => Response) => {
    server.use(http.get("/api/dnd5e/encounters/12/stats", answer));
    const [first, , third] = (await compose(false, { phase: "ended" }, tess)).entities;
    return { first, third };
  };
  const known = await reads(() => json({ recordedPcs: [0] }));
  expect(known.first).toMatchObject({ name: "Tess", displayName: "Chest", role: "pc", traits: mimic.traits, identity: { disguised: false } });
  for (const answer of [() => json({ recordedPcs: [] }), () => json({ error: "Down" }, 500)]) {
    const { first, third } = await reads(answer);
    expect(first).toMatchObject({ name: "Chest", role: "npc", identity: { disguised: true } });
    expect(third).toMatchObject({ role: "pc", identity: { disguised: false } });
  }
});

test("a copy override is independent of template art and cannot point to an uploaded template image", async () => {
  const encounter = await compose(false, { entityStates: ["GiChest", "upload:00000000-0000-0000-0000-000000000000"].map((icon, instanceId) =>
    entity({ instanceId, templateId: 7, displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true, icon } })) });
  expect(encounter.entities.map(copy => copy.iconKey)).toEqual(["GiChest", undefined]);
  expect(JSON.stringify(encounter.entities)).not.toMatch(/Mimic|Controller|Glue/);
});

/** A board that is held: complete with the mimic, then joined by a creature whose details wait for `answer`. */
async function heldBoard(isGm = false) {
  const load = Promise.withResolvers<boolean>();
  const wraith = { ...mimic, templateId: 9, name: "Wraith" };
  let reads = 0;
  const served = { mimic };
  server.use(http.post("/api/dnd5e/entities/batch", async ({ request }) => {
    const { entityIds } = await request.json() as { entityIds: number[] };
    reads++;
    if (entityIds.includes(9) && !await load.promise) return apiError(500, "Down");
    return json({ entities: [served.mimic, wraith].filter(template => entityIds.includes(template.templateId)) });
  }));
  type Visit = { id: number; campaignId: number; isGm: boolean; refused: boolean };
  const visit: Visit = { id: 12, campaignId: 1, isGm, refused: false };
  const { result, queryClient, rerender } = renderHookWithProviders(
    ({ id, campaignId, isGm: gm, refused }: Visit) => useComposedDnD5eEncounter(id, campaignId, gm,
      useMemo(() => ({ ...details, id, campaignId }) as Parameters<typeof useComposedDnD5eEncounter>[3], [id, campaignId]), refused),
    { user: testUser({ id: 2, isGm }), initialProps: visit },
  );
  const members = (...templateIds: number[]) => templateIds.map((templateId, instanceId) => entity({ instanceId, templateId }));
  // The cache tells its readers a tick later.
  const write = (id: number, ...templateIds: number[]) => act(async () => {
    queryClient.setQueryData(ENCOUNTER_KEYS.state(id), { encounterState: state(3, { version: templateIds.length, entityStates: members(...templateIds) }) });
    await new Promise(resolve => { notifyManager.schedule(() => resolve(undefined)); });
  });
  await write(12, 7);
  await waitFor(() => expect(result.current.encounter?.entities).toHaveLength(1));
  await write(12, 7, 9);
  expect(result.current).toMatchObject({ isLoading: false, hold: { failed: false }, encounter: { version: 1, entities: [{ name: "Mimic" }] } });
  return { result, queryClient, write, visit, rerender, served, reads: () => reads, answer: (found: boolean) => act(async () => load.resolve(found)) };
}

test("a board with a newcomer keeps the older version whole until the details are in, then moves in one step", async () => {
  const { result, answer, reads, write } = await heldBoard();
  await answer(true);
  await waitFor(() => expect(result.current.hold).toBeUndefined());
  expect(result.current.encounter).toMatchObject({ version: 2, entities: [{ name: "Mimic" }, { name: "Wraith" }] });
  // Every set of creatures whose details were read is complete at once, whichever leave or return.
  const before = reads();
  for (const members of [[7], [9], [7, 9, 9], []]) {
    await write(12, ...members);
    expect(result.current).toMatchObject({ hold: undefined, isLoading: false, encounter: { version: members.length } });
  }
  expect(reads()).toBe(before);
});

test.each([
  ["another encounter", { id: 13 }], ["another campaign", { campaignId: 2 }], ["another role", { isGm: true }], ["a refused join", { refused: true }],
])("a held board is not shown to %s, nor again on the way back", async (_, change) => {
  const { result, visit, rerender, write } = await heldBoard();
  if ("id" in change) await write(13, 7, 9);
  rerender({ ...visit, ...change });
  expect(result.current).toMatchObject({ encounter: null, hold: undefined });
  rerender(visit);
  expect(result.current).toMatchObject({ encounter: null, hold: undefined });
});

test("a creature that returns after a Compendium edit nobody was told about is read again", async () => {
  const { result, queryClient, write, answer, reads, served } = await heldBoard();
  await answer(true);
  await waitFor(() => expect(result.current.hold).toBeUndefined());
  // Details without a reader leave the cache in time. The board's own maps are then all that holds them.
  const forget = () => queryClient.removeQueries({ queryKey: [...ENTITY_KEYS.all, "template"] });
  forget();
  const before = reads();
  await write(12, 9);
  expect(result.current).toMatchObject({ hold: undefined, encounter: { entities: [{ name: "Wraith" }] } });
  expect(reads()).toBe(before);
  forget();
  served.mimic = { ...mimic, name: "Tame Mimic", controllerUserIds: [2] };
  await write(12, 9, 7, 7);
  expect(result.current.hold).toBeDefined();
  await waitFor(() => expect(result.current.encounter?.entities.map(row => row.name)).toEqual(["Wraith", "Tame Mimic", "Tame Mimic"]));
  expect(reads()).toBeGreaterThan(before);
});

test("a board that hides a creature counts at once, before the details of another on it are in", async () => {
  const { result, queryClient } = await heldBoard();
  const before = result.current.losses;
  act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(12), { encounterState: state(3, { version: 3,
    entityStates: [entity({ instanceId: 0, templateId: 7, hidden: true }), entity({ instanceId: 1, templateId: 9 })] }) }); });
  await waitFor(() => expect(result.current.encounter).toBeNull());
  expect(result.current.losses).toBeGreaterThan(before);
});

test("the GM's board counts what an effect defends against with what the creature has, and a player's says nothing of it", async () => {
  const effects: EffectsState = { version: 1, nextId: 3, pending: [], legacy: [], manualConcentration: [], fallenProne: [], applications: [{ id: 1, revision: 1, source: 0,
    snapshot: { name: "Stoneskin", sources: [], duration: { kind: "manual" }, concentration: false, saves: [], conditions: [], suppress: [], implications: [],
      changes: [{ kind: "defense", mode: "resist", value: "slashing" }, { kind: "defense", mode: "conditionImmune", value: "prone" }] },
    clock: null, recipients: [{ id: 2, instanceId: 2, overrides: {} }] }] };
  const resistant = { ...mimic, resistances: [{ damageType: "acid" }] };
  const [, copy, known] = (await compose(true, { effects }, resistant)).entities;
  expect(known).toMatchObject({ resistances: [{ damageType: "acid" }, { damageType: "slashing", sourceLabel: "Stoneskin" }], conditionImmunities: [{ conditionName: "prone", sourceLabel: "Stoneskin" }] });
  expect(copy.resistances).toEqual([{ damageType: "acid" }]);
  expect((await compose(false, { effects }, resistant)).entities[2].resistances).toEqual([{ damageType: "acid" }]);
});

test("a disguise keeps a controller's live speed but hides the movement card and template", async () => {
  const entityStates = [entity({ instanceId: 0, templateId: 7, displayName: "Chest", displayNameSource: "explicit" })];
  const board = normalizeDnD5eEncounterState(state(1, { entityStates, phase: "running" }));
  const effects = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 0 }],
    preset: { name: "Mimic's haste", changes: [{ kind: "add", to: "speed", amount: 10 }] } })!;
  const read = async (isGm: boolean, controllerUserIds: number[]) =>
    (await compose(isGm, { entityStates, effects, phase: "running" }, { ...mimic, controllerUserIds })).entities[0];
  const seen = await read(false, [2]);
  expect(seen.liveSpeeds).toEqual({ walk: 25 });
  expect(seen.speeds).toEqual({});
  expect(seen.speedCard).toBeUndefined();
  expect((await read(false, [])).liveSpeeds).toBeUndefined();
  expect((await read(true, [])).speedCard?.counts).toMatchObject([{ source: "Mimic's haste" }]);
});
