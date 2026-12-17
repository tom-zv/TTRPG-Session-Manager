import { describe, expect, test } from "vitest";
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcBuild, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const mount = "/api/dnd5e/pc-options";
type Account = Awaited<ReturnType<typeof createPlayer>>;
const feat = (name: string, extra: Partial<PcCatalogCreateInput> = {}): PcCatalogCreateInput =>
  ({ kind: "feat", name, description: `${name} rules.`, placement: "global", ...extra });

async function setup() {
  const http = createHttpAgent();
  const [gm, member, other] = await Promise.all([createGm(), createPlayer(), createPlayer()]);
  const home = await createCampaign(gm.user, { members: [member.user] });
  const away = await createCampaign(gm.user, { members: [other.user] });
  const create = async (input: PcCatalogCreateInput) =>
    (await asToken(http.post(mount).query({ campaignId: home.id }), gm.token).send(input).expect(201)).body as PcCatalogOptionDetail;
  const hide = (id: number, query: Record<string, unknown>, body: object) =>
    asToken(http.put(`${mount}/${id}/visibility`).query(query), gm.token).send(body).expect(200);
  const detail = async (account: Account, id: number, campaignId: number) =>
    (await asToken(http.get(`${mount}/${id}`).query({ campaignId }), account.token).expect(200)).body as PcCatalogOptionDetail;

  // Targets: visible; hidden in home only (a campaign override); visible itself but below a
  // library-hidden parent; and one moved to the other campaign after it was linked.
  const open = await create(feat("Open Path"));
  const sealed = await create(feat("Sealed Path"));
  const veil = await create(feat("Veiled Order"));
  const below = await create(feat("Veiled Path", { parentId: veil.id }));
  const moved = await create(feat("Far Path"));
  const paths = await create(feat("Twin Paths", {
    sections: [{ text: "Veiled Path reveals the lantern.", requiresOptionIds: [below.id] }],
    choices: [
      { kind: "catalog", key: "path", label: "Path", count: 1, optionIds: [open.id, sealed.id, below.id, moved.id] },
      { kind: "catalog", key: "both", label: "Both paths", count: 2, optionIds: [open.id, sealed.id] },
    ],
    references: [{ relation: "grant", optionId: sealed.id }, { relation: "grant", optionId: open.id }],
  }));
  await hide(sealed.id, { campaignId: home.id }, { scope: "campaign", hidden: true });
  await hide(veil.id, {}, { scope: "library", hidden: true });
  await asToken(http.put(`${mount}/${moved.id}/campaigns`).query({ campaignId: home.id }), gm.token).send({ campaignIds: [away.id] }).expect(200);
  return { http, gm, member, other, home, away, detail, hide, ids: { open: open.id, sealed: sealed.id, below: below.id, moved: moved.id, paths: paths.id } };
}

const offered = (option: PcCatalogOptionDetail, key: string) => {
  const choice = option.choices.find(entry => entry.key === key);
  return choice && "options" in choice ? choice.options.map(({ id, hidden }) => (hidden ? { id, hidden } : { id })) : undefined;
};

describe("choice targets players cannot see", () => {
  test("a GM's read marks them by the campaign's own visibility and keeps them; a player's read leaves them and the choice they empty out", async () => {
    const { http, gm, member, other, home, away, detail, hide, ids } = await setup();

    const gmHome = await detail(gm, ids.paths, home.id);
    expect(offered(gmHome, "path")).toEqual([{ id: ids.open }, { id: ids.sealed, hidden: true }, { id: ids.below, hidden: true }]);
    expect(offered(gmHome, "both")).toEqual([{ id: ids.open }, { id: ids.sealed, hidden: true }]);
    // A choice target the option does not otherwise link is a mention of it.
    expect(gmHome.references.map(({ relation, option }) => option.hidden ? { relation, id: option.id, hidden: true } : { relation, id: option.id })).toEqual([
      { relation: "grant", id: ids.sealed, hidden: true }, { relation: "grant", id: ids.open }, { relation: "mention", id: ids.below, hidden: true },
    ]);

    // The override is the home campaign's: elsewhere the same target is offered, and the moved one is there too.
    const gmAway = await detail(gm, ids.paths, away.id);
    expect(offered(gmAway, "path")).toEqual([{ id: ids.open }, { id: ids.sealed }, { id: ids.below, hidden: true }, { id: ids.moved }]);

    const player = await detail(member, ids.paths, home.id);
    expect(gmHome.sections).toContainEqual({ text: "Veiled Path reveals the lantern." });
    expect(JSON.stringify(player)).not.toMatch(/Veiled Path|lantern/);
    const search = (token: string) => asToken(http.get(mount).query({ campaignId: home.id, q: "lantern" }), token).expect(200);
    expect((await search(gm.token)).body.rows).toMatchObject([{ id: ids.paths }]);
    expect((await search(member.token)).body.rows).toEqual([]);
    expect(offered(player, "path")).toEqual([{ id: ids.open }]);
    expect(offered(player, "both")).toBeUndefined();
    expect(player.references.map(({ relation, option }) => ({ relation, id: option.id }))).toEqual([{ relation: "grant", id: ids.open }]);
    expect(JSON.stringify(player)).not.toContain('"hidden"');
    expect(offered(await detail(other, ids.paths, away.id), "path")).toEqual([{ id: ids.open }, { id: ids.sealed }, { id: ids.moved }]);

    // Showing it again in home clears the mark.
    await hide(ids.sealed, { campaignId: home.id }, { scope: "campaign", hidden: false });
    expect(offered(await detail(gm, ids.paths, home.id), "both")).toEqual([{ id: ids.open }, { id: ids.sealed }]);
  });

  test("a GM's save still refuses a hidden target on its path and takes a visible one", async () => {
    const { http, gm, member, home, ids } = await setup();
    const pc = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${home.id}`), member.token).send({
      name: "Lin", size: "medium", ac: 12, hp: 20, speed: 30, imageUrl: null,
      abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = `/api/dnd5e/entities/${pc.templateId}/pc-sheet`;
    const sheet = (await asToken(http.get(url).query({ campaignId: home.id }), gm.token).expect(200)).body as PcSheet;
    const withPick = (catalogId: number): PcBuild => ({
      ...sheet.build,
      features: [{
        id: "feature-1" as PcFeatureId, name: "Twin Paths", source: { name: "Twin Paths", catalogId: ids.paths }, category: "feat",
        choices: [{ key: "path", selections: [{ key: "new", label: "x", catalogId }] }], paragraphs: ["x"],
      }],
    });
    const save = (build: PcBuild) => asToken(http.put(`${url}/build`).query({ campaignId: home.id }), gm.token)
      .send({ expectedRevision: sheet.revisions.build, build });

    const refused = await save(withPick(ids.sealed)).expect(400);
    expect(refused.body.details).toEqual([expect.objectContaining({ path: "build.features.0.choices.0.selections.0.catalogId" })]);
    const saved = (await save(withPick(ids.open)).expect(200)).body as PcSheet;
    expect(saved.build.features[0].choices).toEqual([{ key: "path", selections: [expect.objectContaining({ label: "Open Path", catalogId: ids.open })] }]);
  });
});
