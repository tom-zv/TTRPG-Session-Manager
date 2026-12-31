import { reactionSeen, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { asToken } from "../../support/http.js";
import { ok, olderTable, type OlderTable } from "../../support/olderTable.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const PARENTS = ["Ranger", "Hunter"] as const;
const correction = async (t: OlderTable, anchor: string) => (await t.history(true)).find(row => row.operationId === anchor)!.correction;
/** Its Ranger dies. The operation that killed is the one to take back. */
const die = async (t: OlderTable) => {
  await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
  await t.board({ type: "setDeathSaves", values: { targetId: 0, failures: 3, successes: 0 } });
  return t.last();
};

type Reacts = Pick<OlderTable, "app" | "send" | "last" | "stored">;
/** The player's own request for one of the Ranger's named reactions. */
const requestReaction = async (t: Reacts, name: "resistance" | "shield", override = false) => {
  const { build, revisions, ranger, calculated } = await t.app.read();
  const poolId = ranger!.drake!.resistance!;
  const shield = calculated.spells.find(row => row.id === "shield")!;
  const use = name === "shield" ? { key: `spell:${shield.sourceId}:shield`, payment: { kind: "slot", poolId: "slot:1" as PcPoolId } as const }
    : { key: build.features.find(row => row.poolIds?.includes(poolId))!.id, payment: { kind: "pool", poolId } as const };
  return t.send([{ type: "useReaction", values: { targetId: 0, ...use, override,
    expected: { build: revisions.build, play: revisions.play, reaction: reactionSeen(await t.stored(), 0) } } }]);
};
const react = async (t: Reacts, name: "resistance" | "shield", override = false) => {
  expect(await requestReaction(t, name, override)).toEqual(ok);
  return t.last();
};

describe.skipIf(!existsSync(pinnedData))("a companion beside its Ranger's death and Reaction", () => {
  test.each((["tce", "drake"] as const).flatMap(kind => (["endCombat", "resetEncounter"] as const).map(ending => [kind, ending] as const)))(
    "death takes the %s companion until its Undo, and %s decides whether it comes back", async (kind, ending) => {
      const t = await olderTable(kind, { parent: "Hunter" });
      await t.wound(4);
      const { hp } = (await t.body())!;
      const death = await die(t);
      expect(JSON.stringify((await t.app.read()).play)).not.toMatch(/primalBeast|"drake"|OnReset/);
      await t.advance();
      t.reload();
      await t.reverse(death, true);
      expect(await t.body()).toMatchObject({ hp, stamp: t.stamp });
      await t.reverse(death, true);
      expect(await t.body()).toBeUndefined();
      // Recovering is no correction of the death.
      await t.board({ type: "setDeathSaves", values: { targetId: 0, failures: 0, successes: 0 } });
      await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 5 } });
      expect(await t.body()).toBeUndefined();
      await t.finish(ending);
      expect((await t.body())?.hp).toBe(ending === "resetEncounter" ? hp : undefined);
      expect(JSON.stringify((await t.app.read()).play)).not.toContain("OnReset");
    }, 60_000);

  test("a 2014 companion outlives its Ranger, and its counters are ordinary sheet changes in a fight", async () => {
    const t = await olderTable("phb");
    const { version } = await t.stored();
    await t.wound(4);
    expect((await t.stored()).version).toBe(version);
    const body = await t.body();
    await die(t);
    expect(await t.body()).toEqual(body);
  }, 60_000);

  const stand = async (t: OlderTable) => {
    const { play, ranger } = await t.app.read();
    return { pips: play.spent[ranger!.drake!.resistance!] ?? 0, marked: reactionSpent(await t.stored(), 0) };
  };

  test.each(PARENTS)("a %s's Reflexive Resistance comes back only for the drake that it was used beside", async parent => {
    const t = await olderTable("drake", { parent, level: 15 });
    const used = await react(t, "resistance");
    expect(JSON.stringify(await t.history())).not.toMatch(/drake|stamp/i);
    await t.reverse(used);
    // A wound that it lives through changes nothing.
    await t.wound(2);
    await t.reverse(used);
    expect(await stand(t)).toEqual({ pips: 1, marked: true });
    await t.reverse(used);
    await t.wound(200);
    t.reload();
    expect(await correction(t, used)).toMatchObject({ ok: false, reason: "resource" });
    expect(await stand(t)).toEqual({ pips: 0, marked: false });
    // Shield needs no drake.
    const shield = await react(t, "shield");
    await t.reverse(shield);
    await t.reverse(shield);
    expect((await stand(t)).marked).toBe(true);
  }, 60_000);

  test("taking Reflexive Resistance back needs no drake, with or without a spent reaction, and a dead Ranger's drake does not count", async () => {
    const t = await olderTable("drake", { parent: "Hunter", level: 15 });
    await react(t, "shield");
    const extra = await react(t, "resistance", true);
    await t.reverse(extra);
    expect(await stand(t)).toEqual({ pips: 0, marked: true });
    const death = await die(t);
    expect(await correction(t, extra)).toMatchObject({ ok: false });
    await t.reverse(death, true);
    await t.reverse(extra);
    expect(await stand(t)).toEqual({ pips: 1, marked: true });
    await t.wound(200);
    await t.reverse(extra);
    expect(await stand(t)).toEqual({ pips: 0, marked: true });
    expect(await correction(t, extra)).toMatchObject({ ok: false, reason: "resource" });
  }, 60_000);

  const review = async (t: OlderTable, anchor: string, kind: "rewind" | "redo") => (await asToken(
    t.app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`), t.app.gm.token).query({ kind }).expect(200)).body as RewindPreview;

  test.each(PARENTS)("a %s's counter that was changed by hand stays, and never stands in for the drake in Redo of Reflexive Resistance", async parent => {
    const t = await olderTable("drake", { parent, level: 15 });
    const { resistance: poolId } = (await t.app.read()).ranger!.drake!;
    const used = await react(t, "resistance");
    await t.sheet({ kind: "spendPool", poolId, amount: 1 });
    await t.board({ type: "damage", values: { targetId: t.goblin, amount: 1 } });
    await t.group(used, "rewind");
    expect(await stand(t)).toEqual({ pips: 2, marked: false });
    // Wounded, it is still the same drake.
    await t.wound(2);
    await t.group(used, "redo");
    expect(await stand(t)).toEqual({ pips: 2, marked: true });
    await t.group(used, "rewind");
    const opened = await review(t, used, "redo");
    if (!opened.ok) throw new Error(JSON.stringify(opened));
    await t.wound(200);
    t.reload();
    // Neither the review opened before nor a new one may go through.
    expect(await t.send([{ type: "history", values: opened.preview }], opened.preview.version, true)).toMatchObject({ success: false });
    expect(await review(t, used, "redo")).toMatchObject({ ok: false, reason: "resource" });
    expect(await stand(t)).toEqual({ pips: 2, marked: false });
  }, 60_000);
});
