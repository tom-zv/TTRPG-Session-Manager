import type { PcClass } from "shared/DTO/pcSheets/types.js";
import { expect, test } from "vitest";
import { projectPcSheet, reconcilePcPlayState } from "../pcSheet.js";
import { cast, counter, druidAction, druidFixture, id, plan, pool, rest, run, use, ws } from "./fixture.testSupport.js";

test("only a paid spell cast reports a slot for Spell Recall on a dedicated Druid command", () => {
  const fresh = druidFixture(19, "moon", { warcraft: true });
  const companion = { kind: "companion", beastId: 2 } as const;
  expect(plan(fresh, druidAction({ ...companion, slot: "slot:3" }))).toMatchObject({ change: { castSlot: "slot:3" } });
  expect(plan(fresh, druidAction(companion))).not.toHaveProperty("change.castSlot");
  expect(plan(fresh, druidAction(companion))).toMatchObject({ change: { castsSpell: true } });
  for (const [form, key] of [["cat", "prowl"], ["bear", "roar"]] as const) {
    const action = druidAction({ kind: "shape", form, spell: { spellId: id(key), slot: "slot:2" } });
    expect(plan(fresh, action)).toMatchObject({ change: { castSlot: "slot:2" } });
  }
  expect(plan(fresh, druidAction({ kind: "innervate", spellId: id("innervate"), slot: "slot:5", self: true })))
    .toMatchObject({ change: { castSlot: "slot:5" } });
  expect(plan(fresh, druidAction({ kind: "tree", spellId: id("tree"), slot: "slot:8" })))
    .toMatchObject({ change: { castSlot: "slot:8" } });
});

test("Wild Resurgence needs an empty pool, spends a slot on your turn and gives a separate first-rank slot once per Long Rest", () => {
  const fresh = druidFixture(5);
  const convert = druidAction({ kind: "resurgence", slot: "slot:1" });
  expect(plan(fresh, convert).ok).toBe(false);
  const extra = use(fresh, { kind: "createSlot" });
  expect(pool(extra, "slot:1")).toMatchObject({ capacity: 5, current: 5 });
  expect(plan(extra, druidAction({ kind: "createSlot" })).ok).toBe(false);
  const empty = run(extra, { kind: "spendPool", poolId: ws, amount: 1 });
  expect(plan(empty, convert)).not.toHaveProperty("change.castSlot");
  const back = run(empty, convert);
  expect(pool(back, ws).current).toBe(1);
  expect(pool(back, "slot:1").current).toBe(4);
  const used = run(back, { kind: "spendPool", poolId: ws, amount: 1 });
  expect(plan(used, convert).ok).toBe(false);
  const next = use(used, { kind: "newTurn" });
  expect(plan(next, convert).ok).toBe(true);
  const short = run(next, rest("short"));
  expect(pool(short, ws).current).toBe(1);
  expect(pool(short, "slot:1").capacity).toBe(5);
  expect(pool(run(short, rest("long")), "slot:1").capacity).toBe(4);
  expect(reconcilePcPlayState(druidFixture(4).build, short.play).spent["slot:1"]).toBeUndefined();
});

test("an archdruid converts multiple uses to one slot, and refusing either payment leaves the other intact", () => {
  const fresh = druidFixture(20);
  const action = druidAction({ kind: "natureMagician", uses: 3 });
  const poor = run(fresh, { kind: "spendPool", amount: 2, poolId: ws });
  expect(plan(poor, action).ok).toBe(false);
  expect(pool(poor, counter("nature-magician")).current).toBe(1);
  const rich = run(fresh, action);
  expect(pool(rich, "slot:6").capacity).toBe(pool(fresh, "slot:6").capacity + 1);
  expect(pool(rich, ws).current).toBe(1);
  expect(plan(rich, druidAction({ kind: "natureMagician", uses: 1 })).ok).toBe(false);
  expect(pool(run(rich, rest("short")), ws).current).toBe(2);
  expect(pool(run(rich, rest("long")), "slot:6")).toEqual(pool(fresh, "slot:6"));
});

test("Natural Recovery has independent allowances for the circle copy and for recovering expended level 1–5 slots after a Short Rest", () => {
  const fresh = druidFixture(7, "land");
  const payment = { kind: "freeUse" as const, poolId: counter("natural-recovery-free-cast") };
  expect(plan(fresh, cast("own", payment)).ok).toBe(false);
  const free = run(fresh, cast("circle", payment));
  expect(pool(free, "slot:1").current).toBe(4);
  expect(plan(free, cast("circle", payment)).ok).toBe(false);
  const spent = run(run(free, { kind: "spendPool", poolId: "slot:3", amount: 1 }), { kind: "spendPool", poolId: "slot:1", amount: 2 });
  const recover = (amount: number) => ({ slots: [{ poolId: "slot:3" as const, amount: 1 }, { poolId: "slot:1" as const, amount }] });
  expect(plan(spent, { kind: "rest", rest: { kind: "short", completed: true, naturalRecovery: recover(2) } }).ok).toBe(false);
  const restored = run(spent, { kind: "rest", rest: { kind: "long", completed: false, completedShortRest: { naturalRecovery: recover(1) } } });
  expect(pool(restored, "slot:3").spent).toBe(0);
  expect(pool(restored, "slot:1").spent).toBe(1);
  expect(plan(restored, { kind: "rest", rest: { kind: "short", completed: true,
    naturalRecovery: { slots: [{ poolId: "slot:1", amount: 1 }] } } }).ok).toBe(false);
  const sixth = druidFixture(12, "land", { play: { spent: { "slot:6": 1 } } });
  expect(plan(sixth, { kind: "rest", rest: { kind: "short", completed: true,
    naturalRecovery: { slots: [{ poolId: "slot:6", amount: 1 }] } } }).ok).toBe(false);
});

test("Cauterizing Flames debits once for a visible recipient, validating a self heal against the Druid’s Wisdom", () => {
  const sheet = druidFixture(10, "wildfire", { hp: 27 });
  const counterId = counter("cauterizing-flames");
  const heal = (healing?: number) => ({ kind: "cauterize", healing } as const);
  expect(use(sheet, heal()).vitals.currentHp).toBe(27);
  expect(use(sheet, heal(6)).vitals.currentHp).toBe(33);
  const capped = use(sheet, heal(24));
  expect(capped.vitals.currentHp).toBe(42);
  expect(pool(capped, counterId).spent).toBe(1);
  expect(plan(sheet, druidAction(heal(5))).ok).toBe(false);
  expect(plan(sheet, druidAction(heal(25))).ok).toBe(false);
  expect(pool(sheet, counterId).spent).toBe(0);
});

test("a creature’s own sea benefits last only while it is one of the targets", () => {
  const sea = druidFixture(14, "sea");
  const ally = use(sea, { kind: "sea", target: "ally" });
  expect(ally.calculated.speeds).toEqual({ walk: 25, swim: 25 });
  const both = use(ally, { kind: "sea", target: "both" });
  expect(both.calculated.speeds.fly).toBe(25);
  expect(pool(both, ws).current).toBe(0);
  expect(both.calculated.defenses.resist.map(row => row.value)).toContain("lightning");
  expect(run(both, rest("short")).calculated.speeds.fly).toBeUndefined();
  expect(plan(druidFixture(13, "sea"), druidAction({ kind: "sea", target: "both" })).ok).toBe(false);
});

test("live incapacitation suppresses aura and constellation defenses without altering the stored play record or passive defenses", () => {
  const sea = use(druidFixture(14, "sea"), { kind: "sea", target: "self" });
  const dragon = use(druidFixture(14, "stars"), { kind: "stars", constellation: "dragon" });
  for (const active of [sea, dragon]) {
    const stunned = projectPcSheet({ ...active, inventory: active.inventory.items, context: { ...active.context, authority: {
      kind: "live", encounterId: 1, instanceId: 0, operationVersion: 1, vitals: active.vitals,
      combat: { conditions: [{ name: "Stunned", duration: 1, startedOnRound: null }], deathSaveFailures: 0, deathSaveSuccesses: 0,
        reactionSpent: false, isConcentrating: false },
    } } });
    expect(active.calculated.speeds.fly).toBeGreaterThan(0);
    expect(stunned.calculated.speeds.fly).toBeUndefined();
    expect(stunned.calculated.defenses.resist.map(row => row.value)).toEqual(["acid"]);
    expect(stunned.play.druid).toEqual(active.play.druid);
  }
});

test("the held Star Map controls its spell copy, the Long Rest grants an omen and swapping constellation does not debit another use", () => {
  const stars = druidFixture(14, "stars");
  expect(plan(stars, druidAction({ kind: "omen" })).ok).toBe(false);
  const omen = run(stars, { kind: "rest", rest: { kind: "long", completed: true, druidOmen: "woe" } });
  const used = use(omen, { kind: "omen" });
  expect(used.play.druid?.omen).toBe("woe");
  expect(pool(used, counter("cosmic-omen")).current).toBe(0);
  const lost = use(used, { kind: "starMap", form: 4, held: false });
  const grant = (sheet: typeof stars) => sheet.calculated.spells.find(spell => spell.id === id("circle"));
  expect(grant(lost)).toMatchObject({ starMapStowed: true, eligible: false, prepared: false });
  expect(grant(use(lost, { kind: "starMap", form: 4, held: true }))).toMatchObject({ eligible: true, prepared: true });
  expect(plan(lost, cast("circle")).ok).toBe(false);
  expect(plan(lost, cast("own")).ok).toBe(true);
  const archer = use(lost, { kind: "stars", constellation: "archer" });
  const dragon = use(archer, { kind: "switchStars", constellation: "dragon" });
  expect(pool(dragon, ws).current).toBe(2);
  expect(dragon.calculated.speeds.fly).toBe(20);
  expect(dragon.calculated.defenses.resist.map(row => row.value)).toContain("slashing");
  expect(run(dragon, rest("long")).play.druid?.omen).toBeUndefined();
});

test("a paid Moonlight Step may be restored only with a second-rank or higher slot, and two attacks share the turn limits", () => {
  const stepped = use(druidFixture(14), { kind: "step" });
  expect(plan(stepped, druidAction({ kind: "restoreStep", slot: "slot:1" })).ok).toBe(false);
  expect(plan(stepped, druidAction({ kind: "restoreStep", slot: "slot:2" }))).not.toHaveProperty("change.castSlot");
  const restored = use(stepped, { kind: "restoreStep", slot: "slot:2" });
  expect(pool(restored, counter("moonlight-step")).current).toBe(1);
  expect(pool(restored, "slot:2").spent).toBe(1);
  expect(plan(restored, druidAction({ kind: "lunar" })).ok).toBe(false);
  const lunar = use(use(restored, { kind: "shape", form: 0 }), { kind: "lunar" });
  const strike = use(lunar, { kind: "primalStrike", element: "thunder" });
  expect(plan(strike, druidAction({ kind: "lunar" })).ok).toBe(false);
  expect(plan(strike, druidAction({ kind: "primalStrike", element: "fire" })).ok).toBe(false);
  expect(plan(use(strike, { kind: "newTurn" }), druidAction({ kind: "lunar" })).ok).toBe(true);
});

test("only an accepted grant over positive temporary HP reports replacement, even at the same value", () => {
  const form = (keepTemp?: true) => druidAction({ kind: "shape", form: 0, keepTemp });
  for (const hp of [1, 10, 40]) {
    const sea = druidFixture(10, "sea", { play: { tempHp: hp } });
    expect(plan(sea, form())).toMatchObject({ change: { replacedTempHp: true, play: { tempHp: 10 } } });
    expect(plan(sea, form(true))).not.toHaveProperty("change.replacedTempHp");
    expect(plan(sea, { kind: "damage", amount: 1 })).not.toHaveProperty("change.replacedTempHp");
  }
  expect(plan(druidFixture(10, "sea"), form())).not.toHaveProperty("change.replacedTempHp");
  const spores = use(use(druidFixture(10, "spores"), { kind: "symbiosis" }), { kind: "spread" });
  expect(plan(spores, druidAction({ kind: "symbiosis" }))).toMatchObject({
    change: { replacedTempHp: true, play: { tempHp: 40, druid: { symbiosis: "halo" } } },
  });
  const tie = run(spores, { kind: "setTempHp", hp: 40 });
  expect(tie.vitals.tempHp).toBe(40);
  expect(tie.play.druid?.symbiosis).toBeUndefined();
  expect(tie.play.druid?.clocks).toBeUndefined();
  expect(spores.play.druid?.symbiosis).toBe("cube");
});

test("symbiotic benefits end on losing or replacing their HP, while a Wildfire spirit survives incapacitation to pay for revival", () => {
  const spores = use(use(druidFixture(10, "spores"), { kind: "symbiosis" }), { kind: "spread" });
  expect(spores.vitals.tempHp).toBe(40);
  expect(run(spores, { kind: "damage", amount: 39 }).play.druid?.symbiosis).toBe("cube");
  expect(run(spores, { kind: "damage", amount: 40 }).play.druid?.symbiosis).toBeUndefined();
  expect(run(spores, { kind: "setTempHp", hp: 20 }).play.druid?.symbiosis).toBeUndefined();
  const fire = use(druidFixture(14, "wildfire"), { kind: "wildfire" });
  expect(fire.play.druid?.spiritHp).toBe(75);
  expect(plan(fire, druidAction({ kind: "revival" })).ok).toBe(false);
  const revived = use(run(fire, { kind: "setHp", hp: 0 }), { kind: "revival" });
  expect(revived.vitals.currentHp).toBe(21);
  expect(revived.play.druid?.spiritHp).toBeUndefined();
  expect(pool(revived, counter("blazing-revival")).current).toBe(0);
});

test("the Bard’s levels cannot enlarge Balm, and a Shepherd’s summons use the individual Beast Hit Dice", () => {
  const bard: PcClass = { id: "bard" as PcClass["id"], level: 9, hitDie: 8, origin: { name: "Bard" }, spellcasting: "full" };
  const dreams = druidFixture(5, "dreams", { hp: 23, build: { classes: [...druidFixture(5, "dreams").build.classes, bard] } });
  expect(plan(dreams, druidAction({ kind: "balm", dice: 3 })).ok).toBe(false);
  const healed = use(dreams, { kind: "balm", dice: 2, self: { roll: 7 } });
  expect(healed.vitals).toMatchObject({ currentHp: 30, tempHp: 2 });
  expect(pool(healed, counter("balm-of-the-summer-court")).current).toBe(3);
  const summons = druidAction({ kind: "summons", beasts: [1, 1, 3, 4] });
  const shepherd = druidFixture(14, "shepherd");
  expect(plan(shepherd, summons).ok).toBe(false);
  const summoned = run(run(shepherd, { kind: "setHp", hp: 0 }), summons);
  expect(summoned.play.druid?.summons?.map(row => row.hp)).toEqual([14, 14, 14, 14]);
  expect(run(use(shepherd, { kind: "totem", spirit: "bear", grantSelf: true }), rest("short")).vitals.tempHp).toBe(19);
});
