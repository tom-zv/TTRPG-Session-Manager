import { expect, test } from "vitest";
import { applyPcSheetCommand } from "../pcResources.js";
import { initialPcPlayState, projectPcSheet, reconcilePcPlayState } from "../pcSheet.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { cast, druidAction, druidFixture, id, plan, pool, rest, run, use, ws } from "./fixture.testSupport.js";
import { INNERVATE_SLOT as gift } from "./rules.js";
import { unusedInnervate } from "./innervate.js";

const give = { kind: "innervate", spellId: id("innervate"), slot: "slot:5", self: true } as const;
const payment = { kind: "slot", poolId: gift } as const;
const receive = { kind: "receiveInnervate", confirmed: true } as const;
const release = (at: number) => ({ kind: "releaseInnervate", confirmed: true, at } as const);

test("an authorized non-Druid can confirm separate gifts, release only an unused one, and retain an unspent slot through a Short Rest", () => {
  const { entity, build, context } = druidFixture(5);
  const [entry] = build.classes;
  const wizard = projectPcSheet({
    entity, context, play: initialPcPlayState(),
    build: { ...build, pools: [], classes: [{ ...entry, origin: { name: "Wizard", book: "XPHB", choices: [] }, subclass: undefined }] },
  });
  const command = { kind: "druid", action: receive, expected: wizard.revisions } as const;
  expect(validatePcSheetCommand({ ...command, action: { kind: receive.kind } }).ok).toBe(false);
  expect(validatePcSheetCommand({ ...command, action: { ...receive, target: 5 } }).ok).toBe(false);
  const once = use(wizard, receive);
  expect(once.play.druid).toBeUndefined();
  expect(applyPcSheetCommand(once, command).ok).toBe(false);
  expect(pool(once, "slot:4")).toBeUndefined();
  expect(pool(once, gift).current).toBe(1);
  const twice = use(once, receive);
  const [first, second] = unusedInnervate(twice.play);
  expect(pool(twice, gift).current).toBe(2);
  const used = run(twice, cast("own", payment));
  expect(plan(used, druidAction(release(first.at))).ok).toBe(false);
  const released = use(used, release(second.at));
  expect(pool(released, gift)).toBeUndefined();
  expect(plan(released, druidAction(release(second.at))).ok).toBe(false);
  const short = run(used, rest("short"));
  expect(pool(short, gift).current).toBe(1);
  const interrupted = run(short, { kind: "rest", rest: { kind: "long", completed: false } });
  expect(pool(interrupted, gift).current).toBe(1);
  const long = run(interrupted, rest("long"));
  expect(pool(long, gift)).toBeUndefined();
  expect(long.play.innervate).toBeUndefined();
  expect(long.play.spent[gift]).toBeUndefined();
});

test("a restored Spell Recall debit leaves the same grant available and Undo removes only this caster's contribution", () => {
  const druid = druidFixture(10, "moon", { warcraft: true });
  const self = use(druid, give);
  expect(plan(self, druidAction(release(self.play.innervate![0].at))).ok).toBe(false);
  const paid = run(self, cast("own", payment));
  expect(pool(paid, gift)).toBeUndefined();
  const recalled = projectPcSheet({ ...paid, inventory: [], play: { ...paid.play, spent: self.play.spent } });
  expect(pool(recalled, gift).current).toBe(1);
  expect(recalled.play.innervate).toEqual(self.play.innervate);
  const undo = (sheet: typeof self) => reconcilePcPlayState(druidFixture(8, "moon", { warcraft: true }).build, sheet.play);
  const receivedLater = undo(use(paid, receive));
  expect(receivedLater.spent[gift]).toBeUndefined();
  expect(unusedInnervate(receivedLater)).toHaveLength(1);
  const receivedFirst = undo(run(use(use(druid, receive), give), cast("own", payment)));
  expect(receivedFirst.spent[gift]).toBe(1);
  expect(unusedInnervate(receivedFirst)).toHaveLength(0);
});

test("instantaneous Innervate stacks on self, restores one Wild Shape, and cannot refill spent slots", () => {
  const caster = druidFixture(12, "land", { warcraft: true });
  const ready = run(caster, { kind: "spendPool", poolId: ws, amount: 2 });
  const other = use(ready, { ...give, self: undefined });
  expect(pool(other, ws).spent).toBe(1);
  expect(pool(other, gift)).toBeUndefined();
  const twice = use(use(ready, give), give);
  expect(pool(twice, "slot:5").spent).toBe(2);
  expect(pool(twice, ws).spent).toBe(0);
  expect(pool(twice, "slot:4")).toEqual(pool(ready, "slot:4"));
  expect(pool(twice, gift)).toMatchObject({ slotLevel: 4, current: 2, spent: 0 });
  const castGift = cast("own", payment);
  expect(validatePcSheetCommand({ ...castGift, expected: { build: 1, play: 1 } }).ok).toBe(true);
  expect(plan(twice, castGift)).toMatchObject({ cast: { castLevel: 4, payment } });
  const one = run(twice, castGift);
  expect(pool(one, gift).current).toBe(1);
  expect(one.play.spent[gift]).toBe(1);
  for (const kind of ["correctPool", "restorePool", "spendPool"] as const) {
    expect(plan(one, { kind, poolId: gift, amount: 1 }).ok).toBe(false);
  }
  expect(plan(one, { kind: "rest", rest: { kind: "short", completed: true,
    naturalRecovery: { slots: [{ poolId: gift, amount: 1 }] } } }).ok).toBe(false);
  const short = run(one, rest("short"));
  expect(pool(short, gift).current).toBe(1);
  const used = run(short, castGift);
  expect(pool(used, "slot:4")).toEqual(pool(ready, "slot:4"));
  expect(pool(used, gift)).toBeUndefined();
  expect(plan(used, castGift).ok).toBe(false);
  const long = run(short, rest("long"));
  expect(pool(long, gift)).toBeUndefined();
  expect(long.play.spent[gift]).toBeUndefined();
  expect(pool(use(long, give), gift)).toMatchObject({ spent: 0, current: 1 });
  const undo = reconcilePcPlayState(druidFixture(8, "land", { warcraft: true }).build, short.play);
  expect(undo.spent[gift]).toBeUndefined();
  expect(undo.innervate).toBeUndefined();
});

test("only eligible prepared spells of levels 1–4, including a dedicated shape cast, can spend the gift", () => {
  const fresh = druidFixture(10, "moon", { warcraft: true });
  fresh.build.spellSources[0].spells.find(spell => spell.id === id("own"))!.availability = "preparable";
  const ready = use(fresh, give);
  for (const key of ["wisp", "own", "innervate", "familiar"]) {
    expect(pool(ready, gift).slotFor).not.toContain(id(key));
    expect(plan(ready, cast(key, payment)).ok).toBe(false);
  }
  const cat = druidAction({ kind: "shape", form: "cat", spell: { spellId: id("prowl"), slot: gift } });
  expect(validatePcSheetCommand({ ...cat, expected: ready.revisions }).ok).toBe(true);
  expect(plan(ready, cat)).toMatchObject({ change: { castSlot: gift } });
  const shaped = run(ready, cat);
  expect(pool(shaped, gift)).toBeUndefined();
  expect(pool(shaped, "slot:4").spent).toBe(0);
  const ordinaryCat = use(ready, { kind: "shape", form: "cat" });
  expect(plan(ordinaryCat, druidAction({ kind: "primalWrath", slot: gift })).ok).toBe(false);
  expect(pool(ordinaryCat, gift).current).toBe(1);
});
