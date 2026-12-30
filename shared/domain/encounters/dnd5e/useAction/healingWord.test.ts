import { describe, expect, test } from "vitest";
import type { PcSheet } from "../../../../DTO/pcSheets/types.js";
import { PALADIN_MARK } from "../pcPaladin/traits.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { pcUseEntries } from "./entries.js";
import { reviewUse, useCommitIssue } from "./review.js";
import { board, CLERIC, feature, mira, participant, sheetIntent, sheetSpell, spellRecord, WIZARD } from "./fixtures.testSupport.js";
import type { UseIntent, UsePayment, UsePreview, UseSource } from "./types.js";

const word = { kind: "pcSpell", sourceId: CLERIC, spellId: "word" as never } as const satisfies UseSource;
const slot = (level: number, marked = false): UsePayment => ({ kind: "slot", poolId: `slot:${level}`, marked });
const ally = participant(2, { affiliation: "ally" });
const enemy = participant(3);

const healer = (change?: Parameters<typeof mira>[0]) => mira({ ...change, build: build => {
  build.spellSources[0].spells.push(sheetSpell("word", "word"));
  build.spellSources[1].spells.push(sheetSpell("word", "word-2"));
  change?.build?.(build);
} });
const paladin = () => {
  const sheet = healer({ build: build => {
    build.classes.push({ ...build.classes[0], id: "paladin" as never, level: 1, spellcasting: "half",
      origin: { name: "Paladin", catalogId: 40, applied: [PALADIN_MARK + "paladin"], choices: [] } });
  } });
  sheet.play.paladin = { owner: sheet.build.classes.at(-1)!.id, turn: {} };
  return sheet;
};

const review = (sheet: PcSheet, intent: UseIntent, record = spellRecord("word")) =>
  reviewUse(intent, { kind: "pc", sheet, evidence: { from: "record", spell: record } }, board("player", [ally, enemy]));
const previewOf = (result: ReturnType<typeof reviewUse>): UsePreview => {
  if (!result.ok) throw new Error(`${result.refusal.code}: ${result.refusal.message}`);
  return result.preview;
};
const draft = (sheet: PcSheet, payment = slot(1), total: number | undefined = 8, targets = [ally], source: typeof word = word) =>
  sheetIntent(sheet, source, payment, { kind: "heal", total }, targets);

describe("Healing Word from a sheet", () => {
  test.each([[1, "2d4+3", 5, 11], [2, "4d4+3", 7, 19], [3, "6d4+3", 9, 27]])(
    "a level %i cast is a Bonus Action that heals one creature %s", (level, text, min, max) => {
      const sheet = healer();
      const preview = previewOf(review(sheet, draft(sheet, slot(level), max)));
      expect(preview).toMatchObject({
        status: "ready", route: "direct", lasting: null,
        use: { timing: "bonus action", castLevel: level, coverage: { status: "automated" }, resolution: { roll: { text, min, max } },
          targeting: { who: "creature", max: 1, facts: ["range", "sight"] } },
        outcomes: [{ instanceId: 2, effect: { kind: "heal", amount: max } }],
      });
      expect(useCommitIssue(preview)).toBeNull();
      const change = preview.use.sheet;
      if (change.kind !== "command") throw new Error("No command");
      expect(applyPcSheetCommand(sheet, change.command)).toMatchObject({ ok: true, cast: { castLevel: level } });
    });

  test("each grant uses its own modifier, and a grant without one is left to the table", () => {
    const sheet = healer();
    const wizard = { ...word, sourceId: WIZARD, spellId: "word-2" as never };
    expect(previewOf(review(sheet, draft(sheet, slot(1), 3, [ally], wizard))).use.resolution)
      .toEqual({ kind: "heal", by: "roll", roll: { text: "2d4+1", min: 3, max: 9 } });
    const intent = draft(sheet);
    const spell = sheet.calculated.spells.find(row => row.id === "word")!;
    delete spell.abilityModifier;
    expect(review(sheet, intent)).toMatchObject({ ok: false, refusal: { code: "missing" } });
  });

  test("it takes one target, and healing an enemy goes to the GM", () => {
    const sheet = healer();
    expect(previewOf(review(sheet, draft(sheet, slot(1), 8, [ally, enemy])))).toMatchObject({ status: "blocked", issues: [{ code: "tooManyTargets" }] });
    expect(previewOf(review(sheet, draft(sheet, slot(1), 8, [enemy]))).route).toBe("gm");
  });

  test("an already marked slot heals with none remaining and leaves the counter alone", () => {
    const sheet = healer({ spent: { "slot:3": 3 } });
    expect(review(sheet, draft(sheet, slot(3)))).toMatchObject({ ok: false, refusal: { code: "resource" } });
    expect(previewOf(review(sheet, draft(sheet, slot(3, true), 20))).use.sheet).toEqual({ kind: "alreadyMarked", poolId: "slot:3" });
  });

  test("with Paladin tracking a cast claims the Bonus Action and leaves the action free", () => {
    const sheet = paladin();
    const change = previewOf(review(sheet, draft(sheet))).use.sheet;
    if (change.kind !== "command") throw new Error("No command");
    const cast = applyPcSheetCommand(sheet, change.command);
    if (!cast.ok) throw new Error("Cast refused");
    expect(cast.change.play?.paladin).toMatchObject({ slotCast: true, turn: { "bonus action": "Healing Word" } });
    expect(cast.change.play?.paladin?.turn?.action).toBeUndefined();
    sheet.play = cast.change.play!;
    sheet.play.paladin!.turn!.action = "Attack";
    const before = structuredClone(sheet.play);
    expect(previewOf(review(sheet, draft(sheet, slot(1, true)))).use.sheet).toEqual({ kind: "alreadyMarked", poolId: "slot:1" });
    expect(sheet.play).toEqual(before);
  });

  test("an edited record is refused", () => {
    const sheet = healer();
    expect(review(sheet, draft(sheet), spellRecord("word", { castingTime: "1 action" }))).toMatchObject({ ok: false, refusal: { code: "edited" } });
  });

  const coverage = (name: string, text: string) => {
    const sheet = healer({ build: build => { build.features.push(feature("more", name, text)); } });
    return pcUseEntries(sheet).find(entry => entry.key === `spell:${CLERIC}:word`)!.coverage;
  };

  test.each([
    "When a spell you cast with a spell slot restores Hit Points to a creature, that creature regains additional Hit Points.",
    "When you cast {@spell Healing Word|XPHB}, roll one extra die.",
    "Your Healing Word spell uses d6 dice.",
  ])("a feature that changes it is left to the sheet: %s", text => {
    expect(coverage("More", text)).toMatchObject({ status: "manual", reason: { code: "modified" } });
  });

  test.each([
    "You always have the {@spell Healing Word|XPHB} spell prepared.",
    "You know the Healing Word spell, and it doesn't count against your number of spells.",
    "| 3 | {@spell Healing Word|XPHB} |",
    "When you cast {@spell Mass Healing Word|XPHB}, roll one extra die.",
    "When you cast {@spell Cure Wounds|XPHB}, roll one extra die.",
  ])("a feature that only names it stays automated: %s", text => {
    expect(coverage("Grant", text)).toEqual({ status: "automated" });
  });
});
