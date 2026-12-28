import { expect, test } from "vitest";
import type { PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { settleArtificerField } from "shared/domain/encounters/dnd5e/artificer/benefits.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { artificerFieldChange, releaseArtificerField, restoreArtificerField } from "./artificerField.js";

const classId = "guardian" as PcClassId;
const before: PcPlayState = { ...initialPcPlayState(), tempHp: 9, artificer: { classId, field: 9 } };

test.each([9, 5])("a journaled live grant of %i ends the field without rewriting stored vitals", tempHp => {
  const play = settleArtificerField(before, { live: true, replaced: true });
  expect(play.tempHp).toBe(9);
  expect(play.artificer).toEqual({ classId, fieldOnReset: 9 });
  const change = artificerFieldChange(31, 72, before, play);
  expect(change).toEqual({ entityId: 31, instanceId: 72, amount: 9 });
  const undo = restoreArtificerField(play, change, false);
  expect(undo).toEqual(before);
  expect(restoreArtificerField(undo, change, true)).toEqual(play);
  expect(releaseArtificerField(play, true)).toEqual(before);
  const end = releaseArtificerField({ ...play, tempHp }, false);
  expect(end.tempHp).toBe(tempHp);
  expect(end.artificer).toEqual({ classId });
  expect(restoreArtificerField(end, change, false)).toBe(end);
});

test("keep, existing journal, ordinary sheet replacement and suit removal create no live field entry", () => {
  const kept = settleArtificerField(before, { live: true, replaced: false });
  expect(kept).toBe(before);
  const spent = settleArtificerField(before, { live: true, replaced: true });
  const replaced = settleArtificerField(before, { live: false, replaced: true });
  expect(replaced.artificer).toEqual({ classId });
  expect(artificerFieldChange(31, 72, before, kept)).toBeUndefined();
  expect(artificerFieldChange(31, 72, spent, spent)).toBeUndefined();
  expect(artificerFieldChange(31, 72, before, replaced)).toBeUndefined();
  expect(artificerFieldChange(31, 72, before, undefined)).toBeUndefined();
});
