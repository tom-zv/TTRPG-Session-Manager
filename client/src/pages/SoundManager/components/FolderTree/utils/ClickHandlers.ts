import React from "react";
import { Folder, AudioFileUI } from "src/pages/SoundManager/components/FolderTree/types.js";

/** A click or the Enter/Space key press that stands in for one. */
type ActivateEvent = React.MouseEvent | React.KeyboardEvent;

export const handleFolderClick = (
  e: ActivateEvent,
  folder: Folder,
  isOpen: boolean,
  setIsOpen: (isOpen: boolean) => void,
  onFolderSelect?: (
    folder: Folder,
    isMultiSelect: boolean,
    isShiftSelect: boolean
  ) => void
) => {
  e.stopPropagation();

  const isMultiSelect = e.ctrlKey || e.metaKey;
  const isShiftSelect = e.shiftKey;

  if (!isMultiSelect && !isShiftSelect) {
    setIsOpen(!isOpen);
  }

  if (onFolderSelect) {
    onFolderSelect(folder, isMultiSelect, isShiftSelect);
  }
};

export const handleFileClick = (
  e: ActivateEvent,
  file: AudioFileUI,
  onFileSelect?: (
    file: AudioFileUI,
    isMultiSelect: boolean,
    isShiftSelect: boolean
  ) => void
) => {
  e.stopPropagation();

  const isMultiSelect = e.ctrlKey || e.metaKey;
  const isShiftSelect = e.shiftKey;

  if (onFileSelect) {
    onFileSelect(file, isMultiSelect, isShiftSelect);
  }
};
