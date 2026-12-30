import { expect, test } from "vitest";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { heldConcentration, spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { CAPTAIN, COPY, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { withRider } from "../../fixtures/spellRiders.js";
import { asToken } from "../../support/http.js";
import { classCantrip, noDefense, pinned, preparedCaster } from "./useActionFixtures.js";

// Power Word Fortify and the spell attacks with a chosen type, one strike per target or concentration on a miss.

async function chosen(className: "Bard" | "Warlock" | "Wizard", name: string, rank: number, level: number, monster: object = {}) {
  const { t, sheet, grant } = await preparedCaster(className, name, rank, level, monster);
  const pool = sheet.calculated.pools.find(row => row.slotLevel === rank)!;
  const cast = (targets: number[], rolls: UseActionRequest["intent"]["rolls"]) => {
    const request = t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: pool.id, marked: false }, rolls));
    request.intent.targets = targets.map(t.copy);
    return request;
  };
  const left = async () => (await t.sheet()).calculated.pools.find(row => row.id === pool.id)!.current;
  return { ...t, cast, left };
}

test.skipIf(!pinned)("Power Word Fortify leaves a higher hidden balance alone without telling the player, through Undo and Redo", async () => {
  const t = await chosen("Bard", "Power Word Fortify", 7, 13);
  // The Captain fights beside the party. Its HP stay the GM's.
  await t.send({ type: "roster", values: { expectedVersion: (await t.stored()).version,
    command: { type: "edit", instanceId: CAPTAIN, affiliation: "ally" } } });
  await t.send({ type: "setTempHp", values: { targetId: CAPTAIN, tempHp: 100 } });
  await t.send({ type: "setTempHp", values: { targetId: ORIN, tempHp: 5 } });
  const standing = async () => {
    const { entityStates } = await t.stored();
    return [entityStates[CAPTAIN].tempHp, entityStates[ORIN].tempHp, await t.left()];
  };
  const shares = t.cast([CAPTAIN, ORIN], { kind: "heal", amounts: [{ instanceId: CAPTAIN, amount: 50 }, { instanceId: ORIN, amount: 70 }] });

  expect(await t.apply(shares)).toEqual({ success: true });
  const { operationId, appliedEvents } = t.player.operations.at(-1)!;
  expect(appliedEvents.filter(event => event.type === "setTempHp")).toHaveLength(1);
  expect(await standing()).toEqual([100, 70, 0]);
  const entry = await t.entry(operationId);
  expect([entry.summary, entry.results]).toEqual([expect.stringMatching(/^Power Word Fortify.*Temporary HP divided/), []]);
  // Random IDs and the time can hold the same digits.
  const told = JSON.stringify(entry, (key, value: unknown) => /Id$|^createdAt$/.test(key) ? undefined : value);
  expect(told).toContain("Orin");
  expect(told).not.toContain("100");
  await t.reverse(operationId);
  expect(await standing()).toEqual([100, 5, 1]);
  await t.reverse(operationId);
  expect(await standing()).toEqual([100, 70, 0]);
  await t.reverse(operationId);

  // Keeping every balance still spends the slot, and the row reads as it did.
  expect(await t.apply(t.cast([CAPTAIN], { kind: "heal", amounts: [{ instanceId: CAPTAIN, amount: 50 }] }))).toEqual({ success: true });
  expect(await standing()).toEqual([100, 5, 0]);
  const kept = t.player.operations.at(-1)!.operationId;
  expect((await t.entry(kept)).summary).toContain("Temporary HP divided");
  await t.reverse(kept);
  expect(await standing()).toEqual([100, 5, 1]);
  // A new visibility holds back Redo of a kept balance as it does of a replaced one.
  await t.send({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "status" } } } });
  expect((await t.entry(kept)).correction).toMatchObject({ ok: false });
  expect((await t.entry(operationId)).correction).toMatchObject({ ok: false });
});

test.skipIf(!pinned)("Steel Wind Strike strikes the chosen targets once each in one reversible cast", async () => {
  const t = await chosen("Wizard", "Steel Wind Strike", 5, 9);
  const use = t.cast([CAPTAIN, ORIN], { kind: "attacks", attacks: [
    { instanceId: CAPTAIN, grade: "hit", damage: 23 }, { instanceId: ORIN, grade: "miss" }] });
  use.attackDefenses = [noDefense(CAPTAIN)];
  const standing = async () => [await t.hp(CAPTAIN), await t.hp(ORIN), await t.left()];
  const before = await standing();
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const after = [before[0] - 23, before[1], before[2] - 1];
  expect(await standing()).toEqual(after);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
});

test.skipIf(!pinned)("a returned Steel Wind Strike keeps the GM's targets and answers with their creatures when the player moves one", async () => {
  const t = await chosen("Wizard", "Steel Wind Strike", 5, 9);
  const strike = (instanceId: number, damage: number) => ({ instanceId, grade: "hit", damage });
  const { useId, controllerRevision, intent } = t.cast([CAPTAIN, ORIN], { kind: "attacks", attacks: [
    { instanceId: CAPTAIN, grade: "hit", damage: 20 }, { instanceId: ORIN, grade: "hit", damage: 21 }] });
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const send = (revision: number, changes: object) => asToken(t.http.post(url), t.mira.token)
    .send({ kind: "send", useId, controllerRevision, revision, intent: { ...intent, ...changes } }).expect(200);
  const reviewed = async () => (await asToken(t.http.get(url), t.gm.token).expect(200)).body.proposals[0].review as object;
  const back = (revision: number, review: object) => asToken(t.http.post(url), t.gm.token)
    .send({ kind: "return", useId, revision, note: "Check the slot.", review }).expect(200);
  await send(0, {});
  // The GM corrects the second strike and adds a creature of their own.
  const review = { targets: [CAPTAIN, ORIN, COPY].map(t.copy), rolls: { kind: "attacks", attacks: [strike(CAPTAIN, 20), strike(ORIN, 9), strike(COPY, 30)] } };
  await back(1, review);
  await send(2, {});
  expect(await reviewed()).toEqual(review);
  await back(3, review);
  await send(4, { targets: [ORIN].map(t.copy), rolls: { kind: "attacks", attacks: [strike(ORIN, 21)] } });
  expect(await reviewed()).toEqual({ targets: [ORIN, COPY].map(t.copy), rolls: { kind: "attacks", attacks: [strike(ORIN, 9), strike(COPY, 30)] } });
});

test.skipIf(!pinned)("a target the GM took off Steel Wind Strike stays off when only the slot is sent again", async () => {
  const t = await chosen("Wizard", "Steel Wind Strike", 5, 9);
  const strike = (instanceId: number, damage: number) => ({ instanceId, grade: "hit" as const, damage });
  const { useId, controllerRevision, intent } = t.cast([CAPTAIN, ORIN], { kind: "attacks", attacks: [strike(CAPTAIN, 20), strike(ORIN, 21)] });
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const send = (revision: number) => asToken(t.http.post(url), t.mira.token)
    .send({ kind: "send", useId, controllerRevision, revision, intent }).expect(200);
  const review = { targets: [t.copy(ORIN)], rolls: { kind: "attacks", attacks: [strike(ORIN, 9)] } };
  await send(0);
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the slot.", review }).expect(200);
  await send(2);
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({ proposals: [{ review }] });
});

test.skipIf(!pinned)("Sorcerous Burst deals the chosen type, so a matching Resistance halves it", async () => {
  const t = await classCantrip("Sorcerer", "Sorcerous Burst", { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } },
    { resist: ["cold"] });
  const use = t.cast(CAPTAIN);
  use.intent.choice = "cold";
  use.defenses = { targetId: CAPTAIN, status: "known", defenses: [{ kind: "resistance", damageType: "cold" }] };
  const before = await t.hp(CAPTAIN);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(before - 3);
  const { operationId } = t.table.operations.at(-1)!;
  expect((await t.entry(operationId, t.gm)).summary).toContain("Sorcerous Burst · Cold");
  await t.reverse(operationId, true);
  expect(await t.hp(CAPTAIN)).toBe(before);
  await t.reverse(operationId, true);
  expect(await t.hp(CAPTAIN)).toBe(before - 3);
});

test.skipIf(!pinned)("Witch Bolt that misses replaces the earlier concentration with its own, and Undo restores it", async () => {
  const t = await chosen("Warlock", "Witch Bolt", 1, 1);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  const before = { apps: await apps(), slots: await t.left(), hp: await t.hp(CAPTAIN) };
  const miss = t.cast([CAPTAIN], { kind: "attack", grade: "miss" });
  // Without consent nothing is spent.
  expect(await t.apply(miss, t.table)).toMatchObject({ success: false });
  miss.intent.replaces = heldConcentration((await t.stored()).effects!, LIN);
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  expect(await apps()).toMatchObject([{ source: LIN, recipients: [{ instanceId: CAPTAIN }], snapshot: { name: "Witch Bolt", concentration: true } }]);
  expect([await t.left(), await t.hp(CAPTAIN)]).toEqual([before.slots - 1, before.hp]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect({ apps: await apps(), slots: await t.left(), hp: await t.hp(CAPTAIN) }).toEqual(before);
});

test.skipIf(!pinned)("Witch Bolt that replaces the caster's Hex hits without its die, and Undo brings the Hex back", async () => {
  const t = await chosen("Warlock", "Witch Bolt", 1, 1);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: CAPTAIN }], preset: { name: "Hex", concentration: true } } });
  const held = async () => (await t.stored()).effects!.applications.map(app => app.snapshot.name);
  const before = await t.hp(CAPTAIN);
  const cast = (hex: object) => {
    const use = t.cast([CAPTAIN], { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [12] }, ...hex });
    use.defenses = noDefense(CAPTAIN);
    return use;
  };
  const replaces = heldConcentration((await t.stored()).effects!, LIN);
  const extra = cast({ hex: 4 }), use = cast({});
  extra.intent.replaces = use.intent.replaces = replaces;
  expect(await t.apply(extra, t.table)).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await held()]).toEqual([before - 12, ["Witch Bolt"]]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect([await t.hp(CAPTAIN), await held()]).toEqual([before, ["Hex"]]);
});

const rolled = (grade: "hit" | "miss", total: number): UseActionRequest["intent"]["rolls"] =>
  ({ kind: "attack", grade, damage: { by: "rolled", totals: [total] } });

test.skipIf(!pinned)("a missed Acid Arrow deals half and a hit leaves its later Acid, each undone and redone with its slot", async () => {
  const t = await chosen("Wizard", "Melf's Acid Arrow", 2, 3);
  const standing = async () => ({ hp: await t.hp(CAPTAIN), slots: await t.left(), effects: (await t.stored()).effects?.applications ?? [] });
  const before = await standing();
  const settle = async (grade: "hit" | "miss", total: number) => {
    const use = t.cast([CAPTAIN], rolled(grade, total));
    use.defenses = noDefense(CAPTAIN);
    expect(await t.apply(use, t.table)).toEqual({ success: true });
    const after = await standing();
    const { operationId } = t.table.operations.at(-1)!;
    await t.reverse(operationId, true);
    expect(await standing()).toEqual(before);
    await t.reverse(operationId, true);
    expect(await standing()).toEqual(after);
    await t.reverse(operationId, true);
    return after;
  };
  // The server cannot halve a miss without the target's defenses.
  expect(await t.apply(t.cast([CAPTAIN], rolled("miss", 9)), t.table)).toMatchObject({ success: false });
  expect(await settle("miss", 9)).toEqual({ hp: before.hp - 4, slots: before.slots - 1, effects: [] });
  expect(await settle("hit", 9)).toMatchObject({ hp: before.hp - 9, slots: before.slots - 1,
    effects: [{ source: LIN, recipients: [{ instanceId: CAPTAIN }], snapshot: { name: "Melf's Acid Arrow", concentration: false } }] });
});

test.skipIf(!pinned)("an Acid Arrow that hits an immune creature still leaves its later Acid", async () => {
  const t = await chosen("Wizard", "Melf's Acid Arrow", 2, 3, { immune: ["acid"] });
  const hp = await t.hp(CAPTAIN);
  const use = t.cast([CAPTAIN], rolled("hit", 9));
  use.defenses = { ...noDefense(CAPTAIN), defenses: [{ kind: "immunity", damageType: "acid" }] };
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(hp);
  expect((await t.stored()).effects?.applications).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }] }]);
});

/** Mira is hurt, so she has HP to regain, and the Captain resists Necrotic and has 4 temporary HP. */
async function drainTable() {
  const t = await chosen("Wizard", "Vampiric Touch", 3, 5, { resist: ["necrotic"] });
  await t.send({ type: "damage", values: { targetId: LIN, amount: 10 } });
  await t.send({ type: "setTempHp", values: { targetId: CAPTAIN, tempHp: 4 } });
  const touch = (rolls: UseActionRequest["intent"]["rolls"]) => {
    const use = t.cast([CAPTAIN], rolls);
    if (rolls.kind === "attack" && rolls.grade !== "miss") {
      use.defenses = { ...noDefense(CAPTAIN), defenses: [{ kind: "resistance", damageType: "necrotic" }] };
    }
    return use;
  };
  const standing = async () => {
    const { entityStates, effects } = await t.stored();
    const captain = entityStates.find(row => row.instanceId === CAPTAIN)!;
    return { hp: await t.hp(LIN), sheetHp: (await t.sheet()).vitals.currentHp, target: [captain.currentHp, captain.tempHp], slots: await t.left(),
      held: (effects?.applications ?? []).filter(app => app.snapshot.concentration).map(app => [app.snapshot.name, ...app.recipients.map(row => row.instanceId)]) };
  };
  return { ...t, touch, standing };
}

test.skipIf(!pinned)("Vampiric Touch heals its caster's sheet by half of what got past Resistance, temporary HP included, in one reversible cast", async () => {
  const t = await drainTable();
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }], preset: { name: "Ward", concentration: true } } });
  const before = await t.standing();
  expect(before).toMatchObject({ sheetHp: before.hp, held: [["Ward", ORIN]] });
  const use = t.touch(rolled("hit", 17));
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(await t.standing()).toEqual(before);
  use.intent.replaces = heldConcentration((await t.stored()).effects!, LIN);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  // 17 halves to 8: 4 from temporary HP, 4 from HP, and 4 back.
  const after = { hp: before.hp + 4, sheetHp: before.hp + 4, target: [before.target[0] - 4, 0], slots: before.slots - 1, held: [["Vampiric Touch", LIN]] };
  expect(await t.standing()).toEqual(after);

  const { operationId } = t.table.operations.at(-1)!;
  expect((await t.entry(operationId, t.gm)).summary).toContain("Healing 4");
  // The player learns that it heals half, not that the Captain resisted.
  const { summary } = await t.entry(operationId);
  expect(summary).toContain("Heals half the damage dealt");
  expect(summary).not.toMatch(/Healing|resist|temporary/i);

  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(after);
  // A later change to the caster's HP holds the cast in place.
  await t.send({ type: "damage", values: { targetId: LIN, amount: 1 } });
  expect((await t.entry(operationId, t.gm)).correction).toMatchObject({ ok: false });
});

test.skipIf(!pinned)("a missed Vampiric Touch heals nothing and still starts its concentration", async () => {
  const t = await drainTable();
  const before = await t.standing();
  expect(await t.apply(t.touch({ kind: "attack", grade: "miss" }), t.table)).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...before, slots: before.slots - 1, held: [["Vampiric Touch", LIN]] });
});

test.skipIf(!pinned)("under Chill Touch a Vampiric Touch hits without healing, and Redo waits on the same Chill Touch", async () => {
  const t = await drainTable();
  encounterEngineManager.discardEngine(t.encounterId);
  await snapshots.saveSnapshot(t.encounterId, withRider(await t.stored(), "chillTouch", CAPTAIN, LIN));
  const before = await t.standing();
  expect(await t.apply(t.touch(rolled("hit", 17)), t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  const after = { ...before, target: [before.target[0] - 4, 0], slots: before.slots - 1, held: [["Vampiric Touch", LIN]] };
  expect(await t.standing()).toEqual(after);
  // The player's row reads as it does for a hit that healed.
  expect((await t.entry(operationId)).summary).toContain("Heals half the damage dealt");
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  // Without the Chill Touch the same hit would have healed, so Redo no longer holds.
  const [app] = spellRiders((await t.stored()).effects, LIN, "chillTouch");
  await t.send({ type: "effect", values: { type: "remove", applicationId: app.id, revision: app.revision } });
  expect((await t.entry(operationId, t.gm)).correction).toMatchObject({ ok: false });
});
