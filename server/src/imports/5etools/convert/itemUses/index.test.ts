import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PcInventoryRowId } from "shared/DTO/pcSheets/types.js";
import type { LaterMoment } from "shared/domain/dnd5e/useRules.js";
import { resolveUse, variantsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { EffectRules } from "shared/DTO/effects/types.js";
import { printedNeeds } from "shared/domain/dnd5e/featureUse.js";
import { validateItemUses, type ItemUse } from "shared/domain/dnd5e/itemUse.js";
import { buildItemImportPlan } from "../item-converter.js";
import { addedSpells, spellNotes, spellTimings, textArmor } from "../item-effect-exceptions.js";
import { ITEM_USE_KEYS, itemUsesOf } from "./index.js";

const all = ITEM_USE_KEYS.flatMap(key => itemUsesOf(key)!.map((use): [id: string, use: ItemUse] => [`${key} / ${use.key}`, use]));
/** What each use leaves, and each of its variants as a table would apply it. */
const left = all.flatMap(([id, { effect, concentration }]) => effect ? [{ id, concentration, base: true, rules: effect as EffectRules },
  ...(effect.variants ?? []).map(({ key, rules }) => ({ id: `${id} / ${key}`, concentration, base: false, rules: { ...effect, ...rules } as EffectRules }))] : []);

const problems = (check: (use: ItemUse) => boolean) => all.filter(([, use]) => !check(use)).map(([id]) => id);

test("each use is valid, and has the numbers its steps are made with and no others", () => {
  expect(ITEM_USE_KEYS.flatMap(key => { const valid = validateItemUses(itemUsesOf(key)); return valid.ok ? [] : [{ key, issues: valid.issues }]; })).toEqual([]);
  expect(problems(use => { const needs = printedNeeds(use); return !!needs.dc === (use.dc !== undefined) && !!needs.attack === (use.attack !== undefined); })).toEqual([]);
});

test("what it leaves until somebody ends it says how that happens", () => {
  expect(left.filter(({ rules }) => (!rules.duration || rules.duration.kind === "manual") && !rules.reminders?.length && !rules.conditions?.length).map(({ id }) => id)).toEqual([]);
});

// Things that are no creature hold on until the target gets free, whoever used them.
const HELD_BY_A_THING = ["named:apparatus of kwalish|xdmg"];

test("an effect of the Wand of Wonder beside Enlarge or Reduce changes no damage", () => {
  const wand = left.filter(({ id }) => /^named:wand of wonder\|xdmg .*\/ (stunned|leaves)$/.test(id));
  expect(wand.map(({ id, rules }) => [id.split(" / ").at(-1), rules.changes])).toEqual([["stunned", []], ["leaves", []]]);
});

test("a grapple ends with whoever holds it, and a state held by concentration with that", () => {
  const grapples = left.filter(({ rules }) => rules.conditions?.some(({ name }) => name === "grappled"));
  expect(grapples.length).toBeGreaterThan(0);
  expect(grapples.filter(({ id, rules }) => !(rules.endsWhen?.includes("sourceDead") && rules.endsWhen.includes("sourceIncapacitated")) && !HELD_BY_A_THING.some(key => id.startsWith(key))).map(({ id }) => id)).toEqual([]);
  expect(left.filter(({ base, concentration, rules }) => !base && concentration && rules.concentration === false && rules.duration?.kind === "manual"
    && rules.conditions?.length && !rules.endsWhen?.includes("sourceConcentrationEnds")).map(({ id }) => id)).toEqual([]);
});

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../../.cache/5etools", import.meta.url)), "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

// Against the pinned 5etools records. It needs the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.
describe.skipIf(!existsSync(join(data, "items.json")))("the reviewed uses and spells of items", () => {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const recordsOf = () => buildItemImportPlan({ items: read("items.json"), base: read("items-base.json"), variants: read("magicvariants.json") } as Parameters<typeof buildItemImportPlan>[0]).records;

  test("each is on a real record and paid by its charges, and what a family makes has no copy", () => {
    const records = recordsOf(), byKey = new Map(records.map(record => [record.importKey, record]));
    expect(records.filter(({ details }) => details.uses?.length).map(({ importKey }) => importKey).sort()).toEqual([...ITEM_USE_KEYS].sort());
    expect(ITEM_USE_KEYS.flatMap(key => {
      const { charges } = byKey.get(key)!.details;
      return itemUsesOf(key)!.filter(({ cost }) => cost?.charges && !(typeof charges === "string" || charges !== undefined && charges >= cost.charges)).map(use => `${key} / ${use.key}: ${String(charges)} charges`);
    })).toEqual([]);
  });

  test("Armor Class that only the text gives is on a real record, beside what the item has as armor and never twice", () => {
    const byKey = new Map(recordsOf().map(record => [record.importKey, record]));
    const rows = (key: string) => (byKey.get(key)?.details.effects ?? []).filter(row => row.kind === "add" && row.to === "ac");
    expect([...textArmor.keys()].flatMap(key => {
      const own = byKey.get(key)?.category === "shield" ? 2 : 1;
      return rows(key).length === own ? [] : [`${key}: ${byKey.has(key) ? rows(key).length : "no record"}`];
    })).toEqual([]);
  });

  // Read from the text on its own, so that a price changed by mistake shows. The first number is what the item holds.
  test.each<[key: string, holds: number | string | undefined, uses: Record<string, number | "one" | "free">, casts?: Record<string, number | "perRest">]>([
    ["named:net|xphb", undefined, { "Throw": "free" }],
    ["named:candle|xphb", undefined, { "Light it": "one" }],
    ["named:torch|xphb", undefined, { "Light it": "one" }],
    ["named:healer's kit|xphb", 10, { "Stabilize": 1 }],
    ["family:ammunition of slaying|xdmg", undefined, { "Slay": "one" }],
    ["family:nine lives stealer|xdmg", "1d8 + 1", { "Threaten a life": "free", "Steal the life": 1 }],
    ["named:candle of invocation|xdmg", undefined, { "Light it": "free", "Gate": "one" }],
    ["named:chime of opening|xdmg", 10, {}, { knock: 1 }],
    ["named:ring of the ram|xdmg", 3, { "Ram": 1, "Ram with 2 charges": 2, "Ram with 3 charges": 3 }],
    ["named:instrument of scribing|xdmg", 3, { "Write a message": 1 }],
    ["named:bag of tricks, gray|xdmg", 3, { "Pull out a creature": 1 }],
    ["named:bag of tricks, rust|xdmg", 3, { "Pull out a creature": 1 }],
    ["named:bag of tricks, tan|xdmg", 3, { "Pull out a creature": 1 }],
    ["named:deck of illusions|xdmg", 34, { "Throw a card": 1 }],
    ["named:bag of beans|xdmg", "3d4", { "Dump the beans": 1, "Plant a bean": 1, "Eat a bad toadstool": "free", "Eat a good toadstool": "free" }],
    ["named:dust of dryness|xdmg", "1d6 + 4", { "Sprinkle on an Elemental": 1 }],
    ["named:keoghtom's ointment|xdmg", "1d4 + 1", { "Apply a dose": 1 }],
    ["named:necklace of fireballs|xdmg", "1d6 + 3", {}, { fireball: 1 }],
    ["named:baba yaga's mortar and pestle|tce", 12, { "Force": 1, "Force with 2 charges": 2, "Force with 3 charges": 3 }],
    ["named:baba yaga's pestle|tce", 12, { "Force": 1, "Force with 2 charges": 2, "Force with 3 charges": 3 }],
    ["named:blackstaff|wdh", 20, { "Power Strike": 1, "Drain Magic": 1 }, { "dispel magic": 1, "magic missile": 1, "ray of enfeeblement": 1, "levitate": 2, "cone of cold": 5, "fireball": 5, "hold monster": 5, "lightning bolt": 5, "wall of force": 5, "globe of invulnerability": 6 }],
    ["named:blood amulet|au", 3, { "Blood Price": 1 }],
    ["named:blood fury tattoo|tce", 10, { "Bloodthirsty Strike": 1, "Retaliate": 1 }],
    ["named:crown of the wrath bringer|bgg", undefined, { "Wrath with a d6": "free", "Wrath with a d8": "free", "Wrath with a d10": "free", "Wrath with a d12": "free" }, { fear: "perRest" }],
    ["named:devlin's staff of striking|toa", 10, { "Force": 1, "Force with 2 charges": 2, "Force with 3 charges": 3 }],
    ["named:staff of striking|xdmg", 10, { "Force": 1, "Force with 2 charges": 2, "Force with 3 charges": 3 }],
    ["named:eldritch staff|wbtw", 10, { "Lightning": 1, "Lightning with 2 charges": 2, "Lightning with 3 charges": 3, "Eldritch Escape": 3 }],
    ["named:fulminating treatise|tce", 3, { "Fulminate": 1, "Swap a prepared spell": 1 }],
    ["named:gauntlets of rage|coa", undefined, { "Fury": "free", "Fury Strike": "free" }],
    ["named:hunter's coat|egw", 3, { "Hunter's Bite": 1 }],
    ["named:obviator's lenses|ai", undefined, { "Focus the lenses": "free" }],
    ["named:rogue card|bmt", undefined, { "Rogue's Strike": "free" }],
  ])("%s costs what its text says", (key, holds, uses, casts = {}) => {
    const { charges, uses: own = [], effects = [] } = recordsOf().find(({ importKey }) => importKey === key)!.details;
    expect([charges, Object.fromEntries(own.map(({ name, cost }) => [name, cost?.one ? "one" : cost?.charges ?? "free"]))]).toEqual([holds, uses]);
    expect(Object.fromEntries(effects.flatMap(effect => effect.kind === "spell" ? [[effect.name.toLowerCase(), effect.cost.kind === "charges" ? effect.cost.amount : effect.cost.kind]] : []))).toEqual(casts);
  });

  test("the beads of prayer cast an action's spell and a long one with a Bonus Action", () => {
    const { effects = [] } = recordsOf().find(({ importKey }) => importKey === "named:necklace of prayer beads|xdmg")!.details;
    expect(effects.flatMap(effect => effect.kind === "spell" && ["cure wounds", "wind walk"].includes(effect.name.toLowerCase()) ? [effect.timing] : [])).toEqual(["bonus action", "bonus action"]);
  });

  test("each added spell and each note is on a spell its item casts", () => {
    const byKey = new Map(recordsOf().map(({ importKey, details }) => [importKey, details.effects?.flatMap(effect => effect.kind === "spell" ? [effect] : []) ?? []]));
    const missing = [...addedSpells].flatMap(([key, spells]) => spells.filter(({ name }) => byKey.get(key)?.filter(own => own.name === name).length !== 1).map(({ name }) => `${key}: ${name}`));
    const unnoted = [...spellNotes].flatMap(([key, notes]) => Object.entries(notes).filter(([name, note]) => !byKey.get(key)?.some(own => own.name.toLowerCase() === name && own.note === note)).map(([name]) => `${key}: ${name}`));
    const untimed = [...spellTimings].flatMap(([key, timings]) => Object.entries(timings).filter(([name, timing]) => !byKey.get(key)?.some(own => own.name.toLowerCase() === name && own.timing === timing)).map(([name]) => `${key}: ${name}`));
    expect([missing, unnoted, untimed]).toEqual([[], [], []]);
    expect(byKey.get("named:crystal ball of telepathy|xdmg")!.find(({ name }) => name.toLowerCase() === "suggestion")).toMatchObject({ noConcentration: true });
  });

  /** Why a core item whose text speaks of a save or a condition has no use. A new item that reads so has to get a use, a spell or a line here. */
  const NOTHING_TO_USE = [
    // Which spell is in it differs from copy to copy. The GM gives it that one.
    /^(family|named):(enspelled|spell scroll)/, /^group:scroll of protection\|/,
    // It works by itself: a bonus, Advantage, immunity, or what its bearer feels.
    /(holy avenger|rod of the pact keeper|belt of dwarvenkind|dragon scale mail|cloak of protection|mantle of spell resistance|necklace of adaptation|periapt of wound closure)\|/,
    /(ring of protection|ring of spell turning|robe of the archmagi|spellguard shield|stone of good luck|bedroll|blanket|demon armor)\|/,
    // It turns the wearer's own failed save into a success, which is entered there.
    /(ring of evasion|scarab of protection)\|/,
  ];
  test("the core items that read as leaving a condition or asking for a save each have a use, a spell or a reason", () => {
    const silent = recordsOf().filter(({ importKey, source, details }) => ["XDMG", "XPHB"].includes(source) && !importKey.startsWith("specific:") && !itemUsesOf(importKey)
      && !details.effects?.some(({ kind }) => kind === "spell") && /saving throw|has the \w+ condition/i.test(JSON.stringify(details)) && !NOTHING_TO_USE.some(reason => reason.test(importKey))).map(({ importKey }) => importKey);
    expect(silent.sort()).toEqual([]);
  });
});

/** What one target gets from a step when nobody changes anything by hand. */
function pressed(key: string, name: string, step: number, outcome?: "landed" | "resisted", moment?: LaterMoment) {
  const use = itemUsesOf(key)!.find(entry => entry.name === name)!, actor = { instanceId: 1, templateId: 1 };
  const target = use.steps[step].targets.who === "self" ? actor : { instanceId: 2, templateId: 2 };
  const resolved = resolveUse(use, { runId: "", actor, payment: { kind: "none" }, added: [], effect: { kind: "own" },
    source: moment ? { kind: "laterStep", applicationId: 1, moment } : { kind: "item", rowId: "row" as PcInventoryRowId, use: use.key, item: null },
    rows: [{ step, target, ...outcome && { outcome } }], totals: use.steps[step].results.flatMap((row, result) => row.kind === "damage" ? [{ step, result, amount: 10 }] : []) });
  if (!resolved.ok) throw new Error(resolved.message);
  const [{ damage, effects, life }] = resolved.steps[0].rows;
  return [damage.map(({ amount }) => amount), effects.map(left => left.kind === "own" && (left.variant ?? "own")), life].flat().filter(Boolean);
}

test("what needs more than a hit or a failed save is chosen by the table, and each outcome gives its own", () => {
  expect(pressed("named:shield of the cavalier|xdmg", "Forceful Bash", 0, "landed")).toEqual([10]);
  expect(pressed("named:bead of force|xdmg", "Throw", 0, "landed")).toEqual([10]);
  expect(pressed("named:talisman of pure good|xdmg", "Searing touch", 0)).toEqual([10]);
  expect(["landed", "resisted"].map(outcome => pressed("named:sword of kas|xdmg", "Bloodthirst", 0, outcome as "landed"))).toEqual([["own"], [10]]);
  expect(["landed", "resisted"].map(outcome => pressed("named:orb of dragonkind|xdmg", "Peer into the orb", 0, outcome as "landed"))).toEqual([["own"], ["in-control"]]);
  expect(["landed", "resisted"].map(outcome => pressed("named:wand of wonder|xdmg", "Turn to stone", 1, outcome as "landed", "targetTurnEnd"))).toEqual([["petrified"], []]);
  // A roll or a choice of the user names one of several, so none is taken for granted.
  const asked = [["named:wand of wonder|xdmg", "On you"], ["named:hat of many spells|xdmg", "Mishap"], ["named:rope|xphb", "Bind a creature"]];
  expect(asked.filter(([key, name]) => !variantsOf(itemUsesOf(key)!.find(use => use.name === name)!)?.asked)).toEqual([]);
});
