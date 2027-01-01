import { expect, test } from "vitest";
import { reconcilePcPlayState } from "../pcSheet.js";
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
});

test("Wild Resurgence can spend the Druid's one manual Wild Shape counter, and a scaled one comes before any copy", () => {
  const { pools } = druidFixture(8).build;
  const shapes = pools.find(row => row.id === ws)!;
  const manual = { ...shapes, capacity: 3, scaling: undefined };
  const others = pools.filter(row => row.id !== ws);
  const sheet = (...copies: typeof shapes[]) => druidFixture(8, "moon", { build: { pools: [...others, ...copies] } });
  const action = druidAction({ kind: "createSlot" });
  const paid = run(sheet(manual), action);
  expect(pool(paid, ws).current).toBe(2);
  expect(pool(paid, "slot:1").current).toBe(5);
  const copy = { ...manual, id: counter("second") };
  expect(plan(sheet(manual, copy), action).ok).toBe(false);
  // A homebrew circle's own resource of that name is scaled as well, and is stored after the class's.
  const circle = { ...shapes, id: counter("circle"), source: { name: "Homebrew circle", catalogId: 43 } };
  for (const copies of [[shapes, copy], [copy, shapes], [shapes, circle]]) {
    const both = run(sheet(...copies), action);
    expect(pool(both, ws).current).toBe(pool(sheet(...copies), ws).current! - 1);
    expect(both.play.spent[counter("second")] ?? both.play.spent[counter("circle")]).toBeUndefined();
  }
  expect(plan(sheet({ ...manual, source: { name: "Wild Shape", catalogId: 42 } }), action).ok).toBe(false);
});

test("Wild Resurgence needs an empty pool, spends a slot and gives a separate first-rank slot once per Long Rest", () => {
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
  const short = run(used, rest("short"));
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

test("the held Star Map controls its spell copy, and the Long Rest grants an omen", () => {
  const stars = druidFixture(14, "stars");
  const omen = run(stars, { kind: "rest", rest: { kind: "long", completed: true, druidOmen: "woe" } });
  expect(omen.play.druid?.omen).toBe("woe");
  const lost = use(omen, { kind: "starMap", form: 4, held: false });
  const grant = (sheet: typeof stars) => sheet.calculated.spells.find(spell => spell.id === id("circle"));
  expect(grant(lost)).toMatchObject({ starMapStowed: true, eligible: false, prepared: false });
  expect(grant(use(lost, { kind: "starMap", form: 4, held: true }))).toMatchObject({ eligible: true, prepared: true });
  expect(plan(lost, cast("circle")).ok).toBe(false);
  expect(plan(lost, cast("own")).ok).toBe(true);
  expect(run(omen, rest("long")).play.druid?.omen).toBeUndefined();
});

test("a paid Moonlight Step may be restored only with a second-rank or higher slot", () => {
  const stepped = run(druidFixture(14), { kind: "spendPool", poolId: counter("moonlight-step"), amount: 1 });
  expect(plan(stepped, druidAction({ kind: "restoreStep", slot: "slot:1" })).ok).toBe(false);
  expect(plan(stepped, druidAction({ kind: "restoreStep", slot: "slot:2" }))).not.toHaveProperty("change.castSlot");
  const restored = use(stepped, { kind: "restoreStep", slot: "slot:2" });
  expect(pool(restored, counter("moonlight-step")).current).toBe(1);
  expect(pool(restored, "slot:2").spent).toBe(1);
});

test("a Shepherd’s summons use the individual Beast Hit Dice", () => {
  const summons = druidAction({ kind: "summons", beasts: [1, 1, 3, 4] });
  const shepherd = druidFixture(14, "shepherd");
  expect(plan(shepherd, summons).ok).toBe(false);
  const summoned = run(run(shepherd, { kind: "setHp", hp: 0 }), summons);
  expect(summoned.play.druid?.summons?.map(row => row.hp)).toEqual([14, 14, 14, 14]);
});
