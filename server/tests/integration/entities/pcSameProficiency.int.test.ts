import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcFeatureChoice, PcOriginCustom, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcOpenSubstitutes, pcSubstitutesForReview } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

type Named = { name: string; source: string };
const record = (file: string, field: string, name: string, source = 'PHB') =>
  (JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as Record<string, Named[]>)[field]
    .find(entry => entry.name === name && entry.source === source)!;

const records = () => ({
  races: [record('races.json', 'race', 'Half-Orc'), record('races.json', 'race', 'Tabaxi', 'MPMM')],
  backgrounds: [
    record('backgrounds.json', 'background', 'Soldier'), record('backgrounds.json', 'background', 'Soldier', 'XPHB'),
    record('backgrounds.json', 'background', 'Criminal'), record('backgrounds.json', 'background', 'Acolyte'),
    record('backgrounds.json', 'background', 'Haunted One', 'VRGR'), record('backgrounds.json', 'background', 'Urban Bounty Hunter', 'SCAG'),
    record('backgrounds.json', 'background', 'House Agent', 'ERLW'),
  ],
  classFile: pinnedClasses(['rogue', 'PHB']),
  baseItems: [
    { name: "Thieves' Tools", source: 'PHB', type: 'T' }, { name: "Navigator's Tools", source: 'PHB', type: 'T' },
    { name: "Smith's Tools", source: 'PHB', type: 'AT' }, { name: 'Lute', source: 'PHB', type: 'INS' }, { name: 'Dice Set', source: 'PHB', type: 'GS' },
  ],
});

async function world(earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld(records(), earlier);
  const option = async (kind: Parameters<typeof made.option>[0], name: string, source = 'PHB') => {
    const [rows] = await (await import('src/db.js')).dnd5ePool.execute('SELECT id FROM dnd5e.pc_catalog_options WHERE kind = ? AND name = ? AND source = ?', [kind, name, source]);
    return made.detail((rows as { id: number }[])[0].id);
  };
  /** The answer key of the substitute for one of the option's fixed grants. */
  const instead = (target: PcCatalogOptionDetail, value: string) => {
    const grant = [...target.metadata.proficiencies ?? [], ...target.metadata.startingProficiencies ?? []].find(entry => entry.value === value)!;
    return target.choices.find(choice => choice.kind === 'proficiency' && choice.substituteFor === grant.grantId)!.key;
  };
  const open = (target: PcCatalogOptionDetail, sheet: PcSheet) => pcOpenSubstitutes(target, {
    build: sheet.build, characterLevel: 1, ...(target.kind === 'class' ? { classId: ID } : {}),
  });
  /** The build holding `target` as a new species, background or class. */
  const holding = (build: PcBuild, entity: PcSheet['entity'], target: PcCatalogOptionDetail): PcBuild =>
    target.kind === 'class' ? made.levelTo({ build, entity, revisions: { build: 0 } } as PcSheet, target, 1).build
      : { ...build, [target.kind]: pcBuildOrigin(target) };
  /** The request a preview sends for a new take, after the earlier takes of the same save gave `held`. */
  const request = (build: PcBuild, entity: PcSheet['entity'], target: PcCatalogOptionDetail, selections: PcFeatureChoice[], held: PcBuild = build) => {
    const classId = target.kind === 'class' ? ID : undefined;
    const { lines } = resolveAcquirePlan(target, { build: held, entity, characterLevel: 1, classId, selections, taking: true });
    return { optionId: target.id, ...(classId ? { classId, classLevel: 1 } : {}), ...(selections.length ? { selections } : {}),
      keys: lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key) };
  };
  const send = async (target: PcCatalogOptionDetail, selections: PcFeatureChoice[] = []) => {
    const sheet = await made.read();
    const build = holding(sheet.build, sheet.entity, target);
    return made.save({ expectedRevision: sheet.revisions.build, build, acquire: [request(build, sheet.entity, target, selections)] });
  };
  const take = async (target: PcCatalogOptionDetail, selections: PcFeatureChoice[] = []) => {
    const response = await send(target, selections);
    expect([response.status, response.body.details]).toEqual([200, undefined]);
    return made.read();
  };
  const change = async (kind: 'species' | 'background', to: PcCatalogOptionDetail, all: PcCatalogOptionDetail[]) => {
    const sheet = await made.read();
    const plan = resolveChangePlan(sheet, { kind, to: { name: to.name, catalogId: to.id } }, new Map(all.map(entry => [entry.id, entry])));
    await made.save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity, acquire: [{ optionId: to.id, keys: [] }] }).expect(200);
    return made.read();
  };
  /** Saves the background with these custom parts, a typed one unless the character holds a Compendium one. */
  const custom = async (parts: PcOriginCustom | undefined) => {
    const { build, revisions } = await made.read();
    const background = { ...build.background ?? { name: 'Lamplighter' }, custom: parts };
    if (!parts) delete background.custom;
    await made.save({ expectedRevision: revisions.build, build: { ...build, background } }).expect(200);
    return made.read();
  };
  return { ...made, records, option, instead, open, holding, request, send, take, change, custom };
}

const skills = (sheet: PcSheet) => Object.entries(sheet.build.skills).filter(([, skill]) => skill?.rank === 'proficient').map(([name]) => name).sort();

describe.skipIf(!existsSync(join(pinnedData, 'class/class-rogue.json')))('the same skill or tool from two fixed 2014 grants (C14-6)', () => {
  test('the option taken second is asked for another skill in either order, and the answer goes with it', async () => {
    const { option, instead, open, send, take, change, read, save, hide, owner, detail } = await world();
    const [orc, soldier, acolyte] = [await option('species', 'Half-Orc'), await option('background', 'Soldier'), await option('background', 'Acolyte')];
    const key = instead(soldier, 'intimidation');
    await take(orc);
    let sheet = await take(soldier);
    expect(open(soldier, sheet)).toEqual([key]);
    expect(open(orc, sheet)).toEqual([]);
    // A later save asks the species nothing: once per duplicate.
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, training: { ...sheet.build.training, languages: ['Orc'] } } }).expect(200);
    expect([open(orc, await read()), open(soldier, await read())]).toEqual([[], [key]]);

    // A held skill is no substitute, and the answer saved on the sheet is asked once.
    await change('background', acolyte, [orc, soldier, acolyte]);
    expect((await send(soldier, [picks(key, ['skill:athletics', 'Athletics'])])).status).toBe(400);
    sheet = await take(soldier, [picks(key, ['skill:arcana', 'Arcana'])]);
    expect(skills(sheet)).toEqual(['arcana', 'athletics', 'intimidation']);
    expect(sheet.build.background?.choices).toEqual([picks(key, ['skill:arcana', 'Arcana'])]);

    // A hidden species is not named to the player.
    await hide(orc.id);
    expect(JSON.stringify((await detail(soldier.id, owner.token)).choices)).not.toContain('Half-Orc');
    expect(open(soldier, await read(owner.token))).toEqual([key]);
    await hide(orc.id, false);

    sheet = await change('background', acolyte, [orc, soldier, acolyte]);
    // The change takes the background's answer back; the species keeps the value. The new background's lines are not ticked.
    expect(skills(sheet)).toEqual(['intimidation']);
    expect(sheet.build.background?.choices ?? []).toEqual([]);
  });

  test('the species taken second is the one asked, and changing it takes its answer back', async () => {
    const { option, instead, open, take, change } = await world();
    const [orc, soldier, tabaxi] = [await option('species', 'Half-Orc'), await option('background', 'Soldier'), await option('species', 'Tabaxi', 'MPMM')];
    const key = instead(orc, 'intimidation');
    await take(soldier);
    let sheet = await take(orc, [picks(key, ['skill:arcana', 'Arcana'])]);
    expect([open(orc, sheet), open(soldier, sheet)]).toEqual([[key], []]);
    expect(skills(sheet)).toEqual(['arcana', 'athletics', 'intimidation']);
    sheet = await change('species', tabaxi, [orc, soldier, tabaxi]);
    expect(skills(sheet)).toEqual(['athletics', 'intimidation']);
    expect(open(tabaxi, sheet)).toEqual([]);
  });

  test('the background taken after the Rogue is asked for another tool, and changing it keeps what the Rogue gave', async () => {
    const { option, instead, open, read, levelTo, save, take, change } = await world();
    const [rogue, criminal, acolyte] = [await option('class', 'Rogue'), await option('background', 'Criminal'), await option('background', 'Acolyte')];
    const key = instead(criminal, "thieves' tools");
    await save(levelTo(await read(), rogue, 1)).expect(200);
    let sheet = await take(criminal, [picks(key, ['tool:lute', 'Lute'])]);
    expect([open(rogue, sheet), open(criminal, sheet)]).toEqual([[], [key]]);
    expect([...sheet.build.training.tools].sort()).toEqual(['Lute', "Thieves' Tools"]);
    sheet = await change('background', acolyte, [rogue, criminal, acolyte]);
    expect(sheet.build.training.tools).toEqual(["Thieves' Tools"]);
  });

  test('a 2024 option taken second never asks, and a 2014 one taken second beside it does', async () => {
    const first = await world();
    const [orc, modern] = [await first.option('species', 'Half-Orc'), await first.option('background', 'Soldier', 'XPHB')];
    expect(modern.choices.filter(choice => choice.kind === 'proficiency' && choice.substituteFor)).toEqual([]);
    await first.take(orc);
    expect(first.open(modern, await first.take(modern))).toEqual([]);

    const second = await world();
    const [species, background] = [await second.option('species', 'Half-Orc'), await second.option('background', 'Soldier', 'XPHB')];
    await second.take(background);
    expect(second.open(species, await second.take(species))).toEqual([second.instead(species, 'intimidation')]);
  });

  test('a species, background and class taken in one save each answer their own duplicate', async () => {
    const { option, instead, open, holding, request, save, read, undo } = await world();
    const [tabaxi, criminal, rogue] = [await option('species', 'Tabaxi', 'MPMM'), await option('background', 'Criminal'), await option('class', 'Rogue')];
    const [skillKey, toolKey] = [instead(criminal, 'stealth'), instead(rogue, "thieves' tools")];
    const sheet = await read();
    const species = holding(sheet.build, sheet.entity, tabaxi);
    const background = holding(species, sheet.entity, criminal);
    const build = holding(background, sheet.entity, rogue);
    const held: PcBuild = { ...build, skills: { stealth: { rank: 'proficient' } }, training: { ...build.training, tools: ["Thieves' Tools"] } };
    const saved = await save({ expectedRevision: sheet.revisions.build, build, acquire: [
      request(build, sheet.entity, tabaxi, []),
      request(build, sheet.entity, criminal, [picks(skillKey, ['skill:arcana', 'Arcana'])], { ...held, training: build.training }),
      request(build, sheet.entity, rogue, [picks(toolKey, ['tool:lute', 'Lute'])], held),
    ] });
    expect([saved.status, saved.body.details]).toEqual([200, undefined]);
    let after = await read();
    expect(after.build.skills.arcana?.rank).toBe('proficient');
    expect([...after.build.training.tools].sort()).toEqual(['Lute', "Thieves' Tools"]);
    expect([open(tabaxi, after), open(criminal, after), open(rogue, after)]).toEqual([[], [skillKey], [toolKey]]);

    // Undo of the class takes its substitute back and leaves the background its tools.
    after = await undo(1, [tabaxi, criminal, rogue]);
    expect(after.build.classes).toEqual([]);
    expect(after.build.training.tools).toEqual(["Thieves' Tools"]);
    expect(after.build.skills.arcana?.rank).toBe('proficient');
  });

  test('two duplicates ask two questions that cannot share a value', async () => {
    const { option, instead, open, save, read, take, send } = await world();
    const [orc, soldier] = [await option('species', 'Half-Orc'), await option('background', 'Soldier')];
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { athletics: { rank: 'proficient' } } } }).expect(200);
    await take(orc);
    const keys = [instead(soldier, 'athletics'), instead(soldier, 'intimidation')];
    expect((await send(soldier, keys.map(key => picks(key, ['skill:arcana', 'Arcana'])))).status).toBe(400);
    const after = await take(soldier, [picks(keys[0], ['skill:arcana', 'Arcana']), picks(keys[1], ['skill:history', 'History'])]);
    expect(open(soldier, after).sort()).toEqual([...keys].sort());
    expect(skills(after)).toEqual(['arcana', 'athletics', 'history', 'intimidation']);
  });

  test('a class or species with a closed substitute keeps no custom skill or tool the background gave up (C14-6-R1)', async () => {
    const first = await world();
    await first.save(first.levelTo(await first.read(), await first.option('class', 'Rogue'), 1)).expect(200);
    const tools = async (parts: PcOriginCustom | undefined) => [...(await first.custom(parts)).build.training.tools].sort();
    expect(await tools({ tools: ['Lute'] })).toEqual(['Lute', "Thieves' Tools"]);
    expect(await tools({ tools: ['Dice Set'] })).toEqual(['Dice Set', "Thieves' Tools"]);
    expect(await tools(undefined)).toEqual(["Thieves' Tools"]);

    const second = await world();
    await second.take(await second.option('species', 'Half-Orc'));
    expect(skills(await second.custom({ skills: ['history', 'medicine'] }))).toEqual(['history', 'intimidation', 'medicine']);
    expect(skills(await second.custom({ skills: ['arcana', 'nature'] }))).toEqual(['arcana', 'intimidation', 'nature']);
    expect(skills(await second.custom(undefined))).toEqual(['intimidation']);
  });

  test("a custom skill given up stays while the species' answered substitute gives it (C14-6-R1)", async () => {
    const { option, instead, save, read, take, custom } = await world();
    const orc = await option('species', 'Half-Orc');
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { intimidation: { rank: 'proficient' } } } }).expect(200);
    await take(orc, [picks(instead(orc, 'intimidation'), ['skill:arcana', 'Arcana'])]);
    await custom({ skills: ['arcana', 'medicine'] });
    expect(skills(await custom({ skills: ['history', 'nature'] }))).toEqual(['arcana', 'history', 'intimidation', 'nature']);
  });

  test('an unanswered question closes when the first source goes, and the source taken again is the one asked (C14-6-R2)', async () => {
    const { option, instead, open, read, save, take, change } = await world();
    const [orc, soldier, tabaxi, acolyte] = [await option('species', 'Half-Orc'), await option('background', 'Soldier'), await option('species', 'Tabaxi', 'MPMM'), await option('background', 'Acolyte')];
    const all = [orc, soldier, tabaxi, acolyte];
    const key = instead(soldier, 'intimidation');
    await take(orc);
    expect(open(soldier, await take(soldier))).toEqual([key]);

    let sheet = await change('species', tabaxi, all);
    expect(skills(sheet)).toEqual(['athletics', 'intimidation']);
    expect(open(soldier, sheet)).toEqual([]);
    const late = await save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [{ optionId: soldier.id, selections: [picks(key, ['skill:arcana', 'Arcana'])], keys: [`${soldier.id}:skill:choice.${key}.skill:arcana`] }] });
    expect(late.status).toBe(400);

    sheet = await change('species', orc, all);
    expect([open(orc, sheet), open(soldier, sheet)]).toEqual([[instead(orc, 'intimidation')], []]);
    // Each still holds the value for the other, and it goes with the last of them.
    sheet = await change('background', acolyte, all);
    expect(skills(sheet)).toEqual(['intimidation']);
    expect(open(orc, sheet)).toEqual([]);
    const bare = { ...sheet.build };
    delete bare.species;
    await save({ expectedRevision: sheet.revisions.build, build: bare }).expect(200);
    expect(skills(await read())).toEqual([]);
  });

  test('an unanswered question closes when Undo takes the first source, and the tool goes with the background left (C14-6-R2)', async () => {
    const { option, open, read, levelTo, save, take, change, undo, instead } = await world();
    const [rogue, criminal, acolyte] = [await option('class', 'Rogue'), await option('background', 'Criminal'), await option('background', 'Acolyte')];
    await save(levelTo(await read(), rogue, 1)).expect(200);
    expect(open(criminal, await take(criminal))).toEqual([instead(criminal, "thieves' tools")]);
    const undone = await undo(1, [rogue, criminal, acolyte]);
    expect([undone.build.training.tools, open(criminal, undone)]).toEqual([["Thieves' Tools"], []]);
    expect((await change('background', acolyte, [rogue, criminal, acolyte])).build.training.tools).toEqual([]);
  });

  test('an answered substitute stays, unflagged, when the first source goes (C14-6-R2, 15-R3)', async () => {
    const { option, instead, open, take, change } = await world();
    const [orc, soldier, tabaxi] = [await option('species', 'Half-Orc'), await option('background', 'Soldier'), await option('species', 'Tabaxi', 'MPMM')];
    const key = instead(soldier, 'intimidation');
    await take(orc);
    await take(soldier, [picks(key, ['skill:arcana', 'Arcana'])]);
    const sheet = await change('species', tabaxi, [orc, soldier, tabaxi]);
    expect(skills(sheet)).toEqual(['arcana', 'athletics', 'intimidation']);
    expect(open(soldier, sheet)).toEqual([key]);
    expect(pcSubstitutesForReview(soldier, { build: sheet.build, characterLevel: 1 })).toEqual([]);
  });

  test('custom skills take back a picked skill and an answered substitute, but not one held from elsewhere or by hand (C14-6-R4)', async () => {
    const first = await world();
    const [orc, soldier] = [await first.option('species', 'Half-Orc'), await first.option('background', 'Soldier')];
    await first.take(orc);
    await first.take(soldier, [picks(first.instead(soldier, 'intimidation'), ['skill:arcana', 'Arcana'])]);
    expect(skills(await first.custom({ skills: ['history', 'medicine'] }))).toEqual(['history', 'intimidation', 'medicine']);
    expect(skills(await first.custom(undefined))).toEqual(['intimidation']);

    // Of two picked skills, Arcana was set by hand before it was picked: it stays.
    const second = await world();
    const haunted = await second.option('background', 'Haunted One', 'VRGR');
    const pick = (target: PcCatalogOptionDetail, ...selections: [string, string][]) => [picks(target.choices.find(choice => choice.kind === 'skill')!.key, ...selections)];
    const sheet = await second.read();
    await second.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { arcana: { rank: 'proficient' } } } }).expect(200);
    expect(skills(await second.take(haunted, pick(haunted, ['arcana', 'Arcana'], ['survival', 'Survival'])))).toEqual(['arcana', 'survival']);
    expect(skills(await second.custom({ skills: ['history', 'medicine'] }))).toEqual(['arcana', 'history', 'medicine']);

    // The species gives Stealth too: it stays, and Deception goes.
    const third = await world();
    const hunter = await third.option('background', 'Urban Bounty Hunter', 'SCAG');
    await third.take(await third.option('species', 'Tabaxi', 'MPMM'));
    await third.take(hunter, pick(hunter, ['stealth', 'Stealth'], ['deception', 'Deception']));
    expect(skills(await third.custom({ skills: ['history', 'medicine'] }))).toEqual(['history', 'medicine', 'perception', 'stealth']);
    expect(skills(await third.custom(undefined))).toEqual(['perception', 'stealth']);
  });

  test('custom skills keep a skill the class picked, though the rest of its list is held too (C14-6-R9)', async () => {
    const rogueWith = async (made: Awaited<ReturnType<typeof world>>, ...names: string[]) => {
      const rogue = await made.option('class', 'Rogue');
      const key = rogue.choices.find(choice => choice.kind === 'skill' && !choice.upgrade && choice.count === 4)!.key;
      return made.take(rogue, [picks(key, ...names.map(name => [name.toLowerCase(), name] as [string, string]))]);
    };
    // Soldier gives Athletics outright.
    const first = await world();
    await rogueWith(first, 'Athletics', 'Insight', 'Acrobatics', 'Deception');
    await first.take(await first.option('background', 'Soldier'));
    expect(skills(await first.custom({ skills: ['history', 'medicine'] }))).toEqual(['acrobatics', 'athletics', 'deception', 'history', 'insight', 'medicine']);
    expect(skills(await first.custom(undefined))).toEqual(['acrobatics', 'athletics', 'deception', 'insight']);

    // Urban Bounty Hunter's own picks: Persuasion was the background's alone.
    const second = await world();
    await rogueWith(second, 'Athletics', 'Insight', 'Acrobatics', 'Deception');
    const hunter = await second.option('background', 'Urban Bounty Hunter', 'SCAG');
    await second.take(hunter, [picks(hunter.choices.find(choice => choice.kind === 'skill')!.key, ['deception', 'Deception'], ['persuasion', 'Persuasion'])]);
    expect(skills(await second.custom({ skills: ['history', 'medicine'] }))).toEqual(['acrobatics', 'athletics', 'deception', 'history', 'insight', 'medicine']);
  });

  test('the background held, chosen again, keeps its increases, its answers and its open question (C14-3-R10, D-b1-1)', async () => {
    const { option, instead, open, take, read, save, change } = await world();
    const [orc, modern, soldier] = [await option('species', 'Half-Orc'), await option('background', 'Soldier', 'XPHB'), await option('background', 'Soldier')];
    const all = [orc, modern, soldier];
    const before = (await read()).entity.abilityScores;
    const placed: PcFeatureChoice = { key: modern.choices.find(choice => choice.kind === 'weightedAbility')!.key, distribution: [2, 1],
      selections: [{ key: 'str', label: 'Strength', weight: 2 }, { key: 'con', label: 'Constitution', weight: 1 }] };
    const answered = await take(modern, [placed]);
    expect(answered.entity.abilityScores).toEqual({ ...before, str: before.str + 2, con: before.con + 1 });
    const removes = (sheet: PcSheet, to: PcCatalogOptionDetail) =>
      resolveChangePlan(sheet, { kind: 'background', to: { name: to.name, catalogId: to.id } }, new Map(all.map(entry => [entry.id, entry]))).removes;
    expect(removes(answered, modern)).toEqual([]);
    let sheet = await change('background', modern, all);
    expect([sheet.entity, sheet.build]).toEqual([answered.entity, answered.build]);

    // A request that lowers a score takes that part of the answer with it: the question does not read as answered.
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: { ...sheet.build.background!, applied: [], choices: [] } },
      entity: { abilityScores: { ...sheet.entity.abilityScores, str: before.str } } }).expect(200);
    sheet = await read();
    expect(sheet.entity.abilityScores).toEqual({ ...before, con: before.con + 1 });
    expect(sheet.build.background?.choices).toEqual([{ ...placed, distribution: [1], selections: [placed.selections[1]] }]);

    // The question a duplicate opened stays open, and its answer stays too.
    await change('background', soldier, all);
    sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: undefined } }).expect(200);
    await take(orc);
    sheet = await take(soldier);
    const key = instead(soldier, 'intimidation');
    expect(open(soldier, sheet)).toEqual([key]);
    sheet = await change('background', soldier, all);
    expect(open(soldier, sheet)).toEqual([key]);
    const picked = [picks(key, ['skill:arcana', 'Arcana'])];
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: soldier.id, selections: picked, keys: [`${soldier.id}:skill:choice.${key}.skill:arcana`] }] }).expect(200);
    sheet = await change('background', soldier, all);
    expect([sheet.build.background?.choices, skills(sheet)]).toEqual([picked, ['arcana', 'athletics', 'intimidation']]);
  });

  test.each(['Medani', 'Tharashk'])("a Rogue who joins House %s is asked for a tool besides the thieves' tools (C14-6-R6)", async house => {
    const { option, open, read, levelTo, save, take, change } = await world();
    const [rogue, agent, acolyte] = [await option('class', 'Rogue'), await option('background', 'House Agent', 'ERLW'), await option('background', 'Acolyte')];
    const group = agent.metadata.groups![0];
    const { id } = group.alternatives.find(entry => entry.label.includes(house))!;
    const grant = agent.metadata.proficiencies!.find(entry => entry.value === "thieves' tools" && entry.branch?.alternativeId === id)!;
    const key = agent.choices.find(choice => choice.kind === 'proficiency' && choice.substituteFor === grant.grantId)!.key;
    await save(levelTo(await read(), rogue, 1)).expect(200);
    const branch = picks(`branch.${group.id}`, [id, house]);
    expect(open(agent, await take(agent, [branch]))).toEqual([key]);
    await change('background', acolyte, [rogue, agent, acolyte]);
    const sheet = await take(agent, [branch, picks(key, ['tool:lute', 'Lute'])]);
    expect(sheet.build.training.tools).toEqual(expect.arrayContaining(['Lute', "Thieves' Tools"]));
    expect(open(agent, sheet)).toEqual([key]);
  });
});

describe.skipIf(!existsSync(join(pinnedData, 'class/class-rogue.json')))('Urban Bounty Hunter takes two different kinds of tool (SCAG p153)', () => {
  const HUNTER = 'background:urban bounty hunter|scag';
  const tool = (name: string, id: string) => ({ category: 'tool' as const, value: `tool:${id}`, label: name });

  test('two instruments are refused, and two chosen before the import said so stay', async () => {
    const before = { choices: [{ kind: 'proficiency' as const, key: 'tool-1', label: 'Choose tool proficiencies', count: 2,
      values: [tool('Lute', 'lute'), tool('Horn', 'horn')] }], metadata: {} };
    const { option, load, records: pinned, asks, saved, refused, unchanged, send } = await world({ [HUNTER]: before });
    const old = await option('background', 'Urban Bounty Hunter', 'SCAG');
    expect((await send(old, [picks('tool-1', ['tool:lute', 'Lute'], ['tool:horn', 'Horn'])])).status).toBe(200);

    await load(pinned());
    const { after } = await unchanged();
    expect([...after.build.training.tools].sort()).toEqual(['Horn', 'Lute']);

    const hunter = await option('background', 'Urban Bounty Hunter', 'SCAG');
    const [group] = hunter.metadata.groups!;
    const pair = group.alternatives.find(entry => entry.label === 'Gaming set and musical instrument')!;
    const [games, instruments] = ['anyGamingSet', 'anyMusicalInstrument'].map(kind => `tool-${pair.id}-${kind}`);
    const branch = picks(`branch.${group.id}`, [pair.id, pair.label]);
    await refused([asks(after, hunter, [branch, picks(instruments, ['tool:lute', 'Lute'], ['tool:horn', 'Horn'])])]);
    const sheet = await saved([asks(after, hunter, [branch, picks(games, ['tool:dice-set', 'Dice Set']), picks(instruments, ['tool:lute', 'Lute'])])]);
    // The old answer keeps its tools beside the new one: the player removes what the pair replaces by hand.
    expect([...sheet.build.training.tools].sort()).toEqual(['Dice Set', 'Horn', 'Lute']);
  });
});
