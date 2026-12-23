import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

// The item plans against the printed tables and item records of the pinned 5etools data (C6c-5). It needs the importer's
// cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");
type Entry = { name: string; source?: string; entries?: Entry[]; type?: string; caption?: string; rows?: [string, string][] };
type Item = { name: string; source?: string; type?: string; requires?: { type?: string; name?: string }[]; inherits?: { source: string } };
const read = <T>(file: string) => JSON.parse(readFileSync(join(data, file), "utf8")) as T;

/** Each row of the record's tables: its level, its text as printed and the item it links. */
const printedRows = (record: Entry) => (function tables(entries: Entry[]): Entry[] {
  return entries.flatMap(entry => entry.type === "table" ? [entry] : tables(entry.entries ?? []));
})(record.entries ?? []).flatMap(({ caption, rows }) => rows!.map(([cell]) => {
  const [, , name, source, display] = /\{@(item|filter) ([^|}]+)\|?([^|}]*)\|?([^|}]*)/.exec(cell)!;
  const open = cell.startsWith("{@filter");
  return { level: Number(/\d+/.exec(caption!)![0]), label: open ? name : display || name, open, name, source };
}));
type Group = NonNullable<PcCatalogMetadata["groups"]>[number];
const offered = (group: Group) => group.alternatives.map(({ label, level }) => `${level ?? 2} ${label}`).sort();

describe.skipIf(!existsSync(data))("item plans of the pinned records", () => {
  const classFile = existsSync(data) ? read<{ classFeature: Entry[]; class: (Entry & { classTableGroups: { colLabels: string[]; rows: unknown[][] }[] })[] }>("class/class-artificer.json") : undefined!;
  const optional = existsSync(data) ? read<{ optionalfeature: Entry[] }>("optionalfeatures.json") : undefined!;
  const plan = existsSync(data) ? buildPcCatalogImportPlan({
    classFiles: [{ file: "class/class-artificer.json", data: classFile }], races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: optional,
  }, createSourceFilter({ exclude: [], includeReprinted: true })) : undefined!;
  const row = (key: string) => plan.rows.find(entry => entry.key === key)!;
  const groups = (key: string) => row(key).content.metadata.groups!;
  const PLANS = "classFeature:replicate magic item|artificer|efa|2|efa", ARMORER = "subclassFeature:improved armorer|artificer|efa|armorer|efa|9|efa";
  const INFUSION = "optionalFeature:replicate magic item|tce";
  const printed = () => printedRows(classFile.classFeature.find(({ name, source }) => name === "Replicate Magic Item" && source === "EFA")!);

  test("each plan offers the four printed tables, and as many are asked by level as the Plans Known column says", () => {
    const rows = printed();
    expect([2, 6, 10, 14].map(level => rows.filter(entry => entry.level === level).length)).toEqual([16, 22, 11, 7]);
    const table = classFile.class.find(({ source }) => source === "EFA")!.classTableGroups[0];
    const known = table.rows.map(cells => Number(cells[table.colLabels.indexOf("Plans Known")]) || 0);
    expect(known.map((_, at) => groups(PLANS).filter(group => group.level! <= at + 1).length)).toEqual(known);
    for (const group of groups(PLANS)) expect(offered(group)).toEqual(rows.map(({ level, label }) => `${level} ${label}`).sort());
    // Every open row, and no other, is completed by typed text.
    const typed = row(PLANS).content.choices.filter(choice => choice.branch?.groupId === "item-plan-1").map(choice => choice.branch!.alternativeId);
    expect(groups(PLANS)[0].alternatives.filter(({ id }) => typed.includes(id)).map(({ label }) => label)).toEqual(rows.filter(entry => entry.open).map(({ label }) => label));
  });

  test("the Armorer's plan offers the rows whose item is armor or a shield, and the open common row", () => {
    const items = [...read<{ item: Item[] }>("items.json").item, ...read<{ magicvariant: Item[] }>("magicvariants.json").magicvariant];
    const base = read<{ baseitem: Item[] }>("items-base.json").baseitem;
    const isArmor = (type?: string) => /^(LA|MA|HA|S)(\||$)/.test(type ?? "");
    const armor = printed().filter(({ name, source, open }) => {
      if (open) return name.startsWith("Common");
      // A resistance variant is one record for each damage type.
      const wanted = name === "Armor of Resistance" ? /^Armor of \w+ Resistance$/ : undefined;
      const found = items.filter(item => (item.source ?? item.inherits?.source) === source && (wanted ? wanted.test(item.name) : item.name.replace(" (*)", "") === name));
      if (!found.length) throw new Error(`No item ${name}|${source}.`);
      return found.every(item => isArmor(item.type) || (item.requires ?? []).some(need => isArmor(need.type)
        || base.some(entry => entry.name === need.name && isArmor(entry.type))));
    });
    expect(groups(ARMORER)).toHaveLength(1);
    expect(offered(groups(ARMORER)[0])).toEqual(armor.map(({ level, label }) => `${level} ${label}`).sort());
  });

  test("the 2014 infusion asks for one item of its four tables, or a common one by name", () => {
    const rows = printedRows(optional.optionalfeature.find(({ name, source }) => name === "Replicate Magic Item" && source === "TCE")!);
    expect(groups(INFUSION)).toHaveLength(1);
    expect(offered(groups(INFUSION)[0])).toEqual([...rows.map(({ level, label }) => `${level} ${label}`), "2 Common magic item that isn't a potion or scroll"].sort());
    expect([rows.length, row(INFUSION).content.choices.map(({ kind }) => kind)]).toEqual([51, ["manual"]]);
  });

  test.each([PLANS, ARMORER, INFUSION])("%s is valid and gives nothing the sheet calculates", key => {
    const { kind, name, level, content: { metadata, choices } } = row(key);
    expect(validatePcCatalogOption({ kind, name, description: "Rules.", level, metadata, choices } as never)).toMatchObject({ ok: true });
    expect(Object.keys(metadata).filter(field => field !== "repeatable")).toEqual(["groups"]);
    for (const group of metadata.groups!) {
      const typed = new Set(choices.flatMap(({ branch }) => branch?.groupId === group.id ? [branch.alternativeId] : []));
      expect(group.alternatives.filter(({ id, textOnly }) => textOnly === typed.has(id))).toEqual([]);
      expect(group.alternatives.filter(({ id, textOnly }) => !textOnly && !typed.has(id))).toEqual([]);
    }
  });
});
