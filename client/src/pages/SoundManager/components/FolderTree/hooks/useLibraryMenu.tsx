import { useState, type MouseEvent } from "react";
import { LuFilePlus2, LuFolderPlus, LuListPlus, LuPencil, LuTrash2 } from "react-icons/lu";
import type { CollectionType } from "shared/audio/types.js";
import type { ActionMenuItem } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { useGetCollectionsOfType } from "../../../api/collections/index.js";
import type { AudioFile, AudioItem } from "../../../types/AudioItem.js";
import { useAppendToCollection } from "../../Deck/useAppendToCollection.js";
import { useFolderTree } from "../context/FolderTreeContext.js";
import type { AudioFileUI, Folder } from "../types.js";
import { isSeedFolder } from "../utils/folderRules.js";

type LibraryEntry = { folderId: number } | { fileId: number };

const toAudioFile = (file: AudioFileUI): AudioFile => ({ ...file, type: "file", duration: file.duration ?? 0 });

/** "Add to board ▸" with the boards there are; it keeps its place, unavailable, while they load or without any. */
function useAddTo(type: CollectionType, noun: string, enabled: boolean) {
  const { showNotice } = useFolderTree();
  const { data } = useGetCollectionsOfType(type, { enabled });
  const { mutate: append } = useAppendToCollection(type);
  // An optimistic create has no id of its own yet.
  const collections = (data?.items ?? []).filter(({ id }) => id > 0);
  return (files: readonly AudioFileUI[]): ActionMenuItem => ({
    label: `Add to ${noun} ▸`,
    icon: <LuListPlus />,
    disabled: collections.length === 0,
    items: collections.map(({ id, name }) => ({
      id,
      label: name,
      onSelect: () => {
        const items: AudioItem[] = files.map(toAudioFile);
        append({ collectionId: id, items }, {
          onSuccess: added => showNotice(
            added === 0 ? `Already in “${name}”.` : `Added ${added === 1 ? "1 file" : `${added} files`} to “${name}”.`,
          ),
          onError: () => showNotice(`Could not add to “${name}”.`, true),
        });
      },
    })),
  });
}

/** The right-click menu of the library's rows. On a selected file it is about the whole selection. */
export function useLibraryMenu() {
  const {
    foldersById, flatAudioFiles, selectedFileIds, fileSelection, setExpanded, handleFolderCreated,
    openCreateFile, openCreateFolder, openRenameFolder, openEditFile, requestDeleteFolder, requestDeleteFiles,
  } = useFolderTree();
  // The collections are read with the first menu, not with every tree.
  const [isAsked, setIsAsked] = useState(false);
  const addToPlaylist = useAddTo("playlist", "playlist", isAsked);
  const addToBoard = useAddTo("sfx", "board", isAsked);
  const addToScene = useAddTo("ambience", "scene", isAsked);

  const folderItems = (folder: Folder): ActionMenuItem[] => [
    { label: "New file", icon: <LuFilePlus2 />, onSelect: () => openCreateFile(folder) },
    {
      label: "New folder",
      icon: <LuFolderPlus />,
      onSelect: () => openCreateFolder(folder, created => {
        setExpanded(folder.id, true);
        handleFolderCreated(created);
      }),
    },
    ...(isSeedFolder(folder.id) ? [] : [
      { label: "Rename", icon: <LuPencil />, onSelect: () => openRenameFolder(folder) },
      { label: "Delete", icon: <LuTrash2 />, danger: true, ruleBefore: true, onSelect: () => void requestDeleteFolder(folder) },
    ]),
  ];

  const fileItems = (file: AudioFileUI): ActionMenuItem[] => {
    const isSelected = selectedFileIds.includes(file.id);
    const files = isSelected ? fileSelection.selectedItems : [file];
    return [
      addToPlaylist(files),
      addToBoard(files),
      addToScene(files),
      { label: "Edit", icon: <LuPencil />, onSelect: () => openEditFile(file) },
      {
        label: files.length > 1 ? `Delete ${files.length} selected` : "Delete",
        icon: <LuTrash2 />,
        danger: true,
        ruleBefore: true,
        onSelect: () => requestDeleteFiles(files),
      },
    ];
  };

  const menu = useContextMenu<LibraryEntry>(entry => {
    if ("folderId" in entry) {
      const folder = foldersById.get(entry.folderId);
      return folder ? { label: `Actions for ${folder.name}`, items: folderItems(folder) } : null;
    }
    const file = flatAudioFiles.find(({ id }) => id === entry.fileId);
    return file ? { label: `Actions for ${file.name}`, items: fileItems(file) } : null;
  });
  const open = useStableCallback((event: MouseEvent, entry: LibraryEntry) => {
    setIsAsked(true);
    menu.open(event, entry);
  });
  return { ...menu, open };
}
