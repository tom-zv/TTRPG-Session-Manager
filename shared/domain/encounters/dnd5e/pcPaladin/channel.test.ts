import { describe, expect, test } from "vitest";
import type { ChannelAction, GroupChannel, PaladinTarget } from "shared/DTO/pcSheets/paladin.js";
import { CHANNEL, knight, plan, step } from "./fixtures.testSupport.js";
import { restPaladin } from "./state.js";
import type { PaladinOath } from "./traits.js";

const first = { name: "Orc", feet: 5 };
const second = { name: "Gnoll", feet: 15 };
const start = { kind: "turn", step: "start" } as const;
const group = (rule: GroupChannel, targets: PaladinTarget[] = [first]) => ({ kind: "group", rule, confirmed: true, targets } as const);

describe("Channel Divinity from the current Paladin oath", () => {
  test("Abjure Foes uses this class's level, sight, Charisma, a Magic action and a Channel use even if all save", () => {
    const abjure = group("abjure", [first, second]);
    expect(plan(knight(8), abjure).ok).toBe(false);
    const pc = step(knight(9), start);
    expect(plan(pc, { ...abjure, confirmed: false }).ok).toBe(false);
    expect(plan(pc, group("abjure", [first, first])).ok).toBe(false);
    expect(plan(pc, group("abjure", [first, second, { name: "X", feet: 1 }, { name: "Y", feet: 2 }])).ok).toBe(false);
    const used = step(pc, abjure);
    expect(used.play.paladin?.turn?.action).toBe("Abjure Foes");
    expect(plan(used, abjure).ok).toBe(false);
    const save = { kind: "resolve", group: 0, target: first.name, result: "saved" } as const;
    const one = step(used, save);
    expect(one.play.paladin?.groups?.[0].targets).toEqual([{ name: "Gnoll", pending: true }]);
    expect(plan(one, save).ok).toBe(false);
    const clear = step(one, { ...save, target: "Gnoll" });
    expect(clear.play.paladin?.groups).toEqual([]);
    expect(clear.play.spent[CHANNEL]).toBe(1);
  });

  test.each<[PaladinOath, GroupChannel, number]>([
    ["ancients", "wrath", 15], ["crown", "challenge", 30], ["conquest", "presence", 30],
    ["watchers", "extraplanar", 30], ["oathbreaker", "dreadful", 30],
  ])("%s checks %s distance, recipient and perception", (oath, rule, range) => {
    const pc = knight(3, oath);
    expect(plan(pc, group(rule, [{ ...first, feet: range + 1 }])).ok).toBe(false);
    expect(plan(pc, { ...group(rule), confirmed: false }).ok).toBe(false);
    expect(plan(knight(3, "devotion"), group(rule)).ok).toBe(false);
    const used = step(pc, group(rule, [{ ...first, feet: range }]));
    expect(used.play.paladin?.groups?.[0]).toMatchObject({ rule, dc: 13, targets: [{ pending: true, name: "Orc" }] });
    const failed = step(used, { kind: "resolve", group: 0, target: "Orc", result: "failed" });
    expect(failed.play.paladin?.groups?.[0].targets[0].pending).toBe(false);
    expect(step(failed, { kind: "resolve", group: 0, target: "Orc", result: "end" }).play.paladin?.groups).toEqual([]);
  });

  test("Champion Challenge lasts until separation or incapacity, including normal sleep", () => {
    const first = step(knight(3, "crown"), group("challenge"));
    const { play, build } = step(first, { kind: "resolve", group: 0, target: "Orc", result: "failed" });
    expect(restPaladin(play, false, build).paladin?.groups).toEqual(play.paladin?.groups);
    expect(restPaladin(play, true, build, true).paladin?.groups).toEqual(play.paladin?.groups);
    expect(restPaladin(play, true, build).paladin?.groups).toEqual([]);
  });

  test("a second Control Undead releases the previous subject. One long rest is only 8 of 24 hours", () => {
    const pc = knight(4, "oathbreaker");
    const channel = { ...group("control"), cr: 4 };
    expect(plan(pc, channel).ok).toBe(false);
    const controlled = step(pc, { ...channel, cr: 0.5 });
    const after = restPaladin(controlled.play, true);
    expect(after.paladin?.groups?.[0].rounds).toBe(9600);
    const reused = step(controlled, { ...channel, targets: [second], cr: 3 });
    expect(reused.play.paladin?.groups).toHaveLength(1);
    expect(reused.play.paladin?.groups?.[0].targets[0].name).toBe("Gnoll");
    expect(step(reused, { kind: "resolve", group: 0, target: "Gnoll", result: "saved" }).play.paladin?.groups).toHaveLength(0);
  });

  test("Watcher's Will includes the Paladin outside its Charisma limit, erases no other group, and expires", () => {
    const pc = knight(9, "watchers");
    const used = step(pc, group("will", [first, second, { name: "Archer", feet: 30 }]));
    expect(used.play.paladin?.groups?.[0].targets).toHaveLength(4);
    expect(plan(used, { kind: "resolve", group: 0, target: "You", result: "saved" }).ok).toBe(false);
    let next = step(used, start);
    next = step(next, group("extraplanar"));
    for (let i = 0; i < 9; i++) next = step(next, start);
    expect(next.play.paladin?.groups).toMatchObject([{ rule: "extraplanar", rounds: 1 }]);
    expect(step(next, start).play.paladin?.groups).toEqual([]);
  });

  test("Vow costs a Channel and an Attack action, its transfer costs neither and never extends it", () => {
    const pc = step(knight(3, "vengeance"), start);
    const make = { kind: "vow", visible: true, target: first } as const;
    const move = { kind: "transfer", dropped: true, target: second } as const;
    expect(plan(pc, move).ok).toBe(false);
    const used = step(pc, make);
    expect(plan(used, make).ok).toBe(false);
    expect(plan(used, { ...move, dropped: false }).ok).toBe(false);
    const next = step(step(used, start), move);
    expect(next.play.paladin?.effects?.vow).toMatchObject({ targets: ["Gnoll"], rounds: 9 });
    expect(next.play.spent[CHANNEL]).toBe(1);
    expect(next.play.paladin?.turn?.action).toBeUndefined();
  });

  test("the Crown shares one healing die and excludes full or deafened recipients", () => {
    const pc = knight(3, "crown");
    const heal: ChannelAction = { kind: "tide", self: { kind: "self" }, targets: [first], rolled: 4, confirmed: true };
    expect(plan(knight(3, "crown", ["Deafened"]), heal).ok).toBe(false);
    const used = step(pc, heal);
    expect(used.vitals.currentHp).toBe(31);
    expect(used.play.paladin?.last?.lines).toContain("Orc · +7 HP");
    expect(plan(used, heal).ok).toBe(false);
  });

  test("on-roll and timed benefits are applied only for their actual duration and chosen circumstance", () => {
    const pc = knight(3, "redemption");
    const peaceful = step(pc, { kind: "peace" });
    expect(peaceful.calculated.skills.persuasion.derived).toBe(pc.calculated.skills.persuasion.derived + 5);
    expect(restPaladin(peaceful.play, false).paladin?.effects?.peace).toBeUndefined();
    const guided = { kind: "guided", attack: 8, undecided: true } as const;
    const conqueror = knight(3, "conquest");
    expect(plan(conqueror, { ...guided, undecided: false }).ok).toBe(false);
    expect(step(conqueror, guided).play.paladin?.last?.lines[0]).toContain("18");
    expect(step(knight(3, "glory"), { kind: "athlete" }).play.paladin?.effects?.athlete?.rounds).toBe(600);
    const weapon = { kind: "sacredWeapon", held: true, weapon: "Axe" } as const;
    expect(plan(knight(3), { ...weapon, held: false }).ok).toBe(false);
    expect(step(knight(3), weapon).play.paladin?.effects?.sacredWeapon?.detail).toContain("+3 to hit");
  });
});
