import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { findSteed, paladinSpells } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { currentPaladinState } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { CommandNote } from "../../CommandNote.js";
import type { CommandState } from "../../useCommand.js";
import type { pcCastChoices } from "../CastPopover.js";
import { Steed } from "./Steed.js";
import styles from "./Paladin.module.css";

/** Find Steed leaves a body on the sheet, so its Cast button asks for the form too. Every other spell is cast like any. */
export function paladinCastDialog(sheet: PcSheet, spell: PcSpellView, command: CommandState, castChoices: typeof pcCastChoices,
  close: () => void, owner?: string) {
  const paladin = paladinOf(sheet.build);
  if (!paladin?.traits.casting || !paladin.traits.steed || !findSteed(spell) || !paladinSpells(sheet, paladin).includes(spell)) return;
  const state = currentPaladinState(sheet.play, paladin);
  return <Dialog isOpen title={`Cast ${spell.name}`} keepScrollOnReturn className={styles.dialog} onClose={close}>
    <div className={styles.content}>
      {owner && <p>Charges {owner}.</p>}
      <Steed controls={{ sheet, paladin, state, command, castChoices, spell }} />
      <CommandNote command={command} />
    </div>
  </Dialog>;
}
