import { expect, test } from "vitest";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { PcHitDiceSpend, PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { LIN } from "../../fixtures/reactionTable.js";
import { damage } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { pinned, preparedCaster } from "./useActionFixtures.js";

// Arcane Vigor spends a slot and Hit Dice of two sizes in one change of the sheet.

async function caster() {
  const { t, sheet, grant } = await preparedCaster("Wizard", "Arcane Vigor", 2, 5, {}, { hitDie: 10, level: 1 });
  const [d6, d10] = sheet.calculated.pools.filter(pool => pool.kind === "hitDie").map(pool => pool.id);
  const pick = (small: number, large = 0): PcHitDiceSpend[] => [{ poolId: d6, count: small }, { poolId: d10, count: large }].filter(row => row.count);
  const cast = async (dice: PcHitDiceSpend[], total: number, marked = false): Promise<UseActionRequest> => t.draft(sheetIntent(await t.sheet(),
    { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id }, { kind: "slot", poolId: "slot:2" as PcPoolId, marked }, { kind: "heal", dice, total }), LIN);
  const standing = async () => {
    const { pools } = (await t.sheet()).calculated;
    const left = (id: string) => pools.find(pool => pool.id === id)!.current;
    return { hp: await t.hp(LIN), slot: left("slot:2"), small: left(d6), large: left(d10) };
  };
  const spend = async (poolId: PcPoolId, amount: number) => {
    const command = { kind: "spendPool", poolId, amount } as const;
    await t.command(command);
  };
  await t.send(damage(LIN, 12));
  return { ...t, pick, cast, standing, spend, d10, modifier: grant.abilityModifier!, last: () => t.player.operations.at(-1)!.operationId };
}

test.skipIf(!pinned)("the slot, dice of two sizes and the HP are one change, undone and redone together", async () => {
  const t = await caster();
  const before = await t.standing(), { version } = await t.stored();
  const total = 7 + t.modifier;
  expect(await t.apply(await t.cast(t.pick(1, 1), total))).toEqual({ success: true });
  const after = await t.standing();
  expect(after).toEqual({ hp: before.hp + total, slot: before.slot - 1, small: before.small - 1, large: 0 });
  expect((await t.stored()).version).toBe(version + 1);
  const heals = async () => ((await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/stats`), t.gm.token).expect(200)).body as EncounterCombatStats)
    .events.filter(row => row.eventType === "heal").map(row => [row.sourceInstanceId, row.targetInstanceId, row.effectiveAmount]);
  expect(await heals()).toEqual([[LIN, LIN, total]]);
  const operationId = t.last();
  await t.reverse(operationId);
  expect(await t.standing()).toEqual(before);
  expect(await heals()).toEqual([]);
  await t.reverse(operationId);
  expect(await t.standing()).toEqual(after);
});

test.skipIf(!pinned)("dice spent after the draft refuse it with nothing written", async () => {
  const t = await caster();
  const use = await t.cast(t.pick(1, 1), 7 + t.modifier);
  await t.spend(t.d10, 1);
  const before = await t.standing(), board = await t.stored();
  expect(await t.apply(use)).toMatchObject({ success: false, error: expect.stringMatching(/Hit Dice/) });
  expect(await t.standing()).toEqual(before);
  expect(await t.stored()).toEqual(board);
  // More dice than the slot gives are no better, whatever a client sends.
  expect(await t.apply(await t.cast(t.pick(3), 9 + t.modifier))).toMatchObject({ success: false, error: expect.stringMatching(/at most 2/) });
  expect(await t.standing()).toEqual(before);
});

test.skipIf(!pinned)("a slot and dice already marked leave every counter alone", async () => {
  const t = await caster();
  await t.spend(t.d10, 1);
  const before = await t.standing();
  expect(await t.apply(await t.cast(t.pick(1, 1), 7 + t.modifier, true))).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...before, hp: before.hp + 7 + t.modifier });
  await t.reverse(t.last());
  expect(await t.standing()).toEqual(before);
});
