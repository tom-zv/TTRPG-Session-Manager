import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { buildSpellClassLookup, buildSpellListLookup } from "src/imports/5etools/convert/spell-converter.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { sheetIntent, sheetSpell, spellRecord } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { levelTo } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { CAPTAIN, LIN, ORIN, reactionTable } from "../../fixtures/reactionTable.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { emitWithAck } from "../../support/socket.js";
import { asToken } from "../../support/http.js";

// The real socket board and pinned casters that the useAction suites share.

export const spells = join(pinnedData, "spells/spells-xphb.json");
export const monsters = join(pinnedData, "bestiary/bestiary-xmm.json");
export const pinned = [spells, monsters, join(pinnedData, "class/class-fighter.json")].every(path => existsSync(path));

export const sword = { name: "Longsword", actionType: "action",
  description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage." };

// The converter expects upstream reference tags, while the sheet fixtures already hold rendered links.
export const upstream = (text: string) => text.replace(/\{@rule ([^|]+)\|XPHB\|term\}/g, "{@variantrule $1|XPHB}");

export async function healer() {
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

export function cure(sheet: PcSheet, marked = false) {
  const spell = sheet.calculated.spells[0];
  return sheetIntent(sheet, { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
    { kind: "slot", poolId: "slot:1", marked }, { kind: "heal", total: 7 });
}

/** A level 5 Cleric with a wisdom of 10, so a save DC of 11 and two level 3 slots. */
export async function blaster(keys: ("fireball" | "hands" | "bolt" | "bless" | "hold" | "ray")[] = ["fireball"]) {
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

export async function table(character?: (sheet: PcSheet) => object, first = LIN, monster: object = {}) {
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

export async function magicTable(monster: object = {}) {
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

/** A Cleric of this level with a wisdom of 10, holding the pinned printing of one spell. */
export async function pinnedCaster(name: string, level: number) {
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

export function pinnedIntent(spell: PcSheet["calculated"]["spells"][number], slot: number, rolls: UseActionRequest["intent"]["rolls"]) {
  const definition = SPELL_DEFINITIONS.find(entry => entry.name === spell.name)!;
  return {
    version: 1, definition: { key: definition.key, revision: definition.revision }, fingerprint: definition.text,
    source: { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
    payment: slot === 0 ? { kind: "none" } : { kind: "slot", poolId: `slot:${slot}` as PcPoolId, marked: false }, rolls,
  } as UseActionRequest["intent"];
}

export async function pinnedCast(name: string, level: number, monster: object = {}) {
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

export const marks = (...entries: [number, "pass" | "fail"][]): UseActionRequest["intent"]["rolls"] =>
  ({ kind: "save", marks: entries.map(([instanceId, mark]) => ({ instanceId, mark })) });

export async function classCantrip(className: "Cleric" | "Sorcerer" | "Wizard", name: string, rolls: UseActionRequest["intent"]["rolls"], monster: object = {}) {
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
    if (className !== "Cleric") plan.build.classes[0].hitDie = 6;
    return { ...plan, build: { ...plan.build, levels: [{ level: 1, classId: id, spells: [spellId] }],
      spellSources: [{ id: "list", origin: pcCatalogOrigin(owner), classId: id,
        spells: [{ id: "pinned", name, spellId, level: 0, availability: "learned" }] }] } };
  }, LIN, monster);
  const sheet = await t.sheet();
  const [grant] = sheet.calculated.spells;
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id }, { kind: "none" }, rolls);
  const cast = (target = ORIN) => t.draft(intent, target);
  return { ...t, cast };
}

export const noDefense = (targetId: number): NonNullable<UseActionRequest["attackDefenses"]>[number] =>
  ({ targetId, status: "known", defenses: [] });

/** A real level choice on a bound character. The template's type is private to the GM. */
export async function preparedCaster(className: "Wizard" | "Cleric" | "Bard" | "Paladin" | "Warlock", name: string, rank: number, level: number, monster: object = {},
  /** A class of their own beside it, for Hit Dice of another size. */
  second?: { hitDie: number; level: number }) {
  const world = await pinnedWorld({ classFile: pinnedClasses([className.toLowerCase(), "XPHB"]), throughLevel: level });
  const klass = await world.option("class", className);
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const lookup: unknown = JSON.parse(readFileSync(join(pinnedData, "generated/gendata-spell-source-lookup.json"), "utf8"));
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(row => row.name === name), {
    classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup),
  });
  // A half caster reaches each spell rank later.
  const chosenAt = className === "Paladin" ? 4 * rank - 3 : 2 * rank - 1;
  const t = await table(sheet => {
    const plan = levelTo(sheet, klass, level);
    const [owner] = plan.build.classes;
    owner.origin = pcBuildOrigin(klass);
    owner.hitDie = className === "Wizard" ? 6 : className === "Paladin" ? 10 : 8;
    const other = Array.from({ length: second?.level ?? 0 }, (_, index) => ({ level: level + index + 1, classId: "second", spells: [] }));
    return { ...plan, build: { ...plan.build,
      ...(second && { classes: [owner, { ...second, id: "second", origin: { name: "Guard" }, spellcasting: "none" }] }),
      levels: [...plan.build.levels.map(row => ({ ...row, spells: row.level === chosenAt ? [spellId] : [] })), ...other],
      spellSources: [{ id: "book", origin: pcCatalogOrigin(klass), classId: owner.id,
        spells: [{ id: "chosen", name, spellId, level: rank, ...(className === "Wizard" && { inSpellbook: true }), availability: "preparable" }] }] } };
  }, LIN, monster);
  const [known] = (await t.sheet()).calculated.spells;
  const prepare = { kind: "setPrepared", sourceId: known.sourceId, spellId: known.id, prepared: true } as const;
  if (!known.prepared) await t.command(prepare);
  const sheet = await t.sheet();
  const [grant] = sheet.calculated.spells;
  return { t, sheet, grant, world, klass };
}

export async function preparedWizard(name: string, rank: number, level: number, monster: object = {}) {
  const { klass, ...cast } = await preparedCaster("Wizard", name, rank, level, monster);
  return { ...cast, wizard: klass };
}
