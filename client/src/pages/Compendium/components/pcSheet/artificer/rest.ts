import { ALLY_NAMES } from "shared/domain/encounters/dnd5e/artificer/companions.js";
import type { PcInventoryRow, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";

type Change = { label: string; before: number; after: number; of?: number } | { label: string; ends: string };

/** Compare the actual command preview, including the dawn checkbox and individual expiring objects. */
export function artificerRestChanges(sheet: PcSheet, play: PcPlayState, inventory?: PcInventoryRow[]): Change[] {
  const before = sheet.play.artificer;
  const after = play.artificer;
  const changes: Change[] = [];
  if (sheet.play.cauldron?.remaining && !play.cauldron?.remaining) {
    changes.push({ label: "Bubbling Cauldron ends", ends: "Withdrawn vials remain" });
  }
  if (!before || !after || before.classId !== after.classId) return changes;
  if (inventory) {
    const lost = sheet.inventory.items.filter(row => row.copy?.artificer && !inventory.some(kept => kept.rowId === row.rowId));
    if (lost.length) changes.push({ label: "Items vanish", ends: lost.map(row => row.name).join(", ") });
  }
  for (const { rowId, grant } of before.toolUses ?? []) {
    const retained = after.toolUses?.find(entry => entry.rowId === rowId);
    const name = sheet.inventory.items.find(row => row.rowId === rowId)?.name;
    if (!name) continue;
    if (!retained) changes.push({ label: name, before: 0, after: 1, of: 1 });
    if (grant && !retained?.grant) changes.push({ label: "Borrowed cantrip ends", ends: grant.spell.name });
    else if (grant && retained?.grant && grant.hours !== retained.grant.hours) {
      changes.push({ label: `${grant.spell.name} · hours`, before: grant.hours, after: retained.grant.hours });
    }
  }
  for (const id of before.refueled ?? []) {
    const ring = sheet.inventory.items.find(row => row.rowId === id);
    if (ring && !after.refueled?.includes(id)) changes.push({ label: ring.name, before: 0, after: 1, of: 1 });
  }
  const lostAllies: string[] = [];
  for (const ally of before.companions ?? []) {
    const next = after.companions?.find(row => row.kind === ally.kind);
    if (!next) lostAllies.push(ALLY_NAMES[ally.kind]);
    else if (next.hp !== ally.hp) changes.push({ label: `${ALLY_NAMES[ally.kind]} HP`, before: ally.hp, after: next.hp });
  }
  if (lostAllies.length) changes.push({ label: "Expires", ends: lostAllies.join(", ") });
  const ended = (before.effects ?? []).filter(effect => !after.effects?.includes(effect));
  if (ended.length) changes.push({ label: "Elixir effects end", ends: ended.join(", ") });
  if (before.stature && !after.stature) changes.push({ label: "Armor effect ends", ends: "Giant Stature" });
  if (before.flight && !after.flight) changes.push({ label: "Armor effect ends", ends: "Perfected Flight" });
  return changes;
}
