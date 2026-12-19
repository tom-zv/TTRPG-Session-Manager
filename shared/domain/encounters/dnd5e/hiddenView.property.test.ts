import fc from "fast-check";
import { expect, test } from "vitest";
import { resolveEncounterSettings } from "./settings.js";
import { getHpStatus, hpDisplayFor, HP_STATUS_LABEL, isVisibleTo } from "./view.js";

interface Row {
  id: number; hidden: boolean; inReserve: boolean; role: "pc" | "npc" | "creature";
  currentHp: number; maxHp: number;
}

const rowsArbitrary = fc.array(fc.record({
  hidden: fc.boolean(), inReserve: fc.boolean(), role: fc.constantFrom("pc", "npc", "creature"),
  currentHp: fc.integer({ min: 0, max: 400 }), maxHp: fc.integer({ min: 1, max: 400 }),
}), { minLength: 1, maxLength: 12 }).map((rows): Row[] => rows.map((row, id) => ({ ...row, id })));

/** What a player's board shows of a member: who is listed, and what each row says about HP. */
function playerView(rows: Row[], monsterHp: "exact" | "status" | "hidden", viewer: { userId: number; isGm: boolean }) {
  const settings = resolveEncounterSettings({ visibility: { monsterHp } });
  return rows.filter(row => isVisibleTo(viewer, row)).map(row => {
    const display = hpDisplayFor(viewer, row, settings);
    return { name: `Combatant ${row.id}`, hp: display === "exact" ? `${row.currentHp}/${row.maxHp}`
      : display === "status" ? HP_STATUS_LABEL[getHpStatus(row)] : "" };
  });
}

test("A player's view lists no hidden or parked combatant, and shows monster HP only as far as the table allows", () => {
  fc.assert(fc.property(rowsArbitrary, fc.constantFrom("exact", "status", "hidden"), (rows, monsterHp) => {
    const viewer = { userId: 2, isGm: false };
    // Each member's name is a marker unique to it, so a listed row says which member leaked.
    const view = playerView(rows, monsterHp, viewer);
    const shown = new Set(view.map(row => row.name));
    for (const row of rows) {
      expect(shown.has(`Combatant ${row.id}`), `member ${row.id}`).toBe(!row.hidden && !row.inReserve);
    }
    for (const row of rows) {
      const entry = view.find(item => item.name === `Combatant ${row.id}`);
      if (!entry || row.role === "pc" || monsterHp === "exact") continue;
      expect(entry.hp, `member ${row.id} HP`).not.toMatch(/\d/);
    }
    // The GM, by contrast, is shown everyone.
    expect(playerView(rows, monsterHp, { userId: 1, isGm: true })).toHaveLength(rows.length);
  }), { seed: 20261219, numRuns: 200 });
});
