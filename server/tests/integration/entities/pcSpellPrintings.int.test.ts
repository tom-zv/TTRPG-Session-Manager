import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

type Raw = Parameters<typeof import5eToolsSpells>[0][number] & { name: string; source: string };
const phb = join(pinnedData, "spells/spells-phb.json");
const xphb = join(pinnedData, "spells/spells-xphb.json");
const books = existsSync(phb) && existsSync(xphb);

async function printings() {
  const { feat } = JSON.parse(readFileSync(join(pinnedData, "feats.json"), "utf8")) as { feat: Raw[] };
  const made = await pinnedWorld({
    classFile: pinnedClasses(["wizard", "XPHB"]),
    feats: feat.filter(row => row.name === "Magic Initiate" && row.source === "XPHB"),
  });
  const wizard = await made.option("class", "Wizard");
  const initiate = await made.option("feat", "Magic Initiate – Wizard");
  const spells = [phb, xphb].flatMap(file => (JSON.parse(readFileSync(file, "utf8")) as { spell: Raw[] }).spell
    .filter(row => ["Fire Bolt", "Light", "Alarm"].includes(row.name)));
  const { results } = await import5eToolsSpells(spells, { classLookup: () => ["Wizard"] });
  expect(results.filter(row => row.status === "inserted")).toHaveLength(6);
  for (const row of results) await made.onList(row.spellId!, wizard.id);
  const id = (name: string, source = "XPHB") => results.find(row => row.name === name && row.source === source)!.spellId!;
  return { ...made, wizard, initiate, spell: id };
}

test.skipIf(!books)("two versions cannot fill one Magic Initiate answer even with forged labels, but either can be chosen", async () => {
  const made = await printings();
  const sheet = await made.read();
  const current = made.spell("Fire Bolt");
  const old = made.spell("Fire Bolt", "PHB");
  const light = made.spell("Light");
  const select = (one: number, two: number) => made.asks(sheet, made.initiate, [
    picks("spellcasting-ability", ["int", "Intelligence"]),
    picks("spells-1-known-_-1", ["a", "First", { spellId: one }], ["b", "Second", { spellId: two }]),
  ]);
  expect(await made.refused([select(current, old)])).toContain("Choose only one printing of each spell.");
  const saved = await made.saved([select(old, light)]);
  const feature = saved.build.features.find(row => row.source.catalogId === made.initiate.id)!;
  expect(feature.choices.find(row => row.key === "spells-1-known-_-1")?.selections.map(row => row.spellId)).toEqual([old, light]);
  const { before, after } = await made.unchanged();
  expect(after.build).toEqual(before.build);

  // The feat did not take either of the class's ordinary cantrip places.
  const { build, acquire } = made.levelTo(after, made.wizard, 1);
  const list: PcSpell = { id: "class-bolt" as PcSpellId, spellId: current, name: "Fire Bolt", level: 0, availability: "learned" };
  const source = { id: "wizard" as PcSpellSourceId, classId: ID, origin: { name: "Wizard", catalogId: made.wizard.id }, spells: [list] };
  const added = await made.saved(acquire, { build: { ...build,
    levels: [{ level: 1, classId: ID, spells: [current] }], spellSources: [...build.spellSources, source] } });
  expect(added.calculated.spells.filter(row => row.name === "Fire Bolt").map(row => row.spellId).sort()).toEqual([old, current].sort());
});

test.skipIf(!books)("the class save and subsequent book writing check visible official identities on their own list", async () => {
  const made = await printings();
  const { build, acquire } = made.levelTo(await made.read(), made.wizard, 1);
  const alarm = made.spell("Alarm");
  const old = made.spell("Alarm", "PHB");
  const take = (...ids: number[]) => ({ ...build, levels: [{ level: 1, classId: ID, spells: ids }],
    spellSources: [{ id: "book" as PcSpellSourceId, classId: ID, origin: { name: "Wizard", catalogId: made.wizard.id },
      spells: ids.map((spellId, index): PcSpell => ({ id: ("spell-" + index) as PcSpellId, spellId,
        name: "Draft " + index, level: 1, availability: "preparable", inSpellbook: true })) }] });
  expect(await made.refused(acquire, { build: take(old, alarm) })).toContain("Choose only one printing of each class spell.");
  const first = await made.saved(acquire, { build: take(old) });
  await made.command({ kind: "wizardBook", classId: ID, expected: { build: first.revisions.build, play: first.revisions.play },
    action: { kind: "copy", spellId: alarm, from: "book", payment: "paid" } }).expect(409);
  const sheet = await made.read();
  expect(sheet.revisions).toEqual(first.revisions);
  expect(sheet.build.spellSources[0].spells.map(row => row.spellId)).toEqual([old]);
});

test.skipIf(!books)("the Illusionist's substitute cantrip must differ from the Wizard's existing cantrips across printings", async () => {
  const made = await pinnedWorld({ classFile: pinnedClasses(["wizard", "XPHB", "Illusionist|XPHB"]) });
  const wizard = await made.option("class", "Wizard");
  const school = await made.option("subclass", "Illusionist");
  const names = ["Minor Illusion", "Mage Hand", "Light"];
  const spells = [phb, xphb].flatMap(file => (JSON.parse(readFileSync(file, "utf8")) as { spell: Raw[] }).spell
    .filter(row => names.includes(row.name)));
  const { results } = await import5eToolsSpells(spells, { classLookup: () => ["Wizard"] });
  const spell = (name: string, book = "XPHB") => results.find(row => row.name === name && row.source === book)!.spellId!;
  for (const row of results) await made.onList(row.spellId!, wizard.id);
  const first = made.levelTo(await made.read(), wizard, 2);
  const known = names.slice(0, 2).map((name): PcSpell => ({
    name, spellId: spell(name), id: ("cantrip-" + spell(name)) as PcSpellId, level: 0, availability: "learned",
  }));
  const source = { id: "wizard" as PcSpellSourceId, classId: ID, origin: pcBuildOrigin(wizard), spells: known };
  const two = await made.saved(first.acquire, { build: { ...first.build, spellSources: [source],
    levels: first.build.levels.map(row => row.level === 1 ? { ...row, spells: known.map(spell => spell.spellId!) } : row) } });
  const next = made.levelTo(two, wizard, 3);
  const build = { ...next.build, levels: [...two.build.levels!, next.build.levels[2]] };
  build.classes[0].subclass = pcBuildOrigin(school);
  const take = (id: number) => [...next.acquire, made.asks({ ...two, build }, school, [
    picks("branch.granted-cantrip", ["spells-other-cantrip", "A different Wizard cantrip"]),
    picks("spells-other-cantrip-known", ["chosen", "Light", { spellId: id }]),
  ])];
  for (const book of ["XPHB", "PHB"]) {
    expect(await made.refused(take(spell("Mage Hand", book)), { build })).toContain("Choose a different cantrip for this class.");
  }
  const three = await made.saved(take(spell("Light", "PHB")), { build });
  expect(three.calculated.spells.map(row => row.spellId)).toEqual([...known.map(row => row.spellId), spell("Light", "PHB")]);
  expect((await made.unchanged()).after.build).toEqual(three.build);
  const down = await made.undo(3, [wizard, school]);
  expect(down.calculated.spells.map(row => row.spellId)).toEqual(known.map(row => row.spellId));
});
