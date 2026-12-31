import { castable } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { usableFeatures } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { UsePick } from "src/pages/EncounterManager/components/dnd5e/Shared/UseAction/useDraft.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { useCloseSheetPreview } from "../play/SheetPreview.js";
import styles from "./UseInEncounter.module.css";

/** Takes a spell or feature to the running fight. Nothing is drawn without a host that takes it, or in the Grave. */
export function UseInEncounter({ pick }: { pick: UsePick }) {
  const { sheet, inGrave, useInEncounter: launch } = usePcSheetAdapter();
  const closePreview = useCloseSheetPreview();
  if (!launch || inGrave) return null;
  const spell = pick.kind === "spell" ? sheet.calculated.spells.find(entry => entry.sourceId === pick.sourceId && entry.id === pick.entryId && castable(entry)) : undefined;
  const name = spell?.name ?? (pick.kind === "feature" ? usableFeatures(sheet).find(entry => entry.id === pick.featureId)?.name : undefined);
  if (!name) return null;
  return (
    <Button size="sm" variant="secondary" className={styles.use} aria-label={`Use in encounter: ${name}`}
      onClick={() => { closePreview(); launch(pick); }}>
      Use in encounter
    </Button>
  );
}
