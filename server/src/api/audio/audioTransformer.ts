import {
  AudioFileDB,
  CollectionAudioFileDB,
  CollectionDB,
  FolderDB,
  MacroDB,
  MacroFileDB,
} from "src/api/audio/types.js";
import {
  FolderDTO,
  AudioFileDTO,
  AudioMacroDTO,
  AudioCollectionDTO,
} from "shared/DTO/audio/index.js";

// Transform raw database audio file without collection properties
export function audioFileToDTO(
  source: AudioFileDB | CollectionAudioFileDB | MacroFileDB
): AudioFileDTO {
  return {
    type: "audio",
    id: source.id,
    name: source.name ?? "",
    icon: source.icon ?? undefined,
    url: source.url ?? undefined,
    path: source.rel_path ?? undefined,
    folderId: source.folder_id,
    addedAt: source.added_at,
    audioType: source.audio_type,
    duration: source.duration ?? 0,

    position: (source as CollectionAudioFileDB).position,
    volume: (source as CollectionAudioFileDB).volume,
    delay: (source as CollectionAudioFileDB).delay,
    active: (source as CollectionAudioFileDB).active,
  };
}

/** The macro alone; its count and duration still cover its sounds. */
export function macroToDTO(macroDB: MacroDB): AudioMacroDTO {
  return {
    id: macroDB.id,
    type: "macro",
    audioType: 'sfx',
    name: macroDB.name,
    icon: macroDB.icon ?? undefined,
    description: macroDB.description ?? undefined,
    volume: macroDB.volume,
    duration: Math.max(0, ...macroDB.files.map(file => (file.duration ?? 0) + file.delay / 1000)),
    position: macroDB.position,
    itemCount: macroDB.files.length,
    createdAt: macroDB.created_at,
  };
}

export function macroWithItemsToDTO(macroDB: MacroDB): AudioMacroDTO {
  return { ...macroToDTO(macroDB), items: macroDB.files.map(file => audioFileToDTO(file)) };
}

export function collectionToDTO(
  collectionDB: CollectionDB
): AudioCollectionDTO {
  return {
    id: collectionDB.id,
    type: 'collection',
    name: collectionDB.name,
    audioType: collectionDB.type,
    description: collectionDB.description ?? undefined,
    imageUrl: collectionDB.image_url ?? undefined,
    itemCount: collectionDB.item_count,
    position: collectionDB.position,
    createdAt: collectionDB.created_at,
  };
}

/** The items of an sfx collection are its files and macros, merged by position. */
export function collectionWithItemsToDTO(
  source: CollectionDB & { files: CollectionAudioFileDB[]; macros: MacroDB[] }
): AudioCollectionDTO {
  const collection = collectionToDTO(source);
  if (source.type !== 'sfx') {
    return { ...collection, items: source.files.map(file => audioFileToDTO(file)) };
  }
  const items = [
    ...source.files.map(file => ({ ...audioFileToDTO(file), itemType: 'file' as const })),
    ...source.macros.map(macro => ({ ...macroWithItemsToDTO(macro), itemType: 'macro' as const })),
  ];
  return { ...collection, items: items.sort((a, b) => (a.position ?? 0) - (b.position ?? 0)) };
}

export function folderToDTO(folderDB: FolderDB): FolderDTO {
  return {
    id: folderDB.id,
    name: folderDB.name,
    type: folderDB.folder_type,
    parentId: folderDB.parent_id,
  };
}