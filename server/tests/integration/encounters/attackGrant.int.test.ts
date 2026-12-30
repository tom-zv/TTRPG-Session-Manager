import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { pcBuildOrigin, pcCatalogOrigin, pcCatalogParagraphs } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { CLERIC, feature, mira, sheetSpell } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { bindPcUse } from "shared/domain/encounters/dnd5e/useAction/sheet.js";
import { dnd5ePool } from "src/db.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { evidenceFor } from "src/services/encounters/dnd5e/prepareActionUse.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const file = join(pinnedData, "optionalfeatures.json");

test.skipIf(!existsSync(file))("the printed Warlock invocation adds Charisma once per selected beam, even on a critical", async () => {
  const { optionalfeature } = JSON.parse(readFileSync(file, "utf8")) as { optionalfeature: { name: string; source: string }[] };
  const { spell } = JSON.parse(readFileSync(join(pinnedData, "spells/spells-xphb.json"), "utf8")) as { spell: { name: string }[] };
  const world = await pinnedWorld({
    classFile: pinnedClasses(["warlock", "XPHB"]), throughLevel: 2,
    optionalFeatures: optionalfeature.filter(entry => entry.name === "Agonizing Blast" && entry.source === "XPHB"),
  });
  const warlock = await world.option("class", "Warlock");
  const invocation = await world.option("optionalFeature", "Agonizing Blast");
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(entry => entry.name === "Eldritch Blast"));
  if (!spellId) throw new Error("Missing printed spell.");
  const beam = sheetSpell("eldritchBlast", "beam", { spellId });
  const source = { kind: "pcSpell", sourceId: CLERIC, spellId: beam.id } as const;
  const sheet = mira({ build: build => {
    const owner = build.classes[0];
    owner.origin = pcBuildOrigin(warlock);
    const grant = build.spellSources[0];
    grant.spells = [beam];
    grant.ability = "cha";
    build.features.push(feature("invocation", invocation.name, "", {
      source: pcCatalogOrigin(invocation), paragraphs: pcCatalogParagraphs(invocation), classId: owner.id,
      choices: [picks(invocation.choices.find(choice => choice.kind === "spell")!.key, ["pick", beam.name, { spellId }])],
    }));
  } });
  sheet.calculated.abilities.cha.modifier = 3;
  sheet.featureCatalog = { [invocation.id]: { kind: invocation.kind, origin: invocation.origin } };
  const db = await dnd5ePool.getConnection();
  try {
    const evidence = await evidenceFor(db, { campaignId: world.campaign.id, userId: world.owner.user.id, isGm: false }, sheet, source);
    const bound = bindPcUse(sheet, source, { kind: "none" }, evidence);
    expect(bound).toMatchObject({ ok: true, use: { resolution: { count: 2, damage: { roll: { text: "1d10+3" }, critical: { text: "2d10+3" } } } } });
    expect(bindPcUse(sheet, source, { kind: "none" }, { from: "sheet" })).toMatchObject({ ok: true, use: { fingerprint: bound.ok && bound.use.fingerprint } });
    sheet.build.features.at(-1)!.choices[0].selections[0].spellId = spellId + 1;
    expect(bindPcUse(sheet, source, { kind: "none" }, evidence)).toMatchObject({ ok: true, use: { resolution: { damage: { roll: { text: "1d10" } } } } });
  } finally { db.release(); }
});
