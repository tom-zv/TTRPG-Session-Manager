import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { describe, expect, test } from "vitest";
import { corePool, dnd5ePool } from "../../../src/db.js";
import { findAssignablePcOption, readPcCatalogOption } from "../../../src/services/pcCatalog/pcCatalogRepository.js";
import { pcCatalogFixtures } from "../../fixtures/5eToolsPcCatalog.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";

const serverDir = fileURLToPath(new URL("../../../", import.meta.url));
const tsx = path.join(serverDir, "node_modules", ".bin", "tsx");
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
  const dir = await mkdtemp(path.join(os.tmpdir(), "pc-catalog-"));
  try {
    await mkdir(path.join(dir, "class"));
    const files = {
      "class/index.json": { fighter: "fighter.json", warlock: "warlock.json" },
      "class/fighter.json": fixtures.fighter,
      "class/warlock.json": fixtures.warlock,
      "races.json": fixtures.races,
      "backgrounds.json": fixtures.backgrounds,
      "feats.json": fixtures.feats,
      "optionalfeatures.json": fixtures.optionalFeatures,
    };
    await Promise.all(Object.entries(files).map(([file, data]) => writeFile(path.join(dir, file), JSON.stringify(data))));
    const { stdout } = await promisify(execFile)(tsx, [
      "src/scripts/import-5etools.ts", "--only", "pc-catalog", "--data-dir", dir, "--sources", "XPHB", ...args,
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
      sections: expect.arrayContaining([{ title: "Feat", text: "Magic Initiate (Cleric)" }]),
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
