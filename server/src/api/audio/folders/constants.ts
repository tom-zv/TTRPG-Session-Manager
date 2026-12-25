export const FOLDERS = {
  ROOT: 1,
  MUSIC: 2,
  SFX: 3,
  AMBIENCE: 4,
  UPLOAD: 5
};

const BASE_FOLDER_IDS = new Set<number>(Object.values(FOLDERS));

/** The seeded folders, which code refers to by id: they are never renamed, moved or deleted. */
export const isBaseFolder = (id: number): boolean => BASE_FOLDER_IDS.has(id);
