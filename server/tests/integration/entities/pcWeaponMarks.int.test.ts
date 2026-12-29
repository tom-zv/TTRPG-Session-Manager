import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcBuild, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { asToken } from '../../support/http.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// The Hex Warrior (XGE p55) and Dedicated Weapon (TCE p48) marks, and the VRGR Dhampir's bite (p16), through the real import, the build save and the reload,
// with the pinned 5etools records (CATALOG_CACHE, or server/.cache/5etools). Skipped without them.

const dhampir = () => (JSON.parse(readFileSync(join(pinnedData, 'races.json'), 'utf8')) as { race: { name: string; source: string }[] })
  .race.filter(entry => entry.name === 'Dhampir' && entry.source === 'VRGR');

async function world(revisedMonk = false) {
  const made = await pinnedWorld({ classFile: revisedMonk ? pinnedClasses(['monk', 'XPHB'])
    : pinnedClasses(['monk', 'PHB'], ['warlock', 'PHB', 'Hexblade|XGE']), races: dhampir() });
  const read = () => made.read();
  /** Equips a martial melee weapon and adds the attack it suggests, as Gear's Add attack does. */
  const arm = async (dice: string) => {
    const { body } = await asToken(made.http.post('/api/dnd5e/items'), made.gm.token).send({ name: 'Blade', category: 'melee weapon', source: 'XPHB', rarity: 'none',
      requiresAttunement: false, aliases: [], details: { weaponCategory: 'martial', damage: { type: 'slashing', dice }, properties: [] }, placement: { campaignIds: null, hidden: false } }).expect(201);
    await made.replaceInventory([{ name: 'Blade', quantity: 1, itemId: (body as { item: { id: number } }).item.id, equipped: true }]);
    const sheet = await read();
    const [attack] = sheet.calculated.suggestedAttacks.map(({ rollValue: _roll, damageValues: _damage, rowId: _row, stored, ...entry }) => stored ?? entry);
    return { id: attack.id, sheet: await made.saved([], { build: { ...sheet.build, attacks: [attack] } }) };
  };
  /** Saves a change of the build as the character's own player, and reads the sheet again. */
  const change = async (edit: (build: PcBuild) => PcBuild) => {
    const sheet = await read();
    await made.save({ expectedRevision: sheet.revisions.build, build: edit(sheet.build) }, made.owner.token).expect(200);
    return read();
  };
  const line = (sheet: PcSheet) => sheet.calculated.attacks.filter(attack => attack.id.startsWith('item:')).map(({ rollValue, damageValues }) => `${rollValue} ${damageValues[0].expression}`);
  return { ...made, arm, change, line };
}

describe.skipIf(!existsSync(pinnedData))('weapon marks in the attack list', () => {
  test('a revised Monk opts into Dedicated Weapon, chooses it on a Short Rest and sees the new mark on reload', async () => {
    const made = await world(true);
    const monk = await made.option('class', 'Monk');
    await made.save(made.levelTo(await made.read(), monk, 11)).expect(200);
    await made.load({ classFile: pinnedClasses(['monk', 'PHB']) });
    const before = await made.read();
    const request = made.asks(before, await made.option('classFeature', 'Dedicated Weapon'));
    delete request.classId;
    const held = await made.saved([request]);
    expect(held.build.features.find(feature => feature.name === 'Dedicated Weapon')?.classId).toBe(before.build.classes[0].id);
    await made.change(build => ({ ...build, training: { ...build.training, weapons: [...build.training.weapons, 'Martial'] } }));
    const { id, sheet: armed } = await made.arm('1d6');
    const body = { kind: 'rest', expected: armed.revisions, rest: { kind: 'short', completed: true, dedicatedWeaponId: id } };
    await made.command(body).expect(200);
    const after = await made.read();
    expect(after.revisions.build).toBe(armed.revisions.build + 1);
    expect(after.build.dedicatedWeaponId).toBe(id);
    expect(made.line(after)).toEqual(['6 1d10+2']);
    await made.command(body).expect(409);
  });

  test('a Hexblade marks a weapon, which then attacks with Charisma, and clearing the mark takes it away', async () => {
    const made = await world();
    const sheet = await made.read();
    await made.saved([made.asks(sheet, await made.option('subclassFeature', 'Hex Warrior'))], { entity: { abilityScores: { ...sheet.entity.abilityScores, cha: 18 } } });
    const { id, sheet: armed } = await made.arm('1d8');
    expect([made.line(armed), armed.calculated.pactWeapon]).toEqual([['1 1d8-1'], { hexOffered: [id] }]);
    const marked = await made.change(build => ({ ...build, pactWeaponId: id }));
    expect([made.line(marked), marked.calculated.pactWeapon]).toEqual([['6 1d8+4'], { hexOffered: [id], attackId: id }]);
    expect(marked.build.attacks).toEqual(armed.build.attacks);
    const cleared = await made.change(({ pactWeaponId: _mark, ...build }) => build);
    expect([made.line(cleared), cleared.build.attacks]).toEqual([['1 1d8-1'], armed.build.attacks]);
  });

  test('a Monk marks a dedicated weapon: Dexterity and the Martial Arts die, until the mark, the armor or the feature goes', async () => {
    const made = await world();
    const monk = await made.option('class', 'Monk');
    await made.save(made.levelTo(await made.read(), monk, 11)).expect(200);
    const held = await made.read();
    if (!held.build.features.some(feature => feature.name === 'Dedicated Weapon')) {
      await made.saved([made.asks(held, await made.option('classFeature', 'Dedicated Weapon'))]);
    }
    // A martial weapon the Monk is proficient with from elsewhere: the class itself has none that is not already a Monk weapon.
    await made.change(build => ({ ...build, training: { ...build.training, weapons: [...build.training.weapons, 'Martial'] } }));
    const { id, sheet: armed } = await made.arm('1d6');
    expect(made.line(armed)).toEqual(['3 1d6-1']);
    expect(armed.calculated.dedicatedWeapon).toEqual({ offered: [id] });

    const marked = await made.change(build => ({ ...build, dedicatedWeaponId: id }));
    expect([made.line(marked), marked.calculated.dedicatedWeapon, marked.build.dedicatedWeaponId]).toEqual([['6 1d8+2'], { offered: [id], attackId: id }, id]);
    expect(marked.build.attacks).toEqual(armed.build.attacks);
    expect((await made.read(made.gm.token)).calculated.dedicatedWeapon).toEqual({ offered: [id], attackId: id });

    const dropped = await made.change(build => ({ ...build, features: build.features.filter(feature => feature.name !== 'Dedicated Weapon') }));
    expect([made.line(dropped), dropped.calculated.dedicatedWeapon, dropped.build.dedicatedWeaponId]).toEqual([['3 1d6-1'], undefined, id]);
  });

  test('the VRGR Dhampir\'s bite takes a Monk\'s die and Dexterity', async () => {
    const made = await world();
    const monk = await made.option('class', 'Monk');
    await made.save(made.levelTo(await made.read(), monk, 11)).expect(200);
    const sheet = await made.read();
    const species = await made.option('species', 'Dhampir');
    const build = { ...sheet.build, species: pcBuildOrigin(species) };
    const saved = await made.saved([made.asks({ build, entity: sheet.entity }, species)], { build });
    // Level 11 Monk: proficiency 4, 1d8 and Dexterity 14 over Constitution 12.
    const bite = saved.calculated.attacks.find(entry => entry.name === 'Vampiric Bite')!;
    expect([bite.rollValue, bite.damageValues[0].expression]).toEqual([6, '1d8+2']);
  });
});
