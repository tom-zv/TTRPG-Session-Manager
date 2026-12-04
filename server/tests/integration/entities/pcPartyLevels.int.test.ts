import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { PcBuild, PcClassId, PcPartyLevels, PcSheet } from 'shared/DTO/pcSheets/types.js';
import campaignService from 'src/api/campaigns/campaignService.js';
import { replaceEntityCampaigns } from 'src/api/compendium/entities/entityScopeModel.js';
import { setPcSheetListeners } from 'src/api/pcSheets/pcSheetChanges.js';
import { corePool, dnd5ePool } from 'src/db.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const WIZARD = 'wiz' as PcClassId;

const pcInput = (name: string) => ({
  name, size: 'medium', ac: 12, hp: 20, speed: 30, imageUrl: null,
  abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
});

const atLevel = (build: PcBuild, level: number, advancement: PcBuild['advancement'] = build.advancement): PcBuild => ({
  ...build, advancement, startingClassId: WIZARD,
  levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: WIZARD, spells: [] })),
  classes: [{ id: WIZARD, origin: { name: 'Wizard' }, level, hitDie: 6 }],
});

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const owner = await createPlayer();
  const other = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [owner.user, other.user] });
  const elsewhere = await createCampaign(gm.user, { members: [owner.user] });

  const makePc = async (name: string, campaignId = campaign.id) => ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaignId}`), owner.token)
    .send(pcInput(name)).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;
  const sheetUrl = (id: number, path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
  const read = async (id: number, token = gm.token) => (await asToken(http.get(sheetUrl(id)), token).expect(200)).body as PcSheet;
  const save = (id: number, token: string, body: unknown) => asToken(http.put(sheetUrl(id, '/build')), token).send(body as object);
  const levelTo = async (id: number, level: number, token = gm.token, advancement?: PcBuild['advancement']) => {
    const sheet = await read(id);
    return (await save(id, token, { expectedRevision: sheet.revisions.build, build: atLevel(sheet.build, level, advancement) }).expect(200)).body as PcSheet;
  };
  const partyUrl = (campaignId = campaign.id) => `/api/dnd5e/party-levels?campaignId=${campaignId}`;
  const getParty = (token: string, campaignId?: number) => asToken(http.get(partyUrl(campaignId)), token);
  const grant = (token: string, grants: { entityId: number; toLevel: number }[], campaignId?: number) =>
    asToken(http.post(partyUrl(campaignId)), token).send({ grants });
  const stored = async (id: number) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT build_revision, play_revision FROM dnd5e.pc_sheets WHERE entity_id = ?', [id]);
    return rows[0] ?? null;
  };
  return { http, gm, owner, other, campaign, elsewhere, makePc, read, save, levelTo, getParty, grant, stored, sheetUrl };
}

/** The entity ids of the sheet change signals raised while `run` runs. */
async function signalsDuring(run: () => Promise<unknown>): Promise<number[]> {
  const signals: number[] = [];
  const restore = setPcSheetListeners({ changed: change => { signals.push(change.entityId); } });
  try {
    await run();
  } finally {
    restore();
  }
  return signals;
}

describe('the GM reads and grants the party\'s levels', () => {
  test('a GM reads the party in name order with levels and players; a player is refused; another campaign answers as access does elsewhere', async () => {
    const { gm, owner, other, campaign, makePc, levelTo, getParty } = await setup();
    const zed = await makePc('Zed');
    const ada = await makePc('Ada');
    await levelTo(ada, 6);
    await levelTo(zed, 2, gm.token, 'xp');

    const { party } = (await getParty(gm.token).expect(200)).body as PcPartyLevels;
    expect(party.map(row => row.name)).toEqual(['Ada', 'Zed']);
    expect(party[0]).toMatchObject({ entityId: ada, level: 6, availableLevel: 6, advancement: 'milestone', players: [owner.user.username] });
    expect(party[1]).toMatchObject({ entityId: zed, level: 2, availableLevel: 2, advancement: 'xp' });

    await getParty(owner.token).expect(403);
    await getParty(other.token).expect(403);
    const missing = await getParty(gm.token, campaign.id + 100_000);
    expect(missing.status).toBe(404);
  });

  test('a grant raises each sheet\'s granted level, leaves build revisions alone, and sent twice changes nothing', async () => {
    const { gm, makePc, levelTo, grant, read, stored } = await setup();
    const a = await makePc('Ada');
    const b = await makePc('Bo');
    await levelTo(a, 2);
    await levelTo(b, 6);
    const before = { a: await stored(a), b: await stored(b) };

    const first = (await grant(gm.token, [{ entityId: a, toLevel: 3 }, { entityId: b, toLevel: 7 }]).expect(200)).body as PcPartyLevels;
    expect(first.party.map(row => [row.name, row.level, row.availableLevel])).toEqual([['Ada', 2, 3], ['Bo', 6, 7]]);
    expect((await read(a)).play.grantedLevel).toBe(3);
    expect((await read(b)).play.grantedLevel).toBe(7);
    const after = { a: await stored(a), b: await stored(b) };
    expect(after.a?.build_revision).toBe(before.a?.build_revision);
    expect(after.b?.build_revision).toBe(before.b?.build_revision);

    const second = (await grant(gm.token, [{ entityId: a, toLevel: 3 }, { entityId: b, toLevel: 7 }]).expect(200)).body as PcPartyLevels;
    expect(second).toEqual(first);
    expect({ a: await stored(a), b: await stored(b) }).toEqual(after);
    // A lower target never lowers a grant.
    await grant(gm.token, [{ entityId: a, toLevel: 1 }]).expect(200);
    expect((await read(a)).play.grantedLevel).toBe(3);
  });

  test('a character without a sheet row can be granted, and the ceiling is level 20', async () => {
    const { gm, makePc, grant, read, stored } = await setup();
    const fresh = await makePc('Fresh');
    expect(await stored(fresh)).toBeNull();
    const granted = (await grant(gm.token, [{ entityId: fresh, toLevel: 2 }]).expect(200)).body as PcPartyLevels;
    expect(granted.party[0]).toMatchObject({ level: 0, availableLevel: 2 });
    expect((await read(fresh)).play.grantedLevel).toBe(2);
    await grant(gm.token, [{ entityId: fresh, toLevel: 21 }]).expect(400);
  });

  test('a body naming a character outside the party is refused before anything is written, and a player cannot grant', async () => {
    const { gm, owner, makePc, elsewhere, grant, read } = await setup();
    const inside = await makePc('Inside');
    const outside = await makePc('Outside', elsewhere.id);
    const refused = await grant(gm.token, [{ entityId: inside, toLevel: 5 }, { entityId: outside, toLevel: 5 }]).expect(400);
    expect(JSON.stringify(refused.body)).toContain('grants.1.entityId');
    expect((await read(inside)).play.grantedLevel).toBeUndefined();
    await grant(owner.token, [{ entityId: inside, toLevel: 5 }]).expect(403);
    await grant(gm.token, []).expect(400);
  });

  test('a grant signals each character whose grant changed, and none at or above the level sent', async () => {
    const { gm, makePc, levelTo, grant } = await setup();
    const a = await makePc('Ada');
    const b = await makePc('Bo');
    const c = await makePc('Cy');
    await levelTo(a, 2);
    await levelTo(b, 6);
    await levelTo(c, 4);
    await grant(gm.token, [{ entityId: b, toLevel: 7 }]).expect(200);

    const signals = await signalsDuring(() => grant(gm.token, [
      { entityId: a, toLevel: 3 }, { entityId: b, toLevel: 7 }, { entityId: c, toLevel: 5 },
    ]).expect(200));
    expect([...signals].sort((x, y) => x - y)).toEqual([a, c].sort((x, y) => x - y));

    // The same grant again, and a lower one, raise nothing.
    expect(await signalsDuring(() => grant(gm.token, [{ entityId: a, toLevel: 3 }, { entityId: b, toLevel: 6 }]).expect(200))).toEqual([]);
  });

  test('a party character limited to another campaign is not listed, and a grant naming it writes nothing and signals nothing', async () => {
    const { gm, elsewhere, makePc, levelTo, getParty, grant, read } = await setup();
    const a = await makePc('Ada');
    const b = await makePc('Bo');
    const c = await makePc('Cy');
    await levelTo(a, 2);
    await levelTo(c, 2);
    await replaceEntityCampaigns(corePool, b, 'listed', [{ campaignId: elsewhere.id, hidden: false }]);

    const { party } = (await getParty(gm.token).expect(200)).body as PcPartyLevels;
    expect(party.map(row => row.entityId)).toEqual([a, c]);

    let refused: { body: unknown } | undefined;
    const signals = await signalsDuring(async () => {
      refused = await grant(gm.token, [{ entityId: a, toLevel: 3 }, { entityId: b, toLevel: 3 }, { entityId: c, toLevel: 3 }]).expect(400);
    });
    expect(JSON.stringify(refused?.body)).toContain('grants.1.entityId');
    expect(signals).toEqual([]);
    expect((await read(a)).play.grantedLevel).toBeUndefined();
    expect((await read(c)).play.grantedLevel).toBeUndefined();
  });

  test('an archived campaign is refused as other writes are', async () => {
    const { gm, campaign, makePc, grant } = await setup();
    const id = await makePc('Ada');
    await campaignService.archiveCampaign(campaign.id);
    expect((await grant(gm.token, [{ entityId: id, toLevel: 2 }])).status).toBe(404);
  });
});

describe('a player cannot outrun the levels made available', () => {
  test('a player\'s save above the available level is refused on build.classes until a grant; a GM, creation and enough XP pass', async () => {
    const { gm, owner, makePc, levelTo, read, save, grant, stored } = await setup();
    const id = await makePc('Ada');
    // Creation: the first class needs no grant.
    await levelTo(id, 1, owner.token);

    const sheet = await read(id, owner.token);
    const refused = await save(id, owner.token, { expectedRevision: sheet.revisions.build, build: atLevel(sheet.build, 2) }).expect(400);
    expect(JSON.stringify(refused.body)).toContain('build.classes');
    expect((await read(id, owner.token)).build.classes[0]?.level).toBe(1);
    expect((await stored(id))?.build_revision).toBe(sheet.revisions.build);

    await grant(gm.token, [{ entityId: id, toLevel: 2 }]).expect(200);
    const granted = await read(id, owner.token);
    await save(id, owner.token, { expectedRevision: granted.revisions.build, build: atLevel(granted.build, 2) }).expect(200);

    // The GM's save needs no grant.
    await levelTo(id, 4);
    // A save that claims XP advancement does not help; the stored one counts.
    const again = await read(id, owner.token);
    await save(id, owner.token, { expectedRevision: again.revisions.build, build: atLevel(again.build, 5, 'xp') }).expect(400);
  });

  test('an XP character with enough XP levels without a grant', async () => {
    const { gm, owner, makePc, levelTo, read, save, http, sheetUrl } = await setup();
    const id = await makePc('Xan');
    await levelTo(id, 2, gm.token, 'xp');
    const sheet = await read(id, owner.token);
    await save(id, owner.token, { expectedRevision: sheet.revisions.build, build: atLevel(sheet.build, 3) }).expect(400);
    const xp = await read(id);
    await asToken(http.post(sheetUrl(id, '/commands')), gm.token).send({ kind: 'setXp', xp: 900, expected: { play: xp.revisions.play } }).expect(200);
    const fresh = await read(id, owner.token);
    await save(id, owner.token, { expectedRevision: fresh.revisions.build, build: atLevel(fresh.build, 3) }).expect(200);
    expect((await read(id, owner.token)).build.classes[0]?.level).toBe(3);
  });
});
