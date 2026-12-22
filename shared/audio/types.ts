export type AudioType = 'music' | 'sfx' | 'ambience' | 'any';
export type FolderType = AudioType | 'root';
export type CollectionType = "playlist" | "sfx" | "ambience" | "macro";

/** The stored icon of a sound that shows none. Without a stored icon the pad picks one from the name. */
export const NO_SOUND_ICON = "none";
