import { expect, test } from "vitest";
import type { PcClassId, PcFeatureId, PcManualPoolId, PcRest, PcSheet, PcSheetCommand, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { druidFixture, use } from "./pcDruid/fixture.testSupport.js";
import { pcRangerGrants } from "./pcRanger.js";
import { favored, printed, rangerFixture, tireless } from "./pcRanger.testSupport.js";
import { pcSpellMark } from "./pcSpellGrants.js";
import { applyPcSheetCommand, previewPcSheetCommand, type PcCommandOptions } from "./pcResources.js";
import { projectPcSheet } from "./pcSheet.js";
import { validatePcSheetCommand } from "./pcSheetValidation.js";

function resolve(sheet: PcSheet) {
  return projectPcSheet({ ...sheet, inventory: [], ranger: pcRangerGrants(sheet.build, printed) });
}

function cast(sheet: PcSheet) {
  const { id, sourceId } = sheet.calculated.spells[0];
  return applyPcSheetCommand(sheet, { kind: "cast", spellId: id, sourceId,
    payment: { kind: "freeUse", poolId: favored }, expected: sheet.revisions });
}

test.each(["typed class", "PHB", "substitute", "chosen", "branch", "feat", "replaced", "sibling", "ambiguous", "detached"])(
  "Favored Enemy ignores a %s copy even with an explicit pointer to the pool", change => {
    const sheet = rangerFixture();
    const { classes, pools, spellSources } = sheet.build;
    const source = spellSources[0];
    const spell = source.spells[0];
    spell.freeUsePoolId = favored;
    expect(cast(resolve(sheet)).ok).toBe(true);
    switch (change) {
      case "typed class": classes[0].origin = { name: "Ranger", book: "XPHB" }; break;
      case "PHB": spell.source = "PHB"; spell.spellId = 12; break;
      case "substitute": spell.spellId = 17; break;
      case "chosen": classes[0].origin.applied = [pcSpellMark(spell.id, "pick", 1, "classLevel", "choice")]; break;
      case "branch": classes[0].origin.applied = [pcSpellMark(spell.id, "pick", 1, "classLevel", undefined, { groupId: "a", alternativeId: "b" })]; break;
      case "feat": source.featureId = "feat" as PcFeatureId; break;
      case "replaced": spell.id = "mine" as PcSpellId; break;
      case "sibling": source.classId = "hunter" as PcClassId; break;
      case "ambiguous": pools.push({ ...pools[0], id: "other" as PcManualPoolId }); break;
      case "detached": delete pools[0].scaling; break;
    }
    const next = resolve(sheet);
    expect(next.calculated.spells[0].freeUsePoolId).toBeUndefined();
    expect(cast(next).ok).toBe(false);
  });

test("a GM rename of the name and source leaves the printed spell eligible", () => {
  const sheet = rangerFixture();
  const spell = sheet.build.spellSources[0].spells[0];
  spell.name = "Mark of the Hunt";
  spell.source = "House";
  expect(cast(resolve(sheet))).toMatchObject({ ok: true, change: { play: { spent: { [favored]: 1 } } } });
});

test("Tireless follows the class and its award even with overlapping old classes, once per qualifying rest", () => {
  const sheet = rangerFixture(10, 8);
  const { classes, features } = sheet.build;
  const owner = classes[0];
  const sibling = "hunter" as PcClassId;
  classes.push({ ...owner, id: sibling, origin: { name: "Hunter", catalogId: 2, choices: [] } });
  sheet.play.exhaustion = 3;
  const rest = (rest: PcRest) => {
    const result = applyPcSheetCommand(resolve(sheet), { kind: "rest", rest, expected: sheet.revisions });
    if (!result.ok) throw new Error(JSON.stringify(result.issue));
    return result.change.play?.exhaustion ?? sheet.play.exhaustion;
  };
  const short = { kind: "short", completed: true } as const;
  const long = { kind: "long", completed: true } as const;
  expect(resolve(sheet).calculated.pools.find(pool => pool.id === tireless)?.capacity).toBe(1);
  owner.level = 9;
  expect(rest(short)).toBe(3);
  owner.level = 10;
  const award = features[0];
  award.source.catalogId = 77; // Same name from another printing.
  expect(rest(short)).toBe(3);
  award.source.catalogId = printed.tireless;
  delete award.source.applied;
  expect(rest(short)).toBe(3);
  award.source.applied = ["award.class:" + owner.id];
  features.push({ ...award, id: "second" as PcFeatureId, classId: sibling, source: { ...award.source, applied: ["award.class:" + sibling] } });
  expect(rest({ kind: "short", completed: false })).toBe(3);
  expect(rest({ kind: "long", completed: false })).toBe(3);
  expect(rest({ kind: "long", completed: false, completedShortRest: {} })).toBe(2);
  expect(rest(long)).toBe(2);
  sheet.build.rest = { keepExhaustion: true };
  expect(rest(long)).toBe(3);
  expect(rest(short)).toBe(2);
  sheet.play.exhaustion = 0;
  expect(rest(short)).toBe(0);
});

test("a refused mark leaves concentration intact and the last use ends it exactly once", () => {
  const sheet = rangerFixture();
  const classId = "wizard" as PcClassId;
  sheet.build.classes.push({ id: classId, origin: { name: "Wizard", applied: ["effect.wizard=wizard"] }, level: 1, hitDie: 6 });
  sheet.play.wizards = [{ classId, concentrating: true }];
  sheet.play.spent[favored] = 4;
  const before = structuredClone(sheet);
  expect(cast(resolve(sheet)).ok).toBe(false);
  expect(sheet).toEqual(before);
  sheet.play.spent[favored] = 3;
  const result = cast(resolve(sheet));
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  expect(result.change.play?.spent[favored]).toBe(4);
  expect(result.change.play?.wizards?.[0]?.concentrating).toBeUndefined();
});

test("Wild Shape still blocks a free mark without touching its payment", () => {
  const sheet = rangerFixture();
  const druid = use(druidFixture(5, "land"), { kind: "shape", form: 0 });
  sheet.build.classes.push(...druid.build.classes);
  sheet.play = druid.play;
  expect(cast(resolve(sheet))).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  expect(sheet.play.spent[favored]).toBeUndefined();
});

/** The mark's row stands in for an awarded Summon Fey, beside every kind of concentration a sheet tracks. */
function summoner(source: "XPHB" | "TCE" = "XPHB") {
  const sheet = rangerFixture(11);
  const spell = sheet.build.spellSources[0].spells[0];
  Object.assign(spell, { name: "Summon Fey", source, level: 3,
    details: { ...spell.details!, castingTime: "1 action", concentration: true } });
  sheet.play.paladin = { owner: "knight" as PcClassId, spells: [
    { name: "Consecration", detail: "Ground", rounds: 7, focus: true, saves: [12], boardLink: 4 }, { name: "Divine Favor", detail: "Weapon", rounds: 4 },
  ] };
  const pc = resolve(sheet);
  const { id, sourceId } = pc.calculated.spells[0];
  const command = { kind: "cast", spellId: id, sourceId, payment: { kind: "slot", poolId: "slot:3" }, expected: pc.revisions } as const;
  return { pc, command };
}

test.each(["XPHB", "TCE"] as const)("an awarded %s Summon Fey keeps the held concentration only for the one-minute choice", source => {
  const { pc, command } = summoner(source);
  const earned = { rangerGrant: "reinforcements" } as const;
  const paid = (request: PcSheetCommand, options: PcCommandOptions) => {
    const result = applyPcSheetCommand(pc, request, options);
    if (!result.ok) throw new Error(JSON.stringify(result.issue));
    return result.change.play!;
  };
  // The printing the server looks up still says Concentration.
  for (const options of [earned, { ...earned, paladinConcentration: true, paladinCastingTime: () => "1 action" }]) {
    const short = paid({ ...command, feyMinute: true }, options);
    expect(short.paladin).toEqual(pc.play.paladin);
    expect(short.spent).toEqual({ "slot:3": 1 });
    expect(paid(command, options).paladin?.spells?.map(row => row.name)).toEqual(["Divine Favor"]);
  }
});

test("the one-minute choice needs the server's own grant and takes no other value", () => {
  const { pc, command } = summoner();
  const short = { ...command, feyMinute: true } as const;
  expect(validatePcSheetCommand(command).ok).toBe(true);
  expect(validatePcSheetCommand(short).ok).toBe(true);
  expect(validatePcSheetCommand({ ...command, feyMinute: false }).ok).toBe(false);
  const refused = { ok: false, issue: { reason: "eligibility" } };
  expect(applyPcSheetCommand(pc, short)).toMatchObject(refused);
  expect(applyPcSheetCommand(pc, short, { rangerGrant: "wanderer" })).toMatchObject(refused);
  // A mark on the view passed in is no proof. Only a client preview reads it.
  pc.calculated.spells[0].rangerGrant = "reinforcements";
  expect(applyPcSheetCommand(pc, short)).toMatchObject(refused);
  expect(previewPcSheetCommand(pc, short).ok).toBe(true);
});
