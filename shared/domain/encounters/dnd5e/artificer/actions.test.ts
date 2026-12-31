import { describe, expect, test } from "vitest";
import type { ArtificerAction, ArtificerItem, ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcBuild, PcClassId, PcCondition, PcFeature, PcInventoryRow, PcManualPoolId, PcSheet, PcSheetCommand, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { applyPcSheetCommand, calculatePcSheetPreview, previewPcSheetCommand, type PcCommandOptions, type PcCommandResult } from "../pcResources.js";
import { wizardBuild, wizardPlay } from "../pcWizard/fixtures.testSupport.js";
import { druidFixture, use as druidAction } from "../pcDruid/fixture.testSupport.js";
import { pcSpellMark, pcSpellPlaces, pcSpellPool } from "../pcSpellGrants.js";
import { pcReconcileSpellGrants } from "../pcAcquire/grants.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, projectPcSheet } from "../pcSheet.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { previewWorkshop, reconcileWorkshop } from "./build.js";
import { workshopGear } from "./benefits.js";
import { castingTools, rollBenefits } from "./casting.js";
import { recipe } from "./crafting.js";
import { allyStats } from "./companions.js";
import { artificerCasting, artificerOf } from "./rules.js";

const entity: DnD5eEntityDetails = {
  templateId: 5, name: "Ash", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 80, ac: 12,
  abilityScores: { str: 10, dex: 14, con: 12, int: 18, wis: 12, cha: 8 }, speeds: { walk: 30 },
  source: "homebrew", imported: false, locallyEdited: false,
};
const classId = "artisan" as PcClassId;
const sourceId = "casting" as PcSpellSourceId;
const homunculus = "servant" as PcSpellId;
const blade: ArtificerItem = { id: 12, name: "+1 Dagger", source: "XDMG", plans: ["weapon-1"], baseId: 5, baseName: "Dagger",
  baseCostCp: 200, category: "melee weapon", rarity: "uncommon" };
const stock = [{ rowId: "blade", name: "Dagger", itemId: 5, quantity: 2 }];
type Grant = string | [name: string, key: string, count?: number];

function character(specialist: string, level: number, grants: Grant[], state: Partial<ArtificerState> = {}, inventory: PcInventoryRow[] = []) {
  const book = specialist === "Reanimator" ? "RHW" : "EFA";
  const build: PcBuild = {
    ...initialPcBuild(entity), skills: { arcana: { rank: "proficient" } },
    training: { armor: [], weapons: [], tools: ["Smith's Tools", "Tinker's Tools", "Alchemist's Supplies", "Herbalism Kit"], languages: [] },
    classes: [{ id: classId, level, hitDie: 8, origin: { name: "Artificer", book: "EFA", catalogId: 1, choices: [] },
      subclass: { name: specialist, book, catalogId: 2, choices: [] }, spellcasting: "half" }],
    spellSources: [{ id: sourceId, origin: { name: "Artificer" }, classId, ability: "int", spells: [
      { id: homunculus, spellId: 92, name: "Homunculus Servant", source: "EFA", level: 2, availability: "alwaysPrepared", ritual: true },
      { id: "spare" as PcSpellId, spellId: 93, name: "Spare the Dying", source: "XPHB", level: 0, availability: "alwaysPrepared" },
    ] }],
    features: [], pools: [],
  };
  for (const [at, grant] of grants.entries()) {
    const [name, key, amount = 1] = typeof grant === "string" ? [grant] : grant;
    const source = { name, book, catalogId: 10 + at };
    const id = key as PcManualPoolId;
    const feature: PcFeature = { id: `feature-${at}` as PcFeature["id"], name, source, classId, category: "subclass", choices: [], paragraphs: [] };
    if (key) {
      feature.poolIds = [id];
      build.pools.push({ id, source, label: name, resourceKey: key, capacity: amount, scaling: { kind: "fixed", amount, classId },
        recovery: [{ on: "long", kind: "all" }, ...(key === "flash-of-genius" ? [{ on: "short", kind: "fixed", amount: 1, fromLevel: 14 } as const] : [])] });
    }
    build.features.push(feature);
  }
  const play = { ...initialPcPlayState(), artificer: { classId, ...state } };
  play.coins.pp = 21;
  return projectPcSheet({ entity, build, inventory, currentHp: 15, play,
    context: { campaignId: 1, authority: { kind: "persistent" }, capabilities: { commands: ["artificer", "rest", "cast", "damage", "cauldron"], liveActions: false, editBuild: true } },
  });
}

function saved(sheet: PcSheet, result: PcCommandResult) {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({ entity, build: result.change.build ?? sheet.build, context: sheet.context, play: result.change.play ?? sheet.play,
    revisions: result.revisions, currentHp: result.change.currentHp ?? sheet.vitals.currentHp, inventory: result.change.items ?? sheet.inventory.items });
}

function attempt(sheet: PcSheet, action: ArtificerAction, options: PcCommandOptions = { artificer: { items: [blade], spells: [] } }) {
  const command: PcSheetCommand = { kind: "artificer", action, expected: sheet.revisions };
  const validated = validatePcSheetCommand(command);
  if (!validated.ok) throw new Error(JSON.stringify(validated.issues));
  let id = sheet.revisions.inventory;
  return applyPcSheetCommand(sheet, command, { ...options, newRowId: () => `r-fresh-${++id}` });
}
const act = (sheet: PcSheet, action: ArtificerAction, options?: PcCommandOptions) => saved(sheet, attempt(sheet, action, options));
const rest = (sheet: PcSheet, kind: "short" | "long" = "long") =>
  saved(sheet, applyPcSheetCommand(sheet, { kind: "rest", rest: { kind, completed: true }, expected: sheet.revisions }));
const allies = (sheet: PcSheet) => sheet.play.artificer?.companions ?? [];

describe("The workshop follows accepted class features", () => {
  test("multiple swaps stay on the original records, keep feature and other-class spells, and obey Artificer rather than shared slots", () => {
    const base = character("Cartographer", 3, ["Spellcasting"], { rest: "long" });
    const [entry] = base.build.classes;
    const first = "first" as PcSpellId;
    const second = "second" as PcSpellId;
    const known = "cantrip" as PcSpellId;
    const classSpells = [first, second, known];
    const wizard = "wizard" as PcClassId;
    const wizardSpell = "repeated-name" as PcSpellId;
    const build: PcBuild = {
      ...base.build,
      classes: [{ ...entry, origin: { ...entry.origin, applied: classSpells.map(id => pcSpellMark(id, "level", 1, "classLevel")) },
        rules: { spellcasting: { ability: "int", progression: "half", roundUp: true, preparation: "prepared", countByLevel: [2, 3, 4] } } },
        { id: wizard, hitDie: 6, level: 3, origin: { name: "Wizard", choices: [] }, spellcasting: "full" }],
      levels: [{ level: 1, classId, spells: [1, 2, 3] }],
      spellSources: [{ ...base.build.spellSources[0], spells: [
        ...base.build.spellSources[0].spells,
        { id: first, spellId: 1, level: 1, name: "Grease", availability: "preparable" },
        { id: second, spellId: 2, level: 1, name: "Jump", availability: "preparable" },
        { id: known, spellId: 3, level: 0, name: "Fire Bolt", availability: "learned" },
      ] }, { id: "other" as PcSpellSourceId, origin: { name: "Wizard" }, classId: wizard, spells: [
        { id: wizardSpell, spellId: 4, level: 1, name: "Alarm", availability: "preparable", inSpellbook: true },
      ] }],
    };
    const sheet = projectPcSheet({ entity, build, context: base.context, play: { ...base.play, preparedSpellIds: [first, second, wizardSpell] } });
    expect(sheet.calculated.effectiveCasterLevel).toBe(5);
    const spell = { level: 1, source: "XPHB", concentration: false };
    const options: PcCommandOptions = { artificer: { items: [], spells: [{ ...spell, level: 0, id: 6, name: "Acid Splash" }],
      preparations: [{ ...spell, id: 4, name: "Alarm", ritual: true }, { ...spell, id: 5, name: "Cure Wounds" }, { ...spell, id: 7, name: "Web", level: 2 }] } };
    for (const [from, spellId] of [[first, 7], [wizardSpell, 5], [homunculus, 5], [known, 5]] as const) {
      expect(attempt(sheet, { type: "prepare", changes: [{ from, spellId }] }, options).ok).toBe(false);
    }
    const prepared = act(sheet, { type: "prepare", changes: [{ from: first, spellId: 4 }, { from: second, spellId: 5 }] }, options);
    const swapped = act(prepared, { type: "swapCantrip", from: known, spellId: 6 }, options);
    expect(swapped.calculated.spells.find(row => row.id === first)).toMatchObject({ prepared: true, name: "Alarm", ritual: true });
    expect(swapped.build.spellSources[1]).toEqual(build.spellSources[1]);
    expect(swapped.build.levels?.[0].spells).toEqual([4, 5, 6]);
    expect(pcReconcileSpellGrants(swapped.build, swapped.build).spellSources).toEqual(swapped.build.spellSources);
    const undone = pcReconcileSpellGrants(swapped.build, { ...swapped.build, levels: [] });
    expect(undone.spellSources.flatMap(row => row.spells.map(spell => spell.id))).toEqual([homunculus, "spare", wizardSpell]);
  });

  test("a paid pair of cannons takes two slots atomically, can protect and attack independently and expires after an hour", () => {
    const sheet = character("Artillerist", 15, [["Eldritch Cannon", "eldritch-cannon"], "Explosive Cannon", "Fortified Position"]);
    const pair = { type: "createCompanion", kind: "cannon", tools: true, size: "Small", twin: true, secondSize: "Tiny", secondCarried: true } as const;
    const free = act(sheet, pair);
    expect(allies(free)).toMatchObject([{ size: "Small", hp: 75 }, { size: "Tiny", carried: true }]);
    expect(attempt(free, pair).ok).toBe(false);
    const fired = act(free, { type: "activate", modes: ["Protector", "Force Ballista"], protector: [{ roll: 9 }], self: { cannon: 1 } });
    expect([fired.vitals.tempHp, ...allies(fired).map(ally => ally.tempHp)]).toEqual([13, 13, undefined]);
    const blown = act(fired, { type: "companion", index: 0, operation: "detonate" });
    expect(allies(blown)).toHaveLength(1);
    const empty = rest(blown, "short");
    expect(allies(empty)).toHaveLength(0);
    expect(attempt(empty, pair).ok).toBe(false);
    expect(attempt(empty, { ...pair, slot: "slot:1" }).ok).toBe(false);
    const oneLeft = { ...empty, play: { ...empty.play, spent: { ...empty.play.spent, "slot:4": 1 } } };
    expect(attempt(oneLeft, { ...pair, slot: "slot:4", secondSlot: "slot:4" }).ok).toBe(false);
    expect(oneLeft.play.spent["slot:4"]).toBe(1);
    const paid = act(empty, { ...pair, slot: "slot:1", secondSlot: "slot:1" });
    expect(paid.play.spent["slot:1"]).toBe(2);
    expect(allies(act(rest(paid), pair))).toHaveLength(2);
  });

  test("each Protector burst uses its own roll and cannon choice, and the owner chooses a burst or keeps existing HP", () => {
    const base = character("Artillerist", 15, ["Eldritch Cannon", "Fortified Position"], {
      companions: [{ kind: "cannon", hp: 65, tempHp: 13 }, { kind: "cannon", hp: 55, tempHp: 12 }],
    });
    const sheet = { ...base, play: { ...base.play, tempHp: 8 } };
    const shots: Extract<ArtificerAction, { type: "activate" }> = {
      type: "activate", modes: ["Protector", "Protector"], self: { cannon: 1, tempHp: "replace" },
      protector: [{ roll: 4, tempHp: "replace" }, { roll: 16, tempHp: "keep" }],
    };
    expect(attempt(sheet, { ...shots, self: { cannon: 2 } }).ok).toBe(false);
    expect(attempt(sheet, { ...shots, protector: [{ roll: 4 }, { roll: 16, tempHp: "replace" }] }).ok).toBe(false);
    const fired = attempt(sheet, shots);
    expect(fired).toMatchObject({ ok: true, change: { replacedTempHp: true } });
    const first = saved(sheet, fired);
    expect([first.vitals.tempHp, ...allies(first).map(ally => ally.tempHp)]).toEqual([8, 8, 12]);
    const keep = attempt(first, { ...shots, self: { cannon: 2, tempHp: "keep" } });
    expect(keep).toMatchObject({ ok: true, change: { play: { tempHp: 8 } } });
    expect(keep).not.toHaveProperty("change.replacedTempHp");
    const second: typeof shots = { ...shots, modes: ["Protector"], second: true, protector: shots.protector!.slice(1) };
    expect(attempt(first, second).ok).toBe(false);
    const changed = act(first, { ...second, self: { cannon: 2, tempHp: "replace" } });
    expect(changed.vitals.tempHp).toBe(20);
    expect(attempt(changed, shots)).toMatchObject({ ok: true, change: { replacedTempHp: true, play: { tempHp: 8 } } });
    const live: PcSheet = { ...sheet, context: { ...sheet.context, authority: { kind: "other-scope" } } };
    const advice = attempt(live, { ...shots, self: { cannon: 2 } });
    expect(advice).toMatchObject({ ok: true, change: { play: { tempHp: 8, artificer: { last: expect.stringContaining("20 temporary HP on the live board") } } } });
    expect(advice).not.toHaveProperty("change.replacedTempHp");
  });

  test.each([4, 9, 12])("Guardian with %i temporary HP can decline or accept a new grant and only loses its own field on doffing", tempHp => {
    const suit: PcInventoryRow = { rowId: "suit", name: "Plate", category: "heavy armor", quantity: 1, equipped: true };
    const base = character("Armorer", 9, ["Arcane Armor", "Guardian"], { armor: suit.rowId }, [suit]);
    const sheet = { ...base, play: { ...base.play, tempHp } };
    const field = { type: "defensiveField" } as const;
    const doff = (pc: PcSheet) => workshopGear(pc.play, [{ ...suit, equipped: false }]);
    expect(validatePcSheetCommand({ kind: "artificer", expected: sheet.revisions, action: { ...field, replacedTempHp: true } }).ok).toBe(false);
    expect(attempt(sheet, field).ok).toBe(false);
    const kept = attempt(sheet, { ...field, tempHp: "keep" });
    expect(kept).not.toHaveProperty("change.replacedTempHp");
    expect(doff(saved(sheet, kept)).tempHp).toBe(tempHp);
    const accepted = attempt(sheet, { ...field, tempHp: "replace" });
    expect(accepted).toMatchObject({ ok: true, change: { replacedTempHp: true, play: { tempHp: 9, artificer: { field: 9 } } } });
    const raised = saved(sheet, accepted);
    expect(doff(raised).tempHp).toBe(0);
    const hit = applyPcSheetCommand(raised, { kind: "damage", amount: 3, expected: raised.revisions });
    expect(hit).not.toHaveProperty("change.replacedTempHp");
    const partial = saved(raised, hit);
    expect(partial.vitals.tempHp).toBe(6);
    expect(doff(act(partial, { ...field, tempHp: "keep" })).tempHp).toBe(0);
    const depleted = saved(partial, applyPcSheetCommand(partial, { kind: "damage", amount: 6, expected: partial.revisions }));
    expect(depleted.play.artificer?.field).toBeUndefined();
    const fresh = attempt(depleted, field);
    expect(fresh).toMatchObject({ ok: true, change: { play: { tempHp: 9, artificer: { field: 9 } } } });
    expect(fresh).not.toHaveProperty("change.replacedTempHp");
  });

  test.each([{ field: 9 }, { fieldOnReset: 9 }])("the opening Field follows the suit through Build changes (%o)", field => {
    const suit: PcInventoryRow = { rowId: "suit", name: "Plate", category: "heavy armor", quantity: 1, equipped: true };
    const before = character("Armorer", 9, ["Arcane Armor", "Guardian"], { armor: suit.rowId, ...field }, [suit]);
    const play = { ...before.play, tempHp: 6 };
    const save = (next: PcBuild) => reconcileWorkshop(before.build, next, play, [suit]).play;
    expect(save({ ...before.build, progressionNotes: "New session" }).tempHp).toBe(6);
    const changed = character("Armorer", 9, ["Arcane Armor", "Infiltrator"]).build;
    const lower = character("Armorer", 2, []).build;
    delete lower.classes[0].subclass;
    for (const next of [changed, lower, initialPcBuild(entity)]) {
      const after = save(next);
      expect(after.tempHp).toBe(0);
      expect(after.artificer?.field).toBeUndefined();
      expect(after.artificer?.fieldOnReset).toBeUndefined();
    }
    expect(save(before.build).tempHp).toBe(6);
  });

  test("Reanimation chooses modifications when built, heals from Lightning, bursts on transfer and charges for a replacement", () => {
    const grants: Grant[] = [["Reanimated Companion", "reanimated-companion"], "Refined Reanimation", "Improved Reanimation", ["Reanimator's Skill Set", "jolt-to-life", 4]];
    const sheet = character("Reanimator", 15, grants);
    const make = { type: "createCompanion", kind: "companion", tools: true } as const;
    expect(attempt(sheet, { ...make, modifications: ["Moist", "Moist", "Bloated"] }).ok).toBe(false);
    expect(attempt(character("Reanimator", 5, grants), { ...make, modifications: ["Gaunt"] }).ok).toBe(false);
    const made = act(sheet, { ...make, modifications: ["Moist", "Gaunt", "Bloated"] });
    const owner = artificerOf(made.build)!;
    const stats = allyStats(allies(made)[0], owner, artificerCasting(made, owner));
    expect([stats.ac, stats.max, stats.type, stats.speed, stats.burst]).toEqual([14, 80, "Large Undead", expect.stringContaining("Swim 45"), expect.stringContaining("4d4 +4")]);
    const hurt = act(made, { type: "companion", index: 0, operation: "damage", amount: 55 });
    const healed = act(hurt, { type: "companion", index: 0, operation: "lightning", amount: 7 });
    const transfer = act(healed, { type: "companion", index: 0, operation: "transfer" });
    expect([allies(transfer), transfer.vitals.currentHp]).toEqual([[], 47]);
    expect(attempt(transfer, { ...make, modifications: ["Moist", "Gaunt", "Bloated"] }).ok).toBe(false);
    const again = act(transfer, { ...make, slot: "slot:1", modifications: ["Arcane Conduit", "Ferocity", "Gaunt"] });
    const result = attempt(again, { type: "joltToLife", target: "Dara", cast: { focus: "held:tinker's tools", conduit: true } });
    expect(result).toMatchObject({ ok: true, change: { castsSpell: true } });
    const jolt = saved(again, result);
    expect(jolt.play.artificer?.last).toContain("3d4");
    expect(jolt.play.spent["slot:1"]).toBe(1);
    expect(jolt.play.artificer?.last).toContain("Cast from your companion’s space");
    const boost = { type: "bonus", benefit: "Arcane Conduit", roll: 7, effect: "Necromancy damage" } as const;
    expect(attempt(jolt, boost).ok).toBe(false);
    expect(attempt(jolt, { ...boost, within120: true }).ok).toBe(true);
    expect(allies(rest(jolt))).toHaveLength(0);
  });

  test("death ends Arcane Armor without a replica and triggers the companion's Death Burst", () => {
    const armor = character("Armorer", 9, ["Guardian", "Arcane Armor"], { armor: "plate", stature: "Large" },
      [{ rowId: "plate", quantity: 1, name: "Plate", category: "heavy armor", equipped: true }]);
    const raised = act(armor, { type: "defensiveField" });
    const died = act(raised, { type: "death", expiry: [] });
    expect(died.play.artificer).toMatchObject({ armor: null, last: "Arcane Armor ends" });
    expect(died.play.artificer?.field).toBeUndefined();
    expect(died.vitals.tempHp).toBe(0);
    expect(died.revisions.inventory).toBe(raised.revisions.inventory);
    expect(attempt(died, { type: "defensiveField" }).ok).toBe(false);
    const reanimator = character("Reanimator", 9, ["Reanimated Companion", "Improved Reanimation"], {
      companions: [{ kind: "companion", hp: 50, modifications: ["Gaunt", "Bloated"] }, { kind: "homunculus", hp: 15 }],
    });
    const ended = act(reanimator, { type: "death", expiry: [] });
    expect(ended.play.artificer?.last).toContain("Death Burst");
    expect(ended.play.artificer?.last).toContain("4d4 +4");
    expect(allies(ended)).toEqual([{ kind: "homunculus", hp: 15 }]);
  });

  test("death rolls a separate expiry per replica and days release the correct inventory copy and attunement", () => {
    const copy = { kind: "replica", plan: "bag of holding", rarity: "uncommon", armor: false } as const;
    const gear = [1, 2].map(made => ({ rowId: String(made), quantity: 1, name: "Bag of Holding",
      copy: { artificer: { ...copy, made }, ...(made === 1 && { attuned: true as const }) } }));
    const sheet = character("Battle Smith", 9, ["Replicate Magic Item"], {}, gear);
    const expiry = [{ rowId: "2", days: 3 }, { rowId: "1", days: 1 }];
    expect(attempt(sheet, { type: "death", expiry: [expiry[0], expiry[0]] }).ok).toBe(false);
    const timed = act(sheet, { type: "death", expiry });
    expect(timed.inventory.items.map(row => row.copy?.artificer)).toMatchObject([{ days: 1 }, { days: 3 }]);
    const next = act(timed, { type: "day" });
    expect(next.inventory.items).toMatchObject([{ rowId: "2", copy: { artificer: { days: 2 } } }]);
    expect(next.calculated.attunement.used).toBe(0);
    expect(next.play.artificer?.last).toContain("contents");
  });

  test("Repair cannot revive the defender. Revival costs a slot and preserves its spent repairs. Arcane Jolt is once per turn", () => {
    const base = character("Battle Smith", 9, ["Steel Defender", "Extra Attack", ["Arcane Jolt", "arcane-jolt", 4]]);
    const ally = { type: "companion", index: 0 } as const;
    const made = act(base, { type: "createCompanion", kind: "defender", tools: true });
    const repaired = act(act(made, { ...ally, operation: "damage", amount: 23 }), { ...ally, operation: "repair", amount: 7 });
    expect(allies(repaired)[0].hp).toBe(38);
    const lost = act(repaired, { ...ally, operation: "damage", amount: 38 });
    expect(attempt(lost, { ...ally, operation: "repair", amount: 5 }).ok).toBe(false);
    expect(attempt(lost, { ...ally, operation: "revive", slot: "slot:1" }).ok).toBe(false);
    const back = act(lost, { ...ally, operation: "revive", withinHour: true, slot: "slot:1" });
    expect(allies(back)[0]).toMatchObject({ hp: 50, repairs: 1 });
    const jolt = { type: "jolt", mode: "healing", target: "You", amount: 10 } as const;
    const used = act(back, jolt);
    expect(used.vitals.currentHp).toBe(25);
    expect(attempt(used, jolt).ok).toBe(false);
    expect(act(act(used, { type: "newTurn" }), jolt).vitals.currentHp).toBe(35);
  });

  test("the chosen focus qualifies the roll, and a fresh cast and a fresh turn renew different bonuses", () => {
    const base = character("Alchemist", 15, ["Alchemical Savant", "Chemical Mastery"]);
    const source = base.build.spellSources[0];
    const fire = "fire" as PcSpellId;
    const sheet = projectPcSheet({ entity, play: base.play, context: base.context,
      build: { ...base.build, spellSources: [{ ...source, spells: [
        { name: "Fire Bolt", id: fire, level: 0, availability: "learned" },
      ] }] } });
    const focus = "held:alchemist's supplies";
    const command = { kind: "cast", payment: { kind: "atWill" }, sourceId, spellId: fire, expected: sheet.revisions, artificer: { focus } } as const;
    const noFocus = { ...command, artificer: undefined };
    expect(previewPcSheetCommand(sheet, noFocus).ok).toBe(true);
    expect(applyPcSheetCommand(sheet, noFocus).ok).toBe(false);
    const savant = { type: "bonus", benefit: "Alchemical Savant", roll: 13, effect: "Fire damage" } as const;
    const eruption = { type: "bonus", benefit: "Alchemical Eruption", roll: 13, dice: 7, effect: "Fire damage", ownTurn: true } as const;
    expect(validatePcSheetCommand(command).ok).toBe(true);
    expect(applyPcSheetCommand(sheet, { ...command, artificer: { focus: "stale" } }).ok).toBe(false);
    expect(applyPcSheetCommand(sheet, { ...command, artificer: { focus, conduit: true } }).ok).toBe(false);
    const other = saved(sheet, applyPcSheetCommand(sheet, { ...command, artificer: { focus: "held:tinker's tools" } }));
    expect(attempt(other, savant).ok).toBe(false);
    const cast = saved(sheet, applyPcSheetCommand(sheet, command));
    expect(attempt(cast, { ...savant, effect: undefined }).ok).toBe(false);
    const used = act(cast, savant);
    expect(used.play.artificer?.last).toContain("13 +4 = 17");
    expect(attempt(used, savant).ok).toBe(false);
    expect(attempt(used, { ...eruption, dice: 1 }).ok).toBe(false);
    expect(attempt(used, { ...eruption, ownTurn: undefined }).ok).toBe(false);
    const added = act(used, eruption);
    expect(applyPcSheetCommand(added, { ...noFocus, expected: added.revisions }).ok).toBe(false);
    expect(attempt(added, savant).ok).toBe(false);
    const second = saved(added, applyPcSheetCommand(added, { ...command, expected: added.revisions }));
    expect(attempt(second, savant).ok).toBe(true);
    expect(attempt(second, eruption).ok).toBe(false);
    expect(attempt(act(second, { type: "newTurn" }), eruption).ok).toBe(true);
  });

  test("Artificer Initiate's selected tool can trigger Savant, but never Eruption, on another Intelligence spell", () => {
    const sheet = character("Alchemist", 15, ["Alchemical Savant", "Chemical Mastery"]);
    const id = "initiate" as PcFeature["id"];
    const feature: PcFeature = {
      category: "feat", id, name: "Artificer Initiate", source: { name: "Artificer Initiate", book: "TCE", catalogId: 42 },
      choices: [{ key: "tool-1-anyArtisansTool", selections: [{ key: "tool:alchemist-s-supplies", label: "Alchemist's Supplies" }] }],
      paragraphs: [],
    };
    const origin = { name: "Wizard" };
    const sourceId = "wizard" as PcSpellSourceId;
    const spellId = "fire" as PcSpellId;
    const wizard = (ability: "int" | "cha", feat = feature) => projectPcSheet({ entity, play: sheet.play, context: sheet.context,
      build: { ...sheet.build, features: [...sheet.build.features, feat], spellSources: [...sheet.build.spellSources,
        { id: sourceId, origin, ability, spells: [{ name: "Fire Bolt", id: spellId, level: 0, availability: "learned" }] },
      ] } });
    const base = wizard("int");
    const command = { kind: "cast", payment: { kind: "atWill" }, sourceId, spellId, expected: base.revisions,
      artificer: { focus: "held:alchemist's supplies" } } as const;
    const next = saved(base, applyPcSheetCommand(base, command));
    expect(rollBenefits(next, artificerOf(next.build)!).map(row => row.key)).toEqual(["Alchemical Savant"]);
    expect(applyPcSheetCommand(wizard("cha"), command).ok).toBe(false);
    expect(applyPcSheetCommand(wizard("cha"), { ...command, artificer: undefined }).ok).toBe(true);
    expect(applyPcSheetCommand(wizard("int", { ...feature, choices: [] }), command).ok).toBe(false);
    expect(applyPcSheetCommand(wizard("int", { ...feature, source: { ...feature.source, applied: ["effect.artificer=custom"] } }), command).ok).toBe(false);
    expect(applyPcSheetCommand(base, { ...command, artificer: { focus: "held:smith's tools" } }).ok).toBe(false);
  });

  test("Refined Reanimation waives materials only on the free grant and Conduit works across spell sources", () => {
    const sheet = character("Reanimator", 15, ["Refined Reanimation"], {
      companions: [{ kind: "companion", hp: 45, modifications: ["Arcane Conduit", "Ferocity", "Bloated"] }],
    });
    const raise = { ...sheet.calculated.spells[0], name: "Raise Dead", level: 5 };
    const tools = castingTools(sheet, { ...raise, freeUsePoolId: "unique" as PcManualPoolId, withSlot: false });
    expect(tools?.noMaterial).toBe(true);
    expect(tools?.focuses.map(row => row.label)).not.toContain("Thieves' Tools · in hand");
    expect(castingTools(sheet, raise)?.noMaterial).toBe(false);
    const other = { ...raise, sourceId: "bard" as PcSpellSourceId };
    expect(castingTools(sheet, other)).toMatchObject({ conduit: true, artificer: false });
    sheet.calculated.spells = [other];
    const state = { ...sheet.play.artificer!, cast: { spellId: other.id, focus: "other" } };
    expect(rollBenefits({ ...sheet, play: { ...sheet.play, artificer: state } }, artificerOf(sheet.build)!)).toEqual([]);
  });

  test("Superior Atlas needs a carried map and no tool for its free Find the Path", () => {
    const base = character("Cartographer", 15, ["Superior Atlas"]);
    const feature = base.build.features[0];
    const id = "path" as PcSpellId;
    feature.source.applied = [pcSpellMark(id, "atlas", 15, "classLevel")];
    const spell = { id, spellId: 943, level: 6, name: "Find the Path", source: "XPHB", availability: "alwaysPrepared" } as const;
    const terms = { kind: "limited", per: "spell", capacity: { kind: "fixed", uses: 1 }, recovery: "long" } as const;
    const pool = pcSpellPool(`feature:${feature.id}`, feature.source, spell, "atlas",
      { spellGrant: { groupId: "atlas", terms, withSlot: false } })!;
    base.build.pools.push(pool);
    base.build.spellSources[0].spells.push({ ...spell, binding: { ...terms, withSlot: false, poolId: pool.id }, freeUsePoolId: pool.id });
    const command = { kind: "cast", sourceId, spellId: id, payment: { kind: "freeUse", poolId: pool.id }, expected: base.revisions } as const;
    expect(applyPcSheetCommand(base, command).ok).toBe(false);
    const mapped = { ...base, play: { ...base.play, artificer: { ...base.play.artificer!, maps: ["You", "Scout"] } } };
    const cast = saved(mapped, applyPcSheetCommand(mapped, command));
    expect(cast.play.artificer?.cast).toMatchObject({ spellId: id, focus: "map" });
    expect(cast.play.spent).toEqual({ [pool.id]: 1 });
    expect(applyPcSheetCommand(cast, { ...command, expected: cast.revisions }).ok).toBe(false);
  });

  test("Chemical Mastery pays once, requires the Alchemist focus and keeps withdrawn vials after its ten minutes", () => {
    const base = character("Alchemist", 15, ["Chemical Mastery"]);
    const feature = base.build.features[0];
    const id = "potions" as PcSpellId;
    feature.source.applied = [pcSpellMark(id, "cauldron", 15, "classLevel")];
    const spell = { id, spellId: 942, level: 6, name: "Tasha's Bubbling Cauldron", source: "XPHB", availability: "alwaysPrepared" } as const;
    const terms = { kind: "limited", per: "spell", capacity: { kind: "fixed", uses: 1 }, recovery: "long" } as const;
    const pool = pcSpellPool(`feature:${feature.id}`, feature.source, spell, "cauldron",
      { spellGrant: { groupId: "cauldron", terms, withSlot: false } })!;
    base.build.pools.push(pool);
    base.build.spellSources[0].spells.push({ ...spell, binding: { ...terms, withSlot: false, poolId: pool.id }, freeUsePoolId: pool.id });
    const sheet = projectPcSheet({ entity, play: base.play, context: base.context, build: base.build });
    const potion = { id: 41, name: "Potion of Growth", source: "XDMG", category: "potion", rarity: "uncommon" };
    const options = { cauldronSpell: true, potion, newRowId: () => "withdrawn" } as const;
    const command = { kind: "cast", sourceId, spellId: id, potionId: potion.id, payment: { kind: "freeUse", poolId: pool.id },
      artificer: { focus: "held:alchemist's supplies" }, expected: sheet.revisions } as const;
    const cauldron = sheet.calculated.spells.find(row => row.id === id)!;
    expect(castingTools(sheet, cauldron)).toMatchObject({ noMaterial: true, focuses: [{ key: command.artificer.focus }] });
    expect(applyPcSheetCommand(sheet, command).ok).toBe(false);
    expect(applyPcSheetCommand(sheet, { ...command, artificer: undefined }, options).ok).toBe(false);
    expect(applyPcSheetCommand(sheet, { ...command, artificer: { focus: "held:tinker's tools" } }, options).ok).toBe(false);
    const brewed = saved(sheet, applyPcSheetCommand(sheet, command, options));
    expect(brewed.play.spent).toEqual({ [pool.id]: 1 });
    expect(brewed.play.cauldron?.remaining).toBe(4);
    const serve = (before: PcSheet, action: Extract<PcSheetCommand, { kind: "cauldron" }>["action"]) =>
      applyPcSheetCommand(before, { kind: "cauldron", action, expected: before.revisions }, options);
    const draw = { type: "withdraw" } as const;
    const carried = saved(brewed, serve(brewed, draw));
    const gone = saved(carried, serve(carried, { type: "expire" }));
    expect(serve(gone, draw).ok).toBe(false);
    expect(gone.inventory.items).toMatchObject([{ rowId: "withdrawn", itemId: 41, quantity: 1, copy: { cauldron: true } }]);
    const given = saved(gone, serve(gone, { type: "give", rowId: "withdrawn", ally: "Scout" }));
    expect(given.inventory.items).toHaveLength(0);
    expect(given.play.cauldron?.allies).toEqual(["Scout"]);
    expect(serve(given, { type: "consumed", index: 1 }).ok).toBe(false);
    const used = saved(given, serve(given, { type: "consumed", index: 0 }));
    expect(used.play.cauldron?.allies).toHaveLength(0);
    const repeat = (pc: PcSheet) => applyPcSheetCommand(pc, { ...command, expected: pc.revisions }, options);
    expect(repeat(rest(used, "short")).ok).toBe(false);
    expect(repeat(rest(used)).ok).toBe(true);
  });

  test("casting Homunculus Servant replaces the old creature at the paid rank while an ordinary ritual spends no slot", () => {
    const base = character("Cartographer", 9, []);
    const cast = { kind: "cast", sourceId, spellId: homunculus, artificer: { focus: "held:tinker's tools" } } as const;
    const refused = applyPcSheetCommand(base, { ...cast, artificer: undefined, payment: { kind: "slot", poolId: "slot:3" }, expected: base.revisions });
    expect(refused).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect([base.play.spent, allies(base)]).toEqual([{}, []]);
    const paid = saved(base, applyPcSheetCommand(base, { ...cast, payment: { kind: "slot", poolId: "slot:3" }, expected: base.revisions }));
    expect(allies(paid)).toMatchObject([{ spellLevel: 3, hp: 20 }]);
    const ritual = saved(paid, applyPcSheetCommand(paid, { ...cast, payment: { kind: "ritual" }, expected: paid.revisions }));
    expect(allies(ritual)).toMatchObject([{ spellLevel: 2, hp: 15 }]);
    expect(ritual.play.spent).toEqual({ "slot:3": 1 });
  });
});

describe("Specialists check the actual spell and roll", () => {
  const alchemist = character("Alchemist", 17, ["Alchemical Savant", "Chemical Mastery"]);
  const engineer = character("Artillerist", 17, ["Arcane Firearm"], { firearm: "wand" }, [{ name: "Wand", rowId: "wand", quantity: 1 }]);
  const reanimator = character("Reanimator", 17, ["Strange Modifications"], {
    companions: [{ kind: "companion", hp: 47, modifications: ["Arcane Conduit"] }],
  });
  const acid = "Acid damage";
  const fire = "Fire damage";
  const savant = { type: "bonus", benefit: "Alchemical Savant", roll: 6 } as const;
  const eruption = { type: "bonus", benefit: "Alchemical Eruption", roll: 6, dice: 7, ownTurn: true } as const;
  const conduit = { type: "bonus", benefit: "Arcane Conduit", roll: 6, within120: true } as const;

  function cast(base: PcSheet, name: string, school: string, damage: string[], level: number, fromCompanion = false) {
    const id = "testing" as PcSpellId;
    const source = name === "Absorb Elements" ? "XGE" : name === "Spirit Lantern" ? "AU" : "XPHB";
    const imported = { id, name, level, spellId: 21, source, availability: "alwaysPrepared" as const,
      magic: { school, damage, castingUnit: "action" as const } };
    const sheet = projectPcSheet({ entity, play: base.play, context: base.context, inventory: base.inventory.items, build: { ...base.build,
      spellSources: [{ ...base.build.spellSources[0], spells: [imported] }] } });
    const payment = level === 0 ? { kind: "atWill" as const } : { kind: "slot" as const, poolId: `slot:${level}` as const };
    const result = applyPcSheetCommand(sheet, { kind: "cast", sourceId, spellId: id, payment, expected: sheet.revisions, artificer: {
      focus: base.play.artificer?.firearm ?? "held:alchemist's supplies", ...fromCompanion && { conduit: true },
    } });
    expect(result).toMatchObject({ ok: true, cast: { payment, spellId: id, sourceId } });
    return saved(sheet, result);
  }

  test("damage tags exclude non-healing spells and the actual element gates both alchemical bonuses", () => {
    for (const [name, level] of [["Aid", 2], ["Revivify", 3], ["Raise Dead", 5], ["Lesser Restoration", 2]] as const) {
      const next = cast(alchemist, name, "abjuration", [], level);
      expect(rollBenefits(next, artificerOf(next.build)!)).toEqual([]);
    }
    const dragon = cast(alchemist, "Dragon's Breath", "transmutation", ["acid", "cold", "fire", "lightning", "poison"], 2);
    expect(attempt(dragon, savant).ok).toBe(false);
    expect(attempt(dragon, { ...savant, effect: "Healing" }).ok).toBe(false);
    const hit = act(dragon, { ...savant, effect: acid });
    expect(attempt(hit, { ...savant, effect: fire }).ok).toBe(false);
    expect(attempt(hit, { ...eruption, effect: "Healing" }).ok).toBe(false);
    expect(attempt(hit, { ...eruption, effect: acid, ownTurn: undefined }).ok).toBe(false);
    expect(attempt(hit, { ...eruption, effect: acid }).ok).toBe(true);
    const absorb = cast(alchemist, "Absorb Elements", "abjuration", [], 1);
    expect(attempt(absorb, { ...savant, effect: "Poison damage" }).ok).toBe(false);
    expect(attempt(absorb, { ...savant, effect: fire }).ok).toBe(true);
    expect(attempt(absorb, { ...savant, effect: acid }).ok).toBe(true);
  });

  test("Spirit Lantern can restore by a roll or harm. The ward qualifies for neither", () => {
    const lantern = (base: PcSheet) => cast(base, "Spirit Lantern", "necromancy", ["necrotic"], 5);
    const potion = lantern(alchemist);
    expect(attempt(potion, savant).ok).toBe(false);
    expect(attempt(potion, { ...savant, effect: "Healing" }).ok).toBe(true);
    expect(attempt(potion, { ...eruption, effect: fire }).ok).toBe(false);
    const spell = lantern(reanimator);
    expect(attempt(spell, { ...conduit, effect: "Healing" }).ok).toBe(false);
    expect(attempt(spell, { ...conduit, effect: "Necromancy damage" }).ok).toBe(true);
    const firearm = { type: "bonus", benefit: "Arcane Firearm", roll: 5, dice: 3, effect: "Spell damage" } as const;
    expect(attempt(lantern(engineer), { ...firearm, effect: undefined }).ok).toBe(false);
    const fired = act(lantern(engineer), firearm);
    expect(attempt(fired, firearm).ok).toBe(false);
    expect(attempt(cast(engineer, "Cure Wounds", "abjuration", [], 1), firearm).ok).toBe(false);
  });

  test("casting from the companion is independent of Conduit's school, damage, turn and range requirements", () => {
    const spell = cast(reanimator, "Web", "conjuration", ["fire"], 2, true);
    expect(spell.play.artificer?.last).toContain("from your companion’s space");
    expect(attempt(spell, conduit).ok).toBe(false);
    expect(attempt(cast(reanimator, "Light", "evocation", [], 0), conduit).ok).toBe(false);
    const bolt = cast(reanimator, "Fire Bolt", "evocation", ["fire"], 0);
    expect(attempt(bolt, { ...conduit, within120: undefined }).ok).toBe(false);
    expect(attempt(bolt, { ...conduit, effect: "Necromancy damage" }).ok).toBe(false);
    const boosted = act(bolt, conduit);
    expect(boosted.play.artificer?.last).toContain("6 +4 = 10");
    const next = cast(boosted, "Chill Touch", "necromancy", ["necrotic"], 0);
    expect(attempt(next, conduit).ok).toBe(false);
    expect(attempt(act(next, { type: "newTurn" }), conduit).ok).toBe(true);
  });
});

describe("Gear and the daily choices after a rest", () => {
  test("a crafted magic weapon uses a real base, spends materials once, takes the specialist time and cannot be drained", () => {
    const base = character("Battle Smith", 6, ["Tools of the Trade", ["Magic Item Tinker", "drain-magic-item"]], {}, stock);
    const craft = { type: "craft", itemId: blade.id, assistants: 0, tools: true, tool: "Smith's Tools", materials: true, useBase: "blade" } as const;
    expect(attempt(base, { ...craft, tool: "Tinker's Tools" }).ok).toBe(false);
    const project = act(base, craft);
    expect(project.inventory.items[0].quantity).toBe(1);
    expect(project.calculated.copperValue).toBe(1000);
    expect(project.play.artificer?.project).toMatchObject({ hours: 40, worked: 0, costCp: 20000 });
    const partial = act(project, { type: "work", hours: 32, materials: true });
    expect(attempt(partial, { type: "work", hours: 8, materials: true }, {}).ok).toBe(false);
    const complete = act(partial, { type: "work", hours: 8, materials: true });
    expect(complete.calculated.copperValue).toBe(1000);
    const created = complete.inventory.items[1];
    expect(created.itemId).toBe(blade.id);
    expect(created.copy).toBeUndefined();
    expect(attempt(complete, { type: "drain", rowId: created.rowId }).ok).toBe(false);
    const bought = act(base, { ...craft, useBase: undefined, assistants: 1 });
    expect(bought.play.artificer?.project).toMatchObject({ hours: 20, costCp: 20200 });
    expect(bought.calculated.copperValue).toBe(800);
  });

  test("an Alchemist halves a DMG potion twice including the consumable discount, but a healing potion keeps its PHB recipe", () => {
    const base = character("Alchemist", 3, ["Tools of the Trade"]);
    const brew = (name: string, tool: string) => act(base,
      { type: "craft", itemId: 3, assistants: 0, tools: true, tool, materials: true },
      { artificer: { items: [{ name, id: 3, source: "XDMG", category: "potion", consumable: true, rarity: "common", plans: [] }], spells: [] } });
    expect(brew("Potion of Climbing", "Alchemist's Supplies").play.artificer?.project).toMatchObject({ hours: 10, costCp: 2500 });
    expect(brew("Potion of Healing", "Herbalism Kit").play.artificer?.project).toMatchObject({ hours: 8, costCp: 2500 });
  });

  test("vials are individual, a slot buys a chosen result and drinking and resting remove the right items and effects", () => {
    const morning = rest(character("Alchemist", 9, [["Experimental Elixir", "experimental-elixir", 4], ["Tinker's Magic", "tinker-s-magic", 4]]));
    const drink = { type: "elixir", effect: "Resilience", tools: true } as const;
    expect(attempt(morning, { ...drink, roll: 2 }).ok).toBe(false);
    const rolled = act(morning, { ...drink, roll: 3 });
    const paid = act(rolled, { ...drink, effect: "Healing", slot: "slot:1" });
    const both = act(paid, { type: "tinker", item: "Torch", tools: true });
    expect(Object.values(both.play.spent)).toEqual([1, 1, 1]);
    const fortified = act(both, { type: "drink", rowId: both.inventory.items[0].rowId, self: true });
    expect(fortified.calculated.ac.total).toBe(morning.calculated.ac.total + 1);
    const hurt = saved(fortified, applyPcSheetCommand(fortified, { kind: "damage", amount: 65, expected: fortified.revisions }));
    const healed = act(hurt, { type: "drink", rowId: both.inventory.items[1].rowId, self: true, healing: 24 });
    expect(healed.vitals.currentHp).toBe(43);
    expect(healed.inventory.items).toMatchObject([{ name: "Torch" }]);
    const night = rest(act(healed, { ...drink, roll: 6 }));
    expect([night.inventory.items, night.play.spent, night.calculated.ac.total]).toEqual([[], {}, morning.calculated.ac.total]);
  });

  test("a lasting condition blocks Flash until cleared and an expired condition no longer blocks", () => {
    const hero = character("Cartographer", 7, [["Flash of Genius", "flash-of-genius", 4]]);
    const flash = { type: "flash", target: "You", roll: 10 } as const;
    const held = (conditions: PcCondition[]) => projectPcSheet({ entity, build: hero.build, context: hero.context,
      play: { ...hero.play, conditions }, asOf: 1_000_000 });
    const condition = { name: "  pARALYZED ", id: "still" as PcCondition["id"] };
    expect(attempt(held([condition]), flash)).toMatchObject({ ok: false, issue: { message: "Paralyzed prevents reactions." } });
    expect(attempt(held([]), flash).ok).toBe(true);
    expect(attempt(held([{ ...condition, expiresAt: new Date(500_000).toISOString() }]), flash).ok).toBe(true);
    expect(attempt(held([{ ...condition, name: "Prone" }]), flash).ok).toBe(true);
  });

  test("Flash regains one use on a short rest at 14 and all at 20 only if attuned. Safe Haven destroys its holder’s map", () => {
    const powers: Grant[] = [["Flash of Genius", "flash-of-genius", 4], "Adventurer's Atlas", "Superior Atlas", "Ingenious Movement"];
    const map = { type: "maps", tools: true, holders: ["You", "Linn", "Jo"] } as const;
    const draw = (sheet: PcSheet) => act(rest(sheet), { ...map, holders: [...map.holders] });
    const flash = (sheet: PcSheet) => act(sheet, { type: "flash", target: "Jo", teleport: "Linn", roll: 12 });
    const remaining = (sheet: PcSheet) => rest(flash(flash(draw(sheet))), "short").calculated.pools.find(pool => pool.id.toString() === "flash-of-genius")?.current;
    const attuned = [{ ...stock[0], quantity: 1, copy: { attuned: true as const } }];
    expect(remaining(character("Cartographer", 14, powers, {}, attuned))).toBe(3);
    expect(remaining(character("Cartographer", 20, [...powers, "Soul of Artifice"]))).toBe(3);
    const before = character("Cartographer", 20, [...powers, "Soul of Artifice"], {}, attuned);
    expect(remaining(before)).toBe(4);
    const down = draw(before);
    const fallen = saved(down, applyPcSheetCommand(down, { kind: "damage", amount: 80, expected: down.revisions }));
    const savedSelf = act(fallen, { type: "haven", holder: "You", notKilled: true });
    expect([savedSelf.vitals.currentHp, savedSelf.play.artificer?.maps]).toEqual([40, ["Linn", "Jo"]]);
    expect(attempt(savedSelf, { type: "maps", tools: true, holders: ["You", "Linn"] }).ok).toBe(false);
  });

  test("class actions cannot write encounter-owned HP or claim copy properties and prices in their requests", () => {
    const sheet = character("Battle Smith", 9, [["Arcane Jolt", "arcane-jolt", 4]]);
    const bound = { ...sheet, context: { ...sheet.context, authority: { kind: "other-scope" as const } } };
    const used = act(bound, { type: "jolt", mode: "healing", target: "You", amount: 7 });
    expect(used.vitals.currentHp).toBe(15);
    expect(used.play.artificer?.last).toContain("live board");
    for (const action of [{ type: "replicate", plan: "x", itemId: 1, rarity: "common", tools: true },
      { type: "craft", itemId: 1, costCp: 0, assistants: 0, materials: true, tools: true, tool: "Smith's Tools" }]) {
      expect(validatePcSheetCommand({ kind: "artificer", action, expected: sheet.revisions }).ok).toBe(false);
    }
  });
});

describe("Magic tools belong to the attuned copy", () => {
  const manifold: ArtificerItem = { id: 33, name: "Manifold Tool", source: "EFA", plans: ["manifold-tool"], rarity: "common" };
  const allPurpose: ArtificerItem = { id: 34, name: "+1 All-Purpose Tool", source: "TCE", plans: [], rarity: "uncommon" };
  const grant = { id: 313, name: "Eldritch Blast", level: 0, concentration: false, source: "XPHB",
    magic: { school: "evocation", castingUnit: "action" as const, damage: ["force"] } };
  const options = { artificer: { items: [manifold, allPurpose], spells: [], toolCantrips: [grant, { ...grant, id: 314, name: "Spare the Dying" }] } };
  const tool = (rowId: string, item: ArtificerItem): PcInventoryRow => ({
    rowId, itemId: item.id, item, name: "My tool", copy: { attuned: true }, quantity: 1,
  });
  const make = () => character("Alchemist", 7, ["Alchemical Savant"], {}, [
    tool("small", manifold), tool("all", allPurpose),
  ]);
  const cast: ArtificerAction = { type: "borrowCantrip", rowId: "all", spellId: 313 };

  test("shape grants a specific focus and craft proficiency, and never promotes an unattuned or renamed ordinary item", () => {
    const original = make();
    const shape: ArtificerAction = { type: "shapeTool", rowId: "small", form: "Cartographer's Tools" };
    const map: ArtificerItem = { id: 42, source: "XPHB", name: "Map", rarity: "none", plans: [], valueCp: 100 };
    const canMakeMap = (sheet: PcSheet) => recipe(sheet, artificerOf(sheet.build)!, map, undefined, 0, false)?.tools ?? [];
    expect(canMakeMap(original)).toEqual([]);
    const held = act(original, shape, options);
    expect(canMakeMap(held)).toEqual(["Cartographer's Tools"]);
    expect(castingTools(held, held.calculated.spells[0])?.focuses).toContainEqual({ key: "small", label: "My tool · Cartographer's Tools" });
    expect(held.build.training.tools).not.toContain("Cartographer's Tools");
    const changed = act(held, { ...shape, form: "Glassblower's Tools" }, options);
    expect(canMakeMap(changed)).toEqual([]);
    const untouched = character("Alchemist", 7, [], {}, [{ ...tool("small", manifold), copy: undefined }]);
    expect(attempt(untouched, shape, options).ok).toBe(false);
    expect(attempt(original, shape, { artificer: { items: [{ ...manifold, source: "custom" }], spells: [] } }).ok).toBe(false);
    expect(attempt(held, { ...cast, rowId: "small" }, options).ok).toBe(false);
  });

  test("an unknown class cantrip casts as Artificer, expires in eight hours and cannot be renewed before dawn", () => {
    const original = make();
    expect(attempt(original, { ...cast, spellId: 314 }, options).ok).toBe(false);
    expect(attempt(original, { ...cast, spellId: 311 }, options).ok).toBe(false);
    let held = act(original, cast, options);
    expect(held.build).toEqual(original.build);
    const spell = held.calculated.spells.find(row => !!row.toolHours)!;
    expect(spell).toMatchObject({ name: grant.name, sourceId, prepared: true, attack: 7, dc: 15, toolHours: 8 });
    expect(pcSpellPlaces(held.build, held.build.classes[0])(spell)).toBeUndefined();
    const request = { kind: "cast", sourceId, spellId: spell.id, payment: { kind: "atWill" } } as const;
    expect(spell).toMatchObject({ magic: grant.magic });
    held = saved(held, applyPcSheetCommand(held, { ...request, expected: held.revisions, artificer: { focus: "held:alchemist's supplies" } }));
    expect(rollBenefits(held, artificerOf(held.build)!)).toEqual([]);
    held = rest(held, "short");
    expect(held.calculated.spells.find(row => row.id === spell.id)?.toolHours).toBe(7);
    held = act(held, { type: "toolTime", rowId: "all", hours: 7 }, options);
    expect(held.calculated.spells.some(row => row.toolHours)).toBe(false);
    expect(applyPcSheetCommand(held, { ...request, expected: held.revisions }).ok).toBe(false);
    expect(attempt(rest(held), cast, options).ok).toBe(false);
    const dawn = saved(held, applyPcSheetCommand(held, { kind: "rest", rest: { kind: "long", completed: true, dawn: true }, expected: held.revisions }));
    expect(attempt(dawn, cast, options).ok).toBe(true);
  });
});

describe("Worn item powers", () => {
  const printed = (id: number, name: string, key: string): ArtificerItem => ({ id, name, source: "EFA", plans: [key], rarity: "uncommon" });
  const gear = [
    printed(50, "Dazzling Longsword", "dazzling-weapon"), printed(51, "Mind Sharpener", "mind-sharpener"),
    printed(52, "Boots of the Winding Path", "boots-of-the-winding-path"), printed(53, "Spell-Refueling Ring", "spell-refueling-ring"),
  ];
  const stock = gear.map((item): PcInventoryRow => ({
    name: item.name, rowId: `item-${item.id}`, item, itemId: item.id, equipped: true, quantity: 1, copy: { attuned: true },
  }));
  const options: PcCommandOptions = {
    artificer: { items: gear, spells: [] }, itemRules: new Map(stock.slice(0, 2).map(row => [row.rowId, { chargeCapacity: 4 }])),
  };

  test("a Dazzling Weapon's light is independent of the paid reaction, which checks the hit and DC", () => {
    const rowId = stock[0].rowId;
    const base = character("Armorer", 9, [], {}, stock);
    const lit = act(base, { type: "dazzlingLight", rowId, lit: true }, options);
    expect(lit.inventory).toEqual(base.inventory);
    const reaction: ArtificerAction = { type: "dazzle", rowId, hit: true, target: "Bugbear", save: 14 };
    const dazzled = act(lit, reaction, options);
    expect(dazzled.play.artificer?.last).toContain("Blinded");
    expect(dazzled.play.artificer?.litWeapons).toEqual([rowId]);
    const resisted = act(dazzled, { ...reaction, save: 15 }, options);
    expect(resisted.play.artificer?.last).toContain("Save succeeds");
    expect(resisted.inventory.items[0].copy).toMatchObject({ charges: { current: 2, max: 4 }, attuned: true });
    const focus = act(resisted, { type: "sharpener", rowId: stock[1].rowId, failedConcentration: true }, options);
    expect(focus.inventory.items.map(row => row.copy?.charges?.current)).toEqual([2, 3, undefined, undefined]);
    const elsewhere = character("Armorer", 9, [], {}, stock.map(row => ({ ...row, equipped: false })));
    expect(attempt(elsewhere, reaction, options).ok).toBe(false);
    const unattuned = character("Armorer", 9, [], {}, stock.map(row => ({ ...row, copy: undefined })));
    expect(attempt(unattuned, reaction, options).ok).toBe(false);
    expect(attempt(focus, { type: "windingPath", rowId: stock[2].rowId, distance: 15, occupiedThisTurn: true }, options).ok).toBe(true);
  });

  test("the ring restores one real spent slot up to level 3 and needs a new dawn", () => {
    const owner = character("Alchemist", 17, [], {}, [stock[3]]);
    const spent = projectPcSheet({ entity, build: owner.build, context: owner.context, inventory: owner.inventory.items,
      play: { ...owner.play, spent: { "slot:2": 2, "slot:4": 1 } } });
    const use: ArtificerAction = { type: "refuel", rowId: stock[3].rowId, slot: "slot:2" };
    expect(attempt(spent, { ...use, slot: "slot:4" }, options).ok).toBe(false);
    const restored = act(spent, use, options);
    expect(restored.play.spent["slot:2"]).toBe(1);
    expect(attempt(restored, use, options).ok).toBe(false);
    expect(rest(restored).play.artificer?.refueled).toEqual([use.rowId]);
  });
});

test("Undo previews the exact second cannon lost and the first one's HP cap without mutating either", () => {
  const hero = character("Artillerist", 15, ["Eldritch Cannon", "Fortified Position"], { companions: [
    { kind: "cannon", size: "Small", hp: 74 }, { kind: "cannon", size: "Tiny", hp: 75, carried: true },
  ] });
  const lower = character("Artillerist", 14, ["Eldritch Cannon"]).build;
  expect(previewWorkshop(hero.build, lower, hero.play, []).losses).toEqual([
    "Eldritch Cannon · 74 → 70 HP", "Eldritch Cannon (Tiny, 75 HP)",
  ]);
  expect(hero.play.artificer?.companions?.map(ally => ally.hp)).toEqual([74, 75]);
  expect(reconcileWorkshop(hero.build, lower, hero.play, []).play.artificer?.companions).toMatchObject([{ size: "Small", hp: 70 }]);
  expect(previewWorkshop(hero.build, hero.build, hero.play, []).losses).toEqual([]);
});

test("Undo warns about lost companion modifications, even if the companion remains", () => {
  const hero = character("Reanimator", 9, ["Reanimated Companion"], { companions: [
    { kind: "companion", hp: 32, modifications: ["Moist", "Ferocity"] },
  ] });
  const lower = character("Reanimator", 8, ["Reanimated Companion"]).build;
  expect(previewWorkshop(hero.build, lower, hero.play, []).losses).toEqual(["Reanimated Companion · Moist"]);
  expect(reconcileWorkshop(hero.build, lower, hero.play, []).play.artificer?.companions)
    .toMatchObject([{ hp: 32, modifications: ["Ferocity"] }]);
});

describe("Armor Model hits", () => {
  const suit: PcInventoryRow = { rowId: "wear", name: "Studded Leather", category: "light armor", quantity: 1, equipped: true };
  const armor = (model: Grant, level: number, ...features: Grant[]) =>
    character("Armorer", level, ["Arcane Armor", model, ...features], { armor: suit.rowId }, [suit]);

  test("Wild Shape only keeps Stature and Arcane Armor actions when the Beast wears the suit", () => {
    const base = armor("Dreadnaught", 15, "Perfected Armor", ["Giant Stature", "giant-stature", 4]);
    const druid = druidFixture(5);
    const body = projectPcSheet({
      entity, currentHp: 15, inventory: [suit], context: { ...base.context, capabilities: {
        ...base.context.capabilities, commands: ["artificer", "druid"],
      } },
      play: { ...base.play, druid: druid.play.druid },
      build: { ...base.build, classes: [...base.build.classes, ...druid.build.classes], pools: [...base.build.pools, ...druid.build.pools] },
    });
    const grown = act(body, { type: "armorPower", model: "Dreadnaught", size: "Huge" });
    const melded = druidAction(grown, { kind: "shape", form: 0 });
    const worn = druidAction(grown, { kind: "shape", form: 0, worn: [suit.rowId] });
    const dropped = druidAction(grown, { kind: "shape", form: 0, drop: [suit.rowId] });
    const weapon = { type: "armorAbility", ability: "int" } as const;
    expect(melded.calculated).toMatchObject({ druidForm: { name: "Wolf" }, size: "medium" });
    expect(calculatePcSheetPreview(melded).size).toBe("medium");
    expect(attempt(melded, weapon).ok).toBe(false);
    expect(attempt(melded, { type: "armor", rowId: suit.rowId, tools: true }).ok).toBe(false);
    expect(castingTools(melded, melded.calculated.spells[0])?.focuses.some(row => row.key === suit.rowId)).toBe(false);
    expect(worn.calculated.size).toBe("huge");
    expect(attempt(worn, weapon).ok).toBe(true);
    expect(castingTools(worn, worn.calculated.spells[0])?.focuses.some(row => row.key === suit.rowId)).toBe(true);
    expect(druidAction(melded, { kind: "leave" }).calculated.size).toBe("huge");
    const left = druidAction(dropped, { kind: "leave" });
    expect(left.calculated.size).toBe("medium");
    expect(druidAction(left, { kind: "recoverGear" }).calculated.size).toBe("huge");
  });

  test("Stature increases valid target sizes and cannot make a larger wearer smaller", () => {
    const normal = armor("Dreadnaught", 14, ["Giant Stature", "giant-stature", 4]);
    const perfected = armor("Dreadnaught", 15, "Perfected Armor", ["Giant Stature", "giant-stature", 4]);
    const smash = { type: "demolish", size: "medium", target: "Wight", direction: "pull", distance: 10 } as const;
    const grow = { type: "armorPower", model: "Dreadnaught", size: "Huge" } as const;
    expect(attempt(normal, smash).ok).toBe(false);
    expect(attempt(normal, grow).ok).toBe(false);
    const cramped = act(normal, { ...grow, size: "unchanged" });
    expect(cramped.calculated.size).toBe("medium");
    expect(attempt(cramped, smash).ok).toBe(false);
    const huge = act(perfected, grow);
    expect(huge.calculated.size).toBe("huge");
    expect(huge.play.spent).toMatchObject({ "giant-stature": 1 });
    expect(attempt(huge, { ...grow, size: "Large" }).ok).toBe(false);
    expect(huge.play.spent).toMatchObject({ "giant-stature": 1 });
    expect(act(huge, { ...smash, size: "large" }).play.artificer?.last).toContain("Pull Wight 10 ft.");
    expect(attempt(huge, { ...smash, size: "huge" }).ok).toBe(false);
    expect(validatePcSheetCommand({ kind: "artificer", action: { ...smash, distance: 11 }, expected: huge.revisions }).ok).toBe(false);
  });

  test("a Perfected Guardian spends on success or failure and only a failed pull up close allows a melee attack", () => {
    const start = armor(["Guardian", "guardian", 4], 15, "Perfected Armor");
    const trigger = { type: "guardianPull", target: "Giant", inRange: true, save: 17 } as const;
    expect(attempt(armor("Guardian", 9), trigger).ok).toBe(false);
    expect(attempt(start, { ...trigger, distance: 10 }).ok).toBe(false);
    const saved = act(start, trigger);
    expect(saved.play.artificer?.last).toContain("Saved");
    expect(saved.play.spent).toMatchObject({ guardian: 1 });
    const failed = { ...trigger, save: 16, distance: 20, within5: true } as const;
    expect(attempt(saved, { ...failed, distance: 0 }).ok).toBe(false);
    const pulled = act(saved, failed);
    expect(pulled.play.artificer?.last).toContain("melee weapon attack");
    expect(pulled.play.spent).toMatchObject({ guardian: 2 });
  });

  test("Pulse and glimmer remain until the Armorer's own turn, and require the right worn model", () => {
    const pulse = { type: "armorHit", target: "Hobgoblin", model: "Guardian" } as const;
    const glimmer = { ...pulse, model: "Infiltrator" } as const;
    expect(attempt(armor("Guardian", 3), glimmer).ok).toBe(false);
    expect(attempt(armor("Infiltrator", 14), glimmer).ok).toBe(false);
    const first = act(armor("Guardian", 3), pulse);
    const second = act(first, { ...pulse, target: "Orc" });
    expect(second.play.artificer?.struck?.targets).toEqual(["Hobgoblin", "Orc"]);
    expect(act(second, { type: "newTurn", own: true }).play.artificer?.struck).toBeUndefined();
    expect(attempt({ ...first, inventory: { ...first.inventory, items: [{ ...suit, equipped: false }] } }, pulse).ok).toBe(false);
    const light = act(armor(["Infiltrator", "infiltrator", 4], 15, "Perfected Armor"), glimmer);
    expect(light.play.artificer?.last).toContain("Dim Light");
    const fly = act(light, { type: "armorPower", model: "Infiltrator" });
    const other = act(fly, { type: "newTurn" });
    expect(other.play.artificer?.flight).toBeUndefined();
    expect(other.play.artificer?.struck?.targets).toEqual(["Hobgoblin"]);
    expect(rest(other, "short").play.artificer?.struck).toBeUndefined();
  });
});

test("repairing a cannon with Mending needs the Artificer cantrip and focus, and records the spell before healing", () => {
  const base = character("Artillerist", 5, ["Eldritch Cannon"], {
    companions: [{ kind: "homunculus", hp: 9, spellLevel: 2 }, { kind: "cannon", size: "Tiny", hp: 16 }],
  });
  const focus = "held:tinker's tools";
  const action = { type: "mendCannon", index: 1, roll: 12, cast: { focus } } as const;
  const valid = (action: unknown) => validatePcSheetCommand({ kind: "artificer", expected: base.revisions, action }).ok;
  expect(valid({ ...action, cast: undefined })).toBe(false);
  expect(valid({ ...action, roll: 13 })).toBe(false);
  expect(valid({ type: "companion", operation: "mend", index: 1, amount: 6 })).toBe(false);
  expect(attempt(base, action).ok).toBe(false);
  const mending = "mending" as PcSpellId;
  const source = base.build.spellSources[0];
  const sheet = projectPcSheet({ entity, play: base.play, context: base.context, revisions: base.revisions, inventory: [], currentHp: 15,
    build: { ...base.build, spellSources: [{ ...source, spells: [...source.spells,
      { id: mending, name: "Mending", spellId: 44, source: "XPHB", level: 0, availability: "alwaysPrepared" }] }] } });
  expect(attempt(sheet, { ...action, index: 0 }).ok).toBe(false);
  expect(attempt(sheet, { ...action, cast: { focus: "wrong" } }).ok).toBe(false);
  expect(allies(sheet)[1].hp).toBe(16);
  const wizard = wizardBuild("graviturgy", "density");
  const heavy = { ...sheet, play: { ...sheet.play, wizards: wizardPlay({ density: "heavy" }).wizards },
    build: { ...sheet.build, classes: [...sheet.build.classes, ...wizard.classes], features: [...sheet.build.features, ...wizard.features] } };
  expect(attempt(heavy, { ...action, cast: { focus: "wrong" } }).ok).toBe(false);
  expect(heavy.play.wizards?.[0].density).toBe("heavy");
  expect(saved(heavy, attempt(heavy, action)).play.wizards?.[0]?.density).toBeUndefined();
  const result = attempt(sheet, action);
  expect(result).toMatchObject({ ok: true, change: { castsSpell: true, play: { artificer: { cast: { spellId: mending, sourceId, focus } } } } });
  const fixed = saved(sheet, result);
  expect(allies(fixed).map(row => row.hp)).toEqual([9, 25]);
  expect(fixed.play.spent).toEqual(sheet.play.spent);
  expect(fixed.play.artificer?.last).toContain("Mending");
  expect(attempt(fixed, action).ok).toBe(false);
});

test("temporary elixir effects appear once in play and previews, leaving the base stat block alone", () => {
  const sheet = character("Alchemist", 5, ["Experimental Elixir"], { effects: ["Resilience", "Flight", "Swiftness"] });
  const stats = calculatePcSheet(sheet.entity, sheet.build, sheet.play, sheet.inventory.items);
  expect(stats.speeds).toEqual({ walk: 30 });
  expect(sheet.calculated).toMatchObject({ ac: { total: stats.ac.total + 1 }, speeds: { walk: 40, fly: 10 } });
  expect(calculatePcSheetPreview(sheet)).toEqual(sheet.calculated);
});

test("Arcane Jolt and Repair heal the selected Construct, cap HP and leave a dead or missing recipient alone", () => {
  const sheet = character("Battle Smith", 9, ["Steel Defender", ["Arcane Jolt", "arcane-jolt", 4]], {
    companions: [{ kind: "homunculus", hp: 1, spellLevel: 2 }, { kind: "defender", hp: 43 }],
  });
  const jolt = { type: "jolt", mode: "healing", target: { ally: "defender" }, amount: 12 } as const;
  const used = act(sheet, jolt);
  expect(allies(used).map(ally => ally.hp)).toEqual([1, 50]);
  expect(used.vitals).toEqual(sheet.vitals);
  expect(used.play.spent).toMatchObject({ "arcane-jolt": 1 });
  expect(used.play.artificer?.last).toContain("Steel Defender");
  const fresh = act(used, { type: "newTurn" });
  expect(attempt(fresh, jolt).ok).toBe(false);
  const repair = { type: "companion", operation: "repairServant", index: 1, amount: 7 } as const;
  const repaired = act(fresh, repair);
  expect(allies(repaired)).toMatchObject([{ hp: 12 }, { hp: 50, repairs: 1 }]);
  const servant = { ...jolt, target: { ally: "homunculus" } } as const;
  expect(attempt(repaired, { ...servant, mode: "damage" }).ok).toBe(false);
  const complete = act(repaired, servant);
  expect(allies(complete)).toMatchObject([{ hp: 15 }, { hp: 50, repairs: 1 }]);
  expect(complete.play.spent).toMatchObject({ "arcane-jolt": 2 });
  expect(attempt(complete, repair).ok).toBe(false);
  const fallen = act(sheet, { type: "companion", index: 1, operation: "damage", amount: 45 });
  expect(attempt(fallen, jolt).ok).toBe(false);
  const alone = act(sheet, { type: "companion", index: 0, operation: "damage", amount: 2 });
  expect(attempt(alone, servant).ok).toBe(false);
  expect(attempt(alone, { ...repair, index: 0 }).ok).toBe(false);
  expect(validatePcSheetCommand({ kind: "artificer", expected: sheet.revisions, action: {
    ...jolt, target: { ally: "cannon" },
  } }).ok).toBe(false);
});

describe("Owner and companion reactions", () => {
  const suit: PcInventoryRow = { rowId: "worn", name: "Leather", category: "light armor", quantity: 1, equipped: true };
  const inventor = character("Armorer", 15, ["Arcane Armor", ["Guardian", "guardian", 4], "Perfected Armor"], { armor: "worn" }, [suit]);
  const keeper = character("Artillerist", 9, ["Explosive Cannon"], { companions: [{ kind: "cannon", hp: 37, size: "Tiny" }] });
  const creator = character("Reanimator", 15, ["Refined Reanimation"], { companions: [{ kind: "companion", hp: 29 }] });
  const catalog: ArtificerItem[] = [
    { id: 7, name: "Repulsion Shield", source: "EFA", plans: ["repulsion-shield"], rarity: "uncommon" },
    { id: 8, name: "Dazzling Longsword", source: "EFA", plans: ["dazzling-weapon"], rarity: "uncommon" },
    { id: 9, name: "Mind Sharpener", source: "EFA", plans: ["mind-sharpener"], rarity: "uncommon" },
  ];
  const wearer = character("Alchemist", 13, [], {}, catalog.map(item => ({
    rowId: String(item.id), name: item.name, itemId: item.id, item, equipped: true, quantity: 1, copy: { attuned: true },
  })));
  const opts: PcCommandOptions = { artificer: { items: catalog, spells: [] },
    itemRules: new Map(catalog.map(item => [String(item.id), { chargeCapacity: 4 }])) };
  const disabled = (sheet: PcSheet): PcSheet => ({ ...sheet, vitals: { ...sheet.vitals,
    conditions: [{ name: "Stunned", id: "held" as PcCondition["id"] }] } });
  const live = (sheet: PcSheet, reactionSpent: boolean): PcSheet => ({ ...sheet, context: { ...sheet.context,
    authority: { kind: "live", encounterId: 4, instanceId: 3, operationVersion: 7, vitals: sheet.vitals,
      combat: { reactionSpent, conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, isConcentrating: false } },
  } });
  const actions: [string, PcSheet, ArtificerAction][] = [
    ["pull", inventor, { type: "guardianPull", target: "Giant", inRange: true }],
    ["detonate", keeper, { type: "companion", operation: "detonate", index: 0 }],
    ["transfer", creator, { type: "companion", operation: "transfer", index: 0 }],
    ["repel", wearer, { type: "repel", rowId: "7", target: "Goblin", hit: true, distance: 5 }],
    ["dazzle", wearer, { type: "dazzle", rowId: "8", target: "Goblin", hit: true }],
    ["sharpener", wearer, { type: "sharpener", rowId: "9", failedConcentration: true }],
  ];
  test.each(actions)("%s checks control and condition before any payment and has no live HTTP bypass", (_, sheet, action) => {
    expect(attempt(disabled(sheet), action, opts)).toMatchObject({ ok: false, issue: { message: "Stunned prevents reactions." } });
    expect(attempt(sheet, action, opts).ok).toBe(true);
    expect(attempt(live(sheet, false), action, opts)).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    const board = { ...opts, artificerLive: true } as const;
    expect(attempt(live(sheet, true), action, board)).toMatchObject({ ok: false, issue: { message: "Your reaction is already spent." } });
    const result = attempt(live(sheet, false), action, board);
    expect(result).toMatchObject({ ok: true, change: { artificerVitals: { reaction: true,
      ...(action.type === "companion" && action.operation === "transfer" && { currentHp: 44 }),
    } } });
    expect(result).not.toHaveProperty("change.currentHp");
  });

  test("Deflect Attack and Channel Magic use the companion's reaction even with the owner Stunned and spent", () => {
    const allies = character("Battle Smith", 9, ["Steel Defender"], { companions: [
      { kind: "defender", hp: 17 }, { kind: "homunculus", hp: 7, spellLevel: 2 },
    ] });
    for (const [index, operation] of (["deflect", "channel"] as const).entries()) {
      const result = attempt(live(disabled(allies), true), { type: "companion", index, operation });
      expect(result.ok).toBe(true);
      expect(result).not.toHaveProperty("change.artificerVitals");
    }
  });
});
