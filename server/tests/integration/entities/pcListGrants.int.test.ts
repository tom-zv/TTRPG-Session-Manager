import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcCastingRows } from "shared/domain/encounters/dnd5e/pcClassPreparations.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const sourceId = "class-list" as PcSpellSourceId;
const file = (book: string) => join(pinnedData, "spells/spells-" + book + ".json");
type Raw = Parameters<typeof import5eToolsSpells>[0][number] & { name: string; source: string };
const routes = [
  { name: "Druid", key: "Sea", sub: "Circle of the Sea", source: "XPHB", die: 8,
    first: ["Fog Cloud", "Cure Wounds", "Thunderwave", "Animal Friendship"], next: ["Entangle", "Faerie Fire", "Healing Word"],
    granted: ["Fog Cloud", "Gust of Wind", "Ray of Frost", "Shatter", "Thunderwave"] },
  { name: "Paladin", key: "Devotion", sub: "Oath of Devotion", source: "XPHB", die: 10,
    first: ["Shield of Faith", "Divine Smite"], next: ["Bless", "Heroism"],
    granted: ["Shield of Faith", "Protection from Evil and Good"] },
  { name: "Artificer", key: "Cartographer", sub: "Cartographer", source: "EFA", die: 8,
    first: ["Faerie Fire", "Cure Wounds"], next: ["Alarm", "Grease"],
    granted: ["Faerie Fire", "Guiding Bolt", "Healing Word"] },
] as const;

test.skipIf(!existsSync(file("xphb")) || !existsSync(file("phb"))).each(routes)(
  "$sub grants replace the same class's ordinary preparations through save, Undo and re-level",
  async ({ name, source, die, key, sub, first, next, granted }) => {
    const made = await pinnedWorld({ classFile: pinnedClasses([name.toLowerCase(), source, key + "|" + source]) });
    const klass = await made.option("class", name);
    const subclass = await made.option("subclass", sub);
    const read = (book: string) => (JSON.parse(readFileSync(file(book), "utf8")) as { spell: Raw[] }).spell;
    const names: string[] = [...first, ...next, ...granted, "Detect Magic", "Cure Wounds", "Divine Smite"];
    const spells = [...read("phb").filter(row => row.name === first[0]), ...read("xphb").filter(row => names.includes(row.name))];
    const { results } = await import5eToolsSpells(spells);
    for (const row of results) await made.onList(row.spellId!, klass.id);
    const id = (title: string, book = "XPHB") => results.find(row => row.name === title && row.source === book)!.spellId!;
    const picked = (title: string, book?: string): PcSpell => ({
      name: title, spellId: id(title, book), level: 1, id: ("pick-" + id(title, book)) as PcSpellId, availability: "preparable",
    });
    await made.command({ kind: "grantLevel", level: 3, expected: { play: (await made.read()).revisions.play } }, made.gm.token).expect(200);
    const save = async (sheet: PcSheet, level: number, selections: PcSpell[], status = 200) => {
      const plan = made.levelTo(sheet, klass, level);
      const build: PcSheet["build"] = plan.build;
      build.classes[0].hitDie = die;
      const spellIds = selections.map(spell => spell.spellId!);
      build.levels = [...sheet.build.levels ?? [], { classId: ID, level, spells: spellIds }];
      build.spellSources = level === 1 ? [{ id: sourceId, classId: ID, origin: pcBuildOrigin(klass), spells: selections }]
        : build.spellSources.map(row => row.id === sourceId ? { ...row, spells: [...row.spells, ...selections] } : row);
      if (level === 3) build.classes[0].subclass = pcBuildOrigin(subclass);
      const acquire = [...plan.acquire, ...level === 3 ? [made.asks({ ...sheet, build }, subclass)] : []];
      const result = await made.save({ ...plan, build, acquire,
        levelPreparation: { classId: ID, spellIds, expectedPlay: sheet.revisions.play } }, made.owner.token);
      if (result.status !== status) throw Error(JSON.stringify({ level, status: result.status, details: result.body.details, message: result.body.message }));
      return made.read();
    };
    // The first spell uses the older printing. Thunderwave on the Sea route uses the exact awarded ID.
    const one = await save(await made.read(), 1, first.map((title, index) => picked(title, index === 0 ? "PHB" : "XPHB")));
    const advance = (before: PcSheet) => save(before, 2, [picked("Detect Magic"), ...name === "Paladin" ? [picked("Cure Wounds")] : []]);
    const reached = await advance(one);
    const smite = pcCastingRows(reached.calculated.spells).filter(row => row.name === "Divine Smite");
    expect(smite).toMatchObject(name === "Paladin" ? [{ prepared: true, rights: { withSlot: true }, binding: { kind: "limited" } }] : []);
    const ordinary = one.play.preparedSpellIds.filter(row => row !== picked("Divine Smite").id);
    expect(reached.play.preparedSpellIds).toEqual([...ordinary, picked("Detect Magic").id, ...name === "Paladin" ? [picked("Cure Wounds").id] : []]);
    const back = await made.undo(2, [klass]);
    expect(back.play.preparedSpellIds).toEqual(one.play.preparedSpellIds);
    const two = await advance(back);
    expect(two.play.preparedSpellIds).toEqual(reached.play.preparedSpellIds);
    const summary = (sheet: PcSheet) => sheet.calculated.spellPreparation.find(row => row.sourceId === sourceId);
    expect(summary(two)).toMatchObject({ count: first.length + 1, limit: first.length + 1 });
    const levelUp = async (sheet: PcSheet) => {
      const three = await save(sheet, 3, next.map(title => picked(title)));
      expect(summary(three)).toMatchObject({ count: first.length + 2, limit: first.length + 2 });
      const covered = three.calculated.spells.filter(spell => spell.sourceId === sourceId && (granted as readonly string[]).includes(spell.name));
      expect(covered.filter(spell => spell.prepared).map(spell => spell.name).sort()).toEqual([...granted].sort());
      expect(covered.some(spell => spell.canPrepare)).toBe(false);
      expect(three.play.preparedSpellIds).not.toContain(picked(first[0], "PHB").id);
      await made.command({ kind: "setPrepared", sourceId, spellId: picked(first[0], "PHB").id, prepared: true,
        expected: { build: three.revisions.build, play: three.revisions.play } }).expect(409);
      return three;
    };
    const three = await levelUp(two);
    await asToken(made.http.put("/api/dnd5e/spells/" + id(first[0]) + "/visibility"), made.gm.token)
      .send({ scope: "library", hidden: true }).expect(200);
    expect(summary(await made.read())).toEqual(summary(three));
    await asToken(made.http.put("/api/dnd5e/spells/" + id(first[0]) + "/visibility"), made.gm.token)
      .send({ scope: "library", hidden: false }).expect(200);
    const down = await made.undo(3, [klass, subclass]);
    expect(down.play.preparedSpellIds).toEqual(two.play.preparedSpellIds);
    expect(down.build.spellSources.find(row => row.id === sourceId)?.spells).toEqual(two.build.spellSources[0].spells);
    expect((await levelUp(down)).play.preparedSpellIds).toEqual(three.play.preparedSpellIds);
  },
);
