import { expect, test } from "vitest";
import { castSpell, spellRecords } from "../../../../tests/fixtures/bookSpells.js";
import type { EffectPreset, EffectRules } from "shared/DTO/effects/types.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { buildPack as features } from "./features.js";
import { buildPack as items } from "./items.js";

const slug = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "");
const packs = {
  // A spell owns its effect. The same rules hold for it.
  spells: { effects: spellRecords.flatMap(({ name }) => {
    const preset = castSpell(name);
    return preset ? [{ key: slug(name), preset }] : [];
  }) },
  features: features([], castSpell), items: items([], castSpell),
};

interface Row { id: string; preset: EffectPreset; variant: string; rules: EffectRules }

// Every base and variant with the rules a table would apply (a variant replaces the base's fields).
const rows: Row[] = Object.entries(packs).flatMap(([family, pack]) => pack.effects.flatMap(({ key, preset }) => [
  { id: `${family}/${key}`, preset, variant: "", rules: preset as EffectRules },
  ...(preset.variants ?? []).map(variant => ({ id: `${family}/${key}`, preset, variant: variant.key,
    rules: { ...preset, ...variant.rules } as EffectRules })),
]));

const at = (id: string, variant = "") => {
  const row = rows.find(entry => entry.id === id && entry.variant === variant);
  if (!row) throw new Error(`No preset ${id} ${variant}`);
  return row;
};
const snapshotEnding = ({ preset, variant }: Row) => {
  const result = resolveEffectSnapshot(preset, variant ? { variantKey: variant } : {});
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value.endsWhen;
};
const has = (row: Row, name: string) => row.rules.conditions?.some(condition => condition.name === name) ?? false;

test("each preset the accuracy audit graded wrong now releases its victims with the caster's concentration", () => {
  const audited: [string, string][] = [
    ["spells/evard-s-black-tentacles", "trapped"], ["spells/conjure-elemental", "captured"],
    ["spells/web", "trapped"], ["spells/grasping-vine", "held"],
    ["items/wand-of-web-cast-web", "trapped"], ["items/cloak-of-arachnida-cast-web", "trapped"],
    ["items/staff-of-the-magi-cast-web", "trapped"], ["items/staff-of-the-magi-cast-conjure-elemental", "captured"],
  ];
  for (const [id, variant] of audited) {
    const row = at(id, variant);
    expect(snapshotEnding(row)).toEqual(["sourceConcentrationEnds"]);
    expect(row.rules.concentration).toBeFalsy();
    expect(row.preset.concentration ?? row.rules.concentration).toBeDefined();
  }
  // Same pattern, per-area states that end when the area does.
  for (const [id, variant] of [["spells/hunger-of-hadar", "fully-inside"], ["spells/silence", "inside"],
    ["spells/jallarzi-s-storm-of-radiance", "inside"]]) {
    expect(snapshotEnding(at(id, variant))).toEqual(["sourceConcentrationEnds"]);
  }
});

// Victim states of a concentration preset that stay manual on purpose.
const outlastsConcentration: Record<string, string> = {
  "spells/flesh-to-stone/permanent-stone": "Petrified stays until Greater Restoration once the full duration is kept.",
  "spells/earthquake/knocked-prone": "An instant knockdown, cleared by standing.",
  "spells/sleet-storm/knocked-prone": "An instant knockdown, cleared by standing.",
  "spells/yolande-s-regal-presence/knocked-prone": "An instant knockdown, cleared by standing.",
  "spells/stinking-cloud/poison": "Poison that the reminder clears at the end of that turn.",
  "items/hat-of-many-spells-cast-stinking-cloud/poison": "Poison that the reminder clears at the end of that turn.",
  "items/wand-of-wonder-cast-stinking-cloud/poison": "Poison that the reminder clears at the end of that turn.",
  "items/ring-of-elemental-command-earth-cast-earthquake/knocked-prone": "An instant knockdown, cleared by standing.",
  "items/shield-of-the-cavalier/forceful-bash": "An instant knockdown, cleared by standing.",
};

test("no manual victim variant of a concentration preset lacks its release, except the reviewed list", () => {
  const unreleased = rows.filter(row => row.variant && row.preset.concentration && !row.rules.concentration
    && row.rules.duration?.kind === "manual" && row.rules.conditions?.length
    && !row.rules.endsWhen?.includes("sourceConcentrationEnds")).map(row => `${row.id}/${row.variant}`);
  expect(unreleased.sort()).toEqual(Object.keys(outlastsConcentration).sort());
});

// Grappled rows that do not end with the grappler, and why.
const grapplerIndependent: Record<string, string> = {
  "items/apparatus-of-kwalish/claws": "The apparatus is not a creature and the text names no operator condition.",
  "spells/bigby-s-hand/grasping-hand": "Concentration spell: the hand ends with the caster's concentration.",
};

test("grapples held by a creature end when it dies or is incapacitated, and swallows when it dies", () => {
  const grappled = rows.filter(row => has(row, "grappled"));
  expect(grappled.length).toBeGreaterThan(3);
  const open = grappled.filter(row => !(row.rules.endsWhen?.includes("sourceDead") && row.rules.endsWhen.includes("sourceIncapacitated")));
  expect(open.map(row => `${row.id}${row.variant && "/" + row.variant}`).sort()).toEqual(
    [...Object.keys(grapplerIndependent), "spells/grasping-vine/held"].sort());
  expect(snapshotEnding(at("spells/grasping-vine", "held"))).toEqual(["sourceConcentrationEnds"]);
  expect(snapshotEnding(at("features/punch-and-grab"))).toEqual(["sourceDead", "sourceIncapacitated"]);
  expect(snapshotEnding(at("items/tentacle-rod"))).toEqual(["sourceDead", "sourceIncapacitated"]);
});

// Item states with no condition that their own text ends on the source's death.
const endsWithSource = ["items/deck-of-many-things/flames", "items/ring-of-mind-shielding/imperceptible"];

test("rows that only reuse a grapple preset's base never inherit its release", () => {
  for (const row of rows.filter(entry => entry.variant && entry.rules.endsWhen?.length)) {
    const own = row.preset.variants?.find(variant => variant.key === row.variant)?.rules.endsWhen;
    expect(own ?? row.preset.endsWhen).toBeDefined();
    // Feature modes are the user's own state, ending with them as the printed rule says.
    // A Find Steed mount vanishes when its caster dies.
    expect(row.id.startsWith("features/") || row.id === "spells/find-steed" || has(row, "grappled") || has(row, "restrained")
      || row.rules.endsWhen!.includes("sourceConcentrationEnds") || endsWithSource.includes(`${row.id}/${row.variant}`)).toBe(true);
  }
});

test("effects the text lets outlive their source stay manual", () => {
  for (const id of ["items/net", "items/iron-bands-of-bilarro", "items/rope-of-entanglement", "items/apparatus-of-kwalish"]) {
    expect(at(id).rules.endsWhen).toBeUndefined();
  }
});

test("a feature's wider mode keeps the release only when its own text does", () => {
  expect(snapshotEnding(at("features/invoke-duplicity", "improved-duplicity"))).toEqual(["sourceIncapacitated"]);
  // The printed rule names only the Druid's incapacity, so a gifted emanation is removed by hand.
  expect(snapshotEnding(at("features/wrath-of-the-sea"))).toEqual(["sourceIncapacitated"]);
  expect(snapshotEnding(at("features/wrath-of-the-sea", "oceanic-gift"))).toEqual([]);
});
