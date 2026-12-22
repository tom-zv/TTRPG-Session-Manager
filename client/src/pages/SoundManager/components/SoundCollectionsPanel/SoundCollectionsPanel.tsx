import React, { useState } from "react";
import { useLocation } from "react-router-dom";
import { Panel, Group, Separator, usePanelRef } from "react-resizable-panels";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { DropArea } from "src/components/DropTargetContext/DropTargetContext.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { useAmbienceAudio } from "../../services/AudioService/AudioContext.js";
import { SoundboardDeck } from "../Deck/SoundboardDeck.js";
import { AmbienceDeck } from "../Deck/AmbienceDeck.js";
import { AmbienceBar } from "../Deck/AmbienceBar.js";
import { useDeckCollections, useDeckSelection, type AmbienceScenes } from "../Deck/useDeckCollections.js";
import deckStyles from "../Deck/Deck.module.css";
import styles from "./SoundCollectionsPanel.module.css";

/** Height of the collapsed ambience panel: the one-row mixer bar (a deck header's height). */
const AMBIENCE_BAR_HEIGHT = "48px";

const zoneClassName = `drop-target ${deckStyles.zone}`;

/**
 * The main area of the Sound Manager: the soundboard deck over the ambience deck, split by a
 * resize handle. The ambience panel collapses to a one-row mixer bar; both show the same selected
 * scene, which lives here.
 */
const SoundCollectionsPanel: React.FC = () => {
  const isActive = useLocation().pathname === "/sound-manager";
  const [isAmbienceCollapsed, setIsAmbienceCollapsed] = useState(false);
  const ambiencePanelRef = usePanelRef();

  useKeyboardShortcuts({
    id: "sound-manager-ambience",
    title: "Sound Manager",
    priority: 10,
    enabled: isActive,
    shortcuts: [
      {
        id: "sm-toggle-ambience",
        bindings: [{ key: "a" }],
        label: "Collapse / Expand ambience",
        section: "view",
        action: () => {
          if (ambiencePanelRef.current?.isCollapsed()) {
            ambiencePanelRef.current.expand();
          } else {
            ambiencePanelRef.current?.collapse();
          }
        },
      },
    ],
  });

  const { playingCollectionId } = useAmbienceAudio();
  const { collections, isLoading, error, refetch } = useDeckCollections("ambience");
  const [selectedSceneId, selectScene] = useDeckSelection("ambience", collections, playingCollectionId);
  const scenes: AmbienceScenes = {
    collections,
    isLoading,
    error,
    refetch: () => void refetch(),
    selected: collections.find((collection) => collection.id === selectedSceneId),
    onSelect: selectScene,
  };

  return (
    <div className={styles.soundCollectionsPanel}>
      {/* The library hit-tests every press on the document by position, so a hidden page's handle would catch it. */}
      <Group orientation="vertical" disabled={!isActive}>
        <Panel defaultSize="60%" minSize="25%">
          <DropArea zoneId={DROP_ZONES.SOUND_MANAGER_SFX} className={zoneClassName}>
            <SoundboardDeck />
          </DropArea>
        </Panel>

        <Separator className={styles.separator} aria-label="Resize soundboard and ambience" />

        <Panel
          panelRef={ambiencePanelRef}
          defaultSize="40%"
          minSize="20%"
          collapsible
          collapsedSize={AMBIENCE_BAR_HEIGHT}
          onResize={() => setIsAmbienceCollapsed(ambiencePanelRef.current?.isCollapsed() ?? false)}
        >
          <DropArea zoneId={DROP_ZONES.SOUND_MANAGER_AMBIENCE} className={zoneClassName}>
            {isAmbienceCollapsed ? (
              <AmbienceBar {...scenes} onExpand={() => ambiencePanelRef.current?.expand()} />
            ) : (
              <AmbienceDeck {...scenes} onCollapse={() => ambiencePanelRef.current?.collapse()} />
            )}
          </DropArea>
        </Panel>
      </Group>
    </div>
  );
};

export default SoundCollectionsPanel;
