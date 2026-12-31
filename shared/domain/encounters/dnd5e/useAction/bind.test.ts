import { describe, expect, test } from "vitest";
import type { PcSheet } from "../../../../DTO/pcSheets/types.js";
import type { Spell } from "../../../dnd5e/spell.js";
import { calculatePcSheetPreview } from "../pcResources.js";
import { pcCastingFixture } from "../pcCastingFixtures.testSupport.js";
import { bindCreature, bindLaterStep, bindUse, paymentOptions } from "./bind.js";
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
});

test("what a cast takes follows its casting time, and a ritual, a longer one, an unknown one and one marked before take nothing", () => {
  const sheet = pcCastingFixture("shadow");
  const [row] = sheet.calculated.spells;
  const { casting } = paymentOptions(sheet, row)[0];
  const spends = (castingTime: string | undefined, marked?: true) => {
    row.details = castingTime === undefined ? undefined : { castingTime, range: "60 feet", components: "V", duration: "1 hour", paragraphs: [] };
    const bound = bindUse(sheet, intent(sheet, { kind: "cast", casting, marked }), null);
    if (!bound.ok) throw new Error(bound.message);
    return bound.use.spends;
  };
  expect(["1 action", "1 bonus action", "1 reaction, when you are hit", "10 minutes", undefined].map(time => spends(time))).toEqual(["action", "bonus", "reaction", null, null]);
  expect(spends("1 action", true)).toBeNull();
  const wild = pcCastingFixture("wild");
  wild.calculated.spells[0].details = { castingTime: "1 action", range: "Touch", components: "S", duration: "1 hour", paragraphs: [] };
  expect(bindUse(wild, intent(wild, { kind: "cast", casting: { kind: "ritual" } }), null)).toMatchObject({ ok: true, use: { spends: null } });
});

test("a creature's action takes what its section says, and a later step what its moment says", () => {
  const creature = (section: "action" | "bonusAction" | "reaction" | "legendary") => {
    const bound = bindCreature({ role: "creature", actions: [{ name: "Blade", description: "Text.", actionType: section }] } as never, { kind: "creatureAction", section, name: "Blade" } as never);
    return bound.ok && bound.use.spends;
  };
  expect((["action", "bonusAction", "reaction", "legendary"] as const).map(creature)).toEqual(["action", "bonus", "reaction", null]);
  const later = (moment: string) => {
    const active = { spell: { name: "Moonfire", level: 2, cast: { steps: [{ when: [moment], targets: { who: "self" }, test: null, results: [] }] } }, castLevel: 2, level: 2, characterLevel: 5, modifier: 3 };
    const bound = bindLaterStep({ source: 1, active } as never, { actor, payment: { kind: "none" }, source: { kind: "laterStep", moment } } as never);
    return bound.ok && bound.use.spends;
  };
  expect(["action", "bonusAction", "reaction", "enters"].map(later)).toEqual(["action", "bonus", "reaction", null]);
});
