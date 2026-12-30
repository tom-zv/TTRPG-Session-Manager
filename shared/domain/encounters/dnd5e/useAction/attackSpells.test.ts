import { expect, test } from "vitest";
import { pcSpellMark } from "../pcSpellGrants.js";
import { projectPcSheet } from "../pcSheet.js";
import { spellDefinition } from "./definitions.js";
import { board, CLERIC, feature, mira, participant, PC, sheetIntent, sheetSpell, spellRecord, type SpellKey } from "./fixtures.testSupport.js";
import { parseUseIntent } from "./intent.js";
import { reviewUse } from "./review.js";
import { pcUseOffer } from "./sheet.js";
import { spellRecordText, useFingerprint } from "./source.js";
import type { UseDefinitionKey, UsePayment, UseRolls } from "./types.js";

const KEYS = {
  fortify: "xphb/power-word-fortify", windStrike: "xphb/steel-wind-strike", orb: "xphb/chromatic-orb",
  burst: "xphb/sorcerous-burst", witchBolt: "xphb/witch-bolt",
} as const satisfies Partial<Record<SpellKey, UseDefinitionKey>>;

// The fixtures have stand-in text and components, so the review accepts those here.
for (const [key, definition] of Object.entries(KEYS)) {
  const spell = spellDefinition(definition)!;
  spell.text = spellRecordText(spellRecord(key as SpellKey));
  spell.ordinaryClass!.components = useFingerprint("V, S", "");
}

const A = participant(2, { affiliation: "party" });
const B = participant(3, { affiliation: "ally" });

/** Mira with one of the spells as an ordinary level choice of a single class. */
function caster(key: keyof typeof KEYS, className: "Cleric" | "Sorcerer" | "Wizard", level: number, extra: string[] = []) {
  const definition = spellDefinition(KEYS[key])!;
  const spell = sheetSpell(key, key, { availability: definition.level ? "preparable" : "learned" });
  const ability = className === "Cleric" ? "wis" : className === "Wizard" ? "int" : "cha";
  const base = mira({ build: build => {
    const owner = build.classes[0];
    owner.level = level;
    owner.origin = { ...owner.origin, name: className, applied: [pcSpellMark(spell.id, "level", level, "classLevel")] };
    build.classes = [owner];
    build.spellSources = [{ ...build.spellSources[0], ability, origin: { name: className, book: "XPHB", catalogId: owner.origin.catalogId }, spells: [spell] }];
    build.features = extra.map(name => feature(name, name, ""));
  } });
  const entity = { ...base.entity, abilityScores: { ...base.entity.abilityScores, cha: 16 } };
  const sheet = { ...projectPcSheet({ entity, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } }), featureCatalog: base.featureCatalog };
  const source = { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id } as const;
  return { sheet, source };
}

function cast(key: keyof typeof KEYS, className: "Cleric" | "Sorcerer" | "Wizard", level: number, slot: number,
  targets = [A], others = [A, B]) {
  const { sheet, source } = caster(key, className, level);
  const payment: UsePayment = slot ? { kind: "slot", poolId: `slot:${slot}`, marked: false } : { kind: "none" };
  const kind = key === "fortify" ? "heal" : key === "windStrike" ? "attacks" : "attack";
  const intent = sheetIntent(sheet, source, payment, (kind === "attacks" ? { kind, attacks: [] } : { kind }) as UseRolls, targets);
  return (rolls: UseRolls, changes: Partial<typeof intent> = {}, seat: "gm" | "player" = "gm", hexed = false) => {
    const result = reviewUse({ ...intent, ...changes, rolls }, { kind: "pc", sheet, evidence: { from: "sheet" } },
      board(seat, hexed ? others.map(row => ({ ...row, hexed: true })) : others));
    if (!result.ok) throw new Error(result.refusal.message);
    return result.preview;
  };
}

const hit = (total: number, grade: "hit" | "critical" = "hit"): UseRolls => ({ kind: "attack", grade, damage: { by: "rolled", totals: [total] } });

test("Chromatic Orb asks for its type, which then names the damage without a new roll", () => {
  const review = cast("orb", "Wizard", 5, 3);
  expect(review(hit(20))).toMatchObject({ status: "incomplete", outcomes: [] });
  const fire = review(hit(20), { choice: "fire" });
  expect(fire).toMatchObject({ status: "ready", use: { resolution: { damage: [{ roll: { text: "5d8" } }] } },
    outcomes: [{ effect: { portions: [{ damageType: "fire", amount: 20 }] } }] });
  expect(review(hit(20), { choice: "cold" }, "gm", true)).toMatchObject({ status: "incomplete" });
  expect(review({ ...hit(20), hex: 4 } as UseRolls, { choice: "cold" }, "gm", true)).toMatchObject({ status: "ready",
    outcomes: [{ effect: { portions: [{ damageType: "cold", amount: 20 }, { damageType: "necrotic", amount: 4 }] } }] });
  expect(parseUseIntent(fire.intent)).toMatchObject({ ok: true, value: { choice: "fire" } });
  // The leaps depend on the slot.
  expect(JSON.stringify(fire.use.coverage)).toContain("up to 3 times");
  expect(() => review(hit(20), { choice: "psychic" })).toThrow();
});

test("Sorcerous Burst accepts up to its extra dice, and a critical hit doubles only the base dice", () => {
  // Level 5 with a Charisma of 16: 2d8, and three more dice.
  const review = cast("burst", "Sorcerer", 5, 0);
  const choice = { choice: "psychic" };
  expect(review(hit(40), choice)).toMatchObject({ status: "ready", use: { resolution: { damage: [{
    roll: { min: 2, max: 40, burst: { dice: "2d8", extra: 3 } }, critical: { min: 4, max: 56, burst: { dice: "4d8", extra: 3 } },
  }] } } });
  expect(review(hit(41), choice).status).toBe("blocked");
  expect(review(hit(56, "critical"), choice).status).toBe("ready");
  expect(review(hit(57, "critical"), choice).status).toBe("blocked");
});

test("Steel Wind Strike takes one strike for each chosen target and none twice", () => {
  const review = cast("windStrike", "Wizard", 9, 5, [A, B]);
  const strike = (instanceId: number, damage = 30) => ({ instanceId, grade: "hit" as const, damage });
  const ready = review({ kind: "attacks", attacks: [strike(2), { instanceId: 3, grade: "miss" }] });
  expect(ready).toMatchObject({ status: "ready", use: { resolution: { count: 5, each: true, melee: true, damage: { roll: { text: "6d10" } } } },
    outcomes: [{ instanceId: 2, effect: { portions: [{ damageType: "force", amount: 30 }] } }, { instanceId: 3, result: "miss" }] });
  expect(review({ kind: "attacks", attacks: [strike(2)] }).status).toBe("blocked");
  expect(review({ kind: "attacks", attacks: [strike(2), strike(2)] })).toMatchObject({ status: "blocked",
    issues: expect.arrayContaining([expect.objectContaining({ code: "repeatedTarget" })]) });
  expect(review({ kind: "attacks", attacks: [strike(2), { ...strike(3), hex: 5 }] }, {}, "gm", true).status).toBe("incomplete");
});

test("a Witch Bolt that misses still leaves its concentration", () => {
  const review = cast("witchBolt", "Wizard", 3, 2);
  expect(review({ kind: "attack", grade: "miss" })).toMatchObject({ status: "ready",
    lasting: { concentration: true, recipients: [{ instanceId: 2 }] }, use: { resolution: { damage: [{ roll: { text: "3d12" } }] } } });
  // Its damage would also test the concentration it starts.
  const self = participant(PC.instanceId, { templateId: PC.templateId });
  expect(cast("witchBolt", "Wizard", 3, 2, [self], [])(hit(20))).toMatchObject({ status: "blocked",
    issues: expect.arrayContaining([expect.objectContaining({ code: "answer", instanceId: 1 })]) });
});

test("Power Word Fortify divides 120 temporary HP and reads no balance", () => {
  const review = cast("fortify", "Cleric", 13, 7, [A, B]);
  const shares = (a: number, b: number) => review({ kind: "heal", amounts: [{ instanceId: 2, amount: a }, { instanceId: 3, amount: b }] }, {}, "player");
  expect(shares(100, 21)).toMatchObject({ status: "blocked", issues: [{ code: "range" }] });
  expect(shares(100, 0).status).toBe("blocked");
  expect(shares(100, 20)).toMatchObject({ status: "ready", route: "direct",
    outcomes: [{ effect: { kind: "grant", amount: 100 } }, { effect: { kind: "grant", amount: 20 } }] });
});

test.each([["orb", "Wizard", "Elemental Affinity"], ["windStrike", "Wizard", "Overchannel"], ["fortify", "Cleric", "Wild Magic Surge"]] as const)(
  "%s is left to the table for a sheet with %s's %s", (key, className, name) => {
    const { sheet, source } = caster(key, className, 17, [name]);
    expect(pcUseOffer(sheet, source, { from: "sheet" })).toMatchObject({ code: "modified" });
  });
