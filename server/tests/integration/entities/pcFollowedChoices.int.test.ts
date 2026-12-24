import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcFeatureChoice } from 'shared/DTO/pcSheets/types.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// AU p. 31, Magic Connoisseur: a level 1 and a level 2 spell "from the same list you selected for the Magic Initiate
// feat's cantrips", cast with that feat's ability. The records are the pinned ones (01b77a4f).

const MENTAL = { choose: ['int', 'wis', 'cha'] };
const LISTS = ['Cleric', 'Druid', 'Wizard'] as const;
const initiate = (list: string) => ({ ability: MENTAL, innate: { _: { daily: { 1: [{ choose: `level=1|class=${list}` }] } } }, known: { _: [{ choose: `level=0|class=${list}`, count: 2 }] } });
const feats = [
  { name: 'Magic Initiate', source: 'XPHB', page: 201, category: 'O', repeatable: true, entries: ['You gain the following benefits.'],
    additionalSpells: LISTS.map(list => ({ name: `${list} Spells`, ...initiate(list) })),
    _versions: LISTS.map(list => ({ name: `Magic Initiate; ${list}`, source: 'XPHB', additionalSpells: [initiate(list)] })) },
  { name: 'Magic Connoisseur', source: 'AU', page: 31, category: 'G', prerequisite: [{ level: 4, feat: ['magic initiate|xphb'] }],
    ability: [{ choose: { from: ['int', 'wis', 'cha'] } }], entries: ['You gain the following benefits.'],
    additionalSpells: LISTS.map(list => ({ name: `${list} Spells`, ability: 'inherit',
      prepared: { _: { daily: { '1e': [{ choose: `level=1|class=${list}` }, { choose: `level=2|class=${list}` }] } } } })) },
];
const id = (list: string) => `spells-named-${list.toLowerCase()}-spells`;

async function world() {
  const made = await pinnedWorld({ feats });
  const connoisseur = await made.option('feat', 'Magic Connoisseur');
  const spells = new Map<string, number>();
  for (const list of LISTS) {
    for (const level of [1, 2]) {
      spells.set(`${list} ${level}`, await made.createSpell(`${list} ${level}`, false, level, false, 'XPHB', [list]));
    }
  }
  const hold = async (list: string, ability: [string, string]) => {
    const held = await made.option('feat', `Magic Initiate – ${list}`);
    await made.saved([made.asks(await made.read(), held, [picks('spellcasting-ability', ability)])]);
    return held;
  };
  const answers = (list: string, ability: [string, string]): PcFeatureChoice[] => [
    picks('branch.spell-package', [id(list), `${list} Spells`]), picks('initiate-ability', ability), picks('ability-1', ['int', 'Intelligence']),
    ...[1, 2].map(level => picks(`${id(list)}-prepared-_-daily-1e-${level}`, ['new-1', `${list} ${level}`, { spellId: spells.get(`${list} ${level}`) }])),
  ];
  const take = async (option: PcCatalogOptionDetail, given: PcFeatureChoice[]) => [made.asks(await made.read(), option, given)];
  return { ...made, connoisseur, hold, answers, take };
}
const source = (sheet: Awaited<ReturnType<Awaited<ReturnType<typeof world>>['read']>>, optionId: number) =>
  sheet.build.spellSources.find(entry => entry.origin.catalogId === optionId);

describe('Magic Connoisseur', () => {
  test('takes both spells from the held Magic Initiate\'s list with its ability, and refuses another list or ability', async () => {
    const { connoisseur, hold, answers, take, saved, refused, unchanged, save, read, create, detail, levelTo, undo } = await world();
    const initiate = await hold('Druid', ['wis', 'Wisdom']);
    const messages = ['Not one of this choice\'s values.'];
    expect(await refused(await take(connoisseur, answers('Wizard', ['wis', 'Wisdom'])))).toEqual(messages);
    expect(await refused(await take(connoisseur, answers('Druid', ['cha', 'Charisma'])))).toEqual(messages);

    // Taken as the level 4 pick, and given back by Undo.
    const sage = await detail((await create({ kind: 'class', name: 'Sage', description: 'Learns.', metadata: { hitDie: { count: 1, faces: 8 } },
      choices: [{ kind: 'feat', key: 'feat', label: 'Feat', count: 1, level: 4, filter: { families: ['G'] } }] })).id);
    await save(levelTo(await read(), sage, 4)).expect(200);
    const without = await read();
    const pick: PcAcquireRequest = { optionId: sage.id, classId: ID, classLevel: 4, keys: [`${sage.id}:feature:choice.feat.${connoisseur.id}`],
      selections: [picks('feat', [`new-${connoisseur.id}`, connoisseur.name, { catalogId: connoisseur.id }])] };
    const [request] = await take(connoisseur, answers('Druid', ['wis', 'Wisdom']));
    const sheet = await saved([pick, { ...request, keys: request.keys.filter(key => !key.includes(':feature:')) }]);
    expect(source(sheet, connoisseur.id)).toMatchObject({ ability: 'wis', spells: [{ name: 'Druid 1' }, { name: 'Druid 2' }] });
    expect(sheet.entity.abilityScores.int).toBe(without.entity.abilityScores.int + 1);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);

    const undone = await undo(4, [sage, connoisseur, initiate]);
    expect(undone.build.spellSources).toEqual(without.build.spellSources);
    expect(undone.build.features).toEqual(without.build.features);
    expect(undone.entity.abilityScores).toEqual(without.entity.abilityScores);
  });

  test('its ability changed alone reaches the spells after the Magic Initiate\'s changed', async () => {
    const { connoisseur, hold, answers, take, saved, refused, read, unchanged } = await world();
    const initiate = await hold('Druid', ['wis', 'Wisdom']);
    await saved(await take(connoisseur, answers('Druid', ['wis', 'Wisdom'])));
    const alone = async (optionId: number, key: string, ability: [string, string]) => {
      const { build } = await read();
      const feature = build.features.find(entry => entry.source.catalogId === optionId)!;
      const selections = [picks(key, ability)];
      const features = build.features.map(entry => entry === feature ? { ...entry, choices: entry.choices.map(answer => answer.key === key ? selections[0] : answer) } : entry);
      const sent: Parameters<typeof saved> = [[{ optionId, featureId: feature.id, selections, keys: [] }], { build: { ...build, features } }];
      return sent;
    };
    expect(await refused(...await alone(connoisseur.id, 'initiate-ability', ['int', 'Intelligence']))).toHaveLength(1);
    await saved(...await alone(initiate.id, 'spellcasting-ability', ['int', 'Intelligence']));
    await saved(...await alone(connoisseur.id, 'initiate-ability', ['int', 'Intelligence']));
    const { after } = await unchanged();
    expect([source(after, initiate.id)?.ability, source(after, connoisseur.id)?.ability]).toEqual(['int', 'int']);

    // Both in one save, as Edit choices on the Magic Initiate sends them: the build still has the follower's old answer.
    const [requests, sent] = await alone(initiate.id, 'spellcasting-ability', ['cha', 'Charisma']);
    const follower = after.build.features.find(entry => entry.source.catalogId === connoisseur.id)!;
    const both = await saved([...requests, { optionId: connoisseur.id, featureId: follower.id, selections: [picks('initiate-ability', ['cha', 'Charisma'])], keys: [] }], sent);
    expect([source(both, initiate.id)?.ability, source(both, connoisseur.id)?.ability]).toEqual(['cha', 'cha']);
    expect(both.build.features.find(entry => entry.id === follower.id)!.choices.find(answer => answer.key === 'initiate-ability')?.selections[0].key).toBe('cha');
  });

  test('with two Magic Initiates the player picks which one it follows', async () => {
    const { connoisseur, hold, answers, take, saved, refused } = await world();
    await hold('Druid', ['wis', 'Wisdom']);
    await hold('Wizard', ['int', 'Intelligence']);
    expect(await refused(await take(connoisseur, answers('Wizard', ['wis', 'Wisdom'])))).toHaveLength(1);
    const sheet = await saved(await take(connoisseur, answers('Wizard', ['int', 'Intelligence'])));
    expect(source(sheet, connoisseur.id)).toMatchObject({ ability: 'int', spells: [{ name: 'Wizard 1' }, { name: 'Wizard 2' }] });
  });

  test('follows the list picked inside the general Magic Initiate, which is held as a feature of its own', async () => {
    const { connoisseur, option, asks, read, answers, take, saved, refused } = await world();
    const general = await option('feat', 'Magic Initiate');
    const druid = await option('feat', 'Magic Initiate – Druid');
    const { key } = general.choices.find(choice => choice.kind === 'variant')!;
    const parent = await saved([asks(await read(), general, [picks(key, [`new-${druid.id}`, druid.name, { catalogId: druid.id }])])]);
    const child = parent.build.features.find(feature => feature.source.catalogId === druid.id)!;
    await saved([asks(parent, druid, [picks('spellcasting-ability', ['wis', 'Wisdom'])], child.id)]);
    expect(await refused(await take(connoisseur, answers('Wizard', ['wis', 'Wisdom'])))).toHaveLength(1);
    expect(await refused(await take(connoisseur, answers('Druid', ['cha', 'Charisma'])))).toHaveLength(1);
    const sheet = await saved(await take(connoisseur, answers('Druid', ['wis', 'Wisdom'])));
    expect(source(sheet, connoisseur.id)).toMatchObject({ ability: 'wis', spells: [{ name: 'Druid 1' }, { name: 'Druid 2' }] });
  });

  test('is never blocked without a Magic Initiate, and a pick held before one keeps its list', async () => {
    const { connoisseur, hold, answers, take, saved, unchanged } = await world();
    await saved(await take(connoisseur, answers('Cleric', ['cha', 'Charisma'])));
    await hold('Druid', ['wis', 'Wisdom']);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
    expect(source(after, connoisseur.id)).toMatchObject({ ability: 'cha', spells: [{ name: 'Cleric 1' }, { name: 'Cleric 2' }] });
  });
});

// BGG p. 18, Rune Shaper: Comprehend Languages, and as many of thirteen runes as half the proficiency bonus.
describe('Rune Shaper', () => {
  const RUNES = ['fog cloud', 'inflict wounds', 'chromatic orb', 'disguise self', 'burning hands', 'speak with animals', 'armor of agathys', 'goodberry', 'longstrider',
    'command', 'entangle', 'sanctuary', 'thunderwave'];
  const shaper = { name: 'Rune Shaper', source: 'BGG', page: 18, entries: ['Giant runes.'],
    additionalSpells: [{ innate: { _: { daily: { '1e': ['comprehend languages', ...RUNES] } } } }] };
  const rune = (level: '_' | 9 | 17, name: string, spellId: number) => picks(`spells-1-innate-${level}-daily-1e-${level === '_' ? 2 : 1}`, ['new-1', name, { spellId }]);
  const WIS = picks('spellcasting-ability', ['wis', 'Wisdom']);

  async function runes(earlier?: Parameters<typeof pinnedWorld>[1]) {
    const made = await pinnedWorld({ feats: [shaper] }, earlier);
    const spells = new Map<string, number>();
    for (const name of ['comprehend languages', ...RUNES, 'shield']) spells.set(name, await made.createSpell(name, false, 1, false, 'PHB'));
    const sage = await made.detail((await made.create({ kind: 'class', name: 'Sage', description: 'Learns.', metadata: { hitDie: { count: 1, faces: 8 } } })).id);
    const feat = await made.option('feat', 'Rune Shaper');
    const pick = (level: '_' | 9 | 17, name: string) => rune(level, name, spells.get(name)!);
    const level = async (to: number) => made.save(made.levelTo(await made.read(), sage, to)).expect(200);
    const held = async () => {
      const { build, calculated } = await made.read();
      return build.spellSources.flatMap(entry => entry.spells.map(spell => [spell.name, calculated.pools.find(pool => pool.id === spell.freeUsePoolId)?.current])).sort();
    };
    const featureId = async () => (await made.read()).build.features.find(feature => feature.source.catalogId === feat.id)!.id;
    return { ...made, spells, sage, feat, pick, level, held, featureId };
  }

  test('gives only the chosen runes, one at 1 and a different one at 9 and 17, and Undo takes the later ones', async () => {
    const { feat, sage, pick, level, held, asks, read, saved, refused, unchanged, undo, featureId, command } = await runes();
    await level(1);
    expect(await refused([asks(await read(), feat, [WIS, pick('_', 'shield')])])).toEqual(['The spell is not available.']);
    expect((await saved([asks(await read(), feat, [WIS, pick('_', 'command')])])).build.spellSources).toMatchObject([{ ability: 'wis' }]);
    expect(await held()).toEqual([['command', 1], ['comprehend languages', 1]]);

    await level(9);
    const id = await featureId();
    expect(await refused([asks(await read(), feat, [pick(17, 'goodberry')], id)])).not.toEqual([]);
    expect(await refused([asks(await read(), feat, [pick(9, 'command')], id)])).toEqual(['Another choice of this option already has this spell.']);
    // The same rune in the build itself, asked for without repeating the answer.
    const twice = await read();
    expect(await refused([{ ...asks(twice, feat, [pick(9, 'command')], id), selections: undefined }], { build: { ...twice.build,
      features: twice.build.features.map(feature => feature.id === id ? { ...feature, choices: [...feature.choices, pick(9, 'command')] } : feature) } }))
      .toEqual(['Another choice of this option already has this spell.']);
    await saved([asks(await read(), feat, [pick(9, 'goodberry')], id)]);
    await level(17);
    const sheet = await saved([asks(await read(), feat, [pick(17, 'sanctuary')], id)]);
    expect((await held()).map(([name]) => name)).toEqual(['command', 'comprehend languages', 'goodberry', 'sanctuary']);

    // Once free, then only with a slot.
    const source = sheet.build.spellSources[0];
    const spell = source.spells.find(entry => entry.name === 'command')!;
    const cast = { kind: 'cast', sourceId: source.id, spellId: spell.id, payment: { kind: 'freeUse', poolId: spell.freeUsePoolId } };
    await command({ ...cast, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    expect(await held()).toContainEqual(['command', 0]);

    await undo(9, [sage, feat]);
    expect(await held()).toEqual([['command', 0], ['comprehend languages', 1]]);
  });

  test('its casting ability, answered or changed alone, reaches the spells', async () => {
    const { feat, level, asks, read, saved, unchanged, featureId } = await runes();
    await level(1);
    await saved([asks(await read(), feat)]);
    expect((await read()).build.spellSources[0].ability).toBeUndefined();
    for (const [ability, label] of [['wis', 'Wisdom'], ['int', 'Intelligence']]) {
      await saved([{ optionId: feat.id, featureId: await featureId(), selections: [picks('spellcasting-ability', [ability, label])], keys: [] }]);
      expect((await unchanged()).after.build.spellSources[0].ability).toBe(ability);
    }
  });

  test('a character holding all thirteen loses nothing by saving; Update keeps Comprehend Languages and names the runes it takes', async () => {
    const spellGrant = { groupId: 'spells-1', daily: { uses: 1, per: 'spell' as const, recovery: 'long' as const }, withSlot: false };
    const { feat, option, pick, level, held, asks, read, saved, unchanged, featureId, command, load } = await runes({ 'feat:rune shaper|bgg': {
      choices: [], metadata: { spellGroups: [{ id: 'spells-1', label: 'Spell package 1' }],
        spellSuggestions: ['comprehend languages', ...RUNES].map(name => ({ name, source: 'PHB', mode: 'innate' as const, spellGrant })) },
    } });
    await level(9);
    await saved([asks(await read(), feat)]);
    expect(await held()).toHaveLength(14);
    const sheet = await read();
    const source = sheet.build.spellSources[0];
    const languages = source.spells.find(entry => entry.name === 'comprehend languages')!;
    await command({ kind: 'cast', sourceId: source.id, spellId: languages.id, payment: { kind: 'freeUse', poolId: languages.freeUsePoolId },
      expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);

    await load({ feats: [shaper] });
    const now = await option('feat', 'Rune Shaper');
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    expect(await held()).toHaveLength(14);

    const id = await featureId();
    const updated = (await command({ kind: 'refreshOrigin', originRef: `feature:${id}`, expected: { build: after.revisions.build } }).expect(200)).body;
    expect(updated.refreshIssues.map((issue: { message: string }) => issue.message).sort()).toEqual([...RUNES].sort());
    expect(await held()).toEqual([['comprehend languages', 0]]);
    await saved([asks(await read(), now, [WIS, pick('_', 'command'), pick(9, 'goodberry')], id)]);
    expect(await held()).toEqual([['command', 1], ['comprehend languages', 0], ['goodberry', 1]]);
  });
});
