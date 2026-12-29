import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcUseEntries } from "shared/domain/encounters/dnd5e/useAction/entries.js";
import type { UseEntry } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { useCloseSheetPreview } from "../play/SheetPreview.js";
import styles from "./UseInEncounter.module.css";

// Every row asks, so one reading serves all the rows of a sheet.
const read = new WeakMap<PcSheet, UseEntry[]>();

/** What the shared rules can take to a fight. A supported entry takes its timing from its definition, not the catalog. */
function supportedUses(sheet: PcSheet): UseEntry[] {
  let entries = read.get(sheet);
  if (!entries) {
    entries = pcUseEntries(sheet).filter(entry => entry.applies && entry.coverage.status !== "manual");
    read.set(sheet, entries);
  }
  return entries;
}

/** Hands the first supported entry that matches to the host. Nothing is drawn without a host that takes it, or in the Grave. */
export function UseInEncounter({ match }: { match: (entry: UseEntry) => boolean }) {
  const { sheet, inGrave, useInEncounter: launch } = usePcSheetAdapter();
  const closePreview = useCloseSheetPreview();
  if (!launch || inGrave) return null;
  const entry = supportedUses(sheet).find(match);
  if (!entry) return null;
  return (
    <Button size="sm" variant="secondary" className={styles.use} aria-label={`Use in encounter: ${entry.name}`}
      onClick={() => { closePreview(); launch(entry); }}>
      Use in encounter
    </Button>
  );
}
