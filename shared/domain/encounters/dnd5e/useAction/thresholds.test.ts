import { expect, test } from "vitest";
import { changeEffects } from "../combat/applications.js";
import { normalizeEffects } from "../combat/legacyConditions.js";
import { rosterState } from "../combat/rosterReplay.js";
import type { DnD5eEntityState } from "../entity.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { projectPcSheet } from "../pcSheet.js";
import { entity, state } from "../testSupport.js";
import { actionBoardFacts } from "../useActionRequest.js";
import { spellDefinition } from "./definitions.js";
import { board, CLERIC, feature, mira, participant, sheetIntent, sheetSpell, spellRecord } from "./fixtures.testSupport.js";
import { parseUseIntent } from "./intent.js";
import { reviewUse } from "./review.js";
import { spellRecordText, useFingerprint } from "./source.js";
import type { UseBoard, UseParticipant, UseRolls } from "./types.js";

const KEYS = { kill: "xphb/power-word-kill", stun: "xphb/power-word-stun" } as const;
type Spell = keyof typeof KEYS;

// The fixtures have stand-in text and components, so the review accepts those here.
for (const [key, definition] of Object.entries(KEYS)) {
  const spell = spellDefinition(definition)!;
  spell.text = spellRecordText(spellRecord(key as Spell));
  spell.ordinaryClass!.components = useFingerprint("V, S", "");
}

function cast(key: Spell, features: string[] = []) {
  const spell = sheetSpell(key, key, { availability: "preparable" });
  const base = mira({ build: build => {
    const owner = build.classes[0];
    owner.level = 17;
    owner.origin = { ...owner.origin, name: "Wizard", applied: [pcSpellMark(spell.id, "level", 17, "classLevel")] };
    build.classes = [owner];
    build.spellSources = [{ ...build.spellSources[0], ability: "int", origin: { name: "Wizard", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [spell] }];
    build.features = features.map(name => feature(name, name, ""));
  } });
  const sheet = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } }), featureCatalog: base.featureCatalog };
  const slot = spellDefinition(KEYS[key])!.level;
  const targets = [participant(2)];
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
    { kind: "slot", poolId: `slot:${slot}` as never, marked: false }, { kind: "threshold" }, targets);
  return (rolls: Omit<Extract<UseRolls, { kind: "threshold" }>, "kind">, standing?: Partial<NonNullable<UseParticipant["standing"]>>,
    seat: UseBoard["seat"] = "gm") => {
    const target = participant(2, standing && { standing: { hp: 90, deathSaves: false, deathWard: false, ...standing } });
    const result = reviewUse({ ...intent, rolls: { kind: "threshold", ...rolls } }, { kind: "pc", sheet, evidence: { from: "sheet" } }, board(seat, [target]));
    if (!result.ok) throw new Error(result.refusal.message);
    return result.preview;
  };
}

test("exactly the limit is the lower branch, and one HP more the upper", () => {
  const kill = cast("kill"), stun = cast("stun");
  expect(kill({ branch: "atMost" }, { hp: 100 })).toMatchObject({ status: "ready", lasting: null, outcomes: [{ effect: { kind: "dies" } }] });
  expect(kill({ branch: "above", damage: 78 }, { hp: 101 })).toMatchObject({ status: "ready",
    outcomes: [{ effect: { kind: "damage", portions: [{ damageType: "psychic", amount: 78 }] } }] });
  expect(stun({ branch: "atMost" }, { hp: 150 })).toMatchObject({ status: "ready", lasting: { conditions: ["stunned"], recipients: [{ instanceId: 2 }] } });
  expect(stun({ branch: "above" }, { hp: 151 })).toMatchObject({ status: "ready", lasting: { conditions: [], variantKey: "above-150-hp" } });
  const answered = kill({ branch: "above", damage: 78 }, { hp: 101 }).intent;
  expect(parseUseIntent(answered)).toEqual({ ok: true, value: answered });
});

test("an answer for the other branch is blocked, and an unanswered one leaves nothing", () => {
  const kill = cast("kill"), stun = cast("stun");
  const crossed = { status: "blocked", outcomes: [], lasting: null, issues: [{ message: expect.stringContaining("crossed the limit") }] };
  expect(kill({ branch: "atMost" }, { hp: 101 })).toMatchObject(crossed);
  expect(kill({ branch: "above", damage: 78 }, { hp: 100 })).toMatchObject(crossed);
  expect(stun({ branch: "above" }, { hp: 150 })).toMatchObject(crossed);
  expect(kill({}, { hp: 100 })).toMatchObject({ status: "incomplete", outcomes: [] });
  expect(kill({ damage: 78 }, { hp: 101 }).status).toBe("blocked");
  expect(kill({ branch: "above", damage: 145 }, { hp: 101 })).toMatchObject({ status: "blocked", issues: [{ code: "range" }] });
});

test.each([["death saves", { deathSaves: true }], ["Death Ward", { deathWard: true }], ["0 HP", { hp: 0 }]])(
  "%s refuses an outright death before it is confirmed, and leaves the damage and Stun alone", (words, standing) => {
    const kill = cast("kill");
    for (const rolls of [{}, { branch: "atMost" as const }]) {
      expect(kill(rolls, standing)).toMatchObject({ status: "blocked", outcomes: [], issues: [{ message: expect.stringContaining(words) }] });
    }
    expect(kill({ branch: "above", damage: 78 }, { hp: 101, ...("hp" in standing ? {} : standing) }).status).toBe("ready");
    expect(cast("stun")({ branch: "atMost" }, standing).status).toBe("ready");
  });

test("a player hears the same whatever the target is, and cannot answer for the GM", () => {
  for (const key of ["kill", "stun"] as const) {
    const review = cast(key);
    const plain = review({}, undefined, "player");
    expect(plain).toMatchObject({ status: "incomplete", route: "gm", outcomes: [], lasting: null, issues: [{ code: "unanswered", instanceId: 2 }] });
    // Even a board that told a player's client too much changes nothing it says.
    for (const standing of [{ hp: 1 }, { hp: 400 }, { hp: 0, deathSaves: true, deathWard: true }]) {
      expect(review({}, standing, "player")).toEqual(plain);
      expect(review({ branch: "atMost" }, standing, "player")).toEqual(review({ branch: "atMost" }, undefined, "player"));
    }
    expect(review({ branch: "atMost" }, { hp: 1 }, "player")).toMatchObject({ status: "blocked", outcomes: [] });
  }
});

test("Words of Creation leaves its second target to the table, and a surge refuses the cast", () => {
  expect(cast("kill", ["Words of Creation"])({}, { hp: 1 }).use.coverage)
    .toMatchObject({ byHand: expect.arrayContaining([expect.stringContaining("Words of Creation")]) });
  expect(JSON.stringify(cast("stun", ["Words of Creation"])({}, { hp: 1 }).use.coverage)).not.toContain("Words of Creation");
  for (const key of ["kill", "stun"] as const) expect(() => cast(key, ["Tides of Chaos"])({})).toThrow(/Another feature/);
});

test("only the GM's board reads the current HP, without temporary HP, and a running Death Ward under any name", () => {
  const members: DnD5eEntityState[] = [entity(), entity({ instanceId: 1, currentHp: 100, maxHp: 200, tempHp: 30 }), entity({ instanceId: 2 }), entity({ instanceId: 3 })];
  let roster = rosterState(state(4, { entityStates: members }));
  const ward = (instanceId: number, name: string, cast?: true) => {
    const effects = changeEffects(normalizeEffects(roster), roster, { type: "apply", source: 0, targets: [{ instanceId }], preset: { name },
      ...(cast && { cast: { name: "deathWard", printing: "revised" } }) });
    if (!effects) throw new Error("No effect");
    roster = { ...roster, effects };
  };
  ward(1, "Death Ward");
  ward(2, "Second Chance", true);
  ward(3, "Warding Bond");
  const read = (gm: boolean) => actionBoardFacts(roster, "run", gm, members[0], members, () => ({ name: "Ogre", role: "creature" })).participants.map(row => row.standing);
  const at = (hp: number, deathWard: boolean) => ({ hp, deathSaves: false, deathWard });
  const own = members[0].currentHp;
  expect(read(true)).toEqual([at(own, false), at(100, true), at(own, true), at(own, false)]);
  expect(read(false)).toEqual([undefined, undefined, undefined, undefined]);
});
