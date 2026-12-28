import React, { useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import type { AudioPack } from "shared/audio/packs.js";
import { Button } from "src/components/Button/Button.js";
import { PacksDialog } from "./Packs/PacksDialog.js";
import { PackResult } from "./Packs/PackResult.js";
import PlaylistPanel from "./PlaylistPanel/PlaylistPanel.js";
import SoundCollectionsPanel, { useSoundDecks } from "./SoundCollectionsPanel/SoundCollectionsPanel.js";
import { ItemDrawerProvider, useItemDrawer } from "./ItemDrawer/ItemDrawerContext.js";
import ItemDrawer from "./ItemDrawer/ItemDrawer.js";
import { LibraryToggle } from "./ItemDrawer/LibraryToggle.js";
import { AudioProvider } from "../services/AudioService/index.js";
import PlayBar from "./PlayBar/PlayBar.js";
import { DropArea } from "src/components/DropTargetContext/DropTargetContext.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { PlaylistPanelProvider, usePlaylistPanel } from "./PlaylistPanel/PlaylistPanelContext.js";
import { FolderTreeProvider } from "./FolderTree/context/FolderTreeContext.js";
import "./sound-manager.css";

function blockFileDrop(event: React.DragEvent) {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = "none";
}

const SoundManagerContent: React.FC = () => {
  const decks = useSoundDecks();
  const { openPlaylist, clearFilter } = usePlaylistPanel();
  const { hideItemDrawer } = useItemDrawer();
  const trigger = useRef<HTMLButtonElement>(null);
  const active = useLocation().pathname === "/sound-manager";
  const [showPacks, setShowPacks] = useState(false);
  const [result, setResult] = useState<AudioPack>();
  if (!active && showPacks) setShowPacks(false);
  // One element, so passing it does not defeat the memoised PlaylistPanel.
  const headerEnd = useMemo(() => <>
    <Button ref={trigger} size="sm" aria-haspopup="dialog" onClick={() => setShowPacks(true)}>Packs</Button>
    <LibraryToggle />
  </>, []);

  function stage(pack: AudioPack) {
    const { playlist, ambience, sfx } = pack.slots;
    if (ambience.available && decks.ambience.panelRef.current?.isCollapsed()) decks.ambience.toggle();
    if (playlist.available) {
      openPlaylist(playlist.id);
      clearFilter();
    }
    if (ambience.available) decks.scenes.reveal(ambience.id);
    if (sfx.available) decks.boards.reveal(sfx.id);
    if (playlist.available || ambience.available || sfx.available) hideItemDrawer();
    setShowPacks(false);
    setResult({ ...pack });
  }

  return (
    <div className="sound-manager" onDragOverCapture={blockFileDrop} onDropCapture={blockFileDrop}>
      {showPacks && active && (
        <PacksDialog board={decks.boards.selected} scene={decks.scenes.selected} trigger={trigger}
          onClose={() => setShowPacks(false)} onOpen={stage} />
      )}
      {result && <PackResult pack={result} dismiss={() => { setResult(undefined); trigger.current?.focus(); }} />}
      <div className="sound-manager-layout">
        <div className="sound-manager-left-panel">
          <DropArea
            className="drop-target playlist-panel-wrapper"
            zoneId={DROP_ZONES.SOUND_MANAGER_PLAYLIST}
          >
            <PlaylistPanel headerEnd={headerEnd} />
          </DropArea>
          <div className="play-bar-container">
            <PlayBar />
          </div>
        </div>
        <ItemDrawer />
        <div className="sound-manager-main-panel">
          <SoundCollectionsPanel {...decks} />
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
