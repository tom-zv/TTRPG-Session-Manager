import { AudioType, CollectionType } from "shared/audio/types.js";

// Base interface with common properties
interface AudioItemBase {
  id: number;
  name: string;
  position?: number; // Position within a collection
  isCreateButton?: boolean;
}

// Audio file specific interface
export interface AudioFile extends AudioItemBase {
  type: "file";
  audioType: AudioType;
  duration: number;
  volume?: number;
  delay?: number;
  url?: string;
  path?: string;
  folderId?: number;
  /** Stored soundboard icon or NO_SOUND_ICON; without one the pad picks it from the name. */
  icon?: string;
  addedAt?: string;
  active?: boolean; 
}

// Collection specific interface
export interface AudioCollection<T extends AudioItem = AudioItem> extends AudioItemBase {
  type: 'collection' | 'macro';
  audioType: CollectionType
  imageUrl?: string;
  description?: string;
  itemCount?: number;
  items?: T[]; 
}

export interface AudioMacro extends AudioCollection {
  type: "macro";
  audioType: 'sfx';
  /** As AudioFile.icon. */
  icon?: string;
  duration: number; 
  volume: number; 
}

// Union type
export type AudioItem = AudioFile | AudioCollection | AudioMacro

// Type guards to check which type an AudioItem is
export function isAudioFile(item: AudioItem): item is AudioFile {
  return item.type === "file";
}

export function isAudioCollection(item: AudioItem): item is AudioCollection {
  return item.type !== "file";
}

export function isAudioMacro(item: AudioItem): item is AudioMacro {
  return item.type === "macro";
}

/** Playlists show a cover, ambience scenes a backdrop. */
export function hasCollectionImage(item: AudioItem): item is AudioCollection {
  return isAudioCollection(item) && (item.audioType === "playlist" || item.audioType === "ambience");
}

export function isPlaylistCollection(item: AudioItem): item is AudioCollection {
  return item.audioType === "playlist";
}
