import { expect, test } from "vitest";
import { localEffectCandidate, sourceProjection, type EffectChoice, type EffectSuggestion, type LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import type { PcBuild, PcClassId, PcFeatureId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcCastingFixture } from "shared/domain/encounters/dnd5e/pcCastingFixtures.testSupport.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import type { SourceBinding } from "src/api/compendium/effects/effectModel.js";
import { upsertCatalogEffect } from "src/api/compendium/effects/effectService.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const ward: EffectPreset = {
  name: "Ward", concentration: true, reference: "Inherited",
  saves: [{ ability: "wis", dc: { kind: "sourceDC" }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" }],
  variants: [{ key: "short", name: "Short", rules: { duration: { kind: "nextTurn", anchor: "source", boundary: "end" } } }],
};

async function setup() {
  const table = await createCompendium();
  const { send, campaign, player, createEntity, joinParty } = table;
  const scope = `?campaignId=${campaign.id}`;
  const pc = (await createEntity("Elara", { role: "pc" })).templateId;
  await joinParty(pc);
  const controllers = (userIds: number[]) => send("put", `/entities/${pc}/controllers`, { userIds }).expect(200);
  await controllers([player.user.id]);
  const sheet = `/entities/${pc}/pc-sheet`;
  const create = async (preset: EffectPreset, token = player.token) =>
    (await send("post", "/effects" + scope, preset, token).expect(201)).body as LibraryEffect;
  const suggest = async (id = pc, token = player.token) =>
    (await send("get", `/effects/suggestions/${id}${scope}`, undefined, token).expect(200)).body as EffectSuggestion[];
  const read = async () => (await send("get", sheet + scope, undefined, player.token).expect(200)).body as PcSheet;
  const store = (build: PcBuild, revision: number) =>
    withTransaction(dnd5ePool, db => storePcBuild(db, pc, build, revision));
  const hide = (id: number, hidden: boolean) => send("put", `/pc-options/${id}/visibility`, { hidden }).expect(200);
  const createSpell = async (name: string, level = 1, source = "HB", hidden = false) => (await send("post", "/spells", {
    name, source, level, school: "abjuration", ritual: false, concentration: true,
    castingTime: "1 action", castingUnit: "action", range: "Self", components: { v: true, s: true, m: false },
    materialConsumed: false, cast: { steps: [] }, duration: "1 minute", description: "A bright mark.", classes: ["Wizard"],
    damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden },
  }).expect(201)).body.spell as { id: number };
  return { ...table, scope, pc, sheet, create, suggest, controllers, read, store, hide, createSpell };
}

test("preparing a linked spell supplies its DC until unprepared, hidden or granted with conflicting abilities", async () => {
  const { player, send, scope, sheet, read, create, suggest, createOption, store, createSpell } = await setup();
  const spell = await createSpell("Rune Ward");
  const link = { candidateId: localEffectCandidate("spell", spell.id) };
  const effect = await create({ ...ward, sources: [link] });
  const save = async (ambiguous: boolean) => {
    const { build, revisions } = await read();
    const copy = { id: "book-copy", name: "Rune Ward", spellId: spell.id, level: 1, availability: "preparable" };
    await send("put", sheet + "/build" + scope, { expectedRevision: revisions.build, build: { ...build, spellSources: [
      { id: "book", origin: { name: "Book" }, ability: "int", dcOverride: 17, spells: [copy] },
      ...(ambiguous ? [{ id: "gift", origin: { name: "Gift" }, ability: "wis", dcOverride: 17,
        spells: [{ ...copy, id: "other", availability: "alwaysPrepared" }] }] : []),
    ] } }, player.token).expect(200);
  };
  const prepare = async (prepared: boolean) => {
    const { build, play } = (await read()).revisions;
    await send("post", sheet + "/commands" + scope, { kind: "setPrepared", sourceId: "book", spellId: "book-copy",
      prepared, expected: { build, play } }, player.token).expect(200);
  };
  await save(false);
  expect(await suggest()).toEqual([]);
  await prepare(true);
  expect(await suggest()).toMatchObject([{ effect, matchedSources: [link], snapshot: { saves: [{ dc: 17 }] } }]);
  await prepare(false);
  expect(await suggest()).toEqual([]);
  await prepare(true);
  await save(true);
  expect(await suggest()).toEqual([]);
  await prepare(false);
  expect(await suggest()).toMatchObject([{ effect }]);
  // A non-bound spell can live on another source than its granting option.
  const origin = await createOption("Secret gift");
  const { build, revisions } = await read();
  const granted = build.spellSources[1].spells[0];
  build.features.push({ id: "gift" as PcFeatureId, category: "feat", name: origin.name,
    source: { catalogId: origin.id, name: origin.name, applied: [pcSpellMark(granted.id, "innate")] },
    paragraphs: [], choices: [] });
  await store(build, revisions.build + 1);
  expect(await suggest()).toMatchObject([{ effect }]);
  await send("put", `/pc-options/${origin.id}/visibility`, { hidden: true }).expect(200);
  expect((await read()).calculated.spells[1]).toMatchObject({ spellId: spell.id, prepared: true });
  expect(await suggest()).toEqual([]);
  await send("put", `/pc-options/${origin.id}/visibility`, { hidden: false }).expect(200);
  expect(await suggest()).toMatchObject([{ effect }]);
  await send("put", `/spells/${spell.id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  expect(await suggest()).toEqual([]);
});

test("hiding only Eldritch Knight removes Fighter casting until restored, leaving an independent Shield usable", async () => {
  const { createOption, createSpell, create, read, store, hide, suggest } = await setup();
  const fighter = await createOption("Fighter", { kind: "class" });
  const knight = await createOption("Eldritch Knight", { kind: "subclass", parentId: fighter.id });
  const shield = await createSpell("Shield");
  const effect = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("spell", shield.id) }] });
  const { build } = await read();
  const classId = "fighter" as PcClassId;
  const spell = { id: "pick" as PcSpellId, spellId: shield.id, name: "Shield", level: 1, availability: "learned" as const };
  build.classes.push({ id: classId, level: 3, hitDie: 10, subclass: pcBuildOrigin(knight),
    origin: { ...pcBuildOrigin(fighter), applied: [pcSpellMark(spell.id, "level", 3, "classLevel")] },
    rules: { subclassSpellcasting: { progression: "third", preparation: "known", ability: "int" } } });
  build.spellSources.push({ id: "martial" as PcSpellSourceId, classId,
    origin: { name: fighter.name, catalogId: fighter.id }, spells: [spell] });
  await store(build, 1);
  const expected = [{ effect, snapshot: { saves: [{ dc: 10 }] } }];
  expect(await suggest()).toMatchObject(expected);
  await hide(knight.id, true);
  expect((await read()).calculated.spells[0]).toMatchObject({ prepared: true, dc: 10 });
  expect(await suggest()).toEqual([]);
  await hide(knight.id, false);
  expect(await suggest()).toMatchObject(expected);
  build.spellSources.push({ id: "gift" as PcSpellSourceId, origin: { name: "Gift" }, ability: "wis", dcOverride: 16,
    spells: [{ ...spell, id: "copy" as PcSpellId, availability: "alwaysPrepared" }] });
  await store(build, 2);
  expect(await suggest()).toEqual([]);
  await hide(knight.id, true);
  expect(await suggest()).toMatchObject([{ effect, snapshot: { saves: [{ dc: 16 }] } }]);
});

test("an award, its choices and spells require every owner, while an independent feat stays available", async () => {
  const { createOption, createSpell, create, read, store, hide, suggest } = await setup();
  const training = await createOption("Training");
  const ready = await createOption("Readiness");
  const alert = await createOption("Alert");
  const pick = await createOption("Watch");
  const spell = await createSpell("Alarm");
  const { build } = await read();
  const spellId = "alarm" as PcSpellId;
  const feature = (id: string, option: typeof alert, applied: string[] = []) => ({
    id: id as PcFeatureId, name: option.name, category: "feat" as const, paragraphs: [], choices: [],
    source: { name: option.name, catalogId: option.id, applied },
  });
  build.features.push(feature("training", training), feature("ready", ready, ["award.feature:training"]), {
    ...feature("alert", alert, ["award.feature:ready", pcSpellMark(spellId, "extra")]),
    choices: [{ key: "watch", selections: [{ key: "option", label: pick.name, catalogId: pick.id }] }],
  });
  build.spellSources.push({ id: "book" as PcSpellSourceId, origin: { name: "Book" }, ability: "int",
    spells: [{ id: spellId, name: "Alarm", spellId: spell.id, availability: "alwaysPrepared", level: 1 }] });
  await store(build, 1);
  const feat = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("option", alert.id) }] });
  const choice = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("option", pick.id) }] });
  const alarm = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("spell", spell.id) }] });
  const expected = [{ effect: feat }, { effect: choice }, { effect: alarm }];
  expect(await suggest()).toMatchObject(expected);
  for (const owner of [ready, training]) {
    await hide(owner.id, true);
    expect((await read()).build.features[2].source.catalogId).toBe(alert.id);
    expect(await suggest()).toEqual([]);
    await hide(owner.id, false);
    expect(await suggest()).toMatchObject(expected);
  }
  build.features.push(feature("independent", alert));
  await store(build, 2);
  await hide(ready.id, true);
  expect(await suggest()).toMatchObject([{ effect: feat }]);
});

test("prepared Darkness needs the Monk's Focus tracker even when its grant is visible", async () => {
  const { createOption, createSpell, create, read, store, suggest } = await setup();
  const monk = await createOption("Monk", { kind: "class" });
  const shadow = await createOption("Shadow Arts");
  const darkness = await createSpell("Darkness", 2);
  const effect = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("spell", darkness.id) }] });
  const { build } = pcCastingFixture("monk");
  build.classes[0].origin = pcBuildOrigin(monk);
  build.features[0].source.catalogId = shadow.id;
  build.spellSources[0].origin.catalogId = shadow.id;
  build.spellSources[0].spells[0].spellId = darkness.id;
  build.pools[0].source.catalogId = monk.id;
  await store({ ...build, pools: [] }, 1);
  expect((await read()).calculated.spells[0]).toMatchObject({ prepared: true, eligible: true });
  expect(await suggest()).toEqual([]);
  await store(build, 2);
  const before = await read();
  expect(await suggest()).toMatchObject([{ effect, snapshot: { saves: [{ dc: 10 }] } }]);
  expect(await read()).toEqual(before);
});

test("a hidden grant cannot suggest a visible nested pick, and an unequipped copy stops contributing", async () => {
  const { send, sheet, read, createOption, pc, player, scope, create, suggest, createItem } = await setup();
  const feat = await createOption("Gift");
  const parent = await createOption("Training", { choices: [
    { key: "pick", label: "Pick", kind: "feat", count: 1, filter: { families: [] } },
  ] });
  const { build } = await read();
  await send("put", sheet + "/build" + scope, { expectedRevision: 0, build: { ...build, features: [
    { id: "training", category: "feat", name: "Training", paragraphs: [], source: { name: "Training", catalogId: parent.id },
      choices: [{ key: "pick", selections: [{ key: "new", label: "Gift", catalogId: feat.id }] }] },
  ] } }, player.token).expect(200);
  const gift = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("option", feat.id) }] });
  const item = await createItem("Wand");
  const wand = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("item", item.id) }] });
  const equip = (equipped: boolean) => send("put", `/entities/${pc}/inventory${scope}`, {
    items: [{ itemId: item.id, name: "Wand", quantity: 1, equipped }],
  }, player.token).expect(200);
  await equip(true);
  expect(await suggest()).toMatchObject([{ effect: gift }, { effect: wand }]);
  await send("put", `/pc-options/${parent.id}/visibility`, { hidden: true }).expect(200);
  expect((await read()).build.features[0].choices[0].selections[0].catalogId).toBe(feat.id);
  expect(await suggest()).toMatchObject([{ effect: wand }]);
  await equip(false);
  expect(await suggest()).toEqual([]);
});

test("a spell an item knows only by name is suggested with the item's DC, and its spent use stays spent", async () => {
  const { send, scope, sheet, pc, player, gm, read, create, suggest, createItem, createSpell } = await setup();
  const cost = { kind: "perRest", uses: 1, rest: "long" };
  // The spells do not exist yet, so the item keeps their names, as an imported item does.
  const staff = await createItem("Staff", { details: { effects: [
    { kind: "spell", name: "Rune Hold", source: "HB", saveDc: 12, cost },
    { kind: "spell", name: "Gleam", saveDc: 12, cost },
  ] } });
  const equip = (equipped: boolean) => send("put", `/entities/${pc}/inventory${scope}`, {
    items: [{ itemId: staff.id, name: "Staff", quantity: 1, equipped }],
  }, player.token).expect(200);
  await equip(true);
  const { calculated, revisions } = await read();
  const poolId = calculated.itemSpells[0].spells[0].poolId;
  await send("post", sheet + "/commands" + scope, { kind: "spendPool", poolId, amount: 1, expected: revisions }, player.token).expect(200);

  const presetFor = async (spell: { id: number }, token?: string) =>
    create({ ...ward, sources: [{ candidateId: localEffectCandidate("spell", spell.id) }] }, token);
  await presetFor(await createSpell("Rune Hold", 2, "OTHER"));
  expect(await suggest()).toEqual([]);
  const hold = await createSpell("Rune Hold", 2);
  // A homebrew namesake would come first, but this one is hidden.
  const hiddenGleam = await createSpell("Gleam", 1, "homebrew", true);
  const gleam = await createSpell("Gleam");
  const expected = [
    { effect: await presetFor(hold), snapshot: { saves: [{ dc: 12 }] } },
    { effect: await presetFor(gleam), snapshot: { saves: [{ dc: 12 }] } },
  ];
  expect(await suggest()).toMatchObject(expected);
  // A GM can read the hidden namesake, but the item casts the spell its owner sees.
  const hidden = await presetFor(hiddenGleam, gm.token);
  await send("put", `/effects/${hidden.id}/share${scope}`, { revision: 1, campaign: true, characterIds: [] }).expect(200);
  expect(await suggest(pc, gm.token)).toMatchObject(expected.map(({ effect, snapshot }) => ({ effect: { id: effect.id }, snapshot })));
  const after = (await read()).calculated;
  expect(after.itemSpells).toEqual(calculated.itemSpells);
  expect(after.pools.find(pool => pool.id === poolId)).toMatchObject({ spent: 1, current: 0 });

  await send("put", `/spells/${hold.id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  expect(await suggest()).toMatchObject(expected.slice(1));
  await equip(false);
  expect(await suggest()).toEqual([]);
});

test("sharing a manual preset never shares defaults and losing control leaves only ordinary library access", async () => {
  const { send, player, gm, pc, scope, create, suggest, controllers } = await setup();
  const other = await createCampaign(gm.user);
  await send("get", `/effects/suggestions/${pc}?campaignId=${other.id}`, undefined, player.token).expect(404);
  await send("get", `/effects/suggestions/${pc}`, undefined, player.token).expect(400);
  const first = await create({ name: "Other" });
  const { id } = await create(ward);
  const path = `/effects/${id}`;
  const pref = (effectId: number) => `/effects/${effectId}/preferences/${pc}${scope}`;
  const put = (choice: EffectChoice | null, token = player.token) => send("put", pref(id), { choice }, token);
  const choice: EffectChoice = { pinned: true, variantKey: "short", overrides: { concentration: false, saves: [], reference: null } };
  await send("put", pref(first.id), { choice: { added: true } }, player.token).expect(204);
  await put(choice).expect(204);
  await send("put", path + "/share" + scope, { revision: 1, campaign: true, characterIds: [] }).expect(200);
  expect(await suggest(pc, gm.token)).toEqual([]);
  await put({ added: true }, gm.token).expect(204);
  await put({ variantKey: "missing" }).expect(400);
  const current = await suggest();
  expect(current).toMatchObject([{ effect: { id, revision: 2 }, choice, snapshot: {
    variant: { key: "short" }, duration: { kind: "nextTurn" }, concentration: false, saves: [],
  } }, { effect: first }]);
  expect(current[0].snapshot).not.toHaveProperty("reference");
  await put({ ...choice, hidden: true }).expect(204);
  expect(await suggest()).toMatchObject([{ effect: first }]);
  await put(choice).expect(204);
  await controllers([]);
  expect(await suggest()).toEqual([]);
  await put(null).expect(404);
  const accessible = (await send("get", path + scope, undefined, player.token).expect(200)).body as LibraryEffect;
  expect(accessible.preset).toEqual(ward);
  const manual = resolveEffectSnapshot(accessible.preset, {
    overrides: { saves: [{ ...ward.saves![0], dc: { kind: "fixed", value: 16 } }] },
  });
  expect(manual).toMatchObject({ ok: true, value: { saves: [{ dc: 16 }] } });
  await controllers([player.user.id]);
  expect(await suggest()).toEqual(current);
  await put(null).expect(204);
  expect(await suggest()).toMatchObject([{ effect: first }]);
  expect(await suggest(pc, gm.token)).toMatchObject([{ effect: { id, preset: ward, revision: 2 },
    choice: { added: true }, snapshot: { saves: [{ dc: null }], reference: "Inherited" } }]);
});

async function prepared() {
  const world = await setup();
  const { send, scope, sheet, read, player, createSpell } = world;
  const spell = await createSpell("Rune Ward");
  const { build, revisions } = await read();
  await send("put", sheet + "/build" + scope, { expectedRevision: revisions.build, build: { ...build, spellSources: [
    { id: "book", origin: { name: "Book" }, ability: "int", dcOverride: 17, spells: [
      { id: "copy", name: "Rune Ward", spellId: spell.id, level: 1, availability: "alwaysPrepared" }] },
  ] } }, player.token).expect(200);
  return { ...world, link: { candidateId: localEffectCandidate("spell", spell.id) } };
}

test("a character lists the homebrew of whoever runs it and what a GM shares, never another player's copy", async () => {
  const { gm, campaign, send, scope, create, suggest, pc, link } = await prepared();
  const friend = await createPlayer();
  await asToken(createHttpAgent().put(`/api/campaigns/${campaign.id}/members/${friend.user.id}`), gm.token).expect(200);
  const make = (name: string, token?: string) => create({ ...ward, name, sources: [link] }, token);
  const mine = await make("Mine");
  const theirs = await make("Theirs", friend.token);
  const draft = await make("GM draft", gm.token);
  const names = async (token?: string) => (await suggest(pc, token)).map(({ effect }) => effect.preset.name);
  expect(await names()).toEqual(["Mine"]);
  expect(await names(gm.token)).toEqual(["Mine"]);
  for (const { id } of [theirs, draft]) {
    await send("put", `/effects/${id}/share${scope}`, { revision: 1, campaign: true, characterIds: [] }).expect(200);
  }
  expect(await names()).toEqual(["Mine", "Theirs", "GM draft"]);
  expect(await names(gm.token)).toEqual(["Mine", "Theirs", "GM draft"]);
  expect((await suggest())[0].effect.id).toBe(mine.id);
});

test("a copy stands in for the effect it was made from until it no longer matches the character", async () => {
  const { gm, send, scope, suggest, pc, player, link } = await prepared();
  const id = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "ward", importRevision: "v1", preset: { ...ward, sources: [link] } }));
  const shown = async (token?: string) => (await suggest(pc, token)).map(({ effect }) => effect.preset.name);
  expect(await shown()).toEqual(["Ward"]);
  const copy = (await send("post", `/effects/${id}/duplicate${scope}`, { revision: 1, name: "My ward" }, player.token).expect(201)).body as LibraryEffect;
  expect(copy.basedOn).toEqual({ id, name: "Ward" });
  expect(await shown()).toEqual(["My ward"]);
  expect(await shown(gm.token)).toEqual(["My ward"]);
  // Pinning is a choice of its own, so the original comes back beside the copy.
  const pin = (choice: EffectChoice | null) => send("put", `/effects/${id}/preferences/${pc}${scope}`, { choice }, player.token).expect(204);
  await pin({ pinned: true });
  expect(await shown()).toEqual(["Ward", "My ward"]);
  await pin(null);
  await send("put", `/effects/${copy.id}${scope}`, { revision: 1, patch: { sources: null }, sourceProjection: sourceProjection(copy.preset) }, player.token).expect(200);
  expect(await shown()).toEqual(["Ward"]);
});

test("a renamed monster retains distinct authored abilities, requiring an exact binding and a unique live ability", async () => {
  const { createEntity, create, send, suggest, scope } = await setup();
  const action = { name: "Multiattack", description: "Cast.", actionType: "action" };
  const dryad = await createEntity("Dryad", { actions: [action], spellcasting: [
    { name: "Spellcasting", descriptions: ["Cast."], ability: "cha", saveDc: 14 },
  ] });
  const id = dryad.templateId;
  const attack = { candidateId: "2024|xmm|monster|dryad/action/multiattack", disambiguator: "first" };
  const casting = { candidateId: "2024|xmm|monster|dryad/spellcasting/spellcasting" };
  const install = (key: string, source: typeof casting, bindings: SourceBinding[]) =>
    withTransaction(dnd5ePool, db => upsertCatalogEffect(db, { importKey: key, importRevision: "one",
      preset: { ...ward, sources: [source] }, metadata: { sourceBindings: bindings } }));
  const binding = { kind: "entity", id } as const;
  const attackId = await install("attack", attack, [{ ...binding, ...attack }, { ...binding, ...attack, disambiguator: "second" }]);
  const castId = await install("cast", casting, [{ ...binding, ...casting }]);
  await install("missing", casting, []);
  await install("wrong", attack, [{ ...binding, ...attack, disambiguator: "second" }]);
  await install("duplicate", attack, [{ ...binding, ...attack }, { ...binding, ...attack }]);
  await send("put", `/entities/${id}`, { data: { name: "Ash Guardian" } }).expect(200);
  expect(await suggest(id)).toMatchObject([
    { effect: { id: attackId }, matchedSources: [attack], snapshot: { saves: [{ dc: null }] } },
    { effect: { id: castId }, matchedSources: [casting], snapshot: { saves: [{ dc: 14 }] } },
  ]);
  await send("put", `/entities/${id}`, { data: { actions: [action, action] } }).expect(200);
  expect(await suggest(id)).toMatchObject([{ effect: { id: castId } }]);
  const local = await create({ ...ward, sources: [{ candidateId: localEffectCandidate("entity", id) }] });
  expect(await suggest(id)).toMatchObject([{ effect: { id: castId } }, { effect: local, snapshot: { saves: [{ dc: 14 }] } }]);
  await send("put", `/entities/${id}`, { data: { spellcasting: [
    ...dryad.spellcasting ?? [], { name: "Innate", descriptions: ["Cast."], ability: "wis", saveDc: 13 },
  ] } }).expect(200);
  const innate = { candidateId: "2024|xmm|monster|dryad/spellcasting/innate" };
  await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "two-casters", importRevision: "one", preset: { ...ward, sources: [casting, innate] },
    metadata: { sourceBindings: [{ ...binding, ...casting }, { ...binding, ...innate }] },
  }));
  expect(await suggest(id)).toMatchObject([{ effect: { id: castId }, snapshot: { saves: [{ dc: 14 }] } }]);
  await send("put", `/entities/${id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  expect(await suggest(id)).toEqual([]);
});
