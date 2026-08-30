import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { Item } from 'shared/domain/dnd5e/item.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { createCampaign, createGm, createPlayer } from './factories.js';
import { asToken, createHttpAgent } from './http.js';

const SHARED = { campaignIds: null, hidden: false };

/** A GM, a campaign with one player, and short requests for records of every Compendium family. */
export async function createCompendium() {
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const send = (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = gm.token) => {
    const request = asToken(http[method](`/api/dnd5e${path}`), token);
    return body === undefined ? request : request.send(body);
  };
  const itemInput = (name: string, patch: object = {}) => ({
    name, source: 'homebrew', category: 'wondrous item', rarity: 'rare', requiresAttunement: false, aliases: [], details: {}, ...patch,
  });
  return {
    gm, player, campaign, send, itemInput,
    joinParty: (entityId: number) => asToken(http.put(`/api/campaigns/${campaign.id}/party/${entityId}`), gm.token).expect(200),
    createItem: async (name: string, patch: object = {}) =>
      ((await send('post', '/items', { ...itemInput(name, patch), placement: SHARED }).expect(201)).body as { item: Item }).item,
    createOption: async (name: string, patch: Partial<PcCatalogCreateInput> = {}) =>
      (await send('post', '/pc-options', { kind: 'feat', name, description: 'Rules.', placement: 'global', ...patch }).expect(201)).body as PcCatalogOptionDetail,
    createEntity: async (name: string, patch: object = {}) =>
      ((await send('post', '/entities', {
        data: {
          name, role: 'creature', ac: 12, hp: 20, speeds: { walk: 30 }, size: 'medium', alignment: 'neutral',
          abilityScores: { str: 10, dex: 12, con: 12, int: 10, wis: 10, cha: 10 }, ...patch,
        },
        placement: SHARED,
      }).expect(201)).body as { entity: DnD5eEntityDetails }).entity,
  };
}
