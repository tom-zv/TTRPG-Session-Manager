import { LuFolder, LuFolderOpen, LuMusic, LuAudioLines, LuLeaf, LuFileAudio } from "react-icons/lu";
import type { AudioType } from "shared/audio/types.js";

export const getFolderIcon = (isOpen: boolean) =>
  isOpen ? <LuFolderOpen aria-hidden="true" /> : <LuFolder aria-hidden="true" />;

export const getFileIcon = (audioType: AudioType | undefined) => {
  switch (audioType) {
    case "music":
      return <LuMusic aria-hidden="true" />;
    case "sfx":
      return <LuAudioLines aria-hidden="true" />;
    case "ambience":
      return <LuLeaf aria-hidden="true" />;
    default:
      return <LuFileAudio aria-hidden="true" />;
  }
};
