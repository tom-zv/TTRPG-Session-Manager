import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { expect, test, vi } from "vitest";
import type { Item } from "shared/domain/dnd5e/item.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eIdentifiedInventory } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool, dnd5ePool, withReadSnapshot, withTransaction, type SqlExecutor } from "src/db.js";
import { readDamageDefenses } from "src/services/encounters/dnd5e/damageDefenses.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { resolveDamage } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import { addEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { startSocketServer } from "../../support/socket.js";

const NOTE = "from nonmagical attacks while in dim light or darkness";
const fire = { damageType: "fire", kind: "resistance" };
/** The same as the GM reads it, who also sees what gives it. */
const ringFire = { ...fire, sources: ["Grandmother's ring"] };
const cold = { damageType: "cold", kind: "resistance", conditionNote: "while raging" };

/** Lin (0), Orin (1), two mastiffs (2, 3) and a plain scout (4) in a running fight. Mira runs Lin. */
async function table() {
  const http = createHttpAgent();
  const gm = await createGm();
  const mira = await createPlayer();
  const sam = await createPlayer();
  const home = await createCampaign(gm.user, { members: [mira.user, sam.user] });
  const away = await createCampaign(gm.user, { members: [mira.user] });
  const scope = `?campaignId=${home.id}`;
  const created = (response: { body: unknown }) => (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  const character = async (name: string, token: string) => created(await asToken(http.post(`/api/dnd5e/entities/mine${scope}`), token).send({
    name, size: "medium", hp: 20, ac: 12, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
  }).expect(201));
  const creature = async (data: Partial<DnD5eEntityDetails>) => created(await asToken(http.post("/api/dnd5e/entities"), gm.token)
    .send({ data: { role: "creature", hp: 30, ...data }, placement: { campaignIds: null, hidden: false } }).expect(201));

  const lin = await character("Lin", mira.token);
  const orin = await character("Orin", sam.token);
  await asToken(http.put(`/api/dnd5e/entities/${lin}${scope}`), gm.token)
    .send({ data: { resistances: [{ damageType: "cold", conditionNote: "while raging" }] } }).expect(200);
  const mastiff = await creature({
    name: "Shadow Mastiff", conditionImmunities: [{ conditionName: "poisoned" }],
    resistances: ["bludgeoning", "slashing"].map(damageType => ({ damageType, conditionNote: NOTE })),
  });
  const scout = await creature({ name: "Scout", traits: [{ name: "Fire Ward", description: "Resistance to fire damage." }] });
  const { item } = (await asToken(http.post("/api/dnd5e/items"), gm.token).send({
    name: "Ring of Fire Resistance", source: "HB", category: "ring", rarity: "rare", requiresAttunement: false, aliases: [],
    details: { effects: [{ kind: "defense", mode: "resist", value: "fire" }] }, placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { item: Item };

  const encounterId = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: home.id, name: "Ford", gm_notes: [],
  }, gm.user);
  const server = await startSocketServer();
  const board = await scriptedEncounterClient(await server.connect("/encounter", gm.token), encounterId, "GM");
  await board.send([...[lin, orin, mastiff, mastiff, scout].map(id => addEntity(id)), { type: "startCombat", values: {} }]);

  const viewer = ({ user }: typeof mira, campaignId = home.id) => ({ isGm: Boolean(user.is_gm), userId: user.id, campaignId });
  const preview = (who: ReturnType<typeof viewer>, targetIds: number[]) => withReadSnapshot(dnd5ePool, async db =>
    readDamageDefenses(db, (await snapshots.getSnapshot(encounterId, db))!, who, targetIds));
  /** The locks and isolation of a real encounter request, then the read Apply makes. */
  type Read = (db: SqlExecutor) => ReturnType<typeof readDamageDefenses>;
  const applying = (task: (db: SqlExecutor, read: Read) => Promise<void>, targetIds: number[]) => withTransaction(corePool, async db => {
    const campaign = await lockCampaignAndCurrentEncounter(db, home.id);
    const state = (await snapshots.getSnapshot(encounterId, db))!;
    await PcEncounterAuthority.open(db, home.id, campaign, state, [], false);
    const read: Read = executor => readDamageDefenses(executor, state, viewer(gm), targetIds);
    await task(db, read);
    return read(db);
  }, "READ COMMITTED");
  const carry = async (items: object[], id = lin, { token } = mira) => ((await asToken(http.put(`/api/dnd5e/entities/${id}/inventory${scope}`), token)
    .send({ items }).expect(200)).body as DnD5eIdentifiedInventory).items;
  const sheet = async () => (await asToken(http.get(`/api/dnd5e/entities/${lin}/pc-sheet${scope}`), mira.token).expect(200)).body as PcSheet;
  const itemHidden = (hidden: boolean) =>
    asToken(http.put(`/api/dnd5e/items/${item.id}/visibility`), gm.token).send({ scope: "library", hidden }).expect(200);
  const ring = (equipped: boolean) => ({ name: "Grandmother's ring", quantity: 1, itemId: item.id, equipped });
  return { gm, mira, sam, home, away, lin, orin, mastiff, scout, board, viewer, preview, applying, carry, sheet, itemHidden, ring };
}

const settled = (targetId: number) => ({ targetId, status: "settled" });

/** `db`, with `change` committed right after its first read of the item catalog and before the next statement. */
function changingAfterCatalogRead(db: SqlExecutor, change: () => Promise<unknown>): SqlExecutor {
  let due = true;
  const execute = async (sql: string, values?: Parameters<SqlExecutor["execute"]>[1]) => {
    const result = await db.execute<RowDataPacket[]>(sql, values);
    if (due && sql.includes("dnd5e.items")) {
      due = false;
      await change();
    }
    return result;
  };
  return { execute: execute as SqlExecutor["execute"] };
}

/** Someone else's transaction is queued on a row this test holds, or holds one it wants. */
const waitForRowLock = () => vi.waitFor(async () => {
  const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT 1 FROM performance_schema.data_lock_waits");
  expect(rows.length).toBeGreaterThan(0);
});

test("the GM reads stored rules for two copies with their own wording, and none for a creature described only in prose", async () => {
  const t = await table();
  // Older and imported rows can repeat a rule, vary its case or lack a type.
  await dnd5ePool.query("INSERT INTO entity_resistances (entity_id, damage_type, condition_note) VALUES ?", [[
    [t.mastiff, "Bludgeoning", NOTE.toUpperCase()], [t.mastiff, "", null], [t.mastiff, "radiant", " "],
  ]]);
  await dnd5ePool.query("INSERT INTO entity_vulnerabilities (entity_id, damage_type) VALUES (?, 'radiant')", [t.mastiff]);

  const read = await t.preview(t.viewer(t.gm), [3, 2, 4, 99]);
  const defenses = [
    { damageType: "bludgeoning", kind: "resistance", conditionNote: NOTE }, { damageType: "slashing", kind: "resistance", conditionNote: NOTE },
    { damageType: "radiant", kind: "resistance" }, { damageType: "radiant", kind: "vulnerability" },
  ];
  expect(read).toEqual([
    { targetId: 3, status: "known", defenses }, { targetId: 2, status: "known", defenses },
    { targetId: 4, status: "known", defenses: [] }, { targetId: 99, status: "unknown" },
  ]);
  const [first] = read;
  if (first.status !== "known") throw new Error("No mastiff rules");
  const hit = { targetId: 3, mode: "rolled", share: "full", portions: [{ amount: 11, damageType: "bludgeoning" }], defenses: first.defenses } as const;
  expect(resolveDamage(hit)).toMatchObject({ status: "pending", questions: [{ kind: "ruling", rules: [{ conditionNote: NOTE }] }] });
  expect(resolveDamage({ ...hit, rulings: [{ damageType: "bludgeoning", outcome: "resistance" }] })).toMatchObject({ amount: 5 });
});

test("a character's rules follow the gear on its sheet, counting two worn copies once", async () => {
  const t = await table();
  const rules = async () => {
    const [player] = await t.preview(t.viewer(t.mira), [0]);
    expect(await t.preview(t.viewer(t.gm), [0])).toMatchObject([player]);
    return player.status === "known" ? player.defenses : player.status;
  };
  expect(await rules()).toEqual([cold]);
  const rows = await t.carry([t.ring(true), t.ring(true)]);
  expect(await rules()).toEqual([cold, fire]);
  expect((await t.sheet()).calculated.defenses.resist.map(entry => entry.value)).toEqual(["cold", "fire", "fire"]);

  await t.itemHidden(true);
  expect(await rules()).toEqual([cold]);
  await t.itemHidden(false);
  await t.carry(rows.map(row => ({ ...row, equipped: false })));
  expect(await rules()).toEqual([cold]);
});

test("a player learns nothing from any recipient whose sheet they cannot read", async () => {
  const t = await table();
  await t.carry([t.ring(true)]);
  const known = { targetId: 0, status: "known", defenses: [cold, fire] };
  const everyone = [0, 1, 2, 3, 4, 99];
  expect(await t.preview(t.viewer(t.mira), everyone)).toEqual([known, ...[1, 2, 3, 4, 99].map(settled)]);
  expect(await t.preview(t.viewer(t.sam), [0, 2, 4])).toEqual([0, 2, 4].map(settled));
  // Lin is not in the other campaign's party, though Mira is a member there.
  expect(await t.preview(t.viewer(t.mira, t.away.id), [0])).toEqual([settled(0)]);

  await t.board.send({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } });
  await t.board.send({ type: "setHidden", values: { targetId: 3, hidden: true } });
  expect(await t.preview(t.viewer(t.mira), everyone)).toEqual([known, ...[1, 2, 3, 4, 99].map(settled)]);
  expect((await t.preview(t.viewer(t.gm), [3]))[0].status).toBe("known");

  await t.board.send({ type: "setHidden", values: { targetId: 0, hidden: true } });
  expect(await t.preview(t.viewer(t.mira), [0])).toEqual([settled(0)]);
  await t.board.send({ type: "setHidden", values: { targetId: 0, hidden: false } });
  await campaignService.removeMember(t.home.id, t.mira.user.id);
  expect(await t.preview(t.viewer(t.mira), [0])).toEqual([settled(0)]);
});

test("Apply reads gear changed while it waited and holds off a change made after its locks", async () => {
  const t = await table();
  const [row] = await t.carry([t.ring(true)]);

  // Taking the ring off is stored but not committed when Apply reaches the character.
  const applied = await withTransaction(dnd5ePool, async db => {
    await db.execute("SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [t.lin]);
    await db.execute("UPDATE dnd5e.entities SET inventory = JSON_SET(inventory, '$[0].equipped', FALSE) WHERE id = ?", [t.lin]);
    const pending = t.applying(async () => {}, [0]);
    await waitForRowLock();
    return { pending };
  });
  expect(await applied.pending).toEqual([{ targetId: 0, status: "known", defenses: [cold] }]);

  let change: Promise<unknown> | undefined;
  const held = await t.applying(async () => {
    change = t.carry([{ ...row, equipped: true }]);
    await waitForRowLock();
  }, [0]);
  expect(held).toEqual([{ targetId: 0, status: "known", defenses: [cold] }]);
  await change;
  expect(await t.preview(t.viewer(t.gm), [0])).toEqual([{ targetId: 0, status: "known", defenses: [cold, ringFire] }]);
});

test("two characters wearing the same item get one catalog answer when the GM hides it during the hit", async () => {
  const t = await table();
  await t.carry([t.ring(true)]);
  await t.carry([t.ring(true)], t.orin, t.sam);
  const lin = (...defenses: object[]) => ({ targetId: 0, status: "known", defenses });
  const orin = (...defenses: object[]) => ({ targetId: 1, status: "known", defenses });

  const hide = vi.fn(() => t.itemHidden(true));
  let during: unknown;
  const after = await t.applying(async (db, read) => {
    during = await read(changingAfterCatalogRead(db, hide));
  }, [0, 1]);
  expect(hide).toHaveBeenCalledOnce();
  expect(during).toEqual([lin(cold, ringFire), orin(ringFire)]);
  // The next read in the same transaction sees the ring gone for both.
  expect(after).toEqual([lin(cold), orin()]);
  expect(await t.preview(t.viewer(t.gm), [1, 0])).toEqual([orin(), lin(cold)]);
  expect(await t.preview(t.viewer(t.mira), [0, 1])).toEqual([lin(cold), settled(1)]);
});

test("a hit spanning more than 65,535 item links includes late matches from the same catalog read", async () => {
  const t = await table();
  const templateIds: number[] = [];
  // 132 legal inventories of 499 missing links each, then a real worn ring on the last PC.
  for (let instanceId = 0; instanceId < 132; instanceId++) {
    const [{ insertId }] = await corePool.execute<ResultSetHeader>("INSERT INTO core.entities (name) VALUES (?)", [`Guard ${instanceId}`]);
    const items = Array.from({ length: 499 }, (_, i) => ({
      name: "Lost gear", quantity: 1, itemId: 1_000_000 + instanceId * 499 + i, equipped: false,
    }));
    if (instanceId === 131) items.push(t.ring(true));
    await dnd5ePool.execute("INSERT INTO dnd5e.entities (id, role, ability_scores, inventory) VALUES (?, 'pc', '{}', ?)",
      [insertId, JSON.stringify(items)]);
    templateIds.push(insertId);
  }
  const members = templateIds.map((templateId, instanceId) => ({ ...t.board.state.entityStates[0], instanceId, templateId }));
  const targets = members.map(member => member.instanceId);
  const read = (db: SqlExecutor) => readDamageDefenses(db, { ...t.board.state, entityStates: members }, t.viewer(t.gm), targets);
  await withTransaction(corePool, async db => {
    const hide = vi.fn(() => t.itemHidden(true));
    const during = await read(changingAfterCatalogRead(db, hide));
    expect(hide).toHaveBeenCalledOnce();
    expect(during.at(-1)).toEqual({ targetId: 131, status: "known", defenses: [ringFire] });
    expect((await read(db)).at(-1)).toEqual({ targetId: 131, status: "known", defenses: [] });
  }, "READ COMMITTED");
});

test("a shared item protects only the character wearing it", async () => {
  const t = await table();
  await t.carry([t.ring(false), t.ring(true)]);
  const [row] = await t.carry([t.ring(false)], t.orin, t.sam);
  const lin = { targetId: 0, status: "known", defenses: [cold, fire] }, linForGm = { ...lin, defenses: [cold, ringFire] };
  const orin = (...defenses: object[]) => ({ targetId: 1, status: "known", defenses });
  expect(await t.preview(t.viewer(t.gm), [1, 0])).toEqual([orin(), linForGm]);
  expect(await t.preview(t.viewer(t.mira), [1, 0])).toEqual([settled(1), lin]);

  await t.carry([{ ...row, equipped: true }], t.orin, t.sam);
  expect(await t.preview(t.viewer(t.gm), [1, 0])).toEqual([orin(ringFire), linForGm]);
  expect(await t.preview(t.viewer(t.sam), [1, 0])).toEqual([orin(fire), settled(0)]);
});
