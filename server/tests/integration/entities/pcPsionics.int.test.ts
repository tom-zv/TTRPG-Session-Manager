import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// The Mystic's talents and disciplines from import to character. The class table's columns, the orders and the names are
// those of the pinned 5etools records (01b77a4f, UATheMysticClass); the texts are shortened.

const UA = 'UATheMysticClass';
const TALENTS = [1, 1, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4];
const DISCIPLINES = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 8];
const talents = ['Beacon', 'Blade Meld', 'Light Step', 'Mind Meld', 'Mystic Hand'];
const orders: Record<string, string[]> = {
  Avatar: ['Crown of Despair', 'Crown of Rage', 'Mantle of Joy'],
  Immortal: ['Adaptive Body', 'Brute Force', 'Celerity', 'Giant Growth'],
  Nomad: ['Nomadic Arrow', 'Nomadic Step', 'Third Eye'],
};
const orderRecords = (shortName: string) => {
  const owner = { source: UA, className: 'Mystic', classSource: UA, subclassShortName: shortName, subclassSource: UA, level: 1 };
  const bonus = shortName in orders;
  return {
    subclass: { name: `Order of the ${shortName}`, shortName, source: UA, className: 'Mystic', classSource: UA,
      subclassFeatures: [`Order of the ${shortName}|Mystic|${UA}|${shortName}|${UA}|1`] },
    features: [
      { ...owner, name: `Order of the ${shortName}`, entries: ['An order.', ...(bonus
        ? [{ type: 'refSubclassFeature', subclassFeature: `Bonus Disciplines|Mystic|${UA}|${shortName}|${UA}|1` }] : [])] },
      ...(bonus ? [{ ...owner, name: 'Bonus Disciplines', entries: [
        `At 1st level, you learn two additional psionic disciplines of your choice. They must be chosen from among the {@filter ${shortName} disciplines|psionics|type=D|order=${shortName}}.`,
      ] }] : []),
    ],
  };
};
const made = [...Object.keys(orders), 'Soul Knife'].map(orderRecords);
const classFile = {
  class: [{ name: 'Mystic', source: UA, edition: 'classic', hd: { number: 1, faces: 8 }, classFeatures: [{ classFeature: `Mystic Order|Mystic|${UA}|1`, gainSubclassFeature: true }],
    classTableGroups: [{
      colLabels: ['{@filter Talents Known|psionics|type=T}', '{@filter Disciplines Known|psionics|type=D}', 'Psi Points', 'Psi Limit'],
      rows: TALENTS.map((count, index) => [count, DISCIPLINES[index], 4 + index * 3, 2]),
    }] }],
  classFeature: [{ name: 'Mystic Order', source: UA, className: 'Mystic', classSource: UA, level: 1, entries: ['Choose an order.'] }],
  subclass: made.map(({ subclass }) => subclass),
  subclassFeature: made.flatMap(({ features }) => features),
};
const psionics = [
  ...talents.map(name => ({ name, source: UA, type: 'T', entries: [`${name}.`] })),
  ...Object.entries(orders).flatMap(([order, names]) => names.map(name => ({ name, source: UA, type: 'D', order, entries: [`${name}.`],
    focus: 'A benefit.', modes: [{ name: 'Effect', cost: { min: 5, max: 5 }, concentration: { duration: 10, unit: 'min' }, entries: ['An effect.'] }] }))),
];

type World = Awaited<ReturnType<typeof world>>;

async function world(withPsionics = true) {
  const base = await pinnedWorld({ classFile, ...(withPsionics ? { psionics } : {}) });
  const names = new Map<string, PcCatalogOptionDetail>();
  const psionic = async (name: string) => names.get(name) ?? names.set(name, await base.option('optionalFeature', name)).get(name)!;
  const answer = async (key: string, ...labels: string[]): Promise<PcFeatureChoice> =>
    picks(key, ...await Promise.all(labels.map(async label => [`new-${(await psionic(label)).id}`, label, { catalogId: (await psionic(label)).id }] as [string, string, { catalogId: number }])));
  /** What the level-up preview sends for one option: its answers and every line they tick. */
  const request = (target: PcCatalogOptionDetail, sheet: Pick<PcSheet, 'build' | 'entity'>, level: number, selections: PcFeatureChoice[]): PcAcquireRequest => ({
    optionId: target.id, classId: ID, classLevel: level, ...(selections.length ? { selections } : {}),
    keys: resolveAcquirePlan(target, { build: sheet.build, entity: sheet.entity, classId: ID, classLevel: level, characterLevel: level, selections }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });
  /** The change that brings the Mystic to this level, in this order, with these answers. */
  const levelUp = async (level: number, answers: { mystic?: PcFeatureChoice[]; order?: [name: string, answers: PcFeatureChoice[]] } = {}) => {
    const sheet = await base.read();
    const mystic = await base.option('class', 'Mystic');
    const order = answers.order && await base.option('subclass', `Order of the ${answers.order[0]}`);
    const held = sheet.build.classes[0];
    const build = { ...sheet.build, startingClassId: ID, classes: [{
      ...(held ?? { id: ID, origin: pcBuildOrigin(mystic), hitDie: 8 }), ...(order && !held?.subclass ? { subclass: pcBuildOrigin(order) } : {}), level,
    }], levels: Array.from({ length: level }, (_, index) => ({ level: index + 1, classId: ID, spells: [] })) } as PcSheet['build'];
    const next = { build, entity: sheet.entity };
    return { build, acquire: [request(mystic, next, level, answers.mystic ?? []), ...(order ? [request(order, next, level, answers.order![1])] : [])] };
  };
  const reach = async (...args: Parameters<typeof levelUp>) => {
    const { build, acquire } = await levelUp(...args);
    return base.saved(acquire, { build });
  };
  return { ...base, psionic, answer, levelUp, reach };
}

const held = ({ build }: PcSheet) => {
  const all = new Set([...talents, ...Object.values(orders).flat()]);
  return build.features.map(feature => feature.name).filter(name => all.has(name)).sort();
};
const asked = (option: PcCatalogOptionDetail, family: string, level: number) => option.choices
  .flatMap(choice => choice.kind === 'optionalFeature' && choice.filter.families.includes(family) && choice.level! <= level ? [choice.count] : [])
  .reduce((sum, count) => sum + count, 0);
const T = 'optionalfeatureProgression-1';
const D = 'optionalfeatureProgression-2';

/** An Avatar Mystic of level 3: two talents, two disciplines of the class and two of the order. */
async function avatar(made: World) {
  const first = await made.reach(1, {
    mystic: [await made.answer(`${T}-1`, 'Beacon'), await made.answer(`${D}-1`, 'Third Eye')],
    order: ['Avatar', [await made.answer('bonus-disciplines', 'Crown of Rage', 'Mantle of Joy')]],
  });
  const third = await made.reach(3, { mystic: [await made.answer(`${T}-3`, 'Mind Meld'), await made.answer(`${D}-3`, 'Celerity')] });
  return { first, third };
}

describe('a Mystic\'s talents and disciplines', () => {
  test('the class asks for what its table prints, and each order for two from its own list beside that', async () => {
    const made = await world();
    const mystic = await made.option('class', 'Mystic');
    for (const [level, count] of [[1, 1], [2, 1], [3, 2], [9, 2], [10, 3], [16, 3], [17, 4], [20, 4]]) expect([level, asked(mystic, 'PSI:T', level)]).toEqual([level, count]);
    DISCIPLINES.forEach((count, index) => expect([index + 1, asked(mystic, 'PSI:D', index + 1)]).toEqual([index + 1, count]));
    for (const [order, names] of Object.entries(orders)) {
      const [bonus, ...others] = (await made.option('subclass', `Order of the ${order}`)).choices;
      expect(bonus).toMatchObject({ kind: 'catalog', key: 'bonus-disciplines', label: 'Bonus Disciplines', count: 2, level: 1 });
      expect(bonus && 'options' in bonus && bonus.options.map(entry => entry.name)).toEqual(names);
      expect(others).toEqual([]);
    }
    expect((await made.option('subclass', 'Order of the Soul Knife')).choices).toEqual([]);
  });

  test('the picks are saved as features, read back the same, and Undo of a level takes back exactly that level\'s', async () => {
    const made = await world();
    const { first, third } = await avatar(made);
    expect(held(first)).toEqual(['Beacon', 'Crown of Rage', 'Mantle of Joy', 'Third Eye']);
    expect(held(third)).toEqual(['Beacon', 'Celerity', 'Crown of Rage', 'Mantle of Joy', 'Mind Meld', 'Third Eye']);
    const crown = third.build.features.find(feature => feature.name === 'Crown of Rage')!;
    expect(crown.paragraphs.join('\n')).toMatch(/Avatar Discipline[^]*Crown of Rage\.[^]*Psychic Focus[^]*A benefit\.[^]*Effect \(5 psi; conc\., 10 min\.\)[^]*An effect\./);
    // Psi stays as it was: no discipline brings a counter, a cost or a spell.
    expect(third.build.pools.map(pool => pool.label)).toEqual(['Psi Points']);
    expect(third.build.features.flatMap(feature => feature.poolIds ?? [])).toEqual([]);
    expect(third.build.spellSources.flatMap(source => source.spells)).toEqual([]);

    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);

    const options = [await made.option('class', 'Mystic'), await made.option('subclass', 'Order of the Avatar'),
      ...await Promise.all(held(third).map(made.psionic))];
    const undone = await made.undo(3, options);
    expect(held(undone)).toEqual(held(first));
    expect(undone.build.classes[0].level).toBe(2);
    expect(undone.build.classes[0].subclass?.choices).toEqual(first.build.classes[0].subclass?.choices);
    expect(undone.build.classes[0].origin.choices).toEqual(first.build.classes[0].origin.choices);
    // The level can be taken again with another answer.
    expect(held(await made.reach(3, { mystic: [await made.answer(`${T}-3`, 'Light Step'), await made.answer(`${D}-3`, 'Adaptive Body')] })))
      .toEqual(['Adaptive Body', 'Beacon', 'Crown of Rage', 'Light Step', 'Mantle of Joy', 'Third Eye']);
  });

  test('a bonus pick outside the order\'s list is refused, and a class pick may be of any order', async () => {
    const made = await world();
    const { build, acquire } = await made.levelUp(1, {
      mystic: [await made.answer(`${T}-1`, 'Beacon'), await made.answer(`${D}-1`, 'Third Eye')],
      order: ['Avatar', [await made.answer('bonus-disciplines', 'Crown of Rage', 'Nomadic Step')]],
    });
    expect(await made.refused(acquire, { build })).toEqual(['The option is not available.']);
    // A talent is no discipline.
    const talent = await made.levelUp(1, { mystic: [await made.answer(`${D}-1`, 'Beacon')] });
    expect(await made.refused(talent.acquire, { build: talent.build })).toEqual(['The option is not available.']);
  });

  test('a Mystic from before the import keeps all of it, own notes of a discipline included, and can take the picks afterwards', async () => {
    const made = await world(false);
    expect((await made.option('class', 'Mystic')).choices).toEqual([]);
    expect((await made.option('subclass', 'Order of the Avatar')).choices).toEqual([]);
    const plain = await made.reach(3, { order: ['Avatar', []] });
    const note = { id: 'typed', name: 'Third Eye', category: 'other', source: { name: 'Notes' }, paragraphs: ['Typed by hand.'], choices: [] } as unknown as PcSheet['build']['features'][number];
    const old = await made.saved([], { build: { ...plain.build, features: [...plain.build.features, note] } });

    await made.load({ classFile, psionics });
    expect((await made.read()).build).toEqual(old.build);
    for (const originRef of [`class:${ID}`, `subclass:${ID}`]) {
      const { body } = await made.command({ kind: 'refreshOrigin', originRef, expected: { build: (await made.read()).revisions.build } }).expect(200);
      expect((body as { refreshIssues?: unknown[] }).refreshIssues ?? []).toEqual([]);
    }
    const updated = await made.read();
    expect(updated.build.features).toEqual(old.build.features);
    expect(updated.build.pools).toEqual(old.build.pools.map(pool => ({ ...pool, source: { ...pool.source, catalogRevision: 2 } })));
    expect(asked(await made.option('class', 'Mystic'), 'PSI:D', 3)).toBe(2);

    const answered = await made.reach(3, {
      mystic: [await made.answer(`${T}-1`, 'Beacon'), await made.answer(`${T}-3`, 'Mind Meld'), await made.answer(`${D}-1`, 'Celerity'), await made.answer(`${D}-3`, 'Nomadic Step')],
      order: ['Avatar', [await made.answer('bonus-disciplines', 'Crown of Rage', 'Crown of Despair')]],
    });
    expect(held(answered)).toEqual(['Beacon', 'Celerity', 'Crown of Despair', 'Crown of Rage', 'Mind Meld', 'Nomadic Step', 'Third Eye']);
    expect(answered.build.features.find(feature => feature.id === 'typed')).toMatchObject({ name: 'Third Eye', paragraphs: ['Typed by hand.'] });
  });

  test('a player never sees a hidden discipline listed or named, and an order\'s list still offers the rest', async () => {
    const made = await world();
    const crown = await made.psionic('Crown of Rage');
    await made.hide(crown.id);
    const token = made.owner.token;
    const url = (path: string) => `/api/dnd5e/pc-options${path}campaignId=${made.campaign.id}`;
    const list = await asToken(made.http.get(url('?kind=optionalFeature&family=PSI%3AD&')), token).expect(200);
    expect(list.text).toContain('Mantle of Joy');
    expect(list.text).not.toContain('Crown of Rage');
    await asToken(made.http.get(url(`/${crown.id}?`)), token).expect(404);
    const order = await made.option('subclass', 'Order of the Avatar');
    const seen = await asToken(made.http.get(url(`/${order.id}?`)), token).expect(200);
    expect(seen.text).not.toContain('Crown of Rage');
    expect((seen.body as PcCatalogOptionDetail).choices[0]).toMatchObject({ options: [{ name: 'Crown of Despair' }, { name: 'Mantle of Joy' }] });

    // With one left, two cannot be picked: the choice goes, unnamed.
    await made.hide((await made.psionic('Mantle of Joy')).id);
    const short = await asToken(made.http.get(url(`/${order.id}?`)), token).expect(200);
    expect(short.text).not.toMatch(/Crown of Rage|Mantle of Joy/);
    expect((short.body as PcCatalogOptionDetail).choices).toEqual([]);

    // Nor may a player's save take it, where it takes a visible one.
    const take = async (name: string) => {
      const sheet = await made.read();
      const { build, acquire } = await made.levelUp(1, { mystic: [await made.answer(`${D}-1`, name)] });
      return made.save({ expectedRevision: sheet.revisions.build, build, acquire }, token);
    };
    const refused = await take('Crown of Rage');
    expect(refused.status).toBe(400);
    expect(refused.body.details).toEqual([{ path: 'acquire.0.selections.0.selections.0.catalogId', message: 'The option is not available.' }]);
    expect(held(await made.read())).toEqual([]);
    expect((await take('Celerity')).status).toBe(200);
    expect(held(await made.read())).toEqual(['Celerity']);
  });
});
