import { expect, test } from "vitest";
import type { EffectSave } from "shared/DTO/effects/types.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { normalizeRoster } from "shared/domain/encounters/dnd5e/combat/roster.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot, replayTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { afterDamage, pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { state, withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import { answer, blanksOf, canceledBy, failBlanks, filledIn, matchAnswers, rollFor, settle, type SaveAnswers } from "./saveAnswers.js";
import { rollD20, savingThrow } from "../../Shared/UseAction/saves.js";
import { saveRows } from "./saveRows.js";

const NAMES = ["Captain", "Seren", "Seren", "Rook"];
const rule: EffectSave = { anchor: "source", boundary: "end", ability: "wis", dc: { kind: "fixed", value: 14 }, onSuccess: "endRecipient", onFailure: "continue" };
const board = normalizeRoster(state(4));
const people = (change: Partial<DnD5eEntity> = {}) => board.entityStates.map((member): DnD5eEntity => ({
  ...member, name: NAMES[member.instanceId], role: "creature", ac: 12, speeds: { walk: 30 }, controllerUserIds: [], controllerRevision: 1,
  saves: { wis: "+2", con: "+3" }, ...change } as DnD5eEntity));
const cast = (effects: EffectsState, source: number, targets: number[], saves = [rule], name = "Roar") =>
  changeEffects(effects, board, { type: "apply", source, targets: targets.map(instanceId => ({ instanceId })), preset: { name, saves, concentration: true } })!;
const list = (effects: EffectsState, members = people(), on: RosterState = board, loss = true) =>
  saveRows(effects, pendingForTurn({ ...on, effects }), members, true, () => true, loss);
const roar = cast(normalizeEffects(board), 0, [1, 2, 3]);

test("a check of this turn is the same one whatever was allocated in between, and not the one of another turn", () => {
  const before = list(roar), after = list(afterDamage(roar, 0, 8, false)).filter(row => row.projected);
  expect(after.map(row => row.prompt.id)).not.toEqual(before.map(row => row.prompt.id));
  expect(after.map(row => [row.key, row.signature])).toEqual(before.map(row => [row.key, row.signature]));
  const twice = withExtraTurn(board, 0, 5);
  let extra = twice;
  while (currentSlot(extra)?.id !== "extra:0") extra = replayTurn(extra)!.state;
  const keys = (on: RosterState) => list(roar, people(), on).map(row => row.key);
  const first = new Set(keys(twice));
  for (const other of [{ ...twice, currentRound: 2 }, extra]) {
    expect(keys(other)).toHaveLength(3);
    expect(keys(other).filter(key => first.has(key))).toEqual([]);
  }
});

test("what an answer was given to counts, and a name does not", () => {
  const [row] = list(roar);
  const { key, signature } = list(roar, people({ displayName: "Ash" }))[0];
  expect({ key, signature }).toEqual({ key: row.key, signature: row.signature });
  for (const other of [list(roar, people({ controllerRevision: 2 })), list(roar, people({ saves: { wis: "+5" } })),
    list(cast(normalizeEffects(board), 0, [1, 2, 3], [{ ...rule, dc: { kind: "fixed", value: 15 } }]))]) {
    expect(other[0].key).toBe(row.key);
    expect(other[0].signature).not.toBe(row.signature);
  }
});

test("of two equal rules each has its own answer, and when one goes neither answer is kept", () => {
  const two = list(cast(normalizeEffects(board), 0, [3], [rule, rule])), one = list(cast(normalizeEffects(board), 0, [3]));
  expect(two.map(row => row.apart)).toEqual(["from Captain · 1 of 2", "from Captain · 2 of 2"]);
  const answers = answer(answer({}, [two[0]], "success"), [two[1]], "failure");
  expect(settle(answers, two).resolutions.map(one => one.outcome)).toEqual(["success", "failure"]);
  const left = matchAnswers(answers, one);
  expect(settle(left.answers, one)).toMatchObject({ resolutions: [], open: [one[0]] });
  expect(left.answers[one[0].key]).toMatchObject({ changed: true });
  // The rule that comes back does not bring the answer back.
  expect(settle(matchAnswers(left.answers, two).answers, two).resolutions).toEqual([]);
});

test("checks that read alike are told apart by the caster, then by a count, and never by a number of the database", () => {
  const labels = list(cast(roar, 1, [3], [{ ...rule, anchor: { instanceId: 0 } }])).map(row => row.label);
  expect(labels.filter(label => label.startsWith("Rook")).map(label => label.split(" · ").at(-1))).toEqual(["from Captain", "from Seren"]);
  expect(new Set(labels).size).toBe(labels.length);
  expect(labels.join()).not.toMatch(/#/);
});

test("a newcomer of the same name takes no answer", () => {
  const rows = list(roar), answers = answer({}, [rows[0]], "failure");
  const joined = list(cast(roar, 2, [1], [{ ...rule, anchor: { instanceId: 0 } }]));
  const next = matchAnswers(answers, joined).answers;
  expect(joined.length).toBe(rows.length + 1);
  expect(settle(next, joined).resolutions).toEqual([{ pendingId: joined.find(row => row.key === rows[0].key)!.prompt.id, revision: 1, outcome: "failure" }]);
});

test("nothing lost leaves the same answers object", () => {
  const rows = list(roar), answers = answer({}, rows, "success");
  expect(matchAnswers(answers, list(roar)).answers).toBe(answers);
});

test("a d20 decides by its total, and one that cannot be is neither sent nor in the way of the others", () => {
  const rows = list(roar);
  const outcome = (text: string) => rollFor({}, rows[0], text)[rows[0].key]?.outcome;
  expect([outcome("11"), outcome("12"), outcome("0"), outcome("21"), outcome("")]).toEqual(["failure", "success", undefined, undefined, undefined]);
  const bad = answer(rollFor({}, rows[0], "21"), [rows[1]], "success");
  expect(settle(bad, rows)).toMatchObject({ invalid: true, resolutions: [{ outcome: "success" }] });
  expect(settle(answer(rollFor({}, rows[0], "3"), [rows[0]], "success"), rows).resolutions).toMatchObject([{ outcome: "success" }]);
});

test("Fail remaining fills only what is blank and takes back only what it filled", () => {
  const rows = list(roar);
  const some = answer(answer({}, [rows[0]], "success"), [rows[1]], "later");
  const filled = failBlanks(some, rows);
  expect(filledIn(filled, rows)).toEqual([rows[2]]);
  expect(answer(filled, filledIn(filled, rows))).toEqual(some);
  // Changed by hand afterwards, it is no longer the button's.
  expect(filledIn(answer(filled, [rows[2]], "success"), rows)).toEqual([]);
});

test.each([true, false])("a failed hit takes the later ones of that caster along only where it ends concentration (%s)", loss => {
  const hits = [0, 0, 1].reduce((effects, who) => afterDamage(effects, who, 8, false), cast(roar, 1, [3], [], "Gaze"));
  const rows = list(hits, people(), { ...board, currentTurn: 3 }, loss);
  expect(rows.map(row => row.when)).toEqual(["Concentration · Hit 1", "Concentration · Hit 2", "Concentration · after a hit"]);
  let answers: SaveAnswers = answer(answer({}, [rows[1]], "success"), [rows[0]], "failure");
  expect([...canceledBy(answers, rows)]).toEqual(loss ? [rows[1].key] : []);
  expect(settle(answers, rows).resolutions).toHaveLength(loss ? 1 : 2);
  expect(blanksOf(answers, rows)).toEqual([rows[2]]);
  // The later one cannot take the earlier one along.
  answers = answer({}, [rows[1]], "failure");
  expect(canceledBy(answers, rows).size).toBe(0);
});

test("the turn of somebody the viewer is not shown stays without a name, and so does the cause", () => {
  const seen = people().filter(member => member.instanceId !== 0);
  const rows = saveRows(roar, pendingForTurn({ ...board, effects: roar }), seen, false, () => true, true, seen, { userId: 2, isGm: false }, () => undefined);
  expect(rows).toHaveLength(3);
  expect(rows[0].when).toBe("End of another turn");
  expect(JSON.stringify(rows.map(({ label, rule }) => [label, rule]))).not.toMatch(/Captain|instanceId/);
});

test("a player is not told that somebody they are not shown takes an extra turn", () => {
  const seen = people().filter(member => member.instanceId !== 0);
  const [check] = pendingForTurn({ ...board, effects: roar });
  const when = (owner?: { name: string; memberIds: number[] }) => {
    const extra = { ...check, turn: { ...check.turn!, slotId: "extra:0" as const } };
    return saveRows(roar, [extra], seen, false, () => true, true, seen, { userId: 2, isGm: false }, () => owner)[0].when;
  };
  expect(when()).toBe("End of another turn");
  expect(when({ name: "Captain", memberIds: [0] })).toBe("End of Captain’s extra turn");
});

test("the GM is told of an extra turn also when its owner has left the order", () => {
  const [check] = pendingForTurn({ ...board, effects: roar });
  const extra = { ...check, turn: { ...check.turn!, slotId: "extra:0" as const } };
  expect(saveRows(roar, [extra], people(), true, () => true, true, people(), { userId: 1, isGm: true }, () => undefined)[0].when)
    .toBe("End of another extra turn");
});

test("two checks that read alike do not hint at a caster the viewer is not shown", () => {
  const two = cast(roar, 1, [3]), seen = people().filter(member => member.instanceId !== 0);
  const rows = (members: DnD5eEntity[], isGm: boolean) => saveRows(two, [...pendingForTurn({ ...board, effects: roar }),
    ...pendingForTurn({ ...board, effects: roar }).map(prompt => ({ ...prompt, id: prompt.id + 100, applicationId: two.applications[1].id, recipientId: two.applications[1].recipients[0].id }))]
    .filter(({ instanceId }) => instanceId === 3), members, isGm, () => true, true, members, { userId: 2, isGm }).map(({ apart }) => apart);
  expect(rows(people(), true)).toEqual(["from Captain", "from Seren"]);
  expect(rows(seen, false)).toEqual([undefined, "from Seren"]);
});

test("a signed total with dice is final, and a later save uses the current effect", () => {
  const card = { own: 2, total: 2, counts: [], lost: [], calls: [], dice: [{ count: 1, sides: 4 }] };
  const [row] = list(roar, people({ rolls: { saves: { wis: card }, death: card } }));
  expect(row.check).toBe("WIS +2 +1d4 vs DC 14");
  for (const [text, outcome] of [["12", "failure"], ["23", "success"], ["−1", "failure"]]) {
    const answers = rollFor({}, row, text);
    expect(settle(answers, [row]).resolutions).toEqual([{ pendingId: row.prompt.id, revision: 1, outcome }]);
    expect(matchAnswers(answers, list(roar)).answers[row.key].changed).toBe(true);
  }
});

test("repeat saves follow the Heightened recipient each round, never the caster's concentration", () => {
  const effects = changeEffects(normalizeEffects(board), board, { type: "apply", source: 0, targets: [{ instanceId: 0 }, { instanceId: 1 }],
    heightened: [0], preset: { name: "Hold", saves: [rule], concentration: true } })!;
  for (const currentRound of [1, 2]) {
    const rows = list(effects, people(), { ...board, currentRound });
    expect(rows.map(row => [row.prompt.instanceId, row.dice?.keep])).toEqual([[0, "lower"], [1, undefined]]);
  }
  const [hit] = list(afterDamage(effects, 0, 8, false));
  expect(hit.prompt.reason).toBe("concentration");
  expect(hit.dice?.keep).toBeUndefined();
});

test("one source cancels every opposing source, including Heightened and the GM's choice", () => {
  const [target] = people({ conditions: [{ name: "Restrained", duration: null, startedOnRound: null }],
    saves: { dex: "+2" }, traits: [{ name: "Magic Resistance", description: "" }] });
  const save = (mode?: "higher" | "lower") => savingThrow(target, "dex", true, { heightened: true, mode }).dice!;
  for (const dice of [save(), save("lower"), save("higher")]) {
    const rolls = [14, 2];
    expect(rollD20(dice, () => rolls.shift()!).natural).toBe(14);
    expect(rolls).toEqual([2]);
  }
  const rolls = [14, 2];
  expect(rollD20(savingThrow({ ...target, traits: [] }, "dex", true).dice!, () => rolls.shift()!).natural).toBe(2);
});
