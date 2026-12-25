import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import { login } from '../../src/api/auth/authService.js';
import campaignService from '../../src/api/campaigns/campaignService.js';
import userModel from '../../src/api/users/userModel.js';

export const factoryPassword = 'test-password-only';

let factoryHash: Promise<string> | undefined;

/**
 * One real Argon2 hash of factoryPassword per test file, shared by the synthetic accounts below. Its
 * cost is the lowest Argon2 accepts: a hash carries its own cost, so every factory login is still
 * verified but takes 1 ms instead of 35. Registration and credential tests go through the real
 * endpoint, so they still hash and salt per user at full cost.
 * A rejected hash is forgotten, so the next factory call computes it again.
 */
function factoryPasswordHash() {
  factoryHash ??= argon2.hash(factoryPassword, { memoryCost: 1024, timeCost: 2, parallelism: 1 }).catch((error: unknown) => {
    factoryHash = undefined;
    throw error;
  });
  return factoryHash;
}

/** A new account with its own row and a session from the real login. */
async function createUser(isGM: boolean) {
  const username = `test-${randomUUID().slice(0, 24)}`;
  const insertId = await userModel.insertUserRecord(username, await factoryPasswordHash(), `${username}@example.test`, isGM);
  if (!insertId) throw new Error(`Failed to create factory user ${username}`);
  const { userDb, sessionDb } = await login(username, factoryPassword);
  return { user: userDb, token: sessionDb.token };
}

export const createGm = () => createUser(true);
export const createPlayer = () => createUser(false);

/** The code of a GM's open invitation to the campaign. */
export const createInvitation = async (gm: { id: number }, campaignId: number): Promise<string> =>
  (await campaignService.createInvitation(campaignId, gm.id)).code;

/** A campaign created through the real service, with these players admitted. */
export async function createCampaign(gm: { id: number }, options: { name?: string; members?: { id: number }[] } = {}) {
  const campaign = await campaignService.createCampaign(options.name ?? `campaign-${randomUUID().slice(0, 8)}`, null, null, gm.id);
  for (const member of options.members ?? []) await campaignService.addMember(campaign.id, member.id);
  return campaign;
}
