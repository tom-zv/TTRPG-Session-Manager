import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { spendChoice } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { castFight, castWorld } from "../../support/castTable.js";
import { holdSpells, rebuild } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

// Reads the pinned records (CATALOG_CACHE, or server/.cache/5etools). Skipped without them.

const SUCCESS = { success: true };

/** A Warlock at a table, whose Hex lies on member 1. */
async function hexed(book: "XPHB" | "PHB") {
  const app = await castWorld({ file: "warlock", book, subclass: book === "XPHB" ? "Fiend|XPHB" : "Fiend|PHB", spells: ["Hex"] });
  const sheet = await app.levelUp(5);
  if (!app.copies(sheet, "Hex").length) await rebuild(app.id, build => { holdSpells(build, { id: "hex", name: "Hex", source: book, spellId: app.printing("Hex") }); });
  const t = await castFight(app);
  const slots = async () => (await app.read()).calculated.pools.filter(({ kind }) => kind === "pact" || kind === "slot").map(({ id, current }) => [id, current]);
  const full = await slots();
  expect(await t.cast("Hex", { on: [1], free: false })).toEqual(SUCCESS);
  const paid = await slots();
  expect(paid).not.toEqual(full);
  const [hex] = (await t.effects()).applications;
  const fall = (at: number) => t.board.send({ type: "setCurrentHp", values: { targetId: t.members[at].instanceId, hp: 0 } });
  const move = async (at: number) => {
    const state = await t.stored();
    return t.send([{ type: "moveMark", values: { targetId: 0, applicationId: hex.id, quarryId: t.members[at].instanceId, spends: spendChoice(state, state.entityStates[0], "bonus") } }]) as Promise<{ success: boolean; error?: string }>;
  };
  /** Round to this caster's next turn. */
  const around = async () => { for (let turn = 0; turn < 3; turn++) await t.advance(); };
  return { ...t, slots, paid, hex, fall, move, around };
}

describe.skipIf(!existsSync(pinnedData))("moving Hex to another creature", () => {
  test.each([["XPHB", 480], ["PHB", 480]] as const)("the %s casting goes on a later turn, with its focus and time and without a slot", async (book, minutes) => {
    const t = await hexed(book);
    expect(t.hex).toMatchObject({ cast: { name: "hex", printing: book === "XPHB" ? "revised" : "older" },
      snapshot: { concentration: true, duration: { kind: "rounds", count: minutes * 10 }, changes: [{ to: "damage", type: "necrotic" }] } });
    const ability = t.hex.snapshot.reminders;
    expect(await t.move(2)).toMatchObject({ success: false, error: expect.stringContaining("no mark to move") as string });
    await t.fall(1);
    const before = await t.effects();
    expect(await t.move(2)).toMatchObject({ success: false, error: expect.stringContaining("later turn") as string });
    expect(await t.effects()).toEqual(before);
    await t.advance();
    expect(await t.move(2)).toMatchObject({ success: false, error: expect.stringContaining("on the caster's turn") as string });
    await t.advance();
    await t.advance();
    const [{ clock }] = (await t.effects()).applications;
    expect(clock!.remaining).toBe(minutes * 10 - 1);
    expect(await t.move(2)).toEqual(SUCCESS);
    const moved = async () => {
      const [now, ...more] = (await t.effects()).applications;
      expect(more).toEqual([]);
      expect(now).toMatchObject({ id: t.hex.id, clock, snapshot: { reminders: ability, concentration: true }, recipients: [{ instanceId: t.members[2].instanceId }] });
      expect([await t.slots(), (await t.marks()).filter(mark => mark.startsWith("bonus"))]).toEqual([t.paid, ["bonus: Hex: Strength"]]);
      expect((await t.held()).applications.map(({ id }) => id)).toEqual([t.hex.id]);
    };
    await moved();
    expect((await t.standing())[0].summary).toBe("Hex moved (Bonus Action)");
    await t.turnBack(false, false);
    expect([await t.lying(), await t.slots(), (await t.marks()).filter(mark => mark.startsWith("bonus"))]).toEqual([["Hex: Strength@1"], t.paid, []]);
    await t.turnBack(true, false);
    await moved();
    // The next one has to fall for itself.
    await t.around();
    expect(await t.move(1)).toMatchObject({ success: false });
  });
});
