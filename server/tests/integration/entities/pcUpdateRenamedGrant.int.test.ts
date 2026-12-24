import { describe, expect, test } from 'vitest';
import type { PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { setup } from '../../support/pcAcquireSetup.js';

// Update of a sheet after the GM renamed a fixed 2014 skill that has an "instead of" choice in the option editor: the
// old skill goes, the new one is offered to add, and an answered choice stays.

const value = (name: string) => ({ category: 'skill' as const, value: `skill:${name.toLowerCase()}`, label: name, eligibility: 'untrained' as const });
const INSTEAD: PcFeatureChoice = { key: 'skill-persuasion-instead', selections: [{ key: 'skill:deception', label: 'Deception' }] };

async function world() {
  const made = await setup();
  const envoy = await made.create({ kind: 'background', name: 'Envoy', description: 'Speaks.',
    metadata: { proficiencies: [{ kind: 'skill', value: 'persuasion', label: 'Persuasion', grantId: 'skill-persuasion' }] },
    choices: [{ kind: 'proficiency', key: 'skill-persuasion-instead', label: 'Choose a skill instead of Persuasion', count: 1,
      substituteFor: 'skill-persuasion', values: [value('Deception'), value('Intimidation')] }] });
  const take = async (selections: PcFeatureChoice[]) => {
    const option = await made.detail(envoy.id, made.owner.token);
    const sheet = await made.read();
    const build = { ...sheet.build, background: pcBuildOrigin(option) };
    const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, selections, taking: true }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    const response = await made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: envoy.id, selections, keys }] });
    expect(response.body.details ?? []).toEqual([]);
    return response.body as PcSheet;
  };
  /** The GM renames the fixed skill: the body the option editor saves for it (`optionDraft.test.ts`). */
  const rename = () => made.edit(envoy.id, {
    metadata: { proficiencies: [{ kind: 'skill', value: 'intimidation', label: 'Intimidation', grantId: 'skill-persuasion' }] },
    choices: [{ kind: 'proficiency', key: 'skill-persuasion-instead', label: 'Choose a skill instead of Intimidation', count: 1,
      substituteFor: 'skill-persuasion', values: [value('Deception'), value('Persuasion')] }],
  });
  const update = async (keys?: string[]) => (await made.command({
    kind: 'refreshOrigin', originRef: 'background', ...(keys ? { keys } : {}), expected: { build: (await made.read()).revisions.build },
  }).expect(200)).body as PcSheet;
  /** The new skill's line, which the Update review offers under "Also add". */
  const newSkill = `${envoy.id}:skill:intimidation`;
  const ranks = (sheet: PcSheet) => Object.fromEntries((['persuasion', 'intimidation', 'deception'] as const).map(skill => [skill, sheet.build.skills[skill]?.rank ?? 'none']));
  return { ...made, envoy, take, rename, update, newSkill, ranks };
}

describe('Update after a fixed skill with an "instead of" choice was renamed', () => {
  test('releases the old skill, and gives the new one when its line is ticked', async () => {
    const made = await world();
    expect(made.ranks(await made.take([]))).toEqual({ persuasion: 'proficient', intimidation: 'none', deception: 'none' });
    await made.rename();
    const sheet = await made.read();
    const option = await made.detail(made.envoy.id, made.owner.token);
    expect(resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections: [] }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key)).toContain(made.newSkill);
    await made.update([made.newSkill]);
    expect(made.ranks(await made.read(made.owner.token))).toEqual({ persuasion: 'none', intimidation: 'proficient', deception: 'none' });
  });

  test('with the line left unticked only releases the old skill', async () => {
    const made = await world();
    await made.take([]);
    await made.rename();
    await made.update();
    expect(made.ranks(await made.read())).toEqual({ persuasion: 'none', intimidation: 'none', deception: 'none' });
  });

  test('a sheet that answered the choice keeps its answer', async () => {
    const made = await world();
    const before = await made.read();
    await made.save({ expectedRevision: before.revisions.build, build: { ...before.build, skills: { ...before.build.skills, persuasion: { rank: 'proficient' } } } }).expect(200);
    const taken = await made.take([INSTEAD]);
    expect(made.ranks(taken)).toEqual({ persuasion: 'proficient', intimidation: 'none', deception: 'proficient' });
    await made.rename();
    const updated = await made.update();
    expect(updated.refreshIssues).toBeUndefined();
    const sheet = await made.read(made.owner.token);
    expect(sheet.build.background?.choices).toMatchObject([INSTEAD]);
    expect(made.ranks(sheet)).toEqual({ persuasion: 'proficient', intimidation: 'none', deception: 'proficient' });
  });
});
