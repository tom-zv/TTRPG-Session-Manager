import { describe, expect, test } from "vitest";
import type { PcSheet } from "../../../../DTO/pcSheets/types.js";
import type { Spell } from "../../../dnd5e/spell.js";
import { calculatePcSheetPreview } from "../pcResources.js";
import { pcCastingFixture } from "../pcCastingFixtures.testSupport.js";
import { bindUse, paymentOptions } from "./bind.js";
import type { UseIntent } from "./types.js";

const actor = { instanceId: 1, templateId: 7 };
const intent = (sheet: PcSheet, payment: UseIntent["payment"], patch: Partial<UseIntent> = {}): UseIntent => {
  const [{ sourceId, id }] = sheet.calculated.spells;
  return { runId: "11111111-1111-4111-8111-111111111111", actor, source: { kind: "spell", sourceId, entryId: id, spell: null }, payment,
    rows: [], totals: [], effect: null, added: [], ...patch };
};
/** The same sheet with every counter used up. */
function emptied(sheet: PcSheet): PcSheet {
  const spent = Object.fromEntries(sheet.calculated.pools.map(pool => [pool.id, pool.capacity]));
  const next = { ...sheet, play: { ...sheet.play, spent } };
  return { ...next, calculated: calculatePcSheetPreview(next) };
}

describe("a cast that was marked before", () => {
  // Three points at once, and a slot together with the grant's own use.
  test.each([["shadow", "resource"], ["fates", "slot"]] as const)("is rehearsed with its whole cost when nothing is left: %s", (key, kind) => {
    const sheet = emptied(pcCastingFixture(key));
    expect(sheet.calculated.pools.every(pool => pool.current === 0)).toBe(true);
    const option = paymentOptions(sheet, sheet.calculated.spells[0]).find(({ casting }) => casting.kind === kind);
    if (!option) throw new Error("Missing payment");
    expect(option.available).toBe(false);
    const payment = { kind: "cast", casting: option.casting } as const;
    expect(bindUse(sheet, intent(sheet, payment), null).ok).toBe(false);
    const before = structuredClone(sheet);
    // It takes nothing, and the rehearsal leaves the sheet as it was.
    expect(bindUse(sheet, intent(sheet, { ...payment, marked: true }), null)).toMatchObject({ ok: true, use: { command: null, castLevel: 2 } });
    expect(sheet).toEqual(before);
  });

  test("still has to be a way to cast it", () => {
    const sheet = pcCastingFixture("shadow");
    expect(bindUse(sheet, intent(sheet, { kind: "cast", casting: { kind: "atWill" }, marked: true }), null).ok).toBe(false);
  });
});

test("the spell and its slot say whether it takes concentration, not the part a target gets", () => {
  const sheet = pcCastingFixture("shadow");
  const [row] = sheet.calculated.spells;
  row.spellId = 9;
  const spell = { id: 9, revision: 1, name: row.name, source: "XPHB", level: 2, concentration: true, cast: { steps: [], effect: { duration: { kind: "manual" },
    variants: [{ key: "caught", name: "Caught", rules: { concentration: false } }] } } } as unknown as Spell;
  const concentrates = (payment: UseIntent["payment"]) => {
    const use = intent(sheet, payment, { effect: { kind: "spell", variant: "caught" } });
    const bound = bindUse(sheet, { ...use, source: { ...use.source, spell: { id: 9, revision: 1 } } as UseIntent["source"] }, spell);
    if (!bound.ok) throw new Error(bound.message);
    return bound.use.concentration;
  };
  expect(concentrates({ kind: "cast", casting: paymentOptions(sheet, row)[0].casting })).toBe(true);
  // A later part of an earlier cast starts nothing.
  expect(concentrates({ kind: "continues", castLevel: 2 })).toBe(false);
});
