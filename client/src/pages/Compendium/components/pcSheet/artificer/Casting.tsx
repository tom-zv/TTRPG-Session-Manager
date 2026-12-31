import { useState } from "react";
import type { ArtificerCast } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { castingTools } from "shared/domain/encounters/dnd5e/artificer/casting.js";
import { planName } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Pick } from "./Controls.js";
import styles from "./Workshop.module.css";

export function useArtificerCast(sheet: PcSheet, spell?: PcSpellView) {
  const [selected, setFocus] = useState<string>();
  const allowed = spell && castingTools(sheet, spell);
  if (!allowed || !spell) return;
  const { owner, focuses, atlas, noMaterial } = allowed;
  const state = sheet.play.artificer;
  const preferred = focuses.find(row => row.key === state?.firearm || row.key === state?.armor ||
    (owner.has("Alchemical Savant") && planName(row.label).startsWith("alchemist's supplies")));
  const chosen = focuses.find(row => row.key === selected) ?? preferred ?? focuses[0];
  const input: ArtificerCast = { focus: chosen.key };
  return {
    input, noMaterial,
    control: (
      <div className={styles.fields}>
        {(allowed.artificer || focuses.length > 1) && !atlas && <Pick label="Spellcasting focus in hand" value={chosen.key} change={setFocus}
          choices={focuses.map(row => [row.key, row.label])} />}
        {atlas && <span className={styles.hint}>{chosen.label}</span>}
        {noMaterial && !atlas && <span className={styles.hint}>Free cast · Use this focus instead of the spell’s Material components.</span>}
        {owner.has("Guided Precision") && planName(spell.name) === "faerie fire" &&
          <span className={styles.hint}>Guided Precision · Damage can’t break Concentration on Faerie Fire.</span>}
      </div>
    ),
  };
}
