import { describe, expect, test } from "vitest";
import type { HealingCast, SpellRecipient } from "shared/DTO/pcSheets/paladin.js";
import type { PcClassId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { cast as druidCast, druidFixture, id, plan as druidPlan, run, src, use } from "../pcDruid/fixture.testSupport.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "../pcResources.js";
import { projectPcSheet } from "../pcSheet.js";
import { CHANNEL, healer, inscribed, knight, plan, step } from "./fixtures.testSupport.js";
import { HEALING_SPELLS, type HealingSpell } from "./healingSpells.js";

const myself: SpellRecipient = { target: { kind: "self" }, rolled: 9 };
const turn = { kind: "turn", step: "start" } as const;
const prayer = "Prayer of Healing";
const cast = (pc: PcSheet, name: HealingSpell, targets = [myself], rank: number = HEALING_SPELLS[name].level): Extract<HealingCast, { kind: "spellHeal" }> => ({
  kind: "spellHeal", targets, confirmed: true, cast: { sourceId: pc.build.spellSources[0].id, spellId: name as PcSpellId,
    payment: { kind: "slot", poolId: `slot:${rank}` } },
});

function hurtSteed(pc: PcSheet) {
  const spell = pc.calculated.spells.find(row => row.name === "Find Steed")!;
  const steed = step(pc, { kind: "summon", cast: { spellId: spell.id, sourceId: spell.sourceId, payment: { kind: "freeUse", poolId: spell.rights!.poolId! } },
    form: "Mare", type: "Celestial", feet: 5, unoccupied: true });
  return step(steed, { kind: "steedHp", amount: 12, change: "damage" });
}

describe("Paladin healing spells", () => {
  test("the paid slot sets the dice. A mounted steed receives actual healing after the cap, with no second charge", () => {
    const hurt = hurtSteed(healer());
    const mounted = step(hurt, { kind: "mount", riding: true, feet: 5 });
    const wounded = projectPcSheet({ ...mounted, inventory: [], currentHp: 54 });
    const high = [{ ...myself, rolled: 32 }];
    expect(plan(wounded, cast(wounded, "Cure Wounds", high)).ok).toBe(false);
    const healed = step(wounded, cast(wounded, "Cure Wounds", high, 2));
    expect(healed.vitals.currentHp).toBe(60);
    expect(healed.play.paladin?.steed?.hp).toBe(19);
    expect(healed.play.spent["slot:2"]).toBe(1);
    const touch = cast(healed, "Cure Wounds", [{ target: { kind: "steed", feet: 5 }, rolled: 3 }]);
    expect(step(healed, touch).play.paladin?.steed?.hp).toBe(25);
    expect(plan(healed, { ...touch, targets: [{ target: { kind: "steed", feet: 10 }, rolled: 3 }] }).ok).toBe(false);
  });

  test("Wild Shape allows the same Moon Cure Wounds with or without Life Bond and still rejects the ordinary copy", () => {
    function mixed(circle: "moon" | "land") {
      const pc = knight(5);
      const druid = druidFixture(3, circle);
      for (const spell of druid.build.spellSources[0].spells) {
        if (spell.name === "Cure Wounds") Object.assign(spell, { source: "XPHB", spellId: 75 });
      }
      return projectPcSheet({
        entity: druid.entity, currentHp: 24, play: druid.play, inventory: [],
        context: { ...pc.context, capabilities: { ...pc.context.capabilities, commands: [...pc.context.capabilities.commands, "druid"] } },
        build: { ...pc.build, classes: [...pc.build.classes, ...druid.build.classes], pools: [...pc.build.pools, ...druid.build.pools],
          spellSources: [...pc.build.spellSources, ...druid.build.spellSources] },
      });
    }
    const pc = mixed("moon");
    const shift = (sheet: PcSheet) => use(sheet, { kind: "shape", form: 0 });
    const alone = shift(pc);
    expect(run(alone, druidCast("circle")).play.spent["slot:1"]).toBe(1);
    expect(druidPlan(alone, druidCast("own")).ok).toBe(false);
    const rider = hurtSteed(pc);
    const bonded = shift(rider);
    const action = (key: string): HealingCast => ({ kind: "spellHeal", near: true, targets: [myself],
      cast: { sourceId: src, spellId: id(key), payment: { kind: "slot", poolId: "slot:1" } } });
    for (const copy of ["own", "circle"]) {
      expect(druidPlan(pc, druidCast(copy)).ok).toBe(true);
      expect(plan(rider, action(copy)).ok).toBe(true);
    }
    expect(previewPcSheetCommand(bonded, { kind: "paladin", action: action("circle"), expected: bonded.revisions }).ok).toBe(true);
    const healed = step(bonded, action("circle"));
    expect(healed.play.spent["slot:1"]).toBe(1);
    expect(healed.vitals.currentHp).toBe(37);
    expect(healed.play.paladin?.steed?.hp).toBe(25);
    expect(healed.play.druid?.shape?.form).toBe(0);
    expect(plan(bonded, action("own")).ok).toBe(false);
    expect(plan(shift(hurtSteed(mixed("land"))), action("circle")).ok).toBe(false);
    const druid = bonded.play.druid!;
    const guardian = { ...druid, shape: { ...druid.shape!, form: "guardian" as const } };
    expect(plan({ ...bonded, play: { ...bonded.play, druid: guardian } }, action("circle")).ok).toBe(false);
  });

  test("Mass Healing Word checks every target, applies each Lightbringer die in range and halves only actual healing to others", () => {
    const pc = step(healer(true), { kind: "beacon", ally: { name: "Orr", feet: 40 } });
    const ally = (name: string, feet: number): SpellRecipient => ({ target: { kind: "other", feet, name, missing: 7, bloodied: true }, rolled: 8 });
    const targets = [{ ...myself, rolled: 8, light: 2 }, { ...ally("Eris", 30), light: 5 }, ally("Orr", 31)];
    const action = cast(pc, "Mass Healing Word", targets);
    expect(plan(pc, { ...action, confirmed: false }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [...targets, ally("Zed", 61)] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [...targets, ally("eris", 31)] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [ally("Eris", 30)] }).ok).toBe(false);
    const healed = step(step(pc, turn), action);
    expect(healed.vitals.currentHp).toBe(37);
    expect(healed.play.paladin?.last?.lines.filter(row => row.startsWith("Beacon"))).toEqual([
      "Beacon · Orr regains 6 HP", "Beacon · Orr regains 3 HP",
    ]);
    expect(healed.play.paladin?.turn?.["bonus action"]).toBe("Mass Healing Word");
    expect(healed.play.spent["slot:3"]).toBe(1);
  });

  test("Mass Cure Wounds checks the visible center and the 30-foot sphere separately", () => {
    const pc = healer();
    const other = (feet: number): SpellRecipient => ({ target: { kind: "other", name: "Scout", bloodied: false, feet }, rolled: 30 });
    const action = { ...cast(pc, "Mass Cure Wounds", [other(90)]), center: 60 };
    expect(plan(pc, action).ok).toBe(true);
    expect(plan(pc, { ...action, center: 61 }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [other(91)] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [myself] }).ok).toBe(false);
    expect(plan(pc, { ...action, targets: [myself], center: 30, confirmed: false }).ok).toBe(false);
  });

  test("Prayer ends Vampiric Blood before using the permanent ceiling for healing, Life Bond and Hit Dice", () => {
    const pc = inscribed("Blood", 5);
    const classId = "cleric" as PcClassId;
    const sourceId = "wisdom" as PcSpellSourceId;
    const origin = { name: "Cleric", choices: [] };
    pc.build.classes.push({ id: classId, origin, level: 3, hitDie: 8, spellcasting: "full" });
    pc.build.spellSources.push({ id: sourceId, classId, origin, ability: "wis",
      spells: [{ id: prayer as PcSpellId, name: prayer, source: "XPHB", spellId: 83, level: 2, availability: "alwaysPrepared" }] });
    const rider = hurtSteed(projectPcSheet({ ...pc, entity: { ...pc.entity, hp: 40 }, inventory: [], currentHp: 40 }));
    const blood = rider.calculated.spells.find(spell => spell.name === "Vampiric Blood")!;
    const active = step(rider, { kind: "ebonSpell", targets: [], placed: true,
      cast: { sourceId: blood.sourceId, spellId: blood.id, payment: { kind: "slot", poolId: "slot:1" } } });
    expect(active.vitals).toMatchObject({ currentHp: 40, maxHp: 50 });
    const die = active.calculated.pools.find(row => row.kind === "hitDie")!;
    const prayerCast = cast(active, prayer, [{ ...myself, rolled: 2 }]);
    const action = { ...prayerCast, near: true, cast: { ...prayerCast.cast, sourceId } };
    const withDie = { ...action, prayer: { kind: "short", completed: true, hitDice: [{ poolId: die.id, roll: 5 }] } } satisfies HealingCast;
    expect(plan(active, withDie).ok).toBe(false);
    const healed = step(active, action);
    expect(healed.play.paladin?.steed?.hp).toBe(13);
    expect(healed.play.spent[die.id]).toBeUndefined();
    expect(healed.vitals).toMatchObject({ currentHp: 40, maxHp: 40 });
    const hurt = projectPcSheet({ ...active, inventory: [], currentHp: 33 });
    const restored = step(hurt, withDie);
    expect(restored.vitals).toMatchObject({ currentHp: 40, maxHp: 40 });
    expect(restored.play.spent[die.id]).toBe(1);
    expect(restored.play.paladin?.steed?.hp).toBe(15);
    expect(restored.play.paladin?.last?.lines.join(" ")).toContain("Hit Dice · +5 HP");
  });

  test("Prayer grants a real Short Rest once per Long Rest, pays separately, and never carries a one-minute Beacon through the casting", () => {
    const pc = step(healer(true), { kind: "beacon", ally: { name: "Orr", feet: 40 } });
    const die = pc.calculated.pools.find(row => row.kind === "hitDie")!;
    const action = { ...cast(pc, prayer, [{ ...myself, light: 2 }]),
      prayer: { kind: "short", completed: true, hitDice: [{ poolId: die.id, roll: 5 }] } } satisfies HealingCast;
    expect(plan(pc, { ...action, confirmed: false }).ok).toBe(false);
    const rested = step(pc, action);
    expect(rested.vitals.currentHp).toBe(42);
    expect(rested.play.spent[die.id]).toBe(1);
    expect(rested.play.spent[CHANNEL]).toBeUndefined();
    expect(rested.play.spent["slot:2"]).toBe(1);
    expect(rested.play.paladin?.effects?.beacon).toBeUndefined();
    expect(rested.play.paladin?.last?.lines.join(" ")).not.toMatch(/Beacon/);
    const retry = cast(rested, prayer);
    expect(plan(rested, retry).ok).toBe(false);
    const doRest = (kind: "short" | "long") => applyPcSheetCommand(rested, { kind: "rest", expected: rested.revisions, rest: { kind, completed: true } });
    expect(doRest("short")).toMatchObject({ ok: true, change: { play: { paladin: { prayerUsed: true } } } });
    const long = doRest("long");
    if (!long.ok) throw new Error("Expected Long Rest.");
    expect(long.change.play?.paladin?.prayerUsed).toBeUndefined();
    expect(plan({ ...rested, play: long.change.play! }, retry).ok).toBe(true);
  });

  test("Aura of Vitality charges only on creation. Each following start allows one heal without another casting bonus", () => {
    const pc = healer(true);
    const spell = cast(pc, "Aura of Vitality", [{ ...myself, rolled: 2, light: 1 }]);
    const initial = step(pc, spell);
    expect(initial.vitals.currentHp).toBe(27);
    const pulse = { kind: "vitality", recipient: myself } as const;
    expect(plan(initial, pulse).ok).toBe(false);
    const next = step(initial, turn);
    expect(plan(next, { ...pulse, recipient: { ...myself, light: 2 } }).ok).toBe(false);
    const used = step(next, pulse);
    expect(used.vitals.currentHp).toBe(36);
    expect(used.play.spent).toEqual(initial.play.spent);
    expect(used.play.paladin?.turn).toEqual({});
    expect(plan(used, pulse).ok).toBe(false);
    let final = used;
    for (let i = 0; i < 9; i++) final = step(final, turn);
    expect(plan(final, pulse).ok).toBe(false);
  });
});
