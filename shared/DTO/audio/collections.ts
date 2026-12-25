import { AudioFileDTO } from './files.js';

export interface AudioCollectionDTO {
  id: number;
  type: 'collection' | 'macro' ;
  name: string;
  audioType: 'playlist' | 'sfx' | 'ambience';
  description?: string;
  imageUrl?: string; 
  itemCount?: number;
  position?: number;
  items?: (AudioFileDTO | AudioMacroDTO)[];
  createdAt: string;
}

export interface AudioMacroDTO extends AudioCollectionDTO {
  type: 'macro';
  /** As AudioFileDTO.icon. */
  icon?: string;
  duration?: number;
  volume?: number;
  /** The macro's sounds with their delay and volume in it, by delay and then file id. */
  items?: AudioFileDTO[];
}

/** One sound of a macro as a client writes it. */
export interface MacroLayerInput {
  fileId: number;
  /** Whole milliseconds, 0 to 2147483647. */
  delay: number;
  /** 0 to 1. */
  volume: number;
}

/**
 * The body of `POST /api/audio/macro` (where `name` is required) and `PUT /api/audio/macro/:id`.
 * An omitted field keeps its value. Both answer with the complete AudioMacroDTO.
 */
export interface MacroWrite {
  /** 1 to 64 characters after trimming. */
  name?: string;
  description?: string | null;
  /** As AudioFileDTO.icon; null follows the name. */
  icon?: string | null;
  /** 0 to 1. */
  volume?: number;
  /** Replaces every sound of the macro, each file at most once; [] removes them all. */
  items?: MacroLayerInput[];
}
