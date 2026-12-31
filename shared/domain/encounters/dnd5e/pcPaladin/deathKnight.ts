import type { PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcTotalLevel } from "../pcLevels.js";
import { heldWeapons } from "../pcWeaponRules.js";
import { refuse, type PaladinPlan, type PaladinUse } from "./use.js";

/** The printed melee weapons. A rune can also go on one that no gear row holds. */
export const RUNE_WEAPONS = [
  "Club", "Dagger", "Greatclub", "Handaxe", "Javelin", "Light Hammer", "Mace", "Quarterstaff", "Sickle", "Spear",
  "Battleaxe", "Flail", "Glaive", "Greataxe", "Greatsword", "Halberd", "Lance", "Longsword", "Maul", "Morningstar",
  "Pike", "Rapier", "Scimitar", "Shortsword", "Trident", "Warhammer", "War Pick", "Whip",
];

export function runeWeapons(sheet: PcSheet) {
  const held = heldWeapons(sheet.inventory.items).flatMap(row => {
    const weapon = row.rules?.weapon;
    const kind = weapon?.printed && weapon.name && RUNE_WEAPONS.find(name => new RegExp(`\\b${name}\\b`, "i").test(weapon.name!));
    return kind ? [{ id: `item:${row.rowId}`, name: row.name, kind }] : [];
  });
  return [
    ...held.map(({ id, name }) => ({ id, name })),
    ...RUNE_WEAPONS.filter(name => !held.some(row => row.kind === name))
      .map(name => ({ id: `weapon:${name.toLowerCase().replaceAll(" ", "-")}`, name })),
  ];
}

export function inscribe({ sheet, paladin, state }: PaladinUse, action: Extract<PaladinAction, { kind: "inscribe" }>): PaladinPlan {
  if (!paladin.traits.runeforging) return refuse("Runeforging is unavailable at this Paladin level or with this oath.");
  const forging = { ...state.forging };
  const prior = forging.inscribed;
  const weapon = runeWeapons(sheet).find(row => row.id === action.weapon);
  if (!weapon) return refuse("Choose a melee weapon.");
  const replace = prior && prior.rune !== action.rune;
  const move = !prior || prior.weapon !== action.weapon;
  if (!replace && !move) return refuse("This weapon already bears that rune.");
  if (move && !forging.transfer) return refuse("Finish a Long Rest to inscribe or transfer a rune.");
  if (replace) {
    const level = pcTotalLevel(sheet.build);
    if (forging.replaceAt !== level) return refuse("Gain a level to replace your rune.");
    forging.history = [...forging.history ?? [], { level, was: prior }];
    delete forging.replaceAt;
  }
  if (move) delete forging.transfer;
  forging.inscribed = { rune: action.rune, weapon: weapon.id };
  return { change: { play: { ...sheet.play, paladin: { ...state, forging } } } };
}
