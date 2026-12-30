import { expect, test } from "vitest";
import { pcSpellMark } from "../pcSpellGrants.js";
import { projectPcSheet } from "../pcSheet.js";
import { lastingsOf, spellDefinition } from "./definitions.js";
import { board, CLERIC, mira, participant, sheetIntent, sheetSpell, spellRecord } from "./fixtures.testSupport.js";
import { reviewUse } from "./review.js";
import { spellRecordText, useFingerprint } from "./source.js";
import type { UseBoard, UseParticipant, UseSaveMark } from "./types.js";

const KEYS = { dance: "xphb/ottos-irresistible-dance", stone: "xphb/flesh-to-stone" } as const;
type Spell = keyof typeof KEYS;

// The fixtures have stand-in text and components, so the review accepts those here.
for (const [key, definition] of Object.entries(KEYS)) {
  const spell = spellDefinition(definition)!;
  spell.text = spellRecordText(spellRecord(key as Spell));
  spell.ordinaryClass!.components = useFingerprint("V, S", "");
}

function cast(key: Spell) {
  const spell = sheetSpell(key, key, { availability: "preparable" });
  const base = mira({ build: build => {
    const owner = build.classes[0];
    owner.level = 11;
    owner.origin = { ...owner.origin, name: "Wizard", applied: [pcSpellMark(spell.id, "level", 11, "classLevel")] };
    build.classes = [owner];
    build.spellSources = [{ ...build.spellSources[0], ability: "int", origin: { name: "Wizard", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [spell] }];
  } });
  const sheet = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } }), featureCatalog: base.featureCatalog };
  return (mark?: UseSaveMark, target: Partial<UseParticipant> = {}, seat: UseBoard["seat"] = "gm", more: Partial<UseBoard> = {}) => {
    const member = participant(2, target);
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
      { kind: "slot", poolId: "slot:6" as never, marked: false }, { kind: "save", marks: mark ? [{ instanceId: 2, mark }] : [] }, [member]);
    const result = reviewUse(intent, { kind: "pc", sheet, evidence: { from: "sheet" } }, board(seat, [member], more));
    if (!result.ok) throw new Error(result.refusal.message);
    return result.preview;
  };
}

test.each([["dance", ["charmed"]], ["stone", ["restrained"]]] as const)("%s leaves one effect on a failure and another on a success", (key, conditions) => {
  const review = cast(key);
  const recipients = [{ instanceId: 2 }];
  const failed = review("fail"), passed = review("pass");
  expect(failed).toMatchObject({ status: "ready", outcomes: [{ affected: true }], lasting: { conditions, concentration: true, recipients } });
  expect(failed.lasting?.variantKey).toBeUndefined();
  expect(passed).toMatchObject({ status: "ready", outcomes: [{ affected: true }],
    lasting: { conditions: [], concentration: false, variantKey: "initial-success", recipients } });
  expect(review()).toMatchObject({ status: "incomplete", outcomes: [], lasting: null });
  expect(lastingsOf(spellDefinition(KEYS[key])!)).toHaveLength(2);
});

test("either mark asks to end what the caster concentrates on", () => {
  const held = { source: 1, manual: true, applications: [] };
  for (const mark of ["pass", "fail"] as const) {
    expect(cast("dance")(mark, {}, "gm", { held })).toMatchObject({ status: "incomplete", issues: [{ code: "concentration" }] });
  }
});

test("a spell that can take more targets cannot leave an effect on a success", () => {
  const spell = spellDefinition(KEYS.dance)!, { max } = spell.targeting;
  try {
    for (const several of [{ base: 1, perLevel: 1 }, { base: 2, perLevel: 0 }, null]) {
      spell.targeting.max = several;
      expect(() => cast("dance")("pass")).toThrow(/one target/);
    }
  } finally { spell.targeting.max = max; }
});

test("a known Construct can only pass Flesh to Stone, and only the GM is told", () => {
  const review = cast("stone");
  expect(review("fail", { creatureType: "Construct" })).toMatchObject({ status: "blocked", issues: [{ message: expect.stringContaining("Constructs") }] });
  expect(review("pass", { creatureType: "Construct" }).status).toBe("ready");
  for (const creatureType of [undefined, "Swarm of Tiny Constructs", "Construct or Fey", "Humanoid"]) expect(review("fail", { creatureType }).status).toBe("ready");
  expect(cast("dance")("fail", { creatureType: "Construct" }).status).toBe("ready");
  expect(review(undefined, { creatureType: "Construct" }, "player")).toEqual(review(undefined, {}, "player"));
});
