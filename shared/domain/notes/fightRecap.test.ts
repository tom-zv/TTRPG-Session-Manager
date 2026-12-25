import remarkGfm from "../../../client/node_modules/remark-gfm/index.js";
import remarkParse from "../../../client/node_modules/remark-parse/index.js";
import { unified } from "../../../client/node_modules/unified/index.js";
import { describe, expect, test } from "vitest";
import type { CombatEventRecord, EncounterCombatStats } from "shared/DTO/combatStats.js";
import { aggregateCombatEvents, computeAttributionSummary, sumBySide } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { plainText, writeFightRecap } from "./fightRecap.js";
import { scanReferences } from "./noteReferences.js";

let nextId = 1;
/** Mira (0, party) hits the Goblin (1) for 7 in round 1. */
const hit = (change: Partial<CombatEventRecord> = {}): CombatEventRecord => ({
  id: nextId++, encounterId: 12, campaignId: 1, operationVersion: 1, roundNum: 1, turnIndex: 0, eventType: "damage",
  targetInstanceId: 1, targetEntityId: 21, targetName: "Goblin", targetRole: "creature", targetSide: "enemy", targetGroup: null,
  sourceKind: "combatant", sourceInstanceId: 0, sourceEntityId: 20, sourceName: "Mira", sourceRole: "pc", sourceSide: "party", sourceGroup: null,
  actor: null, correctedFrom: null, recordedByUserId: null, rawAmount: 7, effectiveAmount: 7, tempHpAbsorbed: 0, overkillAmount: 0,
  causedDown: false, causedKill: false, deathSaveOutcome: null, isVoided: false, createdAt: "2026-12-25T20:00:00.000Z", ...change,
});
const atMira = { targetInstanceId: 0, targetEntityId: 20, targetName: "Mira", targetRole: "pc", targetSide: "party" } as const;
const byGoblin = { sourceInstanceId: 1, sourceEntityId: 21, sourceName: "Goblin", sourceRole: "creature", sourceSide: "enemy" } as const;
const uncredited = { sourceKind: "unknown", sourceInstanceId: null, sourceEntityId: null, sourceName: null, sourceRole: null, sourceSide: null } as const;

function stats(events: CombatEventRecord[], change: Partial<EncounterCombatStats> = {}): EncounterCombatStats {
  const combatants = aggregateCombatEvents(events, "encounter");
  return {
    runId: "run", encounterId: 12, campaignId: 1, encounterName: "Ambush", phase: "ended", totalRounds: 3,
    sideTotals: sumBySide(combatants), combatants, attribution: computeAttributionSummary(events), events, hiddenAtEnd: [], ...change,
  };
}
const END = new Date(2026, 11, 25, 22, 0).toISOString();

interface Node { type: string; value?: string; children?: Node[] }
const parse = (markdown: string) => {
  const parser = unified().use(remarkParse).use(remarkGfm);
  return parser.runSync(parser.parse(markdown)) as Node;
};
const allOf = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(allOf)];
const wordsOf = (node: Node): string => node.value ?? (node.children ?? []).map(wordsOf).join("");

describe("Recap of a fight", () => {
  test("It tells the party's totals, kills, downs with round and credit, and the biggest hit, without what was voided", () => {
    const recap = writeFightRecap(stats([
      hit({ causedKill: true, roundNum: 2 }),
      hit({ effectiveAmount: 90, isVoided: true, causedKill: true }),
      hit({ ...atMira, ...byGoblin, effectiveAmount: 12, causedDown: true, roundNum: 1 }),
      hit({ ...atMira, eventType: "heal", effectiveAmount: 4 }),
      hit({ ...atMira, ...uncredited, eventType: "downed", effectiveAmount: 0, roundNum: 3 }),
    ]), END);
    expect(recap.text).toBe([
      "### Ambush", "", "2026-12-25, 3 rounds", "",
      "| Character | Damage dealt | Damage taken | Healing done | Times down |", "| --- | ---: | ---: | ---: | ---: |", "| Mira | 7 | 12 | 4 | 2 |", "",
      "**Killed**", "", "- Goblin, round 2, by Mira", "",
      "**Went down**", "", "- Mira, round 1, by Goblin", "- Mira, round 3, no credit recorded", "",
      "**Biggest hit:** 12 to Mira, round 1, by Goblin",
    ].join("\n"));
    expect(recap.pieces.map(piece => (typeof piece === "string" ? piece : piece.name)).join("")).toBe(recap.text);
  });

  test("What was not recorded is said, not guessed", () => {
    expect(writeFightRecap(stats([], { totalRounds: 1 }), null).text).toBe([
      "### Ambush", "", "End date not recorded, 1 round", "", "Nothing was recorded for the party.", "",
      "**Killed:** no one", "", "**Went down:** no one", "", "**Biggest hit:** none",
    ].join("\n"));
  });

  test("A hit of the environment, a tie for the biggest hit and a kill that was undone by a revival are told", () => {
    const { text } = writeFightRecap(stats([
      hit({ ...uncredited, sourceKind: "environment", causedKill: true }),
      hit({ eventType: "revived", effectiveAmount: 0 }),
      hit({ ...uncredited, roundNum: 2 }),
    ]), END);
    expect(text).toContain("- Goblin, round 1, by the environment, revived later");
    expect(text).toContain("**Biggest hit:** 7 to Goblin, round 1, by the environment; 7 to Goblin, round 2, no credit recorded");
  });

  test("Names the players could not see are told apart, also that of a group with a hidden member, and the text has no mark", () => {
    const group = { id: 3, name: "Lurkers", publicName: null, templateId: 21, memberIds: [5, 6], pooled: true };
    const recap = writeFightRecap(stats([
      hit({ targetInstanceId: 4, targetName: "Spy", causedKill: true }),
      hit({ ...atMira, sourceKind: "group", sourceInstanceId: null, sourceEntityId: null, sourceName: "Lurkers", sourceRole: "creature", sourceSide: "enemy", sourceGroup: group, causedDown: true }),
      hit({ causedKill: true }),
    ], { hiddenAtEnd: [4, 6] }), END);
    expect(recap.hiddenNames).toEqual(["Spy", "Lurkers"]);
    expect(recap.pieces.filter(piece => typeof piece !== "string" && !piece.hidden)).toContainEqual({ name: "Goblin", hidden: false });
    expect(recap.text).not.toContain("hidden");
  });

  test.each([
    "Pipe | Name", "**Bold** _it_", "[[Secret]]", "[a](b)", "<b>Tag</b>", "<!-- x", "`code`", "%%hidden%%", "#tag", "a\\|b", "&amp; &lt;", "~~gone~~", "==x==", "$x$",
    "1. First", "- Dash", "+ Plus", "^block", "Line\nbreak",
  ])("The name %s reads as plain text in the heading, the table and the lists", name => {
    const shown = name.replace(/\s+/g, " ");
    const { text } = writeFightRecap(stats([
      hit({ sourceName: name, targetName: name, causedKill: true }),
    ], { encounterName: name }), END);
    const nodes = allOf(parse(text));
    const wordsIn = (type: string) => nodes.filter(node => node.type === type).map(wordsOf);
    expect(wordsIn("heading")).toEqual([shown]);
    expect(wordsIn("tableCell").slice(5)).toEqual([shown, "7", "0", "0", "0"]);
    expect(wordsIn("listItem")).toEqual([`${shown}, round 1, by ${shown}`]);
    // The bold titles, and nothing the name made.
    expect(wordsIn("strong")).toEqual(["Killed", "Went down:", "Biggest hit:"]);
    expect(new Set(nodes.map(({ type }) => type))).toEqual(new Set([
      "root", "heading", "paragraph", "text", "strong", "table", "tableRow", "tableCell", "list", "listItem",
    ]));
    expect(nodes.filter(({ type }) => type === "list")).toHaveLength(1);
    expect(scanReferences(text)).toMatchObject({ references: [], unsupported: [] });
    expect(plainText(name)).not.toContain("%%");
  });
});
