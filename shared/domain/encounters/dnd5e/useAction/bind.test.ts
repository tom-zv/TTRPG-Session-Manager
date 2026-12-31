import { describe, expect, test } from "vitest";
import type { PcFeatureId, PcManualPoolId, PcSheet } from "../../../../DTO/pcSheets/types.js";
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
    expect(bindUse(sheet, intent(sheet, payment), {}).ok).toBe(false);
    const before = structuredClone(sheet);
    // It takes nothing, and the rehearsal leaves the sheet as it was.
    expect(bindUse(sheet, intent(sheet, { ...payment, marked: true }), {})).toMatchObject({ ok: true, use: { command: null, castLevel: 2 } });
    expect(sheet).toEqual(before);
  });

  test("still has to be a way to cast it", () => {
    const sheet = pcCastingFixture("shadow");
    expect(bindUse(sheet, intent(sheet, { kind: "cast", casting: { kind: "atWill" }, marked: true }), {}).ok).toBe(false);
  });
});

test("the spell and its slot say whether it takes concentration, not the part a target gets", () => {
  const sheet = pcCastingFixture("shadow");
  const [row] = sheet.calculated.spells;
  row.spellId = 9;
  const spell = { id: 9, revision: 1, name: row.name, source: "XPHB", level: 2, concentration: true, cast: { steps: [], effect: { duration: { kind: "manual" },
    variants: [{ key: "caught", name: "Caught", rules: { concentration: false } }] } } } as unknown as Spell;
  const concentrates = (payment: UseIntent["payment"]) => {
    const use = intent(sheet, payment, { effect: { kind: "own", variant: "caught" } });
    const bound = bindUse(sheet, { ...use, source: { ...use.source, spell: { id: 9, revision: 1 } } as UseIntent["source"] }, { spell });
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
    const bound = bindUse(sheet, intent(sheet, { kind: "cast", casting, marked }), {});
    if (!bound.ok) throw new Error(bound.message);
    return bound.use.spends;
  };
  expect(["1 action", "1 bonus action", "1 reaction, when you are hit", "10 minutes", undefined].map(time => spends(time))).toEqual(["action", "bonus", "reaction", null, null]);
  expect(spends("1 action", true)).toBeNull();
  const wild = pcCastingFixture("wild");
  wild.calculated.spells[0].details = { castingTime: "1 action", range: "Touch", components: "S", duration: "1 hour", paragraphs: [] };
  expect(bindUse(wild, intent(wild, { kind: "cast", casting: { kind: "ritual" } }), {})).toMatchObject({ ok: true, use: { spends: null } });
});

test("a creature's action takes what its section says, and a later step what its moment says", () => {
  const creature = (section: "action" | "bonusAction" | "reaction" | "legendary") => {
    const bound = bindCreature({ role: "creature", actions: [{ name: "Blade", description: "Text.", actionType: section }] } as never, { kind: "creatureAction", section, name: "Blade" } as never);
    return bound.ok && bound.use.spends;
  };
  expect((["action", "bonusAction", "reaction", "legendary"] as const).map(creature)).toEqual(["action", "bonus", "reaction", null]);
  const later = (moment: string) => {
    const active = { owner: { kind: "spell", name: "Moonfire" }, rules: { steps: [{ when: [moment], targets: { who: "self" }, test: null, results: [] }] }, castLevel: 2, level: 2, characterLevel: 5, modifier: 3 };
    const bound = bindLaterStep({ source: 1, active } as never, { actor, payment: { kind: "none" }, source: { kind: "laterStep", moment } } as never);
    return bound.ok && bound.use.spends;
  };
  expect(["action", "bonusAction", "reaction", "enters"].map(later)).toEqual(["action", "bonus", "reaction", null]);
});

test("a counter without a limit pays any price, one with a limit no more than it has, and the use takes what its own timing says", () => {
  const priced = (unlimitedFrom?: number, timing?: "bonus action", marked?: true) => {
    const sheet = pcCastingFixture("shadow"), { build } = sheet, [{ id: classId }] = build.classes;
    sheet.context.capabilities.commands.push("spendPool");
    build.pools.push({ id: "runes" as PcManualPoolId, label: "Runes", resourceKey: "runes", capacity: 1, source: { name: "Rune Burst" }, recovery: [],
      scaling: { kind: "table", by: "classLevel", classId, table: [1], ...(unlimitedFrom && { unlimitedFrom }) } });
    build.features.push({ id: "burst" as PcFeatureId, name: "Rune Burst", category: "class", classId, source: { name: "Rune Burst", catalogId: 7 }, choices: [], paragraphs: [], poolIds: ["runes" as PcManualPoolId] });
    const next = { ...sheet, calculated: calculatePcSheetPreview(sheet) };
    return bindUse(next, intent(next, { kind: "pool", poolId: "runes" as PcManualPoolId, marked }, { source: { kind: "feature", featureId: "burst" as PcFeatureId, use: "burst", option: { id: 7, revision: 1 } } }),
      { options: [{ id: 7, revision: 1, uses: [{ key: "burst", name: "Burst", timing, steps: [], cost: { pool: "runes", amount: 2 } }] }] });
  };
  expect(priced(5)).toMatchObject({ ok: true, use: { command: { kind: "spendPool", amount: 2 }, spends: null } });
  expect(priced(5, "bonus action")).toMatchObject({ ok: true, use: { spends: "bonus" } });
  expect(priced(5, "bonus action", true)).toMatchObject({ ok: true, use: { command: null, spends: null } });
  expect(priced()).toMatchObject({ ok: false, message: expect.stringContaining("takes 2 of Runes") as string });
});
