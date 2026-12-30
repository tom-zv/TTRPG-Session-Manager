import { expect, test } from "vitest";
import { pcSpellMark } from "../pcSpellGrants.js";
import { projectPcSheet } from "../pcSheet.js";
import { spellDefinition } from "./definitions.js";
import { board, CLERIC, mira, participant, sheetIntent, sheetSpell, spellRecord } from "./fixtures.testSupport.js";
import { parseUseIntent } from "./intent.js";
import { reviewUse } from "./review.js";
import { spellRecordText } from "./source.js";

const ALLY = participant(2, { affiliation: "party" });

// The fixture has stand-in text for this spell, so the review accepts that text here.
spellDefinition("xphb/command")!.text = spellRecordText(spellRecord("command"));

/** Mira with one spell taken as an ordinary Cleric level choice. */
function cast(key: "guidance" | "energy" | "bless") {
  const cantrip = key === "guidance";
  const spell = sheetSpell(key, key, { availability: cantrip ? "learned" : "preparable" });
  const base = mira({ build: build => {
    const owner = build.classes[0];
    owner.origin.applied = [pcSpellMark(spell.id, "level", 1, "classLevel")];
    build.spellSources = [{ ...build.spellSources[0], origin: { name: "Cleric", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [spell] }];
  } });
  const sheet = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: cantrip ? [] : [spell.id] } }), featureCatalog: base.featureCatalog };
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
    cantrip ? { kind: "none" } : { kind: "slot", poolId: key === "bless" ? "slot:1" as never : "slot:3" as never, marked: false },
    { kind: "buff" }, [ALLY]);
  return (choice?: string) => reviewUse({ ...intent, ...(choice !== undefined && { choice }) },
    { kind: "pc", sheet, evidence: { from: "sheet" } }, board("player", [ALLY]));
}

test.each([
  ["guidance", "stealth", "skill", "psychics", { reminder: "Add 1d4 to Stealth checks." }],
  ["energy", "fire", "damage type", "force", { variantKey: "fire" }],
] as const)("%s applies nothing without an allowed choice", (key, choice, asked, wrong, lasting) => {
  const review = cast(key);
  expect(review()).toMatchObject({ ok: true, preview: { status: "incomplete",
    issues: [{ code: "unanswered", message: `Choose the ${asked} for this cast.` }] } });
  expect(review(wrong)).toMatchObject({ ok: false, refusal: { code: "changed" } });
  const chosen = review(choice);
  if (!chosen.ok) throw new Error(chosen.refusal.message);
  expect(chosen.preview).toMatchObject({ status: "ready", route: "direct", lasting, intent: { choice } });
  expect(parseUseIntent(chosen.preview.intent)).toMatchObject({ ok: true, value: { choice } });
});

test("a spell that offers no choice refuses one", () => {
  expect(cast("bless")("fire")).toMatchObject({ ok: false, refusal: { code: "changed" } });
});

test("a choice on a saving throw picks the preset's variant and is asked until it is chosen", () => {
  const spell = sheetSpell("command", "command", { availability: "preparable" });
  spell.details = { ...spell.details!, components: "V" };
  const base = mira({ build: build => {
    const owner = build.classes[0];
    owner.origin.applied = [pcSpellMark(spell.id, "level", 1, "classLevel")];
    build.spellSources = [{ ...build.spellSources[0], origin: { name: "Cleric", book: "XPHB", catalogId: owner.origin.catalogId }, spells: [spell] }];
  } });
  const sheet = { ...projectPcSheet({ entity: base.entity, build: base.build, revisions: base.revisions, context: base.context,
    play: { ...base.play, preparedSpellIds: [spell.id] } }), featureCatalog: base.featureCatalog };
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: CLERIC, spellId: spell.id },
    { kind: "slot", poolId: "slot:1", marked: false }, { kind: "save", marks: [{ instanceId: 3, mark: "fail" }] }, [participant(3)]);
  const review = (choice?: string) => reviewUse({ ...intent, ...(choice !== undefined && { choice }) },
    { kind: "pc", sheet, evidence: { from: "sheet" } }, board("gm", [participant(3)]));
  expect(review()).toMatchObject({ ok: true, preview: { status: "incomplete",
    issues: [{ code: "unanswered", message: "Choose the command word for this cast." }] } });
  expect(review("dance")).toMatchObject({ ok: false, refusal: { code: "changed" } });
  expect(review("flee")).toMatchObject({ ok: true, preview: { status: "ready",
    lasting: { preset: "core/spells/command", variantKey: "flee" }, intent: { choice: "flee" } } });
});
