import type { PcFeature } from "shared/DTO/pcSheets/types.js";
import { castable } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { offeredUses } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { UsePick } from "src/pages/EncounterManager/components/dnd5e/Shared/UseAction/useDraft.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { useCloseSheetPreview } from "../play/SheetPreview.js";
import styles from "./UseInEncounter.module.css";

function Use({ name, pick, children }: { name: string; pick: UsePick; children: string }) {
  const { useInEncounter: launch } = usePcSheetAdapter();
  const closePreview = useCloseSheetPreview();
  return launch && (
    <Button size="sm" variant="secondary" className={styles.use} aria-label={`Use in encounter: ${name}`}
      onClick={() => { closePreview(); launch(pick); }}>
      {children}
    </Button>
  );
}

/** Takes a spell to the running fight. Nothing is drawn without a host that takes it, or in the Grave. */
export function UseInEncounter({ pick }: { pick: Extract<UsePick, { kind: "spell" }> }) {
  const { sheet, inGrave, useInEncounter } = usePcSheetAdapter();
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === pick.sourceId && entry.id === pick.entryId && castable(entry));
  return spell && useInEncounter && !inGrave ? <Use name={spell.name} pick={pick}>Use in encounter</Use> : null;
}

/** The same for what a feature lets its holder do, by its better version where the sheet has one. Of several, each says its name. */
export function UseFeatureInEncounter({ feature }: { feature: PcFeature }) {
  const { sheet, inGrave, useInEncounter } = usePcSheetAdapter();
  const uses = useInEncounter && !inGrave ? offeredUses(sheet).filter(held => held.feature.id === feature.id || held.inPlaceOf?.id === feature.id) : [];
  return uses.map(({ feature: { id }, use: { key, name } }) =>
    <Use key={`${id}:${key}`} name={name} pick={{ kind: "feature", featureId: id, use: key }}>{uses.length > 1 ? name : "Use in encounter"}</Use>);
}
