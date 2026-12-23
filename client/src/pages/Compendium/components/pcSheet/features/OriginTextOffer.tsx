import { useState } from "react";
import type { PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcSettledOriginTexts } from "shared/domain/encounters/dnd5e/pcAcquire/originText.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { usePcCommandGate, type PcCommandGate } from "../useCommand.js";
import { useBuildSave } from "./buildChanges.js";
import styles from "./CatalogDriftNotice.module.css";

const ORIGINS = ["species", "background"] as const;

/** The character whose press added nothing, by the sheet's gate: it lasts across tabs until the sheet is opened again. */
const spentOffers = new WeakMap<PcCommandGate, number>();

/**
 * Offers the printed text of a species or background the build links and shows no entry for, such as one linked before
 * sheets kept it. The save adds it with the same rule as the offer (`pcSettledOriginTexts`); nothing happens before.
 */
export function OriginTextOffer() {
  const { context } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  return catalog && context.capabilities.editBuild ? <Offer catalog={catalog} /> : null;
}

function Offer({ catalog }: { catalog: PcCatalogAdapter }) {
  const { sheet } = usePcSheetAdapter();
  const { save, command, localIssues } = useBuildSave();
  const [gate] = usePcCommandGate();
  const [spent, setSpent] = useState(() => spentOffers.get(gate) === sheet.entity.templateId);
  const { build } = sheet;
  // A player's read carries no link to a hidden origin, so none is offered or named.
  const details = catalog.useDetails(ORIGINS.flatMap(kind => build[kind]?.catalogId ?? []));
  const added = pcSettledOriginTexts(build, build, details.options, { newId: () => "preview-feature-text" as PcFeatureId, missing: true })
    .features.slice(build.features.length);
  const missing = ORIGINS.filter(kind => added.some(feature => feature.source.catalogId === build[kind]?.catalogId));
  const offered = spent ? [] : missing;
  if (offered.length === 0 && localIssues.length === 0 && !command.note) return null;
  const named = offered.join(" and ");
  // The server judges hidden options this client never reads, so it may add less than was offered: name what arrived.
  const gained = (saved: PcSheet) => {
    const arrived = saved.build.features.filter(feature => !build.features.some(held => held.id === feature.id));
    const kinds = ORIGINS.filter(kind => arrived.some(feature => feature.source.catalogId === saved.build[kind]?.catalogId));
    if (kinds.length > 0) return `Added the text of your ${kinds.join(" and ")}.`;
    spentOffers.set(gate, sheet.entity.templateId);
    setSpent(true);
    return undefined;
  };
  return (
    <div className={styles.notices}>
      {offered.length > 0 && (
        <div>
          <Button size="sm" disabled={command.locked} loading={command.pending} onClick={() => void save(
            current => current, { describe: gained }, undefined, change => ({ ...change, originTexts: true }),
          )}>
            Add the text of your {named}
          </Button>
        </div>
      )}
      {localIssues.map((entry, index) => <p key={index} role="alert">{entry.message}</p>)}
      <CommandNote command={command} />
    </div>
  );
}
