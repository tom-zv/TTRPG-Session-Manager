import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcRecallText, pcSpellRecall } from "shared/domain/encounters/dnd5e/pcSpellRecall.js";

/** Keep the latest result visible after the picker closes and after a refresh. */
export function SpellRecall({ sheet }: { sheet: PcSheet }) {
  const status = pcSpellRecall(sheet.build);
  if (!status) return null;
  if (status === "unmet") return <small>Spell Recall requires level 19 and the Spellcasting feature.</small>;
  const recall = sheet.play.spellRecall;
  if (!recall) return <small>Spell Recall · Roll a d4 automatically when casting with a level 1–4 slot. A match keeps the slot.</small>;
  const spell = sheet.calculated.spells.find(row => row.id === recall.spell);
  return <small>Last {pcRecallText(recall)}{spell && " · " + spell.name}</small>;
}
