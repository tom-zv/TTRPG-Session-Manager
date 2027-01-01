import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import type { PcCatalogKind, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcChange } from 'shared/DTO/pcSheets/changePlan.js';
import type { PcAcquireRequest, PcFeature, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import pcCatalogService from 'src/api/compendium/pcCatalog/pcCatalogService.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter, type SourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, setup } from './pcAcquireSetup.js';

/** Upstream records, with the fields the importer reads, as the pinned 5etools data has them. */
export interface PinnedRecords {
  feats?: object[];
  backgrounds?: object[];
  races?: object[];
  subraces?: object[];
  optionalFeatures?: object[];
  /** Records of items-base.json: the tool lists come from them. */
  baseItems?: object[];
  /** Records of psionics.json. Absent: an input without the file. */
  psionics?: object[];
  /** One class file: `class`, `classFeature`, `subclass`, `subclassFeature`. */
  classFile?: Record<string, object[]>;
  /** Highest class level reached by the scenario. Omit for a complete progression. */
  throughLevel?: number;
}

/** The pinned 5etools files, from the importer's cache (CATALOG_CACHE, or server/.cache/5etools). Tests that read them skip without it. */
export const pinnedData = join(process.env.CATALOG_CACHE || fileURLToPath(new URL('../../.cache/5etools', import.meta.url)),
  '01b77a4f43acd1de2822250d1046f1a4d83334ec', 'data');

type ClassEntry = { source: string; classSource: string; shortName: string; subclassShortName: string; subclassSource: string };

/**
 * Printings of classes, each with only the subclasses a case uses (`<short name>|<book>`). The importer writes every option in its
 * own transaction, and a whole class file has about 170: over a second for each case, most of it for subclasses nobody takes.
 */
export function pinnedClasses(...taken: [file: string, book: string, ...subclasses: string[]][]): Record<string, object[]> {
  const classFile: Record<string, object[]> = { class: [], classFeature: [], subclass: [], subclassFeature: [] };
  for (const [name, book, ...subclasses] of taken) {
    const file = JSON.parse(readFileSync(join(pinnedData, `class/class-${name}.json`), 'utf8')) as Record<string, ClassEntry[]>;
    const add = (field: string, of: (entry: ClassEntry) => boolean) => classFile[field].push(...(file[field] ?? []).filter(of));
    add('class', entry => entry.source === book);
    add('classFeature', entry => entry.classSource === book);
    add('subclass', entry => entry.classSource === book && subclasses.includes(`${entry.shortName}|${entry.source}`));
    add('subclassFeature', entry => entry.classSource === book && subclasses.includes(`${entry.subclassShortName}|${entry.subclassSource}`));
  }
  return classFile;
}

type EarlierContent = Record<string, Partial<PcCatalogImportRow['content']>>;

export const picks = (key: string, ...selections: [key: string, label: string, link?: { spellId?: number; catalogId?: number }][]): PcFeatureChoice =>
  ({ key, selections: selections.map(([pick, label, link]) => ({ key: pick, label, ...link })) });

/** A campaign whose catalog holds the given pinned records, imported as the importer does. */
export async function pinnedWorld(first: PinnedRecords, earlier?: EarlierContent) {
  const made = await setup();
  /**
   * Imports the records, keeping reprinted ones unless `filter` says otherwise. `earlier`: with these rows' content as
   * an import before their rules were reviewed gave it.
   */
  const load = async (records: PinnedRecords, before: EarlierContent = {}, filter?: SourceFilter) => {
    const plan = buildPcCatalogImportPlan({
      classFiles: records.classFile ? [{ file: 'class/class-pinned.json', data: records.classFile }] : [], races: { race: records.races ?? [], subrace: records.subraces ?? [] },
      backgrounds: { background: records.backgrounds ?? [] }, itemsBase: { baseitem: records.baseItems ?? [] }, items: { item: [] }, feats: { feat: records.feats ?? [] }, optionalFeatures: { optionalfeature: records.optionalFeatures ?? [] },
      ...(records.psionics ? { psionics: { psionic: records.psionics } } : {}),
    }, filter ?? createSourceFilter({ exclude: [], includeReprinted: true }));
    // Convert the full printing together, then skip SQL for future features. The importer keeps their links pending.
    const { throughLevel } = records;
    if (throughLevel !== undefined) {
      plan.rows = plan.rows.filter(row => (row.kind !== 'classFeature' && row.kind !== 'subclassFeature') || (row.level ?? 0) <= throughLevel);
    }
    plan.rows = plan.rows.map(row => ({ ...row, content: { ...row.content, ...before[row.key] } }));
    if (plan.invalid.length) throw new Error(JSON.stringify(plan.invalid));
    const { failed } = await import5eToolsPcCatalog(plan, { revision: 'pinned', mode: 'upsert', continueOnError: false });
    if (failed.length) throw new Error(JSON.stringify(failed));
  };
  await load(first, earlier);
  /** Load a GM preview from the imported options. Check campaign access once for the whole fixture. */
  const previewOptions = async () => {
    const scope = await pcCatalogService.viewerFor(made.gm.user, made.campaign.id);
    const [rows] = await dnd5ePool.execute<(RowDataPacket & { id: number })[]>('SELECT id FROM dnd5e.pc_catalog_options');
    return Promise.all(rows.map(({ id }) => pcCatalogService.getOption(scope, id)));
  };
  const option = async (kind: PcCatalogKind, name: string, level?: number): Promise<PcCatalogOptionDetail> => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE kind = ? AND name = ?', [kind, name]);
    for (const { id } of rows as { id: number }[]) {
      const found = await made.detail(id);
      if (level === undefined || found.level === level) return found;
    }
    throw new Error(`No ${kind} "${name}".`);
  };
  /** The request a preview sends for one option on this sheet: every line it can take. */
  const asks = (sheet: Pick<PcSheet, 'build' | 'entity'>, target: PcCatalogOptionDetail, selections?: PcFeatureChoice[], featureId?: PcFeature['id']): PcAcquireRequest => {
    const classId = sheet.build.classes.length > 0 && target.kind !== 'feat' ? { classId: ID } : {};
    const characterLevel = Math.max(1, sheet.build.classes.reduce((sum, entry) => sum + entry.level, 0));
    const { lines } = resolveAcquirePlan(target, { build: sheet.build, entity: sheet.entity, characterLevel, ...classId, featureId, selections });
    return { optionId: target.id, ...classId, ...(featureId ? { featureId } : {}), ...(selections ? { selections } : {}),
      keys: lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key) };
  };
  const send = async (acquire: PcAcquireRequest[], change: { build?: PcSheet['build']; entity?: object } = {}) => {
    const sheet = await made.read();
    return made.save({ expectedRevision: sheet.revisions.build, build: change.build ?? sheet.build, ...(change.entity ? { entity: change.entity } : {}), acquire });
  };
  const saved = async (...args: Parameters<typeof send>) => {
    const response = await send(...args);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** The messages of a refused save, which must leave the character as it was. */
  const refused = async (...args: Parameters<typeof send>) => {
    const before = await made.stored();
    const response = await send(...args);
    if (response.status !== 400 || JSON.stringify(await made.stored()) !== JSON.stringify(before)) throw new Error(`Not refused: ${response.status}`);
    return (response.body.details as { message: string }[]).map(({ message }) => message);
  };
  /** Saves the sheet back as read, and reads it again. */
  const unchanged = async () => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build }, made.owner.token).expect(200);
    return { before: sheet, after: await made.read() };
  };
  /** Saves a build change as its preview does. */
  const change = async (kind: PcChange, options: readonly PcCatalogOptionDetail[]) => {
    const sheet = await made.read();
    const { build, entity } = resolveChangePlan(sheet, kind, new Map(options.map(entry => [entry.id, entry])));
    await made.save({ expectedRevision: sheet.revisions.build, build, entity }).expect(200);
    return made.read();
  };
  /** Undoes the levels from this one as the change preview does. */
  const undo = (fromLevel: number, options: readonly PcCatalogOptionDetail[]) => change({ kind: 'removeLevels', fromLevel }, options);
  const levelTo: typeof made.levelTo = (sheet, klass, level) => {
    if (first.throughLevel !== undefined && level > first.throughLevel) {
      throw new Error(`Missing class features above level ${first.throughLevel}.`);
    }
    return made.levelTo(sheet, klass, level);
  };
  return { ...made, levelTo, change, undo, load, previewOptions, option, asks, send, saved, refused, unchanged };
}
