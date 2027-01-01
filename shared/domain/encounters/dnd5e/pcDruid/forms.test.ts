import { describe, expect, test } from "vitest";
import type { PcAttackId, PcCondition, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import { spellAttackId } from "../pcHits.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "../pcResources.js";
import { projectPcSheet, reconcilePcPlayState } from "../pcSheet.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { bindUse } from "../useAction/bind.js";
import { hitsOfUse } from "../useAction/hits.js";
import { carriedUses } from "../useAction/itemUses.js";
import { beast, beasts, cast, druidAction, druidFixture, plan, pool, rest, run, use, ws } from "./fixture.testSupport.js";

const shift = druidAction({ kind: "shape", form: 0 });

describe("Wild Shape", () => {
  test("a saved Moon form borrows the body and better bonuses, never the Beast’s HP, mind or proficiency bonus", () => {
    const own = druidFixture(6, "moon", { hp: 32 });
    const shaped = run(own, shift);
    const { calculated: view } = shaped;
    expect(view.size).toBe("medium");
    expect(view.speeds).toEqual({ walk: 40 });
    expect(view.druidForm?.senses).toEqual(["Blindsight 10 ft."]);
    expect(view.defenses.resist.map(entry => entry.value)).toEqual(["cold"]);
    expect(view.abilities).toMatchObject({ str: { score: 14 }, con: { score: 13 }, wis: { score: 18 } });
    expect(view.ac.total).toEqual(17);
    expect(view.skills).toMatchObject({ stealth: { total: 9 }, perception: { total: 7 }, nature: { total: 4 } });
    expect(view.passivePerception.total).toEqual(17);
    expect(view.saves).toMatchObject({ dex: { total: 6 }, con: { total: 5 }, wis: { total: 7 } });
    expect(pool(shaped, ws).current).toBe(2);
    expect(shaped.vitals).toMatchObject({ fullHp: 42, currentHp: 32, tempHp: 18 });
    const reverted = use(run(shaped, { kind: "damage", amount: 10 }), { kind: "leave" });
    expect(reverted.calculated.abilities).toEqual(own.calculated.abilities);
    expect(reverted.calculated.ac).toEqual(own.calculated.ac);
    expect(reverted.vitals).toMatchObject({ currentHp: 32, tempHp: 8 });
    expect(reverted.entity).toEqual(own.entity);
  });

  test("temporary HP can be kept, and running out does not end the form until incapacitation", () => {
    const own = druidFixture(3, "stars", { play: { tempHp: 8 } });
    const shaped = use(own, { kind: "shape", form: 0, keepTemp: true });
    const hurt = run(shaped, { kind: "damage", amount: 10 });
    expect(hurt.vitals).toMatchObject({ currentHp: 40, tempHp: 0 });
    expect(hurt.calculated.druidForm).toBeDefined();
    expect(run(hurt, { kind: "setHp", hp: 0 }).calculated.druidForm).toBeUndefined();
    const stunned = run(hurt, { kind: "setConditions", conditions: [{ id: "stun" as PcCondition["id"], name: "Stunned" }] });
    expect(stunned.calculated.druidForm).toBeUndefined();
    expect(plan(stunned, shift).ok).toBe(false);
  });

  test("CR, flight, a visible source, DM approval, level loss and the once-per-rest replacement all apply to the same saved list", () => {
    const moon = druidFixture(6);
    expect(plan(moon, druidAction({ kind: "learn", beastId: 3 })).ok).toBe(false);
    expect(plan(moon, druidAction({ kind: "learn", beastId: 2 })).ok).toBe(false);
    expect(plan(moon, druidAction({ kind: "learn", beastId: 99, dmApproved: true })).ok).toBe(false);
    const learned = use(moon, { kind: "learn", beastId: 3, dmApproved: true });
    expect(plan(learned, druidAction({ kind: "learn", beastId: 4, replace: 0 })).ok).toBe(false);
    const changed = use(run(learned, rest("long")), { kind: "learn", beastId: 4, replace: 0 });
    expect(changed.play.druid?.known.map(row => row.name)).toEqual(["Rat", "Oar"]);
    expect(plan(changed, druidAction({ kind: "learn", beastId: 1, replace: 1 })).ok).toBe(false);
    const lower = druidFixture(5).build;
    const down = reconcilePcPlayState(lower, use(changed, { kind: "shape", form: 1 }).play);
    expect(down.druid?.known.map(row => row.name)).toEqual(["Rat"]);
    expect(down.druid?.shape).toBeUndefined();
    expect(plan(druidFixture(8, "stars"), druidAction({ kind: "learn", beastId: 2 })).ok).toBe(true);
    expect(plan(druidFixture(8, "stars"), druidAction({ kind: "learn", beastId: 3, dmApproved: true })).ok).toBe(false);
    expect(plan(druidFixture(2, "stars", { known: Array(4).fill(beast) }), druidAction({ kind: "learn", beastId: 4 })).ok).toBe(false);
  });

  test("only the exact Moon spell copy can use a slot until Beast Spells permits a spell without priced or consumed components", () => {
    const shaped = run(druidFixture(7), shift);
    expect(pool(run(shaped, cast("circle")), "slot:1").current).toBe(3);
    expect(plan(shaped, cast("own")).ok).toBe(false);
    expect(plan(run(druidFixture(17, "land"), shift), cast("circle")).ok).toBe(false);
    const senior = run(druidFixture(18, "land"), shift);
    expect(plan(senior, cast("own")).ok).toBe(true);
    expect(plan(senior, cast("costly")).ok).toBe(false);
    expect(plan(shaped, cast("familiar")).ok).toBe(false);
    const redacted = { ...shaped, build: { ...shaped.build, classes: shaped.build.classes.map(entry => ({
      ...entry, subclass: { ...entry.subclass!, applied: ["effect.druid=moon"] },
    })) } };
    const command = { ...cast("circle"), expected: shaped.revisions };
    expect(previewPcSheetCommand(redacted, command).ok).toBe(true);
    expect(applyPcSheetCommand(redacted, command).ok).toBe(false);
  });

  test("a familiar may fly at level 2, costs one of two currencies, and disappears at zero HP or the next Long Rest", () => {
    const ready = druidFixture(2);
    expect(plan(ready, druidAction({ kind: "companion", beastId: 1 })).ok).toBe(false);
    const companion = use(ready, { kind: "companion", beastId: 2, slot: "slot:1" });
    expect(pool(companion, ws).current).toBe(2);
    expect(pool(companion, "slot:1").current).toBe(pool(ready, "slot:1").current - 1);
    const replaced = use(companion, { kind: "companion", beastId: 4 });
    expect(replaced.play.druid?.familiar?.beast.name).toBe("Rat");
    expect(pool(replaced, ws).current).toBe(1);
    expect(use(replaced, { kind: "companionHp", hp: 0 }).play.druid?.familiar).toBeUndefined();
    const resting = run(use(replaced, { kind: "dismiss" }), rest("short"));
    expect(resting.play.druid?.familiar?.dismissed).toBe(true);
    expect(run(resting, rest("long")).play.druid?.familiar).toBeUndefined();
  });

  test("reject untrusted stats, malformed commands, stale costs and a synthetic name without the accepted grant", () => {
    const ready = druidFixture();
    const command: PcSheetCommand = { kind: "druid", action: { kind: "learn", beastId: 2 }, expected: { build: 0, play: 0 } };
    expect(validatePcSheetCommand(command).ok).toBe(true);
    expect(validatePcSheetCommand({ ...command, action: { ...command.action, beast } }).ok).toBe(false);
    expect(validatePcSheetCommand({ ...command, action: { kind: "shape", form: -1 } }).ok).toBe(false);
    expect(applyPcSheetCommand(run(ready, shift), command, { druidBeasts: beasts })).toMatchObject({ ok: false, issue: { reason: "stale" } });
    const typed = projectPcSheet({ entity: ready.entity, context: ready.context, build: { ...ready.build, pools: [], classes: [
      { ...ready.build.classes[0], origin: { name: "Druid" } },
    ] } });
    expect(applyPcSheetCommand(typed, command, { druidBeasts: beasts }).ok).toBe(false);
  });
});
test("merged gear stops working, approved worn gear applies once, and dropped gear waits until collected", () => {
  const ready = druidFixture(8);
  const sheet = projectPcSheet({
    ...ready, inventory: ["ring", "cloak"].map(rowId => ({ name: rowId, rowId, equipped: true, quantity: 1,
      rules: { effects: [{ kind: "add", to: "ac", amount: 1 }] } })),
    build: { ...ready.build, armor: { manual: null, options: [] } },
  });
  expect(sheet.calculated.ac.total).toBe(13);
  expect(run(sheet, shift).calculated.ac.total).toBe(17);
  const shifted = use(sheet, { kind: "shape", form: 0, worn: ["ring"], drop: ["cloak"] });
  expect(shifted.calculated.ac.total).toBe(18);
  const left = use(shifted, { kind: "leave" });
  expect(left.calculated.ac.total).toBe(12);
  expect(use(left, { kind: "recoverGear" }).calculated.ac.total).toBe(13);
  expect(plan(sheet, druidAction({ kind: "shape", form: 0, worn: ["ring"], drop: ["ring"] })).ok).toBe(false);
});

test("what was dropped or has merged into the form offers no use, also for a form that was open before", () => {
  const ready = druidFixture(8), record = { id: 3, revision: 1 };
  const sheet = projectPcSheet({ ...ready, inventory: ["ring", "cloak"].map(rowId => ({ name: rowId, rowId, equipped: true, quantity: 1, rules: { record, uses: [{ key: "glow", name: "Glow", steps: [] }] } })) });
  const offered = (of: typeof sheet) => carriedUses(of).map(({ row }) => row.rowId);
  const open = (of: typeof sheet, rowId: string) => bindUse(of, { runId: "", actor: { instanceId: 1, templateId: 1 }, source: { kind: "item", rowId: rowId as never, use: "glow", item: record }, payment: { kind: "none" }, rows: [], totals: [], added: [], effect: null }, {}).ok;
  expect([offered(sheet), open(sheet, "cloak")]).toEqual([["ring", "cloak"], true]);
  const shifted = use(sheet, { kind: "shape", form: 0, worn: ["ring"], drop: ["cloak"] });
  expect([offered(shifted), open(shifted, "ring"), open(shifted, "cloak")]).toEqual([["ring"], true, false]);
  expect(offered(run(sheet, shift))).toEqual([]);
});

test("a Warcraft Druid can pay with a prepared shape spell, while another circle cannot", () => {
  const ready = druidFixture(15, "moon", { warcraft: true });
  const spell = ready.calculated.spells.find(row => row.name === "Feral Prowl")!;
  const bear = use(ready, { kind: "shape", form: "bear", spell: { spellId: spell.id, slot: "slot:2" } });
  expect(bear.calculated).toMatchObject({ abilities: { str: { score: 18 }, dex: { score: 18 }, con: { score: 14 } }, ac: { total: 19 } });
  expect(pool(bear, ws).spent).toBe(0);
  expect(pool(bear, "slot:2").spent).toBe(1);
  expect(plan(druidFixture(15), druidAction({ kind: "shape", form: "bear" })).ok).toBe(false);
  expect(plan(druidFixture(15, "stars", { warcraft: true }), druidAction({ kind: "shape", form: "cat" })).ok).toBe(false);
});

test("Potent Spellcasting is one reason for each cantrip of the class, on the sheet's attack and in a use alike", () => {
  const plain = druidFixture(8, "moon", { potent: true }), [source] = plain.build.spellSources, wisp = source.spells.find(spell => spell.name === "Starry Wisp")!;
  const attacks: PcSheet["build"]["attacks"] = [{ id: "wisp" as PcAttackId, name: "Starry Wisp", timing: "action", roll: { kind: "spell", sourceId: source.id, spellId: wisp.id, roll: "attack" },
    damage: [{ dice: { count: 1, sides: 8, cantripScaling: "dice" }, type: "radiant" }] }];
  const sheet = projectPcSheet({ ...plain, build: { ...plain.build, attacks }, currentHp: plain.vitals.currentHp, inventory: [] });
  const step: UseStep = { targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "ranged" }, results: [{ on: "landed", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 1, sides: 8 } } }] };
  const both = ({ calculated: { attacks: [attack], hits } }: PcSheet, spell = wisp.id) => [attack.damageValues[0].expression,
    hitsOfUse(step, { reasons: hits, number: () => 0, abilities: ["wis"], isSpell: true, id: spellAttackId(source.id, spell) }, { deals: [{ result: 0, type: "radiant" }] }).damage.counts.map(({ source, amount }) => [source, amount])];
  const potent = [["Potent Spellcasting", 4]];
  expect(both(sheet)).toEqual(["2d8+4", potent]);
  expect(both(sheet, source.spells.find(spell => spell.name === "Cure Wounds")!.id)[1]).toEqual([]);
  // A Beast keeps the feature.
  expect(both(run(sheet, shift))).toEqual(["2d8+4", potent]);
});

test("a retained trait is named and only the better swim speed counts", () => {
  const feature = druidFixture(8).build.features[0];
  const shape = (distance: number) => {
    const mark = "trait." + JSON.stringify({ kind: "speed", mode: "swim", distance, branch: { groupId: "gift", alternativeId: "fins" } });
    const fins = { ...feature, name: "Fins", source: { name: "Fins", applied: [mark] } };
    return use(druidFixture(8, "sea", { build: { features: [fins] } }), { kind: "shape", form: 0 }).calculated.speedCard!.counts.map(line => line.source);
  };
  expect(shape(50)).toContain("Fins");
  expect(shape(50)).not.toContain("Circle of the Sea");
  expect(shape(20)).not.toContain("Fins");
  expect(shape(20)).toContain("Circle of the Sea");
});
