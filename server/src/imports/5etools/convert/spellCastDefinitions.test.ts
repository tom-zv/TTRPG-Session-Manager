import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validateSpellCast, type CastStep, type Growing, type SpellCast } from "shared/domain/dnd5e/spellCast.js";
import { SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { spellCastOf } from "./spellRules.js";

// Temporary: goes when the hand-written spell definitions go. It holds what the import derives for the pinned revised
// spells against them. It needs the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const file = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data", "spells", "spells-xphb.json");

type Definition = typeof SPELL_DEFINITIONS[number];
type Facts = Record<"targets" | "test" | "damage" | "healing" | "temporary" | "effect", string>;

const grown = (base: number, perLevel = 0) => perLevel ? `${base}+${perLevel}/level` : `${base}`;
const number = ({ base, perLevel }: Growing) => grown(base, perLevel);
const together = (parts: string[]) => [...parts].sort().join("; ") || "none";

/** The facts both sides state, in the same words. */
function castFacts({ steps: all }: SpellCast): Facts {
  const steps = all.filter(({ when }) => !when || when.includes("cast"));
  const aimed = steps.find(step => step.targets.who === "creatures") ?? steps[0];
  const targets = aimed.targets as Exclude<CastStep["targets"], { who: "affected" }>;
  const results = steps.flatMap(step => step.results.map(result => ({ ...result, step })));
  const amounts = (kind: "heal" | "tempHp") => together(results.flatMap(result => {
    if (result.kind !== kind) return [];
    if (typeof result.amount === "string") return [result.amount];
    const { dice, flat, modifier } = result.amount;
    return [[dice && `${number(dice)}d${dice.sides}`, flat && number(flat), modifier && "modifier", result.shared && "shared"].filter(Boolean).join(" ")];
  }));
  const holder = (step: CastStep, on: string) => step.targets.who === "self" && aimed !== step ? "caster" : on;
  return {
    targets: targets.who === "self" ? "self" : [targets.count ? number(targets.count) : "any", targets.creatureTypes?.join("|"), targets.repeat && "repeat"].filter(Boolean).join(" "),
    test: together(steps.flatMap(({ test: asked }) => !asked ? [] : asked.kind === "save" ? [asked.ability] : asked.kind === "attack" ? [asked.reach] : [`HP ${asked.atMost}`])),
    damage: together(results.flatMap(result => result.kind !== "damage" ? [] : [[
      result.amount.dice && `${number(result.amount.dice)}d${result.amount.dice.sides}`, result.amount.flat && number(result.amount.flat),
      result.damageTypes.length > 1 ? "chosen" : result.damageTypes[0], result.on, result.half && "half",
    ].filter(Boolean).join(" ")])),
    healing: amounts("heal"),
    temporary: amounts("tempHp"),
    effect: together(results.flatMap(result => result.kind === "effect" ? [holder(result.step, result.on)] : [])),
  };
}

function definitionFacts({ targeting, resolution, choice }: Definition): Facts {
  const roll = (dice: { count: number; sides: number; perLevel?: number }) => `${grown(dice.count, dice.perLevel)}d${dice.sides}`;
  const type = (named: string) => named && choice?.label !== "Damage type" ? named : "chosen";
  const target = (repeat = false) => targeting.who === "self" ? "self" : [
    targeting.max ? number(targeting.max) : "any", targeting.who === "beast" || targeting.who === "humanoid" ? targeting.who : "", repeat && "repeat",
  ].filter(Boolean).join(" ");
  const facts: Facts = { targets: target(), test: "none", damage: "none", healing: "none", temporary: "none", effect: "none" };
  switch (resolution.kind) {
    case "attack":
      return { ...facts, test: resolution.melee ? "melee" : "ranged",
        healing: resolution.drains ? "byHand" : "none",
        damage: `${roll(resolution.dice)} ${type(resolution.damageType)} landed${resolution.onMiss === "half" ? " half" : ""}`,
        effect: !resolution.lasting ? "none" : resolution.lasting.onCaster ? "caster" : resolution.lasting.evenOnMiss ? "always" : "landed" };
    case "attacks":
      return { ...facts, targets: target(!resolution.each), test: resolution.melee ? "melee" : "ranged", damage: `${roll(resolution.dice)} ${resolution.damageType} landed` };
    case "attackSave": {
      const { attack, save } = resolution;
      return { ...facts, test: together(["ranged", save.ability]), damage: together([`${roll(attack.dice)} ${attack.damageType} landed`,
        ...(save.damage ? [`${roll(save.damage.dice)} ${save.damage.damageType} landed`] : [])]) };
    }
    case "save": {
      const { damage } = resolution;
      const half = damage?.onPass === "half" ? " half" : "";
      return { ...facts, test: resolution.ability,
        damage: together(damage ? [
          [roll(damage.dice), damage.flat, type(damage.damageType)].filter(Boolean).join(" ") + ` landed${half}`,
          ...(damage.others ?? []).map(other => `${roll(other.dice)} ${damage.choice ? "chosen" : other.damageType} landed${half}`),
        ] : []),
        effect: together([...(resolution.lasting ? ["landed"] : []), ...(resolution.lastingOnPass ? ["resisted"] : [])]) };
    }
    case "heal": {
      const amount = resolution.by === "roll" ? `${roll(resolution.dice)}${resolution.plus ? " modifier" : ""}`
        : resolution.by === "fixed" ? grown(resolution.base, resolution.perLevel) : resolution.by === "pool" ? `${resolution.total} shared` : resolution.by === "full" ? "full" : "byHand";
      return resolution.by === "pool" && resolution.temporary ? { ...facts, temporary: amount } : { ...facts, healing: amount };
    }
    case "tempHp":
      return { ...facts, temporary: [resolution.dice.count > 0 && roll(resolution.dice), grown(resolution.flat, resolution.flatPerLevel)].filter(Boolean).join(" "),
        effect: resolution.lasting ? "always" : "none" };
    case "threshold":
      return { ...facts, test: `HP ${resolution.limit}`,
        damage: resolution.above.does === "damage" ? `${roll(resolution.above.dice)} ${resolution.above.damageType} resisted` : "none",
        effect: together([...(resolution.atMost.does === "lasting" ? ["landed"] : []), ...(resolution.above.does === "lasting" ? ["resisted"] : [])]) };
    case "buff":
      return { ...facts, effect: "always" };
    default:
      return facts;
  }
}

/** Where the two differ on purpose, and why. The value is what the import derives. */
const DIFFERENCES: Record<string, { reason: string } & Partial<Facts>> = {
  "Ice Knife": { reason: "Its two steps have their own targets: one creature for the attack, then the area.", targets: "1" },
};

const cached = existsSync(file);

describe.skipIf(!cached)("the derived cast of the pinned revised spells", () => {
  const spells = !cached ? [] : (JSON.parse(readFileSync(file, "utf8")) as { spell: ({ name: string; duration: { concentration?: true }[] } & Record<string, unknown>)[] }).spell;
  const casts = new Map(spells.map(spell => [spell.name, spellCastOf(spell)]));

  test("each is valid", () => {
    expect(casts.size).toBe(391);
    expect([...casts].filter(([, cast]) => !validateSpellCast(cast).ok).map(([name]) => name)).toEqual([]);
  });

  test("they agree with the definitions, except where listed", () => {
    const differing = SPELL_DEFINITIONS.flatMap(definition => {
      const cast = casts.get(definition.name);
      if (!cast || cast.steps.length === 0) return [[definition.name, "no cast"]];
      const derived = castFacts(cast);
      const expected = { ...definitionFacts(definition), ...DIFFERENCES[definition.name] };
      const wrong = (Object.keys(derived) as (keyof Facts)[]).filter(fact => derived[fact] !== expected[fact]);
      return wrong.length > 0 ? [[definition.name, ...wrong.map(fact => `${fact}: ${derived[fact]}, expected ${expected[fact]}`)]] : [];
    });
    expect(differing).toEqual([]);
  });
});
