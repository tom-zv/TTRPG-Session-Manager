import { reactionMark, reactionSeen, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { expect, test, vi } from "vitest";
import type { HistoryEntry, HistoryOutcome, HistoryPreview, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { INNERVATE_SLOT } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool } from "src/db.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { CAPTAIN, COPY, dice, LIN, ORIN, reactionTable, READY, slot } from "../../fixtures/reactionTable.js";
import { damage, encounterRequest } from "../../fixtures/encounters.js";
import { emitWithAck } from "../../support/socket.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";

const pool = (id: string) => ({ kind: "pool", poolId: id as PcPoolId }) as const;

test("a Wizard can undo and redo Shield paid with the last received Innervate, without refilling ordinary slots", async () => {
  const t = await reactionTable();
  const player = await t.join(t.mira);
  const body = { kind: "druid", action: { kind: "receiveInnervate", confirmed: true } } as const;
  await t.command(body);
  const payment = { kind: "slot", poolId: INNERVATE_SLOT } as const;
  expect(await t.use(player, { payment })).toEqual({ success: true });
  const verify = async (spent: boolean) => {
    expect(await t.standing()).toEqual({ ...READY, spent });
    const sheet = await t.sheet();
    expect(sheet.play.spent[INNERVATE_SLOT] ?? 0).toBe(Number(spent));
    expect(sheet.calculated.pools.some(row => row.id === INNERVATE_SLOT)).toBe(!spent);
  };
  await verify(true);
  for (const spent of [false, true]) {
    const use = (await t.entries(t.mira, { mine: 0, undone: "show" })).find(entry => entry.use?.name === "Shield");
    if (!use?.correction?.ok) throw new Error(JSON.stringify(use?.correction));
    expect(await t.correct(player, use.correction.preview)).toEqual({ success: true });
    await verify(spent);
  }
});

test("one press takes the exact cost, marks the reaction and records one action, whoever makes it", async () => {
  const t = await reactionTable();
  const mira = await t.join(t.mira);
  const signals: unknown[] = [];
  await new Promise(resolve => { mira.socket.emit("pc-sheet:watch", { watchId: "lin", campaignId: t.campaign.id, entityId: t.lin }, resolve); });
  mira.socket.on("pc-sheet:changed", (change: unknown) => signals.push(change));

  expect(await t.use(mira)).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, slots: 1, spent: true });
  const [use] = mira.operations;
  expect(mira.operations).toHaveLength(1);
  // The whole of what every client at the table is sent.
  expect(use.appliedEvents).toEqual([{ type: "namedReaction", values: { targetId: LIN, levelled: true,
    use: { name: "Shield", spell: true, costs: [{ kind: "slot", label: "level 1 slot", amount: 1 }] } } }]);
  await vi.waitFor(() => expect(signals).toEqual([{ reason: "sheet" }]));

  await t.advance(); // Lin's own turn gives the reaction back.
  expect(await t.use(t.table, { key: "parry", payment: dice })).toEqual({ success: true });
  await t.advance();
  await t.advance();
  await t.advance();
  await t.advance();
  expect(await t.use(mira, { key: "riposte", payment: dice })).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, slots: 1, dice: 2, spent: true });
  expect((await t.entries(t.sam)).filter(row => row.summary !== "Turn advanced").map(row => [row.summary, row.affected.map(who => who.name)])).toEqual([
    ["Used Riposte · Superiority Dice × 1", ["Lin 1"]], ["Used Parry · Superiority Dice × 1", ["Lin 1"]], ["Cast Shield · 1 level 1 slot", ["Lin 1"]],
    ["Combat started", ["Lin 1", "Orin"]],
  ]);
});

test("a free use, an at-will spell and a feature without a counter each say what they took, and an exception still pays", async () => {
  const t = await reactionTable();
  const press = async (patch: Parameters<typeof t.use>[1]) => {
    expect(await t.use(t.table, patch)).toEqual({ success: true });
    return t.table.operations.at(-1)!.appliedEvents[0].values;
  };
  expect(await press({ key: "spell:wizard:rebuke", payment: { kind: "freeUse", poolId: "rebuke-use" as PcPoolId } }))
    .toMatchObject({ use: { name: "Rebuke", costs: [{ kind: "freeUse", amount: 1 }] } });
  expect(await press({ key: "spell:wizard:ward", payment: { kind: "atWill" } })).toMatchObject({ use: { name: "Ward", spell: true, costs: [], override: true } });
  expect(await press({ key: "sidestep" })).toMatchObject({ use: { name: "Sidestep", spell: false, costs: [], override: true } });
  expect(await press({ key: "gambit", payment: pool("focus") })).toMatchObject({ use: { costs: [{ kind: "pool", label: "Focus", amount: 1 }], override: true } });
  expect(await t.standing()).toEqual({ ...READY, rebuke: 0, focus: 0, spent: true });
  expect((await t.entries(t.sam)).slice(0, 4).map(row => row.summary)).toEqual([
    "Used Gambit · Focus × 1 · Override", "Used Sidestep · Override", "Cast Ward · Override", "Cast Rebuke · 1 free use"]);
  // A teammate's list has the whole use, and nothing that names a counter or says what is left.
  expect((await t.entries(t.sam)).slice(0, 4).map(row => row.use)).toEqual([
    { name: "Gambit", spell: false, costs: [{ kind: "pool", label: "Focus", amount: 1 }], override: true },
    { name: "Sidestep", spell: false, costs: [], override: true }, { name: "Ward", spell: true, costs: [], override: true },
    { name: "Rebuke", spell: true, costs: [{ kind: "freeUse", amount: 1 }] }]);
});

test("whatever the sheet does not allow is refused and changes nothing", async () => {
  const t = await reactionTable();
  const [mira, sam] = [await t.join(t.mira), await t.join(t.sam)];
  const before = [await t.stored(), await t.rawPlay(), await t.sheet(t.gm)] as const;
  const refused = async (client: typeof mira, patch: Parameters<typeof t.use>[1]) => {
    expect([patch, await t.use(client, patch)]).toEqual([patch, { success: false, error: expect.any(String) }]);
    expect([await t.stored(), await t.rawPlay(), await t.sheet(t.gm)]).toEqual(before);
  };
  await refused(mira, { key: "surge", payment: pool("focus") }); // No reaction.
  await refused(mira, { key: "spell:wizard:gone", payment: slot });
  await refused(mira, { payment: undefined }); // The payment is never chosen for them.
  await refused(mira, { payment: pool("slot:1") });
  await refused(mira, { payment: { kind: "atWill" } });
  await refused(mira, { key: "sidestep", payment: dice });
  await refused(mira, { key: "gambit" }); // Two counters, none chosen.
  await refused(mira, { key: "parry", payment: pool("focus") });
  await refused(mira, { override: true }); // Nothing to make an exception of.
  await refused(mira, { targetId: COPY }); // The other copy has no part in the sheet.
  await refused(mira, { targetId: ORIN });
  await refused(sam, {}); // Not Sam's character.
  const { build, play } = before[2].revisions, reaction = reactionSeen(before[0], LIN);
  await refused(mira, { expected: { build, play: play + 1, reaction } });
  await refused(mira, { expected: { build: build + 1, play, reaction }, key: "sidestep", payment: undefined });

  await t.command({ kind: "spendPool", poolId: "slot:1", amount: 2 } as never);
  expect(await t.use(mira)).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ ...READY, slots: 0 });
});

test("a failure after the payment takes the payment back, and a repeated request pays once", async () => {
  const t = await reactionTable();
  const before = [await t.stored(), await t.rawPlay()];
  vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("The journal is full"));
  expect(await t.use(t.table)).toEqual({ success: false, error: "The journal is full" });
  expect([await t.stored(), await t.rawPlay()]).toEqual(before);

  const sent = { requestId: crypto.randomUUID(), baseVersion: (await t.stored()).version, override: false,
    expected: { build: (await t.sheet()).revisions.build, play: (await t.sheet()).revisions.play, reaction: reactionSeen(await t.stored(), LIN) } };
  expect(await t.use(t.table, sent)).toEqual({ success: true });
  // The reply was lost: the same request again, then the same press as a new request, also as it would look now.
  expect(await t.use(t.table, sent)).toEqual({ success: true });
  expect(await t.use(t.table, { ...sent, requestId: undefined })).toMatchObject({ success: false });
  expect(await t.use(t.table, { ...sent, requestId: undefined, override: true, expected: { ...sent.expected, reaction: reactionSeen(await t.stored(), LIN) } })).toMatchObject({ success: false });
  // Without a cost no sheet revision moves, so the mark alone tells that it was used.
  const board = await t.stored();
  const { build, play } = (await t.sheet()).revisions;
  const ward = { key: "spell:wizard:ward", payment: { kind: "atWill" } as const, override: true,
    expected: { build, play, reaction: reactionSeen(board, LIN) } };
  expect(await t.use(t.table, ward)).toEqual({ success: true });
  expect(await t.use(t.table, ward)).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ ...READY, slots: 1, spent: true });
});

test("the GM and the player on the last slot: one pays, and the other neither pays nor becomes an exception", async () => {
  const t = await reactionTable();
  const mira = await t.join(t.mira);
  await t.command({ kind: "spendPool", poolId: "slot:1", amount: 1 } as never);
  const answers = await Promise.all([t.use(mira), t.use(t.table)]);
  expect(answers.filter(answer => answer.success)).toHaveLength(1);
  expect(await t.standing()).toEqual({ ...READY, slots: 0, spent: true });
  // A counter pressed on the sheet at the same moment as a use: whichever is second saw another sheet.
  const { build, play } = (await t.sheet()).revisions;
  const [use, counter] = await Promise.all([t.use(t.table, { key: "parry", payment: dice }),
    t.http.post(t.path("/commands")).set("Authorization", `Bearer ${t.mira.token}`)
      .send({ kind: "spendPool", poolId: "dice", amount: 1, expected: { build, play } })]);
  expect(Number(use.success) + Number(counter.status === 200)).toBeGreaterThanOrEqual(1);
  expect((await t.standing()).dice).toBe(4 - Number(use.success) - Number(counter.status === 200));
});

test("what the user saw must still hold: the character's own turn or a mark refuses, a hit and another's turn do not", async () => {
  const t = await reactionTable();
  const mira = await t.join(t.mira);
  await t.send(reactionMark(await t.stored(), LIN));
  const { build, play } = (await t.sheet()).revisions;
  const shown = async () => ({ override: true, expected: { build, play, reaction: reactionSeen(await t.stored(), LIN) } });
  const spent = await shown();
  await t.advance(); // Lin begins and is ready again.
  expect(await t.use(mira, spent)).toMatchObject({ success: false });
  // Spent again since: it reads as it did, but this is another reaction.
  await t.send(reactionMark(await t.stored(), LIN));
  expect(await t.use(mira, spent)).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ ...READY, spent: true });

  const later = await shown();
  await t.send(damage(LIN, 1));
  await t.advance(); // Orin's turn.
  expect(await t.use(mira, later)).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, slots: 1, spent: true });
});

test("nobody uses a reaction for someone in the Grave or in reserve, and a buried character's counters stay usable", async () => {
  const t = await reactionTable();
  const mira = await t.join(t.mira);
  await asOlderServer(() => t.send({ type: "roster", values: { expectedVersion: t.table.state.version, command: { type: "park", memberIds: [COPY] } } }));
  expect(await t.use(t.table, { targetId: COPY })).toEqual({ success: false, error: "This combatant is not in play." });
  await t.send({ type: "moveToGrave", values: { targetId: LIN } });
  for (const client of [t.table, mira]) expect(await t.use(client, { key: "sidestep" })).toMatchObject({ success: false });
  expect(await t.use(mira)).toMatchObject({ success: false });
  await t.command({ kind: "spendPool", poolId: "dice", amount: 1 } as never);
  expect(await t.standing()).toEqual({ ...READY, dice: 3 });
});

test("incapacity blocks paid and free reactions for both users, leaving the manual mark and counters editable", async () => {
  const t = await reactionTable();
  const player = await t.join(t.mira);
  for (const name of ["Incapacitated", "Stunned", "Unconscious", "Paralyzed", "Petrified"]) {
    await t.send({ type: "setConditions", values: {
      targetId: LIN, conditions: [{ name, duration: null, startedOnRound: null }],
    } });
    const before = await t.stored();
    const refusal = { success: false, error: `${name} prevents reactions.` };
    expect(await t.use(player)).toEqual(refusal);
    expect(await t.use(t.table, { key: "sidestep" })).toEqual(refusal);
    expect((await t.stored()).version).toBe(before.version);
    expect(await t.standing()).toEqual(READY);
  }

  await t.send(reactionMark(await t.stored(), LIN));
  expect((await t.use(t.table, { key: "parry", payment: dice })).success).toBe(false);
  const correction = { kind: "spendPool", poolId: "dice", amount: 1 } as const;
  await t.command(correction);
  expect(await t.standing()).toEqual({ ...READY, dice: 3, spent: true });
  await t.send(reactionMark(await t.stored(), LIN, false));
  await t.send({ type: "setConditions", values: { targetId: LIN, conditions: [{ name: "Prone", duration: null, startedOnRound: null }] } });
  expect(await t.use(player)).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, dice: 3, slots: 1, spent: true });
});

test("a hidden character's use tells the table no name, and no stamp or count reaches any client", async () => {
  const t = await reactionTable();
  const sam = await t.join(t.sam);
  await t.send({ type: "setHidden", values: { targetId: LIN, hidden: true } });
  const rows = (await t.entries(t.sam)).length;
  expect(await t.use(t.table)).toEqual({ success: true });
  // That it was a spell of level 1 or higher stays on the board for Quickened Spell, as a spent slot does. No screen shows it.
  await vi.waitFor(() => expect(sam.operations.at(-1)!.appliedEvents).toEqual([{ type: "namedReaction", values: { targetId: LIN, levelled: true } }]));
  expect(await t.entries(t.sam)).toHaveLength(rows);
  expect((await t.entries(t.gm))[0].summary).toBe("Cast Shield · 1 level 1 slot");
  expect((await t.rawPlay()).spentAt).toEqual({ "slot:1": (await t.sheet()).revisions.play });
  for (const account of [t.gm, t.mira]) expect(JSON.stringify(await t.sheet(account))).not.toContain("spentAt");
  for (const text of [await t.historyText(t.sam), await t.historyText(t.gm), JSON.stringify(sam.operations), JSON.stringify(sam.state)]) {
    expect(text).not.toMatch(/slot:1|spentAt|sheetUse|poolId/);
  }
});

test.each([true, false])("the end of a hidden character's stun stays beneath its use, with implied conditions %s", async implied => {
  const t = await reactionTable();
  await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { impliedConditions: implied } } } });
  await t.send({ type: "setHidden", values: { targetId: LIN, hidden: true } });
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: LIN }], preset: { name: "Stunned", conditions: [{ name: "stunned" }] } } });
  expect(await t.use(t.table)).toEqual({ success: false, error: "Stunned prevents reactions." });
  const [{ id, revision }] = (await t.stored()).effects!.applications;
  await t.send({ type: "effect", values: { type: "remove", applicationId: id, revision } });
  const last = async () => (await t.entries(t.gm))[0].operationId;
  const correction = async (anchor: string) => (await t.entries(t.gm, { undone: "show" })).find(row => row.operationId === anchor)!.correction;
  const end = await last();
  expect(await correction(end)).toMatchObject({ ok: true });
  expect(await t.use(t.table)).toEqual({ success: true });
  const use = await last();
  expect(await correction(end)).toMatchObject({ ok: false, reason: "dependency" });
  const paid = await correction(use);
  if (!paid?.ok) throw new Error(JSON.stringify(paid));
  expect(await t.correct(t.table, paid.preview)).toEqual({ success: true });
  expect(await correction(end)).toMatchObject({ ok: true });
  expect(await t.standing()).toEqual(READY);
});

/** Undo and Redo as the rows of Activity offer them. */
async function corrections() {
  const t = await reactionTable();
  const mira = await t.join(t.mira);
  const mine = (account = t.mira) => t.entries(account, { mine: 0 });
  const named = async (summary: string, account = t.mira) => (await mine(account)).find(row => row.summary.startsWith(summary))!;
  const correction = async (summary: string, account = t.mira) => (await named(summary, account)).correction;
  const press = async (summary: string, client = mira, account = t.mira) => {
    const offered = await correction(summary, account);
    if (!offered?.ok) throw new Error(`${summary}: ${JSON.stringify(offered)}`);
    return t.correct(client, offered.preview);
  };
  return { ...t, player: mira, named, correction, press };
}
const preview = (entry: HistoryEntry): HistoryPreview => {
  if (!entry.correction?.ok) throw new Error(JSON.stringify(entry.correction));
  return entry.correction.preview;
};

test("Undo and Redo of a paid use move the mark and the exact counter together, after a review that names both", async () => {
  const t = await corrections();
  const paidPlay = async () => { const { spent, spentAt } = await t.rawPlay(); return { spent, spentAt }; };
  await t.command({ kind: "spendPool", poolId: "slot:1", amount: 1 } as never);
  const before = await paidPlay();
  expect(await t.use(t.player)).toEqual({ success: true });
  const after = await paidPlay();
  expect(await t.correction("Cast Shield")).toMatchObject({ ok: true, review: true, outcomes: [
    { kind: "spend", subject: "Reaction", name: "Lin 1", before: true, after: false },
    { kind: "resource", name: "Lin 1", subject: "Level 1 spell slots", before: 0, after: 1 }] });

  expect(await t.press("Cast Shield")).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, slots: 1 });
  expect(await paidPlay()).toEqual(before);
  // The Undo is a row of its own, not a second use.
  expect((await t.entries(t.gm, { undone: "show" })).filter(row => row.use).map(row => row.reversal)).toEqual([null]);
  expect(await t.correction("Cast Shield")).toMatchObject({ ok: true, review: true, outcomes: [
    { kind: "spend", subject: "Reaction", before: false, after: true }, { kind: "resource", before: 1, after: 0 }] });
  expect(await t.press("Cast Shield")).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, slots: 0, spent: true });
  expect(await paidPlay()).toEqual(after);
  // A use without a cost, and an exception that left the mark, go back at once.
  expect(await t.use(t.player, { key: "sidestep" })).toEqual({ success: true });
  expect(await t.correction("Used Sidestep", t.gm)).toMatchObject({ ok: true, review: false, outcomes: [{ kind: "spend", subject: "Reaction", before: true, after: true }] });
  expect(await t.correction("Used Sidestep")).toMatchObject({ ok: true, review: false });
});

test("a later spend of the same counter keeps the use, another counter does not, and undoing the later one frees it again", async () => {
  const t = await corrections();
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  await t.command({ kind: "spendPool", poolId: "focus", amount: 1 } as never);
  await t.command({ kind: "setInspiration", inspired: true } as never);
  const ready = preview(await t.named("Used Parry"));
  // The count comes back to the same number, but it is another change that an undo would swallow.
  await t.command({ kind: "restorePool", poolId: "dice", amount: 1 } as never);
  await t.command({ kind: "spendPool", poolId: "dice", amount: 1 } as never);
  const held = await t.standing();
  expect(await t.correction("Used Parry")).toEqual({ ok: false, reason: "resource" });
  expect(await t.correction("Used Parry", t.gm)).toEqual({ ok: false, reason: "resource" });
  expect(await t.correct(t.player, ready)).toMatchObject({ success: false });
  expect(await t.correct(t.table, ready)).toMatchObject({ success: false });
  expect(await t.standing()).toEqual(held);
});

test("of two uses of one counter the newer goes first, and its undo makes the older one correctable", async () => {
  const t = await corrections();
  const start = (await t.rawPlay()).spentAt;
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  expect(await t.use(t.player, { key: "riposte", payment: dice })).toEqual({ success: true });
  expect(await t.correction("Used Parry")).toMatchObject({ ok: false, reason: "dependency", blocker: { summary: "Used Riposte · Superiority Dice × 1 · Override" } });
  expect(await t.press("Used Riposte")).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, dice: 3, spent: true });
  expect(await t.press("Used Parry")).toEqual({ success: true });
  expect(await t.standing()).toEqual(READY);
  expect((await t.rawPlay()).spentAt).toEqual(start);
  // In that order again, never the newer one alone.
  expect(await t.correction("Used Riposte")).toMatchObject({ ok: false });
  expect(await t.press("Used Parry")).toEqual({ success: true });
  expect(await t.press("Used Riposte")).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, dice: 2, spent: true });
});

test("a corrected counter, a mark and the character's own turn each keep the use, and none of them holds back what came before it", async () => {
  const t = await corrections();
  await t.send(damage(ORIN, 3));
  expect(await t.use(t.player)).toEqual({ success: true });
  await t.command({ kind: "correctPool", poolId: "slot:1", amount: 2 } as never);
  expect(await t.correction("Cast Shield")).toEqual({ ok: false, reason: "resource" });
  expect(await t.press("Damage 3", t.table, t.gm)).toEqual({ success: true });

  expect(await t.use(t.table, { key: "riposte", payment: dice })).toEqual({ success: true });
  await t.send(reactionMark(await t.stored(), LIN, false));
  expect(await t.correction("Used Riposte", t.gm)).toMatchObject({ ok: false, reason: "dependency" });
  expect(await t.use(t.table)).toEqual({ success: true });
  await t.advance();
  // The turn that began since gave a new reaction and is not in the way of the old one.
  expect(await t.press("Cast Shield", t.table, t.gm)).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, dice: 3 });
});

/** Rewinds of the GM and their Redo, with a second character that has a counter of the same name and ID as one of Lin's. */
async function rewinds() {
  const t = await corrections();
  const { revisions, build } = await t.sheet(t.sam, t.orin);
  await t.http.put(t.path("/build", t.orin)).set("Authorization", `Bearer ${t.gm.token}`).send({ expectedRevision: revisions.build, build: { ...build,
    features: [...build.features, { id: "guard", name: "Guard", source: { name: "Fighter" }, category: "class", choices: [], paragraphs: ["Guard."], timing: "reaction", poolIds: ["focus"] }],
    pools: [{ id: "focus", label: "Focus", capacity: 3, source: { name: "Fighter" }, recovery: [{ on: "short", kind: "all" }] }] } }).expect(200);
  const guard = async () => {
    const { revisions: { build: at, play } } = await t.sheet(t.sam, t.orin);
    const reaction = reactionSeen(await t.stored(), ORIN);
    expect(await t.use(t.table, { targetId: ORIN, key: "guard", payment: pool("focus"), expected: { build: at, play, reaction } })).toEqual({ success: true });
  };
  /** Both characters as stored: the counts with the change each is from. */
  const paid = async () => Promise.all([t.lin, t.orin].map(async id => { const { spent, spentAt } = await t.rawPlay(id); return { spent, spentAt: spentAt ?? {} }; }));
  const operation = async (summary: string) =>
    (await t.entries(t.gm, { undone: "show", limit: 50 })).find(row => row.summary.startsWith(summary) && !row.reversal)!.operationId;
  const group = async (summary: string, kind: "rewind" | "redo" = "rewind") => (await t.http
    .get(`/api/dnd5e/encounters/${t.encounterId}/history/${await operation(summary)}/rewind-preview`).query({ kind })
    .set("Authorization", `Bearer ${t.gm.token}`).expect(200)).body as RewindPreview;
  const reviewed = async (summary: string, kind: "rewind" | "redo" = "rewind") => {
    const review = await group(summary, kind);
    if (!review.ok) throw new Error(`${summary}: ${JSON.stringify(review)}`);
    return review;
  };
  const resources = ({ outcomes }: { outcomes?: HistoryOutcome[] }) => outcomes?.filter(row => row.kind === "resource")
    .map(({ instanceId, name, subject, before, after }) => [instanceId, name, subject, before, after]);
  /** The lines of counters that stay as they are. */
  const left = ({ outcomes }: { outcomes?: HistoryOutcome[] }) => outcomes?.filter(row => row.kind === "keptResource")
    .map(({ instanceId, name, subject, before, after }) => [instanceId, name, subject, before, after]);
  const all = async () => [await t.stored(), await t.rawPlay(), await t.rawPlay(t.orin), (await t.sheet()).revisions] as const;
  const mark = async (id: number) => reactionSpent(await t.stored(), id);
  /** Lin's counters as stored, by ID: count and stamp. */
  const lins = async () => { const [{ spent, spentAt }] = await paid(); return Object.fromEntries(Object.keys(spentAt).map(id => [id, [spent[id] ?? 0, spentAt[id]]])); };
  return { ...t, guard, paid, group, reviewed, resources, left, lins, all, mark };
}

test("a rewind gives back both uses of one counter with their stamps, its Redo takes them again, and each then goes back alone", async () => {
  const t = await rewinds();
  const start = await t.paid();
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  await t.advance(); // Lin's own turn gives the reaction back.
  expect(await t.use(t.player, { key: "riposte", payment: dice })).toEqual({ success: true });
  const after = await t.paid();

  const back = await t.reviewed("Used Parry");
  // One line for the whole range, not one for each use.
  expect(t.resources(back)).toEqual([[LIN, "Lin 1", "Superiority Dice", 2, 4]]);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect(await t.standing()).toEqual(READY);
  expect(await t.paid()).toEqual(start);

  const again = await t.reviewed("Used Parry", "redo");
  expect(t.resources(again)).toEqual([[LIN, "Lin 1", "Superiority Dice", 4, 2]]);
  expect(await t.correct(t.table, again.preview)).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...READY, dice: 2, spent: true });
  expect(await t.paid()).toEqual(after);

  for (const summary of ["Used Riposte", "Turn advanced", "Used Parry"]) expect(await t.press(summary, t.table, t.gm)).toEqual({ success: true });
  expect(await t.paid()).toEqual(start);
});

test("two counters of one character, a namesake's counter and damage all go back and return in one rewind", async () => {
  const t = await rewinds();
  await t.send({ type: "roster", values: { expectedVersion: (await t.stored()).version,
    command: { type: "edit", instanceId: ORIN, privateLabel: "Lin 1" } } });
  await t.command({ kind: "spendPool", poolId: "focus", amount: 1 } as never);
  const start = await t.paid();
  await t.send(damage(LIN, 6));
  expect(await t.use(t.player)).toEqual({ success: true });
  await t.guard();
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  await t.guard();
  const after = await t.paid();
  const hp = async () => (await t.stored()).entityStates.find(row => row.instanceId === LIN)!.currentHp;
  expect(await hp()).toBe(14);

  const back = await t.reviewed("Damage 6");
  expect(t.resources(back)!.sort(([a, , x], [b, , y]) => Number(a) - Number(b) || String(x).localeCompare(String(y)))).toEqual([
    [LIN, "Lin 1", "Level 1 spell slots", 1, 2], [LIN, "Lin 1", "Superiority Dice", 3, 4], [ORIN, "Lin 1", "Focus", 1, 3]]);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect([await hp(), await t.mark(LIN), await t.mark(ORIN)]).toEqual([20, false, false]);
  expect(await t.paid()).toEqual(start);
  expect(await t.correct(t.table, (await t.reviewed("Damage 6", "redo")).preview)).toEqual({ success: true });
  expect([await hp(), await t.mark(LIN), await t.mark(ORIN)]).toEqual([14, true, true]);
  expect(await t.paid()).toEqual(after);
});

const SLOTS = "Level 1 spell slots", DICE = "Superiority Dice";
type Rewinds = Awaited<ReturnType<typeof rewinds>>;
const byHand = async (t: Rewinds, id: string) => {
  await t.command({ kind: "restorePool", poolId: id, amount: 1 } as never);
  await t.command({ kind: "spendPool", poolId: id, amount: 1 } as never);
};

test.each<[string, (t: Rewinds) => Promise<unknown>, number]>([
  ["by hand, back to the same count", t => byHand(t, "slot:1"), 1],
  ["by a correction of the maximum", t => t.command({ kind: "correctPool", poolId: "slot:1", amount: 2 } as never), 2],
  ["by an ordinary cast", t => t.command({ kind: "cast", sourceId: "wizard", spellId: "shield", payment: slot } as never), 0],
])("a rewind leaves alone a counter that changed since %s, says so, and its Redo does not charge it again", async (_how, change, remaining) => {
  const t = await rewinds();
  const [lin, orin] = await t.paid();
  await t.send(damage(LIN, 6));
  expect(await t.use(t.player)).toEqual({ success: true });
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  await t.guard();
  await change(t);
  const after = await t.paid(), slots = (await t.lins())["slot:1"];
  const board = async () => { const { entityStates, currentRound, currentTurn } = await t.stored(); return { entityStates, currentRound, currentTurn }; };
  const played = await board();

  const back = await t.reviewed("Damage 6");
  expect(back.preview.kept).toEqual([{ entityId: t.lin, poolId: "slot:1" }]);
  expect(t.left(back)).toEqual([[LIN, "Lin 1", SLOTS, remaining, remaining]]);
  expect(t.resources(back)).toEqual(expect.arrayContaining([[LIN, "Lin 1", DICE, 3, 4], [ORIN, "Orin", "Focus", 2, 3]]));
  expect(t.resources(back)).toHaveLength(2);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect([await t.mark(LIN), await t.mark(ORIN)]).toEqual([false, false]);
  expect((await t.stored()).entityStates.find(row => row.instanceId === LIN)!.currentHp).toBe(20);
  const [linBack, orinBack] = await t.paid();
  expect((await t.lins())["slot:1"]).toEqual(slots);
  expect(linBack.spent.dice).toBe(lin.spent.dice);
  expect(linBack.spentAt.dice).toBe(lin.spentAt.dice);
  expect(orinBack).toEqual(orin);

  const again = await t.reviewed("Cast Shield", "redo");
  expect(t.left(again)).toEqual([[LIN, "Lin 1", SLOTS, remaining, remaining]]);
  expect(await t.correct(t.table, again.preview)).toEqual({ success: true });
  expect(await t.paid()).toEqual(after);
  expect(await board()).toEqual(played);
});

test("a change between two uses of one counter keeps all of it, over a rewind, its Redo and another rewind, and the newest use then goes back alone", async () => {
  const t = await rewinds();
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  await t.save(build => ({ features: build.features.map(row => ({ ...row, paragraphs: ["Reworded."] })) }));
  expect((await t.reviewed("Used Parry")).preview).not.toHaveProperty("kept"); // A saved sheet changes no counter.
  await byHand(t, "dice");
  const between = (await t.lins()).dice;
  // The newest use alone fits the counter as it is, and hides the change under it.
  expect(await t.use(t.player, { key: "riposte", payment: dice })).toEqual({ success: true });
  const after = await t.paid();
  for (let round = 0; round < 2; round++) {
    const back = await t.reviewed("Used Parry");
    expect([t.left(back), t.resources(back)]).toEqual([[[LIN, "Lin 1", DICE, 2, 2]], []]);
    expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
    expect([await t.paid(), await t.mark(LIN)]).toEqual([after, false]);
    expect(await t.correct(t.table, (await t.reviewed("Used Parry", "redo")).preview)).toEqual({ success: true });
    expect([await t.paid(), await t.mark(LIN)]).toEqual([after, true]);
  }
  expect(await t.press("Used Riposte", t.table, t.gm)).toEqual({ success: true });
  expect((await t.lins()).dice).toEqual(between);
  expect(await t.correction("Used Parry", t.gm)).toEqual({ ok: false, reason: "resource" });
});

test("a Redo leaves a kept counter alone even where it stands as the first use found it, and is refused whole by one that went back", async () => {
  const t = await rewinds();
  await t.command({ kind: "spendPool", poolId: "slot:1", amount: 1 } as never);
  const first = await t.rawPlay();
  expect(await t.use(t.player)).toEqual({ success: true });
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  const charged = (await t.lins()).dice;
  await byHand(t, "slot:1");
  expect(await t.correct(t.table, (await t.reviewed("Cast Shield")).preview)).toEqual({ success: true });
  // No command can bring count and stamp back, so they are written as they were.
  await corePool.query(`UPDATE dnd5e.pc_sheets SET play = JSON_SET(play, '$.spent."slot:1"', ?, '$.spentAt."slot:1"', ?) WHERE entity_id = ?`,
    [first.spent["slot:1"], first.spentAt!["slot:1"], t.lin]);
  const before = (await t.lins())["slot:1"];
  expect(before).toEqual([1, first.spentAt!["slot:1"]]);
  const open = await t.reviewed("Cast Shield", "redo");
  expect(t.left(open)).toEqual([[LIN, "Lin 1", SLOTS, 1, 1]]);
  // A Redo that says nothing of it is not what the GM was shown.
  const { kept, ...silent } = open.preview;
  expect(kept).toHaveLength(1);
  expect(await t.correct(t.table, silent)).toMatchObject({ success: false });
  expect(await t.correct(t.table, open.preview)).toEqual({ success: true });
  expect(await t.lins()).toMatchObject({ "slot:1": before, dice: charged });

  expect(await t.correct(t.table, (await t.reviewed("Cast Shield")).preview)).toEqual({ success: true });
  await t.command({ kind: "spendPool", poolId: "dice", amount: 1 } as never);
  const spent = await t.all();
  expect(await t.group("Cast Shield", "redo")).toEqual({ ok: false, reason: "resource" });
  expect(await t.all()).toEqual(spent);
});

test("a counter that changes under an open rewind, either way, refuses it, changes nothing and is named by the next review", async () => {
  const t = await rewinds();
  const start = await t.paid();
  expect(await t.use(t.player, { key: "gambit", payment: pool("focus") })).toEqual({ success: true });
  await t.guard();
  const without = (id: string) => t.save(build => ({ pools: build.pools.filter(row => row.id !== id),
    features: build.features.map(row => ({ ...row, ...(row.poolIds && { poolIds: row.poolIds.filter(other => other !== id) }) })) }));
  const { build: whole } = await t.sheet();
  const refused = async (reviewed: HistoryPreview) => {
    const before = await t.all();
    expect(await t.correct(t.table, reviewed)).toMatchObject({ success: false });
    expect(await t.all()).toEqual(before);
  };

  const plain = await t.reviewed("Used Gambit");
  expect(plain.preview).not.toHaveProperty("kept");
  await without("focus");
  await refused(plain.preview);
  // Gone from the sheet, it is named as it was paid. Its count is still stored.
  const gone = await t.reviewed("Used Gambit");
  expect(gone.preview.kept).toEqual([{ entityId: t.lin, poolId: "focus" }]);
  expect([t.left(gone), t.resources(gone)]).toEqual([[[LIN, "Lin 1", "Focus", null, null]], [[ORIN, "Orin", "Focus", 2, 3]]]);
  await refused({ ...gone.preview, kept: [...gone.preview.kept!, { entityId: t.orin, poolId: "focus" as PcPoolId }] });

  await t.save(() => ({ pools: whole.pools, features: whole.features }));
  await refused(gone.preview);
  expect((await t.reviewed("Used Gambit")).preview).toEqual(plain.preview);
  await byHand(t, "focus");
  const changed = await t.reviewed("Used Gambit");
  expect(t.left(changed)).toEqual([[LIN, "Lin 1", "Focus", 0, 0]]);
  await refused(plain.preview);

  // A failure after the other counters were written, then the reply is lost and the same request comes again.
  const before = await t.all(), restore = vi.spyOn(PcEncounterAuthority.prototype, "restorePools");
  vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("The journal is full"));
  expect(await t.correct(t.table, changed.preview)).toEqual({ success: false, error: "The journal is full" });
  // Lin's sheet has nothing to write, so it is not written at all.
  expect(restore.mock.calls.map(([entityId]) => entityId)).toEqual([t.orin]);
  expect(await t.all()).toEqual(before);
  const request = encounterRequest([{ type: "history", values: changed.preview }], { encounterId: t.encounterId, baseVersion: changed.preview.version });
  for (let sent = 0; sent < 2; sent++) expect(await emitWithAck(t.table.socket, "encounter:request", request)).toMatchObject({ success: true });
  expect((await t.stored()).version).toBe(changed.preview.version + 1);
  expect((await t.paid())[0]).toEqual({ spent: before[1].spent, spentAt: before[1].spentAt });
  expect((await t.paid())[1]).toEqual(start[1]);
});

test("a Redo is refused whole once a counter was spent since, and stands after a different action", async () => {
  const t = await rewinds();
  const start = await t.paid();
  expect(await t.use(t.player)).toEqual({ success: true });
  await t.guard();
  const after = await t.paid();
  expect(await t.correct(t.table, (await t.reviewed("Cast Shield")).preview)).toEqual({ success: true });
  await t.send(damage(CAPTAIN, 4));
  expect(await t.correct(t.table, (await t.reviewed("Cast Shield", "redo")).preview)).toEqual({ success: true });
  expect(await t.paid()).toEqual(after);
  expect(await t.correct(t.table, (await t.reviewed("Cast Shield")).preview)).toEqual({ success: true });
  expect(await t.paid()).toEqual(start);
  expect((await t.stored()).entityStates.find(row => row.instanceId === CAPTAIN)!.currentHp).toBe(30);
});

test("a counter spent after a rewind or an Undo keeps the Redo from anything, in a group and alone", async () => {
  const t = await rewinds();
  await t.guard();
  expect(await t.use(t.player)).toEqual({ success: true });
  expect(await t.correct(t.table, (await t.reviewed("Used Guard")).preview)).toEqual({ success: true });
  const open = await t.reviewed("Used Guard", "redo");
  await t.command({ kind: "spendPool", poolId: "slot:1", amount: 1 } as never);
  const spent = await t.all();
  expect(await t.group("Used Guard", "redo")).toEqual({ ok: false, reason: "resource" });
  expect(await t.correct(t.table, open.preview)).toMatchObject({ success: false });
  expect(await t.all()).toEqual(spent);

  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  expect(await t.press("Used Parry")).toEqual({ success: true });
  const single = preview(await t.named("Used Parry"));
  await t.command({ kind: "spendPool", poolId: "dice", amount: 1 } as never);
  const again = await t.all();
  expect(await t.correction("Used Parry", t.gm)).toEqual({ ok: false, reason: "resource" });
  expect(await t.correct(t.player, single)).toMatchObject({ success: false });
  expect(await t.all()).toEqual(again);
});

test("a range with the character's own turn, a reminder and a paid exception returns every mark, and the reminder once", async () => {
  const t = await rewinds();
  await t.send({ type: "schedule", values: { type: "create", id: 1, plan: { text: "Rain", round: 2, repeat: false, count: null, side: "start" } } });
  const state = async () => { const { entityStates, spends, schedule, currentRound, currentTurn } = await t.stored();
    return { spends: spends ?? {}, starts: entityStates.map(row => row.lastStart), reminders: schedule?.reminders, due: schedule?.due, currentRound, currentTurn }; };
  const start = [await state(), await t.paid()];
  expect(await t.use(t.player)).toEqual({ success: true });
  for (let turn = 0; turn < 4; turn++) await t.advance(); // Through Lin's own turn and into round 2.
  expect(await t.use(t.player, { key: "sidestep" })).toEqual({ success: true });
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  const after = [await state(), await t.paid()];
  expect((await t.stored()).schedule!.due).toHaveLength(1);
  expect((await t.entries(t.gm))[0].use).toMatchObject({ override: true });

  expect(await t.correct(t.table, (await t.reviewed("Cast Shield")).preview)).toEqual({ success: true });
  expect([await state(), await t.paid()]).toEqual(start);
  expect(await t.correct(t.table, (await t.reviewed("Cast Shield", "redo")).preview)).toEqual({ success: true });
  expect([await state(), await t.paid()]).toEqual(after);
});

test("a failure after the counters were written takes them back, for one Undo and for a rewind, and a repeated request reverses once", async () => {
  const t = await rewinds();
  expect(await t.use(t.player)).toEqual({ success: true });
  await t.guard();
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  const before = await t.all();
  const single = preview(await t.named("Used Parry")), { preview: whole } = await t.reviewed("Cast Shield");
  const restore = vi.spyOn(PcEncounterAuthority.prototype, "restorePools");
  for (const [reviewed, writes] of [[single, 1], [whole, 2]] as const) {
    restore.mockClear();
    vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("The journal is full"));
    expect(await t.correct(t.table, reviewed)).toEqual({ success: false, error: "The journal is full" });
    expect(restore).toHaveBeenCalledTimes(writes);
    expect(await t.all()).toEqual(before);
  }
  // The reply was lost, and the same request comes again. Then the same press as a new request.
  const request = encounterRequest([{ type: "history", values: whole }], { encounterId: t.encounterId, baseVersion: whole.version });
  for (let sent = 0; sent < 2; sent++) expect(await emitWithAck(t.table.socket, "encounter:request", request)).toMatchObject({ success: true });
  const done = await t.all();
  expect(done[0].version).toBe(whole.version + 1);
  expect(await t.correct(t.table, whole)).toMatchObject({ success: false });
  expect(await t.all()).toEqual(done);
  expect(await t.standing()).toEqual(READY);
});

test("a player cannot rewind, and reads after the GM's no count, counter ID or stamp", async () => {
  const t = await rewinds();
  expect(await t.use(t.player)).toEqual({ success: true });
  await t.guard();
  const { preview: whole } = await t.reviewed("Cast Shield");
  const before = await t.all();
  await t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${whole.anchorOperationId}/rewind-preview`)
    .set("Authorization", `Bearer ${t.mira.token}`).expect(403);
  expect(await t.correct(t.player, whole)).toMatchObject({ success: false });
  const own = preview(await t.named("Cast Shield"));
  expect(await t.correct(t.player, { ...own, kind: "rewind" })).toMatchObject({ success: false });
  expect(await t.all()).toEqual(before);

  await byHand(t, "slot:1");
  const { preview: keeping } = await t.reviewed("Cast Shield");
  expect(keeping.kept).toHaveLength(1);
  expect(await t.correct(t.player, keeping)).toMatchObject({ success: false });
  expect(await t.correct(t.player, { ...own, kept: keeping.kept })).toMatchObject({ success: false });
  expect(await t.correct(t.table, keeping)).toEqual({ success: true });
  await vi.waitFor(() => expect(t.player.operations.at(-1)!.version).toBe(whole.version + 1));
  for (const text of [await t.historyText(t.mira, { mine: 0 }), await t.historyText(t.sam, { undone: "show" }), JSON.stringify(t.player.operations)]) {
    expect(text).not.toMatch(/slot:1|spentAt|sheetUse|poolId|"kept|[rR]esource"|spell slots/);
  }
  // What the GM took back is not theirs to restore, also when it was their own use.
  expect(await t.correction("Cast Shield")).toMatchObject({ ok: false, reason: "unavailable" });
});

test("whoever lost the character reads no count of its sheet and cannot take the use back", async () => {
  const t = await corrections();
  expect(await t.use(t.player)).toEqual({ success: true });
  const reviewed = preview(await t.named("Cast Shield"));
  await t.http.put(`/api/dnd5e/entities/${t.lin}/controllers`).set("Authorization", `Bearer ${t.gm.token}`).send({ userIds: [t.sam.user.id] }).expect(200);
  const text = await t.historyText(t.mira, { mine: 0 });
  expect(text).not.toMatch(/resource|spell slots/);
  expect(await t.correction("Cast Shield")).toEqual({ ok: false, reason: "unavailable" });
  expect(await t.correct(t.player, reviewed)).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ ...READY, slots: 1, spent: true });
  expect(await t.correction("Cast Shield", t.gm)).toMatchObject({ ok: true, review: true });
});
