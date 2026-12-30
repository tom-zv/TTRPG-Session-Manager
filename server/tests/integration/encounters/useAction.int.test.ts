import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { buildSpellClassLookup, buildSpellListLookup } from "src/imports/5etools/convert/spell-converter.js";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { restorationCause, type UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { sheetIntent, sheetSpell, spellRecord, windRecord, creatureIntent, creature, crawler, TENTACLES } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { PARALYZING_TENTACLES, SECOND_WIND, SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { spellRecordText, optionRecordText } from "shared/domain/encounters/dnd5e/useAction/source.js";
import { bindPcUse } from "shared/domain/encounters/dnd5e/useAction/sheet.js";
import { creatureUseEntries } from "shared/domain/encounters/dnd5e/useAction/entries.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import type { RowDataPacket } from "mysql2/promise";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { upsertCatalogEffect } from "src/api/compendium/effects/effectService.js";
import { savePreset } from "src/api/compendium/effects/effectModel.js";
import { buildPack } from "src/imports/5etools/encounterEffects/spells.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { readPcCatalogOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { levelTo } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { held as monkBuild } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { readPcSheetRow, storePcBuild, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { spellDbToDomain } from "src/api/compendium/spells/spellTransformer.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { getCombatProfiles, readEntity } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { CAPTAIN, COPY, LIN, ORIN, reactionTable } from "../../fixtures/reactionTable.js";
import { damage, encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { emitWithAck, waitForEvent } from "../../support/socket.js";
import { asToken } from "../../support/http.js";

const spells = join(pinnedData, "spells/spells-xphb.json");
const monsters = join(pinnedData, "bestiary/bestiary-xmm.json");
const pinned = [spells, monsters, join(pinnedData, "class/class-fighter.json")].every(path => existsSync(path));

test.skipIf(!pinned)("the importers still produce each reviewed printing, including the corrected tentacles", async () => {
  const world = await pinnedWorld({ classFile: pinnedClasses(["fighter", "XPHB"]), throughLevel: 1 });
  expect(optionRecordText(await world.option("classFeature", "Second Wind", 1))).toBe(SECOND_WIND.text);
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const { monster } = JSON.parse(readFileSync(monsters, "utf8")) as { monster: { name: string }[] };
  const books = await import5eToolsSpells(spell.filter(entry => SPELL_DEFINITIONS.some(def => def.name === entry.name)));
  const bestiary = await import5eToolsEntities(monster.filter(entry => entry.name === PARALYZING_TENTACLES.creature));
  const viewer = { campaignId: null, isGm: true };
  const db = await dnd5ePool.getConnection();
  try {
    for (const def of SPELL_DEFINITIONS) {
      const id = books.results.find(entry => entry.name === def.name)?.spellId;
      if (!id) throw new Error("Missing imported " + def.name);
      const found = await fetchSpellById(db, id, viewer);
      if (!found) throw new Error("Cannot read " + def.name);
      expect(spellRecordText(spellDbToDomain(found.spell, found.tags, viewer))).toBe(def.text);
    }
    const block = await readEntity(db, bestiary.results[0].entityId!);
    expect(creatureUseEntries(dnd5eEntityDbToDomain(block!))).toContainEqual(expect.objectContaining({
      name: PARALYZING_TENTACLES.name, fingerprint: PARALYZING_TENTACLES.text,
    }));
  } finally { db.release(); }
});

const sword = { name: "Longsword", actionType: "action",
  description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage." };

// The converter expects upstream reference tags, while the sheet fixtures already hold rendered links.
const upstream = (text: string) => text.replace(/\{@rule ([^|]+)\|XPHB\|term\}/g, "{@variantrule $1|XPHB}");

async function healer() {
  const record = spellRecord("cure");
  const { results } = await import5eToolsSpells([{
    name: record.name, source: record.source, level: 1, school: "A", time: [{ number: 1, unit: "action" }],
    range: { type: "point", distance: { type: "touch" } }, components: { v: true, s: true }, duration: [{ type: "instant" }],
    entries: [upstream(record.description)], entriesHigherLevel: [{ type: "entries", name: "Using a Higher-Level Spell Slot", entries: [record.higherLevels!] }],
  }]);
  const spellId = results[0].spellId;
  if (!spellId) throw new Error("Spell import failed");
  return ({ build, revisions }: PcSheet) => ({ expectedRevision: revisions.build, build: { ...build,
    startingClassId: "cleric", levels: [{ level: 1, classId: "cleric", spells: [] }],
    classes: [{ id: "cleric", origin: { name: "Cleric" }, level: 1, hitDie: 8, spellcasting: "full" }],
    spellSources: [{ id: "cleric", origin: { name: "Cleric" }, classId: "cleric", ability: "wis",
      spells: [sheetSpell("cure", "cure", { spellId, magic: undefined })] }],
  } });
}

function cure(sheet: PcSheet, marked = false) {
  const spell = sheet.calculated.spells[0];
  return sheetIntent(sheet, { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
    { kind: "slot", poolId: "slot:1", marked }, { kind: "heal", total: 7 });
}

/** A level 5 Cleric with a wisdom of 10, so a save DC of 11 and two level 3 slots. */
async function blaster(keys: ("fireball" | "hands" | "bolt" | "bless" | "hold" | "ray")[] = ["fireball"]) {
  const { results } = await import5eToolsSpells(keys.map(key => {
    const record = spellRecord(key);
    return {
      name: record.name, source: record.source, level: record.level, school: "V", time: [{ number: 1, unit: "action" }],
      range: key === "bolt" ? { type: "line", distance: { type: "feet", amount: 100 } }
        : key === "hands" ? { type: "cone", distance: { type: "feet", amount: 15 } }
        : { type: "point", distance: { type: "feet", amount: parseInt(record.range, 10) } },
      components: { v: true, s: true },
      duration: record.concentration ? [{ type: "timed", duration: { type: "minute", amount: 1 }, concentration: true }] : [{ type: "instant" }],
      entries: record.description.split("\n\n").map(upstream),
      entriesHigherLevel: [{ type: "entries", name: "Using a Higher-Level Spell Slot", entries: [record.higherLevels!] }],
    };
  }));
  const known = keys.map(key => {
    const spellId = results.find(result => result.name === spellRecord(key).name)?.spellId;
    if (!spellId) throw new Error("Spell import failed: " + key);
    return sheetSpell(key, key, { spellId, magic: undefined });
  });
  return ({ build, revisions }: PcSheet) => ({ expectedRevision: revisions.build, build: { ...build,
    startingClassId: "cleric", levels: [1, 2, 3, 4, 5].map(level => ({ level, classId: "cleric", spells: [] })),
    classes: [{ id: "cleric", origin: { name: "Cleric" }, level: 5, hitDie: 8, spellcasting: "full" }],
    spellSources: [{ id: "cleric", origin: { name: "Cleric" }, classId: "cleric", ability: "wis",
      spells: known }],
  } });
}

async function table(character?: (sheet: PcSheet) => object, first = LIN, monster: object = {}) {
  const imported = await import5eToolsEntities([{ name: "Captain", source: "XMM", hp: { average: 30, formula: "4d8 + 12" },
    action: [{ name: sword.name, entries: [sword.description] }], ...monster }]);
  const captain = imported.results[0].entityId;
  if (!captain) throw new Error("Creature import failed");
  const t = await reactionTable({ character: character ?? await healer(), captain });
  if (first === LIN) await t.advance();
  const player = await t.join(t.mira);
  const { encounterId } = t;
  const { runId } = JSON.parse(await t.historyText(t.gm)) as EncounterHistory;
  const turn = turnToken(rosterState(await t.stored()), runId!)!;
  const profiles = await getCombatProfiles([t.lin, t.captain]);
  const copy = (instanceId: number) => ({ instanceId, templateId: [t.captain, t.lin, t.orin, t.lin][instanceId] });
  const draft = (intent: UseActionRequest["intent"], target = ORIN, actor = LIN): UseActionRequest => ({
    useId: crypto.randomUUID(), intent: { ...intent, turn, actor: copy(actor), targets: [copy(target)] },
    controllerRevision: profiles.find(profile => profile.id === copy(actor).templateId)!.controllerRevision,
  });
  const apply = async (values: UseActionRequest, client = player, baseVersion?: number, extra: DnD5eEncounterEvent[] = []) =>
    await emitWithAck(client.socket, "encounter:request", encounterRequest([{ type: "useAction", values }, ...extra],
      { encounterId, baseVersion: baseVersion ?? (await t.stored()).version }));
  const receipt = async ({ useId }: UseActionRequest, who = t.mira) =>
    (await asToken(t.http.get(`/api/dnd5e/encounters/${encounterId}/history/${runId}/uses/${useId}`), who.token).expect(200)).body as unknown;
  const entry = async (operationId: string, who = t.mira) => {
    const row = (await t.entries(who, { mine: 0, undone: "show" })).find(item => item.operationId === operationId);
    if (!row) throw new Error("Missing Activity entry");
    return row;
  };
  const reverse = async (operationId: string, gm = false) => {
    const { correction } = await entry(operationId, gm ? t.gm : t.mira);
    if (!correction?.ok) throw new Error(JSON.stringify(correction));
    expect(await t.correct(gm ? t.table : player, correction.preview)).toEqual({ success: true });
  };
  const hp = async (target: number) => (await t.stored()).entityStates.find(row => row.instanceId === target)!.currentHp;
  const slots = async () => (await t.sheet()).calculated.pools.find(pool => pool.id === "slot:1")!.current;
  const spend = async (amount: number) => {
    const command = { kind: "spendPool", poolId: "slot:1", amount } as const;
    await t.command(command);
  };
  /** The GM's review of one area spell: who failed, who passed, and the defenses they were shown. */
  const blast = async (damage: number, marks: [target: number, mark: "pass" | "fail"][], { level = 3, marked = false } = {}): Promise<UseActionRequest> => {
    const sheet = await t.sheet();
    const [spell] = sheet.calculated.spells;
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
      { kind: "slot", poolId: `slot:${level}`, marked }, { kind: "save", damage, marks: marks.map(([instanceId, mark]) => ({ instanceId, mark })) });
    const request = draft(intent);
    return { ...request, intent: { ...request.intent, targets: marks.map(([id]) => copy(id)) }, saveDc: 11,
      saveDefenses: marks.map(([targetId]) => ({ status: "known", targetId, defenses: [] })) };
  };
  const third = async () => (await t.sheet()).calculated.pools.find(pool => pool.id === "slot:3")!.current;
  return { ...t, player, copy, draft, apply, receipt, entry, reverse, hp, slots, spend, blast, third };
}

test("a capped heal, its slot and its private receipt survive reload, retry, Undo and Redo together", async () => {
  const t = await table();
  await t.send(damage(ORIN, 3));
  const before = await t.hp(ORIN), version = (await t.stored()).version;
  const use = t.draft(cure(await t.sheet()));
  expect(await t.receipt(use)).toEqual({ saved: false });
  expect(await t.apply(use)).toEqual({ success: true });
  const operation = t.player.operations.at(-1)!;
  const { operationId } = operation;
  expect(operation.appliedEvents).toEqual([{ type: "heal", values: {
    targetId: ORIN, source: { kind: "combatant", instanceId: LIN }, amount: 7,
  } }]);
  expect(await t.hp(ORIN)).toBe(before + 3);
  expect(await t.slots()).toBe(1);
  const saved = { saved: true, operationId, version: version + 1, isEffective: true };
  expect(await t.receipt(use)).toEqual(saved);
  expect(await t.receipt(use, t.sam)).toEqual({ saved: false });
  expect(await t.receipt(use, t.gm)).toEqual({ saved: false });
  const broadcasts = t.player.operations.length;
  encounterEngineManager.discardEngine(t.encounterId);
  expect(await t.apply(use, t.player, version)).toEqual({ success: true, recovered: true });
  expect(await t.apply({ ...use, intent: { ...use.intent, targets: [use.intent.actor] } })).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(t.player.operations).toHaveLength(broadcasts);
  expect((await t.stored()).version).toBe(version + 1);
  expect((await t.entry(operationId)).summary).toContain("Cure Wounds");
  await t.reverse(operationId);
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.slots()).toBe(2);
  expect(await t.receipt(use)).toEqual({ ...saved, isEffective: false });
  expect(await t.apply(use)).toEqual({ success: true, recovered: true });
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.slots()).toBe(2);
  await t.reverse(operationId);
  expect(await t.hp(ORIN)).toBe(before + 3);
  expect(await t.slots()).toBe(1);
});

test("an unrelated sheet change survives the cast and its correction", async () => {
  const t = await table();
  await t.send(damage(ORIN, 9));
  const use = t.draft(cure(await t.sheet()));
  const inspiration = { kind: "setInspiration", inspired: true } as const;
  await t.command(inspiration);
  expect(await t.apply(use)).toEqual({ success: true });
  expect((await t.sheet()).play.inspired).toBe(true);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect((await t.sheet()).play.inspired).toBe(true);
  expect(await t.slots()).toBe(2);
});

test("an earlier mark is trusted at zero and never restored, even on a full-HP target", async () => {
  const t = await table();
  await t.spend(2);
  const use = t.draft(cure(await t.sheet(), true));
  const before = await t.rawPlay();
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  expect((await t.entry(operationId)).summary).toContain("Already marked");
  await t.reverse(operationId);
  await t.reverse(operationId);
  expect(await t.rawPlay()).toEqual(before);
  expect(await t.slots()).toBe(0);
});

test("a failed append, a second copy, another controller and a depleted slot cannot deliver a heal", async () => {
  const t = await table();
  await t.send(damage(ORIN, 8));
  const before = await t.stored(), sheet = await t.rawPlay(), use = t.draft(cure(await t.sheet()));
  expect(await t.apply(use, await t.join(t.sam))).toMatchObject({ success: false });
  expect(await t.apply({ ...use, intent: { ...use.intent, actor: t.copy(COPY) } })).toMatchObject({ success: false });
  expect(await t.apply({ ...use, controllerRevision: use.controllerRevision + 1 })).toMatchObject({ success: false });
  expect(await t.apply(use, t.player, before.version, [damage(ORIN, 2)])).toMatchObject({ success: false });
  const failure = vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("append failed"));
  try {
    expect(await t.apply(use)).toEqual({ success: false, error: "append failed" });
  } finally { failure.mockRestore(); }
  expect(await t.rawPlay()).toEqual(sheet);
  expect(await t.receipt(use)).toEqual({ saved: false });
  await t.spend(2);
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
});

test("Cure Wounds cannot revive a character with three failed saves on the board", async () => {
  const t = await table();
  await t.send(damage(ORIN, await t.hp(ORIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 3 } });
  const before = await t.stored();
  expect(before.entityStates[ORIN]).toMatchObject({ currentHp: 0, deathSaveFailures: 3, inGrave: false });
  expect(await t.apply(t.draft(cure(await t.sheet())))).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.slots()).toBe(2);
});

test("a later slot use blocks the whole correction", async () => {
  const t = await table();
  await t.send(damage(ORIN, 8));
  expect(await t.apply(t.draft(cure(await t.sheet())))).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  await t.spend(1);
  expect((await t.entry(operationId)).correction).toEqual({ ok: false, reason: "resource" });
  const rewind = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${operationId}/rewind-preview`), t.gm.token)
    .query({ kind: "rewind" }).expect(200);
  expect(rewind.body).toMatchObject({ ok: false, reason: "resource" });
  expect(await t.slots()).toBe(0);
});

test("only a visible ally qualifies, and Activity keeps status-only HP private", async () => {
  const t = await table();
  const use = t.draft(cure(await t.sheet()), CAPTAIN);
  expect(await t.apply(use)).toMatchObject({ success: false });
  await t.send({ type: "roster", values: { expectedVersion: (await t.stored()).version,
    command: { type: "edit", instanceId: CAPTAIN, affiliation: "ally" } } });
  await t.send(damage(CAPTAIN, 2));
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const entry = await t.entry(operationId);
  expect(entry.results).toEqual([]);
  expect(entry.summary).not.toContain("7");
  expect((await t.entry(operationId, t.gm)).results).toHaveLength(1);
});

test("a GM's printed hit applies once and a miss still has its own reversible Activity row", async () => {
  const t = await table(undefined, CAPTAIN);
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const before = await t.hp(ORIN);
  const attack = (grade: "hit" | "miss") => t.draft(creatureIntent(block, { kind: "attack", grade,
    ...(grade === "hit" && { damage: { by: "rolled", totals: [7] } }) }, []), ORIN, CAPTAIN);
  const hit = { ...attack("hit"), defenses: { status: "known" as const, targetId: ORIN, defenses: [] } };
  expect(await t.apply(hit)).toMatchObject({ success: false });
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await t.hp(ORIN)).toBe(before - 7);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.apply(attack("miss"), t.table)).toEqual({ success: true });
  const miss = t.table.operations.at(-1)!;
  expect(miss.appliedEvents).toEqual([]);
  expect((await t.entry(miss.operationId, t.gm)).summary).toContain("Miss");
  await t.reverse(miss.operationId, true);
  expect(await t.hp(ORIN)).toBe(before);
});

/** Lin holds a paid Hunter's Mark on Orin, and the Captain has the turn. */
async function markedOrin() {
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(entry => entry.name === "Hunter's Mark"));
  const heals = await healer();
  const t = await table(sheet => {
    const { build, expectedRevision } = heals(sheet);
    const [source] = build.spellSources;
    return { expectedRevision, build: { ...build, spellSources: [{ ...source,
      spells: [...source.spells, { id: "mark", name: "Hunter's Mark", level: 1, spellId, availability: "alwaysPrepared" }] }] } };
  }, CAPTAIN);
  const send = async (event: DnD5eEncounterEvent) => await emitWithAck(t.player.socket, "encounter:request",
    encounterRequest([event], { encounterId: t.encounterId, baseVersion: (await t.stored()).version }));
  const applications = async () => (await t.stored()).effects!.applications;
  expect(await send({ type: "useMark", values: { targetId: LIN, quarryId: ORIN, command: { kind: "cast", sourceId: "cleric" as never,
    spellId: "mark" as never, payment: { kind: "slot", poolId: "slot:1" as never }, expected: (await t.sheet()).revisions } } })).toEqual({ success: true });
  return { t, send, applications };
}

test.skipIf(!pinned)("only an applied hit through Use that drops the quarry lets its mark move, and Undo takes that back", async () => {
  const { applications, send, t } = await markedOrin();
  const [{ id: applicationId }] = await applications();
  const left = await t.slots();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const drops = async () => (await t.stored()).effects!.markDrops ?? [];
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const attack = (grade: "hit" | "miss") => t.draft(creatureIntent(block, { kind: "attack", grade,
    ...(grade === "hit" && { damage: { by: "rolled", totals: [7] } }) }, []), ORIN, CAPTAIN);
  const hit = { ...attack("hit"), defenses: { status: "known" as const, targetId: ORIN, defenses: [] } };
  expect(await t.apply(attack("miss"), t.table)).toEqual({ success: true });
  expect(await drops()).toEqual([]);

  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect([await t.hp(ORIN), await drops()]).toMatchObject([0, [{ id: applicationId }]]);
  await t.reverse(operationId, true);
  expect([await t.hp(ORIN), await drops()]).toEqual([5, []]);
  // The receipt of that hit is answered, not applied a second time.
  expect(await t.apply(hit, t.table)).toEqual({ success: true, recovered: true });
  expect([await t.hp(ORIN), await drops()]).toEqual([5, []]);
  const move = { type: "moveMark", values: { targetId: LIN, applicationId, quarryId: CAPTAIN } } as const;
  await t.advance();
  expect(await send(move)).toMatchObject({ success: false });

  await t.send({ type: "damage", values: { targetId: ORIN, source: { kind: "unknown" }, amount: 5 } });
  expect(await send(move)).toEqual({ success: true });
  expect(await applications()).toMatchObject([{ id: applicationId, recipients: [{ instanceId: CAPTAIN }] }]);
  expect([await drops(), await t.slots()]).toEqual([[], left]);
});

test.skipIf(!pinned)("a reviewed hit and a reviewed spell's own effect end a live Hunter's Mark, and their Undo restores it", async () => {
  const { applications, send, t } = await markedOrin();
  const marks = await applications();
  expect(marks).toMatchObject([{ cast: { name: "huntersMark" }, recipients: [{ instanceId: ORIN }] }]);
  const left = await t.slots();

  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const hit = { ...t.draft(creatureIntent(block, { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } }, []), LIN, CAPTAIN),
    defenses: { status: "known" as const, targetId: LIN, defenses: [] } };
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await applications()).toEqual([]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect([await applications(), await t.slots()]).toEqual([marks, left]);

  // Hold Person is reviewed but still applied with the effect tool.
  const held = heldConcentration((await t.stored()).effects!, LIN);
  expect(await send({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "Hold Person", concentration: true },
    concentration: "replace", replaces: held, targets: [{ instanceId: ORIN }] } })).toEqual({ success: true });
  expect(await applications()).toMatchObject([{ snapshot: { name: "Hold Person" } }]);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await applications(), await t.slots()]).toEqual([marks, left]);
});

test("Second Wind uses the bound Fighter's own counter and HP in a single correction", async () => {
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: "fighter.json", data: {
      class: [{ name: "Fighter", source: "XPHB", hd: { number: 1, faces: 10 }, classFeatures: ["Second Wind|Fighter|XPHB|1"],
        classTableGroups: [{ colLabels: ["Second Wind"], rows: Array.from({ length: 20 }, () => [2]) }] }],
      classFeature: [{ name: "Second Wind", className: "Fighter", classSource: "XPHB", source: "XPHB", level: 1,
        entries: windRecord().sections.map(section => upstream(section.text)) }],
    } }],
    races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter());
  const result = await import5eToolsPcCatalog(plan, { revision: "printed", mode: "upsert", continueOnError: false });
  expect(result.failed).toEqual([]);
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.pc_catalog_options WHERE name = 'Fighter' AND kind = 'class'");
  const fighter = await readPcCatalogOption({ optionId: Number(rows[0].id), includeHidden: true, campaignId: null });
  const t = await table(sheet => levelTo(sheet, fighter!, 1));
  await t.send(damage(LIN, 6));
  const sheet = await t.sheet();
  const feature = sheet.build.features.find(entry => entry.name === "Second Wind")!;
  const poolId = feature.poolIds![0];
  const left = async () => (await t.sheet()).calculated.pools.find(pool => pool.id === poolId)!.current;
  const intent = sheetIntent(sheet, { kind: "pcFeature", featureId: feature.id },
    { kind: "pool", poolId, marked: false }, { kind: "heal", total: 5 });
  const before = await t.hp(LIN);
  expect(await t.apply(t.draft(intent, ORIN))).toMatchObject({ success: false });
  expect(await t.apply(t.draft(intent, LIN))).toEqual({ success: true });
  expect(await t.hp(LIN)).toBe(before + 5);
  expect(await left()).toBe(1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect(await t.hp(LIN)).toBe(before);
  expect(await left()).toBe(2);
});

test("a Fireball that catches its own caster is one credited action, and Undo and Redo move all of it", async () => {
  const t = await table(await blaster());
  const row = await readPcSheetRow(dnd5ePool, t.lin), { build, play } = await t.sheet();
  const call = { at: 1, kind: "beast", choice: 0, rank: 2, attack: 5, dc: 13, modifier: 3, proficiency: 3 } as const;
  const revision = row.playRevision + 1;
  await storePcPlay(dnd5ePool, t.lin, { ...play, druid: { classId: build.classes[0].id, known: [], call } }, { play: revision, carry: row.carryRevision });
  const checks = async () => (await readPcSheetRow(dnd5ePool, t.lin)).play?.druid?.call?.concentrationSaves;
  const standing = async () => [await t.hp(CAPTAIN), await t.hp(LIN), await t.hp(ORIN), await t.third(), await checks()];
  const before = await standing();
  expect(before).toEqual([30, 20, 20, 2, undefined]);
  const version = (await t.stored()).version;

  const use = await t.blast(25, [[LIN, "pass"], [CAPTAIN, "fail"], [ORIN, "fail"]]);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  // The paid sheet still meets the hit on its own character: the concentration save is asked for.
  const after = [5, 8, 0, 1, [10]];
  expect(await standing()).toEqual(after);
  expect((await t.stored()).version).toBe(version + 1);
  const { operationId } = t.table.operations.at(-1)!;
  const entry = await t.entry(operationId, t.gm);
  expect(entry.summary).toContain("Fireball · level 3 slot");
  expect(entry.results.map(({ instanceId, event }) => [instanceId, event?.sourceInstanceId, event?.rawAmount]))
    .toEqual([[LIN, LIN, 12], [CAPTAIN, LIN, 25], [ORIN, LIN, 25]]);
  expect(await t.apply(use, t.table)).toEqual({ success: true, recovered: true });

  await t.reverse(operationId, true);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
});

test.each([
  ["bolt", 7], ["hands", 14],
] as const)("%s checks each defense and applies lightning resistance only to lightning", async (key, hpLost) => {
  const t = await table(await blaster([key]), LIN, { resist: ["lightning"] });
  const use = await t.blast(29, [[CAPTAIN, "pass"], [ORIN, "fail"]]);
  const [captain, orin] = use.saveDefenses!;
  captain.defenses.push({ kind: "resistance", damageType: "lightning" });
  expect(await t.apply({ ...use, saveDefenses: undefined }, t.table)).toMatchObject({ success: false });
  expect(await t.apply({ ...use, saveDefenses: [orin, captain] }, t.table)).toMatchObject({ success: false });
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([30, 2]);
  expect(await t.apply({ ...use, saveDefenses: [captain, orin] }, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.third()]).toEqual([30 - hpLost, 0, 1]);
});

test("everyone saving still spends the slot, and a slot marked earlier stays as it was", async () => {
  const t = await table(await blaster());
  expect(await t.apply(await t.blast(17, [[CAPTAIN, "pass"], [ORIN, "pass"]]), t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.third()]).toEqual([22, 12, 1]);
  await t.command({ kind: "spendPool", poolId: "slot:3", amount: 1 } as Parameters<typeof t.command>[0]);
  expect(await t.apply(await t.blast(10, [[CAPTAIN, "fail"]]), t.table)).toMatchObject({ success: false });
  expect(await t.apply(await t.blast(10, [[CAPTAIN, "fail"]], { marked: true }), t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([12, 0]);
  await t.reverse(operationId, true);
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([22, 0]);
});

test("an immune target takes nothing, and the spent slot still comes back with Undo", async () => {
  const t = await table(await blaster(), LIN, { immune: ["fire"] });
  const use = await t.blast(30, [[CAPTAIN, "fail"]]);
  // The GM was shown a creature without defenses.
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(await t.third()).toBe(2);
  use.saveDefenses = [{ status: "known", targetId: CAPTAIN, defenses: [{ kind: "immunity", damageType: "fire" }] }];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([30, 1]);
  await t.reverse(operationId, true);
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([30, 2]);
  await t.reverse(operationId, true);
  expect(await t.third()).toBe(1);
});

test("a player, another DC, a missing answer, a wrong total and an Evasion leave the board and the slot alone", async () => {
  const t = await table(await blaster(), LIN, { trait: [{ name: "Evasion", entries: [
    "If the captain is subjected to an effect that allows it to make a Dexterity saving throw to take only half damage, the captain instead takes no damage if it succeeds on the save and only half damage if it fails.",
  ] }] });
  const before = await t.stored(), sheet = await t.rawPlay();
  const good = await t.blast(20, [[ORIN, "fail"], [LIN, "pass"]]);
  const [first] = good.saveDefenses!;
  const refused = async (use: UseActionRequest, client = t.table) => expect(await t.apply(use, client)).toMatchObject({ success: false });
  await refused(good, t.player);
  await refused({ ...good, proposalRevision: 1 }, t.player);
  await refused({ ...good, saveDc: 12 });
  await refused({ ...good, saveDefenses: [first] });
  await refused({ ...good, saveDefenses: [...good.saveDefenses!].reverse() });
  await refused(await t.blast(49, [[ORIN, "fail"]]));
  await refused({ ...good, intent: { ...good.intent, rolls: { kind: "save", damage: 20, marks: [{ instanceId: ORIN, mark: "fail" }] } } });
  await refused({ ...good, intent: { ...good.intent, actor: t.copy(COPY) } });
  await refused(await t.blast(20, [[CAPTAIN, "pass"]]));
  expect(await t.stored()).toEqual(before);
  expect(await t.rawPlay()).toEqual(sheet);
  expect(await t.apply(good, t.table)).toEqual({ success: true });
});

async function magicTable(monster: object = {}) {
  const t = await table(await blaster(["bless", "hold", "ray"]), LIN, { type: "humanoid", ...monster });
  const cast = async (key: "bless" | "hold" | "ray", level: number, targets: number[], rolls: UseActionRequest["intent"]["rolls"]) => {
    const sheet = await t.sheet();
    const spell = sheet.calculated.spells.find(row => row.id === key)!;
    const request = t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
      { kind: "slot", poolId: `slot:${level}`, marked: false }, rolls));
    request.intent.targets = targets.map(t.copy);
    if (key === "hold") request.saveDc = spell.dc;
    return request;
  };
  const bless = () => cast("bless", 1, [LIN, ORIN], { kind: "buff" });
  const hold = (marks: [number, "pass" | "fail"][]) => cast("hold", 3, marks.map(([id]) => id), {
    kind: "save", marks: marks.map(([instanceId, mark]) => ({ instanceId, mark })),
  });
  const ray = async (targetId = CAPTAIN, total = 9): Promise<UseActionRequest> => {
    const request = await cast("ray", 1, [targetId], { kind: "attack", grade: total > 16 ? "critical" : "hit",
      damage: { by: "rolled", totals: [total] } });
    return { ...request, defenses: { status: "known", targetId, defenses: [] } };
  };
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  return { ...t, bless, hold, ray, apps };
}

test("Bless applies directly. A reviewed Hold Person ends that exact concentration even when everybody saves", async () => {
  const t = await magicTable();
  const bless = await t.bless();
  expect(await t.apply(bless)).toEqual({ success: true });
  expect(await t.slots()).toBe(3);
  const [ward] = await t.apps();
  expect(ward.recipients.map(r => r.instanceId)).toEqual([LIN, ORIN]);
  const use = await t.hold([[CAPTAIN, "pass"], [ORIN, "pass"]]);
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(await t.third()).toBe(2);
  expect(await t.apps()).toEqual([ward]);
  use.intent.replaces = heldConcentration((await t.stored()).effects!, LIN);
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision,
    intent: { ...intent, targets: [t.copy(CAPTAIN)], rolls: { kind: "save", marks: [] } } }).expect(200);
  expect(await t.apps()).toEqual([ward]);
  expect(await t.apply({ ...use, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  expect(await t.apps()).toEqual([]);
  expect(await t.third()).toBe(1);
  const operation = t.table.operations.at(-1)!.operationId;
  await t.reverse(operation, true);
  expect(await t.third()).toBe(2);
  expect(await t.apps()).toEqual([ward]);
  await t.reverse(operation, true);
  expect(await t.apps()).toEqual([]);
  expect(await t.third()).toBe(1);
});

test("only the failed Humanoid is held and its successful repeat save ends the effect", async () => {
  const t = await magicTable();
  const use = await t.hold([[CAPTAIN, "pass"], [ORIN, "fail"]]);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect((await t.apps())[0].recipients.map(r => r.instanceId)).toEqual([ORIN]);
  await t.advance();
  const board = await t.stored();
  const due = pendingForTurn(rosterState(board));
  expect(due).toMatchObject([{ instanceId: ORIN, reason: "repeat" }]);
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([t.orin]);
  const { values } = turnRequest(board, use.intent.turn.runId, [{ controllerUserIds, controllerRevision }]);
  await t.send({ type: "advanceTurn", values: { ...values, pendingIds: [String(due[0].id)],
    resolutions: [{ pendingId: due[0].id, revision: due[0].revision, outcome: "success" }] } });
  expect(await t.apps()).toEqual([]);
  expect(await t.third()).toBe(1);
});

test("a known Beast cannot be included even by the GM", async () => {
  const t = await magicTable({ type: "beast" });
  expect(await t.apply(await t.hold([[CAPTAIN, "fail"]]), t.table)).toMatchObject({ success: false });
  expect(await t.third()).toBe(2);
  expect(await t.apps()).toEqual([]);
});

test("Ray of Sickness can poison even when its damage is prevented, until the end of the caster's next turn", async () => {
  const t = await magicTable({ immune: ["poison"] });
  const ray = await t.ray();
  ray.defenses!.defenses = [{ kind: "immunity", damageType: "poison" }];
  expect(await t.apply(ray, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(30);
  expect(await t.slots()).toBe(3);
  for (let i = 0; i < 4; ++i) await t.advance();
  expect(await t.apps()).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test("immunity to Poisoned suppresses only the condition. A miss still uses the chosen spell slot", async () => {
  const t = await magicTable({ conditionImmune: ["poisoned"] });
  expect(await t.apply(await t.ray(), t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(21);
  expect(await t.apps()).toEqual([]);
  const miss = await t.ray();
  delete miss.defenses;
  miss.intent.rolls = { kind: "attack", grade: "miss" };
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  expect(await t.slots()).toBe(2);
  expect(await t.hp(CAPTAIN)).toBe(21);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.slots()).toBe(3);
});

test.each(["auto", "manual"] as const)("a lethal Ray follows %s grave transfer before adding Poisoned", async zeroHpTransfer => {
  const t = await magicTable();
  if (zeroHpTransfer === "auto") {
    await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer } } } });
  }
  expect(await t.apply(await t.ray(CAPTAIN, 32), t.table)).toEqual({ success: true });
  const buried = zeroHpTransfer === "auto";
  expect((await t.stored()).entityStates[CAPTAIN]).toMatchObject({ currentHp: 0, inGrave: buried });
  expect((await t.apps()).flatMap(app => app.recipients.map(row => row.instanceId))).toEqual(buried ? [] : [CAPTAIN]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect((await t.stored()).entityStates[CAPTAIN]).toMatchObject({ currentHp: 30, inGrave: false });
  expect(await t.apps()).toEqual([]);
  expect(await t.slots()).toBe(4);
});

test("a caster hit by their own Ray takes one hit and keeps both the condition and the concentration check", async () => {
  const t = await magicTable();
  expect(await t.apply(await t.bless())).toEqual({ success: true });
  const hp = await t.hp(LIN);
  expect(await t.apply(await t.ray(LIN), t.table)).toEqual({ success: true });
  expect(await t.hp(LIN)).toBe(hp - 9);
  expect(await t.apps()).toHaveLength(2);
  expect((await t.stored()).effects?.pending).toMatchObject([{ reason: "concentration", instanceId: LIN }]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.apps()).toHaveLength(1);
  expect(await t.hp(LIN)).toBe(hp);
  expect(await t.slots()).toBe(3);
  expect((await t.stored()).effects?.pending).toEqual([]);
});

test("a preset edit cannot rewrite a recorded hit or silently change the next one", async () => {
  const t = await magicTable();
  const { preset } = buildPack([]).effects.find(entry => entry.key === "ray-of-sickness")!;
  const id = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "core/spells/ray-of-sickness", importRevision: "test", preset,
  }));
  expect(await t.apply(await t.ray(), t.table)).toEqual({ success: true });
  const [original] = await t.apps();
  expect(original.preset?.id).toBe(id);
  const operation = t.table.operations.at(-1)!.operationId;
  await t.reverse(operation, true);
  await withTransaction(dnd5ePool, db => savePreset(db, id, { ...preset, conditions: [{ name: "frightened" }] }, true));
  await t.reverse(operation, true);
  expect(await t.apps()).toEqual([original]);
  expect(await t.hp(CAPTAIN)).toBe(21);
  expect(await t.apply(await t.ray(), t.table)).toMatchObject({ success: false });
  expect(await t.hp(CAPTAIN)).toBe(21);
  expect(await t.slots()).toBe(3);
});

test("Paralyzing Tentacles checks Constitution and binds the paralysis to the poison", async () => {
  const t = await table(undefined, CAPTAIN, { name: "Carrion Crawler", action: [{ name: "Paralyzing Tentacles", entries: [TENTACLES] }] });
  const request = t.draft(creatureIntent(crawler(TENTACLES, { templateId: t.captain }), {
    kind: "save", marks: [{ instanceId: LIN, mark: "fail" }],
  }, []), LIN, CAPTAIN);
  expect(await t.apply({ ...request, saveDc: 12 }, t.table)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{
    source: CAPTAIN, recipients: [{ instanceId: LIN }], snapshot: {
      conditions: [{ name: "poisoned" }, { name: "paralyzed" }], saves: [{ ability: "con" }],
    },
  }]);
});

test("Bless replaces the caster's hold on a hidden recipient without granting access to that target", async () => {
  const t = await magicTable();
  expect(await t.apply(await t.hold([[CAPTAIN, "fail"]]), t.table)).toEqual({ success: true });
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const next = await t.bless();
  next.intent.replaces = heldConcentration((await t.stored()).effects!, LIN);
  const privateTarget = { ...next, intent: { ...next.intent, targets: [t.copy(CAPTAIN)] } };
  expect(await t.apply(privateTarget)).toMatchObject({ success: false });
  expect(await t.apply(next)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ snapshot: { name: "Bless" }, recipients: [{ instanceId: LIN }, { instanceId: ORIN }] }]);
  expect(await t.slots()).toBe(3);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.apps()).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }] }]);
  expect(await t.slots()).toBe(4);
});

test("a worn immunity to Poisoned blocks both parts of Tentacles, preserving concentration", async () => {
  const t = await table(undefined, CAPTAIN, { name: "Carrion Crawler", action: [{ name: "Paralyzing Tentacles", entries: [TENTACLES] }] });
  const name = "Ward against poison";
  const { item } = (await asToken(t.http.post("/api/dnd5e/items"), t.gm.token)
    .send({ name, source: "HB", category: "wondrous item", rarity: "uncommon", requiresAttunement: false,
      aliases: [], details: { effects: [{ kind: "defense", mode: "conditionImmune", value: "poisoned" }] },
      placement: { campaignIds: null, hidden: false } }).expect(201)).body as { item: { id: number } };
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory?campaignId=${t.campaign.id}`), t.mira.token)
    .send({ items: [{ name, quantity: 1, itemId: item.id, equipped: true }] }).expect(200);
  expect((await t.sheet()).calculated.defenses.conditionImmune.map(row => row.value)).toContain("poisoned");
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const request = t.draft(creatureIntent(crawler(TENTACLES, { templateId: t.captain }), {
    kind: "save", marks: [{ instanceId: LIN, mark: "fail" }],
  }, []), LIN, CAPTAIN);
  expect(await t.apply({ ...request, saveDc: 12 }, t.table)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ source: LIN, snapshot: { name: "Ward" } }]);
});

/** A Cleric of this level with a wisdom of 10, holding the pinned printing of one spell. */
async function pinnedCaster(name: string, level: number) {
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string; level: number }[] };
  const record = spell.find(entry => entry.name === name)!;
  const { results: [{ spellId }] } = await import5eToolsSpells([record]);
  if (!spellId) throw new Error("Spell import failed: " + name);
  return ({ build, revisions }: PcSheet) => ({ expectedRevision: revisions.build, build: { ...build,
    startingClassId: "cleric", levels: Array.from({ length: level }, (_, index) => ({ level: index + 1, classId: "cleric", spells: [] })),
    classes: [{ id: "cleric", origin: { name: "Cleric" }, level, hitDie: 8, spellcasting: "full" }],
    spellSources: [{ id: "cleric", origin: { name: "Cleric" }, classId: "cleric", ability: "wis",
      spells: [{ id: "pinned", name, source: "XPHB", level: record.level, spellId, availability: "alwaysPrepared" }] }],
  } });
}

function pinnedIntent(spell: PcSheet["calculated"]["spells"][number], slot: number, rolls: UseActionRequest["intent"]["rolls"]) {
  const definition = SPELL_DEFINITIONS.find(entry => entry.name === spell.name)!;
  return {
    version: 1, definition: { key: definition.key, revision: definition.revision }, fingerprint: definition.text,
    source: { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
    payment: slot === 0 ? { kind: "none" } : { kind: "slot", poolId: `slot:${slot}` as PcPoolId, marked: false }, rolls,
  } as UseActionRequest["intent"];
}

async function pinnedCast(name: string, level: number, monster: object = {}) {
  const t = await table(await pinnedCaster(name, level), LIN, monster);
  const cast = async (slot: number, targets: number[], rolls: UseActionRequest["intent"]["rolls"]): Promise<UseActionRequest> => {
    const [spell] = (await t.sheet()).calculated.spells;
    const request = t.draft(pinnedIntent(spell, slot, rolls));
    request.intent.targets = targets.map(t.copy);
    return rolls.kind === "save" ? { ...request, saveDc: spell.dc } : request;
  };
  const left = async (slot: number) => (await t.sheet()).calculated.pools.find(pool => pool.id === `slot:${slot}`)!.current;
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  /** A concentration the caster already holds on the board. */
  const ward = async () => {
    await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
      preset: { name: "Ward", concentration: true } } });
    return { held: heldConcentration((await t.stored()).effects!, LIN), apps: await apps() };
  };
  return { ...t, cast, left, apps, ward };
}

const marks = (...entries: [number, "pass" | "fail"][]): UseActionRequest["intent"]["rolls"] =>
  ({ kind: "save", marks: entries.map(([instanceId, mark]) => ({ instanceId, mark })) });

async function classCantrip(className: "Cleric" | "Wizard", name: string, rolls: UseActionRequest["intent"]["rolls"]) {
  const world = await pinnedWorld({ classFile: pinnedClasses([className.toLowerCase(), "XPHB"]), throughLevel: 1 });
  const owner = await world.option("class", className);
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const lookup: unknown = JSON.parse(readFileSync(join(pinnedData, "generated/gendata-spell-source-lookup.json"), "utf8"));
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(row => row.name === name), {
    classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup),
  });
  const t = await table(sheet => {
    const plan = levelTo(sheet, owner, 1);
    const { id } = plan.build.classes[0];
    plan.build.classes[0].origin = pcBuildOrigin(owner);
    if (className === "Wizard") plan.build.classes[0].hitDie = 6;
    return { ...plan, build: { ...plan.build, levels: [{ level: 1, classId: id, spells: [spellId] }],
      spellSources: [{ id: "list", origin: pcCatalogOrigin(owner), classId: id,
        spells: [{ id: "pinned", name, spellId, level: 0, availability: "learned" }] }] } };
  });
  const sheet = await t.sheet();
  const [grant] = sheet.calculated.spells;
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id }, { kind: "none" }, rolls);
  const cast = (target = ORIN) => t.draft(intent, target);
  return { ...t, cast };
}

function stabilizer() {
  return classCantrip("Cleric", "Spare the Dying", { kind: "stabilize" });
}

test.skipIf(!pinned)("Blade Ward replaces the player's concentration only on self and Undo restores the previous recipients", async () => {
  const t = await classCantrip("Wizard", "Blade Ward", { kind: "buff" });
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const before = (await t.stored()).effects!;
  const slots = await t.slots();
  const use = t.cast(LIN);
  expect(await t.apply(use)).toMatchObject({ success: false });
  use.intent.replaces = heldConcentration(before, LIN);
  expect(await t.apply({ ...use, intent: { ...use.intent, targets: [t.copy(ORIN)] } })).toMatchObject({ success: false });
  expect((await t.stored()).effects).toEqual(before);

  expect(await t.apply(use)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ source: LIN, cast: { name: "bladeWard" }, recipients: [{ instanceId: LIN }],
    snapshot: { name: "Blade Ward", concentration: true, duration: { kind: "rounds", count: 10 } } }]);
  expect(await t.slots()).toBe(slots);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect((await t.stored()).effects?.applications).toEqual(before.applications);
});

test.skipIf(!pinned)("a pending Blade Ward concentration check blocks a printed attack until the GM rules", async () => {
  const t = await classCantrip("Wizard", "Blade Ward", { kind: "buff" });
  expect(await t.apply(t.cast(LIN))).toEqual({ success: true });
  for (let i = 0; i < 3; ++i) await t.advance();
  await t.send(damage(LIN, 1));
  const before = await t.stored();
  const [check] = before.effects!.pending;
  expect(check).toMatchObject({ reason: "concentration", instanceId: LIN });
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const rolls = { kind: "attack", grade: "miss", bladeWard: before.effects!.applications[0].id } as const;
  const miss = t.draft(creatureIntent(block, rolls, []), LIN, CAPTAIN);
  miss.intent.turn = turnToken(rosterState(before), miss.intent.turn.runId)!;
  expect(await t.apply(miss, t.table)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  await t.send({ type: "effect", values: { type: "resolve", pendingId: check.id, revision: check.revision, outcome: "success" } });
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ id: rolls.bladeWard }]);

  await t.send({ type: "effect", values: { type: "endConcentration", instanceId: LIN } });
  const dismissal = t.table.operations.at(-1)!.operationId;
  expect((await t.entry(dismissal, t.gm)).correction).toMatchObject({ ok: true });
  const next = { ...miss, useId: crypto.randomUUID(), intent: { ...miss.intent } };
  expect(await t.apply(next, t.table)).toMatchObject({ success: false });
  next.intent.rolls = { kind: "attack", grade: "miss" };
  expect(await t.apply(next, t.table)).toEqual({ success: true });
  expect((await t.entry(dismissal, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
});

test.skipIf(!pinned)("Spare the Dying clears saves on the bound ally without healing, using slots or inventing statistics", async () => {
  const t = await stabilizer();
  const slots = await t.slots();
  const read = async () => (await t.sheet(t.sam, t.orin)).context.authority;
  const events = async () => ((await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/stats`), t.gm.token)
    .expect(200)).body as EncounterCombatStats).events.map(row => row.deathSaveOutcome ?? row.eventType);
  await t.send(damage(ORIN, await t.hp(ORIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 1, failures: 2 } });
  const { version, entityStates } = await t.stored();
  const before = entityStates[ORIN];
  const use = t.cast();
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const stable = { stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 };
  // An earlier click from the GM cannot put saved failures back after the cantrip.
  const stale = encounterRequest([{ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 2 } }],
    { encounterId: t.encounterId, baseVersion: version });
  expect(await emitWithAck(t.table.socket, "encounter:request", stale)).toMatchObject({ success: false, error: expect.stringContaining("The encounter changed") });
  expect((await t.stored()).entityStates[ORIN]).toEqual({ ...before, ...stable });
  expect(await read()).toMatchObject({ kind: "live", vitals: { currentHp: 0 }, combat: stable });
  expect(await events()).toEqual(["damage", "success", "failure", "failure"]);
  encounterEngineManager.discardEngine(t.encounterId);
  expect(await t.apply(use)).toEqual({ success: true, recovered: true });
  await t.reverse(operationId);
  expect((await t.stored()).entityStates[ORIN]).toEqual(before);
  expect(await read()).toMatchObject({ combat: { deathSaveSuccesses: 1, deathSaveFailures: 2 } });
  await t.reverse(operationId);
  expect(await read()).toMatchObject({ combat: stable });
  expect(await t.apply(t.cast())).toEqual({ success: true });
  const repeat = t.player.operations.at(-1)!.operationId;
  expect((await t.entry(operationId)).correction?.ok).toBe(false);
  await t.reverse(repeat);
  expect(await read()).toMatchObject({ combat: stable });
  await t.send(damage(ORIN, 1));
  expect((await t.stored()).entityStates[ORIN].stable).toBeUndefined();
  expect((await t.entry(operationId)).correction?.ok).toBe(false);
  expect(await events()).toEqual(["damage", "success", "failure", "failure", "damage"]);
  expect(await t.slots()).toBe(slots);
});

test.skipIf(!pinned)("Only the GM can retarget Spare the Dying privately, and the recipient must still qualify on Apply", async () => {
  const t = await stabilizer();
  const use = t.cast(CAPTAIN);
  await t.send(damage(CAPTAIN, await t.hp(CAPTAIN)));
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  await t.send({ type: "setHidden", values: { targetId: ORIN, hidden: true } });
  const approved = { ...use, intent: { ...intent, targets: [t.copy(ORIN)] }, proposalRevision: 1 };
  expect(await t.apply(approved, t.table)).toMatchObject({ success: false });
  await t.send(damage(ORIN, await t.hp(ORIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 3 } });
  expect(await t.apply(approved, t.table)).toMatchObject({ success: false });
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 2 } });
  expect(await t.apply(t.cast())).toMatchObject({ success: false });
  expect(await t.apply(approved, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect((await t.stored()).entityStates[ORIN]).toMatchObject({ stable: true, hidden: true });
  expect(await t.receipt(use)).toMatchObject({ saved: true, operationId });
  expect((await t.entries(t.mira, { mine: 0 })).some(entry => entry.operationId === operationId)).toBe(false);
  await t.reverse(operationId, true);
  expect((await t.stored()).entityStates[ORIN]).toMatchObject({ deathSaveFailures: 2 });
});

test("The third recorded success stabilizes in the same reversible operation and counts as just one more save", async () => {
  const t = await table();
  await t.send(damage(LIN, await t.hp(LIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: LIN, successes: 2, failures: 1 } });
  const { version: baseVersion, entityStates } = await t.stored();
  const before = entityStates[LIN];
  await t.player.waitForVersion(baseVersion);
  const third = { type: "setDeathSaves", values: { targetId: LIN, successes: 3, failures: 1 } } as const;
  await t.player.send(third);
  // A second click gets a new request ID, even when the displayed counts haven't changed yet.
  const repeat = encounterRequest([third], { encounterId: t.encounterId, baseVersion });
  expect(await emitWithAck(t.player.socket, "encounter:request", repeat)).toMatchObject({ success: false, error: expect.stringContaining("The encounter changed") });
  const { operationId } = t.player.operations.at(-1)!;
  const after = (await t.stored()).entityStates[LIN];
  expect(after).toEqual({ ...before, stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 });
  const stats = (await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/stats`), t.gm.token).expect(200)).body as EncounterCombatStats;
  expect(stats.events.filter(row => row.deathSaveOutcome === "success")).toHaveLength(3);
  await t.reverse(operationId);
  expect((await t.stored()).entityStates[LIN]).toEqual(before);
  await t.reverse(operationId);
  expect((await t.stored()).entityStates[LIN]).toEqual(after);

  // A manual correction from Stable to dying can leave both counters and all HP unchanged.
  const socket = t.player.socket;
  expect(await emitWithAck(socket, PcSheetSocketEvents.WATCH, { watchId: "lin", campaignId: t.campaign.id, entityId: t.lin }))
    .toEqual({ success: true });
  const changed = waitForEvent(socket, PcSheetSocketEvents.CHANGED);
  await t.player.send({ type: "setDeathSaves", values: { targetId: LIN, successes: 0, failures: 0 } });
  expect(await changed).toEqual([{ reason: "live-vitals" }]);
  expect((await t.sheet()).context.authority).toMatchObject({ kind: "live", combat: { deathSaveSuccesses: 0, deathSaveFailures: 0 } });
  expect((await t.sheet()).context.authority).not.toHaveProperty("combat.stable");
});

test.skipIf(!pinned)("Bane holds only those who failed, adds no condition, and Undo and Redo move it with its slot", async () => {
  const t = await pinnedCast("Bane", 5);
  const use = await t.cast(1, [CAPTAIN, ORIN, LIN], marks([CAPTAIN, "fail"], [ORIN, "pass"], [LIN, "fail"]));
  const before = await t.stored();
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply({ ...use, saveDc: use.saveDc! + 1 }, t.table)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.left(1)).toBe(4);

  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toMatchObject([{ source: LIN, snapshot: { name: "Bane", concentration: true },
    recipients: [{ instanceId: CAPTAIN }, { instanceId: LIN }] }]);
  expect(applied[0].snapshot.conditions ?? []).toEqual([]);
  expect((await t.stored()).entityStates.map(row => row.conditions)).toEqual(before.entityStates.map(row => row.conditions));
  expect(await t.left(1)).toBe(3);

  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(1)]).toEqual([[], 4]);
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(1)]).toEqual([applied, 3]);
});

test.skipIf(!pinned)("a level 2 Longstrider goes directly onto two allies without touching a held concentration", async () => {
  const t = await pinnedCast("Longstrider", 5);
  const { apps: earlier } = await t.ward();
  const tooMany = await t.cast(1, [LIN, ORIN], { kind: "buff" });
  expect(await t.apply(tooMany)).toMatchObject({ success: false });
  const use = await t.cast(2, [LIN, ORIN], { kind: "buff" });
  const failure = vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("append failed"));
  try {
    expect(await t.apply(use)).toEqual({ success: false, error: "append failed" });
  } finally { failure.mockRestore(); }
  expect([await t.apps(), await t.left(2)]).toEqual([earlier, 3]);

  expect(await t.apply(use)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toEqual([...earlier, expect.objectContaining({ source: LIN,
    recipients: [expect.objectContaining({ instanceId: LIN }), expect.objectContaining({ instanceId: ORIN })] })]);
  expect(applied.at(-1)!.snapshot).toMatchObject({
    name: "Longstrider", duration: { kind: "rounds", count: 600, anchor: "source", boundary: "start" },
  });
  expect(applied.at(-1)!.snapshot.concentration).toBeFalsy();
  expect([await t.left(1), await t.left(2)]).toEqual([4, 2]);

  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left(2)]).toEqual([earlier, 3]);
});

test.skipIf(!pinned).each([
  ["paralyzes a Beast that fails", [], true],
  ["leaves a Beast immune to Paralyzed free", ["paralyzed"], false],
] as const)("a level 5 Hold Monster %s, ending the earlier concentration either way", async (_, conditionImmune, held) => {
  const t = await pinnedCast("Hold Monster", 9, { type: "beast", conditionImmune });
  const ward = await t.ward();
  const use = await t.cast(5, [CAPTAIN], marks([CAPTAIN, "fail"]));
  use.intent.replaces = ward.held;
  const failure = vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("append failed"));
  try {
    expect(await t.apply(use, t.table)).toEqual({ success: false, error: "append failed" });
  } finally { failure.mockRestore(); }
  expect([await t.apps(), await t.left(5)]).toEqual([ward.apps, 1]);

  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toMatchObject(held ? [{ source: LIN, recipients: [{ instanceId: CAPTAIN }],
    snapshot: { name: "Hold Monster", concentration: true, conditions: [{ name: "paralyzed" }] } }] : []);
  expect(await t.left(5)).toBe(0);

  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(5)]).toEqual([ward.apps, 1]);
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(5)]).toEqual([applied, 0]);
});

test.skipIf(!pinned).each([["Jump", 1], ["Darkvision", 2], ["Barkskin", 2]] as const)(
  "%s applies directly to an ally and leaves a timed reminder", async (name, level) => {
    const t = await pinnedCast(name, 5);
    const before = await t.left(level);
    expect(await t.apply(await t.cast(level, [ORIN], { kind: "buff" }))).toEqual({ success: true });
    expect(await t.apps()).toMatchObject([{ source: LIN, snapshot: { name }, recipients: [{ instanceId: ORIN }] }]);
    expect(await t.left(level)).toBe(before - 1);
  });

test.skipIf(!pinned)("Color Spray blinds only failed saves, without requiring damage defenses", async () => {
  const t = await pinnedCast("Color Spray", 5);
  const use = await t.cast(1, [CAPTAIN, ORIN], marks([CAPTAIN, "fail"], [ORIN, "pass"]));
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ snapshot: { name: "Color Spray", conditions: [{ name: "blinded" }] }, recipients: [{ instanceId: CAPTAIN }] }]);
});

test.skipIf(!pinned).each([["Inflict Wounds", 20], ["Thunderwave", 16]] as const)(
  "%s checks the rolled total and applies half on a Constitution save", async (name, max) => {
    const t = await pinnedCast(name, 5, { trait: [{ name: "Evasion", entries: ["Only applies to Dexterity saves."] }] });
    const attempt = async (damage: number) => {
      const use = await t.cast(1, [CAPTAIN], { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
      return t.apply({ ...use, saveDefenses: [{ targetId: CAPTAIN, status: "known", defenses: [] }] }, t.table);
    };
    expect(await attempt(max + 1)).toMatchObject({ success: false });
    expect(await attempt(max)).toEqual({ success: true });
    expect([await t.hp(CAPTAIN), await t.left(1)]).toEqual([30 - max / 2, 3]);
  });

test.skipIf(!pinned)("Mass Healing Word caps six allies separately and reloads, undoes and redoes them with one slot", async () => {
  const t = await pinnedCast("Mass Healing Word", 5);
  await t.send({ type: "roster", values: { expectedVersion: (await t.stored()).version,
    command: { type: "add", templateId: t.captain, quantity: 4, affiliation: "ally" } } });
  const allies = (await t.stored()).entityStates.filter(row => row.templateId === t.captain && row.affiliation === "ally");
  const ids = [ORIN, LIN, ...allies.map(row => row.instanceId)];
  await t.send([damage(ORIN, 12), damage(LIN, 2), ...allies.map((row, i) => damage(row.instanceId, 7 + i))]);
  const standing = async () => {
    const { entityStates } = await t.stored();
    return { hp: ids.map(id => entityStates.find(row => row.instanceId === id)!.currentHp), slots: await t.left(3) };
  };
  const before = await standing();
  expect(before).toEqual({ hp: [8, 18, 23, 22, 21, 20], slots: 2 });
  const use = await t.cast(3, [ORIN, LIN], { kind: "heal", total: 6 });
  use.intent.targets.push(...allies.map(({ instanceId, templateId }) => ({ instanceId, templateId })));
  const version = (await t.stored()).version;
  const { targets } = use.intent;
  for (const invalid of [[...targets, t.copy(COPY)], [targets[0], targets[0]]]) {
    expect(await t.apply({ ...use, intent: { ...use.intent, targets: invalid } })).toMatchObject({ success: false });
  }
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  encounterEngineManager.discardEngine(t.encounterId);
  expect(await t.apply(use, t.player, version)).toEqual({ success: true, recovered: true });
  const after = { hp: [14, 20, 29, 28, 27, 26], slots: 1 };
  expect(await standing()).toEqual(after);
  expect((await t.stored()).version).toBe(version + 1);
  const entries = (await t.entries(t.gm)).filter(row => row.version > version);
  expect(entries).toMatchObject([{ operationId }]);
  expect(entries[0].results.map(({ instanceId, event }) => [instanceId, event?.sourceInstanceId, event?.rawAmount]))
    .toEqual(ids.map(id => [id, LIN, 6]));
  expect((await t.entry(operationId)).results).toEqual([]);
  await t.reverse(operationId);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId);
  expect(await standing()).toEqual(after);
});

test.skipIf(!pinned)("Mass Cure Wounds rejects an enemy after an ally and respects a prior mark for the whole cast", async () => {
  const t = await pinnedCast("Mass Cure Wounds", 9);
  await t.send([damage(ORIN, 16), damage(LIN, 8), damage(CAPTAIN, 10)]);
  const before = await t.stored();
  const invalid = await t.cast(5, [ORIN, CAPTAIN], { kind: "heal", total: 12 });
  expect(await t.apply(invalid)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.left(5)).toBe(1);
  expect(await t.receipt(invalid)).toEqual({ saved: false });

  const spend = { kind: "spendPool", poolId: "slot:5", amount: 1 } as const;
  await t.command(spend);
  const use = await t.cast(5, [ORIN, LIN], { kind: "heal", total: 12 });
  if (use.intent.payment.kind !== "slot") throw new Error("Expected a slot");
  use.intent.payment.marked = true;
  expect(await t.apply(use)).toEqual({ success: true });
  expect([await t.hp(ORIN), await t.hp(LIN), await t.left(5)]).toEqual([16, 20, 0]);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.hp(ORIN), await t.hp(LIN), await t.left(5)]).toEqual([4, 12, 0]);
});

test.skipIf(!pinned)("Healing Word already marked at zero heals directly and Undo leaves the counter alone", async () => {
  const t = await pinnedCast("Healing Word", 5);
  await t.send(damage(ORIN, 6));
  await t.spend(4);
  const use = await t.cast(1, [ORIN], { kind: "heal", total: 5 });
  if (use.intent.payment.kind !== "slot") throw new Error("Expected a slot");
  use.intent.payment.marked = true;
  const before = await t.hp(ORIN);
  expect(await t.apply(use)).toEqual({ success: true });
  expect([await t.hp(ORIN), await t.left(1)]).toEqual([before + 5, 0]);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.hp(ORIN), await t.left(1)]).toEqual([before, 0]);
});

test.skipIf(!pinned)("a slotless Acid Splash proposal records the first save and damages only the other target, even with Evasion", async () => {
  const t = await pinnedCast("Acid Splash", 5, { trait: [{ name: "Evasion", entries: ["Only for a save that halves damage."] }] });
  const targets = [ORIN, CAPTAIN];
  const use = await t.cast(0, targets, { kind: "save", damage: 7, marks: [] });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const hp = async () => Promise.all(targets.map(t.hp));
  const before = await hp();
  const slots = await t.left(1);
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  expect(await hp()).toEqual(before);
  const approved = { ...use, proposalRevision: 1, saveDefenses: targets.map(targetId => ({ targetId, status: "known" as const, defenses: [] })) };
  intent.rolls = { kind: "save", damage: 7, marks: [{ instanceId: ORIN, mark: "pass" }, { instanceId: CAPTAIN, mark: "fail" }] };
  expect(await t.apply(approved, t.table)).toEqual({ success: true });
  const operationId = t.table.operations.at(-1)!.operationId;
  expect(await hp()).toEqual([before[0], before[1] - 7]);
  expect(await t.left(1)).toBe(slots);
  await t.reverse(operationId, true);
  expect(await hp()).toEqual(before);
  expect(await t.left(1)).toBe(slots);
});

test.skipIf(!pinned)("a successful save against Sacred Flame is recorded without a hit or slot", async () => {
  const t = await pinnedCast("Sacred Flame", 5);
  const use = await t.cast(0, [CAPTAIN], { kind: "save", marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
  const before = await t.hp(CAPTAIN);
  const request = { ...use, saveDefenses: [{ targetId: CAPTAIN, status: "known" as const, defenses: [] }] };
  expect(await t.apply(request, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(before);
  expect(await t.left(1)).toBe(4);
  expect(await t.receipt(use, t.gm)).toMatchObject({ saved: true, isEffective: true });
});

test.skipIf(!pinned)("a cantrip attack refuses a forged slot and accepts a critical when every slot is gone", async () => {
  const t = await pinnedCast("Fire Bolt", 1);
  await t.spend(2);
  const before = await t.hp(CAPTAIN);
  const use = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "critical", damage: { by: "rolled", totals: [14] } });
  use.defenses = { targetId: CAPTAIN, status: "known", defenses: [] };
  expect(await t.apply({ ...use, intent: { ...use.intent, payment: { kind: "slot", poolId: "slot:1", marked: true } } }, t.table))
    .toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(before - 14);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect([await t.hp(CAPTAIN), await t.left(1)]).toEqual([before, 0]);
});

const noDefense = (targetId: number): NonNullable<UseActionRequest["attackDefenses"]>[number] =>
  ({ targetId, status: "known", defenses: [] });
const missed = (instanceId: number) => ({ instanceId, grade: "miss" as const });

test.skipIf(!pinned)("an upcast Scorching Ray keeps attack order, separate resistance, temporary HP and credit through retry and correction", async () => {
  const t = await pinnedCast("Scorching Ray", 5, { resist: ["fire"] });
  await t.send({ type: "setTempHp", values: { targetId: CAPTAIN, tempHp: 5, correction: true } });
  const use = await t.cast(3, [ORIN, CAPTAIN], { kind: "attacks", attacks: [
    { instanceId: CAPTAIN, grade: "hit", damage: 7 }, missed(ORIN),
    { instanceId: ORIN, grade: "hit", damage: 6 }, { instanceId: CAPTAIN, grade: "critical", damage: 9 },
  ] });
  const captain = noDefense(CAPTAIN);
  captain.defenses.push({ kind: "resistance", damageType: "fire" });
  const standing = async () => [await t.hp(CAPTAIN), (await t.stored()).entityStates[CAPTAIN].tempHp, await t.hp(ORIN), await t.third()];
  const before = await standing();
  const version = (await t.stored()).version;
  const play = (await t.sheet()).revisions.play;
  use.attackDefenses = [captain, noDefense(ORIN), noDefense(CAPTAIN)];
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(await standing()).toEqual(before);
  use.attackDefenses[2] = captain;
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const after = [28, 0, 14, 1];
  expect(await standing()).toEqual(after);
  expect((await t.stored()).version).toBe(version + 1);
  expect((await t.sheet()).revisions.play).toBe(play + 1);
  const operation = t.table.operations.at(-1)!;
  expect(JSON.stringify(operation)).not.toMatch(/attackDefenses|resistance|critical|Scorching Ray/);
  const { operationId } = operation;
  const entry = await t.entry(operationId, t.gm);
  expect(entry.summary).toContain("Hit 3 / Miss / Hit 6 / Critical hit 4");
  expect(entry.results.map(({ instanceId, event }) => [instanceId, event?.sourceInstanceId, event?.rawAmount, event?.tempHpAbsorbed]))
    .toEqual([[CAPTAIN, LIN, 3, 3], [ORIN, LIN, 6, 0], [CAPTAIN, LIN, 4, 2]]);
  expect((await t.entry(operationId)).results).toEqual([]);
  encounterEngineManager.discardEngine(t.encounterId);
  await t.reverse(operationId, true);
  expect(await t.apply(use, t.table, version)).toEqual({ success: true, recovered: true });
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
  expect((await t.entry(operationId, t.gm)).results).toEqual(entry.results);
});

test.skipIf(!pinned)("two Eldritch Blast hits on the caster each ask for concentration and spend no slot", async () => {
  const t = await pinnedCast("Eldritch Blast", 5);
  await t.ward();
  const use = await t.cast(0, [LIN], { kind: "attacks", attacks: [
    { instanceId: LIN, grade: "hit", damage: 4 }, { instanceId: LIN, grade: "hit", damage: 4 },
  ] });
  use.attackDefenses = [noDefense(LIN), noDefense(LIN)];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  const checks = async () => (await t.stored()).effects?.pending.map(check => check.instanceId);
  expect(await checks()).toEqual([LIN, LIN]);
  expect([await t.hp(LIN), await t.third()]).toEqual([12, 2]);
  await t.reverse(operationId, true);
  expect(await checks()).toEqual([]);
  expect(await t.hp(LIN)).toBe(20);
  await t.reverse(operationId, true);
  expect(await checks()).toEqual([LIN, LIN]);
});

test.skipIf(!pinned)("one beam rounded to zero does not erase a later hit on the same target from Activity", async () => {
  const t = await pinnedCast("Eldritch Blast", 5, { resist: ["force"] });
  const use = await t.cast(0, [CAPTAIN], { kind: "attacks", attacks: [
    { instanceId: CAPTAIN, grade: "hit", damage: 1 }, { instanceId: CAPTAIN, grade: "hit", damage: 5 },
  ] });
  const defense = noDefense(CAPTAIN);
  defense.defenses.push({ kind: "resistance", damageType: "force" });
  use.attackDefenses = [defense, defense];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const entry = await t.entry(t.table.operations.at(-1)!.operationId, t.gm);
  expect(entry.results).toMatchObject([{ instanceId: CAPTAIN, event: null }, { instanceId: CAPTAIN, event: { rawAmount: 2 } }]);
});

test.skipIf(!pinned)("three missed rays use one slot and a hidden assignment keeps even that empty replay private", async () => {
  const t = await pinnedCast("Scorching Ray", 3);
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const use = await t.cast(2, [ORIN], { kind: "attacks", attacks: [missed(ORIN), missed(ORIN), missed(ORIN)] });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  use.proposalRevision = 1;
  intent.targets.push(t.copy(CAPTAIN));
  intent.rolls = { kind: "attacks", attacks: [missed(ORIN), missed(CAPTAIN), missed(ORIN)] };
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  use.attackDefenses = [];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const { operationId, appliedEvents } = t.table.operations.at(-1)!;
  expect(appliedEvents).toEqual([]);
  expect(await t.left(2)).toBe(1);
  expect((await t.entry(operationId, t.gm)).summary).toContain("Miss / Miss / Miss");
  expect(await t.historyText(t.mira)).not.toContain(operationId);
  expect(await t.receipt(use)).toMatchObject({ saved: true, operationId });
  await t.reverse(operationId, true);
  expect(await t.left(2)).toBe(2);
});

test.skipIf(!pinned)("a later attack on a fallen target refuses the whole cast, including after automatic burial", async () => {
  const t = await pinnedCast("Scorching Ray", 3);
  await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } });
  for (const instanceId of [CAPTAIN, ORIN]) {
    await t.send({ type: "setCurrentHp", values: { targetId: instanceId, hp: 4 } });
    const before = await t.stored();
    const use = await t.cast(2, [instanceId], { kind: "attacks", attacks: [
      missed(instanceId), { instanceId, grade: "hit", damage: 5 }, missed(instanceId),
    ] });
    use.attackDefenses = [noDefense(instanceId)];
    expect(await t.apply(use, t.table)).toMatchObject({ success: false });
    expect(await t.stored()).toEqual(before);
    expect(await t.left(2)).toBe(2);
    expect(await t.receipt(use, t.gm)).toEqual({ saved: false });
  }
});

test.skipIf(!pinned)("the second beam checks Mastery of Death against the HP left by the first", async () => {
  const t = await pinnedCast("Eldritch Blast", 5);
  const orin = await t.sheet(t.sam, t.orin);
  await withTransaction(dnd5ePool, db => storePcBuild(db, t.orin, monkBuild(11, "death", ["masteryDeath"]), orin.revisions.build + 1));
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  await t.send({ type: "setTempHp", values: { targetId: ORIN, tempHp: 4, correction: true } });
  const use = await t.cast(0, [ORIN], { kind: "attacks", attacks: [
    { instanceId: ORIN, grade: "hit", damage: 4 }, { instanceId: ORIN, grade: "hit", damage: 5 },
  ] });
  use.attackDefenses = [noDefense(ORIN), noDefense(ORIN)];
  const before = await t.stored();
  expect(await t.apply(use, t.table)).toMatchObject({ success: false, error: expect.stringContaining("stay above 0 HP") });
  expect(await t.stored()).toEqual(before);
});

test.skipIf(!pinned)("a mixed Mass Healing Word waits for one GM decision and uses the player's corrected total", async () => {
  const t = await pinnedCast("Mass Healing Word", 5);
  await t.send(damage(CAPTAIN, 6));
  await t.send(damage(ORIN, 3));
  const use = await t.cast(3, [ORIN, CAPTAIN], { kind: "heal", total: 4 });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const send = { kind: "send", useId, revision: 0, controllerRevision, intent };
  const state = () => Promise.all([t.hp(ORIN), t.hp(CAPTAIN), t.left(3)]);
  const before = await state();
  expect(await t.apply(use)).toMatchObject({ success: false });
  await asToken(t.http.post(url), t.mira.token).send(send).expect(200);
  const review = { targets: [...intent.targets].reverse(), rolls: intent.rolls };
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the total.", review }).expect(200);
  intent.rolls = { kind: "heal", total: 7 };
  await asToken(t.http.post(url), t.mira.token).send({ ...send, revision: 2 }).expect(200);
  expect(await state()).toEqual(before);
  const { body } = await asToken(t.http.get(url), t.gm.token).expect(200);
  expect(body).toMatchObject({ proposals: [{ review: { ...review, rolls: intent.rolls } }] });
  expect(await t.apply({ ...use, proposalRevision: 3, intent: { ...intent, targets: review.targets } }, t.table)).toEqual({ success: true });
  expect(await state()).toEqual([before[0] + 3, before[1] + 6, before[2] - 1]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await state()).toEqual(before);
});

test.skipIf(!pinned).each([
  ["Fly", 4, 100], ["Spider Climb", 3, 600], ["Shield of Faith", 2, 100], ["Tongues", 4, 600],
] as const)("%s uses its ordinary preset and target limit when cast one level higher", async (name, slot, count) => {
  const t = await pinnedCast(name, 7);
  const ward = await t.ward();
  const concentrates = name !== "Tongues";
  const targets = name === "Fly" || name === "Spider Climb" ? [ORIN, LIN] : [ORIN];
  const before = await t.left(slot);
  const use = await t.cast(slot, targets, { kind: "buff" });
  // Either exceed the fixed cap with two recipients or omit consent to replace the ward.
  const invalid = await t.cast(slot, [ORIN, LIN], { kind: "buff" });
  if (name === "Shield of Faith") invalid.intent.replaces = ward.held;
  expect(await t.apply(invalid)).toMatchObject({ success: false });
  if (concentrates) use.intent.replaces = ward.held;
  expect(await t.apply(use)).toEqual({ success: true });
  const apps = await t.apps();
  expect(apps.slice(0, -1)).toEqual(concentrates ? [] : ward.apps);
  expect(apps.at(-1)).toMatchObject({ source: LIN, recipients: targets.map(instanceId => ({ instanceId })),
    snapshot: { name, duration: { kind: "rounds", count, anchor: "source", boundary: "start" } } });
  expect(!!apps.at(-1)!.snapshot.concentration).toBe(concentrates);
  expect(await t.left(slot)).toBe(before - 1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left(slot)]).toEqual([ward.apps, before]);
});

test.skipIf(!pinned).each([["Conjure Barrage", 4, 48], ["Conjure Volley", 6, 64]] as const)(
  "%s checks upcast damage and halves an odd total without spending an already marked last slot", async (name, slot, max) => {
    const t = await pinnedCast(name, 11);
    const sheet = await t.sheet();
    const [spell] = sheet.calculated.spells;
    const viewer = { campaignId: null, isGm: false };
    const found = await fetchSpellById(dnd5ePool, spell.spellId!, viewer);
    if (!found) throw new Error("Missing player spell");
    const evidence = { from: "record", spell: spellDbToDomain(found.spell, found.tags, viewer) } as const;
    const source = { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id } as const;
    const poolId = `slot:${slot}` as const;
    const payment = { kind: "slot", poolId, marked: false } as const;
    expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({ ok: true, use: {
      coverage: { status: "assisted", byHand: [expect.stringMatching(/^Brandish .*weapon.*1 CP.*focus/)] },
      resolution: { kind: "save", ability: "dex", damage: { damageType: "force", roll: { max } } },
    } });
    expect(bindPcUse(sheet, source, { ...payment, poolId: "slot:2", marked: true }, evidence)).toMatchObject({ ok: false });
    const spend = { kind: "spendPool", poolId, amount: await t.left(slot) } as const;
    await t.command(spend);
    const attempt = async (damage: number) => {
      const use = await t.cast(slot, [CAPTAIN], { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
      if (use.intent.payment.kind !== "slot") throw new Error("Expected a slot");
      use.intent.payment.marked = true;
      return t.apply({ ...use, saveDefenses: [{ targetId: CAPTAIN, status: "known", defenses: [] }] }, t.table);
    };
    expect(await attempt(max + 1)).toMatchObject({ success: false });
    expect(await attempt(45)).toEqual({ success: true });
    expect([await t.hp(CAPTAIN), await t.left(slot)]).toEqual([8, 0]);
    const id = t.table.operations.at(-1)!.operationId;
    await t.reverse(id, true);
    expect([await t.hp(CAPTAIN), await t.left(slot)]).toEqual([30, 0]);
    await t.reverse(id, true);
    expect([await t.hp(CAPTAIN), await t.left(slot)]).toEqual([8, 0]);
  });

test.skipIf(!pinned).each(["Thunderclap", "Word of Radiance"])("%s includes a chosen origin and applies the shared total only on a failure", async name => {
  const t = await pinnedCast(name, 5);
  const targets = [LIN, ORIN, CAPTAIN];
  const use = await t.cast(0, targets, { kind: "save", damage: 12, marks: targets.map(instanceId =>
    ({ instanceId, mark: instanceId === ORIN ? "pass" : "fail" })) });
  use.saveDefenses = targets.map(noDefense);
  const before = await Promise.all(targets.map(t.hp));
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await Promise.all(targets.map(t.hp))).toEqual([before[0] - 12, before[1], before[2] - 12]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await Promise.all(targets.map(t.hp))).toEqual(before);
});

test.skipIf(!pinned)("Toll the Dead keeps the GM’s target and damage private and checks the die again even for overlapping totals", async () => {
  const t = await pinnedCast("Toll the Dead", 5);
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const use = await t.cast(0, [ORIN], { kind: "save", marks: [] });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const send = { kind: "send", useId, revision: 0, controllerRevision, intent };
  const rolls: UseActionRequest["intent"]["rolls"] = {
    kind: "save", marks: [{ instanceId: CAPTAIN, mark: "fail" }], damage: 7, wounded: false,
  };
  await asToken(t.http.post(url), t.mira.token).send({ ...send, intent: { ...intent, rolls: { ...rolls, marks: [] } } }).expect(409);
  await asToken(t.http.post(url), t.mira.token).send(send).expect(200);
  const review = { targets: [t.copy(CAPTAIN)], rolls };
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check sight.", review }).expect(200);
  const returned = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(returned.body).toMatchObject({ proposals: [{ intent }] });
  expect(returned.text).not.toMatch(/"review"|"wounded"|"damage"/);
  await asToken(t.http.post(url), t.mira.token).send({ ...send, revision: 2 }).expect(200);
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({ proposals: [{ review }] });
  const approve = { ...use, intent: { ...intent, ...review }, proposalRevision: 3, saveDefenses: [noDefense(CAPTAIN)] };
  const wounded = { ...approve, intent: { ...approve.intent, rolls: { ...review.rolls, wounded: true, damage: 24 } } };
  expect(await t.apply(wounded, t.table)).toMatchObject({ success: false });
  await t.send(damage(CAPTAIN, 1));
  await t.send({ type: "setTempHp", values: { targetId: CAPTAIN, tempHp: 4, correction: true } });
  expect(await t.apply(approve, t.table)).toMatchObject({ success: false });
  expect(await t.hp(CAPTAIN)).toBe(29);
  expect(await t.apply(wounded, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(9);
  const id = t.table.operations.at(-1)!.operationId;
  expect(await t.historyText(t.mira)).not.toContain(id);
  await t.reverse(id, true);
  expect((await t.stored()).entityStates[CAPTAIN]).toMatchObject({ currentHp: 29, tempHp: 4 });
});

test.skipIf(!pinned).each([
  ["Ray of Frost", "cold", 4], ["Starry Wisp", "radiant", 5], ["Chill Touch", "necrotic", 5],
] as const)("%s leaves its rider even at zero damage and expires on the right caster boundary", async (name, damageType, turns) => {
  const t = await pinnedCast(name, 5, { immune: [damageType] });
  const miss = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "miss" });
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  expect(await t.apps()).toEqual([]);
  const hit = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [12] } });
  hit.defenses = { ...noDefense(CAPTAIN), defenses: [{ kind: "immunity", damageType }] };
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(30);
  for (let i = 1; i < turns; ++i) await t.advance();
  expect(await t.apps()).toMatchObject([{ source: LIN, snapshot: { name }, recipients: [{ instanceId: CAPTAIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Vicious Mockery applies on a failed save, lasts through the target’s next turn and reverses with damage", async () => {
  const t = await pinnedCast("Vicious Mockery", 5);
  const saved = await t.cast(0, [ORIN], marks([ORIN, "pass"]));
  saved.saveDefenses = [noDefense(ORIN)];
  expect(await t.apply(saved, t.table)).toEqual({ success: true });
  expect(await t.apps()).toEqual([]);
  const before = await t.hp(ORIN);
  const failed = await t.cast(0, [ORIN], { kind: "save", damage: 3, marks: [{ instanceId: ORIN, mark: "fail" }] });
  failed.saveDefenses = [noDefense(ORIN)];
  expect(await t.apply(failed, t.table)).toEqual({ success: true });
  const id = t.table.operations.at(-1)!.operationId;
  expect(await t.hp(ORIN)).toBe(before - 3);
  await t.reverse(id, true);
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.apps()).toEqual([]);
  await t.reverse(id, true);
  await t.advance();
  expect(await t.apps()).toMatchObject([{ snapshot: { name: "Vicious Mockery" }, recipients: [{ instanceId: ORIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Thorn Whip checks critical dice by character level and never adds an unearned invocation", async () => {
  const t = await pinnedCast("Thorn Whip", 5);
  const hit = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "critical", damage: { by: "rolled", totals: [24] } });
  hit.defenses = noDefense(CAPTAIN);
  expect(await t.apply({ ...hit, intent: { ...hit.intent, rolls: { kind: "attack", grade: "critical",
    agonizing: true, damage: { by: "rolled", totals: [24] } } } }, t.table)).toMatchObject({ success: false });
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(6);
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Shocking Grasp prevents Opportunity Attacks even at zero damage, leaving other reactions ready until the target's turn", async () => {
  const t = await pinnedCast("Shocking Grasp", 5, { immune: ["lightning"] });
  const attack = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [16] } });
  attack.defenses = { ...noDefense(CAPTAIN), defenses: [{ kind: "immunity", damageType: "lightning" }] };
  expect(await t.apply(attack)).toMatchObject({ success: false });
  expect(await t.apply(attack, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(30);
  expect((await t.stored()).entityStates[CAPTAIN].reactionUsed).toBeFalsy();
  await t.send({ type: "setReactionUsed", values: { targetId: CAPTAIN, used: true } });
  expect((await t.stored()).entityStates[CAPTAIN].reactionUsed).toBe(true);
  await t.advance();
  await t.advance();
  expect(await t.apps()).toMatchObject([{ cast: { name: "shockingGrasp" }, recipients: [{ instanceId: CAPTAIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("a new Guiding Bolt replaces the spent mark and a miss with the last slot already marked leaves none", async () => {
  const t = await pinnedCast("Guiding Bolt", 5);
  const bolt = async () => {
    const request = await t.cast(2, [CAPTAIN], { kind: "attack", grade: "critical", damage: { by: "rolled", totals: [10] } });
    request.defenses = noDefense(CAPTAIN);
    expect(await t.apply(request, t.table)).toEqual({ success: true });
    const active = await t.apps();
    expect(active).toMatchObject([{ cast: { name: "guidingBolt" }, recipients: [{ instanceId: CAPTAIN }] }]);
    return active[0].id;
  };
  const first = await bolt();
  const second = await bolt();
  expect(second).not.toBe(first);
  expect(await t.left(2)).toBe(1);
  await t.spend(4);
  const miss = await t.cast(1, [CAPTAIN], { kind: "attack", grade: "miss" });
  expect(await t.apply(miss, t.table)).toMatchObject({ success: false });
  expect((await t.apps())[0].id).toBe(second);
  miss.intent.payment = { kind: "slot", poolId: "slot:1", marked: true };
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  const id = t.table.operations.at(-1)!.operationId;
  expect([await t.apps(), await t.left(1), await t.hp(CAPTAIN)]).toEqual([[], 0, 10]);
  await t.reverse(id, true);
  expect((await t.apps())[0].id).toBe(second);
  expect(await t.left(1)).toBe(0);
  await t.reverse(id, true);
  expect([await t.apps(), await t.left(1)]).toEqual([[], 0]);
});

test.skipIf(!pinned)("Arms of Hadar applies only to failures, even through immunity, and ends per recipient after Redo", async () => {
  const t = await pinnedCast("Arms of Hadar", 5, { immune: ["necrotic"] });
  const before = await Promise.all([t.hp(ORIN), t.hp(LIN), t.left(2)]);
  const use = await t.cast(2, [ORIN, LIN, CAPTAIN], { kind: "save", damage: 7, marks: [
    { instanceId: ORIN, mark: "fail" }, { instanceId: LIN, mark: "pass" }, { instanceId: CAPTAIN, mark: "fail" },
  ] });
  use.saveDefenses = [noDefense(ORIN), noDefense(LIN),
    { targetId: CAPTAIN, status: "known", defenses: [{ kind: "immunity", damageType: "necrotic" }] }];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const id = t.table.operations.at(-1)!.operationId;
  const affected = async () => (await t.apps()).flatMap(app => app.recipients.map(row => row.instanceId));
  expect(await affected()).toEqual([ORIN, CAPTAIN]);
  expect(await t.hp(CAPTAIN)).toBe(30);
  expect(await t.hp(ORIN)).toBe(before[0] - 7);
  expect(await t.hp(LIN)).toBe(before[1] - 3);
  expect(await t.left(2)).toBe(before[2] - 1);
  await t.reverse(id, true);
  expect(await affected()).toEqual([]);
  expect(await Promise.all([t.hp(ORIN), t.hp(LIN), t.left(2)])).toEqual(before);
  await t.reverse(id, true);
  expect(await t.apps()).toMatchObject([{ cast: { name: "armsOfHadar" } }]);
  await t.advance();
  expect(await affected()).toEqual([CAPTAIN]);
  await t.advance();
  await t.advance();
  expect(await affected()).toEqual([]);
});

test.skipIf(!pinned)("Shatter checks the upcast d8 total and halves it before Thunder resistance", async () => {
  const t = await pinnedCast("Shatter", 5, { type: "construct", resist: ["thunder"] });
  const cast = async (damage: number) => {
    const use = await t.cast(3, [CAPTAIN], { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
    use.saveDefenses = [{ targetId: CAPTAIN, status: "known", defenses: [{ kind: "resistance", damageType: "thunder" }] }];
    return t.apply(use, t.table);
  };
  expect(await cast(33)).toMatchObject({ success: false });
  expect(await t.left(3)).toBe(2);
  expect(await cast(31)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(23);
  expect(await t.left(3)).toBe(1);
  expect(await t.apps()).toEqual([]);
});

/** A real level choice, prepared on the live Wizard. The template's type is private to the GM. */
async function preparedWizard(name: string, rank: number, level: number, monster: object = {}) {
  const world = await pinnedWorld({ classFile: pinnedClasses(["wizard", "XPHB"]), throughLevel: level });
  const wizard = await world.option("class", "Wizard");
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const lookup: unknown = JSON.parse(readFileSync(join(pinnedData, "generated/gendata-spell-source-lookup.json"), "utf8"));
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(row => row.name === name), {
    classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup),
  });
  const t = await table(sheet => {
    const plan = levelTo(sheet, wizard, level);
    const [owner] = plan.build.classes;
    owner.origin = pcBuildOrigin(wizard);
    owner.hitDie = 6;
    return { ...plan, build: { ...plan.build,
      levels: plan.build.levels.map(row => ({ ...row, spells: row.level === 2 * rank - 1 ? [spellId] : [] })),
      spellSources: [{ id: "book", origin: pcCatalogOrigin(wizard), classId: owner.id,
        spells: [{ id: "chosen", name, spellId, level: rank, inSpellbook: true, availability: "preparable" }] }] } };
  }, LIN, monster);
  const [known] = (await t.sheet()).calculated.spells;
  const prepare = { kind: "setPrepared", sourceId: known.sourceId, spellId: known.id, prepared: true } as const;
  if (!known.prepared) await t.command(prepare);
  const sheet = await t.sheet();
  const [grant] = sheet.calculated.spells;
  return { t, sheet, grant, world, wizard };
}

async function falseLife(slot: 1 | 2 = 1) {
  const { t, sheet, grant } = await preparedWizard("False Life", 1, slot === 1 ? 1 : 3);
  const source = { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id } as const;
  const poolId = `slot:${slot}` as const;
  const cast = (total: number, expected: number, choice?: "keep" | "replace", marked = false) =>
    t.draft(sheetIntent(sheet, source, { kind: "slot", poolId, marked }, { kind: "tempHp", total, expected, choice }), LIN);
  const standing = async () => ({
    tempHp: (await t.stored()).entityStates[LIN].tempHp,
    slots: (await t.sheet()).calculated.pools.find(row => row.id === poolId)!.current,
  });
  return { ...t, cast, standing };
}

test.skipIf(!pinned)("upcast False Life protects only the caster, checks concentration on an absorbed hit and carries the remainder until a Long Rest", async () => {
  const t = await falseLife(2);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const hp = await t.hp(LIN);
  const use = t.cast(17, 0);
  // The same character's other instance is not the caster.
  expect(await t.apply({ ...use, intent: { ...use.intent, targets: [t.copy(COPY)] } })).toMatchObject({ success: false });
  expect(await t.apply(t.cast(18, 0))).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ tempHp: 0, slots: 2 });
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId, appliedEvents } = t.player.operations.at(-1)!;
  expect(appliedEvents).toEqual([{ type: "setTempHp", values: {
    targetId: LIN, tempHp: 17, source: { kind: "combatant", instanceId: LIN },
  } }]);
  expect(await t.standing()).toEqual({ tempHp: 17, slots: 1 });
  await t.reverse(operationId);
  expect(await t.standing()).toEqual({ tempHp: 0, slots: 2 });
  await t.reverse(operationId);
  expect(await t.standing()).toEqual({ tempHp: 17, slots: 1 });

  await t.send(damage(LIN, 6));
  const board = await t.stored();
  expect(board.entityStates[LIN]).toMatchObject({ currentHp: hp, tempHp: 11 });
  expect(board.effects?.pending).toMatchObject([{ reason: "concentration", instanceId: LIN, save: { dc: 10 } }]);
  expect((await t.entry(operationId, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
  await t.send(await reviewed(t.encounterId, "endCombat"));
  expect((await t.sheet()).vitals.tempHp).toBe(11);
  const rest = { kind: "rest", rest: { kind: "long", completed: true } } as const;
  await t.command(rest);
  expect((await t.sheet()).vitals.tempHp).toBe(0);
});

test.skipIf(!pinned)("False Life requires a current choice even on a tie, spends a slot on Keep and grants again on Replace", async () => {
  const t = await falseLife();
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 9 } });
  const prior = t.table.operations.at(-1)!.operationId;
  // As with the concentration fixture above, seed an independent live class effect on this caster.
  const row = await readPcSheetRow(dnd5ePool, t.lin), { build, play } = await t.sheet();
  await storePcPlay(dnd5ePool, t.lin, { ...play, druid: { classId: build.classes[0].id, known: [], symbiosis: "halo" } },
    { play: row.playRevision + 1, carry: row.carryRevision });
  const spores = async () => (await readPcSheetRow(dnd5ePool, t.lin)).play?.druid?.symbiosis;
  const before = await t.stored();
  expect(await t.apply(t.cast(9, 8, "replace"))).toMatchObject({ success: false });
  expect(await t.apply(t.cast(9, 9))).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.apply(t.cast(9, 9, "keep"))).toEqual({ success: true });
  const kept = t.player.operations.at(-1)!;
  expect(kept.appliedEvents).toEqual([]);
  expect(await spores()).toBe("halo");
  expect((await t.entry(kept.operationId)).summary).toContain("Kept 9 temporary HP");
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 1 });
  expect((await t.entry(prior, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
  await t.reverse(kept.operationId);
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 2 });
  await t.reverse(kept.operationId);
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 1 });

  expect(await t.apply(t.cast(9, 9, "replace"))).toEqual({ success: true });
  expect(t.player.operations.at(-1)!.appliedEvents).toEqual([{ type: "setTempHp", values: {
    targetId: LIN, tempHp: 9, source: { kind: "combatant", instanceId: LIN },
  } }]);
  const replaced = t.player.operations.at(-1)!.operationId;
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 0 });
  expect(await spores()).toBeUndefined();
  await t.reverse(replaced);
  expect(await spores()).toBe("halo");
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 1 });
  await t.reverse(replaced);
  expect(await spores()).toBeUndefined();
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 0 });
});

test.skipIf(!pinned)("an already marked False Life can keep or lower temporary HP at zero slots without refunding one on Undo", async () => {
  const t = await falseLife();
  await t.spend(2);
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 12 } });
  const before = await t.rawPlay();
  const version = (await t.stored()).version;
  const stale = t.cast(6, 12, "replace", true);
  await t.send(damage(LIN, 3));
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 12 } });
  expect(await t.apply(stale, t.player, version)).toMatchObject({ success: false });
  expect(await t.apply(t.cast(6, 12, "replace"))).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ tempHp: 12, slots: 0 });
  for (const choice of ["keep", "replace"] as const) {
    const use = t.cast(6, 12, choice, true);
    expect(await t.apply(use)).toEqual({ success: true });
    const { operationId } = t.player.operations.at(-1)!;
    const after = { tempHp: choice === "keep" ? 12 : 6, slots: 0 };
    expect(await t.standing()).toEqual(after);
    await t.reverse(operationId);
    expect(await t.receipt(use)).toMatchObject({ saved: true, isEffective: false });
    expect(await t.standing()).toEqual({ tempHp: 12, slots: 0 });
    await t.reverse(operationId);
    expect(await t.receipt(use)).toMatchObject({ saved: true, isEffective: true });
    expect(await t.standing()).toEqual(after);
  }
  expect(await t.rawPlay()).toEqual(before);
});

async function wizardSave(name: string, rank: number, monster: object) {
  const { t, sheet, grant, world, wizard } = await preparedWizard(name, rank, 13, monster);
  const slot = "slot:7";
  const left = async () => (await t.sheet()).calculated.pools.find(row => row.id === slot)!.current;
  const save = (targets: number[], rolls: UseActionRequest["intent"]["rolls"], rank: number, marked = false): UseActionRequest => {
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: `slot:${rank}`, marked }, rolls);
    const request = t.draft(intent);
    request.intent.targets = targets.map(t.copy);
    return { ...request, saveDc: grant.dc };
  };
  const cast = (damage: number, mark: "pass" | "fail", marked = false): UseActionRequest => ({
    ...save([CAPTAIN], { kind: "save", marks: [{ instanceId: CAPTAIN, mark }], damage }, 7, marked), saveDefenses: [noDefense(CAPTAIN)],
  });
  const changeAbility = async () => {
    const metadata = wizard.authoring?.metadata;
    if (!metadata?.spellcasting) throw new Error("Expected Wizard casting rules");
    await world.edit(wizard.id, { metadata: { ...metadata, spellcasting: { ...metadata.spellcasting, ability: "wis" } } });
  };
  return { ...t, cast, save, left, changeAbility };
}

test.skipIf(!pinned)("a single Blindness/Deafness choice follows both failures, then each saves out independently", async () => {
  const t = await wizardSave("Blindness/Deafness", 2, { conditionImmune: ["deafened"] });
  const { preset } = buildPack([]).effects.find(entry => entry.key === "blindness-deafness")!;
  const id = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "core/spells/blindness-deafness", importRevision: "test", preset,
  }));
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const apps = async () => (await t.stored()).effects!.applications;
  const [ward] = await apps();
  const use = t.save([ORIN, CAPTAIN], marks([ORIN, "fail"], [CAPTAIN, "fail"]), 3);
  use.intent.impairment = "blinded";
  const low = t.save([ORIN, CAPTAIN], use.intent.rolls, 2);
  low.intent.impairment = "blinded";
  expect(await t.apply(low, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/at most 1/) });
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const applied = await apps();
  expect(applied).toMatchObject([ward, { preset: { id }, recipients: [{ instanceId: ORIN }, { instanceId: CAPTAIN }],
    snapshot: { conditions: [{ name: "blinded" }], variant: { key: "blinded" }, concentration: false,
      duration: { kind: "rounds", count: 10 }, saves: [{ ability: "con", dc: use.saveDc, anchor: "target", boundary: "end" }] } }]);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await apps(), await t.third()]).toEqual([[ward], 3]);
  // A changed option cannot silently substitute the other condition. Redo uses the frozen choice.
  const variants = preset.variants!.map(row => ({ ...row, rules: { conditions: [{ name: "deafened" as const }] } }));
  await withTransaction(dnd5ePool, db => savePreset(db, id, { ...preset, variants }, true));
  expect(await t.apply({ ...use, useId: crypto.randomUUID() }, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/effect changed/) });
  expect([await apps(), await t.third()]).toEqual([[ward], 3]);
  await t.reverse(operationId, true);
  expect([await apps(), await t.third()]).toEqual([applied, 2]);

  await t.advance();
  const board = await t.stored();
  const due = pendingForTurn(rosterState(board));
  expect(due).toMatchObject([{ instanceId: ORIN, reason: "repeat", save: { dc: use.saveDc } }]);
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([t.orin]);
  const { values } = turnRequest(board, use.intent.turn.runId, [{ controllerUserIds, controllerRevision }]);
  await t.send({ type: "advanceTurn", values: { ...values, pendingIds: [String(due[0].id)],
    resolutions: [{ pendingId: due[0].id, revision: due[0].revision, outcome: "success" }] } });
  expect(await apps()).toMatchObject([{ snapshot: { name: "Ward" } }, { recipients: [{ instanceId: CAPTAIN }] }]);
});

test.skipIf(!pinned)("the GM keeps a hidden target but cannot change the caster’s condition, even with a prior mark at zero", async () => {
  const t = await wizardSave("Blindness/Deafness", 2, { conditionImmune: ["blinded"] });
  const spend = { kind: "spendPool", poolId: "slot:7", amount: 1 } as const;
  await t.command(spend);
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const use = t.save([ORIN], marks(), 7, true);
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const submit = (revision: number, impairment?: string) => asToken(t.http.post(url), t.mira.token)
    .send({ kind: "send", useId, revision, controllerRevision, intent: { ...intent, impairment } });
  await submit(0).expect(409);
  await submit(0, "paralyzed").expect(400);
  await submit(0, "blinded").expect(200);
  const review = { targets: [t.copy(CAPTAIN), t.copy(ORIN)], rolls: marks([CAPTAIN, "fail"], [ORIN, "pass"]) };
  const approve = (proposalRevision: number, impairment: "blinded" | "deafened") =>
    t.apply({ ...use, proposalRevision, intent: { ...intent, impairment, ...review } }, t.table);
  expect(await approve(1, "deafened")).toMatchObject({ success: false });
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the choice.", review }).expect(200);
  const returned = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(returned.body).toMatchObject({ proposals: [{ intent: { ...intent, impairment: "blinded" } }] });
  expect(returned.text).not.toMatch(/"review"|captain|immune/i);
  await submit(2, "deafened").expect(200);
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({
    proposals: [{ review: { targets: review.targets, rolls: marks() } }],
  });
  expect(await approve(3, "deafened")).toEqual({ success: true });
  const apps = async () => (await t.stored()).effects!.applications;
  expect(await apps()).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }], snapshot: { conditions: [{ name: "deafened" }] } }]);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await apps(), await t.left()]).toEqual([[], 0]);
  await t.reverse(operationId, true);
  expect([await apps(), await t.left()]).toMatchObject([[{ snapshot: { variant: { key: "deafened" } } }], 0]);
});

test.skipIf(!pinned)("a different Blindness/Deafness variant cannot overlap a previous cast, including by Undo", async () => {
  const t = await wizardSave("Blindness/Deafness", 2, {
    conditionImmune: ["blinded", { conditionImmune: ["deafened"], note: "while in water" }],
  });
  const uncertain = t.save([ORIN, CAPTAIN], marks([ORIN, "fail"], [CAPTAIN, "fail"]), 3);
  uncertain.intent.impairment = "deafened";
  expect(await t.apply(uncertain, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/conditional immunity/) });
  expect(await t.third()).toBe(3);
  expect((await t.stored()).effects?.applications ?? []).toEqual([]);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Goblin Hexer — Spellcasting — Blindness/Deafness", conditions: [{ name: "blinded" }] } } });
  const [old] = (await t.stored()).effects!.applications;
  const use = t.save([ORIN], marks([ORIN, "fail"]), 7);
  use.intent.impairment = "deafened";
  expect(await t.apply(use, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/overlap/i) });
  expect(await t.left()).toBe(1);
  await t.send({ type: "effect", values: { type: "remove", applicationId: old.id, revision: old.revision } });
  const removal = t.table.operations.at(-1)!.operationId;
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect((await t.entry(removal, t.gm)).correction?.ok).toBe(false);

  const other = t.save([CAPTAIN], marks([CAPTAIN, "fail"]), 3);
  other.intent.impairment = "blinded";
  expect(await t.apply(other, t.table)).toEqual({ success: true });
  expect(await t.third()).toBe(2);
  expect((await t.stored()).effects!.applications).toMatchObject([{ recipients: [{ instanceId: ORIN }] }]);
});

/** Two ordinary second-level choices, one at each Cleric level. */
async function restorationTable() {
  const world = await pinnedWorld({ classFile: pinnedClasses(["cleric", "XPHB"]), throughLevel: 5 });
  const cleric = await world.option("class", "Cleric");
  const names = ["Blindness/Deafness", "Lesser Restoration"];
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const lookup: unknown = JSON.parse(readFileSync(join(pinnedData, "generated/gendata-spell-source-lookup.json"), "utf8"));
  const { results } = await import5eToolsSpells(spell.filter(row => names.includes(row.name)), {
    classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup),
  });
  const picks = names.map((name, index) => ({ name, id: "pick" + index, level: 2, availability: "preparable",
    spellId: results.find(row => row.name === name)!.spellId! }));
  const asCleric = (sheet: PcSheet) => {
    const plan = levelTo(sheet, cleric, 5);
    const [owner] = plan.build.classes;
    owner.origin = pcBuildOrigin(cleric);
    owner.hitDie = 8;
    return { ...plan, build: { ...plan.build,
      levels: plan.build.levels.map(row => ({ ...row, spells: picks[row.level - 3] ? [picks[row.level - 3].spellId] : [] })),
      spellSources: [{ id: "list", origin: pcCatalogOrigin(cleric), classId: owner.id, spells: picks }] } };
  };
  const t = await table(asCleric);
  for (const grant of (await t.sheet()).calculated.spells) {
    const prepare = { kind: "setPrepared", sourceId: grant.sourceId, spellId: grant.id, prepared: true } as const;
    if (!grant.prepared) await t.command(prepare);
  }
  const sheet = await t.sheet();
  const source = (index: number) => {
    const grant = sheet.calculated.spells.find(row => row.name === names[index])!;
    return { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id } as const;
  };
  const inflict = async (impairment: "blinded" | "deafened", ...ids: number[]) => {
    const intent = sheetIntent(sheet, source(0), { kind: "slot", poolId: "slot:3", marked: false },
      { kind: "save", marks: ids.map(instanceId => ({ instanceId, mark: "fail" })) });
    const cast = t.draft(intent);
    cast.intent.targets = ids.map(t.copy);
    cast.intent.impairment = impairment;
    cast.saveDc = sheet.calculated.spells.find(row => row.name === names[0])!.dc;
    expect(await t.apply(cast, t.table)).toEqual({ success: true });
    return cast.intent.turn.runId;
  };
  const restore = async (target: number, marked = false) => {
    const board = rosterState(await t.stored());
    const cause = restorationCause(board, target, id => id === t.lin ? { name: "Lin", role: "pc" }
      : id === t.orin ? { name: "Orin", role: "pc" } : undefined);
    if (!cause) throw new Error("Missing reviewed cause");
    const use = t.draft(sheetIntent(sheet, source(1), { kind: "slot", poolId: "slot:2", marked }, { kind: "restore", cause }), target);
    use.intent.turn = turnToken(board, use.intent.turn.runId)!;
    return use;
  };
  const left = async () => (await t.sheet()).calculated.pools.find(row => row.id === "slot:2")!.current;
  return { ...t, inflict, restore, left, asCleric };
}

async function timedCause(name: "Color Spray" | "Ray of Sickness") {
  const t = await restorationTable();
  const build = await pinnedCaster(name, 5);
  const read = () => t.sheet(t.sam, t.orin);
  await asToken(t.http.put(t.path("/build", t.orin)), t.gm.token).send(build(await read())).expect(200);
  await t.advance();
  const [spell] = (await read()).calculated.spells;
  const spray = name === "Color Spray";
  const intent = pinnedIntent(spell, 1, spray ? marks([LIN, "fail"], [CAPTAIN, "fail"])
    : { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [9] } });
  const cast = t.draft(intent, CAPTAIN);
  cast.intent.actor = t.copy(ORIN);
  cast.intent.turn = turnToken(rosterState(await t.stored()), cast.intent.turn.runId)!;
  cast.controllerRevision = (await getCombatProfiles([t.orin]))[0].controllerRevision;
  if (spray) {
    cast.intent.targets = [t.copy(LIN), t.copy(CAPTAIN)];
    cast.saveDc = spell.dc;
  } else cast.defenses = noDefense(CAPTAIN);
  expect(await t.apply(cast, t.table)).toEqual({ success: true });
  for (let i = 0; i < 3; ++i) await t.advance();
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  return { ...t, apps };
}

test.skipIf(!pinned)("Lesser Restoration cures one Color Spray recipient and keeps the other's original expiry", async () => {
  const t = await timedCause("Color Spray");
  const [cast] = await t.apps();
  expect(cast).toMatchObject({ cast: { name: "colorSpray" }, originalTracking: true });
  expect(await t.apply(await t.restore(LIN))).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const after = await t.apps();
  expect(after).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }] }]);
  await t.reverse(operationId);
  expect(await t.apps()).toEqual([cast]);
  await t.reverse(operationId);
  expect(await t.apps()).toEqual(after);
  await t.advance();
  expect(await t.apps()).toHaveLength(1);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Lesser Restoration cures Ray of Sickness Poisoned without reversing the damage", async () => {
  const t = await timedCause("Ray of Sickness");
  const before = await t.apps();
  expect(before).toMatchObject([{ cast: { name: "rayOfSickness" }, originalTracking: true }]);
  expect(await t.apply(await t.restore(CAPTAIN), t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect(await t.entry(operationId, t.gm)).toMatchObject({ actionLabel: expect.stringMatching(/Lesser Restoration.*Poisoned/) });
  const outcome = async () => [await t.apps(), await t.hp(CAPTAIN), await t.left()];
  expect(await outcome()).toEqual([[], 21, 2]);
  await t.reverse(operationId, true);
  expect(await outcome()).toEqual([before, 21, 3]);
  await t.reverse(operationId, true);
  expect(await outcome()).toEqual([[], 21, 2]);
});

test.skipIf(!pinned)("a player ends just one ally’s Blinded and deferred save, reversing both with the slot", async () => {
  const t = await restorationTable();
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true, conditions: [{ name: "invisible" }] } } });
  const run = await t.inflict("blinded", ORIN, CAPTAIN);
  const stale = await t.restore(ORIN);
  await t.advance();
  const defer = async (template: number) => {
    const board = await t.stored();
    const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([template]);
    const { values } = turnRequest(board, run, [{ controllerUserIds, controllerRevision }]);
    const pendingIds = pendingForTurn(rosterState(board)).map(row => String(row.id));
    await t.send({ type: "advanceTurn", values: { ...values, pendingIds, defer: true } });
  };
  await defer(t.orin);
  await t.advance();
  await defer(t.captain);
  const use = await t.restore(ORIN);
  const before = (await t.stored()).effects!;
  const [ward, cast] = before.applications;
  expect(before.pending.map(row => row.instanceId)).toEqual([ORIN, CAPTAIN]);
  stale.intent.turn = use.intent.turn;
  expect(await t.apply(stale)).toMatchObject({ success: false });
  expect(await t.left()).toBe(3);
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const after = (await t.stored()).effects!;
  expect(after.applications).toEqual([ward, { ...cast, revision: cast.revision + 1, recipients: [cast.recipients[1]] }]);
  expect(after.pending).toEqual([before.pending[1]]);
  expect(await t.left()).toBe(2);
  expect(await t.entry(operationId)).toMatchObject({ actionLabel: expect.stringMatching(/Lesser Restoration.*Blinded/) });
  await t.reverse(operationId);
  expect([(await t.stored()).effects, await t.left()]).toEqual([before, 3]);
  await t.reverse(operationId);
  expect([(await t.stored()).effects, await t.left()]).toEqual([after, 2]);
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: ORIN }],
    preset: { name: "Dust", conditions: [{ name: "blinded" }] } } });
  expect((await t.entry(operationId, t.gm)).correction?.ok).toBe(false);
});

test.skipIf(!pinned)("GM Activity attributes the cure to the acting Cleric, even when the original caster still has a recipient", async () => {
  const t = await restorationTable();
  const read = () => t.sheet(t.sam, t.orin);
  await asToken(t.http.put(t.path("/build", t.orin)), t.gm.token).send(t.asCleric(await read())).expect(200);
  const spell = (await read()).calculated.spells.find(row => row.name === "Lesser Restoration")!;
  const source = { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id } as const;
  if (!spell.prepared) await asToken(t.http.post(t.path("/commands", t.orin)), t.sam.token)
    .send({ ...source, kind: "setPrepared", prepared: true, expected: (await read()).revisions }).expect(200);
  const run = await t.inflict("blinded", ORIN, CAPTAIN);
  await t.advance();
  const board = rosterState(await t.stored());
  const cause = restorationCause(board, ORIN, id => id === t.lin ? { name: "Lin", role: "pc" } : undefined);
  const intent = sheetIntent(await read(), source, { kind: "slot", poolId: "slot:2", marked: false }, { kind: "restore", cause });
  const [{ controllerRevision }] = await getCombatProfiles([t.orin]);
  const client = await t.join(t.sam);
  expect(await t.apply({ useId: crypto.randomUUID(), controllerRevision, intent: { ...intent,
    actor: t.copy(ORIN), targets: [t.copy(ORIN)], turn: turnToken(board, run)! } }, client)).toEqual({ success: true });
  const { operationId } = client.operations.at(-1)!;
  const row = await t.entry(operationId, t.gm);
  expect(row.turn?.name).toBe("Orin");
  expect(row.offTurn).toBeUndefined();
  expect((await t.entry(operationId, t.sam)).turn).toBeUndefined();
});

test.skipIf(!pinned)("a correction cannot bring another cause back across a cure or redo a group across a new cause", async () => {
  const t = await restorationTable();
  await t.inflict("blinded", ORIN);
  const dust = async () => t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: ORIN }],
    preset: { name: "Dust", conditions: [{ name: "poisoned" }] } } });
  await dust();
  const { id, revision } = (await t.stored()).effects!.applications[1];
  await t.send({ type: "effect", values: { type: "remove", applicationId: id, revision } });
  const dismissal = t.table.operations.at(-1)!.operationId;
  expect(await t.apply(await t.restore(ORIN))).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  expect((await t.entry(dismissal, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
  await t.send({ type: "setCurrentHp", values: { targetId: CAPTAIN, hp: 5 } });
  const group = async (kind: "rewind" | "redo") => (await asToken(t.http
    .get(`/api/dnd5e/encounters/${t.encounterId}/history/${operationId}/rewind-preview`).query({ kind }), t.gm.token)
    .expect(200)).body as RewindPreview;
  const back = await group("rewind");
  if (!back.ok) throw new Error(JSON.stringify(back));
  expect(back.preview.targets).toHaveLength(2);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect(await group("redo")).toMatchObject({ ok: true });
  await dust();
  expect(await group("redo")).toMatchObject({ ok: false, reason: "dependency" });
  expect(await t.left()).toBe(3);
});

test.skipIf(!pinned)("a private Deafened cure keeps the GM’s replacement across a return and an earlier mark at zero", async () => {
  const t = await restorationTable();
  const run = await t.inflict("deafened", CAPTAIN, ORIN);
  await t.send({ type: "setHidden", values: { targetId: ORIN, hidden: true } });
  const spend = { kind: "spendPool", poolId: "slot:2", amount: 3 } as const;
  await t.command(spend);
  const use = await t.restore(CAPTAIN, true);
  expect(await t.apply(use)).toMatchObject({ success: false });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${run}/proposals`;
  const submit = (revision: number) => asToken(t.http.post(url), t.mira.token)
    .send({ kind: "send", useId, revision, controllerRevision, intent }).expect(200);
  await submit(0);
  const hidden = await t.restore(ORIN, true);
  const review = { targets: hidden.intent.targets, rolls: hidden.intent.rolls };
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the slot.", review }).expect(200);
  const returned = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(returned.body).toMatchObject({ proposals: [{ intent }] });
  expect(returned.text).not.toMatch(/"review"|Orin/i);
  await submit(2);
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({ proposals: [{ review }] });
  const approved = { ...use, proposalRevision: 3 };
  expect(await t.apply({ ...approved, intent: { ...intent, targets: review.targets } }, t.table)).toMatchObject({ success: false });
  expect(await t.apply({ ...approved, intent: { ...intent, ...review } }, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  const remaining = async () => (await t.stored()).effects!.applications[0].recipients.map(row => row.instanceId);
  expect([await remaining(), await t.left()]).toEqual([[CAPTAIN], 0]);
  expect(await t.historyText(t.mira)).not.toContain(operationId);
  await t.reverse(operationId, true);
  expect([await remaining(), await t.left()]).toEqual([[CAPTAIN, ORIN], 0]);
  await t.reverse(operationId, true);
  expect([await remaining(), await t.left()]).toEqual([[CAPTAIN], 0]);
});

test.skipIf(!pinned)("a Wizard class edit after opening Cone of Cold prevents the cast without spending a slot", async () => {
  const t = await wizardSave("Cone of Cold", 5, { type: "beast" });
  const attempt = t.cast(16, "fail");
  await t.changeAbility();
  expect(await t.apply(attempt, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/class/) });
  expect([await t.hp(CAPTAIN), await t.left()]).toEqual([30, 1]);
});

test.skipIf(!pinned)("Blight rechecks the GM’s Plant target before accepting a save and spending the slot", async () => {
  const t = await wizardSave("Blight", 4, { type: "plant" });
  const attempt = { ...t.cast(17, "pass"), proposalRevision: 1 };
  const { useId, controllerRevision, intent } = attempt;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const submitted = { ...intent, targets: [t.copy(ORIN)], rolls: { kind: "save", marks: [], damage: 17 } };
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent: submitted }).expect(200);
  expect(await t.apply(attempt, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/Plant/) });
  expect([await t.hp(CAPTAIN), await t.left()]).toEqual([30, 1]);
  const result = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(result.body).toMatchObject({ proposals: [{ status: "pending", intent: submitted }] });
  expect(result.text).not.toMatch(/plant|captain/i);
  expect(await t.apply({ ...t.cast(17, "fail"), useId, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.left()]).toEqual([13, 20, 0]);
});

test.skipIf(!pinned).each([["Cone of Cold", 5, "cold"], ["Circle of Death", 6, "necrotic"]] as const)(
  "%s from a seventh-level slot uses 10d8 and halves before resistance, without refunding a prior mark", async (name, rank, damageType) => {
    const t = await wizardSave(name, rank, { type: "construct", resist: [damageType] });
    const spend = { kind: "spendPool", poolId: "slot:7", amount: 1 } as const;
    await t.command(spend);
    const use = (damage: number) => {
      const cast = t.cast(damage, "pass", true);
      cast.saveDefenses = [{ targetId: CAPTAIN, status: "known", defenses: [{ kind: "resistance", damageType }] }];
      return cast;
    };
    expect(await t.apply(use(81), t.table)).toMatchObject({ success: false });
    expect(await t.apply(use(79), t.table)).toEqual({ success: true });
    const { operationId } = t.table.operations.at(-1)!;
    expect([await t.hp(CAPTAIN), await t.left()]).toEqual([11, 0]);
    await t.reverse(operationId, true);
    expect([await t.hp(CAPTAIN), await t.left()]).toEqual([30, 0]);
    await t.reverse(operationId, true);
    expect([await t.hp(CAPTAIN), await t.left()]).toEqual([11, 0]);
  });
