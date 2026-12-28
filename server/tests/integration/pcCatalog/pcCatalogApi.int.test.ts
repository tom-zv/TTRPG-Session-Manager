import type { RowDataPacket } from "mysql2/promise";
import { describe, expect, test, vi } from "vitest";
import type { PcCatalogChoiceInput, PcCatalogCreateInput, PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogPage, PcCatalogQuery } from "shared/DTO/pcCatalog/types.js";
import type { Dnd5eSource } from "shared/DTO/dnd5eLibrary/types.js";
import campaignService from "../../../src/api/campaigns/campaignService.js";
import { dnd5ePool } from "../../../src/db.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { findAssignablePcOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { pcCatalogFixtures } from "../../fixtures/5eToolsPcCatalog.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const mount = "/api/dnd5e/pc-options";
const basic = { kind: "feat", name: "Table Blessing", description: "Write a blessing for your party." } satisfies PcCatalogCreateInput;
const globalOption = { ...basic, placement: "global" } satisfies PcCatalogCreateInput;
const missingId = 2_147_483_647;
type Account = Awaited<ReturnType<typeof createPlayer>>;

async function importCatalog({ surge = "Take a second action.", late = false, force = false, revision = "fixture-revision", rules = {} as PcCatalogMetadata, failures = [] as unknown[], only = "" } = {}) {
  const { fighter, warlock, ...fixtures } = pcCatalogFixtures();
  fighter.classFeature[0].entries = [surge];
  if (late) fighter.classFeature.push({ ...fighter.classFeature[0], level: 19, entries: ["A later printing."] });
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
          { type: "options", name: "Pick a surge", count: 1, entries: [2, 19].map(level =>
            ({ type: "refClassFeature", classFeature: `Action Surge|Fighter|XPHB|${level}` })) },
        ],
      }],
    } }, { file: "class/warlock.json", data: warlock }],
  }, createSourceFilter({ only: ["XPHB"] }));
  Object.assign(plan.rows.find(row => row.key === "class:fighter|xphb")!.content.metadata, rules);
  if (only) plan.rows = plan.rows.filter(row => row.key === only);
  const result = await import5eToolsPcCatalog(plan, { revision, mode: "upsert", continueOnError: false, force });
  expect(plan.invalid).toEqual([]);
  expect(result.failed).toEqual(failures);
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
  const replace = (account: Account, { id, revision }: PcCatalogOptionDetail, input: object, campaignId?: number) => {
    const req = http.put(`${mount}/${id}`);
    return asToken(campaignId === undefined ? req : req.query({ campaignId }), account.token).send({ ...input, expectedRevision: revision });
  };
  const visibility = (account: Account, id: number, hidden: boolean, campaignId?: number) => {
    const req = http.put(`${mount}/${id}/visibility`);
    return asToken(campaignId === undefined ? req : req.query({ campaignId }), account.token).send({ hidden });
  };
  const scoped = (campaignId?: number) => campaignId === undefined ? {} : { campaignId };
  const setCampaigns = (account: Account, id: number, campaignIds: number[] | null, campaignId?: number) =>
    asToken(http.put(`${mount}/${id}/campaigns`).query(scoped(campaignId)), account.token).send({ campaignIds });
  const official = (account: Account, id: number) => asToken(http.get(`${mount}/${id}/official`), account.token);
  const reset = (account: Account, id: number) => asToken(http.post(`${mount}/${id}/reset`), account.token);
  const duplicate = (account: Account, id: number, body: object = {}, campaignId?: number) =>
    asToken(http.post(`${mount}/${id}/duplicate`).query(scoped(campaignId)), account.token).send(body);
  const remove = (account: Account, id: number, query: Record<string, unknown> = {}) =>
    asToken(http.delete(`${mount}/${id}`).query(query), account.token);
  return {
    http, gm, member, outsider, home, away, listRequest, list, detailRequest, detail, createRequest, create, replace, visibility,
    setCampaigns, official, reset, duplicate, remove,
  };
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
    expect((await list(member, { campaignId: home.id, q: "known Warlock cantrips", match: "name" })).total).toBe(0);
    expect((await list(member, { campaignId: home.id, q: "agonizing", match: "name" })).rows.map(row => row.name)).toEqual(["Agonizing Blast"]);
    const imported = await detail(member, fighter.id, home.id);
    expect(imported).toMatchObject({ source: "XPHB", page: 91, origin: "imported", metadata: { hitDie: { count: 1, faces: 10 } } });
    expect(JSON.stringify(imported)).not.toMatch(/placement|upstream|import_key|importRevision|fixture-revision|target_key|requires/i);
    expect(all.rows.every(row => row.placement === undefined)).toBe(true);
    expect(await detail(gm, fighter.id)).toMatchObject({ placement: { campaignId: null, hidden: false } });
    expect(await list(member, { campaignId: home.id, q: "%_" })).toMatchObject({ rows: [], total: 0 });
    expect(await list(member, { campaignId: home.id, q: "' OR 1=1" })).toMatchObject({ rows: [], total: 0 });
  });

  test("only replacement requires the revision, as a positive unsigned integer", async () => {
    const { http, gm, create, createRequest, detail } = await setup();
    const option = await create(basic);
    for (const expectedRevision of [undefined, null, "1", 0, -1, 1.5, 4_294_967_296]) {
      const response = await asToken(http.put(`${mount}/${option.id}`), gm.token)
        .send({ ...basic, name: "Changed", expectedRevision }).expect(400);
      expect(response.body.details).toMatchObject([{ path: "expectedRevision" }]);
    }
    await createRequest(gm, { ...basic, expectedRevision: 1 }).expect(400);
    expect(await detail(gm, option.id)).toEqual(option);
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
    const edited = (await replace(gm, local, update, home.id).expect(200)).body as PcCatalogOptionDetail;
    expect(edited).toMatchObject({ id: local.id, parent: { id: fighter.id }, level: 2, choices: update.choices,
      references: [{ relation: "parent", option: { id: fighter.id } }], sections: [{ text: update.description }] });
    expect(await detail(member, local.id, home.id)).toMatchObject({ choices: update.choices });

    const foreign = await create({ kind: "class", name: "Another Class", description: "A distant tradition." }, away.id);
    await replace(gm, edited, { ...update, parentId: foreign.id, name: "Changed" }, home.id).expect(400);
    await replace(gm, edited, { ...update, parentId: global.id }, home.id).expect(400);
    await replace(gm, edited, { ...update, choices: [{ ...update.choices[0], count: 2 }] }, home.id).expect(400);
    await replace(gm, edited, { ...update, choices: [{ kind: "catalog", key: "copy", label: "Copy", count: 1,
      options: [{ id: global.id, name: "Forged target" }] }] }, home.id).expect(400);
    await replace(gm, edited, { ...update, placement: "global" }, home.id).expect(400);
    await replace(gm, edited, { ...update, importRevision: "forged" }, home.id).expect(400);
    await createRequest(gm, { ...globalOption, upstream: { raw: "private" } }).expect(400);
    await createRequest(gm, { ...globalOption, placement: "campaign" }).expect(400);
    await createRequest(gm, { ...globalOption, references: [{ relation: "mention", optionId: local.id }] }, home.id).expect(400);
    expect(await detail(gm, local.id, home.id)).toEqual(edited);

    const variant = await create({ ...basic, name: "Variant Dial", parentId: global.id });
    await replace(gm, global, { ...basic, parentId: variant.id }).expect(400);
    await replace(gm, global, {
      ...basic, name: global.name, references: [{ relation: "variant", optionId: variant.id }],
    }).expect(200);
    await replace(gm, variant, { ...basic, name: variant.name }).expect(400);
    expect(await detail(gm, variant.id)).toMatchObject({ parent: { id: global.id } });

    await visibility(gm, local.id, true, home.id).expect(200);
    await replace(gm, edited, { ...update, name: "Steady Aim" }, home.id).expect(200);
    expect(await detail(gm, local.id, home.id)).toMatchObject({ name: "Steady Aim", placement: { campaignId: home.id, hidden: true } });
    await detailRequest(member, local.id, home.id).expect(404);
    expect(await findAssignablePcOption({ campaignId: home.id, optionId: local.id })).toBeNull();
  });

  test("hiding options immediately redacts linked rules, counts, descendants and assignments for players", async () => {
    await importCatalog();
    const { gm, member, outsider, home, away, list, detail, detailRequest, visibility, setCampaigns, create } = await setup();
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

    await visibility(gm, surge, true).expect(200);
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

    // An imported parent whose placement later changed. Its global descendants
    // still resolve the parent ID, and now cascade when that parent falls outside the read scope.
    await visibility(gm, surge, false).expect(200);
    await setCampaigns(gm, fighter, [home.id], home.id).expect(200);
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
    const replaced = (await replace(gm, authored, authored.authoring!, home.id).expect(200)).body as PcCatalogOptionDetail;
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
    await replace(member, option, basic, home.id).expect(403);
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
      await replace(gm, current, { ...basic, name: "Changed", parentId: other.id }).expect(500);
      expect(await detail(gm, current.id)).toEqual(current);
    } finally {
      await dnd5ePool.query("DROP TRIGGER dnd5e.pc_catalog_api_relation_failure");
    }
  });
});

describe("PC option lifecycle", () => {
  async function links(id: number) {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>(
      `SELECT position, relation, target_kind, target_key, target_id, level, grants_subclass
       FROM dnd5e.pc_catalog_relations WHERE option_id = ? ORDER BY position`, [id]);
    return rows;
  }
  async function imported() {
    await importCatalog();
    const api = await setup();
    const { rows } = await api.list(api.gm, { limit: 100 });
    const idOf = (kind: PcCatalogOptionDetail["kind"], name: string, level?: number) =>
      rows.find(row => row.kind === kind && row.name === name && (level === undefined || row.level === level))!.id;
    return { ...api, idOf, rows };
  }

  test("every imported option's authoring copy saves back unchanged, and an unchanged save does not mark it edited", async () => {
    const { gm, rows, detail, replace } = await imported();
    for (const { id } of rows) {
      const before = await detail(gm, id);
      expect((await replace(gm, before, before.authoring!).expect(200)).body).toEqual(before);
    }
  });

  test("editing an imported class keeps its guards, choices and pending links, and reset restores the official version", async () => {
    const api = await imported();
    const { gm, member, home, idOf, detail, list, replace, official, reset } = api;
    const fighter = idOf("class", "Fighter");
    const before = await detail(gm, fighter);
    const priorLinks = await links(fighter);
    expect(priorLinks.some(link => link.target_id === null)).toBe(true);
    expect((await official(gm, fighter).expect(200)).body).toEqual(before.authoring);

    const edited = (await replace(gm, before, { ...before.authoring!, name: "Weapon Master" }).expect(200)).body as PcCatalogOptionDetail;
    expect(edited).toEqual({
      ...before, name: "Weapon Master", origin: "edited", revision: before.revision! + 1,
      authoring: { ...before.authoring, name: "Weapon Master" }, renamed: expect.objectContaining({ total: 0 }),
    });
    expect(await links(fighter)).toEqual(priorLinks);
    expect(await list(gm, { origin: "edited" })).toMatchObject({ total: 1, rows: [{ id: fighter, origin: "edited" }] });
    expect((await list(gm, { origin: "imported", q: "Weapon Master" })).total).toBe(0);
    expect((await official(gm, fighter).expect(200)).body).toEqual(before.authoring);
    const playerView = await detail(member, fighter, home.id);
    for (const key of ["authoring", "official", "placement", "derivedFromId"]) expect(playerView).not.toHaveProperty(key);

    // The missing feature arrives: the edited class links it in its place, under its guard and in its choice.
    await importCatalog({ late: true });
    const resolved = await detail(member, fighter, home.id);
    expect(resolved).toMatchObject({ name: "Weapon Master", choices: expect.arrayContaining([
      expect.objectContaining({ label: "Pick a surge", options: [expect.objectContaining({ level: 2 }), expect.objectContaining({ level: 19 })] }),
    ]) });
    const late = resolved.references.find(reference => reference.level === 19)!.option.id;
    await api.visibility(gm, late, true).expect(200);
    expect((await detail(member, fighter, home.id)).sections).toEqual([{ text: "See Hidden maneuver in the progression." }]);

    expect((await reset(gm, fighter).expect(200)).body).toMatchObject({ name: "Fighter", origin: "imported", revision: before.revision! + 2 });
    expect((await links(fighter)).map(link => link.target_key)).toEqual(priorLinks.map(link => link.target_key));
  });

  test("a reset keeps links that are still pending", async () => {
    const { gm, idOf, detail, replace, reset } = await imported();
    const fighter = idOf("class", "Fighter");
    const before = await detail(gm, fighter);
    const priorLinks = await links(fighter);
    await replace(gm, before, { kind: "class", name: "Rebuilt", description: "Nothing left." }).expect(200);
    expect((await links(fighter)).every(link => link.target_id === null)).toBe(true);
    expect((await reset(gm, fighter).expect(200)).body).toEqual({
      ...before, revision: before.revision! + 2, renamed: expect.objectContaining({ total: 0 }),
    });
    expect(await links(fighter)).toEqual(priorLinks);
  });

  test("dice, mastery and school awards survive renaming and duplication without changing their destinations", async () => {
    const { gm, create, detail, replace, duplicate } = await setup();
    const mastery = {
      kind: "proficiency", key: "mastery", label: "Mastery", count: 1, mastery: true,
      values: [{ value: "weapon:musket", label: "Musket" }],
    } satisfies PcCatalogChoiceInput;
    const book = {
      kind: "spell", key: "savant", label: "Savant", count: 2, destination: "book", level: 3,
      filter: { schools: ["divination"], classes: ["Wizard"], levels: [1, 2] },
    } satisfies PcCatalogChoiceInput;
    const inputs: PcCatalogCreateInput[] = [
      { ...globalOption, name: "Sneak", kind: "classFeature", metadata: { featureDice: [{ count: 1, faces: 6 }] } },
      { ...globalOption, name: "Diviner", kind: "subclass", choices: [mastery, book] },
      { ...globalOption, name: "Warrior", kind: "class", choices: [mastery] },
      { ...globalOption, name: "Master", choices: [mastery] },
    ];
    for (const input of inputs) {
      const { id } = await create(input);
      const before = await detail(gm, id);
      const edited = { ...before.authoring!, name: input.name + " revised" };
      await replace(gm, before, edited).expect(200);
      const saved = await detail(gm, id);
      const rules = { choices: input.choices ?? [], metadata: input.metadata ?? {} };
      expect(saved).toMatchObject({ ...rules, authoring: edited, revision: before.revision! + 1 });
      const copy = (await duplicate(gm, id).expect(201)).body as PcCatalogOptionDetail;
      expect(await detail(gm, copy.id)).toMatchObject({ ...rules, authoring: rules });
      const invalid = input.kind === "classFeature" ? [
        { metadata: { featureDice: [{ count: 0, faces: 6 }] } },
      ] : input.kind === "subclass" ? [
        { choices: [{ ...mastery, values: [{ value: "tool:musket", label: "Musket" }] }] },
        { choices: [{ ...mastery, linkedSave: "any" }] },
        { choices: [{ ...mastery, values: [{ ...mastery.values[0], category: "weapon" }] }] },
        { kind: "species", choices: [mastery] }, { kind: "classFeature", choices: [mastery] },
        { choices: [{ ...book, filter: { ...book.filter, schools: ["unknown"] } }] },
        { choices: [{ ...book, mode: "known" }] },
        { choices: [{ ...book, destination: undefined }] },
        { choices: [{ ...mastery, mastery: undefined }] },
      ] : [];
      for (const patch of invalid) await replace(gm, saved, { ...edited, ...patch }).expect(400);
      expect(await detail(gm, id)).toEqual(saved);
    }
  });

  test("class rules survive an import, an edit, a reset and a duplicate unchanged", async () => {
    const rules = {
      primaryAbilities: ["str", "dex"],
      spellcasting: {
        ability: "wis", progression: "custom", roundUp: true, slotsByLevel: [[2], [3, 1]], multiclassWeight: 0.5,
        preparation: "prepared", cantripsByLevel: [2, 3], countFormula: { ability: "wis", levelFactor: 0.5 }, ritualCasting: true,
      },
      resources: [{
        key: "runes", label: "Rune Charges", capacity: { kind: "formula", by: "classLevel", factor: 2, plus: 1, ability: "wis", minimum: 1 },
        recovery: [{ on: "long", kind: "all" }],
      }],
    } satisfies PcCatalogMetadata;
    await importCatalog({ rules });
    const { gm, list, detail, official, replace, reset, duplicate } = await setup();
    const fighter = (await list(gm, { kind: "class", q: "Fighter" })).rows[0].id;
    const original = await detail(gm, fighter);
    const { metadata, authoring } = original;
    expect(metadata).toMatchObject(rules);
    expect((await official(gm, fighter).expect(200)).body.metadata).toEqual(metadata);
    expect((await replace(gm, original, { ...authoring!, name: "Runeguard" }).expect(200)).body).toMatchObject({ origin: "edited", metadata });
    const copy = (await duplicate(gm, fighter).expect(201)).body as PcCatalogOptionDetail;
    expect(copy.metadata).toEqual(metadata);
    expect(copy.authoring!.metadata).toEqual(metadata);
    await replace(gm, await detail(gm, fighter), { ...authoring!, metadata: {} }).expect(200);
    expect((await reset(gm, fighter).expect(200)).body).toMatchObject({ origin: "imported", metadata });
  });

  test("prerequisite rules stay server-side and follow the prerequisites through edits, reset and duplicate", async () => {
    const api = await imported();
    const { gm, member, home, idOf, detail, list, replace, official, reset, duplicate } = api;
    const blast = idOf("optionalFeature", "Agonizing Blast");
    const alert = idOf("feat", "Alert");
    const stored = async (id: number) => (await dnd5ePool.execute<RowDataPacket[]>(
      "SELECT content, revision, locally_edited FROM dnd5e.pc_catalog_options WHERE id = ?", [id]))[0][0];
    const guardOf = async (id: number, key: string) => (await links(id)).find(link => link.target_key === key)!.position as number;
    // Clauses in upstream field order.
    const rule = (guard: number) => [{ requires: [guard], clauses: [
      { kind: "guidance", field: "spell", value: [{ choose: "level=0|class=Warlock", entry: "a Warlock Cantrip That Deals Damage" }] },
      { kind: "level", minimum: 2, class: { name: "Warlock", source: "XPHB" } },
    ] }];
    const importedRules = rule(await guardOf(blast, "class:warlock|xphb"));
    expect((await stored(blast)).content.prerequisiteRules).toEqual(importedRules);
    expect((await stored(alert)).content.prerequisiteRules).toEqual([]);

    // Never in a player or GM payload.
    const before = await detail(gm, blast);
    const payloads = [
      before, await detail(member, blast, home.id), (await official(gm, blast).expect(200)).body,
      await list(gm, { limit: 100 }), await list(member, { campaignId: home.id, limit: 100 }),
    ];
    for (const payload of payloads) expect(JSON.stringify(payload)).not.toContain("prerequisiteRules");

    // An unchanged save writes nothing.
    await replace(gm, before, before.authoring!).expect(200);
    expect(await stored(blast)).toMatchObject({ revision: before.revision, locally_edited: 0, content: expect.objectContaining({ prerequisiteRules: importedRules }) });

    // An unrelated edit keeps the rules, their guard moved to where its target now sits.
    const authoring = before.authoring!;
    const moved = { ...authoring, name: "Agonizing Strike", sections: [{ text: "House rule." }],
      references: [{ relation: "mention", optionId: alert }, ...authoring.references] };
    await replace(gm, before, moved).expect(200);
    const shifted = await guardOf(blast, "class:warlock|xphb");
    expect(shifted).not.toBe(importedRules[0].requires[0]);
    expect(await stored(blast)).toMatchObject({ locally_edited: 1, content: expect.objectContaining({ prerequisiteRules: rule(shifted) }) });

    // Changed prerequisite text, a dropped guard or a new kind invalidate them.
    const prerequisites = authoring.prerequisites!;
    const altered = [
      { ...moved, prerequisites: [{ ...prerequisites[0], text: "Warlock level 3+" }] },
      { ...moved, prerequisites: [{ ...prerequisites[0], requiresOptionIds: undefined }] },
      { ...moved, kind: "feat", families: undefined },
    ];
    for (const input of altered) {
      await reset(gm, blast).expect(200);
      expect((await stored(blast)).content.prerequisiteRules).toEqual(importedRules);
      await replace(gm, await detail(gm, blast), input).expect(200);
      expect((await stored(blast)).content).not.toHaveProperty("prerequisiteRules");
    }

    // Reset restores the official rules; a duplicate copies them with the links they point at.
    await reset(gm, blast).expect(200);
    expect((await stored(blast)).content.prerequisiteRules).toEqual(importedRules);
    const copy = (await duplicate(gm, blast).expect(201)).body as PcCatalogOptionDetail;
    expect((await stored(copy.id)).content.prerequisiteRules).toEqual(importedRules);
    expect((await links(copy.id))[importedRules[0].requires[0]]).toMatchObject({ target_key: "class:warlock|xphb" });
    expect(JSON.stringify(copy)).not.toContain("prerequisiteRules");
  });

  test("two catalog upserts keep an edited package and its homebrew copy, including guarded and pending offers", async () => {
    const rules = {
      spellcasting: { progression: "full", preparation: "prepared", bookByLevel: [6, 2], countByLevel: [4, 5] },
      arcaneRecovery: true, defenses: [{ category: "resistances", value: "cold", grantId: "ward" }],
    } satisfies PcCatalogMetadata;
    await importCatalog({ rules });
    const { gm, member, home, list, detail, replace, visibility, duplicate, reset } = await setup();
    const id = (await list(gm, { kind: "class", q: "Fighter" })).rows[0].id;
    const hidden = (await list(gm, { kind: "classFeature", q: "Action Surge", level: 2 })).rows[0].id;
    await visibility(gm, hidden, true).expect(200);
    const before = await detail(gm, id);
    const stored = before.authoring!;
    expect(stored.metadata).toMatchObject(rules);
    expect(stored.choices).toContainEqual(expect.objectContaining({
      label: "Pick a surge", optionIds: [hidden], pendingKeys: ["classFeature:action surge|fighter|xphb|19|xphb"],
    }));
    await replace(gm, before, stored).expect(200);
    expect(await detail(gm, id)).toEqual(before);
    const edit = {
      ...stored, metadata: { ...stored.metadata, groups: [{ id: "path", label: "Path", alternatives: [
        { id: "surge", label: "First path" }, { id: "training", label: "Second path" },
      ] }] },
      choices: [
        ...stored.choices.map(choice => choice.label === "Pick a surge" ? { ...choice, branch: { groupId: "path", alternativeId: "surge" } } : choice),
        { kind: "proficiency", key: "craft", label: "Craft", count: 1, branch: { groupId: "path", alternativeId: "training" },
          values: [{ category: "tool", value: "tool:pen", label: "Pen", rank: "proficient" }] },
      ],
    };
    await replace(gm, before, edit).expect(200);
    // The ordinary token editor can replace a sole value with a plain label. Its old key
    // must not silently acquire a different meaning for a character's saved answer.
    const stripped = edit.choices.map(choice => choice.key === "craft" ? { ...choice, values: [{ value: "ink", label: "Ink" }] } : choice);
    await replace(gm, await detail(gm, id), { ...edit, choices: stripped }).expect(400);
    expect((await detail(gm, id)).authoring).toEqual(edit);
    const copy = (await duplicate(gm, id, { name: "House guard" }).expect(201)).body as PcCatalogOptionDetail;
    expect(copy.placement?.hidden).toBe(true);
    await visibility(gm, copy.id, false).expect(200);
    const next = { ...rules, attunementLimit: 4 };
    for (let run = 0; run < 2; run++) {
      await importCatalog({ rules: next, revision: "errata" });
      expect((await detail(gm, id)).authoring).toEqual(edit);
      expect((await detail(gm, copy.id)).authoring).toEqual({ ...edit, name: "House guard", source: "homebrew" });
      for (const target of [id, copy.id]) {
        const player = await detail(member, target, home.id);
        expect(player).not.toHaveProperty("authoring");
        expect(player.sections).not.toContainEqual({ text: "See Hidden maneuver in the progression." });
        expect(player.choices.some(choice => choice.label === "Pick a surge")).toBe(false);
        expect(player.references.some(reference => reference.option.id === hidden)).toBe(false);
      }
    }
    await reset(gm, id).expect(200);
    expect((await detail(gm, id)).authoring).toEqual({ ...stored, metadata: { ...stored.metadata, ...next } });
    expect((await detail(gm, copy.id)).authoring!.choices).toEqual(edit.choices);
  });

  test("conflicting destinations, ambiguous groups and overlong tables never replace an option or its links", async () => {
    const { gm, idOf, detail, replace } = await imported();
    const id = idOf("class", "Fighter");
    const before = await detail(gm, id);
    const priorLinks = await links(id);
    const group = { id: "path", label: "Path", alternatives: [{ id: "one", label: "First" }, { id: "two", label: "Second" }] };
    for (const invalid of [
      { choices: [{ kind: "proficiency", key: "craft", label: "Craft", count: 1, values: [{ category: "tool", value: "save:cha", label: "Charisma" }] }] },
      { metadata: { groups: [group, group] } },
      { metadata: { spellcasting: { progression: "full", preparation: "prepared", bookByLevel: Array<number>(21).fill(2) } } },
    ]) {
      await replace(gm, before, { kind: "class", name: "Changed", description: "New text.", ...invalid }).expect(400);
      expect(await detail(gm, id)).toEqual(before);
      expect(await links(id)).toEqual(priorLinks);
    }
  });

  test("creating, editing and duplicating an option registers an unknown source as homebrew", async () => {
    const { http, gm, create, detail, replace, duplicate } = await setup();
    const option = await create({ ...globalOption, source: "TIDEVALE" });
    await replace(gm, option, { ...basic, source: "ASHVALE" }).expect(200);
    await duplicate(gm, option.id, { source: "FROSTVALE" }).expect(201);
    await replace(gm, await detail(gm, option.id), { ...basic, source: "REFUSED", parentId: missingId }).expect(400);
    const { sources } = (await asToken(http.get("/api/dnd5e/sources"), gm.token).expect(200)).body as { sources: Dnd5eSource[] };
    for (const code of ["TIDEVALE", "ASHVALE", "FROSTVALE"]) {
      expect(sources).toContainEqual(expect.objectContaining({ code, name: code, kind: "homebrew" }));
    }
    expect(sources.map(source => source.code)).not.toContain("REFUSED");
  });

  test("a pending key is accepted only for a link already waiting on that option", async () => {
    const { gm, idOf, detail, create, createRequest, replace } = await imported();
    const fighter = idOf("class", "Fighter");
    const before = await detail(gm, fighter);
    const priorLinks = await links(fighter);
    const pendingKey = before.authoring!.sections.flatMap(section => section.requiresPendingKeys ?? [])[0];
    expect(pendingKey).toBeTypeOf("string");
    const resolvedKey = priorLinks.find(link => link.target_id !== null)!.target_key as string;
    for (const key of ["feat:alert|xphb", resolvedKey]) {
      const refused = await replace(gm, before, { ...before.authoring!, sections: [{ text: "Forged.", requiresPendingKeys: [key] }] }).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ path: "sections.0.requiresPendingKeys" })]);
    }
    const choices = [{ kind: "catalog", key: "forged", label: "Forged", count: 1, optionIds: [], pendingKeys: ["feat:alert|xphb"] }];
    const refused = await replace(gm, before, { ...before.authoring!, choices }).expect(400);
    expect(refused.body.details).toEqual([expect.objectContaining({ path: "choices.0.pendingKeys" })]);
    expect(await detail(gm, fighter)).toEqual(before);
    expect(await links(fighter)).toEqual(priorLinks);
    // Another option's pending key is no use elsewhere, nor on a new option.
    const guarded = { ...globalOption, sections: [{ text: "Forged.", requiresPendingKeys: [pendingKey] }] };
    await createRequest(gm, guarded).expect(400);
    const homebrew = await create(globalOption);
    await replace(gm, homebrew, { ...basic, sections: guarded.sections }).expect(400);
    expect(await detail(gm, homebrew.id)).toEqual(homebrew);
  });

  test("a re-import refreshes the official version but leaves edited, deleted and repeated options alone unless forced", async () => {
    const api = await imported();
    const { gm, idOf, detail, detailRequest, replace, official, remove, list } = api;
    const surge = idOf("classFeature", "Action Surge", 2);
    const alert = idOf("feat", "Alert");
    const champion = idOf("subclass", "Champion");
    const snapshot = async () => (await dnd5ePool.execute<RowDataPacket[]>(
      "SELECT id, revision, updated_at, import_revision, official FROM dnd5e.pc_catalog_options ORDER BY id"))[0];
    const first = await snapshot();
    const firstLinks = await links(idOf("class", "Fighter"));
    // updated_at has whole seconds, so move it back to make an unwanted write show.
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET updated_at = '2020-01-01 00:00:00'");
    await importCatalog();
    expect(await snapshot()).toEqual(first.map(row => ({ ...row, updated_at: new Date(2020, 0, 1) })));
    expect(await links(idOf("class", "Fighter"))).toEqual(firstLinks);

    const original = await detail(gm, surge);
    await replace(gm, original, { ...original.authoring!, sections: [{ text: "House rule." }] }).expect(200);
    await remove(gm, alert).expect(204);
    await remove(gm, champion, { cascade: 1 }).expect(204);
    await importCatalog({ surge: "Official errata.", revision: "next-revision" });
    expect(await detail(gm, surge)).toMatchObject({ origin: "edited", sections: [{ text: "House rule." }] });
    expect((await official(gm, surge).expect(200)).body).toMatchObject({ sections: [{ text: "Official errata." }] });
    expect((await snapshot()).every(row => row.import_revision === "next-revision")).toBe(true);
    await detailRequest(gm, alert).expect(404);

    // A feature new to this import stays deleted with its subclass.
    await dnd5ePool.execute("DELETE FROM dnd5e.pc_catalog_options WHERE id = ?", [idOf("subclassFeature", "Improved Critical")]);
    await importCatalog({ surge: "Official errata.", force: true });
    expect((await list(gm, { q: "Improved Critical" })).total).toBe(0);
    expect(await detail(gm, surge)).toMatchObject({ origin: "imported", sections: [{ text: "Official errata." }] });
    await detailRequest(gm, alert).expect(404);
  });

  test("a duplicate is homebrew under the same parent, and deleting a parent needs a cascade", async () => {
    const { gm, member, home, idOf, detail, detailRequest, duplicate, replace, reset, official, remove, list } = await imported();
    const fighter = idOf("class", "Fighter");
    const champion = idOf("subclass", "Champion");
    const copy = (await duplicate(gm, champion, {}, home.id).expect(201)).body as PcCatalogOptionDetail;
    const original = await detail(gm, champion);
    expect(copy).toMatchObject({
      name: "Champion (copy)", source: "homebrew", origin: "homebrew", derivedFromId: champion, parent: { id: fighter },
      sections: original.sections, references: original.references, choices: original.choices,
      placement: { campaignId: home.id, campaignIds: [home.id], hidden: true },
    });
    await reset(gm, copy.id).expect(404);
    const elf = idOf("species", "Elf");
    const elves = (await duplicate(gm, elf, { name: "Star Elf", source: "IRONVALE" }).expect(201)).body as PcCatalogOptionDetail;
    expect(elves).toMatchObject({ name: "Star Elf", source: "IRONVALE", choices: (await detail(gm, elf)).choices, metadata: (await detail(gm, elf)).metadata });
    expect((await replace(gm, elves, elves.authoring!).expect(200)).body).toEqual(elves);
    await official(gm, elves.id).expect(409);
    await reset(gm, elves.id).expect(409);

    const before = await list(gm, { limit: 100 });
    const refused = await remove(gm, fighter).expect(409);
    expect(refused.body.details.descendants).toBeGreaterThan(1);
    expect(await list(gm, { limit: 100 })).toEqual(before);
    await remove(gm, fighter, { cascade: 1 }).expect(204);
    for (const id of [fighter, champion, idOf("subclassFeature", "Improved Critical")]) {
      await detailRequest(gm, id).expect(404);
      expect(await findAssignablePcOption({ optionId: id, campaignId: home.id })).toBeNull();
    }
    expect((await list(gm, { limit: 100 })).rows.map(row => row.id)).not.toContain(champion);
    await detailRequest(gm, copy.id, home.id).expect(404);
    expect((await list(member, { campaignId: home.id, q: "Action Surge", kind: "classFeature" })).total).toBe(0);
  });

  test("deleting a class counts its subclass and the features at every level below it", async () => {
    const { gm, home, create, detail, detailRequest, remove } = await setup();
    const runeguard = await create({ kind: "class", name: "Runeguard", description: "Carves runes." }, home.id);
    const feature = await create({ kind: "classFeature", name: "Rune Carving", description: "Carve.", parentId: runeguard.id, level: 1 }, home.id);
    const stonebound = await create({ kind: "subclass", name: "Stonebound", description: "Stone.", parentId: runeguard.id, level: 3 }, home.id);
    const deeper = await create({ kind: "subclassFeature", name: "Stone Skin", description: "Hard.", parentId: stonebound.id, level: 3 }, home.id);
    expect(await detail(gm, stonebound.id, home.id)).toMatchObject({ parent: { id: runeguard.id } });
    const refused = await remove(gm, runeguard.id, { campaignId: home.id }).expect(409);
    expect(refused.body.details.descendants).toBe(3);
    await remove(gm, runeguard.id, { campaignId: home.id, cascade: 1 }).expect(204);
    for (const id of [runeguard.id, feature.id, stonebound.id, deeper.id]) await detailRequest(gm, id, home.id).expect(404);
  });

  test("a cascade with an expected count deletes only when the count is exactly the real one", async () => {
    const { gm, away, create, detailRequest, remove, setCampaigns } = await setup();
    const runeguard = await create({ kind: "class", name: "Runeguard", description: "Carves runes." });
    const feature = await create({ kind: "classFeature", name: "Rune Carving", description: "Carve.", parentId: runeguard.id, level: 1 });
    const nested = await create({ kind: "classFeature", name: "Deep Carving", description: "Deeper.", parentId: feature.id, level: 2 });
    const elsewhere = await create({ kind: "classFeature", name: "Away Rune", description: "Other table.", parentId: runeguard.id, level: 1 });
    await setCampaigns(gm, elsewhere.id, [away.id]).expect(200);
    const all = [runeguard.id, feature.id, nested.id, elsewhere.id];
    // The home campaign lists one child (what a dialog would show); the server counts all three below it.
    const tooLow = await remove(gm, runeguard.id, { cascade: 1, expected: 1 }).expect(409);
    expect(tooLow.body.details.descendants).toBe(3);
    const tooHigh = await remove(gm, runeguard.id, { cascade: 1, expected: 4 }).expect(409);
    expect(tooHigh.body.details.descendants).toBe(3);
    for (const id of all) await detailRequest(gm, id, id === elsewhere.id ? away.id : undefined).expect(200);
    await remove(gm, runeguard.id, { cascade: 1, expected: 3 }).expect(204);
    for (const id of all) await detailRequest(gm, id, id === elsewhere.id ? away.id : undefined).expect(404);
  });

  test("a deleted or moved link target survives an edit but cannot be linked anew", async () => {
    const { gm, home, away, create, createRequest, detail, replace, remove, setCampaigns } = await setup();
    const [secret, moved] = await Promise.all(["Secret", "Moved"].map(name => create({ ...globalOption, name })));
    const sections = [{ text: "Guarded.", requiresOptionIds: [secret.id, moved.id] }];
    const owner = await create({ ...globalOption, sections });
    await remove(gm, secret.id).expect(204);
    await setCampaigns(gm, moved.id, [away.id]).expect(200);
    const { authoring } = await detail(gm, owner.id);
    expect(authoring).toEqual(owner.authoring);
    await replace(gm, owner, { ...authoring!, name: "Renamed" }).expect(200);
    expect((await detail(gm, owner.id)).authoring).toEqual({ ...authoring, name: "Renamed" });
    for (const { id } of [secret, moved]) {
      await createRequest(gm, { ...globalOption, sections: [{ text: "New.", requiresOptionIds: [id] }] }, home.id).expect(400);
      await replace(gm, await detail(gm, owner.id), { ...authoring!, parentId: id }).expect(400);
    }
  });

  test("options are placed per campaign, with a library default each campaign can override", async () => {
    const { http, gm, member, outsider, home, away, create, createRequest, detail, detailRequest, visibility, setCampaigns, list } = await setup();
    const campaigns = async (id: number, campaignId?: number) => (await asToken(
      http.get(`${mount}/${id}/campaigns`).query(campaignId === undefined ? {} : { campaignId }), gm.token).expect(200)).body as unknown;
    const option = await create(globalOption);
    expect(await campaigns(option.id)).toEqual({ campaignIds: null });
    await visibility(gm, option.id, true, home.id).expect(200);
    await detailRequest(member, option.id, home.id).expect(404);
    await detail(outsider, option.id, away.id);
    expect((await detail(gm, option.id, home.id)).placement).toEqual({ campaignId: null, hidden: true, libraryHidden: false, overridden: true });

    const answer = await setCampaigns(gm, option.id, [away.id], home.id).expect(200);
    expect(answer.body).toEqual({ option: null });
    expect(await campaigns(option.id, away.id)).toEqual({ campaignIds: [away.id] });
    await detailRequest(gm, option.id).expect(404);
    await detailRequest(member, option.id, home.id).expect(404);
    await detail(outsider, option.id, away.id);
    expect((await list(member, { campaignId: home.id })).total).toBe(0);
    await setCampaigns(gm, option.id, [2_147_483_647], away.id).expect(400);
    await setCampaigns(gm, option.id, [], away.id).expect(400);
    await setCampaigns(gm, option.id, null, away.id).expect(200);
    await detail(member, option.id, home.id);

    const hidden = await create({ ...basic, placement: { campaignIds: [home.id, away.id], hidden: true } }, home.id);
    expect(hidden.placement).toEqual({ campaignId: home.id, hidden: true, campaignIds: [home.id, away.id].sort((a, b) => a - b) });
    await createRequest(gm, { ...basic, placement: { campaignIds: [away.id], hidden: true } }, home.id).expect(400);
    await asToken(http.put(`${mount}/${hidden.id}/visibility`).query({ campaignId: home.id }), gm.token)
      .send({ scope: "library", hidden: false }).expect(400);
  });

  test("a create that repeats a campaign in its placement lists it once and can link to options there", async () => {
    const { home, create } = await setup();
    const local = await create(basic, home.id);
    const created = await create({
      ...basic, placement: { campaignIds: [home.id, home.id], hidden: false }, references: [{ relation: "mention", optionId: local.id }],
    }, home.id);
    expect(created).toMatchObject({ placement: { campaignIds: [home.id], hidden: false }, references: [{ option: { id: local.id } }] });
  });

  test("a forced import does not change the kind of an option that others still link to", async () => {
    const { gm, member, home, idOf, detail, replace, create, remove } = await imported();
    const alert = idOf("feat", "Alert");
    await replace(gm, await detail(gm, alert), { kind: "class", name: "Sentinel", description: "Now a class." }).expect(200);
    const subclass = await create({ kind: "subclass", name: "Watcher", description: "Keep watch.", parentId: alert, placement: "global" });
    await importCatalog({ force: true, failures: [{ key: "feat:alert|xphb", message: expect.stringContaining("cannot change kind") }] });
    expect(await detail(member, subclass.id, home.id)).toMatchObject({ parent: { id: alert, kind: "class", origin: "edited" } });

    // A deleted option no longer holds its target's kind.
    await remove(gm, subclass.id).expect(204);
    await importCatalog({ force: true });
    expect(await detail(gm, alert)).toMatchObject({ kind: "feat", name: "Alert", origin: "imported" });
    await replace(gm, await detail(gm, alert), { kind: "class", name: "Sentinel", description: "Now a class." }).expect(200);

    // Agonizing Blast comes after Alert, and its own reset drops the link that blocked Alert.
    const blast = idOf("optionalFeature", "Agonizing Blast");
    const original = await detail(gm, blast);
    await replace(gm, original, { ...original.authoring!, references: [{ relation: "mention", optionId: alert }] }).expect(200);
    await importCatalog({ force: true });
    expect(await detail(gm, alert)).toMatchObject({ kind: "feat", origin: "imported" });
    expect(await detail(gm, blast)).toMatchObject({ origin: "imported" });
  });

  test("a forced import of part of the catalog does not put an option below itself", async () => {
    const { gm, idOf, detail, replace } = await imported();
    const initiate = idOf("feat", "Magic Initiate");
    const cleric = idOf("feat", "Magic Initiate – Cleric");
    await replace(gm, await detail(gm, initiate), { kind: "feat", name: "Magic Initiate", description: "No variants." }).expect(200);
    await replace(gm, await detail(gm, cleric), { kind: "feat", name: "Cleric Initiate", description: "On its own." }).expect(200);
    await replace(gm, await detail(gm, initiate), { kind: "feat", name: "Magic Initiate", description: "Now below it.", parentId: cleric }).expect(200);
    const before = await detail(gm, cleric);
    await importCatalog({ force: true, only: "feat:magic initiate; cleric|xphb", failures: [
      { key: "feat:magic initiate; cleric|xphb", message: expect.stringContaining("cycle") },
    ] });
    expect(await detail(gm, cleric)).toEqual(before);
    await importCatalog({ force: true });
    expect(await detail(gm, cleric)).toMatchObject({ parent: { id: initiate }, origin: "imported" });
  });

  test("a reset waits for a concurrent kind change of its parent instead of linking to the old kind", async () => {
    const { gm, member, home, idOf, detail, replace, reset } = await imported();
    const fighter = idOf("class", "Fighter");
    const champion = idOf("subclass", "Champion");
    await replace(gm, await detail(gm, champion), { kind: "subclass", name: "Detached", description: "On its own." }).expect(200);
    const other = await dnd5ePool.getConnection();
    try {
      await other.beginTransaction();
      await other.execute("UPDATE dnd5e.pc_catalog_options SET kind = 'feat' WHERE id = ?", [fighter]);
      const pending = reset(gm, champion).then(answer => answer);
      await vi.waitFor(async () => {
        const [rows] = await other.query<RowDataPacket[]>("SELECT 1 FROM performance_schema.data_lock_waits");
        expect(rows.length).toBeGreaterThan(0);
      }, { timeout: 10_000 });
      await other.commit();
      expect((await pending).status).toBe(200);
    } finally {
      await other.rollback();
      other.release();
    }
    expect((await links(champion)).find(link => link.relation === "parent")).toMatchObject({ target_kind: "class", target_id: null });
    expect(await detail(member, champion, home.id)).toMatchObject({ name: "Champion", origin: "imported" });
  });

  test("a forced import leaves the revision of an unchanged deleted option alone", async () => {
    const { gm, idOf, remove } = await imported();
    const alert = idOf("feat", "Alert");
    await remove(gm, alert).expect(204);
    await importCatalog({ force: true });
    const [[row]] = await dnd5ePool.execute<RowDataPacket[]>(
      "SELECT revision, deleted_at IS NOT NULL AS deleted FROM dnd5e.pc_catalog_options WHERE id = ?", [alert]);
    expect(row).toEqual({ revision: 1, deleted: 1 });
  });

  test("a lineage choice cannot offer a pending link to another kind of option", async () => {
    const { gm, idOf, detail, replace } = await imported();
    const fighter = idOf("class", "Fighter");
    const before = await detail(gm, fighter);
    const pendingKeys = before.authoring!.choices.flatMap(choice => "optionIds" in choice ? choice.pendingKeys ?? [] : []);
    expect(pendingKeys).toHaveLength(1);
    const choices = [{ kind: "lineage", key: "x", label: "X", count: 1, optionIds: [], pendingKeys }];
    await replace(gm, before, { ...before.authoring!, choices }).expect(400);
    expect(await detail(gm, fighter)).toEqual(before);
  });

  test("an unusable source code is reported on the source field, and a null duplicate body is refused", async () => {
    const { http, gm, create, createRequest } = await setup();
    const refused = await createRequest(gm, { ...globalOption, source: ".." }).expect(400);
    expect(refused.body.details).toEqual([expect.objectContaining({ path: "source" })]);
    const { id } = await create(globalOption);
    await asToken(http.post(`${mount}/${id}/duplicate`), gm.token).set("Content-Type", "application/json").send("null").expect(400);
    await asToken(http.post(`${mount}/${id}/duplicate`), gm.token).expect(201);
  });

  test("a player is refused every lifecycle route", async () => {
    const { http, member, home, create } = await setup();
    const { id } = await create(globalOption);
    for (const [method, path] of [
      ["get", "/official"], ["get", "/campaigns"], ["put", "/campaigns"], ["post", "/reset"], ["post", "/duplicate"], ["delete", ""],
    ] as const) {
      const answer = await asToken(http[method](`${mount}/${id}${path}`).query({ campaignId: home.id }), member.token);
      expect(answer.status, `${method} ${path}`).toBe(403);
    }
  });
});
