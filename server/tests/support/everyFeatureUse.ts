import { castOptionsOf } from "shared/domain/encounters/dnd5e/useAction/castOptions.js";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import { spentOn } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RowDataPacket } from "mysql2/promise";
import { describe, expect, test, vi } from "vitest";
import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { PcFeatureId, PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { UseResult } from "shared/domain/dnd5e/useRules.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { bindUse, extrasOf, heldUses, offeredUses, payerOf, type HeldUse, type UsesOption } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { landedOn, ownSteps, variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { FEATURE_USE_KEYS, featureUseGrants } from "src/imports/5etools/convert/featureUses/index.js";
import { resourceGrants, USE_RESTORE_KEYS } from "src/imports/5etools/convert/resourceGrants.js";
import { exchangeAmount, exchangePayers, pcExchange } from "shared/domain/encounters/dnd5e/pcUseRestore.js";
import { dnd5ePool } from "src/db.js";
import encounterRateLimiter from "src/socket/namespaces/encounters/encounterRateLimiter.js";
import { addEntity } from "../fixtures/encounters.js";
import { reviewed } from "../fixtures/lifecycle.js";
import { asToken } from "./http.js";
import { classWorld, type Answers } from "./pcClassPreview.js";
import { picks, pinnedClasses, pinnedData } from "./pinnedPcCatalog.js";
import { filled, historyOf, laterSteps, send, undo, type Affected, type Filled } from "./tryUse.js";
import { wizardEncounter } from "./wizardEncounter.js";

// Every use the import gives: a character of that class and level, as the import makes it, is offered it, sends it and takes it back.
// It follows the list of the uses, so a new one is covered as it is written. Needs the importer's cache, as pcFeatureValues does.

const cached = existsSync(join(pinnedData, "class/index.json"));

interface OptionRecord { name: string; source: string; featureType: string[]; prerequisite?: { level?: { level: number } }[] }
const optionRecords = cached ? (JSON.parse(readFileSync(join(pinnedData, "optionalfeatures.json"), "utf8")) as { optionalfeature: OptionRecord[] }).optionalfeature : [];
/** The class and subclass that take options of a family, by the book of the option. */
const TAKERS: { [family: string]: { [book: string]: string } } = {
  "MV:B": { phb: "fighter|phb|battle master|phb", tce: "fighter|phb|battle master|phb", xphb: "fighter|xphb|battle master|xphb", wow: "fighter|xphb|battle master|xphb" },
  RN: { tce: "fighter|phb|rune knight|tce" }, AS: { xge: "fighter|phb|arcane archer|xge", au: "fighter|xphb|arcane archer|au" }, ED: { phb: "monk|phb|four elements|phb" },
  MM: { phb: "sorcerer|phb", tce: "sorcerer|phb", xphb: "sorcerer|xphb" },
  EI: { xphb: "warlock|xphb", wow: "warlock|xphb", phb: "warlock|phb", xge: "warlock|phb", tce: "warlock|phb" },
};

/** The records of the feats and species that hold uses, as printed. */
interface OriginRecord { name: string; source: string }
const originRecords = (file: string, field: string, keys: readonly string[]) => (JSON.parse(readFileSync(join(pinnedData, file), "utf8")) as { [field: string]: OriginRecord[] })[field]
  .filter(row => keys.includes(`${row.name}|${row.source}`.toLowerCase()));

/** The feats whose use takes a spell slot, for a Wizard instead of the Fighter. */
const SLOT_FEATS = new Set(["feat:adept of the white robes|dsotdq"]);
/**
 * What an import key says of its owner: `subclassFeature:name|class|book|subclass|its book|level|book`, a class feature without the subclass.
 * An option (`optionalFeature:name|book`) names none: whoever `TAKERS` names takes it at the first level it can be had.
 * A Fighter takes the feats (`feat:name|book`), all together, and each species and lineage (`lineage:name|species|its book|book`) alone.
 */
interface Wanted { key: string; klass: string; book: string; subclass?: string; level: number; origin?: string }
/** A class whose subclass is fixed, so that it starts at that level, and the class whose features it has besides its own. */
const FIXED: { [klass: string]: { subclass: string; level: number; lender: [file: string, book: string] } | undefined } = {
  "death knight": { subclass: "ebon blade|wow", level: 3, lender: ["paladin", "XPHB"] },
};

function wanted(key: string): Wanted {
  const [kind, rest] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1).split("|").map(decodeURIComponent)];
  if (kind === "optionalFeature") {
    const record = optionRecords.find(row => row.name.toLowerCase() === rest[0] && row.source.toLowerCase() === rest[1]);
    const taker = record?.featureType.map(family => TAKERS[family]?.[rest[1]]).find(found => found);
    if (cached && !taker) throw new Error(`${key}: this test knows nobody who takes it.`);
    const [klass, book, ...subclass] = (taker ?? "||").split("|");
    // An invocation without a level comes with the first pick: at level 2 before 2024.
    const first = record?.featureType.includes("MM") && book === "xphb" || record?.featureType.includes("EI") && book === "phb" ? 2 : 3;
    return { key, klass, book, subclass: subclass.join("|"), level: record?.prerequisite?.[0].level?.level ?? first };
  }
  if (SLOT_FEATS.has(key)) return { key, klass: "wizard", book: "xphb", level: 5, origin: "feats for a caster" };
  if (kind === "feat" || kind === "species" || kind === "lineage") return { key, klass: "fighter", book: "xphb", level: 5, origin: kind === "feat" ? "feats" : key };
  if (kind !== "classFeature" && kind !== "subclassFeature") throw new Error(`${key}: this test makes no character that holds a ${kind}.`);
  const [, klass, book, ...more] = rest;
  const fixed = FIXED[klass];
  const subclass = kind === "subclassFeature" ? `${more[0]}|${more[1]}` : fixed?.subclass;
  return { key, klass, book, level: Math.max(Number(more.at(-2)), fixed?.level ?? 1), ...(subclass && { subclass }) };
}
function groups<T>(rows: readonly T[], keyOf: (row: T) => string) {
  const made = new Map<string, T[]>();
  for (const row of rows) made.set(keyOf(row), [...made.get(keyOf(row)) ?? [], row]);
  return made;
}
/** A lineage without its own uses: it has those of its species, and pays them as that would. */
const HEIR = "lineage:dragonborn (red)|dragonborn|xphb|xphb";
/** One case for each class and each subclass, so that a busy machine reaches no time limit. */
// A Fighter with every feat has no slot to pay with, so a feat's price is the unit tests' alone.
const bought = new Set(USE_RESTORE_KEYS.filter(key => !key.startsWith("feat:")));
const holders = [...groups([...new Set([...FEATURE_USE_KEYS, ...bought]), HEIR].map(wanted), ({ klass, book, subclass, origin }) => origin ?? [klass, book, subclass].filter(Boolean).join(" "))];

type Record = { name: string; source: string; shortName: string; classSource: string };
/** The file of a class, with the names of it and its subclass as they are printed. */
function printed({ klass, book, subclass: wantedOne }: Wanted) {
  for (const file of readdirSync(join(pinnedData, "class"))) {
    const [, name] = /^class-(.+)\.json$/.exec(file) ?? [];
    if (!name) continue;
    const { class: classes = [], subclass = [] } = JSON.parse(readFileSync(join(pinnedData, "class", file), "utf8")) as { class?: Record[]; subclass?: Record[] };
    const record = classes.find(row => row.name.toLowerCase() === klass && row.source.toLowerCase() === book);
    if (record) return { file: name, record, subclass: subclass.find(row => row.classSource === record.source && `${row.shortName}|${row.source}`.toLowerCase() === wantedOne) };
  }
  throw new Error(`No class ${klass} (${book}).`);
}

const HERO = 0;

async function importedClass(wantedOne: Wanted, uses: readonly Wanted[]) {
  const { file, record, subclass } = printed(wantedOne);
  const lender = FIXED[wantedOne.klass]?.lender;
  const app = await classWorld(() => pinnedClasses([file, record.source, ...subclass ? [`${subclass.shortName}|${subclass.source}`] : []], ...lender ? [lender] : []), undefined,
    { optionalFeatures: optionRecords.filter(row => row.featureType.some(family => Object.hasOwn(TAKERS, family))), ...originsOf(uses) });
  const klass = await app.named("class", record.name, record.source);
  const own = subclass && await app.named("subclass", subclass.name, subclass.source);
  const { templateId } = ((await asToken(app.http.post("/api/dnd5e/entities"), app.gm.token)
    .send({ data: { name: "Ghoul", role: "creature", creatureType: "undead", hp: 200 }, placement: { campaignIds: null, hidden: false } }).expect(201)).body as { entity: { templateId: number } }).entity;
  // A counter by Intelligence can be empty without a bonus.
  const { revisions, build, entity } = await app.read();
  await app.save({ expectedRevision: revisions.build, build, entity: { abilityScores: { ...entity.abilityScores, int: 16 } } }).expect(200);
  // Some uses belong to a single answer on the granted feature itself.
  const branches: Answers = [...app.options.values()].flatMap(option => (option.metadata.uses ?? []).flatMap(({ branch, name }) =>
    branch ? [[option, [picks(`branch.${branch.groupId}`, [branch.alternativeId, name])]] as Answers[number]] : []));
  const required = new Set([...app.options.values()].flatMap(option => option.metadata.uses?.flatMap(use => use.requiresFeature ?? []) ?? []));
  const prerequisites: Answers = [...app.options.values()].flatMap(owner => owner.choices.flatMap(choice => {
    if (choice.kind !== "catalog") return [];
    const target = choice.options.find(row => required.has(app.options.get(row.id)?.name ?? ""));
    return target ? [[owner, [picks(choice.key, [`option:${target.id}`, app.options.get(target.id)!.name, { catalogId: target.id }])]] as Answers[number]] : [];
  }));
  const levelUp = async (level: number, answers: Answers) => {
    const sheet = await app.level(klass, level, own, [...answers, ...branches, ...prerequisites]);
    return wantedOne.origin ? takeOrigins(app, uses) : sheet;
  };
  return { ...app, levelUp, templateId };
}

/** The ability a feat raises, where its DC follows it. */
const ABILITY: { [feat: string]: [value: string, label: string] | undefined } = { "feat:poisoner|xphb": ["int", "Intelligence"] };
const recordOf = (key: string) => key.startsWith("lineage:") ? key.split("|").slice(1, 3).join("|") : key.slice(key.indexOf(":") + 1);
function originsOf(uses: readonly Wanted[]) {
  const keys = (feats: boolean) => uses.filter(({ key, origin }) => origin && key.startsWith("feat:") === feats).map(({ key }) => recordOf(key));
  return { feats: originRecords("feats.json", "feat", keys(true)), races: originRecords("races.json", "race", keys(false)) };
}
/** Gives the character these feats, or the species with its lineage, as their choosers do. */
async function takeOrigins(app: Awaited<ReturnType<typeof classWorld>>, uses: readonly Wanted[]) {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id, import_key FROM dnd5e.pc_catalog_options");
  const option = (key: string) => app.options.get((rows as { id: number; import_key: string }[]).find(row => row.import_key === key)!.id)!;
  for (const { key } of uses) {
    if (key.startsWith("feat:")) {
      const feat = option(key), featureId = `feat-${feat.id}` as PcFeatureId;
      await app.take([{ option: feat, featureId }], ABILITY[key] ? [[feat, [picks("ability-1", ABILITY[key])]]] : [], build => ({ ...build, features: [...build.features, { id: featureId, name: feat.name, source: pcCatalogOrigin(feat), category: "feat", choices: [], paragraphs: [] }] }));
      continue;
    }
    const species = option(`species:${recordOf(key)}`), lineage = key.startsWith("lineage:") ? option(key) : undefined;
    await app.take([{ option: species }], lineage && [[species, [picks("lineage", [`option:${lineage.id}`, lineage.name, { catalogId: lineage.id }])]]], build => ({ ...build, species: { ...pcCatalogOrigin(species), choices: [] } }));
  }
  return app.read();
}

/** The features of these that the character has to choose, each with who asks for it and how many it lets them take. */
async function chosen({ options }: Awaited<ReturnType<typeof importedClass>>, uses: readonly Wanted[]) {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id, import_key FROM dnd5e.pc_catalog_options");
  const ids = new Map((rows as { id: number; import_key: string }[]).map(row => [row.import_key, row.id]));
  return uses.flatMap(({ key, level }) => {
    const id = ids.get(key), target = id === undefined ? undefined : options.get(id);
    const [asked] = [...options.values()].flatMap(owner => owner.choices.flatMap(choice => choice.kind === "catalog" && choice.options.some(row => row.id === id)
      || choice.kind === "optionalFeature" && choice.level === level && choice.filter.families.some(family => target?.families?.includes(family)) ? [{ owner, choice }] : []));
    return asked && target ? [{ key, target, ...asked }] : [];
  });
}
type Chosen = Awaited<ReturnType<typeof chosen>>;
/** One of a package of features is taken by naming the package. */
const answersOf = (taken: Chosen): Answers => [...groups(taken, ({ owner }) => String(owner.id)).values()].map(own => [own[0].owner,
  [...groups(own, ({ choice }) => choice.key)].map(([key, rows]) => {
    const { branch, label } = rows[0].choice;
    return branch ? picks(`branch.${branch.groupId}`, [branch.alternativeId, label])
      : picks(key, ...rows.map(({ target }): [string, string, { catalogId: number }] => [`option:${target.id}`, target.name, { catalogId: target.id }]));
  })]);
/** The choices of one character after another, so that each feature is taken by one of them. A later choice can have to follow an earlier one of its name. */
function characters(all: Chosen): Chosen[] {
  const made: Chosen[] = [[]];
  for (const one of all) {
    // Who took another package cannot answer the later question about it with this one.
    const against = (taken: Chosen) => taken.some(({ choice }) => choice.branch?.groupId === one.choice.key && choice.label !== one.target.name
      // Nor can one hold both sides of a replacement, such as an older companion and the one that replaces it.
      || !!one.choice.branch && choice.branch?.groupId === one.choice.branch.groupId && choice.branch.alternativeId !== one.choice.branch.alternativeId);
    const open = made.filter(taken => !against(taken) && taken.filter(({ owner, choice }) => owner.id === one.owner.id && choice.key === one.choice.key).length < one.choice.count);
    const room = open.find(taken => taken.some(({ target }) => target.name === one.target.name)) ?? open.at(0);
    if (room) room.push(one);
    else made.push([one]);
  }
  return made;
}

/** A fight of the character with two others, all of them hurt. The sheet cannot be levelled while it lasts. */
async function fight(app: Awaited<ReturnType<typeof importedClass>>) {
  const board = await wizardEncounter(app), { templateId } = app;
  await board.board.send([addEntity(templateId), addEntity(templateId)]);
  const state = board.stored;
  const members = (await state()).entityStates.map(row => ({ instanceId: row.instanceId, templateId: row.templateId }));
  await board.board.send(members.map(({ instanceId }) => ({ type: "setCurrentHp", values: { targetId: instanceId, hp: instanceId === HERO ? 3 : 30 } })));
  const end = async () => board.board.send(await reviewed(board.encounterId, "endCombat"));

  /** Everything a use can change, but for the revisions that every write moves. */
  const seen = async () => {
    const { entityStates, effects, spends } = await state();
    const { calculated } = await app.read();
    return JSON.parse(JSON.stringify({ entityStates, spends: spends ?? {}, effects: effects?.applications ?? [], notices: effects?.followUps ?? [], left: calculated.pools.map(({ id, current }) => [id, current]) }, (key, value: unknown) =>
      key === "revision" || key === "controllerRevision" ? undefined : value)) as object;
  };
  const [actor, ...others] = members;
  return { ...app, board, state, actor, others, seen, end };
}
type Table = Awaited<ReturnType<typeof fight>>;

/** The use with its extras as the sheet and the import have it. A price by content is asked for each content alone, as the counter of a low level holds no more. */
function requests(t: Table, board: DnD5eEncounterState, sheet: PcSheet, main: HeldUse, extras: HeldUse[]) {
  const options = [main, ...extras].map(({ option }): UsesOption => ({ ...option, uses: sheet.featureCatalog?.[option.id]?.uses }));
  const pick = ({ feature, use, option }: HeldUse) => ({ featureId: feature.id, use: use.key, option });
  const payer = payerOf(sheet, main), held = heldConcentration(normalizeEffects(rosterState(board)), HERO);
  const intent: Filled = {
    source: { kind: "feature", ...pick(main), ...(extras.length && { with: extras.map(extra => ({ ...pick(extra),
      ...(variantsOf(extra.use)?.asked && { variant: extra.use.effect!.variants![0].key }) })) }) },
    payment: payer ? { kind: "pool", poolId: payer.id } : { kind: "none" },
  };
  const bound = bindUse(sheet, { runId: "", actor: t.actor, rows: [], totals: [], added: [], effect: null, ...intent }, { options });
  if (!bound.ok) throw new Error(`not opened: ${bound.message}`);
  const { use } = bound;
  if ((use.concentration || use.endsConcentration) && (held.manual || held.applications.length)) intent.replaces = held;
  const landed: Affected = rows => rows.filter(row => row.step < ownSteps(use.rules) && landedOn(use.rules, row)).map(row => row.target);
  const { per } = main.use.cost ?? {};
  const contents = !per ? [undefined] : [...per.hp ? [({ kind }: UseResult) => kind !== "end"] : [], ...per.condition ? [({ kind }: UseResult) => kind !== "heal"] : []];
  return contents.map(counts => filled(t, board, use, intent, landed, counts));
}

/** The uses this very record gives the character. Another level of the feature may have its name. */
async function usesOf(sheet: PcSheet, key: string) {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants(key, metadata);
  if (!metadata.uses?.length) throw new Error("not opened: the import gives this record no use");
  const [[option]] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?", [key]);
  const held = heldUses(sheet).filter(use => use.option.id === option?.id);
  const missing = metadata.uses.filter(use => (!use.requiresBook || use.requiresBook === sheet.build.classes[0].origin.book) && !held.some(own => own.use.key === use.key)).map(use => use.key);
  if (missing.length) throw new Error(`not opened: the character does not hold ${missing.join(", ")}`);
  return held;
}

async function useAndUndo(t: Table, main: HeldUse, extras: HeldUse[] = []) {
  // Something for it to end.
  const ended = [main, ...extras].flatMap(({ use }) => use.steps).flatMap(({ results }) => results).find(result => result.kind === "end");
  if (ended) await t.board.board.send({ type: "effect", values: { type: "apply", source: HERO, targets: [t.actor, ...t.others].map(({ instanceId }) => ({ instanceId })),
    preset: { name: "Before", conditions: [{ name: ended.conditions?.[0] ?? "poisoned" }] } } });
  const before = await t.seen();
  const sheet = await t.read();
  for (const request of requests(t, await t.state(), sheet, main, extras)) {
    const operation = await send(t, request);
    if (main.use.timing === "reaction" && main.use.cost?.amount) {
      const after = await t.state();
      expect(spentOn(after, after.entityStates.find(member => member.instanceId === HERO)!, "reaction")).toHaveLength(1);
      expect(payerOf(await t.read(), main)!.current).toBe(payerOf(sheet, main)!.current - main.use.cost.amount);
    }
    expect(await t.seen(), "it changed nothing").not.toEqual(before);
    await laterSteps(t, main.use, owner => owner.kind === "feature" && owner.key === main.use.key);
    await undo(t, operation, before);
  }
}

const grantsUses = (key: string) => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants(key, metadata);
  return !!metadata.uses?.length;
};

/** Spends each counter that this record's slot or points give a use of back, buys one with every kind of payer, and takes that back. */
async function buyBack(t: Table, key: string) {
  const metadata: PcCatalogMetadata = {};
  resourceGrants(key, metadata, [], message => { throw new Error(message); });
  for (const { resourceKey, price, again } of metadata.useRestores!) {
    const revisions = async () => { const { build, play } = (await t.read()).revisions; return { build, play }; };
    const left = async (id: string) => (await t.read()).calculated.pools.find(pool => pool.id === id)?.current;
    const first = await t.read();
    const counter = first.build.pools.find(pool => pool.resourceKey === resourceKey && pcExchange(first.build, pool.id));
    if (!counter) throw new Error(`not offered: ${resourceKey}`);
    const exchange = pcExchange(first.build, counter.id)!;
    const all = await left(counter.id);
    const buy = (payerId: PcPoolId) => revisions().then(expected => t.board.send([{ type: "useTrade", values: { targetId: HERO, command: { kind: "exchangePool", poolId: counter.id, payerId, expected }, spends: null } }], undefined, true) as Promise<{ success: boolean }>);
    const payers = exchangePayers(exchange, first.calculated.pools).filter(pool => pool.capacity), able = new Set<string>(payers.map(({ id }) => id));
    if (!payers.length) throw new Error(`nothing can pay for ${resourceKey}`);
    const full = await t.seen();
    expect((await buy(payers[0].id)).success, "nothing is spent yet").toBe(false);
    await t.command({ kind: "spendPool", poolId: counter.id, amount: 1, expected: await revisions() }).expect(200);
    const before = await t.seen();
    for (const pool of first.calculated.pools.filter(({ id, kind }) => !able.has(id) && (kind === "slot" || kind === "pact"))) {
      expect((await buy(pool.id)).success, `${pool.id} paid`).toBe(false);
    }
    for (const payer of payers) {
      const had = (await left(payer.id))!, amount = price.kind === "points" ? price.amount : 1;
      expect(await buy(payer.id), payer.id).toEqual({ success: true });
      expect([await left(payer.id), await left(counter.id)]).toEqual([had - amount, all! - (again ? 1 : 0)]);
      expect(exchangeAmount(exchange)).toBe(amount);
      await undo(t, (await historyOf(t))[0].operationId, before);
    }
    // An empty payer buys nothing.
    const [{ id, current }] = payers;
    await t.command({ kind: "spendPool", poolId: id, amount: current, expected: await revisions() }).expect(200);
    const empty = await t.seen();
    expect((await buy(id)).success, "an empty one paid").toBe(false);
    expect(await t.seen()).toEqual(empty);
    await t.command({ kind: "restorePool", poolId: id, amount: current, expected: await revisions() }).expect(200);
    await t.command({ kind: "restorePool", poolId: counter.id, amount: 1, expected: await revisions() }).expect(200);
    expect(await t.seen()).toEqual(full);
  }
}

/** Brings the character to each level at which the books give one of these, and tries it there. */
async function tryAll(app: Awaited<ReturnType<typeof importedClass>>, uses: readonly Wanted[], answers: Answers, failed: { [use: string]: string }) {
  for (const group of groups([...uses].sort((a, b) => a.level - b.level), ({ level }) => String(level)).values()) {
    const sheet = await app.levelUp(group[0].level, answers), t = await fight(app);
    for (const { key } of group) {
      if (bought.has(key)) await buyBack(t, key).catch((error: Error) => { failed[`${key} / bought back`] = error.message; });
      if (!grantsUses(key) && bought.has(key)) continue;
      const own = await usesOf(sheet, key).catch((error: Error) => { failed[key] = error.message; return []; });
      for (const held of own) {
        try {
          if (held.use.onCast) {
            // The sheetCast and pcWinterWalker tables exercise payment and replay.
            if (typeof held.use.onCast === "object" && held.use.cost) {
              const choice = castOptionsOf(sheet, { name: "Light" }, 0).find(row => row.pick.featureId === held.feature.id && row.pick.use === held.use.key);
              expect(choice?.payers[0]?.label).toBe(held.use.onCast.group === "metamagic" ? "Sorcery Points" : held.use.name);
            }
            expect(offeredUses(sheet).some(main => main.use === held.use)).toBe(false);
            continue;
          }
          if (held.use.casts) {
            // castTerms.int casts it, as what happens is the chosen spell's.
            expect(offeredUses(sheet).some(main => main.use === held.use)).toBe(true);
            continue;
          }
          const mains = held.use.with === undefined ? [held] : offeredUses(sheet).filter(main => extrasOf(sheet, main).some(extra => extra.feature.id === held.feature.id && extra.use.key === held.use.key));
          if (!mains.length) throw new Error(`not opened: the character has no use ${held.use.with} to choose it with`);
          for (const main of mains) await useAndUndo(t, main, main === held ? [] : [held]);
        } catch (error) {
          failed[`${key} / ${held.use.key}`] = error instanceof Error ? error.message : String(error);
        }
      }
    }
    await t.end();
  }
}

/**
 * The cases of one test file. All files named `everyFeatureUse.*` beside it share them, each case in one of them, so that they
 * can run on several workers. To share them further, copy a file.
 */
export const featureUseTests = (testUrl: string) => describe.skipIf(!cached)("every use of the imported features is offered, sent and undone", () => {
  const file = fileURLToPath(testUrl);
  const files = readdirSync(dirname(file)).filter(name => /^everyFeatureUse\..+\.int\.test\.ts$/.test(name)).sort();
  const part = files.indexOf(basename(file));
  if (part < 0) throw new Error(`${file} has no part of the cases.`);
  if (part === 0) {
    test("Cutting Words and the gift before it return both dice through separate Undos or a single Rewind", async () => {
      const lore = wanted("subclassFeature:cutting words|bard|xphb|lore|xphb|3|xphb");
      const app = await importedClass(lore, [lore]);
      const { revisions, entity, build } = await app.read();
      await app.save({ expectedRevision: revisions.build, build, entity: { abilityScores: { ...entity.abilityScores, cha: 16 } } }).expect(200);
      const sheet = await app.levelUp(3, []), t = await fight(app);
      const [gift] = await usesOf(sheet, "classFeature:bardic inspiration|bard|xphb|1|xphb");
      const [cut] = await usesOf(sheet, lore.key);
      const dice = async () => payerOf(await app.read(), gift)!.current;
      const before = await t.seen(), full = await dice();
      const play = async (main: HeldUse) => send(t, requests(t, await t.state(), await app.read(), main, [])[0]);
      for (const rewind of [false, true]) {
        const first = await play(gift);
        expect(await dice()).toBe(full - 1);
        const inspired = await t.seen();
        const second = await play(cut);
        expect(await dice()).toBe(full - 2);
        if (rewind) {
          const review = (await asToken(app.http.get(`/api/dnd5e/encounters/${t.board.encounterId}/history/${first}/rewind-preview`), app.gm.token)
            .query({ kind: "rewind" }).expect(200)).body as RewindPreview;
          if (!review.ok) throw new Error(JSON.stringify(review));
          expect(await t.board.send([{ type: "history", values: review.preview }], review.preview.version, true)).toEqual({ success: true });
          expect(await t.seen()).toEqual(before);
        } else {
          await undo(t, second, inspired);
          expect(await dice()).toBe(full - 1);
          await undo(t, first, before);
        }
        expect(await dice()).toBe(full);
      }
      await t.end();
    });
  }
  test.each(holders.filter((_, index) => index % files.length === part))("%s", async (_, uses) => {
    // The test sends more in a second than a table may.
    vi.spyOn(encounterRateLimiter, "isRateLimited").mockReturnValue(false);
    const failed: { [use: string]: string } = {};
    const app = await importedClass(uses[0], uses);
    const choices = await chosen(app, uses), byChoice = new Set(choices.map(({ key }) => key));
    const [first = [], ...others] = characters(choices);
    const takes = (taken: Chosen) => ({ key }: Wanted) => taken.some(row => row.key === key);
    await tryAll(app, uses.filter(one => !byChoice.has(one.key) || takes(first)(one)), answersOf(first), failed);
    for (const taken of others) {
      const own = uses.filter(takes(taken)), other = await importedClass(uses[0], uses);
      await tryAll(other, own, answersOf(await chosen(other, own)), failed);
    }
    expect(failed).toEqual({});
  }, 60_000);
});
