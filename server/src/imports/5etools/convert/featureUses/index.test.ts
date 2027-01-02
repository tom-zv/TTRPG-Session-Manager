import { castOptionsOf } from "shared/domain/encounters/dnd5e/useAction/castOptions.js";
import { changedRules } from "shared/domain/encounters/dnd5e/useAction/spellOptions.js";
import { heldEffect } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { calculatePcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcCastingFixture } from "shared/domain/encounters/dnd5e/pcCastingFixtures.testSupport.js";
import { pcFeatureValueMark } from "shared/domain/encounters/dnd5e/pcFeatureValueMarks.js";
import { bindUse, offeredUses, paymentOptions } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { paysFor } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { printedNeeds } from "shared/domain/dnd5e/featureUse.js";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { leftPreset } from "shared/domain/dnd5e/leftEffect.js";
import { keptOff } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { answeredEffect, diceOf, plainAmount } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { rollNumber, withCalls } from "shared/domain/dnd5e/rollNumbers.js";
import { isRollChange, validStatChanges } from "shared/domain/dnd5e/statChange.js";
import { resolveUse, variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { FEATURE_USE_KEYS, featureUseGrants } from "./index.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "../pc-catalog-converter.js";
import { createSourceFilter } from "../source-filter.js";

// The reviewed uses against the pinned 5etools records. It needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

function pinnedRows(): PcCatalogImportRow[] {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const index = read("class/index.json") as Record<string, string>;
  return buildPcCatalogImportPlan({
    classFiles: [...new Set(Object.values(index))].sort().map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"),
    optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"), items: read("items.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter({ exclude: [], includeReprinted: true })).rows;
}

/** The numbers that the uses rest on and the card does not show exactly once. */
function unshown(key: string, { uses = [], featureDice, featureValues = [] }: PcCatalogMetadata): string[] {
  const shown = { dice: featureDice ? 1 : 0, dc: 0, attack: 0 };
  for (const value of featureValues) if (value.kind !== "number") shown[value.kind]++;
  // A card without dice shows its one plain number instead.
  if (!shown.dice) shown.dice = featureValues.filter(({ kind }) => kind === "number").length;
  return uses.map(printedNeeds).flatMap(needs => (["dice", "dc", "attack"] as const).filter(number => needs[number] && shown[number] !== 1)
    .map(number => `${key}: its card shows ${shown[number]} of ${number}`));
}

describe.skipIf(!existsSync(join(data, "class/index.json")))("the reviewed uses of features", () => {
  let rows: PcCatalogImportRow[], byKey: Map<string, PcCatalogImportRow>;
  beforeAll(() => {
    rows = pinnedRows();
    byKey = new Map(rows.map(row => [row.key, row]));
  });

  test.each([
    ["double jump", 3, /one Soul Fragment.*Jump.*Bonus Action.*Feather Fall.*Reaction.*no spell slot/i],
    ["warglaive mastery", 11, /Bonus Action.*one Soul Fragment.*Throw Glaive.*instead of.*slot.*one ricochet/i],
    ["disrupt", 11, /Reaction.*two Soul Fragments.*spell slot.*Counterspell/i],
  ] as const)("the %s card explains its manual alternative", (name, level, cost) => {
    const card = byKey.get(`subclassFeature:${name}|demon hunter|wow|demon hunter|wow|${level}|wow`)!.content;
    expect(card.sections[0].text).toMatch(cost);
    expect(card.metadata.uses).toBeUndefined();
  });

  test("Split Enchantment AU has no minimum of one while Empowered Transmutation AU has minimum one", () => {
    const splitPool = byKey.get("subclassFeature:split enchantment|wizard|xphb|enchanter|au|6|au")!.content.metadata.resources?.[0];
    const empowerPool = byKey.get("subclassFeature:empowered transmutation|wizard|xphb|transmuter|au|6|au")!.content.metadata.resources?.[0];
    expect(splitPool?.capacity).toEqual({ kind: "formula", by: "proficiency", factor: 0, ability: "int" });
    expect(empowerPool?.capacity).toEqual({ kind: "formula", by: "proficiency", factor: 0, ability: "int", minimum: 1 });
  });

  test("a 2024 Psi Warrior moves with an action, a Rogue trips, and a new Grasping Shot ends the one before", () => {
    const uses = (key: string) => byKey.get(key)!.content.metadata.uses;
    expect(uses("subclassFeature:telekinetic movement|fighter|xphb|psi warrior|xphb|3|xphb"))
      .toMatchObject([{ timing: "action", cost: { pool: "telekinetic-movement", amount: 1 } }]);
    expect(uses("classFeature:trip (cost: 1d6)|rogue|xphb|5|xphb")).toMatchObject([{
      limit: "turn", steps: [{ test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "effect" }] }], effect: { conditions: [{ name: "prone" }] },
    }]);
    expect(uses("optionalFeature:grasping shot|au")).toMatchObject([{ single: "grasping-shot" }]);
  });

  test("what every Rage gives comes with it by itself, and Frenzy is its holder's choice", () => {
    const always = (key: string) => byKey.get(`subclassFeature:${key}`)!.content.metadata.uses!.filter(use => use.with === "rage").map(use => use.always);
    for (const key of ["mindless rage|barbarian|xphb|berserker|xphb|6|xphb", "mindless rage|barbarian|phb|berserker|phb|6|phb", "rage of the wilds|barbarian|xphb|wild heart|xphb|3|xphb",
      "power of the wilds|barbarian|xphb|wild heart|xphb|14|xphb", "vitality of the tree|barbarian|xphb|world tree|xphb|3|xphb", "bear|barbarian|phb|totem warrior|phb|3|phb"]) expect([key, always(key)]).toEqual([key, [true]]);
    expect(always("frenzy|barbarian|phb|berserker|phb|3|phb")).toEqual([undefined]);
  });

  test("the Elk totem's speed comes with the Rage, and one creature at a time is under Quivering Palm", () => {
    const uses = (key: string) => byKey.get(key)!.content.metadata.uses;
    expect(uses("subclassFeature:elk|barbarian|phb|totem warrior|phb|3|scag"))
      .toMatchObject([{ with: "rage", effect: { changes: [{ to: "speed", amount: 15, only: { modes: ["walk"] } }] } }]);
    for (const book of ["phb", "xphb"]) expect(uses(`subclassFeature:quivering palm|monk|${book}|open hand|${book}|17|${book}`)).toMatchObject([{ single: "quivering-palm" }]);
  });

  test.each(["phb|stars|tce", "xphb|stars|xphb"])("Twinkling Constellations asks which form it takes, with the later Resistance in each (%s)", book => {
    const [twinkle] = byKey.get(`subclassFeature:full of stars|druid|${book}|14|${book.split("|")[2]}`)!.content.metadata.uses!.filter(use => use.replaces === "twinkle");
    expect(variantsOf(twinkle)).toMatchObject({ asked: true, itself: false });
    for (const { rules } of twinkle.effect!.variants!) expect(rules.changes).toContainEqual(expect.objectContaining({ kind: "defense", mode: "resist", value: "slashing" }));
  });

  test("Ethereal Step is over at the end of the current turn", () => {
    const card = byKey.get("subclassFeature:ethereal step|ranger|phb|horizon walker|xge|7|xge")!.content;
    expect(card.sections[0].text).toMatch(/Bonus Action.*end of (this|the current) turn.*manually/i);
    expect(card.metadata.uses).toMatchObject([{ timing: "bonus action", cost: { pool: "ethereal-step" } }]);
  });

  test("a class feature with a counter and a reaction can pay it as a reaction", () => {
    const exceptions = new Set([
      // Existing sheet reactions handle their own eligibility and payment.
      "Perfected Armor", "Runic Mastery", "Redirect Attack", "Glorious Defense", "Rebuke the Violent", "Draconic Disciple",
      "Elemental Rebuke", // The sheet pays, then the use deals damage.
      "Deflect Attacks", // The sheet marks the reaction. Only a later redirect costs Focus.
      "Perfected Bond", // Requires a present drake.
      "One with the Word", // The Wizard panel sets spells aside as part of the payment.
      "classFeature:flash of genius|artificer|efa|7|efa", // The older TCE printing has no panel and pays as a use.
      // The counter pays for activation or a different benefit. The later reaction is free.
      "Storm Rune", "Spirit Totem", "Living Legend", "Noble Scion", "Mobile Flourish", "Spirits from Beyond",
      "Shared Resilience", // Indomitable is another feature's counter, and only shared dice link across features. Paid on the sheet.
      // Alternative spell payments are recorded manually.
      "Double Jump", "Disrupt",
      "Death's Master", // Its targets lose their reactions. It takes none.
    ]);
    const missing = rows.filter(({ kind, key, name, content: { metadata, sections } }) =>
      (kind === "classFeature" || kind === "subclassFeature" || kind === "optionalFeature") && !key.includes("|uathemysticclass|")
      && (metadata.resources?.length || metadata.consumes?.length || metadata.uses?.some(use => use.cost)
        || sections.some(({ text }) => /expend (?:one|a) use of (?:your )?(?:Bardic Inspiration|Indomitable)/i.test(text)))
      && sections.some(({ text }) => /\b(?:take a|use your|as a|using your) reaction\b/i.test(text))
      // The revised Spell Thief pays only on a successful theft, after its free reaction.
      && !metadata.uses?.some(use => use.timing === "reaction" && (use.cost || key === "subclassFeature:spell thief|rogue|xphb|arcane trickster|xphb|17|xphb"))
      && !exceptions.has(name) && !exceptions.has(key));
    expect(missing.map(row => row.key)).toEqual([]);
  });

  test("each is on a real record, valid, paid by a counter of the feature or its class, and rests on numbers its card shows", () => {
    const using = rows.filter(row => row.content.metadata.uses).map(row => row.key);
    const speciesOf = (key: string) => `species:${key.split("|").slice(1, 3).join("|")}`;
    // A lineage without its own entry has the uses of its species.
    const taken = using.filter(key => key.startsWith("lineage:") && !FEATURE_USE_KEYS.includes(key));
    expect(taken.filter(key => !FEATURE_USE_KEYS.includes(speciesOf(key)))).toEqual([]);
    expect(using.filter(key => !taken.includes(key)).sort()).toEqual([...FEATURE_USE_KEYS].sort());
    const problems = using.flatMap(key => {
      const { kind, name, level, families, content } = byKey.get(key)!;
      const { uses = [], resources = [] } = content.metadata;
      const valid = validatePcCatalogOption({ kind, name, description: "Rules.", level, metadata: { uses, ...(uses.some(use => use.branch) && { groups: content.metadata.groups }) } } as never);
      if (kind === "feat" || kind === "species" || kind === "lineage") {
        // Whoever has a lineage holds its species' counters too.
        const counted = [...resources, ...kind === "lineage" ? byKey.get(speciesOf(key))!.content.metadata.resources ?? [] : []];
        return [...valid.ok ? [] : [`${key}: ${JSON.stringify(valid)}`], ...unshown(key, content.metadata),
          ...uses.filter(({ cost }) => cost && !counted.some(({ key: found }) => paysFor(found, cost.pool))).map(use => `${key}: no counter pays ${use.key}`)];
      }
      if (kind === "optionalFeature") {
        // Whoever has a list it stands on can take it, and pays with its own counter or one of that subclass or its class.
        const lists = rows.filter(row => row.kind === "subclassFeature" && row.references.some(({ target }) => target.key === key));
        const chosen = rows.some(owner => owner.kind === "class" && owner.content.choices.some(choice => choice.kind === "optionalFeature" && choice.filter.families.some(family => families.includes(family))));
        const unpaid = lists.flatMap(({ key: list }) => {
          const [, subclass, klass] = /^subclassFeature:[^|]+\|(([^|]+\|[^|]+)\|(?:[^|]+\|){2})/.exec(list)!;
          const counted = rows.filter(row => row.key === `class:${klass}` || row.kind === "subclassFeature" && row.key.includes(`|${subclass}`)).flatMap(row => row.content.metadata.resources ?? []);
          return uses.filter(({ cost }) => cost && ![...resources, ...counted].some(({ key: found }) => paysFor(found, cost.pool))).map(use => `${key}: ${list} has no counter for ${use.key}`);
        });
        return [...valid.ok ? [] : [`${key}: ${JSON.stringify(valid)}`], ...lists.length || chosen ? [] : [`${key}: nobody holds it`], ...unpaid, ...unshown(key, content.metadata)];
      }
      // `classFeature:turn undead|cleric|xphb|2|xphb`: whatever that class prints, with its counters and its other uses.
      const [, ...family] = /\|([^|]+)\|([^|]+)\|/.exec(key)!;
      const classRows = (of: string) => rows.filter(row => row.key === `class:${of}` || row.key.startsWith("classFeature:") && row.key.includes(`|${of}|`));
      const kin = classRows(family.join("|"));
      // The other features of its subclass, which whoever has it holds too.
      const [, subclass] = /^subclassFeature:[^|]+\|((?:[^|]+\|){4})/.exec(key) ?? [];
      const mates = subclass ? rows.filter(row => row.kind === "subclassFeature" && row.key.includes(`|${subclass}`)) : [];
      const counters = (row: PcCatalogImportRow) => [row, ...row.references.map(({ target }) => byKey.get(target.key))].flatMap(found => found?.content.metadata.resources ?? []);
      const kinUses = [...kin, ...mates].flatMap(row => row.content.metadata.uses ?? []);
      // A feature of another class that names this one in its text does not give it.
      const holders = rows.filter(owner => (owner.kind !== "classFeature" || kin.includes(owner)) && owner.references.some(({ target }) => target.key === key));
      return [
        ...valid.ok ? [] : [`${key}: ${JSON.stringify(valid)}`],
        ...holders.length ? [] : [`${key}: nobody holds it`],
        ...uses.flatMap(use => {
          // Whoever has a subclass has its class, also where another edition's class takes the subclass.
          const pays = (row: PcCatalogImportRow) => !!row.content.metadata.resources?.some(({ key: found }) => paysFor(found, use.cost!.pool));
          const unpaid = holders.filter(holder => use.cost && !mates.some(pays) && !kin.includes(holder) && !holder.key.includes(`|${family.join("|")}|`)
            && !classRows(/\|([^|]+\|[^|]+)\|/.exec(holder.key)?.[1] ?? "").some(pays) && ![...resources, ...counters(holder)].some(({ key: found }) => paysFor(found, use.cost!.pool)));
          const paid = !use.cost || [...kin, ...mates].some(pays);
          const strangers = [use.with, use.replaces].filter(other => other !== undefined && !kinUses.some(({ key: found }) => found === other));
          return [...paid ? [] : [`${key}: no counter of it or its class pays`], ...strangers.map(other => `${key}: its class has no use ${other}`), ...unpaid.map(holder => `${key}: no counter of ${holder.key} pays`)];
        }),
        ...unshown(key, content.metadata),
      ];
    });
    expect(problems).toEqual([]);
  });
});

test("Unsettling Words takes the rolled amount off the next save, or leaves a minus for the table", () => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("subclassFeature:unsettling words|bard|phb|eloquence|tce|3|tce", metadata);
  const [{ name, effect }] = metadata.uses!;
  expect(validStatChanges(effect!.changes)).toBe(true);
  const save = (typed: Record<string, number>) => rollNumber(2, { to: "save" },
    [{ source: name, rows: answeredEffect(effect!, typed).changes!.filter(isRollChange) }]);
  expect(save({}).calls[0].when).toBe("− the Bardic Inspiration roll, on the next save");
  const card = save({ "the Bardic Inspiration roll": 4 });
  expect(card.calls[0].amount).toBe(-4);
  expect(card.total).toBe(2);
  expect(withCalls(card, [card.calls[0].key]).total).toBe(-2);
});

test.each(["classFeature:deft explorer improvement|ranger|phb|10|tce", "classFeature:tireless|ranger|xphb|10|xphb"])(
  "Tireless has a minimum total of 1 for %s", key => {
    const metadata: PcCatalogMetadata = {};
    featureUseGrants(key, metadata);
    const result = metadata.uses![0].steps[0].results[0];
    if (result.kind !== "tempHp" || typeof result.amount !== "object") throw new Error("No temporary HP");
    const amount = plainAmount(result.amount, { number: () => -2 });
    expect(diceOf(amount, { level: 0, castLevel: 0, characterLevel: 10, modifier: 0 })).toMatchObject({ flat: -2, min: 1, max: 6 });
  });

test("Aura of Pain uses the same marked hit as Chaos Strike", () => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("subclassFeature:torment|demon hunter|wow|demon hunter|wow|7|wow", metadata);
  expect(metadata.uses![0]).toMatchObject({ limit: "turn", note: expect.stringMatching(/weapon.*Ranger spell attack.*Hunter.s Mark.*Chaos Strike/i) });
});

test("Spectral Defense ends as soon as the triggering attack is resolved", () => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("subclassFeature:spectral defense|ranger|phb|horizon walker|xge|15|xge", metadata);
  expect(metadata.uses![0].note).toMatch(/only.*attack.*end.*damage/i);
});

test("Soul Cleave withholds the heal until a failed save is confirmed and accepts the total for several failures", () => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("subclassFeature:soul cleave|demon hunter|wow|demon hunter|wow|3|wow", metadata);
  const [use] = metadata.uses!, actor = { instanceId: 1, templateId: 1 };
  expect(use.steps[1].results[0]).toMatchObject({ kind: "heal", amount: "byHand" });
  expect(use.note).toMatch(/Wisdom modifier for each failed save.*zero or less heals nothing/);
  const apply = (failures: number, confirmed?: boolean) => {
    const result = resolveUse(use, { runId: "", actor, source: { kind: "feature", featureId: "cleave" as PcFeatureId, use: use.key, option: { id: 1, revision: 1 } },
      payment: { kind: "none" }, rows: [
        ...[0, 1].map(index => ({ step: 0, target: { instanceId: index + 2, templateId: 2 }, outcome: index < failures ? "landed" as const : "resisted" as const })),
        { step: 1, target: actor, results: [{ result: 0, amount: failures === 2 ? 6 : 3, applies: confirmed }] },
      ], totals: [{ step: 0, result: 0, amount: 5 }], added: [], effect: null });
    if (!result.ok) throw new Error(result.message);
    return [result.steps[0].rows.filter(row => row.damage.length).length, result.steps[1].rows[0].heal];
  };
  expect(apply(0)).toEqual([0, undefined]);
  expect(apply(1)).toEqual([1, undefined]);
  expect(apply(1, true)).toEqual([1, 3]);
  expect(apply(2, true)).toEqual([2, 6]);
});

test("Focused Strike leaves its Disadvantage on a target that cannot be Stunned, and says it once on any other", () => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("subclassFeature:focused strike|monk|xphb|mystic arts|au|11|au", metadata);
  const [use] = metadata.uses!, target = { instanceId: 1, templateId: 1 };
  const left = (outcome: "landed" | "resisted", immunities: { name: string }[] = []) => {
    const resolved = resolveUse(use, { runId: "", actor: { instanceId: 0, templateId: 0 }, source: { kind: "feature", featureId: "focused" as PcFeatureId, use: use.key, option: { id: 1, revision: 1 } },
      payment: { kind: "none" }, rows: [{ step: 0, target, outcome }], totals: [], added: [], effect: { kind: "own" } });
    if (!resolved.ok) throw new Error(resolved.message);
    return resolved.steps[0].rows[0].effects.flatMap(effect => {
      const preset = leftPreset({ name: use.name, category: "Feature", concentration: false }, use.effect, effect.kind === "own" ? effect.variant : undefined);
      const snapshot = resolveEffectSnapshot(preset);
      if (!snapshot.ok) throw new Error(JSON.stringify(snapshot));
      const { conditions, reminders = [], changes } = snapshot.value;
      return keptOff(conditions, immunities, { changes }).immune ? [] : [[...conditions.map(({ name }) => name), ...reminders.map(({ text }) => text)]];
    });
  };
  const disadvantage = ["Disadvantage on saves against the Monk's spells."];
  expect(left("landed")).toEqual([disadvantage, ["stunned"]]);
  expect(left("landed", [{ name: "Stunned" }])).toEqual([disadvantage]);
  expect(left("resisted")).toEqual([disadvantage, ["The next attack roll against it has Advantage."]]);
});

test("whoever eats a treat pays for it and not its cook, brewed poison ignores Resistance, and Mantle of Inspiration reaches somebody", () => {
  const [treat, poison, mantle] = ["feat:chef|xphb", "feat:poisoner|xphb", "subclassFeature:mantle of inspiration|bard|xphb|glamour|xphb|3|xphb"].map(key => {
    const metadata: PcCatalogMetadata = {};
    featureUseGrants(key, metadata);
    return metadata.uses![0];
  });
  expect(treat.timing).toBeUndefined();
  expect([treat.note, poison.note, mantle.note]).toEqual([expect.stringContaining("its own Bonus Action"), expect.stringContaining("ignores Resistance"), expect.stringContaining("at least one")]);
});

test("Wrath of the Wild gives its Armor Class to the Ranger, more from the later feature, and none to those it frightens", () => {
  const armor = ["wrath of the wild|ranger|xphb|hollow warden|rhw|3|rhw", "rot and violence|ranger|xphb|hollow warden|rhw|11|rhw"].map(key => {
    const metadata: PcCatalogMetadata = {};
    featureUseGrants(`subclassFeature:${key}`, metadata);
    const [use] = metadata.uses!;
    return [undefined, "frightened"].map(variant => {
      const snapshot = resolveEffectSnapshot(leftPreset({ name: use.name, category: "Feature", concentration: false }, use.effect, variant));
      if (!snapshot.ok) throw new Error(JSON.stringify(snapshot));
      return snapshot.value.changes ?? [];
    });
  });
  expect(armor).toEqual([[[{ kind: "add", to: "ac", amount: 1 }], []], [[{ kind: "add", to: "ac", amount: 2 }], []]]);
});

test("those frightened by Necrotic Shroud deal none of its extra damage", () => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("species:aasimar|xphb", metadata);
  const shroud = metadata.uses!.find(use => use.key === "shroud")!;
  const added = [undefined, "fear"].map(variant => {
    const snapshot = resolveEffectSnapshot(leftPreset({ name: shroud.name, category: "Species", concentration: false }, shroud.effect, variant));
    if (!snapshot.ok) throw new Error(JSON.stringify(snapshot));
    return snapshot.value.changes?.length ?? 0;
  });
  expect(added).toEqual([1, 0]);
});

test.each(["phb", "xphb"])("Avenging Angel leaves the frightened enemy on the ground (%s)", book => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants(`subclassFeature:avenging angel|paladin|${book}|vengeance|${book}|20|${book}`, metadata);
  const [use] = metadata.uses!;
  expect(use.effect?.changes).toContainEqual(expect.objectContaining({ mode: "fly", amount: 60 }));
  const enemy = resolveEffectSnapshot(leftPreset({ name: use.name, category: "Feature", concentration: false }, use.effect, "frightened"));
  if (!enemy.ok) throw new Error(JSON.stringify(enemy));
  expect(enemy.value.conditions).toMatchObject([{ name: "frightened" }]);
  expect(enemy.value.changes ?? []).toEqual([]);
});

test.each([["xphb", "xphb", 3], ["phb", "tce", 2]])("starting as Dragon grants flight at high level (%s)", (book, source, level) => {
  const dragon = (name: string, at: number) => {
    const metadata: PcCatalogMetadata = {};
    featureUseGrants(`subclassFeature:${name}|druid|${book}|stars|${source}|${at}|${source}`, metadata);
    return metadata.uses!.find(use => use.key.startsWith("star-dragon"))!.effect!.changes;
  };
  const flight = { kind: "gives", to: "speed", mode: "fly", amount: 20, hover: true };
  expect(dragon("dragon", level)).toEqual([{ ...flight, when: "Druid level 10+" }]);
  expect(dragon("full of stars", 14)).toContainEqual(flight);
});

const baseIntent = { runId: "11111111-1111-4111-8111-111111111111", actor: { instanceId: 1, templateId: 7 }, rows: [], totals: [], effect: null, added: [] };

test.each([["PHB", 10], ["XPHB", 60]] as const)("older Valor keeps the %s Bard's Inspiration duration", (book, count) => {
  const sheet = pcCastingFixture("shadow"), { build } = sheet;
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("subclassFeature:combat inspiration|bard|phb|valor|phb|3|phb", metadata);
  const option = { id: 20, revision: 1 };
  const feature = build.features[0];
  feature.source = { name: "Combat Inspiration", catalogId: option.id, book: "PHB",
    applied: [pcFeatureValueMark({ kind: "dice", by: "characterLevel", steps: [{ level: 1, count: 1, faces: 8 }] })] };
  build.features.push({ ...feature, id: "die" as PcFeatureId, source: { name: "Bardic Inspiration", catalogId: 21, book }, poolIds: [build.pools[0].id] });
  build.pools[0].resourceKey = "bardic-inspiration";
  build.spellSources = [];
  sheet.context.capabilities.commands.push("spendPool");
  build.classes[0].origin.name = "Bard";
  sheet.calculated = calculatePcSheet(sheet.entity, build, sheet.play);
  sheet.featureCatalog = { 20: { kind: "subclassFeature", origin: "imported", revision: 1, uses: metadata.uses } };
  const offered = offeredUses(sheet);
  expect(offered).toHaveLength(1);
  const bound = bindUse(sheet, { ...baseIntent, source: { kind: "feature", featureId: feature.id, use: offered[0].use.key, option },
    payment: { kind: "pool", poolId: build.pools[0].id } }, { options: [{ ...option, uses: metadata.uses }] });
  if (!bound.ok) throw new Error(bound.message);
  expect(bound).toMatchObject({ ok: true, use: { rules: { effect: { duration: { kind: "minutes", count } } } } });
});

test("both ways to start Innate Sorcery share one name, which the board counts once", () => {
  const names = ["classFeature:innate sorcery|sorcerer|xphb|1|xphb", "classFeature:sorcery incarnate|sorcerer|xphb|7|xphb"].map(key => {
    const metadata: PcCatalogMetadata = {};
    featureUseGrants(key, metadata);
    return metadata.uses![0].name;
  });
  expect(new Set(names).size).toBe(1);
});

test("a Sorcerer spell binds at DC 14 during Innate Sorcery and 13 once it ends", () => {
  const sheet = pcCastingFixture("shadow"), { entity, build, play } = sheet;
  entity.abilityScores.cha = 14;
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("classFeature:innate sorcery|sorcerer|xphb|1|xphb", metadata);
  const [{ name, effect }] = metadata.uses!;
  const [caster] = build.classes, [source] = build.spellSources;
  const other = { ...caster, id: "bard" as typeof caster.id, level: 1, origin: { name: "Bard" } };
  build.classes.push(other);
  build.spellSources.push({ ...source, id: "songs" as typeof source.id, classId: other.id, spells: [{ ...source.spells[0], id: "song" as typeof source.spells[number]["id"], binding: undefined }] });
  const rows = heldEffect(effect!, { number: () => 0, classId: caster.id }).changes!;
  for (const running of [true, false]) {
    const changes = running ? [{ id: "innate", source: name, rows }] : [];
    sheet.calculated = calculatePcSheet(entity, build, play, [], { board: { changes } });
    const [spell, song] = sheet.calculated.spells;
    expect(song.dc).toBe(13);
    const bound = bindUse(sheet, { ...baseIntent, source: { kind: "spell", sourceId: spell.sourceId, entryId: spell.id, spell: null },
      payment: { kind: "cast", casting: paymentOptions(sheet, spell)[0].casting } }, {});
    expect(bound).toMatchObject({ ok: true, use: { dc: running ? 14 : 13 } });
  }
});

test.each(["careful", "distant", "empowered", "extended", "heightened", "quickened", "seeking", "subtle", "transmuted", "twinned"])(
  "%s is a priced cast option in each printing", name => {
    for (const book of ["xphb", name === "seeking" || name === "transmuted" ? "tce" : "phb"]) {
      const metadata: PcCatalogMetadata = {};
      featureUseGrants(`optionalFeature:${name} spell|${book}`, metadata);
      const [use] = metadata.uses!;
      const amount = name === "heightened" ? book === "xphb" ? 2 : 3 : name === "quickened" || name === "seeking" && book === "tce" ? 2 : 1;
      expect(use.cost).toEqual({ pool: "sorcery-points", ...name === "twinned" && book === "phb" ? { per: { level: 1 } } : { amount } });
      const change = new Map([["transmuted", "transmute"], ["extended", "extend"], ["twinned", "twin"], ["heightened", "heightened"], ["careful", "careful"]]).get(name);
      expect(use.onCast).toEqual({
        group: "metamagic",
        ...((name === "empowered" || name === "seeking") && { beside: true }),
        ...(name === "empowered" && { rollsDamage: true }),
        ...(name === "seeking" && { spellAttack: true }),
        ...(name === "distant" && { notSelf: true }),
        ...(book === "xphb" && name === "quickened" && { takes: "bonus action" }),
        ...(book === "xphb" && change && { change }),
      });
      expect(use.note).toBeTruthy();
    }
  });

test("Words of Creation gives either Power Word two targets at no further cost", () => {
  const metadata: PcCatalogMetadata = {};
  featureUseGrants("classFeature:words of creation|bard|xphb|20|xphb", metadata);
  const sheet = pcCastingFixture("shadow");
  sheet.featureCatalog = { 20: { kind: "classFeature", origin: "imported", revision: 1, uses: metadata.uses } };
  expect(castOptionsOf(sheet, { name: "Power Word Stun" }, 8)).toEqual([]);
  for (const name of ["Power Word Heal", "Power Word Kill"]) {
    const choices = castOptionsOf(sheet, { name }, 9);
    expect(choices).toMatchObject([{ amount: 0, payers: [] }]);
    const cast = changedRules({ steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null, results: [] }] }, choices);
    expect(cast.steps[0].targets).toEqual({ who: "creatures", count: { base: 2 } });
  }
});

test("Wizard cast options emit the right onCast rules and Split Enchantment AU has no minimum of one", () => {
  const check = (key: string) => {
    const metadata: PcCatalogMetadata = {};
    featureUseGrants(key, metadata);
    return metadata.uses!;
  };
  for (const key of ["subclassFeature:sculpt spells|wizard|xphb|evoker|xphb|6|xphb", "subclassFeature:sculpt spells|wizard|phb|evocation|phb|2|phb"]) {
    expect(check(key)).toMatchObject([{ key: "sculpt", name: "Sculpt Spells", onCast: { school: "evocation", change: "sculpt" }, steps: [] }]);
    expect(check(key)[0].cost).toBeUndefined();
  }
  expect(check("subclassFeature:split enchantment|wizard|xphb|enchanter|au|6|au")).toMatchObject([
    { key: "split", name: "Split Enchantment", onCast: { school: "enchantment", slot: true, change: "twin" }, cost: { pool: "split-enchantment", amount: 1 }, steps: [] },
  ]);
  expect(check("subclassFeature:split enchantment|wizard|phb|enchantment|phb|10|phb")).toMatchObject([
    { key: "split", name: "Split Enchantment", onCast: { school: "enchantment", minLevel: 1, change: "secondTarget" }, steps: [] },
  ]);
  expect(check("subclassFeature:empowered transmutation|wizard|xphb|transmuter|au|6|au")).toMatchObject([
    { key: "empower", name: "Empowered Transmutation", onCast: { school: "transmutation", slot: true, noAttackOrSave: true, change: "level" }, cost: { pool: "empowered-transmutation", amount: 1 }, steps: [] },
  ]);
  expect(check("subclassFeature:undead thralls|wizard|xphb|necromancer|au|6|au")).toMatchObject([
    { key: "thralls", name: "Undead Thralls", onCast: { spells: ["Animate Dead"], change: "level" }, steps: [] },
  ]);
});
