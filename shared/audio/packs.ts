import type { CollectionType } from "./types.js";

export type PackRole = Exclude<CollectionType, "macro">;
export const PACK_ROLES = ["playlist", "ambience", "sfx"] as const satisfies readonly PackRole[];

export interface CreateAudioPack {
  name: string;
  collectionIds: Record<PackRole, number>;
}

/** While linked the name follows the collection. Once deleted only its name at save time remains. */
export type AudioPackSlot =
  | { available: true; id: number; name: string }
  | { available: false; savedName: string };

export interface AudioPack {
  id: number;
  name: string;
  slots: Record<PackRole, AudioPackSlot>;
}
