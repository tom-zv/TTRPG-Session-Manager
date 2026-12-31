import { expect, test } from "vitest";
import { localEffectCandidate, sourceProjection, type EffectChoice, type LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { upsertCatalogEffect } from "src/api/compendium/effects/effectService.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const ward: EffectPreset = {
  name: "Ward", category: "Magic", glyph: "shield", tint: "blue", concentration: true,
  duration: { kind: "minutes", count: 1, anchor: "source", boundary: "end" },
  reminders: [{ context: "damage", text: "Check concentration" }],
  conditions: [{ name: "prone" }],
  saves: [{ anchor: "target", boundary: "end", ability: "wis", dc: { kind: "sourceDC", fallback: 12 },
    onSuccess: "endRecipient", onFailure: "continue" }],
  variants: [
    { key: "brief", name: "Brief", rules: { concentration: false, saves: [], duration: { kind: "manual" } } },
    { key: "long", name: "Long", rules: { conditions: [], duration: { kind: "rounds", count: 5, anchor: "target", boundary: "start" } } },
  ],
};

test("a GM reads, shares, edits and deletes a player's homebrew, and another player only copies what is shared", async () => {
  const { send, gm, player } = await createCompendium();
  const reader = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user, reader.user] });
  const other = await createCampaign(gm.user, { members: [player.user, reader.user] });
  const scope = `?campaignId=${campaign.id}`;
  const maker = { id: player.user.id, name: player.user.username };
  await createHttpAgent().get("/api/dnd5e/effects").expect(401);
  await send("get", "/effects?campaignId=0", undefined, player.token).expect(400);
  await send("post", "/effects", { ...ward, ownerId: gm.user.id }, player.token).expect(400);
  const mine = (await send("post", "/effects", { ...ward, name: " Ward " }, player.token).expect(201)).body as LibraryEffect;
  const path = `/effects/${mine.id}`;
  expect((await send("get", "/effects", undefined, player.token).expect(200)).body).toEqual([
    { kind: "library", id: mine.id, revision: 1, origin: "homebrew", maker, preset: ward },
  ]);
  // The Compendium shows a GM every player's homebrew. The encounter library waits until it is shared.
  const rows = async (path: string, token?: string) => ((await send("get", path + scope, undefined, token).expect(200)).body as LibraryEffect[]).map(row => row.id);
  expect(await rows("/effects/rows")).toEqual([mine.id]);
  expect(await rows("/effects")).toEqual([]);
  await send("get", path + scope, undefined, reader.token).expect(404);

  const share = { revision: 1, campaign: true, characterIds: [] };
  await send("put", path + "/share" + scope, share, player.token).expect(403);
  await send("put", path + "/share" + scope, { ...share, campaign: "false" }).expect(400);
  await send("put", path + "/share" + scope, { ...share, characterIds: undefined }).expect(400);
  await send("put", path + "/share", share).expect(400);
  await send("put", path + "/share" + scope, share).expect(200);
  expect(await rows("/effects")).toEqual([mine.id]);
  expect((await send("get", "/effects" + scope, undefined, reader.token).expect(200)).body).toEqual([
    { kind: "library", id: mine.id, revision: 2, origin: "homebrew", maker, preset: ward },
  ]);
  await send("get", path + `?campaignId=${other.id}`, undefined, reader.token).expect(404);
  await send("post", path + `/duplicate?campaignId=${other.id}`, { revision: 2 }, reader.token).expect(404);
  await send("put", path + scope, { revision: 2, patch: { name: "Stolen" } }, reader.token).expect(404);
  await send("delete", path + scope, { revision: 2 }, reader.token).expect(404);
  const copy = (await send("post", path + "/duplicate" + scope, { revision: 2, name: " My ward " }, reader.token).expect(201)).body as LibraryEffect;
  expect(copy.basedOn).toEqual({ id: mine.id, name: "Ward" });
  await send("get", `/effects/${copy.id}${scope}`, undefined, player.token).expect(404);
  await send("put", path + "/share" + scope, { ...share, revision: 2, campaign: false }).expect(200);
  await send("get", path + scope, undefined, reader.token).expect(404);

  await send("put", path + scope, { revision: 3, patch: { name: "Ward II" } }).expect(200);
  expect((await send("delete", path, { revision: 3 }, player.token).expect(409)).body).toMatchObject({ revision: 4 });
  expect((await send("get", path, undefined, player.token).expect(200)).body)
    .toEqual({ ...mine, revision: 4, preset: { ...ward, name: "Ward II" } });
  await send("delete", path + scope, { revision: 4 }).expect(204);
  await send("get", path, undefined, player.token).expect(404);
  // The original is out of the reader's sight, so the copy no longer names it.
  expect((await send("get", `/effects/${copy.id}`, undefined, reader.token).expect(200)).body).toEqual({
    kind: "library", id: copy.id, revision: 1, origin: "homebrew", maker: { id: reader.user.id, name: reader.user.username }, preset: { ...ward, name: "My ward" },
  });
});

test("a saved effect takes a change of what it gives", async () => {
  const { send, player } = await createCompendium();
  const { id } = (await send("post", "/effects", ward, player.token).expect(201)).body as LibraryEffect;
  const given = { extraAction: true, changes: [{ kind: "defense", mode: "resist", value: "fire" }] };
  await send("put", `/effects/${id}`, { revision: 1, patch: given }, player.token).expect(200);
  expect((await send("get", `/effects/${id}`, undefined, player.token).expect(200)).body).toMatchObject({ revision: 2, preset: { ...ward, ...given } });
});

test("giving an effect to a character shows it to whoever runs that character, also when it is hidden", async () => {
  const { send, gm, player, createEntity } = await createCompendium();
  const friend = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user, friend.user] });
  const other = await createCampaign(gm.user, { members: [player.user] });
  const scope = `?campaignId=${campaign.id}`;
  const [pc, outsider] = [(await createEntity("Bram", { role: "pc" })).templateId, (await createEntity("Seren", { role: "pc" })).templateId];
  await asToken(createHttpAgent().put(`/api/campaigns/${campaign.id}/party/${pc}`), gm.token).expect(200);
  await send("put", `/entities/${pc}/controllers`, { userIds: [player.user.id] }).expect(200);
  const curse = (await send("post", "/effects" + scope, { name: "Whispering curse" }).expect(201)).body as LibraryEffect;
  const official = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "bane", importRevision: "v1", preset: { name: "Bane" } }));
  await send("put", `/effects/${official}/visibility${scope}`, { revision: 1, scope: "campaign", hidden: true }).expect(200);
  const give = (id: number, input: object) => send("put", `/effects/${id}/share${scope}`, input);

  await give(curse.id, { revision: 1, campaign: false, characterIds: [outsider] }).expect(400);
  await give(official, { revision: 2, campaign: true, characterIds: [pc] }).expect(400);
  expect((await give(curse.id, { revision: 1, campaign: false, characterIds: [pc] }).expect(200)).body.sharing)
    .toEqual({ campaign: false, characterIds: [pc] });
  expect((await give(official, { revision: 2, characterIds: [pc] }).expect(200)).body).toMatchObject({
    origin: "imported", gm: { hidden: true }, sharing: { characterIds: [pc] },
  });

  const names = async (path: string, token: string) =>
    ((await send("get", path, undefined, token).expect(200)).body as { name: string }[]).map(row => row.name);
  expect(await names("/effects/rows" + scope, player.token)).toEqual(["Whispering curse", "Bane"]);
  expect(await names("/effects/rows" + scope, friend.token)).toEqual([]);
  expect(await names(`/effects/rows?campaignId=${other.id}`, player.token)).toEqual(["Bane"]);
  expect((await send("get", `/effects/suggestions/${pc}${scope}`, undefined, player.token).expect(200)).body)
    .toMatchObject([{ effect: { id: curse.id, maker: { id: gm.user.id, name: gm.user.username, isGm: true } }, given: true, matchedSources: [] },
      { effect: { id: official }, given: true }]);

  // Another campaign's GM view names only its own party.
  expect((await send("get", `/effects/${curse.id}?campaignId=${other.id}`).expect(200)).body.sharing)
    .toEqual({ campaign: false, characterIds: [] });

  await give(curse.id, { revision: 2, campaign: false, characterIds: [] }).expect(200);
  await send("get", `/effects/${curse.id}${scope}`, undefined, player.token).expect(404);
  await send("put", `/entities/${pc}/controllers`, { userIds: [] }).expect(200);
  await send("get", `/effects/${official}${scope}`, undefined, player.token).expect(404);
});

test("a projected save after revocation preserves protected fields without leaking them to a reader or fork", async () => {
  const { gm, player, send, createItem, createOption } = await createCompendium();
  const reader = await createPlayer();
  const table = await createCampaign(gm.user, { members: [player.user, reader.user] });
  const scope = `?campaignId=${table.id}`;
  const item = await createItem("Private wand");
  const option = await createOption("Rune");
  const visible = { candidateId: localEffectCandidate("option", option.id) };
  const secret = { candidateId: localEffectCandidate("item", item.id), reference: "Secret item" };
  const linked = {
    name: "Ward", sources: [secret, visible], description: "Private text", reference: "See wand",
    variants: [{ key: "wand", name: "Enhanced", rules: { reference: "Private variant", saves: [] } }],
  };
  const projected = {
    name: "Ward", sources: [visible], variants: [{ key: "wand", name: "Enhanced", rules: { saves: [] } }],
  };
  const mine = (await send("post", "/effects" + scope, linked, player.token).expect(201)).body as LibraryEffect;
  expect(mine.preset).toEqual(linked);
  const path = `/effects/${mine.id}`;
  await send("put", path + "/share" + scope, { revision: 1, campaign: true, characterIds: [] }).expect(200);
  const hide = (hidden: boolean) => send("put", `/items/${item.id}/visibility${scope}`, { scope: "campaign", hidden }).expect(200);
  await hide(true);
  await send("post", "/effects" + scope, linked, reader.token).expect(400);
  const reduced = (await send("get", path + scope, undefined, player.token).expect(200)).body as LibraryEffect;
  expect(reduced.preset).toEqual(projected);
  expect((await send("get", path, undefined, player.token).expect(200)).body.preset.sources).toEqual([]);
  const save = (patch: object) => send("put", path + scope, {
    revision: 2, patch, sourceProjection: sourceProjection(reduced.preset),
  }, player.token);
  await save({ sources: [] }).expect(400);
  await save({ description: "Forged" }).expect(400);
  const saved = await save({ ...reduced.preset, name: " Revised " }).expect(200);
  expect(saved.body.preset).toEqual({ ...projected, name: "Revised" });
  expect((await save({ name: "Stale" }).expect(409)).body).toMatchObject({ revision: 3 });
  expect((await send("get", "/effects" + scope, undefined, reader.token).expect(200)).body).toEqual([
    { kind: "library", id: mine.id, revision: 3, origin: "homebrew", maker: { id: player.user.id, name: player.user.username }, sourceLinks: [{ kind: "option", id: option.id }], preset: { ...projected, name: "Revised" } },
  ]);
  const fork = (await send("post", path + "/duplicate" + scope, { revision: 3 }, reader.token).expect(201)).body as LibraryEffect;
  await hide(false);
  expect((await send("get", path + scope, undefined, player.token).expect(200)).body.preset).toEqual({ ...linked, name: "Revised" });
  expect((await send("get", `/effects/${fork.id}${scope}`, undefined, reader.token).expect(200)).body.preset)
    .toEqual({ ...projected, name: "Revised" });
});

test("catalog writes require GM authority, respect availability and restore the trusted baseline and source binding", async () => {
  const { gm, campaign, player, send, createEntity } = await createCompendium();
  const monster = await createEntity("Serpent");
  const source = { candidateId: "2024|xmm|monster|serpent/action/gaze", disambiguator: "sleep" };
  const preset = { ...ward, sources: [source], description: "Gaze details" };
  const id = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "gaze", importRevision: "v1", preset,
    metadata: { sourceBindings: [{ ...source, kind: "entity", id: monster.templateId }], secret: true },
  }));
  const path = `/effects/${id}`;
  const scope = `?campaignId=${campaign.id}`;
  const other = await createCampaign(gm.user, {});
  const elsewhere = path + `?campaignId=${other.id}`;
  await send("get", elsewhere, undefined, player.token).expect(404);
  await send("post", "/effects" + scope, preset, player.token).expect(400);
  const read = () => send("get", path + scope, undefined, player.token);
  const sourceLinks = [{ kind: "entity", id: monster.templateId }];
  expect((await read().expect(200)).body).toEqual({ kind: "library", id, revision: 1, origin: "imported", preset, sourceLinks });
  await send("put", path + scope, { revision: 1, patch: { name: "Player edit" } }, player.token).expect(404);
  await send("delete", path + scope, { revision: 1 }, player.token).expect(404);
  await send("post", path + "/reset" + scope, { revision: 1 }, player.token).expect(403);
  await send("put", path + "/campaigns" + scope, { revision: 1, campaignIds: null }, player.token).expect(403);
  const hide = { revision: 1, scope: "campaign", hidden: true };
  await send("put", path + "/visibility" + scope, hide, player.token).expect(403);
  await send("put", path + "/visibility" + scope, { ...hide, hidden: 1 }).expect(400);
  await send("put", path, { revision: 1, patch: { official: null } }).expect(400);
  await send("put", path, { revision: 1, patch: { name: "Bad" }, metadata: {} }).expect(400);
  await send("put", path + "/visibility" + scope, hide).expect(200);
  await read().expect(404);
  await send("put", path + "/visibility" + scope, { ...hide, revision: 2, hidden: null }).expect(200);
  await send("put", path, { revision: 3, patch: { category: null, concentration: false, conditions: [], endsWhen: ["sourceDead"] } }).expect(200);
  const rest = { ...preset };
  delete rest.category;
  expect((await read().expect(200)).body.preset).toEqual({ ...rest, concentration: false, conditions: [], endsWhen: ["sourceDead"] });
  await send("post", path + "/reset", { revision: 4 }).expect(200);
  expect((await read().expect(200)).body.preset).toEqual(preset);
  await send("put", path + "/campaigns" + scope, { revision: 5, campaignIds: [campaign.id] }).expect(200);
  await send("get", elsewhere).expect(404);
  await send("put", elsewhere, { revision: 6, patch: { name: "Other" } }).expect(404);
  await send("put", `/entities/${monster.templateId}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  expect((await read().expect(200)).body).toEqual({ kind: "library", id, revision: 6, origin: "imported", preset: { ...ward, sources: [] } });
  const list = async () => (await send("get", "/effects" + scope, undefined, player.token).expect(200)).body;
  expect(await list()).toEqual([{ kind: "library", id, revision: 6, origin: "imported", preset: { ...ward, sources: [] } }]);
  expect((await send("get", path + scope).expect(200)).body.preset).toEqual(preset);
  await send("put", `/entities/${monster.templateId}/visibility${scope}`, { scope: "campaign", hidden: null }).expect(200);
  const restored = { kind: "library", id, revision: 6, origin: "imported", preset, sourceLinks };
  expect((await read().expect(200)).body).toEqual(restored);
  expect(await list()).toEqual([restored]);
});

test("character defaults validate flags, variants and explicit overrides and recheck sheet access", async () => {
  const { send, campaign, player, createEntity, joinParty } = await createCompendium();
  const pc = (await createEntity("Eve", { role: "pc" })).templateId;
  await joinParty(pc);
  const controllers = (userIds: number[]) => send("put", `/entities/${pc}/controllers`, { userIds }).expect(200);
  await controllers([player.user.id]);
  const mine = (await send("post", "/effects", ward, player.token).expect(201)).body as LibraryEffect;
  const path = `/effects/${mine.id}/preferences/${pc}?campaignId=${campaign.id}`;
  const put = (choice: unknown) => send("put", path, { choice }, player.token);
  const read = () => send("get", path, undefined, player.token);
  const choice: EffectChoice = {
    pinned: false, hidden: false, added: true, variantKey: "brief",
    overrides: { concentration: false, saves: [], conditions: [], suppress: [], reference: null },
  };
  await put(choice).expect(204);
  for (const bad of [false, [], { pinned: "no" }, { userId: 1 }, { variantKey: "missing" }, { overrides: { saves: null } }]) {
    await put(bad).expect(400);
  }
  expect((await read().expect(200)).body).toEqual(choice);
  await controllers([]);
  await read().expect(404);
  await put(null).expect(404);
  await controllers([player.user.id]);
  expect((await read().expect(200)).body).toEqual(choice);
  await put(null).expect(204);
  expect((await read().expect(200)).body).toBeNull();
  expect((await send("get", `/effects/${mine.id}`, undefined, player.token).expect(200)).body).toEqual(mine);
});

test("sharing the same GM preset in two campaigns never shares private spell access", async () => {
  const { send, gm, player, campaign } = await createCompendium();
  const other = await createCampaign(gm.user, { members: [player.user] });
  const scope = `?campaignId=${campaign.id}`;
  const elsewhere = `?campaignId=${other.id}`;
  const created = await send("post", "/spells" + scope, {
    name: "Rune Ward", source: "homebrew", level: 2, school: "abjuration", ritual: false, concentration: true,
    castingTime: "1 action", castingUnit: "action", range: "Self", components: { v: true, s: true, m: false },
    materialConsumed: false, cast: { steps: [] }, duration: "1 minute", description: "A bright mark.", classes: ["Wizard"],
    damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: [campaign.id], hidden: false },
  }).expect(201);
  const spell = created.body.spell as { id: number };
  const preset = { name: "Ward", description: "Rune details", sources: [{ candidateId: localEffectCandidate("spell", spell.id) }] };
  const mine = (await send("post", "/effects" + scope, preset).expect(201)).body as LibraryEffect;
  const path = `/effects/${mine.id}`;
  await send("put", path + "/share" + scope, { revision: 1, campaign: true, characterIds: [] }).expect(200);
  await send("put", path + "/share" + elsewhere, { revision: 2, campaign: true, characterIds: [] }).expect(200);
  expect((await send("get", path + scope, undefined, player.token).expect(200)).body.preset).toEqual(preset);
  expect((await send("get", path + elsewhere, undefined, player.token).expect(200)).body.preset).toEqual({ name: "Ward", sources: [] });
  await send("put", path + elsewhere, { revision: 3, patch: { sources: null } }).expect(400);
  expect((await send("get", path + scope).expect(200)).body).toEqual({ ...mine, sharing: { campaign: true, characterIds: [] }, revision: 3 });
});

test("restoring a hidden source without changing the effect revision cannot erase links or variant references", async () => {
  const { campaign, player, send, createItem } = await createCompendium();
  const scope = `?campaignId=${campaign.id}`;
  const staff = await createItem("Staff");
  const wand = await createItem("Wand");
  const visible = { candidateId: localEffectCandidate("item", staff.id) };
  const linked = {
    name: "Ward", sources: [visible, { candidateId: localEffectCandidate("item", wand.id) }],
    description: "Wand details", variants: [{ key: "v", name: "Brief", rules: { reference: "Wand reference" } }],
  };
  const mine = (await send("post", "/effects" + scope, linked, player.token).expect(201)).body as LibraryEffect;
  const path = `/effects/${mine.id}${scope}`;
  const hide = (hidden: boolean) => send("put", `/items/${wand.id}/visibility${scope}`, { scope: "campaign", hidden }).expect(200);
  await hide(true);
  const opened = (await send("get", path, undefined, player.token).expect(200)).body as LibraryEffect;
  expect(opened.preset.sources).toEqual([visible]);
  expect(opened.preset.variants).toEqual([{ key: "v", name: "Brief", rules: {} }]);
  await hide(false);
  const patch = { sources: [{ ...visible, reference: "Updated" }] };
  const save = (input: object) => send("put", path, { revision: opened.revision, ...input }, player.token);
  await save({ patch }).expect(400);
  const openedSources = sourceProjection(opened.preset);
  for (const change of [patch, { variants: [{ ...opened.preset.variants![0], name: "Renamed" }] }]) {
    const conflict = await save({ patch: change, sourceProjection: openedSources }).expect(409);
    expect(conflict.body).toMatchObject({ revision: 1 });
  }
  const saved = await save({ patch: { name: "New" }, sourceProjection: openedSources }).expect(200);
  expect(saved.body.preset).toEqual({ ...linked, name: "New" });
  const fresh = (await send("get", path, undefined, player.token).expect(200)).body as LibraryEffect;
  expect(fresh.preset).toEqual(saved.body.preset);
  const updated = await send("put", path, {
    revision: fresh.revision, sourceProjection: sourceProjection(fresh.preset),
    patch: { sources: [...patch.sources, linked.sources[1]] },
  }, player.token).expect(200);
  expect(updated.body.preset).toEqual({ ...fresh.preset, sources: [...patch.sources, linked.sources[1]] });
});

test("a list row carries the tracking of the base rules and of each variant, not the rules", async () => {
  const { send, player } = await createCompendium();
  const mine = (await send("post", "/effects", ward, player.token).expect(201)).body as LibraryEffect;
  expect((await send("get", "/effects/rows", undefined, player.token).expect(200)).body).toEqual([{
    id: mine.id, origin: "homebrew", maker: { id: player.user.id, name: player.user.username }, name: "Ward", category: "Magic", glyph: "shield", tint: "blue",
    concentration: true, saves: true, timed: true, conditions: ["prone"],
    variants: [
      { name: "Brief", conditions: ["prone"] },
      { name: "Long", concentration: true, saves: true, timed: true },
    ],
  }]);
});

test("a player's rows and a record's linked effects leave out hidden effects and hidden sources", async () => {
  const { send, player, campaign, createItem } = await createCompendium();
  const scope = `?campaignId=${campaign.id}`;
  const staff = await createItem("Staff");
  const other = await createItem("Wand");
  await withTransaction(dnd5ePool, async db => {
    const link = (candidateId: string) => ({ candidateId });
    await upsertCatalogEffect(db, { importKey: "rows/local", importRevision: "v1",
      preset: { name: "Glow", sources: [link(localEffectCandidate("item", staff.id))] } });
    await upsertCatalogEffect(db, { importKey: "rows/bound", importRevision: "v1",
      preset: { name: "Gleam", description: "Staff text", sources: [link("2024|staff")] },
      metadata: { sourceBindings: [{ candidateId: "2024|staff", kind: "item", id: staff.id }] } });
    await upsertCatalogEffect(db, { importKey: "rows/other", importRevision: "v1",
      preset: { name: "Spark", sources: [link(localEffectCandidate("item", other.id))] } });
  });
  const names = async (path: string, token?: string) =>
    ((await send("get", path + scope, undefined, token).expect(200)).body as { name?: string; preset?: EffectPreset }[])
      .map(effect => effect.name ?? effect.preset?.name).filter(name => ["Glow", "Gleam", "Spark"].includes(name!));
  const linked = `/effects/linked/item/${staff.id}`;
  expect(await names("/effects/rows", player.token)).toEqual(["Glow", "Gleam", "Spark"]);
  expect(await names(linked, player.token)).toEqual(["Glow", "Gleam"]);

  const glow = ((await send("get", linked + scope).expect(200)).body as LibraryEffect[])[0];
  await send("put", `/effects/${glow.id}/visibility${scope}`, { revision: glow.revision, scope: "campaign", hidden: true }).expect(200);
  expect(await names("/effects/rows", player.token)).toEqual(["Gleam", "Spark"]);
  expect(await names(linked, player.token)).toEqual(["Gleam"]);
  expect(await names(linked)).toEqual(["Glow", "Gleam"]);

  await send("put", `/items/${staff.id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  expect(await names(linked, player.token)).toEqual([]);
  expect(await names(linked)).toEqual(["Glow", "Gleam"]);

  await send("get", `/effects/linked/scroll/${staff.id}${scope}`).expect(400);
  await send("get", "/effects/rows?campaignId=999999", undefined, player.token).expect(404);
});

test("a record's linked effects leave out those of another kind of record with the same ID", async () => {
  const { send, campaign, createItem } = await createCompendium();
  const scope = `?campaignId=${campaign.id}`;
  const staff = await createItem("Staff");
  const { spell } = (await send("post", "/spells", {
    name: "Ember", source: "homebrew", level: 2, school: "evocation", ritual: false, concentration: false,
    castingTime: "1 action", castingUnit: "action", range: "60 feet", components: { v: true, s: true, m: false },
    materialConsumed: false, cast: { steps: [] }, duration: "Instantaneous", description: "Rules.",
    classes: [], damageTypes: [], saves: [], conditions: [], aliases: [],
    placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { spell: { id: number } };
  await dnd5ePool.execute("UPDATE spells SET id = ? WHERE id = ?", [staff.id, spell.id]);
  await withTransaction(dnd5ePool, async db => {
    for (const [name, kind] of [["Glow", "item"], ["Burn", "spell"]] as const) {
      await upsertCatalogEffect(db, { importKey: `linked/${kind}`, importRevision: "v1",
        preset: { name, sources: [{ candidateId: localEffectCandidate(kind, staff.id) }] } });
    }
  });
  const names = async (kind: string) =>
    ((await send("get", `/effects/linked/${kind}/${staff.id}${scope}`).expect(200)).body as LibraryEffect[]).map(effect => effect.preset.name);
  expect(await names("item")).toEqual(["Glow"]);
  expect(await names("spell")).toEqual(["Burn"]);
});
