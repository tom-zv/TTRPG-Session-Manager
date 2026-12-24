import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

const plan = (classFiles: object[], filter = createSourceFilter()) => buildPcCatalogImportPlan({
  classFiles: classFiles.map((data, at) => ({ file: `class-${at}.json`, data })),
  races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
} as Parameters<typeof buildPcCatalogImportPlan>[0], filter);

describe("printed table columns", () => {
  const levels = <T>(cell: (level: number) => T) => Array.from({ length: 20 }, (_, at) => cell(at + 1));
  const classWith = (colLabels: string[], rows: unknown[][]) => {
    const result = plan([{ class: [{ name: "Tinker", source: "HBX", hd: { number: 1, faces: 8 }, classFeatures: [], classTableGroups: [{ colLabels, rows }] }] }]);
    return { ...result, metadata: result.rows[0].content.metadata };
  };

  test("a column the rules hold is not stored beside them", () => {
    const { metadata } = classWith(["Sparks", "Spark Die"], levels(level => [level, { type: "dice", toRoll: [{ number: 1, faces: 6 }] }]));
    expect(metadata.resources).toEqual([expect.objectContaining({ label: "Sparks" })]);
    expect(metadata.tableColumns).toEqual([{ label: "Spark Die", cells: levels(() => "1d6") }]);
  });

  test("a column of another shape is reported and never half stored", () => {
    const { metadata, unsupported } = classWith(["Spark Die"], levels(level => [level === 3 ? { type: "wheel" } : "1d6"]));
    expect(metadata.tableColumns).toBeUndefined();
    expect(unsupported).toEqual([expect.objectContaining({ message: 'Class table column "Spark Die" is not read.' })]);
  });
});

// Held to the pinned records. It needs the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.
const folder = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data", "class");

type Group = { title?: string; colLabels: string[]; rows?: unknown[][]; rowsSpellProgression?: number[][] };
type Printed = { name: string; source: string; className?: string; _copy?: { name: string; source: string }; classTableGroups?: Group[]; subclassTableGroups?: Group[] };

const plain = (words: string) => words.replace(/\{@\w+ ([^|}]*)[^}]*\}/g, "$1");
function word(cell: unknown): string {
  if (typeof cell !== "object" || cell === null) return ["0", "—"].includes(String(cell)) ? "—" : plain(String(cell));
  const { type, value, toRoll } = cell as { type: string; value: number; toRoll: { number: number; faces: number }[] };
  if (type === "dice") return `${toRoll[0].number}d${toRoll[0].faces}`;
  return value === 0 ? "—" : type === "bonus" ? `+${value}` : `+${value} ft.`;
}
const ordinal = (level: number) => ["", "1st", "2nd", "3rd", "4th", "5th"][level];

/** What the option's rules and stored columns answer for one printed heading, per class level. */
function answered(metadata: PcCatalogMetadata, kind: PcCatalogImportRow["kind"], label: string): string[] | undefined {
  const stored = metadata.tableColumns?.find(column => column.label === label);
  if (stored) return stored.cells;
  const count = (value: number | undefined) => value ? String(value) : "—";
  const resource = metadata.resources?.find(entry => entry.label === label)?.capacity;
  if (resource?.kind === "table") {
    // A table that ends early keeps its last number.
    return Array.from({ length: 20 }, (_, at) => resource.unlimitedFrom !== undefined && at + 1 >= resource.unlimitedFrom ? "Unlimited" : count(resource.table[at] ?? resource.table.at(-1)));
  }
  if (label === "Unarmored Movement") return metadata.unarmoredMovementByLevel?.map(feet => feet ? `+${feet} ft.` : "—");
  const { spellcasting } = metadata;
  if (!spellcasting) return undefined;
  if (label.startsWith("Cantrips")) return spellcasting.cantripsByLevel?.map(count);
  if (/^(Prepared Spells|Spells (Known|Prepared))$/.test(label)) return spellcasting.countByLevel?.map(count);
  return Array.from({ length: 20 }, (_, at) => {
    const { pact } = classCasting({ id: "c" as PcClassId, origin: { name: "" }, level: at + 1, hitDie: 8,
      rules: kind === "class" ? { spellcasting } : { subclassSpellcasting: spellcasting } });
    return label === "Spell Slots" ? count(pact?.slots) : count(pact?.slotLevel);
  });
}

describe.skipIf(!existsSync(folder))("the pinned class tables", () => {
  const files = existsSync(folder) ? readdirSync(folder).filter(file => file.startsWith("class-"))
    .map(file => JSON.parse(readFileSync(join(folder, file), "utf8")) as { class?: Printed[]; subclass?: Printed[] }) : [];
  const all = files.flatMap(file => [...file.class ?? [], ...file.subclass ?? []]);

  test.each([["the default books", createSourceFilter()], ["every printing", createSourceFilter({ exclude: [], includeReprinted: true })]])(
    "%s: every printed cell is stored or follows from the rules", (_name, filter) => {
      let cells = 0;
      const { rows } = plan(files, filter);
      for (const row of rows.filter(({ kind }) => kind === "class" || kind === "subclass")) {
        const { metadata } = row.content;
        const upstream = row.upstream as Printed;
        const own = (record: Printed) => row.kind === "class" ? record.classTableGroups : record.subclassTableGroups;
        const copied = upstream._copy && all.find(record => record.name === upstream._copy!.name && record.source === upstream._copy!.source && own(record));
        for (const group of own(upstream) ?? (copied ? own(copied) : undefined) ?? []) {
          for (const [at, heading] of group.colLabels.entries()) {
            const label = plain(heading);
            const slots = group.title?.startsWith("Spell Slots");
            const printed = (group.rowsSpellProgression ?? group.rows ?? []).map(line => word(line[at]));
            const expected = slots ? Array.from({ length: 20 }, (_, level) => {
              const { ownSlots } = classCasting({ id: "c" as PcClassId, origin: { name: "" }, level: level + 1, hitDie: 8,
                rules: row.kind === "class" ? { spellcasting: metadata.spellcasting } : { subclassSpellcasting: metadata.spellcasting } });
              return ownSlots[at] ? String(ownSlots[at]) : "—";
            }) : answered(metadata, row.kind, label);
            let shown = expected;
            // The 2014 Warlock prints its slot level as "1st".
            if (label === "Slot Level" && printed[0] === "1st") shown = expected?.map(level => ordinal(Number(level)));
            // The 2014 Arcane Trickster counts the Mage Hand it always gets. The rules hold the cantrips to choose.
            if (/^subclass:arcane trickster\|.*\|phb$/.test(row.key) && label === "Cantrips Known") shown = expected?.map(known => known === "—" ? known : String(Number(known) + 1));
            expect(shown, `${row.key}: ${label}`).toEqual(printed);
            cells += printed.length;
          }
        }
        // Stored columns pass the check a GM's save runs.
        const saved = validatePcCatalogOption({ kind: row.kind, name: row.name, description: "x", metadata: metadata.tableColumns ? { tableColumns: metadata.tableColumns } : {} });
        expect(saved.ok).toBe(true);
      }
      expect(cells).toBeGreaterThan(3000);
    });
});
