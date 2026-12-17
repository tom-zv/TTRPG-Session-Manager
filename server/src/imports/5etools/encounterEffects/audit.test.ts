import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadPacks } from "./audit.js";
import { compilePacks, indexInventory, sourceKey } from "./compile.js";
import { enumerateInventory } from "./inventory.js";
import { fixturePack, type EffectPack } from "./packTypes.js";

test("a fully classified monster retains its missing legendary group and its action binds to the parent", () => {
  const { inventory, pack } = fixturePack();
  const result = compilePacks(inventory, [pack]);
  expect(result.report).toMatchObject({
    errors: [], missingSources: ["legendaryGroup:glass den|xmm"], total: 2,
    families: [{ candidates: 2, effects: 1, mapped: 1, exclusions: [{ candidateId: pack.reviews[0].candidateId }] }],
  });
  expect(result.keys.get(pack.reviews[1].candidateId)).toEqual({ kind: "entity", importKey: "glass viper|xmm" });
  pack.reviews.reverse();
  expect(compilePacks(inventory, [pack])).toEqual(result);
});

function mixedFixture() {
  const { inventory, pack, monster } = fixturePack();
  const mixed = { ...inventory, ...enumerateInventory([{ path: "mixed", data: {
    monster: [monster], spell: [{ name: "Gaze", source: "XPHB" }],
  } }]) };
  return { mixed, pack };
}

test("a selected module sees only its family while aggregate coverage still requires every input", async () => {
  const { mixed, pack } = mixedFixture();
  const dir = await mkdtemp(join(tmpdir(), "effect-pack-"));
  try {
    const path = join(dir, "selected.mjs");
    await writeFile(path, `export function buildPack(rows) {
      if (rows.length !== 2) throw Error("wrong partition");
      return ${JSON.stringify(pack)};
    }`);
    const selected = await loadPacks(["--family", "monsters", "--module", path], mixed);
    expect(selected.report.errors).toEqual([]);
    expect(compilePacks(mixed, [pack]).report.errors).toEqual([expect.stringContaining("2024|xphb|spell|gaze")]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const family of [undefined, "monsters"] as const) {
  const mode = family ?? "aggregate";
  test(`${mode} audit rejects wrong-family, excluded and stale sources alongside a valid link`, () => {
    const { mixed, pack } = mixedFixture();
    const spell = { candidateId: "2024|xphb|spell|gaze" };
    const spells: EffectPack = {
      family: "spells", inputDigest: mixed.inputDigest,
      reviews: [{ ...spell, outcomes: [{ key: "sleep", effectKey: "sleep" }] }],
      effects: [{ key: "sleep", preset: { name: "Sleep", description: "Check for waking.", sources: [spell] } }],
    };
    const audit = () => compilePacks(mixed, family ? [pack] : [pack, spells], family).report.errors;
    expect(audit()).toEqual([]);

    const preset = pack.effects[0].preset;
    const valid = preset.sources![0];
    const excluded = { candidateId: pack.reviews[0].candidateId };
    const stale = { ...valid, disambiguator: "stale" };
    const errors = [spell, excluded, stale].map(extra => {
      preset.sources = [valid, extra];
      return audit();
    });
    expect(errors).toEqual([
      [expect.stringContaining(spell.candidateId)],
      [expect.stringContaining(excluded.candidateId)],
      [expect.stringContaining("stale")],
    ]);
  });

  test(`${mode} audit requires a review per effect but allows several sources and outcomes to share links`, () => {
    const { inventory, pack } = fixturePack();
    const [body, gaze] = pack.reviews;
    const source = { candidateId: body.candidateId };
    body.outcomes = [{ key: "aura", effectKey: "aura" }];
    pack.effects.push({ key: "aura", preset: { name: "Aura", description: "Stay in range.", sources: [source] } });
    pack.effects[0].preset.sources!.push(source);
    const audit = () => compilePacks(inventory, [pack], family).report.errors;
    expect(audit()).toEqual([expect.stringMatching(/sleep.*glass%20viper/)]);

    body.outcomes.push({ key: "sleep", effectKey: "sleep" });
    gaze.outcomes.push({ key: "repeat", effectKey: "sleep", disambiguator: "sleep" });
    expect(audit()).toEqual([]);
    pack.effects[0].preset.sources = [source];
    expect(audit()).toEqual([expect.stringContaining(gaze.candidateId), expect.stringContaining(gaze.candidateId)]);
  });
}

test("strict coverage rejects duplicate reviews, stale actions, unclassified sources and unexplained exclusions", () => {
  const { inventory, pack } = fixturePack();
  const [body, gaze] = pack.reviews;
  pack.reviews = [body, body, { ...gaze, candidateId: gaze.candidateId.replace("/action/", "/reaction/") }];
  body.outcomes = [{ key: "body", excluded: " " }];
  pack.effects[0].preset.sources = [{ candidateId: pack.reviews[2].candidateId }];
  const { errors } = compilePacks(inventory, [pack]).report;
  expect(errors).toEqual(expect.arrayContaining([
    expect.stringContaining("duplicate or unknown candidate " + body.candidateId),
    expect.stringContaining("invalid source or edition " + pack.reviews[2].candidateId),
    expect.stringContaining("Unclassified candidate: " + gaze.candidateId),
    expect.stringContaining("Invalid exclusion"),
  ]));
});

test("an edition collision is ambiguous even with different candidate IDs and a reviewed exclusion", () => {
  const { inventory, pack, monster } = fixturePack();
  const classic = { name: monster.name, source: monster.source, edition: "classic" };
  const mixed = { ...inventory, ...enumerateInventory([{ path: "mixed", data: { monster: [monster, classic] } }]) };
  pack.reviews.push({ ...pack.reviews[0], candidateId: "2014|xmm|monster|glass%20viper" });
  expect(compilePacks(mixed, [pack]).report.errors).toEqual([expect.stringMatching(/Ambiguous import key.*2014.*2024/)]);
});

test("a pack pins the input and independently accounts for each variant and manual reminder", () => {
  const { inventory, pack } = fixturePack();
  const preset = pack.effects[0].preset;
  const outcomes = pack.reviews[1].outcomes;
  const audit = () => compilePacks(inventory, [pack]).report.errors;
  preset.variants = [{ key: "deep", name: "Deep sleep", rules: { reminders: [] } }];
  expect(audit()).toEqual([expect.stringContaining("missing manual guidance"), expect.stringContaining("unreviewed variant")]);
  preset.variants[0].rules = {};
  outcomes.push({ key: "deep", effectKey: "sleep", variantKey: "deep", disambiguator: "sleep" });
  expect(audit()).toEqual([]);
  preset.variants = [];
  pack.inputDigest = "changed";
  expect(audit()).toEqual([expect.stringContaining("stale input digest"), expect.stringContaining("missing variant deep")]);
});

test("duplicate effect or source keys cannot overwrite reviewed data", () => {
  const { inventory, pack } = fixturePack();
  const effect = pack.effects[0];
  const source = effect.preset.sources![0];
  effect.preset.sources = [source, { ...source, reference: "Different label" }];
  pack.effects.push(effect);
  expect(compilePacks(inventory, [pack]).report.errors).toEqual(expect.arrayContaining([
    expect.stringContaining("duplicate effect key"), expect.stringContaining("duplicate source"),
  ]));
});

test("catalog keys retain feature owners, generated item bases and the spell printing", () => {
  const { candidates } = enumerateInventory([{ path: "mixed", data: {
    spell: [{ name: "Glow", source: "XPHB" }],
    classFeature: [{ name: "Light", source: "XPHB", className: "Mage", classSource: "XPHB", level: 3,
      entries: [{ name: "Focus" }] }],
    baseitem: [{ name: "Sword", source: "XPHB", type: "M|XPHB" }],
    magicvariant: [{ name: "Glow", requires: [{ type: "M|XPHB" }], inherits: { namePrefix: "Glowing ", source: "XDMG" } }],
  } }]);
  const { roots, owners } = indexInventory(candidates);
  const key = (origin: string) => {
    const id = candidates.find(row => row.origin === origin)!.id;
    return sourceKey(roots.get(id)!, owners.get(id)!);
  };
  expect(key("entries")).toEqual({ kind: "option", importKey: "classFeature:light|mage|xphb|3|xphb" });
  expect(key("specific")).toEqual({ kind: "item", importKey: "specific:glow|xdmg>sword|xphb" });
  expect(key("spell")).toEqual({ kind: "spell", importKey: "glow|xphb" });
});
