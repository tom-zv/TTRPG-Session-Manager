import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import type { PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { Spell, SpellInput } from "shared/domain/dnd5e/spell.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { initialPcBuild, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { corePool, dnd5ePool } from "../../../src/db.js";
import { findAssignablePcOption, readPcCatalogOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildPcCatalogImportPlan, type PcCatalogInputs } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { pcCatalogFixtures } from "../../fixtures/5eToolsPcCatalog.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const serverDir = fileURLToPath(new URL("../../../", import.meta.url));
// Every integration run builds the server first. The compiled CLI starts in a third of the time tsx takes to load the source.
const importCli = path.join(serverDir, "dist/server/src/scripts/import-5etools.js");
const emptyContent = JSON.stringify({ sections: [], metadata: {}, choices: [] });

interface OptionRow extends RowDataPacket {
  id: number;
  name: string;
  import_key: string | null;
  import_revision: string | null;
  level: number | null;
  is_hidden: 0 | 1;
}

interface RelationRow extends RowDataPacket {
  position: number;
  relation: string;
  target_key: string | null;
  target_id: number | null;
}

async function cli(args: string[] = [], fixtures = pcCatalogFixtures()) {
  return runCli(["--sources", "XPHB", ...args], {
    ...fixtures, classFiles: [{ file: "fighter.json", data: fixtures.fighter }, { file: "warlock.json", data: fixtures.warlock }],
  });
}

async function runCli(args: string[], fixtures: PcCatalogInputs, lookups: Record<string, unknown> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pc-catalog-"));
  try {
    await mkdir(path.join(dir, "class"));
    if (Object.keys(lookups).length) await mkdir(path.join(dir, "spells"));
    const files = {
      "class/index.json": Object.fromEntries(fixtures.classFiles.map(({ file }) => [path.basename(file, ".json"), file])),
      ...Object.fromEntries(fixtures.classFiles.map(({ file, data }) => [`class/${file}`, data])),
      "races.json": fixtures.races,
      "backgrounds.json": fixtures.backgrounds,
      "feats.json": fixtures.feats,
      "optionalfeatures.json": fixtures.optionalFeatures,
      ...lookups,
    };
    await Promise.all(Object.entries(files).map(([file, data]) => writeFile(path.join(dir, file), JSON.stringify(data))));
    const { stdout } = await promisify(execFile)(process.execPath, [
      importCli, "--only", "pc-catalog", "--data-dir", dir, ...args,
    ], { cwd: serverDir, env: process.env });
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function options() {
  const [rows] = await dnd5ePool.execute<OptionRow[]>(
    "SELECT id, name, import_key, import_revision, level, is_hidden FROM dnd5e.pc_catalog_options ORDER BY id",
  );
  return rows;
}

async function option(key: string) {
  const row = (await options()).find(row => row.import_key === key);
  if (!row) throw new Error(`Missing option ${key}`);
  return row;
}

async function links(id: number) {
  const [rows] = await dnd5ePool.execute<RelationRow[]>(
    "SELECT position, relation, target_key, target_id FROM dnd5e.pc_catalog_relations WHERE option_id = ? ORDER BY position",
    [id],
  );
  return rows;
}

async function homebrew(name: string, campaignId: number | null, content = emptyContent) {
  const [result] = await dnd5ePool.execute<ResultSetHeader>(
    "INSERT INTO dnd5e.pc_catalog_options (kind, name, families, search_text, content, availability) VALUES ('feat', ?, '[]', '', ?, ?)",
    [name, content, campaignId === null ? "all" : "listed"],
  );
  if (campaignId !== null) {
    await dnd5ePool.execute(
      "INSERT INTO dnd5e.pc_catalog_campaigns (option_id, campaign_id, is_hidden) VALUES (?, ?, 0)", [result.insertId, campaignId],
    );
  }
  return result.insertId;
}

async function campaigns() {
  const { user: gm } = await createGm();
  const { user: member } = await createPlayer();
  const home = await createCampaign(gm, { members: [member] });
  const away = await createCampaign(gm);
  return { home, away };
}

describe("PC catalog import CLI", () => {
  test("moves text references to left-out records only when the lookup files are there, with the same revision", async () => {
    const fixtures = pcCatalogFixtures();
    fixtures.feats.feat[2].entries = ["Carry an {@item ink pen|phb} and know {@spell branding smite}."];
    const inputs = { ...fixtures, classFiles: [{ file: "fighter.json", data: fixtures.fighter }, { file: "warlock.json", data: fixtures.warlock }] };
    const reprint = (name: string, uid: string) => ({ name, source: "PHB", reprintedAs: [uid] });
    const lookups = {
      "items.json": { item: [reprint("Ink Pen", "Ink Pen|XPHB"), { name: "Ink Pen", source: "XPHB" }] },
      "items-base.json": { baseitem: [] },
      "magicvariants.json": { magicvariant: [] },
      "spells/index.json": { PHB: "spells-phb.json", XPHB: "spells-xphb.json" },
      "spells/spells-phb.json": { spell: [reprint("Branding Smite", "Shining Smite|XPHB")] },
      "spells/spells-xphb.json": { spell: [{ name: "Shining Smite", source: "XPHB" }] },
    };
    const stored = async () => ({
      text: (await readPcCatalogOption({ optionId: (await option("feat:alert|xphb")).id, campaignId: null, includeHidden: true }))?.sections[0]?.text,
      revision: (await option("feat:alert|xphb")).import_revision,
    });

    // A folder with the item files the choices need, but no variants and no spells, keeps the printed tags.
    await runCli(["--sources", "XPHB"], inputs, { "items.json": lookups["items.json"], "items-base.json": lookups["items-base.json"] });
    const printed = await stored();
    expect(printed.text).toBe("Carry an {@item ink pen|phb} and know {@spell branding smite}.");

    expect(await runCli(["--sources", "XPHB"], inputs, lookups)).toContain("Inserted: 0; updated: 1;");
    const moved = await stored();
    expect(moved.text).toBe("Carry an {@item Ink Pen|XPHB|ink pen} and know {@spell Shining Smite|XPHB|branding smite}.");
    expect(moved.revision).toBe(printed.revision);
    expect(await runCli(["--sources", "XPHB"], inputs, lookups)).toContain("Inserted: 0; updated: 0;");
  }, 60_000);

  test("a folder without psionics.json imports the Mystic without its picks; with it, a missing vocabulary term is named and the options still arrive", async () => {
    const source = "UATheMysticClass";
    const inputs = {
      classFiles: [{ file: "mystic.json", data: { class: [{ name: "Mystic", source, hd: { number: 1, faces: 8 }, classTableGroups: [{
        colLabels: ["{@filter Talents Known|psionics|type=T}", "{@filter Disciplines Known|psionics|type=D}"], rows: Array.from({ length: 20 }, () => [1, 1]),
      }] }] } }],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    };
    const file = { "psionics.json": { psionic: [
      { name: "Blade Meld", source, type: "T", entries: ["Meld."] }, { name: "Celerity", source, type: "D", order: "Immortal", entries: ["Run."] },
    ] } };
    const imported = async () => (await options()).map(row => row.import_key);
    const asks = async () => (await readPcCatalogOption({ optionId: (await option("class:mystic|uathemysticclass")).id, campaignId: null, includeHidden: true }))?.choices.map(choice => choice.key);

    const without = await runCli(["--verbose"], inputs);
    expect(without).toContain("class:mystic|uathemysticclass: The input has no psionics.json");
    expect(without).not.toContain("vocabulary term");
    expect(await imported()).toEqual(["class:mystic|uathemysticclass"]);
    expect(await asks()).toEqual([]);

    // A database from before the two families had terms.
    await dnd5ePool.execute("DELETE FROM dnd5e.vocabulary_terms WHERE kind = 'featureFamily' AND code IN ('PSI:T', 'PSI:D')");
    const untermed = await runCli([], inputs, file);
    expect(untermed).toContain("Option families without a vocabulary term: PSI:D, PSI:T.");
    expect(untermed).toContain("server/db/dnd5e/10_vocabulary.sql");
    expect(untermed).toContain("failed: 0.");
    expect(await imported()).toEqual(["class:mystic|uathemysticclass", "optionalFeature:blade meld|uathemysticclass", "optionalFeature:celerity|uathemysticclass"]);
    expect(await asks()).toEqual(["optionalfeatureProgression-1-1", "optionalfeatureProgression-2-1"]);

    await dnd5ePool.execute(`INSERT IGNORE INTO dnd5e.vocabulary_terms (kind, code, label, built_in, position) VALUES
      ('featureFamily', 'PSI:T', 'Psionic Talent', 1, 20), ('featureFamily', 'PSI:D', 'Psionic Discipline', 1, 21)`);
    const again = await runCli([], inputs, file);
    expect(again).not.toContain("vocabulary term");
    expect(again).toContain("Inserted: 0; updated: 0; unchanged: 3;");
  });

  test("default player searches show only modern core options and exclude the Swords bard's PHB styles until included", async () => {
    const books = ["PHB", "XPHB"];
    const styles = ["Dueling", "Two-Weapon Fighting"];
    const bard = {
      class: [{ name: "Bard", source: "XPHB", hd: { number: 1, faces: 8 } }],
      subclass: [{
        name: "College of Swords", shortName: "Swords", className: "Bard", classSource: "XPHB", source: "XGE",
        optionalfeatureProgression: [{ name: "Fighting Style", featureType: ["FS:B"], progression: { 3: 1 } }],
        subclassFeatures: ["Fighting Style|Bard|PHB|Swords|XGE|3|XGE"],
      }],
      subclassFeature: [{
        name: "Fighting Style", className: "Bard", classSource: "PHB", subclassShortName: "Swords",
        subclassSource: "XGE", source: "XGE", level: 3, entries: [
          "Choose a fighting style.",
          { type: "options", count: 1, entries: styles.map(name => ({ type: "refOptionalfeature", optionalfeature: name + "|PHB" })) },
        ],
      }],
    };
    const fixtures = {
      classFiles: [
        { file: "wizard.json", data: { class: books.map(source => ({ name: "Wizard", source, hd: { number: 1, faces: 6 } })) } },
        { file: "bard.json", data: bard },
      ],
      races: { race: [] },
      backgrounds: { background: [] },
      feats: { feat: books.map(source => ({ name: "Alert", source, entries: ["Stay alert."] })) },
      optionalFeatures: { optionalfeature: styles.map(name => ({ name, source: "PHB", featureType: ["FS:B"], entries: [name] })) },
    };
    const http = createHttpAgent();
    const gm = await createGm();
    const player = await createPlayer();
    const { id: campaignId } = await createCampaign(gm.user, { members: [player.user] });
    const search = async (q: string) => {
      const response = await asToken(http.get("/api/dnd5e/pc-options").query({ campaignId, q, match: "name" }), player.token).expect(200);
      return (response.body as PcCatalogPage).rows;
    };

    await runCli([], fixtures);
    for (const name of ["Wizard", "Alert"]) expect(await search(name)).toMatchObject([{ name, source: "XPHB" }]);
    expect(await search("College of Swords")).toMatchObject([{ source: "XGE" }]);
    for (const name of styles) expect(await search(name)).toEqual([]);
    expect((await options()).filter(row => row.import_key?.endsWith("|phb"))).toEqual([]);
    const feature = await option("subclassFeature:fighting style|bard|phb|swords|xge|3|xge");
    const targets = async () => (await links(feature.id)).filter(link => link.target_key?.startsWith("optionalFeature:"));
    expect((await targets()).map(link => link.target_id)).toEqual([null, null]);

    await runCli(["--include-sources", "PHB"], fixtures);
    for (const name of ["Wizard", "Alert"]) expect((await search(name)).map(row => row.source).sort()).toEqual(books);
    const ids: number[] = [];
    for (const name of styles) {
      const [style] = await search(name);
      expect(style).toMatchObject({ name, source: "PHB" });
      expect(await findAssignablePcOption({ optionId: style.id, campaignId })).toMatchObject({ name });
      ids.push(style.id);
    }
    expect((await targets()).map(link => link.target_id)).toEqual(ids);
  }, 30_000);

  test("dry-run plans every class file without writing and reruns preserve IDs and local visibility", async () => {
    const dry = await cli(["--dry-run"]);
    expect(dry).toContain("Planned rows: 19");
    expect(dry).toContain("unresolved: 2");
    expect(await options()).toEqual([]);
    const revision = /Source revision: input hash (\w{64})/.exec(dry)?.[1];
    expect(revision).toHaveLength(64);
    expect(await cli()).toContain("Inserted: 19; updated: 0;");
    const imported = await options();
    expect(imported.every(row => row.import_revision === revision)).toBe(true);
    const alert = await option("feat:alert|xphb");
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id = ?", [alert.id]);
    const localChoice = { kind: "manual", key: "signal", label: "Warning signal", text: "Describe your warning signal." };
    const handMade = await homebrew("Alert", null, JSON.stringify({ sections: [], metadata: {}, choices: [localChoice] }));

    const changed = pcCatalogFixtures();
    changed.feats.feat[2].entries = ["React to danger immediately."];
    const kept = await cli(["--mode", "skip"], changed);
    expect(kept).toContain("skipped: 19; failed: 0.");
    expect((await option("feat:alert|xphb")).import_revision).toBe(revision);
    await expect(cli(["--mode", "insert"], changed)).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining("already imported") });
    expect((await option("feat:alert|xphb")).import_revision).toBe(revision);

    expect(await cli([], changed)).toContain("Inserted: 0; updated: 1; unchanged: 18; skipped: 0; failed: 0.");
    const final = await options();
    expect(final.filter(row => row.import_key !== null).map(row => row.id)).toEqual(imported.map(row => row.id));
    expect(final.find(row => row.id === handMade)).toMatchObject({ import_key: null, name: "Alert", import_revision: null });
    expect(await readPcCatalogOption({ optionId: handMade, campaignId: null, includeHidden: true }))
      .toMatchObject({ origin: "homebrew", choices: [localChoice] });
    const updated = await option("feat:alert|xphb");
    expect(updated.is_hidden).toBe(1);
    expect(updated.import_revision).not.toBe(revision);
    const gmView = await readPcCatalogOption({ optionId: alert.id, campaignId: null, includeHidden: true });
    expect(gmView).toMatchObject({ sections: [{ text: "React to danger immediately." }], placement: { campaignId: null, hidden: true } });
  }, 30_000);

  test("invalid rows gate writes, and a narrower retry resolves a pending compound reference in place", async () => {
    await cli();
    const fighter = await option("class:fighter|xphb");
    const prior = await links(fighter.id);
    expect(prior.map(link => link.target_id === null)).toEqual([false, false, false, true]);
    const second = await option("classFeature:action surge|fighter|xphb|17|xphb");
    expect(prior[2].target_id).toBe(second.id);

    const changed = pcCatalogFixtures();
    changed.fighter.classFeature.push({ name: "Missing level", className: "Fighter", classSource: "XPHB", source: "XPHB", level: 0, entries: [] });
    changed.fighter.classFeature.push({ name: "Action Surge", className: "Fighter", classSource: "XPHB", source: "XPHB", level: 19, entries: ["One later printing."] });
    await expect(cli([], changed)).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining("invalid: 1") });
    expect(await options()).toHaveLength(19);
    expect(await links(fighter.id)).toEqual(prior);

    const partial = {
      ...changed,
      fighter: { ...changed.fighter, class: [], subclass: [], subclassFeature: [], classFeature: changed.fighter.classFeature.slice(-2) },
      warlock: { class: [] },
      races: { race: [], subrace: [] },
      backgrounds: { background: [] },
      feats: { feat: [] },
      optionalFeatures: { optionalfeature: [] },
    };
    await expect(cli(["--continue-on-error", "--mode", "insert"], partial)).rejects.toMatchObject({
      code: 1, stdout: expect.stringContaining("Inserted: 1; updated: 0;"),
    });
    const late = await option("classFeature:action surge|fighter|xphb|19|xphb");
    expect(await links(fighter.id)).toEqual([...prior.slice(0, -1), { ...prior[3], target_id: late.id }]);
    expect((await option("class:fighter|xphb")).import_revision).toBe(fighter.import_revision);
  }, 30_000);

  test("a relationship write failure rolls back the option and the previous relationships together", async () => {
    await cli();
    const fighter = await option("class:fighter|xphb");
    const previousLinks = await links(fighter.id);
    const changed = pcCatalogFixtures();
    changed.fighter.class[0].name = "FIGHTER";
    changed.fighter.class[0].classFeatures.reverse();
    await dnd5ePool.query(`
      CREATE TRIGGER dnd5e.pc_catalog_test_relation_failure BEFORE INSERT ON dnd5e.pc_catalog_relations
      FOR EACH ROW
      BEGIN
        IF NEW.target_key = 'classFeature:action surge|fighter|xphb|2|xphb' THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture relationship failure';
        END IF;
      END`);
    try {
      await expect(cli([], changed)).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining("fixture relationship failure") });
      expect(await option("class:fighter|xphb")).toEqual(fighter);
      expect(await links(fighter.id)).toEqual(previousLinks);
    } finally {
      await dnd5ePool.query("DROP TRIGGER dnd5e.pc_catalog_test_relation_failure");
    }
    expect(await cli([], changed)).toContain("Inserted: 0; updated: 1; unchanged: 18; skipped: 0; failed: 0.");
    expect(await option("class:fighter|xphb")).toMatchObject({ id: fighter.id, name: "FIGHTER" });
    expect((await links(fighter.id)).map(link => link.target_key)).toEqual(previousLinks.map(link => link.target_key).reverse());
  }, 30_000);

  test("stores class spellcasting metadata, registers new official sources, and reports unchanged rows on rerun", async () => {
    const fixtures = pcCatalogFixtures();
    fixtures.feats.feat.push({ name: "Star Touched", source: "NEWBOOK", category: "O", entries: ["Touched by starlight."] });
    await dnd5ePool.execute("DELETE FROM dnd5e.sources WHERE code = 'NEWBOOK'");
    try {
      const first = await cli(["--sources", "XPHB,NEWBOOK"], fixtures);
      expect(first).toContain("Inserted: 20; updated: 0; unchanged: 0; skipped: 0; failed: 0.");

      const warlock = await option("class:warlock|xphb");
      const warlockDetail = await readPcCatalogOption({ optionId: warlock.id, campaignId: null, includeHidden: true });
      expect(warlockDetail?.metadata).toMatchObject({
        primaryAbilities: ["cha"],
        spellcasting: {
          ability: "cha", progression: "pact", cantripsByLevel: [2, 2, 2, 3, 3],
          preparation: "prepared", countByLevel: [2, 3, 4, 5, 6],
        },
      });

      const [sourceRows] = await dnd5ePool.execute<(RowDataPacket & { code: string; name: string; kind: string })[]>(
        "SELECT code, name, kind FROM dnd5e.sources WHERE code IN ('XPHB', 'NEWBOOK') ORDER BY code",
      );
      expect(sourceRows).toEqual([
        { code: "NEWBOOK", name: "NEWBOOK", kind: "official" },
        { code: "XPHB", name: "Player's Handbook (2024)", kind: "official" },
      ]);

      const second = await cli(["--sources", "XPHB,NEWBOOK"], fixtures);
      expect(second).toContain("Inserted: 0; updated: 0; unchanged: 20; skipped: 0; failed: 0.");
    } finally {
      await dnd5ePool.execute("DELETE FROM dnd5e.sources WHERE code = 'NEWBOOK'");
    }
  }, 30_000);
});

test("a re-import that only adds a link to a missing option stores it", async () => {
  await cli();
  const fighter = await option("class:fighter|xphb");
  const prior = await links(fighter.id);
  const changed = pcCatalogFixtures();
  changed.fighter.class[0].classFeatures.push("Action Surge|Fighter|XPHB|20");
  await cli([], changed);
  expect(await links(fighter.id)).toEqual([...prior, {
    position: prior.length, relation: "progression", target_key: "classFeature:action surge|fighter|xphb|20|xphb", target_id: null,
  }]);
}, 30_000);

describe("prerequisite rules on re-import", () => {
  const importRows = async (optionalFeatures: unknown[] = []) => {
    const { fighter, warlock, ...fixtures } = pcCatalogFixtures();
    fixtures.optionalFeatures.optionalfeature.push(...optionalFeatures as typeof fixtures.optionalFeatures.optionalfeature);
    const plan = buildPcCatalogImportPlan({
      ...fixtures, classFiles: [{ file: "class/fighter.json", data: fighter }, { file: "class/warlock.json", data: warlock }],
    }, createSourceFilter({ only: ["XPHB"] }));
    expect(plan.invalid).toEqual([]);
    return import5eToolsPcCatalog(plan, { revision: "rules-revision", mode: "upsert", continueOnError: false });
  };
  interface StoredRow extends RowDataPacket {
    id: number;
    import_key: string;
    revision: number;
    updated_at: Date;
    locally_edited: number;
    deleted: number;
    is_hidden: number;
    rules: unknown;
    official_rules: unknown;
  }
  const rows = async () => (await dnd5ePool.execute<StoredRow[]>(
    `SELECT id, import_key, revision, updated_at, locally_edited, deleted_at IS NOT NULL AS deleted, is_hidden,
       content->'$.prerequisiteRules' AS rules, official->'$.content.prerequisiteRules' AS official_rules
     FROM dnd5e.pc_catalog_options WHERE import_key IS NOT NULL ORDER BY id`))[0];
  const byKey = async (key: string) => (await rows()).find(row => row.import_key === key)!;

  test("an unforced upsert adds rules to unedited rows only, keeps placement, and a repeat changes nothing", async () => {
    await importRows();
    const { home } = await campaigns();
    const keys = { blast: "optionalFeature:agonizing blast|xphb", alert: "feat:alert|xphb", archery: "feat:archery|xphb", initiate: "feat:magic initiate|xphb" };
    const blast = await byKey(keys.blast);
    expect(blast.rules).toEqual([{ requires: [expect.any(Number)], clauses: expect.any(Array) }]);
    expect(blast.official_rules).toEqual(blast.rules);
    expect((await byKey(keys.alert)).rules).toEqual([]);
    expect((await byKey("class:fighter|xphb")).rules).toBeNull();
    const ruled = new Set((await rows()).flatMap(row => row.rules === null ? [] : [row.import_key]));
    expect([...ruled]).toEqual(expect.arrayContaining(Object.values(keys)));

    // Rows as an import before rules left them: an edited one, a deleted one and a placed, hidden one.
    await dnd5ePool.execute(`UPDATE dnd5e.pc_catalog_options
      SET content = JSON_REMOVE(content, '$.prerequisiteRules'), official = JSON_REMOVE(official, '$.content.prerequisiteRules')
      WHERE JSON_CONTAINS_PATH(content, 'one', '$.prerequisiteRules')`);
    const placed = (await byKey(keys.blast)).id;
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET is_hidden = 1, availability = 'listed' WHERE id = ?", [placed]);
    await dnd5ePool.execute("INSERT INTO dnd5e.pc_catalog_campaigns (option_id, campaign_id, is_hidden) VALUES (?, ?, 0)", [placed, home.id]);
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET locally_edited = 1 WHERE import_key = ?", [keys.alert]);
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET deleted_at = CURRENT_TIMESTAMP WHERE import_key = ?", [keys.archery]);
    const prior = await rows();
    expect(prior.every(row => row.rules === null && row.official_rules === null)).toBe(true);

    // Of the two skipped, only the edited one is named: the deleted one is not on any list.
    expect(await importRows()).toMatchObject({ inserted: 0, updated: ruled.size - 2, unchanged: prior.length - ruled.size, skipped: 2, failed: [],
      edited: [{ name: "Alert", source: expect.any(String) as string }] });
    const after = await rows();
    expect(after.map(row => row.id)).toEqual(prior.map(row => row.id));
    expect(after.find(row => row.id === placed)).toMatchObject({ is_hidden: 1, rules: blast.rules, locally_edited: 0 });
    expect((await dnd5ePool.execute<RowDataPacket[]>(
      "SELECT campaign_id, is_hidden FROM dnd5e.pc_catalog_campaigns WHERE option_id = ?", [placed]))[0]).toEqual([{ campaign_id: home.id, is_hidden: 0 }]);
    // The edited and the deleted row keep their content; only their official version gains the rules.
    expect(await byKey(keys.alert)).toMatchObject({ locally_edited: 1, rules: null, official_rules: [] });
    expect(await byKey(keys.archery)).toMatchObject({ deleted: 1, rules: null, official_rules: [] });
    expect(await byKey(keys.initiate)).toMatchObject({ rules: [], official_rules: [] });
    for (const row of after.filter(row => !ruled.has(row.import_key))) {
      expect(row).toEqual(prior.find(entry => entry.id === row.id));
    }

    // updated_at has whole seconds, so move it back to make an unwanted write show.
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET updated_at = '2020-01-01 00:00:00'");
    const settled = await rows();
    expect(await importRows()).toMatchObject({ inserted: 0, updated: 0, unchanged: prior.length - 2, skipped: 2 });
    expect(await rows()).toEqual(settled);
  }, 30_000);
  test("an unforced upsert rewords prerequisites, keeps an edited line and never names a hidden background", async () => {
    const prerequisite = [
      { proficiency: [{ weaponGroup: "martial" }] },
      { background: [{ name: "Acolyte", displayEntry: "{@background Acolyte|XPHB}" }] },
    ];
    const extra = ["Giant Strike", "Edited Strike"].map(name => ({ name, source: "XPHB", entries: [`${name}.`], prerequisite }));
    const run = async () => {
      const { fighter, warlock, ...fixtures } = pcCatalogFixtures();
      fixtures.feats.feat.push(...extra as unknown as typeof fixtures.feats.feat);
      const plan = buildPcCatalogImportPlan({
        ...fixtures, classFiles: [{ file: "class/fighter.json", data: fighter }, { file: "class/warlock.json", data: warlock }],
      }, createSourceFilter({ only: ["XPHB"] }));
      expect(plan.invalid).toEqual([]);
      return import5eToolsPcCatalog(plan, { revision: "words-revision", mode: "upsert", continueOnError: false });
    };
    await run();
    const [strike, edited] = [await option("feat:giant strike|xphb"), await option("feat:edited strike|xphb")];
    // As the earlier import left both, with the background dropped from the line.
    const old = JSON.stringify([{ text: "martial weaponGroup proficiency" }]);
    await dnd5ePool.execute(`UPDATE dnd5e.pc_catalog_options
      SET content = JSON_SET(content, '$.prerequisites', CAST(? AS JSON)), official = JSON_SET(official, '$.content.prerequisites', CAST(? AS JSON))
      WHERE id IN (?, ?)`, [old, old, strike.id, edited.id]);
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET locally_edited = 1 WHERE id = ?", [edited.id]);

    expect(await run()).toMatchObject({ inserted: 0, updated: 1, failed: [] });
    const line = async (optionId: number, includeHidden: boolean) =>
      (await readPcCatalogOption({ optionId, campaignId: null, includeHidden }))?.prerequisiteText;
    expect(await line(strike.id, false)).toBe("martial weapon proficiency or Acolyte background");
    expect(await line(edited.id, false)).toBe("martial weaponGroup proficiency");

    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id = ?", [(await option("background:acolyte|xphb")).id]);
    expect(await line(strike.id, false)).toBe("martial weapon proficiency");
    expect(await line(strike.id, true)).toBe("martial weapon proficiency or Acolyte background");
  }, 30_000);
  test("the first upsert with rules keeps a renamed spell suggestion and choice filter and guards the rules by the live links", async () => {
    // XPHB Ascendant Step as pinned, plus a named spell choice: a Warlock 5 prerequisite and an at-will Levitate.
    const step = {
      name: "Ascendant Step", source: "XPHB", featureType: ["EI"],
      prerequisite: [{ level: { level: 5, class: { name: "Warlock", source: "XPHB", visibleStats: true } } }],
      additionalSpells: [{ innate: { _: ["levitate|xphb"] }, known: { _: [{ choose: { from: ["levitate|xphb", "misty step|xphb"], count: 1 } }] } }],
      entries: ["You can cast {@spell Levitate|XPHB} on yourself without expending a spell slot."],
    };
    const key = "optionalFeature:ascendant step|xphb";
    expect(await import5eToolsSpells([{
      name: "Levitate", source: "XPHB", page: 291, level: 2, school: "T", time: [{ number: 1, unit: "action" }],
      range: { type: "point", distance: { type: "feet", amount: 60 } }, components: { v: true, s: true },
      duration: [{ type: "timed", duration: { type: "minute", amount: 10 }, concentration: true }], entries: ["Rise."],
    }])).toMatchObject({ inserted: 1 });
    await importRows([step]);
    const { id } = await byKey(key);
    const warlockPosition = (await links(id)).find(link => link.target_key === "class:warlock|xphb")!.position;
    expect((await byKey(key)).rules).toEqual([{ requires: [warlockPosition], clauses: [expect.objectContaining({ kind: "level", minimum: 5 })] }]);
    // As an import before rules left it.
    await dnd5ePool.execute(`UPDATE dnd5e.pc_catalog_options
      SET content = JSON_REMOVE(content, '$.prerequisiteRules'), official = JSON_REMOVE(official, '$.content.prerequisiteRules')
      WHERE JSON_CONTAINS_PATH(content, 'one', '$.prerequisiteRules')`);

    // The GM renames the spell, which repairs the suggestion and choice without marking the option edited.
    const http = createHttpAgent();
    const { token } = await createGm();
    const [[levitate]] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.spells WHERE name = 'Levitate' AND source = 'XPHB'");
    const { spell } = (await asToken(http.get(`/api/dnd5e/spells/${levitate.id}`), token).expect(200)).body as { spell: Spell };
    // The GM form's snapshot of the spell.
    const asInput = ({ id: _id, gm: _gm, origin: _origin, formerly: _formerly, derivedFromId: _derived, locallyEdited: _edited, ...rest }: Spell): SpellInput => rest;
    expect((await asToken(http.put(`/api/dnd5e/spells/${spell.id}`), token).send({ ...asInput(spell), name: "Float" }).expect(200)).body)
      .toMatchObject({ renamed: { options: 1 } });
    const spellState = async () => {
      const [[row]] = await dnd5ePool.execute<RowDataPacket[]>(
        `SELECT content->'$.metadata.spellSuggestions' AS suggestions,
           content->'$.choices' AS choices,
           official->'$.content.choices' AS official_choices
         FROM dnd5e.pc_catalog_options WHERE id = ?`, [id]);
      const spellNames = (choices: Array<{ kind: string; filter?: { names?: string[] } }>) =>
        choices.find(choice => choice.kind === "spell")?.filter?.names;
      return {
        suggestions: row.suggestions as unknown,
        choiceNames: spellNames(row.choices as Array<{ kind: string; filter?: { names?: string[] } }>),
        officialChoiceNames: spellNames(row.official_choices as Array<{ kind: string; filter?: { names?: string[] } }>),
      };
    };
    const renamed = await spellState();
    expect(renamed.suggestions).toEqual([expect.objectContaining({ name: "Float", source: "XPHB" })]);
    expect(renamed.choiceNames).toEqual(["Float", "misty step"]);
    expect(renamed.officialChoiceNames).toEqual(["levitate", "misty step"]);
    expect(await byKey(key)).toMatchObject({ locally_edited: 0, rules: null, official_rules: null });
    const before = await byKey(key);

    expect(await importRows([step])).toMatchObject({ failed: [] });
    expect(await spellState()).toEqual(renamed);
    expect(await byKey(key)).toMatchObject({
      locally_edited: 0, revision: before.revision + 1,
      rules: [{ requires: [warlockPosition], clauses: [expect.objectContaining({ kind: "level", minimum: 5 })] }],
    });
    expect((await byKey(key)).official_rules).toEqual((await byKey(key)).rules);
    expect((await links(id)).find(link => link.position === warlockPosition)).toMatchObject({ target_key: "class:warlock|xphb" });

    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET updated_at = '2020-01-01 00:00:00'");
    const settled = await rows();
    expect(await importRows([step])).toMatchObject({ inserted: 0, updated: 0, failed: [] });
    expect(await rows()).toEqual(settled);
    expect(await spellState()).toEqual(renamed);
  }, 30_000);
  test("the first upsert with rules gives a pick whose guard target was pending before this run the rules at its live link", async () => {
    const step = {
      name: "Ascendant Step", source: "XPHB", featureType: ["EI"],
      prerequisite: [{ level: { level: 5, class: { name: "Warlock", source: "XPHB", visibleStats: true } } }],
      entries: ["You can rise into the air."],
    };
    const key = "optionalFeature:ascendant step|xphb";
    await importRows([step]);
    const { id } = await byKey(key);
    const warlock = (await links(id)).find(link => link.target_key === "class:warlock|xphb")!;
    expect(warlock.target_id).toEqual(expect.any(Number));
    // As a partial import before rules left it: Warlock failed, so the link waits on its key. This
    // run writes Warlock before the optional features and resolves the link only at its end.
    await dnd5ePool.execute(`UPDATE dnd5e.pc_catalog_options
      SET content = JSON_REMOVE(content, '$.prerequisiteRules'), official = JSON_REMOVE(official, '$.content.prerequisiteRules')
      WHERE JSON_CONTAINS_PATH(content, 'one', '$.prerequisiteRules')`);
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_relations SET target_id = NULL WHERE option_id = ? AND position = ?", [id, warlock.position]);
    const before = await byKey(key);
    expect(before).toMatchObject({ locally_edited: 0, rules: null, official_rules: null });

    expect(await importRows([step])).toMatchObject({ failed: [] });
    const after = await byKey(key);
    expect(after.rules).toEqual([{ requires: [warlock.position], clauses: [expect.objectContaining({ kind: "level", minimum: 5 })] }]);
    expect(after.official_rules).toEqual(after.rules);
    expect(after).toMatchObject({ locally_edited: 0, revision: before.revision + 1 });
    expect((await links(id)).find(link => link.position === warlock.position)).toEqual(warlock);

    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET updated_at = '2020-01-01 00:00:00'");
    const settled = await rows();
    const settledLinks = await links(id);
    expect(await importRows([step])).toMatchObject({ inserted: 0, updated: 0, failed: [] });
    expect(await rows()).toEqual(settled);
    expect(await links(id)).toEqual(settledLinks);
  }, 30_000);
});

describe("PC option assignment lookup", () => {
  test("keeps pending reference text and offers only resolved, visible choices", async () => {
    const fixture = pcCatalogFixtures();
    const [fighter] = fixture.fighter.class;
    const [early, , , late] = fighter.classFeatures;
    const mention = `{@classFeature ${late}||Later Action Surge}`;
    const fighterWithPendingMention = {
      ...fighter,
      entries: [
        `See ${mention}.`,
        {
          type: "options", name: "Choose an Action Surge", count: 1,
          entries: [early, late].map(classFeature => ({ type: "refClassFeature", classFeature })),
        },
      ],
      prerequisite: [{ other: mention }],
    };
    await cli([], {
      ...fixture,
      fighter: { ...fixture.fighter, class: [fighterWithPendingMention] },
    });
    const { id } = await option("class:fighter|xphb");
    const surge = await option("classFeature:action surge|fighter|xphb|2|xphb");
    const { home } = await campaigns();
    const detail = await findAssignablePcOption({ optionId: id, campaignId: home.id });
    expect(detail).toMatchObject({
      sections: [{ text: "See Later Action Surge." }],
      prerequisiteText: "Later Action Surge",
    });
    expect(detail?.choices.find(choice => choice.kind === "catalog")).toMatchObject({ options: [{ id: surge.id }] });
    expect(detail?.references).not.toContainEqual(expect.objectContaining({ option: expect.objectContaining({ level: 19 }) }));
  }, 30_000);

  test("applies active campaign scope and visibility to options, reference text, and available choices", async () => {
    await cli();
    const { home, away } = await campaigns();
    const scoped = await homebrew("Fine Aim", home.id);
    const global = await homebrew("Table Blessing", null);
    const acolyte = await option("background:acolyte|xphb");
    const variant = await option("feat:magic initiate; cleric|xphb");
    const base = await option("feat:magic initiate|xphb");
    const lookup = (optionId: number, campaignId = home.id) => findAssignablePcOption({ optionId, campaignId });

    expect(await lookup(scoped)).toMatchObject({ id: scoped, origin: "homebrew" });
    expect(await lookup(scoped, away.id)).toBeNull();
    expect(await lookup(global, away.id)).toMatchObject({ id: global });
    expect(await lookup(global, 2_147_483_647)).toBeNull();
    // A visible global option also loses its reference to a campaign-local child in other campaigns.
    await dnd5ePool.execute(
      "INSERT INTO dnd5e.pc_catalog_relations (option_id, position, relation, target_kind, target_id) VALUES (?, 0, 'grant', 'feat', ?)",
      [global, scoped],
    );
    expect((await lookup(global))?.references).toMatchObject([{ option: { id: scoped, name: "Fine Aim" } }]);
    expect((await lookup(global, away.id))?.references).toEqual([]);

    expect(await lookup(acolyte.id)).toMatchObject({
      sections: expect.arrayContaining([{ title: "Feat", text: "{@option Magic Initiate|XPHB|feat} (Cleric)" }]),
      references: expect.arrayContaining([expect.objectContaining({ relation: "grant", option: expect.objectContaining({ id: variant.id }) })]),
    });
    expect((await lookup(base.id))?.choices).toMatchObject([{ kind: "variant", options: [{ id: variant.id }] }]);
    expect(await lookup(variant.id)).toMatchObject({ sections: [{ title: "Cantrips", text: "Choose from the Cleric list." }] });
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id = ?", [variant.id]);
    expect(await lookup(variant.id)).toBeNull();
    const visibleParent = await lookup(acolyte.id);
    expect(visibleParent?.sections).toEqual([{ title: "Duties", text: "Care for a local sanctuary." }]);
    expect(visibleParent?.references.some(ref => ref.option.id === variant.id)).toBe(false);
    expect(JSON.stringify(visibleParent)).not.toMatch(/cleric|upstream|import_key|import_revision/i);
    expect((await lookup(base.id))?.choices).toEqual([]);
    expect((await readPcCatalogOption({ optionId: base.id, campaignId: home.id, includeHidden: true }))?.choices)
      .toMatchObject([{ kind: "variant", options: [{ id: variant.id }] }]);
    await corePool.execute("UPDATE core.campaigns SET archived_at = CURRENT_TIMESTAMP WHERE id = ?", [home.id]);
    expect(await lookup(global)).toBeNull();
    expect(await lookup(scoped)).toBeNull();
  }, 30_000);
});

// One-off statements for a database imported before a class feature became one option per source
// (Ability Score Improvement in taste-3, Epic Boon in taste-4). They cover every shared class feature: an
// old row is a per-class key (`classFeature:<name>|<class>|<classSource>|<level>|<source>`) whose name and
// source have a shared row (`classFeature:<name>|<source>`), so rows already moved, and features of other
// names, are left alone. Run once after re-importing the PC options; each preview shows what its statement changes.
const OLD_ROW = "o.import_key LIKE 'classFeature:%|%|%|%|%'";
const SHARED_ROW = "n.import_key = CONCAT(SUBSTRING_INDEX(o.import_key, '|', 1), '|', SUBSTRING_INDEX(o.import_key, '|', -1))";
const LINKS_TO_OLD_ROW = `dnd5e.pc_catalog_relations r
  JOIN dnd5e.pc_catalog_options o ON o.id = r.target_id OR (r.target_id IS NULL AND r.target_key = o.import_key)
  JOIN dnd5e.pc_catalog_options n ON ${SHARED_ROW}`;
const SHEET_FEATURES_OF_OLD_ROW = `dnd5e.pc_sheets s
  JOIN JSON_TABLE(s.build, '$.features[*]' COLUMNS (idx FOR ORDINALITY, catalog_id INT PATH '$.source.catalogId')) f
  JOIN dnd5e.pc_catalog_options o ON o.id = f.catalog_id
  JOIN dnd5e.pc_catalog_options n ON ${SHARED_ROW}`;
/** The character's class that the old row's key names (`class:<class>|<classSource>`), when it has exactly one. */
const CLASS_OF_OLD_ROW = `(SELECT IF(COUNT(*) = 1, MIN(b.class_id), NULL)
    FROM JSON_TABLE(s.build, '$.classes[*]' COLUMNS (class_id VARCHAR(255) PATH '$.id', catalog_id INT PATH '$.origin.catalogId')) b
    JOIN dnd5e.pc_catalog_options c ON c.id = b.catalog_id
    WHERE c.import_key = CONCAT('class:', SUBSTRING_INDEX(SUBSTRING_INDEX(o.import_key, '|', 3), '|', -2)))`;
const SHARED_SOURCE = `CONCAT('$.features[', f.idx - 1, '].source.catalogId'), n.id, CONCAT('$.features[', f.idx - 1, '].source.catalogRevision'), n.revision`;
const SHARED_FEATURE_STATEMENTS = {
  /** (a) Links to an old row, from any option, now name the shared row of its name and source. */
  previewLinks: `SELECT r.option_id, r.position, r.relation, o.name, r.target_id AS old_id, n.id AS new_id
    FROM ${LINKS_TO_OLD_ROW} WHERE ${OLD_ROW} ORDER BY r.option_id, r.position`,
  repointLinks: `UPDATE ${LINKS_TO_OLD_ROW}
    SET r.target_id = n.id, r.target_key = IF(r.target_key IS NULL, NULL, n.import_key) WHERE ${OLD_ROW}`,
  /** (b) The old rows that have a shared replacement, edited ones first, then their soft deletion. */
  previewOldRows: `SELECT o.id, o.import_key, o.name, o.locally_edited, n.id AS replaced_by
    FROM dnd5e.pc_catalog_options o JOIN dnd5e.pc_catalog_options n ON ${SHARED_ROW}
    WHERE ${OLD_ROW} AND o.deleted_at IS NULL ORDER BY o.locally_edited DESC, o.id`,
  deleteOldRows: `UPDATE dnd5e.pc_catalog_options o JOIN dnd5e.pc_catalog_options n ON ${SHARED_ROW}
    SET o.deleted_at = CURRENT_TIMESTAMP WHERE ${OLD_ROW} AND o.deleted_at IS NULL`,
  /**
   * (c) Characters' features that hold an old row, and the class each will be linked to. A NULL `class_id`
   * (listed first) means the character has no class, or two, that the old row names: that feature stays
   * unlinked. The update repoints one per sheet per run: repeat it until it changes 0 rows.
   */
  previewSheets: `SELECT s.entity_id, f.idx - 1 AS feature_index, o.name, o.id AS old_id, n.id AS new_id, ${CLASS_OF_OLD_ROW} AS class_id
    FROM ${SHEET_FEATURES_OF_OLD_ROW} WHERE ${OLD_ROW} ORDER BY class_id IS NOT NULL, s.entity_id, f.idx`,
  repointSheets: `UPDATE ${SHEET_FEATURES_OF_OLD_ROW}
    SET s.build = IF(${CLASS_OF_OLD_ROW} IS NULL, JSON_SET(s.build, ${SHARED_SOURCE}),
      JSON_SET(s.build, ${SHARED_SOURCE}, CONCAT('$.features[', f.idx - 1, '].classId'), ${CLASS_OF_OLD_ROW})),
      s.build_revision = s.build_revision + 1
    WHERE ${OLD_ROW}`,
  countSheets: `SELECT COUNT(*) AS remaining FROM ${SHEET_FEATURES_OF_OLD_ROW} WHERE ${OLD_ROW}`,
};

describe("Ability Score Improvement as one option per source", () => {
  const asiKey = (className: string, level: number) => `classFeature:ability score improvement|${className}|xphb|${level}|xphb`;
  const SHARED = "classFeature:ability score improvement|xphb";
  const FIGHTER = "c-fighter" as PcClassId;
  const WARLOCK = "c-warlock" as PcClassId;
  const sheetEntity: DnD5eEntityDetails = {
    templateId: 0, name: "Vex", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 30, ac: 14,
    abilityScores: { str: 14, dex: 12, con: 14, int: 10, wis: 10, cha: 14 }, speeds: { walk: 30 },
    source: "homebrew", imported: false, locallyEdited: false,
  };
  async function storedBuild(entityId: number) {
    const [[sheet]] = await dnd5ePool.query<RowDataPacket[]>("SELECT build, build_revision FROM dnd5e.pc_sheets WHERE entity_id = ?", [entityId]);
    return { build: sheet.build as PcBuild, revision: sheet.build_revision as number };
  }

  function withImprovements() {
    const fixtures = pcCatalogFixtures();
    const printing = (className: string, level: number, again?: string) => ({
      name: "Ability Score Improvement", source: "XPHB", page: 90, className, classSource: "XPHB", level, entries: [
        `You gain the {@feat Ability Score Improvement|XPHB} feat or another feat of your choice for which you qualify.${again ? ` You gain this feature again at ${className} levels ${again}.` : ""}`,
      ],
    });
    const [fighter] = fixtures.fighter.class;
    fighter.classFeatures.push("Ability Score Improvement|Fighter|XPHB|4", "Ability Score Improvement|Fighter|XPHB|6");
    fixtures.fighter.classFeature.push(printing("Fighter", 4, "6, 8, 12, 14, and 16"), printing("Fighter", 6));
    const warlock = {
      class: [{ ...fixtures.warlock.class[0], classFeatures: ["Ability Score Improvement|Warlock|XPHB|4"] }],
      classFeature: [printing("Warlock", 4, "8, 12, and 16")],
    };
    return { ...fixtures, warlock };
  }

  /** A row the importer wrote before its feature was shared: one per class and level, under its class. */
  async function insertOld(name: string, classRow: OptionRow, className: string, level: number, edited = false) {
    const [{ insertId }] = await dnd5ePool.execute<ResultSetHeader>(
      `INSERT INTO dnd5e.pc_catalog_options (import_key, kind, name, source, edition, level, families, search_text, content, locally_edited)
       VALUES (?, 'classFeature', ?, 'XPHB', '2024', ?, '[]', '', ?, ?)`,
      [`classFeature:${name.toLowerCase()}|${className}|xphb|${level}|xphb`, name, level,
        JSON.stringify({ sections: [{ text: edited ? "Edited by the GM." : "Old text." }], metadata: {}, choices: [] }), edited ? 1 : 0],
    );
    await dnd5ePool.execute(
      "INSERT INTO dnd5e.pc_catalog_relations (option_id, position, relation, target_kind, target_key, target_id) VALUES (?, 0, 'parent', 'class', ?, ?)",
      [insertId, classRow.import_key, classRow.id],
    );
    return insertId;
  }
  function link(ownerId: number, targetId: number, key: string | null, level: number) {
    return dnd5ePool.execute(
      `INSERT INTO dnd5e.pc_catalog_relations (option_id, position, relation, target_kind, target_key, target_id, level)
       SELECT ?, COALESCE(MAX(position) + 1, 0), 'progression', 'classFeature', ?, ?, ? FROM dnd5e.pc_catalog_relations WHERE option_id = ?`,
      [ownerId, key, targetId, level, ownerId],
    );
  }
  /** Runs the one-off statements (a), (b) and (c), repeating (c) until it changes nothing; returns how often (c) changed rows. */
  async function runStatements() {
    await dnd5ePool.query(SHARED_FEATURE_STATEMENTS.repointLinks);
    await dnd5ePool.query(SHARED_FEATURE_STATEMENTS.deleteOldRows);
    let runs = 0;
    for (;;) {
      const [result] = await dnd5ePool.query<ResultSetHeader>(SHARED_FEATURE_STATEMENTS.repointSheets);
      if (result.affectedRows === 0) return runs;
      runs += 1;
    }
  }

  /** What the importer wrote before this change: a row per class and level, under its class. */
  async function seedOldShape() {
    await cli();
    const fighter = await option("class:fighter|xphb");
    const warlock = await option("class:warlock|xphb");
    const fighter4 = await insertOld("Ability Score Improvement", fighter, "fighter", 4);
    const fighter6 = await insertOld("Ability Score Improvement", fighter, "fighter", 6, true);
    const warlock4 = await insertOld("Ability Score Improvement", warlock, "warlock", 4);
    await link(fighter.id, fighter4, asiKey("fighter", 4), 4);
    await link(fighter.id, fighter6, asiKey("fighter", 6), 6);
    await link(warlock.id, warlock4, asiKey("warlock", 4), 4);
    // The GM edited the Warlock, so imports skip it and its links stay on the old row.
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET locally_edited = 1 WHERE id = ?", [warlock.id]);
    const [{ insertId: hexknight }] = await dnd5ePool.execute<ResultSetHeader>(
      "INSERT INTO dnd5e.pc_catalog_options (kind, name, families, search_text, content) VALUES ('class', 'Hexknight', '[]', '', ?)", [emptyContent],
    );
    await link(hexknight, warlock4, null, 4);

    // A Fighter 6 / Warlock 4 who took the old rows of level 4, beside a feature of another option; a
    // Hexknight who took the Warlock's old row through the homebrew class, so no class of theirs is the
    // Warlock; and a build with the Fighter twice, so the old row names two of its classes.
    const surge = await option("classFeature:action surge|fighter|xphb|2|xphb");
    const character = async (name: string, classes: PcBuild["classes"], features: PcFeature[]) => {
      const [{ insertId }] = await corePool.execute<ResultSetHeader>("INSERT INTO core.entities (name) VALUES (?)", [name]);
      await dnd5ePool.execute("INSERT INTO dnd5e.entities (id, role, ability_scores) VALUES (?, 'pc', '{}')", [insertId]);
      const build: PcBuild = { ...initialPcBuild(sheetEntity), classes, levels: classRecords(...classes), features };
      await dnd5ePool.execute("INSERT INTO dnd5e.pc_sheets (entity_id, build, build_revision) VALUES (?, ?, 3)", [insertId, JSON.stringify(build)]);
      return insertId;
    };
    const feature = (id: string, catalogId: number, level: number): PcFeature => ({
      id: id as PcFeature["id"], name: "Ability Score Improvement", source: { name: "Ability Score Improvement", book: "XPHB", catalogId, catalogRevision: 1 },
      category: "class", level, choices: [], paragraphs: ["Old text."],
    });
    const entityId = await character("Vex", [
      { id: FIGHTER, origin: { name: "Fighter", catalogId: fighter.id, choices: [] }, level: 6, hitDie: 10 },
      { id: WARLOCK, origin: { name: "Warlock", catalogId: warlock.id, choices: [] }, level: 4, hitDie: 8 },
    ], [
      { ...feature("f-surge", surge.id, 2), name: "Action Surge", source: { name: "Action Surge", catalogId: surge.id, catalogRevision: 1 } },
      feature("f-4", fighter4, 4), feature("w-4", warlock4, 4),
    ]);
    const hexknightId = await character("Ash", [{ id: "hex" as PcClassId, origin: { name: "Hexknight", catalogId: hexknight, choices: [] }, level: 4, hitDie: 10 }],
      [feature("h-4", warlock4, 4)]);
    const twiceId = await character("Duo", ["c-a", "c-b"].map(id => ({ id: id as PcClassId, origin: { name: "Fighter", catalogId: fighter.id, choices: [] }, level: 4, hitDie: 10 })),
      [feature("d-4", fighter4, 4)]);
    return { fighter, warlock, hexknight, fighter4, fighter6, warlock4, surge, entityId, hexknightId, twiceId, feature };
  }

  /** The option's progression links to any Ability Score Improvement row, old or shared. */
  async function progressionTargets(id: number) {
    const improvements = new Set((await options()).filter(row => row.name === "Ability Score Improvement").map(row => row.id));
    return (await links(id)).flatMap(link => link.relation === "progression" && link.target_id !== null && improvements.has(link.target_id) ? [link.target_id] : []);
  }
  async function liveImprovementKeys() {
    const [rows] = await dnd5ePool.execute<OptionRow[]>(
      "SELECT import_key FROM dnd5e.pc_catalog_options WHERE name = 'Ability Score Improvement' AND deleted_at IS NULL ORDER BY id",
    );
    return rows.map(row => row.import_key);
  }

  test("an import over per-class rows adds the shared one, and the one-off statements retire the old rows and repoint links and characters", async () => {
    const old = await seedOldShape();
    const fixtures = withImprovements();

    // The import neither fails nor touches the old rows; the classes it may write move to the shared option.
    const printed = await cli([], fixtures);
    expect(printed).toContain("Inserted: 1; updated: 1; unchanged: 17; skipped: 1; failed: 0.");
    // A row a GM edited is named (D-import F4).
    expect(printed).toContain("  Warlock (XPHB): skipped, a GM edited it");
    const shared = await option(SHARED);
    expect(shared.level).toBeNull();
    expect(await liveImprovementKeys()).toEqual([asiKey("fighter", 4), asiKey("fighter", 6), asiKey("warlock", 4), SHARED]);
    expect(await progressionTargets(old.fighter.id)).toEqual([shared.id, shared.id]);
    expect(await progressionTargets(old.warlock.id)).toEqual([old.warlock4]);
    expect(await readPcCatalogOption({ optionId: shared.id, campaignId: null, includeHidden: true })).toMatchObject({
      parent: undefined, level: undefined,
      sections: [{ text: "You gain the Ability Score Improvement feat or another feat of your choice for which you qualify." }],
    });

    // (a) The edited Warlock and the homebrew Hexknight still link old rows.
    const [toRepoint] = await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.previewLinks);
    expect(toRepoint.map(row => [row.option_id, row.old_id, row.new_id])).toEqual([
      [old.warlock.id, old.warlock4, shared.id], [old.hexknight, old.warlock4, shared.id],
    ]);
    await dnd5ePool.query(SHARED_FEATURE_STATEMENTS.repointLinks);
    expect(await progressionTargets(old.warlock.id)).toEqual([shared.id]);
    expect((await links(old.warlock.id)).at(-1)?.target_key).toBe(SHARED);
    expect(await links(old.hexknight)).toEqual([expect.objectContaining({ target_id: shared.id, target_key: null })]);
    expect(await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.previewLinks).then(([rows]) => rows)).toEqual([]);

    // (b) The edited old row is listed first.
    const [toDelete] = await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.previewOldRows);
    expect(toDelete.map(row => [row.id, row.locally_edited])).toEqual([[old.fighter6, 1], [old.fighter4, 0], [old.warlock4, 0]]);
    await dnd5ePool.query(SHARED_FEATURE_STATEMENTS.deleteOldRows);
    expect(await liveImprovementKeys()).toEqual([SHARED]);

    // (c) The Hexknight's and the double Fighter's features, which stay without a class, are listed first. Each old feature moves to
    // the shared option, one per sheet per run, linked to the class the old row named.
    const [held] = await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.previewSheets);
    expect(held.map(row => [row.entity_id, row.feature_index, row.old_id, row.class_id])).toEqual([
      [old.hexknightId, 0, old.warlock4, null], [old.twiceId, 0, old.fighter4, null], [old.entityId, 1, old.fighter4, FIGHTER], [old.entityId, 2, old.warlock4, WARLOCK],
    ]);
    let runs = 0;
    for (;;) {
      const [result] = await dnd5ePool.query<ResultSetHeader>(SHARED_FEATURE_STATEMENTS.repointSheets);
      if (result.affectedRows === 0) break;
      runs += 1;
    }
    expect(runs).toBe(2);
    const [[{ remaining }]] = await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.countSheets);
    expect(remaining).toBe(0);
    const sharedRevision = (await readPcCatalogOption({ optionId: shared.id, campaignId: null, includeHidden: true }))?.revision;
    const linksOf = (build: PcBuild) => build.features.map(feature => [feature.id, feature.source.catalogId, feature.source.catalogRevision, feature.classId]);
    const vex = await storedBuild(old.entityId);
    expect(linksOf(vex.build)).toEqual([
      ["f-surge", old.surge.id, 1, undefined], ["f-4", shared.id, sharedRevision, FIGHTER], ["w-4", shared.id, sharedRevision, WARLOCK],
    ]);
    expect(vex.revision).toBe(5);
    const ash = await storedBuild(old.hexknightId);
    expect(linksOf(ash.build)).toEqual([["h-4", shared.id, sharedRevision, undefined]]);
    expect(ash.revision).toBe(4);
    expect(linksOf((await storedBuild(old.twiceId)).build)).toEqual([["d-4", shared.id, sharedRevision, undefined]]);

    // The next imports change nothing and bring nothing back, and the shared option follows the usual rules.
    expect(await cli([], fixtures)).toContain("Inserted: 0; updated: 0; unchanged: 19; skipped: 1; failed: 0.");
    expect(await liveImprovementKeys()).toEqual([SHARED]);
    expect(await progressionTargets(old.fighter.id)).toEqual([shared.id, shared.id]);
    expect(await progressionTargets(old.warlock.id)).toEqual([shared.id]);

    // Each class is offered its own next copy and none it holds: the Fighter its level-6 one, the Warlock nothing.
    expect(validatePcBuild(vex.build)).toEqual([]);
    const offered = async (classOption: OptionRow, classId: PcClassId) => {
      const detail = await readPcCatalogOption({ optionId: classOption.id, campaignId: null, includeHidden: true });
      return resolveAcquirePlan(detail!, { build: vex.build, classId, characterLevel: 10 }).lines
        .filter(line => line.apply?.kind === "feature" && line.apply.optionId === shared.id).map(line => [line.key, line.alreadyPresent ?? false]);
    };
    expect(await offered(old.fighter, FIGHTER)).toEqual([[`${old.fighter.id}:feature:${shared.id}`, true], [`${old.fighter.id}:feature:${shared.id}.2`, false]]);
    expect(await offered(old.warlock, WARLOCK)).toEqual([[`${old.warlock.id}:feature:${shared.id}`, true]]);
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", [shared.id]);
    expect(await cli(["--force"], fixtures)).toContain("Inserted: 0; updated: 1; unchanged: 19; skipped: 0; failed: 0.");
    expect(await liveImprovementKeys()).toEqual([]);
  }, 60_000);
  test("on a database already moved for Ability Score Improvement, the same statements move Epic Boon and leave the moved rows alone", async () => {
    const BOON = "classFeature:epic boon|xphb";
    const old = await seedOldShape();
    await cli([], withImprovements());
    expect(await runStatements()).toBe(2);
    const shared = await option(SHARED);
    const sheetsBefore = await Promise.all([old.entityId, old.hexknightId, old.twiceId].map(storedBuild));

    // Epic Boon rows from an import before it was shared: the Fighter's, and the Warlock's, which its edited class still links.
    const fighter19 = await insertOld("Epic Boon", old.fighter, "fighter", 19);
    const warlock19 = await insertOld("Epic Boon", old.warlock, "warlock", 19);
    await link(old.fighter.id, fighter19, "classFeature:epic boon|fighter|xphb|19|xphb", 19);
    await link(old.warlock.id, warlock19, "classFeature:epic boon|warlock|xphb|19|xphb", 19);
    const boonFeature: PcFeature = {
      ...old.feature("f-19", fighter19, 19), name: "Epic Boon", source: { name: "Epic Boon", book: "XPHB", catalogId: fighter19, catalogRevision: 1 },
    };
    const vex = sheetsBefore[0];
    await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?",
      [JSON.stringify({ ...vex.build, features: [...vex.build.features, boonFeature] }), old.entityId]);

    const fixtures = withImprovements();
    const printing = (className: string, boon: string) => ({
      name: "Epic Boon", source: "XPHB", page: 92, className, classSource: "XPHB", level: 19, entries: [
        `You gain an {@filter Epic Boon feat|feats|category=EB} or another {@5etools feat|feats.html} of your choice for which you qualify. {@feat ${boon}|XPHB} is recommended.`,
      ],
    });
    fixtures.fighter.class[0].classFeatures.push("Epic Boon|Fighter|XPHB|19");
    fixtures.fighter.classFeature.push(printing("Fighter", "Boon of Combat Prowess"));
    fixtures.warlock.class[0].classFeatures.push("Epic Boon|Warlock|XPHB|19");
    fixtures.warlock.classFeature.push(printing("Warlock", "Boon of Fate"));
    expect(await cli([], fixtures)).toContain("Inserted: 1; updated: 1; unchanged: 18; skipped: 1; failed: 0.");
    const boon = await option(BOON);
    expect(await readPcCatalogOption({ optionId: boon.id, campaignId: null, includeHidden: true })).toMatchObject({
      parent: undefined, level: undefined, sections: [{ text: "You gain an Epic Boon feat or another feat of your choice for which you qualify." }],
    });

    // Each preview lists Epic Boon only: the rows, links and features already moved to the shared Ability Score Improvement are not old rows.
    const [toRepoint] = await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.previewLinks);
    expect(toRepoint.map(row => [row.option_id, row.name, row.old_id, row.new_id])).toEqual([[old.warlock.id, "Epic Boon", warlock19, boon.id]]);
    const [toDelete] = await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.previewOldRows);
    expect(toDelete.map(row => [row.id, row.replaced_by])).toEqual([[fighter19, boon.id], [warlock19, boon.id]]);
    const [held] = await dnd5ePool.query<RowDataPacket[]>(SHARED_FEATURE_STATEMENTS.previewSheets);
    expect(held.map(row => [row.entity_id, row.feature_index, row.name, row.old_id, row.class_id])).toEqual([[old.entityId, 3, "Epic Boon", fighter19, FIGHTER]]);
    expect(await runStatements()).toBe(1);

    const [boonRows] = await dnd5ePool.execute<OptionRow[]>(
      "SELECT import_key FROM dnd5e.pc_catalog_options WHERE name = 'Epic Boon' AND deleted_at IS NULL ORDER BY id",
    );
    expect(boonRows.map(row => row.import_key)).toEqual([BOON]);
    const boonTargets = async (id: number) => (await links(id)).flatMap(row => row.relation === "progression" && row.target_key?.startsWith("classFeature:epic boon") ? [row.target_id] : []);
    expect(await boonTargets(old.fighter.id)).toEqual([boon.id]);
    expect(await boonTargets(old.warlock.id)).toEqual([boon.id]);
    expect(await liveImprovementKeys()).toEqual([SHARED]);
    expect(await progressionTargets(old.fighter.id)).toEqual([shared.id, shared.id]);
    expect(await progressionTargets(old.warlock.id)).toEqual([shared.id]);
    expect(await links(old.hexknight)).toEqual([expect.objectContaining({ target_id: shared.id, target_key: null })]);
    const sheetsAfter = await Promise.all([old.entityId, old.hexknightId, old.twiceId].map(storedBuild));
    const boonRevision = (await readPcCatalogOption({ optionId: boon.id, campaignId: null, includeHidden: true }))?.revision;
    expect(sheetsAfter[0]).toEqual({
      build: { ...vex.build, features: [...vex.build.features, { ...boonFeature, source: { ...boonFeature.source, catalogId: boon.id, catalogRevision: boonRevision }, classId: FIGHTER }] },
      revision: vex.revision + 1,
    });
    expect(sheetsAfter.slice(1)).toEqual(sheetsBefore.slice(1));

    expect(await cli([], fixtures)).toContain("Inserted: 0; updated: 0; unchanged: 20; skipped: 1; failed: 0.");
  }, 60_000);
});

// 05-R3. The XPHB Battle Master's Maneuver Options is also linked by a Tasha's subclass without the progression. Both
// sources imported, then an upsert of XPHB alone: the excluded subclass still reaches the shared feature, so the
// upsert leaves its list's own choice and links as they were.
test("an XPHB-only upsert keeps the list another source's subclass still links", async () => {
  const uid = (name: string, sub = "Battle Master|XPHB") => `${name}|Fighter|XPHB|${sub}|3`;
  const bm = { className: "Fighter", classSource: "XPHB", subclassShortName: "Battle Master", subclassSource: "XPHB", source: "XPHB", level: 3 };
  const maneuvers = ["Ambush", "Parry", "Rally", "Riposte"];
  const inputs = {
    classFiles: [{ file: "class/class-fighter.json", data: {
      class: [{ name: "Fighter", source: "XPHB", edition: "one", hd: { number: 1, faces: 10 }, classFeatures: [{ classFeature: "Fighter Subclass|Fighter|XPHB|3", gainSubclassFeature: true }] }],
      subclass: [
        { name: "Battle Master", shortName: "Battle Master", source: "XPHB", className: "Fighter", classSource: "XPHB", edition: "one",
          optionalfeatureProgression: [{ name: "Maneuvers", featureType: ["MV:B"], progression: { 3: 3, 7: 5, 10: 7, 15: 9 } }], subclassFeatures: [uid("Battle Master")] },
        { name: "Tactician", shortName: "Tactician", source: "TCE", className: "Fighter", classSource: "XPHB", subclassFeatures: [uid("Tactician", "Tactician|TCE")] },
      ],
      classFeature: [{ name: "Fighter Subclass", source: "XPHB", className: "Fighter", classSource: "XPHB", level: 3, entries: ["Choose a subclass."] }],
      subclassFeature: [
        { ...bm, name: "Battle Master", entries: ["Master maneuvers.", { type: "refSubclassFeature", subclassFeature: uid("Maneuver Options") }] },
        { ...bm, name: "Maneuver Options", entries: ["The maneuvers are presented here in alphabetical order.",
          { type: "options", count: 3, entries: maneuvers.map(name => ({ type: "refOptionalfeature", optionalfeature: `${name}|XPHB` })) }] },
        { ...bm, name: "Tactician", source: "TCE", subclassShortName: "Tactician", subclassSource: "TCE",
          entries: ["Lead from the front.", { type: "refSubclassFeature", subclassFeature: uid("Maneuver Options") }] },
      ],
    } }],
    races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] },
    optionalFeatures: { optionalfeature: maneuvers.map(name => ({ name, source: "XPHB", featureType: ["MV:B"], entries: [`${name}.`] })) },
  };
  const upsert = async (only: string[]) => {
    const plan = buildPcCatalogImportPlan(inputs, createSourceFilter({ exclude: [], only }));
    expect(plan.invalid).toEqual([]);
    const result = await import5eToolsPcCatalog(plan, { revision: `r3-${only.join("-")}`, mode: "upsert", continueOnError: false, force: false });
    expect(result.failed).toEqual([]);
    return result;
  };
  const listed = async () => {
    const row = await option("subclassFeature:maneuver options|fighter|xphb|battle master|xphb|3|xphb");
    const read = await readPcCatalogOption({ optionId: row.id, campaignId: null, includeHidden: true });
    return { choices: read?.choices.map(choice => [choice.kind, choice.key, "count" in choice ? choice.count : undefined]), relations: (await links(row.id)).map(link => link.relation) };
  };

  await upsert(["XPHB", "TCE"]);
  const both = await listed();
  expect(both).toEqual({ choices: [["catalog", "options-2", 3]], relations: ["parent", ...Array(4).fill("feature")] });
  await upsert(["XPHB"]);
  expect(await listed()).toEqual(both);
  expect(await option("subclass:tactician|fighter|xphb|tce")).toMatchObject({ name: "Tactician" });
}, 30_000);
