import { describe, expect, test } from "vitest";
import type { PaladinAction, PaladinReaction } from "shared/DTO/pcSheets/paladin.js";
import { namedReactions } from "../pcPlayEntries.js";
import { CHANNEL, knight, plan, step } from "./fixtures.testSupport.js";
import { paladinOf } from "./traits.js";

const react = (reaction: PaladinReaction): Extract<PaladinAction, { kind: "reaction" }> => ({ kind: "reaction", reaction, triggered: true });
const start = { kind: "turn", step: "start" } as const;
const target = { name: "Archer", feet: 5 };
const self = { kind: "self" } as const;

describe("Paladin reactions and triggers", () => {
  test("Interception reduces a nearby hit by d10 plus proficiency. Protection lasts while adjacent until the next turn", () => {
    const pc = step(knight(2, "devotion", [], ["intercept"]), start);
    const hit = { rule: "intercept", target, visible: true, held: true, damage: 9, roll: 6 } as const;
    expect(namedReactions(pc).map(row => row.name)).toEqual(["Interception"]);
    for (const invalid of [{ visible: false }, { held: false }, { target: { ...target, feet: 6 } }]) {
      expect(plan(pc, react({ ...hit, ...invalid })).ok).toBe(false);
    }
    const paid = step(pc, react(hit));
    expect(paid.play.paladin?.last?.lines[0]).toContain("1 damage");
    expect(plan(paid, react(hit)).ok).toBe(false);
    const guard = step(knight(2, "devotion", [], ["protect"]), start);
    const protect = { rule: "protect", target, visible: true, held: true } as const;
    expect(plan(pc, react(protect)).ok).toBe(false);
    expect(plan(guard, react({ ...protect, held: false })).ok).toBe(false);
    const protectedPc = step(guard, react(protect));
    expect(protectedPc.play.paladin?.effects?.protect?.targets).toEqual(["Archer"]);
    expect(step(protectedPc, start).play.paladin?.effects?.protect).toBeUndefined();
  });

  test("Glory protects only a visible target within 10 ft. One reaction pays once, and only a new miss can return a strike", () => {
    const pc = step(knight(15, "glory"), start);
    const other = { name: "Friend", ac: 16, feet: 10, visible: true };
    const defense = { rule: "gloriousDefense", attack: 17, critical: false, inRange: true, other } as const;
    expect(plan(pc, react({ ...defense, other: { ...other, visible: false } })).ok).toBe(false);
    expect(plan(pc, react({ ...defense, other: { ...other, feet: 11 } })).ok).toBe(false);
    const paid = step(pc, react(defense));
    expect(paid.play.paladin?.last?.lines[1]).toContain("weapon attack");
    expect(plan(paid, react(defense)).ok).toBe(false);
    expect(paid.play.spent).toMatchObject({ gloriousDefense: 1 });
    const critical = step(step(paid, start), react({ ...defense, critical: true }));
    expect(critical.play.paladin?.last?.lines).toHaveLength(1);
    expect(critical.play.spent).toMatchObject({ gloriousDefense: 2 });
  });

  test("Vengeance requires an active vow for Soul. An opportunity hit itself pays only one reaction", () => {
    const pc = step(knight(15, "vengeance"), start);
    const soul = { rule: "soul", target, reach: 5 } as const;
    expect(namedReactions(pc).map(row => row.name)).toEqual(["Relentless Avenger"]);
    expect(plan(pc, react(soul)).ok).toBe(false);
    const vowed = step(pc, { kind: "vow", target, visible: true });
    expect(namedReactions(vowed).map(row => row.name)).toContain("Soul of Vengeance");
    expect(plan(vowed, react({ ...soul, reach: 4 })).ok).toBe(false);
    expect(plan(vowed, react({ ...soul, target: { ...target, name: "Imp" } })).ok).toBe(false);
    const counter = step(vowed, react(soul));
    const oa = react({ rule: "relentless", move: 15 });
    expect(plan(counter, oa).ok).toBe(false);
    expect(plan(pc, react({ rule: "relentless", move: 16 })).ok).toBe(false);
    expect(step(step(counter, start), oa).play.paladin?.turn?.reaction).toBe("Relentless Avenger");
  });

  test("the same eligible, linked reaction and price drive the board. A missing pool can never mean free", () => {
    const pc = knight(3, "redemption");
    const action = react({ rule: "violent", attacker: target, damage: 13, saved: true });
    expect(namedReactions(pc)).toMatchObject([{ name: "Rebuke the Violent", costs: ["Channel Divinity"] }]);
    const used = step(pc, action);
    expect(used.play.spent[CHANNEL]).toBe(1);
    expect(used.play.paladin?.last?.lines[0]).toContain("6 radiant");
    paladinOf(pc.build)!.traits.violent!.poolIds = [];
    expect(namedReactions(pc)).toEqual([]);
    expect(plan(pc, action).ok).toBe(false);
    expect(namedReactions(knight(15, "glory", ["Stunned"]))).toHaveLength(0);
  });

  test("Elemental Rebuke halves independently on both sides. Only requested damage is applied to self", () => {
    const pc = knight(15, "genies");
    pc.play.tempHp = pc.vitals.tempHp = 2;
    const attack = { rule: "rebuke", damage: 15, roll: 10, saved: true, element: "cold", apply: true } as const;
    const paid = step(pc, react(attack));
    expect(paid.vitals).toMatchObject({ currentHp: 19, tempHp: 0 });
    expect(paid.play.paladin?.last?.lines[1]).toContain("6 cold");
    expect(paid.play.spent).toMatchObject({ rebuke: 1 });
    expect(step(pc, react({ ...attack, apply: false })).vitals.currentHp).toBe(24);
  });

  test("Crown and Redemption have different transfer ranges and take the full incoming damage", () => {
    const share = { rule: "allegiance", target: { ...target, feet: 6 }, damage: 9, apply: true } as const;
    expect(plan(knight(7, "crown"), react(share)).ok).toBe(false);
    expect(step(knight(7, "crown"), react({ ...share, target })).vitals.currentHp).toBe(15);
    const guard = react({ ...share, rule: "guardian", target: { ...target, feet: 30 } });
    expect(plan(knight(17, "redemption"), guard).ok).toBe(false);
    expect(step(knight(18, "redemption"), guard).vitals.currentHp).toBe(15);
  });

  test("active Legend and Scion add temporary, free reactions and must never spend a second capstone use", () => {
    const hero = step(knight(20, "glory"), { kind: "capstone", rule: "legend", mode: "activate" });
    expect(namedReactions(hero)).toContainEqual(expect.objectContaining({ name: "Saving Throw Reroll", costs: [] }));
    const rerolled = step(hero, react({ rule: "legend", roll: 17, modifier: 4 }));
    expect(rerolled.play.paladin?.last?.lines[0]).toContain("21");
    expect(rerolled.play.spent).toEqual(hero.play.spent);
    const genie = knight(20, "genies");
    const wish = { rule: "scion", ally: target, covered: false } as const;
    expect(plan(genie, react(wish)).ok).toBe(false);
    const active = step(genie, { kind: "capstone", rule: "scion", mode: "activate" });
    expect(plan(active, react({ ...wish, covered: true })).ok).toBe(false);
    expect(step(active, react(wish)).play.spent).toEqual(active.play.spent);
  });

  test("Watchers can answer a successful mental save made by a visible creature, and Scornful is automatic", () => {
    const pc = knight(15, "watchers");
    const vigil = { rule: "vigilant", ability: "wis", other: { ...target, visible: true }, roll: 8 } as const;
    expect(plan(pc, react({ ...vigil, other: { ...target, visible: false } })).ok).toBe(false);
    expect(step(pc, react(vigil)).play.paladin?.last?.lines[1]).toContain("11 force");
    const hit = { kind: "scornful", attacker: "Wolf", hit: true } as const;
    expect(plan(knight(15, "conquest", ["Stunned"]), hit).ok).toBe(false);
    const automatic = step(step(knight(15, "conquest"), start), hit);
    expect(automatic.play.paladin?.last?.lines).toContain("Wolf · 3 psychic");
    expect(automatic.play.paladin?.turn?.reaction).toBeUndefined();
  });

  test("Sentinel rejects lethal and insufficient hits. Spirit requires below half and an actual combat turn end", () => {
    const pc = knight(15, "ancients");
    const drop = { kind: "sentinel", target: self, notKilled: true } as const;
    expect(plan(pc, { ...drop, incoming: 23 }).ok).toBe(false);
    expect(plan(pc, { ...drop, incoming: 84 }).ok).toBe(false);
    expect(plan(pc, { ...drop, incoming: 24, notKilled: false }).ok).toBe(false);
    pc.play.paladin = { owner: pc.build.classes[0].id, spells: [{ name: "Bless", rounds: 2, focus: true, detail: "" }] };
    const kept = step(pc, { ...drop, incoming: 24 });
    expect(kept.play.paladin?.spells?.[0].saves).toEqual([12]);
    expect(plan({ ...pc, vitals: { ...pc.vitals, currentHp: 0 } }, drop).ok).toBe(false);
    expect(kept.vitals.currentHp).toBe(46);
    expect(plan(kept, { ...drop, incoming: 46 }).ok).toBe(false);
    const injured = step(knight(15, "redemption"), start);
    const spirit = { kind: "spirit", target: self, roll: 4, endInCombat: true } as const;
    expect(plan(injured, { ...spirit, endInCombat: false }).ok).toBe(false);
    expect(step(injured, spirit).vitals.currentHp).toBe(35);
    injured.vitals.currentHp = 30;
    expect(plan(injured, spirit).ok).toBe(false);
  });
});
