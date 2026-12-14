import type { AudioDrag } from "src/pages/SoundManager/services/audioDrag.js";
import type { FileMove } from "shared/domain/audio/blockMove.js";
import { AudioItem } from "../../types/AudioItem.js";
export * from "../../types/AudioItem.js";
import { DragDropProps } from "src/types/dragDropProps.js";
import { CollectionType } from "shared/audio/types.js";

// Audio Item Actions
export interface AudioItemActions {
  addItems?: (items: AudioItem[], position?: number) => void;
  //useEditItem?: (X: any) => void;
  removeItems?: ((items: AudioItem[]) => void);
  editItem?: (itemId: number, data: Partial<AudioItem>) => void;
  updateItemPosition?: (move: FileMove) => void;
  onItemClick?: (id: number) => void;
}

export interface CollectionItemsDisplayProps extends AudioItemActions, DragDropProps<AudioDrag> {
  onPlayItem?: (item: AudioItem) => void;
  // Data props
  collectionId: number;
  collectionType: CollectionType;
  // UI state props
  isSelectable?: boolean;
  showActions?: boolean;
  /** Shows only the items it accepts. Reordering and drops are off while it is set. */
  itemFilter?: (item: AudioItem) => boolean;
}
