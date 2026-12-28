import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { PcFeatureChoice, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { WizardAction, WizardBookAction, WizardCasting } from "shared/DTO/pcSheets/wizard.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import type { ItemListResult } from "shared/domain/dnd5e/item.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { asToken } from "./http.js";
import { ID } from "./pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "./pinnedPcCatalog.js";

const file = join(pinnedData, "spells/spells-xphb.json");
export const hasWizard = existsSync(file) && existsSync(join(pinnedData, "class/class-wizard.json"));
export const expected = ({ revisions }: PcSheet) => ({ build: revisions.build, play: revisions.play });
export const sourceId = "wizard-list" as PcSpellSourceId;
export const held = (sheet: PcSheet, name: string) => sheet.calculated.spells.find(spell => spell.name === name && !spell.binding)!;

/** The real imported records in a private campaign with player control, as in a build save followed by play commands. */
export async function wizardWorld(names: string[], tradition?: [string, string], offList: string[] = []) {
  const classFile = pinnedClasses(["wizard", "XPHB", ...tradition ? [tradition.join("|")] : []]);
  if (tradition && ["XGE", "TCE", "EGW"].includes(tradition[1])) {
    classFile.subclassFeature.push(...pinnedClasses(["wizard", "PHB", tradition.join("|")]).subclassFeature);
  }
  const made = await pinnedWorld({ classFile });
  const wizard = await made.option("class", "Wizard");
  const full: Record<string, string> = { War: "War Magic", Scribes: "Order of Scribes", Chronurgy: "Chronurgy Magic", Graviturgy: "Graviturgy Magic" };
  const subclass = tradition ? await made.option("subclass", full[tradition[0]] ?? tradition[0]) : undefined;
  const { spell } = JSON.parse(readFileSync(file, "utf8")) as { spell: (Parameters<typeof import5eToolsSpells>[0][number] & { name: string; level: number })[] };
  const rows = spell.filter(row => names.includes(row.name));
  const { results } = await import5eToolsSpells(rows);
  expect(results.map(row => row.status)).toEqual(names.map(() => "inserted"));
  const ids = Object.fromEntries(results.map(row => [row.name, row.spellId!]));
  for (const name of names) if (!offList.includes(name)) await made.onList(ids[name], wizard.id);
  const show = (name: string, hidden = true) => asToken(made.http.put(`/api/dnd5e/spells/${ids[name]}/visibility`), made.gm.token)
    .send({ scope: "library", hidden }).expect(200);
  const start = async (level: number, first: string[] = []) => {
    const sheet = await made.read();
    const build = sheet.build;
    build.startingClassId = ID;
    build.classes = [{ id: ID, hitDie: 6, level, origin: pcBuildOrigin(wizard), ...(subclass ? { subclass: pcBuildOrigin(subclass) } : {}) }];
    build.levels = Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: ID, spells: i ? [] : first.map(name => ids[name]) }));
    const spells = first.map((name): PcSpell => ({
      name, id: ("row-" + ids[name]) as PcSpellId, spellId: ids[name], level: rows.find(row => row.name === name)!.level,
      availability: "preparable",
    }));
    build.spellSources = [{ id: sourceId, classId: ID, origin: { name: wizard.name, catalogId: wizard.id }, spells, ritualFromSpellbook: true }];
    const acquire = [wizard, ...subclass ? [subclass] : []].map(option => made.asks(sheet, option));
    let saved = await made.saved(acquire, { build, entity: { abilityScores: { ...sheet.entity.abilityScores, int: 16 } } });
    // A heading gives its own features. Those features give their own counters.
    const seen = new Set<string>();
    for (;;) {
      const requests = [];
      for (const feature of saved.build.features) {
        if (feature.source.catalogId === undefined || feature.category !== "subclass" || seen.has(feature.id)) continue;
        seen.add(feature.id);
        const option = await made.detail(feature.source.catalogId);
        const ask = made.asks(saved, option, undefined, feature.id);
        if (ask.keys.length) requests.push(ask);
      }
      if (!requests.length) return saved;
      saved = await made.saved(requests);
    }
  };
  const take = async (name: string, selections?: PcFeatureChoice[]) => {
    const sheet = await made.read();
    const feature = sheet.build.features.find(row => row.name === name)!;
    const option = await made.detail(feature.source.catalogId!);
    const request = made.asks(sheet, option, selections, feature.id);
    return made.saved([request]);
  };
  const pick = (key: string, ...values: string[]) => picks(key, ...values.map((name): [string, string, { spellId: number }] =>
    [String(ids[name]), name, { spellId: ids[name] }]));
  const run = async (sheet: PcSheet, data: object) => {
    const response = await made.command({ expected: expected(sheet), ...data });
    if (response.status !== 200) throw new Error(JSON.stringify({ status: response.status, message: response.body.message, details: response.body.details }));
    return response.body as PcSheet;
  };
  const book = (sheet: PcSheet, action: WizardBookAction) => run(sheet, { kind: "wizardBook", classId: ID, action });
  const play = (sheet: PcSheet, action: WizardAction) => run(sheet, { kind: "wizard", classId: ID, action });
  const rest = (sheet: PcSheet, kind: "long" | "short") => run(sheet, { kind: "rest", rest: { kind, completed: true } });
  const prepare = async (sheet: PcSheet, ...names: string[]) => {
    for (const name of names) sheet = await run(sheet, { kind: "setPrepared", sourceId, spellId: held(sheet, name).id, prepared: true });
    return sheet;
  };
  const cast = (sheet: PcSheet, name: string, rank: number, options?: Omit<WizardCasting, "classId">) => run(sheet, {
    kind: "cast", sourceId, spellId: sheet.calculated.spells.find(row => row.name === name && row.prepared)!.id,
    payment: rank ? { kind: "slot", poolId: "slot:" + rank } : { kind: "atWill" }, ...(options && { wizard: { classId: ID, ...options } }),
  });
  const refuse = (sheet: PcSheet, action: WizardAction) => made.command({ expected: expected(sheet), kind: "wizard", classId: ID, action }).expect(409);
  return { ...made, start, take, pick, run, rest, play, book, show, ids, wizard, subclass, prepare, cast, refuse };
}

export async function wizardItems(made: Pick<Awaited<ReturnType<typeof wizardWorld>>, "http" | "gm">, names: string[], source = "TCE") {
  const { item } = JSON.parse(readFileSync(join(pinnedData, "items.json"), "utf8")) as { item: { name: string; source: string }[] };
  const items = item.filter(row => row.source === source && names.includes(row.name));
  expect(items).toHaveLength(names.length);
  const base = JSON.parse(readFileSync(join(pinnedData, "items-base.json"), "utf8")) as Record<string, unknown>;
  const plan = buildItemImportPlan({ items: { item: items }, base: { ...base, baseitem: [] }, variants: { magicvariant: [] } });
  expect(plan.failures).toEqual([]);
  await import5eToolsItems(plan, { revision: "pinned" });
  const listing = (await asToken(made.http.get("/api/dnd5e/items"), made.gm.token).expect(200)).body as ItemListResult;
  return names.map(name => ({ name, itemId: listing.items.find(row => row.name === name && row.source === source)!.id, quantity: 1 }));
}

export async function wizardBeasts() {
  const { monster } = JSON.parse(readFileSync(join(pinnedData, "bestiary", "bestiary-xmm.json"), "utf8")) as { monster: { name: string }[] };
  const beasts = monster.filter(row => ["Wolf", "Dire Wolf", "Giant Ape", "Swarm of Rats", "Goblin Warrior"].includes(row.name));
  const { results } = await import5eToolsEntities(beasts, {});
  expect(results).toHaveLength(5);
  return Object.fromEntries(results.map(({ entityId }, index) => [beasts[index].name, entityId!]));
}
