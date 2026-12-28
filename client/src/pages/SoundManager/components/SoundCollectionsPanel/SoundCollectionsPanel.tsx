import React from "react";
import { useLocation } from "react-router-dom";
import { Panel, Group, Separator } from "react-resizable-panels";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { DropArea } from "src/components/DropTargetContext/DropTargetContext.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { useAmbienceAudio } from "../../services/AudioService/AudioContext.js";
import { SoundboardDeck } from "../Deck/SoundboardDeck.js";
import { AmbiencePanel } from "../Deck/AmbiencePanel.js";
import { useSelectedDeck } from "../Deck/useDeckCollections.js";
import { TOGGLE_MS, useAmbienceToggle } from "./useAmbienceToggle.js";
import deckStyles from "../Deck/Deck.module.css";
import styles from "./SoundCollectionsPanel.module.css";

/** Height of the collapsed ambience panel: the one-row mixer bar (`--ambience-bar-height`). */
const AMBIENCE_BAR_HEIGHT = "56px";

const zoneClassName = `drop-target ${deckStyles.zone}`;

export function useSoundDecks() {
  const { playingCollectionId } = useAmbienceAudio();
  const ambience = useAmbienceToggle();
  const scenes = useSelectedDeck("ambience", playingCollectionId);
  const boards = useSelectedDeck("sfx");
  return { ambience, scenes, boards };
}

/**
 * The main area of the Sound Manager: the soundboard deck over the ambience deck, split by a
 * resize handle. The ambience panel collapses to a one-row mixer bar; both show the same selected
 * scene.
 */
const SoundCollectionsPanel: React.FC<ReturnType<typeof useSoundDecks>> = ({ ambience, scenes, boards }) => {
  const isActive = useLocation().pathname === "/sound-manager";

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
        action: ambience.toggle,
      },
    ],
  });

  return (
    <div className={styles.soundCollectionsPanel}>
      {/* The library hit-tests every press on the document by position, so a hidden page's handle would catch it. */}
      <Group
        orientation="vertical"
        disabled={!isActive}
        elementRef={ambience.groupElementRef}
        className={styles.group}
        data-toggling={ambience.isToggling || undefined}
        style={{ "--ambience-toggle-duration": `${TOGGLE_MS}ms` } as React.CSSProperties}
      >
        <Panel defaultSize="60%" minSize="25%">
          <DropArea zoneId={DROP_ZONES.SOUND_MANAGER_SFX} className={zoneClassName}>
            <SoundboardDeck {...boards} />
          </DropArea>
        </Panel>

        <Separator className={styles.separator} aria-label="Resize soundboard and ambience" />

        <Panel
          panelRef={ambience.panelRef}
          defaultSize="40%"
          minSize="20%"
          collapsible
          collapsedSize={AMBIENCE_BAR_HEIGHT}
          onResize={ambience.onResize}
        >
          <DropArea zoneId={DROP_ZONES.SOUND_MANAGER_AMBIENCE} className={zoneClassName}>
            <AmbiencePanel
              scenes={scenes}
              isCollapsed={ambience.isCollapsed}
              isToggling={ambience.isToggling}
              deckHeight={ambience.deckHeight}
              onToggle={ambience.toggle}
            />
          </DropArea>
        </Panel>
      </Group>
    </div>
  );
};

export default SoundCollectionsPanel;
