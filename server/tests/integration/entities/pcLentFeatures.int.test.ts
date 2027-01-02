import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcClass, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, previewClassRules, setup } from '../../support/pcAcquireSetup.js';
import { classWorld } from '../../support/pcClassPreview.js';
import { pinnedClasses, pinnedData } from '../../support/pinnedPcCatalog.js';

vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));

// A subclass can list a feature printed for another one. What that feature grants is then the subclass's own to give.

const REFUSAL = 'This spell grant belongs to another class.';
const spellsOf = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name.toLowerCase()));
const json = (file: string) => JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as Record<string, never>;

const importSpells = async (names: ReadonlySet<string>) => {
  const records = ['xphb', 'phb'].flatMap(book => (json(`spells/spells-${book}.json`).spell as { name: string }[])
    .filter(spell => names.has(spell.name.toLowerCase())));
  const { results } = await import5eToolsSpells(records as Parameters<typeof import5eToolsSpells>[0]);
  expect(results.filter(result => result.status !== 'inserted')).toEqual([]);
};

const parentOf = (row: PcCatalogImportRow) => row.references.find(ref => ref.relation === 'parent')?.target.key;
const grantsOf = ({ content }: PcCatalogImportRow) => (content.metadata.spellSuggestions ?? []).filter(({ mode }) => mode !== 'expanded');

interface Loan { subclass: PcCatalogImportRow; feature: PcCatalogImportRow; level: number; through?: PcCatalogImportRow }

/** Every feature with a spell grant that a subclass lists, itself or through one of its features, and that is printed for another. */
function loansIn(rows: readonly PcCatalogImportRow[]): Loan[] {
  const byKey = new Map(rows.map(row => [row.key, row]));
  return rows.filter(row => row.kind === 'subclass').flatMap(subclass => subclass.references.flatMap(({ relation, level, target }): Loan[] => {
    const listed = byKey.get(target.key);
    if (relation !== 'progression' || level === undefined || !listed) return [];
    const nested = listed.references.flatMap(ref => ref.relation === 'feature' ? byKey.get(ref.target.key) ?? [] : []);
    return [{ subclass, feature: listed, level }, ...nested.map(feature => ({ subclass, feature, level, through: listed }))]
      .filter(({ feature }) => feature.kind === 'subclassFeature' && parentOf(feature) !== subclass.key && grantsOf(feature).length > 0);
  }));
}

const NORMAL = [
  "alchemist|artificer|efa|tce: chemical mastery 15",
  "dreams|druid|xphb|xge: walker in dreams 14",
  "fey wanderer|ranger|xphb|tce: misty wanderer 15",
  "lunar|sorcerer|xphb|dsotdq: waxing and waning 6",
  "war|priest|wow|wow: war god's blessing 6",
];
const WIDER = [
  ...NORMAL,
  "moon|druid|xphb|phb: thousand forms 14",
  "necromancy|wizard|xphb|phb: undead thralls 6",
  "shadow|sorcerer|xphb|xge: eyes of the dark 3",
  "transmutation|wizard|xphb|phb: shapechanger 10",
].sort();

describe.skipIf(!existsSync(pinnedData))('a feature lent by the record of the subclass', () => {
  test('a War Domain Priest takes level 6 with the spells of War God\'s Blessing, and a Life Domain Priest cannot', async () => {
    const world = () => classWorld(() => pinnedClasses(['priest', 'WoW', 'War|WoW', 'Life|WoW'], ['cleric', 'XPHB', 'War|XPHB']), undefined, {}, true);
    const made = await world();
    await importSpells(new Set(['shield of faith', 'spiritual weapon']));
    for (const id of made.options.keys()) made.options.set(id, await made.detail(id));
    const [priest, blessing] = [await made.named('class', 'Priest', 'WoW'), await made.named('subclassFeature', "War God's Blessing", 'XPHB')];
    const war = [...made.options.values()].find(option => option.kind === 'subclass' && option.name === 'War Domain' && option.parent?.id === priest.id)!;
    const life = [...made.options.values()].find(option => option.kind === 'subclass' && option.name === 'Life Domain' && option.parent?.id === priest.id)!;
    expect(blessing.parent?.id).not.toBe(war.id);

    const five = await made.level(priest, 5, war);
    expect(made.held(five)).not.toContain("War God's Blessing");
    const six = await made.level(priest, 6, war);
    expect(made.held(six)).toContain("War God's Blessing");
    expect(spellsOf(six)).toEqual(expect.arrayContaining(['shield of faith', 'spiritual weapon']));
    await made.unchanged();
    const last = await made.level(priest, 20, war);
    expect(last.build.classes).toMatchObject([{ level: 20, subclass: { catalogId: war.id } }]);

    // Another domain of the same class is lent nothing.
    const sheet = await made.read();
    const features = sheet.build.features.filter(feature => feature.source.catalogId !== blessing.id);
    const build = { ...sheet.build, features, spellSources: [], classes: sheet.build.classes.map((entry): PcClass =>
      ({ ...entry, subclass: { name: life.name, catalogId: life.id, choices: [] } })) };
    expect(await made.refused([made.asks({ build, entity: sheet.entity }, blessing)], { build })).toEqual([REFUSAL]);
  });

  test.each([['normal', {}, NORMAL], ['wider', { exclude: [], includeReprinted: true }, WIDER]] as const)('every pinned loan with a spell grant can be taken (%s selection)', async (_, selection, expected) => {
    const files = [...new Set(Object.values(json('class/index.json')))].sort();
    const plan = buildPcCatalogImportPlan({
      classFiles: files.map(file => ({ file: `class/${file as string}`, data: json(`class/${file as string}`) })),
      races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter(selection));
    const loans = loansIn(plan.rows);
    const label = ({ subclass, feature, level }: Loan) => `${subclass.key.replace('subclass:', '')}: ${feature.name.toLowerCase()} ${level}`;
    expect(loans.map(label).sort()).toEqual(expected);

    // Only the records the loans name: the importer writes each in its own transaction.
    const wanted = new Set(loans.flatMap(({ subclass, feature, through }) =>
      [subclass.key, feature.key, parentOf(subclass), parentOf(feature), ...through ? [through.key] : []]));
    plan.rows = plan.rows.filter(row => wanted.has(row.key));
    await importSpells(new Set(loans.flatMap(({ feature }) => grantsOf(feature).map(({ name }) => name.toLowerCase()))));
    await import5eToolsPcCatalog(plan, { revision: 'pinned', mode: 'upsert', continueOnError: false });
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, import_key FROM dnd5e.pc_catalog_options');
    const ids = new Map((rows as { id: number; import_key: string }[]).map(row => [row.import_key, row.id]));

    const outcome = await Promise.all(loans.map(async loan => {
      const made = await setup();
      const [klass, subclass, feature] = await Promise.all([parentOf(loan.subclass)!, loan.subclass.key, loan.feature.key].map(found => made.detail(ids.get(found)!)));
      const asked = async (level: number, held: boolean) => {
        const sheet = await made.read();
        const { build: bare } = made.levelTo(sheet, klass, level);
        const classed = previewClassRules(bare, klass);
        const build = { ...classed, classes: classed.classes.map((entry): PcClass => held
          ? { ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } } : entry) };
        const { lines } = resolveAcquirePlan(feature, { build, entity: sheet.entity, classId: ID, characterLevel: level });
        const keys = lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
        const response = await made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: feature.id, classId: ID, classLevel: level, keys }] });
        return response.status === 200 ? 'taken' : JSON.stringify(response.body.details ?? response.body);
      };
      // A feature whose own subclass is not imported names no owner, so nothing tells it from one of this class.
      const unlent = feature.parent ? await asked(loan.level, false) : REFUSAL;
      const taken = await asked(loan.level, true);
      const spells = spellsOf(await made.read());
      return { loan: label(loan), taken, refused: unlent.includes(REFUSAL),
        missing: grantsOf(loan.feature).map(({ name }) => name.toLowerCase()).filter(name => !spells.includes(name)) };
    }));
    // The revised Druid does not take the older Moon circle at all, so its loan never comes up.
    const closed = outcome.filter(({ taken }) => taken.includes('Choose a compatible circle for this Druid printing.'));
    expect(closed.map(({ loan }) => loan)).toEqual(expected.filter(loan => loan.startsWith('moon|druid')));
    expect(outcome.filter(row => !closed.includes(row)))
      .toEqual(loans.map(label).filter(loan => !loan.startsWith('moon|druid')).map(loan => ({ loan, taken: 'taken', refused: true, missing: [] })));
  }, 120_000);
});
