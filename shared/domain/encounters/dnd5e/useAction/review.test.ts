import { describe, expect, test } from "vitest";
import type { PcSheet } from "../../../../DTO/pcSheets/types.js";
import { PALADIN_MARK } from "../pcPaladin/traits.js";
import { projectPcSheet } from "../pcSheet.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { changeEffects, heldConcentration, type HeldConcentration } from "../combat/applications.js";
import { normalizeEffects } from "../combat/legacyConditions.js";
import { normalizeRoster } from "../combat/roster.js";
import { state } from "../testSupport.js";
import { actionBoardFacts } from "../useActionRequest.js";
import { creatureUseEntries, pcUseEntries } from "./entries.js";
import { parseUseIntent } from "./intent.js";
import { halfDamageTraits } from "./modifiers.js";
import { reviewUse, useCommitIssue } from "./review.js";
import { pcUseOffer } from "./sheet.js";
import type { UseEvidence } from "./source.js";
import {
  board, CLERIC, crawler, creature, creatureIntent, feature, mira, participant, PC, sheetIntent, sheetSpell, spellRecord, TENTACLES, WIND, WIND_USES,
  windRecord, WIZARD,
} from "./fixtures.testSupport.js";
import type { UseIntent, UsePayment, UsePreview, UseSource } from "./types.js";

const cure = { kind: "pcSpell", sourceId: CLERIC, spellId: "cure" as never } as const satisfies UseSource;
const spell = (id: string) => ({ ...cure, spellId: id as never });
const wind = { kind: "pcFeature", featureId: WIND } as const;
const slot = (level: number, marked = false): UsePayment => ({ kind: "slot", poolId: `slot:${level}`, marked });
const use = (marked = false): UsePayment => ({ kind: "pool", poolId: WIND_USES, marked });
const ally = participant(2, { affiliation: "ally" });
const enemy = participant(3);
const other = participant(4);

const record = (key: Parameters<typeof spellRecord>[0]): UseEvidence => ({ from: "record", spell: spellRecord(key) });
const evidenceOf = (intent: UseIntent): UseEvidence => intent.source.kind === "pcFeature" ? { from: "record", option: windRecord() }
  : record(intent.source.kind === "pcSpell" && intent.source.spellId in { bless: 1, fireball: 1, hold: 1, ray: 1 } ? intent.source.spellId as unknown as "ray" : "cure");

const reviewSheet = (sheet: PcSheet, intent: UseIntent, on = board("player", [ally, enemy, other]), evidence = evidenceOf(intent)) =>
  reviewUse(intent, { kind: "pc", sheet, evidence }, on);
const previewOf = (review: ReturnType<typeof reviewUse>): UsePreview => {
  if (!review.ok) throw new Error(`${review.refusal.code}: ${review.refusal.message}`);
  return review.preview;
};
const codes = (preview: UsePreview) => preview.issues.map(issue => issue.code);

describe("Cure Wounds from a sheet", () => {
  test("a level 2 cast heals 4d8 plus this grant's own modifier and pays that slot", () => {
    const sheet = mira();
    const preview = previewOf(reviewSheet(sheet, sheetIntent(sheet, cure, slot(2), { kind: "heal", total: 20 }, [ally])));
    expect(preview).toMatchObject({
      status: "ready", route: "direct", use: { castLevel: 2, coverage: { status: "automated" }, resolution: { roll: { text: "4d8+3", min: 7, max: 35 } } },
      outcomes: [{ instanceId: 2, effect: { kind: "heal", amount: 20 } }], lasting: null,
    });
    expect(useCommitIssue(preview)).toBeNull();
    const change = preview.use.sheet;
    if (change.kind !== "command") throw new Error("No command");
    expect(applyPcSheetCommand(sheet, change.command)).toMatchObject({ ok: true, change: { play: { spent: { "slot:2": 1 } } }, cast: { castLevel: 2 } });
  });

  test("an earlier sheet cast can be resolved with Paladin tracking on, without claiming another action", () => {
    const sheet = mira({ build: build => {
      build.classes.push({ ...build.classes[0], id: "paladin" as never, level: 1, spellcasting: "half",
        origin: { name: "Paladin", catalogId: 40, applied: [PALADIN_MARK + "paladin"], choices: [] } });
    } });
    sheet.play.paladin = { owner: sheet.build.classes.at(-1)!.id, turn: {} };
    const intent = sheetIntent(sheet, cure, slot(1), { kind: "heal", total: 9 }, [ally]);
    const change = previewOf(reviewSheet(sheet, intent)).use.sheet;
    if (change.kind !== "command") throw new Error("No command");
    const cast = applyPcSheetCommand(sheet, change.command);
    if (!cast.ok || !cast.change.play) throw new Error("Cast refused");
    sheet.play = cast.change.play;
    const before = structuredClone(sheet.play);
    expect(before.paladin).toMatchObject({ slotCast: true, turn: { action: "Cure Wounds" } });
    // The cast can also have been quickened while another action was already recorded.
    sheet.play.paladin!.turn = { action: "Attack", "bonus action": "Cure Wounds" };
    expect(previewOf(reviewSheet(sheet, { ...intent, payment: slot(1, true) })).use.sheet.kind).toBe("alreadyMarked");
    sheet.play = structuredClone(before);
    expect(reviewSheet(sheet, intent).ok).toBe(false);
    const preview = previewOf(reviewSheet(sheet, { ...intent, payment: slot(1, true) }));
    expect(preview.use.sheet).toEqual({ kind: "alreadyMarked", poolId: "slot:1" });
    expect(useCommitIssue(preview)).toBeNull();
    expect(sheet.play).toEqual(before);
  });

  test("the same spell from another class heals with that class's modifier", () => {
    const sheet = mira();
    const intent = sheetIntent(sheet, { ...cure, sourceId: WIZARD, spellId: "cure-2" as never }, slot(1), { kind: "heal", total: 3 }, [ally]);
    expect(previewOf(reviewSheet(sheet, intent)).use.resolution).toEqual({ kind: "heal", by: "roll", roll: { text: "2d8+1", min: 3, max: 17 } });
  });

  test("an ordinary linked spell-list pick can be drafted, but the original record and correct seat are required", () => {
    const sheet = mira({ build: build => { delete build.spellSources[0].spells[0].magic; } });
    const intent = sheetIntent(sheet, cure, slot(1), { kind: "heal", total: 7 }, [ally]);
    expect(useCommitIssue(previewOf(reviewSheet(sheet, intent, undefined, { from: "sheet" })))).toMatchObject({ code: "unverified" });
    expect(useCommitIssue(previewOf(reviewSheet(sheet, intent)))).toBeNull();
    const hostile = { ...intent, targets: [{ instanceId: enemy.instanceId, templateId: enemy.templateId }] };
    expect(useCommitIssue(previewOf(reviewSheet(sheet, hostile)))).toMatchObject({ code: "gmOnly" });
  });

  test.each([3, 4])("an already marked slot still heals at zero remaining (%i marked), leaving the counter alone", spent => {
    const sheet = mira({ spent: { "slot:3": spent } });
    const draft = (marked: boolean) => ({ ...sheetIntent(sheet, cure, slot(3, marked), { kind: "heal", total: 30 }, [ally]) });
    expect(reviewSheet(sheet, draft(false))).toMatchObject({ ok: false, refusal: { code: "resource" } });
    expect(previewOf(reviewSheet(sheet, draft(true)))).toMatchObject({
      status: "ready", route: "direct", use: { castLevel: 3, sheet: { kind: "alreadyMarked", poolId: "slot:3" } },
    });
  });

  test("a mark skips the counter only: an unprepared spell and a missing slot level stay refused", () => {
    const unprepared = mira({ build: build => { build.spellSources[0].spells[0] = sheetSpell("cure", "cure", { availability: "preparable" }); } });
    const ready = mira();
    const intent = sheetIntent(ready, cure, slot(1, true), { kind: "heal", total: 10 }, [ally]);
    expect(reviewSheet(unprepared, intent)).toMatchObject({ ok: false, refusal: { code: "resource" } });
    expect(reviewSheet(ready, { ...intent, payment: slot(9, true) })).toMatchObject({ ok: false, refusal: { code: "resource" } });
  });

  test.each([1, 4, 36, 4.5])("a total of %s is not one 4d8+3 can give", total => {
    const sheet = mira();
    const preview = previewOf(reviewSheet(sheet, sheetIntent(sheet, cure, slot(2), { kind: "heal", total }, [ally])));
    expect(preview).toMatchObject({ status: "blocked", outcomes: [] });
    expect(codes(preview)).toEqual(["range"]);
  });

  test("a missing total and target are asked for, not taken as zero", () => {
    const sheet = mira();
    const preview = previewOf(reviewSheet(sheet, sheetIntent(sheet, cure, slot(1), { kind: "heal" })));
    expect(preview.status).toBe("incomplete");
    expect(codes(preview).sort()).toEqual(["noTarget", "unanswered"]);
    expect(useCommitIssue(preview)).not.toBeNull();
  });

  test("healing an enemy, or someone whose side is unknown, goes to the GM", () => {
    const sheet = mira();
    const route = (target: typeof ally) => previewOf(reviewSheet(sheet, sheetIntent(sheet, cure, slot(1), { kind: "heal", total: 10 }, [target]), board("player", [target]))).route;
    expect([ally, enemy, participant(5, { affiliation: undefined })].map(route)).toEqual(["direct", "gm", "gm"]);
  });

  test("a feature that changes healing sends it to the existing tools, a reroll does not", () => {
    const withFeature = (name: string, text: string) => mira({ build: build => { build.features.push(feature("more", name, text)); } });
    const coverage = (sheet: PcSheet) => pcUseEntries(sheet).find(entry => entry.key === `spell:${CLERIC}:cure`)!.coverage;
    expect(coverage(withFeature("Disciple of Life", "When a spell you cast with a spell slot restores Hit Points to a creature, that creature regains additional Hit Points on the turn you cast the spell.")))
      .toMatchObject({ status: "manual", reason: { code: "modified" } });
    expect(coverage(withFeature("Healer", "Whenever you roll a die to determine the number of Hit Points you restore with a spell, you can reroll the die if it rolls a 1."))).toEqual({ status: "automated" });
    expect(coverage(withFeature("Life Domain Spells", "| 3 | {@spell Aid|XPHB}, {@spell Cure Wounds|XPHB}, {@spell Lesser Restoration|XPHB} |"))).toEqual({ status: "automated" });
  });
});

describe("which printing a spell is", () => {
  const intent = sheetIntent(mira(), cure, slot(1), { kind: "heal", total: 10 }, [ally]);
  const own = (changes: Parameters<typeof sheetSpell>[2]) => mira({ build: build => { build.spellSources[0].spells[0] = sheetSpell("cure", "cure", changes); } });
  const details = sheetSpell("cure", "cure").details!;

  test.each<[string, Parameters<typeof sheetSpell>[2], string]>([
    ["the older printing", { source: "PHB" }, "unsupported"],
    ["no link to the Compendium", { spellId: undefined }, "unverified"],
    ["its text changed by the player", { details: { ...details, paragraphs: ["A creature you touch regains 4d8 Hit Points."] } }, "edited"],
    ["its casting time changed", { details: { ...details, castingTime: "1 bonus action" } }, "edited"],
  ])("a copy with %s is refused", (_, changes, code) => {
    expect(reviewSheet(own(changes), intent)).toMatchObject({ ok: false, refusal: { code } });
  });

  test("the current record decides, whatever the sheet's copy still says", () => {
    const check = (spell: ReturnType<typeof spellRecord> | null) => reviewSheet(mira(), intent, undefined, { from: "record", spell });
    expect(check(spellRecord("cure"))).toMatchObject({ ok: true });
    expect(check(null)).toMatchObject({ ok: false, refusal: { code: "unverified" } });
    expect(check(spellRecord("cure", { origin: "edited" }))).toMatchObject({ ok: false, refusal: { code: "edited" } });
    expect(check(spellRecord("cure", { description: "Regain 1d8." }))).toMatchObject({ ok: false, refusal: { code: "edited" } });
    expect(check(spellRecord("cure", { id: 999 }))).toMatchObject({ ok: false, refusal: { code: "unverified" } });
  });

  test("a draft checked against the sheet alone cannot be applied", () => {
    const preview = previewOf(reviewSheet(mira(), intent, undefined, { from: "sheet" }));
    expect(preview.status).toBe("ready");
    expect(useCommitIssue(preview)).toMatchObject({ code: "unverified" });
  });

  test("another revision of the rules or other reviewed text ends the draft", () => {
    expect(reviewSheet(mira(), { ...intent, definition: { ...intent.definition, revision: 99 } })).toMatchObject({ ok: false, refusal: { code: "changed" } });
    expect(reviewSheet(mira(), { ...intent, fingerprint: "old" })).toMatchObject({ ok: false, refusal: { code: "changed" } });
  });
});

describe("Second Wind", () => {
  test("heals the Fighter level, not the character's, and only the one using it", () => {
    const sheet = mira();
    const intent = sheetIntent(sheet, wind, use(), { kind: "heal", total: 13 });
    const preview = previewOf(reviewSheet(sheet, intent));
    expect(preview).toMatchObject({
      status: "ready", route: "direct", use: { timing: "bonus action", resolution: { roll: { text: "1d10+3", min: 4, max: 13 } } },
      outcomes: [{ ...PC, effect: { kind: "heal", amount: 13 } }], intent: { targets: [PC] },
    });
    const change = preview.use.sheet;
    if (change.kind !== "command") throw new Error("No command");
    expect(applyPcSheetCommand(sheet, change.command)).toMatchObject({ ok: true, change: { play: { spent: { [WIND_USES]: 1 } } } });
    expect(codes(previewOf(reviewSheet(sheet, { ...intent, targets: [{ instanceId: 2, templateId: 102 }] })))).toEqual(["targetKind"]);
  });

  test("the last use already marked is trusted, an unmarked one is refused", () => {
    const sheet = mira({ spent: { [WIND_USES]: 2 } });
    expect(reviewSheet(sheet, sheetIntent(sheet, wind, use(), { kind: "heal", total: 9 }))).toMatchObject({ ok: false, refusal: { code: "resource" } });
    expect(previewOf(reviewSheet(sheet, sheetIntent(sheet, wind, use(true), { kind: "heal", total: 9 })))).toMatchObject({
      status: "ready", use: { sheet: { kind: "alreadyMarked", poolId: WIND_USES } },
    });
  });

  test("what another feature adds stays with the table and is named", () => {
    const sheet = mira({ build: build => { build.features.push(feature("shift", "Tactical Shift", "Whenever you activate your Second Wind with a Bonus Action, you can move up to half your Speed.")); } });
    expect(previewOf(reviewSheet(sheet, sheetIntent(sheet, wind, use(), { kind: "heal", total: 9 }))).use.coverage).toMatchObject({
      status: "assisted", byHand: [expect.stringContaining("Tactical Shift")],
    });
  });

  test.each<[string, Parameters<typeof mira>[0], string]>([
    ["the older printing", { build: build => { build.features[0].source.book = "PHB"; } }, "unsupported"],
    ["its own custom text", { build: build => { build.features[0].sourceParagraphs = build.features[0].paragraphs; } }, "edited"],
    ["another class", { build: build => { build.features[0].classId = "cleric" as never; } }, "unverified"],
    ["a second copy", { build: build => { build.features.push({ ...build.features[0], id: "wind-2" as never }); } }, "ambiguous"],
    ["a manual counter", { build: build => { delete build.pools[0].scaling; } }, "resource"],
  ])("with %s it is left to the table", (_, change, code) => {
    const intent = sheetIntent(mira(), wind, use(), { kind: "heal", total: 9 });
    expect(reviewSheet(mira(change), intent)).toMatchObject({ ok: false, refusal: { code } });
  });
});

describe("a creature's printed attack", () => {
  const spear = creature([["Spear", "Melee or Ranged Attack Roll: +3, reach 5 ft. or range 20/60 ft. Hit: 4 (1d6 + 1) Piercing damage plus 3 (1d6) Fire damage."]]);
  const actor = { instanceId: 1, templateId: 50 };
  const on = (seat: "gm" | "player" = "gm") => board(seat, [enemy, other], {}, actor);
  const review = (rolls: UseIntent["rolls"], targets = [enemy], seat?: "player") => reviewUse(creatureIntent(spear, rolls, targets), { kind: "creature", creature: spear }, on(seat));

  test("each damage type keeps its own total, and a critical hit doubles the dice alone", () => {
    const hit = previewOf(review({ kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7, 6] } }));
    expect(hit).toMatchObject({ status: "ready", outcomes: [{ instanceId: 3, result: "hit", effect: {
      kind: "damage", share: "full", portions: [{ amount: 7, damageType: "piercing" }, { amount: 6, damageType: "fire" }],
    } }] });
    expect(useCommitIssue(hit)).toBeNull();
    expect(previewOf(review({ kind: "attack", grade: "critical", damage: { by: "rolled", totals: [13, 12] } })).status).toBe("ready");
    expect(previewOf(review({ kind: "attack", grade: "hit", damage: { by: "rolled", totals: [13, 12] } })).issues).toMatchObject([{ code: "range", part: 0 }, { code: "range", part: 1 }]);
  });

  test("the printed average answers an ordinary hit and never a critical one", () => {
    expect(previewOf(review({ kind: "attack", grade: "hit", damage: { by: "average" } })).outcomes[0].effect)
      .toMatchObject({ portions: [{ amount: 4 }, { amount: 3 }] });
    expect(codes(previewOf(review({ kind: "attack", grade: "critical", damage: { by: "average" } })))).toEqual(["answer"]);
  });

  test("a miss needs no damage and drops what was entered", () => {
    const preview = previewOf(review({ kind: "attack", grade: "miss", damage: { by: "rolled", totals: [null, 99] } }));
    expect(preview).toMatchObject({ status: "ready", outcomes: [{ result: "miss", effect: { kind: "none" }, affected: false }] });
    expect(preview.intent.rolls).toEqual({ kind: "attack", grade: "miss" });
  });

  test("a second target is reported and kept, and a player cannot use it", () => {
    const two = previewOf(review({ kind: "attack", grade: "miss" }, [enemy, other]));
    expect(two.status).toBe("blocked");
    expect(codes(two)).toEqual(["tooManyTargets"]);
    expect(two.intent.targets).toHaveLength(2);
    expect(review({ kind: "attack", grade: "miss" }, [enemy], "player")).toMatchObject({ ok: false, refusal: { code: "gmOnly" } });
  });

  test("changed action text ends the draft", () => {
    const intent = creatureIntent(spear, { kind: "attack", grade: "miss" }, [enemy]);
    const changed = creature([["Spear", "Melee Attack Roll: +5, reach 5 ft. Hit: 4 (1d6 + 1) Piercing damage."]]);
    expect(reviewUse(intent, { kind: "creature", creature: changed }, on())).toMatchObject({ ok: false, refusal: { code: "changed" } });
  });

  test.each([
    ["an alternative", "Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage, plus 2 (1d4) Slashing damage if the attack roll had Advantage."],
    ["a rider", "Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Piercing damage. If the target is a Medium or smaller creature, it has the Prone condition."],
    ["a condition on the roll", "Melee Attack Roll: +4 (with Advantage if the target is Grappled), reach 5 ft. Hit: 5 (1d6 + 2) Piercing damage."],
    ["a chosen damage type", "Ranged Attack Roll: +15, range 600 ft. Hit: 35 (6d8 + 8) Necrotic or Radiant damage (empyrean's choice)."],
    ["numbers that disagree", "Melee Attack Roll: +4, reach 5 ft. Hit: 9 (1d6 + 2) Piercing damage."],
    ["the older layout", "Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 5 (1d6 + 2) piercing damage."],
  ])("%s leaves the attack to the table", (_, text) => {
    expect(creatureUseEntries(creature([["Bite", text]]))).toMatchObject([{ coverage: { status: "manual", reason: { code: "unsupported" } } }]);
  });

  test("a recharge, an unknown book, an edit, a twin name and a damage boost are refused", () => {
    const text = "Melee Attack Roll: +4, reach 5 ft. Hit: 5 (1d6 + 2) Piercing damage.";
    const reason = (from: ReturnType<typeof creature>) => {
      const [{ coverage }] = creatureUseEntries(from);
      return coverage.status === "manual" ? coverage.reason.code : coverage.status;
    };
    expect(reason(creature([["Bite", text]]))).toBe("automated");
    expect(reason(creature([["Rock (Recharge 6)", text]]))).toBe("unsupported");
    expect(reason(creature([["Bite", text]], { source: "MM" }))).toBe("unsupported");
    expect(reason(creature([["Bite", text]], { locallyEdited: true, origin: "edited" }))).toBe("edited");
    expect(reason(creature([["Bite", text]], { imported: false, origin: "homebrew" }))).toBe("unverified");
    expect(reason(creature([["Bite", text], ["bite", text]]))).toBe("ambiguous");
    expect(reason(creature([["Bite", text], ["Deadly Aim", "If that attack hits, the target takes an extra 28 (8d6) Poison damage.", "bonus action"]]))).toBe("modified");
  });
});

describe("areas originating at the caster", () => {
  const caster = (modifier?: string) => mira({ build: build => {
    build.classes[0].level = 7;
    build.spellSources[0].spells.push(sheetSpell("hands", "hands"), sheetSpell("bolt", "bolt"));
    if (modifier) build.features.push(feature("more", "Affinity", modifier));
  } });

  test.each([
    ["hands", 1, "3d6", "fire"], ["hands", 2, "4d6", "fire"],
    ["bolt", 3, "8d6", "lightning"], ["bolt", 4, "9d6", "lightning"],
  ] as const)("%s uses the chosen level %i slot and one roll for the area", (key, level, dice, damageType) => {
    const sheet = caster();
    const intent = sheetIntent(sheet, spell(key), slot(level),
      { kind: "save", damage: 15, marks: [{ instanceId: 3, mark: "pass" }, { instanceId: 4, mark: "fail" }] }, [enemy, other]);
    const review = reviewSheet(sheet, intent, board("gm", [enemy, other]), record(key));
    expect(previewOf(review)).toMatchObject({
      status: "ready", use: { castLevel: level, resolution: { ability: "dex", damage: { roll: { text: dice } } } },
      outcomes: [{ effect: { share: "half", portions: [{ amount: 15, damageType }] } }, { effect: { share: "full" } }],
    });
  });

  test.each(["Heart of the Storm", "Channel Divinity: Destructive Wrath", "Thunderbolt Strike"])("%s leaves fire alone", name => {
    const sheet = mira({ build: build => {
      build.spellSources[0].spells.push(sheetSpell("bolt", "bolt"));
      build.features.push(feature("more", name, ""));
    } });
    const entries = pcUseEntries(sheet);
    const coverage = (id: string) => entries.find(entry => entry.key === `spell:${CLERIC}:${id}`)!.coverage;
    expect(coverage("bolt")).toMatchObject({ status: "manual", reason: { code: "modified" } });
    expect(coverage("fireball").status).toBe("assisted");
  });

  test("a Lightning modifier leaves fire alone, and vice versa", () => {
    const offers = (type: string) => {
      const sheet = caster(`When you cast a spell that deals ${type} damage, you can add your Charisma modifier to the damage roll.`);
      const entries = pcUseEntries(sheet);
      return ["hands", "bolt"].map(id => entries.find(entry => entry.key === `spell:${CLERIC}:${id}`)!.coverage.status);
    };
    expect(offers("Lightning")).toEqual(["assisted", "manual"]);
    expect(offers("Fire")).toEqual(["manual", "assisted"]);
  });
});

describe("Fireball", () => {
  const draft = (sheet: PcSheet, level = 3, damage = 29) => sheetIntent(sheet, spell("fireball"), slot(level),
    { kind: "save", damage, marks: [{ instanceId: 3, mark: "fail" }, { instanceId: 4, mark: "pass" }] }, [other, enemy]);

  test("shares one total, half on a pass, waits for each save and is the GM's to apply", () => {
    const sheet = mira();
    const intent = draft(sheet);
    const waiting = previewOf(reviewSheet(sheet, { ...intent, rolls: { kind: "save", damage: 29, marks: [{ instanceId: 3, mark: "fail" }] } }));
    expect(waiting).toMatchObject({ status: "incomplete", route: "gm", issues: [{ code: "unanswered", instanceId: 4 }], outcomes: [{ instanceId: 3 }] });
    const done = previewOf(reviewSheet(sheet, intent));
    expect(done).toMatchObject({
      status: "ready", use: { resolution: { ability: "dex", dc: 15, damage: { roll: { text: "8d6" } } } },
      outcomes: [{ instanceId: 4, effect: { share: "half", portions: [{ amount: 29, damageType: "fire" }] } }, { instanceId: 3, effect: { share: "full" } }],
    });
    expect(useCommitIssue(done)).toMatchObject({ code: "gmOnly" });
    expect(useCommitIssue(previewOf(reviewSheet(sheet, intent, board("gm", [enemy, other]))))).toBeNull();
  });

  test("a level 4 slot rolls 9d6, so a total of 8 no longer fits", () => {
    const sheet = mira({ build: build => { build.classes[0].level = 7; } });
    expect(codes(previewOf(reviewSheet(sheet, draft(sheet, 4, 8))))).toEqual(["range"]);
    expect(previewOf(reviewSheet(sheet, draft(sheet, 4, 54)))).toMatchObject({ status: "ready", use: { castLevel: 4 } });
  });

  const offered = (name: string, text: string) => pcUseEntries(mira({ build: build => { build.features.push(feature("more", name, text)); } }))
    .find(entry => entry.key === `spell:${CLERIC}:fireball`)!.coverage;

  test.each([
    ["Sculpt Spells", "The chosen creatures automatically succeed on their saving throws against the spell, and they take no damage if they would normally take half damage on a successful save."],
    ["Empowered Evocation", "Whenever you cast a Wizard spell from the Evocation school, you can add your Intelligence modifier to one damage roll of that spell."],
    ["Elemental Affinity", "When you cast a spell that deals damage of that type, you can add your Charisma modifier to one damage roll of that spell."],
    ["Elemental Adept", "Spells you cast ignore Resistance to damage of the chosen type."],
    ["Transmuted Spell", "When you cast a spell that deals a type of damage from the following list, you can spend 1 Sorcery Point to change that damage type to one of the other listed types."],
    ["Overchannel", "When you cast a Wizard spell with a spell slot of levels 1-5 that deals damage, you can deal maximum damage with that spell on the turn you cast it."],
    ["Hexblade's Curse", "You gain a bonus to damage rolls against the cursed target."],
  ])("%s sends it to the existing tools", (name, text) => {
    expect(offered(name, text)).toMatchObject({ status: "manual", reason: { code: "modified" } });
  });

  test.each([
    ["Potent Spellcasting", "Add your Wisdom modifier to the damage you deal with any Cleric cantrip."],
    ["Radiant Strikes", "When you hit a target with an attack roll using a Melee weapon, the target takes an extra 1d8 Radiant damage."],
    ["Empowered Spell", "When you roll damage for a spell, you can spend 1 Sorcery Point to reroll a number of the damage dice."],
    ["Destructive Wrath", "When you roll Lightning or Thunder damage with a spell, you can deal maximum damage instead of rolling."],
    ["Evasion", "When you're subjected to an effect that allows you to make a Dexterity saving throw to take only half damage, you instead take no damage if you succeed on the saving throw and only half damage if you fail."],
  ])("%s does not", (name, text) => {
    expect(offered(name, text)).toMatchObject({ status: "assisted" });
  });

  test("a target whose own trait changes the half is named, from a stat block or a sheet", () => {
    const trait = (name: string, description: string) => halfDamageTraits({ traits: [{ name, description }] }, "dex");
    expect(trait("Avoidance", "If the displacer beast is subjected to an effect that allows it to make a saving throw to take only half damage, it instead takes no damage if it succeeds on the saving throw and only half damage if it fails.")).toEqual(["Avoidance"]);
    expect(trait("Magic Resistance", "The mage has Advantage on saving throws against spells and other magical effects.")).toEqual([]);
    const { build } = mira({ build: draft => { draft.features.push(feature("ev", "Evasion", "")); } });
    expect(halfDamageTraits({}, "dex", build)).toEqual(["Evasion"]);
    expect(halfDamageTraits({}, "dex", mira().build)).toEqual([]);
    expect(halfDamageTraits({}, "con", build)).toEqual([]);
    expect(halfDamageTraits({ traits: [{ name: "Evasion", description: "" }, { name: "Avoidance", description: "" }] }, "con"))
      .toEqual(["Avoidance"]);
  });
});

describe("uses that leave a lasting effect", () => {
  test("Hold Person takes one more Humanoid for each slot level and affects only those who fail", () => {
    const sheet = mira();
    const marks = [{ instanceId: 3, mark: "pass" }, { instanceId: 4, mark: "fail" }] as const;
    const cast = (level: number) => previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("hold"), slot(level), { kind: "save", marks: [...marks] }, [enemy, other])));
    expect(cast(2)).toMatchObject({ status: "blocked", issues: [{ code: "tooManyTargets" }] });
    expect(cast(3)).toMatchObject({ status: "ready", lasting: { preset: "core/spells/hold-person", concentration: true, recipients: [{ instanceId: 4 }] } });
    expect(useCommitIssue(cast(3))).toMatchObject({ code: "gmOnly" });
    const intent = sheetIntent(sheet, spell("hold"), slot(3), { kind: "save", marks: [...marks] }, [enemy, other]);
    expect(useCommitIssue(previewOf(reviewSheet(sheet, intent, board("gm", [enemy, other]))))).toBeNull();
  });

  test("Bless takes three and one more for each slot level, and everyone chosen gets it", () => {
    const sheet = mira();
    const friends = [2, 3, 4, 5].map(id => participant(id, { affiliation: "party" }));
    const cast = (level: number) => previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("bless"), slot(level), { kind: "buff" }, friends), board("player", friends)));
    expect(cast(1)).toMatchObject({ status: "blocked", issues: [{ code: "tooManyTargets" }] });
    const preview = cast(2);
    expect(preview).toMatchObject({
      status: "ready", route: "direct", use: { castLevel: 2, coverage: { status: "assisted", byHand: [expect.stringContaining("1d4")] } },
      lasting: { preset: "core/spells/bless", conditions: [], concentration: true, recipients: friends.map(({ instanceId }) => ({ instanceId })) },
    });
    expect(preview.outcomes.map(({ effect }) => effect.kind)).toEqual(["none", "none", "none", "none"]);
    expect(useCommitIssue(preview)).toBeNull();
  });

  test("a Beast Master is told to share a benefit cast on oneself, but not an attack", () => {
    const sheet = mira({ build: build => { build.features.push(feature("share", "Share Spells", "")); } });
    const offer = (id: string) => pcUseOffer(sheet, spell(id), { from: "sheet" });
    const shares = { coverage: { byHand: expect.arrayContaining([expect.stringContaining("Share Spells")]) } };
    expect(offer("bless")).toMatchObject(shares);
    expect(offer("ray")).not.toMatchObject(shares);
  });

  test("one enemy among the blessed sends the whole action to the GM", () => {
    const sheet = mira();
    const preview = previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("bless"), slot(1), { kind: "buff" }, [ally, enemy])));
    expect(preview).toMatchObject({ status: "ready", route: "gm" });
    expect(useCommitIssue(preview)).toMatchObject({ code: "gmOnly" });
  });

  test("Ray of Sickness that misses deals nothing, leaves nothing and still pays the slot", () => {
    const sheet = mira();
    const preview = previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("ray"), slot(1), { kind: "attack", grade: "miss" }, [enemy]), board("gm", [enemy])));
    expect(preview).toMatchObject({ status: "ready", lasting: null, outcomes: [{ effect: { kind: "none" }, affected: false }], use: { sheet: { kind: "command" } } });
    expect(useCommitIssue(preview)).toBeNull();
  });

  const ray = (name: string, text: string) => pcUseEntries(mira({ build: build => { build.features.push(feature("more", name, text)); } }))
    .find(entry => entry.key === `spell:${CLERIC}:ray`)!.coverage.status;

  test.each([
    ["Poisoner", "When you make a damage roll that deals Poison damage, it ignores Resistance to Poison damage."],
    ["Elemental Affinity", "When you cast a spell that deals damage of that type, you can add your Charisma modifier to one damage roll of that spell."],
    ["Genie's Wrath", "Once during each of your turns when you hit with an attack roll, you can deal extra damage to the target equal to your proficiency bonus."],
    ["Pull of Death", "Once per turn, when you deal damage to a creature that's missing any Hit Points by casting a spell or by hitting with an attack roll, that creature takes an extra 1d4 Necrotic damage."],
  ])("%s changes Ray of Sickness, so it goes to the existing tools", (name, text) => {
    expect(ray(name, text)).toBe("manual");
  });

  test.each([
    ["Radiant Strikes", "When you hit a target with an attack roll using a Melee weapon, the target takes an extra 1d8 Radiant damage."],
    ["Riposte", "If you hit, add the Superiority Die to the attack's damage."],
    ["Empowered Evocation", "Whenever you cast a Wizard spell from the Evocation school, you can add your Intelligence modifier to one damage roll of that spell."],
    ["Sculpt Spells", "The chosen creatures automatically succeed on their saving throws against the spell, and they take no damage if they would normally take half damage on a successful save."],
  ])("%s leaves Ray of Sickness alone", (name, text) => {
    expect(ray(name, text)).toBe("automated");
  });

  test("everyone saving leaves no lasting effect and still pays the slot", () => {
    const sheet = mira();
    const preview = previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("hold"), slot(2), { kind: "save", marks: [{ instanceId: 3, mark: "pass" }] }, [enemy])));
    expect(preview).toMatchObject({ status: "ready", lasting: null, use: { sheet: { kind: "command" } } });
  });

  test("only the GM is told that a target is not a Humanoid, and a pass still uses the cast", () => {
    const sheet = mira();
    const beast = participant(3, { creatureType: "beast" });
    const intent = sheetIntent(sheet, spell("hold"), slot(2), { kind: "save", marks: [{ instanceId: 3, mark: "fail" }] }, [beast]);
    expect(codes(previewOf(reviewSheet(sheet, intent, board("gm", [beast]))))).toContain("targetKind");
    const passed = sheetIntent(sheet, spell("hold"), slot(2), { kind: "save", marks: [{ instanceId: 3, mark: "pass" }] }, [beast]);
    expect(previewOf(reviewSheet(sheet, passed, board("gm", [beast])))).toMatchObject({ status: "ready", lasting: null, use: { sheet: { kind: "command" } } });
    const player = previewOf(reviewSheet(sheet, intent, board("player", [beast])));
    expect(player.issues).toEqual([]);
    expect(player.use.targeting.facts).toContain("humanoid");
  });

  test("Animal Friendship takes Beasts, and only the GM is told that a target is not one", () => {
    const friendship = sheetSpell("animalFriendship", "friend", { availability: "preparable" });
    friendship.details = { ...friendship.details!, components: "V, S, M (a morsel of food)" };
    const base = mira({ build: build => {
      const owner = build.classes[0];
      owner.origin = { ...owner.origin, name: "Druid", applied: [pcSpellMark(friendship.id, "level", 1, "classLevel")] };
      build.spellSources = [{ ...build.spellSources[0], origin: { name: "Druid", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [friendship] }];
    } });
    const sheet = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: base.context,
      play: { ...base.play, preparedSpellIds: [friendship.id] } }), featureCatalog: base.featureCatalog };
    const seen = [participant(3, { creatureType: "Swarm of Tiny Beasts" }), participant(4, { creatureType: "humanoid" })];
    const intent = sheetIntent(sheet, spell("friend"), slot(2), { kind: "save", marks: seen.map(({ instanceId }) => ({ instanceId, mark: "fail" })) }, seen);
    const review = (seat: "gm" | "player") => previewOf(reviewUse(intent, { kind: "pc", sheet, evidence: { from: "sheet" } }, board(seat, seen)));
    expect(review("gm").issues).toEqual([{ code: "targetKind", message: "This target is not a Beast. Remove it, or mark Pass to use the cast with no effect on it.", instanceId: 4 }]);
    const player = review("player");
    expect(player.issues).toEqual([]);
    expect(player.use.targeting).toMatchObject({ who: "beast", max: 2, facts: expect.arrayContaining(["beast"]) });
  });

  test("Ray of Sickness poisons on a hit without a second save", () => {
    const sheet = mira();
    const preview = previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("ray"), slot(2), { kind: "attack", grade: "critical", damage: { by: "rolled", totals: [48] } }, [enemy])));
    expect(preview).toMatchObject({
      status: "ready", use: { resolution: { bonus: 7, damage: [{ roll: { text: "3d8" }, critical: { text: "6d8" } }] } },
      lasting: { conditions: ["poisoned"], recipients: [{ instanceId: 3 }] },
    });
  });

  test("the corrected Paralyzing Tentacles asks a Constitution save, and other wording is refused", () => {
    const preview = previewOf(reviewUse(creatureIntent(crawler(), { kind: "save", marks: [{ instanceId: 3, mark: "fail" }] }, [enemy]),
      { kind: "creature", creature: crawler() }, board("gm", [enemy], {}, { templateId: 50 })));
    expect(preview).toMatchObject({
      status: "ready", use: { resolution: { ability: "con", dc: 12 } }, outcomes: [{ effect: { kind: "none" }, affected: true }],
      lasting: { conditions: ["poisoned", "paralyzed"] },
    });
    expect(creatureUseEntries(crawler(TENTACLES.replace("Constitution", "Dexterity")))).toMatchObject([{ coverage: { status: "manual", reason: { code: "edited" } } }]);
    // The Chuul's namesake has its own rules.
    expect(creatureUseEntries(crawler(TENTACLES, { name: "Chuul" }))).toMatchObject([{ coverage: { status: "manual", reason: { code: "unsupported" } } }]);
  });
});

describe("replacing concentration", () => {
  const sheet = mira();
  const held: HeldConcentration = { source: PC.instanceId, manual: false, applications: [{ id: 4, recipients: [8, 9] }] };
  const hold = sheetIntent(sheet, spell("hold"), slot(2), { kind: "save", marks: [{ instanceId: 3, mark: "pass" }] }, [enemy]);
  const bless = sheetIntent(sheet, spell("bless"), slot(1), { kind: "buff" }, [ally]);
  const review = (intent: UseIntent, now?: HeldConcentration) => previewOf(reviewSheet(sheet, intent, board("gm", [ally, enemy], { held: now })));

  test.each([["Hold Person, even when everyone saves", hold], ["Bless", bless]])("%s waits for agreement to exactly what is held", (_, intent) => {
    expect(review(intent, held)).toMatchObject({ status: "incomplete", issues: [{ code: "concentration" }] });
    const agreed = review({ ...intent, replaces: { ...held, applications: [{ id: 4, recipients: [9, 8] }] } }, held);
    expect(agreed).toMatchObject({ status: "ready", intent: { replaces: { applications: [{ id: 4 }] } } });
    expect(useCommitIssue(agreed)).toBeNull();
    expect(review(intent, { source: 1, manual: true, applications: [] }).status).toBe("incomplete");
    expect(review(intent, { source: 1, manual: false, applications: [] }).status).toBe("ready");
  });

  test.each<[string, HeldConcentration | undefined]>([
    ["another effect", { ...held, applications: [{ id: 5, recipients: [8, 9] }] }],
    ["fewer recipients", { ...held, applications: [{ id: 4, recipients: [8] }] }],
    ["manual tracking beside it", { ...held, manual: true }],
    ["nothing", { source: 1, manual: false, applications: [] }],
    ["nothing the board reports", undefined],
  ])("agreement does not carry over to %s", (_, now) => {
    const preview = review({ ...bless, replaces: held }, now);
    expect(preview).toMatchObject({ status: "blocked", issues: [{ code: "concentration" }] });
    expect(useCommitIssue(preview)).not.toBeNull();
  });

  test("a use without concentration asks for none and cannot end any", () => {
    const ray = sheetIntent(sheet, spell("ray"), slot(1), { kind: "attack", grade: "miss" }, [enemy]);
    expect(review(ray, held).status).toBe("ready");
    expect(review({ ...ray, replaces: held }, held)).toMatchObject({ status: "blocked", issues: [{ code: "concentration" }] });
  });

  test.each<[string, (tracked: PcSheet) => void, "manual" | "automated"]>([
    ["a Druid's call", tracked => { tracked.play.druid = { classId: "druid" as never, known: [], call: { kind: "beast", choice: 0, rank: 2, attack: 5, dc: 13, modifier: 3, proficiency: 2 } }; }, "automated"],
    ["a Druid's Polymorph", tracked => { tracked.play.druid = { classId: "druid" as never, known: [], shape: { form: "guardian", hours: 1, worn: [] } }; }, "manual"],
    ["a Paladin's focus", tracked => { tracked.play.paladin = { owner: "paladin" as never, turn: {}, spells: [{ name: "Spirit Shroud", detail: "", focus: true } as never] }; }, "automated"],
    ["a Wizard's Alter Self", tracked => { tracked.play.wizards = [{ classId: "wizard" as never, alteration: "aquatic" as never }]; }, "automated"],
    ["a Monk's Darkness", tracked => { tracked.play.monk = { effects: [{ key: "darkness", label: "Darkness · Concentration", duration: "tenMinutes" } as never] } as never; }, "automated"],
  ])("%s kept on the sheet leaves it to the table, an earlier mark included", (_, track, rayStatus) => {
    const tracked = mira();
    track(tracked);
    for (const intent of [hold, bless]) {
      for (const marked of [false, true]) {
        const payment = { ...intent.payment, marked } as UsePayment;
        expect(reviewSheet(tracked, { ...intent, payment })).toMatchObject({ ok: false, refusal: { code: "modified" } });
      }
    }
    const offers = pcUseEntries(tracked);
    const status = (id: string) => offers.find(entry => entry.key === `spell:${CLERIC}:${id}`)?.coverage.status;
    // Guardian Polymorph blocks all casting. Other holds leave non-concentration spells available.
    expect([status("hold"), status("bless"), status("ray")]).toEqual(["manual", "manual", rayStatus]);
  });
});

describe("what the board gives each seat", () => {
  test("stabilization eligibility follows visible HP, death and the NPC’s death save setting", () => {
    const roster = normalizeRoster(state(2));
    const [actor, target] = roster.entityStates;
    const facts = (gm: boolean, deathSaves = true) => actionBoardFacts(roster, "run", gm, actor, [target],
      () => ({ name: "Scout", role: "npc", settings: { combat: { deathSaves } } })).participants[0];
    expect(facts(false)).not.toHaveProperty("canStabilize");
    expect(facts(true).canStabilize).toBe(false);
    target.currentHp = 0;
    target.stable = true;
    expect(facts(false)).not.toHaveProperty("canStabilize");
    expect(facts(true).canStabilize).toBe(true);
    expect(facts(true, false).canStabilize).toBe(false);
    roster.settings = { ...roster.settings, visibility: { ...roster.settings.visibility, monsterHp: "exact" } };
    expect(facts(false).canStabilize).toBe(true);
    target.displayName = "Stranger";
    expect(facts(false)).not.toHaveProperty("canStabilize");
    target.exhaustion = 6;
    expect(facts(true).canStabilize).toBe(false);
    target.exhaustion = 0;
    target.conditions = [{ name: "Dead", duration: null, startedOnRound: null }];
    expect(facts(true).canStabilize).toBe(false);
  });

  test("a Hex the caster concentrates on ends with that hold, but not for a creature that keeps it without", () => {
    const roster = normalizeRoster(state(4));
    const effects = changeEffects(normalizeEffects(roster), roster, { type: "apply", source: 0, preset: { name: "Hex", concentration: true },
      targets: [{ instanceId: 2 }, { instanceId: 3, overrides: { concentration: false } }] })!;
    const facts = (gm: boolean) => actionBoardFacts({ ...roster, effects }, "run", gm, roster.entityStates[0], roster.entityStates, () => undefined)
      .participants.map(({ hexed, hexHeld }) => [hexed, hexHeld]);
    const expected = [[undefined, undefined], [undefined, undefined], [true, true], [true, undefined]];
    expect([facts(true), facts(false)]).toEqual([expected, expected]);
  });

  test("the actor's own hold, and a creature's type for the GM alone", () => {
    const roster = normalizeRoster(state(3));
    const applied = changeEffects(normalizeEffects(roster), roster, { type: "apply", source: 0, targets: [{ instanceId: 2 }], preset: { name: "Hold", concentration: true } })!;
    const [actor] = roster.entityStates;
    const facts = (gm: boolean) => actionBoardFacts({ ...roster, effects: applied }, "run", gm, actor, roster.entityStates,
      id => ({ name: `${id}`, role: "creature", creatureType: id === 101 ? "beast" : null }));
    expect(facts(false).held).toEqual(heldConcentration(applied, 0));
    expect(facts(false).held?.applications).toHaveLength(1);
    expect(facts(true).participants.map(({ creatureType }) => creatureType)).toEqual([undefined, "beast", undefined]);
    expect(facts(false).participants.some(entry => "creatureType" in entry)).toBe(false);
  });
});

describe("the board at that moment", () => {
  const sheet = mira();
  const intent = sheetIntent(sheet, cure, slot(1), { kind: "heal", total: 10 }, [ally]);
  const issues = (...given: Parameters<typeof board>) => codes(previewOf(reviewSheet(sheet, intent, board(...given))));

  test("a later turn, someone else's turn, a stopped fight and an actor who cannot act all block it", () => {
    const later = { runId: "run", turnGeneration: 4, slotId: "actor:1" } as const;
    expect(issues("player", [ally], { turn: later })).toEqual(["turnChanged"]);
    expect(issues("player", [ally], { ownTurn: false })).toEqual(["notOwnTurn"]);
    expect(issues("player", [ally], { turn: null })).toEqual(["notRunning"]);
    expect(issues("player", [ally], {}, { conditions: [{ name: "Stunned" }] })).toEqual(["actorUnavailable"]);
    expect(issues("player", [ally], {}, { currentHp: 0 })).toEqual(["actorUnavailable"]);
  });

  test("a hidden, buried or reserved target reads the same, and stays in the draft", () => {
    const given = [[], [{ ...ally, inGrave: true }], [{ ...ally, inReserve: true }]].map(others => previewOf(reviewSheet(sheet, intent, board("player", others))));
    for (const preview of given) {
      expect(preview.issues).toEqual(given[0].issues);
      expect(codes(preview)).toEqual(["targetUnavailable"]);
      expect(preview.intent.targets).toEqual(intent.targets);
    }
  });

  test("a second copy of the character cannot use the sheet", () => {
    expect(reviewSheet(mira({ instanceId: 9 }), intent)).toMatchObject({ ok: false, refusal: { code: "unbound" } });
  });

  test("a target chosen twice and a save for a bystander are refused", () => {
    const twice = previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("fireball"), slot(3), { kind: "save", damage: 29, marks: [{ instanceId: 3, mark: "fail" }] }, [enemy, enemy])));
    expect(codes(twice)).toEqual(["repeatedTarget"]);
    const stray = previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("fireball"), slot(3), { kind: "save", damage: 29, marks: [{ instanceId: 3, mark: "fail" }, { instanceId: 2, mark: "fail" }] }, [enemy])));
    expect(codes(stray)).toEqual(["answer"]);
  });
});

describe("what is offered", () => {
  test("a sheet lists its reviewed uses with every slot that fits, spent ones as unavailable", () => {
    const entries = pcUseEntries(mira({ spent: { "slot:1": 4 } }));
    expect(entries.find(entry => entry.key === `spell:${CLERIC}:cure`)?.payments).toMatchObject([
      { payment: slot(1), castLevel: 1, current: 0, available: false }, { payment: slot(2), castLevel: 2, available: true }, { payment: slot(3), castLevel: 3, available: true },
    ]);
    expect(entries.find(entry => entry.key === WIND)).toMatchObject({ timing: "bonus action", coverage: { status: "automated" }, payments: [{ payment: use(), current: 2, available: true }] });
  });

  test("an unreviewed spell is listed with the reason it is left to the table", () => {
    const sheet = mira({ build: build => { build.spellSources[0].spells.push(sheetSpell("cure", "table-rule", { name: "Table Rule", magic: undefined })); } });
    expect(pcUseEntries(sheet).find(entry => entry.name === "Table Rule")).toMatchObject({ coverage: { status: "manual", reason: { code: "unsupported" } }, payments: [] });
  });
});

describe("a use read from a request", () => {
  const intent = sheetIntent(mira(), spell("fireball"), slot(3), { kind: "save", damage: 29, marks: [{ instanceId: 3, mark: "fail" }] }, [enemy]);

  const replaces: HeldConcentration = { source: 1, manual: false, applications: [{ id: 4, recipients: [8] }] };

  test("comes back as it was sent", () => {
    for (const sent of [intent, { ...sheetIntent(mira(), spell("bless"), slot(1), { kind: "buff" }, [ally]), replaces }, sheetIntent(mira(), wind, use(true), { kind: "heal", total: 9 }),
      creatureIntent(crawler(), { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [null, 3] } }, [enemy])]) {
      expect(parseUseIntent(JSON.parse(JSON.stringify(sent)))).toEqual({ ok: true, value: sent });
    }
  });

  test.each<[string, unknown, string]>([
    ["a result of the client's own", { ...intent, outcomes: [] }, "outcomes"],
    ["a payment that does not say whether it is marked", { ...intent, payment: { kind: "slot", poolId: "slot:3" } }, "payment.marked"],
    ["a mark that is neither pass nor fail", { ...intent, rolls: { kind: "save", marks: [{ instanceId: 3, mark: "yes" }] } }, "rolls.marks.0.mark"],
    ["a fractional total", { ...intent, rolls: { ...intent.rolls, damage: 2.5 } }, "rolls.damage"],
    ["a target without a template", { ...intent, targets: [{ instanceId: 3 }] }, "targets.0.templateId"],
    ["a buff with a result", { ...intent, rolls: { kind: "buff", total: 4 } }, "rolls.total"],
    ["agreement to end what no combatant holds", { ...intent, replaces: { ...replaces, source: "manual" } }, "replaces.source"],
    ["agreement without the manual flag", { ...intent, replaces: { source: 1, applications: [] } }, "replaces.manual"],
    ["agreement with a recipient that is no number", { ...intent, replaces: { ...replaces, applications: [{ id: 4, recipients: ["8"] }] } }, "replaces.applications.0.recipients.0"],
    ["agreement with a field of its own", { ...intent, replaces: { ...replaces, all: true } }, "replaces.all"],
    ["an empty agreement", { ...intent, replaces: null }, "replaces"],
  ])("%s is refused", (_, sent, path) => {
    const result = parseUseIntent(sent);
    expect(result.ok ? [] : result.issues.map(issue => issue.path)).toContain(path);
  });
});

describe("casting without a slot", () => {
  const target = participant(2);
  const atWill = { kind: "none" } as const;
  const cantrip = (level: number, extra?: Parameters<typeof mira>[0]) => mira({ ...extra, build: build => {
    build.classes[0].level = level - 4; // Wizard 1 and Fighter 3 also count.
    build.spellSources[0].spells.push(sheetSpell("fireBolt", "fireBolt"), sheetSpell("sacredFlame", "sacredFlame"));
    extra?.build?.(build);
  } });

  test.each([[5, 2], [10, 2], [11, 3], [17, 4]])("level %i scales by character level, doubles the dice on a critical and still requires GM review", (level, dice) => {
    const sheet = cantrip(level);
    const intent = sheetIntent(sheet, spell("fireBolt"), atWill, {
      kind: "attack", grade: "critical", damage: { by: "rolled", totals: [dice * 20] },
    }, [target]);
    const result = reviewSheet(sheet, intent, board("player", [target]), record("fireBolt"));
    expect(result).toMatchObject({ ok: true, preview: { route: "gm", status: "ready", use: {
      castLevel: 0, sheet: { kind: "command", command: { kind: "cast", payment: { kind: "atWill" } } },
      resolution: { damage: [{ roll: { text: `${dice}d10` }, critical: { text: `${2 * dice}d10` } }] },
    } } });
  });

  test("a cantrip uses no slot and refuses a marked one or a source that can no longer cast", () => {
    const sheet = cantrip(5);
    const intent = sheetIntent(sheet, spell("sacredFlame"), atWill, {
      kind: "save", damage: 10, marks: [{ instanceId: 2, mark: "pass" }],
    }, [target]);
    const check = (current: PcSheet, payment: UsePayment) =>
      reviewSheet(current, { ...intent, payment }, board("gm", [target]), record("sacredFlame"));
    expect(check(sheet, atWill)).toMatchObject({ ok: true, preview: { status: "ready",
      use: { resolution: { damage: { roll: { text: "2d8" } } } }, outcomes: [{ effect: { kind: "none" } }] } });
    expect(check(sheet, slot(1, true))).toMatchObject({ ok: false, refusal: { code: "resource" } });
    expect(check(cantrip(5, { commands: [] }), atWill)).toMatchObject({ ok: false, refusal: { code: "resource" } });
  });

  test("a cast that needs an Artificer focus stays on the sheet before a GM request is sent", () => {
    const sheet = cantrip(5, { build: build => {
      build.classes[0].origin = { name: "Artificer", book: "EFA", catalogId: 1, choices: [] };
    } });
    expect(pcUseEntries(sheet).find(entry => entry.name === "Fire Bolt")?.coverage).toMatchObject({
      status: "manual", reason: { code: "modified", message: expect.stringContaining("focus") },
    });
  });

  test("legacy Blessed Strikes can add damage to a cantrip even without a copied rule paragraph", () => {
    const sheet = cantrip(9, { build: build => {
      build.features.push(feature("strikes", "Blessed Strikes", "", { source: { name: "Blessed Strikes", book: "TCE" } }));
    } });
    expect(pcUseEntries(sheet).find(entry => entry.name === "Sacred Flame")?.coverage).toMatchObject({
      status: "manual", reason: { code: "modified", message: expect.stringContaining("Blessed Strikes") },
    });
  });

  test("a feature that still damages a creature on a successful cantrip save leaves it to the table", () => {
    const sheet = cantrip(6, { build: build => { build.features.push(feature("potent", "Potent Cantrip",
      "When a creature succeeds on its save against your cantrip, it takes half damage.")); } });
    expect(pcUseEntries(sheet).find(entry => entry.name === "Sacred Flame")?.coverage).toMatchObject({
      status: "manual", reason: { code: "modified" },
    });
  });
});

test("a higher Mass Healing Word shares one total across six allies, with one more die per level", () => {
  const sheet = mira({ build: build => {
    build.classes[0].level = 7;
    build.spellSources[0].spells.push(sheetSpell("massWord", "massWord"));
  } });
  const friends = Array.from({ length: 7 }, (_, i) => participant(i + 2, { affiliation: "party" }));
  const cast = (count: number) => previewOf(reviewSheet(sheet, sheetIntent(sheet, spell("massWord"), slot(4),
    { kind: "heal", total: 15 }, friends.slice(0, count)), board("player", friends), record("massWord")));
  const six = cast(6);
  expect(six).toMatchObject({ route: "direct", status: "ready", use: { resolution: { roll: { text: "3d4+3" } } } });
  expect(six.outcomes.map(o => o.effect)).toEqual(Array(6).fill({ kind: "heal", amount: 15 }));
  expect(codes(cast(7))).toContain("tooManyTargets");
});
