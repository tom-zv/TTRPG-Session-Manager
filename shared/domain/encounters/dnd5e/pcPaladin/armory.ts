import type { PaladinAttack, PaladinMastery } from "shared/DTO/pcSheets/paladin.js";
import type { PcAbility, PcCalculatedAttack, PcFeatureChoice, PcInventoryRow, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcGrantedEffects } from "../pcSheet.js";
import { givenWeapon } from "../pcBeastMastery.js";
import { isPcMasteryAnswer } from "../pcMastery.js";
import { heldWeapons, pcWeaponUse } from "../pcWeaponRules.js";
import type { Paladin } from "./traits.js";

type Property = PaladinMastery["kind"] | "Nick";
type Grip = PaladinAttack["grip"];
interface Properties {
  count?: number;
  versatile?: number;
  two?: boolean;
  light?: boolean;
  heavy?: boolean;
  finesse?: boolean;
  loading?: boolean;
  reach?: number;
  thrown?: [number, number];
  ranged?: [number, number];
}
interface Profile extends Properties {
  name: string;
  sides: number;
  type: string;
  property: Property;
}
const weapon = (name: string, sides: number, type: string, property: Property, options?: Properties): Profile =>
  ({ name, sides, type, property, ...options });
const heavy = { heavy: true, two: true };
const pole = { ...heavy, reach: 10 };
const lightThrow = { light: true, thrown: [20, 60] } satisfies Properties;

// XPHB p. 215. Mastery is a choice of a kind, independent of owning a particular inventory row.
// These are also the mundane profiles for a table weapon with no linked item.
export const PALADIN_WEAPONS = [
  weapon("Club", 4, "bludgeoning", "Slow", { light: true }),
  weapon("Dagger", 4, "piercing", "Nick", { ...lightThrow, finesse: true }),
  weapon("Greatclub", 8, "bludgeoning", "Push", { two: true }),
  weapon("Handaxe", 6, "slashing", "Vex", lightThrow),
  weapon("Javelin", 6, "piercing", "Slow", { thrown: [30, 120] }),
  weapon("Light Hammer", 4, "bludgeoning", "Nick", lightThrow),
  weapon("Mace", 6, "bludgeoning", "Sap"),
  weapon("Quarterstaff", 6, "bludgeoning", "Topple", { versatile: 8 }),
  weapon("Sickle", 4, "slashing", "Nick", { light: true }),
  weapon("Spear", 6, "piercing", "Sap", { versatile: 8, thrown: [20, 60] }),
  weapon("Dart", 4, "piercing", "Vex", { ranged: [20, 60], thrown: [20, 60], finesse: true }),
  weapon("Light Crossbow", 8, "piercing", "Slow", { ranged: [80, 320], two: true, loading: true }),
  weapon("Shortbow", 6, "piercing", "Vex", { ranged: [80, 320], two: true }),
  weapon("Sling", 4, "bludgeoning", "Slow", { ranged: [30, 120] }),
  weapon("Battleaxe", 8, "slashing", "Topple", { versatile: 10 }),
  weapon("Flail", 8, "bludgeoning", "Sap"),
  weapon("Glaive", 10, "slashing", "Graze", pole),
  weapon("Greataxe", 12, "slashing", "Cleave", heavy),
  weapon("Greatsword", 6, "slashing", "Graze", { ...heavy, count: 2 }),
  weapon("Halberd", 10, "slashing", "Cleave", pole),
  weapon("Lance", 10, "piercing", "Topple", pole),
  weapon("Longsword", 8, "slashing", "Sap", { versatile: 10 }),
  weapon("Maul", 6, "bludgeoning", "Topple", { ...heavy, count: 2 }),
  weapon("Morningstar", 8, "piercing", "Sap"),
  weapon("Pike", 10, "piercing", "Push", pole),
  weapon("Rapier", 8, "piercing", "Vex", { finesse: true }),
  weapon("Scimitar", 6, "slashing", "Nick", { finesse: true, light: true }),
  weapon("Shortsword", 6, "piercing", "Vex", { finesse: true, light: true }),
  weapon("Trident", 8, "piercing", "Topple", { versatile: 10, thrown: [20, 60] }),
  weapon("Warhammer", 8, "bludgeoning", "Push", { versatile: 10 }),
  weapon("War Pick", 8, "piercing", "Sap", { versatile: 10 }),
  weapon("Whip", 4, "slashing", "Slow", { finesse: true, reach: 10 }),
  weapon("Blowgun", 0, "piercing", "Vex", { ranged: [25, 100], loading: true }),
  weapon("Hand Crossbow", 6, "piercing", "Vex", { ranged: [30, 120], light: true, loading: true }),
  weapon("Heavy Crossbow", 10, "piercing", "Push", { ...heavy, ranged: [100, 400], loading: true }),
  weapon("Longbow", 8, "piercing", "Slow", { ...heavy, ranged: [150, 600] }),
  weapon("Musket", 12, "piercing", "Slow", { ranged: [40, 120], two: true, loading: true }),
  weapon("Pistol", 10, "piercing", "Vex", { ranged: [30, 90], loading: true }),
];

export const weaponKey = ({ name }: Profile) => `weapon:${name.toLowerCase().replaceAll(" ", "-")}`;
const masteries = (origin?: PcOrigin, choices?: PcFeatureChoice[]) =>
  (choices ?? origin?.choices ?? []).filter(answer => isPcMasteryAnswer(origin, answer.key)).flatMap(answer => answer.selections.map(row => row.key));

export interface AttackWeapon extends Properties {
  id: string;
  name: string;
  kind: string;
  type: string;
  sides: number;
  count: number;
  property?: Property;
  ability: PcAbility;
  modifier: number;
  attack: number;
  damage: number;
  grips: Grip[];
  dueling: boolean;
  thrownStyle: boolean;
  copies: number;
  unarmed?: true;
}

function grips(base: Profile): Grip[] {
  if (base.ranged) return ["shoot"];
  const modes: Grip[] = [];
  if (!base.two || base.name === "Lance") modes.push("one");
  if (base.two || base.versatile) modes.push("two");
  if (base.thrown) modes.push("throw");
  return modes;
}

function unarmed({ calculated }: PcSheet): AttackWeapon {
  const attack = calculated.attacks.find(row => row.id === "unarmed:strike");
  const ability = attack?.roll.kind === "attack" ? attack.roll.ability : "str";
  const modifier = calculated.abilities[ability].modifier;
  const damage = attack?.damage[0];
  const name = "Unarmed Strike";
  return { id: "unarmed", name, kind: name, type: damage?.type ?? "bludgeoning", unarmed: true,
    sides: damage?.dice?.sides ?? 0, count: damage?.dice?.count ?? 0, damage: damage?.flat ?? (damage?.dice ? 0 : 1),
    ability, modifier, attack: typeof attack?.rollValue === "number" ? attack.rollValue : modifier + calculated.proficiency,
    grips: ["one"], dueling: false, thrownStyle: false, copies: 1 };
}

function baseOf(row: PcInventoryRow) {
  const weapon = row.rules?.weapon;
  if (!weapon?.printed || !weapon.name) return;
  const name = weapon.name.toLowerCase();
  return PALADIN_WEAPONS.find(base => new RegExp(`\\b${base.name.toLowerCase()}\\b`).test(name));
}

/** Keep the sheet's attack rolls and magic bonuses. Reprice only the parts that depend on how the weapon is used. */
export function attackWeapons(sheet: PcSheet, paladin: Paladin): AttackWeapon[] {
  if (!paladin.traits.mastery) return [];
  const { build, calculated, inventory } = sheet;
  const { abilities } = calculated;
  const known = new Set([
    ...build.classes.flatMap(entry => [...masteries(entry.origin), ...masteries(entry.subclass)]),
    ...build.features.flatMap(feature => masteries(feature.source, feature.choices)),
  ]);
  const given = givenWeapon(sheet.play, build);
  if (given) known.delete(given);
  const effects = pcGrantedEffects(build);
  const rules = effects.weaponRules ?? new Set();
  const rows = heldWeapons(inventory.items);
  const weapons: AttackWeapon[] = [];
  function offer(base: Profile, row?: PcInventoryRow, attack?: PcCalculatedAttack) {
    const roll = attack?.roll;
    const part = attack?.damage[0];
    if (attack && (roll?.kind !== "attack" || typeof attack.rollValue !== "number" || !part || part.expression)) return;
    const ordinary = base.ranged ? "dex" : "str";
    const best = base.finesse ? abilities.dex.modifier > abilities.str.modifier ? "dex" : "str" : ordinary;
    const ability = roll?.kind === "attack" ? roll.ability : best;
    const modifier = abilities[ability].modifier;
    const dart = base.ranged && base.finesse && ability === "dex" && best === "str";
    const archery = base.ranged && rules.has("archery") ? 2 : 0;
    const hate = !base.ranged && rules.has("auraOfHate") ? Math.max(1, abilities.cha.modifier) : 0;
    const included = row ? pcWeaponUse(row, inventory.items, rules, false, abilities.cha.modifier).damage : 0;
    const name = row?.name ?? base.name;
    const hit = typeof attack?.rollValue === "number" ? attack.rollValue
      : modifier + calculated.proficiency + archery + (effects.attackBonus ?? 0);
    const sides = part?.dice?.sides ?? base.sides;
    const { property, ...profile } = base;
    weapons.push({ ...profile, name, id: attack?.id ?? weaponKey(base), kind: base.name, copies: row?.quantity ?? 1,
      ...(known.has(weaponKey(base)) && { property }), sides, count: sides ? part?.dice?.count ?? base.count ?? 1 : 0,
      ability: dart ? "str" : ability, modifier: dart ? abilities.str.modifier : modifier,
      attack: hit + (dart ? abilities.str.modifier - modifier : 0),
      damage: (part?.flat ?? (sides ? 0 : 1)) - included + hate,
      grips: grips(base), dueling: !base.ranged && rules.has("dueling") && rows.length <= (row ? 1 : 0),
      thrownStyle: !!base.thrown && rules.has("thrownWeapon"),
    });
  }
  for (const attack of calculated.suggestedAttacks) {
    const row = rows.find(entry => entry.rowId === attack.rowId);
    const base = row && baseOf(row);
    if (row && base) offer(base, row, attack);
  }
  for (const base of PALADIN_WEAPONS) {
    if (known.has(weaponKey(base)) && !weapons.some(row => row.kind === base.name)) offer(base);
  }
  return [...weapons, unarmed(sheet)];
}
