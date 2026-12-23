import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { buildPcCatalogImportPlan, type PcCatalogImportPlan } from "./pc-catalog-converter.js";
import { bonusDisciplines, psionicOption, psionicProgressions } from "./psionics.js";
import { createSourceFilter } from "./source-filter.js";

const UA = "UATheMysticClass";

test("a discipline's focus and effects follow its text in printed order, each with its cost as printed", () => {
  const record = {
    name: "Test Form", source: UA, page: 11, type: "D", order: "Immortal", entries: ["Text."], focus: "Focus.",
    modes: [
      { name: "Strike", cost: { min: 1, max: 7 }, entries: ["Hit."] },
      { name: "Fear", cost: { min: 5, max: 5 }, concentration: { duration: 10, unit: "min" }, entries: ["Run."] },
      { name: "Change", entries: ["Pick."], submodes: [{ name: "Fins", cost: { min: 2, max: 2 }, entries: ["Swim."] }] },
    ],
  };
  const before = structuredClone(record);
  expect(psionicOption(record)).toEqual({
    name: "Test Form", source: UA, page: 11, order: "Immortal", edition: "classic", featureType: ["PSI:D"],
    entries: [
      "{@i Immortal Discipline}", "Text.",
      { type: "entries", name: "Psychic Focus", entries: ["Focus."] },
      { type: "entries", name: "Strike (1–7 psi)", entries: ["Hit."] },
      { type: "entries", name: "Fear (5 psi; conc., 10 min.)", entries: ["Run."] },
      { type: "entries", name: "Change", entries: ["Pick.", { type: "entries", name: "Fins (2 psi)", entries: ["Swim."] }] },
    ],
  });
  expect(record).toEqual(before);
  expect(psionicOption({ name: "Test Light", source: UA, type: "T", entries: ["Glow."] }))
    .toMatchObject({ featureType: ["PSI:T"], entries: ["{@i Psionic Talent}", "Glow."] });
});

test("only the psionic columns become progressions", () => {
  expect(psionicProgressions({ classTableGroups: [{
    colLabels: ["Psi Points", "{@filter Disciplines Known|psionics|type=D}", "{@filter Cantrips Known|spells|level=0}"], rows: [[4, 1, 2], [6, 2, 2]],
  }] })).toEqual([{ name: "Psionic disciplines", featureType: ["PSI:D"], progression: [1, 2] }]);
  expect(psionicProgressions({ classTableGroups: [{ colLabels: ["Disciplines Known"], rows: [[1]] }] })).toEqual([]);
});

test("a bonus is read only from a text that names an order's list, and a count it does not state is not guessed", () => {
  const list = "{@filter Nomad disciplines|psionics|type=D|order=Nomad}";
  expect(bonusDisciplines([`You learn two additional psionic disciplines from the ${list}.`])).toEqual({ count: 2, order: "Nomad" });
  expect(bonusDisciplines([`You learn some of the ${list}.`])).toEqual({ order: "Nomad" });
  expect(bonusDisciplines(["You learn two additional psionic disciplines."])).toBeUndefined();
});

// The pinned 5etools records, from the importer's cache (CATALOG_CACHE, or server/.cache/5etools). Skipped without it.
const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");
const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));

describe.skipIf(!existsSync(join(data, "psionics.json")))("the pinned Mystic", () => {
  const plan = (withFile: boolean, options: Parameters<typeof createSourceFilter>[0] = {}): PcCatalogImportPlan => buildPcCatalogImportPlan({
    classFiles: [{ file: "class/class-mystic.json", data: read("class/class-mystic.json") }], races: { race: [] }, backgrounds: { background: [] },
    feats: { feat: [] }, optionalFeatures: { optionalfeature: [] }, ...(withFile ? { psionics: read("psionics.json") } : {}),
  }, createSourceFilter(options));
  const mystic = "class:mystic|uathemysticclass";
  const order = (name: string) => `subclass:${name.toLowerCase()}|mystic|uathemysticclass|uathemysticclass`;
  const rowOf = (from: PcCatalogImportPlan, key: string) => {
    const row = from.rows.find(candidate => candidate.key === key);
    if (!row) throw new Error(`No ${key}.`);
    return row;
  };

  test.each([["the default selection", {}], ["everything", { exclude: [], includeReprinted: true }]])("%s gives 12 talents and 40 disciplines as text alone", (_name, options) => {
    const { rows, invalid, unresolved } = plan(true, options);
    expect(invalid).toEqual([]);
    expect(unresolved.filter(({ label, message }) => `${label} ${message}`.includes("optionalFeature:"))).toEqual([]);
    const psionic = rows.filter(row => row.kind === "optionalFeature");
    expect(["PSI:T", "PSI:D"].map(family => psionic.filter(row => row.families.length === 1 && row.families[0] === family).length)).toEqual([12, 40]);
    // No counter, cost, spell, question or link comes of a text.
    expect(psionic.filter(({ content, references }) => Object.keys(content.metadata).length || content.choices.length || references.length)).toEqual([]);
    expect(psionic.every(row => row.edition === "2014" && row.source === UA && row.page !== undefined)).toBe(true);
    // Only spell and item links stay as markup.
    const texts = psionic.flatMap(row => row.content.sections).map(({ title = "", text }) => `${title} ${text}`);
    expect(texts.filter(text => /\[object |\bundefined\b|\{@(?!spell |item )/.test(text))).toEqual([]);
  });

  test("the class asks what its table prints and nothing in its numbers changes", () => {
    const [row, before] = [rowOf(plan(true), mystic), rowOf(plan(false), mystic)];
    const totals = (family: string) => Array.from({ length: 20 }, (_, index) => row.content.choices.reduce((sum, choice) =>
      sum + (choice.kind === "optionalFeature" && choice.filter.families.join() === family && choice.level! <= index + 1 ? choice.count : 0), 0));
    expect(totals("PSI:T")).toEqual([1, 1, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4]);
    expect(totals("PSI:D")).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 8]);
    expect(row.content.metadata).toEqual(before.content.metadata);
    expect(row.content.sections).toEqual(before.content.sections);
  });

  test("each order offers two of its own disciplines, and the Soul Knife, which prints none, asks nothing", () => {
    const made = plan(true);
    const byOrder = (name: string) => (read("psionics.json") as { psionic: { name: string; order?: string }[] }).psionic
      .filter(record => record.order === name).map(record => record.name);
    for (const [name, size] of [["Avatar", 8], ["Awakened", 9], ["Immortal", 10], ["Nomad", 5], ["Wu Jen", 8]] as const) {
      const row = rowOf(made, order(name));
      const bonus = row.content.choices.find(choice => choice.key === "bonus-disciplines");
      if (bonus?.kind !== "catalog") throw new Error(`No bonus for ${name}.`);
      expect(bonus).toMatchObject({ label: "Bonus Disciplines", count: 2, level: 1 });
      expect(bonus.positions).toHaveLength(size);
      expect(bonus.positions.map(position => rowOf(made, row.references[position].target.key).name)).toEqual(byOrder(name));
      expect(bonus.positions.every(position => row.references[position].relation === "mention")).toBe(true);
    }
    expect(rowOf(made, order("Soul Knife")).content.choices).toEqual([]);
  });

  test("without the file the Mystic is imported as before and says what it lacks", () => {
    const made = plan(false);
    expect(made.invalid).toEqual([]);
    expect(made.rows.filter(row => row.kind === "optionalFeature")).toEqual([]);
    for (const key of [mystic, order("Avatar")]) expect(rowOf(made, key).content.choices.filter(choice => choice.kind === "optionalFeature" || choice.kind === "catalog")).toEqual([]);
    expect(made.unsupported.filter(({ message }) => message.includes("psionics.json")).map(({ label }) => label).sort())
      .toEqual([mystic, ...["Avatar", "Awakened", "Immortal", "Nomad", "Wu Jen"].map(order)].sort());
    expect(plan(true).unsupported.filter(({ message }) => message.includes("psionics.json"))).toEqual([]);
  });
});
