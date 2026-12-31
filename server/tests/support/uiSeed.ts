/**
 * Seeds a fresh browser server or the shared :3307 server under uiSeed.sh's lock.
 * Everything except the GM flag is created through the app's own HTTP routes
 * and encounter socket; the GM flag has no route, so it goes through authService.registerUser.
 * Every run first rebuilds the schemas, so a second run ends in the same state with the same IDs.
 */
import { randomUUID } from 'node:crypto';
import type { Test } from 'supertest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import type { PlayerCharacterInput } from 'shared/domain/encounters/dnd5e/playerCharacter.js';
import type { CreatedInvitationResponse } from 'shared/DTO/campaigns/types.js';
import type { UserSessionDTO } from 'shared/DTO/auth/types.js';
import { testDatabaseEnv, uiSessionPort } from './env.js';

// Set these before importing config (dotenv preserves existing environment variables).
const shared = process.argv[2] === '--shared';
if (!shared) process.on('disconnect', () => process.exit(1));
const galleryDir = shared ? "" : process.env.TTRPG_GALLERY_DIR;
Object.assign(process.env, testDatabaseEnv, {
  DB_PORT: shared ? testDatabaseEnv.DB_PORT : uiSessionPort(), TTRPG_GALLERY_DIR: galleryDir ?? "",
});
const { dbConfig } = await import('../../src/config/server-config.js');
const { rebuildSchema } = await import('./testDb.js');
const { registerUser } = await import('../../src/api/auth/authService.js');
const { asToken, createHttpAgent } = await import('./http.js');
const { setUpAiLock } = await import('./aiLock.js');
const { closeSocketServers, emitWithAck, startSocketServer } = await import('./socket.js');

const UI_SEED = {
  password: 'ui-check-only',
  aiPassword: 'ui-check-only-ai',
  gm: { username: 'ui-gm', email: 'ui-gm@example.test' },
  player: { username: 'ui-player', email: 'ui-player@example.test' },
  campaign: 'UI Check Campaign',
  pc: 'Seren Vale',
  creature: 'Seed Goblin',
  item: 'Seed Lantern',
  spell: 'Seed Spark',
  runningEncounter: 'Seed Skirmish',
  prepEncounter: 'Seed Ambush',
} as const;

const SHARED = { campaignIds: null, hidden: false };

// rebuildSchema checks the explicit non-development port and existing marker before writing.
// A rebuild rather than a data reset, so edits to the create scripts' own seed rows do not survive.
await rebuildSchema();

const http = createHttpAgent();
const created = <T>(response: { body: unknown }) => response.body as T;

async function signIn(username: string) {
  const response = await http.post('/api/auth/login').send({ username, password: UI_SEED.password }).expect(200);
  const { user, session } = created<UserSessionDTO>(response);
  return { id: user.id, token: session.token };
}

// The GM flag has no HTTP path.
await registerUser({ ...UI_SEED.gm, password: UI_SEED.password, isGM: true });
const gm = await signIn(UI_SEED.gm.username);
const asGm = (request: Test) => asToken(request, gm.token);

// AI has its lock and is off, as the GM finds it. The command that sets the lock up has no route.
const ai = await setUpAiLock(gm.id, UI_SEED.aiPassword);

// Campaign with the player, who registers by invitation like anyone else.
const { campaign } = created<{ campaign: { id: number } }>(
  await asGm(http.post('/api/campaigns')).send({ name: UI_SEED.campaign }).expect(201),
);
const { code } = created<CreatedInvitationResponse>(await asGm(http.post(`/api/campaigns/${campaign.id}/invitations`)).expect(201));
await http.post('/api/auth/register').send({ ...UI_SEED.player, password: UI_SEED.password, invitation: code }).expect(201);
const player = await signIn(UI_SEED.player.username);

// The player's character, which joins the campaign party.
const pcInput: PlayerCharacterInput = {
  name: UI_SEED.pc, size: 'medium', ac: 15, hp: 24, speed: 30,
  abilityScores: { str: 10, dex: 16, con: 14, int: 10, wis: 12, cha: 8 }, imageUrl: null,
};
const pc = created<{ entity: DnD5eEntityDetails }>(
  await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send(pcInput).expect(201),
).entity;

// Opt in so a second campaign never changes the default single-campaign checks.
if (!shared && galleryDir && process.env.TTRPG_UI_GALLERY === "1") {
  const { default: sharp } = await import("sharp");
  const { writeFile } = await import("node:fs/promises");
  const { join, resolve } = await import("node:path");
  const vault = resolve(galleryDir, "../vault");
  if (vault !== process.env.NOTES_VAULT_DIR) throw new Error("Expected the private UI vault");
  const other = "ui-guest";
  const gallery = created<{ campaign: { id: number } }>(
    await asGm(http.post("/api/campaigns")).send({ name: "Gallery Table" }).expect(201),
  ).campaign;
  const invitation = created<CreatedInvitationResponse>(
    await asGm(http.post(`/api/campaigns/${gallery.id}/invitations`)).expect(201),
  );
  await http.post("/api/auth/register").send({
    username: other, email: "ui-guest@example.test", password: UI_SEED.password, invitation: invitation.code,
  }).expect(201);
  await asGm(http.put(`/api/campaigns/${gallery.id}/members/${player.id}`)).expect(200);
  await asGm(http.put(`/api/campaigns/${gallery.id}/party/${pc.templateId}`)).expect(200);
  const image = (background: string) => sharp({ create: { width: 720, height: 480, channels: 4, background } }).png().toBuffer();
  await writeFile(join(vault, "secret-name.png"), await image("#276372"), { flag: "wx" });
  for (const title of ["Inn", "Harbor"]) {
    await writeFile(join(vault, title + ".md"), `# ${title}\n\n![[secret-name.png]]\n`, { flag: "wx" });
  }
  await asGm(http.post(`/api/campaigns/${gallery.id}/gallery/images`))
    .type("image/png").send(await image("#7a2742")).expect(201);
}

// Compendium: one shared creature, item and spell.
const goblin = created<{ entity: DnD5eEntityDetails }>(await asGm(http.post('/api/dnd5e/entities')).send({
  data: {
    name: UI_SEED.creature, role: 'creature', ac: 13, hp: 7, speeds: { walk: 30 }, size: 'small', alignment: 'neutral evil',
    abilityScores: { str: 8, dex: 14, con: 10, int: 10, wis: 8, cha: 8 },
  },
  placement: SHARED,
}).expect(201)).entity;
const item = created<{ item: { id: number } }>(await asGm(http.post('/api/dnd5e/items')).send({
  name: UI_SEED.item, source: 'homebrew', category: 'wondrous item', rarity: 'common', requiresAttunement: false,
  aliases: [], details: { description: 'A lantern that never runs out of oil.' }, placement: SHARED,
}).expect(201)).item;
const spell = created<{ spell: { id: number } }>(await asGm(http.post('/api/dnd5e/spells')).send({
  name: UI_SEED.spell, source: 'homebrew', level: 0, school: 'evocation', ritual: false, concentration: false,
  castingTime: '1 action', castingUnit: 'action', range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false },
  materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: 'A spark leaps to a creature within range.',
  classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: SHARED,
}).expect(201)).spell;

// Encounters: one running with the party and a goblin (the campaign's current board), one in prep.
const createEncounter = async (name: string) => created<{ insertId: number }>(
  await asGm(http.post('/api/dnd5e/encounters')).send({ campaignId: campaign.id, data: { name } }).expect(201),
).insertId;
const running = await createEncounter(UI_SEED.runningEncounter);
const prep = await createEncounter(UI_SEED.prepEncounter);

const server = await startSocketServer();
try {
  const socket = await server.connect('/encounter', gm.token);
  const request = async (encounterId: number, ...requestedEvents: DnD5eEncounterEvent[]) => {
    const ack = await emitWithAck(socket, 'encounter:request', { encounterId, requestId: randomUUID(), requestedEvents });
    if ((ack as { success?: boolean }).success !== true) throw new Error(`Encounter ${encounterId} refused the seed: ${JSON.stringify(ack)}`);
  };
  const join = async (encounterId: number) => {
    const ack = await emitWithAck(socket, 'encounter:join', { encounterId });
    if ((ack as { success?: boolean }).success !== true) throw new Error(`Could not join encounter ${encounterId}: ${JSON.stringify(ack)}`);
  };
  const addGoblin: DnD5eEncounterEvent = { type: 'addEntity', values: { templateId: goblin.templateId, name: goblin.name, hp: goblin.hp } };

  await join(running);
  await request(running, { type: 'addParty', values: {} }, addGoblin);
  await request(running, { type: 'startCombat', values: {} });
  await join(prep);
  await request(prep, addGoblin);
} finally {
  await closeSocketServers();
}

const state = {
  password: UI_SEED.password,
  gm: { id: gm.id, username: UI_SEED.gm.username },
  player: { id: player.id, username: UI_SEED.player.username },
  // Codes: `codeAt(Buffer.from(secret, 'hex'), codeStep())` of src/api/ai/lock/totp.ts.
  ai: { password: ai.password, secret: ai.secret.toString('hex') },
  campaign: { id: campaign.id, name: UI_SEED.campaign },
  pc: { templateId: pc.templateId, name: pc.name, controlledBy: UI_SEED.player.username },
  compendium: {
    creature: { templateId: goblin.templateId, name: goblin.name },
    item: { id: item.id, name: UI_SEED.item },
    spell: { id: spell.id, name: UI_SEED.spell },
  },
  encounters: {
    running: { id: running, name: UI_SEED.runningEncounter, current: true },
    prep: { id: prep, name: UI_SEED.prepEncounter },
  },
};
console.log(`UI seed ready on :${dbConfig.port}\n${JSON.stringify(state, null, 2)}`);
// The socket server's disconnect handlers leave engine timers behind; nothing else is pending.
process.exit(0);
