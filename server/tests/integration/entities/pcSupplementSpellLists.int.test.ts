import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildSpellClassLookup, buildSpellListLookup, parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const lookupFile = join(pinnedData, "generated/gendata-spell-source-lookup.json");
const sourceId = "class-list" as PcSpellSourceId;

test.skipIf(!existsSync(lookupFile))("supplement lists reach the spell picker, level save and book without undoing a GM removal", async () => {
  const lookup: unknown = JSON.parse(readFileSync(lookupFile, "utf8"));
  const options = { classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup) };
  const spellRows = ["xge", "tce", "bmt", "ftd"].flatMap(book =>
    parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, "spells/spells-" + book + ".json"), "utf8"))))
    .filter(row => ["Absorb Elements", "Catapult", "Ceremony", "Spirit Shroud", "Antagonize", "Ashardalon's Stride"].includes(String(row.name)));
  const reimport = () => import5eToolsSpells(spellRows, options);
  const made = await pinnedWorld({ classFile: pinnedClasses(["wizard", "XPHB"], ["druid", "XPHB"], ["paladin", "XPHB"], ["artificer", "EFA"]) });
  const { results } = await reimport();
  expect(results.filter(row => row.status === "inserted")).toHaveLength(6);
  const id = (name: string) => results.find(row => row.name === name)!.spellId!;
  const wizard = await made.option("class", "Wizard");
  const druid = await made.option("class", "Druid");
  const playerList = async (listOptionId: number) => {
    const query = { campaignId: made.campaign.id, listOptionId };
    const response = await asToken(made.http.get("/api/dnd5e/spells").query(query), made.owner.token).expect(200);
    return (response.body as { spells: SpellSummary[] }).spells;
  };
  const names = async (optionId: number) => (await playerList(optionId)).map(row => row.name).sort();
  const wizardSpells = ["Absorb Elements", "Antagonize", "Ashardalon's Stride", "Catapult", "Spirit Shroud"];
  expect(await names(wizard.id)).toEqual(wizardSpells);
  expect(await names(druid.id)).toEqual(["Absorb Elements"]);
  expect(await names((await made.option("class", "Artificer")).id)).toEqual(["Absorb Elements", "Ashardalon's Stride", "Catapult"]);
  expect(await names((await made.option("class", "Paladin")).id)).toEqual(["Ceremony", "Spirit Shroud"]);
  const saved = await made.read();
  const plan = made.levelTo(saved, wizard, 1);
  plan.build.classes[0].hitDie = 6;
  const add = (name: string) => ({
    ...plan, build: { ...plan.build, levels: [{ classId: ID, level: 1, spells: [id(name)] }],
      spellSources: [{ classId: ID, id: sourceId, origin: { name: "Wizard", catalogId: wizard.id }, ritualFromSpellbook: true,
        spells: [{ name, spellId: id(name), id: "first" as PcSpellId, level: 1, availability: "preparable", inSpellbook: true }] }] },
    levelPreparation: { classId: ID, spellIds: [id(name)], expectedPlay: saved.revisions.play },
  });
  await made.save(add("Ceremony"), made.owner.token).expect(400);
  await made.save(add("Antagonize"), made.owner.token).expect(400);
  await made.save(add("Absorb Elements"), made.owner.token).expect(200);
  const first = await made.read();
  expect(first.calculated.spells).toContainEqual(expect.objectContaining({ name: "Absorb Elements", inSpellbook: true, prepared: true }));
  const copy = { kind: "wizardBook", classId: ID, expected: { build: first.revisions.build, play: first.revisions.play },
    action: { kind: "copy", spellId: id("Catapult"), from: "book", payment: "paid" } };
  const visibility = (hidden: boolean) => asToken(made.http.put(`/api/dnd5e/spells/${id("Catapult")}/visibility`), made.gm.token)
    .send({ scope: "library", hidden }).expect(200);
  await visibility(true);
  await made.command(copy).expect(409);
  await asToken(made.http.put(`/api/dnd5e/spells/${id("Absorb Elements")}/lists`), made.gm.token)
    .send({ optionIds: [druid.id] }).expect(200);
  await reimport();
  expect(await names(wizard.id)).toEqual(["Antagonize", "Ashardalon's Stride", "Spirit Shroud"]);
  expect(await names(druid.id)).toEqual(["Absorb Elements"]);
  await made.command(copy).expect(409);
  await visibility(false);
  const next = (await made.command(copy).expect(200)).body as PcSheet;
  expect(next.calculated.spells.find(row => row.spellId === id("Catapult"))).toMatchObject({ prepared: false, inSpellbook: true });
  const { after } = await made.unchanged();
  expect(after.calculated.spells.find(row => row.spellId === id("Absorb Elements"))).toMatchObject({ prepared: true, inSpellbook: true });
});
