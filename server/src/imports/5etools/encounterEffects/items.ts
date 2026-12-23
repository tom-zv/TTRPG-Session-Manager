import { itemDecisions, type ItemDecision } from "./itemDecisions.js";
import { childIdentity, sourceIdentity } from "./sourceIdentity.js";
import { decisions } from "./spellDecisions.js";
import { manual, next, remind } from "./spellVariants.js";
import type { BuildPack, EffectPack, Outcome } from "./packTypes.js";
import type { EffectPreset, EffectRules } from "shared/DTO/effects/types.js";

const spells = new Map(decisions.map(spell => [spell.name.toLowerCase(), spell]));
const keyOf = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/-$/, "");
const bases = new Map(itemDecisions.filter(row => row.origin === "baseitem").map(row =>
  [row.name.toLowerCase(), sourceIdentity("baseitem", { name: row.name, source: row.source ?? "XDMG" })]));

function identities({ name, origin = "item", source = "XDMG", bases: selected }: ItemDecision) {
  const family = sourceIdentity(origin, { name, abbreviation: name, source });
  return [family, ...(selected ?? []).map(base => {
    const id = bases.get(base);
    if (!id) throw new Error("Unknown reviewed base " + base);
    return childIdentity(family, "specific", id);
  })];
}

function sectionId(parent: string, path: string) {
  return path.split("/").reduce((id, label) => childIdentity(id, "entries", label), parent);
}

// Weapons by mastery property: base weapons, and named items that are one of them.
// A variant takes the mastery of the base weapon it is made from, and an item
// that changes form can have several.
const namedStaffs = ["adornment", "birdcalls", "charming", "fire", "flowers", "frost", "healing", "power",
  "striking", "swarming insects", "the adder", "the magi", "the python", "the woodlands", "thunder and lightning",
  "withering"].map(name => "staff of " + name);
const masteries = [
  { name: "Sap", weapons: ["antimatter rifle", "flail", "longsword", "mace", "morningstar", "revolver", "spear",
    "war pick", "rod of lordly might", "veteran's cane", "wand of orcus", "mace of disruption", "mace of smiting", "mace of terror", "sun blade", "sword of answering",
    "sword of kas"],
  rules: { duration: next("source", "start"), ...remind("Only if you have mastery with this weapon: on a hit the target has Disadvantage on its next attack roll. Remove once that roll is made. Rod of Lordly Might only as a mace, longsword or spear; Veteran's Cane only as a longsword.") } },
  { name: "Slow", weapons: ["automatic rifle", "club", "hunting rifle", "javelin", "laser rifle", "light crossbow",
    "longbow", "musket", "sling", "whip", "javelin of lightning", "lute of thunderous thumping"],
  rules: { duration: next("source", "start"), ...remind("Only if you have mastery with this weapon, after a hit that deals damage. Speed reduced by 10 feet. More hits by Slow weapons don't reduce it further.") } },
  { name: "Topple", weapons: ["battleaxe", "lance", "maul", "quarterstaff", "staff", "trident", "wooden staff", "rod of lordly might",
    "axe of the dwarvish lords", "quarterstaff of the acrobat", "trident of fish command", "wave", ...namedStaffs,
    ...["cantrip", 1, 2, 3, 4, 5, 6, 7, 8].map(level => `enspelled staff (${level === "cantrip" ? level : "level " + level})`)],
  rules: { duration: manual, conditions: [{ name: "prone" as const }],
    ...remind("Only if you have mastery with this weapon: after a hit, apply if the target fails a Constitution save (DC 8 plus the attack's ability modifier and Proficiency Bonus). Clear on standing. Rod of Lordly Might only as a battleaxe.") } },
  { name: "Vex", weapons: ["blowgun", "dart", "hand crossbow", "handaxe", "laser pistol", "pistol", "rapier",
    "semiautomatic pistol", "shortbow", "shortsword", "rod of lordly might"],
  rules: { duration: next("source", "end"), ...remind("Only if you have mastery with this weapon, after a hit that deals damage: you have Advantage on your next attack roll against this creature. Remove once that roll is made. Rod of Lordly Might only as a shortsword.") } },
] satisfies { name: string; weapons: string[]; rules: EffectRules }[];
const masteriesOf = (weapon: string) => masteries.filter(row => row.weapons.includes(weapon)).map(row => row.name);

// An item casts at a set level, so the spell's higher-slot clauses don't apply.
// Items that cast above a spell's base level state that level as castLevel.
function atSetLevel(text: string, level?: number) {
  return text
    .replace(/level 5 or lower cast from outside \(\+1 level per slot above 6\)/g,
      `level ${level ? level - 1 : 5} or lower cast from outside`)
    .replace(/ \((?:each )?\+[^()]*? per slot level[^()]*\)|, \+\d+ per slot level above \d+(?=\))/g, "")
    .replace(/(?:,? plus [^.,]*?| and add [^.]*?) per (?:extra )?slot level(?: above \d+)?/g, "")
    .replace(/\+\d+d\d+ per slot level above \d+ and (?=\+)/g, "")
    .replace(/(?<=^|\. )(?:Add|The area radius grows|Slam damage rises|Increase blocked spell level)[^.]*?(?:per (?:extra )?slot level|with the slot)[^.]*\.(?: |$)/g, "")
    .replace(/\bslot (statistics|duration)\b/g, "$1")
    .replace(/for the slot\b/g, level ? "for level " + level : "for the casting level")
    .trim();
}

// A spell cast from an item can have a fixed save DC. Apply it to repeat
// saves in alternate modes too. Item-only effects have separate authored rules.
function cast(rules: EffectRules, item: ItemDecision, label: string): EffectRules {
  const dc = item.noDc?.includes(label) ? undefined : item.dc;
  const narrowed = item.narrowed?.[label];
  const reminders = narrowed && rules.reminders ? remind(narrowed).reminders
    : rules.reminders?.map(entry => ({ ...entry, text: atSetLevel(entry.text, item.castLevel) }))
      .filter(entry => entry.text);
  return {
    ...rules,
    ...(reminders && { reminders }),
    ...(dc && rules.saves && { saves: rules.saves.map(save => save.dc.kind === "sourceDC"
      ? { ...save, dc: { kind: "fixed" as const, value: dc } } : save) }),
    ...(item.noConcentration && { concentration: false }),
  };
}

export const buildPack: BuildPack = () => {
  const reviews: EffectPack["reviews"] = [];
  const effects: EffectPack["effects"] = [];
  const mastered = new Map<string, string[]>(masteries.map(({ name }) => [name, []]));
  for (const item of itemDecisions) {
    const ids = identities(item);
    const key = keyOf(item.name);
    const outcomes = new Map<string, Outcome[]>();
    const presets = new Map<string, EffectPreset>();
    if (item.excluded) outcomes.set("base", [{ key: "base", excluded: item.excluded }]);

    if (item.tracks) {
      const [base, ...alternatives] = item.tracks;
      const variants = alternatives.map(({ name, rules }) => ({
        key: keyOf(name), name,
        // An item mode is a complete alternative. Never inherit a previous
        // recipient's save, impairment or concentration into a new result.
        rules: { reference: name, concentration: false, saves: [], conditions: [], ...rules },
      }));
      presets.set(key, { name: item.name, category: "Item", ...base.rules,
        reference: base.name, ...(variants.length && { variants }) });
      for (const { name } of item.tracks) {
        const mode = keyOf(name);
        outcomes.set(name, [{ key: mode, effectKey: key, ...(name !== base.name && { variantKey: mode }) }]);
      }
    }

    for (const label of item.spells ?? []) {
      const spell = spells.get(label);
      if (!spell) throw new Error("Unknown XPHB spell " + label);
      const spellKey = "cast-" + keyOf(label);
      if (spell.excluded) {
        outcomes.set(label, [{ key: spellKey, excluded: spell.excluded }]);
        continue;
      }
      if (!spell.rules) throw new Error("Missing spell rules for " + label);
      const effectKey = key + "-" + spellKey;
      // These items cast at a prescribed level. Upcast options from the
      // general spell are unavailable, as are any explicitly restricted modes.
      const allowed = item.spellModes?.[label];
      const variants = (spell.modes ?? [])
        .filter(mode => allowed ? allowed.includes(mode.name) : !mode.name.startsWith("Slot "))
        .map(({ name, rules }) => ({ name, key: keyOf(name), rules: cast(rules, item, label) }));
      const description = [item.guidance, item.notes?.[label],
        item.dc && !item.noDc?.includes(label) && "Save DC " + item.dc,
        item.attackBonus && "Spell attack +" + item.attackBonus].filter(Boolean).join(" ");
      presets.set(effectKey, { name: item.name + " — " + spell.name, category: "Item",
        ...cast(spell.rules, item, label), ...(description && { description }), ...(variants.length && { variants }) });
      outcomes.set(label, [{ key: spellKey, effectKey }, ...variants.map(({ key: variantKey }) =>
        ({ key: spellKey + "-" + variantKey, effectKey, variantKey }))]);
    }

    function review(candidateId: string, labels: string[], mastery: string[] = []) {
      const selected = labels.flatMap(label => {
        const result = outcomes.get(label);
        if (!result) throw new Error("Unknown outcome " + candidateId + " / " + label);
        return result;
      });
      for (const name of mastery) {
        const key = "mastery-" + keyOf(name);
        mastered.get(name)!.push(candidateId);
        selected.push({ key, effectKey: key });
      }
      reviews.push({ candidateId, outcomes: selected });
      for (const result of selected) {
        if ("excluded" in result || !presets.has(result.effectKey)) continue;
        const preset = presets.get(result.effectKey)!;
        const sources = preset.sources ??= [];
        if (!sources.some(source => source.candidateId === candidateId)) sources.push({ candidateId });
      }
    }

    // The first identity is the item itself, the rest its variants by base weapon.
    const weapons = !item.origin || item.origin === "baseitem" ? [item.name.toLowerCase()]
      : [undefined, ...item.bases ?? []];
    for (const [index, id] of ids.entries()) {
      const weapon = weapons[index];
      review(id, [...outcomes.keys()], weapon === undefined ? [] : masteriesOf(weapon));
      for (const [path, labels] of Object.entries(item.sections ?? {})) review(sectionId(id, path), labels);
      for (const path of item.skipped ?? []) {
        reviews.push({ candidateId: sectionId(id, path), outcomes: [{ key: "base",
          excluded: item.excluded ?? "Passive, immediate, descriptive or recharge clause with no separate encounter effect." }] });
      }
    }
    for (const [effectKey, preset] of presets) effects.push({ key: effectKey, preset });
  }
  for (const { name, rules } of masteries) {
    effects.push({ key: "mastery-" + keyOf(name), preset: { name: "Weapon mastery — " + name, category: "Item",
      description: "Only if you can use this weapon's mastery property.", reference: name, ...rules,
      sources: mastered.get(name)!.map(candidateId => ({ candidateId })) } });
  }
  return { family: "items", inputDigest: "16bcb0b4c42573c4512c95069a0ff11be2ca46d2852a395fe1ffc14d0940c301",
    reviews, effects };
};
