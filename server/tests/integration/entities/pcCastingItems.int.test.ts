import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { PcClassId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { ItemListResult } from 'shared/domain/dnd5e/item.js';
import { isHitChange } from 'shared/domain/dnd5e/statChange.js';
import { pcEffectSources } from 'shared/domain/dnd5e/effects/suggestions.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsItems } from 'src/imports/5etools/5eToolsItemImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { itemSources } from '../../fixtures/5eToolsItems.js';
import { pinnedDruidGear } from '../../support/pinnedDruidGear.js';
import { asToken } from '../../support/http.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function world() {
  const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB'], ['wizard', 'XPHB'], ['paladin', 'XPHB']) });
  const carried = await pinnedDruidGear(({ name, source }) => (source === 'TCE' && [
    '+1 Moon Sickle', '+2 Moon Sickle', '+3 Moon Sickle', '+1 Arcane Grimoire', '+2 Amulet of the Devout', '+3 All-Purpose Tool', "+2 Rhythm-Maker's Drum", '+2 Bloodwell Vial', "Reveler's Concertina",
  ].includes(name)) || name === '+1 Rod of the Pact Keeper' || name.endsWith('Rod of the Honed Mind'));
  expect(carried).toHaveLength(14);
  const [druid, wizard, paladin] = await Promise.all(['Druid', 'Wizard', 'Paladin'].map(name => app.option('class', name)));
  const { build } = await app.read();
  const classes = [druid, wizard, paladin].map((option, i) => ({
    id: option.name as PcClassId, origin: pcBuildOrigin(option), level: 1, hitDie: [8, 6, 10][i],
  }));
  const spellSources = await Promise.all(classes.map(async entry => ({
    id: entry.id, origin: { name: entry.id }, classId: entry.id,
    spells: [{ id: entry.id, spellId: await app.createSpell(`Spell ${entry.id}`, false, 1, false, 'XPHB', [entry.id]), availability: 'alwaysPrepared',
      name: `Spell ${entry.id}`, source: 'XPHB', level: 1 }],
  })));
  const acquire = classes.map(({ id, origin }) => ({
    optionId: origin.catalogId, classId: id, keys: [`${origin.catalogId}:classRules:class`],
  }));
  await app.save({ expectedRevision: 0, acquire, build: { ...build, classes, spellSources, startingClassId: classes[0].id,
    levels: classes.map((row, i) => ({ level: i + 1, classId: row.id, spells: [] })) } }).expect(200);
  const wear = async (stowed?: string) => {
    await app.replaceInventory(carried.map(row => row.name === stowed ? { ...row, equipped: false } : row));
    return app.read();
  };
  const linked = await wear();
  const attune = async (name: string) => {
    const rowId = linked.inventory.items.find(row => row.name === name)!.rowId;
    await app.command({ kind: 'attune', rowId, completedRest: true, prerequisiteMet: true, expected: (await app.read()).revisions }).expect(200);
  };
  const hide = (name: string) => asToken(app.http.put(`/api/dnd5e/items/${carried.find(row => row.name === name)!.itemId}/visibility`),
    app.gm.token).send({ scope: 'library', hidden: true }).expect(200);
  return { ...app, linked, attune, wear, hide };
}

const casting = (sheet: PcSheet) => {
  const { spells: castings } = pcEffectSources(sheet);
  return sheet.calculated.spells.map(spell => [spell.attack, spell.dc, castings.get(spell.spellId!)?.dc]);
};

describe.skipIf(!existsSync(pinnedData))('spellcasting items from the pinned inventory import', () => {
  test('a catalog copy without generic effects still carries its attunement and class identity', async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB']) });
    const items = [
      { name: 'Hide of the Feral Guardian (Exalted)', source: 'EGW', type: 'LA', rarity: 'legendary', reqAttune: true },
      { name: '+1 Arcane Grimoire', source: 'TCE', type: 'SCF', rarity: 'uncommon', reqAttune: true },
    ];
    const plan = buildItemImportPlan(itemSources({ items, groups: [], bases: [], variants: [] }));
    expect((await import5eToolsItems(plan, { revision: 'earlier' })).failed).toBe(0);
    const catalog = (await asToken(app.http.get('/api/dnd5e/items?specifics=true&limit=100'), app.gm.token).expect(200)).body as ItemListResult;
    await app.replaceInventory(items.map(({ name }) => ({
      itemId: catalog.items.find(row => row.name === name)!.id, name, quantity: 1, equipped: true,
    })));
    const rules = (await app.read()).inventory.items.map(row => row.rules);
    expect(rules).toMatchObject([{ feralGuardian: 3, requiresAttunement: true }, { castingItem: 'grimoire', requiresAttunement: true }]);
  });

  test('each canonical item keeps its own printed amounts and class scope', async () => {
    const { linked } = await world();
    const rules = linked.inventory.items.map(row => [
      row.name, row.rules?.castingItem, row.rules?.effects?.flatMap(effect => isHitChange(effect) && effect.only?.with?.includes('spell') ? [effect.amount] : effect.kind === 'add' && effect.to === 'dc' ? [effect.amount] : []),
    ]);
    expect(rules).toEqual(expect.arrayContaining([
      ['+1 Moon Sickle', 'sickle', [1, 1]], ['+2 Moon Sickle', 'sickle', [2, 2]], ['+3 Moon Sickle', 'sickle', [3, 3]],
      ['+1 Arcane Grimoire', 'grimoire', [1, 1]],
      ['+2 Amulet of the Devout', 'devout', [2, 2]], ['+3 All-Purpose Tool', 'tool', [3, 3]],
      ["+2 Rhythm-Maker's Drum", 'drum', [2, 2]], ['+2 Bloodwell Vial', 'vial', [2, 2]],
      ["Reveler's Concertina", 'concertina', [2]],
    ]));
    expect(rules.filter(row => row[1] === 'rod').map(row => row[2])).toEqual(Array.from({ length: 5 }, () => [1, 1]));
  });

  test('a Hunter keeps the held Moon Sickle bonus through class redaction but loses it when the item is hidden', async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(['ranger', 'XPHB'], ['hunter', 'WoW']), throughLevel: 1 });
    const hunter = await app.option('class', 'Hunter');
    const spellId = await app.createSpell("Hunter's Mark", false, 1, false, 'XPHB', ['Ranger']);
    const blank = await app.read();
    const { build } = app.levelTo(blank, hunter, 1);
    await app.saved([app.asks({ build, entity: blank.entity }, hunter)], { build });
    const [sickle] = await pinnedDruidGear(row => row.source === 'TCE' && row.name === '+3 Moon Sickle');
    await app.replaceInventory([sickle]);
    const linked = await app.read();
    expect(linked.calculated.spells[0].spellId).toBe(spellId);
    expect(casting(linked)).toEqual([[5, 13, 13]]);
    const { rowId } = linked.inventory.items[0];
    await app.command({ kind: 'attune', rowId, completedRest: true, prerequisiteMet: true, expected: linked.revisions }).expect(200);
    const held = await app.read();
    expect(casting(held)).toEqual([[8, 16, 16]]);
    expect(held.calculated.suggestedAttacks).toMatchObject([
      { rowId, rollValue: 4, damageValues: [{ expression: '1d4+2' }] },
    ]);

    await app.replaceInventory([{ ...sickle, equipped: false }]);
    const stowed = await app.read();
    expect(stowed.inventory.items[0].copy?.attuned).toBe(true);
    expect(casting(stowed)).toEqual([[5, 13, 13]]);
    await app.replaceInventory([sickle]);
    await app.hide(hunter.id);
    const hiddenClass = await app.read();
    expect(hiddenClass.build.classes[0].origin.catalogId).toBeUndefined();
    expect(hiddenClass.calculated.spells[0]).toMatchObject({ attack: 8, dc: 16 });
    expect(pcEffectSources(hiddenClass).spells.has(spellId)).toBe(false);

    await app.hide(hunter.id, false);
    await asToken(app.http.put(`/api/dnd5e/items/${sickle.itemId}/visibility`), app.gm.token)
      .send({ scope: 'library', hidden: true }).expect(200);
    const hiddenItem = await app.read();
    expect(hiddenItem.inventory.items[0].rules).toBeUndefined();
    expect(casting(hiddenItem)).toEqual([[5, 13, 13]]);
  });

  test('only held class bonuses and a worn Amulet affect the player and encounter DCs on reread', async () => {
    const app = await world();
    const plain = [[5, 13, 13], [2, 10, 10], [2, 10, 10]];
    expect(casting(app.linked)).toEqual(plain);
    await app.attune('+2 Moon Sickle');
    await app.attune('+1 Arcane Grimoire');
    await app.attune('+2 Amulet of the Devout');
    const active = [[9, 17, 17], [5, 13, 13], [4, 12, 12]];
    expect(casting(await app.read())).toEqual(active);
    const stowed = await app.wear('+2 Amulet of the Devout');
    expect(stowed.inventory.items.find(row => row.name === '+2 Amulet of the Devout')?.copy?.attuned).toBe(true);
    expect(casting(stowed)).toEqual([[7, 15, 15], [3, 11, 11], [2, 10, 10]]);
    expect(casting(await app.wear())).toEqual(active);
    await app.hide('+2 Amulet of the Devout');
    await app.hide('+2 Moon Sickle');
    await app.hide('+1 Arcane Grimoire');
    const hidden = await app.read();
    expect(hidden.inventory.items.filter(row => row.copy?.attuned).map(row => row.rules)).toEqual([undefined, undefined, undefined]);
    expect(casting(hidden)).toEqual(plain);
  });
});
