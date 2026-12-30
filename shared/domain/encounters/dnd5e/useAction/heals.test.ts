import { expect, test } from "vitest";
import { pcSpellMark } from "../pcSpellGrants.js";
import { projectPcSheet } from "../pcSheet.js";
import { spellDefinition } from "./definitions.js";
import { board, CLERIC, mira, participant, sheetIntent, sheetSpell, spellRecord, type SpellKey } from "./fixtures.testSupport.js";
import { parseUseIntent } from "./intent.js";
import { reviewUse } from "./review.js";
import { spellRecordText } from "./source.js";
import type { UseRolls } from "./types.js";

const ALLIES = [participant(2, { affiliation: "party" }), participant(3, { affiliation: "ally" })];
const KEYS = { heal: "xphb/heal", massHeal: "xphb/mass-heal", powerWordHeal: "xphb/power-word-heal" } as const;

// The fixture has stand-in text for these spells, so the review accepts that text here.
for (const [key, definition] of Object.entries(KEYS)) spellDefinition(definition)!.text = spellRecordText(spellRecord(key as SpellKey));

/** Mira as a level 17 Cleric with one of the spells as an ordinary level choice. */
function cast(key: keyof typeof KEYS, slot: number, targets = ALLIES.slice(0, 1)) {
  const spell = sheetSpell(key, key, { availability: "preparable" });
  const base = mira({ build: build => {
    const owner = build.classes[0];
    owner.level = 17;
    owner.origin.applied = [pcSpellMark(spell.id, "level", 11, "classLevel")];
    build.spellSources = [{ ...build.spellSources[0], origin: { name: "Cleric", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [spell] }];
  } });
  const sheet = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } }), featureCatalog: base.featureCatalog };
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
    { kind: "slot", poolId: `slot:${slot}` as never, marked: false }, { kind: "heal" }, targets);
  return (rolls: UseRolls = { kind: "heal" }) => {
    const result = reviewUse({ ...intent, rolls }, { kind: "pc", sheet, evidence: { from: "sheet" } }, board("player", ALLIES));
    if (!result.ok) throw new Error(result.refusal.message);
    return result.preview;
  };
}

test.each([[6, 70], [8, 90]])("Heal from a level %i slot restores %i with nothing to roll", (slot, amount) => {
  const review = cast("heal", slot);
  expect(review()).toMatchObject({ status: "ready", route: "direct", outcomes: [{ effect: { kind: "heal", amount } }] });
  expect(review({ kind: "heal", total: amount }).status).toBe("blocked");
});

test("Power Word Heal restores everything without knowing any target's HP", () => {
  // A player's board holds no HP for anyone else, and the outcome needs none.
  expect(cast("powerWordHeal", 9)()).toMatchObject({ status: "ready", outcomes: [{ effect: { kind: "heal", amount: "full" } }] });
});

test("Mass Heal wants a share for every target, within 700 together", () => {
  const review = cast("massHeal", 9, ALLIES);
  const shares = (...amounts: number[]) => review({ kind: "heal", amounts: amounts.map((amount, i) => ({ instanceId: ALLIES[i].instanceId, amount })) });
  expect(shares(5).status).toBe("incomplete");
  expect(shares(400, 301)).toMatchObject({ status: "blocked", issues: [{ code: "range" }] });
  expect(shares(5, 0)).toMatchObject({ status: "blocked", issues: [{ code: "range", instanceId: 3 }] });
  const partial = shares(5, 6);
  expect(partial).toMatchObject({ status: "ready", outcomes: [{ effect: { amount: 5 } }, { effect: { amount: 6 } }] });
  expect(parseUseIntent(partial.intent)).toMatchObject({ ok: true, value: { rolls: partial.intent.rolls } });
});
