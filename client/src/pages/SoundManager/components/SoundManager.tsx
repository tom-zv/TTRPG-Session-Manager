import React from "react";
import PlaylistPanel from "./PlaylistPanel/PlaylistPanel.js";
import SoundCollectionsPanel from "./SoundCollectionsPanel/SoundCollectionsPanel.js";
import { ItemDrawerProvider } from "./ItemDrawer/ItemDrawerContext.js";
import ItemDrawer from "./ItemDrawer/ItemDrawer.js";
import { LibraryToggle } from "./ItemDrawer/LibraryToggle.js";
import { AudioProvider } from "../services/AudioService/index.js";
import PlayBar from "./PlayBar/PlayBar.js";
import { DropArea } from "src/components/DropTargetContext/DropTargetContext.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { PlaylistPanelProvider } from "./PlaylistPanel/PlaylistPanelContext.js";
import { FolderTreeProvider } from "./FolderTree/context/FolderTreeContext.js";
import "./sound-manager.css";

// One element, so passing it does not defeat the memoised PlaylistPanel.
const libraryToggle = <LibraryToggle />;

function blockFileDrop(event: React.DragEvent) {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = "none";
}

const SoundManagerContent: React.FC = () => {
  return (
    <div className="sound-manager" onDragOverCapture={blockFileDrop} onDropCapture={blockFileDrop}>
      <div className="sound-manager-layout">
        <div className="sound-manager-left-panel">
          <DropArea
            className="drop-target playlist-panel-wrapper"
            zoneId={DROP_ZONES.SOUND_MANAGER_PLAYLIST}
          >
            <PlaylistPanel headerEnd={libraryToggle} />
          </DropArea>
          <div className="play-bar-container">
            <PlayBar />
          </div>
        </div>
        <ItemDrawer />
        <div className="sound-manager-main-panel">
          <SoundCollectionsPanel />
        </div>
      </div>
    </div>
  );
};

const SoundManager: React.FC = () => {
  return (
    <AudioProvider>
      <ItemDrawerProvider>
        <PlaylistPanelProvider>
          <FolderTreeProvider>
            <SoundManagerContent />
          </FolderTreeProvider>
        </PlaylistPanelProvider>
      </ItemDrawerProvider>
    </AudioProvider>
  );
};

export default SoundManager;
