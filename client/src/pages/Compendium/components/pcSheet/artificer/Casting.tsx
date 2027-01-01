import { useState } from "react";
import type { ArtificerCast } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { castingFocus } from "shared/domain/encounters/dnd5e/artificer/casting.js";
import { Pick } from "./Controls.js";
import styles from "./Workshop.module.css";

export function useArtificerCast(sheet: PcSheet, spell?: PcSpellView) {
  const [selected, setFocus] = useState<string>();
  const asked = spell && castingFocus(sheet, spell, selected);
  if (!asked) return;
  const { focus, noMaterial, choices, hints } = asked;
  const input: ArtificerCast = { focus };
  return {
    input, noMaterial,
    control: (
      <div className={styles.fields}>
        {choices && <Pick label="Spellcasting focus in hand" value={focus} change={setFocus} choices={choices.map(row => [row.key, row.label])} />}
        {hints.map(hint => <span key={hint} className={styles.hint}>{hint}</span>)}
      </div>
    ),
  };
}
