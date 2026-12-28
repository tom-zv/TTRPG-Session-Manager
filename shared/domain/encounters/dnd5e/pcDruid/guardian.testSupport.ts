import type { PcDruidBeast } from "shared/DTO/pcSheets/druid.js";
import type { PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { projectPcSheet } from "../pcSheet.js";
import { beast, druidFixture } from "./fixture.testSupport.js";
import type { GuardianRank } from "./guardian.js";

export const guardianWolf: PcDruidBeast = {
  ...beast, name: "Guardian Wolf", source: "EGW", size: "huge", handbook: false, cr: 4, creatureType: "monstrosity",
  ac: 14, hp: 66, abilityScores: { str: 22, dex: 14, con: 16, int: 5, wis: 12, cha: 8 }, speeds: { walk: 60 },
  skills: { perception: "+5", stealth: "+4" }, saves: undefined,
  actions: [{ name: "Bite", actionType: "action", description: "Melee Weapon Attack: +8 to hit, reach 5 ft. Hit: 11 (1d10 + 6) piercing damage." }],
};

export function withHide(rank: GuardianRank, base: PcSheet = druidFixture(8), patch: Partial<PcInventoryRow> = {}) {
  const row: PcInventoryRow = {
    itemId: 48, rowId: "hide", name: "Vestige", equipped: true, quantity: 1, copy: { attuned: true },
    rules: { feralGuardian: rank, category: "light armor", requiresAttunement: true, effects: [
      { kind: "armorClass", mode: "base", value: 12, requires: "equipped" },
      { kind: "armorClass", mode: "bonus", value: rank },
      { kind: "spell", spellId: 8, name: "Polymorph", cost: { kind: "perRest", uses: 1, rest: "dawn" } },
    ] }, ...patch,
  };
  return { ...projectPcSheet({ ...base, inventory: [row] }), druidBeasts: [{ ...guardianWolf, id: 8 }] };
}
