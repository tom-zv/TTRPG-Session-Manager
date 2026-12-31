import { flipSpend } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { reactionSpent, reactionMark } from "shared/domain/encounters/dnd5e/testSupport.js";
import { expect, test } from "vitest";
import type { EncounterHistory, HistoryCursor, HistoryEntry } from "shared/DTO/encounterHistory.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const TESS = 0, FINN = 1, GUARD = 2, OGRE = 3, SPY = 4;
const NAMES = ["Tess", "Finn", "Guard", "Ogre", "Zzspy"];

/** Tess and Finn belong to one player. The spy is out of sight and acts last, after the Ogre. */
async function table(monsterHp: "status" | "hidden" | "exact" = "status") {
  const agent = createHttpAgent(), gm = await createGm(), player = await createPlayer(), other = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user, other.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Ambush", gm_notes: [] }, gm.user);
  const templates: number[] = [];
  const control = (instanceId: number, userIds: number[]) => asToken(agent.put(`/api/dnd5e/entities/${templates[instanceId]}/controllers`), gm.token)
    .send({ userIds }).expect(200);
  for (const [index, name] of NAMES.entries()) {
    const response = await asToken(agent.post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name, role: index < GUARD ? "pc" : "creature", hp: 30 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    templates.push((response.body as { entity: DnD5eEntityDetails }).entity.templateId);
    if (index < GUARD) await control(index, [player.user.id]);
  }
  const board = async () => structuredClone((await loadEncounterEngine(id)).snapshot()) as DnD5eEncounterState;
  const send = async (user: typeof gm.user, ...events: DnD5eEncounterEvent[]) => {
    const engine = await loadEncounterEngine(id);
    return (await engine.dispatch(encounterRequest(events, { encounterId: id, baseVersion: engine.snapshot().version }), user)).operationId;
  };
  const act = (...events: DnD5eEncounterEvent[]) => send(gm.user, ...events);
  const play = (...events: DnD5eEncounterEvent[]) => send(player.user, ...events);
  const read = async (query: Partial<HistoryCursor> & { mine?: 0 | 1; limit?: number; undone?: string } = { mine: 0 }, token = player.token) =>
    (await asToken(agent.get(`/api/dnd5e/encounters/${id}/history`), token).query({ limit: 100, ...query }).expect(200)).body as EncounterHistory;
  /** Every page of a list, none of which may be empty. */
  const pages = async (mine: 0 | 1, limit: number) => {
    const all: EncounterHistory[] = [];
    for (let cursor: HistoryCursor | null | undefined; cursor !== null; cursor = all.at(-1)!.nextCursor) all.push(await read({ mine, limit, ...cursor }));
    return all;
  };
  const row = async (operationId: string) => (await read()).entries.find(entry => entry.operationId === operationId);
  const correct = async (who: typeof gm, operationId: string) => {
    const offer = (await read({ mine: 0 }, who.token)).entries.find(entry => entry.operationId === operationId)?.correction;
    if (!offer?.ok) throw new Error("Expected a correction");
    return send(who.user, { type: "history", values: offer.preview });
  };
  /** Ends the turn with every check that the sender may list put off, or answered. */
  const advance = async (who: typeof gm, answer?: "success" | "failure") => {
    const state = await board(), slot = currentSlot(rosterState(state))!;
    const profiles = await getCombatProfiles(templates, corePool);
    const controllers = slot.memberIds.map(member => {
      const { controllerUserIds, controllerRevision } = profiles.find(profile => profile.id === templates[member])!;
      return { controllerUserIds, controllerRevision };
    });
    const due = pendingForTurn(rosterState(state)).filter(({ instanceId }) => who === gm || instanceId < GUARD || slot.memberIds.includes(instanceId));
    const request = turnRequest(state, (await actionModel.currentRun(id, corePool))!.runId, controllers);
    return send(who.user, { type: "advanceTurn", values: { ...request.values, pendingIds: due.map(prompt => String(prompt.id)), defer: due.length > 0 && !answer,
      ...(due.length > 0 && answer && { resolutions: due.map(({ id: pendingId, revision }) => ({ pendingId, revision, outcome: answer })) }) } });
  };
  await act(...templates.map(addEntity));
  await act({ type: "setHidden", values: { targetId: SPY, hidden: true } }, { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp } } } });
  await act({ type: "startCombat", values: {} });
  return { id, agent, gm, player, other, templates, control, board, send, act, play, read, pages, row, correct, advance };
}
type Table = Awaited<ReturnType<typeof table>>;
type Offer = Extract<NonNullable<HistoryEntry["correction"]>, { ok: true }>;

const random = (seed: number) => () => {
  seed = seed + 0x6D2B79F5 | 0;
  const mixed = Math.imul(seed ^ seed >>> 15, 1 | seed);
  return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
};

const UNSHARED = new Set(["id", "campaignId", "eventId", "operationVersion", "createdAt", "runId", "encounterId", "templateId", "targetEntityId",
  "sourceEntityId", "entityId", "actorUserId", "version", "beforeVersion", "userId", "recordedByUserId"]);
/** Pages without what two tables number for themselves. An operation is told by its place in the whole list. */
function plain(pages: EncounterHistory[], rows: readonly HistoryEntry[]) {
  const place = new Map([...rows].reverse().map((row, index) => [row.operationId, `op${index}`]));
  return JSON.stringify(pages, (key, value: unknown) => {
    if (UNSHARED.has(key)) return undefined;
    if (typeof value === "string" && place.has(value)) return place.get(value);
    // Reversals have no row of their own. That one stands behind an action is told alike.
    return key === "expectedLastReversalId" && value ? "a reversal" : value;
  }, 1);
}

const TOLD = ["hp", "maxHp", "tempHp", "life", "deathSaves", "spend", "concentration", "effect", "check", "turnCheck", "settledCheck", "turn"];
const web = { name: "Web", saves: [{ anchor: "target", boundary: "end", ability: "con", dc: { kind: "fixed", value: 15 }, onSuccess: "endRecipient", onFailure: "continue" }] };

test.each([[1, "status"], [2, "exact"], [3, "hidden"], [4, "status"]] as const)("Seed %i · a player reads the same pages whatever the GM does out of sight, with creature HP %s", async (seed, monsterHp) => {
  const next = random(seed), secret = random(seed + 900);
  const pick = <T,>(rows: readonly T[], by = next) => rows[Math.floor(by() * rows.length)];
  const busy = await table(monsterHp), quiet = await table(monsterHp), both = [busy, quiet];
  let private_ = 0, corrected = 0;

  async function outOfSight(schedule = false) {
    for (let left = Math.floor(secret() * 3); left > 0; left--) {
      const state = await busy.board();
      const roster = (command: object) => ({ type: "roster", values: { expectedVersion: state.version, command } }) as DnD5eEncounterEvent;
      const plan: DnD5eEncounterEvent = { type: "schedule", values: { type: "create", id: state.schedule?.nextId ?? 1,
        plan: { text: "zzbell", round: state.currentRound + 9, repeat: false, count: null, side: "start" } } };
      private_++;
      await busy.act(schedule ? plan : pick<DnD5eEncounterEvent>([
        damage(SPY, 1), { type: "heal", values: { targetId: SPY, amount: 1 } }, reactionMark(state, SPY, !reactionSpent(state, SPY)),
        { type: "setSpend", values: flipSpend(state, state.entityStates.find(row => row.instanceId === OGRE)!, "action") },
        { type: "effect", values: { type: "apply", source: SPY, targets: [{ instanceId: SPY }], preset: { name: "zzveil" } } } as unknown as DnD5eEncounterEvent,
        plan, roster({ type: "edit", instanceId: SPY, privateLabel: `zz${state.version}` }), roster({ type: "edit", instanceId: OGRE, privateLabel: `zz${state.version}` }),
      ], secret));
    }
  }
  async function compare() {
    for (const mine of [0, 1] as const) {
      const [whole, others] = [await busy.read({ mine }), await quiet.read({ mine })];
      const [all, allToo] = [(await busy.read()).entries, (await quiet.read()).entries];
      expect(plain([whole], all)).toBe(plain([others], allToo));
      const [cut, cutToo] = [await busy.pages(mine, 3), await quiet.pages(mine, 3)];
      expect(plain(cut, all)).toBe(plain(cutToo, allToo));
      expect(cut.flatMap(page => page.entries.map(row => row.operationId))).toEqual(whole.entries.map(row => row.operationId));
      expect(cut.slice(0, -1).filter(page => page.entries.length < 3)).toEqual([]);
      const { user } = busy.player;
      expect(whole.entries.filter(row => row.reversal !== null || (mine && row.actorUserId !== user.id))).toEqual([]);
      expect(JSON.stringify([whole, cut])).not.toMatch(/zz/i);
      const offers = whole.entries.flatMap(({ correction }) => correction?.ok ? [correction as Required<Offer>] : []);
      const lines = offers.flatMap(({ outcomes }) => outcomes);
      expect(TOLD).toEqual(expect.arrayContaining(lines.map(({ kind }) => kind)));
      expect(offers.filter(({ review, outcomes }) => !review && !["hp", "tempHp", "spend", "effect"].includes(outcomes[0]?.kind))).toEqual([]);
      const numbers = lines.filter(({ kind, instanceId }) => instanceId! > FINN && ["hp", "maxHp", "tempHp", "deathSaves"].includes(kind));
      expect(monsterHp === "exact" ? [] : numbers).toEqual([]);
    }
  }
  /** The same thing at both tables. */
  async function real(make: (t: Table) => Promise<unknown>) {
    const answers = await Promise.all(both.map(t => make(t).then(() => "ok", (error: Error) => error.message)));
    expect(answers[0]).toBe(answers[1]);
  }

  for (let step = 0; step < 26; step++) {
    await outOfSight();
    const roll = next(), target = pick([TESS, FINN, GUARD, OGRE]), amount = 1 + Math.floor(next() * 4), answer = pick([undefined, "success", "failure"] as const);
    const own = (currentSlot(rosterState(await quiet.board()))?.memberIds[0] ?? SPY) < GUARD;
    if (roll < .3) await real(t => t.advance(own ? t.player : t.gm, answer));
    else if (roll < .45) await real(t => t.play(damage(target, amount)));
    else if (roll < .52) await real(t => t.act({ type: "heal", values: { targetId: target, amount } }));
    else if (roll < .6) await real(async t => t.play(reactionMark(await t.board(), TESS, step % 2 === 0)));
    else if (roll < .7) await real(t => t.act({ type: "effect", values: { type: "apply", source: OGRE, targets: [{ instanceId: target }], preset: web } } as unknown as DnD5eEncounterEvent));
    else {
      const [x, y] = await Promise.all(both.map(t => t.read({ mine: 1 })));
      const at = x.entries.findIndex(row => row.correction?.ok);
      if (at < 0) continue;
      const offers = [x, y].map(page => (page.entries[at].correction as Offer).preview);
      // What the player confirms was read before the GM planned something else.
      await outOfSight(true);
      await real(t => t.play({ type: "history", values: offers[both.indexOf(t)] }));
      corrected++;
    }
    if (step % 3 === 2) await compare();
  }
  await compare();
  expect(private_).toBeGreaterThan(5);
  expect(corrected).toBeGreaterThan(2);
}, 120_000);

test("Mine finds an own action far behind others without an empty page, and a reversal changes its original there", async () => {
  const t = await table("exact");
  const first = await t.play(damage(GUARD, 2));
  const gms: string[] = [];
  for (let count = 0; count < 7; count++) gms.push(await t.act(damage(TESS, 1)));
  const second = await t.play(reactionMark(await t.board(), FINN));
  expect((await t.row(second))!.summary).toBe("Reaction marked");
  await t.act(damage(OGRE, 1));

  const mine = await t.pages(1, 1);
  expect(mine.map(page => page.entries.map(row => row.operationId))).toEqual([[second], [first]]);
  expect(mine[1].nextCursor).toBeNull();
  expect((await t.pages(0, 3)).findIndex(page => page.entries.some(row => row.operationId === first))).toBe(3);

  // The reversal is newer than everything on page 1 and has no row. Its original is changed where it stands.
  await t.correct(t.player, first);
  await t.correct(t.gm, gms[6]);
  const all = await t.pages(0, 3);
  expect(all.flatMap(page => page.entries)).toHaveLength(11);
  expect(all.flatMap(page => page.entries).every(row => row.reversal === null)).toBe(true);
  expect(all[0].entries[2]).toMatchObject({ operationId: gms[6], isEffective: false, correction: null });
  expect((await t.pages(1, 1))[1].entries[0]).toMatchObject({ operationId: first, isEffective: false,
    correction: { ok: true, preview: { kind: "redo" }, review: false, outcomes: [{ kind: "hp", instanceId: GUARD, before: 30, after: 28 }] } });
  // Someone else's own list has none of them.
  expect((await t.read({ mine: 1 }, t.other.token)).entries).toEqual([]);

  // An older read still lists both reversals, and no consequences.
  const old = await t.read({});
  expect(old.entries.slice(0, 2).map(row => row.reversal)).toEqual(["undo", "undo"]);
  expect(JSON.stringify(old)).not.toMatch(/"review"|outcomes/);
  await asToken(t.agent.get(`/api/dnd5e/encounters/${t.id}/history`), t.player.token).query({ mine: "yes" }).expect(400);

  // A new run starts its own pages.
  const { nextCursor } = await t.read({ mine: 1, limit: 1 });
  await t.act(await reviewed(t.id, "resetEncounter"));
  await t.act({ type: "startCombat", values: {} });
  await asToken(t.agent.get(`/api/dnd5e/encounters/${t.id}/history`), t.player.token).query({ mine: 1, limit: 1, ...nextCursor }).expect(409);
  expect((await t.read({ mine: 1 })).entries).toEqual([]);
});

test("A player's Undo and Redo say what changes for the board they see, and return nothing twice", async () => {
  const t = await table();
  await t.act({ type: "effect", values: { type: "apply", source: OGRE, targets: [{ instanceId: TESS }, { instanceId: FINN }], preset: web } } as unknown as DnD5eEncounterEvent);
  const own = await t.play(damage(TESS, 4));
  const unseen = await t.play(damage(GUARD, 4));
  const several = await t.play(damage(TESS, 1), damage(FINN, 1));
  const concerns = async (operationId: string) => {
    const correction = (await t.row(operationId))?.correction;
    if (!correction?.ok) throw new Error("Expected a correction");
    return { review: correction.review, lines: correction.outcomes!.map(({ kind, name, subject, before, after, effect }) => [kind, name, subject, before, after, effect].filter(part => part !== undefined && part !== "").join(" · ")) };
  };
  expect(await concerns(unseen)).toEqual({ review: true, lines: [] });
  expect(await concerns(several)).toEqual({ review: true, lines: ["hp · Tess · 25 · 26", "hp · Finn · 29 · 30"] });
  await t.correct(t.player, several);
  expect(await concerns(own)).toEqual({ review: false, lines: ["hp · Tess · 26 · 30"] });

  // A turn answers one check. The other PC's waits for a turn of its own, and nobody else is told of either.
  const state = await t.board();
  const acting = currentSlot(rosterState(state))!.memberIds[0];
  expect(acting).toBe(TESS);
  const turn = await t.advance(t.player, "failure");
  expect(await concerns(turn)).toEqual({ review: true, lines: ["turnCheck · Tess · Web · failed · turnEnd · stays", "turn · Round 1 · Finn · Round 1 · Tess"] });
  const offer = (await t.row(turn))!.correction as Offer;
  await t.play({ type: "history", values: offer.preview });
  await expect(t.play({ type: "history", values: offer.preview })).rejects.toThrow();
  expect((await t.board()).initiativeOrder[(await t.board()).currentTurn]).toBe(TESS);
  expect(await concerns(turn)).toMatchObject({ review: true, lines: expect.arrayContaining(["turn · Round 1 · Tess · Round 1 · Finn"]) as string[] });
  await t.correct(t.player, turn);
  // Another action, then the GM's hit on the same HP: the first is blocked by a row they can see.
  const blocker = await t.act(damage(TESS, 1));
  expect((await t.row(own))!.correction).toMatchObject({ ok: false, reason: "dependency", blockerId: blocker,
    blocker: { operationId: blocker, summary: "Damage 1", affected: [{ name: "Tess" }] } });
});

const kept: [string, (t: Table) => Promise<unknown>][] = [
  ["a hit on someone out of sight", t => t.act(damage(SPY, 3))],
  ["a changed setting", t => t.act({ type: "updateEncounterSettings", values: { patch: { automation: { concentrationLoss: false } } } } as unknown as DnD5eEncounterEvent)],
  ["a private label", async t => t.act({ type: "roster", values: { expectedVersion: (await t.board()).version, command: { type: "edit", instanceId: OGRE, privateLabel: "zzboss" } } })],
  ["someone hidden and shown again", async t => {
    await t.act({ type: "setHidden", values: { targetId: OGRE, hidden: true } });
    await t.act({ type: "setHidden", values: { targetId: OGRE, hidden: false } });
  }],
];
test.each(kept)("An own action in a group that the GM rewound and restored with %s is unavailable, and the group is not told", async (_what, act) => {
  const t = await table();
  const own = await t.play(damage(TESS, 4));
  await act(t);
  const last = (await t.board()).version;
  const rewound = (await asToken(t.agent.get(`/api/dnd5e/encounters/${t.id}/history/${own}/rewind-preview`), t.gm.token).expect(200)).body as Offer;
  const rewind = await t.act({ type: "history", values: rewound.preview });
  expect(await t.row(own)).toMatchObject({ isEffective: false, correction: { ok: false, reason: "unavailable" } });
  const restored = (await asToken(t.agent.get(`/api/dnd5e/encounters/${t.id}/history/${own}/rewind-preview`), t.gm.token).query({ kind: "redo" }).expect(200)).body as Offer;
  const restore = await t.act({ type: "history", values: restored.preview });
  expect((await t.board()).version).toBe(last + 2);
  for (const query of [{ mine: 0 }, { mine: 1 }, {}] as const) {
    const page = await t.read(query);
    expect(page.entries.find(entry => entry.operationId === own)).toMatchObject({ isEffective: true, correction: { ok: false, reason: "unavailable" } });
    expect(JSON.stringify(page)).not.toMatch(new RegExp(`${rewind}|${restore}|zz|blockerId`, "i"));
    expect(page.entries.every(entry => entry.reversal === null)).toBe(true);
  }
});

test("An own turn that hands over to someone out of sight has no row under All or Mine, and nothing tells that one is missing", async () => {
  const t = await table();
  const state = await t.board();
  // Finn acts before the spy now.
  await t.act({ type: "setHidden", values: { targetId: GUARD, hidden: true } });
  expect(currentSlot(rosterState(state))!.memberIds).toEqual([TESS]);
  const shown = await t.advance(t.player);
  const unseen = await t.advance(t.player);
  expect((await t.board()).initiativeOrder[(await t.board()).currentTurn]).toBe(GUARD);
  for (const mine of [0, 1] as const) {
    const [page] = await t.pages(mine, 30);
    expect(page.entries[0].operationId).toBe(shown);
    expect(JSON.stringify(page)).not.toContain(unseen);
    expect(page.nextCursor).toBeNull();
  }
});

test("A disguised creature's side is not sent with a player's results", async () => {
  const t = await table("exact");
  await t.act({ type: "roster", values: { expectedVersion: (await t.board()).version, command:
    { type: "identity", instanceId: OGRE, name: "Old man", disguised: true } } } as unknown as DnD5eEncounterEvent);
  const hit = await t.act({ type: "damage", values: { targetId: OGRE, amount: 2, source: { kind: "combatant", instanceId: OGRE } } });
  const result = (await t.row(hit))!.results[0];
  expect(result).toMatchObject({ name: "Old man", event: { rawAmount: 2, targetSide: null, sourceSide: null, targetRole: null } });
  expect((await t.read({ mine: 0 }, t.gm.token)).entries[0].results[0].event!.targetSide).not.toBeNull();
});

test("Control lost, a fight that ended or another player's board leaves a player's own rows without a control", async () => {
  const t = await table();
  const own = await t.play(damage(TESS, 4));
  const turn = await t.advance(t.player);
  await t.control(TESS, [t.other.user.id]);
  // Finn is theirs still, so the hit can be taken back. The turn of someone they no longer run cannot.
  expect((await t.row(turn))!.correction).toEqual({ ok: false, reason: "unavailable" });
  expect((await t.row(own))!.correction).toMatchObject({ ok: true });
  expect((await t.read({ mine: 1 })).entries.map(entry => entry.operationId)).toEqual([turn, own]);
  expect((await t.read({ mine: 0 }, t.other.token)).entries.every(entry => entry.correction === null)).toBe(true);
  await t.control(FINN, []);
  expect((await t.read({ mine: 1 })).entries.map(entry => entry.correction)).toEqual([{ ok: false, reason: "unavailable" }, { ok: false, reason: "unavailable" }]);
  await t.control(FINN, [t.player.user.id]);
  await t.act(await reviewed(t.id, "endCombat"));
  expect((await t.read({ mine: 1 })).entries.map(entry => entry.correction)).toEqual([null, null]);
});

test("A player's Undo of a hit tells of the concentration check it asked for only to whoever runs that combatant", async () => {
  const t = await table();
  const concentrate = (source: number) => t.act({ type: "effect", values: { type: "apply", source, targets: [{ instanceId: source }],
    preset: { name: "Hold", concentration: true } } } as unknown as DnD5eEncounterEvent);
  const offered = async (operationId: string, token = t.player.token) => {
    const correction = (await t.read({ mine: 0 }, token)).entries.find(entry => entry.operationId === operationId)!.correction;
    if (!correction?.ok) throw new Error("Expected a correction");
    return { review: correction.review, lines: correction.outcomes!.map(({ kind, name }) => `${kind} ${name}`) };
  };
  await concentrate(OGRE);
  expect(await offered(await t.play(damage(OGRE, 5)))).toEqual({ review: true, lines: [] });
  await concentrate(FINN);
  const hit = await t.play(damage(FINN, 5));
  expect(await offered(hit)).toEqual({ review: true, lines: ["hp Finn", "check Finn"] });
  await t.control(FINN, [t.other.user.id]);
  // Nothing says that one line is missing but that the player has to look first.
  expect(await offered(hit)).toEqual({ review: true, lines: ["hp Finn"] });
  expect((await offered(hit, t.gm.token)).lines).toContain("check Finn");
});
