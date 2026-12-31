import type { Dnd5eSource, RuleResolveResult, VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { expect, test } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { RuleRow } from "src/imports/5etools/convert/rules-converter.js";
import { import5eToolsRules } from "src/imports/5etools/5eToolsRulesImportService.js";
import { registerSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5ePool } from "../../../src/db.js";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const sourcesPath = "/api/dnd5e/sources";
const termsPath = "/api/dnd5e/vocabulary";
const damageTermsPath = `${termsPath}/damageType`;

test("signed-in players read both registries and only GMs can write to them", async () => {
  const http = createHttpAgent();
  const player = await createPlayer();
  await http.get(sourcesPath).expect(401);
  await http.get(termsPath).expect(401);
  const sources = (await asToken(http.get(sourcesPath), player.token).expect(200)).body.sources as Dnd5eSource[];
  const terms = (await asToken(http.get(termsPath), player.token).expect(200)).body.terms as VocabularyTerm[];
  expect(sources).toContainEqual(expect.objectContaining({ code: "XPHB", kind: "official", edition: "2024" }));
  expect(terms).toContainEqual(expect.objectContaining({ kind: "damageType", code: "fire", builtIn: true }));
  await asToken(http.post(sourcesPath), player.token).send({ code: "HB", name: "Homebrew" }).expect(403);
  await asToken(http.put(`${sourcesPath}/XPHB`), player.token).send({ name: "Changed" }).expect(403);
  await asToken(http.delete(`${sourcesPath}/XPHB`), player.token).expect(403);
  await asToken(http.post(`${damageTermsPath}/Sonic`), player.token).send({ label: "Sonic" }).expect(403);
  await asToken(http.put(`${damageTermsPath}/fire`), player.token).send({ label: "Changed" }).expect(403);
  await asToken(http.delete(`${damageTermsPath}/fire`), player.token).expect(403);
});

test("GMs can create, rename and delete unused sources and terms with case-insensitive codes", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const created = await asToken(http.post(sourcesPath), gm.token)
    .send({ code: "  HbOne ", name: " Homebrew Book ", edition: "2014" }).expect(201);
  expect(created.body.source).toMatchObject({ code: "HbOne", name: "Homebrew Book", kind: "homebrew", edition: "2014" });
  await asToken(http.post(sourcesPath), gm.token).send({ code: "HBONE", name: "Duplicate" }).expect(409);
  const renamed = await asToken(http.put(`${sourcesPath}/hbone`), gm.token)
    .send({ code: "HB2", name: "Volume Two", edition: null }).expect(200);
  expect(renamed.body.source).toMatchObject({ code: "HB2", name: "Volume Two", edition: null });
  await asToken(http.delete(`${sourcesPath}/HbOne`), gm.token).expect(404);
  await asToken(http.delete(`${sourcesPath}/hb2`), gm.token).expect(204);

  const term = await asToken(http.post(`${damageTermsPath}/%20Sonic%20`), gm.token)
    .send({ label: " Sonic ", position: 30 }).expect(201);
  expect(term.body.term).toEqual({ kind: "damageType", code: "Sonic", label: "Sonic", builtIn: false, position: 30 });
  await asToken(http.post(`${damageTermsPath}/sonic`), gm.token).send({ label: "Duplicate" }).expect(409);
  await asToken(http.post(`${termsPath}/condition/sonic`), gm.token).send({ label: "Sonic" }).expect(201);
  const updated = await asToken(http.put(`${damageTermsPath}/sonic`), gm.token)
    .send({ code: "Thunderous", label: "Thunderous" }).expect(200);
  expect(updated.body.term).toMatchObject({ code: "Thunderous", label: "Thunderous", position: 30 });
  await asToken(http.delete(`${damageTermsPath}/sonic`), gm.token).expect(404);
  await asToken(http.delete(`${damageTermsPath}/thunderous`), gm.token).expect(204);
  const remaining = (await asToken(http.get(termsPath), gm.token).expect(200)).body.terms as VocabularyTerm[];
  expect(remaining.filter(row => row.code.toLowerCase() === "sonic" || row.code === "Thunderous"))
    .toEqual([expect.objectContaining({ kind: "condition", code: "sonic" })]);
});

test("built-in terms and official sources retain their codes and cannot be deleted", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  await asToken(http.put(`${damageTermsPath}/fire`), gm.token).send({ code: "Fire", label: "Flame" }).expect(409);
  await asToken(http.delete(`${damageTermsPath}/fire`), gm.token).expect(409);
  await asToken(http.put(`${sourcesPath}/xphb`), gm.token).send({ code: "PHB2", name: "PHB 2" }).expect(409);
  await asToken(http.delete(`${sourcesPath}/XPHB`), gm.token).expect(409);
  const terms = (await asToken(http.get(termsPath), gm.token).expect(200)).body.terms as VocabularyTerm[];
  expect(terms).toContainEqual(expect.objectContaining({ code: "fire", label: "Fire", builtIn: true }));
  const sources = (await asToken(http.get(sourcesPath), gm.token).expect(200)).body.sources as Dnd5eSource[];
  expect(sources).toContainEqual(expect.objectContaining({ code: "XPHB", kind: "official" }));

  try {
    await asToken(http.put(`${damageTermsPath}/fire`), gm.token).send({ label: "Flame" }).expect(200);
    const relabelled = (await asToken(http.get(termsPath), gm.token).expect(200)).body.terms as VocabularyTerm[];
    expect(relabelled).toContainEqual(expect.objectContaining({ code: "fire", label: "Flame", builtIn: true }));
  } finally {
    await asToken(http.put(`${damageTermsPath}/fire`), gm.token).send({ label: "Fire" }).expect(200);
  }
});

test("an existing Compendium record blocks re-coding or deleting its source", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  await registerSource(dnd5ePool, "  BRINE ");
  await dnd5ePool.execute(
    `INSERT INTO dnd5e.spells (name, source, level, school, casting_time, casting_unit, range_text, duration, description, cast_rules)
     VALUES ('Brine Ward', 'brine', 0, 'abjuration', '1 action', 'action', 'Self', 'Instantaneous', 'A ward.', '{"steps":[]}')`,
  );
  const recode = await asToken(http.put(`${sourcesPath}/BRINE`), gm.token)
    .send({ code: "ASHES", name: "Ashes" }).expect(409);
  expect(recode.body).toMatchObject({ count: 1 });
  const deletion = await asToken(http.delete(`${sourcesPath}/Brine`), gm.token).expect(409);
  expect(deletion.body).toMatchObject({ count: 1 });
  const rename = await asToken(http.put(`${sourcesPath}/brine`), gm.token).send({ name: "Brine Book" }).expect(200);
  expect(rename.body.source).toMatchObject({ code: "BRINE", name: "Brine Book", kind: "homebrew" });
  await registerSource(dnd5ePool, "brine");
  const sources = (await asToken(http.get(sourcesPath), gm.token).expect(200)).body.sources as Dnd5eSource[];
  expect(sources.filter(source => source.code.toLowerCase() === "brine"))
    .toEqual([expect.objectContaining({ code: "BRINE", name: "Brine Book", kind: "homebrew" })]);
});

test("a custom damage type referenced by an existing entity cannot be deleted", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  await asToken(http.post(`${damageTermsPath}/sonic`), gm.token).send({ label: "Sonic" }).expect(201);
  const [entity] = await dnd5ePool.execute<ResultSetHeader>("INSERT INTO core.entities (name) VALUES ('Echo')");
  await dnd5ePool.execute("INSERT INTO dnd5e.entities (id, ability_scores) VALUES (?, JSON_OBJECT())", [entity.insertId]);
  await dnd5ePool.execute("INSERT INTO dnd5e.entity_resistances (entity_id, damage_type) VALUES (?, 'sonic')", [entity.insertId]);

  const deletion = await asToken(http.delete(`${damageTermsPath}/sonic`), gm.token).expect(409);
  expect(deletion.body).toMatchObject({ count: 1 });
  const terms = (await asToken(http.get(termsPath), gm.token).expect(200)).body.terms as VocabularyTerm[];
  expect(terms).toContainEqual(expect.objectContaining({ code: "sonic", builtIn: false }));
});

test("a source or term used only by soft-deleted records can be deleted", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  await registerSource(dnd5ePool, "GHOSTBOOK");
  await dnd5ePool.execute(
    `INSERT INTO dnd5e.spells (name, source, level, school, casting_time, casting_unit, range_text, duration, description, cast_rules, deleted_at)
     VALUES ('Ghost Ward', 'GHOSTBOOK', 0, 'abjuration', '1 action', 'action', 'Self', 'Instantaneous', 'A ward.', '{"steps":[]}', NOW())`,
  );
  await asToken(http.post(`${damageTermsPath}/spectral`), gm.token).send({ label: "Spectral" }).expect(201);
  const [entity] = await dnd5ePool.execute<ResultSetHeader>("INSERT INTO core.entities (name) VALUES ('Wisp')");
  await dnd5ePool.execute(
    "INSERT INTO dnd5e.entities (id, ability_scores, deleted_at) VALUES (?, JSON_OBJECT(), NOW())", [entity.insertId],
  );
  await dnd5ePool.execute("INSERT INTO dnd5e.entity_resistances (entity_id, damage_type) VALUES (?, 'spectral')", [entity.insertId]);

  await asToken(http.delete(`${damageTermsPath}/spectral`), gm.token).expect(204);
  await asToken(http.delete(`${sourcesPath}/GHOSTBOOK`), gm.token).expect(204);
  const sources = (await asToken(http.get(sourcesPath), gm.token).expect(200)).body.sources as Dnd5eSource[];
  expect(sources.map(source => source.code)).not.toContain("GHOSTBOOK");
});

test("the source list counts live records on each source", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  await registerSource(dnd5ePool, "TALLYBOOK");
  const insertSpell = (name: string, deleted: boolean) => dnd5ePool.execute(
    `INSERT INTO dnd5e.spells (name, source, level, school, casting_time, casting_unit, range_text, duration, description, cast_rules, deleted_at)
     VALUES (?, 'tallybook', 0, 'abjuration', '1 action', 'action', 'Self', 'Instantaneous', 'A ward.', '{"steps":[]}', ${deleted ? "NOW()" : "NULL"})`,
    [name],
  );
  await insertSpell("Tally One", false);
  await insertSpell("Tally Two", false);
  await insertSpell("Tally Gone", true);
  const sources = (await asToken(http.get(sourcesPath), gm.token).expect(200)).body.sources as Dnd5eSource[];
  expect(sources.find(source => source.code === "TALLYBOOK")?.recordCount).toBe(2);
  expect(sources.find(source => source.code === "XPHB")?.recordCount).toEqual(expect.any(Number));
});

const glossaryRule = (name: string, source: string, more: Partial<RuleRow> = {}): RuleRow =>
  ({ kind: "action", name, source, detail: null, page: null, body: `${name} in ${source}.`, ...more });

const storedRules = async () => {
  const [rows] = await dnd5ePool.query<RowDataPacket[]>(
    "SELECT kind, name, source, detail, page, body, import_revision FROM dnd5e.rules_glossary ORDER BY kind, name, source");
  return rows.map(row => ({ ...row }));
};

test("a rules import holds exactly the rules of its books, once, and fails as a whole", async () => {
  await dnd5ePool.query("DELETE FROM dnd5e.rules_glossary");
  const dodge = glossaryRule("Dodge", "XPHB", { detail: "1 action", page: 366 });
  const first = [dodge, glossaryRule("Prone", "XPHB", { kind: "condition" }), glossaryRule("Dodge", "PHB")];
  expect(await import5eToolsRules(first, "r1")).toEqual({ inserted: 3, updated: 0, unchanged: 0, removed: 0 });
  expect(await import5eToolsRules(first, "r1")).toEqual({ inserted: 0, updated: 0, unchanged: 3, removed: 0 });

  // One book: its rules follow the new list, the other book's stay as they are.
  const second = [{ ...dodge, page: 367 }, glossaryRule("Help", "XPHB")];
  expect(await import5eToolsRules(second, "r2")).toEqual({ inserted: 1, updated: 1, unchanged: 0, removed: 1 });
  const after = await storedRules();
  expect(after).toEqual([
    { ...glossaryRule("Dodge", "PHB"), import_revision: "r1" },
    { ...dodge, page: 367, import_revision: "r2" },
    { ...glossaryRule("Help", "XPHB"), import_revision: "r2" },
  ]);

  // A row the table refuses undoes the ones written before it.
  for (const bad of [{ ...dodge, page: 1 }, glossaryRule("Fly", "XPHB", { kind: "spell" as RuleRow["kind"] })]) {
    await expect(import5eToolsRules([...second, glossaryRule("Hide", "XPHB"), bad], "r3")).rejects.toThrow();
    expect(await storedRules()).toEqual(after);
  }
});

test("a signed-in reader resolves rule mentions in order: the named book, else the 2024 one, else the only one", async () => {
  const http = createHttpAgent();
  const player = await createPlayer();
  const path = "/api/dnd5e/rules/resolve";
  await dnd5ePool.query("DELETE FROM dnd5e.rules_glossary");
  await import5eToolsRules([
    glossaryRule("Dodge", "PHB"), glossaryRule("Dodge", "XPHB", { detail: "1 action", page: 366 }), glossaryRule("Overrun", "DMG"),
    glossaryRule("Cone [Area of Effect]", "XPHB", { kind: "term" }),
  ], "r1");
  await http.post(path).send({ refs: [] }).expect(401);

  const ask = async (refs: unknown) => (await asToken(http.post(path), player.token).send({ refs }).expect(200)).body as RuleResolveResult;
  const { results } = await ask([
    { kind: "action", name: " dodge " }, { kind: "action", name: "Dodge", source: "phb" }, { kind: "action", name: "Dodge", source: "MM" },
    { kind: "action", name: "Overrun" }, { kind: "skill", name: "Dodge" }, { kind: "term", name: "Cone [Area of Effect]", source: "XPHB" },
  ]);
  expect(results.map(({ rule }) => rule && `${rule.kind} ${rule.name}|${rule.source}`))
    .toEqual(["action Dodge|XPHB", "action Dodge|PHB", null, "action Overrun|DMG", null, "term Cone [Area of Effect]|XPHB"]);
  expect(results[0]).toEqual({
    ref: { kind: "action", name: "dodge" },
    rule: { kind: "action", name: "Dodge", source: "XPHB", detail: "1 action", page: 366, body: "Dodge in XPHB." },
  });
  expect(await ask([])).toEqual({ results: [] });

  for (const refs of [undefined, "Dodge", [{ kind: "spell", name: "Dodge" }], [{ kind: "action", name: "" }],
    [{ kind: "action", name: "x".repeat(65) }], Array.from({ length: 101 }, () => ({ kind: "action", name: "Dodge" }))]) {
    await asToken(http.post(path), player.token).send({ refs }).expect(400);
  }
});
