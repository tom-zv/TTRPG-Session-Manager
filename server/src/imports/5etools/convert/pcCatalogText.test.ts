import { expect, test } from "vitest";
import { pcCatalogFixtureInputs } from "../../../../tests/fixtures/5eToolsPcCatalog.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

test("plain labels keep their clauses and diagnostics while only the adjacent feat guards its section", () => {
  const entries = [
    "While using {@ItemProperty LD|XPHB|Loading}, apply {@itemMastery Push} after the hit.",
    "In {@hazard Extreme Cold|DMG|cold climates}, shelter beside the {@object Eldritch Cannon|TCE|cannon}.",
    "Draw from the {@deck tarokka deck|CoS} once. {@note Only if the GM agrees, and never twice.}",
    "Use {@feat Beacon|XPHB} before {@itemproperty 2H||Two-Handed} or {@mystery fallback}.",
  ];
  const plan = buildPcCatalogImportPlan({
    ...pcCatalogFixtureInputs(),
    feats: { feat: [{ name: "Beacon", source: "XPHB" }, { name: "Reader", source: "XPHB", entries }] },
  }, createSourceFilter({ only: ["XPHB"] }));
  const key = "feat:reader|xphb";
  const reader = plan.rows.find(row => row.key === key)!;
  expect(reader.content.sections).toEqual([
    { text: "While using Loading, apply Push after the hit." },
    { text: "In cold climates, shelter beside the cannon." },
    { text: "Draw from the tarokka deck once. Only if the GM agrees, and never twice." },
    { text: "Use Beacon before Two-Handed or fallback.", requires: [0] },
  ]);
  expect(reader.references).toEqual([{ relation: "mention", target: { kind: "feat", key: "feat:beacon|xphb" } }]);
  expect(reader.content.choices).toEqual([]);
  expect(reader.content.metadata).toEqual({});
  const warnings = plan.unsupported.filter(issue => issue.label === key).map(issue => issue.message);
  for (const tag of ["itemproperty", "itemmastery", "hazard", "object", "deck", "note", "mystery"]) {
    expect(warnings).toContainEqual(expect.stringContaining(`@${tag}`));
  }
});
