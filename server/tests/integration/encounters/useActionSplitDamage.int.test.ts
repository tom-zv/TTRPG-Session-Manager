import { expect, test } from "vitest";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { CAPTAIN, ORIN } from "../../fixtures/reactionTable.js";
import { asToken } from "../../support/http.js";
import { pinned, noDefense, preparedCaster } from "./useActionFixtures.js";

// Saves with two damage types: each has its own roll, share and defenses.

async function splitCaster(className: "Wizard" | "Paladin", name: string, rank: number, level: number, resist: "cold" | "necrotic") {
  const { t, sheet, grant } = await preparedCaster(className, name, rank, level, { resist: [resist] });
  const left = async (slot: number) => (await t.sheet()).calculated.pools.find(row => row.id === `slot:${slot}`)!.current;
  /** The captain resists the second type, Orin nothing. */
  const cast = (slot: number, damage: number, others: number[] | undefined, captain: "pass" | "fail",
    orin: "pass" | "fail"): UseActionRequest => {
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: `slot:${slot}`, marked: false }, { kind: "save", damage, ...(others && { others }),
        marks: [{ instanceId: CAPTAIN, mark: captain }, { instanceId: ORIN, mark: orin }] });
    const request = t.draft(intent);
    request.intent.targets = [t.copy(CAPTAIN), t.copy(ORIN)];
    return { ...request, saveDc: grant.dc, saveDefenses: [
      { targetId: CAPTAIN, status: "known", defenses: [{ kind: "resistance", damageType: resist }] }, noDefense(ORIN),
    ] };
  };
  const standing = async (slot: number) => [await t.hp(CAPTAIN), await t.hp(ORIN), await left(slot)];
  return { ...t, cast, standing };
}

test.skipIf(!pinned)("Ice Storm halves each damage type on its own before its resistance, and Undo and Redo move both", async () => {
  const t = await splitCaster("Wizard", "Ice Storm", 4, 7, "cold");
  const before = [30, 20, 1];
  // Captain: 15 / 2 = 7, and 13 / 2 = 6 resisted to 3. Orin takes both in full.
  expect(await t.apply(t.cast(4, 15, [13], "pass", "fail"), t.table)).toEqual({ success: true });
  const after = [20, 0, 0];
  expect(await t.standing(4)).toEqual(after);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect(await t.standing(4)).toEqual(before);
  await t.reverse(operationId, true);
  expect(await t.standing(4)).toEqual(after);
  await t.reverse(operationId, true);

  // Captain fails: 15 in full and 13 resisted to 6.
  expect(await t.apply(t.cast(4, 15, [13], "fail", "pass"), t.table)).toEqual({ success: true });
  expect(await t.standing(4)).toEqual([9, 7, 0]);
});

test.skipIf(!pinned)("Ice Storm from a level 5 slot adds a d10 to the first roll only and needs a total for each", async () => {
  const t = await splitCaster("Wizard", "Ice Storm", 4, 9, "cold");
  const before = [30, 20, 1];
  for (const [damage, others] of [[31, [13]], [21, [25]], [21, [3]], [21, undefined], [21, []]] as const) {
    expect(await t.apply(t.cast(5, damage, others && [...others], "fail", "pass"), t.table))
      .toMatchObject({ success: false, error: expect.stringMatching(/^Enter /) });
  }
  expect(await t.standing(5)).toEqual(before);
  // 21 is more than two d10 can roll.
  expect(await t.apply(t.cast(5, 21, [13], "fail", "pass"), t.table)).toEqual({ success: true });
  expect(await t.standing(5)).toEqual([3, 4, 0]);
});

test.skipIf(!pinned)("Destructive Wave keeps the player’s damage type through the GM’s approval and knocks failures Prone", async () => {
  const t = await splitCaster("Paladin", "Destructive Wave", 5, 17, "necrotic");
  const use = t.cast(5, 15, [13], "fail", "pass");
  const { useId, controllerRevision, intent } = use;
  expect(await t.apply(use, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/Radiant or Necrotic/) });

  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const sent = { ...intent, damageType: "necrotic" as const, rolls: { kind: "save" as const, damage: 15, others: [13], marks: [] } };
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent: sent }).expect(200);
  const approve = (damageType: "radiant" | "necrotic") =>
    t.apply({ ...use, proposalRevision: 1, intent: { ...intent, damageType } }, t.table);
  expect(await approve("radiant")).toMatchObject({ success: false, error: expect.stringMatching(/changed/) });
  expect(await t.standing(5)).toEqual([30, 20, 1]);

  expect(await approve("necrotic")).toEqual({ success: true });
  // The captain resists only the second roll as necrotic: 15 + 6. Orin saves for 7 + 6.
  expect(await t.standing(5)).toEqual([9, 7, 0]);
  expect((await t.stored()).entityStates.filter(row => row.conditions?.some(condition => condition.name === "prone"))
    .map(row => row.instanceId)).toEqual([CAPTAIN]);
});
