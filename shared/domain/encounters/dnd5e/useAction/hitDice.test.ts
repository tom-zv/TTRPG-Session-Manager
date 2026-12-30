import { expect, test } from "vitest";
import type { PcHitDiceSpend, PcPoolId } from "../../../../DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet } from "../pcSheet.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { spellDefinition } from "./definitions.js";
import { board, CLERIC, feature, mira, sheetIntent, sheetSpell, spellRecord } from "./fixtures.testSupport.js";
import { parseUseIntent } from "./intent.js";
import { reviewUse } from "./review.js";
import { spellRecordText, useFingerprint } from "./source.js";

const VIGOR = spellDefinition("xphb/arcane-vigor")!;
// The fixture has stand-in text, so the review accepts that here.
VIGOR.text = spellRecordText(spellRecord("vigor"));
VIGOR.ordinaryClass!.components = useFingerprint("V, S", "");

const D6 = "hd:cleric" as PcPoolId, D10 = "hd:fighter" as PcPoolId;
const pick = (d6: number, d10 = 0): PcHitDiceSpend[] => [{ poolId: D6, count: d6 }, { poolId: D10, count: d10 }].filter(row => row.count);

/** A Wizard 5 / Fighter 3 with Intelligence +3 and d6s and d10s. */
function wizard(spent: Record<string, number> = {}, features: string[] = []) {
  const vigor = sheetSpell("vigor", "vigor", { availability: "preparable" }), cure = sheetSpell("cure", "cure", { availability: "alwaysPrepared" });
  const base = mira({ spent, build: build => {
    const owner = build.classes[0];
    Object.assign(owner, { level: 5, hitDie: 6 });
    owner.origin = { ...owner.origin, name: "Wizard", applied: [pcSpellMark(vigor.id, "level", 5, "classLevel")] };
    build.classes = [owner, { ...build.classes.find(row => row.origin.name === "Fighter")!, hitDie: 10 }];
    build.spellSources = [{ ...build.spellSources[0], ability: "int", origin: { name: "Wizard", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [vigor, cure] }];
    build.features = features.map(name => feature(name, name, name === "Disciple of Life" ? "A spell you cast with a slot restores additional Hit Points." : ""));
  } });
  return { ...projectPcSheet({ entity: { ...base.entity, abilityScores: { ...base.entity.abilityScores!, int: 16 } }, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: [vigor.id] } }), featureCatalog: base.featureCatalog };
}

function cast({ slot = 2, spent, marked = false, features }: { slot?: number; spent?: Record<string, number>; marked?: boolean; features?: string[] } = {}) {
  const sheet = wizard(spent, features);
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: sheet.calculated.spells[0].id },
    { kind: "slot", poolId: `slot:${slot}` as PcPoolId, marked }, { kind: "heal" });
  return (dice?: PcHitDiceSpend[], total?: number) => {
    const result = reviewUse({ ...intent, rolls: { kind: "heal", ...(dice && { dice }), ...(total !== undefined && { total }) } },
      { kind: "pc", sheet, evidence: { from: "sheet" } }, board("player"));
    if (!result.ok) throw new Error(result.refusal.message);
    return result.preview;
  };
}
const says = (words: string) => ({ issues: [{ message: expect.stringContaining(words) }] });

test("the total is held to the dice picked, with the modifier once", () => {
  const review = cast();
  expect(review()).toMatchObject({ status: "incomplete", ...says("Choose 1 to 2") });
  expect(review(pick(1))).toMatchObject({ status: "incomplete", ...says("1d6+3") });
  expect(review(pick(1), 9)).toMatchObject({ status: "ready", route: "direct", outcomes: [{ instanceId: 1, effect: { kind: "heal", amount: 9 } }],
    use: { sheet: { kind: "command", command: { kind: "cast", hitDice: pick(1) } } } });
  expect(review(pick(1), 10).status).toBe("blocked");
  expect(review(pick(1, 1), 5).status).toBe("ready");
  expect(review(pick(1, 1), 19).status).toBe("ready");
  for (const total of [4, 20]) expect(review(pick(1, 1), total)).toMatchObject({ status: "blocked", ...says("5 to 19") });
  const { intent } = review(pick(1, 1), 12);
  expect(parseUseIntent(intent)).toEqual({ ok: true, value: intent });
});

test("the slot sets how many dice, and each pool how many of its own", () => {
  expect(cast()(pick(2, 1), 12)).toMatchObject({ status: "blocked", ...says("at most 2") });
  expect(cast({ slot: 3 })(pick(2, 1), 12).status).toBe("ready");
  const low = cast({ spent: { [D6]: 4 } });
  expect(low(pick(2), 8)).toMatchObject({ status: "blocked", ...says("Only 1 of the Wizard d6 Hit Dice") });
  expect(low(pick(1, 1), 8).status).toBe("ready");
  const again = [...pick(1), ...pick(1)];
  expect(cast()(again, 8).status).toBe("blocked");
});

test("with nothing unspent the cast is blocked, unless it was made before", () => {
  const spent = { [D6]: 5, [D10]: 3 };
  expect(cast({ spent })()).toMatchObject({ status: "blocked", ...says("no unspent Hit Dice") });
  const marked = cast({ spent, marked: true });
  expect(marked(pick(2), 8)).toMatchObject({ status: "ready", use: { sheet: { kind: "alreadyMarked" } } });
  expect(cast({ slot: 3, spent, marked: true })(pick(0, 3), 8).status).toBe("ready");
});

test("a feature that adds to healing or can change the cast refuses it", () => {
  expect(() => cast({ features: ["Disciple of Life"] })).toThrow(/Disciple of Life/);
  expect(() => cast({ features: ["Tides of Chaos"] })).toThrow(/Another feature/);
  // One that changes damage spells alone does not.
  expect(cast({ features: ["Overchannel"] })(pick(1), 9).status).toBe("ready");
});

test("the sheet spends the slot and the dice together, for this spell alone", () => {
  const sheet = wizard({ [D10]: 2 });
  const command = (index: number, hitDice?: PcHitDiceSpend[], slot = 2) => {
    const { sourceId, id: spellId } = sheet.calculated.spells[index];
    return applyPcSheetCommand(sheet, { kind: "cast", sourceId, spellId, payment: { kind: "slot", poolId: `slot:${slot}` as PcPoolId },
      expected: { build: sheet.revisions.build, play: sheet.revisions.play }, ...(hitDice && { hitDice }) });
  };
  expect(command(0, pick(1, 1))).toMatchObject({ ok: true, change: { play: { spent: { [D6]: 1, [D10]: 3, "slot:2": 1 } } } });
  // Cast on the sheet alone, the dice stay with the player.
  const plain = command(0);
  expect(plain).toMatchObject({ ok: true, change: { play: { spent: { "slot:2": 1, [D10]: 2 } } } });
  expect(command(0, pick(0, 2))).toMatchObject({ ok: false, issue: { message: expect.stringContaining("Hit Dice are unspent") } });
  for (const dice of [pick(3), [], [...pick(1), ...pick(1)], [{ poolId: "slot:1" as PcPoolId, count: 1 }]]) expect(command(0, dice)).toMatchObject({ ok: false });
  expect(command(1, pick(1))).toMatchObject({ ok: false, issue: { message: expect.stringContaining("Arcane Vigor") } });
});
