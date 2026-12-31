import { describe, expect, test } from "vitest";
import { namedReactions } from "../pcPlayEntries.js";
import { inscribed, knight } from "./fixtures.testSupport.js";
import { paladinOf } from "./traits.js";

const named = (sheet: Parameters<typeof namedReactions>[0]) => namedReactions(sheet).map(row => row.name);

describe("Paladin reactions", () => {
  test("a style, an oath feature and a capstone each list theirs", () => {
    expect(named(knight(2, "devotion", [], ["intercept"]))).toEqual(["Interception"]);
    expect(named(knight(15, "vengeance"))).toEqual(expect.arrayContaining(["Relentless Avenger", "Soul of Vengeance"]));
    expect(namedReactions(knight(20, "glory"))).toContainEqual(expect.objectContaining({ name: "Saving Throw Reroll", costs: [] }));
    expect(named(knight(15, "glory"))).toEqual(["Glorious Defense"]);
  });

  test("a missing pool can never mean free", () => {
    const pc = knight(3, "redemption");
    expect(namedReactions(pc)).toMatchObject([{ name: "Rebuke the Violent", costs: ["Channel Divinity"] }]);
    // A manual counter still pays.
    const channel = pc.build.pools.find(pool => pool.resourceKey === "channel-divinity")!;
    delete channel.scaling;
    expect(namedReactions(pc)).toMatchObject([{ costs: ["Channel Divinity"] }]);
    paladinOf(pc.build)!.traits.violent!.poolIds = [];
    expect(namedReactions(pc)).toEqual([]);
  });

  test("Runic Mastery needs the Blood rune and says what it takes", () => {
    expect(named(inscribed("Blood"))).toContain("Runic Mastery · Blood · Lose 20 HP");
    expect(named(inscribed("Frost")).some(name => name.startsWith("Runic Mastery"))).toBe(false);
  });
});
