// Controls for the drift check on a few made-up records, so they run without the upstream cache: each
// change to the input has to be reported by kind, book, record and path.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { account, compareIdentities } from "./accounting.js";
import { checkAnswers, checkEffects, parseAnswers, parseEffects } from "./answers.js";
import { loadReviewed, main, report, runCheck, type Reviewed } from "./check.js";
import { convertAll, KINDS, type Conversion } from "./corpus.js";
import { digest } from "./digest.js";
import type { Files } from "./inputs.js";
import { bookDigests, findLinks, findPredecessors } from "./links.js";
import { evaluate, hash, norm, phrase, view } from "./probes.js";
import { formatFinding } from "./report.js";
import { scanShapes } from "./shape.js";

const spell = (name: string, source: string, entries: unknown[], extra: object = {}) => ({
  name, source, level: 1, school: "V", time: [{ number: 1, unit: "action" }], range: { type: "point", distance: { type: "self" } },
  components: { v: true, s: true, r: true }, duration: [{ type: "instant" }], entries, ...extra,
});
const monster = (name: string, hp: number) => ({
  name, source: "XMM", size: ["M"], type: "beast", alignment: ["U"], ac: [13], hp: { average: hp, formula: "4d8 + 4" },
  speed: { walk: 30 }, str: 10, dex: 12, con: 12, int: 2, wis: 10, cha: 6, cr: "1",
  action: [{ name: "Bite", entries: [`{@atk mw} {@hit 3} to hit. {@h}5 piercing damage.`] }],
});

const rule = (name: string) => ({ name, source: "XPHB", entries: [`${name} rules.`] });

function synthetic(): Files {
  const table = { type: "table", colLabels: ["d4", "Effect"], rows: [["1", "Sparks"], ["2", "Smoke"]] };
  return new Map(Object.entries({
    "generated/gendata-spell-source-lookup.json": {},
    "spells/index.json": { XPHB: "spells-xphb.json", XGE: "spells-xge.json" },
    "spells/spells-xphb.json": { spell: [spell("Test Ward", "XPHB", ["A ward of {@spell Test Light|XPHB}."]), spell("Test Light", "XPHB", ["A light."])] },
    "spells/spells-xge.json": { spell: [spell("Test Bolt", "XGE", ["A bolt that deals 6 damage.", table]), spell("Test Ward", "XGE", ["An older ward."])] },
    "bestiary/index.json": { XMM: "bestiary-xmm.json" },
    "bestiary/template.json": { monsterTemplate: [] },
    "bestiary/legendarygroups.json": { legendaryGroup: [] },
    "bestiary/bestiary-xmm.json": { monster: [monster("Test Wolf", 22), monster("Test Boar", 30)] },
    "items.json": { item: [{ name: "Test Rope", source: "XPHB", type: "G|XPHB", rarity: "none", weight: 5 }], itemGroup: [] },
    "items-base.json": { baseitem: [], itemProperty: [{ abbreviation: "F", name: "Finesse", source: "XPHB", entries: ["Either."] }], itemMastery: [rule("Topple")] },
    "conditionsdiseases.json": {
      condition: [rule("Prone"), { ...rule("Prone"), source: "PHB", reprintedAs: ["Prone|XPHB"] }], status: [rule("Concentration")],
    },
    "actions.json": { action: [rule("Dodge")] },
    "skills.json": { skill: [rule("Stealth")] },
    "senses.json": { sense: [rule("Darkvision")] },
    "trapshazards.json": { hazard: [rule("Burning")] },
    "variantrules.json": { variantrule: [{ ...rule("Bright Light"), ruleType: "C" }] },
    "magicvariants.json": { magicvariant: [] },
    "class/index.json": {},
    "races.json": { race: [], subrace: [] },
    "backgrounds.json": { background: [] },
    "feats.json": { feat: [{ name: "Test Feat", source: "XPHB", category: "O", entries: ["You gain a thing."] }] },
    "optionalfeatures.json": { optionalfeature: [] },
    "psionics.json": { psionic: [] },
  }));
}

/** Identities, counts, decisions and link digests of the unchanged input; the known answers are written by hand. */
function reviewedFor(files: Files): Reviewed {
  const corpus = convertAll(files);
  const accounting = account(files, corpus);
  const shapes = scanShapes(files, corpus);
  const links = findLinks(files, corpus);
  const output = (kind: (typeof KINDS)[number], id: string) => digest(corpus[kind].default.rows.find(row => row.id === id)?.out);
  return {
    identities: accounting.identities,
    counts: { groups: accounting.groups, known: new Set() },
    collisions: accounting.collisions,
    issues: KINDS.flatMap(kind => corpus[kind].all.issues.map(issue => [kind, issue.id, issue.message].join("\t"))),
    decisions: [...shapes.usage].map(([key, usage]) => {
      const [kind, unit, path] = key.split("\t");
      return { kind, unit: unit as "field" | "tag", path, route: "shown", occurrences: usage.occurrences,
        records: unit === "tag" ? shapes.keptTags.get(key) ?? 0 : usage.records, reason: "" };
    }),
    answers: {
      spell: parseAnswers([
        `@Test Bolt|XGE\t${output("spell", "Test Bolt|XGE")}`,
        // Printed: V, S, R. The importer has no royalty component.
        "1\tL\td:components\tv s r\tv s\troyalty",
        `2\tS\ttn:${hash([norm("d4"), norm("Effect")].join("|"))}:2::\tyes`,
        `3\tS\tt:${phrase("deals 6 damage")}\tyes`,
        // Printed with an epigraph speaker, which these records leave out.
        `4\tL\tt:${phrase("Elminster of Shadowdale")}\tyes\tno\tspeaker`,
      ].join("\n")),
      creature: parseAnswers([`@Test Wolf|XMM\t${output("creature", "Test Wolf|XMM")}`, "1\tS\tv:hp\t22", "2\tS\tv:ac\t13"].join("\n")),
      item: parseAnswers(""),
      option: parseAnswers(""),
    },
    effects: [],
    links: Object.fromEntries(KINDS.map(kind => [kind, { listed: [], books: bookDigests(links.filter(link => link.kind === kind), new Set()) }])) as unknown as Reviewed["links"],
  };
}

type Records = Array<Record<string, unknown>>;
const clean = synthetic();
const reviewed = reviewedFor(clean);
function findingsAfter(change: (records: (file: string, key: string) => Records) => void): string[] {
  const files = synthetic();
  change((file, key) => (files.get(file) as Record<string, Records>)[key]);
  const { findings, tallies } = runCheck(files, reviewed);
  const lines: string[] = [];
  expect(report(findings, tallies, line => lines.push(line))).toBe(findings.length ? 1 : 0);
  return findings.map(formatFinding);
}
const bolt = (records: (file: string, key: string) => Records) => records("spells/spells-xge.json", "spell")[0];
const wolf = (records: (file: string, key: string) => Records) => records("bestiary/bestiary-xmm.json", "monster")[0];

describe("5etools drift check", () => {
  it("accepts unchanged input", () => {
    expect(findingsAfter(() => {})).toEqual([]);
  });

  it("names an undecided field nested in a known object", () => {
    const found = findingsAfter(records => (bolt(records).components as Record<string, unknown>).focus = true);
    expect(found).toContainEqual(expect.stringMatching(/^FAIL spell XGE "Test Bolt\|XGE" field components\.focus: expected a decision/));
  });

  it("names a new tag", () => {
    const found = findingsAfter(records => (wolf(records).action as Records)[0].entries = ["{@wibble howl}"]);
    expect(found).toContainEqual(expect.stringMatching(/^FAIL creature XMM "Test Wolf\|XMM" tag wibble: expected a decision/));
  });

  it("reports identities swapped between records with equal totals", () => {
    const found = findingsAfter(records => {
      const [first, second] = records("bestiary/bestiary-xmm.json", "monster");
      [first.name, second.name] = [second.name, first.name];
    });
    for (const name of ["Test Wolf", "Test Boar"]) {
      expect(found).toContainEqual(expect.stringMatching(new RegExp(`^FAIL creature XMM "${name}\\|XMM" upstream record`)));
    }
    expect(found).toContainEqual(expect.stringMatching(/"Test Wolf\|XMM" v:hp \(row 1\): expected 22, actual 30/));
  });

  it("shows a changed number with both values", () => {
    const found = findingsAfter(records => (wolf(records).hp as Record<string, unknown>).average = 23);
    expect(found).toContainEqual(expect.stringMatching(/^FAIL creature XMM "Test Wolf\|XMM" v:hp \(row 1\): expected 22, actual 23/));
  });

  it("notices a dropped table row", () => {
    const found = findingsAfter(records => ((bolt(records).entries as Records)[1].rows as unknown[]).pop());
    expect(found).toContainEqual(expect.stringMatching(/^FAIL spell XGE "Test Bolt\|XGE" tn:\w+:2:: \(row 2\): expected yes, actual no/));
  });

  it("notices a link that now opens an older printing", () => {
    const found = findingsAfter(records => records("spells/spells-xphb.json", "spell")[0].entries = ["A ward of {@spell Test Ward|XGE}."]);
    expect(found).toContainEqual(expect.stringMatching(/^FAIL spell link XPHB "Test Ward\|XPHB" .*\{@spell\} Test Ward\|XGE: expected a link that opens, actual 1 x wrong edition/));
  });

  it("separates a known loss that changed from one that was fixed", () => {
    const worse = findingsAfter(records => delete (bolt(records).components as Record<string, unknown>).s);
    expect(worse).toContainEqual(expect.stringMatching(/d:components \(row 1\): expected the known loss v s or the intended v s r, actual v\n.*wrong in a new way/));
    const fixed = findingsAfter(records => (bolt(records).entries as unknown[]).unshift("Elminster of Shadowdale"));
    expect(fixed).toContainEqual(expect.stringMatching(
      /\(row 4\): expected the known loss no, actual the intended yes\n.*in data\/answers\.spell\.tsv, under @Test Bolt\|XGE, change row 4 from state L to S/));
  });

  it("stops on a missing input, naming its path and hash", () => {
    const folder = mkdtempSync(join(tmpdir(), "fidelity-"));
    try {
      writeFileSync(join(folder, "manifest.tsv"), "import\titems.json\tabc123\nsupplement\tvehicles.json\tdef456\n");
      const lines: string[] = [];
      expect(main([], { CATALOG_CACHE: folder }, line => lines.push(line), folder)).toBe(1);
      expect(lines.join("\n")).toContain("missing import input items.json (sha256 abc123)");
      expect(lines.join("\n")).toContain("missing supplement input vehicles.json (sha256 def456)");
      expect(lines.join("\n")).toContain("--supplements <dir>");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("pins the run that keeps everything, record by record and both ways", () => {
    const corpus = convertAll(synthetic());
    const at = () => compareIdentities(account(clean, corpus).identities, reviewed.identities).map(formatFinding);
    const [moved] = corpus.spell.all.rows.splice(corpus.spell.all.rows.findIndex(row => row.id === "Test Bolt|XGE"), 1);
    corpus.spell.all.excluded.push({ id: moved.id, reason: "wrong filter" });
    expect(at()).toContainEqual(expect.stringMatching(/^FAIL spell XGE "Test Bolt\|XGE" inclusive selection: expected kept, actual /));
    corpus.spell.all.excluded.pop();
    corpus.spell.all.rows.push(moved, { ...moved, id: "Test Stray|XGE" });
    const found = account(clean, corpus).findings.map(formatFinding);
    expect(found).toContainEqual(expect.stringMatching(/"Test Stray\|XGE" inclusive selection: expected an upstream record/));
  });

  it("fails the row itself when its number changes and the record digest is renewed", () => {
    const corpus = convertAll(synthetic());
    const [row] = corpus.spell.default.rows.filter(entry => entry.id === "Test Bolt|XGE");
    row.out.description = String(row.out.description).replace("6 damage", "9 damage");
    const answers = parseAnswers(`@Test Bolt|XGE\t${digest(row.out)}\n3\tS\tt:${phrase("deals 6 damage")}\tyes`);
    expect(checkAnswers("spell", corpus.spell.default, answers).findings.map(finding => finding.at)).toEqual([`t:${phrase("deals 6 damage")} (row 3)`]);
  });

  describe("advice to retire a known loss", () => {
    const conversion = (out: Record<string, unknown>): Conversion => ({ rows: [{ id: "Test|XPHB", raw: {}, out }], excluded: [], issues: [] });
    const advice = (out: Record<string, unknown>, line: string, links: ReturnType<typeof findLinks> = []) =>
      checkAnswers("spell", conversion(out), parseAnswers(`@Test|XPHB\t${digest(out)}\n${line}`), links).findings.map(finding => finding.advice).join();
    const reference = `r:spell:${phrase("Mending")}:xphb:${phrase("Mending")}`;
    const link = { kind: "spell" as const, record: "Test|XPHB", book: "XPHB", field: "description", name: "Mending", source: "XPHB", opens: "" };

    it("holds the printed source", () => {
      expect(evaluate(view("spell", { description: "{@spell Mending|PHB}" }), reference)).toBe("other printing");
      expect(evaluate(view("spell", { description: "{@spell Mending|XPHB}" }), reference)).toBe("link");
      expect(() => parseAnswers(`@Test|XPHB\t0\n1\tS\tr:spell:${phrase("Mending")}::\tlink`)).toThrow("Malformed");
    });

    it("waits for the link check to agree that the reference opens", () => {
      const out = { description: "{@spell Mending|XPHB}" };
      const line = `1\tL\t${reference}\tlink\twords only\tstripped`;
      expect(advice(out, line, [{ ...link, status: "broken" }])).toMatch(/not fixed: .* the link check says it is broken/);
      expect(advice(out, line)).toMatch(/not fixed: .* sees no such reference/);
      expect(advice(out, line, [{ ...link, status: "ok" }])).toMatch(/change row 1 from state L to S/);
    });

    it("never calls a fact with no place in storage fixed", () => {
      const out = { comp_v: true, comp_s: true, material: "R" };
      const row = "1\tL\td:components\tv s r\tv s\tno-storage:royalty";
      expect(advice(out, row)).toMatch(/needs a new probe and review/);
      expect(advice(out, row)).not.toMatch(/fixed/);
      expect(evaluate(view("spell", out), "d:components")).toBe("v s material without m r");
    });
  });

  it("keeps an item effect's verdict per family and generated records", () => {
    const item = (id: string, amount: number) => ({ id, raw: {}, out: { familyKey: "family:armor", source: "XDMG", details: { effects: [{ kind: "add", to: "ac", amount }] } } });
    const effect = (amount: number) => JSON.stringify({ kind: "add", to: "ac", amount });
    const answers = parseEffects([
      "@family:armor",
      `L\t${effect(1)}\t#bonus\t1\t${digest(["family:armor"], 6)}\town\tonly while worn\tungated`,
      `S\t${effect(1)}\t#bonus\t1\t${digest(["specific:plate"], 6)}\tgenerated`,
    ].join("\n"));
    const run = (family: number, generated: number) =>
      checkEffects({ rows: [item("family:armor", family), item("specific:plate", generated)], excluded: [], issues: [] }, answers).findings;
    expect(run(1, 1)).toEqual([]);
    const broken = run(1, 2);
    // The second finding is the new effect, which nobody judged; neither offers to retire the loss.
    expect(broken.map(finding => finding.at)).toEqual(["generated effect #bonus", "effects"]);
    expect(broken.map(finding => finding.advice).join()).not.toMatch(/known loss/);
    expect(broken[0].at).toBe("generated effect #bonus");
    expect(broken[0].advice).toMatch(/regression/);
    expect(run(2, 1)[0].advice).toMatch(/^known loss/);
  });

  it("refuses one selector with two answers, in the fixtures and in the committed data", () => {
    expect(() => parseAnswers("@A|B\t0\n1\tS\tv:rarity\tnone\n2\tL\tv:rarity\tvery rare\tnone\tband")).toThrow("Two answers for one selector");
    expect(() => loadReviewed()).not.toThrow();
  });

  it("reads the part a statement names, whatever another part prints", () => {
    const out = (dc: number, ray: string) => ({
      spellcasting: [{ name: "Spellcasting", save_dc: dc, ability: "wis", frequency_groups: [{ frequency: "will", spells: [{ name: "Light" }] }] }],
      actions: [
        { name: "Bite", description: "Spell save DC 16. The target is restrained." },
        { name: "Eye Rays", description: `5. Enervation Ray. ${ray}\n\nAn object is spared.\n6. Death Ray. The target is restrained.` },
      ],
    });
    const read = (value: object, probe: string) => evaluate(view("creature", value as Record<string, unknown>), probe);
    const block = phrase("Spellcasting");
    expect(read(out(16, ""), `sb:${block}:16::wis`)).toBe("yes");
    expect(read(out(99, ""), `sb:${block}:16::wis`)).toBe("no");
    expect(read(out(16, ""), `sc:will::${phrase("Light")}:${block}`)).toBe("yes");
    expect(read(out(16, ""), `sc:will::${phrase("Light")}:${phrase("Wand")}`)).toBe("no");
    // The fifth ray's own lines, up to the next number; the sixth ray and the bite say the same words.
    const fifth = `in:${hash(norm("Eye Rays"))}/${hash(norm("Enervation Ray"))}:t:${phrase("is restrained")}`;
    expect(read(out(16, "The target is restrained."), fifth)).toBe("yes");
    expect(read(out(16, "The target is freed."), fifth)).toBe("no");
    expect(read(out(16, "The target is freed."), `t:${phrase("is restrained")}`)).toBe("yes");
  });

  it("holds one printed order for headings and table captions together", () => {
    const heading = "**Regaining Charges.** The wand regains charges at dawn.";
    const table = "Wand Effects\n| d100 | Effect |\n| 1-5 | Slow |";
    const read = (...parts: string[]) => evaluate(view("item", { name: "Wand", description: parts.join("\n\n") }),
      `hc:${hash(norm("Regaining Charges"))}+${hash(norm("Wand Effects"))}`);
    expect(read(heading, table)).toBe("yes");
    expect(read(table, heading)).toBe("no");
    expect(read(heading)).toBe("no");
  });
});

describe("references moved to a reprint", () => {
  it("counts only left-out records with one kept replacement of the same kind", () => {
    const item = (name: string, source: string, ...reprintedAs: unknown[]) => ({ name, source, rarity: "none", ...(reprintedAs.length ? { reprintedAs } : {}) });
    const files = synthetic();
    files.set("items.json", { itemGroup: [], item: [
      item("Net", "PHB", { uid: "Net|XPHB", tag: "item" }), item("Net", "XPHB"),
      item("Twin", "PHB", "Left|XPHB", "Right|XPHB"), item("Left", "XPHB"), item("Right", "XPHB"),
      item("Charm", "PHB", { uid: "Left|XPHB", tag: "spell" }),
    ] });
    const predecessors = findPredecessors(files);
    expect(predecessors("item", "Net", "XPHB")).toEqual([{ name: "net", source: "phb" }]);
    expect(predecessors("item", "Left", "XPHB")).toEqual([]);
    expect(predecessors("item", "Right", "XPHB")).toEqual([]);
  });
});

describe("references to a core rule", () => {
  it("open the stored printing, and stand for the left-out one they were moved from", () => {
    const files = synthetic();
    (files.get("spells/spells-xge.json") as Record<string, Records>).spell[0].entries = ["{@condition prone|PHB} or {@action Dodge}, {@itemProperty F|XPHB|Finesse}, {@quickref bright light||2}."];
    const corpus = convertAll(files);
    expect(findLinks(files, corpus).filter(link => link.record === "Test Bolt|XGE").map(link => [link.field, link.status, link.opens])).toEqual([
      ["description {@condition}", "ok", "condition Prone|XPHB"], ["description {@rule}", "ok", "action Dodge|XPHB"],
      ["description {@rule}", "ok", "itemProperty Finesse|XPHB"], ["description {@rule}", "ok", "term Bright Light|XPHB"],
    ]);
    const subject = { ...view("spell", corpus.spell.default.rows.find(row => row.id === "Test Bolt|XGE")!.out), predecessors: findPredecessors(files) };
    const read = (tag: string, name: string, source: string) => evaluate(subject, `r:${tag}:${phrase(name)}:${source}:${phrase(name)}`);
    expect(read("condition", "prone", "phb")).toBe("link");
    expect(read("action", "dodge", "xphb")).toBe("link");
    expect(read("action", "dodge", "phb")).toBe("other printing");
    expect(read("itemproperty", "f", "xphb")).toBe("link");
    expect(read("quickref", "bright light", "phb")).toBe("link");
    expect(read("skill", "dodge", "xphb")).toBe("words only");
  });

  it("report a rule the glossary does not hold", () => {
    const files = synthetic();
    const corpus = convertAll(files);
    corpus.spell.default.rows[0]!.out.description = "{@rule Hide|XPHB|action}";
    expect(findLinks(files, corpus).find(link => link.name === "Hide")).toMatchObject({ status: "broken", opens: "" });
  });
});
