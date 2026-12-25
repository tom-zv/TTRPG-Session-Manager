import { expect, test } from 'vitest';
import { corePool } from 'src/db.js';
import { getEncounterDetailsById, getSystemId, insertEncounter } from 'src/api/encounters/encounterModel.js';
import { createCampaign, createGm } from '../../support/factories.js';

test('a model write can be read back with its metadata and JSON notes intact', async () => {
  const { user: gm } = await createGm();
  const campaign = await createCampaign(gm);
  const data = {
    system_id: await getSystemId('dnd5e'),
    campaign_id: campaign.id,
    name: "The dragon's lair",
    description: 'An integration encounter',
    location: 'Mountain',
    difficulty: 'hard',
    gm_notes: [{ text: 'Keep the bridge intact', timestamp: '2026-11-16T00:00:00Z' }],
  };
  const id = await insertEncounter(data, corePool);
  expect(id).toBeGreaterThan(0);
  const encounter = await getEncounterDetailsById(id);
  expect(encounter).toMatchObject({
    id,
    system: 'dnd5e',
    campaign_id: campaign.id,
    status: 'planned',
    name: data.name,
    description: data.description,
    location: data.location,
    difficulty: data.difficulty,
    gm_notes: data.gm_notes,
  });
});
