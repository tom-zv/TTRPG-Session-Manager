import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, test } from "vitest";
import { isHitChange, isSpellAttackBonus, validStatChanges, type HitAmount } from "shared/domain/dnd5e/statChange.js";
import { buildItemImportPlan, type ItemImportRecord } from "./item-converter.js";
import { itemMaximums, itemRolls } from "./itemRolls.js";
import { itemHits, itemHitTexts } from "./itemHits.js";
import { createSourceFilter } from "./source-filter.js";

const plain = [...itemHits].map(([key, rows]) => ({ key, rows: rows.map(({ requires: _, fixed: _fixed, ...row }) => row) }));
const texts = Object.values(itemHitTexts).flat();

test("every row is valid, and an item has rows or a reason for none", () => {
  expect(plain.filter(({ rows }) => !rows.length || rows.some(row => !validStatChanges([row]))).map(({ key }) => key)).toEqual([]);
  expect(texts.filter((key, index) => itemHits.has(key) || texts.indexOf(key) !== index)).toEqual([]);
});

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)), "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

// Against the pinned 5etools records, as the import keeps them by default. Skipped without the importer's cache.
describe.skipIf(!existsSync(join(data, "items.json")))("against the text of the items", () => {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  let plan: ItemImportRecord[] | undefined;
  /** What a family makes has the family's rows, and a group only lists its members. */
  const records = () => all().filter(({ upstreamKind }) => upstreamKind !== "specific" && upstreamKind !== "group");
  const imported = (includeReprinted = false) => buildItemImportPlan(
    { items: read("items.json"), base: read("items-base.json"), variants: read("magicvariants.json") } as Parameters<typeof buildItemImportPlan>[0],
    { filter: createSourceFilter(includeReprinted ? { includeReprinted, exclude: [] } : {}) },
  ).records;
  const all = () => plan ??= imported();
  const textOf = ({ details }: ItemImportRecord) => (details.description ?? "").replace(/\{@\w+ ([^}|]*)[^}]*\}/g, "$1");
  const byKey = () => new Map(records().map(record => [record.importKey, record]));

  test("the reviewed saves, checks, DCs, initiatives and Hit Point maximums survive the import once", () => {
    const known = new Map(imported(true).map(record => [record.importKey, record]));
    for (const [key, rows] of [...itemRolls, ...itemMaximums]) {
      const effects = known.get(key)?.details.effects ?? [];
      for (const row of rows) {
        const matches = effects.filter(effect => {
          const held = { ...effect };
          delete held.wielder;
          return isDeepStrictEqual(held, row);
        });
        expect([key, matches.length]).toEqual([key, 1]);
      }
    }
  });

  test("each key is a real item", () => {
    const known = byKey();
    expect([...itemHits.keys(), ...texts].filter(key => !known.has(key))).toEqual([]);
  });

  test("the import gives each item its rows, and a weapon of a family those of the family", () => {
    const known = byKey();
    expect([...itemHits].filter(([key, rows]) => !rows.every(row => known.get(key)!.details.effects?.some(effect => {
      const held = { ...effect };
      delete held.wielder;
      return isDeepStrictEqual(held, row);
    }))).map(([key]) => key)).toEqual([]);
    const sword = all().find(({ name, upstreamKind }) => upstreamKind === "specific" && name === "Flame Tongue Longsword")!;
    expect(sword.details.effects).toEqual(itemHits.get("family:flame tongue|xdmg"));
  });

  test("only the weapons of one dragon have one type for each copy, in every weapon they are made of", () => {
    const marked = all().filter(({ details }) => details.effects?.some(({ fixed }) => fixed)).map(({ importKey }) => importKey.replace(/^(family|specific):([^>]*).*/, "$2"));
    expect([...new Set(marked)].sort()).toEqual(["ascendant dragon's wrath weapon|ftd", "dragon wing bow|ftd", "stirring dragon's wrath weapon|ftd", "wakened dragon's wrath weapon|ftd"]);
    expect(marked.length).toBeGreaterThan(8);
  });

  test("each sentence about more damage or a bonus to these rolls has its answer", () => {
    const answered = new Set([...itemHits.keys(), ...texts]);
    expect(records().filter(record => {
      const hits = (record.details.effects ?? []).filter(isHitChange);
      return !answered.has(record.importKey) && textOf(record).split(/(?<=[.!?])\s+|\n+/).some(sentence => /\b(extra|additional)\b[^.\n]*\bdamage\b/i.test(sentence)
        || /\bbonus (to|on) [^.\n]*\b((attack|damage) rolls?|spell attack)\b/i.test(sentence) && !/ranged attack rolls? (?:against|while)/i.test(sentence)
          && !hits.some(row => isSpellAttackBonus(row) === /\bspell attack/i.test(sentence)));
    }).map(({ importKey }) => importKey)).toEqual([]);
  });

  /** Parts of a sum that the text names whole, and the die of the weapon itself. */
  const WORKED_OUT: Record<string, string> = {
    "named:ashbringer|wow": "3d10", "named:ashbringer (true state)|wow": "3d10", "named:corrupted ashbringer|wow": "3d10",
    "named:whelm|xdmg": "4d8", "named:thunderous greatclub|xdmg": "3d8", "named:mace of smiting|xdmg": "+3",
    "named:spear of backbiting|tftyp": "one extra die", "named:javelin of backbiting|tftyp": "one extra die", "family:stygian spear|coa": "one extra die",
    "named:dragontooth dagger|rot": "2d6", "named:stirring dragon-touched focus|ftd": "roll a d6", "named:wakened dragon-touched focus|ftd": "roll a d6", "named:ascendant dragon-touched focus|ftd": "roll a d6",
  };
  const written = (amount: HitAmount): RegExp | undefined => typeof amount === "number" ? new RegExp(`(?<![\\dd])${amount}(?![\\dd])`)
    : "count" in amount ? new RegExp(`\\b${amount.count}d${amount.sides}\\b`) : undefined;

  test("the numbers and damage types of the rows stand in the text", () => {
    const known = byKey();
    expect(plain.flatMap(({ key, rows }) => {
      const text = textOf(known.get(key)!), sum = WORKED_OUT[key];
      if (sum && !text.includes(sum)) return [`${key}: ${sum}`];
      return rows.flatMap(({ amount, type, types, only }) => [
        ...!sum && written(amount)?.test(text) === false ? [`${key}: ${JSON.stringify(amount)}`] : [],
        ...[type, ...types ?? [], ...only?.types ?? []].filter(name => name && !text.toLowerCase().includes(name)).map(name => `${key}: ${name}`),
      ]);
    // Their dragon decides the type, and the text has no list.
    }).filter(issue => !/dragon's wrath weapon/.test(issue))).toEqual([]);
  });

  test("no bonus that the import reads from its field is here again", () => {
    const known = byKey();
    expect(plain.filter(({ key, rows }) => known.get(key)!.details.effects?.some(row => isHitChange(row) && !isSpellAttackBonus(row))
      && rows.some(({ amount, only, when }) => typeof amount === "number" && only?.with?.includes("this") && !when)).map(({ key }) => key)).toEqual([]);
    expect(plain.filter(({ key, rows }) => known.get(key)!.details.effects?.some(row => isHitChange(row) && isSpellAttackBonus(row)) && rows.some(({ to }) => to === "attack")).map(({ key }) => key)).toEqual([]);
  });
});
