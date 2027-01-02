import { describe, expect, test } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { validateDnD5eEvent } from "./dnd5eEventValidator.js";

const REFUSAL = "Invalid DnD5e event: unsupported fields or values";
const uuid = "123e4567-e89b-12d3-a456-426614174000";
const event = (type: string, values: unknown, extra: object = {}) => ({ type, values, ...extra }) as unknown as DnD5eEncounterEvent;
const effect = (values: object) => event("effect", values);
const roster = (command: object, expectedVersion: number | string = 4) => event("roster", { expectedVersion, command });
const token = { runId: uuid, turnGeneration: 1, slotId: "actor:0" };
const advance = { token, controllers: [{ controllerUserIds: [], controllerRevision: 0 }], pendingIds: [], defer: false };
const preview = { encounterId: 12, runId: uuid, version: 3, kind: "undo", anchorOperationId: uuid,
  targets: [{ operationId: uuid, expectedLastReversalId: null }] };
const choice = { instanceId: 1, hp: 15, reviewed: { carryRevision: 4, currentHp: 18, maxHp: 26, fullHp: 26, tempHp: 3, source: null } };
const opening = (choices: object[], extra: object = {}) => event("startCombat", { openingHp: { expectedVersion: 4, choices, ...extra } });
const reviewed = { encounterId: 12, runId: null, source: null, actionSource: { kind: "unknown" }, mode: "rolled", expression: "5 + 9",
  portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: null }],
  recipients: [{ recipient: { instanceId: 1, templateId: 7 }, facts: { targetId: 1, status: "known", defenses: [] }, share: "full" }] };
const condition = { name: "Poisoned", startedOnRound: null, duration: null };

/** Each case pairs one accepted request with variants that differ from it in a single field,
 * so a refusal can only come from the field named in the title. */
const cases: { type: string; valid: DnD5eEncounterEvent; invalid: [string, DnD5eEncounterEvent][] }[] = [
  { type: "damage", valid: event("damage", { targetId: 1, amount: 3 }), invalid: [
    ["a negative amount", event("damage", { targetId: 1, amount: -3 })],
    ["a fractional amount", event("damage", { targetId: 1, amount: 1.5 })],
    ["NaN", event("damage", { targetId: 1, amount: Number.NaN })],
    ["an amount past the stored integer", event("damage", { targetId: 1, amount: 2_147_483_648 })],
    ["a string target", event("damage", { targetId: "1", amount: 3 })],
    ["a source with the wrong shape", event("damage", { targetId: 1, amount: 3, source: { kind: "combatant" } })],
  ] },
  { type: "reviewDamage", valid: event("reviewDamage", reviewed), invalid: [
    ["a blank type standing for confirmed Other", event("reviewDamage", { ...reviewed, portions: [reviewed.portions[0], { amount: 9, damageType: "" }] })],
    ["portions that do not add up", event("reviewDamage", { ...reviewed, expression: "5 + 8" })],
    ["an unknown field beside the values", event("reviewDamage", reviewed, { note: "x" })],
  ] },
  { type: "reviewDamage for a turn", valid: event("reviewDamage", { ...reviewed, link: { applicationId: 1, dueId: 4 } }), invalid: [
    ["a link without its turn", event("reviewDamage", { ...reviewed, link: { applicationId: 1 } })],
    ["a turn that is no number", event("reviewDamage", { ...reviewed, link: { applicationId: 1, dueId: "4" } })],
    ["an unknown field in the link", event("reviewDamage", { ...reviewed, link: { applicationId: 1, dueId: 4, recipientIds: [1] } })],
    ["an empty link", event("reviewDamage", { ...reviewed, link: null })],
  ] },
  { type: "reviewDamage of an effect without timing", valid: event("reviewDamage", { ...reviewed, link: { applicationId: 1, dueId: null } }), invalid: [
    ["no effect", event("reviewDamage", { ...reviewed, link: { applicationId: null, dueId: null } })],
  ] },
  { type: "no damage this time", valid: event("effect", { type: "noDamage", dueId: 4, recipientIds: [2, 3] }), invalid: [
    ["nobody", event("effect", { type: "noDamage", dueId: 4, recipientIds: [] })],
    ["the same recipient twice", event("effect", { type: "noDamage", dueId: 4, recipientIds: [2, 2] })],
    ["no turn", event("effect", { type: "noDamage", dueId: null, recipientIds: [2] })],
    ["an outcome of the client's own", event("effect", { type: "noDamage", dueId: 4, recipientIds: [2], outcome: "hit" })],
  ] },
  { type: "damage timing", valid: event("effect", { type: "edit", applicationId: 1, revision: 1, overrides: { damageTiming: null } }), invalid: [
    ["what its source has one of at a time", event("effect", { type: "edit", applicationId: 1, revision: 1, single: "blessing", overrides: { damageTiming: null } })],
    ["an unknown boundary", event("effect", { type: "edit", applicationId: 1, revision: 1, overrides: { damageTiming: { anchor: "source", boundary: "middle" } } })],
    ["one recipient's own timing", event("effect", { type: "recipient", applicationId: 1, revision: 1, recipientId: 2, overrides: { damageTiming: null } })],
  ] },
  { type: "damage from a group", valid: event("damage", { targetId: 1, amount: 3, source: { kind: "group", groupId: 1 } }), invalid: [
    ["a group source without a group", event("damage", { targetId: 1, amount: 3, source: { kind: "group" } })],
    ["a group source that also names a member", event("damage", { targetId: 1, amount: 3, source: { kind: "group", groupId: 1, instanceId: 2 } })],
  ] },
  { type: "heal", valid: event("heal", { targetId: 1, amount: 3, source: { kind: "environment" } }), invalid: [
    ["a negative target", event("heal", { targetId: -1, amount: 3 })],
    ["an environment source with an instance", event("heal", { targetId: 1, amount: 3, source: { kind: "environment", instanceId: 2 } })],
  ] },
  { type: "startCombat with starting HP", valid: opening([choice, { ...choice, instanceId: 2, hp: "full" },
    { ...choice, instanceId: 3, hp: "keep", reviewed: { ...choice.reviewed, source: { encounterId: 9, instanceId: 0 } } }], { wholeParty: true }), invalid: [
    ["choices without their wrapper", event("startCombat", { expectedVersion: 4, choices: [choice] })],
    ["an unexpected field beside the choices", event("startCombat", { ...opening([choice]).values, version: 4 })],
    ["an unexpected field alone", event("startCombat", { version: 4 })],
    ["an undefined wrapper", event("startCombat", { openingHp: undefined })],
    ["choices beside the values", event("startCombat", {}, { openingHp: opening([choice]).values })],
    ["a whole-party flag other than true", opening([choice], { wholeParty: false })],
    ["an unknown field inside", opening([choice], { party: true })],
    ["no choices", opening([])],
    ["a repeated PC", opening([choice, { ...choice, hp: "full" }])],
    ["an amount above the reviewed maximum", opening([{ ...choice, hp: 27 }])],
    ["a negative amount", opening([{ ...choice, hp: -1 }])],
    ["a fractional amount", opening([{ ...choice, hp: 1.5 }])],
    ["an unknown word", opening([{ ...choice, hp: "half" }])],
    ["a missing review", opening([{ instanceId: 1, hp: 15 }])],
    ["a review without its carry revision", opening([{ ...choice, reviewed: { ...choice.reviewed, carryRevision: undefined } }])],
    ["a review without temporary HP", opening([{ ...choice, reviewed: { carryRevision: 4, currentHp: 18, maxHp: 26, fullHp: 26, source: null } }])],
    ["a review without its source", opening([{ ...choice, reviewed: { carryRevision: 4, currentHp: 18, maxHp: 26, fullHp: 26, tempHp: 3 } }])],
    ["a partial source", opening([{ ...choice, reviewed: { ...choice.reviewed, source: { encounterId: 9 } } }])],
    ["a temporary HP change", opening([{ ...choice, tempHp: 3 }])],
    ["a missing board version", event("startCombat", { openingHp: { choices: [choice] } })],
    ["null", event("startCombat", { openingHp: null })],
  ] },
  { type: "setHp", valid: event("setHp", { targetId: 1, hp: 30 }), invalid: [["Infinity", event("setHp", { targetId: 1, hp: Infinity })]] },
  { type: "setCurrentHp", valid: event("setCurrentHp", { targetId: 1, hp: 0 }), invalid: [["a negative value", event("setCurrentHp", { targetId: 1, hp: -1 })]] },
  { type: "setTempHp", valid: event("setTempHp", { targetId: 1, tempHp: 5 }), invalid: [["a missing value", event("setTempHp", { targetId: 1 })]] },
  { type: "setTempHp", valid: event("setTempHp", { targetId: 1, tempHp: 5, correction: true }), invalid: [
    ["a correction that is false", event("setTempHp", { targetId: 1, tempHp: 5, correction: false })],
    ["a correction as text", event("setTempHp", { targetId: 1, tempHp: 5, correction: "yes" })],
    ["a correction on a heal", event("heal", { targetId: 1, amount: 5, correction: true })],
    ["a correction on an exact HP", event("setCurrentHp", { targetId: 1, hp: 5, correction: true })],
  ] },
  { type: "setInitiative", valid: event("setInitiative", { targetId: 1, initiative: -2.5 }), invalid: [
    ["NaN", event("setInitiative", { targetId: 1, initiative: Number.NaN })],
    ["a string", event("setInitiative", { targetId: 1, initiative: "12" })],
  ] },
  { type: "moveToGrave", valid: event("moveToGrave", { targetId: 1 }), invalid: [
    ["a missing target", event("moveToGrave", {})],
    ["a mark only the server makes", event("moveToGrave", { targetId: 1, shown: true })],
    ["burial facts only the server knows", event("moveToGrave", { targetId: 1, burial: { version: 1, round: 1, automatic: true } })],
  ] },
  { type: "restoreFromGrave", valid: event("restoreFromGrave", { targetId: 1, hp: 4 }), invalid: [
    ["a negative HP", event("restoreFromGrave", { targetId: 1, hp: -4 })],
    ["a place only the server resolves", event("restoreFromGrave", { targetId: 1, hp: 4, positions: ["actor:1"] })],
    ["a version that is not one", event("restoreFromGrave", { targetId: 1, hp: 4, expectedVersion: -1 })],
  ] },
  { type: "setDeathSaves", valid: event("setDeathSaves", { targetId: 1, successes: 3, failures: 0 }), invalid: [
    ["a fourth success", event("setDeathSaves", { targetId: 1, successes: 4, failures: 0 })],
    ["a negative failure", event("setDeathSaves", { targetId: 1, successes: 0, failures: -1 })],
  ] },
  { type: "setSpend", valid: event("setSpend", { targetId: 1, kind: "bonus", used: true, seen: { start: 3, count: 0 } }), invalid: [
    ["a non-boolean flag", event("setSpend", { targetId: 1, kind: "bonus", used: 1, seen: { start: 3, count: 0 } })],
    ["a kind nobody can mark by hand", event("setSpend", { targetId: 1, kind: "a:b", used: true, seen: { start: 3, count: 0 } })],
    ["nothing seen", event("setSpend", { targetId: 1, kind: "bonus", used: true })],
    ["what it was spent on, which only the server says", event("setSpend", { targetId: 1, kind: "bonus", used: true, seen: { start: 3, count: 0 }, on: "Shove" })],
  ] },
  { type: "setHidden", valid: event("setHidden", { targetId: 1, hidden: true }), invalid: [["a non-boolean flag", event("setHidden", { targetId: 1, hidden: "yes" })]] },
  { type: "setMaxHp", valid: event("setMaxHp", { targetId: 1, hp: 68 }), invalid: [
    ["zero", event("setMaxHp", { targetId: 1, hp: 0 })],
    ["a fraction", event("setMaxHp", { targetId: 1, hp: 6.5 })],
    ["a field of its own", event("setMaxHp", { targetId: 1, hp: 68, current: 5 })],
  ] },
  { type: "setArmorClass", valid: event("setArmorClass", { targetId: 1, ac: 19 }), invalid: [
    ["a fraction", event("setArmorClass", { targetId: 1, ac: 19.5 })],
    ["a negative number", event("setArmorClass", { targetId: 1, ac: -1 })],
    ["three digits", event("setArmorClass", { targetId: 1, ac: 100 })],
    ["no number and no null", event("setArmorClass", { targetId: 1 })],
  ] },
  { type: "setArmorClass", valid: event("setArmorClass", { targetId: 1, ac: null }), invalid: [["a field of its own", event("setArmorClass", { targetId: 1, ac: null, hidden: true })]] },
  { type: "setConditions", valid: event("setConditions", { targetId: 1, conditions: [condition], exhaustion: 2 }), invalid: [
    ["a blank condition name", event("setConditions", { targetId: 1, conditions: [{ ...condition, name: "  " }] })],
    ["a zero duration", event("setConditions", { targetId: 1, conditions: [{ ...condition, duration: 0 }] })],
    ["conditions that are not a list", event("setConditions", { targetId: 1, conditions: "Poisoned" })],
    ["exhaustion above the limit", event("setConditions", { targetId: 1, conditions: [], exhaustion: 7 })],
  ] },
  { type: "addEntity", valid: event("addEntity", { templateId: 100, name: "Goblin", hp: 7, hidden: true, currentHp: 3 }), invalid: [
    ["a blank name", event("addEntity", { templateId: 100, name: " ", hp: 7 })],
    ["zero HP", event("addEntity", { templateId: 100, name: "Goblin", hp: 0 })],
    ["a negative current HP", event("addEntity", { templateId: 100, name: "Goblin", hp: 7, currentHp: -1 })],
  ] },
  { type: "removeEntity", valid: event("removeEntity", { instanceId: 2 }), invalid: [["a fractional instance", event("removeEntity", { instanceId: 2.5 })]] },
  { type: "addParty", valid: event("addParty", {}), invalid: [["any value", event("addParty", { templateId: 1 })]] },
  { type: "updateEncounterSettings", valid: event("updateEncounterSettings", { patch: { visibility: { monsterHp: "status" } } }), invalid: [
    ["an unknown setting", event("updateEncounterSettings", { patch: { nonsense: true } })],
    ["a value outside the choices", event("updateEncounterSettings", { patch: { visibility: { monsterHp: "everything" } } })],
  ] },
  { type: "advanceTurn", valid: event("advanceTurn", advance), invalid: [
    ["a token without a slot", event("advanceTurn", { ...advance, token: { runId: uuid, turnGeneration: 1 } })],
    ["a malformed slot", event("advanceTurn", { ...advance, token: { ...token, slotId: "slot:1" } })],
    ["no controllers", event("advanceTurn", { ...advance, controllers: [] })],
    ["a missing defer flag", event("advanceTurn", { token, controllers: advance.controllers, pendingIds: [] })],
    ["an extra field on the event", event("advanceTurn", advance, { extra: 1 })],
  ] },
  { type: "history", valid: event("history", preview), invalid: [
    ["a run that is not an ID", event("history", { ...preview, runId: "fight" })],
    ["an unknown kind", event("history", { ...preview, kind: "redoAll" })],
    ["no targets", event("history", { ...preview, targets: [] })],
    ["more targets than versions", event("history", { ...preview, version: 0 })],
    ["an extra field", event("history", { ...preview, extra: true })],
    ["an empty list of kept counters", event("history", { ...preview, kind: "rewind", kept: [] })],
    ["a kept counter without a character", event("history", { ...preview, kind: "rewind", kept: [{ poolId: "dice" }] })],
    ["a kept counter in one Undo", event("history", { ...preview, kind: "undo", kept: [{ entityId: 1, poolId: "dice" }] })],
  ] },
  { type: "roster add", valid: roster({ type: "add", templateId: 100, hidden: true }), invalid: [
    ["template zero", roster({ type: "add", templateId: 0 })],
    ["an unknown field", roster({ type: "add", templateId: 100, bogus: 5 })],
    ["a string version", roster({ type: "add", templateId: 100 }, "4")],
  ] },
  { type: "roster edit", valid: roster({ type: "edit", instanceId: 1, displayName: "Orc", affiliation: "enemy" }), invalid: [
    ["no change at all", roster({ type: "edit", instanceId: 1 })],
    ["an unknown affiliation", roster({ type: "edit", instanceId: 1, affiliation: "boss" })],
  ] },
  { type: "roster identity", valid: roster({ type: "identity", instanceId: 1, name: "Chest", disguised: true, icon: "game-icons:chest" }), invalid: [
    ["no change at all", roster({ type: "identity", instanceId: 1 })],
    ["a blank name", roster({ type: "identity", instanceId: 1, name: " " })],
    ["a disguise that is not a choice", roster({ type: "identity", instanceId: 1, disguised: null })],
    ["an icon that is markup", roster({ type: "identity", instanceId: 1, icon: "<svg>" })],
    ["an icon key past the limit", roster({ type: "identity", instanceId: 1, icon: "a".repeat(65) })],
    ["fields only the server writes", roster({ type: "identity", instanceId: 1, displayName: "Chest", displayNameSource: "automatic" })],
  ] },
  { type: "roster identity reset", valid: roster({ type: "identity", instanceId: 1, name: null, icon: null }), invalid: [["another member's edit fields", roster({ type: "identity", instanceId: 1, name: null, hidden: false })]] },
  { type: "roster initiative", valid: roster({ type: "initiative", instanceId: 1, initiative: null }), invalid: [["NaN", roster({ type: "initiative", instanceId: 1, initiative: Number.NaN })]] },
  { type: "roster group", valid: roster({ type: "group", memberIds: [1, 2], name: "Pack", rollerId: 1 }), invalid: [
    ["a repeated member", roster({ type: "group", memberIds: [1, 1], name: "Pack", rollerId: 1 })],
    ["no members", roster({ type: "group", memberIds: [], name: "Pack", rollerId: 1 })],
    ["a blank name", roster({ type: "group", memberIds: [1], name: "", rollerId: 1 })],
  ] },
  { type: "roster join", valid: roster({ type: "join", memberIds: [3], groupId: 1 }), invalid: [["no group", roster({ type: "join", memberIds: [3] })]] },
  { type: "roster editGroup", valid: roster({ type: "editGroup", groupId: 1, name: "Horde" }), invalid: [["nothing to change", roster({ type: "editGroup", groupId: 1 })]] },
  { type: "roster editGroup credit", valid: roster({ type: "editGroup", groupId: 1, credit: null }), invalid: [["an unknown credit rule", roster({ type: "editGroup", groupId: 1, credit: "shared" })]] },
  { type: "roster split", valid: roster({ type: "split", memberIds: [1] }), invalid: [["a negative member", roster({ type: "split", memberIds: [-1] })],
    ["a place only the server resolves", roster({ type: "split", memberIds: [1], reachedBy: { members: [1] } })]] },
  { type: "roster park", valid: roster({ type: "park", memberIds: [1] }), invalid: [["members that are not a list", roster({ type: "park", memberIds: 1 })]] },
  { type: "roster deploy", valid: roster({ type: "deploy", memberIds: [1], hidden: false, timing: "actNext" }), invalid: [
    ["an unknown timing", roster({ type: "deploy", memberIds: [1], hidden: false, timing: "now" })],
    ["a visibility that is not a choice", roster({ type: "deploy", memberIds: [1], hidden: null, timing: "normal" })],
    ["a score in words", roster({ type: "deploy", memberIds: [1], timing: "normal", initiative: "missing" })],
    ["a score without an end", roster({ type: "deploy", memberIds: [1], timing: "normal", initiative: Infinity })],
  ] },
  { type: "roster deploy as prepared", valid: roster({ type: "deploy", memberIds: [1], timing: "normal", initiative: "roll" }), invalid: [
    ["a position", roster({ type: "deploy", memberIds: [1], timing: "normal", before: "actor:0" })],
  ] },
  { type: "roster order", valid: roster({ type: "order", initiativeOrder: [2, 1] }), invalid: [["a repeated entry", roster({ type: "order", initiativeOrder: [2, 2] })]] },
  { type: "roster applyComposition", valid: roster({ type: "applyComposition", id: 5, revision: 1 }), invalid: [["revision zero", roster({ type: "applyComposition", id: 5, revision: 0 })]] },
  { type: "roster (unknown command)", valid: roster({ type: "split", memberIds: [1] }), invalid: [["a command that does not exist", roster({ type: "explode", memberIds: [1] })]] },
  { type: "effect apply", valid: effect({ type: "apply", source: "manual", targets: [{ instanceId: 1 }], preset: { name: "Bless" } }), invalid: [
    ["no targets", effect({ type: "apply", source: "manual", targets: [], preset: { name: "Bless" } })],
    ["a source that is not a combatant", effect({ type: "apply", source: "dragon", targets: [{ instanceId: 1 }], preset: { name: "Bless" } })],
    ["a preset with library sources", effect({ type: "apply", source: "manual", targets: [{ instanceId: 1 }], preset: { name: "Bless", sources: [] } })],
    ["an unknown concentration choice", effect({ type: "apply", source: "manual", targets: [{ instanceId: 1 }], preset: { name: "Bless" }, concentration: "maybe" })],
  ] },
  { type: "effect preset", valid: effect({ type: "preset", source: 0, effect: { kind: "library", id: 70_000_001, revision: 2 }, targets: [{ instanceId: 1 }] }), invalid: [
    ["revision zero", effect({ type: "preset", source: 0, effect: { kind: "library", id: 70_000_001, revision: 0 }, targets: [{ instanceId: 1 }] })],
    ["an unknown kind of effect", effect({ type: "preset", source: 0, effect: { kind: "item", id: 7, revision: 2 }, targets: [{ instanceId: 1 }] })],
    ["a slot for a library effect", effect({ type: "preset", source: 0, effect: { kind: "library", id: 7, revision: 2 }, castLevel: 3, targets: [{ instanceId: 1 }] })],
    ["a slot above the ninth", effect({ type: "preset", source: 0, effect: { kind: "spell", id: 7, revision: 2 }, castLevel: 10, targets: [{ instanceId: 1 }] })],
    ["a blank variant", effect({ type: "preset", source: 0, effect: { kind: "library", id: 70_000_001, revision: 2 }, variantKey: " ", targets: [{ instanceId: 1 }] })],
  ] },
  { type: "effect edit", valid: effect({ type: "edit", applicationId: 3, revision: 1, source: 2 }), invalid: [
    ["nothing to change", effect({ type: "edit", applicationId: 3, revision: 1 })],
    ["a missing revision", effect({ type: "edit", applicationId: 3, source: 2 })],
  ] },
  { type: "effect recipient", valid: effect({ type: "recipient", applicationId: 3, revision: 1, recipientId: 4, overrides: {} }), invalid: [["no overrides", effect({ type: "recipient", applicationId: 3, revision: 1, recipientId: 4 })]] },
  { type: "effect suppress", valid: effect({ type: "suppress", applicationId: 3, revision: 1, recipientId: 4, condition: "poisoned" }), invalid: [["a condition that does not exist", effect({ type: "suppress", applicationId: 3, revision: 1, recipientId: 4, condition: "sleepy" })]] },
  { type: "effect remove", valid: effect({ type: "remove", applicationId: 3, revision: 1 }), invalid: [["a fractional recipient", effect({ type: "remove", applicationId: 3, revision: 1, recipientId: 1.5 })]] },
  { type: "effect exhaustion", valid: effect({ type: "exhaustion", instanceId: 1, level: 2 }), invalid: [
    ["level six without confirmation", effect({ type: "exhaustion", instanceId: 1, level: 6 })],
    ["a level past six", effect({ type: "exhaustion", instanceId: 1, level: 7, confirmed: true })],
  ] },
  { type: "effect resolve", valid: effect({ type: "resolve", pendingId: 5, revision: 1, outcome: "success" }), invalid: [
    ["an unknown outcome", effect({ type: "resolve", pendingId: 5, revision: 1, outcome: "maybe" })],
    ["an override without an ability", effect({ type: "resolve", pendingId: 5, revision: 1, outcome: "override", dc: 12 })],
    ["an empty batch", effect({ type: "resolve", resolutions: [] })],
  ] },
  { type: "effect stand and endConcentration", valid: effect({ type: "endConcentration", instanceId: 1 }), invalid: [
    ["an extra field", effect({ type: "stand", instanceId: 1, level: 1 })],
  ] },
  { type: "effect removeLegacy", valid: effect({ type: "removeLegacy", id: 9 }), invalid: [["a missing id", effect({ type: "removeLegacy" })]] },
  { type: "effect (unknown command)", valid: effect({ type: "remove", applicationId: 3, revision: 1 }), invalid: [["a command that does not exist", effect({ type: "obliterate", applicationId: 3 })]] },
];

describe("validateDnD5eEvent accepts a well-formed request and refuses each single-field defect", () => {
  for (const { type, valid, invalid } of cases) {
    test(`${type}: the well-formed request passes unchanged`, () => {
      expect(validateDnD5eEvent(valid)).toBe(valid);
    });
    test.each(invalid)(`${type}: refuses %s`, (_reason, bad) => {
      expect(() => validateDnD5eEvent(bad)).toThrow(REFUSAL);
    });
  }

  test.each(["startCombat", "endCombat", "resetEncounter"])("%s passes with an empty object of values and is refused with any other values", type => {
    const request = event(type, {});
    expect(validateDnD5eEvent(request)).toBe(request);
    for (const values of [null, undefined, [], "x", 1, true]) {
      expect(() => validateDnD5eEvent(event(type, values))).toThrow(REFUSAL);
    }
  });

  test("Events only the server may produce are refused when a client sends them", () => {
    expect(() => validateDnD5eEvent(event("stabilize", { targetId: 1 }))).toThrow(REFUSAL);
    for (const type of ["effectChange", "rosterChange", "restoreCombat", "nextTurn", "markSecondaryPc", "seedPcVitals", "nonsense"]) {
      expect(() => validateDnD5eEvent(event(type, { targetId: 1, templateId: 1 }))).toThrow(REFUSAL);
    }
  });

  test("A request without an object of values, or with an extra top-level field on a strict type, is refused", () => {
    for (const bad of [event("damage", null), event("damage", [1]), { type: "damage" }, null, "damage"]) {
      expect(() => validateDnD5eEvent(bad as unknown as DnD5eEncounterEvent)).toThrow(REFUSAL);
    }
    expect(() => validateDnD5eEvent(event("roster", { expectedVersion: 1, command: { type: "split", memberIds: [1] } }, { extra: 1 })))
      .toThrow(REFUSAL);
  });
});
