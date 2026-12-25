import { memo } from "react";
import type { IconType } from "react-icons";
import {
  GiBackpack, GiCrossedSwords, GiMonsterGrasp, GiPerson, GiScrollUnfurled, GiSpellBook, GiVisoredHelm,
} from "react-icons/gi";
import { Badge } from "src/components/Badge/Badge.js";
import { enterHint } from "../Picker/PickerBrowser.js";
import { highlightMatch, PickerRowContent } from "../Picker/pickerParts.js";
import pickerStyles from "../Picker/Picker.module.css";
import type { QuickKind } from "./rankEntries.js";

export const ENTRY_ICONS: Record<QuickKind, IconType> = {
  encounter: GiCrossedSwords,
  pc: GiVisoredHelm,
  npc: GiPerson,
  creature: GiMonsterGrasp,
  spell: GiSpellBook,
  item: GiBackpack,
  note: GiScrollUnfurled,
};

interface EntryRowProps {
  Icon: IconType;
  title: string;
  query: string;
  detail: string;
  hidden?: boolean;
  id?: number;
}

/** Its own component, so only the listed rows do the highlighting. */
export const EntryRow = memo(function EntryRow({ Icon, title, query, detail, hidden, id }: EntryRowProps) {
  return (
    <PickerRowContent
      lead={<span className={`${pickerStyles.kind} ${pickerStyles.rowIcon}`}><Icon aria-hidden="true" /></span>}
      title={highlightMatch(title, query)}
      secondary={detail}
    >
      {id !== undefined && <span className={pickerStyles.rowMeta}>#{id}</span>}
      {hidden && <Badge appearance="outline">Hidden</Badge>}
      {enterHint}
    </PickerRowContent>
  );
});
