import { describe, expect, test } from "vitest";
import type { PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import { printedUses, readPrintedUses } from "./printedUses.js";

const long: PcCatalogResource["recovery"] = [{ on: "long", kind: "all" }];
const shortOrLong: PcCatalogResource["recovery"] = [{ on: "short", kind: "all" }, { on: "long", kind: "all" }];
const once: PcCatalogResource["capacity"] = { kind: "fixed", amount: 1 };
const proficiency: PcCatalogResource["capacity"] = { kind: "formula", by: "proficiency", factor: 1 };

const feature = (...entries: unknown[]) => readPrintedUses({ key: "classFeature:sample", kind: "classFeature", name: "Sample", entries })
  .map(use => use.resource);
const trait = (name: string, ...entries: unknown[]) => ({ type: "entries", name, entries });
const species = (...entries: unknown[]) => readPrintedUses({ key: "species:sample", kind: "species", name: "Sample", entries })
  .map(use => use.resource);
const sample = (capacity: PcCatalogResource["capacity"], recovery = long) => [{ key: "sample", label: "Sample", capacity, recovery }];

describe("a printed rest limit becomes a counter", () => {
  test.each<[form: string, text: string, capacity: PcCatalogResource["capacity"], recovery: PcCatalogResource["recovery"]]>([
    ["once", "Once you use this feature, you can't use it again until you finish a long rest.", once, long],
    ["once, either rest", "Once you use this feature, you can't use it again until you finish a Short or Long Rest.", once, shortOrLong],
    ["once, a rest or initiative", "Once you use this benefit, you can't use it again until you roll {@variantrule Initiative|XPHB} or finish a Short or Long Rest.",
      once, [...shortOrLong, { on: "initiative", kind: "fixed", amount: 1 }]],
    ["once, initiative named at the start of combat",
      "Once you use this ability, you can't use it again until you roll initiative at the start of combat or until you finish a short or long rest.",
      once, [...shortOrLong, { on: "initiative", kind: "fixed", amount: 1 }]],
    ["a rest owed first", "Once you do so, you must finish a short or long rest before you can use it again.", once, shortOrLong],
    ["a restore that is paid for", "Once you use this feature, you can't use it again until you finish a Long Rest unless you spend 5 Sorcery Points.",
      once, long],
    ["a printed number", "You can use this feature twice, and you regain all expended uses when you finish a long rest.",
      { kind: "fixed", amount: 2 }, long],
    ["proficiency", "You can use this feature a number of times equal to your Proficiency Bonus. You regain all expended uses when you finish a long rest.",
      proficiency, long],
    ["an ability with its minimum",
      "You can use this feature a number of times equal to your Wisdom modifier (minimum of once). You regain all expended uses when you finish a long rest.",
      { kind: "formula", by: "proficiency", factor: 0, ability: "wis", minimum: 1 }, long],
    ["an ability without one",
      "You can do this a number of times equal to your Intelligence modifier, and you regain all expended uses when you finish a long rest.",
      { kind: "formula", by: "proficiency", factor: 0, ability: "int" }, long],
    ["a use beside a level-sized amount", "You regain hit points equal to twice your level. You can't use this feature again until you finish a long rest.",
      once, long],
  ])("%s", (_form, text, capacity, recovery) => {
    expect(feature(text)).toEqual(sample(capacity, recovery));
  });

  test.each<[reason: string, text: string]>([
    ["a duration that ends on a rest", "The mark lasts until you finish a long rest."],
    ["once a turn", "You can use this feature only once per turn."],
    ["a limit on the target", "On a successful save, you can't use this feature on the attacker again until you finish a long rest."],
    ["another creature's limit", "A creature that benefits from it can't do so again until it finishes a long rest."],
    ["days", "Once you use this feature, you can't use it again for 7 days."],
    ["rolled rests", "Once you use this feature, you can't use it again until you finish 1d4 long rests."],
    ["a spell cast free", "You can cast {@spell jump} once with this trait, and you regain the ability to do so when you finish a long rest."],
    ["a free cast behind a feature", "You can cast {@spell command} without expending a spell slot. Once you use this feature, you can't use it again until you finish a long rest."],
    ["another pool's use", "You can expend a use of your Wild Shape to summon a spirit."],
    ["a partial refill", "You can use this feature twice. You regain one expended use when you finish a short rest, and all of them when you finish a long rest."],
    ["a count that grows by level",
      "You can't use this feature again until you finish a long rest. Starting at 13th level, you can use it twice between long rests."],
    ["a count it cannot size",
      "You can use this feature a number of times equal to half your level, and you regain all expended uses when you finish a long rest."],
  ])("nothing for %s", (_reason, text) => {
    expect(feature(text)).toEqual([]);
  });

  test("each named ability has its own counter, and a free cast beside a changed casting does not hide the change", () => {
    const limit = "Once you use this benefit, you can't use it again until you finish a long rest.";
    expect(feature(trait("Drain", limit), trait("Transmute", limit)).map(resource => resource.key)).toEqual(["drain", "transmute"]);
    expect(feature(
      "You can cast {@spell polymorph} without expending a spell slot. You regain the ability to cast it in this way when you finish a long rest.",
      "Once you modify the spell using this feature, you can't do so again until you finish a long rest.",
    )).toEqual(sample(once));
  });

  test("a species trait names its counter and one opening later counts from that character level", () => {
    expect(species(trait("Draconic Flight", "When you reach character level 5, you sprout wings. " +
      "Once you use this trait, you can't use it again until you finish a long rest."))).toEqual([
      { key: "draconic-flight", label: "Draconic Flight", capacity: { kind: "table", by: "characterLevel", table: [0, 0, 0, 0, 1] }, recovery: long },
    ]);
    // A later sentence upgrades what is there from the start.
    expect(species(trait("Fey Step", "You can use this trait a number of times equal to your proficiency bonus, and you regain all expended uses when you finish a long rest.",
      "When you reach 3rd level, your step also charms."))).toEqual([{ key: "fey-step", label: "Fey Step", capacity: proficiency, recovery: long }]);
  });

  test("an item, a sidebar and a class record give nothing", () => {
    const limit = "Once you use this feature, you can't use it again until you finish a long rest.";
    expect(feature({ type: "inset", name: "Variant", entries: [limit] })).toEqual([]);
    expect(readPrintedUses({ key: "class:sample", kind: "class", name: "Sample", entries: [limit] })).toEqual([]);
    expect(feature("This item has 4 charges and regains 1d4 expended charges daily at dawn.")).toEqual([]);
  });

  test("a reviewed counter under the same key wins and others stay beside it", () => {
    const reviewed = sample({ kind: "fixed", amount: 3 })[0];
    const metadata = { resources: [reviewed] };
    printedUses({ key: "classFeature:sample", kind: "classFeature", name: "Sample", entries: [
      "Once you use this feature, you can't use it again until you finish a long rest.",
      trait("Other", "Once you use this benefit, you can't use it again until you finish a long rest."),
    ] }, metadata);
    expect(metadata.resources.map(resource => [resource.key, resource.capacity])).toEqual([["sample", reviewed.capacity], ["other", once]]);
  });
});
