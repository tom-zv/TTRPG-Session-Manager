import React from "react";
import { PiFolderOpenBold, PiWarningBold, PiWaveformBold } from "react-icons/pi";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { Button } from "src/components/Button/Button.js";
import { useItemDrawer } from "../ItemDrawer/ItemDrawerContext.js";
import { AddSoundsButton } from "../SoundPicker/AddSoundsButton.js";
import type { AddSounds } from "../SoundPicker/useAddSounds.js";
import styles from "./Deck.module.css";

/** Placeholder pads while a soundboard collection loads. */
export const PadSkeletons: React.FC<{ count?: number }> = ({ count = 8 }) => (
  <div className={styles.padGrid} aria-busy="true" aria-label="Loading sounds">
    {Array.from({ length: count }, (_, index) => (
      <span key={index} className={`skeleton ${styles.skeletonPad}`} />
    ))}
  </div>
);

/** Placeholder scene row and layer tiles while an ambience collection loads. */
export const SceneSkeleton: React.FC<{ gridClassName: string }> = ({ gridClassName }) => (
  <div aria-busy="true" aria-label="Loading layers">
    <span className={`skeleton ${styles.skeletonScene}`} />
    <div className={gridClassName}>
      {Array.from({ length: 4 }, (_, index) => (
        <span key={index} className={`skeleton ${styles.skeletonLayer}`} />
      ))}
    </div>
  </div>
);

/** A collection with no sounds: add some with the picker, or drag them from the library. */
export const EmptyCollection: React.FC<{ body: string; addSounds: AddSounds }> = ({ body, addSounds }) => {
  const { isDrawerVisible, showItemDrawer } = useItemDrawer();
  return (
    <EmptyState
      compact
      headingLevel={3}
      icon={<PiWaveformBold />}
      title="No sounds yet"
      action={
        <div className={styles.emptyActions}>
          <AddSoundsButton addSounds={addSounds} emptyState />
          {!isDrawerVisible && (
            <Button size="sm" icon={<PiFolderOpenBold aria-hidden="true" />} onClick={showItemDrawer}>
              Open Library
            </Button>
          )}
        </div>
      }
      className={styles.state}
    >
      {body}
    </EmptyState>
  );
};

/** No collections of the deck's type at all. */
export const NoCollections: React.FC<{ noun: string; onCreate: () => void }> = ({ noun, onCreate }) => (
  <EmptyState
    compact
    headingLevel={3}
    icon={<PiWaveformBold />}
    title={`No ${noun} collections`}
    action={
      <Button size="sm" variant="primary" onClick={onCreate}>
        New collection
      </Button>
    }
    className={styles.state}
  >
    Create one, then add sounds to it.
  </EmptyState>
);

/** A failed load, with a retry when the query can refetch. */
export const LoadError: React.FC<{ what: string; onRetry?: () => void }> = ({ what, onRetry }) => (
  <EmptyState
    compact
    headingLevel={3}
    icon={<PiWarningBold />}
    title={`Couldn't load ${what}`}
    action={
      onRetry && (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      )
    }
    className={styles.state}
  >
    Check that the server is running, then try again.
  </EmptyState>
);
