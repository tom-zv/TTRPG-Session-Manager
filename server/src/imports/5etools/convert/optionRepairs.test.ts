import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { buildPcCatalogImportPlan, type PcCatalogImportPlan } from "./pc-catalog-converter.js";
import { buildReplacementLookup, replaceOptionReferences } from "./replacements.js";
import { createSourceFilter, type SourceFilter } from "./source-filter.js";

// Text and link repairs, held to the pinned 5etools records. It needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");
const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));

function pinnedPlan(filter: SourceFilter): PcCatalogImportPlan {
  const classFiles = [...new Set(Object.values(read("class/index.json") as Record<string, string>))]
    .map(file => ({ file: `class/${file}`, data: read(`class/${file}`) }));
  return buildPcCatalogImportPlan({
    classFiles, races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], filter);
}

describe.skipIf(!existsSync(data))("option repairs on the pinned records", () => {
  const plans = existsSync(data) ? [createSourceFilter(), createSourceFilter({ exclude: [], includeReprinted: true })].map(pinnedPlan) : [];
  const rowsOf = (key: string) => plans.map(plan => {
    const row = plan.rows.find(candidate => candidate.key === key);
    if (!row) throw new Error(`No ${key}.`);
    return row;
  });

  test.each([
    ["classFeature:fighting style|paladin|xphb|2|xphb", [["Blessed Warrior|XPHB", "feat:blessed warrior|xphb"]]],
    ["classFeature:fighting style|ranger|xphb|2|xphb", [["Druidic Warrior|XPHB", "feat:druidic warrior|xphb"]]],
    ["classFeature:fighting style|demon hunter|wow|2|wow", [
      ["Druidic Warrior|XPHB", "feat:druidic warrior|xphb"], ["Void Warrior|WoW", "feat:void warrior|wow"],
    ]],
  ] as const)("%s names each alternative with a link below its text, guarded by the feat", (key, alternatives) => {
    for (const row of rowsOf(key)) {
      const linked = row.content.sections.filter(section => section.text.startsWith("{@option "));
      expect(linked).toEqual(alternatives.map(([uid]) => ({ text: `{@option ${uid}|feat}`, requires: expect.any(Array) })));
      expect(linked.map(section => section.requires!.map(at => row.references[at].target.key))).toEqual(alternatives.map(([, target]) => [target]));
      expect(row.references.filter(reference => reference.relation === "feature")).toEqual([]);
    }
  });

  test("every species that is not Humanoid says its type once", () => {
    const ADDED: Record<string, string> = {
      "species:changeling|efa": "You are a Fey.",
      "species:dracthyr|wow": "You are a Dragon.",
      "species:forsaken|wow": "You are Undead.",
      "species:hexblood|rhw": "You are a Fey.",
      "species:kalashtar|efa": "You are an Aberration.",
      "species:lorwyn changeling|lfl": "You are a Fey.",
      "species:mechagnome|wow": "You are a Construct.",
      "species:warforged|efa": "You are a Construct.",
    };
    for (const plan of plans) {
      const silent = plan.rows.filter(row => {
        if (row.kind !== "species") return false;
        const { creatureTypes = [], entries } = row.upstream as { creatureTypes?: unknown[]; entries?: unknown };
        if (!creatureTypes.some(type => type !== "humanoid")) return false;
        const saying = row.content.sections.filter(({ title, text }) => /creature type/i.test(`${title ?? ""} ${text}`));
        expect([row.key, saying.length]).toEqual([row.key, 1]);
        return !/creature type/i.test(JSON.stringify(entries));
      });
      // A species beyond these whose book never says its type fails here.
      expect(Object.fromEntries(silent.map(row => [row.key, row.content.sections[0]])))
        .toEqual(Object.fromEntries(Object.entries(ADDED).map(([key, text]) => [key, { title: "Creature Type", text }])));
    }
  });

  test.each([
    ["the default selection follows a replaced or renamed spell", 0, {
      "background:witherbloom student|scc": ["wither and bloom|au"],
      "lineage:zariel|tiefling|phb|mtf": ["shining smite|xphb"],
      "subclass:aberrant mind|sorcerer|xphb|tce": ["mind sliver|xphb", "Summon Aberration|xphb"],
      "subclass:battle smith|artificer|efa|tce": ["shining smite|xphb"],
      "subclass:clockwork soul|sorcerer|xphb|tce": ["Summon Construct|xphb"],
      "subclass:fathomless|warlock|xphb|tce": ["summon elemental|xphb"],
      "subclass:hexblade|warlock|xphb|xge": ["shining smite|xphb"],
    }],
    ["a selection that keeps the named printing leaves it", 1, {}],
  ] as const)("%s", (_, at, moved) => {
    const filter = at === 0 ? createSourceFilter() : createSourceFilter({ exclude: [], includeReprinted: true });
    // The cache holds the books the default import reads. Of the 2014 Player's Handbook only the renamed spell is needed,
    // as spells-phb.json records it.
    const spells = Object.values(read("spells/index.json") as Record<string, string>)
      .filter(file => existsSync(join(data, "spells", file)))
      .flatMap(file => (read(`spells/${file}`) as { spell: unknown[] }).spell)
      .concat({ name: "Branding Smite", source: "PHB", reprintedAs: ["Shining Smite|XPHB"] });
    const after = new Map(replaceOptionReferences(plans[at], { spell: buildReplacementLookup("spell", spells, filter) })
      .rows.map(row => [row.key, row.content]));
    const changed = plans[at].rows.flatMap(row => {
      const nextContent = after.get(row.key)!;
      const found = [
        ...(row.content.metadata.spellSuggestions ?? []).flatMap((spell, index) => {
          const next = nextContent.metadata.spellSuggestions![index];
          return next.name === spell.name && next.source === spell.source ? [] : [`${next.name}|${next.source.toLowerCase()}`];
        }),
        ...row.content.choices.flatMap((choice, index) => {
          const next = nextContent.choices[index];
          return choice.kind === "spell" && choice.startsAs && next.kind === "spell" && next.startsAs
            && (next.startsAs.name !== choice.startsAs.name || next.startsAs.source !== choice.startsAs.source)
            ? [`${next.startsAs.name}|${next.startsAs.source.toLowerCase()}`] : [];
        }),
      ];
      return found.length ? [[row.key, found]] : [];
    });
    expect(Object.fromEntries(changed)).toEqual(moved);
  });
});
