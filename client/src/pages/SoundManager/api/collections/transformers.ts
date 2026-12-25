import {
  AudioFile,
  AudioCollection,
  AudioMacro,
} from "../../types/AudioItem.js";
import { AudioType } from "shared/audio/types.js";
import type { AudioFileDTO } from "shared/DTO/audio/files.js";
import type { AudioCollectionDTO, AudioMacroDTO } from "shared/DTO/audio/collections.js";

/**
 * Transforms a file DTO into an AudioFile object
 */
function transformDtoToAudioFile(dto: AudioFileDTO): AudioFile {
  return {
    type: "file",
    id: dto.id,
    name: dto.name,
    icon: dto.icon,
    audioType: dto.audioType as AudioType,
    duration: dto.duration,
    volume: dto.volume,
    delay: dto.delay,
    url: dto.url,
    path: dto.path,
    folderId: dto.folderId,
    addedAt: dto.addedAt,
    active: dto.active,
    position: dto.position,
  };
}

/**
 * Transforms a macro API response into an AudioMacro object
 */
export function transformDtoToAudioMacro(dto: AudioMacroDTO): AudioMacro {
  return {
    id: dto.id,
    type: 'macro',
    audioType: 'sfx',
    name: dto.name,
    icon: dto.icon,
    description: dto.description || undefined,
    volume: dto.volume ?? 1.0,
    itemCount: dto.itemCount ?? 0,
    position: dto.position ?? 0,
    duration: dto.duration ?? 0,
    items: dto.items?.map(transformDtoToAudioFile) ?? [],
  };
}

/**
 * Transforms an item that could be either a file or macro
 */
function transformDtoToAudioItem(item: AudioFileDTO | AudioMacroDTO) {
  return item.type === "macro" ? transformDtoToAudioMacro(item) : transformDtoToAudioFile(item);
}

/**
 * Transforms a collection API response into an AudioCollection object
 */
export function transformDtoToAudioCollection(
  dto: AudioCollectionDTO,
  collectionType: "playlist" | "sfx" | "ambience" 
): AudioCollection {

  // For sfx collections, items can be files or macros
  const transformItems = () => {
    if (!dto.items) return [];

    if (collectionType === "sfx") {
      return dto.items.map(transformDtoToAudioItem);
    } else {
      return dto.items.map((item) =>
        transformDtoToAudioFile(item as AudioFileDTO)
      );
    }
  };

  return {
    id: dto.id,
    name: dto.name,
    type: 'collection',
    audioType: collectionType,
    imageUrl: dto.imageUrl,
    description: dto.description || undefined,
    itemCount: dto.itemCount ?? 0,
    position: dto.position ?? 0,
    items: transformItems(),
  };
}
