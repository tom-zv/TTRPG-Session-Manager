import type { ResultSetHeader } from "mysql2/promise";
import { expect, test } from "vitest";
import type { PcEligibilityPage } from "shared/DTO/pcCatalog/eligibility.js";
import type { PcCatalogEdition, PcCatalogKind, PcCatalogPage, PcCatalogRelationKind } from "shared/DTO/pcCatalog/types.js";
import { dnd5ePool } from "src/db.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const mount = "/api/dnd5e/pc-options";
const url = `${mount}/eligible`;
const ids = (page: PcCatalogPage) => page.rows.map(row => row.id);
const minimum = (level: number, requires: number[] = []) =>
  [{ requires, clauses: [{ kind: "level", minimum: level }] }];
const family = (key: string, level: number, families: string[], sources?: string[]) =>
  ({ key, level, label: key, kind: "optionalFeature", count: 1, filter: { families, sources } });

async function setup() {
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const scope = { campaignId: campaign.id };
  const post = (body: object, token = player.token) =>
    asToken(http.post(url).query(scope), token).send({ classes: [], ...body });
  const preview = async (body: object, token?: string) => (await post(body, token).expect(200)).body as PcEligibilityPage;
  const list = async (query: object) =>
    (await asToken(http.get(mount).query({ ...scope, ...query }), player.token).expect(200)).body as PcCatalogPage;
  return { http, gm, player, scope, post, preview, list };
}

// Hand-authored live JSON, independent of the importer's normalization and of the GM write projection.
async function option(name: string, extra: {
  kind?: PcCatalogKind; source?: string; level?: number; families?: string[]; hidden?: boolean;
  key?: string; officialName?: string; rules?: unknown; prerequisites?: unknown; choices?: unknown[]; edition?: PcCatalogEdition | null;
  repeatable?: boolean;
} = {}) {
  const content = {
    sections: [], metadata: extra.repeatable ? { repeatable: true } : {}, choices: extra.choices ?? [],
    prerequisites: extra.prerequisites, prerequisiteRules: extra.rules,
  };
  const [result] = await dnd5ePool.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.pc_catalog_options
      (kind, name, source, edition, level, families, is_hidden, import_key, official, search_text, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
    [extra.kind ?? "feat", name, extra.source ?? "XPHB", extra.edition === undefined ? "2024" : extra.edition, extra.level ?? null, JSON.stringify(extra.families ?? []),
      extra.hidden ? 1 : 0, extra.key ?? null, extra.officialName ? JSON.stringify({ name: extra.officialName }) : null,
      JSON.stringify(content)],
  );
  return result.insertId;
}

async function link(owner: number, position: number, relation: PcCatalogRelationKind, kind: PcCatalogKind, target: number | null, level?: number) {
  await dnd5ePool.execute(
    `INSERT INTO dnd5e.pc_catalog_relations (option_id, position, relation, target_kind, target_id, target_key, level)
     VALUES (?, ?, ?, ?, ?, ?, ?)`, [owner, position, relation, kind, target, target === null ? "feat:pending|phb" : null, level ?? null],
  );
}

test("only a campaign viewer can preview a bounded draft with reconciled history and server-owned rules", async () => {
  const { http, scope, gm, post } = await setup();
  await http.post(url).query(scope).send({ classes: [] }).expect(401);
  await post({}, (await createPlayer()).token).expect(404);
  await asToken(http.post(url), gm.token).send({ classes: [] }).expect(400);
  await asToken(http.post(url).query({ campaignId: 0 }), gm.token).send({ classes: [] }).expect(400);
  for (const body of [
    { ids: [0] }, { ids: Array(501).fill(1) }, { excludeIds: [2_147_483_648] }, { limit: 101 }, { offset: -1 },
    { sources: Array(101).fill("XPHB") }, { families: [""] }, { includeUnmet: "yes" },
    { classes: [{ id: "w", level: 2, catalogId: -1 }] }, { classes: [{ id: "w", level: 1 }, { id: "w", level: 1 }] },
    { classes: [{ id: "w", level: 20 }, { id: "f", level: 1 }] },
    { classes: [{ id: "w", level: 2 }], levels: [{ level: 1, classId: "w" }] },
    { classes: [{ id: "w", level: 1 }], levels: [{ level: 1, classId: "f" }] },
    { choice: { owner: "class:w", optionId: 1, key: "pick", classLevel: 20 } },
    { picks: [{ owner: "class:w", optionId: 1, key: "pick", targetId: -1 }] }, { prerequisiteRules: [] },
  ]) {
    const response = await post(body).expect(400);
    expect(response.body.details).toEqual([expect.objectContaining({ path: Object.keys(body).at(-1) })]);
  }
});

test("Custom Lineage offers feats with or without families and reveals unmet feats only on deliberate search", async () => {
  const { preview, post } = await setup();
  const key = "custom-lineage-feat";
  const optionId = await option("Custom Lineage", { kind: "species", source: "TCE", choices: [
    { kind: "feat", key, label: "Choose a feat", count: 1, filter: { families: [] } },
  ] });
  const plain = await option("First Gift");
  const origin = await option("Origin Gift", { families: ["O"] });
  const later = await option("Later Gift", { families: ["G"], rules: minimum(4) });
  await option("Hidden Gift", { hidden: true });
  await option("Other Gift", { kind: "optionalFeature" });
  const request = { classes: [{ id: "c", level: 1 }], choice: { owner: "species", optionId, key }, kind: "feat", families: [], sources: [] };
  const page = await preview(request);
  expect(ids(page)).toEqual([plain, origin]);
  expect(page).toMatchObject({ total: 2, unmetHidden: true, unmetIds: [] });
  const searched = await preview({ ...request, q: "gift", includeUnmet: true, excludeIds: [origin] });
  expect(ids(searched)).toEqual([plain, later]);
  expect(searched).toMatchObject({ total: 2, unmetHidden: false, unmetIds: [later] });
  await post({ ...request, choice: { ...request.choice, key: "feats-1-any" } }).expect(404);
});

test("both roles page after family, source, chip, exclusion and prerequisite checks across more than 100 earlier misses", async () => {
  const { gm, player, preview, list } = await setup();
  const owner = await option("Renamed", { kind: "class", key: "class:warlock|xphb",
    choices: [family("invocations", 2, ["EI", "EI2", "EI3"], ["XPHB", "TCE", "PHB"])] });
  const base = { kind: "optionalFeature", level: 5 } as const;
  const misses: number[] = [];
  for (let i = 0; i < 101; i++) {
    misses.push(await option("A Boon", { ...base, families: ["EI"], rules: minimum(5) }));
  }
  const extra = { ...base, families: ["EI2"], source: "TCE", rules: [] };
  const first = await option("Z Boon", extra);
  const second = await option("Z Boon", { ...extra, families: ["EI"] });
  const excluded = await option("A Boon", extra);
  await option("A Boon", { ...extra, families: ["EI3"] });
  await option("A Boon", { ...extra, source: "PHB" });
  await option("A Boon", { ...extra, families: ["ei"] });
  await option("A Boon", { ...extra, source: "tce" });
  const request = {
    classes: [{ id: "w", level: 2, catalogId: owner }], choice: { owner: "class:w", optionId: owner, key: "invocations" },
    families: ["EI", "EI2", "ei"], sources: ["XPHB", "TCE", "tce"], excludeIds: [excluded], limit: 1, edition: "2024",
  };
  for (const { token } of [player, gm]) {
    const page = await preview(request, token);
    expect(page).toMatchObject({ total: 2, offset: 0, limit: 1, unmetHidden: true, unmetIds: [] });
    expect(ids(page)).toEqual([first]);
    expect(ids(await preview({ ...request, offset: 1 }, token))).toEqual([second]);
    expect(await preview({ ...request, offset: 2 }, token)).toMatchObject({ rows: [], total: 2, unmetHidden: true });
    const searched = await preview({ ...request, q: "boon", includeUnmet: true, offset: 100, limit: 2 }, token);
    expect(searched).toMatchObject({ total: 103, unmetHidden: false, unmetIds: [misses[100]] });
    expect(ids(searched)).toEqual([misses[100], first]);
    expect(await preview({ ...request, q: "A Boon", includeUnmet: true }, token))
      .toMatchObject({ total: 101, unmetIds: [misses[0]] });
    expect(await preview({ ...request, source: "TCE", level: 5 }, token)).toMatchObject({ total: 2, unmetHidden: false });
    expect(await preview({ ...request, level: 2 }, token)).toMatchObject({ total: 0, unmetHidden: false });
    expect(ids(await preview({ ...request, ids: [...misses, second] }, token))).toEqual([second]);
  }
  expect((await list({ level: 5, kind: base.kind, source: "XPHB" })).total).toBe(101);
  expect((await list({ level: 2, kind: base.kind })).total).toBe(0);
});

test("a hidden parent, guarded alternative or pending relation cannot signal through rows, search, tags or the omission hint", async () => {
  const { gm, player, preview, list, post } = await setup();
  const hidden = await option("Secret", { hidden: true });
  const child = await option("Child", { rules: minimum(8), choices: [family("pick", 2, ["EI"])] });
  await link(child, 0, "parent", "feat", hidden);
  const open = await option("Open");
  const guarded = async (name: string, target: number | null, text: string) => {
    const id = await option(name, { rules: [...minimum(9), ...minimum(6, [2, 4])], prerequisites: [{ text, requires: [2, 4] }] });
    await link(id, 2, "mention", "feat", open);
    await link(id, 4, "mention", "feat", target);
    return id;
  };
  const opaque = await guarded("Veil", child, "secret needle");
  const pending = await guarded("Wait", null, "pending needle");
  const visible = await guarded("Shown", open, "public needle");
  for (const { token } of [player, gm]) {
    const request = { ids: [hidden, child, pending, opaque] };
    const page = await preview(request, token);
    expect(ids(page)).toEqual([pending, opaque]);
    expect(page).toMatchObject({ total: 2, unmetIds: [], unmetHidden: false });
    expect(JSON.stringify(page)).not.toMatch(/placement|rules|requires|needle|positions|prerequisite/i);
    expect(await preview({ ...request, includeUnmet: true }, token)).toEqual(page);
    // A pending guard hides no text: picker search finds it as ordinary search does, and it stays untagged (unknown).
    for (const includeUnmet of [false, true]) {
      const found = await preview({ q: "pending needle", includeUnmet }, token);
      expect(ids(found)).toEqual([pending]);
      expect(found).toMatchObject({ total: 1, unmetIds: [], unmetHidden: false });
    }
    for (const q of ["secret needle", "invented needle"]) {
      expect(await preview({ q }, token)).toMatchObject({ total: 0, unmetHidden: false, unmetIds: [] });
      expect(await preview({ q, includeUnmet: true }, token)).toMatchObject({ total: 0, unmetHidden: false, unmetIds: [] });
    }
    expect(await preview({ q: "public needle" }, token)).toMatchObject({ total: 0, unmetHidden: true });
    expect(await preview({ q: "public needle", includeUnmet: true }, token)).toMatchObject({ total: 1, unmetIds: [visible] });
    expect(await preview({ q: "public needle", match: "name" }, token)).toMatchObject({ total: 0, unmetHidden: false });
    const bound = (optionId: number) => post({ choice: { owner: "feature:f", optionId, key: "pick" } }, token).expect(404);
    expect((await bound(child)).body).toEqual((await bound(2_147_483_647)).body);
  }
  expect(ids(await list({ q: "secret needle" }))).toEqual([]);
  expect(ids(await list({ q: "pending needle" }))).toEqual([pending]);
  expect(ids(await list({ q: "public needle" }))).toEqual([visible]);
});

test("explicit options keep printed order and use the award prefix, including a nested feature awarded by its class", async () => {
  const { preview, post } = await setup();
  const ascendant = await option("Ascendant", { rules: [{ requires: [], clauses: [
    { kind: "level", minimum: 5, class: { name: "Warlock", source: "XPHB" } },
  ] }] });
  const fourth = await option("Fourth", { rules: minimum(4) });
  const free = await option("Free");
  const outside = await option("Outside");
  const choices = [{ kind: "catalog", key: "pick", label: "Pick", count: 1, positions: [1, 2, 3] }];
  const feature = await option("Nested", { kind: "classFeature", choices });
  const warlock = await option("GM rename", { kind: "class", key: "class:warlock|xphb", choices: [
    { ...choices[0], level: 2 }, { ...choices[0], key: "future", level: 6 },
  ] });
  for (const id of [warlock, feature]) {
    await link(id, 1, "mention", "feat", fourth);
    await link(id, 2, "mention", "feat", free);
    await link(id, 3, "mention", "feat", ascendant);
  }
  await link(warlock, 4, "progression", "classFeature", feature, 2);
  const fighter = await option("Warlock", { kind: "class", key: "class:fighter|phb" });
  const classes = [{ id: "w", level: 5, catalogId: warlock }, { id: "f", level: 3, catalogId: fighter }];
  const choice = { owner: "class:w", optionId: warlock, key: "pick" };
  const history = (order: string) => [...order].map((classId, i) => ({ classId, level: i + 1 }));
  const early = { classes, choice, levels: history("wwfffwww"), ids: [outside, ascendant, free, fourth] };
  expect(ids(await preview(early))).toEqual([free]);
  const later = await preview({ ...early, levels: history("fffwwwww") });
  expect(ids(later)).toEqual([fourth, free]);
  expect(later.unmetHidden).toBe(true);
  expect(ids(await preview({ classes, choice }))).toEqual([fourth, free]);
  const tagged = await preview({ ...early, includeUnmet: true });
  expect(ids(tagged)).toEqual([fourth, free, ascendant]);
  expect(tagged.unmetIds).toEqual([fourth, ascendant]);
  expect(ids(await preview({ classes, ids: [ascendant, fourth] }))).toEqual([ascendant, fourth]);
  expect(ids(await preview({ classes, choice, ids: [outside, free] }))).toEqual([free]);
  expect(ids(await preview({ classes, choice, ids: [] }))).toEqual([]);
  const nested = { owner: "feature:n", optionId: feature, key: "pick", from: { owner: "class:w" } };
  expect(await preview({ ...early, choice: nested, includeUnmet: true })).toEqual(tagged);
  await post({ classes, choice: { ...choice, key: "future" } }).expect(404);
  await post({ classes, choice: { ...choice, owner: "class:f" } }).expect(404);
  await post({ classes, choice: { ...nested, from: { owner: "class:f" } } }).expect(404);
});

test("a Warcraft Warlock sees revised invocations at the required level, even after a GM rename", async () => {
  const { preview } = await setup();
  const catalogId = await option("Renamed", { kind: "class", source: "WoW", key: "class:warlock|wow" });
  const invocation = await option("Thirsting Blade", { kind: "optionalFeature", families: ["EI"], rules: [{
    requires: [], clauses: [{ kind: "level", minimum: 5, class: { name: "Warlock", source: "XPHB" } }],
  }] });
  const offered = async (level: number) => ids(await preview({ ids: [invocation], classes: [{ id: "w", level, catalogId }] }));
  expect(await offered(4)).toEqual([]);
  expect(await offered(5)).toEqual([invocation]);
});

test("a renamed subclass uses its canonical short name, class parent and printing, leaving unavailable evidence unknown", async () => {
  const { preview } = await setup();
  const fighter = await option("Renamed fighter", { kind: "class", key: "class:fighter|phb" });
  const rune = await option("Renamed rune", { kind: "subclass", key: "subclass:rune knight|fighter|phb|tce", officialName: "Rune Knight (Fighter)" });
  const champion = await option("Rune Knight", { kind: "subclass", key: "subclass:champion|fighter|phb|phb" });
  const hidden = await option("Hidden", { kind: "subclass", key: "subclass:hidden|fighter|phb|phb", hidden: true });
  for (const id of [rune, champion, hidden]) await link(id, 0, "parent", "class", fighter);
  const hill = (name: string, source: string) => option(name, { rules: [{ requires: [], clauses: [{
    kind: "level", minimum: 7, class: { name: "Fighter" }, subclass: { name, source },
  }] }] });
  const short = await hill("Rune Knight", "TCE");
  const full = await hill("Rune Knight (Fighter)", "TCE");
  const other = await hill("Rune Knight", "PHB");
  const check = (subclassId?: number | null) => preview({ ids: [short, full, other], includeUnmet: true,
    classes: [{ id: "f", level: 7, catalogId: fighter, subclassId }] });
  expect((await check(rune)).unmetIds).toEqual([other]);
  expect((await check(champion)).unmetIds).toEqual([short, full, other]);
  expect((await check()).unmetIds).toEqual([short, full, other]);
  expect((await check(null)).unmetIds).toEqual([]);
  expect((await check(hidden)).unmetIds).toEqual([]);
});

test("a free discipline excludes grants and other slots' held or pending picks even under search, but can replay its own", async () => {
  const { gm, player, preview, post } = await setup();
  const monk = await option("Monk", { kind: "class", key: "class:monk|phb" });
  const slot = (level: number) => `optionalfeatureProgression-1-${level}`;
  const optionId = await option("Four Elements", { kind: "subclass", key: "subclass:four elements|monk|phb|phb",
    choices: [3, 6, 11].map(level => family(slot(level), level, ["ED"])) });
  await link(optionId, 0, "parent", "class", monk);
  const discipline = { kind: "optionalFeature" as const, families: ["ED"] };
  const grant = await option("Art A", discipline);
  const held = await option("Art B", discipline);
  const pending = await option("Art C", discipline);
  const own = await option("Art D", discipline);
  const next = await option("Art E", { ...discipline, rules: minimum(17) });
  await link(optionId, 1, "grant", "optionalFeature", grant, 3);
  const at = (level: number) => ({ owner: "subclass:m", optionId, key: slot(level) });
  const request = {
    classes: [{ id: "m", level: 11, catalogId: monk, subclassId: optionId }], choice: at(11),
    picks: [{ ...at(3), targetId: held }, { ...at(6), targetId: pending }, { ...at(11), targetId: own }],
  };
  const fighter = await option("Fighter", { kind: "class", key: "class:fighter|phb" });
  await post({ ...request, classes: [{ ...request.classes[0], catalogId: fighter }] }).expect(404);
  for (const { token } of [player, gm]) {
    const page = await preview(request, token);
    expect(ids(page)).toEqual([own]);
    expect(page).toMatchObject({ total: 1, unmetHidden: true });
    const revealed = await preview({ ...request, q: "Art", includeUnmet: true }, token);
    expect(ids(revealed)).toEqual([own, next]);
    expect(revealed).toMatchObject({ total: 2, unmetIds: [next], unmetHidden: false });
    expect(await preview({ ...request, ids: [grant, held, pending] }, token)).toMatchObject({ total: 0, unmetHidden: false });
  }
});

test("the edition filter reads the book of an option that stores no edition, and lists homebrew without one under both", async () => {
  const { preview, list } = await setup();
  const none = (name: string, source: string) => option(name, { edition: null, source });
  const adept = await none("Adept of the Cauldron", "tce");
  const mark = await none("Dragonmark of the Forge", "EFA");
  const house = await none("House Gift", "homebrew");
  const older = await option("Older Gift", { edition: "2014", source: "PHB" });
  const newer = await option("Reprinted Gift", { edition: "2024", source: "TCE" });
  for (const read of [
    (query: object) => list({ kind: "feat", ...query }),
    (query: object) => preview({ kind: "feat", ...query }),
  ]) {
    expect(ids(await read({ edition: "2024" }))).toEqual([mark, house, newer]);
    expect(ids(await read({ edition: "2014" }))).toEqual([adept, house, older]);
    expect(await read({ edition: "2024", limit: 1, offset: 2 })).toMatchObject({ total: 3, rows: [{ id: newer }] });
  }
});

test("a family choice lists the award edition's printing of a same-named option and keeps every other one", async () => {
  const { preview } = await setup();
  const metamagic = (name: string, edition: PcCatalogEdition | null, extra: Parameters<typeof option>[1] = {}) => option(name, {
    kind: "optionalFeature", families: ["MM"], edition, source: edition === "2014" ? "PHB" : "XPHB",
    key: `optionalFeature:${name.toLowerCase()}|${edition}`, ...extra,
  });
  const key = "optionalfeatureProgression-1-2";
  const owner = (edition: PcCatalogEdition | null) => option(`Metamagic ${edition}`, {
    kind: "classFeature", edition, key: `classFeature:metamagic|sorcerer|${edition}`, choices: [family(key, 2, ["MM"])],
  });
  const [newer, older] = await Promise.all([owner("2024"), owner("2014")]);
  const unread = await option("Metamagic of an unknown book", {
    kind: "classFeature", edition: null, source: "WoW", key: "classFeature:metamagic|sorcerer|wow", choices: [family(key, 2, ["MM"])],
  });
  const careful = await metamagic("Careful", "2024");
  const oldCareful = await metamagic("Careful", "2014");
  const brace = await metamagic("Brace", "2014");
  const behindHidden = await metamagic("Distant", "2014");
  await metamagic("Distant", "2024", { hidden: true });
  const otherFamily = await metamagic("Subtle", "2014");
  await metamagic("Subtle", "2024", { families: ["AS"] });
  const homebrew = await metamagic("Careful", "2014", { key: undefined, source: "homebrew" });
  // A book the catalog stores no edition for, which the importer's book list reads as 2014.
  const tasha = await metamagic("Seeking", null, { source: "TCE" });
  const seeking = await metamagic("Seeking", "2024");
  const request = (optionId: number) => ({
    classes: [], choice: { owner: "feature:f", optionId, key },
  });
  const all = (page: PcEligibilityPage) => [...ids(page)].sort((a, b) => a - b);
  const sorted = (...rows: number[]) => rows.sort((a, b) => a - b);

  const page = await preview(request(newer));
  expect(all(page)).toEqual(sorted(careful, brace, behindHidden, otherFamily, homebrew, seeking));
  expect(page.total).toBe(6);
  const paged = await preview({ ...request(newer), limit: 2, offset: 4 });
  expect([paged.total, paged.rows.length]).toEqual([6, 2]);
  expect((await preview({ ...request(newer), q: "Careful" })).total).toBe(2);
  expect(all(await preview(request(older)))).toEqual(sorted(oldCareful, brace, behindHidden, otherFamily, homebrew, tasha));
  expect((await preview(request(unread))).total).toBe(8);
  // A held pick and a browse without a choice reach either printing.
  expect(ids(await preview({ ...request(newer), ids: [oldCareful, tasha] }))).toEqual([oldCareful, tasha]);
  expect(all(await preview({ classes: [], kind: "optionalFeature", q: "Careful" }))).toEqual(sorted(careful, oldCareful, homebrew));
});

test("Eldritch Adept marks every invocation with a prerequisite for a character who is no warlock", async () => {
  const { preview } = await setup();
  const key = "optionalfeatureProgression-1-1";
  const feat = (name: string, source: string) => option(name, {
    kind: "feat", source, choices: [family(key, 1, ["EI"])],
  });
  const [adept, other] = await Promise.all([feat("Eldritch Adept", "TCE"), feat("Other Adept", "TCE")]);
  const invocation = { kind: "optionalFeature" as const, families: ["EI"] };
  const free = await option("Armor of Shadows", { ...invocation, rules: [] });
  const gated = await option("Agonizing Blast", { ...invocation,
    rules: [{ requires: [], clauses: [{ kind: "guidance", field: "spell", value: ["eldritch blast"] }] }] });
  const warlock = await option("Warlock", { kind: "class", key: "class:warlock|xphb" });
  const fighter = await option("Fighter", { kind: "class", key: "class:fighter|xphb" });
  const ask = (optionId: number, catalogId?: number) => ({
    classes: [{ id: "c", level: 4, catalogId }], choice: { owner: "feature:f", optionId, key },
  });

  expect(await preview(ask(adept, fighter))).toMatchObject({ total: 1, unmetHidden: true });
  const searched = await preview({ ...ask(adept, fighter), q: "a", includeUnmet: true });
  expect([ids(searched), searched.unmetIds]).toEqual([[gated, free], [gated]]);
  for (const allowed of [ask(adept, warlock), ask(adept), ask(other, fighter)]) {
    expect(await preview(allowed)).toMatchObject({ total: 2, unmetHidden: false });
  }
});

// XPHB Lessons of the First Ones: "Each time you do so, choose a different Origin feat." Skilled is repeatable itself.
test("the feat another take of a repeatable invocation gave is marked, a repeatable feat too", async () => {
  const { preview } = await setup();
  const choices = [{ kind: "feat", key: "feat", label: "Feat", count: 1, filter: { families: [] } }];
  const lessons = await option("Lessons", { kind: "optionalFeature", repeatable: true, choices });
  const skilled = await option("Skilled", { repeatable: true });
  await option("Tough");
  const request = { choice: { owner: "feature:second", optionId: lessons, key: "feat" }, picks: [
    { owner: "feature:first", optionId: lessons, key: "feat", targetId: skilled },
  ] };
  expect((await preview(request)).takenIds).toEqual([skilled]);
  // Its own pick, and a first take, mark nothing.
  expect((await preview({ ...request, picks: [{ ...request.picks[0], owner: "feature:second" }] })).takenIds).toBeUndefined();
  expect((await preview({ ...request, picks: [] })).takenIds).toBeUndefined();
});
