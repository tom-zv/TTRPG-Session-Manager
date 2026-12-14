import type { AudioDrag } from "../../services/audioDrag.js";
import type { DragType } from "src/utils/dragPayload.js";
import React from "react";
import { PiSpeakerHighFill } from "react-icons/pi";
import type { AudioCollection } from "../../types/AudioItem.js";
import { PanelTitle } from "../PanelTitle/PanelTitle.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
import { CollectionTabs } from "./CollectionTabs.js";
import { CollectionActions } from "./CollectionActions.js";
import { useAppendToCollection } from "./useAppendToCollection.js";
import type { DeckType } from "./useDeckCollections.js";
import styles from "./Deck.module.css";

type DeckHeaderProps = {
  type: DeckType;
  /** "Soundboard" or "Ambience": the deck's heading. */
  title: string;
  titleId: string;
  idPrefix: string;
  collections: readonly AudioCollection[];
  selected: AudioCollection | undefined;
  onSelect: (collectionId: number) => void;
  renderTabMeta?: (collection: AudioCollection) => React.ReactNode;
  acceptedDropTypes: readonly DragType<AudioDrag>[];
  onCreate: () => void;
  /** The category master volume (0..1). */
  volume: number;
  onVolumeChange: (volume: number) => void;
  /** After the collection menu, e.g. the ambience collapse button. */
  trailing?: React.ReactNode;
};

/** A deck's one-row header: title, collection tabs, master volume, collection menu. */
export const DeckHeader: React.FC<DeckHeaderProps> = ({
  type,
  title,
  titleId,
  idPrefix,
  collections,
  selected,
  onSelect,
  renderTabMeta,
  acceptedDropTypes,
  onCreate,
  volume,
  onVolumeChange,
  trailing,
}) => {
  const { mutate: append } = useAppendToCollection(type);
  const noun = type === "sfx" ? "soundboard" : "ambience";

  return (
    <header className={styles.header}>
      <PanelTitle id={titleId}>{title}</PanelTitle>

      <CollectionTabs
        idPrefix={idPrefix}
        label={`${title} collections`}
        collections={collections}
        selectedId={selected?.id ?? null}
        onSelect={onSelect}
        renderMeta={renderTabMeta}
        acceptedDropTypes={acceptedDropTypes}
        onDropItems={(collection, items) => append({ collectionId: collection.id, items })}
        createLabel={`New ${noun} collection`}
        onCreate={onCreate}
      />

      <div className={styles.controls}>
        <div className={styles.volume}>
          <PiSpeakerHighFill aria-hidden="true" />
          <RangeSlider
            value={volume}
            onChange={(event) => onVolumeChange(event.currentTarget.valueAsNumber)}
            aria-label={`${title} master volume`}
          />
        </div>
        {selected && <CollectionActions type={type} collection={selected} />}
        {trailing}
      </div>
    </header>
  );
};
