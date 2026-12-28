import { describe, expect, test } from "vitest";
import type { PcConditionId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { reconcilePcPlayState } from "../pcSheet.js";
import { attempt, counter, focusId, held, rest, sheetOf, use } from "./monk.testSupport.js";

describe("Warrior of Shadow", () => {
  const build = held(17, "shadow", ["flurry", "heightened", "darkness", "shadowStep", "improvedStep", "cloak"]);
  const sheet = sheetOf(build);
  test("only casting Darkness reports a spell, including older Shadow Arts", () => {
    expect(attempt(sheet, "darkness", "cast")).toMatchObject({ ok: true, change: { castsSpell: true } });
    const dark = use(sheet, "darkness", "cast");
    expect(attempt(dark, "moveDarkness", "move")).not.toHaveProperty("change.castsSpell");
    expect(attempt(sheet, "shadowStep", "improved")).not.toHaveProperty("change.castsSpell");
    const old = sheetOf(held(3, "olderShadow", ["shadowArts"]));
    for (const name of ["Darkness", "Darkvision", "Pass without Trace", "Silence"]) {
      expect(attempt(old, "shadowArts", name)).toMatchObject({ ok: true, change: { castsSpell: true } });
    }
  });

  test("casting, repositioning and improved teleport have distinct prices and the right duration", () => {
    const darkness = use(sheet, "darkness", "cast");
    const moved = use(darkness, "moveDarkness", "move", { target: "Door" });
    expect(attempt(moved, "moveDarkness", "move").ok).toBe(false);
    const step = use(use(moved, "turn", "own"), "shadowStep", "improved");
    expect(step.play.spent[focusId]).toBe(2);
    expect(step.play.monk?.effects.find(row => row.key === "darkness")?.rounds).toBe(99);
    expect(step.play.monk?.effects.map(row => row.key)).toContain("stepStrike");
    expect(use(step, "shadowStep", "dim").play.spent[focusId]).toBe(2);
  });

  test("a recorded attack consumes Shadow Step once, including an external roll and a miss", () => {
    const old = sheetOf(held(6, "olderShadow", ["oldShadowStep"]));
    const dim = use(old, "oldShadowStep", "dim");
    const hit = use(dim, "martialArts", "damage", { rolls: [4] });
    expect(hit.play.monk?.effects).toEqual([]);
    expect(hit.play.monk?.last?.result).toContain("Advantage");
    expect(use(hit, "martialArts", "damage", { rolls: [2] }).play.monk?.last?.result).not.toContain("Advantage");
    const marked = use(dim, "shadowAttack", "external");
    expect(marked.play.monk?.effects).toEqual([]);
    expect(attempt(marked, "shadowAttack", "external").ok).toBe(false);
    const step = use(sheet, "shadowStep", "improved");
    const miss = use(step, "shadowAttack", "miss");
    expect(miss.play.spent[focusId]).toBe(1);
    expect(miss.play.monk?.effects).toEqual([]);
    expect(attempt(miss, "shadowAttack", "damage", { rolls: [3] }).ok).toBe(false);
    const shove = use(step, "shadowAttack", "shove", { choices: ["Dexterity · DC 18"] });
    expect(shove.play.monk?.effects).toEqual([]);
    expect(shove.play.monk?.last?.result).not.toContain("Advantage");
  });

  test("a shrouded Flurry is free until the cloak ends", () => {
    const cloak = use(sheet, "cloak", "shroud");
    const flurry = use(cloak, "flurry", "strike");
    expect(flurry.play.spent[focusId]).toBe(3);
    const bright = use(flurry, "end", "cloak");
    expect(use(bright, "flurry", "strike").play.spent[focusId]).toBe(4);
    expect(reconcilePcPlayState(held(16, "shadow", ["flurry"]), cloak.play).monk?.effects).toEqual([]);
  });

  test("the old Shadow path pays two and never has the new movement, improved step or shrouded Flurry", () => {
    const old = sheetOf(held(17, "olderShadow", ["flurry", "shadowArts", "oldCloak", "oldShadowStep", "opportunist"]));
    const dark = use(old, "shadowArts", "Darkness");
    expect(attempt(dark, "moveDarkness", "move").ok).toBe(false);
    expect(attempt(dark, "shadowStep", "improved").ok).toBe(false);
    const hit = use(use(dark, "oldCloak", "hide"), "flurry", "strike");
    expect(hit.play.spent[focusId]).toBe(3);
    expect(hit.play.monk?.effects.some(row => row.key === "oldCloak")).toBe(false);
  });

  test("a Shadow Arts aura adds Stealth until replaced, while Darkvision survives the Short Rest", () => {
    const old = sheetOf(held(17, "olderShadow", ["shadowArts", "oldCloak"]));
    const aura = use(use(old, "oldCloak", "hide"), "shadowArts", "Pass without Trace");
    expect(aura.calculated.skills.stealth.derived).toBe(old.calculated.skills.stealth.derived + 10);
    expect(aura.play.monk?.effects).toMatchObject([{ key: "shadowTrace", rounds: 600 }]);
    const sight = use(aura, "shadowArts", "Darkvision", { target: "Liu" });
    expect(sight.play.monk?.last?.result).toContain("Liu");
    expect(sight.play.monk?.last?.result).not.toMatch(/yourself/i);
    expect(use(aura, "shadowArts", "Darkvision").play.monk?.last?.result).toContain("Yourself");
    expect(sight.calculated.skills.stealth).toEqual(aura.calculated.skills.stealth);
    const silent = use(sight, "shadowArts", "Silence");
    expect(silent.calculated.skills.stealth).toEqual(old.calculated.skills.stealth);
    expect(silent.play.spent[focusId]).toBe(6);
    expect(silent.play.monk?.effects).toMatchObject([{ target: "Liu", rounds: 4800 }, { key: "shadowSilence", rounds: 100 }]);
    const rested = rest(silent, { kind: "short", completed: true });
    expect(rested.play.monk?.effects).toMatchObject([{ target: "Liu", rounds: 4200 }]);
    expect(rest(rested, { kind: "long", completed: true }).play.monk?.effects).toEqual([]);
  });
});

describe("Warrior of the Elements", () => {
  const build = held(17, "elements", ["step", "empowered", "attune", "burst", "stride", "epitome"]);
  const sheet = sheetOf(build);
  const active = use(sheet, "attune", "activate", { choices: ["Cold"] });
  test("reach, flight, swimming and resistance follow the effect and roll for each chosen element", () => {
    expect(active.calculated.speeds).toEqual({ walk: 55, fly: 55, swim: 55 });
    expect(active.calculated.attacks[0].range).toBe("15 ft");
    expect(active.calculated.defenses.resist).toEqual([{ value: "cold" }]);
    const next = use(active, "resistance", "change", { choices: ["Fire"] });
    expect(next.calculated.defenses.resist).toEqual([{ value: "fire" }]);
    expect(next.play.spent[focusId]).toBe(1);
    expect(use(next, "martialArts", "damage", { choices: ["Cold"], rolls: [5] }).play.monk?.last?.result).toContain("Strength DC 17");
    expect(attempt(next, "martialArts", "damage", { choices: ["Poison"], rolls: [5] }).ok).toBe(false);
    const ended = use(next, "end", "attune");
    expect(ended.calculated.speeds).toEqual({ walk: 55 });
    expect(ended.calculated.defenses.resist).toEqual([]);
    expect(attempt(ended, "epitome", "extra", { rolls: [5] }).ok).toBe(false);
  });
  test("Burst is independent of Attunement, with three dice at failure and rounded down half damage", () => {
    const result = use(sheet, "burst", "burst", { rolls: [3, 4, 12], choices: ["Lightning"] });
    expect(result.play.monk?.last?.result).toMatch(/Dexterity DC 17.*= 19.*take 9/);
    expect(result.play.spent[focusId]).toBe(2);
  });
  test("Step adds 20 feet to all three speeds, only one damage roll per creature on that turn", () => {
    const step = use(active, "step", "free");
    expect(step.calculated.speeds).toEqual({ walk: 75, fly: 75, swim: 75 });
    const input = { target: "Shadow", choices: ["Acid"], rolls: [11] };
    const hit = use(step, "stride", "hit", input);
    expect(attempt(hit, "stride", "hit", { ...input, target: "  SHADOW" }).ok).toBe(false);
    const other = use(hit, "stride", "hit", { ...input, target: "Ghoul" });
    const extra = use(other, "epitome", "extra", { rolls: [3] });
    expect(attempt(extra, "epitome", "extra", { rolls: [3] }).ok).toBe(false);
    const later = use(extra, "turn", "next");
    expect(later.calculated.speeds.walk).toBe(55);
    expect(attempt(later, "stride", "hit", input).ok).toBe(false);
  });
  test("becoming Incapacitated ends Attunement even after removal of the condition", () => {
    const step = use(active, "step", "jump");
    const changed = applyPcSheetCommand(sheetOf(build, { play: step.play }, ["setConditions"]), {
      kind: "setConditions", conditions: [{ name: "Stunned", id: "stunned" as PcConditionId }], expected: { play: 0 },
    });
    if (!changed.ok || !changed.change.play) throw new Error("Condition not saved");
    expect(sheetOf(build, { play: { ...changed.change.play, conditions: [] } }).calculated.speeds).toEqual({ walk: 55 });
  });
});

describe("Open Hand", () => {
  const build = held(17, "open", ["flurry", "heightened", "technique", "whole", "fleet", "palm"]);
  build.pools.push(counter("wholeness-of-body", 3));
  const sheet = sheetOf(build, { currentHp: 5 });
  test("Flurry permits one technique per granted hit and no extra payment", () => {
    expect(attempt(sheet, "technique", "topple").ok).toBe(false);
    const flurry = use(sheet, "flurry", "strike");
    const hits = use(use(use(flurry, "technique", "push"), "technique", "topple"), "technique", "addle");
    expect(hits.play.spent[focusId]).toBe(1);
    expect(attempt(hits, "technique", "push").ok).toBe(false);
    expect(hits.play.monk?.last?.result).toContain("Opportunity Attacks");
  });
  test("the revised Palm survives rest, has one target and costs four only on setup", () => {
    const palm = use(sheet, "palm", "mark", { target: "Hydra" });
    expect(palm.play.spent[focusId]).toBe(4);
    expect(attempt(palm, "palm", "mark", { target: "Manticore" }).ok).toBe(false);
    const dawn = rest(palm, { kind: "long", completed: true, dawn: true });
    expect(dawn.play.monk?.effects).toMatchObject([{ target: "Hydra", amount: 16 }]);
    const used = use(dawn, "releasePalm", "release", { rolls: Array(10).fill(11) });
    expect(used.play.monk?.last?.result).toMatch(/Hydra.*10d12.*= 110.*take 55/);
    expect(used.play.spent[focusId] ?? 0).toBe(0);
    expect(used.play.monk?.effects).toEqual([]);
    expect(use(dawn, "clearPalm", "clear").play.monk?.effects).toEqual([]);
  });

  test("an on-sheet Flurry hit pays once for its technique, including on the last blow", () => {
    const start = use(sheet, "flurry", "strike");
    const hit = use(start, "flurryStrike", "damage", { target: "Lich", rolls: [8] });
    const addle = use(hit, "technique", "addle");
    expect(addle.play.monk?.last?.result).toContain("Lich");
    expect(addle.play.monk?.effects).toMatchObject([
      { key: "flurry", amount: 2 }, { key: "addle-lich", duration: "targetStart", target: "Lich" },
    ]);
    const miss = use(addle, "flurryStrike", "miss");
    const last = use(miss, "flurryStrike", "damage", { target: "Owlbear", rolls: [1] });
    expect(attempt(last, "flurryStrike", "miss").ok).toBe(false);
    const toppled = use(last, "technique", "topple");
    expect(toppled.play.monk?.last?.result).toContain("Owlbear");
    expect(attempt(toppled, "technique", "push").ok).toBe(false);
    expect(toppled.play.spent[focusId]).toBe(1);
    const next = use(toppled, "end", "addle-lich");
    expect(next.play.monk?.effects).toEqual([]);
  });

  test("the legacy reaction block lasts through the Monk's next turn", () => {
    const early = sheetOf(held(3, "olderOpen", ["flurry", "oldTechnique"]));
    const addle = use(use(early, "flurry", "strike"), "oldTechnique", "addle", { target: "Bear" });
    const next = use(addle, "turn", "own");
    expect(next.play.monk?.effects).toMatchObject([{ key: "addle-bear", duration: "turn" }]);
    expect(use(next, "turn", "next").play.monk?.effects).toEqual([]);
  });
  test("the older costs and long-rest meditation remain separate", () => {
    const legacy = held(17, "olderOpen", ["oldWhole", "oldPalm", "tranquility"]);
    legacy.pools.push(counter("wholeness-of-body", 1));
    const old = sheetOf(legacy, { currentHp: 5 });
    expect(use(old, "oldWhole", "heal").vitals.currentHp).toBe(20);
    expect(use(sheet, "whole", "heal", { rolls: [3] }).vitals.currentHp).toBe(11);
    const palm = use(old, "oldPalm", "mark", { target: "Dragon" });
    expect(palm.play.spent[focusId]).toBe(3);
    expect(use(palm, "releasePalm", "failure").play.monk?.last?.result).toContain("0 HP");
    const healed = rest(old, { kind: "long", completed: true });
    expect(healed.play.monk?.effects).toMatchObject([{ key: "tranquility" }]);
    expect(use(healed, "tranquility", "end").play.monk?.effects).toEqual([]);
  });
});
