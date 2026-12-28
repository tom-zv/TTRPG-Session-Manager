import type { RowDataPacket } from "mysql2/promise";
import { describe, expect, test, vi } from "vitest";
import type { Dnd5eSource } from "shared/DTO/dnd5eLibrary/types.js";
import type { ItemOfficialResult } from "shared/domain/dnd5e/item.js";
import { registerOfficialSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5ePool } from "src/db.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { itemSources } from "../../fixtures/5eToolsItems.js";
import { createCompendium } from "../../support/compendium.js";

type Compendium = Awaited<ReturnType<typeof createCompendium>>;
type Options = { mode?: "insert" | "upsert" | "skip"; revision?: string };

// No create script or other test names this book.
const BOOK = "ASHTIDE";

const names = ["Ash Crab", "Ash Eel"];
const creatures = {
  table: "dnd5e.entities",
  run: (options: Options = {}, source = BOOK, only = names) =>
    import5eToolsEntities(only.map(name => ({ name, source, page: 4 })), { revision: "r1", continueOnError: true, ...options }),
  /** Its hit points do not fit their column. */
  runWithBroken: (source: string) => import5eToolsEntities(
    [{ name: "Ash Whale", source, hp: { average: 1e12 } }], { revision: "r1", continueOnError: true }),
  edit: async ({ send }: Compendium, id: number) => {
    await send("put", `/entities/${id}`, { data: { hp: 55, source: BOOK } }).expect(200);
  },
};

const plan = (source: string, only = names) => buildItemImportPlan(itemSources({
  items: only.map(name => ({ name, source, page: 4, rarity: "rare", wondrous: true, entries: ["It smoulders."] })), groups: [], bases: [], variants: [],
}));
const items = {
  table: "dnd5e.items",
  run: (options: Options = {}, source = BOOK, only = names) =>
    import5eToolsItems(plan(source, only), { revision: "r1", continueOnError: true, ...options }),
  runWithBroken: (source: string) => {
    const broken = plan(source);
    // The relations are written after the item, and their quantity is unsigned.
    broken.records[0].relations = [{ relation: "pack_content", position: 0, memberRef: "ash|hb", quantity: -1 }];
    return import5eToolsItems({ ...broken, records: broken.records.slice(0, 1) }, { revision: "r1", continueOnError: true });
  },
  edit: async ({ send }: Compendium, id: number) => {
    const { official } = (await send("get", `/items/${id}/official`).expect(200)).body as ItemOfficialResult;
    await send("put", `/items/${id}`, { ...official, rarity: "legendary" }).expect(200);
  },
};
const kinds = { creatures, items };
type Kind = keyof typeof kinds;
const KINDS = ["creatures", "items"] as const;

const recordsOf = async (kind: Kind) => {
  const [rows] = await dnd5ePool.query<RowDataPacket[]>(`SELECT * FROM ${kinds[kind].table} ORDER BY id`);
  return rows.map(row => ({ ...row }) as RowDataPacket);
};
const listed = async ({ send }: Compendium, code = BOOK) =>
  ((await send("get", "/sources").expect(200)).body as { sources: Dnd5eSource[] }).sources.filter(source => source.code.toLowerCase() === code.toLowerCase());
const official = (recordCount: number) => [expect.objectContaining({ code: BOOK, name: BOOK, kind: "official", edition: null, recordCount })];

describe.each([["creatures", "items"], ["items", "creatures"]] as const)("a new book that brings %s and then %s", (first, second) => {
  test("is one official source from the first import on, also after an edit and a repeat of either", async () => {
    const app = await createCompendium();
    expect(await listed(app)).toEqual([]);
    expect(await kinds[first].run()).toMatchObject({ inserted: 2, failed: 0 });
    expect(await listed(app)).toEqual(official(2));

    await kinds[first].edit(app, (await recordsOf(first))[0].id as number);
    expect(await listed(app)).toEqual(official(2));

    expect(await kinds[second].run()).toMatchObject({ inserted: 2, failed: 0 });
    await kinds[second].edit(app, (await recordsOf(second))[0].id as number);
    for (const kind of [second, first]) {
      expect(await kinds[kind].run()).toMatchObject({ inserted: 0, updated: 0, unchanged: 1, skipped: 1, failed: 0 });
      expect(await listed(app)).toEqual(official(4));
    }
  });
});

describe.each(KINDS)("the book of imported %s", kind => {
  const { run, runWithBroken, edit } = kinds[kind];

  test("is registered by a repeat of an import that left it out, which changes no record", async () => {
    const app = await createCompendium();
    await run();
    const before = await recordsOf(kind);
    await dnd5ePool.query("DELETE FROM dnd5e.sources WHERE code = ?", [BOOK]);
    expect(await run()).toMatchObject({ updated: 0, unchanged: 2 });
    expect(await listed(app)).toEqual(official(2));
    expect(await recordsOf(kind)).toEqual(before);
  });

  test("becomes official when an earlier edit registered it as homebrew, and keeps its given name and edition", async () => {
    const app = await createCompendium();
    await run();
    await dnd5ePool.query("DELETE FROM dnd5e.sources WHERE code = ?", [BOOK]);
    await edit(app, (await recordsOf(kind))[0].id as number);
    expect(await listed(app)).toEqual([expect.objectContaining({ kind: "homebrew" })]);
    await app.send("put", `/sources/${BOOK}`, { name: "Ash and Tide", edition: "2014" }).expect(200);

    // Only the edited record, which the import leaves alone. Lower case is the same book.
    expect(await run({}, BOOK.toLowerCase(), names.slice(0, 1))).toMatchObject({ total: 1, failed: 0, skipped: 1 });
    expect(await listed(app)).toEqual([
      expect.objectContaining({ code: BOOK, name: "Ash and Tide", kind: "official", edition: "2014", recordCount: 2 }),
    ]);
  });

  test("is not registered by a record that fails or that the mode leaves alone", async () => {
    const app = await createCompendium();
    expect(await runWithBroken(BOOK)).toMatchObject({ inserted: 0, failed: 1 });
    expect(await recordsOf(kind)).toEqual([]);
    expect(await listed(app)).toEqual([]);

    await run();
    await dnd5ePool.query("DELETE FROM dnd5e.sources WHERE code = ?", [BOOK]);
    expect(await run({ mode: "insert" })).toMatchObject({ inserted: 0, failed: 2 });
    expect(await run({ mode: "skip" })).toMatchObject({ skipped: 2, failed: 0 });
    expect(await listed(app)).toEqual([]);

    await dnd5ePool.query(`UPDATE ${kinds[kind].table} SET deleted_at = NOW()`);
    for (const mode of ["insert", "skip"] as const) expect(await run({ mode, revision: "r2" })).toMatchObject({ inserted: 0, updated: 0, unchanged: 0 });
    expect(await listed(app)).toEqual([]);
  });

  test("takes its record back out when it cannot be registered", async () => {
    // A code the source routes cannot address.
    expect(await run({}, "..")).toMatchObject({ inserted: 0, failed: 2 });
    expect(await recordsOf(kind)).toEqual([]);
  });

  test("stays homebrew when the file names the app's own homebrew source", async () => {
    const app = await createCompendium();
    expect(await run({}, "Homebrew")).toMatchObject({ inserted: 2, failed: 0 });
    expect(await listed(app, "homebrew")).toEqual([expect.objectContaining({ code: "homebrew", kind: "homebrew", recordCount: 2 })]);
  });
});

test("a group duplicated into a book waits for its members before it holds the book, so an import of a member goes on", async () => {
  const app = await createCompendium();
  await import5eToolsItems(buildItemImportPlan(itemSources({
    items: names.map(name => ({ name, source: BOOK, rarity: "rare", wondrous: true, entries: ["It smoulders."] })),
    groups: [{ name: "Ash Catch", source: BOOK, rarity: "rare", items: names.map(name => `${name}|${BOOK}`) }], bases: [], variants: [],
  })), { revision: "r1" });
  const stored = await recordsOf("items");
  const [member, group] = [stored.find(row => row.name === names[0]), stored.find(row => row.kind === "group")];

  const importer = await dnd5ePool.getConnection();
  try {
    await importer.beginTransaction();
    await importer.query("SELECT id FROM dnd5e.items WHERE id = ? FOR UPDATE", [member?.id]);
    const duplicate = app.send("post", `/items/${group?.id}/duplicate`, { source: BOOK }).then(response => response.status);
    await vi.waitFor(async () => {
      const [waits] = await dnd5ePool.query<RowDataPacket[]>("SELECT 1 FROM performance_schema.data_lock_waits");
      expect(waits).not.toHaveLength(0);
    }, { timeout: 5000, interval: 20 });
    await registerOfficialSource(importer, BOOK);
    await importer.commit();
    expect(await duplicate).toBe(201);
  } finally {
    await importer.rollback();
    importer.release();
  }
});
