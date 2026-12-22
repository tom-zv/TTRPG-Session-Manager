import { waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { saveRows } from "../../components/dnd5e/LiveEncounter/Console/Pending.js";
import { shownEffectName } from "../../components/dnd5e/Shared/Effects/useEffectPicker.js";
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

async function compose(isGm: boolean, change: Partial<DnD5eEncounterState> = {}, template = mimic) {
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [template] })));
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

test("effect text on a player's board stops naming a disguised source, and the GM's keeps it", async () => {
  const board = normalizeDnD5eEncounterState(state(3, { entityStates: [0, 1, 2].map(instanceId => entity({ instanceId, templateId: 7 })) }));
  const effects = changeEffects(board.effects!, board, { type: "apply", source: 0, targets: [{ instanceId: 2 }], preset: {
    name: "Glue", reminders: [{ context: "active", text: "The Mimic drags the target." }] } })!;
  const text = async (isGm: boolean) => (await compose(isGm, { effects })).effects!.applications[0].snapshot.reminders![0].text;
  expect(await text(false)).toBe("The creature drags the target.");
  expect(await text(true)).toBe("The Mimic drags the target.");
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
