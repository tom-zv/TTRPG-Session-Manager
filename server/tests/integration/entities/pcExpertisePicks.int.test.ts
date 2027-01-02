import { existsSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { classWorld } from '../../support/pcClassPreview.js';
import { picks, pinnedClasses, pinnedData } from '../../support/pinnedPcCatalog.js';

vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));

describe.skipIf(!existsSync(pinnedData))('a feature whose picks give Expertise', () => {
  test.each(['FRHoF', 'PHB'])('the Knowledge Domain (%s) keeps one skill, changes the other and gives both back', async book => {
    const made = await classWorld(() => pinnedClasses(['cleric', 'XPHB', `Knowledge|${book}`], ['cleric', 'PHB', 'Knowledge|PHB']));
    const cleric = await made.named('class', 'Cleric', 'XPHB');
    const knowledge = await made.named('subclass', 'Knowledge Domain', book);
    const blessings = [...made.options.values()].find(option => option.name === 'Blessings of Knowledge' && option.source === book)!;
    const choice = blessings.choices.find(entry => entry.kind === 'skill')!;
    const answer = (...skills: string[]) => [picks(choice.key, ...skills.map((skill): [string, string] => [`skill:${skill.toLowerCase()}`, skill]))];
    const ranks = (sheet: PcSheet) => Object.entries(sheet.build.skills).filter(([, skill]) => skill?.rank === 'expertise').map(([name]) => name).sort();

    const rank = (sheet: PcSheet, skill: 'arcana' | 'history' | 'religion') => sheet.build.skills[skill]?.rank ?? 'none';

    const taken = await made.level(cleric, 3, knowledge, [[blessings, answer('Arcana', 'History')]]);
    expect(ranks(taken)).toEqual(['arcana', 'history']);
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);

    const changed = await made.take([{ option: blessings, featureId: made.featureOf(after, blessings.name).id }], [[blessings, answer('Arcana', 'Religion')]]);
    expect(ranks(changed)).toEqual(['arcana', 'religion']);
    expect(rank(changed, 'history')).toBe('none');
    expect(made.featureOf(changed, blessings.name).choices[0].selections.map(pick => pick.label)).toEqual(['Arcana', 'Religion']);

    const undone = await made.undo(3, [...made.options.values()]);
    expect(undone.build.classes).toMatchObject([{ id: ID, level: 2 }]);
    expect([rank(undone, 'arcana'), rank(undone, 'religion')]).toEqual(['none', 'none']);
  });
});
