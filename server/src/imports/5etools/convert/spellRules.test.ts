import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, test } from "vitest";
import { validateSpellCast } from "shared/domain/dnd5e/spellCast.js";
import { deriveSpellCast } from "./spell-cast.js";
import { effectOf, fixedCastEffect, SPELL_RULES, spellCastOf } from "./spellRules.js";

// The written rules against the pinned 5etools records themselves, so a row that no longer matches its spell fails. It
// needs the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const file = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data", "spells", "spells-xphb.json");
const cached = existsSync(file);

describe.skipIf(!cached)("SPELL_RULES", () => {
  type Record5e = { name: string; page: number; duration: { concentration?: true }[] } & Record<string, unknown>;
  const spells = new Map(!cached ? [] : (JSON.parse(readFileSync(file, "utf8")) as { spell: Record5e[] }).spell.map(spell => [spell.name, spell]));
  const failing = (wrong: (spell: Record5e, name: string) => boolean) =>
    Object.keys(SPELL_RULES).filter(name => { const spell = spells.get(name); return !spell || wrong(spell, name); });

  test("each correction still finds the steps it corrects", () => {
    expect(failing((spell, name) => {
      const { steps, ...rule } = SPELL_RULES[name];
      return steps !== undefined && !(spell.page === steps.page && isDeepStrictEqual(deriveSpellCast(spell, effectOf(rule) ?? null).steps, steps.from));
    })).toEqual([]);
  });

  test("every spell of the book has a valid cast", () => {
    expect(spells.size).toBe(391);
    expect([...spells.values()].filter(spell => !validateSpellCast(spellCastOf(spell)).ok).map(({ name }) => name)).toEqual([]);
  });

  test("a correction covers its spell, and none whose text prints another amount", () => {
    const aid = spells.get("Aid")!;
    const heals = (spell: Record<string, unknown>) => spellCastOf(spell).steps[0].results.some(({ kind }) => kind === "heal");
    expect(heals(aid)).toBe(true);
    expect(heals({ ...aid, entries: JSON.parse(JSON.stringify(aid.entries).replaceAll(/\b5\b/g, "7")) as unknown })).toBe(false);
  });

  test("the library's copy takes concentration where the spell does", () => {
    expect(failing((spell, name) => (SPELL_RULES[name].concentration ?? false) !== spell.duration.some(entry => entry.concentration === true)))
      .toEqual([]);
  });
});

test("a cast at a fixed level lasts as long as that level says", () => {
  expect(fixedCastEffect("Dominate Person")?.duration).toMatchObject({ kind: "minutes", count: 1 });
  expect(fixedCastEffect("Dominate Person", 8)?.duration).toMatchObject({ kind: "minutes", count: 480 });
  expect(fixedCastEffect("False Life")).toBeUndefined();
});
