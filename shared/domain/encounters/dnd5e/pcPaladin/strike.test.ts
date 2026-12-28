import { describe, expect, test } from "vitest";
import type { PaladinStrike, SmiteRider } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { projectPcSheet } from "../pcSheet.js";
import { CHANNEL, HANDS, knight, plan, step, wearingAmulet } from "./fixtures.testSupport.js";
import { SMITES, smiteDice } from "./strike.js";

const hit = (sheet: PcSheet, rider?: SmiteRider): PaladinStrike => {
  const spell = sheet.calculated.spells.find(entry => entry.name === "Divine Smite")!;
  return { kind: "strike", hit: "melee", target: "Hunter", foe: "undead", critical: false, rider,
    cast: { sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "freeUse", poolId: spell.rights!.poolId! } } };
};

describe("Paladin hits and spell riders", () => {
  test("Smite scaling follows the spell, including high multiclass slots and a critical hit", () => {
    expect(Object.keys(SMITES)).toHaveLength(8);
    expect(smiteDice("Divine Smite", 9, "fiend", true).text).toBe("22d8 radiant");
    expect(smiteDice("Divine Smite", 1, "creature", false).text).toBe("2d8 radiant");
    expect(smiteDice("Banishing Smite", 7, "undead", true).text).toBe("10d10 force");
    expect(smiteDice("Searing Smite", 2, "undead", false).text).toBe("2d6 fire");
    expect(smiteDice("Thunderous Smite", 3, "undead", true).text).toBe("8d6 thunder");
    expect(smiteDice("Shining Smite", 4, "fiend", true).text).toBe("8d6 radiant");
    expect(smiteDice("Wrathful Smite", 1, "fiend", false).text).toBe("1d6 necrotic");
    expect(smiteDice("Blinding Smite", 5, "creature", false).text).toBe("5d8 radiant");
    expect(smiteDice("Staggering Smite", 5, "creature", false).text).toBe("5d6 psychic");
  });

  test("Devotion applies half cover for one turn, with separate critical dice for the strike", () => {
    const sheet = knight(15);
    const base = hit(sheet);
    expect(plan(sheet, { ...base, hit: "ranged" }).ok).toBe(false);
    const used = step(sheet, { ...base, hit: "thrown", critical: true });
    expect(used.play.paladin?.last?.lines).toContain("Hunter · 6d8 radiant (critical)");
    expect(used.play.paladin?.last?.lines).toContain("Radiant Strikes · 2d8 radiant");
    expect(used.calculated.ac.total).toBe(sheet.calculated.ac.total + 2);
    expect(used.calculated.saves.dex.total).toBe(sheet.calculated.saves.dex.derived + 2);
    expect(used.calculated.saves.cha.total).toBe(sheet.calculated.saves.cha.total);
    const next = step(used, { kind: "turn", step: "start" });
    expect(next.calculated.ac.total).toBe(sheet.calculated.ac.total);
    expect(plan(next, base).ok).toBe(false);
    expect(step(next, { ...base, hit: "unarmed", cast: undefined }).play.spent).toEqual(used.play.spent);
  });

  test("a level 1 prepared Smite works without an allowance. A different Smite never triggers a Divine Smite benefit", () => {
    const sheet = knight(1);
    const id = "wrathful" as PcSpellId;
    const source = sheet.build.spellSources[0];
    source.spells.push({ id, name: "Wrathful Smite", spellId: 101, source: "XPHB", level: 1, availability: "preparable" });
    const action: PaladinStrike = { kind: "strike", hit: "unarmed", target: "Ogre", foe: "creature", critical: false,
      cast: { sourceId: source.id, spellId: id, payment: { kind: "slot", poolId: "slot:1" } } };
    expect(plan(sheet, action).ok).toBe(false);
    const ready = projectPcSheet({ ...sheet, inventory: [], play: { ...sheet.play, preparedSpellIds: [id] } });
    expect(plan(ready, { ...action, foe: "object" }).ok).toBe(false);
    const cast = step(ready, action);
    expect(cast.play.spent["slot:1"]).toBe(1);
    expect(cast.play.paladin?.spells?.[0]).toMatchObject({ rounds: 10, detail: expect.stringContaining("Wisdom DC 13") });
    expect(step(cast, { kind: "endSpell", index: 0 }).play.paladin?.spells).toHaveLength(0);
  });

  test("Glory allocates only the rolled total, never stacks temporary HP and cannot spend a missing Channel", () => {
    const sheet = knight(3, "glory");
    const shares = [{ self: true, name: "Me", feet: 0, hp: 4 }, { self: false, name: "Thorn", feet: 30, hp: 10 }];
    const rider: SmiteRider = { kind: "inspiring", shares, rolled: 11 };
    expect(plan(sheet, hit(sheet, { ...rider, rolled: 10 })).ok).toBe(false);
    expect(plan(sheet, hit(sheet, { ...rider, shares: [shares[0], { ...shares[1], feet: 31 }] })).ok).toBe(false);
    sheet.play.tempHp = 7;
    expect(plan(sheet, hit(sheet, rider)).ok).toBe(false);
    const keep = { ...rider, shares: [{ ...shares[0], temporary: "keep" as const }, shares[1]] };
    expect(plan(sheet, hit(sheet, keep))).not.toHaveProperty("change.replacedTempHp");
    const used = step(sheet, hit(sheet, keep));
    expect(used.play.tempHp).toBe(7);
    expect(used.play.spent[CHANNEL]).toBe(1);
    const empty = step(step(sheet, { kind: "sense" }), { kind: "sense" });
    expect(plan(empty, hit(empty, keep)).ok).toBe(false);
    expect(empty.play.spent).toEqual({ [CHANNEL]: 2 });
    expect(plan(empty, hit(empty)).ok).toBe(true);
  });

  test.each([4, 7, 14])("taking %i new temporary HP replaces 7 even when equal or smaller", hp => {
    const sheet = knight(3, "glory");
    const mine = { self: true, name: "Me", feet: 0, hp, temporary: "replace" as const };
    const rest = hp < 14 ? [{ self: false, name: "Thorn", feet: 20, hp: 14 - hp }] : [];
    const rider: SmiteRider = { kind: "inspiring", shares: [mine, ...rest], rolled: 11 };
    expect(plan(sheet, hit(sheet, rider)).ok).toBe(false);
    sheet.play.tempHp = 7;
    expect(plan(sheet, hit(sheet, { ...rider, shares: [{ ...mine, self: false }, ...rest] })).ok).toBe(false);
    expect(plan(sheet, hit(sheet, rider))).toMatchObject({ ok: true, change: { replacedTempHp: true, play: { tempHp: hp } } });
    expect(sheet.play.tempHp).toBe(7);
    expect(sheet.play.spent).toEqual({});
  });

  test("Genies choose one valid rider. Djinni persists for two turns and adds typed defenses", () => {
    const pc = knight(5, "genies");
    expect(plan(pc, hit(pc, { kind: "efreeti", second: { name: "Hunter", feet: 15 }, visible: true })).ok).toBe(false);
    expect(plan(pc, hit(pc, { kind: "marid", others: [{ name: "Troll", feet: 15 }] })).ok).toBe(false);
    expect(plan(pc, hit(pc, { kind: "dao" })).ok).toBe(true);
    const escaped = step(pc, hit(pc, { kind: "djinni", feet: 30, visible: true, unoccupied: true }));
    expect(escaped.calculated.defenses.resist.map(row => row.value)).toEqual(["bludgeoning", "piercing", "slashing"]);
    expect(escaped.calculated.defenses.conditionImmune.map(row => row.value)).toContain("prone");
    expect(escaped.play.spent[CHANNEL]).toBe(1);
    const start = { kind: "turn", step: "start" } as const;
    expect(step(step(escaped, start), start).calculated.defenses.resist).toEqual([]);
  });

  test("a separate item can pay for the oath rider while the Smite still consumes its own free use", () => {
    const empty = wearingAmulet(step(step(knight(3, "genies"), { kind: "sense" }), { kind: "sense" }));
    const rider = hit(empty, { kind: "dao" });
    const devout = "item:worn:Devout";
    expect(plan(empty, rider).ok).toBe(false);
    expect(plan(empty, { ...hit(empty), devout }).ok).toBe(false);
    expect(plan(empty, { ...rider, devout: "item:another:Devout" }).ok).toBe(false);
    const used = step(empty, { ...rider, devout });
    expect(used.play.paladin?.last?.lines).not.toContain("Spent 1 Channel Divinity");
    expect(used.play.spent).toEqual({ [CHANNEL]: 2, [devout]: 1, [empty.calculated.spells[0].freeUsePoolId!]: 1 });
  });

  test("Holy can replenish from spell dice alone and keeps the Smite payment", () => {
    const pc = knight(15, "holy");
    const spent = step(pc, { kind: "hands", hp: 18, remove: [], target: { kind: "self" }, light: 1 });
    expect(plan(spent, { ...hit(spent), radiant: 25 }).ok).toBe(false);
    const cast = step(spent, { ...hit(spent), radiant: 15 });
    expect(cast.play.spent[HANDS]).toBe(3);
    expect(plan(cast, hit(cast)).ok).toBe(false);
  });
});
