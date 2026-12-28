import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { disciplines } from "./grants.js";
import { dice, option, pick, type MonkKit, type MonkOption, type MonkUse } from "./kit.js";

// PHB pp80–81. This ceiling is for *spells*, including the base cost. Water Whip and
// Fist of Unbroken Air are direct actions, with no limit beyond the available points.
const ceiling = (level: number) => level >= 17 ? 6 : level >= 13 ? 5 : level >= 9 ? 4 : level >= 5 ? 3 : 2;
type Discipline = keyof typeof disciplines;
type Spell = {
  name: string;
  cost: number;
  level: number;
  description: (dc: number, extra: number) => string;
  damage?: [number, number, string];
  moreTargets?: true;
};

const spellDisciplines: Partial<Record<Discipline, Spell>> = {
  thunders: { name: "Thunderwave", cost: 2, level: 1, damage: [2, 8, "Thunder"],
    description: dc => `15 ft Cube from you. Constitution DC ${dc}. Push 10 ft on failure.` },
  cinder: { name: "Burning Hands", cost: 2, level: 1, damage: [3, 6, "Fire"],
    description: dc => `15 ft Cone. Dexterity DC ${dc}.` },
  gale: { name: "Gust of Wind", cost: 2, level: 2,
    description: dc => `60 × 10 ft Line. Strength DC ${dc} or push 15 ft. Redirect as a Bonus Action.` },
  clench: { name: "Hold Person", cost: 3, level: 2, moreTargets: true,
    description: (dc, extra) => `60 ft · ${extra + 1} Humanoid${extra ? "s" : ""}. Wisdom DC ${dc} or Paralyzed. Repeat at each turn’s end.` },
  gong: { name: "Shatter", cost: 3, level: 2, damage: [3, 8, "Thunder"],
    description: dc => `60 ft · 10 ft Sphere. Constitution DC ${dc}.` },
  phoenix: { name: "Fireball", cost: 4, level: 3, damage: [8, 6, "Fire"],
    description: dc => `150 ft · 20 ft Sphere. Dexterity DC ${dc}.` },
  mistStance: { name: "Gaseous Form", cost: 4, level: 3, moreTargets: true,
    description: (_, extra) => `Yourself${extra ? " and up to " + extra + " more" : ""}. Hover, Fly 10 ft only. Advantage on Strength, Dexterity and Constitution saves. No attacks, spells, speech or object use.` },
  ride: { name: "Fly", cost: 4, level: 3, moreTargets: true,
    description: (_, extra) => `Yourself${extra ? " and up to " + extra + " more" : ""}. Fly 60 ft.` },
  mountain: { name: "Stoneskin", cost: 5, level: 4,
    description: () => "Yourself. Resistance to Bludgeoning, Piercing and Slashing." },
  hungry: { name: "Wall of Fire", cost: 5, level: 4, damage: [5, 8, "Fire"],
    description: dc => `120 ft · wall or ring. Dexterity DC ${dc} when created.` },
  winter: { name: "Cone of Cold", cost: 6, level: 5, damage: [8, 8, "Cold"],
    description: dc => `60 ft Cone. Constitution DC ${dc}.` },
  wave: { name: "Wall of Stone", cost: 6, level: 5,
    description: dc => `120 ft · ten panels. Dexterity DC ${dc} to escape enclosure. Permanent after full Concentration.` },
};

const half = (use: MonkUse) => use.say("Successful save · " + Math.floor(use.roll / 2) + " damage.");

/** Pay only through the acquired spell's own still-linked grant, at the rank chosen here. */
function casts(kit: MonkKit, id: Discipline, rule: Spell, spell: PcSpellView): MonkOption[] {
  const { focus, level } = kit;
  if (!focus || spell.binding?.kind !== "resource" || spell.binding.amount !== rule.cost || spell.rights?.poolId !== focus.id
    || !spell.eligible || spell.level !== rule.level || spell.name.toLowerCase() !== rule.name.toLowerCase()) return [];
  const upgrade = rule.damage || (rule.moreTargets && !(id === "mistStance" && spell.source === "PHB"));
  const highest = level >= 5 && upgrade ? ceiling(level) : rule.cost;
  const dc = spell.dc ?? kit.dc;
  return Array.from({ length: highest - rule.cost + 1 }, (_, extra) => {
    const castLevel = rule.level + extra;
    const cost = rule.cost + extra;
    const [count, faces, label] = rule.damage ?? [];
    return option(String(cost), `${rule.name} · level ${castLevel}`, rule.description(dc, extra) + " No material components.", {
      focus: cost, target: "optional",
      cast: { sourceId: spell.sourceId, spellId: spell.id, attack: spell.attack, dc, castLevel, payment: { kind: "resource", poolId: focus.id } },
      ...(count && faces ? { roll: dice(faces, count + extra, 0, label), use: half } : {}),
    });
  });
}

export function addFourElements(kit: MonkKit) {
  const { add, has, effect, dc, focus, sheet } = kit;
  if (!has("disciplines")) return;
  add("oldAttune", "Subclass", "Elemental Attunement", "Action · 30 ft", [
    option("sensory", "Sensory effect", "Brief and harmless.", { pick: pick("Element", ["Air", "Earth", "Fire", "Water"]) }),
    option("light", "Light or snuff", "A candle, torch or small campfire.", { pick: pick("Flame", ["Light", "Snuff"]) }),
    option("warm", "Chill or warm", "Up to 1 pound of nonliving material for 1 hour.", {
      pick: pick("Temperature", ["Chill", "Warm"]), target: "optional",
      use: use => use.effect("temperature", `${use.choices[0]} · ${use.target ?? "object"} · 1 hour`, "untilRest", { rounds: 600 }),
    }),
    option("shape", "Shape a 1 ft cube", "Form a simple shape for 1 minute.", {
      pick: pick("Material", ["Earth", "Fire", "Water", "Mist"]),
      use: use => use.effect("shape", "Shaped " + use.choices[0], "minute"),
    }),
  ]);
  add("shape", "Subclass", "Shape the Flowing River", "Action · 120 ft", [
    option("freeze", "Freeze water or melt ice", "Up to 30 ft on a side.", { focus: 1, pick: pick("Change", ["Freeze", "Melt"]) }),
    option("reshape", "Reshape ice", "Limit each change to half the longest side. Cannot trap or harm creatures.", {
      focus: 1, pick: pick("Longest side", Array.from({ length: 30 }, (_, i) => 30 - i + " ft")),
      use: use => use.say("Change up to " + Number.parseInt(use.choices[0], 10) / 2 + " ft."),
    }),
  ]);
  add("fangs", "Turn", "Fangs of the Fire Snake", "Attack action on your turn", [
    option("extend", "Extend reach", "Unarmed Strikes gain 10 ft reach and deal Fire instead of Bludgeoning through this turn.", {
      focus: 1, use: use => use.effect("fangs", "Fire Snake · +10 ft reach · Fire", "turn"),
    }),
  ]);
  if (effect("fangs")) add("fangs", "Turn", "Fangs · extra Fire", "On an Unarmed Strike hit", [
    option("fire", "Extra damage", "Add 1d10 Fire to this hit.", {
      focus: 1, roll: { ...dice(10, 1, 0, "Fire"), twos: has("fists") },
    }),
  ], "fangsHit");
  for (const id of ["air", "whip"] as const) {
    const air = id === "air";
    const title = air ? "Fist of Unbroken Air" : "Water Whip";
    const text = air ? `Strength DC ${dc}. On failure, you can push up to 20 ft and knock Prone.`
      : `Visible target. Dexterity DC ${dc}. On failure, you can pull 25 ft or knock Prone.`;
    const maximum = Math.max(2, Math.min(99, focus?.capacity ?? kit.level));
    add(id, "Subclass", title, "Action · 30 ft", Array.from({ length: maximum - 1 }, (_, i) =>
      option(String(i + 2), `${i + 3}d10`, text + " No movement on a success.", {
        focus: i + 2, roll: dice(10, i + 3, 0, "Bludgeoning"), target: "optional", use: half,
      })));
  }
  for (const id of Object.keys(spellDisciplines) as Discipline[]) {
    const feature = kit.features.get(id);
    if (!feature) continue;
    const ids = new Set(sheet.build.spellSources.filter(row => row.featureId === feature.id).map(row => row.id));
    const options = sheet.calculated.spells.flatMap(spell => ids.has(spell.sourceId) ? casts(kit, id, spellDisciplines[id]!, spell) : []);
    add(id, "Subclass", feature.name, "Magic action", options);
  }
}
