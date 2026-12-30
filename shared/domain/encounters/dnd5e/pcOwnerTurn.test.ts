import { describe, expect, test } from "vitest";
import type { PaladinAction, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn, PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { knight, PALADIN_ID } from "./pcPaladin/fixtures.testSupport.js";
import { PALADIN_TRAITS } from "./pcPaladin/traits.js";
import { companion, petHunter, rebuilt } from "./pcRanger.testSupport.js";
import { applyPcSheetCommand } from "./pcResources.js";

const { sacredWeapon, vow } = PALADIN_TRAITS;
/** A bound Hunter 5 / Paladin 9 on their own turn, with what each record has counted. */
function table(paladin: Partial<PaladinState>, turn: BeastTurn = {}, hp = 20): PcSheet {
  const base = petHunter(7);
  const build = structuredClone(base.build);
  const { classes, features, pools } = knight(9).build;
  build.classes.push(...classes);
  build.features.push(...features);
  build.pools.push(...pools);
  for (const [name, castingTime] of [["Bless", "1 Action"], ["Word", "Bonus Action"]]) build.spellSources[0].spells.push({
    id: name as PcSpellId, name, level: 1, availability: "alwaysPrepared", details: { castingTime, components: "V", range: "Touch", duration: "1 min", paragraphs: [] } });
  build.features.find(row => row.id === companion)!.source.applied!.push("effect.attacks=1,1,1,1,2");
  const sheet = rebuilt(base, build, { ...base.play, paladin: { owner: PALADIN_ID, ...paladin },
    primalBeast: { classId: base.build.classes[0].id, featureId: companion, form: "land", family: "wolf", damage: "slashing", hp, stamp: 1, turn } });
  const { vitals } = sheet;
  const capabilities = { ...sheet.context.capabilities, commands: [...sheet.context.capabilities.commands, "paladin" as const], liveActions: true };
  return { ...sheet, context: { ...sheet.context, capabilities,
    authority: { kind: "live", encounterId: 1, instanceId: 2, vitals, combat: { conditions: [], ownTurn: true } } as unknown as PcSheet["context"]["authority"] } };
}
const pet = (sheet: PcSheet, action: object) => applyPcSheetCommand(sheet, { kind: "primalBeast",
  action: { stamp: 1, ...action } as PrimalBeastAction, expected: sheet.revisions }, { beastLive: { own: true, round: 1 } }).ok;
const holy = (sheet: PcSheet, action: PaladinAction) => applyPcSheetCommand(sheet, { kind: "paladin", action, expected: sheet.revisions }).ok;
const cast = (sheet: PcSheet, name: string) => applyPcSheetCommand(sheet, { kind: "cast", sourceId: sheet.build.spellSources[0].id, spellId: name as PcSpellId,
  payment: { kind: "slot", poolId: "slot:1" as PcPoolId }, expected: sheet.revisions });
const attack: PaladinAction = { kind: "attack", weapon: "unarmed", grip: "one", mode: "normal", target: { name: "Ogre", feet: 5 }, result: "miss", dice: [], revision: 0 };
const hands: PaladinAction = { kind: "hands", hp: 1, remove: [], target: { kind: "other", name: "Echo", feet: 5, bloodied: false } };
const trade = { type: "order", order: "strike", cost: "attack" };
const revive = { type: "revive", poolId: "slot:1", withinHour: true };

describe("a companion's order after a tracked Paladin action", () => {
  test.each<[string, Partial<PaladinState>, [bonus: boolean, trade: boolean, revive: boolean]]>([
    ["nothing", { turn: {} }, [true, true, true]],
    ["a Bonus Action", { turn: { "bonus action": "Lay on Hands" } }, [false, true, true]],
    ["another action", { turn: { action: "Abjure Foes" } }, [true, false, false]],
    ["one attack of two", { turn: { action: "Longsword" }, attacks: { count: 1 } }, [true, true, false]],
    ["both attacks", { turn: { action: "Longsword" }, attacks: { count: 2 } }, [true, false, false]],
    ["Sacred Weapon in the Attack action", { turn: { action: sacredWeapon.name } }, [true, true, false]],
    ["a vow in the Attack action", { turn: { action: vow.name } }, [true, true, false]],
    ["attacks that nobody tracked", { attacks: { count: 2 } }, [true, true, true]],
  ])("%s", (_, state, allowed) => {
    expect([pet(table(state), { type: "order", order: "strike", cost: "bonus" }), pet(table(state), trade), pet(table(state, {}, 0), revive)]).toEqual(allowed);
  });
});

describe("a tracked Paladin action after the companion's", () => {
  test.each<[string, BeastTurn, [hands: boolean, attack: boolean, bless: boolean]]>([
    ["nothing", {}, [true, true, true]],
    ["a Bonus Action", { order: "spell", cost: "bonus", bonus: true }, [false, true, true]],
    ["one attack of two", { order: "strike", cost: "attack", attacks: 1 }, [true, true, false]],
    ["both attacks", { attacks: 2 }, [true, false, false]],
    ["its revival", { action: "magic" }, [true, false, false]],
    ["its own reaction", { reaction: true }, [true, true, true]],
  ])("%s", (_, turn, allowed) => {
    const sheet = table({ turn: {} }, turn);
    expect([holy(sheet, hands), holy(sheet, attack), cast(sheet, "Bless").ok]).toEqual(allowed);
  });

  test("an untracked Paladin is not held to it", () => {
    expect(holy(table({}, { bonus: true, attacks: 2 }), hands)).toBe(true);
    expect(holy(table({}, { bonus: true, attacks: 2 }), attack)).toBe(true);
  });
});

test.each([["Bless", "action", { action: "spell" }], ["Word", "bonus action", { bonus: true }]] as const)("%s, which both records count, costs its %s once", (name, when, turn) => {
  const result = cast(table({ turn: {} }), name);
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  expect(result.change.play?.paladin?.turn).toEqual({ [when]: name });
  expect(result.change.play?.primalBeast?.turn).toMatchObject(turn);
  expect(result.change.play?.spent).toMatchObject({ "slot:1": 1 });
});

describe("tracking that starts in the middle of a turn", () => {
  const start: PaladinAction = { kind: "turn", step: "start" };
  const abjure: PaladinAction = { kind: "group", rule: "abjure", confirmed: true, targets: [{ name: "Ogre", feet: 5 }] };
  const after = (sheet: PcSheet, ...actions: PaladinAction[]) => actions.reduce((held, action) => {
    const result = applyPcSheetCommand(held, { kind: "paladin", action, expected: held.revisions });
    if (!result.ok) throw new Error(JSON.stringify(result.issue));
    return { ...held, play: result.change.play! };
  }, sheet);

  test.each<[string, BeastTurn, PaladinAction[], [abjure: boolean, attack: boolean, trade: boolean]]>([
    ["nothing recorded", {}, [start], [true, true, true]],
    ["an attack recorded before", {}, [attack, start], [false, true, true]],
    ["an attack recorded before and one since", {}, [attack, start, attack], [false, false, false]],
    ["an attack before and one traded", { order: "strike", cost: "attack", attacks: 1 }, [attack, start], [false, false, false]],
    ["another action since", {}, [start, abjure], [false, false, false]],
    ["a revival before", { action: "magic" }, [start], [false, false, false]],
    ["a revival and an untracked attack before", { action: "magic" }, [attack, start], [false, false, false]],
    ["tracking off again", { action: "magic" }, [attack, start, { kind: "turn", step: "stop" }], [true, true, false]],
  ])("%s", (_, turn, actions, allowed) => {
    const sheet = after(table({}, turn), ...actions);
    const free = { ...sheet, play: { ...sheet.play, primalBeast: { ...sheet.play.primalBeast!, turn: { ...turn, order: undefined } } } };
    expect([holy(sheet, abjure), holy(sheet, attack), pet(free, trade)]).toEqual(allowed);
  });
});
