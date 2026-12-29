import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildSpellClassLookup, buildSpellListLookup, parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const lookupFile = join(pinnedData, "generated/gendata-spell-source-lookup.json");
const sourceId = "class-list" as PcSpellSourceId;

const hunterSpells = ["Explosive Trap", "Freezing Trap", "Serpent Sting"];
const demonSpells = ["Chaos Nova", "Collapsing Star", "Consume Soul", "Demon Spikes", "Eye Beam", "Fel Rush",
  "Fiery Brand", "Infernal Strike", "Metamorphosis", "Sigil of Chains", "Sigil of Flame", "Soul Reap", "Throw Glaive"];

async function rangerWorld() {
  const made = await pinnedWorld({
    classFile: pinnedClasses(["ranger", "XPHB"], ["hunter", "WoW"], ["demonhunter", "WoW", "Demon Hunter|WoW"]), throughLevel: 1,
  });
  const lookup: unknown = JSON.parse(readFileSync(lookupFile, "utf8"));
  const classLookup = buildSpellClassLookup(lookup);
  const listLookup = buildSpellListLookup(lookup);
  const names = new Set([...hunterSpells, ...demonSpells, "Cure Wounds"]);
  const rows = ["wow", "xphb"].flatMap(book =>
    parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, "spells/spells-" + book + ".json"), "utf8"))))
    .filter(row => names.has(String(row.name)));
  const loadSpells = async (lists = listLookup) => {
    const result = await import5eToolsSpells(rows, { classLookup, listLookup: lists });
    expect(result.failed).toBe(0);
    return (name: string) => result.results.find(row => row.name === name)!.spellId!;
  };
  const list = async (name: string) => {
    const query = { campaignId: made.campaign.id, listOptionId: (await made.option("class", name)).id };
    const response = await asToken(made.http.get("/api/dnd5e/spells").query(query), made.owner.token).expect(200);
    return (response.body as { spells: SpellSummary[] }).spells.map(row => row.name).sort();
  };
  const prepare = async (klass: string, name: string, spellId: number) => {
    const sheet = await made.read();
    const option = await made.option("class", klass);
    const plan = made.levelTo(sheet, option, 1);
    plan.build.classes[0].hitDie = 10;
    if (klass === "Demon Hunter") plan.build.classes[0].subclass = pcBuildOrigin(await made.option("subclass", klass));
    return made.save({
      ...plan, ...(klass === "Demon Hunter" && { earlyDemonHunter: true }), build: { ...plan.build, levels: [{ classId: ID, level: 1, spells: [spellId] }],
        spellSources: [{ classId: ID, id: sourceId, origin: { name: klass, catalogId: option.id },
          spells: [{ name, spellId, id: "first" as PcSpellId, level: 1, availability: "preparable" }] }] },
      levelPreparation: { classId: ID, spellIds: [spellId], expectedPlay: sheet.revisions.play },
    }, made.owner.token);
  };
  return { ...made, listLookup, list, prepare, loadSpells };
}

test.skipIf(!existsSync(lookupFile)).each([
  ["Hunter", "Freezing Trap", "Fel Rush"],
  ["Demon Hunter", "Fel Rush", "Freezing Trap"],
  ["Ranger", "Cure Wounds", "Freezing Trap"],
])("%s can prepare its own spells and cannot save another class's spell", async (klass, allowed, denied) => {
  const made = await rangerWorld();
  const id = await made.loadSpells();
  const before = await made.read();
  const refused = await made.prepare(klass, denied, id(denied));
  expect(refused.status).toBe(400);
  expect(refused.body.details).toContainEqual(expect.objectContaining({ message: "This spell is not available for this class level." }));
  expect(await made.read()).toEqual(before);
  const saved = await made.prepare(klass, allowed, id(allowed));
  expect(saved.status).toBe(200);
  expect((await made.read()).calculated.spells).toContainEqual(expect.objectContaining({ name: allowed, prepared: true }));
});

test.skipIf(!existsSync(lookupFile))("reimport corrects the Ranger list without undoing prior picks or subsequent GM changes", async () => {
  const made = await rangerWorld();
  const id = await made.loadSpells((name, source) => source === "WoW" && hunterSpells.includes(name)
    ? ["class:hunter|wow", "class:ranger|xphb"] : made.listLookup(name, source));
  expect(await made.list("Ranger")).toEqual(["Cure Wounds", ...hunterSpells]);
  expect((await made.prepare("Ranger", "Freezing Trap", id("Freezing Trap"))).status).toBe(200);
  await made.loadSpells();
  expect(await made.list("Ranger")).toEqual(["Cure Wounds"]);
  expect(await made.list("Hunter")).toEqual(["Cure Wounds", ...hunterSpells]);
  expect(await made.list("Demon Hunter")).toEqual(["Cure Wounds", ...demonSpells].sort());
  const { after } = await made.unchanged();
  expect(after.calculated.spells).toContainEqual(expect.objectContaining({ name: "Freezing Trap", prepared: true }));

  await made.onList(id("Freezing Trap"), (await made.option("class", "Ranger")).id);
  await made.loadSpells();
  expect(await made.list("Ranger")).toEqual(["Cure Wounds", "Freezing Trap"]);
  expect(await made.list("Hunter")).toEqual(["Cure Wounds", "Explosive Trap", "Serpent Sting"]);
});

test.skipIf(!existsSync(lookupFile))("a GM can allow a new Ranger to prepare Freezing Trap after the correction", async () => {
  const made = await rangerWorld();
  const id = await made.loadSpells();
  const spellId = id("Freezing Trap");
  const ranger = await made.option("class", "Ranger");
  await asToken(made.http.patch(`/api/dnd5e/spells/${spellId}/lists`), made.gm.token).send({ add: [ranger.id], remove: [] }).expect(200);
  await made.loadSpells();
  expect((await made.prepare("Ranger", "Freezing Trap", spellId)).status).toBe(200);
  expect((await made.read()).calculated.spells).toContainEqual(expect.objectContaining({ name: "Freezing Trap", prepared: true }));
});
