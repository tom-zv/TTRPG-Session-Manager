import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { paladinSpells, revisedSpell } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { currentPaladinState } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { deathKnight, paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { CommandNote } from "../../CommandNote.js";
import type { CommandState } from "../../useCommand.js";
import type { pcCastChoices } from "../CastPopover.js";
import { Steed } from "./Steed.js";
import { HealingSpells } from "./HealingSpells.js";
import { SpellAuras } from "./SpellAuras.js";
import { spellAura } from "shared/domain/encounters/dnd5e/pcPaladin/spellAuras.js";
import { Warcraft } from "./Warcraft.js";
import { warcraftSpell } from "shared/domain/encounters/dnd5e/pcPaladin/warcraft.js";
import { healingSpells } from "shared/domain/encounters/dnd5e/pcPaladin/healingSpells.js";
import { restorationSpells } from "shared/domain/encounters/dnd5e/pcPaladin/restoration.js";
import { Strike } from "./Strike.js";
import { EbonSpells } from "./EbonSpells.js";
import { ebonSpell } from "shared/domain/encounters/dnd5e/pcPaladin/ebonCasting.js";
import { RunicMastery } from "./RunicMastery.js";
import { smiteOf } from "shared/domain/encounters/dnd5e/pcPaladin/strike.js";
import styles from "./Paladin.module.css";

/** Both Cast buttons and Paladin actions use the same paid action and the same eligible payment list. */
export function paladinCastDialog(sheet: PcSheet, spell: PcSpellView, command: CommandState, castChoices: typeof pcCastChoices,
  close: () => void, owner?: string) {
  const paladin = paladinOf(sheet.build);
  if (!paladin || !paladin.traits.casting) return;
  const heal = healingSpells(sheet, paladin).includes(spell) || restorationSpells(sheet, paladin).includes(spell);
  if (!heal && !paladinSpells(sheet, paladin).includes(spell)) return;
  const Panel = heal ? HealingSpells : warcraftSpell(spell) ? Warcraft : paladin.traits.steed && revisedSpell(spell, "Find Steed", 2) ? Steed
    : deathKnight(paladin.entry) && ebonSpell(spell) ? EbonSpells
    : paladin.oath === "ebon" && revisedSpell(spell, "Summon Undead", 3) ? RunicMastery
    : spellAura(spell) ? SpellAuras
    : smiteOf(spell) || revisedSpell(spell, "Divine Favor", 1) ? Strike : undefined;
  if (!Panel) return;
  const state = currentPaladinState(sheet.play, paladin);
  return <Dialog isOpen title={`Cast ${spell.name}`} keepScrollOnReturn className={styles.dialog} onClose={close}>
    <div className={styles.content}>
      {owner && <p>Charges {owner}.</p>}
      <Panel controls={{ sheet, paladin, state, command, castChoices, spell }} />
      <CommandNote command={command} />
      {state.last && <div className={styles.result} role="status">
        <strong>Last use · {state.last.title}</strong>
        {state.last.lines.map((line, index) => <p key={index}>{line}</p>)}
      </div>}
    </div>
  </Dialog>;
}
