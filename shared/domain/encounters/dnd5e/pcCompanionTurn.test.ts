import { describe, expect, test } from "vitest";
import type { PaladinAction, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn, BondedBeast, PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId, PcPoolId, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { knight, PALADIN_ID } from "./pcPaladin/fixtures.testSupport.js";
import { PALADIN_TRAITS } from "./pcPaladin/traits.js";
import { isResistance, passDrakeTurn } from "./pcDrakewarden.js";
import { companionTurn } from "./pcOwnerTurn.js";
import { acquiredFeatures, actionEntries, isNamedReaction, linkedPools } from "./pcPlayEntries.js";
import { companion, drakewarden, olderMaster, petHunter, printed, rangerFixture, rebuilt } from "./pcRanger.testSupport.js";
import { applyPcSheetCommand } from "./pcResources.js";

type Kind = "phb" | "tce" | "drake";
interface Setup { level?: number; hunter?: boolean; attacks?: 1 | 2; paladin?: Partial<PaladinState>; turn?: BeastTurn; hp?: number; own?: boolean; down?: boolean; multiattack?: boolean }

const wolf = (multiattack: boolean): BondedBeast["beast"] => ({ name: "Wolf", source: "MM", size: "medium", cr: 0.25, ac: 13, hp: 11, speeds: { walk: 40 },
  abilityScores: { str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
  actions: [{ name: "Bite", description: "Bite.", actionType: "action" }, ...(multiattack ? [{ name: "Multiattack", description: "Two bites.", actionType: "action" as const }] : [])] });

/** A bound Ranger or Hunter with one older companion, on their own turn unless `own` says otherwise. */
function table(kind: Kind, { level = 7, hunter = false, attacks = 2, paladin, turn, hp = 20, own = true, down = false, multiattack = false }: Setup = {}): PcSheet {
  const parent = rangerFixture(level);
  if (hunter) Object.assign(parent.build.classes[0].origin, { catalogId: printed.hunter, name: "Hunter" });
  const base = kind === "drake" ? drakewarden(level) : olderMaster(parent, kind);
  const build = structuredClone(base.build);
  if (hunter && kind === "drake") Object.assign(build.classes[0].origin, { catalogId: printed.hunter, name: "Hunter" });
  if (paladin) {
    const { classes, features, pools } = knight(9).build;
    build.classes.push(...classes);
    build.features.push(...features);
    build.pools.push(...pools);
  }
  for (const [name, castingTime] of [["Bless", "1 Action"], ["Word", "Bonus Action"]]) build.spellSources[0].spells.push({
    id: name as PcSpellId, name, level: 1, availability: "alwaysPrepared", details: { castingTime, components: "V", range: "Touch", duration: "1 min", paragraphs: [] } });
  if (attacks > 1) build.features[0].source = { ...build.features[0].source, applied: [...build.features[0].source.applied ?? [], "effect.attacks=" + Array(20).fill(2).join(",")] };
  const classId = build.classes[0].id;
  const body = { classId, featureId: companion, hp, stamp: 1, ...(turn && { turn }) };
  const grantId = base.ranger?.drake?.featureId ?? companion;
  const play = { ...base.play, ...(paladin && { paladin: { owner: PALADIN_ID, ...paladin } }),
    ...(kind === "phb" && { bondedBeast: { ...body, beast: wolf(multiattack) } }),
    ...(kind === "tce" && { primalBeast: { ...body, form: "land" as const, printing: "tce" as const } }),
    ...(kind === "drake" && hp && { drake: { classId, featureId: grantId, essence: "fire" as const, hp, stamp: 1 } }),
    ...(kind === "drake" && turn && { drakeTurn: { classId, featureId: grantId, ...turn } }) };
  const sheet = rebuilt(base, build, play);
  const vitals = { ...sheet.vitals, ...(down && { currentHp: 0 }) };
  const capabilities = { ...sheet.context.capabilities, commands: [...sheet.context.capabilities.commands, "paladin" as const], liveActions: true };
  expect(sheet.calculated.attacksPerAction).toBe(attacks);
  return { ...sheet, vitals, context: { ...sheet.context, capabilities,
    authority: { kind: "live", encounterId: 1, instanceId: 2, vitals, combat: { conditions: [], ownTurn: own } } as unknown as PcSheet["context"]["authority"] } };
}
const beastLive = (sheet: PcSheet) => {
  const { authority } = sheet.context;
  return { own: authority.kind === "live" && !!authority.combat.ownTurn, round: 1 };
};
const act = (sheet: PcSheet, action: object) => applyPcSheetCommand(sheet, { kind: "primalBeast", action: { stamp: 1, ...action } as PrimalBeastAction, expected: sheet.revisions }, { beastLive: beastLive(sheet) });
const allowed = (sheet: PcSheet, ...actions: object[]) => actions.map(action => act(sheet, action).ok);
const holy = (sheet: PcSheet, action: PaladinAction) => applyPcSheetCommand(sheet, { kind: "paladin", action, expected: sheet.revisions });
const cast = (sheet: PcSheet, name: string) => applyPcSheetCommand(sheet, { kind: "cast", sourceId: sheet.build.spellSources[0].id, spellId: name as PcSpellId,
  payment: { kind: "slot", poolId: "slot:1" as PcPoolId }, expected: sheet.revisions });
type Result = ReturnType<typeof act>;
function after(sheet: PcSheet, result: Result): PcSheet {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return { ...sheet, play: result.change.play ?? sheet.play };
}
const run = (sheet: PcSheet, ...actions: object[]) => actions.reduce<PcSheet>((held, action) => after(held, act(held, action)), sheet);
const order = (name: string, cost: string) => ({ type: "order", order: name, cost });
const personal = { type: "attack" };
const attack: PaladinAction = { kind: "attack", weapon: "unarmed", grip: "one", mode: "normal", target: { name: "Ogre", feet: 5 }, result: "miss", dice: [], revision: 0 };
const hands: PaladinAction = { kind: "hands", hp: 1, remove: [], target: { kind: "other", name: "Echo", feet: 5, bloodied: false } };
const breath = { type: "breath", damage: "cold", stamp: undefined };
const free = order("dodge", "free");

describe.each([false, true])("a 2014 Ranger's Companion (borrowed by a Hunter: %s)", hunter => {
  test("costs the action, and from level 7 a Bonus Action for Dash, Disengage or Help alone", () => {
    const orders = [order("strike", "action"), order("help", "action"), order("help", "bonus"), order("dash", "bonus"), order("strike", "bonus"), order("strike", "attack"), free,
      order("dodge", "action"), order("other", "action"), order("strike", "free")];
    expect(allowed(table("phb", { hunter, level: 3 }), ...orders)).toEqual([true, true, false, false, false, false, true, false, false, false]);
    expect(allowed(table("phb", { hunter }), ...orders)).toEqual([true, true, true, true, false, false, true, false, false, false]);
  });

  test("leaves one personal attack beside its commanded attack, before or after it, only with Extra Attack", () => {
    const command = order("strike", "action");
    const both = table("phb", { hunter });
    expect(allowed(run(both, command, personal), personal)).toEqual([false]);
    expect(allowed(run(both, personal, command), personal)).toEqual([false]);
    expect(allowed(run(both, personal, personal), command)).toEqual([false]);
    expect(allowed(run(both, order("help", "action")), personal)).toEqual([false]);
    expect(allowed(run(both, order("help", "bonus")), personal, command)).toEqual([true, false]);
    const one = table("phb", { hunter, attacks: 1 });
    expect(allowed(run(one, command), personal)).toEqual([false]);
    expect(allowed(run(one, personal), command)).toEqual([false]);
  });
});

test("only Bestial Fury opens a companion's own Multiattack, and only when its stat block has one", () => {
  const multi = order("multiattack", "action");
  expect(allowed(table("phb", { level: 7, multiattack: true }), multi)).toEqual([false]);
  expect(allowed(table("phb", { level: 11 }), multi)).toEqual([false]);
  expect(allowed(table("phb", { level: 11, multiattack: true }), multi, order("multiattack", "bonus"))).toEqual([true, false]);
  expect(allowed(run(table("phb", { level: 11, multiattack: true }), multi), personal)).toEqual([true]);
  expect(allowed(table("tce", { level: 11 }), order("multiattack", "bonus"))).toEqual([false]);
});

test("a 2014 companion acts on its own while its Ranger is Incapacitated or away, and its reaction is its own", () => {
  const alone = { ...order("strike", "free"), absent: true };
  expect(allowed(table("phb"), alone, { ...order("strike", "action"), absent: true })).toEqual([true, false]);
  expect(allowed(table("phb", { down: true }), order("strike", "free"), order("strike", "action"), personal)).toEqual([true, false, false]);
  expect(allowed(table("tce"), alone)).toEqual([false]);
  for (const kind of ["phb", "tce", "drake"] as const) {
    const used = run(table(kind, { own: false }), { type: "reaction" });
    expect(companionTurn(used.play)).toMatchObject({ reaction: true });
    expect(allowed(used, { type: "reaction" }, order("dash", "bonus"))).toEqual([false, false]);
  }
});

describe.each([false, true])("TCE's Primal Companion (borrowed by a Hunter: %s)", hunter => {
  test("takes any order for a Bonus Action or one traded attack, without the revised maneuver or Force", () => {
    const sheet = table("tce", { hunter, level: 11 });
    expect(allowed(sheet, order("strike", "bonus"), order("other", "bonus"), order("strike", "attack"), order("help", "attack"), order("strike", "action"),
      { ...order("strike", "bonus"), maneuver: "dash" }, { type: "markedHit", applicationId: 1, quarryId: 2 }, free)).toEqual([true, true, true, false, false, false, false, true]);
    expect(allowed(run(sheet, order("strike", "attack")), personal)).toEqual([true]);
    expect(allowed(run(sheet, personal, order("strike", "attack")), personal)).toEqual([false]);
  });

  test("returns ten rounds after its Ranger spent an action and a slot on their own turn", () => {
    const fallen = table("tce", { hunter, hp: 0 });
    const revive = { type: "revive", poolId: "slot:1", withinHour: true };
    expect(allowed(run(table("tce", { hunter }), personal), personal)).toEqual([true]);
    expect(allowed(table("tce", { hunter, hp: 0, own: false }), revive)).toEqual([false]);
    expect(allowed(table("tce", { hunter, hp: 0, turn: { attacks: 1 } }), revive)).toEqual([false]);
    const paid = run(fallen, revive);
    expect(paid.play).toMatchObject({ spent: { "slot:1": 1 }, primalBeast: { returning: true, returnRound: 11, turn: { action: "magic" } } });
    expect(allowed(paid, { type: "return", minutePassed: true }, personal)).toEqual([false, false]);
  });
});

describe.each([false, true])("a Drakewarden's turn (Hunter: %s)", hunter => {
  test("pays for the drake's order with a Bonus Action and for Breath with the action, from either origin", () => {
    const sheet = table("drake", { hunter, level: 11 });
    expect(allowed(sheet, order("strike", "bonus"), order("strike", "attack"), order("strike", "action"), free, breath, { ...breath, stamp: 1 }, { ...breath, stamp: 2 }))
      .toEqual([true, false, false, false, true, true, false]);
    const both = run(sheet, order("strike", "bonus"), { ...breath, stamp: 1 });
    expect(both.play.drakeTurn).toMatchObject({ order: "strike", bonus: true, action: "drakeBreath" });
    expect(both.play.drakeTurn).not.toHaveProperty("reaction");
    expect(both.play.spent).toEqual({ [sheet.ranger!.drake!.breath!]: 1 });
    expect(allowed(both, personal, order("dash", "bonus"), breath)).toEqual([false, false, false]);
    expect(allowed(run(sheet, personal), breath, order("dash", "bonus"))).toEqual([false, true]);
    expect(allowed(table("drake", { hunter, level: 11, down: true }), breath, order("dash", "bonus"))).toEqual([false, false]);
    expect(allowed(table("drake", { hunter, level: 11, own: false }), breath)).toEqual([false]);
  });

  test("keeps Breath, casts and attacks without a drake, but nothing that needs one", () => {
    const sheet = table("drake", { hunter, level: 11, hp: 0 });
    expect(allowed(sheet, breath, { ...breath, stamp: 1 }, order("dash", "bonus"), { type: "reaction" }, { type: "act", order: "dodge" }, { ...personal, stamp: undefined }))
      .toEqual([true, false, false, false, false, true]);
    expect(cast(after(sheet, act(sheet, breath)), "Bless").ok).toBe(false);
    expect(allowed(after(sheet, cast(sheet, "Bless")), breath)).toEqual([false]);
  });
});

test("the drake follows its order right after its Ranger's turn, Dodges without one, and chooses only while its Ranger cannot", () => {
  const ordered = run(table("drake"), order("strike", "bonus"), { type: "reaction" });
  const turnOf = (sheet: PcSheet, own: boolean, down = false) => {
    const next = table("drake", { own, down });
    return { ...next, play: { ...sheet.play, drakeTurn: { classId: next.build.classes[0].id, featureId: next.ranger!.drake!.featureId,
      ...passDrakeTurn(sheet.play.drakeTurn, true, { ended: !own, started: own }) } } };
  };
  const due = turnOf(ordered, false);
  // Its own turn brings its Reaction back. What its Ranger paid waits for the Ranger's next turn.
  expect(due.play.drakeTurn).toMatchObject({ due: { order: "strike" }, bonus: true });
  expect(due.play.drakeTurn).not.toHaveProperty("reaction");
  expect(allowed(due, { type: "act", order: "dash" }, { type: "act", order: "strike" })).toEqual([false, true]);
  expect(allowed(run(due, { type: "act", order: "strike" }), { type: "act", order: "strike" })).toEqual([false]);
  expect(allowed(turnOf(table("drake"), false), { type: "act", order: "dodge" }, { type: "act", order: "strike" })).toEqual([true, false]);
  expect(allowed(turnOf(table("drake"), false, true), { type: "act", order: "strike" })).toEqual([true]);
  expect(allowed(ordered, { type: "act", order: "strike" })).toEqual([false]);
  // Two turns of the same Ranger in a row: the drake acts between them, and the Ranger pays anew.
  expect(passDrakeTurn(ordered.play.drakeTurn, true, { ended: true, started: true })).toEqual({ due: { order: "strike" } });
  // Someone else's turn ended. The drake's turn is over and its Reaction stays spent.
  expect(passDrakeTurn({ ...due.play.drakeTurn!, reaction: true }, true, { ended: false, started: false })).toEqual({ reaction: true, bonus: true });
  expect(passDrakeTurn(ordered.play.drakeTurn, false, { ended: true, started: false })).not.toHaveProperty("due");
});

describe("an older companion beside a tracked Paladin turn", () => {
  const { sacredWeapon } = PALADIN_TRAITS;
  const revive = { type: "revive", poolId: "slot:1", withinHour: true };
  test.each<[string, Partial<PaladinState>, object]>([
    ["nothing", { turn: {} }, { phb: [true, true, true], tce: [true, true, true], drake: [true, true] }],
    ["Lay on Hands", { turn: { "bonus action": "Lay on Hands" } }, { phb: [true, true, false], tce: [false, true, true], drake: [false, true] }],
    ["another action", { turn: { action: "Abjure Foes" } }, { phb: [false, false, true], tce: [true, false, false], drake: [true, false] }],
    ["one attack of two", { turn: { action: "Longsword" }, attacks: { count: 1 } }, { phb: [true, false, true], tce: [true, true, false], drake: [true, false] }],
    ["both attacks", { turn: { action: "Longsword" }, attacks: { count: 2 } }, { phb: [false, false, true], tce: [true, false, false], drake: [true, false] }],
    ["Sacred Weapon in the Attack action", { turn: { action: sacredWeapon.name } }, { phb: [false, false, true], tce: [true, true, false], drake: [true, false] }],
    ["the extra attack of a Light weapon", { turn: { action: "Dagger" }, attacks: { count: 1, light: ["a"], lightUsed: true } }, { phb: [false, false, true], tce: [true, true, false], drake: [true, false] }],
    ["attacks that nobody tracked", { attacks: { count: 2 } }, { phb: [true, true, true], tce: [true, true, true], drake: [true, true] }],
  ])("%s first", (_, paladin, results) => {
    expect({
      phb: allowed(table("phb", { paladin }), order("strike", "action"), order("help", "action"), order("help", "bonus")),
      tce: [...allowed(table("tce", { paladin }), order("strike", "bonus"), order("strike", "attack")), ...allowed(table("tce", { paladin, hp: 0 }), revive)],
      drake: allowed(table("drake", { level: 11, paladin }), order("strike", "bonus"), breath),
    }).toEqual(results);
  });

  test.each<[string, Kind, BeastTurn, [hands: boolean, attack: boolean, second: boolean, bless: boolean]]>([
    ["a commanded attack", "phb", { order: "strike", cost: "action", action: "command" }, [true, true, false, false]],
    ["a commanded attack and one personal attack", "phb", { order: "strike", cost: "action", action: "command", attacks: 1 }, [true, false, false, false]],
    ["another commanded action", "phb", { order: "help", cost: "action", action: "order" }, [true, false, false, false]],
    ["Exceptional Training", "phb", { order: "help", cost: "bonus", bonus: true }, [false, true, true, true]],
    ["one attack traded", "tce", { order: "strike", cost: "attack", attacks: 1 }, [true, true, false, false]],
    ["a Bonus Action order", "tce", { order: "strike", cost: "bonus", bonus: true }, [false, true, true, true]],
    ["a drake's order", "drake", { order: "strike", cost: "bonus", bonus: true }, [false, true, true, true]],
    ["Breath", "drake", { action: "breath" }, [true, false, false, false]],
    ["a companion's reaction", "drake", { reaction: true }, [true, true, true, true]],
  ])("%s first", (_, kind, turn, expected) => {
    const sheet = table(kind, { level: 11, paladin: { turn: {} }, turn });
    const first = holy(sheet, attack);
    expect([holy(sheet, hands).ok, first.ok, first.ok && holy(after(sheet, first), attack).ok, cast(sheet, "Bless").ok]).toEqual(expected);
  });

  test("the attack beside a command is no Attack action, so Sacred Weapon and a second command stay refused", () => {
    const sheet = table("phb", { paladin: { turn: {} }, turn: { order: "strike", cost: "action", action: "command" } });
    const one = after(sheet, holy(sheet, attack));
    expect(one.play.paladin).toMatchObject({ turn: {}, attacks: { count: 1 } });
    for (const held of [sheet, one]) expect(holy(held, { kind: "sacredWeapon", held: true, weapon: "Club" }).ok).toBe(false);
  });

  test.each(["phb", "tce", "drake"] as const)("a spell that both records count costs a %s Ranger one action", kind => {
    for (const [name, when, turn] of [["Bless", "action", { action: "spell" }], ["Word", "bonus action", { bonus: true }]] as const) {
      const next = after(table(kind, { level: 11, paladin: { turn: {} } }), cast(table(kind, { level: 11, paladin: { turn: {} } }), name));
      expect(next.play.paladin?.turn).toEqual({ [when]: name });
      expect(companionTurn(next.play)).toMatchObject(turn);
      expect(next.play.spent).toEqual({ "slot:1": 1 });
    }
  });
});

test.each(["phb", "tce", "drake"] as const)("on an older sheet with two companion awards the present body (%s) keeps the one turn, and the other award gives it nothing", kind => {
  const base = table(kind, { level: 11 });
  const build = structuredClone(base.build);
  const hunter = petHunter(11).build;
  const id = "hunter" as PcClassId;
  build.classes.push({ ...hunter.classes[0], id });
  for (const row of hunter.features.filter(held => held.classId === hunter.classes[0].id)) {
    build.features.push({ ...row, id: `hunter-${row.id}` as PcFeatureId, classId: id, poolIds: undefined, source: { ...row.source, applied: ["award.class:" + id] } });
  }
  const { context, vitals } = base;
  const pair: PcSheet = { ...rebuilt(base, build), context, vitals };
  expect(pair.ranger?.beasts?.some(row => row.classId === id)).toBe(true);
  const help = order("help", "bonus");
  expect(allowed(pair, help, { ...help, stamp: 9 }, { ...help, maneuver: "dash" }, { type: "spell", cost: "bonus" }, { type: "summon", family: "wolf", damage: "slashing" })).toEqual([true, false, false, false, false]);
  const ordered = run(pair, help);
  expect(allowed(ordered, help, { type: "markedHit", applicationId: "a", quarryId: 1 })).toEqual([false, false]);
  expect(ordered.play.primalBeast?.classId).toBe(kind === "tce" ? base.build.classes[0].id : undefined);
});

test("Share Spells comes from its own award at level 15, for either 2014 companion and never for a drake", () => {
  for (const [kind, level, shares] of [["phb", 14, false], ["phb", 15, true], ["tce", 14, false], ["tce", 15, true], ["drake", 15, false]] as const) {
    const sheet = table(kind, { level });
    const next = after(sheet, cast(sheet, "Bless"));
    const spell = companionTurn(next.play)?.spell;
    expect([kind, level, !!spell]).toEqual([kind, level, shares]);
    const share = { type: "share", castAt: sheet.revisions.play + 1, selfWithin30: true };
    expect(allowed(next, share, { ...share, castAt: 90 })).toEqual([shares, false]);
  }
});

test("Perfected Bond gives its Ranger a named reaction with its own counter only while a drake is present", () => {
  const named = (sheet: PcSheet) => actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures))
    .filter(entry => isNamedReaction(entry) && entry.kind === "feature" && isResistance(sheet, entry.feature)).map(entry => [entry.label, linkedPools(sheet, entry).map(pool => pool.capacity)]);
  expect(named(table("drake", { level: 15 }))).toEqual([["Reflexive Resistance", [5]]]);
  for (const sheet of [table("drake", { level: 15, hp: 0 }), table("drake", { level: 11 }), petHunter(15)]) expect(named(sheet)).toEqual([]);
});
