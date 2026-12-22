import { expect, test } from "vitest";
import { dnd5eEntityWriteDbToOfficial } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { catalogChange, statBlockHash, type CatalogReview } from "./catalogReview.js";
import { transform5eToolsMonster } from "./convert/monster-converter.js";

const live = {
  ...transform5eToolsMonster({
    name: "Priest", source: "XMM", bonus: [{ name: "Divine Aid", entries: ["Heal an ally."] }],
  }).entity,
  id: 7, created_at: "", imported: true, source: "XMM", import_key: "priest|xmm", import_revision: "a", locally_edited: false,
};
const official = dnd5eEntityWriteDbToOfficial(live);
const provenance = { official, page: null, source: live.source, importKey: live.import_key, revision: live.import_revision };
const review: CatalogReview = {
  importKey: live.import_key, importRevision: "a", source: live.source, statBlockHash: statBlockHash(official),
  approvedIcon: "GiHolySymbol", approvedRoles: [{ role: "Support", evidence: " Divine Aid ", cites: "Divine Aid" }],
};

test("a matching official snapshot cannot authorize a different live block or an excluded creature", () => {
  expect(catalogChange(null, provenance, review, live)).toMatchObject({
    icon: { value: "GiHolySymbol" }, roles: { value: [{ role: "Support", evidence: "Divine Aid" }] },
  });
  for (const change of [
    { hp: live.hp + 1 }, { source: "MOT" }, { import_key: null }, { import_revision: null },
    { locally_edited: true }, { derived_from_id: 1 }, { deleted_at: "2026-12-22" }, { role: "pc" as const },
  ]) expect(catalogChange(null, provenance, review, { ...live, ...change })).toBeUndefined();
  expect(catalogChange(null, { ...provenance, official: { ...official, actions: [] } }, review, live)).toBeUndefined();
  expect(catalogChange(null, provenance, { ...review, importKey: "priest|mot" }, live)).toBeUndefined();
});

test("invalid secondary evidence or a repeated role withdraws the pair without losing reviewed art", () => {
  for (const approvedRoles of [
    [{ role: "Support", evidence: "Divine Aid", cites: "Divine Aid" }, { role: "Controller", evidence: "Gaze", cites: "Gaze" }],
    [{ role: "Support", evidence: "Divine Aid", cites: "Divine Aid" }, { role: "Support", evidence: "Heal an ally.", cites: "Heal an ally." }],
    [{ role: "Support", evidence: " ", cites: "" }],
  ] satisfies CatalogReview["approvedRoles"][]) {
    expect(catalogChange(null, provenance, { ...review, approvedRoles }, live)).toEqual({
      revision: 1, icon: expect.objectContaining({ value: "GiHolySymbol" }),
    });
  }
});
