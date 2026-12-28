import { PACK_ROLES, type AudioPack, type AudioPackSlot } from "shared/audio/packs.js";
import type { PackRow } from "./packModel.js";

function resolveSlot(row: PackRow): AudioPackSlot | undefined {
  if (row.collection_id === null) return { available: false, savedName: row.saved_name };
  if (row.collection_type !== row.role || row.collection_name === null) return undefined;
  return { available: true, id: row.collection_id, name: row.collection_name };
}

/** Only a complete set of roles belongs to this feature. A mismatched link is not a deleted target. */
export function packsToDTO(rows: PackRow[]): AudioPack[] {
  const groups = new Map<number, { name: string; slots: Partial<AudioPack["slots"]> }>();
  for (const row of rows) {
    let group = groups.get(row.id);
    if (!group) {
      group = { name: row.name, slots: {} };
      groups.set(row.id, group);
    }
    group.slots[row.role] = resolveSlot(row);
  }
  const packs: AudioPack[] = [];
  for (const [id, { name, slots }] of groups) {
    const { playlist, ambience, sfx } = slots;
    if (playlist && ambience && sfx && Object.keys(slots).length === PACK_ROLES.length) {
      packs.push({ id, name, slots: { playlist, ambience, sfx } });
    }
  }
  return packs;
}
