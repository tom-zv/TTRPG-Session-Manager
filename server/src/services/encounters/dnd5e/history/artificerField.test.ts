import { expect, test } from "vitest";
import type { PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { settleArtificerField } from "shared/domain/encounters/dnd5e/artificer/benefits.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { artificerFieldChange, releaseArtificerField, restoreArtificerFields } from "./artificerField.js";

const classId = "guardian" as PcClassId;
const before: PcPlayState = { ...initialPcPlayState(), tempHp: 9, artificer: { classId, field: 9 } };

test.each([9, 5])("a journaled live grant of %i ends the field without rewriting stored vitals", tempHp => {
  const play = settleArtificerField(before, { live: true, replaced: true });
  expect(play.tempHp).toBe(9);
  expect(play.artificer).toEqual({ classId, fieldOnReset: 9 });
  const change = artificerFieldChange(31, 72, before, play, 4)!;
  expect(change).toMatchObject({ entityId: 31, instanceId: 72, before: { field: 9 }, after: { fieldOnReset: 9 } });
  expect(restoreArtificerFields(play, [{ entityId: 31, instanceId: 72, amount: 9 }], false)).toEqual(before);
  const undo = restoreArtificerFields(play, [change], false);
  expect(undo).toEqual(before);
  expect(restoreArtificerFields(undo, [change], true)).toEqual(play);
  expect(releaseArtificerField(play, true)).toEqual(before);
  const end = releaseArtificerField({ ...play, tempHp }, false);
  expect(end.tempHp).toBe(tempHp);
  expect(end.artificer).toEqual({ classId });
  expect(restoreArtificerFields(end, [change], false)).toBe(end);
});

test("keep, existing journal, ordinary sheet replacement and suit removal create no live field entry", () => {
  const kept = settleArtificerField(before, { live: true, replaced: false });
  expect(kept).toBe(before);
  const spent = settleArtificerField(before, { live: true, replaced: true });
  const replaced = settleArtificerField(before, { live: false, replaced: true });
  expect(replaced.artificer).toEqual({ classId });
  expect(artificerFieldChange(31, 72, before, kept, 4)).toBeUndefined();
  expect(artificerFieldChange(31, 72, spent, spent, 4)).toBeUndefined();
  expect(artificerFieldChange(31, 72, before, replaced, 4)).toBeUndefined();
  expect(artificerFieldChange(31, 72, before, undefined, 4)).toBeUndefined();
});

test("rewind follows each Field transition without reclaiming a different suit or replacing a later note", () => {
  const initial: PcPlayState = { ...initialPcPlayState(), tempHp: 9, artificer: { classId, armor: "suit" } };
  const raised: PcPlayState = { ...initial, artificer: { ...initial.artificer!, field: 9, fieldOnReset: null, last: "Raised" } };
  const spent = settleArtificerField(raised, { live: true, replaced: true });
  const grant = artificerFieldChange(1, 2, initial, raised, 4)!;
  const hit = artificerFieldChange(1, 2, raised, spent, 4)!;
  const newer = { ...spent, artificer: { ...spent.artificer!, last: "Crafted" } };
  const rewound = restoreArtificerFields(newer, [hit, grant], false);
  expect(rewound.artificer).toEqual({ classId, armor: "suit", last: "Crafted" });
  expect(restoreArtificerFields(rewound, [grant, hit], true)).toEqual(newer);
  const changed = { ...newer, artificer: { ...newer.artificer, armor: "new" } };
  expect(restoreArtificerFields(changed, [hit, grant], false)).toBe(changed);
  expect(restoreArtificerFields(newer, [hit, hit], false)).toBe(newer);
});
