import { describe, expect, test, vi } from "vitest";
import type { PcCastingPayment, PcFeatureId, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "../pcResources.js";
import { beasts, druidFixture } from "../pcDruid/fixture.testSupport.js";
import { SPELL_RECALL_MARK } from "../pcSpellRecall.js";
import { PC_LIMITS, projectPcSheet } from "../pcSheet.js";
import { knight, plan, step } from "./fixtures.testSupport.js";
import { checkPaladinCast, paladinCastingHint, recordPaladinSlot } from "./turn.js";

const start = { kind: "turn", step: "start" } as const;
const end = { kind: "turn", step: "end" } as const;
const slot = { kind: "slot", poolId: "slot:1" } as const;

function spells(level = 14) {
  const pc = knight(level);
  const source = pc.build.spellSources[0];
  for (const [name, castingTime] of [["Bless", "1 Action"], ["Rebuke", "1 reaction, when damaged"], ["Shield", "Reaction"],
    ["Word", "Bonus Action"], ["Light", "1 action"], ["Ritual", "10 minutes"]]) {
    source.spells.push({
      name, id: name as PcSpellId, level: name === "Light" ? 0 : 1, availability: "alwaysPrepared", ritual: name === "Ritual",
      details: { castingTime, components: "V", range: "Touch", duration: "1 min", paragraphs: [] },
    });
  }
  return step(pc, start);
}

function request(sheet: PcSheet, name: string, payment: PcCastingPayment = slot) {
  return { kind: "cast", sourceId: sheet.build.spellSources[0].id,
    spellId: name as PcSpellId, payment, expected: sheet.revisions } as const;
}

function cast(sheet: PcSheet, name: string, payment?: PcCastingPayment) {
  const result = applyPcSheetCommand(sheet, request(sheet, name, payment));
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({ ...sheet, play: result.change.play, revisions: result.revisions, inventory: sheet.inventory.items, currentHp: sheet.vitals.currentHp });
}

describe("Paladin turn tracking", () => {
  test("a new concentration spell or a long cast breaks focus while other spells leave it in place, even outside turn tracking", () => {
    const pc = step(spells(), { kind: "turn", step: "stop" });
    pc.play.paladin!.spells = [
      { name: "Aura of Vitality", detail: "", rounds: 5, focus: true },
      { name: "Divine Favor", detail: "", rounds: 4 },
    ];
    const kept = cast(pc, "Word");
    expect(kept.play.paladin?.spells).toHaveLength(2);
    const replaced = applyPcSheetCommand(kept, request(kept, "Bless"), { paladinConcentration: true });
    expect(replaced).toMatchObject({ ok: true, change: { play: { paladin: { spells: [{ name: "Divine Favor" }] } } } });
    expect(cast(pc, "Ritual", { kind: "ritual" }).play.paladin?.spells).toEqual([pc.play.paladin!.spells[1]]);
    expect(pc.play.paladin?.spells).toHaveLength(2);
  });

  test("separate damage sources queue separate Constitution saves. A dropped caster or a failed save loses focus", () => {
    const pc = spells();
    pc.play.paladin!.spells = [{ name: "Aura of Vitality", detail: "", rounds: 5, focus: true }];
    const damage = (sheet: PcSheet, amount: number) => {
      const result = applyPcSheetCommand(sheet, { kind: "damage", amount, expected: sheet.revisions });
      if (!result.ok) throw new Error(JSON.stringify(result.issue));
      return projectPcSheet({ ...sheet, play: result.change.play ?? sheet.play, inventory: [], revisions: result.revisions,
        currentHp: result.change.currentHp ?? sheet.vitals.currentHp });
    };
    pc.play.tempHp = 100;
    const fresh = projectPcSheet({ ...pc, inventory: [], currentHp: 40 });
    const harm = damage(damage(damage(fresh, 2), 27), 80);
    expect(harm.play.paladin?.spells?.[0].saves).toEqual([10, 13, 30]);
    const first = step(harm, { kind: "focusSave", total: 10 });
    expect(first.play.paladin?.spells?.[0].saves).toEqual([13, 30]);
    const lost = step(first, { kind: "focusSave", total: 12 });
    expect(lost.play.paladin?.spells).toEqual([]);
    expect(plan(lost, { kind: "focusSave", total: 30 }).ok).toBe(false);
    expect(damage(first, 31).play.paladin?.spells).toEqual([]);
    expect(pc.play.paladin?.spells?.[0].saves).toBeUndefined();
  });

  test("a slotted reaction shares this turn's expenditure, but can be taken after the turn ends", () => {
    const source = spells();
    const own = cast(source, "Bless");
    expect(own.play.paladin).toMatchObject({ slotCast: true, turn: { action: "Bless" } });
    expect(source.play.spent).toEqual({});
    expect(source.play.paladin?.turn).toEqual({});
    expect(previewPcSheetCommand(own, request(own, "Rebuke")).ok).toBe(false);
    expect(applyPcSheetCommand(own, request(own, "Rebuke")).ok).toBe(false);
    expect(paladinCastingHint(own, own.calculated.spells.find(row => row.name === "Rebuke")!)).toMatch(/slot/);
    const between = step(own, end);
    expect(between.play.paladin?.slotCast).toBeUndefined();
    expect(plan(between, end).ok).toBe(false);
    expect(applyPcSheetCommand(between, request(between, "Word")).ok).toBe(false);
    const off = cast(between, "Rebuke");
    expect(off.play.spent["slot:1"]).toBe(2);
    expect(off.play.paladin?.turn?.reaction).toBe("Rebuke");
    expect(applyPcSheetCommand(off, request(off, "Shield")).ok).toBe(false);
    expect(cast(step(off, start), "Shield").play.spent["slot:1"]).toBe(3);
  });

  test("taking a reaction on your own turn does not refresh it at the end. Other timing still works without payment", () => {
    const react = cast(spells(), "Shield");
    const cantrip = cast(react, "Light", { kind: "atWill" });
    expect(cantrip.play.paladin?.turn).toEqual({ action: "Light", reaction: "Shield" });
    expect(cantrip.play.spent).toEqual(react.play.spent);
    expect(cantrip.revisions.play).toBe(react.revisions.play + 1);
    const off = step(cantrip, end);
    expect(applyPcSheetCommand(off, request(off, "Rebuke")).ok).toBe(false);
    const next = cast(step(off, start), "Ritual", { kind: "ritual" });
    expect(next.play.paladin?.turn?.action).toBe("Ritual");
    expect(next.play.paladin?.slotCast).toBeUndefined();
    expect(applyPcSheetCommand(next, request(next, "Light", { kind: "atWill" })).ok).toBe(false);
    expect(cast(next, "Word").play.paladin?.turn?.["bonus action"]).toBe("Word");
  });

  test("a slot from the class panel and one from Cast share the limit, while free Steed uses only the action", () => {
    const before = spells();
    const steed = before.calculated.spells.find(entry => entry.name === "Find Steed")!;
    const summon = { kind: "summon", form: "Elk", type: "Fey", unoccupied: true, feet: 5,
      cast: { sourceId: steed.sourceId, spellId: steed.id, payment: { kind: "slot", poolId: "slot:2" } } } as const;
    expect(plan(cast(before, "Word"), summon).ok).toBe(false);
    const mounted = step(before, summon);
    expect(applyPcSheetCommand(mounted, request(mounted, "Word")).ok).toBe(false);
    const free = step(cast(before, "Word"), { ...summon, cast: { ...summon.cast, payment: { kind: "freeUse", poolId: steed.rights!.poolId! } } });
    expect(free.play.paladin?.turn).toEqual({ action: "Find Steed", "bonus action": "Word" });
    expect(free.play.spent["slot:2"]).toBeUndefined();
    expect(free.play.spent["slot:1"]).toBe(1);
  });

  test("a dedicated multiclass cast with only a slot marker uses the allowance only if its slot was expended", () => {
    const before = spells();
    const dedicated = { kind: "paladin", action: { kind: "sense" }, expected: before.revisions } as const;
    const paid = { change: { castSlot: slot.poolId, play: { ...before.play, spent: { [slot.poolId]: 1 } } } };
    expect(checkPaladinCast(before, dedicated, paid, {}, false)).toBeUndefined();
    recordPaladinSlot(before, paid, {});
    expect(paid.change.play.paladin?.slotCast).toBe(true);
    const after = { ...before, play: paid.change.play };
    expect(checkPaladinCast(after, dedicated, paid, {}, false)).toMatchObject({ ok: false, issue: { message: expect.stringMatching(/already spent/) } });
    expect(applyPcSheetCommand(after, request(after, "Bless")).ok).toBe(false);
    const retained = { change: { castSlot: slot.poolId, play: { ...before.play } } };
    recordPaladinSlot(before, retained, {});
    expect(retained.change.play.paladin?.slotCast).toBeUndefined();
    expect(applyPcSheetCommand({ ...before, play: retained.change.play }, request(before, "Bless")).ok).toBe(true);
    const conversion = { change: { play: { ...before.play, spent: { [slot.poolId]: 1 } } } };
    recordPaladinSlot(before, conversion, {});
    expect(conversion.change.play.paladin?.slotCast).toBeUndefined();
  });

  test("Recall rolls once after timing, armor and revision checks. A retained slot costs the action only", () => {
    const pc = spells(19);
    const name = "Boon of Spell Recall";
    pc.build.features.push({
      id: "recall" as PcFeatureId, category: "feat", name, choices: [], paragraphs: [], source: { name, applied: [SPELL_RECALL_MARK] },
    });
    const rollDie = vi.fn(() => 1);
    const options = { rollDie };
    const bless = request(pc, "Bless");
    expect(previewPcSheetCommand(pc, bless).ok).toBe(true);
    const refused = structuredClone(pc);
    refused.play.paladin!.turn = { action: "Attack" };
    expect(applyPcSheetCommand(refused, bless, options).ok).toBe(false);
    refused.play.paladin!.turn = {};
    Object.assign(refused.build.classes[0].origin, { book: "XPHB", catalogRevision: 1 });
    refused.build.training.armor = ["light armor", "medium armor"];
    refused.inventory.items = [{ rowId: "suit", name: "Plate", quantity: 1, equipped: true, rules: { category: "heavy armor" } }];
    expect(applyPcSheetCommand(refused, bless, options)).toMatchObject({ ok: false, issue: { message: expect.stringContaining("heavy armor") } });
    refused.inventory.items = [];
    refused.revisions.play = PC_LIMITS.revision;
    expect(applyPcSheetCommand(refused, request(refused, "Bless"), options).ok).toBe(false);
    expect(rollDie).not.toHaveBeenCalled();
    const paid = applyPcSheetCommand(pc, bless, options);
    if (!paid.ok) throw new Error(JSON.stringify(paid.issue));
    expect(paid.cast?.slotExpended).toBe(false);
    expect(paid.change.play?.paladin?.turn).toEqual({ action: "Bless" });
    expect(paid.change.play?.paladin?.slotCast).toBeUndefined();
    expect(paid.change.play?.spent).toEqual(pc.play.spent);
    expect(rollDie).toHaveBeenCalledExactlyOnceWith(4);
    const next = projectPcSheet({ ...pc, play: paid.change.play, revisions: paid.revisions, inventory: [] });
    expect(applyPcSheetCommand(next, request(next, "Bless"), options).ok).toBe(false);
    rollDie.mockReturnValue(4);
    const word = applyPcSheetCommand(next, request(next, "Word"), options);
    expect(word).toMatchObject({ ok: true, cast: { slotExpended: true }, change: { play: {
      spent: { "slot:1": 1 }, paladin: { slotCast: true, turn: { action: "Bless", "bonus action": "Word" } },
    } } });
    expect(rollDie).toHaveBeenCalledTimes(2);
  });

  test("dedicated Wild Companion costs one Magic action while only an expended slot bars another slotted spell", () => {
    const pc = spells(2);
    const druid = druidFixture(17);
    pc.context.capabilities.commands.push("druid");
    pc.build.classes.push(...druid.build.classes);
    pc.build.spellSources.push(...druid.build.spellSources);
    pc.build.features.push(...druid.build.features);
    pc.build.pools.push(...druid.build.pools);
    pc.play.druid = druid.play.druid;
    pc.play.paladin!.spells = [{ name: "Bless", detail: "", rounds: 10, focus: true }];
    const action = { kind: "companion", beastId: 2 } as const;
    for (const slot of [undefined, "slot:2"] as const) {
      const plan = applyPcSheetCommand(pc, { kind: "druid", action: { ...action, slot }, expected: pc.revisions }, { druidBeasts: beasts });
      if (!plan.ok) throw new Error(JSON.stringify(plan.issue));
      expect(plan.change.play?.paladin?.turn).toEqual({ action: "Druid spell" });
      expect(plan.change.play?.paladin?.spells).toEqual(pc.play.paladin?.spells);
      const next = projectPcSheet({ ...pc, play: plan.change.play, revisions: plan.revisions, inventory: [] });
      expect(applyPcSheetCommand(next, request(next, "Bless")).ok).toBe(false);
      expect(applyPcSheetCommand(next, request(next, "Word")).ok).toBe(!slot);
    }
  });

  test("a retained slot does not spend the turn's allowance", () => {
    const before = spells();
    const cast = { ...request(before, "Bless"), castLevel: 1, slotExpended: false };
    const result = { cast, change: { play: { ...before.play, paladin: { ...before.play.paladin!, turn: { action: "Bless" } } } } };
    recordPaladinSlot(before, result, {});
    expect(result.change.play.paladin.turn).toEqual({ action: "Bless" });
    expect(result.change.play.paladin.slotCast).toBeUndefined();
  });
});
