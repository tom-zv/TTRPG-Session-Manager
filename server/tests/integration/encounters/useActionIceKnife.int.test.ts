import { expect, test } from "vitest";
import type { ProposalList, ProposalReview } from "shared/DTO/actionProposals.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { UseRolls } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { CAPTAIN, COPY, LIN, ORIN } from "../../fixtures/reactionTable.js";
import proposals from "src/api/encounters/history/proposalModel.js";
import { dnd5ePool } from "src/db.js";
import { asToken } from "../../support/http.js";
import { noDefense, pinned, preparedCaster } from "./useActionFixtures.js";

// One attack against a named creature, then a save for it and everyone near it, in one cast.

type Rolls = Extract<UseRolls, { kind: "attackSave" }>;
type Marks = [instanceId: number, mark: "pass" | "fail"][];
const hit = (instanceId: number, damage: number) => ({ instanceId, grade: "hit", damage }) as const;
const miss = (instanceId: number) => ({ instanceId, grade: "miss" }) as const;
const knife = (strike: Rolls["strike"], damage: number, marks: Marks = []): Rolls =>
  ({ kind: "attackSave", strike, damage, marks: marks.map(([instanceId, mark]) => ({ instanceId, mark })) });

async function thrower(monster: object = {}) {
  const { t, sheet, grant } = await preparedCaster("Wizard", "Ice Knife", 1, 1, monster);
  const pool = sheet.calculated.pools.find(row => row.slotLevel === 1)!;
  const draft = (targets: number[], rolls: Rolls) => {
    const use = t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: pool.id, marked: false }, rolls));
    use.intent.targets = targets.map(t.copy);
    return use;
  };
  /** The GM's review: everyone in `marks` is a target, without a defense. */
  const cast = (strike: Rolls["strike"], damage: number, marks: Marks): UseActionRequest => ({
    ...draft(marks.map(([id]) => id), knife(strike, damage, marks)), saveDc: grant.dc,
    attackDefenses: strike.grade === "miss" ? [] : [noDefense(strike.instanceId!)], saveDefenses: marks.map(([id]) => noDefense(id)),
  });
  const standing = async () => {
    const { entityStates, effects } = await t.stored();
    return { hp: [CAPTAIN, LIN, ORIN, COPY].map(id => entityStates.find(row => row.instanceId === id)!.currentHp),
      slots: (await t.sheet()).calculated.pools.find(row => row.id === pool.id)!.current, effects: effects?.applications ?? [],
      pending: effects?.pending ?? [] };
  };
  const last = () => t.table.operations.at(-1)!.operationId;
  return { ...t, draft, cast, standing, last, dc: grant.dc };
}

test.skipIf(!pinned)("a hit lands whole with its Hex die before the Cold reaches everyone who failed, in one reversible cast", async () => {
  const t = await thrower();
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: CAPTAIN }], preset: { name: "Hex", concentration: true } } });
  await t.send({ type: "effect", values: { type: "apply", source: CAPTAIN, targets: [{ instanceId: ORIN }], preset: { name: "Ward", concentration: true } } });
  const before = await t.standing();
  const { version } = await t.stored();
  expect(await t.apply(t.cast({ ...hit(CAPTAIN, 7), hex: 3 }, 9, [[ORIN, "pass"], [CAPTAIN, "fail"]]), t.table)).toEqual({ success: true });
  const after = await t.standing();
  expect(after).toMatchObject({ hp: [before.hp[0] - 19, ...before.hp.slice(1)], slots: before.slots - 1, effects: before.effects });
  // The hit and the Cold each ask the Captain to keep concentrating.
  expect(after.pending.filter(row => row.reason === "concentration" && row.instanceId === CAPTAIN)).toHaveLength(2);
  expect((await t.stored()).version).toBe(version + 1);
  const operationId = t.last();
  const row = await t.entry(operationId, t.gm);
  expect(row.summary).toMatch(/Ice Knife.*Hit 10.*Damage after saves 9(,|$)/);
  expect(row.results.map(result => result.instanceId)).toEqual([CAPTAIN, CAPTAIN]);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(after);
});

test.skipIf(!pinned)("a miss still asks for the saves, and its caster can fail one beside the target", async () => {
  const t = await thrower();
  const before = await t.standing();
  // Without the attacked creature's own save nothing is cast.
  const short = t.cast(miss(CAPTAIN), 4, [[CAPTAIN, "fail"], [LIN, "fail"]]);
  short.intent.rolls = knife(miss(CAPTAIN), 4, [[LIN, "fail"]]);
  expect(await t.apply(short, t.table)).toMatchObject({ success: false });
  expect(await t.standing()).toEqual(before);
  expect(await t.apply(t.cast(miss(CAPTAIN), 4, [[CAPTAIN, "fail"], [LIN, "fail"]]), t.table)).toEqual({ success: true });
  const [captain, lin, ...rest] = before.hp;
  const after = { hp: [captain - 4, lin - 4, ...rest], slots: before.slots - 1 };
  expect(await t.standing()).toMatchObject(after);
  const operationId = t.last();
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await t.standing()).toMatchObject(after);
});

test.skipIf(!pinned).each(["manual", "auto"] as const)("a creature the hit drops takes no Cold and the others still do (grave: %s)", async zeroHpTransfer => {
  const t = await thrower();
  await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer } } } });
  await t.send({ type: "damage", values: { targetId: CAPTAIN, amount: 25 } });
  const before = await t.standing();
  expect(await t.apply(t.cast(hit(CAPTAIN, 7), 9, [[CAPTAIN, "fail"], [ORIN, "fail"]]), t.table)).toEqual({ success: true });
  const after = await t.standing();
  expect(after).toMatchObject({ hp: [0, before.hp[1], before.hp[2] - 9, before.hp[3]], slots: before.slots - 1 });
  const operationId = t.last();
  const row = await t.entry(operationId, t.gm);
  expect(row.summary).toMatch(/Damage after saves 9(,|$)/);
  expect(row.results.map(result => result.instanceId)).toEqual([CAPTAIN, ORIN]);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(after);
});

test.skipIf(!pinned)("a hit that drops someone who makes death saves refuses the whole cast", async () => {
  const t = await thrower();
  await t.send({ type: "damage", values: { targetId: ORIN, amount: 15 } });
  const before = await t.stored();
  const { slots } = await t.standing();
  expect(await t.apply(t.cast(hit(ORIN, 7), 9, [[ORIN, "fail"], [CAPTAIN, "fail"]]), t.table))
    .toMatchObject({ success: false, error: expect.stringContaining("death saves") });
  expect(await t.stored()).toEqual(before);
  expect((await t.standing()).slots).toBe(slots);
  expect(await t.apply(t.cast(hit(ORIN, 4), 9, [[ORIN, "pass"], [CAPTAIN, "fail"]]), t.table)).toEqual({ success: true });
});

test.skipIf(!pinned)("defenses the GM did not review refuse either part, and each part meets its own", async () => {
  const t = await thrower({ resist: ["piercing"], immune: ["cold"] });
  const before = await t.stored();
  const { slots } = await t.standing();
  const known = { ...noDefense(CAPTAIN), defenses: [{ kind: "resistance", damageType: "piercing" }, { kind: "immunity", damageType: "cold" }] } as ReturnType<typeof noDefense>;
  const use = () => t.cast(hit(CAPTAIN, 7), 9, [[CAPTAIN, "fail"], [ORIN, "fail"]]);
  const others = noDefense(ORIN);
  for (const stale of [{ saveDefenses: [known, others] }, { attackDefenses: [known] }]) {
    expect(await t.apply({ ...use(), ...stale }, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/defenses/i) });
  }
  expect(await t.apply({ ...use(), attackDefenses: [known], saveDefenses: [known, others], saveDc: t.dc! + 1 }, t.table))
    .toMatchObject({ success: false, error: expect.stringContaining("save DC") });
  expect(await t.stored()).toEqual(before);
  expect((await t.standing()).slots).toBe(slots);
  expect(await t.apply({ ...use(), attackDefenses: [known], saveDefenses: [known, others] }, t.table)).toEqual({ success: true });
  expect((await t.standing()).hp).toEqual([27, before.entityStates[LIN].currentHp, 11, before.entityStates[COPY].currentHp]);
  expect((await t.entry(t.last(), t.gm)).summary).toMatch(/Hit 3.*Damage after saves 0 \/ 9$/);
});

/** The player's own request on the Captain, and what each side reads of it. */
async function requested() {
  const t = await thrower();
  const sent = t.draft([CAPTAIN], knife(hit(CAPTAIN, 7), 9));
  const { useId, controllerRevision, intent } = sent;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const post = (body: object, who = t.mira) => asToken(t.http.post(url), who.token).send({ useId, ...body });
  const submit = (revision: number, changes: object = {}) => post({ kind: "send", controllerRevision, revision, intent: { ...intent, ...changes } });
  const back = (revision: number, review: ProposalReview) => post({ kind: "return", revision, note: "Check the slot.", review }, t.gm).expect(200);
  const read = async (who = t.mira) => ((await asToken(t.http.get(url), who.token).expect(200)).body as ProposalList).proposals[0];
  return { ...t, useId, intent, submit, post, back, read };
}

/** A page of Activity as text. Random IDs and times can hold any digits. */
const told = (rows: unknown) => JSON.stringify(rows, (key, value: unknown) => /Id$|^createdAt$/.test(key) ? undefined : value);

test.skipIf(!pinned)("the player's Activity never tells whom the GM added, who saved or what each part did", async () => {
  const t = await requested();
  await t.submit(0).expect(200);
  const review = t.cast(hit(CAPTAIN, 7), 9, [[ORIN, "fail"], [CAPTAIN, "pass"]]);
  const approve = { ...review, useId: t.useId, proposalRevision: 1,
    intent: { ...t.intent, targets: review.intent.targets, rolls: review.intent.rolls } };
  expect(await t.apply(approve, t.table)).toEqual({ success: true });
  const operationId = t.last();
  expect((await t.entry(operationId, t.gm)).affected).toHaveLength(2);
  for (const [who, summary] of [[t.mira, /^Ice Knife · level 1 slot, Hit$/], [t.sam, /^Attack$/]] as const) {
    const row = await t.entry(operationId, who);
    expect(row).toMatchObject({ summary: expect.stringMatching(summary), affected: [{ instanceId: CAPTAIN }], results: [] });
    expect(told(row)).not.toMatch(/Orin|saves?\b|Damage after|"amount"/i);
  }
});

test.skipIf(!pinned)("a hidden creature the GM added is not told in Activity, and the player still learns the cast was applied", async () => {
  const t = await requested();
  await t.send({ type: "setHidden", values: { targetId: COPY, hidden: true } });
  await t.submit(0).expect(200);
  // The player cannot name what they cannot see.
  await t.submit(1, { targets: [CAPTAIN, COPY].map(t.copy) }).expect(409);
  const review = t.cast(hit(CAPTAIN, 7), 9, [[CAPTAIN, "pass"], [COPY, "fail"]]);
  const approve = { ...review, useId: t.useId, proposalRevision: 1,
    intent: { ...t.intent, targets: review.intent.targets, rolls: review.intent.rolls } };
  expect(await t.apply(approve, t.table)).toEqual({ success: true });
  const operationId = t.last();
  expect((await t.entry(operationId, t.gm)).affected.map(row => row.instanceId).sort()).toEqual([CAPTAIN, COPY]);
  expect((await t.entries(t.mira, { mine: 0 })).map(row => row.operationId)).not.toContain(operationId);
  expect(await t.receipt(approve)).toMatchObject({ saved: true, isEffective: true });
});

test.skipIf(!pinned)("a returned request keeps the GM's attack, targets and saves privately until the player changes their own", async () => {
  const t = await requested();
  await t.submit(0, { rolls: knife(hit(CAPTAIN, 7), 9, [[CAPTAIN, "fail"]]) }).expect(400);
  await t.submit(0).expect(200);
  // The GM turns the attack on a creature of their own, corrects the Cold and marks the saves.
  const review: ProposalReview = { targets: [ORIN, CAPTAIN].map(t.copy), rolls: knife(hit(ORIN, 5), 8, [[ORIN, "fail"], [CAPTAIN, "pass"]]) };
  await t.back(1, review);
  const returned = await t.read();
  expect(returned).toMatchObject({ status: "returned", intent: t.intent });
  expect(returned).not.toHaveProperty("review");
  await t.submit(2).expect(200);
  expect((await t.read(t.gm)).review).toEqual(review);
  expect(await t.read()).not.toHaveProperty("review");
  // A corrected attack replaces the GM's. It names its own creature, wherever that stands in the list.
  await t.back(3, review);
  await t.submit(4, { rolls: knife(miss(CAPTAIN), 9) }).expect(200);
  expect((await t.read(t.gm)).review).toEqual({ ...review, rolls: { ...review.rolls, strike: miss(CAPTAIN) } });
  // An attack on a creature that is not among the targets is not a review.
  const astray = { ...review, rolls: knife(hit(LIN, 5), 8) };
  await t.post({ kind: "return", revision: 5, note: "Check.", review: astray }, t.gm).expect(400);
});

test.skipIf(!pinned)("a creature the GM took off an attack stays off when the player corrects only the Cold", async () => {
  const t = await requested();
  const targets = [CAPTAIN, ORIN].map(t.copy);
  await t.submit(0, { targets }).expect(200);
  const saves: Marks = [[ORIN, "fail"]];
  await t.back(1, { targets: [t.copy(ORIN)], rolls: knife({}, 9, saves) });
  await t.submit(2, { targets, rolls: knife(hit(CAPTAIN, 7), 5) }).expect(200);
  // Somebody has to name the next attacked creature. The old hit never comes back with its target.
  expect((await t.read(t.gm)).review).toEqual({ targets: [t.copy(ORIN)], rolls: knife({}, 5, saves) });
});

test.skipIf(!pinned)("a slot that changed level under the same counter drops the GM's Cold", async () => {
  const t = await requested();
  const run = { encounterId: t.encounterId, runId: t.intent.turn.runId };
  await t.submit(0).expect(200);
  await t.back(1, { targets: [t.copy(CAPTAIN)], rolls: knife(hit(CAPTAIN, 7), 12) });
  // As when it was sent with a Pact Magic slot of level 2.
  await proposals.save(dnd5ePool, run, { ...(await proposals.find(dnd5ePool, run, t.useId))!, castLevel: 2, revision: 3 });
  await t.submit(3).expect(200);
  expect((await t.read(t.gm)).review?.rolls).toMatchObject({ damage: 9 });
});
