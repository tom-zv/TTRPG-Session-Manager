import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { EffectRules } from "shared/DTO/effects/types.js";
import { validateActionUse } from "shared/domain/dnd5e/actionUse.js";
import { rulesOf } from "shared/domain/dnd5e/effects/spec.js";
import { amountText, lastingText } from "shared/domain/dnd5e/useRulesText.js";
import { activeUse, bindCreature, creatureSource, dcAt, effectOf, usableRows } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { gets } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseOutcome } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { dnd5eEntityWithUses } from "../../../../api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { prepareBestiary } from "../bestiary.js";
import { parse5eToolsMonsters, transform5eToolsMonster } from "../monster-converter.js";
import { createSourceFilter } from "../source-filter.js";
import { CREATURE_USES } from "./index.js";

// What the reviewed actions leave, against the pinned 5etools records. It needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");
const read = (file: string): unknown => JSON.parse(readFileSync(join(data, "bestiary", file), "utf8"));

let imported: ReturnType<typeof read5etools> | undefined;
/** Converted once, as each test only reads them. */
const creatures = () => imported ??= read5etools();
function read5etools() {
  const monsters = ["xmm", "xphb", "xdmg"].flatMap(book => parse5eToolsMonsters(read(`bestiary-${book}.json`)));
  const { monsters: kept } = prepareBestiary(monsters, createSourceFilter({ exclude: [], includeReprinted: true }), read("template.json"), read("legendarygroups.json"));
  return kept.map(row => ({ key: `${row.name}|${row.source}`.toLowerCase(), ...dnd5eEntityWithUses({ ...transform5eToolsMonster(row).entity, id: 1 } as never) }));
}

/** Looked at, and nobody needs the board for it. */
const LEAVES_NOTHING = [
  "crocodile|xmm trait/Hold Breath", "giant crocodile|xmm trait/Hold Breath", "giant octopus|xmm trait/Water Breathing", "hydra|xmm trait/Hold Breath",
  "plesiosaurus|xmm trait/Hold Breath", "erinyes|xmm trait/Magic Rope",
];
/** A text that says how long something lasts. */
const LASTS = /\buntil (?:the (?:end|start) of|it (?:takes|finishes|uses))|\bfor (?:1|24) (?:minute|hour)|\{@condition [^}]*\} condition until/i;

describe.skipIf(!existsSync(join(data, "bestiary/bestiary-xmm.json")))("what the reviewed actions of creatures leave", () => {
  test("each is on one row of a real creature, valid, and has the DC and the attack that its steps ask for", () => {
    const byKey = new Map(creatures().map(row => [row.key, row]));
    const problems = Object.entries(CREATURE_USES).flatMap(([key, uses]) => Object.entries(uses).flatMap(([place, use]) => {
      const valid = validateActionUse(use), at = `${key} ${place}`, creature = byKey.get(key);
      const slash = place.indexOf("/"), section = place.slice(0, slash), name = place.slice(slash + 1);
      const bound = creature && bindCreature(creature, creatureSource(creature, { section, name }));
      if (!bound?.ok) return [`${at}: no such row, or two of them`];
      const asks = (kind: string) => bound.use.rules.steps.some(({ test: asked }) => asked?.kind === kind);
      // A summoned creature prints its summoner's numbers, so the outcomes are marked by hand.
      const summoned = key.endsWith("|xphb");
      return [...valid.ok ? [] : [`${at}: ${JSON.stringify(valid.issues)}`],
        ...!summoned && bound.use.rules.steps.some(({ test: asked, dc }) => asked?.kind === "save" && dc === undefined) ? [`${at}: no DC is printed`] : [],
        ...!summoned && asks("attack") && bound.use.attack === undefined ? [`${at}: no attack is printed`] : []];
    }));
    expect(problems).toEqual([]);
  });

  // Each of these was once read wrongly: a choice, a roll or a condition taken for granted, or a duration of somebody else's.
  test.each<[string, number, UseOutcome | undefined, string[], string[]]>([
    ["animal lord|xmm/action/Animal Spirit", 0, "landed", [], ["DC 20", "4d10 + 6 radiant"]],
    ["animal lord|xmm/action/Animal Spirit", 0, "resisted", ["the lord is a Hunter"], ["DC 20", "4d10 + 6 radiant", "Animal Spirit: Prey: Until the start of the user’s next turn · Source attacks this victim with advantage."]],
    ["animal lord|xmm/action/Animal Spirit", 0, "landed", ["the lord is a Sage"], ["DC 20", "4d10 + 6 radiant", "Animal Spirit: Swarm: Until the end of the target’s next turn · Disadvantage on attacks and ability checks."]],
    ["animal lord|xmm/action/Animal Spirit", 1, undefined, [], []],
    ["animal lord|xmm/action/Animal Spirit", 1, undefined, ["the lord is a Forager"], ["20 temporary"]],
    ["umber hulk|xmm/bonus action/Confusing Gaze (Recharge 5-6)", 0, "landed", [], ["DC 14", "Confusing Gaze: Reactions: Until the start of the user’s next turn · Block reactions."]],
    ["umber hulk|xmm/bonus action/Confusing Gaze (Recharge 5-6)", 0, "landed", ["its d8 shows 5–6"], ["DC 14", "Confusing Gaze: Reactions: Until the start of the user’s next turn · Block reactions.", "Confusing Gaze: 5–6: Until the end of the target’s next turn · No action or bonus action. Uses all movement in a random direction. Resolve on next turn."]],
    ["umber hulk|xmm/bonus action/Confusing Gaze (Recharge 5-6)", 0, "resisted", ["its d8 shows 5–6"], ["DC 14"]],
    ["boar|xmm/action/Gore", 0, "landed", [], ["1d6 + 1 piercing"]],
    ["boar|xmm/action/Gore", 0, "landed", ["it is Medium or smaller, after a charge of 20 feet"], ["1d6 + 1 piercing", "1d6 piercing", "Gore: Until ended by hand · Prone · Clear on standing."]],
    ["undead spirit|xphb/action/Rotting Claw (Putrid Only)", 0, "landed", [], []],
    ["undead spirit|xphb/action/Rotting Claw (Putrid Only)", 0, "landed", ["it is Poisoned"], ["Rotting Claw: Until the end of the target’s next turn · Paralyzed"]],
    ["gnoll demoniac|xmm/action/Hunger of Yeenoghu (Recharge 5-6)", 1, "landed", [], ["DC 14", "8d6 necrotic"]],
    ["gnoll demoniac|xmm/action/Hunger of Yeenoghu (Recharge 5-6)", 2, undefined, [], []],
    ["gnoll demoniac|xmm/action/Hunger of Yeenoghu (Recharge 5-6)", 2, undefined, ["a creature just failed this save"], ["10 temporary"]],
    ["otherworldly steed|xphb/bonus action/Fell Glare (Fiend Only; Recharges after a Long Rest)", 0, "landed", [], ["Fell Glare: Until ended by hand · Frightened · Until the end of the summoner’s next turn."]],
    ["otyugh|xmm/action/Bite", 0, "landed", [], ["2d8 + 3 piercing", "Bite: Until ended by hand · Poisoned"]],
  ])("%s, step %i, %s with %j", (place, step, outcome, met, expected) => {
    const [key, section, name] = place.split("/"), creature = creatures().find(row => row.key === key)!;
    const bound = bindCreature(creature, creatureSource(creature, { section, name }));
    if (!bound.ok) throw new Error(bound.message);
    const { use } = bound, dc = use.rules.steps[step].test?.kind === "save" ? dcAt(use, step) : undefined;
    expect([...dc === undefined ? [] : [`DC ${dc}`], ...use.rules.steps[step].results.filter(result => gets(result, outcome, result.if === undefined ? undefined : met.includes(result.if))).map(result => {
      if (result.kind === "damage") return `${amountText(result.amount)} ${result.damageTypes.join(" or ")}`;
      if (result.kind === "tempHp") return `${typeof result.amount === "object" ? amountText(result.amount) : result.amount} temporary`;
      const left = result.kind === "effect" ? effectOf(use, result.variant) : undefined;
      return left?.duration ? `${left.name}: ${lastingText({ ...rulesOf(left), duration: left.duration }, "creature")}${left.reminders?.map(({ text }) => ` · ${text}`).join("") ?? ""}` : result.kind;
    })]).toEqual(expected);
  });

  test("whatever says how long it lasts is reviewed, so an action of a new creature shows up here", () => {
    const unreviewed = creatures().flatMap(({ key, traits = [], ...rest }) => [...usableRows(rest), ...traits.map(row => ({ ...row, section: "trait" }))]
      .filter(({ use, description, section }) => !use && section !== "regional" && LASTS.test(description)).map(({ section, name }) => `${key} ${section}/${name}`));
    expect(unreviewed.sort()).toEqual([...LEAVES_NOTHING].sort());
  });

  test("an effect says what is true while it lasts, and what may come later is left to the later steps and the note", () => {
    // Words for a stage that is not reached yet. The effect is read by every player.
    const later = /\b(?:expiry|switch|failures?|transforms|rises|hatch\w*|expels?|at 0 HP\b(?!.*\bends)|on death|destroyed at|regrows?|returns? with|restore the monster)\b|at the end:/i;
    const told = Object.entries(CREATURE_USES).flatMap(([key, uses]) => Object.entries(uses).flatMap(([place, { effect }]) =>
      [effect, ...effect?.variants?.map(({ rules }) => rules) ?? []].flatMap(rules => rules?.reminders ?? []).filter(({ text }) => later.test(text)).map(({ text }) => `${key} ${place}: ${text}`)));
    expect(told).toEqual([]);

    const texts = (key: string, name: string, variant: string) => {
      const creature = creatures().find(row => row.key === key)!, bound = bindCreature(creature, creatureSource(creature, { section: key.startsWith("medusa") || key.startsWith("basilisk") ? "bonus action" : "action", name }));
      if (!bound.ok) throw new Error(bound.message);
      return { now: effectOf(bound.use, variant)!.reminders, later: activeUse(bound.use, variant)!.rules.steps.flatMap(({ when, results }) => when ? results : []) };
    };
    for (const [key, name] of [["basilisk|xmm", "Petrifying Gaze (Recharge 4-6)"], ["medusa|xmm", "Petrifying Gaze (Recharge 5-6)"], ["beholder|xmm", "Eye Rays"]] as const) {
      expect(texts(key, name, "first-failure")).toEqual({ now: undefined, later: [{ on: "always", kind: "end", own: true }, { on: "always", kind: "effect", variant: "second-failure" }] });
    }
  });

  test("no creature brings its victim back to life, since what rises is another creature that the note tells the GM of", () => {
    const uses = Object.entries(CREATURE_USES).flatMap(([key, all]) => Object.entries(all).map(([place, use]) => ({ at: `${key} ${place}`, use })));
    expect(uses.filter(({ use }) => use.steps.some(({ results }) => results.some(result => result.kind === "life" && result.becomes === "alive"))).map(({ at }) => at)).toEqual([]);
    for (const at of ["vampire|xmm action/Bite (Bat or Vampire Form Only)", "wight|xmm action/Life Drain"]) {
      const { use } = uses.find(row => row.at === at)!;
      expect(use.steps.flatMap(({ when, results }) => [...when ?? [], ...results.map(({ kind }) => kind)])).toEqual(["effect"]);
      expect(use.note).toMatch(/rises.*a creature of its own/);
    }
  });

  test("a grapple ends when the creature dies or is incapacitated, and what its concentration holds ends with that", () => {
    const parts = Object.entries(CREATURE_USES).flatMap(([key, uses]) => Object.entries(uses).flatMap(([place, { effect, concentration }]) => effect ? [
      { at: `${key} ${place}`, rules: effect, held: false },
      ...(effect.variants ?? []).map(({ name, rules }) => ({ at: `${key} ${place}: ${name}`, rules: { ...effect, ...rules }, held: concentration && rules.concentration === false })),
    ] : []));
    // The board adds the endings of a grapple that is alone.
    const alone = ({ conditions = [] }: EffectRules) => conditions.every(({ name, dependsOn }) => name === "grappled" || dependsOn === "grappled");
    const open = parts.filter(({ rules }) => rules.conditions?.some(({ name }) => name === "grappled")
      && !(rules.endsWhen ? rules.endsWhen.includes("sourceDead") && rules.endsWhen.includes("sourceIncapacitated") : alone(rules))).map(({ at }) => at);
    // The stuck weapon holds the target, whoever wields it.
    expect(open).toEqual(["kuo-toa|xmm reaction/Sticky Shield: Holding on"]);
    const outlasts = parts.filter(({ held, rules }) => held && rules.duration?.kind === "manual" && rules.conditions?.length && !rules.endsWhen?.includes("sourceConcentrationEnds")).map(({ at }) => at);
    expect(outlasts).toEqual([]);
  });
});
