import React, { useId } from "react";
import { PiCaretDownBold } from "react-icons/pi";
import { AmbienceBar } from "./AmbienceBar.js";
import { AmbienceDeck } from "./AmbienceDeck.js";
import type { DeckCollections } from "./useDeckCollections.js";
import deckStyles from "./Deck.module.css";
import styles from "./AmbiencePanel.module.css";

type AmbiencePanelProps = {
  scenes: DeckCollections;
  isCollapsed: boolean;
  /** The panel is sliding open or closed: both views show, and the one it leaves is inert. */
  isToggling: boolean;
  /** The deck's height while the panel slides, in px. */
  deckHeight: number;
  onToggle: () => void;
};

/** The ambience panel: the deck, or a one-row bar when collapsed, under one toggle that stays put. */
export const AmbiencePanel: React.FC<AmbiencePanelProps> = ({
  scenes,
  isCollapsed,
  isToggling,
  deckHeight,
  onToggle,
}) => {
  const titleId = useId();
  const label = isCollapsed ? "Expand ambience" : "Collapse ambience";

  return (
    <section
      className={`${deckStyles.deck} ${styles.panel}`}
      data-type="ambience"
      data-collapsed={isCollapsed || undefined}
      aria-labelledby={titleId}
    >
      <h2 id={titleId} className="visually-hidden">Ambience</h2>

      {(!isCollapsed || isToggling) && (
        <div
          className={`${styles.view} ${styles.deck}`}
          style={{ blockSize: isToggling ? deckHeight : undefined }}
          inert={isCollapsed}
          aria-hidden={isCollapsed || undefined}
        >
          <AmbienceDeck {...scenes} />
        </div>
      )}
      {(isCollapsed || isToggling) && (
        <div className={`${styles.view} ${styles.bar}`} inert={!isCollapsed} aria-hidden={!isCollapsed || undefined}>
          <AmbienceBar {...scenes} />
        </div>
      )}

      <button
        type="button"
        className={`${deckStyles.iconButton} ${styles.toggle}`}
        aria-label={label}
        aria-expanded={!isCollapsed}
        aria-keyshortcuts="a"
        title={`${label} (a)`}
        onClick={onToggle}
      >
        <PiCaretDownBold aria-hidden="true" />
      </button>
    </section>
  );
};
