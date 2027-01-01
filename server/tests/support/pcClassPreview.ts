import type { RowDataPacket } from 'mysql2/promise';
import { expect } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeature, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { dnd5ePool } from 'src/db.js';
import { ID } from './pcAcquireSetup.js';
import { type pinnedClasses, type PinnedRecords, pinnedWorld } from './pinnedPcCatalog.js';

const CLIENT = '../../../client/src/pages/Compendium/components/pcSheet';

export type Preview = {
  loading: boolean; invalid: boolean; requests: PcAcquireRequest[];
  nodes: { id: string; option: PcCatalogOptionDetail; removes: string[] }[];
};

export type Answers = [PcCatalogOptionDetail, PcFeatureChoice[]][];
type Item = { option: PcCatalogOptionDetail; featureId?: string; editChoices?: boolean };

/** Imports the classes the case takes and saves the choices through the client's real preview. `withSpells`: the case holds the spells they grant. */
export async function classWorld(classes: () => ReturnType<typeof pinnedClasses>, earlier?: Parameters<typeof pinnedWorld>[1], more: Omit<PinnedRecords, 'classFile'> = {}, withSpells = false) {
  const classFile = classes();
  const made = await pinnedWorld({ classFile, ...more }, earlier);
  /** What the last preview said its save removes. */
  const removed: string[] = [];
  const options = new Map<number, PcCatalogOptionDetail>();
  const readAll = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options');
    for (const option of await Promise.all((rows as { id: number }[]).map(({ id }) => made.detail(id)))) options.set(option.id, option);
  };
  await readAll();
  /** Imports the classes as they are now, over what `earlier` gave. */
  const reimport = async () => {
    await made.load({ classFile, ...more });
    await readAll();
  };
  const held = (sheet: PcSheet) => sheet.build.features.map(feature => feature.name);
  const featureOf = (sheet: PcSheet, name: string) => sheet.build.features.find(feature => feature.name === name)!;
  /** The save of what the client's preview sends for these options, each answered as given. */
  const take = async (items: Item[], answers: Answers = [], build?: (held: PcBuild) => PcBuild, token?: string, more: object = {}) => {
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => Preview };
    const sheet = await made.read();
    const next = build ? build(sheet.build) : sheet.build;
    const base = { build: next, entity: sheet.entity, previous: sheet.build };
    const given = new Map(answers.map(([option, list]) => [option.id,
      Object.fromEntries(list.map(answer => [answer.key, { picks: answer.selections, dirty: true }])),
    ]));
    const asked = items.map(({ option, featureId }) => ({ optionId: option.id, ...(!['feat', 'species'].includes(option.kind) && { classId: ID }), editing: true, ...(featureId ? { featureId } : {}) }));
    const choices: Record<string, object> = {};
    const preview = () => previewAcquire(base, asked, { ticks: {}, choices }, { options, failed: new Set() });
    // A choice may reveal a nested choice. Only preview again when an answer changed.
    let final = preview();
    for (let step = 0; step < 8; step += 1) {
      const pending = final.nodes.filter(node => given.has(node.option.id) && !Object.hasOwn(choices, node.id));
      if (!pending.length) break;
      for (const node of pending) choices[node.id] = given.get(node.option.id)!;
      final = preview();
    }
    expect([final.loading, final.invalid]).toEqual([false, false]);
    removed.splice(0, removed.length, ...new Set(final.nodes.flatMap(node => node.removes)));
    // A test world without spells leaves out the subclasses' spell lines.
    const acquire = final.requests.map(request => ({ ...request, keys: request.keys.filter(key => withSpells || !key.includes(':spell:')) }));
    // Editing a saved feature submits its original answer format, separate from the preview's dirty picks.
    const editing = items.find(item => item.editChoices);
    const submitted = editing ? { ...next, features: next.features.map(feature => feature.id === editing.featureId
      ? { ...feature, choices: answers.find(([option]) => option.id === editing.option.id)![1] } : feature) } : next;
    const response = await made.save({ expectedRevision: sheet.revisions.build, build: submitted, acquire, ...more }, token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Takes a class at a level, with a subclass from its level. */
  const level = async (klass: PcCatalogOptionDetail, to: number, subclass?: PcCatalogOptionDetail, answers: Answers = []) => {
    const sheet = await made.read();
    const request = made.levelTo(sheet, klass, to);
    const classes = request.build.classes.map(entry => subclass && !entry.subclass
      ? { ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } } : entry);
    // A Demon Hunter starts at level 3, so a new character needs the GM's word once.
    const early = klass.name === 'Demon Hunter' && !sheet.build.classes.some(entry => entry.origin.catalogId === klass.id);
    return take([{ option: klass }, ...(subclass ? [{ option: subclass }] : [])], answers, () => ({ ...request.build, classes }), undefined,
      early ? { earlyDemonHunter: true } : {});
  };
  const open = (sheet: PcSheet, option: PcCatalogOptionDetail, featureId?: PcFeature['id']) =>
    pcAcquireChoices(option, { build: sheet.build, entity: sheet.entity, classId: ID, featureId, characterLevel: sheet.build.classes[0]?.level ?? 1 })
      .map(choice => choice.key);
  const named = async (kind: 'class' | 'subclass' | 'classFeature' | 'subclassFeature', name: string, source: string) => {
    const found = [...options.values()].find(option => option.kind === kind && option.name === name && option.source === source);
    if (!found) throw new Error(`No ${kind} ${name} (${source}).`);
    return found;
  };
  const pool = (sheet: PcSheet, label: string) => sheet.build.pools.find(entry => entry.label === label);
  const spend = async (sheet: PcSheet, label: string) => {
    const { id } = pool(sheet, label)!;
    const response = await made.command({ kind: 'spendPool', poolId: id, amount: 1, expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
    expect(response.body.details ?? response.body.error).toBeUndefined();
    return id;
  };
  const spent = (sheet: PcSheet, label: string) => {
    const entry = pool(sheet, label);
    return entry ? sheet.play.spent[entry.id] ?? 0 : undefined;
  };
  return { ...made, removed, options, reimport, held, featureOf, take, level, open, named, pool, spend, spent };
}
