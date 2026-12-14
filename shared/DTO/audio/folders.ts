import type { AudioFileDTO } from "./files.js";
import type { FolderType } from "shared/audio/types.js"

export interface FolderDTO {
  id: number;
  name: string;
  type: FolderType;
  parentId: number | null;
}

export interface UpdateFolderRequestDTO {
  name?: string;
  parentId?: number;
}

export interface UpdateFolderResponseDTO {
  folder: FolderDTO;
  files: AudioFileDTO[];
  /** Only the rows could be changed because the source directory was absent. */
  missingDirectory?: boolean;
}

export interface FolderUsageDTO {
  folders: number;
  files: number;
  /** Audio files on disk without a matching library row, in addition to files. */
  unscannedFiles: number;
  memberships: number;
}
