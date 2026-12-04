import { describe, expect, test } from "vitest";
import type { PcCatalogCreateInput, PcCatalogOptionDetail, PcCatalogPage, PcCatalogQuery } from "shared/DTO/pcCatalog/types.js";
import campaignService from "../../../src/api/campaigns/campaignService.js";
import { dnd5ePool } from "../../../src/db.js";
import { import5eToolsPcCatalog } from "../../../src/services/5etools/5eToolsPcCatalogImportService.js";
import { findAssignablePcOption } from "../../../src/services/pcCatalog/pcCatalogRepository.js";
import { buildPcCatalogImportPlan } from "../../../src/utils/5etools/pc-catalog-transformer.js";
import { createSourceFilter } from "../../../src/utils/5etools/source-filter.js";
import { pcCatalogFixtures } from "../../fixtures/5eToolsPcCatalog.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const mount = "/api/dnd5e/pc-options";
const basic = { kind: "feat", name: "Table Blessing", description: "Write a blessing for your party." } satisfies PcCatalogCreateInput;
const globalOption = { ...basic, placement: "global" } satisfies PcCatalogCreateInput;
const missingId = 2_147_483_647;
type Account = Awaited<ReturnType<typeof createPlayer>>;

async function importCatalog() {
  const { fighter, warlock, ...fixtures } = pcCatalogFixtures();
  const plan = buildPcCatalogImportPlan({
    ...fixtures,
    classFiles: [{ file: "class/fighter.json", data: {
      ...fighter,
      class: [{
        ...fighter.class[0],
        page: 91,
        entries: [
          "See {@classFeature Action Surge|Fighter|XPHB|2|XPHB|Hidden maneuver} in the progression.",
          "See {@classFeature Action Surge|Fighter|XPHB|19|XPHB|Unpublished maneuver} in the progression.",
        ],
      }],
    } }, { file: "class/warlock.json", data: warlock }],
  }, createSourceFilter({ only: ["XPHB"] }));
  const result = await import5eToolsPcCatalog(plan, { revision: "fixture-revision", mode: "upsert", continueOnError: false });
  expect(plan.invalid).toEqual([]);
  expect(result.failed).toEqual([]);
}

async function setup() {
  const http = createHttpAgent();
  const [gm, member, outsider] = await Promise.all([createGm(), createPlayer(), createPlayer()]);
  const home = await createCampaign(gm.user, { members: [member.user] });
  const away = await createCampaign(gm.user, { members: [outsider.user] });
  const listRequest = (account: Account, query: Record<string, unknown>) => asToken(http.get(mount).query(query), account.token);
  const list = async (account: Account, query: PcCatalogQuery = {}) =>
    (await listRequest(account, { ...query }).expect(200)).body as PcCatalogPage;
  const detailRequest = (account: Account, id: number, campaignId?: number) => {
    const req = http.get(`${mount}/${id}`);
    return asToken(campaignId === undefined ? req : req.query({ campaignId }), account.token);
  };
  const detail = async (account: Account, id: number, campaignId?: number) =>
    (await detailRequest(account, id, campaignId).expect(200)).body as PcCatalogOptionDetail;
  const createRequest = (account: Account, input: object, campaignId?: number) => {
    const req = http.post(mount);
    return asToken(campaignId === undefined ? req : req.query({ campaignId }), account.token).send(input);
  };
  const create = async (input: PcCatalogCreateInput, campaignId?: number) =>
    (await createRequest(gm, input, campaignId).expect(201)).body as PcCatalogOptionDetail;
  const replace = (account: Account, id: number, input: object, campaignId?: number) => {
    const req = http.put(`${mount}/${id}`);
    return asToken(campaignId === undefined ? req : req.query({ campaignId }), account.token).send(input);
  };
  const visibility = (account: Account, id: number, hidden: boolean, campaignId?: number) => {
    const req = http.put(`${mount}/${id}/visibility`);
    return asToken(campaignId === undefined ? req : req.query({ campaignId }), account.token).send({ hidden });
  };
  return { http, gm, member, outsider, home, away, listRequest, list, detailRequest, detail, createRequest, create, replace, visibility };
}

describe("PC option discovery and administration", () => {
  test("a member can page and open unassigned options, combining literal text and catalog filters", async () => {
    await importCatalog();
    const { member, gm, home, list, detail } = await setup();
    const all = await list(member, { campaignId: home.id, limit: 100 });
    expect(all.rows.map(row => row.kind)).toEqual(expect.arrayContaining(["class", "subclassFeature", "optionalFeature", "feat"]));
    const fighter = all.rows.find(row => row.kind === "class" && row.name === "Fighter")!;
    const options = { campaignId: home.id, kind: "classFeature", parentId: fighter.id, source: "XPHB", edition: "2024", q: "action surge" } as const;
    const first = await list(member, { ...options, limit: 1 });
    const second = await list(member, { ...options, limit: 1, offset: 1 });
    expect(first).toMatchObject({ total: 2, offset: 0, limit: 1 });
    expect(second).toMatchObject({ total: 2, offset: 1, limit: 1 });
    const surges = [...first.rows, ...second.rows];
    expect(surges.map(row => row.level).sort((a, b) => a! - b!)).toEqual([2, 17]);
    expect(surges[0].id).toBeLessThan(surges[1].id);
    expect(surges[0]).toMatchObject({ parent: { id: fighter.id, name: "Fighter" } });
    expect(await list(member, { ...options, limit: 1, offset: 2 })).toEqual({ rows: [], total: 2, limit: 1, offset: 2 });
    expect(await list(member, { ...options, level: 17 })).toMatchObject({ total: 1, rows: [{ level: 17 }] });
    expect(await list(member, { campaignId: home.id, family: "EI", q: "known Warlock cantrips" }))
      .toMatchObject({ total: 1, rows: [{ kind: "optionalFeature", name: "Agonizing Blast" }] });
    const imported = await detail(member, fighter.id, home.id);
    expect(imported).toMatchObject({ source: "XPHB", page: 91, origin: "imported", metadata: { hitDie: { count: 1, faces: 10 } } });
    expect(JSON.stringify(imported)).not.toMatch(/placement|upstream|import_key|importRevision|fixture-revision|target_key|requires/i);
    expect(all.rows.every(row => row.placement === undefined)).toBe(true);
    expect(await detail(gm, fighter.id)).toMatchObject({ placement: { campaignId: null, hidden: false } });
    expect(await list(member, { campaignId: home.id, q: "%_" })).toMatchObject({ rows: [], total: 0 });
    expect(await list(member, { campaignId: home.id, q: "' OR 1=1" })).toMatchObject({ rows: [], total: 0 });
  });

  test("a GM publishes scoped or global homebrew and invalid replacements leave its fields and links intact", async () => {
    await importCatalog();
    const { gm, member, outsider, home, away, create, createRequest, detail, detailRequest, replace, list, visibility } = await setup();
    const fighter = (await list(gm, { q: "Fighter", kind: "class" })).rows[0];
    const global = await create({ ...globalOption, name: "Fate %_ Dial" }, home.id);
    const local = await create({ kind: "classFeature", name: "  Fine Aim  ", description: "  Take a steady shot.  " }, home.id);
    expect(local).toMatchObject({ name: "Fine Aim", sections: [{ text: "Take a steady shot." }],
      source: "homebrew", origin: "homebrew", placement: { campaignId: home.id, hidden: false } });
    expect((await list(gm, { q: "Fine Aim" })).total).toBe(0);
    expect((await list(gm, { campaignId: home.id, q: "Fine Aim" })).total).toBe(1);
    expect(await detail(member, local.id, home.id)).not.toHaveProperty("placement");
    await detailRequest(gm, local.id).expect(404);
    await detailRequest(outsider, local.id, away.id).expect(404);
    expect((await detail(outsider, global.id, away.id)).name).toBe("Fate %_ Dial");
    expect(await list(member, { campaignId: home.id, q: "%_" })).toMatchObject({ total: 1, rows: [{ id: global.id }] });

    const update = {
      kind: "classFeature", name: "Fine Aim", description: "Keep your hands steady.", parentId: fighter.id, level: 2,
      choices: [
        { kind: "skill", key: "aim", label: "Choose a skill", count: 1, values: [{ value: "perception", label: "Perception" }] },
        { kind: "manual", key: "signal", label: "Signal", text: "Describe your signal." },
      ],
    } satisfies PcCatalogCreateInput;
    const edited = (await replace(gm, local.id, update, home.id).expect(200)).body as PcCatalogOptionDetail;
    expect(edited).toMatchObject({ id: local.id, parent: { id: fighter.id }, level: 2, choices: update.choices,
      references: [{ relation: "parent", option: { id: fighter.id } }], sections: [{ text: update.description }] });
    expect(await detail(member, local.id, home.id)).toMatchObject({ choices: update.choices });

    const foreign = await create({ kind: "class", name: "Another Class", description: "A distant tradition." }, away.id);
    await replace(gm, local.id, { ...update, parentId: foreign.id, name: "Changed" }, home.id).expect(400);
    await replace(gm, local.id, { ...update, parentId: global.id }, home.id).expect(400);
    await replace(gm, local.id, { ...update, choices: [{ ...update.choices[0], count: 2 }] }, home.id).expect(400);
    await replace(gm, local.id, { ...update, choices: [{ kind: "catalog", key: "copy", label: "Copy", count: 1,
      options: [{ id: global.id, name: "Forged target" }] }] }, home.id).expect(400);
    await replace(gm, local.id, { ...update, placement: "global" }, home.id).expect(400);
    await replace(gm, local.id, { ...update, importRevision: "forged" }, home.id).expect(400);
    await createRequest(gm, { ...globalOption, upstream: { raw: "private" } }).expect(400);
    await createRequest(gm, { ...globalOption, placement: "campaign" }).expect(400);
    await createRequest(gm, { ...globalOption, references: [{ relation: "mention", optionId: local.id }] }, home.id).expect(400);
    const priorImport = await detail(gm, fighter.id);
    await replace(gm, fighter.id, { ...basic, kind: "class" }).expect(400);
    expect(await detail(gm, fighter.id)).toEqual(priorImport);
    expect(await detail(gm, local.id, home.id)).toEqual(edited);

    const variant = await create({ ...basic, name: "Variant Dial", parentId: global.id });
    await replace(gm, global.id, { ...basic, parentId: variant.id }).expect(400);
    await replace(gm, global.id, {
      ...basic, name: global.name, references: [{ relation: "variant", optionId: variant.id }],
    }).expect(200);
    await replace(gm, variant.id, { ...basic, name: variant.name }).expect(400);
    expect(await detail(gm, variant.id)).toMatchObject({ parent: { id: global.id } });

    await visibility(gm, local.id, true, home.id).expect(200);
    await replace(gm, local.id, { ...update, name: "Steady Aim" }, home.id).expect(200);
    expect(await detail(gm, local.id, home.id)).toMatchObject({ name: "Steady Aim", placement: { campaignId: home.id, hidden: true } });
    await detailRequest(member, local.id, home.id).expect(404);
    expect(await findAssignablePcOption({ campaignId: home.id, optionId: local.id })).toBeNull();
  });

  test("hiding options immediately redacts linked rules, counts, descendants and assignments for players", async () => {
    await importCatalog();
    const { gm, member, outsider, home, away, list, detail, detailRequest, visibility, create } = await setup();
    const scope = { campaignId: home.id };
    const initial = await list(member, { ...scope, limit: 100 });
    const id = (name: string, kind: PcCatalogOptionDetail["kind"], level?: number) =>
      initial.rows.find(option => option.name === name && option.kind === kind && (level === undefined || option.level === level))!.id;
    const fighter = id("Fighter", "class");
    const champion = id("Champion", "subclass");
    const critical = id("Improved Critical", "subclassFeature");
    const surge = id("Action Surge", "classFeature", 2);
    const magic = id("Magic Initiate", "feat");
    const cleric = initial.rows.find(option => option.kind === "feat" && option.parent?.id === magic)!.id;
    const acolyte = id("Acolyte", "background");
    const lookup = (optionId: number, campaignId = home.id) => findAssignablePcOption({ optionId, campaignId });
    const find = (q: string) => list(member, { ...scope, q });
    expect(await find("Hidden maneuver")).toMatchObject({ total: 1, rows: [{ id: fighter }] });
    expect(await find("Unpublished maneuver")).toMatchObject({ total: 1, rows: [{ id: fighter }] });
    expect((await detail(member, fighter, home.id)).references.every(ref => ref.level !== 19)).toBe(true);

    const reference = await create({
      ...globalOption, sections: [{ text: "Twilight lesson", requiresOptionIds: [surge] }],
      prerequisites: [{ text: "Advanced instruction", requiresOptionIds: [surge] }],
      choices: [{ kind: "catalog", key: "technique", label: "Technique", count: 1, optionIds: [surge] }],
    }, home.id);
    expect(await detail(member, reference.id, home.id)).toMatchObject({
      prerequisiteText: "Advanced instruction", choices: [{ options: [{ id: surge }] }],
    });
    expect(await find("Advanced instruction")).toMatchObject({ total: 1, rows: [{ id: reference.id }] });

    await visibility(gm, surge, true, home.id).expect(200);
    const hidden = await detailRequest(member, surge, home.id).expect(404);
    const missing = await detailRequest(member, missingId, home.id).expect(404);
    expect(hidden.body).toEqual(missing.body);
    await detailRequest(outsider, surge, away.id).expect(404);
    expect(await lookup(surge)).toBeNull();
    const fighterPreview = await detail(member, fighter, home.id);
    expect(fighterPreview.sections).toEqual([{ text: "See Unpublished maneuver in the progression." }]);
    expect(fighterPreview.references.some(ref => ref.option.id === surge)).toBe(false);
    expect(await find("Hidden maneuver")).toMatchObject({ total: 0, rows: [] });
    expect(await find("Unpublished maneuver")).toMatchObject({ total: 1, rows: [{ id: fighter }] });
    expect(await find("Twilight lesson")).toMatchObject({ total: 0, rows: [] });
    expect(await find("Advanced instruction")).toMatchObject({ total: 0, rows: [] });
    const referencePreview = await detail(member, reference.id, home.id);
    expect(referencePreview).toMatchObject({ sections: [{ text: basic.description }], references: [], choices: [] });
    expect(referencePreview).not.toHaveProperty("prerequisiteText");
    expect(await list(member, { ...scope, parentId: fighter })).toMatchObject({ total: 4 });

    await visibility(gm, fighter, true).expect(200);
    expect(await list(member, { ...scope, parentId: fighter })).toMatchObject({ total: 0, rows: [] });
    expect(await list(member, { ...scope, parentId: champion })).toMatchObject({ total: 0, rows: [] });
    expect(await find("Improved Critical")).toMatchObject({ total: 0, rows: [] });
    await detailRequest(member, champion, home.id).expect(404);
    await detailRequest(member, critical, home.id).expect(404);
    expect(await lookup(critical)).toBeNull();
    expect(await detail(gm, critical, home.id)).toMatchObject({ parent: { id: champion }, placement: { hidden: false } });

    await visibility(gm, fighter, false).expect(200);
    expect(await lookup(critical)).toMatchObject({ id: critical });
    expect(await lookup(surge)).toBeNull();

    await visibility(gm, magic, true).expect(200);
    await detailRequest(member, cleric, home.id).expect(404);
    expect(await lookup(cleric)).toBeNull();
    expect(await detail(member, acolyte, home.id)).toMatchObject({
      sections: [{ title: "Duties", text: "Care for a local sanctuary." }], references: [],
    });

    // Simulate a previously imported parent whose placement later changed. Its global descendants
    // still resolve the parent ID, and now cascade when that parent falls outside the read scope.
    await visibility(gm, surge, false).expect(200);
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET campaign_id = ? WHERE id = ?", [home.id, fighter]);
    await detailRequest(outsider, critical, away.id).expect(404);
    expect(await lookup(critical, away.id)).toBeNull();
    expect(await list(outsider, { campaignId: away.id, parentId: champion })).toMatchObject({ total: 0, rows: [] });
    expect(await find("Twilight lesson")).toMatchObject({ total: 1, rows: [{ id: reference.id }] });
    expect(await list(outsider, { campaignId: away.id, q: "Twilight lesson" })).toMatchObject({ total: 0, rows: [] });
    expect(await detail(outsider, reference.id, away.id)).toMatchObject({ sections: [{ text: basic.description }], references: [] });
    await campaignService.archiveCampaign(home.id);
    await detailRequest(member, critical, home.id).expect(404);
    expect(await lookup(critical)).toBeNull();
  });

  test("a GM can replace homebrew from its own detail without losing the guards that keep linked text redacted", async () => {
    const { gm, member, home, create, detail, replace, visibility, list } = await setup();
    const [alpha, beta, gamma] = await Promise.all(["Alpha Rite", "Beta Rite", "Gamma Rite"]
      .map(name => create({ ...globalOption, name })));
    const guarded = await create({
      kind: "feat", name: "Layered Secrets", description: "Open lore.",
      sections: [
        { title: "Alpha", text: "Alpha secret.", requiresOptionIds: [alpha.id] },
        { text: "Beta and gamma secret.", requiresOptionIds: [beta.id, gamma.id] },
      ],
      prerequisites: [
        { text: "Alpha path", requiresOptionIds: [alpha.id] },
        { text: "Beta path", requiresOptionIds: [beta.id] },
        { text: "Common path" },
      ],
      choices: [{ kind: "catalog", key: "rite", label: "Rite", count: 1, optionIds: [alpha.id, beta.id] }],
      references: [{ relation: "mention", optionId: gamma.id }],
    }, home.id);

    const authored = await detail(gm, guarded.id, home.id);
    expect(authored.authoring).toEqual({
      kind: "feat", name: "Layered Secrets", source: "homebrew", metadata: {},
      sections: [
        { text: "Open lore." },
        { title: "Alpha", text: "Alpha secret.", requiresOptionIds: [alpha.id] },
        { text: "Beta and gamma secret.", requiresOptionIds: [beta.id, gamma.id] },
      ],
      prerequisites: [
        { text: "Alpha path", requiresOptionIds: [alpha.id] },
        { text: "Beta path", requiresOptionIds: [beta.id] },
        { text: "Common path" },
      ],
      choices: [{ kind: "catalog", key: "rite", label: "Rite", count: 1, optionIds: [alpha.id, beta.id] }],
      references: [
        { relation: "mention", optionId: gamma.id },
        { relation: "mention", optionId: alpha.id },
        { relation: "mention", optionId: beta.id },
      ],
    });
    const replaced = (await replace(gm, guarded.id, authored.authoring!, home.id).expect(200)).body as PcCatalogOptionDetail;
    expect(replaced).toEqual(authored);

    const find = async (q: string) => (await list(member, { campaignId: home.id, q })).rows.map(row => row.id);
    const playerView = async () => {
      const view = await detail(member, guarded.id, home.id);
      expect(JSON.stringify(view)).not.toMatch(/authoring|requires|optionIds|positions|placement/i);
      return view;
    };
    expect(await playerView()).toMatchObject({
      sections: [{ text: "Open lore." }, { title: "Alpha", text: "Alpha secret." }, { text: "Beta and gamma secret." }],
      prerequisiteText: "Alpha path or Beta path or Common path",
    });

    await visibility(gm, alpha.id, true, home.id).expect(200);
    expect(await playerView()).toMatchObject({
      sections: [{ text: "Open lore." }, { text: "Beta and gamma secret." }],
      prerequisiteText: "Beta path or Common path",
      choices: [{ key: "rite", options: [{ id: beta.id }] }],
    });
    expect(await find("Alpha secret")).toEqual([]);
    expect(await find("Alpha path")).toEqual([]);
    expect(await find("Beta and gamma secret")).toEqual([guarded.id]);

    await visibility(gm, gamma.id, true, home.id).expect(200);
    expect((await playerView()).sections).toEqual([{ text: "Open lore." }]);
    expect(await find("Beta and gamma secret")).toEqual([]);
    expect(await find("Beta path")).toEqual([guarded.id]);
    expect((await detail(gm, guarded.id, home.id)).authoring).toEqual(authored.authoring);
  });

  test("a guest, non-member, or player attempting a write receives the scoped failure", async () => {
    const { http, gm, member, outsider, home, listRequest, create, createRequest, detailRequest, replace, visibility } = await setup();
    const option = await create(basic, home.id);
    await http.get(mount).expect(401);
    await http.post(mount).send(basic).expect(401);
    await listRequest(member, {}).expect(400);
    const inaccessible = await listRequest(outsider, { campaignId: home.id }).expect(404);
    expect(inaccessible.body).toHaveProperty("message");
    await detailRequest(outsider, option.id, home.id).expect(404);
    await createRequest(member, basic, home.id).expect(403);
    await replace(member, option.id, basic, home.id).expect(403);
    await visibility(member, option.id, true, home.id).expect(403);
    for (const query of [
      { limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: "1.5" }, { kind: "item" },
      { edition: 2000 }, { parentId: "missing" }, { level: 21 }, { q: "x".repeat(129) },
      { q: ["feat", "class"] }, { unsupported: 1 },
    ]) {
      await listRequest(member, { campaignId: home.id, ...query }).expect(400);
    }
    await asToken(http.post(mount), gm.token).set("Content-Type", "application/json").send("null").expect(400);
    await asToken(http.post(mount), gm.token).set("Content-Type", "application/json").send("{").expect(400);
    await campaignService.archiveCampaign(home.id);
    await listRequest(gm, { campaignId: home.id }).expect(404);
    await createRequest(gm, basic, home.id).expect(404);
    await visibility(gm, option.id, true, home.id).expect(404);
  });

  test("an interrupted relationship write leaves the original homebrew and its links intact", async () => {
    const { gm, create, detail, replace } = await setup();
    const parent = await create({ ...basic, name: "Fencing" });
    const other = await create({ ...basic, name: "Archery" });
    const current = await create({ ...basic, parentId: parent.id });
    await dnd5ePool.query(`CREATE TRIGGER dnd5e.pc_catalog_api_relation_failure BEFORE INSERT ON dnd5e.pc_catalog_relations
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture relationship failure'`);
    try {
      await replace(gm, current.id, { ...basic, name: "Changed", parentId: other.id }).expect(500);
      expect(await detail(gm, current.id)).toEqual(current);
    } finally {
      await dnd5ePool.query("DROP TRIGGER dnd5e.pc_catalog_api_relation_failure");
    }
  });
});
