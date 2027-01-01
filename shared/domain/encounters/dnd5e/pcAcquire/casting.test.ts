import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogMetadata, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureId, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcSpellKey, pcSpellMark } from "../pcSpellGrants.js";
import { castingAbility, PC_INITIATE_ABILITY, pcDefaultPackage, pcSiblingNamedSpells, pcSpellbookClass, pcSpellbookIds, pcGivenCopy } from "./casting.js";
import { pcAcquireChoices } from "./choices.js";
import { pcReconcileSpellGrants } from "./grants.js";
import { acquire, classOf, entity, ID, option, withClass } from "./fixtures.testSupport.js";
import { resolveAcquirePlan } from "./plan.js";
import { refreshPcOrigin, withoutFeature } from "./refresh.js";
import { pcWithoutDisplacedBranches } from "./replacements.js";

describe("pcSiblingNamedSpells: a package's \"a different spell\" pick (Q72)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const ask = (id: string): PcCatalogChoice => ({
    kind: "spell", key: `${id}-known-_-1`, label: "Choose spells", count: 1, filter: { levels: [0], classes: ["Wizard"] }, mode: "known", branch: pkg(id), spellGrant: { groupId: id },
  });
  const named = (id: string, name: string) => ({ name, source: "xphb", group: id, mode: "known" as const, spellGrant: { groupId: id } });
  const packages = (ids: string[]): PcCatalogMetadata => ({
    groups: [{ id: "spell-package", label: "Spell package", alternatives: ids.map(id => ({ id, label: id })) }],
    spellGroups: ids.map(id => ({ id, label: id, branch: pkg(id) })),
  });
  const coldCaster = option(950, "feat", "Cold Caster", {
    metadata: { ...packages(["spells-1", "spells-2"]), spellSuggestions: [named("spells-1", "ray of frost")] }, choices: [ask("spells-2")],
  });

  test("Cold Caster's second package leaves out the first package's Ray of Frost", () => {
    expect([...pcSiblingNamedSpells(coldCaster, ask("spells-2"))]).toEqual(["ray of frost"]);
  });

  test.each<[string, Partial<PcCatalogOptionDetail>]>([
    ["the other package also asks for a spell", { choices: [ask("spells-1"), ask("spells-2")] }],
    ["the choice's own package names a spell", { metadata: { ...coldCaster.metadata, spellSuggestions: [named("spells-1", "ray of frost"), named("spells-2", "light")] } }],
    ["the group has three packages", { metadata: { ...packages(["spells-1", "spells-2", "spells-3"]), spellSuggestions: [named("spells-1", "ray of frost")] } }],
    ["the other package only expands a list", { metadata: { ...coldCaster.metadata, spellSuggestions: [{ ...named("spells-1", "ray of frost"), mode: "expanded" }] } }],
  ])("nothing is left out when %s", (_, patch) => {
    expect(pcSiblingNamedSpells({ ...coldCaster, ...patch }, ask("spells-2")).size).toBe(0);
  });

  test("a choice outside any package excludes nothing", () => {
    expect(pcSiblingNamedSpells(coldCaster, { ...ask("spells-2"), branch: undefined }).size).toBe(0);
  });
});

describe("a grant with a substitute: \"if you already know it, a different cantrip\" (C3b)", () => {
  const key = "branch.granted-cantrip";
  const branch = (alternativeId: string) => ({ groupId: "granted-cantrip", alternativeId });
  const illusion = option(700, "subclass", "Illusionist", {
    metadata: {
      groups: [{ id: "granted-cantrip", label: "Minor Illusion", alternatives: [{ id: "named", label: "Minor Illusion" }, { id: "other", label: "A different Wizard cantrip" }] }],
      spellGroups: [{ id: "named", label: "Minor Illusion", branch: branch("named") }, { id: "other", label: "Other", branch: branch("other") }],
      spellSuggestions: [{ name: "minor illusion", source: "xphb", mode: "known", level: 3, spellGrant: { groupId: "named", levelBasis: "classLevel" } }],
    },
    choices: [{
      kind: "spell", key: "other-known", label: "Choose spells", count: 1, level: 3, mode: "known", filter: { levels: [0], classes: ["Wizard"] },
      branch: branch("other"), spellGrant: { groupId: "other", levelBasis: "classLevel" },
    }],
  });
  const owner = `subclass:${ID}` as const;
  const spell = (id: string, name = "Minor Illusion"): PcSpell => ({ id: id as PcSpellId, name, level: 0, availability: "learned" });
  /** A Wizard 3 holding these spells; `granted` ids carry the subclass's mark from before the packages. */
  function wizard(spells: PcSpell[], granted: string[] = []): PcBuild {
    const line = pcSpellKey(`${illusion.id}:spell:minor`, "spells-1", undefined, undefined);
    const entry = classOf({ subclass: {
      name: "Illusionist", catalogId: illusion.id, choices: [],
      applied: granted.map(id => pcSpellMark(id as PcSpellId, line, 3, "classLevel")),
    } });
    return withClass(entry, {
      spellSources: [{ id: "class" as PcSpellSourceId, classId: ID, origin: { name: "Wizard" }, spells }],
    });
  }

  test.each<[string, PcBuild, string]>([
    ["nothing holds it", wizard([spell("a", "Fire Bolt")]), "named"],
    ["another source holds it", wizard([spell("a")]), "other"],
    ["another printing is held in another case", wizard([spell("a", "MINOR ILLUSION")]), "other"],
    ["only this subclass's own grant holds it", wizard([spell("a")], ["a"]), "named"],
    ["its own grant and another copy", wizard([spell("a"), spell("b")], ["a"]), "other"],
  ])("the package when %s", (_, build, alternativeId) => {
    expect(pcDefaultPackage(illusion, build, owner)).toMatchObject({ key, alternativeId });
  });

  test("an option with no substitute has no default", () => {
    expect(pcDefaultPackage(option(701, "subclass", "Plain"), wizard([]), owner)).toBeUndefined();
  });

  const context = (build: PcBuild) => ({ build, entity, characterLevel: 3, classId: ID });
  const asked = (build: PcBuild) => pcAcquireChoices(illusion, context(build)).map(choice => choice.key);

  test("a right grant made before the packages opens no question; a doubled one can be switched", () => {
    expect(pcGivenCopy(illusion, wizard([spell("a")], ["a"]), owner)).toEqual(["a"]);
    expect(asked(wizard([spell("a")], ["a"]))).not.toContain(key);
    expect(asked(wizard([spell("a"), spell("b")], ["a"]))).toContain(key);
    expect(asked(wizard([]))).toContain(key);
  });

  test("the same grant opens no question by a player's record that does not name the spell", () => {
    const later = { name: "Summon Beast", source: "xphb", mode: "prepared" as const, level: 6, spellGrant: { groupId: "spells-1", levelBasis: "classLevel" as const } };
    const record = { ...illusion, metadata: { ...illusion.metadata, spellSuggestions: [later] }, spellPairs: [{ groupId: "granted-cantrip", named: "named", other: "other" }] };
    const beasts = [{ ...spell("s", "Summon Beast"), level: 2 }, { ...spell("f", "Summon Fey"), level: 3 }];
    const asks = (build: PcBuild) => pcAcquireChoices(record, context(build)).map(choice => choice.key);
    expect(asks(wizard([spell("a"), ...beasts], ["a", "s", "f"]))).not.toContain(key);
    expect(pcGivenCopy(record, wizard([spell("a"), ...beasts], ["a", "s", "f"]), owner)).toEqual(["a"]);
    // The school's other grants are not that copy.
    expect(asks(wizard(beasts, ["s", "f"]))).toContain(key);
    expect(asks(wizard([spell("a")]))).toContain(key);
  });

  const answered = (build: PcBuild, alternative: string): PcBuild => ({ ...build, classes: build.classes.map(entry => ({
    ...entry, subclass: { ...entry.subclass!, choices: [{ key, selections: [{ key: alternative, label: alternative }] }] },
  })) });

  const reconciled = (build: PcBuild) => pcReconcileSpellGrants(build, build, { ref: owner, option: illusion });

  test("another cantrip keeps the given copy until its pick is held, then gives up only that copy, once", () => {
    const pending = answered(wizard([spell("a"), spell("b")], ["a"]), "other");
    expect(reconciled(pending).spellSources).toEqual(pending.spellSources);
    const pick = pcSpellMark("c" as PcSpellId, "pick", 3, "classLevel", "other-known", branch("other"));
    const held = pending.spellSources[0].spells;
    const picked: PcBuild = {
      ...pending, spellSources: [{ ...pending.spellSources[0], spells: [...held, { ...spell("c", "Fire Bolt"), spellId: 5 }] }],
      classes: pending.classes.map(entry => ({ ...entry, subclass: {
        ...entry.subclass!, applied: [...entry.subclass!.applied!, pick],
        choices: [...entry.subclass!.choices!, { key: "other-known", selections: [{ key: "pick-5", label: "Fire Bolt", spellId: 5 }] }],
      } })),
    };
    const next = reconciled(picked);
    expect(next.spellSources[0].spells.map(entry => entry.id)).toEqual(["b", "c"]);
    expect(next.classes[0].subclass?.applied).toEqual([pick]);
    expect(reconciled(next)).toEqual(next);
  });

  test("a class with the same packages has no old copy: its own level pick stays under either answer", () => {
    const mimic = option(702, "class", "Mimic", { metadata: illusion.metadata, choices: illusion.choices });
    const ref = `class:${ID}` as const;
    const marks = [pcSpellMark("a" as PcSpellId, "level", 1, "classLevel"), pcSpellMark("b" as PcSpellId, "pick", 3, "classLevel", "other-known", branch("other"))];
    for (const alternative of ["named", "other"]) {
      const entry = classOf({ origin: { name: "Mimic", catalogId: mimic.id, applied: marks, choices: [
        { key, selections: [{ key: alternative, label: alternative }] },
        { key: "other-known", selections: [{ key: "pick-5", label: "Fire Bolt", spellId: 5 }] },
      ] } });
      const build = withClass(entry, {
        levels: [{ level: 1, classId: ID, spells: [4] }],
        spellSources: [{ id: "class" as PcSpellSourceId, classId: ID, origin: { name: "Mimic" }, spells: [{ ...spell("a"), spellId: 4 }, { ...spell("b", "Fire Bolt"), spellId: 5 }] }],
      });
      const released = pcWithoutDisplacedBranches({ build, entity }, ref, mimic, new Map([["granted-cantrip", alternative]])).build;
      const next = pcReconcileSpellGrants(released, released, { ref, option: mimic });
      expect(next.spellSources[0].spells.map(held => held.id)).toContain("a");
      expect(next.classes[0].origin.applied).toContain(marks[0]);
      expect(next.levels).toEqual(build.levels);
    }
  });

  test("refreshing the subclass keeps the old grant and its mark", () => {
    const build = wizard([spell("a")], ["a"]);
    const refreshed = refreshPcOrigin(build, owner, illusion)!;
    expect(refreshed.spellSources[0].spells.map(held => held.id)).toEqual(["a"]);
    expect(refreshed.classes[0].subclass?.applied).toEqual(build.classes[0].subclass?.applied);
  });
});

describe("the ability a feat's spells use (C5-2)", () => {
  const values = [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }];
  const chosen = (key: string, value: string) => ({ key, selections: [{ key: value, label: value }] });
  const magic = (abilityChoiceKey: string): PcCatalogMetadata => ({
    spellGroups: [{ id: "spells-1", label: "Spells", abilityChoiceKey }],
    spellSuggestions: [{ name: "mage hand", source: "XPHB", mode: "known", spellGrant: { groupId: "spells-1" } }],
  });
  const raised = option(960, "feat", "Telekinetic", {
    metadata: magic("ability-1"), choices: [{ kind: "ability", key: "ability-1", label: "Ability score increase", count: 1, values, amount: 1, ceiling: 20 }],
  });

  test("the feat's own increase names it, also at 20 where it is worth no point", () => {
    expect(castingAbility(raised, [], undefined)).toBeUndefined();
    expect(castingAbility(raised, [chosen("ability-1", "wis")], undefined)).toBe("wis");
    // An old answer to a question the feat no longer asks decides nothing.
    expect(castingAbility(raised, [chosen("spellcasting-ability", "cha")], undefined)).toBeUndefined();
    const context = { build: withClass(), entity: { ...entity, abilityScores: { ...entity.abilityScores, wis: 20 } }, characterLevel: 1, selections: [chosen("ability-1", "wis")] };
    const spell = resolveAcquirePlan(raised, context).lines.find(line => line.apply?.kind === "spell");
    expect(spell?.apply).toMatchObject({ kind: "spell", spell: { ability: "wis" } });
  });

  test("a feat that follows another offers only the ability that one casts with", () => {
    const question = { kind: "ability" as const, key: PC_INITIATE_ABILITY, label: "Ability", count: 1, values, context: "spellcasting" as const };
    const initiate = option(961, "feat", "Initiate of High Sorcery", {
      metadata: magic("casting"), choices: [{ ...question, key: "casting" }],
    });
    const other = option(962, "feat", "Fey Touched", { metadata: { spellGroups: [{ id: "a", label: "A", ability: "cha" }] } });
    const robes = option(963, "feat", "Adept of the Red Robes", {
      metadata: magic(PC_INITIATE_ABILITY), choices: [question], references: [{ relation: "mention", option: initiate }],
    });
    const held = (detail: PcCatalogOptionDetail, choices: PcFeature["choices"]): PcFeature =>
      ({ id: `feature-${detail.id}` as PcFeature["id"], name: detail.name, category: "feat", source: { name: detail.name, catalogId: detail.id }, choices, paragraphs: [] });
    const offered = (features: PcFeature[]) => {
      const [choice] = pcAcquireChoices(robes, { build: withClass(undefined, { features }), characterLevel: 1, options: new Map([initiate, other].map(row => [row.id, row])) });
      return choice.kind === "ability" ? choice.values.map(({ value }) => value) : undefined;
    };
    expect(offered([held(initiate, [chosen("casting", "wis")]), held(other, [])])).toEqual(["wis"]);
    // Nothing to follow yet: every ability stays open.
    expect(offered([held(initiate, []), held(other, [])])).toEqual(["int", "wis", "cha"]);
  });
});

// PHB pp. 118-119: the record writes its spell in the spellbook, "if it is not there already".
describe("a spell a record writes in the spellbook (C9-1)", () => {
  const thralls = option(710, "subclassFeature", "Undead Thralls", {
    metadata: {
      spellGroups: [{ id: "spells-1", label: "Spell package 1" }],
      spellSuggestions: [{ name: "animate dead", source: "PHB", level: 6, mode: "known", spellGrant: { groupId: "spells-1", levelBasis: "classLevel", book: true } }],
    },
  });
  const casting = { ability: "int" as const, progression: "full" as const, preparation: "prepared" as const };
  const caster = (rules: PcClass["rules"], spells: PcSpell[] = [], source: Partial<PcSpellSource> = {}): PcBuild => withClass(classOf({ level: 6, rules }),
    { spellSources: [{ id: "class" as PcSpellSourceId, classId: ID, origin: { name: "Runeguard" }, spells, ...source }] });
  const wizard = (spells: PcSpell[] = []) => caster({ spellcasting: { ...casting, bookByLevel: [6, 2, 2, 2, 2, 2] } }, spells);
  const typed = (patch: Partial<PcSpell>): PcSpell => ({ id: "typed" as PcSpellId, name: "Animate Dead", level: 3, availability: "preparable", ...patch });
  const context = { classId: ID, entity };
  const held = (build: PcBuild) => build.spellSources.flatMap(source => source.spells);

  test("goes in the class's book unprepared, and Update keeps it there", () => {
    const { build: next } = acquire(thralls, wizard(), context);
    expect(held(next)).toMatchObject([{ name: "animate dead", availability: "preparable", inSpellbook: true }]);
    expect(next.spellSources[0].ritualFromSpellbook).toBe(true);
    const owner = `feature:${next.features[0].id}` as const;
    expect(held(refreshPcOrigin(next, owner, thralls)!)).toMatchObject([{ availability: "preparable", inSpellbook: true }]);
    // Taken again, it is already there.
    expect(held(acquire(thralls, next, context).build)).toHaveLength(1);
  });

  test("adds no second copy of the player's own book entry, and leaves it as typed", () => {
    const own = typed({ inSpellbook: true });
    expect(held(acquire(thralls, wizard([own]), context).build)).toEqual([own]);
  });

  test("still writes it when the character has the spell outside the book", () => {
    const { build: next } = acquire(thralls, wizard([typed({ availability: "alwaysPrepared" })]), context);
    expect(held(next).filter(spell => spell.inSpellbook)).toHaveLength(1);
  });

  // PHB p. 118: only a class that keeps a spellbook writes in one. A GM may add the feature to any class.
  test.each(["Cleric", "Sorcerer", "Druid", "Wizard"])("is granted as any other spell to a %s, which keeps no book", name => {
    const { build: next } = acquire(thralls, named(name, caster({ spellcasting: casting })), context);
    expect(held(next)).toMatchObject([{ name: "animate dead", availability: "alwaysPrepared" }]);
    expect(held(next)[0]).not.toHaveProperty("inSpellbook");
    expect(next.spellSources[0]).not.toHaveProperty("ritualFromSpellbook");
  });

  const named = (name: string, build: PcBuild): PcBuild => ({ ...build, classes: [{ ...build.classes[0], origin: { name } }] });
  const shield = typed({ id: "shield" as PcSpellId, name: "Shield", level: 1, inSpellbook: true });

  // A Wizard saved before the book table: its source need not be marked.
  test.each<[string, PcClass["rules"], PcSpell[]]>([
    ["an explicit preset and an empty source", undefined, []],
    ["an explicit preset and a book spell", undefined, [shield]],
    ["casting and recovery without the table", { spellcasting: casting, arcaneRecovery: true }, []],
    ["rules without the table and a book spell", { spellcasting: casting }, [shield]],
  ])("goes in the book of an older Wizard with %s", (_, rules, spells) => {
    const build = named("Wizard", caster(rules, spells));
    if (!rules) build.classes[0].rulesClass = "wizard";
    const { build: next } = acquire(thralls, build, context);
    expect(held(next).find(spell => spell.name === "animate dead")).toMatchObject({ availability: "preparable", inSpellbook: true });
    expect(next.spellSources[0].ritualFromSpellbook).toBe(true);
  });

  test.each([["a source marked as a book", { ritualFromSpellbook: true }, []], ["a source holding a book spell", {}, [shield]]])(
    "goes in the book of another class with %s", (_, source, spells: PcSpell[]) => {
      const { build: next } = acquire(thralls, caster({ spellcasting: casting }, spells, source), context);
      expect(held(next).find(spell => spell.name === "animate dead")).toMatchObject({ inSpellbook: true });
    });

  // The feature as the library's "Its own class" stores it, then given its spell by Update.
  const school = { name: "Necromancy", catalogId: 700, choices: [] };
  const parented = { ...thralls, parent: option(700, "subclass", "Necromancy") };
  const holding = (build: PcBuild): PcBuild => ({
    ...build, classes: build.classes.map(entry => ({ ...entry, subclass: school })),
    features: [{ id: "thralls" as PcFeatureId, name: thralls.name, source: { name: thralls.name, catalogId: thralls.id }, category: "class", choices: [], paragraphs: [] }],
  });
  const added = (before: PcBuild) => pcReconcileSpellGrants(before, acquire(parented, before, { entity, featureId: "thralls" as PcFeatureId }).build,
    { ref: `feature:${"thralls" as PcFeatureId}`, option: parented });

  test("links a held feature without a class to the one that holds its parent, so its spell stays until the feature goes", () => {
    const saved = added(holding(wizard()));
    expect(saved.features[0].classId).toBe(ID);
    expect(held(saved)).toMatchObject([{ name: "animate dead", inSpellbook: true }]);
    expect(held(pcReconcileSpellGrants(saved, saved))).toHaveLength(1);
    expect(held(pcReconcileSpellGrants(saved, withoutFeature(saved, "thralls" as PcFeatureId)))).toEqual([]);
  });

  test("leaves it unlinked where two classes hold the parent", () => {
    const two = wizard();
    const saved = added(holding({ ...two, classes: [...two.classes, { ...two.classes[0], id: "second" as PcClassId }] }));
    expect(saved.features[0]).not.toHaveProperty("classId");
  });
});

// XPHB p. 167 and PHB p. 112: Spell Mastery and Signature Spells name spells in the Wizard's own spellbook.
describe("the spellbook a choice reads (C9-2)", () => {
  const entry = (id: string, catalogId: number): PcClass => classOf({ id: id as PcClassId, origin: { name: id, catalogId, choices: [] }, level: 18 });
  const spell = (spellId: number, patch: Partial<PcSpell> = {}): PcSpell =>
    ({ id: `spell-${spellId}` as PcSpellId, name: `Spell ${spellId}`, level: 1, spellId, availability: "preparable", ...patch });
  const source = (classId: string, spells: PcSpell[]): PcSpellSource => ({ id: `${classId}-source` as PcSpellSourceId, classId: classId as PcClassId, origin: { name: classId }, spells });
  const build: PcBuild = { ...withClass(entry("wizard", 1)), classes: [entry("wizard", 1), entry("cleric", 2)],
    spellSources: [source("wizard", [spell(10, { inSpellbook: true }), spell(11)]), source("cleric", [spell(20), spell(21, { inSpellbook: true })])] };
  const mastery = { id: 50, parent: { id: 1 } };
  const book = (from: PcBuild, option: Parameters<typeof pcSpellbookClass>[1], classId?: PcClassId) => [...pcSpellbookIds(from, pcSpellbookClass(from, option, classId))];

  test("holds the class's own book entries only, never its other spells or another class's", () => {
    expect(book(build, mastery)).toEqual([10]);
    expect(book(build, mastery, "cleric" as PcClassId)).toEqual([21]);
  });

  test("is the held feature's class where the option's parent is no class of the build", () => {
    const feature: PcFeature = { id: "held" as PcFeatureId, name: "Spell Mastery", category: "class", classId: "wizard" as PcClassId, source: { name: "Spell Mastery", catalogId: 50 }, choices: [], paragraphs: [] };
    expect(book({ ...build, features: [feature] }, { id: 50, parent: { id: 9 } })).toEqual([10]);
    expect(book(build, { id: 50, parent: { id: 9 } })).toEqual([]);
  });
});
