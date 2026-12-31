import { expect, test } from "vitest";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { removeMember } from "src/api/campaigns/campaignModel.js";
import {
  changeEffect, createHomebrewEffect, getEffect, getEffectChoice, listEffects, setEffectChoice,
  setEffectCampaigns, upsertCatalogEffect, type EffectAccess,
} from "src/api/compendium/effects/effectService.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";

const viewer = (user: { id: number; is_gm: boolean }, campaignId: number | null): EffectAccess =>
  ({ userId: user.id, isGm: user.is_gm, campaignId });
const missing = { statusCode: 404 };
const gaze = "2024|xmm|monster|serpent/action/gaze";
const linked: EffectPreset = {
  name: "Ward", concentration: true, description: "Protected description", reference: "See gaze",
  sources: [{ candidateId: gaze, disambiguator: "sleep", reference: "Secret" }, { candidateId: "2024|xphb|spell|sleep" }],
  variants: [{ key: "brief", name: "Brief", rules: { concentration: false, saves: [], reference: "See also" } }],
};

function install(preset: EffectPreset, importRevision = "v1") {
  return withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "core/ward", importRevision, preset, metadata: { digest: importRevision },
  }));
}

test("a player reads their own homebrew and what a GM shares with the campaign, while a GM reads all of it", async () => {
  const [{ user: gm }, { user: a }, { user: b }, { user: c }] =
    await Promise.all([createGm(), createPlayer(), createPlayer(), createPlayer()]);
  const table = await createCampaign(gm, { members: [a, b, c] });
  const other = await createCampaign(gm, { members: [a, b] });
  const alice = viewer(a, table.id);
  const bob = viewer(b, table.id);
  const stranger = viewer(c, table.id);
  const mine = await createHomebrewEffect(viewer(a, null), { name: "Ward" });
  const theirs = await createHomebrewEffect(bob, { name: "Ward" });
  expect(await listEffects(alice)).toEqual([mine]);
  expect(await listEffects(bob)).toEqual([theirs]);
  expect(await listEffects(stranger)).toEqual([]);
  const admin = viewer(gm, table.id);
  const share = { kind: "share" as const, campaign: true, characterIds: [] };
  expect(await getEffect(admin, mine.id)).toEqual({
    ...mine, maker: { id: a.id, name: a.username }, sharing: { campaign: false, characterIds: [] },
  });

  await expect(changeEffect(alice, mine.id, mine.revision, share)).rejects.toMatchObject(missing);
  const shared = await changeEffect(admin, mine.id, mine.revision, share);
  expect(shared.sharing).toEqual({ campaign: true, characterIds: [] });
  expect(await listEffects(bob)).toEqual([
    { kind: "library", id: mine.id, revision: shared.revision, preset: mine.preset, origin: "homebrew", maker: { id: a.id, name: a.username } }, theirs,
  ]);
  expect(await listEffects(viewer(b, other.id))).toEqual([theirs]);
  await expect(getEffect(viewer(c, other.id), mine.id)).rejects.toMatchObject(missing);
  await expect(changeEffect(bob, mine.id, shared.revision, { kind: "edit", patch: { name: "Stolen" } }))
    .rejects.toMatchObject(missing);
  await removeMember(table.id, b.id);
  await expect(getEffect(bob, mine.id)).rejects.toMatchObject(missing);
  // The GM shares it, so it stays when its maker leaves.
  await removeMember(table.id, a.id);
  expect((await listEffects(stranger)).map(effect => effect.id)).toEqual([mine.id]);
  expect((await getEffect(viewer(a, null), mine.id)).preset).toEqual(mine.preset);
});

test("redacted shared links and references survive an unrelated edit and a stale submission", async () => {
  const [{ user: gm }, { user: a }, { user: b }] = await Promise.all([createGm(), createPlayer(), createPlayer()]);
  const table = await createCampaign(gm, { members: [a, b] });
  const owner = { ...viewer(a, table.id), canReadSource: async () => true };
  const limited: EffectAccess = { ...viewer(b, table.id), canReadSource: async (_db, _viewer, source) => source.candidateId !== gaze };
  const created = await createHomebrewEffect(owner, linked);
  const admin = { ...viewer(gm, table.id), canReadSource: async () => true };
  const share = (revision: number, campaign: boolean) =>
    changeEffect(admin, created.id, revision, { kind: "share", campaign, characterIds: [] });
  const shared = await share(created.revision, true);
  const visible = await getEffect(limited, created.id);
  expect(visible.preset).toEqual({
    name: "Ward", concentration: true, sources: [linked.sources![1]],
    variants: [{ key: "brief", name: "Brief", rules: { concentration: false, saves: [] } }],
  });
  const restricted = { ...limited, userId: a.id };
  const saved = await changeEffect(restricted, created.id, shared.revision, {
    kind: "edit", patch: { ...visible.preset, name: "New", concentration: undefined, saves: [] },
  });
  await expect(changeEffect(owner, created.id, shared.revision, { kind: "edit", patch: { sources: [] } }))
    .rejects.toMatchObject({ statusCode: 409, body: { revision: saved.revision } });
  await expect(changeEffect(restricted, created.id, saved.revision, { kind: "edit", patch: { sources: [] } }))
    .rejects.toMatchObject({ statusCode: 400 });
  expect(await getEffect(owner, created.id)).toEqual({
    ...created, revision: saved.revision, preset: { ...linked, name: "New", saves: [] },
  });
  await share(saved.revision, false);
  await expect(getEffect(limited, created.id)).rejects.toMatchObject(missing);
});

test("reinstall updates an untouched preset, preserves local edits and visibility, and resets to the latest baseline", async () => {
  const [{ user: gm }, { user: player }] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm, { members: [player] });
  const admin = { ...viewer(gm, campaign.id), canReadSource: async () => true };
  const reader = viewer(player, campaign.id);
  const id = await install({ name: "First" });
  expect(await install(linked, "v2")).toBe(id);
  const current = await getEffect(admin, id);
  expect(current.preset).toEqual(linked);
  expect(await install(linked, "v2")).toBe(id);
  expect(await getEffect(admin, id)).toEqual(current);
  await expect(changeEffect(reader, id, current.revision, { kind: "reset" })).rejects.toMatchObject(missing);

  const hidden = await changeEffect(admin, id, current.revision, {
    kind: "visibility", change: { scope: "library", hidden: true },
  });
  const shown = await changeEffect(admin, id, hidden.revision, {
    kind: "visibility", change: { scope: "campaign", hidden: false },
  });
  const edit = await changeEffect(admin, id, shown.revision, {
    kind: "edit", patch: { name: "Local", concentration: false, reference: null },
  });
  const baseline = { ...linked, name: "Third" };
  expect(await install(baseline, "v3")).toBe(id);
  const fresh = await getEffect(admin, id);
  expect(fresh.preset).toEqual(edit.preset);
  expect(fresh.preset).not.toHaveProperty("reference");
  expect(fresh.revision).toBeGreaterThan(edit.revision);
  expect(fresh.gm).toEqual({ hidden: false, overridden: true, libraryHidden: true, locallyEdited: true });
  await changeEffect(admin, id, fresh.revision, { kind: "reset" });
  const reset = await getEffect(admin, id);
  expect(reset.preset).toEqual(baseline);
  expect(reset.gm).toEqual({ ...fresh.gm, locallyEdited: false });
  expect((await getEffect(reader, id)).preset.name).toBe("Third");
  expect(await listEffects(viewer(player, null))).toEqual([]);
  await expect(withTransaction(dnd5ePool, async db => {
    await upsertCatalogEffect(db, { importKey: "core/ward", importRevision: "v4", preset: { name: "Fourth" } });
    await upsertCatalogEffect(db, { importKey: "core/bad", importRevision: "v4", preset: { name: "" } });
  })).rejects.toMatchObject({ statusCode: 400 });
  expect(await getEffect(admin, id)).toEqual(reset);
});

test("listing a catalog preset limits GM and player reads and keeps campaign flags across reimport", async () => {
  const [{ user: gm }, { user: player }] = await Promise.all([createGm(), createPlayer()]);
  const a = await createCampaign(gm, { members: [player] });
  const b = await createCampaign(gm, { members: [player] });
  const admin = viewer(gm, a.id);
  const id = await install({ name: "Ward" });
  expect(await listEffects(viewer(player, null))).toEqual([]);
  const hidden = await changeEffect(admin, id, 1, {
    kind: "visibility", change: { scope: "campaign", hidden: true },
  });
  expect(await setEffectCampaigns(viewer(gm, b.id), id, hidden.revision, { campaignIds: [a.id] })).toBeNull();
  await install({ name: "New Ward" }, "v2");
  await expect(getEffect(viewer(gm, b.id), id)).rejects.toMatchObject(missing);
  await expect(getEffect(viewer(player, b.id), id)).rejects.toMatchObject(missing);
  await expect(getEffect(viewer(player, a.id), id)).rejects.toMatchObject(missing);
  const listed = await getEffect(admin, id);
  expect(listed.gm).toEqual({ hidden: true, locallyEdited: false, campaignIds: [a.id] });
  await setEffectCampaigns(admin, id, listed.revision, { campaignIds: null });
  expect((await getEffect(viewer(player, b.id), id)).preset.name).toBe("New Ward");
  await expect(getEffect(viewer(player, a.id), id)).rejects.toMatchObject(missing);
});

test("two simultaneous edits from one revision keep exactly one complete winner", async () => {
  const owner = viewer((await createPlayer()).user, null);
  const initial = await createHomebrewEffect(owner, { name: "Ward", category: "defense" });
  const outcomes = await Promise.allSettled(["First", "Second"].map(name =>
    changeEffect(owner, initial.id, initial.revision, { kind: "edit", patch: { name } })));
  const fresh = await getEffect(owner, initial.id);
  expect(fresh.revision).toBe(initial.revision + 1);
  expect(fresh.preset.category).toBe("defense");
  expect(outcomes).toEqual(expect.arrayContaining([
    { status: "fulfilled", value: fresh },
    { status: "rejected", reason: expect.objectContaining({ statusCode: 409, body: { revision: fresh.revision } }) },
  ]));
});

test("character defaults keep explicit overrides separate from the master, other controllers and other characters", async () => {
  const { gm, campaign, player, createEntity, joinParty, send } = await createCompendium();
  const admin = viewer(gm.user, campaign.id);
  const owner = viewer(player.user, campaign.id);
  const pc = (await createEntity("Bram", { role: "pc" })).templateId;
  const other = (await createEntity("Seren", { role: "pc" })).templateId;
  await joinParty(pc);
  await joinParty(other);
  await send("put", `/entities/${pc}/controllers`, { userIds: [player.user.id] }).expect(200);
  const id = await install(linked);
  const choice = { pinned: false, added: true, variantKey: "brief", overrides: { concentration: false, saves: [], reference: null } };
  await setEffectChoice(owner, pc, id, choice);
  expect(await getEffectChoice(owner, pc, id)).toEqual(choice);
  expect(await getEffectChoice(admin, pc, id)).toBeNull();
  await expect(setEffectChoice(owner, other, id, choice)).rejects.toMatchObject(missing);
  await setEffectChoice(admin, pc, id, { hidden: true });
  expect(await getEffectChoice(admin, other, id)).toBeNull();
  await expect(setEffectChoice(owner, pc, id, { variantKey: "missing" })).rejects.toMatchObject({ statusCode: 400 });
  expect(await getEffectChoice(owner, pc, id)).toEqual(choice);
  await setEffectChoice(owner, pc, id, null);
  expect(await getEffectChoice(owner, pc, id)).toBeNull();
  expect(await getEffectChoice(admin, pc, id)).toEqual({ hidden: true });
  expect((await getEffect(admin, id)).revision).toBe(1);
});
